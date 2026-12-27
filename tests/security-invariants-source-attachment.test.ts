import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createConnectorSourcePort, homeIntegrationRegistry, receiveOwnerFile } from "@molis-ai/molis-work-app-local-host/testing";
import type { IntegrationProviderPort, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConnectionCardDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { SourceAttachmentLocation } from "@molis-ai/molis-work-contracts/services/connector-host";
import { pollingSource } from "@molis-ai/molis-work-plugin-sdk";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { base64Field, pluginBindingScope, withoutCredentials } from "@molis-ai/molis-work-service-connectors/testing";
import { serviceInstance } from "./fixtures/integration-plugins.js";
import { oauthNetwork, type OAuthNetworkAnswer } from "./fixtures/oauth-network.js";

// S-57 (124-5, the user's decision of 2026-12-24): a file of an account source's item is the one account read without a size limit. It goes
// straight to the plugin's own files as it arrives, and every other rule of an account request holds for it. The tests read what is on disk
// and what the stand-in service saw.

const SERVICE = "example-mail", HOST = "api.example-mail.com", ORIGIN = `https://${HOST}`, BEARER = "fixture-bearer-for-attachments";
const APP = "0b6fb0a7-6d1f-4c0e-8d4e-6a1f0c6d2b11", PROJECT = "p-1";
const FILES = { entries: [{ name: "attachments", kind: "directory" }], read_permission: "app:read", write_permission: "app:write" } as const;
const code = (expected: string) => (error: unknown) => (error as { code?: string } | undefined)?.code === expected;
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

type Answer = (response: ServerResponse, attempt: number) => void;

/** `card`: how the service's credential is made up. `network`: scripted in place of the loopback server, for what is sent before the download. */
async function rig(t: TestContext, options: { card?: PluginConnectionCardDeclaration; token?: string; network?: OAuthNetworkAnswer; silentMs?: number } = {}) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "source-attachment-"))); t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", `/CN=${HOST}`, "-addext", `subjectAltName=DNS:${HOST}`,
    "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio: "ignore" });
  const [key, cert] = await Promise.all([readFile(join(dir, "key.pem")), readFile(join(dir, "cert.pem"))]);
  const seen: { path: string | undefined; authorization: string | undefined }[] = [];
  let answer: Answer = response => { response.writeHead(404); response.end(); };
  const server = createServer({ key, cert }, (request, response) => {
    seen.push({ path: request.url, authorization: request.headers.authorization });
    answer(response, seen.length);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });

  const home = join(dir, "home"), base = join(home, "projects", PROJECT, "plugin-files", APP); mkdirSync(join(base, ".."), { recursive: true });
  const manifest = {
    plugin_uuid: randomUUID(), name: "Mail package", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./plugin.mjs" }],
    permissions: [{ permission: "connections:use", reason: "Read the mail account" }], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] }, runtime: { scope: "home" },
    connection_services: [{ service_id: SERVICE, origins: [ORIGIN], title: "Example mail", group_id: "work", summary: "Example mail fixture", auth_kind: "token",
      auth: { methods: [{ kind: "token", label: "Example token" }] }, capabilities: [{ label: "Mail", fulfillment: "live" }], ...(options.card ? { card: options.card, account_reader: {} } : {}) }],
    integrations: [{ integration_id: SERVICE, kind: "source", service_id: SERVICE }],
  } as PluginManifest;
  let location: SourceAttachmentLocation | null = { url: `${ORIGIN}/files/f1` };
  const asked: unknown[] = [];
  const provider: IntegrationProviderPort = { type: "fixture",
    async health() { return { ok: true, status: "connected", message: "ok" }; },
    async sync() { return { ok: true, mode: "live", items: [], cursor: "c1" }; },
    async attachment(input) { asked.push(input); return location; } };
  const source = pollingSource({ manifest, createProvider: () => provider }), contribution = { sources: { [SERVICE]: source } };
  const registry = await homeIntegrationRegistry(home);
  assert.equal(await registry.attach(serviceInstance(manifest, `install:${manifest.plugin_uuid}`, { partitionId: PROJECT, contribution: () => contribution, live: () => true, granted: () => true })), true);
  const port = createConnectorSourcePort({ home, partitionId: PROJECT, registry: async () => registry, requests: options.network ? {} : {
    lookup: (_host, callback) => callback(null, [{ address: "127.0.0.1", family: 4 }]), allowAddress: () => true, testServer: { port: (server.address() as AddressInfo).port, ca: cert }, ...(options.silentMs ? { silentMs: options.silentMs } : {}) } });
  if (options.network) oauthNetwork(t, options.network);
  const target = { plugin_id: APP, install_id: "install-app", slot_id: "mail", service_id: SERVICE, project_id: PROJECT, record_key: "src-1" };
  const connect = () => withConnectorConnections(home, store => store.createToken({ serviceId: SERVICE, displayName: "Mail", token: options.token ?? BEARER }))!;
  const bind = (connectionId: string, expectedConnectionId?: string) => withConnectorConnections(home, store => store.bind({
    scopeId: pluginBindingScope(target), pluginId: APP, slotId: "mail", serviceId: SERVICE, connectionId, ...(expectedConnectionId ? { expectedConnectionId } : {}) }));
  const account = connect(); bind(account.connection_id);
  const run = { signal: new AbortController().signal, current() {}, async beforeEffect() {}, retainProvider() {} };
  const save = (file = "attachments/one/a1") => port.saveAttachment(target, { integration_id: SERVICE, item_id: "m1", attachment_id: "2" }, run,
    (body, commit) => receiveOwnerFile(base, FILES, file, body, commit));
  /** Everything under the plugin's folder, hidden parts included. */
  const left = (at = base): string[] => existsSync(at) ? readdirSync(at, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name) : [];
  return { base, seen, asked, save, left, connect, bind, account, port, target, run,
    answers(next: Answer) { answer = next; }, at(next: SourceAttachmentLocation | null) { location = next; } };
}

test("S-57 an attachment larger than any account read reaches the plugin's folder whole, asked with the person's account", { timeout: 60_000 }, async t => {
  const f = await rig(t), file = randomBytes(6 * 1024 * 1024 + 7);
  f.answers(response => { response.writeHead(200, { "content-type": "application/octet-stream" }); response.end(file); });
  assert.deepEqual(await f.save(), { byte_length: file.length });
  assert.equal(digest(readFileSync(join(f.base, "attachments/one/a1"))), digest(file));
  assert.deepEqual(f.seen, [{ path: "/files/f1", authorization: `Bearer ${BEARER}` }]);
  assert.deepEqual(f.asked, [{ item_id: "m1", attachment_id: "2" }]);
  assert.deepEqual(f.left(), ["a1"]);
});

test("S-57 a file the service wraps in JSON is decoded as it arrives", { timeout: 60_000 }, async t => {
  const f = await rig(t), file = randomBytes(3 * 1024 * 1024 + 1);
  f.at({ url: `${ORIGIN}/files/f1`, json_field: { name: "data", encoding: "base64url" } });
  f.answers(response => { response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ size: file.length, data: file.toString("base64url") })); });
  assert.deepEqual(await f.save(), { byte_length: file.length });
  assert.equal(digest(readFileSync(join(f.base, "attachments/one/a1"))), digest(file));
});

test("S-57 a connection lost halfway starts the file again; one that keeps failing leaves the earlier file as it was", { timeout: 60_000 }, async t => {
  const f = await rig(t), file = randomBytes(400_000);
  const cut = (response: ServerResponse) => { response.writeHead(200, { "content-length": String(file.length) }); response.write(file.subarray(0, 150_000), () => response.destroy()); };
  f.answers((response, attempt) => { if (attempt === 1) cut(response); else { response.writeHead(200); response.end(file); } });
  assert.deepEqual(await f.save(), { byte_length: file.length });
  assert.equal(digest(readFileSync(join(f.base, "attachments/one/a1"))), digest(file));
  f.answers(cut);
  await assert.rejects(f.save(), code("connector.plugin_requests.upstream"));
  assert.equal(digest(readFileSync(join(f.base, "attachments/one/a1"))), digest(file), "the earlier file stands");
  assert.deepEqual(f.left(), ["a1"], "no part is left behind");
});

test("a download that goes silent is a broken one: it is asked for again, and one that keeps coming slowly is left alone", { timeout: 60_000 }, async t => {
  const f = await rig(t, { silentMs: 400 }), file = randomBytes(5_000);
  f.answers((response, attempt) => {
    response.writeHead(200);
    if (attempt === 1) { response.write(file.subarray(0, 1_000)); return; }
    let at = 0;
    const next = () => { response.write(file.subarray(at, at + 1_000)); at += 1_000; if (at < file.length) setTimeout(next, 150); else response.end(); };
    next();
  });
  assert.deepEqual(await f.save(), { byte_length: file.length });
  assert.equal(f.seen.length, 2);
  assert.equal(digest(readFileSync(join(f.base, "attachments/one/a1"))), digest(file));
});

test("S-57 C-02 a file that repeats the credential is refused even when the network cuts it in two, and nothing of it is kept", { timeout: 60_000 }, async t => {
  const f = await rig(t), half = Math.floor(BEARER.length / 2);
  f.answers(response => { response.writeHead(200); response.write(`before ${BEARER.slice(0, half)}`, () => setTimeout(() => response.end(`${BEARER.slice(half)} after`), 50)); });
  await assert.rejects(f.save(), code("connector.plugin_requests.content_refused"));
  assert.deepEqual(f.left(), []);
  assert.equal(f.seen.length, 1, "it would be no other file the next time, so it is not asked for again");
});

test("S-57 a service that exchanges its credential first gives its files with what it exchanged it for", { timeout: 60_000 }, async t => {
  const label = "App", sent: [string, string | undefined][] = [];
  const f = await rig(t, { token: "app:fixture-app-secret", card: { credential: { separator: ":", exchange: { url: `${ORIGIN}/token`, username: "id", secret: "secret", result: "tenant", expires_in: "expire" },
    fields: [{ role: "username", label, type: "text" }, { role: "secret", label, type: "password" }] } }, network: (url, init) => {
    sent.push([url, init.headers.authorization]);
    return url.endsWith("/token") ? Response.json({ tenant: "fixture-tenant-token", expire: 7200 }) : new Response("the file");
  } });
  assert.deepEqual(await f.save(), { byte_length: 8 });
  assert.equal(readFileSync(join(f.base, "attachments/one/a1"), "utf8"), "the file");
  assert.deepEqual(sent, [[`${ORIGIN}/token`, undefined], [`${ORIGIN}/files/f1`, "Bearer fixture-tenant-token"]]);
});

test("S-57 S-95 a provider cannot send the download anywhere but its declared origins, and no credential leaves", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  f.at({ url: "https://elsewhere.example.org/files/f1" });
  await assert.rejects(f.save(), code("connector.plugin_requests.origin_refused"));
  f.at({ url: "http://api.example-mail.com/files/f1" });
  await assert.rejects(f.save(), code("connector.plugin_requests.origin_refused"));
  assert.deepEqual(f.seen, []);
  assert.deepEqual(f.left(), []);
});

test("S-57 S-95 an account switched while the file arrives keeps nothing of it", { timeout: 60_000 }, async t => {
  const f = await rig(t), other = f.connect();
  f.answers(response => { response.writeHead(200); response.write(randomBytes(70_000), () => { f.bind(other.connection_id, f.account.connection_id); setTimeout(() => response.end(randomBytes(70_000)), 100); }); });
  await assert.rejects(f.save(), code("connector.request.changed"));
  assert.deepEqual(f.left(), []);
});

test("an attachment the service no longer has, or will not give, says which", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  await assert.rejects(f.save(), code("connector.source_pull.attachment_gone"));
  f.answers(response => { response.writeHead(403); response.end("no"); });
  await assert.rejects(f.save(), code("connector.source_pull.attachment_refused"));
  f.at(null);
  await assert.rejects(f.save(), code("connector.source_pull.attachment_gone"));
  // The account refused, by the service at the download or before it, is the person's to connect again.
  f.at({ refused: "needs_auth" });
  await assert.rejects(f.save(), code("connector.source_pull.account_unavailable"));
  f.at({ url: `${ORIGIN}/files/f1` }); f.answers(response => { response.writeHead(401); response.end(); });
  await assert.rejects(f.save(), code("connector.source_pull.account_unavailable"));
  assert.deepEqual(f.left(), []);
});

test("a file small enough to come with the item needs no second request", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  f.at({ content_base64: Buffer.from("hello").toString("base64") });
  assert.deepEqual(await f.save(), { byte_length: 5 });
  assert.equal(readFileSync(join(f.base, "attachments/one/a1"), "utf8"), "hello");
  assert.deepEqual(f.seen, []);
});

test("S-64 an arriving file goes only under the plugin's declared entries, and the call is asked again after the last byte", { timeout: 60_000 }, async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "receive-file-"))); t.after(() => rm(dir, { recursive: true, force: true }));
  const base = join(dir, "owner"), one = async function* () { yield Buffer.from("x"); };
  for (const path of ["../outside", "attachments/../../outside", "/etc/x", "other/file", "attachments"]) {
    await assert.rejects(receiveOwnerFile(base, FILES, path, one(), async () => {}), code("host.owner_file_invalid"));
  }
  await assert.rejects(receiveOwnerFile(base, FILES, "attachments/a", one(), async () => { throw Object.assign(new Error("revoked"), { code: "test.revoked" }); }), code("test.revoked"));
  assert.deepEqual(readdirSync(join(base, "attachments")), []);
  // What a Host that ended halfway left behind is written over, never read as the file.
  await receiveOwnerFile(base, FILES, "attachments/a", one(), async () => {});
  const [name] = readdirSync(join(base, "attachments")); assert.equal(name, "a");
  let release!: () => void; const waiting = new Promise<void>(resolve => { release = resolve; });
  const slow = receiveOwnerFile(base, FILES, "attachments/a", (async function* () { yield Buffer.from("new"); await waiting; })(), async () => {});
  await assert.rejects(receiveOwnerFile(base, FILES, "attachments/a", one(), async () => {}), code("host.owner_file_busy"));
  release(); await slow;
  assert.equal(readFileSync(join(base, "attachments/a"), "utf8"), "new");
  const part = readdirSync(join(base, "attachments")); assert.deepEqual(part, ["a"]);
  writeFileSync(join(base, "attachments/b"), "kept");
});

const collect = async (source: AsyncIterable<Uint8Array>) => { const parts: Uint8Array[] = []; for await (const part of source) parts.push(Buffer.from(part)); return Buffer.concat(parts); };
const cutInto = (text: string, size: number) => (async function* () { const bytes = Buffer.from(text); for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size); })();

test("a JSON-wrapped file reads the same however the network cuts it, and only from the top-level field named", async () => {
  const file = Buffer.from([0xff, 0xfe, 0xfb, 0xff, 0xbf, 0x3e, 0x3f, 0x01]), standard = file.toString("base64").replaceAll("/", "\\/");
  const answers: [string, "base64" | "base64url"][] = [
    [`{"size":8,"data":"${file.toString("base64url")}"}`, "base64url"],
    [`{ "nested": {"data":"bm8="}, "list":["data",{"data":"bm8="}], "note":"\\"data\\":\\"bm8=\\"", "data" : "${standard}" , "after": 1 }`, "base64"],
  ];
  for (const [text, encoding] of answers) for (let size = 1; size <= 24; size++) assert.deepEqual(await collect(base64Field(cutInto(text, size), "data", encoding)), file, `${encoding} in ${size}`);
});

test("an answer that is not the declared shape, or ends early, never passes for the file", async () => {
  for (const text of ['{"size":8}', '{"data":12}', '{"data":"AAAA', '{"data":"AAAA"', '["data","AAAA"]', '"AAAA"', '{"data":"AA*A"}', '{"data":"AA=A"}', '{"data":"A"}', '{"data":"\\u0041AAA"}', "", "<html>"]) {
    await assert.rejects(collect(base64Field(cutInto(text, 3), "data", "base64")), code("connector.plugin_requests.content_refused"), text);
  }
});

test("C-02 a credential is found wherever a chunk ends, and what is clean passes unchanged", async () => {
  const echoed = "account/value";
  for (let size = 1; size <= 16; size++) {
    await assert.rejects(collect(withoutCredentials(cutInto(`aaaa${echoed}bbbb`, size), [echoed])), code("connector.plugin_requests.content_refused"));
    await assert.rejects(collect(withoutCredentials(cutInto(`aaaa${encodeURIComponent(echoed)}`, size), [echoed])), code("connector.plugin_requests.content_refused"));
    assert.equal((await collect(withoutCredentials(cutInto("nothing to see here, account/", size), [echoed]))).toString(), "nothing to see here, account/");
  }
});
