import {
  CONNECTOR_MANAGEMENT_READ, CONNECTOR_MANAGEMENT_WRITE, connectorManagementActions, connectorSetupAction, uninstallConnectionServices,
  withConnectorConnections,
} from "@molis-ai/molis-work-service-connectors";
import { startService, tokenCard } from "./fixtures/integration-plugins.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { oauthNetwork, type OAuthNetworkAnswer } from "./fixtures/oauth-network.js";
import { openTestHome, type TestHome } from "./fixtures/test-home.js";

// A key checked before it is saved (spec assistant-service-connections §13.6 ④d, BL-1058).

type Answer = { status: number; body: Record<string, unknown>; text: string };

async function send(home: TestHome, method: "POST" | "PATCH", path: string, body: unknown): Promise<Answer> {
  const response = await fetch(home.origin + path, { method, body: JSON.stringify(body), headers: {
    origin: home.origin, "content-type": "application/json", "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": randomUUID(),
  } });
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) as Record<string, unknown> };
}

/** Observe the service side of the Host's HTTPS requests without intercepting the page's calls to the Home. */
function services(t: TestContext, answer: OAuthNetworkAnswer) {
  const sent: Array<{ url: string; authorization: string | null }> = [];
  oauthNetwork(t, (url, init) => {
    sent.push({ url, authorization: new Headers(init.headers).get("authorization") });
    return answer(url, init);
  });
  return sent;
}

/** Every file under the Home, as text: a key that was not saved is in none of them (library, secrets, logs, check records). */
async function homeHolds(home: string, value: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(home, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    if ((await readFile(file)).includes(value)) found.push(file);
  }
  return found;
}

const github = (status: number, headers: Record<string, string> = {}) => (url: string) => {
  assert.equal(url, "https://api.github.com/user");
  return status === 200 ? Response.json({ login: "fixture-octocat", id: 7 }, { headers: { "x-oauth-scopes": "notifications" } })
    : Response.json({ message: "fixture refusal" }, { status, headers });
};

const connections = (home: TestHome) => withConnectorConnections(home.home, store => store.list());

/** What the process prints, while the test runs: a key not saved is not in it either (S-12). */
function captureOutput(t: TestContext): { text(): string } {
  let captured = "";
  for (const stream of [process.stdout, process.stderr] as const) {
    const original = stream.write.bind(stream) as (...args: unknown[]) => boolean;
    t.mock.method(stream, "write", (...args: unknown[]) => { captured += typeof args[0] === "string" ? args[0] : Buffer.from(args[0] as Uint8Array).toString("utf8"); return original(...args); });
  }
  return { text: () => captured };
}

/** The connection's state on the settings list: whether a check has been kept with it. */
async function connectivity(home: TestHome, id: string): Promise<string | undefined> {
  const listed = await home.web.get<{ connections: Array<{ connection_id: string; status?: { connectivity: { state: string } } }> }>("/api/settings/connectors/connections");
  return listed.connections.find(view => view.connection_id === id)?.status?.connectivity.state;
}

const caller: ActionCallContext = { actor_id: "assistant:setup", runtime_session_id: "candidate-session", audience: "agent", principal: { kind: "assistant" }, project_id: null, permissions: [CONNECTOR_MANAGEMENT_READ, CONNECTOR_MANAGEMENT_WRITE] };

test("S-104 a key submitted from an outdated service card is neither sent nor saved", async t => {
  const home = await openTestHome(t), registry = await homeIntegrationRegistry(home.home);
  const card = await tokenCard(home.home, "github");
  const service = registry.connectionService(card.service_id)!;
  registry.detach(service.owner);
  uninstallConnectionServices(home.home, service.owner);
  await startService(home.home, card.service_id);
  const current = await tokenCard(home.home, card.service_id);
  assert.notEqual(current.generation, card.generation);
  const sent = services(t, github(200));
  const candidate = `fixture-candidate-${randomUUID()}`;
  const submit = (generation?: string) => send(home, "POST", "/api/settings/connectors/connections",
    { service_id: card.service_id, generation, display_name: "Work", token: candidate });
  for (const generation of [card.generation, undefined]) {
    const refused = await submit(generation);
    assert.equal(refused.status, 400);
    assert.equal(refused.body.code, "connector.connection.invalid");
    assert.deepEqual(sent, []);
    assert.deepEqual(connections(home), []);
  }
  assert.deepEqual(await homeHolds(home.home, candidate), []);
  assert.equal((await submit(current.generation)).status, 201);
  assert.equal(sent.length, 1);
});

test("ASC-80 S-connector-candidate-key a first key the service refuses is not saved: no connection, no check, the key in no file of the Home", async t => {
  const home = await openTestHome(t);
  const card = await tokenCard(home.home, "github");
  const output = captureOutput(t);
  let answer = github(401);
  const sent = services(t, url => answer(url));
  const candidate = `fixture-candidate-${randomUUID()}`;
  const refused = await send(home, "POST", "/api/settings/connectors/connections", { ...card, display_name: "Work", token: candidate });
  assert.equal(refused.status, 502, "the service refused it: an upstream answer");
  assert.equal(refused.body.code, "connector.read.refused");
  assert.equal(refused.body.text_key, "workbench.connectors.error.candidate-refused");
  assert.equal(refused.body.saved, false);
  assert.equal(refused.text.includes(candidate), false, "the answer does not repeat the key");
  assert.equal(sent.length, 1, "the key was asked of its service once");
  assert.deepEqual(connections(home), [], "nothing was saved");
  assert.deepEqual(await homeHolds(home.home, candidate), [], "the refused key is in no library, secret, log or check record");
  assert.equal(output.text().includes(candidate), false, "nor in what the process printed");

  // The service asks to wait: still nothing is saved, and the answer says when it allows another try.
  answer = github(429, { "retry-after": "60" });
  const limited = await send(home, "POST", "/api/settings/connectors/connections", { ...card, display_name: "Work", token: candidate });
  assert.equal(limited.status, 429);
  assert.equal(limited.body.code, "connector.check.rate_limited");
  assert.equal(limited.body.text_key, "workbench.connectors.error.candidate-rate");
  assert.equal(limited.body.saved, false);
  assert.equal(typeof (limited.body.details as { retry_at?: unknown } | undefined)?.retry_at, "string");
  assert.deepEqual(connections(home), []);

  // A key it accepts is saved, and that check is the connection's first one, of the version just written.
  answer = github(200);
  const saved = await send(home, "POST", "/api/settings/connectors/connections", { ...card, display_name: "Work", token: candidate });
  assert.equal(saved.status, 201, saved.text);
  assert.equal((saved.body.verification as { available?: boolean }).available, true);
  assert.equal(saved.text.includes(candidate), false);
  const [row] = connections(home);
  assert.equal(withConnectorConnections(home.home, store => store.resolveToken(row!.connection_id, "github")), candidate);
  const listed = await home.web.get<{ connections: Array<{ connection_id: string; status?: { connectivity: { state: string } } }> }>("/api/settings/connectors/connections");
  assert.equal(listed.connections.find(view => view.connection_id === row!.connection_id)?.status?.connectivity.state, "connected");
  assert.equal(sent.length, 3, "one request per save, none after it");
});

test("ASC-81 S-connector-candidate-key a replacement the service refuses leaves the old key in use and the connection as it was; one it accepts goes in", async t => {
  const home = await openTestHome(t);
  const old = `fixture-old-${randomUUID()}`, candidate = `fixture-new-${randomUUID()}`;
  await homeIntegrationRegistry(home.home);
  const original = withConnectorConnections(home.home, store => store.createToken({ serviceId: "github", displayName: "Work", token: old }));
  let answer = github(401);
  const sent = services(t, url => answer(url));
  const refused = await send(home, "PATCH", `/api/settings/connectors/connections/${original.connection_id}`, { token: candidate });
  assert.equal(refused.status, 502);
  assert.equal(refused.body.code, "connector.read.refused");
  assert.equal(refused.body.text_key, "workbench.connectors.error.candidate-refused");
  assert.equal(sent.at(-1)?.authorization?.includes(candidate), true, "the candidate itself was asked about");
  const after = withConnectorConnections(home.home, store => store.require(original.connection_id));
  assert.equal(after.updated_at, original.updated_at, "the connection is the same version");
  assert.equal(withConnectorConnections(home.home, store => store.resolveToken(original.connection_id, "github")), old, "the old key stays in use");
  assert.deepEqual(await homeHolds(home.home, candidate), [], "the refused key is in no file of the Home");
  const listed = await home.web.get<{ connections: Array<{ connection_id: string; status?: { connectivity: { state: string } } }> }>("/api/settings/connectors/connections");
  assert.notEqual(listed.connections[0]?.status?.connectivity.state, "failed", "the refusal of a key not saved is not the old key's check");

  answer = github(200);
  const replaced = await send(home, "PATCH", `/api/settings/connectors/connections/${original.connection_id}`, { token: candidate });
  assert.equal(replaced.status, 200, replaced.text);
  assert.equal((replaced.body.verification as { available?: boolean }).available, true);
  assert.equal(withConnectorConnections(home.home, store => store.resolveToken(original.connection_id, "github")), candidate);
});

test("S-connector-candidate-key a replacement key naming another site than its connection's is refused before any request carries it", async t => {
  const home = await openTestHome(t);
  const old = "a-site.atlassian.net|me@example.com|fixture-old-jira";
  await homeIntegrationRegistry(home.home);
  const original = withConnectorConnections(home.home, store => {
    const row = store.createToken({ serviceId: "jira", displayName: "Jira", token: old });
    store.assertTarget(row.connection_id, "jira", "https://a-site.atlassian.net");
    return store.require(row.connection_id);
  });
  const sent = services(t, () => { throw new Error("a candidate for another site must not be sent"); });
  const candidate = `b-site.atlassian.net|me@example.com|fixture-new-${randomUUID()}`;
  const refused = await send(home, "PATCH", `/api/settings/connectors/connections/${original.connection_id}`, { token: candidate });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.code, "connector.connection.service_mismatch");
  assert.deepEqual(sent, [], "nothing was sent anywhere");
  assert.equal(refused.text.includes("fixture-new-"), false);
  assert.equal(withConnectorConnections(home.home, store => store.resolveToken(original.connection_id, "jira")), old);
  assert.equal(withConnectorConnections(home.home, store => store.require(original.connection_id)).updated_at, original.updated_at);
});

test("ASC-81 S-connector-candidate-key a replacement whose connection changes while the service answers is stopped: 400, and nothing is written", async t => {
  const home = await openTestHome(t);
  const old = `fixture-old-${randomUUID()}`, candidate = `fixture-new-${randomUUID()}`;
  await homeIntegrationRegistry(home.home);
  const original = withConnectorConnections(home.home, store => store.createToken({ serviceId: "github", displayName: "Work", token: old }));
  // The connection is renamed elsewhere while the service is being asked; the service then accepts the key.
  services(t, url => {
    withConnectorConnections(home.home, store => store.rename(original.connection_id, "Renamed elsewhere"));
    return github(200)(url);
  });
  const stopped = await send(home, "PATCH", `/api/settings/connectors/connections/${original.connection_id}`, { token: candidate });
  assert.equal(stopped.status, 400, stopped.text);
  assert.equal(stopped.body.code, "connector.connection.invalid");
  assert.equal(withConnectorConnections(home.home, store => store.require(original.connection_id)).display_name, "Renamed elsewhere", "the change made elsewhere stands");
  assert.equal(withConnectorConnections(home.home, store => store.resolveToken(original.connection_id, "github")), old, "the old key stays");
  assert.notEqual(await connectivity(home, original.connection_id), "connected", "no check was kept");
  assert.deepEqual(await homeHolds(home.home, candidate), []);
});

test("ASC-80 S-connector-candidate-key a service that cannot be reached is said as such, and nothing is written", async t => {
  const home = await openTestHome(t);
  services(t, () => { throw new TypeError("fetch failed"); });
  const candidate = `fixture-candidate-${randomUUID()}`;
  const unreachable = await send(home, "POST", "/api/settings/connectors/connections", { ...await tokenCard(home.home, "github"), display_name: "Work", token: candidate });
  assert.equal(unreachable.status, 502, unreachable.text);
  assert.equal(unreachable.body.code, "connector.read.unreachable");
  assert.equal(unreachable.body.text_key, "workbench.connectors.error.candidate-unreachable");
  assert.equal(unreachable.body.saved, false);
  assert.equal(unreachable.text.includes(candidate), false);
  assert.deepEqual(connections(home), []);
  assert.deepEqual(await homeHolds(home.home, candidate), []);
});

test("ASC-80 S-connector-candidate-key a page that goes away while its key is checked cancels the check, and nothing is written after it", async t => {
  const home = await openTestHome(t);
  let reached!: () => void, stopped!: () => void;
  const asked = new Promise<void>(resolve => { reached = resolve; }), aborted = new Promise<void>(resolve => { stopped = resolve; });
  // The service does not answer until the request to it is cancelled, as a slow one would.
  services(t, (_url, init) => new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener("abort", () => { stopped(); reject(init.signal?.reason); }, { once: true });
    reached();
  }));
  const candidate = `fixture-candidate-${randomUUID()}`, page = new AbortController();
  const sent = fetch(home.origin + "/api/settings/connectors/connections", { method: "POST", signal: page.signal,
    body: JSON.stringify({ ...await tokenCard(home.home, "github"), display_name: "Work", token: candidate }), headers: {
      origin: home.origin, "content-type": "application/json", "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": randomUUID(),
    } });
  await asked;
  const left = Date.now();
  page.abort();
  await assert.rejects(sent, { name: "AbortError" });
  await aborted;
  assert.ok(Date.now() - left < 10_000, "the request to the service was cancelled with the page, not by its own time limit");
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.deepEqual(connections(home), [], "nothing was saved after the page went away");
  assert.deepEqual(await homeHolds(home.home, candidate), []);
});

test("ASC-80 S-connector-candidate-key a prepared request cancelled while its key is checked is not begun, and nothing is written", async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient();
  const request = await actions.invoke(caller, connectorSetupAction, { service_id: "github", method: "token", display_name: "Work account" }) as { authorization_id: string };
  // The request is cancelled in the conversation while the service is being asked; the service then accepts the key.
  services(t, async url => {
    await actions.invoke(caller, connectorManagementActions.cancel, { authorization_id: request.authorization_id });
    return github(200)(url);
  });
  const candidate = `fixture-candidate-${randomUUID()}`;
  const refused = await send(home, "POST", "/api/settings/connectors/connections", { ...await tokenCard(home.home, "github"), display_name: "Work account", token: candidate, setup_id: request.authorization_id });
  assert.equal(refused.status, 400, refused.text);
  assert.equal(refused.body.code, "connector.connection.invalid");
  const status = await actions.invoke(caller, connectorManagementActions.authorization, { authorization_id: request.authorization_id }) as { status: string };
  assert.equal(status.status, "cancelled");
  assert.deepEqual(connections(home), []);
  assert.deepEqual(await homeHolds(home.home, candidate), []);
});
