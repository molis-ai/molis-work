import assert from "node:assert/strict";
import test from "node:test";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { connectorCliActions, connectorCliActions as m_cli_configuration_connectorCliActions } from "@molis-ai/molis-work-service-connectors/testing";
import {
  CONNECTOR_RECORDS_READ, CONNECTOR_RECORDS_READ as m_cli_configuration_CONNECTOR_RECORDS_READ, ConnectorCliError, connectorManagementActions,
  connectorManagementActions as m_cli_configuration_connectorManagementActions, connectorRecordActions,
  connectorRecordActions as m_cli_configuration_connectorRecordActions, inspectCliConnection, withConnectorConnections,
  withConnectorConnections as m_cli_configuration_withConnectorConnections,
} from "@molis-ai/molis-work-service-connectors";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { useLocalVercel } from "./fixtures/connector-local-cli.js";
import { openTestHome, serveTestHost } from "./fixtures/test-home.js";
import m_cli_configuration_assert from "node:assert/strict";
import m_cli_configuration_test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ActionCallContext as m_cli_configuration_ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { useLocalCli } from "./fixtures/connector-local-cli.js";
import { openTestHome as m_cli_configuration_openTestHome } from "./fixtures/test-home.js";

const caller: ActionCallContext = { actor_id: "cli-connector", runtime_session_id: "cli-login-session", audience: "agent", principal: { kind: "assistant" }, project_id: null,
  permissions: ["connectors:management:read", "connectors:management:write", CONNECTOR_RECORDS_READ, "connections:use"] };
type Setup = { authorization_id: string; url: string };
type Status = { status: string; connection_id: string };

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
  await assert.rejects(actions.invoke(caller, connectorCliActions.connect, { authorization_id: request.authorization_id }), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.cli-read" });
  assert.equal((await state()).status, "failed"); assert.deepEqual(withConnectorConnections(home.home, store => store.list()), []);
  // The client is the person's own and stays installed, so a failed check keeps the same request open for sign-in and a retry.
  const failedCalls = client.calls();
  for (const locale of ["zh", "en", "ja"] as const) {
    const response = await fetch(home.origin + request.url, { headers: { "accept-language": locale } });
    assert.equal(response.status, 200);
    const page = await response.text();
    const message = readWorkbenchText("workbench.settings-connector-request.client-not-connected-check-sign-in-retry", locale);
    assert.ok(page.includes(`<p data-connector-feedback>${message}</p>`));
    assert.match(page, /data-cli-state="ready" aria-live=/);
    assert.match(page, /<button[^>]*data-cli-login>/);
    assert.match(page, /<button[^>]*data-cli-connect>/);
    assert.deepEqual(client.calls(), failedCalls, "opening the failed request starts no CLI command");
  }
  await assert.rejects(home.web.post("/api/settings/connectors/methods/cli/login", { service_id: "github", setup_id: request.authorization_id }), { name: "LocalHostHttpError" });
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

test("S-36 ASC-07 ASC-25 ASC-34: cancelling a CLI login kills its PTY and clears its candidate; a finished login connects immediately", { timeout: 60_000 }, async t => {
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
  const next = await prepare(); const waiting = await start(next.authorization_id);
  await home.web.post("/api/settings/connectors/methods/cli/job", { job_id: waiting.job_id, input: "fixture-input" });
  await eventually(async () => (await status(next.authorization_id)).status === "connected", "finished CLI login activates immediately (Decision 70 / SLIM-04)");
  assert.equal(withConnectorConnections(home.home, store => store.list()).length, 1);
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


// --- Consolidated from tests/security-invariants-cli-configuration.test.ts ---
{
const caller: m_cli_configuration_ActionCallContext = { actor_id: "cli-configurator", audience: "agent", principal: { kind: "assistant" }, project_id: null, permissions: ["connectors:management:read", "connectors:management:write", m_cli_configuration_CONNECTOR_RECORDS_READ, "connections:use"] };
/** The service's client already on the person's `PATH`; its own state stays in `client.state`. */
async function fixture(t: m_cli_configuration_test.TestContext, service: string, binary: string, script: string) {
  const home = await m_cli_configuration_openTestHome(t), client = useLocalCli(t, home.home, binary, `if(args[0]==='--version'){process.stdout.write('fixture 1.2.3');process.exit(0);}\n${script}`);
  const prepared = await home.host.homeActionClient().invoke(caller, m_cli_configuration_connectorCliActions.prepare, { service_id: service, display_name: "Private configuration" }) as { authorization_id: string; url: string };
  const status = () => home.host.homeActionClient().invoke(caller, m_cli_configuration_connectorManagementActions.authorization, { authorization_id: prepared.authorization_id }) as Promise<{ status: string; connection_id: string }>;
  return { ...home, prepared, status, state: client.state };
}
async function eventually(check: () => Promise<boolean>, message: string) {
  const until = Date.now() + 10_000;
  while (!await check()) { m_cli_configuration_assert.ok(Date.now() < until, message); await new Promise(resolve => setTimeout(resolve, 20)); }
}

m_cli_configuration_test("S-36 ASC-07 ASC-14 ASC-19: configuring the person's Lark-family client resumes the same PTY and still requires a separate account login", { timeout: 30_000 }, async t => {
  const home = await fixture(t, "feishu", "lark-cli", `
if(args[0]==='config'){
 if(command!=='config init --brand feishu')process.exit(9);
 process.stdout.write('Configure fixture app:');process.stdin.setRawMode(true);
 process.stdin.on('data',data=>{if(data.includes(13)){fs.writeFileSync(path.join(own,'configured'),'yes');process.exit(0);}});
}else if(args[0]==='auth'&&args[1]==='login'){
 if(!fs.existsSync(path.join(own,'configured')))process.exit(2);fs.writeFileSync(path.join(own,'identity'),'yes');
}else if(!fs.existsSync(path.join(own,'identity')))process.exit(3);
else if(args[0]==='auth')process.stdout.write(JSON.stringify({brand:'feishu',appId:'fixture-app',identities:{user:{available:true,verified:true,openId:'fixture-user',userName:'Configured user'}}}));
else if(args[0]==='calendar')process.stdout.write(JSON.stringify({events:[{title:'configured agenda'}]}));else process.exit(4);
`);
  m_cli_configuration_assert.match(await (await fetch(home.origin + home.prepared.url)).text(), /data-cli-configure/);
  const job = await home.web.post<{ job_id: string }>("/api/settings/connectors/methods/cli/login", { service_id: "feishu", setup_id: home.prepared.authorization_id, configure: true });
  await eventually(async () => (await home.web.post<{ output: string }>("/api/settings/connectors/methods/cli/job", { job_id: job.job_id })).output.includes("Configure fixture app:"), "configuration prompt");
  m_cli_configuration_assert.match(await (await fetch(home.origin + home.prepared.url)).text(), new RegExp(`data-cli-job="${job.job_id}"`));
  await home.web.post("/api/settings/connectors/methods/cli/job", { job_id: job.job_id, input: "configure" });
  await eventually(async () => (await home.web.post<{ status: string; operation: string }>("/api/settings/connectors/methods/cli/job", { job_id: job.job_id })).status === "succeeded", "configuration completes");
  m_cli_configuration_assert.equal((await home.status()).status, "prepared"); m_cli_configuration_assert.equal(m_cli_configuration_withConnectorConnections(home.home, store => store.list()).length, 0);
  m_cli_configuration_assert.doesNotMatch(await (await fetch(home.origin + home.prepared.url)).text(), /data-cli-job=/, "completed setup must not replay on every page reload");
  await home.web.post("/api/settings/connectors/methods/cli/login", { service_id: "feishu", setup_id: home.prepared.authorization_id });
  await eventually(async () => (await home.status()).status === "connected", "account login follows configuration");
  m_cli_configuration_assert.match(JSON.stringify(await home.host.homeActionClient().invoke(caller, m_cli_configuration_connectorRecordActions.read, { connection_id: (await home.status()).connection_id })), /configured agenda/);
});

m_cli_configuration_test("S-36 ASC-07 ASC-14: X application credentials enter only the declared login environment and never process arguments, output or model status", { timeout: 30_000 }, async t => {
  const home = await fixture(t, "x", "xurl", `
if(args[0]==='auth'){
 if(process.env.CLIENT_ID!=='fixture-x-app'||process.env.CLIENT_SECRET!=='fixture-x-private-secret/+')process.exit(2);
 process.stdout.write(process.env.CLIENT_SECRET+' Enter fixture login:');process.stdin.setRawMode(true);
 process.stdin.on('data',data=>{if(data.includes(13)){fs.writeFileSync(path.join(own,'identity'),'yes');process.exit(0);}});
}else if(!fs.existsSync(path.join(own,'identity')))process.exit(3);
else process.stdout.write(JSON.stringify({data:{id:'fixture-x-user',username:'fixture-x',opaque:encodeURIComponent('fixture-x-private-secret/+')}}));
`);
  const body = { service_id: "x", setup_id: home.prepared.authorization_id };
  await m_cli_configuration_assert.rejects(home.web.post("/api/settings/connectors/methods/cli/login", { ...body, settings: { CLIENT_ID: "fixture-x-app" } }), { name: "LocalHostHttpError" });
  await m_cli_configuration_assert.rejects(home.web.post("/api/settings/connectors/methods/cli/login", { ...body, settings: { NODE_OPTIONS: "--require=untrusted" } }), { name: "LocalHostHttpError" });
  const job = await home.web.post<{ job_id: string }>("/api/settings/connectors/methods/cli/login", { ...body, settings: { CLIENT_ID: "fixture-x-app", CLIENT_SECRET: "fixture-x-private-secret/+" } });
  await eventually(async () => {
    const result = await home.web.post<{ output: string }>("/api/settings/connectors/methods/cli/job", { job_id: job.job_id });
    m_cli_configuration_assert.doesNotMatch(result.output, /fixture-x-private-secret/); return result.output.includes("Enter fixture login:");
  }, "declared environment reaches the official login command without echoing its value");
  m_cli_configuration_assert.doesNotMatch(JSON.stringify(await home.status()), /fixture-x-app|fixture-x-private-secret/);
  m_cli_configuration_assert.doesNotMatch(readFileSync(join(home.state, "calls.jsonl"), "utf8"), /fixture-x-app|fixture-x-private-secret/);
  await home.web.post("/api/settings/connectors/methods/cli/job", { job_id: job.job_id, input: "continue" });
  await eventually(async () => (await home.status()).status === "connected", "login without retained environment completes through CLI-owned configuration");
  const id = (await home.status()).connection_id;
  const checked = await inspectCliConnection(home.home, id);
  assert.equal(checked.verified_account.login, "fixture-x");
  assert.doesNotMatch(JSON.stringify(checked), /fixture-x-private-secret/);
  await assert.rejects(inspectCliConnection(home.home, id, true), error => error instanceof ConnectorCliError && !error.message.includes("fixture-x-private-secret"));
});
}
