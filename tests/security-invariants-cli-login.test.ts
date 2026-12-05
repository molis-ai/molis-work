import assert from "node:assert/strict";
import test from "node:test";
import { connectorCliActions, connectorManagementActions, connectorRecordActions, CONNECTOR_RECORDS_READ, withConnectorConnections, MolisWorkLocalHost, connectorSetupIntentAction, holdConnectorAuthorizationsForSession } from "@molis-ai/molis-work-app-local-host";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { useLocalVercel } from "./fixtures/connector-local-cli.js";
import { openTestHome, serveTestHost } from "./fixtures/test-home.js";

const caller: ActionCallContext = { actor_id: "cli-connector", runtime_session_id: "cli-login-session", audience: "agent", principal: { kind: "assistant" }, project_id: null,
  permissions: ["connectors:management:read", "connectors:management:write", CONNECTOR_RECORDS_READ, "connections:use"] };
type Setup = { authorization_id: string; url: string };
type Status = { status: string; connection_id: string; completion_ready?: boolean };

async function eventually(run: () => Promise<boolean>, message: string) {
  const deadline = Date.now() + 10_000;
  while (!await run()) { assert.ok(Date.now() < deadline, message); await new Promise(resolve => setTimeout(resolve, 20)); }
}
const exited = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };

test("S-36 ASC-07 ASC-14 ASC-19 ASC-22: the person's own CLI keeps its own login, connects after the page leaves, survives restart and reads through the shared owner", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), client = useLocalVercel(t, home.home), actions = home.host.homeActionClient();
  const request = await actions.invoke(caller, connectorCliActions.prepare, client.input) as Setup;
  const denied = await fetch(home.origin + "/api/settings/connectors/methods/cli/login", { method: "POST", body: JSON.stringify({ service_id: "vercel", setup_id: request.authorization_id }), headers: { "content-type": "application/json" } });
  assert.equal(denied.status, 403); assert.deepEqual(client.calls(), [], "a request without the person's page session starts nothing");
  const state = () => actions.invoke(caller, connectorManagementActions.authorization, { authorization_id: request.authorization_id }) as Promise<Status>;
  assert.equal((await state()).status, "prepared");
  await assert.rejects(actions.invoke(caller, connectorCliActions.connect, { authorization_id: request.authorization_id }), /登录/);
  assert.equal((await state()).status, "failed"); assert.deepEqual(withConnectorConnections(home.home, store => store.list()), []);
  // The client is the person's own and stays installed, so a failed check keeps the same request open for sign-in and a retry.
  const page = await (await fetch(home.origin + request.url)).text();
  assert.match(page, /客户端还没接上/); assert.match(page, /data-cli-state="ready" aria-live=/); assert.match(page, /<button[^>]*data-cli-login>/);
  await assert.rejects(home.web.post("/api/settings/connectors/methods/cli/login", { service_id: "github", setup_id: request.authorization_id }));
  const job = await home.web.post<{ job_id: string }>("/api/settings/connectors/methods/cli/login", { service_id: "vercel", setup_id: request.authorization_id });
  await eventually(async () => (await home.web.post<{ output: string }>("/api/settings/connectors/methods/cli/job", { job_id: job.job_id })).output.includes("Enter fixture login:"),
    "login must reach the client's real PTY prompt outside the Home and without the Host's own environment");
  const resumed = await (await fetch(home.origin + request.url)).text(); assert.match(resumed, new RegExp(`data-cli-job="${job.job_id}"`));
  assert.doesNotMatch(JSON.stringify(await state()), /cli_job|Enter fixture login/);
  const echo = await home.web.post("/api/settings/connectors/methods/cli/job", { job_id: job.job_id, input: "cli-private-login-input" }); assert.doesNotMatch(JSON.stringify(echo), /cli-private-login-input/);
  // No page/client submits cli/connect; the Host must finish the original request on process exit.
  await eventually(async () => (await state()).status === "connected", "successful CLI login must complete its original request without an open page");
  const connected = await state();
  assert.equal(withConnectorConnections(home.home, store => store.list()).length, 1);
  await actions.invoke(caller, connectorCliActions.connect, { authorization_id: request.authorization_id });
  assert.equal(withConnectorConnections(home.home, store => store.list()).length, 1, "duplicate completion only reads its prior result");
  await home.close(); await home.host.close();
  const restored = new MolisWorkLocalHost({ homeDirectory: home.home, completeText: null }), served = await serveTestHost(null, { home: home.home, host: restored });
  try {
    const result = await restored.homeActionClient().invoke(caller, connectorRecordActions.read, { connection_id: connected.connection_id });
    assert.match(JSON.stringify(result), /local-client-project/); assert.doesNotMatch(JSON.stringify(result), /cli-private-login-input|must-not-reach-the-client/);
    assert.equal(client.calls().filter(args => args[0] === "project").length, 1);
    await restored.homeActionClient().invoke(caller, connectorManagementActions.remove, { connection_id: connected.connection_id });
    assert.deepEqual(withConnectorConnections(home.home, store => store.list()), []);
  } finally { await served.close(); await restored.close(); }
});

test("S-36 ASC-07 ASC-25 ASC-34: cancelling a CLI login kills its PTY and clears its candidate; a held completion waits for the latest intent", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), client = useLocalVercel(t, home.home), actions = home.host.homeActionClient();
  const prepare = () => actions.invoke(caller, connectorCliActions.prepare, client.input) as Promise<Setup>;
  const status = (id: string) => actions.invoke(caller, connectorManagementActions.authorization, { authorization_id: id }) as Promise<Status>;
  const start = async (id: string) => {
    const job = await home.web.post<{ job_id: string }>("/api/settings/connectors/methods/cli/login", { service_id: "vercel", setup_id: id });
    await eventually(async () => (await home.web.post<{ output: string }>("/api/settings/connectors/methods/cli/job", { job_id: job.job_id })).output.includes("Enter fixture login:"), "login prompt"); return job;
  };
  const first = await prepare(); const job = await start(first.authorization_id), pid = client.loginPid();
  await actions.invoke(caller, connectorManagementActions.cancel, { authorization_id: first.authorization_id });
  await eventually(async () => exited(pid), "cancel must terminate its CLI login process");
  assert.equal((await status(first.authorization_id)).status, "cancelled");
  assert.equal((await home.web.post<{ status: string }>("/api/settings/connectors/methods/cli/job", { job_id: job.job_id })).status, "failed");
  const held = await prepare(); const waiting = await start(held.authorization_id);
  holdConnectorAuthorizationsForSession(home.home, caller.runtime_session_id!, caller.actor_id, "latest-cli-intent");
  await home.web.post("/api/settings/connectors/methods/cli/job", { job_id: waiting.job_id, input: "fixture-input" });
  await eventually(async () => (await status(held.authorization_id)).completion_ready === true, "login completion must be retained behind the current intent");
  assert.equal(withConnectorConnections(home.home, store => store.list()).length, 0);
  await actions.invoke(caller, connectorSetupIntentAction, { authorization_id: held.authorization_id, intent_revision: "latest-cli-intent", decision: "retain" });
  assert.equal((await status(held.authorization_id)).status, "connected");
});

test("S-36 ASC-19 ASC-22: Host shutdown terminates its CLI login; restart permits a fresh login for the same request", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), client = useLocalVercel(t, home.home), actions = home.host.homeActionClient();
  const prepared = await actions.invoke(caller, connectorCliActions.prepare, client.input) as Setup;
  const start = (web: typeof home.web) => web.post<{ job_id: string }>("/api/settings/connectors/methods/cli/login", { service_id: "vercel", setup_id: prepared.authorization_id });
  const job = await start(home.web);
  await eventually(async () => (await home.web.post<{ output: string }>("/api/settings/connectors/methods/cli/job", { job_id: job.job_id })).output.includes("Enter fixture login:"), "first prompt");
  const pid = client.loginPid();
  await home.close(); await home.host.close();
  assert.ok(exited(pid), "Host shutdown ends the login it started");
  const restored = new MolisWorkLocalHost({ homeDirectory: home.home, completeText: null }), served = await serveTestHost(null, { home: home.home, host: restored });
  try {
    const fresh = await start(served.web); assert.notEqual(fresh.job_id, job.job_id);
    await eventually(async () => (await served.web.post<{ output: string }>("/api/settings/connectors/methods/cli/job", { job_id: fresh.job_id })).output.includes("Enter fixture login:"), "restarted prompt");
    await served.web.post("/api/settings/connectors/methods/cli/job", { job_id: fresh.job_id, input: "after-restart" });
    await eventually(async () => (await restored.homeActionClient().invoke(caller, connectorManagementActions.authorization, { authorization_id: prepared.authorization_id }) as Status).status === "connected", "fresh login completes the original request");
    assert.equal(withConnectorConnections(home.home, store => store.list()).length, 1);
  } finally { await served.close(); await restored.close(); }
});
