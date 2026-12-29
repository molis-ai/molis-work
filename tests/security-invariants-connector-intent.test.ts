import assert from "node:assert/strict";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { request as httpRequest } from "node:http";
import test from "node:test";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { assistantConnectionCheckers } from "@molis-ai/molis-work-app-local-host/testing";
import {
  CONNECTOR_RECORDS_READ, connectorManagementActions, connectorRecordActions, connectorSetupAction, withConnectorConnections,
} from "@molis-ai/molis-work-service-connectors";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { createFileSecretStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { openTestHome, serveTestHost, type TestHostServer } from "./fixtures/test-home.js";

type IntentServer = TestHostServer & { host: MolisWorkLocalHost };
const caller: ActionCallContext = { actor_id: "intent-user", runtime_session_id: "intent-session", audience: "agent", principal: { kind: "assistant" }, project_id: null,
  permissions: ["connectors:management:read", "connectors:management:write"] };
type State = { status: string; connection_id: string };
const prepare = (server: IntentServer, service = "model-api", method = "token", owner = caller) => server.host.homeActionClient().invoke(owner, connectorSetupAction,
  { service_id: service, method, display_name: "Intent account" }) as Promise<{ authorization_id: string }>;
const read = (server: IntentServer, id: string, owner = caller) => server.host.homeActionClient().invoke(owner, connectorManagementActions.authorization, { authorization_id: id }) as Promise<State>;
const secret = (home: string, id: string) => runWithMolisWorkHome(home, () => createFileSecretStore().get(`connector-authorization:${id}:presentation`));
const saveToken = (server: IntentServer, id: string) => server.web.post<{ status: string; connection: { connection_id: string } }>("/api/settings/connectors/connections",
  { service_id: "model-api", display_name: "Intent account", token: "fixture-direct-secret-value", setup_id: id });

test("S-37 Decision 70 / SLIM-04: protected token submission activates immediately, clears presentation secrets, and cannot be replayed across restart", async t => {
  const home = await openTestHome(t), prepared = await prepare(home);
  const checker = assistantConnectionCheckers(home.home, home.host).find(value => value.id === "molis.connector-setup")!;
  const checking = () => checker.read({ actor_id: caller.actor_id, plugin_id: ASSISTANT_PLUGIN_ID, project_id: PERSONAL_SPACE_PROJECT_ID,
    install_id: "assistant", session_id: caller.runtime_session_id! }, prepared, new AbortController().signal);
  assert.match((await checking()).note!, /仍在等待本人完成接入/);
  assert.equal((await prepare(home)).authorization_id, prepared.authorization_id, "reopening returns the same prepared request");
  const saved = await saveToken(home, prepared.authorization_id);
  assert.equal(saved.status, "connected");
  assert.equal(secret(home.home, prepared.authorization_id), null);
  const current = await read(home, prepared.authorization_id);
  assert.equal(current.status, "connected");
  assert.doesNotMatch(JSON.stringify(current), /fixture-direct-secret-value|connector-protocol/);
  assert.equal(withConnectorConnections(home.home, store => store.resolveToken(saved.connection.connection_id, "model-api")), "fixture-direct-secret-value");
  await assert.rejects(home.host.homeActionClient().invoke(caller, { capability_id: "connectors.setup.resolve" }, {}), { code: "actions.missing" });
  await home.close(); await home.host.close();
  const host = new MolisWorkLocalHost({ homeDirectory: home.home }), server = { ...await serveTestHost(null, { home: home.home, host }), host };
  try {
    await assert.rejects(saveToken(server, prepared.authorization_id), { code: "connector.connection.invalid" });
    assert.equal((await read(server, prepared.authorization_id)).status, "connected");
    assert.equal(withConnectorConnections(home.home, store => store.list()).length, 1);
  } finally { await server.close(); await host.close(); }
});

test("S-37: foreign sessions and actors cannot read or cancel another session's request; cancelling keeps independent requests", async t => {
  const home = await openTestHome(t), first = await prepare(home), otherOwner = { ...caller, runtime_session_id: "independent" }, other = await prepare(home, "model-api", "token", otherOwner);
  await assert.rejects(read(home, first.authorization_id, { ...caller, runtime_session_id: "foreign" }), { code: "connector.setup.foreign_request" });
  await assert.rejects(read(home, first.authorization_id, { ...caller, actor_id: "other-person" }), { code: "connector.setup.foreign_request" });
  await assert.rejects(home.host.homeActionClient().invoke({ ...caller, runtime_session_id: "foreign" }, connectorManagementActions.cancel, { authorization_id: first.authorization_id }), { code: "connector.setup.foreign_request" });
  const cancelled = await home.host.homeActionClient().invoke(caller, connectorManagementActions.cancel, { authorization_id: first.authorization_id }) as State;
  assert.equal(cancelled.status, "cancelled");
  assert.equal(secret(home.home, first.authorization_id), null);
  assert.deepEqual(withConnectorConnections(home.home, store => store.list()), []);
  assert.equal((await read(home, other.authorization_id, otherOwner)).status, "prepared");
  await saveToken(home, other.authorization_id);
  assert.equal(withConnectorConnections(home.home, store => store.list()).length, 1);
});

test("S-37 Decision 70: OAuth completion activates immediately on valid loopback callback and rejects replay", async t => {
  const home = await openTestHome(t), prepared = await prepare(home, "asana", "oauth");
  oauthNetwork(t, async (url, init) => {
    if (url.includes("oauth_token")) return Response.json({ access_token: "fixture-oauth-direct", refresh_token: "fixture-oauth-refresh", expires_in: 3600 });
    assert.equal(init.headers.authorization, "Bearer fixture-oauth-direct");
    return Response.json({ data: { gid: "account-1", name: "Account", email: "account@example.test" } });
  });
  const start = await home.web.post<{ authorization_url: string }>("/api/settings/connectors/methods/oauth/start", {
    service_id: "asana", display_name: "Intent account", client_id: "fixture-client", client_secret: "fixture-private-client", setup_id: prepared.authorization_id });
  const state = new URL(start.authorization_url).searchParams.get("state");
  const callback = { returned_url: `${home.origin}/api/settings/connectors/methods/oauth/callback?state=${state}&code=fixture-code` };
  const result = await home.web.post<{ status: string; connection: { connection_id: string } }>("/api/settings/connectors/methods/oauth/complete", callback);
  assert.equal(result.status, "connected");
  assert.equal((await read(home, prepared.authorization_id)).status, "connected");
  assert.equal(withConnectorConnections(home.home, store => store.resolveToken(result.connection.connection_id, "asana")), "fixture-oauth-direct");
  assert.equal(secret(home.home, prepared.authorization_id), null);
  await assert.rejects(home.web.post("/api/settings/connectors/methods/oauth/complete", callback), { name: "LocalHostHttpError" });
});

/** The provider sending the person back: the redirect address names the host the person's browser arrives at (Notion's is `localhost`), the socket is the test Host's. */
const arrive = (home: IntentServer, returned: string) => new Promise<{ status?: number; location?: string }>((resolve, reject) => {
  const url = new URL(returned);
  httpRequest({ host: "127.0.0.1", port: new URL(home.origin).port, path: url.pathname + url.search, method: "GET", headers: { host: url.host } },
    response => { response.resume(); response.on("end", () => resolve({ status: response.statusCode, location: response.headers.location })); }).on("error", reject).end();
});

for (const service of ["gmail", "notion"]) test(`S-37 Decision 70: ${service} OAuth callback activates immediately without commit_held`, async t => {
  const home = await openTestHome(t), prepared = await prepare(home, service, "oauth");
  oauthNetwork(t, url => url === "https://oauth2.googleapis.com/token" ? Response.json({ access_token: "fixture-dedicated-access", refresh_token: "fixture-dedicated-refresh", expires_in: 3600 })
    : url === "https://api.notion.com/v1/oauth/token" ? Response.json({ access_token: "fixture-dedicated-access", refresh_token: "fixture-dedicated-refresh", workspace_id: "workspace", workspace_name: "Work", bot_id: "bot" })
    : url === "https://api.notion.com/v1/users/me" ? Response.json({ object: "user", id: "bot", type: "bot", bot: { owner: { type: "workspace", workspace: true } } })
    : Response.json({ sub: "google-account", email: "work@example.test" }));
  const started = await home.web.post<{ authorization_url: string }>("/api/settings/connectors/methods/oauth/start",
    { service_id: service, client_id: "fixture-app", client_secret: "fixture-client-secret", display_name: "Work", setup_id: prepared.authorization_id });
  const consent = new URL(started.authorization_url), redirect = consent.searchParams.get("redirect_uri")!;
  const response = await arrive(home, `${redirect}?state=${consent.searchParams.get("state")}&code=fixture-code`);
  assert.equal(response.status, 200);
  const current = await read(home, prepared.authorization_id);
  assert.equal(current.status, "connected");
  assert.equal(withConnectorConnections(home.home, store => store.resolveToken(current.connection_id, service)), "fixture-dedicated-access");
  assert.equal(secret(home.home, prepared.authorization_id), null);
});

test("S-37: malformed credentials are rejected before any completion or existing name is saved", async t => {
  const home = await openTestHome(t);
  for (const token of ["tiny", "fixture\nsecret", "x".repeat(16_385)]) {
    const request = await prepare(home);
    await assert.rejects(home.web.post("/api/settings/connectors/connections", { service_id: "model-api", display_name: "Intent account", token, setup_id: request.authorization_id }), { code: "connector.connection.invalid" });
    assert.equal(secret(home.home, request.authorization_id), null);
    assert.equal((await read(home, request.authorization_id)).status, "prepared");
    assert.deepEqual(withConnectorConnections(home.home, store => store.list()), []);
  }
  const original = withConnectorConnections(home.home, store => store.createToken({ serviceId: "model-api", displayName: "Original", token: "fixture-original-secret" }));
  const request = await home.host.homeActionClient().invoke(caller, connectorSetupAction, { service_id: "model-api", method: "token", display_name: "Replacement",
    connection_id: original.connection_id }) as { authorization_id: string };
  const response = await fetch(home.origin + `/api/settings/connectors/connections/${original.connection_id}`, { method: "PATCH",
    headers: { origin: home.origin, "content-type": "application/json", "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": crypto.randomUUID() },
    body: JSON.stringify({ token: "tiny", display_name: "Must not rename", setup_id: request.authorization_id }) });
  assert.equal(response.status, 400);
  assert.equal(secret(home.home, request.authorization_id), null);
  assert.equal(withConnectorConnections(home.home, store => store.require(original.connection_id)).display_name, "Original");
  assert.equal(withConnectorConnections(home.home, store => store.resolveToken(original.connection_id, "model-api")), "fixture-original-secret");
});

test("S-37 Decision 70: GitHub device authorization activates immediately on access_token", async t => {
  const home = await openTestHome(t), request = await prepare(home, "github", "oauth");
  let polls = 0;
  oauthNetwork(t, async url => {
    if (url === "https://github.com/login/device/code") return Response.json({ device_code: "fixture-device-private", user_code: "ABCD-EFGH", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5 });
    if (url === "https://github.com/login/oauth/access_token") { polls++; return Response.json({ access_token: "fixture-direct-device-access" }); }
    assert.equal(url, "https://api.github.com/user");
    return Response.json({ id: 12, login: "device-account" });
  });
  const start = await home.web.post<{ state: string }>("/api/settings/connectors/methods/device/start", { service_id: "github", client_id: "fixture-app", display_name: "Intent account", setup_id: request.authorization_id });
  const now = Date.now(); t.mock.method(Date, "now", () => now + 6_000);
  const result = await home.web.post<{ status: string; connection_id: string }>("/api/settings/connectors/methods/device/poll", { state: start.state });
  assert.equal(result.status, "authorized"); assert.equal(polls, 1);
  assert.equal((await read(home, request.authorization_id)).status, "connected");
  assert.equal(withConnectorConnections(home.home, store => store.resolveToken(result.connection_id, "github")), "fixture-direct-device-access");
  assert.equal(secret(home.home, request.authorization_id), null);
});

test("S-37 Decision 70: CLI identity activates immediately without business reads and can read once afterward", async t => {
  const { writeFileSync, readFileSync, existsSync } = await import("node:fs");
  const { join } = await import("node:path");
  const home = await openTestHome(t), previousPath = process.env.PATH;
  const calls = join(home.home, "cli-reads");
  writeFileSync(join(home.home, "gh"), `#!${process.execPath}
const fs=require('node:fs');
if(process.argv.includes('notifications')){fs.appendFileSync(${JSON.stringify(calls)},'read\\n');process.stdout.write('[]');}
else{process.stdout.write(JSON.stringify({id:1,login:'intent-cli'}));}`, { mode: 0o755 });
  process.env.PATH = `${home.home}:${previousPath}`;
  try {
    const request = await prepare(home, "github", "cli");
    const connected = await home.web.post<{ status: string; connection: { connection_id: string } }>("/api/settings/connectors/methods/cli/connect",
      { service_id: "github", display_name: "Intent account", setup_id: request.authorization_id });
    assert.equal(connected.status, "connected");
    assert.equal(withConnectorConnections(home.home, store => store.require(connected.connection.connection_id)).account_label, "intent-cli");
    assert.equal(existsSync(calls), false, "connecting verifies the identity without business reads");
    await home.host.homeActionClient().invoke({ ...caller, permissions: [...caller.permissions, CONNECTOR_RECORDS_READ, "connections:use"] }, connectorRecordActions.read, { connection_id: connected.connection.connection_id });
    assert.equal(readFileSync(calls, "utf8"), "read\n");
    assert.equal(secret(home.home, request.authorization_id), null);
  } finally { process.env.PATH = previousPath; }
});
