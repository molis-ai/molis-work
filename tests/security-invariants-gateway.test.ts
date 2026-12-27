// Security invariant S-07 (docs/system/SECURITY-INVARIANTS.md): the cross-process gateways of the resident Host.
// Runtime context and deletion refusals are in tests/security-invariants-home-context.test.ts. This file holds the
// action operation-number gate and the one rule every process that forwards shares: the
// resident Host is asked at a numeric loopback HTTP address, nothing else, and the Home's control token goes nowhere else.
// Every test asserts the REFUSAL itself (status, code, the project still there, no receipt written, no request made).
// The tests import public entries only (tests/*.test.ts may not reach into package sources: pnpm health:check).
import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import test, { type TestContext } from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { LocalActionGatewayClient } from "@molis-ai/molis-work-app-local-host";
import { changeMcpClientCredential, createMcpClientProof, mcpClientCredentialRef } from "@molis-ai/molis-work-app-local-host/testing";
import { createLazyFileSecretStore, readExistingSecret } from "@molis-ai/molis-work-storage";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";

const TOKEN = "security-invariants-gateway-0123456789abcdef";

/** A real Web host (the resident Host) for a scratch Home. */
async function startResidentHost(t: TestContext): Promise<{ home: string; origin: string; port: number }> {
  const directory = await mkdtemp(join(tmpdir(), "security-invariants-gateway-"));
  const home = join(directory, "home");
  const server = createMolisWorkWebServer({ homeDirectory: home, controlToken: TOKEN });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  changeMcpClientCredential(home, "runtime:codex", "connect");
  return { home, origin: `http://127.0.0.1:${address.port}`, port: address.port };
}

const homeId = (home: string) => createHash("sha256").update(resolvePath(home)).digest("hex");

test("D0071-01 S-07 a Home control token and a body client_id cannot establish an MCP identity", async t => {
  const { home, origin } = await startResidentHost(t);
  const answer = await fetch(`${origin}/api/internal/action-service`, { method: "POST", headers: {
    origin, "content-type": "application/json", "x-molis-work-control-token": TOKEN, "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-operation": "discover",
  }, body: JSON.stringify({ operation: "discover", home_id: homeId(home), client_id: "runtime:codex", project_id: null }) });
  assert.equal(answer.status, 403, "the administrative transport token does not prove which MCP client is calling");
  assert.equal(existsSync(join(home, "logs", "action-calls.jsonl")), false, "no action or input was recorded");
});

test("D0071-02 S-07 client proofs reject body identities, forged claims, foreign Homes, expired proofs and revoked registrations", async t => {
  const { home, origin } = await startResidentHost(t), clientId = "runtime:codex";
  const post = (proof: string, extra: Record<string, unknown> = {}) => fetch(`${origin}/api/internal/action-service`, { method: "POST", headers: {
    origin, "content-type": "application/json", "x-molis-work-control-token": TOKEN, "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-client-proof": proof, "x-molis-work-operation": "discover",
  }, body: JSON.stringify({ operation: "discover", home_id: homeId(home), project_id: null, ...extra }) });
  const proof = createMcpClientProof(home, clientId, home, null);
  assert.equal((await post(proof)).status, 200, "a registered client discovers its own directory");
  assert.equal((await post(proof, { client_id: "runtime:someone-else" })).status, 400, "even a valid client cannot name another identity in the body");
  const parts = proof.split("."), claims = JSON.parse(Buffer.from(parts[1]!, "base64url").toString()) as Record<string, unknown>;
  const forged = Buffer.from(JSON.stringify({ ...claims, client_id: "runtime:someone-else" })).toString("base64url");
  assert.equal((await post(`mcp1.${forged}.${parts[2]}`)).status, 403);
  assert.equal((await post(createMcpClientProof(home, clientId, home + "-other", null))).status, 403);
  const credential = JSON.parse(readExistingSecret(home, mcpClientCredentialRef(clientId))!) as { secret: string };
  const expired = Buffer.from(JSON.stringify({ ...claims, expires_at: Date.now() - 1 })).toString("base64url");
  const signature = createHmac("sha256", Buffer.from(credential.secret, "hex")).update(expired).digest("hex");
  assert.equal((await post(`mcp1.${expired}.${signature}`)).status, 403, "a correctly signed expired proof is refused");
  assert.equal((await post(createMcpClientProof(home, clientId, home, "previous-host-instance"))).status, 409, "D0071-06 a proof for the previous Host is refused");
  changeMcpClientCredential(home, clientId, "remove");
  assert.equal((await post(proof)).status, 403, "removal revokes an already issued proof");
  assert.throws(() => createMcpClientProof(home, clientId, home, null), { code: "actions.connection_required" });
  assert.throws(() => changeMcpClientCredential(home, "agent:prologue", "connect"), { code: "actions.forbidden" });
  assert.equal(existsSync(join(home, "logs", "action-calls.jsonl")), false);
});

test("S-07 a process that forwards to the resident Host asks a numeric loopback HTTP address only, and sends the Home's control token nowhere else", { timeout: 60_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "security-invariants-forward-"));
  const home = join(directory, "home");
  const requests: string[] = [];
  const listener = http.createServer((incoming, response) => { requests.push(`${incoming.method} ${incoming.url}`); response.statusCode = 500; response.end("{}"); });
  const environment = process.env.MOLIS_WORK_WEB_URL;
  t.after(async () => {
    if (environment === undefined) delete process.env.MOLIS_WORK_WEB_URL; else process.env.MOLIS_WORK_WEB_URL = environment;
    listener.closeAllConnections();
    await new Promise<void>(resolve => listener.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });

  await new Promise<void>(resolve => listener.listen(0, "127.0.0.1", resolve));
  const address = listener.address();
  assert.ok(address && typeof address === "object");
  const project = await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog =>
    catalog.createProject({ display_name: "Loopback Check", actor_id: "test-user" }));
  // The Home has run a Host before: its token is in the Home, so a forwarding process would find it and send it.
  await mkdir(join(home, "config"), { recursive: true });
  await writeFile(join(home, "config", "web-control-token"), `${TOKEN}\n`, { mode: 0o600 });

  // The listener really answers at 127.0.0.1:<port>; every other spelling of that address is refused before a request is made.
  const refused = [`http://localhost:${address.port}`, `http://127.0.0.1.evil.example:${address.port}`, `https://127.0.0.1:${address.port}`,
    `http://user:pass@127.0.0.1:${address.port}`, `http://127.0.0.1:${address.port}/path`, `http://127.0.0.1:${address.port}/?x=1`,
    `http://[::ffff:127.0.0.1]:${address.port}`, `http://0.0.0.0:${address.port}`, "http://example.invalid:4173"];
  for (const url of refused) {
    assert.throws(() => new LocalActionGatewayClient({ url, homeDirectory: home, clientId: "runtime:codex", projectId: null }), { code: "actions.transport_invalid" }, url);
  }
  assert.deepEqual(requests, [], "no request reached any address, the numeric loopback one included");
  assert.equal(existsSync(project.database_path), true, "the project is still there");
  await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => assert.equal(catalog.listProjectDeletions().length, 0));
});

test("S-07 the action gateway takes the number of an operation only on an invocation and only as the UUID the forwarding process made, and does nothing otherwise", { timeout: 60_000 }, async t => {
  const { home, origin } = await startResidentHost(t);
  const post = (body: Record<string, unknown>, clientId = "runtime:codex") => fetch(`${origin}/api/internal/action-service`, { method: "POST", body: JSON.stringify(body), headers: {
    origin, "content-type": "application/json", "x-molis-work-control-token": TOKEN, "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-operation": String(body.operation),
    "x-molis-work-client-proof": createMcpClientProof(home, clientId, home, typeof body.instance_id === "string" ? body.instance_id : null) } });
  const log = () => { try { return readFileSync(join(home, "logs", "action-calls.jsonl"), "utf8"); } catch { return ""; } };
  const envelope = { home_id: homeId(home), project_id: null };
  const instance = (await (await post({ ...envelope, operation: "discover" })).json() as { instance_id: string }).instance_id;
  const invoke = { ...envelope, operation: "invoke", instance_id: instance, capability: { capability_id: "nobody.provides.this" }, input: {} };
  assert.equal(log(), "", "nothing was recorded so far");

  // Every other spelling of a number, and a number on a discovery, is refused with the same input error, and the request does nothing.
  const refusals: unknown[] = [undefined, "", "not-a-uuid", "ABCDEF12-0000-4000-8000-000000000000", `${randomUUID()}x`, `${randomUUID()}\n`, 7, null, [randomUUID()], { id: randomUUID() }];
  for (const call_id of refusals) {
    const answer = await post({ ...invoke, ...(call_id === undefined ? {} : { call_id }) });
    assert.equal(answer.status, 400, JSON.stringify(call_id));
    assert.equal((await answer.json() as { code: string }).code, "actions.input_invalid", JSON.stringify(call_id));
  }
  const discovery = await post({ ...envelope, operation: "discover", call_id: randomUUID() });
  assert.equal(discovery.status, 400);
  assert.equal((await discovery.json() as { code: string }).code, "actions.input_invalid");
  const discoveryOne = await post({ ...envelope, operation: "discoverOne", capability: { capability_id: "nobody.provides.this" }, call_id: randomUUID() });
  assert.equal(discoveryOne.status, 400);
  assert.equal((await discoveryOne.json() as { code: string }).code, "actions.input_invalid");
  assert.equal(log(), "", "no call was made, so no row was written");

  // A number the forwarding process made is accepted, and is the one the Host's row and its answer carry: nothing else gives a number.
  const id = randomUUID();
  const refusedCall = await post({ ...invoke, call_id: id });
  // W3-02-G1-01: the missing action keeps its recorded refusal and UUID checks, and the common not_found exit answers 404.
  assert.equal(refusedCall.status, 404);
  assert.equal(refusedCall.headers.get("x-molis-work-call-id"), id);
  assert.equal((await refusedCall.json() as { code: string; call_id: string }).call_id, id);
  const rows = log().trim().split("\n").map(line => JSON.parse(line) as { call_id: string; code?: string; refused?: boolean });
  assert.deepEqual(rows.map(row => [row.call_id, row.code, row.refused]), [[id, "actions.missing", true]]);
  const stranger = await fetch(`${origin}/api/internal/action-service`, { method: "POST", body: JSON.stringify({ ...invoke, call_id: randomUUID() }), headers: {
    origin, "content-type": "application/json", "x-molis-work-call-id": id, "x-molis-work-client-proof": createMcpClientProof(home, "runtime:codex", home, instance), "x-molis-work-control-token": TOKEN, "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-operation": "invoke" } });
  assert.notEqual(stranger.headers.get("x-molis-work-call-id"), id, "a number in a request header is not read");
});

test("S-08 the action gateway refuses a forwarding process that names itself as one of the Host's own Agents, and records nothing", { timeout: 60_000 }, async t => {
  const { home, origin } = await startResidentHost(t);
  const post = (body: Record<string, unknown>, clientId = "runtime:codex") => fetch(`${origin}/api/internal/action-service`, { method: "POST", body: JSON.stringify(body), headers: {
    origin, "content-type": "application/json", "x-molis-work-control-token": TOKEN, "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-operation": String(body.operation),
    "x-molis-work-client-proof": createMcpClientProof(home, clientId, home, typeof body.instance_id === "string" ? body.instance_id : null) } });
  const log = () => { try { return readFileSync(join(home, "logs", "action-calls.jsonl"), "utf8"); } catch { return ""; } };
  const envelope = { home_id: homeId(home), project_id: null };
  const instance = (await (await post({ ...envelope, operation: "discover" })).json() as { instance_id: string }).instance_id;
  // The built-in Agent's id, and the shape a task's grant subject takes (specs/proactive-assistant/schedule-task-reads.md §3.1).
  for (const client_id of ["agent:prologue", "agent:task:project:install:task", "agent:"]) {
    for (const body of [{ ...envelope, client_id, operation: "discover" },
      { ...envelope, client_id, operation: "discoverOne", capability: { capability_id: "nobody.provides.this" } },
      { ...envelope, client_id, operation: "invoke", instance_id: instance, call_id: randomUUID(), capability: { capability_id: "nobody.provides.this" }, input: {} }]) {
      const answer = await post(body);
      assert.equal(answer.status, 400, `${client_id} ${body.operation}`);
      assert.equal((await answer.json() as { code: string }).code, "actions.input_invalid", `${client_id} ${body.operation}`);
    }
  }
  assert.equal(log(), "", "a refused identity made no call, so no row was written");
  // A Runtime and a cross-device member still reach the Host.
  for (const client_id of ["runtime:codex", "runtime:cross-device:member"]) {
    changeMcpClientCredential(home, client_id, "connect");
    assert.equal((await post({ ...envelope, operation: "discover" }, client_id)).status, 200, client_id);
  }
});

/**
 * A gateway request whose body is still arriving: `sent` bytes of `body` are written, more are announced, and the request is never
 * finished. The answer that comes back is the Host's decision before it could have read the whole body.
 */
function answerBeforeBodyEnds(t: TestContext, port: number, headers: Record<string, string>, sent: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, method: "POST", path: "/api/internal/action-service",
      headers: { ...headers, "content-length": String(Buffer.byteLength(sent) + 1024 * 1024) } }, response => {
      let body = ""; response.setEncoding("utf8");
      response.on("data", chunk => { body += chunk; }); response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
    });
    request.on("error", reject);
    t.after(() => request.destroy());
    request.write(sent);
  });
}

test("S-07 the gateway knows the operation from its header before it reads the body: an unknown one, a body over that operation's own size and a body for another operation are refused, and nothing runs", { timeout: 60_000 }, async t => {
  const { home, origin, port } = await startResidentHost(t);
  const log = () => { try { return readFileSync(join(home, "logs", "action-calls.jsonl"), "utf8"); } catch { return ""; } };
  const base = { origin, "content-type": "application/json", "x-molis-work-control-token": TOKEN };
  const headers = (operation?: string, extra: Record<string, string> = {}) => ({ ...base, "x-molis-work-idempotency-key": randomUUID(),
    ...(operation === undefined ? {} : { "x-molis-work-operation": operation }), ...extra });
  const post = (operation: string | undefined, body: unknown) => fetch(`${origin}/api/internal/action-service`, { method: "POST", headers: headers(operation), body: JSON.stringify(body) });
  const discover = { operation: "discover", home_id: homeId(home), project_id: null };

  // No operation, an unknown one, or one only the installation answers: refused as invalid before the body is read.
  for (const operation of [undefined, "", "sql", "discover, invoke", "account.connect"]) {
    const answer = await post(operation, discover);
    assert.equal(answer.status, 400, String(operation));
    assert.equal((await answer.json() as { code: string }).code, "actions.input_invalid", String(operation));
  }
  const unknownStillSending = await answerBeforeBodyEnds(t, port, headers("sql"), "{");
  assert.equal(unknownStillSending.status, 400, "an unknown operation is answered while its body is still arriving");

  // A body over its operation's own size is refused as it arrives, not after the whole of it is read: 64 KiB for the runtime context
  // and the maintenance, whatever larger size another operation (16 MiB for the action directory) has.
  const overContext = " ".repeat(64 * 1024 + 1);
  for (const operation of ["context.describe", "context.tool", "context.restore", "context.alias"]) {
    const answer = await answerBeforeBodyEnds(t, port, headers(operation), overContext);
    assert.equal(answer.status, 413, operation);
    assert.match(answer.body, /actions\.input_too_large/, operation);
  }
  // The maintenance refuses a page session or a browser fetch before it reads anything (S-07), and a body over its size as it arrives.
  for (const extra of ([{ "x-molis-work-page-session": "browser-session" }, { "sec-fetch-site": "same-origin" }] as Array<Record<string, string>>)) {
    const answer = await answerBeforeBodyEnds(t, port, headers("home.snapshot", extra), "{");
    assert.equal(answer.status, 403, JSON.stringify(extra));
  }
  const overSnapshot = await answerBeforeBodyEnds(t, port, headers("home.snapshot"), overContext);
  assert.equal(overSnapshot.status, 413);
  // The same size is within the directory's own: it is not refused as too large there (the client proof is what is missing).
  const withinDirectory = await post("discover", { ...discover, padding: overContext });
  assert.notEqual(withinDirectory.status, 413);

  // A body written for another operation is refused whatever the header says, so no operation runs under another's checks or size.
  const crossings: Array<[string, Record<string, unknown>]> = [
    ["context.describe", { ...discover }],
    ["discover", { operation: "home.snapshot", home_id: homeId(home), destination: join(home, "..", "snapshot") }],
    ["home.snapshot", { ...discover }],
    ["management.invoke", { ...discover }],
    ["plugin.install", { ...discover }],
    ["discover", { home_id: homeId(home), project_id: null }],
    ["discover", { ...discover, operation: ["discover"] }],
  ];
  for (const [operation, body] of crossings) {
    const answer = await post(operation, body);
    assert.equal(answer.status, 400, `${operation} ${JSON.stringify(body.operation)}`);
    assert.equal((await answer.json() as { code: string }).code, "actions.input_invalid", `${operation} ${JSON.stringify(body.operation)}`);
  }
  assert.equal(existsSync(join(home, "..", "snapshot")), false, "no snapshot was written");
  assert.equal(log(), "", "no operation ran, so no row was written");
});

// D0071-03: no malformed registration becomes an identity, and reads do not repair it (129-3: the registration is a sealed secret store entry).
test("D0071-03 S-07 S-mcp-client-credentials credential entries of another version, another Home or another client, unreadable entries and invalid client names are refused", async t => {
  const { home } = await startResidentHost(t), client = "runtime:codex", ref = mcpClientCredentialRef(client), store = createLazyFileSecretStore(home);
  const original = readExistingSecret(home, ref)!, vault = join(home, "security", "secrets.json");
  for (const change of [{ schema_version: 2 }, { home_id: "0".repeat(64) }, { client_id: "runtime:claude" }, { extra: true }]) {
    store.delete(ref); store.put(ref, JSON.stringify({ ...JSON.parse(original), ...change }));
    const sealed = readFileSync(vault, "utf8");
    assert.throws(() => createMcpClientProof(home, client, home, null), { code: "actions.forbidden" }, JSON.stringify(change));
    assert.throws(() => changeMcpClientCredential(home, client, "connect"), { code: "actions.forbidden" }, JSON.stringify(change));
    assert.equal(readFileSync(vault, "utf8"), sealed, "a refused entry is left as it was, not repaired");
  }
  // An entry the Home's key cannot open is refused the same way.
  const file = JSON.parse(readFileSync(vault, "utf8")) as { entries: Record<string, string> };
  file.entries[ref] = Buffer.from(JSON.stringify({ v: 1, alg: "aes-256-gcm", iv: "AAAAAAAAAAAAAAAA", tag: "AAAAAAAAAAAAAAAAAAAAAA==", ct: "AAAA" })).toString("base64");
  await writeFile(vault, JSON.stringify(file), { mode: 0o600 });
  assert.throws(() => createMcpClientProof(home, client, home, null), { code: "actions.forbidden" });
  assert.throws(() => changeMcpClientCredential(home, client, "connect"), { code: "actions.forbidden" });
  for (const name of ["runtime:\ud800", "agent:prologue", " runtime:codex", ""]) assert.throws(() => mcpClientCredentialRef(name), { code: "actions.forbidden" }, name);
});
