import { AsyncLocalStorage } from "node:async_hooks";
import { channel } from "node:diagnostics_channel";
import type { ClientRequest, IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import type { PrologueGatewayErrorMetadata } from "../inference.js";
import type { NodeHost } from "./prologue-node-kit.js";

const EFFECTIVE_MAX_OUTPUT_HEADER = "x-molis-effective-max-output-tokens";
const CANONICAL_DECIMAL = /^(?:0|[1-9][0-9]*)$/u;
const MAX_ERROR_BODY_BYTES = 4096;
const MAX_GATEWAY_CODE_CHARS = 128;

/** Managed platform gateway metadata captured from the real HTTP exchange of one managed model call. */
export interface ManagedResponseMetadata {
  status?: number;
  gatewayCode?: string;
  gatewayRetryable?: boolean;
  effectiveMaxOutputTokens?: string;
}

/** Bounded metadata observed for one managed model call; never carries bodies or credentials. */
export interface ManagedResponseSnapshot {
  readonly status?: number;
  readonly gateway?: PrologueGatewayErrorMetadata;
  readonly effectiveMaxOutputTokens?: string;
}

/** Facts passed from the managed transport to the managed retry decision owned by managed-models.ts. */
export interface ManagedModelRetryFailure {
  readonly status?: number;
  readonly gateway?: PrologueGatewayErrorMetadata;
  readonly contentReceived: boolean;
  readonly aborted: boolean;
}

/** Managed model retry policy supplied by managed-models.ts; the adapter only executes its decision. */
export interface ManagedModelRetryControl {
  readonly maxExtraRetries: number;
  shouldRetry(failure: ManagedModelRetryFailure): boolean;
  retryDelayMs(attempt: number): number;
}

export type ManagedResponseObserver = (snapshot: ManagedResponseSnapshot) => void;

type NetworkHandle = Awaited<ReturnType<NodeHost["prepareModelNetwork"]>>;
type PrepareInput = Parameters<NodeHost["prepareModelNetwork"]>[0];
type ExecuteInput = Parameters<NodeHost["executeModelNetwork"]>[0];
type ExecuteOutcome = Awaited<ReturnType<NodeHost["executeModelNetwork"]>>;

interface ManagedHandleState {
  readonly metadata: ManagedResponseMetadata;
  readonly retry: boolean;
  readonly prepareInput: PrepareInput;
  activeHandle: NetworkHandle;
  readonly controller: AbortController;
  cancelled: boolean;
}

const managedScopes = new AsyncLocalStorage<ManagedResponseMetadata>();
const managedCredentialRefs = new WeakSet<object>();
const managedCredentialIds = new Set<string>();
const httpRequests = channel("http.client.request.created");
let active = 0;

export function createManagedResponseMetadata(): ManagedResponseMetadata {
  return {};
}

export function withManagedResponseMetadata<T>(metadata: ManagedResponseMetadata, run: () => T): T {
  return managedScopes.run(metadata, run);
}

export function currentManagedResponseMetadata(): ManagedResponseMetadata | undefined {
  return managedScopes.getStore();
}

/** Mark a Prologue credential handle as the managed platform credential (never a BYOK credential). */
export function markManagedCredentialRef(ref: unknown): void {
  if (!ref || typeof ref !== "object") return;
  managedCredentialRefs.add(ref);
  const id = (ref as { id?: unknown }).id;
  if (typeof id === "string" && id.length > 0) managedCredentialIds.add(id);
}

export function isManagedCredentialRef(ref: unknown): boolean {
  if (!ref || typeof ref !== "object") return false;
  if (managedCredentialRefs.has(ref)) return true;
  const id = (ref as { id?: unknown }).id;
  return typeof id === "string" && managedCredentialIds.has(id);
}

/** Gateway error `code`/`retryable` for managed calls only; undefined when the response did not carry them. */
export function managedGatewayErrorMetadata(metadata: ManagedResponseMetadata | undefined): PrologueGatewayErrorMetadata | undefined {
  if (!metadata || metadata.status === undefined || metadata.status < 400) return undefined;
  const gateway: { code?: string; retryable?: boolean } = {};
  if (metadata.gatewayCode !== undefined) gateway.code = metadata.gatewayCode;
  if (metadata.gatewayRetryable !== undefined) gateway.retryable = metadata.gatewayRetryable;
  return Object.keys(gateway).length > 0 ? gateway : undefined;
}

export function snapshotManagedResponseMetadata(metadata: ManagedResponseMetadata): ManagedResponseSnapshot {
  const gateway = managedGatewayErrorMetadata(metadata);
  return {
    ...(metadata.status === undefined ? {} : { status: metadata.status }),
    ...(gateway === undefined ? {} : { gateway }),
    ...(metadata.effectiveMaxOutputTokens === undefined ? {} : { effectiveMaxOutputTokens: metadata.effectiveMaxOutputTokens }),
  };
}

function resetManagedResponseMetadata(metadata: ManagedResponseMetadata): void {
  delete metadata.status;
  delete metadata.gatewayCode;
  delete metadata.gatewayRetryable;
  delete metadata.effectiveMaxOutputTokens;
}

function parseGatewayErrorBody(body: string, metadata: ManagedResponseMetadata): void {
  if (!body.trim()) return;
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    const nested = parsed?.error && typeof parsed.error === "object" ? parsed.error as Record<string, unknown> : undefined;
    const code = typeof parsed?.code === "string" ? parsed.code : typeof nested?.code === "string" ? nested.code : undefined;
    const retryable = typeof parsed?.retryable === "boolean" ? parsed.retryable : typeof nested?.retryable === "boolean" ? nested.retryable : undefined;
    if (code && code.length <= MAX_GATEWAY_CODE_CHARS) metadata.gatewayCode = code;
    if (retryable !== undefined) metadata.gatewayRetryable = retryable;
  } catch {
    // Partial or non-JSON error bodies leave the gateway metadata absent; callers never guess retryability.
  }
}

function observeManagedRequest(data: unknown): void {
  const metadata = managedScopes.getStore();
  if (!metadata) return;
  const request = (data as { request?: ClientRequest } | undefined)?.request;
  if (!request || request.method !== "POST") return;
  const originalEmit = request.emit;
  request.emit = function (this: ClientRequest, event: string | symbol, ...args: unknown[]) {
    if (event === "response" && args[0] !== null && typeof args[0] === "object") {
      const response = args[0] as IncomingMessage;
      const status = response.statusCode;
      metadata.status = status;
      const rawHeader = response.headers[EFFECTIVE_MAX_OUTPUT_HEADER];
      const header = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
      if (status !== undefined && status >= 200 && status < 300 && typeof header === "string" && CANONICAL_DECIMAL.test(header)) {
        metadata.effectiveMaxOutputTokens = header;
      }
      if (status !== undefined && status >= 400) {
        // Read the bounded error body ourselves first so gateway code/retryable are already captured when the
        // SDK reacts (503 is cancelled by the SDK without reading its body). The SDK receives a synthetic stream
        // with the same status/headers/body; non-managed requests never enter this path.
        const chunks: Buffer[] = [];
        let length = 0;
        let body = "";
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          let pushed = false;
          const synthetic = new Readable({
            read() {
              if (pushed) return;
              pushed = true;
              if (chunks.length > 0) this.push(Buffer.concat(chunks));
              this.push(null);
            },
          });
          const wire = synthetic as unknown as {
            statusCode?: number;
            statusMessage?: string;
            headers?: IncomingMessage["headers"];
          };
          wire.statusCode = status;
          wire.statusMessage = response.statusMessage;
          wire.headers = response.headers;
          (originalEmit as (...inputs: unknown[]) => boolean).call(request, event, synthetic, ...args.slice(1));
        };
        response.on("data", chunk => {
          const bytes = Buffer.from(chunk as Uint8Array);
          if (length < MAX_ERROR_BODY_BYTES) {
            const taken = bytes.subarray(0, MAX_ERROR_BODY_BYTES - length);
            chunks.push(taken);
            length += taken.length;
            body += taken.toString("utf8");
            parseGatewayErrorBody(body, metadata);
          }
        });
        response.on("end", release);
        response.on("close", release);
        response.on("error", release);
        return true;
      }
    }
    return (originalEmit as (...inputs: unknown[]) => boolean).apply(this, [event, ...args]);
  } as ClientRequest["emit"];
}

async function executeWithManagedCapture(host: NodeHost, request: ExecuteInput, metadata: ManagedResponseMetadata): Promise<ExecuteOutcome> {
  const subscribing = active++ === 0;
  if (subscribing) httpRequests.subscribe(observeManagedRequest);
  try {
    return await managedScopes.run(metadata, () => host.executeModelNetwork(request));
  } finally {
    if (--active === 0) httpRequests.unsubscribe(observeManagedRequest);
  }
}

function delayWithAbort(delayMs: number, signal: AbortSignal): Promise<void> {
  if (delayMs <= 0) return signal.aborted ? Promise.reject(signal.reason) : Promise.resolve();
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, delayMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function executeManagedAttempts(host: NodeHost, request: ExecuteInput, state: ManagedHandleState, options: { retry?: ManagedModelRetryControl; observer?: ManagedResponseObserver }): Promise<ExecuteOutcome> {
  const retry = options.retry;
  let attempt = 1;
  let currentHandle = request.handle;
  while (true) {
    if (state.cancelled || state.controller.signal.aborted) return "cancelled";
    resetManagedResponseMetadata(state.metadata);
    state.activeHandle = currentHandle;
    let contentReceived = false;
    const attemptRequest: ExecuteInput = {
      ...request,
      handle: currentHandle,
      onFrame: chunk => {
        if (typeof chunk === "string" && chunk.length > 0) contentReceived = true;
        request.onFrame(chunk);
      },
      ...(request.onBytes === undefined ? {} : { onBytes: bytes => {
        if (bytes.byteLength > 0) contentReceived = true;
        request.onBytes!(bytes);
      } }),
    };
    try {
      const outcome = await executeWithManagedCapture(host, attemptRequest, state.metadata);
      options.observer?.(snapshotManagedResponseMetadata(state.metadata));
      return outcome;
    } catch (error) {
      options.observer?.(snapshotManagedResponseMetadata(state.metadata));
      if (state.cancelled || state.controller.signal.aborted) return "cancelled";
      const failure: ManagedModelRetryFailure = {
        ...(state.metadata.status === undefined ? {} : { status: state.metadata.status }),
        ...(managedGatewayErrorMetadata(state.metadata) === undefined ? {} : { gateway: managedGatewayErrorMetadata(state.metadata) }),
        contentReceived,
        aborted: false,
      };
      const canRetry = retry !== undefined && attempt <= retry.maxExtraRetries && retry.shouldRetry(failure);
      if (!canRetry) throw error;
      try {
        await delayWithAbort(retry.retryDelayMs(attempt), state.controller.signal);
      } catch {
        return "cancelled";
      }
      if (state.cancelled || state.controller.signal.aborted) return "cancelled";
      const nextHandle = await host.prepareModelNetwork(state.prepareInput);
      if (state.cancelled || state.controller.signal.aborted) {
        await host.cancelModelNetwork(nextHandle).catch(() => undefined);
        return "cancelled";
      }
      state.activeHandle = nextHandle;
      currentHandle = nextHandle;
      attempt += 1;
    }
  }
}

/**
 * Managed-only metadata passthrough on the project Node adapter:
 * - response header `X-Molis-Effective-Max-Output-Tokens` on success,
 * - gateway error `code`/`retryable` from the bounded JSON error body,
 * - SDK shared retry isolation for managed handles and managed retries driven by the injected
 *   managed-models.ts retry control on credential-marked agent-runtime requests.
 * Non-managed requests keep the shared channel and retry behavior unchanged.
 */
export function withManagedResponseMetadataHost(host: NodeHost, options: { retry?: ManagedModelRetryControl; observer?: ManagedResponseObserver } = {}): NodeHost {
  const handles = new WeakMap<object, ManagedHandleState>();
  return {
    ...host,
    async prepareModelNetwork(request) {
      const scopeMetadata = request.channel === "model" ? managedScopes.getStore() : undefined;
      const managedCredential = request.channel === "model" && isManagedCredentialRef(request.credentialRef);
      if (!scopeMetadata && !managedCredential) return host.prepareModelNetwork(request);
      const metadata = scopeMetadata ?? createManagedResponseMetadata();
      const handle = await host.prepareModelNetwork(request);
      handles.set(handle as object, {
        metadata,
        retry: scopeMetadata === undefined && managedCredential && options.retry !== undefined,
        prepareInput: request,
        activeHandle: handle,
        controller: new AbortController(),
        cancelled: false,
      });
      return handle;
    },
    async executeModelNetwork(request) {
      const state = handles.get(request.handle as object);
      if (!state) return host.executeModelNetwork(request);
      if (state.cancelled) return "cancelled";
      if (state.retry) return executeManagedAttempts(host, request, state, options);
      try {
        const outcome = await executeWithManagedCapture(host, request, state.metadata);
        options.observer?.(snapshotManagedResponseMetadata(state.metadata));
        return outcome;
      } catch (error) {
        options.observer?.(snapshotManagedResponseMetadata(state.metadata));
        throw error;
      }
    },
    async cancelModelNetwork(handle) {
      const state = handles.get(handle as object);
      if (!state) return host.cancelModelNetwork(handle);
      state.cancelled = true;
      state.controller.abort();
      return host.cancelModelNetwork(state.activeHandle);
    },
    async inspectModelNetwork(handle) {
      const state = handles.get(handle as object);
      if (!state) return host.inspectModelNetwork(handle);
      const inspected = await host.inspectModelNetwork(state.activeHandle);
      // Managed calls never enter the SDK's shared retry loop; managed-models.ts owns managed retries.
      return { ...inspected, retryable: false };
    },
  };
}
