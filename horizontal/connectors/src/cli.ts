import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { resolve } from "node:path";
import {
  type ActionCallContext,
  type ActionDefinition,
  ActionError,
  type ActionErrorText,
  type ActionHandlerBinding,
  type InferActionInput,
  bindActionHandler,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { inheritableEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import type { PluginCliMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { type ConnectorMethodOption, connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { parseJson, redactSecrets, sha256Json, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { oauthPointerTokens } from "@molis-ai/molis-work-plugin-sdk/oauth";
import {
  LOCAL_SEARCH_PATH_SYNTAX,
  type NodePty,
  hostSearchPath,
  hostSearchPathNow,
  loadNodePty,
  resolveLocalExecutable,
} from "@molis-ai/molis-work-service-runtime-host";
import { hostLog, ProgramStopped, readWorkbenchText, resolveActionErrorText, runProgram, untilAborted } from "@molis-ai/molis-work-host-base";
import { connectorHost } from "./connector-host.js";
import type { RegisteredConnectionService } from "./integration-declarations.js";
import { connectLocalMcp, localMcpEnvironment, localMcpSetupPlan, validateLocalMcpLaunch } from "./mcp-local.js";
import {
  activateConnectorConnection, cancelConnectorAuthorization, type ConnectorActivation, connectorAuthorizationStatus, type ConnectorSetupPlan,
  prepareConnectorAuthorization, reopenFailedCliAuthorization, requireConnectorInitiator, setupInitiatorOf, startConnectorSetupSubmission,
  type submitConnectorActivation,
} from "./oauth-authorization.js";
import type { ConnectorMcpDirectory } from "./outbound-mcp.js";
import { cliConnectionRevisions, type ConnectorProtocolConfiguration } from "./store-connections.js";
import {
  authorizationInput, localSetupInput, readConnectorsStore, withConnectorConnections, withConnectorProtocols, withConnectorRequest,
} from "./store-lifecycle.js";

// ---------------------------------------------------------------------------
// Account identity validation & CLI identity extraction (C-02)
// ---------------------------------------------------------------------------

const TEST_SECRET_TOKEN = /\b(?:sk|rk)_test_[A-Za-z0-9_-]+/gu;

export function credentialEcho(value: string, secret: string): boolean {
  return Boolean(secret) && (value.includes(secret) || value.includes(encodeURIComponent(secret)));
}

export function containsSecret(value: string): boolean {
  return redactSecrets(value) !== value || /\b(?:sk|rk)_test_[A-Za-z0-9_-]+/u.test(value);
}

/** C-02: only short, single-line public values can identify an account. Never truncate a fingerprint input. */
export function accountText(value: unknown): value is string {
  return typeof value === "string" && value.length <= 256 && Boolean(value.trim())
    && !/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(value) && !containsSecret(value);
}

function valueAt(value: unknown, pointer: string): unknown {
  for (const token of oauthPointerTokens(pointer)) {
    if (Array.isArray(value) && /^\d+$/u.test(token)) value = value[Number(token)];
    else if (Array.isArray(value) && token === "length") value = value.length;
    else if (isRecord(value) && Object.hasOwn(value, token)) value = (value as Record<string, unknown>)[token];
    else return undefined;
  }
  return value;
}

function publicValue(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return accountText(value) ? value.trim() : undefined;
}

/** A text client prints one handle or a labelled line. Multiple matching lines cannot identify one account. */
function lineValue(lines: string[], fields: readonly string[]): string | undefined {
  const matches: string[] = [];
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon > 0 && fields.some(field => field.slice(5).toLowerCase() === line.slice(0, colon).trim().toLowerCase())) {
      matches.push(line.slice(colon + 1).trim());
    } else if (lines.length === 1 && fields.includes("line:") && /^[\p{L}\p{N}_.@+-]+$/u.test(line)) matches.push(line);
  }
  return matches.length === 1 ? matches[0] : undefined;
}

export async function cliIdentity(spec: PluginCliMethodDeclaration, raw: string, follow: (args: readonly string[]) => Promise<string>) {
  const data = parseJson<unknown>(raw, undefined);
  const lines = raw.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  const read = (fields: readonly string[]) => {
    if (fields[0]?.startsWith("line:")) return lineValue(lines, fields);
    for (const field of fields) {
      const value = valueAt(data, field);
      if (value != null && value !== "") return value;
    }
    return undefined;
  };
  const shape = spec.account.find(rule => Object.entries(rule.when ?? {}).every(([key, value]) => read([key]) === value));
  if (!shape) return null;
  const label = publicValue(read(shape.label));
  if (!label) return null;
  const stable: string[] = [];
  for (const part of shape.stable) {
    const value = read(part.from);
    if (part.optional && value === undefined) { stable.push(""); continue; }
    let text = publicValue(value);
    if (!text) return null;
    if (part.format === "lowercase") text = text.toLowerCase();
    if (part.format === "digits" && !/^\d+$/u.test(text)) return null;
    if (part.format === "origin") {
      const url = URL.parse(text.startsWith("https:") ? text : "https://" + text);
      if (!url || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
      text = url.origin;
    }
    stable.push(text);
  }
  if (shape.follow_up) {
    const { args, match, id } = shape.follow_up;
    const rows = parseJson<unknown>(await follow(args), undefined);
    if (!Array.isArray(rows)) return null;
    const found = rows.filter(row => valueAt(row, match) === label);
    const key = found.length === 1 && publicValue(valueAt(found[0], id));
    if (!key) return null;
    stable.push(key);
  }
  return { label, stable, shape: spec.account.indexOf(shape) };
}

// ---------------------------------------------------------------------------
// Official CLI connections, login PTY, and local MCP setup actions
// ---------------------------------------------------------------------------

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
  const registry = await connectorHost().integrations.running(home);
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
  return redactSecrets(plain).replace(TEST_SECRET_TOKEN, "[REDACTED TOKEN]").slice(-32_768);
}

const RESOURCE_KINDS: readonly unknown[] = ["doc", "docx", "sheet", "bitable", "mindnote", "slides", "wiki", "file", "folder", "shortcut"];
/** Page cursors and Feishu/Lark document ids: their names end in `token`, and they grant nothing by themselves. */
const REFERENCE_FIELDS: Readonly<Record<string, (owner: Readonly<Record<string, unknown>>) => boolean>> = {
  page_token: () => true, next_page_token: () => true,
  file_token: () => true, folder_token: () => true, obj_token: () => true,
  node_token: () => true, parent_node_token: () => true, origin_node_token: () => true,
  // These names alone could hold a credential, so the fields beside them must say what they point at.
  parent_token: owner => RESOURCE_KINDS.includes(owner.type),
  target_token: owner => RESOURCE_KINDS.includes(owner.target_type),
  token: owner => RESOURCE_KINDS.includes(owner.type)
    || (typeof owner.width === "number" && typeof owner.height === "number")
    || (typeof owner.offset_ratio_x === "number" && typeof owner.offset_ratio_y === "number"),
};
/** Feishu's own user, tenant and app access tokens, refused under any name. */
const FEISHU_ACCESS_TOKEN = /^[uta]-[\w.~+/-]{8,}/u;

/** C-02: only an exact known name holding a plain string passes; every other field stays under the redactor's credential names. */
function isReferenceField(owner: Readonly<Record<string, unknown>>, key: string): boolean {
  const value = owner[key];
  return Object.hasOwn(REFERENCE_FIELDS, key) && REFERENCE_FIELDS[key]!(owner)
    && typeof value === "string" && !FEISHU_ACCESS_TOKEN.test(value.trim());
}

/** The same data with cursors and document ids moved to unnamed list entries, so their values are still searched for token shapes. */
function withoutReferenceNames(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutReferenceNames);
  if (!value || typeof value !== "object") return value;
  const owner = value as Record<string, unknown>, references: unknown[] = [], rest: Array<[string, unknown]> = [];
  for (const [key, field] of Object.entries(owner)) {
    if (isReferenceField(owner, key)) references.push(field);
    else rest.push([key, withoutReferenceNames(field)]);
  }
  return references.length ? [Object.fromEntries(rest), references] : Object.fromEntries(rest);
}

function safeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(safeValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([key]) => isReferenceField(value as Record<string, unknown>, key) || !/(?:token|secret|password|credential|authorization|api.?key)/iu.test(key)).map(([key, val]) => [key, safeValue(val)]));
  return typeof value === "string" ? clean(value) : value;
}

/** The client holds its own credentials. Refuse echoed secrets before releasing any service data. */
function readData(raw: string, call: CliCall): unknown {
  const data = parseJson<unknown>(raw, undefined);
  if (call.echoed(raw) || containsSecret(data === undefined ? raw : JSON.stringify(withoutReferenceNames(data))))
    throw new ConnectorCliError("CLI response contains credentials", { key: "common.error.invalid" });
  return data === undefined ? clean(raw) : safeValue(data);
}

/** C-06 inheritable environment in the person's home directory, never in the Molis Home. */
function cliEnvironment(spec: PluginCliMethodDeclaration): NodeJS.ProcessEnv {
  return { ...inheritableEnvironment(process.env, LOCAL_SEARCH_PATH_SYNTAX), NO_COLOR: "1", ...spec.environment };
}

const program = async (spec: PluginCliMethodDeclaration) => resolveLocalExecutable(spec.binary, await hostSearchPath());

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

const MODULE_MISSING = 3;

/** What a client that reports failures as JSON says went wrong: lark-cli's `{ ok: false, error: { type, subtype, code } }`, on standard error. Its message is not read. */
interface CliProblem { readonly type?: unknown; readonly subtype?: unknown; readonly code?: unknown }
function cliProblem(printed: string): CliProblem {
  return record(record(parseJson<unknown>(printed.slice(Math.max(0, printed.indexOf("{"))), undefined)).error);
}

/** What one of the CLI's declared commands printed. A non-zero exit is an error that carries its code and what the client said of it. */
async function cliOutput(spec: CliCall["spec"], binary: string, argv: readonly string[], output_limit: number, signal?: AbortSignal): Promise<string> {
  const { exit_code, stdout, stderr } = await runProgram({ program: binary, argv, cwd: homedir(), env: cliEnvironment(spec), output_limit, signal });
  if (exit_code !== 0) throw Object.assign(new Error("CLI command failed"), { code: exit_code, problem: cliProblem(stderr.toString("utf8")) });
  return stdout.toString("utf8");
}

async function probeCli({ service, spec, current }: CliCall, signal: AbortSignal): Promise<CliAvailability> {
  const binary = await program(spec), base = cliAvailability(service);
  current(); signal.throwIfAborted();
  if (!binary) return base;
  try {
    // R8 L5-16: the Host buffers the third-party version command's output in host memory.
    const output = clean(await cliOutput(spec, binary, spec.version, 64_000, signal));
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
const cliChecks = new Map<string, CliCheck>();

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
    return signal ? await untilAborted(running.result, signal) : await running.result;
  } finally {
    running.waiting -= 1;
    if (running.waiting === 0 && !running.settled) {
      running.controller.abort();
      if (cliChecks.get(key) === running) cliChecks.delete(key);
    }
  }
}

function recordCliCheck(home: string, service: string, caller: ActionCallContext, result: CliAvailability): void {
  const live = connectorHost().observation(home);
  if (live) try {
    live.sink("connections").bind(caller).record({ fact: "connections.cli_check", outcome: result.state === "check_failed" ? "failed" : "succeeded",
      subjects: [{ kind: "service", id: service }], detail: { state: result.state } });
  } catch (error) { hostLog.warn("observation", "connector_cli_check_record_failed", error); }
}

const problemOf = (error: unknown): CliProblem => record(record(error).problem);

async function run({ spec, current }: CliCall, args: readonly string[], signal?: AbortSignal): Promise<string> {
  const binary = await program(spec);
  current(); signal?.throwIfAborted();
  if (!binary) throw new ConnectorCliError("CLI executable not found", { key: "workbench.connectors.error.cli-install", args: { program: spec.binary } });
  const output = await cliOutput(spec, binary, args, 512_000, signal)
    .catch(error => {
      signal?.throwIfAborted();
      if (error instanceof ProgramStopped) throw new ConnectorCliError("CLI answer exceeds the size limit", { key: "common.service.upstream" });
      if (problemOf(error).type === "network") throw new ConnectorCliError("CLI could not reach its service", { key: "workbench.connectors-settings.can-t-reach-service-right-now-please-retry" });
      throw new ConnectorCliError("CLI account read failed", { key: "workbench.connectors.error.cli-read", args: { program: spec.binary } });
    });
  current(); signal?.throwIfAborted();
  return output;
}

/** The HTTP answer a client's failure stands for. The service's own code goes through as the service answers it, for the reader that knows it. */
function failedApiAnswer({ type, subtype, code }: CliProblem): { status: number; body: object } {
  if (type === "authentication" || type === "config") return { status: 401, body: {} };
  if (subtype === "rate_limit") return { status: 429, body: {} };
  if (type === "authorization") return { status: 403, body: {} };
  if (typeof code === "number" && code !== 0) return { status: 200, body: { code } };
  return { status: 502, body: {} };
}

/** Like `fetch`, a service that was not reached rejects. An answer over the limit rejects with `ProgramStopped`. */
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
    const answer = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const binary = await program(spec);
    current();
    if (!binary) throw new ConnectorCliError("CLI executable not found", { key: "workbench.connectors.error.cli-install", args: { program: spec.binary } });
    let output: string;
    try { output = await cliOutput(spec, binary, args, 3 * 1024 * 1024, init?.signal ?? undefined); }
    catch (error) {
      init?.signal?.throwIfAborted();
      current();
      if (error instanceof ProgramStopped) throw error;
      const problem = problemOf(error);
      if (problem.type === "network") throw new TypeError("CLI could not reach its service");
      const { status, body } = failedApiAnswer(problem);
      return answer(status, body);
    }
    current();
    const result = record(readData(output, call)), data = record(result.data);
    if (result.ok !== true) return answer(502, {});
    return answer(200, typeof data.code === "number" ? data : { code: 0, data });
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

function record(value: unknown): Record<string, unknown> { return isRecord(value) ? value : {}; }

/** Identity output stays in the Host. Only the public label and a fingerprint leave this call. */
export async function readCliIdentity(call: CliCall, signal?: AbortSignal, beforeRead?: () => void | Promise<void>,
  executeCommand: (args: readonly string[]) => Promise<string> = args => run(call, args, signal)) {
  const { spec, service, current } = call;
  const check = () => { signal?.throwIfAborted(); current(); };
  check();
  const output = await executeCommand(spec.identity);
  check();
  const account = await cliIdentity(spec, output, async args => { await beforeRead?.(); check(); return executeCommand(args); });
  check();
  if (!account || call.echoed(account.label) || account.stable.some(call.echoed)) throw new ConnectorCliError("CLI did not return a verifiable account", { key: "workbench.connectors.error.cli-identity" });
  const fingerprint = sha256Json([service.declaration.service_id, account.shape, account.stable]);
  return { label: account.label, fingerprint };
}

export async function connectCli(home: string, input: { serviceId: string; displayName: string }, signal?: AbortSignal, beforeCommit?: () => void | Promise<void>,
  commit?: (completion: ConnectorActivation) => ReturnType<typeof submitConnectorActivation>) {
  const call = await cliCall(home, input.serviceId), { spec } = call;
  const expectedRevisions = readConnectorsStore(home, new Map<string, string>(), db => cliConnectionRevisions(db, input.serviceId));
  const account = await readCliIdentity(call, signal, beforeCommit);
  await beforeCommit?.();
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

function cliLoginPty(): NodePty {
  try { return loadNodePty(); }
  catch (cause) { throw new ConnectorCliError("CLI login requires the native terminal component", { key: "workbench.connectors.error.cli-terminal" }, { cause }); }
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
    const kill = (sig?: string) => { try { child.kill(sig); } catch { /* exited */ } };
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
  let output = job.failure ? clean(job.output + "\n" + (resolveActionErrorText(job.failure) ?? readWorkbenchText("workbench.connectors.error.cli-incomplete"))) : job.output;
  for (const { value: submitted } of job.submitted) {
    output = output.split(submitted).join("[redacted]");
    for (let length = Math.min(output.length, submitted.length - 1); length > 0; length--) {
      if (output.endsWith(submitted.slice(0, length))) { output = output.slice(0, -length); break; }
    }
  }
  return { status: job.status, output, service_id: job.service, operation: job.configure ? "configure" : "login" };
}

interface CliControl { signal?: AbortSignal; beforeEffect(): void | Promise<void> }
const cliActionText = { type: "string", minLength: 1, maxLength: 4096 } as const;
const cliSetupInput = { type: "object", properties: { service_id: cliActionText, display_name: { type: "string", minLength: 1 } }, required: ["service_id", "display_name"] } as const;
export type CliSetupInput = InferActionInput<typeof cliSetupInput>;

async function cliSetupPlan(home: string, input: CliSetupInput): Promise<ConnectorSetupPlan> {
  if (!connectorCli((await connectorHost().integrations.running(home)).connectionService(input.service_id))) throw connectorErrors["connector.connection.invalid"]("No CLI configured for this service", { key: "workbench.connectors.error.cli-unavailable" });
  if (!input.display_name.trim()) throw connectorErrors["connector.connection.invalid"]("Missing connection name", { key: "workbench.connectors.error.name-required" });
  return { service_id: input.service_id, display_name: input.display_name.trim(), method: "cli" };
}

export function preparedCliRequest(home: string, id: string, service?: string) {
  const request = connectorAuthorizationStatus(home, id), setup = request?.setup;
  if (!setup || setup.method !== "cli" || service && service !== setup.service_id || !(request.status === "prepared" || request.status === "failed")) throw connectorErrors["connector.connection.invalid"]("Setup request is no longer waiting for submission", { key: "workbench.connectors.error.setup-state" });
  return { request, setup };
}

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

const setupActionMetadata = { scope: "home", audiences: ["user", "agent", "mcp"], space: "home", subject_kinds: ["connector"], kind: "operation", effect: "local_write", permissions: ["connectors:management:write"] } as const;

export const connectorCliActions: {
  prepare: ActionDefinition<InferActionInput<typeof cliSetupInput>>;
  connect: ActionDefinition<InferActionInput<typeof authorizationInput>>;
} = {
  prepare: { capability_id: "connectors.cli.prepare", operation: "command", action: { ...setupActionMetadata,
    title: "Prepare official CLI connection", description: "Prepare a connection request for an installed official CLI and return the person's sign-in page. If missing, ask them to install it using official instructions. Never install or download it for them. This step cannot sign in or accept credentials.",
    input_schema: cliSetupInput, output_schema: { type: "object" },
    result_view: {
      summary: "CLI connection request is ready",
      summary_text: { owner: "workbench", key: "workbench.action-result.connector-cli-prepared" },
      title_pointer: "/setup/display_name",
      link: {
        label: "Continue setup",
        label_text: { owner: "workbench", key: "workbench.action-result.continue-setup" },
        href_template: "/settings/connections?setup={/authorization_id}",
      },
    },
  } },
  connect: { capability_id: "connectors.cli.connect", operation: "command", action: { ...setupActionMetadata, effect: "exec", external: true,
    title: "Verify CLI account and connect", description: "After the person signs in through the official CLI, verify the real account against the original request and save the connection. Tool arguments cannot contain credentials.",
    scheduling: "concurrent", execution: { cost: "unknown" }, input_schema: authorizationInput, output_schema: { type: "object" },
  } },
};

export function connectorCliHandlers(home: string): ActionHandlerBinding[] {
  return [
    bindActionHandler(connectorCliActions.prepare, async (input, caller) => {
      const setup = await cliSetupPlan(home, input); await caller.beforeEffect();
      const prepared = prepareConnectorAuthorization(home, setup, setupInitiatorOf(caller));
      return { authorization_id: prepared.id, setup, status: prepared.status, url: `/settings/connections?setup=${prepared.id}` };
    }),
    bindActionHandler(connectorCliActions.connect, (input, caller) => {
      const id = input.authorization_id;
      requireConnectorInitiator(home, id, caller);
      return connectPreparedCli(home, id, { signal: caller.signal, beforeEffect: caller.beforeEffect });
    }),
  ];
}

export async function submitLocalMcpSetup(home: string, id: string, environment: Record<string, string> | undefined,
  remember: ConnectorMcpDirectory["remember"], control: { signal?: AbortSignal; beforeEffect(): void | Promise<void> }, isolated = true) {
  const request = connectorAuthorizationStatus(home, id), setup = request?.setup, plan = setup?.local_setup;
  if (!setup || !plan || request?.status !== "prepared") throw connectorErrors["connector.connection.invalid"]("Setup request is no longer waiting for submission", { key: "workbench.connectors.error.setup-state" });
  if (environment === undefined && plan.environment_names.length) return { status: "needs_person" as const, authorization_id: id, url: `/settings/connections?setup=${id}` };
  const launch = { executable: plan.source.executable, args: plan.args, cwd: plan.cwd, environment_names: plan.environment_names, ...(isolated ? {} : { isolation: "off" as const }) };
  validateLocalMcpLaunch(launch);
  const values = localMcpEnvironment(launch, environment ?? {});
  await control.beforeEffect(); control.signal?.throwIfAborted();
  const pending = startConnectorSetupSubmission(home, id, setup)!;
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

export const connectorLocalActions: {
  prepare: ActionDefinition<InferActionInput<typeof localSetupInput>>;
  execute: ActionDefinition<InferActionInput<typeof authorizationInput>>;
} = {
  prepare: { capability_id: "connectors.local.prepare", operation: "command", action: { ...setupActionMetadata,
    title: "Prepare local MCP setup or update", description: "Inspect existing connections first. Prepare an installed program using its absolute executable path. Have the person install missing software themselves via official guidance. Never download or install it. Omit connection_id when creating and use the exact existing ID when updating. Exclude credentials from arguments and environment names. Only the person may provide them on the protected page. Return program, directory and steps without starting it.",
    input_schema: localSetupInput, output_schema: { type: "object" },
    result_view: {
      summary: "Local MCP setup is ready",
      summary_text: { owner: "workbench", key: "workbench.action-result.connector-local-prepared" },
      title_pointer: "/setup/display_name",
      link: {
        label: "Continue setup",
        label_text: { owner: "workbench", key: "workbench.action-result.continue-setup" },
        href_template: "/settings/connections?setup={/authorization_id}",
      },
    },
  } },
  execute: { capability_id: "connectors.local.execute", operation: "command", action: { ...setupActionMetadata, effect: "exec", external: true,
    title: "Verify and register prepared local MCP", description: "Start and verify only the explicitly approved local MCP plan with its exact program, arguments and directory. Accept only the plan ID. If missing, keep pending until the person installs it and retry that ID. Return a protected page for credentials. Register only after validation. Keep the prior connection on failed updates. No business tools run.",
    scheduling: "concurrent", execution: { cost: "unknown" }, input_schema: authorizationInput, output_schema: { type: "object" },
  } },
};

export function connectorLocalHandlers(home: string, remember: ConnectorMcpDirectory["remember"]): ActionHandlerBinding[] {
  return [
    bindActionHandler(connectorLocalActions.prepare, async (input, caller) => {
      const setup = localMcpSetupPlan(home, input);
      await caller.beforeEffect();
      const request = prepareConnectorAuthorization(home, setup, setupInitiatorOf(caller));
      return { authorization_id: request.id, status: request.status, setup, url: `/settings/connections?setup=${request.id}` };
    }),
    bindActionHandler(connectorLocalActions.execute, (input, caller) => {
      const id = input.authorization_id;
      requireConnectorInitiator(home, id, caller);
      return submitLocalMcpSetup(home, id, undefined, remember, { signal: caller.signal, beforeEffect: caller.beforeEffect });
    }),
  ];
}
