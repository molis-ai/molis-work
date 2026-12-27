import { pageText } from "./fixtures/page-text.js";
import { cliEntryProbe, REACHED_THE_PLATFORM } from "./fixtures/cli-entry-probe.js";
import { proposeChildGoal } from "./fixtures/project-review-entry.js";
import { managementGoals } from "./goal-management-caller.js";
import type { ReviewRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { createStandaloneProject } from "./fixtures/standalone-project.js";
import { changeMcpClientCredential } from "@molis-ai/molis-work-app-local-host/testing";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalMcpServer } from "@molis-ai/molis-work-app-local-host";
import { createMolisWorkLocalHost, runV1Cli, type MolisWorkLocalHostOptions } from "@molis-ai/molis-work-app-local-host/testing";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { LOCAL_PERSON_ACTOR_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { currentCallId } from "@molis-ai/molis-work-kernel";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { grantMcpAction, revokeMcpAction, LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import type { McpToolResult } from "@molis-ai/molis-work-app-mcp";
import { FORGED_CALL, MANAGEMENT_ROUTE, residentManagement } from "./fixtures/resident-management.js";
import { storageOwnerProcesses } from "./fixtures/home-storage-owner.js";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WEB_CONTROL_TOKEN_RELATIVE_PATH } from "@molis-ai/molis-work-app-local-host";
import { ACTION_GATEWAY_PATH, createPersonalNativeSession, sendWebHealth } from "@molis-ai/molis-work-app-local-host/testing";
import { createHash } from "node:crypto";
import { assertWrittenNowhere } from "./fixtures/written-nowhere.js";
import { existsSync, readFileSync } from "node:fs";

function assertUnloggedRead(host: Awaited<ReturnType<typeof residentManagement>>["host"], project: string, before: ReturnType<NonNullable<typeof host.callLog>["list"]>, id: unknown) {
  assert.equal(id, undefined, "an ok review read omits _meta['molis-work/callId']");
  assert.deepEqual(host.callLog!.list(project), before, "an ok review read leaves no call-log row");
}

test("W3-07-7-03 CLI and management MCP reuse the resident project and its actual operation number, including a database alias", async t => {
  const operations: Array<string | undefined> = [], discoveries: Array<string | undefined> = [];
  const actionAvailability: NonNullable<MolisWorkLocalHostOptions["actionAvailability"]> = (_caller, action) => {
    if (action.capability_id === "goals.tree.review") operations.push(currentCallId());
    return { available: true };
  };
  actionAvailability.snapshotForDiscovery = () => (_caller, action) => {
    if (action.capability_id === "goals.tree.review") discoveries.push(currentCallId());
    return { available: true };
  };
  const env = await residentManagement(t, { actionAvailability });
  const alias = join(env.home, "same-project.db"); await symlink(env.project.database_path, alias);
  const fallbackOpened: string[] = [];
  const fallbackHost = createMolisWorkLocalHost({ onRuntimeOpen: ref => fallbackOpened.push(ref.storage_key) });
  const mcp = new LocalMcpServer(withMolisWorkProjectCatalog, "management", null, { homeDirectory: env.home, runtimeContext: { runtime_id: "management-test", stable_work_context_id: "resident-test", host_declares_stable: true } }, fallbackHost, env.origin);
  t.after(async () => { await mcp.close(); await fallbackHost.close(); });
  // This resident fixture has already selected one Home; installation login/attachment is covered by account-process-connection.
  // The CLI reads a review of a Goals proposal (its Goals commands were removed, PEQ-15): the platform asks Goals' `goals.tree.review`.
  const draft = await proposeChildGoal(managementGoals(env.host.actionClient(env.reference), env.project.project_id), "resident");
  operations.length = 0;
  const cli = await promisify(execFile)(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./fixtures/home-snapshot-selected-cli.ts", import.meta.url)),
    env.home, "review-request", "--db", alias, "--json", JSON.stringify({ project_id: env.project.project_id, ...draft })],
    { env: { ...process.env, MOLIS_WORK_HOME: env.home, MOLIS_WORK_WEB_URL: env.origin }, timeout: 10_000 });
  const read = JSON.parse(cli.stdout) as ReviewRequest;
  assert.equal((read.reference as { owner: { project_id: string } }).owner.project_id, env.project.project_id, "the resident read the review in the alias's project");
  // A directory refresh is allowed after the CLI completes and has no operation of its own.
  const beforeRefresh = operations.slice(), discoveryCount = discoveries.length;
  await env.host.inspectActions({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" },
    project_id: env.project.project_id, permissions: ["goals:read"] }, env.reference);
  assert.ok(discoveries.length > discoveryCount); assert.equal(discoveries.at(-1), undefined);
  assert.deepEqual(operations, beforeRefresh, "directory sampling cannot replace the actual CLI operation number");
  const uniqueOperations = [...new Set(operations)];
  assert.equal(uniqueOperations.length, 1, "the review read is this CLI's one operation");
  const cliId = uniqueOperations[0]; assert.ok(typeof cliId === "string");
  assert.notEqual(cliId, FORGED_CALL); assert.match(cliId, /^[0-9a-f]{8}-[0-9a-f-]{27}$/);
  assert.deepEqual(env.host.callLog!.find(cliId), [],
    "an ok review read query leaves no call-log row (action-call-log.ts)");
  const beforeMcpRead = env.host.callLog!.list(env.project.project_id);
  const listed = await mcp.handleMessage({ id: 2, method: "tools/list" }) as { result: { tools: { name: string; inputSchema: { properties?: Record<string, unknown>; required?: string[] } }[] } };
  // 44B: management lists the platform's review and connection tools only; no plugin declares management tools.
  assert.ok(listed.result.tools.some(tool => tool.name === "molis_work_v1_review_request"), "management discovery does not require a Runtime gateway grant");
  assert.equal(listed.result.tools.some(tool => tool.name === "molis_work_v1_initialize"), false);
  const reply = await mcp.handleMessage({ id: 1, method: "tools/call", params: { name: "molis_work_v1_review_request",
    arguments: { database_path: alias, project_id: env.project.project_id, ...draft },
    _meta: { call_id: FORGED_CALL, "molis-work/callId": FORGED_CALL } } }) as { result: McpToolResult };
  assert.notEqual(reply.result.isError, true, JSON.stringify(reply.result));
  const viaMcp = JSON.parse(reply.result.content.find(block => block.type === "text")!.text) as ReviewRequest;
  assert.equal(viaMcp.reference.owner.project_id, env.project.project_id, "the resident read the review in the alias's project");
  assertUnloggedRead(env.host, env.project.project_id, beforeMcpRead, reply.result._meta?.["molis-work/callId"]);
  assert.deepEqual(env.host.callLog!.find(FORGED_CALL), []);
  assert.deepEqual(fallbackOpened, [], "neither entry opens another project executor");
  assert.deepEqual(env.opened, [env.reference.storage_key], "the resident reuses its already-open catalog path");
  const direct = await env.post({ ...env.body(), database_path: alias });
  assert.equal(direct.body.code, "actions.missing", "the gateway also canonicalizes an alias supplied directly: the call reaches the platform");
});

test("W3-07-7-01 a stopped resident and a standalone database retain the original in-process management path", async t => {
  const env = await residentManagement(t); await env.stop();
  const fallbackOpened: string[] = [];
  // The in-process Host of the command line is the Home's: Goals runs in it over the project's library like in the resident.
  const fallbackHost = createMolisWorkLocalHost({ homeDirectory: env.home, completeText: null, onRuntimeOpen: ref => fallbackOpened.push(ref.storage_key) });
  t.mock.method(console, "log", () => undefined);
  // Closed before the fixture removes the Home it runs in (the Home's plugins write their stop records there).
  try {
    await assert.rejects(runV1Cli(cliEntryProbe(env.project.database_path, env.project.project_id),
      { homeDirectory: env.home, actionServiceUrl: env.origin, localHost: fallbackHost }), REACHED_THE_PLATFORM);
    assert.deepEqual(fallbackOpened, [env.reference.storage_key]);
    const standalone = join(env.home, "standalone.db");
    await createStandaloneProject(standalone, "standalone");
    await assert.rejects(runV1Cli(cliEntryProbe(standalone, "standalone"),
      { homeDirectory: env.home, actionServiceUrl: "invalid-address", localHost: fallbackHost }), REACHED_THE_PLATFORM);
    assert.deepEqual(fallbackOpened, [env.reference.storage_key, standalone]);
  } finally { await fallbackHost.close(); }
});

// C-12 (specs/slimming-and-unified-permissions/spec.md §1.3): with the resident gone, the command line falls back to a Host in its own
// process, and that Host is a second writer of the Home unless it takes the Home's one lock first. Another process holding it refuses the
// fallback before any project is opened, and the project's library is left as it was.
test("C-12 W3-07-7-01 the command line's local fallback takes the Home's lock first: another holder refuses it before the project is opened", async t => {
  const env = await residentManagement(t); await env.stop();
  const digest = () => createHash("sha256").update(readFileSync(env.project.database_path)).digest("hex"), before = digest();
  const peer = await storageOwnerProcesses(t).start(join(env.home, "agent-runtime"));
  assert.equal((await peer.request("acquire")).state, "held");
  t.mock.method(console, "log", () => undefined);
  // Without the lock the fallback would open the project in this process and reach the platform (the control below).
  await assert.rejects(runV1Cli(cliEntryProbe(env.project.database_path, env.project.project_id), { homeDirectory: env.home, actionServiceUrl: env.origin }),
    { code: "storage.owner.busy" });
  assert.equal(digest(), before, "the project's library is unchanged");
  await peer.stop();
  await assert.rejects(runV1Cli(cliEntryProbe(env.project.database_path, env.project.project_id), { homeDirectory: env.home, actionServiceUrl: env.origin }),
    REACHED_THE_PLATFORM, "control: once the lock is free the same fallback reaches the platform");
});

// C-11 (specs/slimming-and-unified-permissions/spec.md §1.3): an installation's command line reaches its account's Home only through the
// resident that connected the account. When that resident is gone by the time the review is sent, the command line does not open the
// account's library in its own process (that would act with no account at all); the plain Home's fallback above is the contrast. The stand-in
// resident proves this Home on /health, connects the account, then stops listening, so the review finds no one.
test("C-11 W3-07-7-01 an installation's command line that loses its resident after connecting the account does not fall back to the Home in its own process", async t => {
  const env = await residentManagement(t); await env.stop();
  createPersonalNativeSession(env.home);
  const token = readFileSync(join(env.home, WEB_CONTROL_TOKEN_RELATIVE_PATH), "utf8").trim();
  const asked: string[] = [];
  const resident = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    asked.push(url.pathname);
    if (url.pathname === "/health") return sendWebHealth(response, 200, { status: "ok", desktop_tui: true }, token, url.searchParams.get("challenge"));
    if (url.pathname === ACTION_GATEWAY_PATH) {
      response.writeHead(200, { "content-type": "application/json", connection: "close" });
      response.end(JSON.stringify({ homeDirectory: env.home, controlToken: token }));
      resident.close();
      return;
    }
    response.writeHead(500, { connection: "close" }); response.end("{}");
  });
  await new Promise<void>(resolve => resident.listen(0, "127.0.0.1", resolve));
  t.after(() => { if (resident.listening) resident.close(); });
  const origin = `http://127.0.0.1:${(resident.address() as AddressInfo).port}`;
  const digest = () => createHash("sha256").update(readFileSync(env.project.database_path)).digest("hex"), before = digest();
  t.mock.method(console, "log", () => undefined);
  await assert.rejects(runV1Cli(cliEntryProbe(env.project.database_path, env.project.project_id), { homeDirectory: env.home, actionServiceUrl: origin }),
    { code: "actions.service_unavailable" });
  assert.deepEqual(asked, ["/health", ACTION_GATEWAY_PATH], "the account was connected and nothing else reached the stand-in");
  assert.equal(digest(), before, "the account's library is unchanged");
});

test("W3-07-7-01 an online refusal preserves its code and details and never opens a fallback project", async t => {
  const env = await residentManagement(t, { actionAvailability: (_caller, action) => action.capability_id === "goals.tree.review"
    ? { available: false, code: "goals.test_refused", reason: "常驻入口拒绝" } : { available: true } });
  const opened: string[] = [];
  const fallbackHost = createMolisWorkLocalHost({ onRuntimeOpen: ref => opened.push(ref.storage_key) });
  t.after(() => fallbackHost.close());
  const draft = await proposeChildGoal(managementGoals(env.host.actionClient(env.reference), env.project.project_id), "refused");
  await assert.rejects(runV1Cli(["review-request", "--db", env.project.database_path, "--json", JSON.stringify({ project_id: env.project.project_id, ...draft })],
    { homeDirectory: env.home, actionServiceUrl: env.origin, localHost: fallbackHost }), { code: "goals.test_refused", message: pageText("zh")("common.error.invalid") });
  // The refusal's own reason ("常驻入口拒绝") is the Host's diagnostic; the person gets the shared words for the refusal.
  assert.deepEqual(opened, []);
});

test("W3-07-7-03 an authorized management action tool still executes through the resident Runtime gateway and keeps its grants", async t => {
  const env = await residentManagement(t), actor = "runtime:management-actions";
  const action: ActionDefinition<{ text: string }, { saved: number }> = { capability_id: "unknown.management.save", operation: "command", action: {
    title: "Save management note", description: "Persistent routing fixture", kind: "operation", effect: "local_write", scope: "project", audiences: ["mcp"], permissions: ["notes:write"], subject_kinds: [],
    input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    output_schema: { type: "object", properties: { saved: { type: "integer" } }, required: ["saved"] } } };
  await env.host.withProject(env.reference, runtime => {
    runtime.store.db.exec("CREATE TABLE management_notes (actor TEXT NOT NULL, text TEXT NOT NULL)");
    env.host.actionRegistry(env.reference).registerProvider({ provider: { provider_id: "management-routing", title: "Routing", kind: "plugin", plugin_id: "37e15347-b504-4826-9537-0f7e8277bcfa" },
      definitions: [action], handlers: [{ ...action, handle: async (context, input) => {
        await context.beforeEffect?.();
        runtime.store.db.prepare("INSERT INTO management_notes VALUES (?, ?)").run(context.actor_id, (input as { text: string }).text);
        return { saved: Number((runtime.store.db.prepare("SELECT count(*) AS n FROM management_notes").get() as { n: number }).n) };
      } }] });
  });
  const context = { runtime_id: "management-actions", stable_work_context_id: "management-action-session", host_declares_stable: true };
  await env.catalog.bindRuntimeContext({ context, project_id: env.project.project_id, actor_id: "user" });
  const web = new LocalHostHttpClient({ origin: env.origin, controlToken: env.token });
  const reference = { capability_id: action.capability_id, provider_id: "management-routing" };
  await grantMcpAction(web, { clientId: actor, projectId: env.project.project_id, action: reference });
  const opened: string[] = [], fallbackHost = createMolisWorkLocalHost({ onRuntimeOpen: ref => opened.push(ref.storage_key) });
  changeMcpClientCredential(env.home, actor, "connect");
  const mcp = new LocalMcpServer(withMolisWorkProjectCatalog, "management", { projectId: env.project.project_id,
    databasePath: env.project.database_path, webBaseUrl: env.origin }, { homeDirectory: env.home, runtimeContext: context }, fallbackHost, env.origin);
  t.after(async () => { await mcp.close(); await fallbackHost.close(); });
  const message = { id: 1, method: "tools/call", params: { name: molisWorkActionToolName(action), arguments: { text: "唯一常驻写入" } } };
  const reply = await mcp.handleMessage(message) as { result: McpToolResult };
  assert.notEqual(reply.result.isError, true); assert.deepEqual(reply.result.structuredContent, { saved: 1 });
  const callId = reply.result._meta?.["molis-work/callId"];
  assert.deepEqual(env.host.callLog!.find(String(callId)).map(row => [row.capability_id, row.actor_id, row.audience]), [[action.capability_id, actor, "mcp"]]);
  await revokeMcpAction(web, { clientId: actor, projectId: env.project.project_id, action: reference });
  const refused = await mcp.handleMessage(message) as { result: McpToolResult };
  assert.equal(refused.result.isError, true);
  const rows = await env.host.withProject(env.reference, runtime => runtime.store.db.prepare("SELECT actor, text FROM management_notes").all() as { actor: string; text: string }[]);
  assert.deepEqual(rows.map(row => [row.actor, row.text]), [[actor, "唯一常驻写入"]]);
  assert.deepEqual(opened, [], "management action tools keep the resident execution and never fall back to a second project runtime");
});

// C-05 / C-11: the management port is the person's on this machine. A Runtime's MCP connection that sits beside a running resident, with
// the resident's address and starter configured the way the installed composition has them, still holds no management port: the
// review tool, and the decision no tool has, are refused before anything is forwarded, and the resident is neither started nor asked.
test("C-05 C-11 W3-07-7-03 a Runtime's MCP connection beside a running resident gets no management port: the review tool is refused and nothing reaches the resident", async t => {
  const env = await residentManagement(t);
  let forwarded = 0, started = 0;
  env.server.on("request", (request: { url?: string }) => { if (request.url === MANAGEMENT_ROUTE) forwarded += 1; });
  const fallbackHost = createMolisWorkLocalHost({});
  const runtime = new LocalMcpServer(withMolisWorkProjectCatalog, "runtime",
    { projectId: env.project.project_id, databasePath: env.project.database_path, webBaseUrl: env.origin },
    { homeDirectory: env.home, runtimeContext: { runtime_id: "runtime-beside-resident", stable_work_context_id: "resident-runtime", host_declares_stable: true } },
    fallbackHost, env.origin, async () => { started += 1; });
  t.after(async () => { await runtime.close(); await fallbackHost.close(); });
  const facts = await env.facts(), rows = env.host.callLog!.list(env.project.project_id).length;
  for (const [name, code] of [["molis_work_v1_review_request", "mcp.authority_denied"], ["molis_work_v1_review_decide", "mcp.tool_unknown"]] as const) {
    const reply = await runtime.handleMessage({ id: 1, method: "tools/call", params: { name,
      arguments: { database_path: env.project.database_path, project_id: env.project.project_id, request_key: "k" } } }) as { result: McpToolResult };
    assert.equal(reply.result.isError, true, `${name}: ${JSON.stringify(reply.result)}`);
    assert.equal((JSON.parse(reply.result.content[0]!.text) as { code?: string }).code, code, name);
  }
  assert.equal(forwarded, 0, "no management request reached the resident");
  assert.equal(started, 0, "the resident was not started for a Runtime");
  assert.equal(env.host.callLog!.list(env.project.project_id).length, rows, "no call row");
  assert.deepEqual(await env.facts(), facts, "no fact changed");
});

// C-02 / C-11 (trusted identity comes from the call's context, never from its input): the management doors take the Home, the resident's
// address and its control token from their own connection. The same names offered as tool or command arguments, pointing at a decoy Home and
// a decoy resident, reach nothing: the real resident answers each door's read as the person on this machine.
test("C-02 C-11 W3-07-7-03 the management doors take the Home, address and token from their connection: ones named in the arguments reach nothing", async t => {
  const env = await residentManagement(t);
  const decoyHits: string[] = [];
  const decoy = createServer((request, response) => { decoyHits.push(request.url ?? ""); response.writeHead(500, { connection: "close" }); response.end("{}"); });
  await new Promise<void>(done => decoy.listen(0, "127.0.0.1", done));
  t.after(() => { decoy.closeAllConnections(); decoy.close(); });
  const decoyOrigin = `http://127.0.0.1:${(decoy.address() as AddressInfo).port}`;
  const decoyHome = await mkdtemp(join(tmpdir(), "management-decoy-home-"));
  t.after(() => rm(decoyHome, { recursive: true, force: true }));
  const forged = { home: decoyHome, home_directory: decoyHome, homeDirectory: decoyHome, home_id: "forged-home", origin: decoyOrigin,
    action_service_url: decoyOrigin, actionServiceUrl: decoyOrigin, web_url: decoyOrigin, control_token: "x".repeat(env.token.length),
    controlToken: "x".repeat(env.token.length) };
  const draft = await proposeChildGoal(managementGoals(env.host.actionClient(env.reference), env.project.project_id), "forged-identity");
  const fallbackOpened: string[] = [];
  const fallbackHost = createMolisWorkLocalHost({ onRuntimeOpen: ref => fallbackOpened.push(ref.storage_key) });
  const ensured: string[][] = [];
  const context = { runtime_id: "management-identity", stable_work_context_id: "management-identity", host_declares_stable: true };
  // The installed MCP (it starts the resident first and never prepares a local project) and the embedded one.
  const installed = new LocalMcpServer(withMolisWorkProjectCatalog, "management", null, { homeDirectory: env.home, runtimeContext: context }, fallbackHost, env.origin,
    async (home, origin) => { ensured.push([home, origin]); });
  const embedded = new LocalMcpServer(withMolisWorkProjectCatalog, "management", null, { homeDirectory: env.home, runtimeContext: context }, fallbackHost, env.origin);
  t.after(async () => { await installed.close(); await embedded.close(); await fallbackHost.close(); });
  const beforeReads = env.host.callLog!.list(env.project.project_id);
  for (const [door, mcp] of [["installed", installed], ["embedded", embedded]] as const) {
    const reply = await mcp.handleMessage({ id: 1, method: "tools/call", params: { name: "molis_work_v1_review_request",
      arguments: { database_path: env.project.database_path, project_id: env.project.project_id, ...draft, ...forged } } }) as { result: McpToolResult };
    assert.notEqual(reply.result.isError, true, `${door}: ${JSON.stringify(reply.result)}`);
    const read = JSON.parse(reply.result.content.find(block => block.type === "text")!.text) as ReviewRequest;
    assert.equal((read.reference as { owner: { project_id: string } }).owner.project_id, env.project.project_id, door);
    assertUnloggedRead(env.host, env.project.project_id, beforeReads, reply.result._meta?.["molis-work/callId"]);
  }
  assert.deepEqual(ensured, [[env.home, env.origin]], "the installed door started the connection's resident, not the named one");
  const lines: string[] = []; const printing = t.mock.method(console, "log", (line: string) => { lines.push(line); });
  try {
    await runV1Cli(["review-request", "--db", env.project.database_path, "--json", JSON.stringify({ project_id: env.project.project_id, ...draft, ...forged })],
      { homeDirectory: env.home, actionServiceUrl: env.origin, localHost: fallbackHost });
  } finally { printing.mock.restore(); }
  const viaCli = JSON.parse(lines.at(-1)!) as ReviewRequest;
  assert.equal((viaCli.reference as { owner: { project_id: string } }).owner.project_id, env.project.project_id, "the command line's read came from the resident");
  assert.deepEqual(decoyHits, [], "nothing reached the address named in the arguments");
  assert.deepEqual(await readdir(decoyHome), [], "nothing was read into or written in the Home named in the arguments");
  assert.deepEqual(fallbackOpened, [], "no door fell back to a project of its own");
  assertWrittenNowhere(env.home, decoyHome, "the Home the arguments named");
});

// The installed management MCP hands even a request's validation to the resident before it prepares anything of its own: a database under a
// folder that was never made is the resident's to answer, and no folder, library or project is made or opened in the MCP's process.
test("W3-07-7-03 the installed management MCP forwards to the resident before any local preparation: an unknown database is the resident's answer", async t => {
  const env = await residentManagement(t);
  let forwarded = 0;
  env.server.on("request", (request: { url?: string }) => { if (request.url === MANAGEMENT_ROUTE) forwarded += 1; });
  const fallbackOpened: string[] = [], ensured: string[][] = [];
  const fallbackHost = createMolisWorkLocalHost({ onRuntimeOpen: ref => fallbackOpened.push(ref.storage_key) });
  const mcp = new LocalMcpServer(withMolisWorkProjectCatalog, "management", null, { homeDirectory: env.home,
    runtimeContext: { runtime_id: "management-forward-first", stable_work_context_id: "management-forward-first", host_declares_stable: true } },
    fallbackHost, env.origin, async (home, origin) => { ensured.push([home, origin]); });
  t.after(async () => { await mcp.close(); await fallbackHost.close(); });
  const folder = join(env.home, "never-made"), facts = await env.facts();
  const reply = await mcp.handleMessage({ id: 1, method: "tools/call", params: { name: "molis_work_v1_review_request",
    arguments: { database_path: join(folder, "project.db"), project_id: env.project.project_id, ...env.body().input as object } } }) as { result: McpToolResult };
  assert.equal(reply.result.isError, true, JSON.stringify(reply.result));
  const code = (JSON.parse(reply.result.content[0]!.text) as { code?: string }).code;
  // The resident's refusal (that library is not one of this Home's projects), not the MCP's own `mcp.not_found` for a missing file.
  assert.equal(code, "actions.scope_mismatch");
  assert.deepEqual(ensured, [[env.home, env.origin]], "the resident was started first");
  assert.equal(forwarded, 1, "the request went to the resident");
  assert.equal(existsSync(folder), false, "no folder was made");
  assert.deepEqual(fallbackOpened, [], "no project was opened in the MCP's process");
  assert.deepEqual(await env.facts(), facts);
});
