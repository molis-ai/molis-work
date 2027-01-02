// S-36, S-37: who may continue a prepared connector request, and whose project MCP a caller manages.
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assistantConnectionCard, ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { connectorCliActions, connectorLocalActions, connectorSetupExecuteAction } from "@molis-ai/molis-work-service-connectors/testing";
import { connectorManagementActions, connectorSetupAction, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, presentActionResult, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantCard } from "@molis-ai/molis-work-contracts/services/assistant";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { inAssistantPage } from "./fixtures/assistant-saved-text.js";
import { tokenCard } from "./fixtures/integration-plugins.js";
import { useLocalCli, useLocalVercel } from "./fixtures/connector-local-cli.js";
import { MCP_FIXTURE } from "./fixtures/mcp-notes-server.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { openTestHome, serveTestHost, testProjectReference } from "./fixtures/test-home.js";

type TestHome = Awaited<ReturnType<typeof openTestHome>>;
type Client = ReturnType<TestHome["host"]["homeActionClient"]>;
type Request = { authorization_id: string };
type CardWork = Parameters<typeof assistantConnectionCard>[2];
const preparer: ActionCallContext = { actor_id: "connector-preparer", runtime_session_id: "preparing-session", audience: "agent", principal: { kind: "assistant" }, project_id: null,
  permissions: ["connectors:management:read", "connectors:management:write", "mcp:external"] };

/**
 * One request prepared in the Home and one in a project, and every continuation that is not its preparer's: another person, another
 * session, the same person and session from inside a project (a project client reaches these Home actions, so only the initiator check
 * refuses it), and the project's request continued from the Home.
 */
async function continuations(home: TestHome, prepare: (client: Client, caller: ActionCallContext) => Promise<unknown>) {
  const project = await home.createProject("Continuing project"), homeClient = home.host.homeActionClient(), projectClient = home.host.actionClient(project.reference);
  const inProject = { ...preparer, project_id: project.project_id };
  const request = async (client: Client, caller: ActionCallContext): Promise<Request> => ({ authorization_id: (await prepare(client, caller) as Request).authorization_id });
  const fromHome = await request(homeClient, preparer), fromProject = await request(projectClient, inProject);
  return { fromHome, refused: [
    { who: "another person", client: homeClient, caller: { ...preparer, actor_id: "someone-else" }, request: fromHome },
    { who: "another session", client: homeClient, caller: { ...preparer, runtime_session_id: "another-session" }, request: fromHome },
    { who: "the same person and session in a project", client: projectClient, caller: inProject, request: fromHome },
    { who: "the project's preparer from the Home", client: homeClient, caller: preparer, request: fromProject },
  ] };
}

test("S-37 a prepared local launch continues only for the person, project and session that prepared it", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient();
  writeFileSync(join(home.home, "tool.mjs"), MCP_FIXTURE);
  const { fromHome, refused } = await continuations(home, (client, caller) => client.invoke(caller, connectorLocalActions.prepare, { display_name: "My local tool", source: { kind: "executable", executable: realpathSync(process.execPath) }, args: ["tool.mjs"], cwd: realpathSync(home.home), environment_names: [] }));
  for (const { who, client, caller, request } of refused)
    await assert.rejects(client.invoke(caller, connectorLocalActions.execute, request), { code: "connector.setup.foreign_request" }, who);
  assert.deepEqual(withConnectorConnections(home.home, store => store.list()), [], "a refused continuation launches and saves nothing");
  const result = await actions.invoke(preparer, connectorLocalActions.execute, fromHome) as { status: string };
  assert.equal(result.status, "connected", "the refusals left the request for its own preparer");
});

test("S-37 a prepared CLI connects only for the person, project and session that prepared it", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), cli = useLocalVercel(t, home.home), actions = home.host.homeActionClient();
  const { fromHome, refused } = await continuations(home, (client, caller) => client.invoke(caller, connectorCliActions.prepare, cli.input));
  for (const { who, client, caller, request } of refused)
    await assert.rejects(client.invoke(caller, connectorCliActions.connect, request), { code: "connector.setup.foreign_request" }, who);
  assert.deepEqual(cli.calls(), [], "a refused continuation runs nothing");
  assert.deepEqual(withConnectorConnections(home.home, store => store.list()), [], "a refused continuation connects and saves nothing");
  // The preparer gets past the initiator check and only then fails on the client's account check (nobody has signed in yet): without
  // this, a request that stopped recording its initiator would be refused for everyone, and every refusal above would still pass.
  await assert.rejects(actions.invoke(preparer, connectorCliActions.connect, fromHome), (error: { code?: string }) => {
    assert.notEqual(error.code, "connector.setup.foreign_request", "the request was left for its own preparer"); return true;
  });
  assert.ok(cli.calls().length > 0, "its own preparer reached the person's client");
});

type Status = { status: string };
/** The preparer's first connect fails on the client's account check (nobody has signed in yet), which leaves the request failed. */
async function failedCli(home: TestHome, cli: ReturnType<typeof useLocalVercel>, request: Request) {
  const actions = home.host.homeActionClient();
  await assert.rejects(actions.invoke(preparer, connectorCliActions.connect, request), (error: { code?: string }) => error.code !== "connector.setup.foreign_request");
  assert.equal((await actions.invoke(preparer, connectorManagementActions.authorization, request) as Status).status, "failed");
  return cli.calls().length;
}

test("S-37 a failed CLI request is reopened only by the person, project and session that prepared it", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), cli = useLocalVercel(t, home.home), actions = home.host.homeActionClient();
  const { fromHome, refused } = await continuations(home, (client, caller) => client.invoke(caller, connectorCliActions.prepare, cli.input));
  const ran = await failedCli(home, cli, fromHome);
  for (const { who, client, caller, request } of refused)
    await assert.rejects(client.invoke(caller, connectorCliActions.connect, request), { code: "connector.setup.foreign_request" }, who);
  assert.equal(cli.calls().length, ran, "a refused reopen runs nothing");
  assert.equal((await actions.invoke(preparer, connectorManagementActions.authorization, fromHome) as Status).status, "failed", "a refused reopen leaves the request failed");
});

test("S-37 a cancelled, expired or connected CLI request is never reopened", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), cli = useLocalVercel(t, home.home), actions = home.host.homeActionClient();
  const prepare = async () => ({ authorization_id: (await actions.invoke(preparer, connectorCliActions.prepare, cli.input) as Request).authorization_id });
  const cancelled = await prepare();
  await failedCli(home, cli, cancelled);
  assert.equal((await actions.invoke(preparer, connectorManagementActions.cancel, cancelled) as Status).status, "cancelled");
  let ran = cli.calls().length;
  await assert.rejects(actions.invoke(preparer, connectorCliActions.connect, cancelled), { code: "connector.connection.invalid" }, "a cancelled request");
  assert.equal(cli.calls().length, ran, "a cancelled request runs nothing");
  assert.equal((await actions.invoke(preparer, connectorManagementActions.authorization, cancelled) as Status).status, "cancelled");

  const connected = await prepare();
  writeFileSync(join(cli.state, "identity"), "local-account", { mode: 0o600 });
  assert.equal((await actions.invoke(preparer, connectorCliActions.connect, connected) as Status).status, "connected");
  ran = cli.calls().length;
  assert.equal((await actions.invoke(preparer, connectorCliActions.connect, connected) as Status).status, "connected", "a connected request answers with its connection");
  assert.equal(cli.calls().length, ran, "a connected request runs nothing again");
  assert.equal(withConnectorConnections(home.home, store => store.list()).length, 1, "a connected request saves no second connection");

  const expired = await prepare();
  const now = Date.now(); t.mock.method(Date, "now", () => now + 25 * 60 * 60_000);
  await assert.rejects(actions.invoke(preparer, connectorCliActions.connect, expired), { code: "connector.connection.invalid" }, "an expired request");
  assert.equal(cli.calls().length, ran, "an expired request runs nothing");
  assert.equal((await actions.invoke(preparer, connectorManagementActions.authorization, expired) as Status).status, "expired");
});

test("S-37 a failed CLI request past its original expiry is refused and a reopen never extends it", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), cli = useLocalVercel(t, home.home), actions = home.host.homeActionClient();
  const request = { authorization_id: (await actions.invoke(preparer, connectorCliActions.prepare, cli.input) as Request).authorization_id };
  await failedCli(home, cli, request);
  const now = Date.now(), clock = t.mock.method(Date, "now", () => now + 24 * 60 * 60_000 - 5 * 60_000);
  // Five minutes before the original lifetime ends the preparer reopens it; nobody has signed in, so it fails again.
  const ran = await failedCli(home, cli, request);
  // A minute past the original lifetime: an attempt that had restarted the clock would still be open here.
  clock.mock.mockImplementation(() => now + 24 * 60 * 60_000 + 60_000);
  assert.equal((await actions.invoke(preparer, connectorManagementActions.authorization, request) as Status).status, "expired", "the reopen did not extend the original lifetime");
  writeFileSync(join(cli.state, "identity"), "local-account", { mode: 0o600 });
  await assert.rejects(actions.invoke(preparer, connectorCliActions.connect, request), { code: "connector.connection.invalid" });
  assert.equal(cli.calls().length, ran, "a failed request past its expiry runs nothing");
  assert.equal((await actions.invoke(preparer, connectorManagementActions.cancel, request) as Status).status, "expired", "it cannot be cancelled back to life either");
  assert.deepEqual(withConnectorConnections(home.home, store => store.list()), [], "nothing was connected");
});

test("a CLI request left mid-check when the Host stopped reads as failed at the next start and is retried within its original lifetime", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient();
  // The account check waits until the test lets it go, so the request is still pending when the Host stops.
  const cli = useLocalCli(t, home.home, "vercel", `
if(args[0]==='--version'){process.stdout.write('Vercel CLI 1.2.3');process.exit(0);}
const done=()=>fs.existsSync(path.join(own,'identity'))||fs.existsSync(path.join(own,'release'));
if(args[0]==='whoami'){const wait=setInterval(()=>{if(!done())return;clearInterval(wait);if(!fs.existsSync(path.join(own,'identity')))process.exit(2);process.stdout.write(fs.readFileSync(path.join(own,'identity')));},20);}
else if(!fs.existsSync(path.join(own,'identity')))process.exit(2);
else if(command==='project ls --format=json')process.stdout.write(JSON.stringify({projects:[{name:'local-client-project'}]}));
else process.exit(3);`);
  // A test that fails mid-check still lets the client go, unless the Home is already gone with it.
  t.after(() => { if (existsSync(cli.state)) writeFileSync(join(cli.state, "release"), ""); });
  const prepare = async (display_name: string) => ({ authorization_id: (await actions.invoke(preparer, connectorCliActions.prepare, { service_id: "vercel", display_name }) as Request).authorization_id });
  const status = async (request: Request) => (await actions.invoke(preparer, connectorManagementActions.authorization, request) as Status).status;
  // Two plans, so preparing the second does not hand back the first.
  const interrupted = await prepare("Local Vercel"), untouched = await prepare("Other Vercel");
  assert.notEqual(interrupted.authorization_id, untouched.authorization_id);
  const checking = actions.invoke(preparer, connectorCliActions.connect, interrupted);
  while (!cli.calls().some(call => call[0] === "whoami")) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(await status(interrupted), "pending", "the check is under way");
  // The next start of this Home's Host (its web server) finds the request with no client left to finish it.
  await home.close();
  await serveTestHost(t, { home: home.home, host: home.host });
  assert.equal(await status(interrupted), "failed", "a request left mid-check reads as failed at the next start");
  assert.equal(await status(untouched), "prepared", "a request that had not started stays as it was");
  writeFileSync(join(cli.state, "release"), "");
  await assert.rejects(checking, (error: unknown) => error instanceof Error && (Boolean((error as { code?: string }).code) || /interrupted|cancelled|abort|failed|ended|exit/i.test(error.message)), "the interrupted check ends without connecting");
  assert.equal(await status(interrupted), "failed");
  assert.deepEqual(withConnectorConnections(home.home, store => store.list()), [], "nothing was connected by the interrupted check");
  writeFileSync(join(cli.state, "identity"), "local-account", { mode: 0o600 });
  assert.equal((await actions.invoke(preparer, connectorCliActions.connect, interrupted) as Status).status, "connected", "it is retried within its original lifetime");
});

test("S-37 a prepared credential-free MCP connects only for the person, project and session that prepared it", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient();
  // Nothing listens here: a continuation that got past the initiator check would fail on connecting, not with foreign_request.
  const { fromHome, refused } = await continuations(home, (client, caller) => client.invoke(caller, connectorSetupAction, { service_id: "mcp-bearer", method: "mcp",
    display_name: "Prepared MCP", endpoint: "http://127.0.0.1:9/mcp", authentication: "none", transport: "http" }));
  for (const { who, client, caller, request } of refused)
    await assert.rejects(client.invoke(caller, connectorSetupExecuteAction, request), { code: "connector.setup.foreign_request" }, who);
  assert.deepEqual(withConnectorConnections(home.home, store => store.list()), [], "a refused continuation saves nothing");
  // The preparer gets past the initiator check and only then fails on connecting: without this, a request that stopped recording its
  // initiator would be refused for everyone, and every refusal above would still pass.
  await assert.rejects(actions.invoke(preparer, connectorSetupExecuteAction, fromHome), (error: { code?: string }) => {
    assert.notEqual(error.code, "connector.setup.foreign_request", "the request was left for its own preparer");
    assert.match(String(error.code), /^connector\.mcp\./, "it failed on connecting to the endpoint nothing listens on");
    return true;
  });
});

// RAC-1478: the four callers who may not continue a request may not read it either, and the preparer still reads the setup it prepared.
test("S-37 a prepared request is read only for the person, project and session that prepared it", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient();
  const { fromHome, refused } = await continuations(home, (client, caller) => client.invoke(caller, connectorSetupAction, { service_id: "mcp-bearer", method: "mcp",
    display_name: "Prepared MCP", endpoint: "http://127.0.0.1:9/mcp", authentication: "none", transport: "http" }));
  for (const { who, client, caller, request } of refused)
    await assert.rejects(client.invoke(caller, connectorManagementActions.authorization, request), { code: "connector.setup.foreign_request" }, who);
  const read = await actions.invoke(preparer, connectorManagementActions.authorization, fromHome) as { status: string; setup?: unknown };
  assert.equal(read.status, "prepared", "the refusals did not end the request of its own preparer");
  assert.ok(read.setup, "the preparer still reads the setup it prepared");
});

// RAC-1479: a refused cancel leaves the request prepared; only its preparer cancels it.
test("S-37 a prepared request is cancelled only for the person, project and session that prepared it", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), cli = useLocalVercel(t, home.home), actions = home.host.homeActionClient();
  const { fromHome, refused } = await continuations(home, (client, caller) => client.invoke(caller, connectorCliActions.prepare, cli.input));
  const state = () => actions.invoke(preparer, connectorManagementActions.authorization, fromHome) as Promise<{ status: string }>;
  assert.equal((await state()).status, "prepared");
  for (const { who, client, caller, request } of refused)
    await assert.rejects(client.invoke(caller, connectorManagementActions.cancel, request), { code: "connector.setup.foreign_request" }, who);
  assert.equal((await state()).status, "prepared", "a refused cancel did not end the request of its own preparer");
  assert.equal((await actions.invoke(preparer, connectorManagementActions.cancel, fromHome) as { status: string }).status, "cancelled",
    "the preparer still cancels its own request");
});

// ASC-69: the action snapshot leaves `result_view` out of its hash, so this pins the declaration that makes the Assistant draw a
// connection card for `connectors.setup.prepare@1`: its pointer names a required string of the output.
test("ASC-69 connectors.setup.prepare declares its pending connection at a required string of its output", () => {
  const { result_view, output_schema } = connectorSetupAction.action;
  assert.equal(result_view?.pending_connection?.authorization_pointer, "/authorization_id");
  const schema = output_schema as { required?: string[]; properties?: Record<string, { type?: unknown }> };
  assert.ok(schema.required?.includes("authorization_id"), "the pointer names a required output field");
  assert.equal(schema.properties?.authorization_id?.type, "string", "the pointer names a string");
});

// ASC-69, S-37: the card reads and cancels the authorization a pending-connection result presents only as whoever prepared it, so an
// id from another runtime session draws no card and cancels nothing.
test("ASC-69 S-37 a presented pending connection is read and cancelled only by the session that prepared it", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient();
  const output = await actions.invoke(preparer, connectorSetupAction, { service_id: "mcp-bearer", method: "mcp", display_name: "Prepared MCP",
    endpoint: "http://127.0.0.1:9/mcp", authentication: "none", transport: "http" }) as Request;
  const presented = presentActionResult(connectorSetupAction.action.result_view, output)?.pending_connection;
  assert.deepEqual(presented, { authorization_id: output.authorization_id }, "the result presents the prepared authorization");
  const request = { authorization_id: presented?.authorization_id ?? "" }, elsewhere = { ...preparer, runtime_session_id: "another-session" };
  await assert.rejects(actions.invoke(elsewhere, connectorManagementActions.authorization, request), { code: "connector.setup.foreign_request" },
    "another session cannot read it, so it draws no card");
  await assert.rejects(actions.invoke(elsewhere, connectorManagementActions.cancel, request), { code: "connector.setup.foreign_request" },
    "another session cannot cancel it");
  assert.equal((await actions.invoke(preparer, connectorManagementActions.authorization, request) as { status: string }).status, "prepared",
    "the refusals left the request to its own session");
  assert.equal((await actions.invoke(preparer, connectorManagementActions.cancel, request) as { status: string }).status, "cancelled",
    "its own session still cancels it");
});

// ASC-69, S-37: the Assistant's card for that result reads and cancels as the person in the work's own project and runtime session, with
// the id the Host kept on the card: a work whose session did not prepare the request gets only the 「继续接入」 link, and its cancel is
// refused without ending the request; the work that prepared it draws the card and cancels it.
test("ASC-69 S-37 the Assistant's connection card reads and cancels only the request its own work's session prepared", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), partition = await testProjectReference(home.host, home.home)(PERSONAL_SPACE_PROJECT_ID);
  const actions = home.host.actionClient(partition);
  const assistant = { ...preparer, actor_id: LOCAL_PERSON_ACTOR_ID, project_id: partition.project_id, runtime_session_id: "assistant-session" };
  const prepared = await actions.invoke(assistant, connectorSetupAction, { service_id: "github", method: "token", display_name: "Work account" }) as Request;
  const card = { status: "done", presentation: { summary: "接入方案已准备", pending_connection: { authorization_id: prepared.authorization_id } } } as AssistantCard;
  const work = (session: string) => ({ project_ref: partition, scope: { kind: "project", project_id: partition.project_id }, session_id: session }) as CardWork;
  const cardView = (session: string, card: AssistantCard, step: "read" | "cancel") =>
    inAssistantPage("zh", () => assistantConnectionCard(home.host, home.home, work(session), card, step, uiText.text));
  const state = async () => (await actions.invoke(assistant, connectorManagementActions.authorization, { authorization_id: prepared.authorization_id }) as { status: string }).status;
  assert.deepEqual(await cardView("another-session", card, "read"), { state: "link" },
    "another session's work draws no card, only the link");
  await assert.rejects(cardView("another-session", card, "cancel"), { code: "connector.setup.foreign_request" },
    "another session's work cannot cancel it");
  assert.equal(await state(), "prepared", "the refused cancel left the request to the session that prepared it");
  await assert.rejects(home.host.homeActionClient().invoke({ ...assistant, project_id: null }, connectorManagementActions.authorization,
    { authorization_id: prepared.authorization_id }), { code: "connector.setup.foreign_request" }, "the same person and session at Home cannot read the partition's request");
  const drawn = await cardView("assistant-session", card, "read");
  assert.equal(drawn.state, "prepared");
  assert.ok("html" in drawn && drawn.html.includes("data-connection-need-key") && drawn.html.includes("GitHub"), "its own work draws the key card for the service");
  const version = await tokenCard(home.home, "github");
  assert.ok(version.generation);
  assert.deepEqual("setup" in drawn ? drawn.setup : null, { ...version, method: "token", display_name: "Work account", setup_id: prepared.authorization_id },
    "the page gets only the non-secret plan");
  const cancelled = await cardView("assistant-session", card, "cancel");
  assert.equal(cancelled.state, "cancelled"); assert.equal(await state(), "cancelled", "its own work cancels it");
  await assert.rejects(cardView("assistant-session", { ...card, presentation: { summary: "x" } } as AssistantCard, "read"),
    { code: "assistant.not_found" }, "a card without a pending connection has none to read");
});

test("S-104 a key from the Assistant's own prepared card is accepted only with its original service version", async t => {
  const home = await openTestHome(t), partition = await testProjectReference(home.host, home.home)(PERSONAL_SPACE_PROJECT_ID);
  const assistant = { ...preparer, actor_id: LOCAL_PERSON_ACTOR_ID, project_id: partition.project_id, runtime_session_id: "work-session" };
  const plan = { service_id: "github", method: "token", display_name: "Work account" };
  const { authorization_id } = await home.host.actionClient(partition).invoke(assistant, connectorSetupAction, plan) as Request;
  const card = { status: "done", presentation: { summary: "Setup", pending_connection: { authorization_id } } } as AssistantCard;
  const work = { project_ref: partition, scope: { kind: "project", project_id: partition.project_id }, session_id: assistant.runtime_session_id } as CardWork;
  const read = () => inAssistantPage("en", () => assistantConnectionCard(home.host, home.home, work, card, "read", uiText.text));
  const view = await read();
  assert.ok("setup" in view && view.setup);
  const { service_id, display_name, setup_id, generation } = view.setup;
  const sent = oauthNetwork(t, () => Response.json({ login: "fixture-octocat", id: 7 }));
  const submit = (version?: string) => home.web.post("/api/settings/connectors/connections", {
    service_id, display_name, setup_id, generation: version, token: "fixture-card-candidate",
  });
  for (const wrong of [undefined, randomUUID()]) await assert.rejects(submit(wrong), { code: "connector.connection.invalid" });
  assert.deepEqual(sent, []);
  assert.equal((await read()).state, "prepared");
  await submit(generation);
  assert.deepEqual(sent, ["https://api.github.com/user"]);
  assert.equal((await read()).state, "connected");
});

// RAC-1479 order proof: the initiator check must come before beforeEffect, so a refused cancel adds no effect boundary of its own to
// the dispatch baseline. The assertion below states why that is the baseline and not zero.
test("S-37 a refused cancellation is refused before the call's effect boundary", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient();
  const prepared = await actions.invoke(preparer, connectorSetupAction, { service_id: "mcp-bearer", method: "mcp", display_name: "Prepared MCP",
    endpoint: "http://127.0.0.1:9/mcp", authentication: "none", transport: "http" }) as Request;
  const request = { authorization_id: prepared.authorization_id };
  // Dispatching a call asks the caller's validate_authority once before any handler runs, so a control's beforeEffect is reached once for
  // every call, refused or not. That dispatch count is the baseline: a read handler has no effect boundary of its own, so reading the
  // request measures it. The cancel handler asks for its effect boundary exactly once, so an accepted cancel is baseline + 1 and a refused
  // one must stay at the baseline. That is "the initiator check comes before beforeEffect", not "beforeEffect is never reached at all".
  let boundaries = 0;
  const control = { beforeEffect: async () => { boundaries += 1; } };
  const bound = (caller: ActionCallContext) => bindActionClient(home.host.homeActionClient(), () => caller);
  await bound(preparer).invoke(connectorManagementActions.authorization, request, control);
  const baseline = boundaries;
  assert.equal(baseline, 1, "one authority check before dispatch, and no effect boundary of a read handler");
  boundaries = 0;
  await assert.rejects(bound({ ...preparer, runtime_session_id: "another-session" }).invoke(connectorManagementActions.cancel, request, control),
    { code: "connector.setup.foreign_request" });
  assert.equal(boundaries, baseline, "a refused cancel adds no effect boundary of its own to the dispatch baseline");
  boundaries = 0;
  assert.equal((await bound(preparer).invoke(connectorManagementActions.cancel, request, control) as { status: string }).status, "cancelled");
  assert.equal(boundaries, baseline + 1, "the accepted cancel reached the effect boundary of its handler");
});

// RAC-1480: a page-started request records no initiator, so every action caller is refused; the person's own page routes still read and
// cancel it.
test("S-37 a request started by the page has no action reader or canceller but stays readable and cancellable from the page", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient();
  oauthNetwork(t, async url => {
    assert.equal(url, "https://github.com/login/device/code");
    return Response.json({ device_code: "fixture-private-device", user_code: "ABCD-EFGH", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5 });
  });
  const started = await home.web.post<Request>("/api/settings/connectors/methods/device/start", { service_id: "github", client_id: "fixture-app", display_name: "Work account" });
  const request = { authorization_id: started.authorization_id };
  await assert.rejects(actions.invoke(preparer, connectorManagementActions.authorization, request), { code: "connector.setup.foreign_request" },
    "the page keeps no initiator, so no action caller reads it");
  await assert.rejects(actions.invoke(preparer, connectorManagementActions.cancel, request), { code: "connector.setup.foreign_request" },
    "the page keeps no initiator, so no action caller cancels it");
  const path = `/api/settings/connectors/authorizations/${started.authorization_id}`;
  assert.equal((await home.web.get<{ status: string }>(path)).status, "pending", "the page still reads its own pending request");
  assert.equal((await home.web.delete<{ status: string }>(path)).status, "cancelled", "the page still cancels its own request");
});

// RAC-1481: an id that names nothing and an id that names someone else's request are refused with the same code and words, on read and
// on cancel, so neither reveals whether the request exists.
test("S-37 an unknown or someone else's request is refused the same way on read and cancel", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient();
  const prepared = await actions.invoke(preparer, connectorSetupAction, { service_id: "github", method: "token", display_name: "Work account" }) as Request;
  const otherSession = { ...preparer, runtime_session_id: "another-session" };
  const answer = async (run: () => Promise<unknown>) => { try { await run(); } catch (error) { return error as { code?: string; message?: string; text_key?: string; text_args?: unknown }; } assert.fail("a request of another session was reached"); };
  const refusal = async (step: typeof connectorManagementActions.authorization, id: string) => (await answer(() => actions.invoke(otherSession, step, { authorization_id: id })))!;
  const foreignRead = await refusal(connectorManagementActions.authorization, prepared.authorization_id);
  const unknownRead = await refusal(connectorManagementActions.authorization, randomUUID());
  const foreignCancel = await refusal(connectorManagementActions.cancel, prepared.authorization_id);
  const unknownCancel = await refusal(connectorManagementActions.cancel, randomUUID());
  for (const refused of [foreignRead, unknownRead, foreignCancel, unknownCancel]) {
    assert.equal(refused.code, "connector.setup.foreign_request");
    assert.equal(refused.text_key, "workbench.connectors.error.foreign-request");
    assert.equal(refused.text_args, undefined);
  }
  for (const refused of [unknownRead, foreignCancel, unknownCancel]) {
    assert.equal(refused.message, foreignRead.message, "a request that is not the caller's is refused the same way whatever the id names");
    assert.doesNotMatch(String(refused.message), new RegExp(prepared.authorization_id));
    assert.doesNotMatch(String(refused.message), /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/);
  }
});

// RAC-1482: this task tightens ownership only; expiry keeps its contract. The preparer still reads its own request as expired, and
// everyone else is refused whatever the expiry.
test("S-37 an expired request stays expired for its preparer and is refused to everyone else", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient();
  const prepared = await actions.invoke(preparer, connectorSetupAction, { service_id: "github", method: "token", display_name: "Work account" }) as Request;
  const request = { authorization_id: prepared.authorization_id };
  const now = Date.now(); t.mock.method(Date, "now", () => now + 25 * 60 * 60_000);
  assert.equal((await actions.invoke(preparer, connectorManagementActions.authorization, request) as { status: string }).status, "expired",
    "the preparer still reads its own request as expired, exactly as before");
  for (const step of [connectorManagementActions.authorization, connectorManagementActions.cancel])
    await assert.rejects(actions.invoke({ ...preparer, runtime_session_id: "another-session" }, step, request), { code: "connector.setup.foreign_request" },
      "an expired request is still refused to everyone who did not prepare it");
});

test("S-36 project MCP management sees and changes only the caller's own project; Home management sees every project", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), [mine, theirs] = [await home.createProject("Own MCP"), await home.createProject("Other MCP")];
  const library = (await ensureSystemAgentService(home.host, home.home).mcpLibrary())!;
  const save = (project: typeof mine, label: string) => {
    const owner = { project_id: project.project_id, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" };
    return library.save(owner, { expected_version: 0, label, transport: "http", enabled: true, connect_timeout_ms: 3000, idle_timeout_ms: 3000, endpoint: "http://127.0.0.1:9/mcp", auth: { kind: "none" } })
      .then(server => ({ owner, id: server.id }));
  };
  const own = await save(mine, "Own service"), foreign = await save(theirs, "Other service");
  const ids = async (client: ReturnType<typeof home.host.homeActionClient>, caller: ActionCallContext) =>
    ((await client.invoke(caller, connectorManagementActions.list, {})) as { connections: Array<{ connection_id: string }> }).connections.map(row => row.connection_id).filter(id => id === own.id || id === foreign.id).sort();
  const inProject = { ...preparer, project_id: mine.project_id }, client = home.host.actionClient(mine.reference);
  assert.deepEqual(await ids(client, inProject), [own.id], "a project caller's list holds only its own project's MCP");
  for (const [step, input] of [[connectorManagementActions.control, { connection_id: foreign.id, action: "disable" }],
    [connectorManagementActions.remove, { connection_id: foreign.id }], [connectorManagementActions.check, { connection_id: foreign.id }]] as const)
    await assert.rejects(client.invoke(inProject, step, input), { code: "connector.project_mcp.unknown" });
  assert.deepEqual((await library.list(foreign.owner)).map(server => [server.id, server.enabled, server.version]), [[foreign.id, true, 1]], "another project's connection is untouched");
  await client.invoke(inProject, connectorManagementActions.control, { connection_id: own.id, action: "disable" });
  assert.equal((await library.list(own.owner))[0]!.enabled, false, "the caller's own project connection is still managed");
  const homeClient = home.host.homeActionClient();
  assert.deepEqual(await ids(homeClient, preparer), [own.id, foreign.id].sort(), "Home management sees every project's MCP");
  await homeClient.invoke(preparer, connectorManagementActions.control, { connection_id: foreign.id, action: "disable" });
  assert.equal((await library.list(foreign.owner))[0]!.enabled, false, "and changes any of them");
});
