import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { ActionError, type ActionErrorText, bindActionHandler, type ActionCallContext, type ActionDefinition, type ActionHandlerBinding, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { inheritableEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import { type ConnectorMethodOption, connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginCliMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { LOCAL_SEARCH_PATH_SYNTAX, type NodePty, hostSearchPath, hostSearchPathNow, loadNodePty, resolveLocalExecutable } from "@molis-ai/molis-work-service-runtime-host";
import { homeIntegrationRegistry } from "../integration-registry.js";
import type { RegisteredConnectionService } from "../integration-declarations.js";
import { hostLog } from "../host-log.js";
import { readWorkbenchText, resolveActionErrorText } from "../ui-error-words.js";
import { liveObservation } from "../observation-live.js";
import { cliIdentity, containsSecret, credentialEcho } from "./account-identity.js";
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
interface CliConfiguration extends ConnectorProtocolConfiguration { protocol: "cli"; fingerprint: string; binary: string }
export class ConnectorCliError extends ActionError {
  constructor(message: string, text: ActionErrorText, options?: ErrorOptions) {
    super("connector.connection.invalid", message, { kind: "invalid", text_key: text.key, text_args: text.args, cause: options?.cause });
  }
}
export function connectorCli(service: RegisteredConnectionService | undefined) {
  return service?.declaration.auth.methods.find(method => method.kind === "cli");
}

export async function cliCall(home: string, service: string) {
  const registry = await homeIntegrationRegistry(home);
  const spec = connectorCli(registry.connectionService(service));
  if (!spec) throw new ConnectorCliError("No CLI configured for this service", { key: "workbench.connectors.error.cli-unavailable" });
  const root = resolve(home);
  const echoed = (value: string) => {
    for (const job of jobs.values()) {
      if (job.home === root && job.service === service && job.submitted.some(input => input.secret && credentialEcho(value, input.value))) return true;
    }
    return false;
  };
  return { ...registry.accountProvider(service), spec, echoed };
}
type CliCall = Awaited<ReturnType<typeof cliCall>>;

function clean(raw: string): string {
  const plain = raw.replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, "").replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/gu, "");
  return redactSecrets(plain).replace(/\b(?:sk|rk)_test_[A-Za-z0-9_-]+/gu, "[REDACTED TOKEN]").slice(-32_768);
}
function safeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(safeValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([key]) => !/(?:token|secret|password|credential|authorization|api.?key)/iu.test(key)).map(([key, val]) => [key, safeValue(val)]));
  return typeof value === "string" ? clean(value) : value;
}
/** The client holds its own credentials. Refuse echoed secrets before releasing any service data. */
function readData(raw: string, call: CliCall): unknown {
  if (call.echoed(raw) || containsSecret(raw)) throw new ConnectorCliError("CLI response contains credentials", { key: "common.error.invalid" });
  try { return safeValue(JSON.parse(raw)); } catch { return clean(raw); }
}
/**
 * The client on the Host's search path gets the Host's inheritable environment (C-06: no `launch`-group start-up variable, `*_SECRET`, relative `PATH`
 * entry or the Host's own `MOLIS_WORK_*` settings, its encryption key among them; the person's `redirect` settings are kept). It runs in
 * the person's home directory, as from their own terminal, never in the Home, so nothing there (its `.env`, its keys) is a
 * working-directory file the client might load.
 */
function cliEnvironment(spec: PluginCliMethodDeclaration): NodeJS.ProcessEnv {
  const inherited = inheritableEnvironment(process.env, LOCAL_SEARCH_PATH_SYNTAX);
  return { ...inherited, NO_COLOR: "1", ...spec.environment };
}
/** The client's program on the Host's search path: waiting for the login environment's read before running it, not for a status read. */
const program = async (spec: PluginCliMethodDeclaration) => resolveLocalExecutable(spec.binary, await hostSearchPath());
/**
 * What this machine has for the service's client, without running it: the program on the Host's search path or not. Pages and status calls read only
 * this; a client that needs a PowerShell module stays `unchecked` until the person asks for {@link checkCli}. The Host never installs
 * anything: a person installs the client from the method's `install` page, or the module with `module_command`.
 */
export function cliAvailability(service: RegisteredConnectionService | undefined): CliAvailability {
  const spec = connectorCli(service);
  if (!spec || !service) throw new ConnectorCliError("No CLI configured for this service", { key: "workbench.connectors.error.cli-unavailable" });
  const found = Boolean(resolveLocalExecutable(spec.binary, hostSearchPathNow()));
  return { state: !found ? "missing_program" : spec.powershell_module ? "unchecked" : "ready", binary: spec.binary, install_url: spec.install,
    ...(spec.powershell_module ? { powershell_module: spec.powershell_module } : {}), setup_available: Boolean(spec.setup),
    environment_fields: spec.login_environment?.map(field => ({ ...field, label: service.word(field.label) })),
    note: spec.note === undefined ? undefined : service.word(spec.note) };
}
export interface CliAvailability {
  state: NonNullable<ConnectorMethodOption["cli"]>["state"]; binary: string; install_url: string; powershell_module?: string; module_command?: string; version?: string;
  setup_available: boolean; environment_fields?: { name: string; label: string; secret: boolean }[]; note?: string;
}
/** The exit code of the module check when PowerShell has no such module: only that answer means the module is missing. */
const MODULE_MISSING = 3;
/**
 * {@link cliAvailability} after running the client's version command, only from the person's check ({@link checkCli}; signing in never runs it): the
 * client's version, and whether its PowerShell module loads. Only PowerShell's own "no such module" answer is `missing_module`; a crash,
 * a failed probe or a blocked script is `check_failed`, with no install command. A plain client whose version command fails stays `ready`.
 */
async function probeCli({ service, spec, current }: CliCall, signal: AbortSignal): Promise<CliAvailability> {
  const binary = await program(spec), base = cliAvailability(service);
  current(); signal.throwIfAborted();
  if (!binary) return base;
  try {
    // R8 L5-16: execFile buffers the third-party version command’s output in host memory.
    const output = clean((await execute(binary, [...spec.version], { signal, maxBuffer: 64_000, cwd: homedir(), env: cliEnvironment(spec) })).stdout);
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
  const call = await cliCall(home, service);
  caller.signal?.throwIfAborted();
  const key = JSON.stringify([resolve(home), service, call.service.generation]);
  let check = cliChecks.get(key);
  if (!check) {
    const controller = new AbortController(), started: CliCheck = { result: probeCli(call, controller.signal).then(value => { call.current(); return value; }), controller, waiting: 0, settled: false };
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
async function run({ spec, current }: CliCall, args: readonly string[], signal?: AbortSignal): Promise<string> {
  const binary = await program(spec);
  current(); signal?.throwIfAborted();
  if (!binary) throw new ConnectorCliError("CLI executable not found", { key: "workbench.connectors.error.cli-install", args: { program: spec.binary } });
  // R8 L5-16: execFile buffers this account read in host memory.
  const result = await execute(binary, [...args], { signal, maxBuffer: 512_000, cwd: homedir(), env: cliEnvironment(spec) })
    .catch(() => { signal?.throwIfAborted(); throw new ConnectorCliError("CLI account read failed", { key: "workbench.connectors.error.cli-read", args: { program: spec.binary } }); });
  current(); signal?.throwIfAborted();
  return result.stdout;
}
/**
 * The service's HTTP API read through its official client (the method's `api`): only its declared read-only paths, and the
 * user's token never leaves the client.
 */
function cliApiFetch(call: CliCall): typeof fetch {
  const { spec, current } = call;
  const api = spec.api;
  if (!api) throw new ConnectorCliError("CLI does not expose an API", { key: "workbench.connectors.error.cli-settings" });
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== api.origin || url.username || url.password || url.hash || !api.paths.some(path => new RegExp(`^(?:${path})$`, "u").test(url.pathname))
      || (init?.method ?? (input instanceof Request ? input.method : "GET")) !== "GET") throw new ConnectorCliError("CLI request is outside the read-only API", { key: "workbench.connectors.error.cli-read-only", args: { program: spec.binary } });
    const args = api.args.map(arg => arg === "{path}" ? url.pathname : arg);
    if (url.search) args.push(api.params, JSON.stringify(Object.fromEntries(url.searchParams)));
    let output = "";
    try {
      const binary = await program(spec);
      // R8 L5-16: execFile buffers the third-party API response before JSON parsing.
      current();
      if (binary) output = (await execute(binary, args, { signal: init?.signal ?? undefined, maxBuffer: 3 * 1024 * 1024, cwd: homedir(), env: cliEnvironment(spec) })).stdout;
    } catch { init?.signal?.throwIfAborted(); }
    current();
    const result = record(readData(output, call)), data = record(result.data);
    const ok = result.ok === true && (typeof data.code !== "number" || data.code === 0);
    const status = ok ? 200 : 401, body = !ok ? {} : data.code === 0 ? data : { code: 0, data };
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
}

/** A CLI connection's API reads: the client's account is checked to still be this connection's before and after each one. */
export async function cliConnectionApi(home: string, id: string, service: string) {
  const call = await cliCall(home, service), read = cliApiFetch(call);
  const fetchImpl: typeof fetch = async (input, init) => {
    await inspectCliConnection(home, id, false, init?.signal ?? undefined);
    const result = await read(input, init);
    await inspectCliConnection(home, id, false, init?.signal ?? undefined);
    return result;
  };
  return { token: call.spec.binary, fetchImpl };
}

function record(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }

/** Identity output stays in the Host. Only the public label and a fingerprint leave this call. */
export async function readCliIdentity(call: CliCall, signal?: AbortSignal, beforeRead?: () => void | Promise<void>,
  executeCommand: (args: readonly string[]) => Promise<string> = args => run(call, args, signal)) {
  const { spec, service, current } = call;
  const check = () => { signal?.throwIfAborted(); current(); };
  check();
  const output = await executeCommand(spec.identity);
  check();
  const account = await cliIdentity(spec, output, async args => {
    await beforeRead?.(); check();
    return executeCommand(args);
  });
  check();
  if (!account || call.echoed(account.label) || account.stable.some(call.echoed)) throw new ConnectorCliError("CLI did not return a verifiable account", { key: "workbench.connectors.error.cli-identity" });
  const fingerprint = createHash("sha256").update(JSON.stringify([service.declaration.service_id, account.shape, account.stable])).digest("hex");
  return { label: account.label, fingerprint };
}

export async function connectCli(home: string, input: { serviceId: string; displayName: string }, signal?: AbortSignal, beforeCommit?: () => void | Promise<void>,
  commit?: (completion: ConnectorActivation) => ReturnType<typeof submitConnectorActivation>) {
  const call = await cliCall(home, input.serviceId), { spec } = call;
  const expectedRevisions = withConnectorConnections(home, store => store.cliRevisions(input.serviceId), true) ?? new Map();
  const account = await readCliIdentity(call, signal, beforeCommit);
  await beforeCommit?.();
  // Status-only CLIs must also complete a genuine read before registration.
  if (spec.verify_read && spec.read) await run(call, spec.read, signal);
  signal?.throwIfAborted();
  await beforeCommit?.();
  call.current(); signal?.throwIfAborted();
  const completion: ConnectorActivation = { kind: "cli", input: { serviceId: input.serviceId, displayName: input.displayName,
    externalId: `${spec.binary}:${account.fingerprint}`, accountLabel: account.label }, revisions: [...expectedRevisions], binary: spec.binary, fingerprint: account.fingerprint };
  return commit ? commit(completion) : { connection: activateConnectorConnection(home, completion) };
}
export async function inspectCliConnection(home: string, id: string, read = false, signal?: AbortSignal, beforeRead?: () => void | Promise<void>) {
  return withConnectorRequest(home, id, signal, async activeSignal => {
    const connection = withConnectorConnections(home, store => store.require(id), "required");
    if (!connection.enabled || connection.disconnected_at || connection.auth_method !== "cli") throw new ConnectorCliError("CLI connection is disconnected", { key: "workbench.connectors.error.disconnected" });
    const config = withConnectorProtocols(home, store => store.get<CliConfiguration>(id), true);
    if (!config || config.protocol !== "cli") throw new ConnectorCliError("CLI configuration is missing", { key: "workbench.connectors.error.reconnect" });
    const call = await cliCall(home, connection.service_id), { spec } = call;
    const assertCurrent = () => {
      activeSignal.throwIfAborted(); call.current();
      const current = withConnectorConnections(home, store => store.require(id), "required");
      if (!current.enabled || current.disconnected_at || current.updated_at !== connection.updated_at || spec.binary !== config.binary
        || withConnectorConnections(home, store => store.addressChange(current), "required")) throw new ConnectorCliError("CLI connection changed during verification", { key: "workbench.connectors.error.check-changed" });
    };
    assertCurrent();
    const account = await readCliIdentity(call, activeSignal, beforeRead);
    assertCurrent();
    if (account.fingerprint !== config.fingerprint) throw new ConnectorCliError("Current CLI account differs from the saved account", { key: "workbench.connectors.error.cli-changed" });
    if (read && spec.read) { await beforeRead?.(); assertCurrent(); }
    const output = read && spec.read ? readData(await run(call, spec.read, activeSignal), call) : undefined;
    assertCurrent();
    if (read && spec.read && (await readCliIdentity(call, activeSignal, beforeRead)).fingerprint !== config.fingerprint) throw new ConnectorCliError("Current CLI account differs from the saved account", { key: "workbench.connectors.error.cli-changed" });
    assertCurrent();
    return { account: connection.account_label, verified_account: { login: account.label, account_id: config.fingerprint },
      ...(read && spec.read && Array.isArray(output) ? { record_count: output.length } : {}), ...(output !== undefined ? { result: output } : {}) };
  });
}

/** The PTY a CLI login runs in, from the Home's one node-pty loader. */
function cliLoginPty(): NodePty {
  try {
    return loadNodePty();
  } catch (cause) {
    throw new ConnectorCliError("CLI login requires the native terminal component", { key: "workbench.connectors.error.cli-terminal" }, { cause });
  }
}

type LoginJob = { home: string; service: string; configure: boolean; status: "running" | "succeeded" | "failed"; output: string;
  failure?: Pick<ActionError, "code" | "text_key" | "text_args">;
  submitted: { value: string; secret?: boolean }[]; input: (value: string) => void; kill: () => void };
const jobs = new Map<string, LoginJob>();
/** Only the declared login commands run in the terminal; no submitted shell or arguments. */
export async function startCliLogin(home: string, service: string, request?: { id?: string; configure?: boolean; environment?: Record<string, string>; beforeEffect(): void | Promise<void>; complete?(signal: AbortSignal): Promise<unknown> }) {
  const call = await cliCall(home, service), { spec } = call, binary = await program(spec);
  if (!binary) throw new ConnectorCliError("CLI executable not found", { key: "workbench.connectors.error.cli-install", args: { program: spec.binary } });
  const args = request?.configure ? spec.setup : spec.login;
  if (!args) throw new ConnectorCliError("CLI has no interactive setup command", { key: "workbench.connectors.error.cli-setup" });
  const environment = request?.environment ?? {}, fields = spec.login_environment ?? [];
  if (Object.keys(environment).length && (request?.configure || Object.keys(environment).some(name => !fields.some(field => field.name === name))
    || fields.some(field => !environment[field.name] || environment[field.name]!.length > 8192 || environment[field.name]!.includes("\0")))) throw new ConnectorCliError("Incomplete or invalid CLI login settings", { key: "workbench.connectors.error.cli-fields" });
  const pty = cliLoginPty();
  await request?.beforeEffect(); call.current();
  if ([...jobs.values()].some(job => job.home === resolve(home) && job.service === service && job.status === "running")) throw new ConnectorCliError("CLI login is already running", { key: "workbench.connectors.error.cli-running" });
  const id = randomUUID();
  const running = withConnectorRequest(home, request?.id ?? id, undefined, signal => new Promise<void>(done => {
    const child = pty.spawn(binary, [...args], { name: "xterm-color", cols: 90, rows: 24, cwd: homedir(), env: { ...cliEnvironment(spec), ...environment } });
    let cancelled = false, killTimer: ReturnType<typeof setTimeout> | undefined;
    const kill = (signal?: string) => { try { child.kill(signal); } catch { /* The PTY may have exited before its exit notification arrives. */ } };
    const stop = () => {
      cancelled = true; job.status = "failed"; kill();
      killTimer ??= setTimeout(() => kill("SIGKILL"), 1000); killTimer.unref();
    };
    const job: LoginJob = { home: resolve(home), service, configure: request?.configure === true, status: "running", output: "",
      submitted: fields.flatMap(({ name, secret }) => environment[name] ? [{ value: environment[name], secret }] : []),
      input: value => child.write(value), kill: stop };
    jobs.set(id, job); signal.addEventListener("abort", stop, { once: true });
    child.onData(data => {
      let output = job.output + data;
      for (const { value } of job.submitted) output = output.split(value).join("[redacted]");
      job.output = clean(output);
    });
    child.onExit(({ exitCode }) => {
      clearTimeout(killTimer); signal.removeEventListener("abort", stop);
      void (async () => {
        try {
          if (exitCode !== 0 || cancelled || signal.aborted) { job.status = "failed"; return; }
          call.current(); await request?.complete?.(signal); signal.throwIfAborted(); job.status = "succeeded";
        } catch (error) {
          job.status = "failed";
          job.failure = error instanceof ActionError
            ? { code: error.code, text_key: error.text_key, text_args: error.text_args }
            : { code: "connector.connection.invalid", text_key: "workbench.connectors.error.cli-incomplete" };
        } finally { setTimeout(() => jobs.delete(id), 10 * 60_000).unref(); done(); }
      })();
    });
  }));
  if (!jobs.has(id)) await running;
  void running.catch(() => { const job = jobs.get(id); if (job) job.status = "failed"; });
  return { job_id: id };
}
export function cliLoginJob(home: string, id: string, input?: string, cancel = false) {
  const job = jobs.get(id);
  if (!job || job.home !== resolve(home)) throw new ConnectorCliError("CLI login job not found", { key: "workbench.connectors.error.cli-ended" });
  if (cancel && job.status === "running") job.kill();
  if (input !== undefined && job.status === "running") {
    if (input.length > 4096) throw new ConnectorCliError("CLI input exceeds the character limit", { key: "workbench.connectors.error.cli-input", args: { limit: 4096 } });
    if (input) job.submitted.push({ value: input });
    job.input(`${input}\r`);
  }
  // Some official CLIs echo input, even for a secret prompt. Mask submitted text
  // and any trailing prefix split across PTY chunks before sending output to the UI.
  let output = job.failure ? clean(job.output + "\n" + (resolveActionErrorText(job.failure) ?? readWorkbenchText("workbench.connectors.error.cli-incomplete"))) : job.output;
  for (const { value: submitted } of job.submitted) {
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
async function cliSetupPlan(home: string, input: CliSetupInput): Promise<ConnectorSetupPlan> {
  if (!connectorCli((await homeIntegrationRegistry(home)).connectionService(input.service_id))) throw connectorErrors["connector.connection.invalid"]("No CLI configured for this service", { key: "workbench.connectors.error.cli-unavailable" });
  if (!input.display_name.trim()) throw connectorErrors["connector.connection.invalid"]("Missing connection name", { key: "workbench.connectors.error.name-required" });
  return { service_id: input.service_id, display_name: input.display_name.trim(), method: "cli" };
}

export function preparedCliRequest(home: string, id: string, service?: string) {
  const request = connectorAuthorizationStatus(home, id), setup = request?.setup;
  if (!setup || setup.method !== "cli" || service && service !== setup.service_id || !(request.status === "prepared" || request.status === "failed")) throw connectorErrors["connector.connection.invalid"]("Setup request is no longer waiting for submission", { key: "workbench.connectors.error.setup-state" });
  return { request, setup };
}

/** A real account check consumes the same prepared request after the person finishes the official CLI login. */
export async function connectPreparedCli(home: string, id: string, control: CliControl, service?: string) {
  const previous = connectorAuthorizationStatus(home, id);
  if (previous?.setup?.method !== "cli" || service && previous.setup.service_id !== service) throw connectorErrors["connector.connection.invalid"]("CLI service does not match the setup request", { key: "workbench.connectors.error.setup-mismatch" });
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
      const setup = await cliSetupPlan(home, input); await caller.beforeEffect();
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
  if (!setup || !plan || request?.status !== "prepared") throw connectorErrors["connector.connection.invalid"]("Setup request is no longer waiting for submission", { key: "workbench.connectors.error.setup-state" });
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
    if (setup.connection_id && withConnectorConnections(home, store => store.get(setup.connection_id!)?.updated_at, true) !== submitted) throw connectorErrors["connector.connection.invalid"]("Original connection changed before setup", { key: "workbench.connectors.error.setup-changed" });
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
