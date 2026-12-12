import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { bindActionHandler, type ActionCallContext, type ActionDefinition, type ActionHandlerBinding, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { inheritableEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import { type ConnectorMethodOption, connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { LOCAL_SEARCH_PATH_SYNTAX, type NodePty, hostSearchPath, hostSearchPathNow, loadNodePty, resolveLocalExecutable } from "@molis-ai/molis-work-service-runtime-host";
import { type CliDriver, builtinCliDrivers } from "../builtin-drivers.js";
import { hostLog } from "../host-log.js";
import { liveObservation } from "../observation-live.js";
import { authorizationInput, localSetupInput } from "./action-schema.js";
import { connectLocalMcp, localMcpEnvironment, localMcpSetupPlan, validateLocalMcpLaunch } from "./mcp-transport.js";
import { type ConnectorSetupPlan, cancelConnectorAuthorization, connectorAuthorizationStatus, prepareConnectorAuthorization, reopenFailedCliAuthorization, requireConnectorInitiator, startConnectorSetupSubmission, type submitConnectorActivation } from "./oauth.js";
import type { ConnectorMcpDirectory } from "./outbound-mcp.js";
import { type ConnectorProtocolConfiguration, withConnectorConnections, withConnectorProtocols, withConnectorRequest } from "./store.js";
import { type ConnectorActivation, activateConnectorConnection } from "./oauth.js";

// ---------------------------------------------------------------------------
// connector-cli.ts
// ---------------------------------------------------------------------------

const execute = promisify(execFile);
/**
 * The official CLIs a connection may sign in through: the drivers the built-in integrations register (D3 A, M11). Each driver gives
 * its fixed commands, where its client comes from and how its account is read; this file runs only those commands and names no service.
 */
export const CONNECTOR_CLIS: Readonly<Record<string, CliDriver>> = builtinCliDrivers();
interface CliConfiguration extends ConnectorProtocolConfiguration { protocol: "cli"; fingerprint: string; binary: string }
export class ConnectorCliError extends Error {}
/** The driver registered for a service, by its own key only: an inherited name (`toString`, `__proto__`) is no service (BL-983). */
export function connectorCli(service: string): CliDriver | undefined {
  return Object.hasOwn(CONNECTOR_CLIS, service) ? CONNECTOR_CLIS[service] : undefined;
}
function definition(service: string): CliDriver {
  const value = connectorCli(service);
  if (!value) throw new ConnectorCliError("此服务没有已配置的官方 CLI");
  return value;
}
function clean(raw: string): string {
  const plain = raw.replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, "").replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/gu, "");
  return redactSecrets(plain).replace(/\b(?:sk|rk)_test_[A-Za-z0-9_-]+/gu, "[REDACTED TOKEN]").slice(-32_768);
}
function safeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(safeValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([key]) => !/(?:token|secret|password|credential|authorization|api.?key)/iu.test(key)).map(([key, val]) => [key, safeValue(val)]));
  return typeof value === "string" ? clean(value) : value;
}
function parse(raw: string): unknown { try { return safeValue(JSON.parse(raw)); } catch { return clean(raw); } }
/**
 * The client on the Host's search path gets the Host's inheritable environment (C-06: no `launch`-group start-up variable, `*_SECRET`, relative `PATH`
 * entry or the Host's own `MOLIS_WORK_*` settings, its encryption key among them; the person's `redirect` settings are kept). It runs in
 * the person's home directory, as from their own terminal, never in the Home, so nothing there (its `.env`, its keys) is a
 * working-directory file the client might load.
 */
function cliEnvironment(service: string): NodeJS.ProcessEnv {
  const inherited = inheritableEnvironment(process.env, LOCAL_SEARCH_PATH_SYNTAX);
  return { ...inherited, NO_COLOR: "1", ...definition(service).environment };
}
/** The client's program on the Host's search path: waiting for the login environment's read before running it, not for a status read. */
const program = async (spec: CliDriver) => resolveLocalExecutable(spec.binary, await hostSearchPath());
const fields = (spec: CliDriver) => ({ setup_available: Boolean(spec.setup), environment_fields: spec.login_environment?.map(field => ({ ...field, label: say.text({ owner: "workbench", key: field.label }) })), note: spec.note === undefined ? undefined : say.text({ owner: "workbench", key: spec.note }) });
/**
 * What this machine has for the service's client, without running it: the program on the Host's search path or not. Pages and status calls read only
 * this; a client that needs a PowerShell module stays `unchecked` until the person asks for {@link checkCli}. The Host never installs
 * anything: a person installs the client from the driver's `install` page, or the module with `module_command`.
 */
export function cliAvailability(service: string): CliAvailability {
  const spec = definition(service), found = Boolean(resolveLocalExecutable(spec.binary, hostSearchPathNow()));
  return { state: !found ? "missing_program" : spec.powershell_module ? "unchecked" : "ready", binary: spec.binary, install_url: spec.install,
    ...(spec.powershell_module ? { powershell_module: spec.powershell_module } : {}), ...fields(spec) };
}
export interface CliAvailability {
  state: NonNullable<ConnectorMethodOption["cli"]>["state"]; binary: string; install_url: string; powershell_module?: string; module_command?: string; version?: string;
  setup_available: boolean; environment_fields?: { name: string; label: string; secret: boolean }[]; note?: string;
}
/** The exit code of the module check when PowerShell has no such module: only that answer means the module is missing. */
const MODULE_MISSING = 3;
/** How the client's version is read: the driver's command, or for a PowerShell module (a plain name, checked at registration) the platform's. */
function versionCommand(spec: CliDriver): readonly string[] {
  const module = spec.powershell_module;
  return module ? ["-NoProfile", "-NonInteractive", "-Command",
    `if (-not (Get-Module -ListAvailable -Name '${module}')) { exit ${MODULE_MISSING} }; Import-Module '${module}' -ErrorAction Stop; (Get-Module '${module}').Version.ToString()`]
    : spec.version ?? ["--version"];
}
/**
 * {@link cliAvailability} after running the client's version command, only from the person's check ({@link checkCli}; signing in never runs it): the
 * client's version, and whether its PowerShell module loads. Only PowerShell's own "no such module" answer is `missing_module`; a crash,
 * a failed probe or a blocked script is `check_failed`, with no install command. A plain client whose version command fails stays `ready`.
 */
export async function probeCli(service: string, signal?: AbortSignal): Promise<CliAvailability> {
  const spec = definition(service), binary = await program(spec), base = cliAvailability(service);
  if (!binary) return base;
  try {
    // R8 L5-16: execFile buffers the third-party version command’s output in host memory.
    const output = clean((await execute(binary, [...versionCommand(spec)], { signal, maxBuffer: 64_000, cwd: homedir(), env: cliEnvironment(service) })).stdout);
    const version = output.split(/\r?\n/u).map(line => line.trim()).find(Boolean)?.slice(0, 80);
    return { ...base, state: "ready", ...(version ? { version } : {}) };
  } catch (error) {
    signal?.throwIfAborted();
    if (!spec.powershell_module) return { ...base, state: "ready" };
    return (error as { code?: unknown }).code === MODULE_MISSING
      ? { ...base, state: "missing_module", module_command: `Install-Module ${spec.powershell_module} -Scope CurrentUser` }
      : { ...base, state: "check_failed" };
  }
}
interface CliCheck { readonly result: Promise<CliAvailability>; readonly controller: AbortController; waiting: number; settled: boolean }
/** The check running for each Home and client: a second "check" while one runs waits for it instead of starting the client again. */
const cliChecks = new Map<string, CliCheck>();

/**
 * The person's "check this computer": runs {@link probeCli} once per Home and client at a time and keeps one work record of what it found
 * (never the client's output), under the caller the entry passes. A caller that leaves stops waiting; the client is stopped, and nothing is
 * recorded, only when every caller waiting for that check has left.
 */
export async function checkCli(home: string, service: string, caller: ActionCallContext): Promise<CliAvailability> {
  caller.signal?.throwIfAborted();
  const key = JSON.stringify([resolve(home), service]);
  let check = cliChecks.get(key);
  if (!check) {
    const controller = new AbortController(), started: CliCheck = { result: probeCli(service, controller.signal), controller, waiting: 0, settled: false };
    started.result.then(result => { if (!controller.signal.aborted) recordCliCheck(home, service, caller, result); }, () => undefined)
      .finally(() => { started.settled = true; if (cliChecks.get(key) === started) cliChecks.delete(key); });
    cliChecks.set(key, started);
    check = started;
  }
  const running = check, signal = caller.signal;
  running.waiting += 1;
  try {
    if (!signal) return await running.result;
    return await new Promise<CliAvailability>((resolveCheck, reject) => {
      const leave = () => reject(signal.reason);
      signal.addEventListener("abort", leave, { once: true });
      running.result.then(resolveCheck, reject).finally(() => signal.removeEventListener("abort", leave));
    });
  } finally {
    running.waiting -= 1;
    if (running.waiting === 0 && !running.settled) {
      running.controller.abort();
      if (cliChecks.get(key) === running) cliChecks.delete(key);
    }
  }
}

function recordCliCheck(home: string, service: string, caller: ActionCallContext, result: CliAvailability): void {
  const live = liveObservation(home);
  if (live) try {
    live.sink("connections").bind(caller).record({ fact: "connections.cli_check", outcome: result.state === "check_failed" ? "failed" : "succeeded",
      subjects: [{ kind: "service", id: service }], detail: { state: result.state } });
  } catch (error) { hostLog.warn("observation", "connector_cli_check_record_failed", error); }
}
async function run(service: string, args: readonly string[], signal?: AbortSignal): Promise<unknown> {
  const spec = definition(service), binary = await program(spec);
  if (!binary) throw new ConnectorCliError(`尚未安装 ${spec.binary}；请按官方安装入口完成安装后重试`);
  try {
    // R8 L5-16: execFile buffers this account read in host memory.
    const result = await execute(binary, [...args], { signal, maxBuffer: 512_000, cwd: homedir(), env: cliEnvironment(service) });
    return parse(result.stdout);
  } catch { signal?.throwIfAborted(); throw new ConnectorCliError(`${spec.binary} 读取失败，请完成登录并检查当前账号权限`); }
}
/**
 * The service's HTTP API read through its official client (the driver's `api`): only its declared read-only paths, and the
 * user's token never leaves the client.
 */
export function cliApiFetch(service: string): typeof fetch {
  const spec = definition(service), api = spec.api;
  if (!api) throw new ConnectorCliError("此 CLI 连接请通过连接设置中的只读操作使用");
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== api.origin || !api.paths.some(path => path.test(url.pathname)) || (init?.method && init.method !== "GET")) throw new ConnectorCliError(`${spec.binary} 只允许当前连接的只读接口`);
    let output: unknown;
    try {
      const binary = await program(spec);
      // R8 L5-16: execFile buffers the third-party API response before JSON parsing.
      if (binary) output = JSON.parse((await execute(binary, api.args(url), { signal: init?.signal ?? undefined, maxBuffer: 3 * 1024 * 1024, cwd: homedir(), env: cliEnvironment(service) })).stdout);
    } catch { init?.signal?.throwIfAborted(); }
    const { status, body } = api.response(output);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
}

/** A CLI connection's API reads: the client's account is checked to still be this connection's before and after each one. */
export function cliConnectionApi(home: string, id: string, service: string): { token: string; fetchImpl: typeof fetch } {
  const read = cliApiFetch(service);
  return { token: definition(service).binary, fetchImpl: async (input, init) => {
    await inspectCliConnection(home, id);
    const result = await read(input, init);
    await inspectCliConnection(home, id);
    return result;
  } };
}
function record(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
const refuse = (message: string): never => { throw new ConnectorCliError(message); };
function identity(service: string, value: unknown): { label: string; fingerprint: string } {
  const obj = record(value), data = record(obj.data ?? obj), driver = definition(service);
  let label: unknown, stable: unknown;
  // The driver reads its own client's account; otherwise the common shapes: one line naming the user, or the usual fields.
  if (driver.account) ({ label, stable } = driver.account(value, refuse));
  else if (typeof value === "string") {
    const lines = clean(value).split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
    const userLines = lines.filter(line => /^(?:username|user|email|logged in as)\s*:/iu.test(line));
    // Official CLIs without an account driver may return only text. Refuse ambiguous identities.
    const userLine = userLines.length === 1 ? userLines[0] : undefined;
    const candidate = userLine ? userLine.replace(/^(?:username|user|email|logged in as)\s*:\s*/iu, "") : lines.length === 1 ? lines[0] : "";
    label = candidate; stable = candidate;
  } else {
    label = data.login || data.username || data.email || data.name || data.id;
    stable = data.id || data.user_id || data.login || data.username || data.email;
  }
  if (!stable || !label || (typeof stable === "string" && !stable.trim())) throw new ConnectorCliError("官方 CLI 未返回可确认的账号身份；请升级 CLI、登录后重试");
  return { label: String(label).slice(0, 120), fingerprint: createHash("sha256").update(JSON.stringify([service, stable])).digest("hex") };
}
async function readIdentity(service: string, signal?: AbortSignal) {
  const driver = definition(service), result = await run(service, driver.identity, signal);
  await driver.complete?.(record(result), args => run(service, args, signal), refuse);
  return result;
}
export async function connectCli(home: string, input: { serviceId: string; displayName: string }, signal?: AbortSignal, beforeCommit?: () => void | Promise<void>,
  commit?: (completion: ConnectorActivation) => ReturnType<typeof submitConnectorActivation>) {
  const spec = definition(input.serviceId);
  const expectedRevisions = withConnectorConnections(home, store => store.cliRevisions(input.serviceId), true) ?? new Map();
  const result = await readIdentity(input.serviceId, signal);
  await beforeCommit?.();
  // Status-only CLIs must also complete a genuine read before registration.
  if (spec.verify_read && spec.read) await run(input.serviceId, spec.read, signal);
  signal?.throwIfAborted();
  await beforeCommit?.();
  const account = identity(input.serviceId, result);
  const completion: ConnectorActivation = { kind: "cli", input: { serviceId: input.serviceId, displayName: input.displayName,
    externalId: `${spec.binary}:${account.fingerprint}`, accountLabel: account.label }, revisions: [...expectedRevisions], binary: spec.binary, fingerprint: account.fingerprint };
  return { ...(commit ? commit(completion) : { connection: activateConnectorConnection(home, completion) }), result };
}
export async function inspectCliConnection(home: string, id: string, read = false, signal?: AbortSignal, beforeRead?: () => void | Promise<void>) {
  return withConnectorRequest(home, id, signal, async activeSignal => {
    const connection = withConnectorConnections(home, store => store.require(id), "required");
    if (!connection.enabled || connection.disconnected_at || connection.auth_method !== "cli") throw new ConnectorCliError("CLI 连接已断开");
    const config = withConnectorProtocols(home, store => store.get<CliConfiguration>(id), true);
    if (!config || config.protocol !== "cli") throw new ConnectorCliError("请重新连接此 CLI");
    const assertCurrent = () => {
      activeSignal.throwIfAborted();
      const current = withConnectorConnections(home, store => store.require(id), "required");
      if (!current.enabled || current.disconnected_at || current.updated_at !== connection.updated_at) throw new ConnectorCliError("检查期间 CLI 连接已变化，请重新检查");
    };
    const spec = definition(connection.service_id);
    const result = await readIdentity(connection.service_id, activeSignal);
    assertCurrent();
    if (identity(connection.service_id, result).fingerprint !== config.fingerprint) throw new ConnectorCliError("CLI 当前账号已改变，请在设置中重新连接，避免读取另一账号");
    if (read && spec.read) { await beforeRead?.(); assertCurrent(); }
    const output = read && spec.read ? await run(connection.service_id, spec.read, activeSignal) : result;
    assertCurrent();
    if (read && spec.read && identity(connection.service_id, await readIdentity(connection.service_id, activeSignal)).fingerprint !== config.fingerprint) throw new ConnectorCliError("读取期间 CLI 账号已改变，请重新连接");
    assertCurrent();
    return { account: connection.account_label, verified_account: { login: identity(connection.service_id, result).label, account_id: config.fingerprint },
      ...(read && spec.read && Array.isArray(output) ? { record_count: output.length } : {}), result: output };
  });
}

/** The PTY a CLI login runs in, from the Home's one node-pty loader. */
function cliLoginPty(): NodePty {
  try {
    return loadNodePty();
  } catch (cause) {
    throw new ConnectorCliError("当前环境缺少终端原生组件，暂无法启动交互式 CLI 登录。请补齐运行环境或使用预构建安装包。", { cause });
  }
}

type LoginJob = { home: string; service: string; configure: boolean; status: "running" | "succeeded" | "failed"; output: string; submitted: string[]; input: (value: string) => void; kill: () => void };
const jobs = new Map<string, LoginJob>();
/** Only fixed, official login commands run in the terminal; no submitted shell or arguments. */
export async function startCliLogin(home: string, service: string, request?: { id?: string; configure?: boolean; environment?: Record<string, string>; beforeEffect(): void | Promise<void>; complete?(signal: AbortSignal): Promise<unknown> }) {
  const spec = definition(service), binary = await program(spec);
  if (!binary) throw new ConnectorCliError(`请先安装 ${spec.binary}`);
  const args = request?.configure ? spec.setup : spec.login;
  if (!args) throw new ConnectorCliError("此客户端没有交互配置操作");
  const environment = request?.environment ?? {}, fields = spec.login_environment ?? [];
  if (Object.keys(environment).length && (request?.configure || Object.keys(environment).some(name => !fields.some(field => field.name === name))
    || fields.some(field => !environment[field.name] || environment[field.name]!.length > 8192 || environment[field.name]!.includes("\0")))) throw new ConnectorCliError("请完整填写该客户端要求的应用信息，或全部留空使用已有配置");
  const pty = cliLoginPty();
  await request?.beforeEffect();
  if ([...jobs.values()].some(job => job.home === resolve(home) && job.service === service && job.status === "running")) throw new ConnectorCliError("该 CLI 登录已经在进行，请完成当前登录");
  const id = randomUUID();
  const running = withConnectorRequest(home, request?.id ?? id, undefined, signal => new Promise<void>(done => {
    const child = pty.spawn(binary, [...args], { name: "xterm-color", cols: 90, rows: 24, cwd: homedir(), env: { ...cliEnvironment(service), ...environment } });
    let cancelled = false, killTimer: ReturnType<typeof setTimeout> | undefined;
    const kill = (signal?: string) => { try { child.kill(signal); } catch { /* The PTY may have exited before its exit notification arrives. */ } };
    const stop = () => {
      cancelled = true; job.status = "failed"; kill();
      killTimer ??= setTimeout(() => kill("SIGKILL"), 1000); killTimer.unref();
    };
    const job: LoginJob = { home: resolve(home), service, configure: request?.configure === true, status: "running", output: "", submitted: Object.values(environment), input: value => child.write(value), kill: stop };
    jobs.set(id, job); signal.addEventListener("abort", stop, { once: true });
    child.onData(data => {
      let output = job.output + data;
      for (const value of job.submitted) output = output.split(value).join("[redacted]");
      job.output = clean(output);
    });
    child.onExit(({ exitCode }) => {
      clearTimeout(killTimer); signal.removeEventListener("abort", stop);
      void (async () => {
        try {
          if (exitCode !== 0 || cancelled || signal.aborted) { job.status = "failed"; return; }
          await request?.complete?.(signal); signal.throwIfAborted(); job.status = "succeeded";
        } catch { job.status = "failed"; job.output = clean(job.output + "\n客户端操作已结束，但接入尚未完成。请检查当前请求和账号权限后重试。"); }
        finally { setTimeout(() => jobs.delete(id), 10 * 60_000).unref(); done(); }
      })();
    });
  }));
  if (!jobs.has(id)) await running;
  void running.catch(() => { const job = jobs.get(id); if (job) job.status = "failed"; });
  return { job_id: id };
}
export function cliLoginJob(home: string, id: string, input?: string, cancel = false) {
  const job = jobs.get(id);
  if (!job || job.home !== resolve(home)) throw new ConnectorCliError("登录已结束或应用已重启，请重新开始");
  if (cancel && job.status === "running") job.kill();
  if (input !== undefined && job.status === "running") {
    if (input.length > 4096) throw new ConnectorCliError("输入过长");
    if (input) job.submitted.push(input);
    job.input(`${input}\r`);
  }
  // Some official CLIs echo input, even for a secret prompt. Mask submitted text
  // and any trailing prefix split across PTY chunks before sending output to the UI.
  let output = job.output;
  for (const submitted of job.submitted) {
    output = output.split(submitted).join("[redacted]");
    for (let length = Math.min(output.length, submitted.length - 1); length > 0; length--) {
      if (output.endsWith(submitted.slice(0, length))) { output = output.slice(0, -length); break; }
    }
  }
  return { status: job.status, output, service_id: job.service, operation: job.configure ? "configure" : "login" };
}

// ---------------------------------------------------------------------------
// connector-cli-setup.ts
// ---------------------------------------------------------------------------

/** The caller's cancellation and its re-check before each effect. */
interface CliControl { signal?: AbortSignal; beforeEffect(): void | Promise<void> }

const cliActionText = { type: "string", minLength: 1, maxLength: 4096 } as const;
const cliSetupInput = { type: "object", properties: { service_id: cliActionText, display_name: { type: "string", minLength: 1 } }, required: ["service_id", "display_name"] } as const;
export type CliSetupInput = InferActionInput<typeof cliSetupInput>;
/** A request to connect through the client already on this machine: the person installs it themselves; the Host never does. */
export function cliSetupPlan(input: CliSetupInput): ConnectorSetupPlan {
  if (!connectorCli(input.service_id)) throw connectorErrors["connector.connection.invalid"]("此服务没有已配置的官方 CLI");
  if (!input.display_name.trim()) throw connectorErrors["connector.connection.invalid"]("请填写连接名称");
  return { service_id: input.service_id, display_name: input.display_name.trim(), method: "cli" };
}

export function preparedCliRequest(home: string, id: string, service?: string) {
  const request = connectorAuthorizationStatus(home, id), setup = request?.setup;
  if (!setup || setup.method !== "cli" || service && service !== setup.service_id || !(request.status === "prepared" || request.status === "failed")) throw connectorErrors["connector.connection.invalid"]("CLI 接入请求已开始、取消或过期，请查看当前状态");
  return { request, setup };
}

/** A real account check consumes the same prepared request after the person finishes the official CLI login. */
export async function connectPreparedCli(home: string, id: string, control: CliControl, service?: string) {
  const previous = connectorAuthorizationStatus(home, id);
  if (previous?.setup?.method !== "cli" || service && previous.setup.service_id !== service) throw connectorErrors["connector.connection.invalid"]("CLI 账号与本次接入请求不同");
  await control.beforeEffect(); control.signal?.throwIfAborted();
  if (previous.status === "connected") return { status: "connected", connection: withConnectorConnections(home, store => store.view(store.require(previous.connection_id)), "required") };
  const { request, setup } = preparedCliRequest(home, id);
  if (request.status === "failed") reopenFailedCliAuthorization(home, id);
  const pending = startConnectorSetupSubmission(home, id, setup)!;
  try {
    return await withConnectorRequest(home, id, control.signal, signal => connectCli(home, { serviceId: setup.service_id, displayName: setup.display_name }, signal,
      async () => { await control.beforeEffect(); pending.assertCurrent(); }, completion => { pending.assertCurrent(); return pending.submit(completion); }));
  } catch (error) { pending.fail(); throw error; }
}

// ---------------------------------------------------------------------------
// connector-cli-actions.ts
// ---------------------------------------------------------------------------

const cliActionMetadata = { scope: "home", audiences: ["user", "agent", "mcp"], space: "home", subject_kinds: ["connector"], kind: "operation", effect: "local_write", permissions: ["connectors:management:write"] } as const;
export const connectorCliActions: {
  prepare: ActionDefinition<InferActionInput<typeof cliSetupInput>>;
  connect: ActionDefinition<InferActionInput<typeof authorizationInput>>;
} = {
  prepare: { capability_id: "connectors.cli.prepare", operation: "command", action: { ...cliActionMetadata,
    title: "准备官方 CLI 接入", description: "Prepare a connection request for an installed official CLI and return the person's sign-in page. If missing, ask them to install it using official instructions. Never install or download it for them. This step cannot sign in or accept credentials.",
    input_schema: cliSetupInput,
    output_schema: { type: "object" }, result_view: { summary: "接入请求已准备", title_pointer: "/setup/display_name", link: { label: "继续接入", href_template: "/settings/connections?setup={/authorization_id}" } },
  } },
  connect: { capability_id: "connectors.cli.connect", operation: "command", action: { ...cliActionMetadata, effect: "exec",
    title: "验证 CLI 账号并完成接入", description: "After the person signs in through the official CLI, verify the real account against the original request and save the connection. Tool arguments cannot contain credentials.",
    scheduling: "concurrent", execution: { cost: "unknown" }, input_schema: authorizationInput, output_schema: { type: "object" },
  } },
};
export function connectorCliHandlers(home: string): ActionHandlerBinding[] {
  return [
    bindActionHandler(connectorCliActions.prepare, async (input, caller) => {
      const setup = cliSetupPlan(input); await caller.beforeEffect();
      const prepared = prepareConnectorAuthorization(home, setup, { actor_id: caller.actor_id, project_id: caller.project_id, ...(caller.runtime_session_id ? { runtime_session_id: caller.runtime_session_id } : {}) });
      return { authorization_id: prepared.id, setup, status: prepared.status, url: `/settings/connections?setup=${prepared.id}` };
    }),
    bindActionHandler(connectorCliActions.connect, (input, caller) => {
      const id = input.authorization_id;
      requireConnectorInitiator(home, id, caller);
      return connectPreparedCli(home, id, { signal: caller.signal, beforeEffect: caller.beforeEffect });
    }),
  ];
}

// ---------------------------------------------------------------------------
// connector-local-submission.ts
// ---------------------------------------------------------------------------

/** Both the protected form and credential-free execution action consume the same prepared authority. */
export async function submitLocalMcpSetup(home: string, id: string, environment: Record<string, string> | undefined,
  remember: ConnectorMcpDirectory["remember"], control: { signal?: AbortSignal; beforeEffect(): void | Promise<void> }) {
  const request = connectorAuthorizationStatus(home, id), setup = request?.setup, plan = setup?.local_setup;
  if (!setup || !plan || request?.status !== "prepared") throw connectorErrors["connector.connection.invalid"]("本地接入请求已开始或结束，请查看当前状态");
  if (environment === undefined && plan.environment_names.length) return { status: "needs_person" as const, authorization_id: id, url: `/settings/connections?setup=${id}` };
  // A program removed since preparation leaves the request prepared: the person installs it again and checks from the same page.
  const launch = { executable: plan.source.executable, args: plan.args, cwd: plan.cwd, environment_names: plan.environment_names };
  validateLocalMcpLaunch(launch);
  const values = localMcpEnvironment(launch, environment ?? {});
  await control.beforeEffect(); control.signal?.throwIfAborted();
  const pending = startConnectorSetupSubmission(home, id, setup)!;
  // What the connection was when the person submitted: a connection changed or removed meanwhile is not overwritten.
  const submitted = setup.connection_id ? withConnectorConnections(home, store => store.get(setup.connection_id!)?.updated_at, true) : undefined;
  const current = async () => {
    await control.beforeEffect(); control.signal?.throwIfAborted(); pending.assertCurrent();
    if (setup.connection_id && withConnectorConnections(home, store => store.get(setup.connection_id!)?.updated_at, true) !== submitted) throw connectorErrors["connector.connection.invalid"]("原连接已变化，请重新准备接入");
  };
  try {
    return await withConnectorRequest(home, id, control.signal, async signal => {
      const result = await connectLocalMcp(home, { displayName: setup.display_name, environment: values,
        connectionId: setup.connection_id, expectedRevision: submitted, launch }, { signal, beforeDispatch: current, submission: pending });
      if (result.status === "connected") remember(result.connectionId, result.tools, result.resources);
      return result;
    });
  } catch (error) {
    if (control.signal?.aborted) cancelConnectorAuthorization(home, id); else pending.fail();
    throw error;
  }
}

// ---------------------------------------------------------------------------
// connector-local-actions.ts
// ---------------------------------------------------------------------------

const localActionMetadata = { scope: "home", audiences: ["user", "agent", "mcp"], space: "home", subject_kinds: ["connector"], kind: "operation", effect: "local_write", permissions: ["connectors:management:write"] } as const;
export const connectorLocalActions: {
  prepare: ActionDefinition<InferActionInput<typeof localSetupInput>>;
  execute: ActionDefinition<InferActionInput<typeof authorizationInput>>;
} = {
  prepare: { capability_id: "connectors.local.prepare", operation: "command", action: { ...localActionMetadata,
    title: "准备本地 MCP 接入或更新", description: "Inspect existing connections first. Prepare an installed program using its absolute executable path. Have the person install missing software themselves via official guidance. Never download or install it. Omit connection_id when creating and use the exact existing ID when updating. Exclude credentials from arguments and environment names. Only the person may provide them on the protected page. Return program, directory and steps without starting it.",
    input_schema: localSetupInput,
    output_schema: { type: "object" }, result_view: { summary: "本地接入方案已准备", title_pointer: "/setup/display_name", link: { label: "继续接入", href_template: "/settings/connections?setup={/authorization_id}" } },
  } },
  execute: { capability_id: "connectors.local.execute", operation: "command", action: { ...localActionMetadata, effect: "exec",
    title: "验证并注册已准备的本地 MCP", description: "Start and verify only the explicitly approved local MCP plan with its exact program, arguments and directory. Accept only the plan ID. If missing, keep pending until the person installs it and retry that ID. Return a protected page for credentials. Register only after validation. Keep the prior connection on failed updates. No business tools run.",
    scheduling: "concurrent", execution: { cost: "unknown" },
    input_schema: authorizationInput, output_schema: { type: "object" },
  } },
};
export function connectorLocalHandlers(home: string, remember: ConnectorMcpDirectory["remember"]): ActionHandlerBinding[] {
  return [
    bindActionHandler(connectorLocalActions.prepare, async (input, caller) => {
      const setup = localMcpSetupPlan(home, input);
      await caller.beforeEffect();
      const request = prepareConnectorAuthorization(home, setup, { actor_id: caller.actor_id, project_id: caller.project_id,
        ...(caller.runtime_session_id ? { runtime_session_id: caller.runtime_session_id } : {}) });
      return { authorization_id: request.id, status: request.status, setup, url: `/settings/connections?setup=${request.id}` };
    }),
    bindActionHandler(connectorLocalActions.execute, (input, caller) => {
      const id = input.authorization_id;
      requireConnectorInitiator(home, id, caller);
      return submitLocalMcpSetup(home, id, undefined, remember, { signal: caller.signal, beforeEffect: caller.beforeEffect });
    }),
  ];
}
