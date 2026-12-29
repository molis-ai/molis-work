import assert from "node:assert/strict";
import test from "node:test";
import https from "node:https";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import { isolateProxyEnvironment, scriptAnysearchNetwork } from "./fixtures/source-network.js";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEvidenceContentStore, type SecretStore,
} from "@molis-ai/molis-work-storage";
import { createAnySearchTransport, createSourcePullPort } from "@molis-ai/molis-work-app-local-host/testing";
import type { SourcePullRequest } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { ADDRESSES_NEVER_PUBLIC, ADDRESSES_PUBLIC } from "./fixtures/public-address-policy.js";

// One owner for "how Molis Work reaches AnySearch" (W2-18 decision 15): every web search goes through
// apps/local-host/src/anysearch-transport.ts, so a fake-IP proxy setup that works for one works for all. Feed's web query reaches it as
// the built-in default web search source (113-5 ⑥), and reads each result page with the public link reader.

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "anysearch-owner-"));
  const keys = new Map<string, string>();
  const secrets: SecretStore = {
    get: ref => keys.get(ref) ?? null,
    put: (ref, value) => { keys.set(ref, value); },
    delete: ref => { keys.delete(ref); },
    createIfAbsent(ref, value) { if (keys.has(ref)) return false; keys.set(ref, value); return true; },
    deleteIfPresent: ref => keys.delete(ref),
    backend: () => ({ kind: "aes-gcm-file", label: "explicit test memory", masterKeyExternal: false, formatVersion: 1 }),
  };
  const content = createEvidenceContentStore({ secretStore: secrets, rootDirectory: join(directory, "content") });
  t.after(() => { rmSync(directory, { recursive: true, force: true }); });
  return { directory, secrets, content };
}

/** Feed's web query as the platform receives it: through the default web search source (the built-in AnySearch here) and the public reader. */
function webQuery(): Extract<SourcePullRequest, { kind: "web_query" }> {
  return { kind: "web_query", operation_id: crypto.randomUUID(), source_name: "Research", query: "interview evidence", read_pages: 1 };
}
const run = () => ({ signal: new AbortController().signal, current() {}, async beforeEffect() {}, async hold() {} });
const port = (f: ReturnType<typeof fixture>) => createSourcePullPort({ secretStore: f.secrets, content: f.content, home: f.directory });


test("Feed web search reaches AnySearch on an ordinary network and never asks public DNS", { timeout: 15_000 }, async t => {
  const f = fixture(t);
  const seen = scriptAnysearchNetwork(t, { system: "1.1.1.1", proxy: false });
  const result = await port(f).pull({ ...webQuery(), query: "水" }, run());
  assert.equal((seen.arguments[0] as { query: string }).query, "水");
  assert.equal(result.materials[0]?.canonical_url, "https://research.example/interviews");
  assert.match(f.content.read(result.materials[0]!.content_ref), /linking each conclusion/u, "the page is read by the public reader");
  assert.deepEqual(seen.calls, ["search", "page"]);
  assert.equal(seen.recordQueries, 0);
});

test("decision 91: a plugin's web query is searched as written, its own spacing kept", { timeout: 15_000 }, async t => {
  const f = fixture(t);
  const seen = scriptAnysearchNetwork(t, { system: "1.1.1.1", proxy: false });
  const query = "interview  evidence\tfor 🙂 onboarding";
  await port(f).pull({ ...webQuery(), query: `  ${query} ` }, run());
  assert.equal(seen.calls[0], "search");
  assert.ok(JSON.stringify(seen.arguments[0]).includes(JSON.stringify(query).slice(1, -1)), "only the spaces around it are trimmed");
});

test("Feed web search works behind a fake-IP proxy: the AnySearch host name is checked with the system DNS records", { timeout: 15_000 }, async t => {
  const f = fixture(t);
  const seen = scriptAnysearchNetwork(t, { system: "198.18.0.12", dnsRecord: "1.1.1.1", proxy: true });
  const result = await port(f).pull(webQuery(), run());
  assert.equal(result.materials[0]?.canonical_url, "https://research.example/interviews", "a fake-IP answer must not make the Feed source unavailable");
  assert.deepEqual(result.search, { source_id: "builtin:anysearch", title: "AnySearch" }, "the pull names the search it went through");
  assert.deepEqual(seen.calls, ["search", "page"]);
  assert.ok(seen.recordQueries >= 2, "the synthetic answer is replaced by the system resolver's A and AAAA records");
  assert.equal(seen.systemLookups >= 1, true);
});

test("a fake-IP answer stands for the AnySearch host without a configured proxy too, and is never looked up again", { timeout: 15_000 }, async t => {
  const f = fixture(t);
  const seen = scriptAnysearchNetwork(t, { system: "198.18.0.12", dnsRecord: "1.1.1.1", proxy: false });
  await port(f).pull(webQuery(), run());
  assert.equal(seen.calls[0], "search", "the proxy's stand-in address is connected to; its certificate still has to be AnySearch's");
  assert.equal(seen.recordQueries, 0, "system address records are only queried when a proxy is configured");
});

test("C-04 a web query result on a private network, or whose page redirects there, is not read: the page is refused and a receipt says so", { timeout: 15_000 }, async t => {
  for (const result of ["private", "redirect-private"] as const) {
    await t.test(result, async t => {
      const f = fixture(t);
      const seen = scriptAnysearchNetwork(t, { system: "1.1.1.1", proxy: false, result });
      const pulled = await port(f).pull(webQuery(), run());
      assert.deepEqual([pulled.outcome, pulled.materials.length], ["failed", 0], "nothing of the private page is kept");
      const page = pulled.receipts.find(receipt => (receipt as { step?: string }).step === "page") as { url?: string; errorCode?: string } | undefined;
      assert.equal(page?.errorCode, "material.source.private_address");
      assert.equal(page?.url, result === "private" ? "https://intranet.example/notes" : "https://research.example/interviews");
      assert.deepEqual(seen.calls, result === "private" ? ["search"] : ["search", "page"], "no request reaches the private address");
    });
  }
});

test("C-04 D-19 SOCKS-only refuses AnySearch and the Feed pull before dispatch and the pull can retry", async t => {
  const f = fixture(t);
  const seen = scriptAnysearchNetwork(t, { system: "1.1.1.1", proxy: false });
  process.env.ALL_PROXY = "socks5h://proxy.example:1080";
  const refused = { name: "ActionError", code: "network.proxy.unavailable", text_key: "common.error.socks-proxy" };
  const call = run();
  const transport = createAnySearchTransport();
  try { await assert.rejects(transport.execute(anysearchCall(call.signal)), refused); }
  finally { await transport.shutdown?.(); }
  const request = webQuery();
  await assert.rejects(port(f).pull(request, call), refused);
  assert.equal(seen.connections, 0);
  delete process.env.ALL_PROXY;
  assert.equal((await port(f).pull(request, call)).materials[0]?.canonical_url, "https://research.example/interviews");
  assert.deepEqual(seen.calls, ["search", "page"]);
});

test("only anysearch-transport.ts knows how to reach AnySearch", () => {
  const sources: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path); else if (/\.(ts|mts)$/u.test(entry.name) && !entry.name.endsWith(".d.ts")) sources.push(path);
    }
  };
  for (const directory of ["apps/local-host/src", "horizontal/materials/src", "horizontal/connectors/src", "horizontal/models/src", "horizontal/sessions/src", "horizontal/assistant/src"]) walk(join(import.meta.dirname, "..", directory));
  const owners = sources.filter(file => /api\.anysearch\.com/u.test(readFileSync(file, "utf8")));
  assert.deepEqual(owners.map(file => file.split("/").at(-1)), ["anysearch-transport.ts"],
    "the host name, path and limits of AnySearch are written once");
  const second = sources.filter(file => /createNodePinnedSearchHost/u.test(readFileSync(file, "utf8")));
  assert.deepEqual(second, [], "SEL's own pinned HTTPS host is a second way to reach AnySearch and is not used");
});

// S-10: the one transport refuses an address of the shared table before it opens a connection (moved here from the old Alchemist's host test in 44B).
test("the AnySearch transport opens no connection to an address of the shared table that is not public, alone or among public answers", { timeout: 30_000 }, async t => {
  let requests = 0, answers: Array<{ address: string; family: number }> = [];
  t.mock.method(dns, "lookup", async () => answers);
  t.mock.method(https, "request", () => { requests++; throw new Error("no connection may be opened"); });
  syncBuiltinESMExports();
  const transport = createAnySearchTransport();
  const call = { appId: "molis-work", binding: { providerId: "anysearch", providerVersion: "mcp-v1_1", bindingRevision: 1,
    transportProfileId: "anysearch-mcp-v1", transportProfileFingerprint: "sha256:explicit-test-binding" },
    request: { providerId: "anysearch", operation: "search" as const, body: { query: "public evidence" } }, signal: new AbortController().signal };
  const family = (address: string) => address.includes(":") ? 6 : 4;
  try {
    for (const address of ADDRESSES_NEVER_PUBLIC) {
      answers = [{ address, family: family(address) }];
      await assert.rejects(transport.execute(call), /provider_unavailable/, address);
      answers = [{ address: ADDRESSES_PUBLIC[0]!, family: 4 }, { address, family: family(address) }];
      await assert.rejects(transport.execute(call), /provider_unavailable/, `${address} among a public answer`);
    }
    assert.equal(requests, 0);
  } finally { await transport.shutdown!(); t.mock.restoreAll(); syncBuiltinESMExports(); }
});

const anysearchCall = (signal: AbortSignal, query = "public evidence") => ({ appId: "molis-work", binding: { providerId: "anysearch", providerVersion: "mcp-v1_1", bindingRevision: 1,
  transportProfileId: "anysearch-mcp-v1", transportProfileFingerprint: "sha256:explicit-test-binding" },
  request: { providerId: "anysearch", operation: "search" as const, body: { query } }, signal });

/** A scripted TLS connection to AnySearch: only DNS and socket I/O are fakes, the Host transport itself runs. */
function scriptedAnysearch(t: test.TestContext) {
  // This fixture exercises the direct TLS peer check, including NO_PROXY overriding a configured proxy.
  const oldBypass = process.env.no_proxy;
  process.env.no_proxy = "api.anysearch.com";
  t.after(() => { if (oldBypass === undefined) delete process.env.no_proxy; else process.env.no_proxy = oldBypass; });
  const state = { addresses: [{ address: "1.1.1.1", family: 4 }], peer: "1.1.1.1", mode: "success" as "success" | "redirect" | "oversized",
    connections: 0, bodies: 0, dnsRequests: 0, holdSecureConnect: null as null | Promise<void> };
  t.mock.method(dns, "lookup", async () => state.addresses);
  t.mock.method(dns, "resolve4", async (name: string) => { assert.equal(name, "api.anysearch.com"); state.dnsRequests++; return ["1.1.1.1"]; });
  t.mock.method(dns, "resolve6", async (name: string) => { assert.equal(name, "api.anysearch.com"); state.dnsRequests++; return []; });
  t.mock.method(https, "request", (options: https.RequestOptions) => {
    assert.equal(options.hostname, "api.anysearch.com");
    assert.equal(options.servername, "api.anysearch.com");
    assert.equal(options.path, "/mcp"); assert.equal(options.method, "POST");
    assert.equal(options.rejectUnauthorized, true); assert.equal(options.agent, false);
    const lookup = options.lookup as Function;
    lookup("api.anysearch.com", {}, (error: unknown, address: string) => { assert.equal(error, null); assert.equal(address, "1.1.1.1"); });
    lookup("other.example", {}, (error: unknown) => { assert.ok(error); });
    assert.ok(options.checkServerIdentity?.("other.example", {} as never), "a certificate for another host is refused");
    state.connections++;
    const request = new EventEmitter() as EventEmitter & { end(body: Uint8Array): void; destroy(): void };
    request.destroy = () => { queueMicrotask(() => request.emit("close")); };
    request.end = body => {
      state.bodies++;
      const rpc = JSON.parse(Buffer.from(body).toString("utf8"));
      const bytes = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: "{\"results\":[]}" }] },
        ...(state.mode === "oversized" ? { padding: "x".repeat(1_048_576) } : {}) }));
      const response = Object.assign(Readable.from([bytes]), { statusCode: state.mode === "redirect" ? 302 : 200, complete: true, rawHeaders: [],
        headers: state.mode === "oversized" ? {} : { "content-length": String(bytes.length), ...(state.mode === "redirect" ? { location: "https://api.anysearch.com/other" } : {}) } });
      response.once("end", () => setImmediate(() => request.emit("close")));
      request.emit("response", response);
    };
    queueMicrotask(async () => {
      const socket = Object.assign(new EventEmitter(), { remoteAddress: state.peer, authorized: true });
      request.emit("socket", socket);
      if (state.holdSecureConnect) await state.holdSecureConnect;
      socket.emit("secureConnect");
    });
    return request as never;
  });
  syncBuiltinESMExports();
  return state;
}

test("the AnySearch transport pins the checked address over verified TLS, and refuses a different peer, a redirect, an oversized answer and a placeholder mixed with a private address", { timeout: 15_000 }, async t => {
  const oldProxy = process.env.HTTPS_PROXY;
  process.env.HTTPS_PROXY = "http://explicit-test-proxy.invalid";
  const net = scriptedAnysearch(t);
  const transport = createAnySearchTransport();
  const run = (query: string) => transport.execute(anysearchCall(new AbortController().signal, query));
  try {
    assert.equal((await run("ordinary")).status, 200);
    net.addresses = [{ address: "198.18.0.12", family: 4 }];
    assert.equal((await run("placeholder address under a proxy")).status, 200);
    assert.ok(net.dnsRequests >= 1, "placeholder addresses are checked through the system resolver");
    const opened = net.connections, sent = net.bodies;
    net.addresses = [{ address: "198.18.0.12", family: 4 }, { address: "10.0.0.1", family: 4 }];
    await assert.rejects(run("placeholder beside a private answer"), /provider_unavailable/);
    assert.equal(net.connections, opened);
    net.addresses = [{ address: "1.1.1.1", family: 4 }]; net.peer = "8.8.8.8";
    await assert.rejects(run("the socket reached another address"), /provider_unavailable/);
    assert.equal(net.bodies, sent, "a mismatched TLS peer never receives the request body");
    net.peer = "1.1.1.1"; net.mode = "redirect";
    const beforeRedirect = net.connections;
    await assert.rejects(run("a redirect is not followed"), /provider_unavailable/);
    assert.equal(net.connections, beforeRedirect + 1, "a redirect opens no second request");
    net.mode = "oversized";
    await assert.rejects(run("an oversized answer without content-length"), /content_too_large/);
  } finally {
    await transport.shutdown!(); t.mock.restoreAll(); syncBuiltinESMExports();
    if (oldProxy === undefined) delete process.env.HTTPS_PROXY; else process.env.HTTPS_PROXY = oldProxy;
  }
});

test("the AnySearch transport refuses an oversized request or a wrong binding before any network call; a cancel before TLS completes sends no body and shutdown waits for the socket to close", { timeout: 15_000 }, async t => {
  isolateProxyEnvironment(t);
  const controller = new AbortController();
  const connected = Promise.withResolvers<void>(), destroyed = Promise.withResolvers<void>(), releaseClose = Promise.withResolvers<void>();
  const socket = Object.assign(new EventEmitter(), { remoteAddress: "1.1.1.1", authorized: true });
  let requests = 0, sent = 0;
  t.mock.method(dns, "lookup", async () => [{ address: "1.1.1.1", family: 4 }]);
  t.mock.method(https, "request", () => {
    requests++;
    const request = new EventEmitter() as EventEmitter & { end(): void; destroy(): void };
    request.end = () => { sent++; };
    request.destroy = () => { destroyed.resolve(); void releaseClose.promise.then(() => request.emit("close")); };
    queueMicrotask(() => { request.emit("socket", socket); connected.resolve(); });
    return request as never;
  });
  syncBuiltinESMExports();
  const transport = createAnySearchTransport();
  const call = anysearchCall(controller.signal);
  try {
    await assert.rejects(transport.execute({ ...call, request: { ...call.request, body: { query: "x".repeat(65_536) } } }), error =>
      (error as { code?: string }).code === "content_too_large");
    await assert.rejects(transport.execute({ ...call, binding: { ...call.binding, providerId: "other" } }), { code: "provider_unavailable" });
    assert.equal(requests, 0, "invalid binding and oversized request must fail before network I/O");
    const result = transport.execute(call);
    const failed = assert.rejects(result, /用户取消搜索/);
    await connected.promise;
    controller.abort(new Error("用户取消搜索"));
    await failed; await destroyed.promise;
    let closed = false;
    const closing = transport.shutdown!().then(() => { closed = true; });
    await Promise.resolve(); assert.equal(closed, false, "shutdown owns the socket close barrier");
    socket.emit("secureConnect"); assert.equal(sent, 0, "late TLS completion cannot dispatch after cancellation");
    releaseClose.resolve(); await closing;
    assert.equal(closed, true);
    await assert.rejects(transport.execute({ ...call, signal: new AbortController().signal }), { name: "AbortError" });
    assert.equal(requests, 1);
  } finally {
    releaseClose.resolve(); await transport.shutdown!(); t.mock.restoreAll(); syncBuiltinESMExports();
  }
});

test("behind a proxy, a search cancelled before the tunneled socket is handed out sends no body and shutdown waits for the request to close", { timeout: 15_000 }, async t => {
  isolateProxyEnvironment(t, "http://explicit-test-proxy.invalid");
  const controller = new AbortController();
  const opened = Promise.withResolvers<void>(), destroyed = Promise.withResolvers<void>(), releaseClose = Promise.withResolvers<void>();
  const request = new EventEmitter() as EventEmitter & { end(): void; destroy(): void };
  let sent = 0;
  request.end = () => { sent++; };
  request.destroy = () => { destroyed.resolve(); void releaseClose.promise.then(() => request.emit("close")); };
  t.mock.method(dns, "lookup", async () => [{ address: "1.1.1.1", family: 4 }]);
  t.mock.method(https, "request", (options: https.RequestOptions) => {
    assert.ok(options.agent instanceof https.Agent, "this search goes through the proxy");
    opened.resolve();
    return request as never;
  });
  syncBuiltinESMExports();
  const transport = createAnySearchTransport();
  try {
    const failed = assert.rejects(transport.execute(anysearchCall(controller.signal)), /用户取消搜索/);
    await opened.promise;
    controller.abort(new Error("用户取消搜索"));
    await failed; await destroyed.promise;
    let closed = false;
    const closing = transport.shutdown!().then(() => { closed = true; });
    request.emit("socket", Object.assign(new EventEmitter(), { remoteAddress: "127.0.0.1", authorized: true }));
    assert.equal(sent, 0, "a tunnel completed after cancellation cannot dispatch");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(closed, false, "shutdown owns the request close barrier");
    releaseClose.resolve(); await closing;
    assert.equal(closed, true);
  } finally {
    releaseClose.resolve(); await transport.shutdown!(); t.mock.restoreAll(); syncBuiltinESMExports();
  }
});

// Real Node agent and sockets against a proxy on this computer: Node leaves a tunnel it is still building open when its request is destroyed.
for (const stage of ["the CONNECT is unanswered", "the TLS handshake is unanswered"] as const) {
  test(`behind a proxy that stalls while ${stage}, cancelling a search closes the proxy connection and shutdown completes`, { timeout: 15_000 }, async t => {
    const stalled = Promise.withResolvers<void>(), dropped = Promise.withResolvers<void>();
    const open = new Set<Socket>(), requested: string[] = [];
    const proxy = createServer(socket => {
      open.add(socket);
      socket.on("error", () => {});
      socket.once("close", () => { open.delete(socket); dropped.resolve(); });
      socket.once("data", head => {
        requested.push(head.toString("latin1").split("\r\n")[0]!);
        if (stage === "the CONNECT is unanswered") { stalled.resolve(); return; }
        socket.once("data", () => stalled.resolve());
        socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
      });
    });
    await new Promise<void>(resolve => proxy.listen(0, "127.0.0.1", resolve));
    t.after(() => { for (const socket of open) socket.destroy(); proxy.close(); });
    isolateProxyEnvironment(t, `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`);
    t.mock.method(dns, "lookup", async () => [{ address: "1.1.1.1", family: 4 }]);
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    const controller = new AbortController(), transport = createAnySearchTransport();
    const failed = assert.rejects(transport.execute(anysearchCall(controller.signal)), /用户取消搜索/);
    await stalled.promise;
    controller.abort(new Error("用户取消搜索"));
    await failed;
    await transport.shutdown!(); await dropped.promise;
    assert.deepEqual(requested, ["CONNECT 1.1.1.1:443 HTTP/1.1"], "the proxy is asked for the checked address, once");
  });
}

test("a proxy that refuses the CONNECT makes AnySearch unavailable and its connection is closed", { timeout: 15_000 }, async t => {
  const dropped = Promise.withResolvers<void>();
  const proxy = createServer(socket => {
    socket.on("error", () => {});
    socket.once("close", () => dropped.resolve());
    socket.once("data", () => socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"));
  });
  await new Promise<void>(resolve => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => { proxy.close(); });
  isolateProxyEnvironment(t, `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`);
  t.mock.method(dns, "lookup", async () => [{ address: "1.1.1.1", family: 4 }]);
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const transport = createAnySearchTransport();
  await assert.rejects(transport.execute(anysearchCall(new AbortController().signal)), { code: "provider_unavailable" });
  await transport.shutdown!(); await dropped.promise;
});

// S-18: a call whose authority is withdrawn while it waits for DNS, or after the socket is open but before TLS completes, sends nothing.
test("S-18 a search withdrawn after DNS or before the TLS body sends no request body", { timeout: 15_000 }, async t => {
  const net = scriptedAnysearch(t);
  let current = true;
  const revoked = () => Object.assign(new Error("withdrawn"), { code: "actions.revoked" });
  const heldDns = Promise.withResolvers<void>(), reachedDns = Promise.withResolvers<void>();
  const transport = createAnySearchTransport({
    beforeDispatch: async () => { reachedDns.resolve(); await heldDns.promise; },
    assertCurrent: () => { if (!current) throw revoked(); },
  });
  try {
    const afterDns = transport.execute(anysearchCall(new AbortController().signal));
    await reachedDns.promise; current = false; heldDns.resolve();
    await assert.rejects(afterDns, /withdrawn/);
    assert.equal(net.connections, 0, "withdrawn after DNS: no connection is opened");

    current = true;
    const tlsGate = Promise.withResolvers<void>(); net.holdSecureConnect = tlsGate.promise;
    const beforeBody = transport.execute(anysearchCall(new AbortController().signal));
    while (net.connections === 0) await new Promise(resolve => setImmediate(resolve));
    current = false; tlsGate.resolve();
    await assert.rejects(beforeBody, /withdrawn/);
    assert.equal(net.connections, 1);
    assert.equal(net.bodies, 0, "withdrawn before TLS completes: the body is never sent");
  } finally { await transport.shutdown!(); t.mock.restoreAll(); syncBuiltinESMExports(); }
});

test("R-01 S-10 AnySearch uses canonical isPublicAddress and rejects 3fff:1000::1 and 2001:1::1 before any HTTPS request", { timeout: 15_000 }, async t => {
  let requests = 0;
  let answers: Array<{ address: string; family: number }> = [];
  t.mock.method(dns, "lookup", async () => answers);
  t.mock.method(https, "request", () => {
    requests++;
    throw new Error("no connection may be opened");
  });
  syncBuiltinESMExports();
  const transport = createAnySearchTransport();
  try {
    for (const address of ["3fff:1000::1", "2001:1::1"]) {
      answers = [{ address, family: 6 }];
      await assert.rejects(transport.execute(anysearchCall(new AbortController().signal)), /provider_unavailable/, address);
    }
    assert.equal(requests, 0);
  } finally {
    await transport.shutdown!();
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});
