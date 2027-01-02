import { randomUUID } from "node:crypto";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { safeParse, type AnySchema, type SchemaOutput } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import { ListResourcesResultSchema, ListToolsResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { isStartupCodeVariable } from "@molis-ai/molis-work-contracts/platform/local-process";
import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { McpClientError, type McpLocalProgram, type McpSession } from "@molis-ai/molis-work-contracts/services/mcp-client";
import { connectorHost } from "./connector-host.js";
import { CUSTOM_MCP_SERVICE } from "./connector-permissions.js";
import { activateConnectorConnection, type ConnectorActivation, type ConnectorSetupPlan, startConnectorSetupSubmission } from "./oauth-authorization.js";
import type { ConnectorProtocolConfiguration } from "./store-connections.js";
import { connectorProtocolSecrets, type LocalMcpSetupInput, withConnectorConnections, withConnectorRequest } from "./store-lifecycle.js";

// ---------------------------------------------------------------------------
// MCP tool/resource inspection
// ---------------------------------------------------------------------------

/** R8 / L5-16: the longest single message of a server, held whole in Host memory by the MCP client. */
export const MCP_MESSAGE_MAX_CHARS = 16 * 1024 * 1024;

type Tools = SchemaOutput<typeof ListToolsResultSchema>["tools"];
type Resources = SchemaOutput<typeof ListResourcesResultSchema>["resources"];
export type McpInspection = { tools: Tools; resources: Resources };

/** An answer that is not what MCP says it should be. The session itself is sound. */
export class UnusableMcpResult extends Error {}

export function mcpResult<T extends AnySchema>(schema: T, value: unknown): SchemaOutput<T> {
  const parsed = safeParse(schema, value);
  if (!parsed.success) throw new UnusableMcpResult("MCP result does not have the shape the protocol gives it");
  return parsed.data;
}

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

/** `attempt.answered` hears of every page read, so a wait for each answer starts again. */
export async function inspectMcpSession(session: McpSession, attempt: { readonly signal?: AbortSignal; answered?(): void } = {}): Promise<McpInspection> {
  const page = async <T extends AnySchema>(method: string, schema: T, cursor?: string) => {
    const result = mcpResult(schema, await session.request(method, cursor ? { cursor } : {}, { signal: attempt.signal }));
    attempt.answered?.();
    return result;
  };
  const tools = session.offers.tools ? await collectMcpPages(async cursor => {
    const listed = await page("tools/list", ListToolsResultSchema, cursor);
    return { items: listed.tools, nextCursor: listed.nextCursor };
  }, "Repeated MCP tool cursor") : [];
  const resources = session.offers.resources ? await collectMcpPages(async cursor => {
    const listed = await page("resources/list", ListResourcesResultSchema, cursor);
    return { items: listed.resources, nextCursor: listed.nextCursor };
  }, "Repeated MCP resource cursor") : [];
  return { tools, resources };
}

// ---------------------------------------------------------------------------
// Dispatch tracking, local MCP launch validation, client open/use & setup
// ---------------------------------------------------------------------------

/** A declared variable on C-06's block list, named so the person knows which one to take out and why. */
export const startupCodeVariableRefused = (name: string) => connectorErrors["connector.mcp.configuration"]("Disallowed startup environment variable", { key: "workbench.settings-connector-local.error.startup-code-variable", args: { name } }, { variable: name });

export interface LocalMcpLaunch {
  executable: string;
  args: string[];
  cwd: string;
  environment_names: string[];
  /** The person lets this program run outside the isolation. */
  isolation?: "off";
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

/** The requests that do something for the caller; the rest keep the connection going. */
export const isBusinessMcpRequest = (method: unknown): boolean => method === "tools/call" || method === "resources/read";

/** Whether a call has left for the server, and whether the server answered it. */
export function trackMcpDispatch(onDispatch?: () => void) {
  let sent = false, reply: { code?: number } | undefined;
  return {
    dispatched: () => sent,
    answered: () => reply !== undefined,
    refusal: () => reply?.code,
    send() {
      if (sent) return;
      sent = true;
      onDispatch?.();
    },
    answer(code?: number) { reply ??= { code }; },
  };
}

export type McpDispatch = ReturnType<typeof trackMcpDispatch>;
export interface McpDispatchWatch { assertCurrent?(): void; dispatch?: McpDispatch }

/** Persist canonical paths, so a later symlink change cannot redirect a previously selected launch. */
export function validateLocalMcpLaunch(input: LocalMcpLaunch): LocalMcpLaunch {
  if (!isAbsolute(input.executable) || !isAbsolute(input.cwd) || input.args.some(arg => typeof arg !== "string" || arg.includes("\0"))) throw localMcpInvalid();
  if (new Set(input.environment_names).size !== input.environment_names.length || input.environment_names.some(name => !/^[A-Z_][A-Z0-9_]{0,99}$/u.test(name) || platformEnvironment.has(name))) throw localMcpInvalid();
  const startupCode = input.environment_names.find(isStartupCodeVariable);
  if (startupCode) throw startupCodeVariableRefused(startupCode);
  if (input.environment_names.some(name => runtimeFamilyEnvironment.test(name))) throw localMcpInvalid();
  let executable: string;
  try { executable = realpathSync(input.executable); } catch { throw programMissing(); }
  try {
    const cwd = realpathSync(input.cwd);
    if (!statSync(executable).isFile() || !statSync(cwd).isDirectory()) throw localMcpInvalid();
    accessSync(executable, constants.X_OK);
    return { executable, cwd, args: [...input.args], environment_names: [...input.environment_names], ...(input.isolation === "off" ? { isolation: "off" as const } : {}) };
  } catch { throw localMcpInvalid(); }
}

/** A prepared or saved launch must still resolve to the exact paths shown to the person. */
export function pinnedLocalMcpLaunch(input: LocalMcpLaunch): LocalMcpLaunch {
  const launch = validateLocalMcpLaunch(input);
  if (launch.executable !== input.executable || launch.cwd !== input.cwd) throw localMcpInvalid();
  return launch;
}

/** Values are accepted only by the protected form and kept in the existing secret owner. */
export function localMcpEnvironment(launch: LocalMcpLaunch, values: Record<string, string>): Record<string, string> {
  if (Object.keys(values).length !== launch.environment_names.length || launch.environment_names.some(name => typeof values[name] !== "string" || !values[name] || values[name].includes("\0") || values[name].length > 65536)) throw localMcpInvalid();
  return Object.fromEntries(launch.environment_names.map(name => [name, values[name]!]));
}

/**
 * A session with a program on this machine. A variable that makes a program run or load other code is refused here, whoever set it (C-06).
 * The operation's authority is checked again right before each request is written to its pipe, and
 * `current` is read then, so one withdrawn meanwhile is refused there.
 */
export async function openMcpProgram(home: string, program: Omit<McpLocalProgram, "authorize" | "max_message_chars">, current: () => McpDispatchWatch): Promise<McpSession> {
  const startupCode = Object.keys(program.environment).find(isStartupCodeVariable);
  if (startupCode) throw startupCodeVariableRefused(startupCode);
  return connectorHost().mcp.openProgram(home, { ...program, max_message_chars: MCP_MESSAGE_MAX_CHARS, authorize: method => ({
    assertCurrent: () => { requireSynchronous(current().assertCurrent?.()); },
    sent: () => { if (isBusinessMcpRequest(method)) current().dispatch?.send(); },
  }) });
}

export async function openLocalMcpSession(home: string, config: LocalMcpConfiguration, environment: Record<string, string>, current: () => McpDispatchWatch,
  events: Pick<McpLocalProgram, "signal" | "onNotification" | "onEnded"> = {}): Promise<McpSession> {
  const launch = pinnedLocalMcpLaunch(config.launch);
  const values = localMcpEnvironment(launch, environment);
  events.signal?.throwIfAborted();
  requireSynchronous(current().assertCurrent?.());
  return openMcpProgram(home, { ...events, executable: launch.executable, args: launch.args, cwd: launch.cwd, environment: values,
    isolation: launch.isolation ?? "on", own_folder: config.connectionId }, current);
}

async function inspectLocalMcp(home: string, config: LocalMcpConfiguration, environment: Record<string, string>,
  options: { signal?: AbortSignal; beforeDispatch(): void | Promise<void> }): Promise<McpInspection> {
  const check = async () => { await options.beforeDispatch(); options.signal?.throwIfAborted(); };
  await check();
  const session = await openLocalMcpSession(home, config, environment, () => ({}), { signal: options.signal });
  try {
    await check();
    const inspection = await inspectMcpSession(session, options);
    await check();
    return inspection;
  } finally { await session.close().catch(() => {}); }
}

/** Why a local program did not get as far as saying what it offers, and what the person can do about it. */
export function localMcpFailure(error: unknown, launch: LocalMcpLaunch): ActionError {
  if (error instanceof ActionError) return error;
  const failure = error instanceof McpClientError ? error.failure : undefined;
  return connectorErrors["connector.mcp.provider"]("Local MCP startup or discovery failed", { key: failure === "no_isolation" ? "workbench.connectors.error.local-no-isolation"
    : launch.isolation === "off" ? "workbench.connectors.error.local-failed" : "workbench.connectors.error.local-failed-isolated" });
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

/** The person's decision for one program. Its tools and what the person allowed them stay as they are. */
export function setLocalMcpIsolation(home: string, id: string, isolated: boolean): void {
  withConnectorConnections(home, (store, readProtocol) => {
    const config = readProtocol<LocalMcpConfiguration>(id);
    if (config?.protocol !== "mcp" || config.transport !== "stdio") throw localMcpInvalid();
    const { isolation: _, ...launch } = config.launch;
    store.saveProgram(id, { ...config, launch: isolated ? launch : { ...launch, isolation: "off" } } as LocalMcpConfiguration);
  });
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
  const launch = options.submission || input.setupId ? pinnedLocalMcpLaunch(input.launch) : validateLocalMcpLaunch(input.launch);
  const environment = localMcpEnvironment(launch, input.environment);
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
    const inspection = await withConnectorRequest(home, id, options.signal, signal => inspectLocalMcp(home, config, environment, { signal, beforeDispatch: current }));
    await current();
    const reference = connectorProtocolSecrets(home, id).reference("environment");
    const completion: ConnectorActivation = { kind: "mcp", target: { connectionId: id, expectedRevision: previous?.updated_at }, protocol: config,
      input: { connectionId: id, serviceId: CUSTOM_MCP_SERVICE, displayName: config.displayName, transport: "stdio", credentialRef: launch.environment_names.length ? reference : null },
      credentials: { [reference]: launch.environment_names.length ? JSON.stringify(environment) : null } };
    const status = pending ? pending.submit(completion) : { status: "connected" as const, connection: activateConnectorConnection(home, completion) };
    return { connectionId: id, ...status, ...inspection };
  } catch (error) {
    pending?.fail();
    if (options.signal?.aborted && !(error instanceof ActionError)) throw options.signal.reason;
    if (!previous) await connectorHost().mcp.forgetProgram(home, id).catch(() => {});
    throw localMcpFailure(error, launch);
  }
}
