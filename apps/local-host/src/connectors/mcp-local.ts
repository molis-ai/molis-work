import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { type StdioServerParameters, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { safeParse, type AnySchema, type SchemaOutput } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import type { RequestOptions } from "@modelcontextprotocol/sdk/shared/protocol.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  ErrorCode,
  type JSONRPCMessage,
  McpError,
  type RequestId,
  isJSONRPCErrorResponse,
  isJSONRPCRequest,
  isJSONRPCResultResponse,
} from "@modelcontextprotocol/sdk/types.js";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { inheritableEnvironment, isStartupCodeVariable } from "@molis-ai/molis-work-contracts/platform/local-process";
import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { LOCAL_SEARCH_PATH_SYNTAX } from "@molis-ai/molis-work-service-runtime-host";
import { PRODUCT_VERSION } from "../product-version.js";
import type { StdioMcpLaunch } from "../stdio-mcp-launch.js";
import { forgetMcpProcessGroup, rememberMcpProcessGroup } from "./mcp-process-groups.js";
import {
  type ConnectorActivation,
  type ConnectorSetupPlan,
  activateConnectorConnection,
  startConnectorSetupSubmission,
} from "./oauth-authorization.js";
import {
  CUSTOM_MCP_SERVICE,
  type ConnectorProtocolConfiguration,
  type LocalMcpSetupInput,
  connectorProtocolSecrets,
  withConnectorConnections,
  withConnectorRequest,
} from "./store.js";

// ---------------------------------------------------------------------------
// ConnectorMcpClient (unbounded ordinary request/reply over public Transport)
// ---------------------------------------------------------------------------

type Pending = { answer(message: JSONRPCMessage): void; reject(error: Error): void };

/**
 * The SDK always arms a cancellation timer in Protocol.request. For ordinary request/reply exchanges,
 * use its public transport directly and validate the reply with the schema supplied by Client.
 */
export class ConnectorMcpClient extends Client {
  readonly #pending = new Map<RequestId, Pending>();

  override connect(transport: Transport, options?: RequestOptions): Promise<void> {
    const bridge: Transport = {
      start: () => transport.start(), send: (message, extra) => transport.send(message, extra), close: () => transport.close(),
      get sessionId() { return transport.sessionId; },
      setProtocolVersion: version => transport.setProtocolVersion?.(version),
    };
    const received = transport.onmessage, closed = transport.onclose, failed = transport.onerror;
    transport.onmessage = (message, extra) => {
      received?.(message, extra);
      const pending = (isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)) && message.id !== undefined && this.#pending.get(message.id);
      if (pending) pending.answer(message);
      else bridge.onmessage?.(message, extra);
    };
    transport.onclose = () => {
      closed?.();
      for (const pending of this.#pending.values()) pending.reject(McpError.fromError(ErrorCode.ConnectionClosed, "Connection closed"));
      bridge.onclose?.();
    };
    transport.onerror = error => { failed?.(error); bridge.onerror?.(error); };
    return super.connect(bridge, options);
  }

  override async request<T extends AnySchema>(request: Parameters<Client["request"]>[0], schema: T, options?: RequestOptions): Promise<SchemaOutput<T>> {
    if (Object.keys(options ?? {}).some(key => key !== "signal")) return super.request(request, schema, options);
    const transport = this.transport, signal = options?.signal;
    if (!transport) return Promise.reject(McpError.fromError(ErrorCode.ConnectionClosed, "Connection closed"));
    signal?.throwIfAborted();
    const id = randomUUID();
    return new Promise<SchemaOutput<T>>((resolve, reject) => {
      const clear = () => { this.#pending.delete(id); signal?.removeEventListener("abort", cancel); };
      const cancel = () => {
        clear();
        reject(signal?.reason);
        void this.notification({ method: "notifications/cancelled", params: { requestId: id } }).catch(() => {});
      };
      this.#pending.set(id, {
        answer: message => {
          clear();
          if (isJSONRPCErrorResponse(message)) {
            reject(McpError.fromError(message.error.code, "MCP request failed", message.error.data));
          } else if (isJSONRPCResultResponse(message)) {
            try {
              const result = safeParse(schema, message.result);
              if (result.success) resolve(result.data);
              else reject(result.error);
            } catch (error) { reject(error); }
          }
        },
        reject: error => { clear(); reject(error); },
      });
      signal?.addEventListener("abort", cancel, { once: true });
      // R8: MCP's JSON-RPC wire version.
      try { void transport.send({ ...request, jsonrpc: "2.0", id }).catch(error => { clear(); reject(error); }); }
      catch (error) { clear(); reject(error); }
    });
  }
}

// ---------------------------------------------------------------------------
// MCP tool/resource inspection
// ---------------------------------------------------------------------------

type Tools = Awaited<ReturnType<Client["listTools"]>>["tools"];
type Resources = Awaited<ReturnType<Client["listResources"]>>["resources"];
export type McpInspection = { tools: Tools; resources: Resources };

async function collectMcpPages<T>(fetchPage: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>, message: string): Promise<T[]> {
  const collected: T[] = [];
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    const page = await fetchPage(cursor);
    collected.push(...page.items);
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw connectorErrors["connector.mcp.provider"](message, { key: "common.error.invalid" });
    if (cursor) seen.add(cursor);
  } while (cursor);
  return collected;
}

export async function inspectMcpClient(client: Client, signal?: AbortSignal): Promise<McpInspection> {
  const capabilities = client.getServerCapabilities();
  const tools = capabilities?.tools
    ? await collectMcpPages(async cursor => { const page = await client.listTools(cursor ? { cursor } : undefined, { signal }); return { items: page.tools, nextCursor: page.nextCursor }; }, "Repeated MCP tool cursor")
    : [];
  const resources = capabilities?.resources
    ? await collectMcpPages(async cursor => { const page = await client.listResources(cursor ? { cursor } : undefined, { signal }); return { items: page.resources, nextCursor: page.nextCursor }; }, "Repeated MCP resource cursor")
    : [];
  return { tools, resources };
}

// ---------------------------------------------------------------------------
// Process-group stdio transport (C-06, C-09)
// ---------------------------------------------------------------------------

const STDIO_GRACE_MS = 2_000;

/** A declared variable on C-06's block list, named so the person knows which one to take out and why. */
export const startupCodeVariableRefused = (name: string) => connectorErrors["connector.mcp.configuration"]("Disallowed startup environment variable", { key: "workbench.settings-connector-local.error.startup-code-variable", args: { name } }, { variable: name });
const groups = process.platform !== "win32";
const pause = () => new Promise<void>(resolve => setTimeout(resolve, STDIO_GRACE_MS).unref());

function running(child: ChildProcess, pid: number): boolean {
  if (!groups) return child.exitCode === null && child.signalCode === null;
  try { process.kill(-pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

function signal(child: ChildProcess, pid: number, name: NodeJS.Signals): void {
  try { if (groups) process.kill(-pid, name); else child.kill(name); } catch { /* already gone */ }
}

/** Local MCP stdio transport with C-06 env filtering, POSIX process-group isolation, and Home ledger crash cleanup (C-09). */
export class McpProcessGroupTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  readonly stderr = new PassThrough();
  private child?: ChildProcess;
  private started?: ChildProcess;
  private readonly buffer = new ReadBuffer();
  private recorded: Promise<void> = Promise.resolve();

  constructor(private readonly parameters: StdioServerParameters, private readonly home?: string) {}

  get pid(): number | null { return this.started?.pid ?? null; }

  start(): Promise<void> {
    if (this.started) throw connectorErrors["connector.mcp.provider"]("MCP stdio transport already started", { key: "common.error.invalid" });
    const declared = Object.keys(this.parameters.env ?? {}).find(isStartupCodeVariable);
    if (declared) return Promise.reject(startupCodeVariableRefused(declared));
    return new Promise((resolve, reject) => {
      const child = spawn(this.parameters.command, this.parameters.args ?? [], { env: { ...inheritableEnvironment(getDefaultEnvironment(), LOCAL_SEARCH_PATH_SYNTAX), ...this.parameters.env },
        cwd: this.parameters.cwd, stdio: ["pipe", "pipe", "pipe"], shell: false, detached: groups, windowsHide: true });
      this.child = child;
      this.started = child;
      child.on("error", error => { reject(error); this.onerror?.(error); });
      child.on("spawn", () => {
        if (groups && this.home && child.pid !== undefined)
          this.recorded = rememberMcpProcessGroup(this.home, { pid: child.pid, command: this.parameters.command, args: [...this.parameters.args ?? []] });
        resolve();
      });
      child.on("close", () => {
        if (this.child === child) this.child = undefined;
        this.onclose?.();
      });
      child.stdin?.on("error", error => this.onerror?.(error));
      child.stdout?.on("error", error => this.onerror?.(error));
      child.stdout?.on("data", (chunk: Buffer) => {
        this.buffer.append(chunk);
        for (;;) {
          let message: JSONRPCMessage | null;
          try { message = this.buffer.readMessage(); }
          catch (error) { this.onerror?.(error as Error); continue; }
          if (!message) break;
          this.onmessage?.(message);
        }
      });
      child.stderr?.pipe(this.stderr);
    });
  }

  send(message: JSONRPCMessage): Promise<void> {
    const stdin = this.child?.stdin;
    if (!stdin) return Promise.reject(new Error("Not connected"));
    return new Promise(resolve => { if (stdin.write(serializeMessage(message))) resolve(); else stdin.once("drain", () => resolve()); });
  }

  async close(): Promise<void> {
    const child = this.started;
    this.child = undefined;
    this.started = undefined;
    this.buffer.clear();
    const pid = child?.pid;
    if (!child || pid === undefined) return;
    try { await this.end(child, pid); }
    finally { if (groups && this.home) { await this.recorded; await forgetMcpProcessGroup(this.home, pid); } }
  }

  private async end(child: ChildProcess, pid: number): Promise<void> {
    const gone = () => child.exitCode !== null || child.signalCode !== null;
    const exited = gone() ? Promise.resolve() : new Promise<void>(resolve => child.once("exit", () => resolve()));
    const settle = () => Promise.race([exited, pause()]);
    try { child.stdin?.end(); } catch { /* already closed */ }
    await settle();
    if (!running(child, pid)) return;
    const left = gone();
    signal(child, pid, "SIGTERM");
    await (left ? pause() : settle());
    if (running(child, pid)) signal(child, pid, "SIGKILL");
  }
}

// ---------------------------------------------------------------------------
// Dispatch tracking, local MCP launch validation, client open/use & setup
// ---------------------------------------------------------------------------

export interface LocalMcpLaunch {
  executable: string;
  args: string[];
  cwd: string;
  environment_names: string[];
}
export interface LocalMcpConfiguration extends ConnectorProtocolConfiguration {
  protocol: "mcp";
  transport: "stdio";
  mode: "none" | "environment";
  displayName: string;
  launch: LocalMcpLaunch;
}

const localMcpInvalid = () => connectorErrors["connector.mcp.configuration"]("Invalid local MCP launch configuration", { key: "workbench.connectors.error.local-invalid" });
const programMissing = () => connectorErrors["connector.mcp.configuration"]("Local MCP executable not found", { key: "workbench.settings-connector-local.error.program-missing" }, { missing: "program" });
const platformEnvironment = new Set(["PATH", "SHELL"]);
// Refuse whole runtime environment families (C-06).
const runtimeFamilyEnvironment = /^(?:CLASSPATH|JAVA_.*|JDK_.*|PYTHON.*|PERL.*|RUBY.*|NODE_.*|DOTNET_.*|PHP.*|LUA_.*|NPM_CONFIG_.*)$/u;

export function businessMcpRequestId(message: unknown): RequestId | undefined {
  if (isJSONRPCRequest(message) && (message.method === "tools/call" || message.method === "resources/read")) return message.id;
}

export function trackMcpDispatch(onDispatch?: () => void) {
  let id: RequestId | undefined, reply: { code?: number } | undefined;
  return {
    dispatched: () => id !== undefined,
    answered: () => reply !== undefined,
    refusal: () => reply?.code,
    send(requestId: RequestId) {
      if (id !== undefined) throw connectorErrors["connector.mcp.provider"]("MCP tool call was already dispatched", { key: "common.service.unknown" });
      id = requestId;
      onDispatch?.();
    },
    observe(message: unknown) {
      if (id === undefined || reply) return;
      if (isJSONRPCErrorResponse(message) && message.id === id) reply = { code: message.error.code };
      else if (isJSONRPCResultResponse(message) && message.id === id) reply = {};
    },
  };
}

export type McpDispatch = ReturnType<typeof trackMcpDispatch>;
export interface McpDispatchWatch { assertCurrent?(): void; dispatch?: McpDispatch }

export function watchMcpReplies(transport: Transport, current: () => McpDispatchWatch): void {
  const original = transport.onmessage;
  transport.onmessage = (message, extra) => { current().dispatch?.observe(message); original?.(message, extra); };
}

/** Check the operation's authority immediately before the existing transport writes a business request to its pipe. */
export function watchMcpStdioDispatch(transport: Transport, current: () => McpDispatchWatch): void {
  watchMcpReplies(transport, current);
  const send = transport.send.bind(transport);
  transport.send = async (message, options) => {
    const id = businessMcpRequestId(message);
    if (id !== undefined) {
      const operation = current();
      requireSynchronous(operation.assertCurrent?.());
      operation.dispatch?.send(id);
    }
    return send(message, options);
  };
}

/** Persist canonical paths, so a later symlink change cannot redirect a previously selected launch. */
export function validateLocalMcpLaunch(input: LocalMcpLaunch): LocalMcpLaunch {
  if (!isAbsolute(input.executable) || !isAbsolute(input.cwd) || input.args.length > 64 || input.args.some(arg => typeof arg !== "string" || arg.length > 8192 || arg.includes("\0"))) throw localMcpInvalid();
  if (input.environment_names.length > 32 || new Set(input.environment_names).size !== input.environment_names.length || input.environment_names.some(name => !/^[A-Z_][A-Z0-9_]{0,99}$/u.test(name) || platformEnvironment.has(name))) throw localMcpInvalid();
  const startupCode = input.environment_names.find(isStartupCodeVariable);
  if (startupCode) throw startupCodeVariableRefused(startupCode);
  if (input.environment_names.some(name => runtimeFamilyEnvironment.test(name))) throw localMcpInvalid();
  let executable: string;
  try { executable = realpathSync(input.executable); } catch { throw programMissing(); }
  try {
    const cwd = realpathSync(input.cwd);
    if (!statSync(executable).isFile() || !statSync(cwd).isDirectory()) throw localMcpInvalid();
    accessSync(executable, constants.X_OK);
    return { executable, cwd, args: [...input.args], environment_names: [...input.environment_names] };
  } catch { throw localMcpInvalid(); }
}

/** Values are accepted only by the protected form and kept in the existing secret owner. */
export function localMcpEnvironment(launch: LocalMcpLaunch, values: Record<string, string>): Record<string, string> {
  if (Object.keys(values).length !== launch.environment_names.length || launch.environment_names.some(name => typeof values[name] !== "string" || !values[name] || values[name].includes("\0") || values[name].length > 65536)) throw localMcpInvalid();
  return Object.fromEntries(launch.environment_names.map(name => [name, values[name]!]));
}

export async function openLocalMcpClient(home: string, config: LocalMcpConfiguration, environment: Record<string, string>, current: () => McpDispatchWatch,
  signal?: AbortSignal): Promise<Client> {
  const launch = validateLocalMcpLaunch(config.launch);
  if (launch.executable !== config.launch.executable || launch.cwd !== config.launch.cwd) throw localMcpInvalid();
  const values = localMcpEnvironment(launch, environment);
  const client = new ConnectorMcpClient({ name: "molis-work", version: PRODUCT_VERSION }, { capabilities: {} });
  const transport = new McpProcessGroupTransport({ command: launch.executable, args: launch.args, cwd: launch.cwd, env: values, stderr: "pipe" }, home);
  watchMcpStdioDispatch(transport, current);
  transport.stderr?.on("data", () => undefined);
  const abort = () => { void client.close().catch(() => {}); };
  try {
    signal?.throwIfAborted();
    requireSynchronous(current().assertCurrent?.());
    signal?.addEventListener("abort", abort, { once: true });
    await client.connect(transport, { signal });
    return client;
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  } finally { signal?.removeEventListener("abort", abort); }
}

export async function useLocalMcpClient<T>(home: string, config: LocalMcpConfiguration, environment: Record<string, string>,
  options: { signal?: AbortSignal; beforeDispatch?(): void | Promise<void>; assertCurrent?(): void; dispatch?: McpDispatch }, run: (client: Client) => Promise<T>): Promise<{ result: T }> {
  await options.beforeDispatch?.();
  options.signal?.throwIfAborted();
  const client = await openLocalMcpClient(home, config, environment, () => options, options.signal);
  try {
    await options.beforeDispatch?.(); options.signal?.throwIfAborted();
    const result = await run(client);
    await options.beforeDispatch?.(); options.signal?.throwIfAborted();
    return { result };
  } finally { await client.close().catch(() => {}); }
}

/** The saved environment of a local MCP connection, and a check that the connection is still enabled and unchanged since `revision`. */
export function localMcpConnectionState(home: string, config: LocalMcpConfiguration) {
  const revision = withConnectorConnections(home, store => store.require(config.connectionId), "required").updated_at;
  const raw = connectorProtocolSecrets(home, config.connectionId).get("environment");
  const environment: Record<string, string> = raw ? JSON.parse(raw) : {};
  return { revision, environment, check() {
    const current = withConnectorConnections(home, store => store.require(config.connectionId), "required");
    if (!current.enabled || current.disconnected_at || current.updated_at !== revision) throw connectorErrors["connector.mcp.disconnected"]("Local MCP connection disabled or changed", { key: "workbench.connectors.error.changed" });
  } };
}

export type LocalMcpSetup = Omit<LocalMcpSetupInput, "display_name" | "connection_id">;

/** Preparation validates the exact plan without starting the selected program. */
export function localMcpSetupPlan(home: string, input: LocalMcpSetupInput): ConnectorSetupPlan {
  if (!input.display_name.trim()) throw connectorErrors["connector.mcp.configuration"]("Missing connection name", { key: "workbench.connectors.error.name-required" });
  const launch = validateLocalMcpLaunch({ executable: input.source.executable, args: input.args, cwd: input.cwd, environment_names: input.environment_names });
  const previous = input.connection_id ? withConnectorConnections(home, store => store.require(input.connection_id!, CUSTOM_MCP_SERVICE), "required") : undefined;
  if (previous && previous.auth_method !== "mcp") throw connectorErrors["connector.connection.invalid"]("Cannot replace a non-MCP connection with a local MCP server", { key: "workbench.connectors.error.local-new" });
  return { service_id: CUSTOM_MCP_SERVICE, method: "mcp", display_name: input.display_name.trim(), transport: "stdio",
    ...(previous ? { connection_id: previous.connection_id } : {}),
    local_setup: { source: { kind: "executable", executable: launch.executable }, args: launch.args, cwd: launch.cwd, environment_names: launch.environment_names } };
}

/** Called by the protected setup owner, after its concrete execution plan is authorized. */
export async function connectLocalMcp(home: string, input: { displayName: string; launch: LocalMcpLaunch;
  environment: Record<string, string>; connectionId?: string; expectedRevision?: string; setupId?: string },
  options: { signal?: AbortSignal; beforeDispatch(): void | Promise<void>; submission?: ReturnType<typeof startConnectorSetupSubmission> }) {
  if (!input.displayName.trim()) throw connectorErrors["connector.mcp.configuration"]("Missing connection name", { key: "workbench.connectors.error.name-required" });
  const launch = validateLocalMcpLaunch(input.launch), environment = localMcpEnvironment(launch, input.environment);
  const id = input.connectionId ?? randomUUID();
  const previous = withConnectorConnections(home, store => store.get(id), true);
  if (previous?.updated_at !== input.expectedRevision || Boolean(input.connectionId) !== Boolean(previous) || previous && (previous.service_id !== CUSTOM_MCP_SERVICE || previous.auth_method !== "mcp")) throw connectorErrors["connector.connection.invalid"]("Original connection changed during local MCP setup", { key: "workbench.connectors.error.setup-changed" });
  const pending = options.submission ?? startConnectorSetupSubmission(home, input.setupId, { service_id: CUSTOM_MCP_SERVICE, method: "mcp", display_name: input.displayName.trim(),
    ...(input.connectionId ? { connection_id: input.connectionId } : {}), transport: "stdio", local_launch: launch });
  const config: LocalMcpConfiguration = { connectionId: id, serviceId: CUSTOM_MCP_SERVICE, protocol: "mcp", transport: "stdio", displayName: input.displayName.trim(),
    mode: launch.environment_names.length ? "environment" : "none", launch };
  const current = async () => {
    await options.beforeDispatch(); options.signal?.throwIfAborted(); pending?.assertCurrent();
    if (withConnectorConnections(home, store => store.get(id), true)?.updated_at !== previous?.updated_at) throw connectorErrors["connector.connection.invalid"]("Original connection changed during local MCP setup", { key: "workbench.connectors.error.setup-changed" });
  };
  try {
    const inspection = await withConnectorRequest(home, id, options.signal, signal => useLocalMcpClient(home, config, environment, { signal, beforeDispatch: current }, client => inspectMcpClient(client, signal)));
    await current();
    const reference = connectorProtocolSecrets(home, id).reference("environment");
    const completion: ConnectorActivation = { kind: "mcp", target: { connectionId: id, expectedRevision: previous?.updated_at }, protocol: config,
      input: { connectionId: id, serviceId: CUSTOM_MCP_SERVICE, displayName: config.displayName, transport: "stdio", credentialRef: launch.environment_names.length ? reference : null },
      credentials: { [reference]: launch.environment_names.length ? JSON.stringify(environment) : null } };
    const status = pending ? pending.submit(completion) : { status: "connected" as const, connection: activateConnectorConnection(home, completion) };
    return { connectionId: id, ...status, ...inspection.result };
  } catch (error) {
    pending?.fail();
    if (error instanceof ActionError) throw error;
    if (options.signal?.aborted) throw options.signal.reason;
    throw connectorErrors["connector.mcp.provider"]("Local MCP startup or discovery failed", { key: "workbench.connectors.error.local-failed" });
  }
}

export interface StdioChildRunControl {
  signal?: AbortSignal;
  beforeDispatch?(): void | Promise<void>;
  assertCurrent?(): void;
  dispatch?: McpDispatch;
  checkActive?: () => void;
}

/** Starts a declared local stdio MCP server as a child process with its own ledger entry and cleanup. */
export async function openStdioMcpChild(home: string, launch: StdioMcpLaunch, stdioTransport: ((parameters: StdioServerParameters) => Transport) | undefined, watch: () => McpDispatchWatch,
  use: StdioChildRunControl): Promise<{ client: Client; close(): Promise<void>; pushChannel(): number }> {
  const client = new ConnectorMcpClient({ name: "molis-work", version: PRODUCT_VERSION }, { capabilities: {} });
  const close = async () => {
    await client.close().catch(() => {});
    launch.cleanup();
  };
  const abort = () => { void client.close().catch(() => {}); };
  try {
    const parameters: StdioServerParameters = { command: launch.command, args: launch.args, env: launch.env, cwd: launch.cwd, stderr: "pipe" };
    const transport = stdioTransport ? stdioTransport(parameters) : new McpProcessGroupTransport(parameters, home);
    watchMcpStdioDispatch(transport, watch);
    (transport as { stderr?: { on?(event: "data", listener: () => void): unknown } | null }).stderr?.on?.("data", () => undefined);
    await use.beforeDispatch?.();
    use.signal?.throwIfAborted();
    use.checkActive?.();
    requireSynchronous(use.assertCurrent?.());
    use.signal?.addEventListener("abort", abort, { once: true });
    await client.connect(transport, { signal: use.signal });
    use.checkActive?.();
    return { client, close, pushChannel: () => 0 };
  } catch (error) {
    await close();
    throw error;
  } finally { use.signal?.removeEventListener("abort", abort); }
}

/** One use of a declared local stdio server: started for it and closed after it. */
export async function runStdioMcpChild<T>(home: string, launch: StdioMcpLaunch, use: StdioChildRunControl & { stdioTransport?: (parameters: StdioServerParameters) => Transport },
  run: (client: Client) => Promise<T>): Promise<{ result: T }> {
  const opened = await openStdioMcpChild(home, launch, use.stdioTransport, () => ({ assertCurrent: use.checkActive, dispatch: use.dispatch }), use);
  const abort = () => { void opened.client.close().catch(() => {}); };
  use.signal?.addEventListener("abort", abort, { once: true });
  try {
    const result = await run(opened.client);
    use.checkActive?.();
    use.signal?.throwIfAborted();
    return { result };
  } finally {
    use.signal?.removeEventListener("abort", abort);
    await opened.close();
  }
}
