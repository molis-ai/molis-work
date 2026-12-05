import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { isJSONRPCErrorResponse, isJSONRPCRequest, isJSONRPCResultResponse, type RequestId } from "@modelcontextprotocol/sdk/types.js";
import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { connectorProtocolSecrets, type ConnectorProtocolConfiguration } from "./connector-protocol-store.js";
import { withConnectorConnections } from "./connector-connection-store.js";
import { McpProcessGroupTransport, startupCodeVariableRefused } from "./connector-mcp-stdio.js";
import { PRODUCT_VERSION } from "./product-version.js";
import { isStartupCodeVariable } from "@molis-ai/molis-work-contracts/platform/local-process";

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
const invalid = () => connectorErrors["connector.mcp.configuration"]("本地 MCP 的程序、参数、工作目录或环境变量无效，请重新准备接入");
/** The program is not on this machine: the person installs it themselves (the Host installs nothing) and checks again. */
const programMissing = () => connectorErrors["connector.mcp.configuration"](
  "这台电脑上还没有这个程序。请先按它的官方说明自己装好，再回来检查。", { missing: "program" },
  { key: "workbench.settings-connector-local.error.program-missing" });
// PATH comes from the launch's base environment and SHELL is the person's, so a declaration cannot name them. Variables a runtime acts
// on at start-up, and the home and configuration directories (`HOME`, `XDG_CONFIG_HOME`, `APPDATA`…), are C-06's one block list
// (`isStartupCodeVariable`) and are refused by name.
const platformEnvironment = new Set(["PATH", "SHELL"]);
// On top of that list, a runtime's whole family of names is refused by its prefix, not name by name: a runtime reads options, module paths
// and start-up code from its own family (CLASSPATH, PERL5LIB, NODE_EXTRA_CA_CERTS, PHP_INI_SCAN_DIR…), and new ones appear between
// releases (the person chose to keep the whole family refused, 2026-12-03).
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
      if (id !== undefined) throw connectorErrors["connector.mcp.provider"]("MCP 工具已派发，请先核对原来的结果");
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
/** The operation using a transport now. A pooled connection is used by one operation after another, so it is read at each message. */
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
  if (!isAbsolute(input.executable) || !isAbsolute(input.cwd) || input.args.length > 64 || input.args.some(arg => typeof arg !== "string" || arg.length > 8192 || arg.includes("\0"))) throw invalid();
  if (input.environment_names.length > 32 || new Set(input.environment_names).size !== input.environment_names.length || input.environment_names.some(name => !/^[A-Z_][A-Z0-9_]{0,99}$/u.test(name) || platformEnvironment.has(name))) throw invalid();
  const startupCode = input.environment_names.find(isStartupCodeVariable);
  if (startupCode) throw startupCodeVariableRefused(startupCode);
  if (input.environment_names.some(name => runtimeFamilyEnvironment.test(name))) throw invalid();
  let executable: string;
  try { executable = realpathSync(input.executable); } catch { throw programMissing(); }
  try {
    const cwd = realpathSync(input.cwd);
    if (!statSync(executable).isFile() || !statSync(cwd).isDirectory()) throw invalid();
    accessSync(executable, constants.X_OK);
    return { executable, cwd, args: [...input.args], environment_names: [...input.environment_names] };
  } catch { throw invalid(); }
}

/** Values are accepted only by the protected form and kept in the existing secret owner. */
export function localMcpEnvironment(launch: LocalMcpLaunch, values: Record<string, string>): Record<string, string> {
  if (Object.keys(values).length !== launch.environment_names.length || launch.environment_names.some(name => typeof values[name] !== "string" || !values[name] || values[name].includes("\0") || values[name].length > 65536)) throw invalid();
  return Object.fromEntries(launch.environment_names.map(name => [name, values[name]!]));
}

/**
 * Starts the person's own local MCP program and connects to it; the caller closes the client, which ends the program. The operation
 * starting it must still be current, checked before the program is started at all. The Home's ledger records the program while it runs.
 */
export async function openLocalMcpClient(home: string, config: LocalMcpConfiguration, environment: Record<string, string>, current: () => McpDispatchWatch,
  signal?: AbortSignal): Promise<Client> {
  const launch = validateLocalMcpLaunch(config.launch);
  if (launch.executable !== config.launch.executable || launch.cwd !== config.launch.cwd) throw invalid();
  const values = localMcpEnvironment(launch, environment);
  const client = new Client({ name: "molis-work", version: PRODUCT_VERSION }, { capabilities: {} });
  const transport = new McpProcessGroupTransport({ command: launch.executable, args: launch.args, cwd: launch.cwd, env: values, stderr: "pipe" }, home);
  watchMcpStdioDispatch(transport, current);
  // Child diagnostics may contain credentials. Drain without logging or returning their bytes.
  transport.stderr?.on("data", () => undefined);
  const abort = () => { void client.close().catch(() => {}); };
  try {
    signal?.throwIfAborted();
    requireSynchronous(current().assertCurrent?.());
    signal?.addEventListener("abort", abort, { once: true });
    await client.connect(transport, { timeout: 30_000, signal });
    return client;
  } catch (error) {
    await client.close().catch(() => {}); // The connection's own failure already owns the outcome.
    throw error;
  }
  finally { signal?.removeEventListener("abort", abort); }
}

/** One use of a local MCP program, started for it and ended after it (checking a program before it is saved). */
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
  } finally { await client.close().catch(() => {}); } // The business result/error already owns the outcome.
}

/** The saved environment of a local MCP connection, and a check that the connection is still enabled and unchanged since `revision`. */
export function localMcpConnectionState(home: string, config: LocalMcpConfiguration) {
  const revision = withConnectorConnections(home, store => store.require(config.connectionId), "required").updated_at;
  const raw = connectorProtocolSecrets(home, config.connectionId).get("environment");
  const environment: Record<string, string> = raw ? JSON.parse(raw) : {};
  return { revision, environment, check() {
    const current = withConnectorConnections(home, store => store.require(config.connectionId), "required");
    if (!current.enabled || current.disconnected_at || current.updated_at !== revision) throw connectorErrors["connector.mcp.disconnected"]("本地 MCP 连接已停用或改变，请重新读取");
  } };
}
