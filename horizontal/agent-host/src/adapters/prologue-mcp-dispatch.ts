import { createHash } from "node:crypto";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import { isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import { ACTION_ERROR_TEXT_KEYS, ActionError, platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import { redactMcpError, type PrologueError } from "@prologue/sdk";
import type { AgentMcpOperationControl, AgentMcpServerInput, AgentMcpSourceRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { createPrologueError, isPrologueError, type ExactRef, type McpOutboundRequest, type McpRequestGuard, type EffectOrigin, type Runtime } from "@prologue/sdk";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ReviewDecisionControl } from "../review-decisions.js";
import type { DispatchGuards, PrologueStartInput } from "./prologue-node-kit.js";
import { prepareDispatchFence } from "./prologue-approvals.js";
import { isDeepStrictEqual } from "node:util";
import type { AgentSkillOwner } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { createPrologueMcpLibrary } from "./prologue-mcp.js";
import type { RoundNetwork } from "./prologue-network.js";

export type McpTransport = {
  readonly source: string;
  readonly connection: string;
  readonly control: ReviewDecisionControl;
  readonly identity?: string;
} & ({ readonly kind: "stdio" }
  | { readonly kind: "http"; readonly endpoint: string; readonly credential?: ExactRef<"credential"> });

export interface HeldMcpTool extends ReviewDecisionControl {
  readonly transport: McpTransport;
  readonly tool: string;
  readonly facts?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentMcpToolFacts;
  readonly trusted_read: boolean;
  readonly args: Readonly<Record<string, unknown>>;
  onDispatch?(): void;
}

type MatchTransport = (transport: McpTransport) => boolean;

export interface McpDispatch {
  readonly maintenance?: McpTransport;
  /** Throws once the round's conversation is offline: asked where a tool call or a resource read is sent, however long its approval waited. */
  assertNetwork?(): void;
  tool?(tool: string, args: Readonly<Record<string, unknown>>, matches: MatchTransport): HeldMcpTool | undefined;
  read?(matches: MatchTransport): McpTransport | undefined;
}

const transportReads = new Set(["resources/read", "resources/list", "prompts/get", "prompts/list"]);

const maintenance = new Set(["initialize", "notifications/initialized", "tools/list", "resources/list", "prompts/list", "ping"]);

const denied = () => Object.assign(createPrologueError("EFFECT_NOT_AUTHORIZED", "MCP dispatch authority expired"), { text_key: "common.error.forbidden" });

function resolveRequest(
  transport: McpTransport,
  guard: ReturnType<DispatchGuards["getStore"]>,
  request: McpOutboundRequest,
): { readonly control: ReviewDecisionControl; readonly tool?: HeldMcpTool } {
  const dispatch = guard?.mcp;
  const matches: MatchTransport = candidate => candidate === transport;
  if (request.method === "tools/call") {
    if (!request.tool) throw denied();
    const tool = dispatch?.tool?.(request.tool.name, request.tool.arguments, matches);
    if (!tool || tool.transport !== transport) throw denied();
    return { control: tool, tool };
  }
  const owner = dispatch?.maintenance;
  if (owner === transport && maintenance.has(request.method)) return { control: owner.control };
  const read = transportReads.has(request.method) ? dispatch?.read?.(matches) : undefined;
  if (read === transport) return { control: read.control };
  throw denied();
}

function current(guard: ReturnType<DispatchGuards["getStore"]>, control: ReviewDecisionControl) {
  requireSynchronous(guard?.assertCurrent());
  requireSynchronous(control.assertCurrent());
}

/** Preserve SDK cancellation / authorization / reconciliation codes across App refusals. */
function dispatchRefusal(error: unknown) {
  if (isPrologueError(error) && ["CANCELLED", "EFFECT_NOT_AUTHORIZED", "EFFECT_RECONCILE_REQUIRED"].includes(error.code)) return error;
  return denied();
}

/**
 * First-class SDK `McpRequestGuard` binding Molis Work's per-call dispatch authority directly to
 * each stdio or HTTP MCP transport without wire-level JSON-RPC re-parsing or Host monkey-patching.
 */
export function createMcpRequestGuard(transport: McpTransport, guards: DispatchGuards): McpRequestGuard {
  return {
    async authorizeRequest(request) {
      const guard = guards.getStore();
      const { control, tool } = resolveRequest(transport, guard, request);
      const assertCurrent = () => current(guard, control);
      // Only what the round sends: keeping a connection up is the library's own, and carries nothing of the round.
      const assertNetwork = () => { if (tool || transportReads.has(request.method)) guard?.mcp?.assertNetwork?.(); };
      let notified = false;
      const notifyDispatched = () => {
        if (notified) return;
        notified = true;
        tool?.onDispatch?.();
      };
      try {
        await prepareDispatchFence(guard);
        await control.beforeEffect();
        assertCurrent(); assertNetwork();
      } catch (error) {
        throw dispatchRefusal(error);
      }
      return {
        assertCurrent: () => {
          try { assertCurrent(); assertNetwork(); }
          catch (error) { throw dispatchRefusal(error); }
        },
        ...(tool?.onDispatch ? { onDispatched: notifyDispatched } : {}),
        ...(request.method === "tools/call"
          ? { assertResultCurrent: () => { notifyDispatched(); assertCurrent(); } }
          : {}),
      };
    },
  };
}

interface Call {
  readonly name: string;
  readonly origin: EffectOrigin;
  readonly held: HeldMcpTool;
  effect?: ExactRef<"effect">;
  used: boolean;
}

/** One round's original tool and source references. A reviewed tool is consumed once by the original SDK transport. */
export function roundMcp(runtime: Runtime, library: ReturnType<typeof createPrologueMcpLibrary>, owner: AgentSkillOwner, input: PrologueStartInput, network: Pick<RoundNetwork, "assertOpen">) {
  const refs = new Map(input.mcp_tools?.map(ref => [`mcp:${mcpConnectionId(ref)}/${ref.tool}`, ref]));
  const sources = new Map([...(input.mcp_tools ?? []), ...(input.mcp_sources ?? [])].map(ref => [mcpConnectionId(ref), ref]));
  const calls = new Map<string, Call>(), readers = new Map<string, McpTransport>();
  const dispatch: McpDispatch = {
    assertNetwork: () => network.assertOpen(input.session_id),
    tool(name, args, matches) {
      const choices = [...calls.values()].filter(call => !call.used && call.held.tool === name && matches(call.held.transport)
        && isDeepStrictEqual(call.held.args, args)
        && call.effect && runtime.effects.get(call.effect)?.state === "dispatching");
      if (choices.length !== 1) return undefined;
      const call = choices[0]!, held = call.held;
      call.used = true;
      return held;
    },
    read(matches) {
      const possible = [...readers.values()].filter(matches);
      return possible.length === 1 ? possible[0] : undefined;
    },
  };

  return {
    dispatch,
    async prepare(origin: EffectOrigin | undefined, name: string, args: unknown) {
      if (name === "read-mcp-resource") {
        const connection = args && typeof args === "object" && "connection" in args ? args.connection : undefined;
        const source = typeof connection === "string" ? sources.get(connection) : undefined;
        if (!source) throw new Error("MCP source not selected for this run");
        const transport = await library.holdTransport(owner, source);
        await transport.control.beforeEffect(); transport.control.assertCurrent();
        readers.set(transport.connection, transport);
        return;
      }
      if (!name.startsWith("mcp:")) return;
      const ref = refs.get(name), key = origin?.toolCall;
      if (!ref || !key || !origin?.run || origin.session !== input.session_id || !args || typeof args !== "object" || Array.isArray(args)) {
        throw new Error("MCP tool not selected or call unavailable");
      }
      if (calls.has(key)) throw new Error("MCP call ID already in use");
      const held = await library.holdTool(owner, ref, args as Record<string, unknown>);
      // A role that may not change anything calls only what the person trusts to read now (D-22), checked at each call.
      if (input.provenance.frozen.execution !== "operate" && !held.trusted_read) throw new Error("This role may only call trusted read-only MCP tools");
      await held.beforeEffect(); held.assertCurrent();
      calls.set(key, { name, origin, held, used: false });
      return held.trusted_read;
    },
    approval(effect: ExactRef<"effect">, origin: EffectOrigin | undefined, name: string, args: unknown) {
      const call = origin?.toolCall && calls.get(origin.toolCall);
      if (!call || call.name !== name || call.origin.run !== origin?.run || call.origin.session !== origin?.session
        || !isDeepStrictEqual(args, call.held.args) || call.effect && call.effect.id !== effect.id) return undefined;
      call.effect = effect;
      return call.held;
    },
    release(callId: string) { calls.delete(callId); },
  };
}

export type RoundMcp = ReturnType<typeof roundMcp>;

export type HostMcpConnection = string | { credentialRef?: string; revision: string;
  /** The header this account's credential is sent in as it is, instead of as a bearer token. */
  credentialHeader?: string;
  /** A credential change may refresh this transport, a different source must not. */
  identity?: string;
  assertSourceCurrent?: () => void;
  /** Trusted synchronous check of this resolution's original source; never saved in SDK configuration. */
  assertCurrent?: () => void } | null;
export type McpControl = ReviewDecisionControl & { signal?: AbortSignal };
export type SaveMcpConnection = (input: { label: string; endpoint: string; secret: string }, assertCurrent: () => void) => Promise<{ connection_id: string; discard(): void | Promise<void>; assertCurrent?(): void }>;

function mcpCancelledError(message = "MCP operation cancelled."): ActionError {
  return new ActionError("actions.cancelled", message, { text_key: "common.error.cancelled" });
}

export function cancelledFromSignal(signal?: AbortSignal, fallbackMessage = "MCP operation cancelled."): ActionError {
  const reason = signal?.reason;
  if (reason instanceof ActionError) return reason;
  return mcpCancelledError(fallbackMessage);
}

function isMcpCancellationError(error: unknown): boolean {
  if (isPrologueError(error) && error.code === "CANCELLED") return true;
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError";
}

export type McpFailure = Pick<ActionError, "code" | "text_key" | "text_args">;

export function mcpFailure(error: unknown): Error {
  if (error instanceof ActionError) return new ActionError(error.code, redactMcpError(error), {
    kind: error.kind, details: error.details, recovery: error.recovery,
    text_key: error.text_key ?? ACTION_ERROR_TEXT_KEYS[error.kind ?? platformErrorKind(error.code) ?? "internal"], text_args: error.text_args,
  });
  if (isMcpCancellationError(error)) return mcpCancelledError();
  if (isPrologueError(error)) {
    const key = Object.hasOwn(PROLOGUE_MCP_TEXT_KEYS, error.code)
      ? PROLOGUE_MCP_TEXT_KEYS[error.code as keyof typeof PROLOGUE_MCP_TEXT_KEYS]
      : "common.error.upstream";
    return agentErrors.mcp_refused(`MCP operation failed (${error.code})`, { key });
  }
  return new Error(redactMcpError(error));
}

/** Maps non-cancellation Prologue SDK refusals to full shared refusal keys so localized UI never shows raw English 400 prose (Decision 97). */
const PROLOGUE_MCP_TEXT_KEYS = {
  EFFECT_NOT_AUTHORIZED: "common.error.forbidden",
  POLICY_DENIED: "common.error.forbidden",
  NETWORK_TARGET_DENIED: "common.error.forbidden",
  NETWORK_CHANNEL_DENIED: "common.error.forbidden",
  COMMAND_DENIED: "common.error.forbidden",
  ROOT_PATH_DENIED: "common.error.forbidden",
  ROOT_PATH_PROTECTED: "common.error.forbidden",
  MCP_AUTH_REDIRECT_DENIED: "common.error.forbidden",
  MCP_AUTH_FAILED: "common.service.reauth-required",
  MCP_AUTH_STATE_MISMATCH: "common.service.reauth-required",
  NETWORK_CREDENTIAL_ORIGIN_MISMATCH: "common.service.reauth-required",
  CREDENTIAL_USE_TOKEN_EXPIRED: "common.service.reauth-required",
  CREDENTIAL_USE_TOKEN_SPENT: "common.service.reauth-required",
  TOOL_TIMEOUT: "common.error.timeout",
  LEASE_WAIT_TIMEOUT: "common.error.timeout",
  MCP_NOT_CONNECTED: "common.error.unavailable",
  MCP_NOT_REATTACHED: "common.error.unavailable",
  HOST_TRANSPORT_UNAVAILABLE: "common.error.unavailable",
  STORAGE_UNAVAILABLE: "common.error.unavailable",
  NETWORK_RESOLVE_FAILED: "common.error.unavailable",
  STORAGE_CONFLICT: "common.error.conflict",
  MCP_RESOURCE_TOO_LARGE: "common.error.too-large",
  EFFECT_RECONCILE_REQUIRED: "common.service.unknown",
  STORAGE_RECONCILE_REQUIRED: "common.service.unknown",
  STORAGE_KEY_INVALID: "common.error.invalid",
  MCP_PROMPT_ARGUMENTS_INVALID: "common.error.invalid",
} as const satisfies Partial<Record<PrologueError["code"], string>>;

/** Preserves SDK `CANCELLED` across Prologue dispatch and collection write guards, which only forward Prologue codes. */
export function sdkDispatchControl(control: ReviewDecisionControl): ReviewDecisionControl {
  const toSdkError = (error: unknown): never => {
    if (error instanceof ActionError && error.code === "actions.cancelled") {
      throw createPrologueError("CANCELLED", "MCP operation cancelled");
    }
    throw error;
  };
  return {
    assertCurrent() {
      try { control.assertCurrent(); }
      catch (error) { toSdkError(error); }
    },
    async beforeEffect() {
      try { await control.beforeEffect(); }
      catch (error) { toSdkError(error); }
    },
  };
}

export function operationControl(options?: AgentMcpOperationControl, signal = options?.signal): McpControl {
  const assertCurrent = () => {
    if (signal?.aborted) throw cancelledFromSignal(signal);
    if (options?.signal?.aborted) throw cancelledFromSignal(options.signal);
    requireSynchronous(options?.assertCurrent?.());
  };
  return { signal, assertCurrent, beforeEffect: async () => { assertCurrent(); await options?.beforeDispatch?.(); assertCurrent(); } };
}
export const KIND = "molis-mcp";
/** The project MCP configurations: one App collection of header-only records (no secret goes in a header). */
export function configurations(runtime: Runtime) {
  if (!runtime.collections.list().some(one => one.id === KIND)) runtime.collections.register({ id: KIND, sensitivity: "header-only" });
  return runtime.collections.open(KIND);
}
/** Writes a configuration at the version it was read at (`0`: it must not exist yet). */
export const saveConfiguration = (runtime: Runtime, id: string, expectedVersion: number, header: Readonly<Record<string, unknown>>) =>
  expectedVersion === 0 ? configurations(runtime).create({ id, header }) : configurations(runtime).update({ id, expectedVersion, header });
/** Each configuration has a distinct SDK connection identity; old calls cannot target a replacement. */
export const mcpConnectionId = (ref: AgentMcpSourceRef) => `${ref.server}@${ref.configuration_version}`;
/**
 * A tool's shape as chosen, so a tool whose shape changed is chosen again. The earlier package's fingerprint covered the
 * tool's input shape alone (after its own annotation normalization; the tool's name was matched beside it); this one covers
 * the name and the input shape as the service declares it now (the package keeps it verbatim), with keys sorted so their
 * order never counts.
 */
export const mcpToolVersion = (tool: { readonly name: string; readonly inputShape: unknown }) =>
  createHash("sha256").update(canonicalJsonText({ name: tool.name, input: tool.inputShape }, "null")).digest("hex");
export interface Saved extends Omit<AgentMcpServerInput, "auth" | "expected_version">, AgentSkillOwner {
  id: string; credential_ref?: ExactRef<"credential">; auth_connection_id?: string; removed?: boolean;
  /** Canonical HTTP URL used for dispatch and credential binding. `endpoint` is the person's spelling. */
  endpoint_url?: string;
}
export const sameOwner = (a: AgentSkillOwner, b: AgentSkillOwner) => a.project_id === b.project_id && a.plugin_id === b.plugin_id;
export function mcpText(value: unknown, key: string, max?: number) {
  if (typeof value !== "string" || !value.trim() || (max !== undefined && value.length > max) || /[\x00\r\n]/.test(value)) throw agentErrors.mcp_refused("Invalid MCP configuration field", { key });
  return value.trim();
}
export function canonicalEndpoint(value: string) {
  const url = new URL(value);
  // Decision 90, C-02: credential-shaped query keys only make the address validation stricter.
  if (url.username || url.password || url.hash || [...url.searchParams.keys()].some(key => /^(auth|authorization|password|secret|token|access_token|refresh_token|api[_-]?key)$/i.test(key))) throw agentErrors.mcp_refused("MCP endpoint contains credentials or a fragment", { key: "workbench.agent-host.error.service-address-auth" });
  if (url.protocol !== "https:" && !isLoopbackHttpUrl(url)) throw agentErrors.mcp_refused("Non-loopback MCP endpoints require HTTPS", { key: "workbench.agent-host.error.service-https" });
  return url.toString();
}
