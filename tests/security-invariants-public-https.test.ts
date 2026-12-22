// C-04 (specs/slimming-and-unified-permissions/spec.md §1.3) and S-10 (docs/system/security-invariants/S-10.md): the Host's one
// door to a public HTTPS address, `packages/host-base/src/public-https.ts`. Every way a plugin reaches the network on the Host's side
// (connection slots, the generated plugins' network door, remote MCP and OAuth discovery, and the extension process after
// `packages/plugin-sandbox` is removed) leaves through it, so its refusals are asserted here on the module itself rather than
// through a door that a batch-113 line deletes.
//
// Each test asserts the refusal and that nothing was sent: a plain TCP listener stands in for the site and counts every
// connection made to it. The listener speaks no TLS, so a request that is let through fails its handshake there; that is the
// control that the counter sees a connection when one is made. The redirect tests (A-54, T-06) need answers, so a TLS site stands in
// for a.example and b.example there and records every request it got: a hop that is refused never shows up in it.
import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import type { LookupAddress } from "node:dns";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { IncomingHttpHeaders } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createGzip, gzipSync } from "node:zlib";
import test, { type TestContext } from "node:test";
import { publicOAuthFetch } from "@molis-ai/molis-work-service-connectors/testing";
import { sendPublicHttps, sendPublicHttpsResponse, type PublicHttpsFailure, type PublicLookup } from "@molis-ai/molis-work-host-base";

/**
 * Addresses no plugin request may reach, in each spelling a resolver can hand back. 198.18.0.0/15 is deliberately absent: the Host
 * treats it as an ordinary address for fake-IP proxies (the user's decision, 2026-09-27; see `publicAddress`).
 */
const NOT_PUBLIC: readonly (readonly LookupAddress[])[] = [
  [{ address: "127.0.0.1", family: 4 }],
  [{ address: "10.0.0.1", family: 4 }],
  [{ address: "172.16.0.1", family: 4 }],
  [{ address: "192.168.1.1", family: 4 }],
  [{ address: "100.64.0.1", family: 4 }],
  [{ address: "169.254.169.254", family: 4 }],
  [{ address: "0.0.0.0", family: 4 }],
  [{ address: "224.0.0.1", family: 4 }],
  [{ address: "::1", family: 6 }],
  [{ address: "::", family: 6 }],
  [{ address: "::ffff:127.0.0.1", family: 6 }],
  [{ address: "::ffff:169.254.169.254", family: 6 }],
  [{ address: "fe80::1", family: 6 }],
  [{ address: "fd00::1", family: 6 }],
  [{ address: "64:ff9b::7f00:1", family: 6 }],
  [{ address: "2002:7f00:1::", family: 6 }],
  // One private answer among public ones refuses the whole request: the connection could pick any of them.
  [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.1", family: 4 }],
  // No answer at all is not a public address either.
  [],
];

class Refused extends Error {
  constructor(readonly reason: PublicHttpsFailure, detail: string, readonly outcome?: "unknown") { super(detail); }
}
const failure = (reason: PublicHttpsFailure, detail: string, outcome?: "unknown") => new Refused(reason, detail, outcome);
const refusedAs = (reason: PublicHttpsFailure) => (error: unknown) => error instanceof Refused && error.reason === reason;

/** A listener on 127.0.0.1 that counts the connections it accepts and closes each one. */
async function site(t: TestContext): Promise<{ port: number; connections(): number }> {
  let connections = 0;
  const sockets = new Set<Socket>();
  const server = createServer(socket => { connections += 1; sockets.add(socket); socket.destroy(); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { for (const socket of sockets) socket.destroy(); server.close(() => resolve()); }));
  return { port: (server.address() as AddressInfo).port, connections: () => connections };
}

/** A resolver that answers `answers[n]` to its n-th question (the last one after that) and counts the questions. */
function resolver(...answers: (readonly LookupAddress[])[]): PublicLookup & { asked(): number } {
  let asked = 0;
  const lookup = ((_hostname: string, callback: (error: Error | null, addresses: LookupAddress[]) => void) => {
    const answer = answers[Math.min(asked, answers.length - 1)]!;
    asked += 1;
    callback(null, [...answer]);
  }) as PublicLookup & { asked(): number };
  lookup.asked = () => asked;
  return lookup;
}

const LOCAL_ONLY = (address: string) => address === "127.0.0.1";
const LOOPBACK: readonly LookupAddress[] = [{ address: "127.0.0.1", family: 4 }];

test("C-04 S-10 sendPublicHttps refuses a name that resolves to any address that is not public, before anything is connected or rechecked", async t => {
  const { port, connections } = await site(t);
  for (const answer of NOT_PUBLIC) {
    let rechecked = 0;
    await assert.rejects(sendPublicHttps({
      url: new URL("https://plugin-api.example/v1"), method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      signal: new AbortController().signal, lookup: resolver(answer), testServer: { port, ca: "" },
      beforeEffect: async () => { rechecked += 1; }, current: () => undefined, redirect: "manual", failure,
    }), refusedAs("private_address"), JSON.stringify(answer));
    assert.equal(rechecked, 0, `${JSON.stringify(answer)}: the call is not even rechecked`);
  }
  assert.equal(connections(), 0, "no refused request opened a connection");
});

test("C-04 S-10 sendPublicHttpsResponse refuses the same answers, and an address written into the URL, before anything is connected", async t => {
  const { port, connections } = await site(t);
  for (const answer of NOT_PUBLIC) {
    await assert.rejects(sendPublicHttpsResponse({
      url: new URL(`https://mcp.example:${port}/sse`), method: "GET", headers: {}, signal: new AbortController().signal,
      lookup: resolver(answer), current: () => undefined, redirect: "manual", failure,
    }), refusedAs("private_address"), JSON.stringify(answer));
  }
  // A literal address is checked as it is: no resolver is asked, and the metadata, loopback and mapped spellings are refused.
  for (const literal of ["169.254.169.254", "127.0.0.1", "[::1]", "[::ffff:7f00:1]", "[fd00::1]"]) {
    const lookup = resolver([{ address: "93.184.216.34", family: 4 }]);
    await assert.rejects(sendPublicHttpsResponse({
      url: new URL(`https://${literal}:${port}/`), method: "GET", headers: {}, signal: new AbortController().signal,
      lookup, current: () => undefined, redirect: "manual", failure,
    }), refusedAs("private_address"), literal);
    assert.equal(lookup.asked(), 0, `${literal}: a literal address is not resolved again`);
  }
  assert.equal(connections(), 0, "no refused request opened a connection");
});

test("C-04 S-10 an answer whose family is not its address's is refused before anything connects, and a connection that fails as it is made ends the request, not the process", async t => {
  const { port, connections } = await site(t);
  const uncaught: unknown[] = [];
  const heard = (error: unknown) => { uncaught.push(error); };
  process.on("uncaughtException", heard);
  t.after(() => { process.off("uncaughtException", heard); });
  const send = (door: Door, answer: readonly LookupAddress[], extra: { testServer?: { port: number; ca: string }; current?: () => void; allowAddress?: (address: string) => boolean } = {}) => {
    const request = { url: new URL("https://plugin-api.example/"), method: "GET", headers: {}, signal: new AbortController().signal, lookup: resolver(answer),
      allowAddress: extra.allowAddress ?? (() => true), testServer: extra.testServer ?? { port, ca: "" }, current: extra.current ?? (() => undefined), redirect: "manual" as const, failure };
    return door === "sendPublicHttps" ? sendPublicHttps(request) : sendPublicHttpsResponse(request);
  };
  // A family that is not the address's: refused like an address that is not public. (192.0.2.1 is a documentation address: should the check
  // ever be lost, nothing leaves the machine.)
  for (const answer of [[{ address: "127.0.0.1", family: 6 }], [{ address: "192.0.2.1", family: 6 }], [{ address: "::1", family: 4 }], [{ address: "192.0.2.1", family: 4 }, { address: "127.0.0.1", family: 6 }]] as LookupAddress[][]) {
    for (const door of DOORS) await assert.rejects(send(door, answer), refusedAs("private_address"), `${door} ${JSON.stringify(answer)}`);
  }
  // Addresses whose family is right but that the system refuses to connect to at once (multicast, broadcast): the connection fails as it
  // is made, and the request ends with a connection failure. Handed back while the connection was still being made, that error would
  // reach no one and end the process.
  for (const answer of [[{ address: "224.0.0.1", family: 4 }], [{ address: "255.255.255.255", family: 4 }], [{ address: "ff02::1", family: 6 }]] as LookupAddress[][]) {
    for (const door of DOORS) await assert.rejects(send(door, answer), refusedAs("connect"), `${door} ${JSON.stringify(answer)}`);
  }
  // A connection that cannot even start (a port out of range, thrown as the request is made): a connection failure too.
  for (const door of DOORS) await assert.rejects(send(door, LOOPBACK, { testServer: { port: 65_536, ca: "" }, allowAddress: LOCAL_ONLY }), refusedAs("connect"), `${door} port 65536`);
  // C-09: the answer is handed back on the next tick, and the call is rechecked there. A revocation that lands after the request was made
  // and before that tick stops it with the revocation's own reason, and nothing connects to the site that stands for the address.
  for (const door of DOORS) {
    const revocation = new Error("revoked after the request was made");
    let checks = 0;
    const before = connections();
    await assert.rejects(send(door, LOOPBACK, { allowAddress: LOCAL_ONLY, current: () => { checks += 1; if (checks > 1) throw revocation; } }), (error: unknown) => error === revocation, door);
    assert.equal(checks, 2, `${door}: checked before the request and again in the tick`);
    assert.equal(connections(), before, `${door}: nothing connected`);
  }
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(uncaught, [], "nothing reached the process uncaught");
});

test("C-04 S-10 the connection is pinned to the answer that was checked: the name is resolved once, and a second, private answer is never asked for", async t => {
  const { port, connections } = await site(t);
  // The first answer is the stand-in site (let through for this test only); any later one would be a private address.
  const rebinding = resolver(LOOPBACK, [{ address: "10.0.0.1", family: 4 }]);
  await assert.rejects(sendPublicHttps({
    url: new URL("https://plugin-api.example/"), method: "GET", headers: {}, signal: new AbortController().signal,
    lookup: rebinding, allowAddress: LOCAL_ONLY, testServer: { port, ca: "" }, current: () => undefined, redirect: "manual", failure,
  }), refusedAs("connect"), "the stand-in speaks no TLS, so the request fails after connecting");
  assert.equal(rebinding.asked(), 1, "the name was resolved once");
  assert.equal(connections(), 1, "the one connection went to the checked address");

  const streamed = resolver(LOOPBACK, [{ address: "10.0.0.1", family: 4 }]);
  await assert.rejects(sendPublicHttpsResponse({
    url: new URL(`https://mcp.example:${port}/`), method: "GET", headers: {}, signal: new AbortController().signal,
    lookup: streamed, allowAddress: LOCAL_ONLY, current: () => undefined, redirect: "manual", failure,
  }), refusedAs("connect"));
  assert.equal(streamed.asked(), 1);
  assert.equal(connections(), 2);
});

test("C-04 C-09 S-10 a call that loses its authority or is cancelled after DNS is never sent, on either door", async t => {
  const { port, connections } = await site(t);
  const revoked = new Error("authority taken back");
  const losses: Array<{ name: string; beforeEffect?: () => Promise<void>; current?: () => () => void; abort?: boolean }> = [
    { name: "the recheck after DNS refuses", beforeEffect: async () => { throw revoked; } },
    { name: "the call is no longer current before the request is built", current: () => () => { throw revoked; } },
    // Current at the last check before the request, gone by the time the connection asks for its pinned address.
    { name: "the call is no longer current when the connection resolves", current: () => { let checks = 0; return () => { if (checks++ > 0) throw revoked; }; } },
    { name: "the caller cancels during the recheck", abort: true },
  ];
  for (const loss of losses) {
    for (const door of ["sendPublicHttps", "sendPublicHttpsResponse"] as const) {
      const controller = new AbortController();
      const beforeEffect = loss.abort ? async () => { controller.abort(revoked); } : loss.beforeEffect;
      const common = { method: "POST", headers: {}, signal: controller.signal, lookup: resolver(LOOPBACK), allowAddress: LOCAL_ONLY,
        ...(beforeEffect ? { beforeEffect } : {}), current: loss.current?.() ?? (() => undefined), redirect: "manual" as const, failure };
      const sent = door === "sendPublicHttps"
        ? sendPublicHttps({ ...common, url: new URL("https://plugin-api.example/"), body: "{}", testServer: { port, ca: "" } })
        : sendPublicHttpsResponse({ ...common, url: new URL(`https://mcp.example:${port}/`), body: new TextEncoder().encode("{}") });
      await assert.rejects(sent, (error: unknown) => error === revoked, `${door}: ${loss.name}`);
      assert.equal(connections(), 0, `${door}: ${loss.name}, and nothing was connected`);
    }
  }
  // Control: the same request with its authority intact does reach the stand-in.
  await assert.rejects(sendPublicHttps({ url: new URL("https://plugin-api.example/"), method: "GET", headers: {}, signal: new AbortController().signal,
    lookup: resolver(LOOPBACK), allowAddress: LOCAL_ONLY, testServer: { port, ca: "" }, current: () => undefined, redirect: "manual", failure }), refusedAs("connect"));
  assert.equal(connections(), 1);
});

// ---- Redirects (A-54, T-06): each hop is a request of its own, checked as the first one was. ----

interface Seen { host: string; method: string; path: string; headers: IncomingHttpHeaders; body: string }

/**
 * A TLS site answering as a.example and b.example on 127.0.0.1. `/go?status=…&to=…` answers that redirect, `/loop` redirects to itself,
 * `/gzip` answers gzip, `/endless` a gzip stream of zeros that never ends, `/hang` never answers, `/reset` drops the connection once it
 * has the request, anything else answers 200. Every request it got is in `seen`,
 * in order.
 */
async function redirectingSite(t: TestContext): Promise<{ seen: Seen[]; testServer: { port: number; ca: Buffer } }> {
  const dir = mkdtempSync(join(tmpdir(), "public-https-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=a.example", "-addext", "subjectAltName=DNS:a.example,DNS:b.example",
    "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio: "ignore" });
  const cert = readFileSync(join(dir, "cert.pem"));
  const seen: Seen[] = [];
  const server = createHttpsServer({ key: readFileSync(join(dir, "key.pem")), cert }, (request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const url = new URL(request.url!, "https://site.invalid"), to = url.searchParams.get("to");
      seen.push({ host: String(request.headers.host).replace(/:\d+$/u, ""), method: request.method!, path: url.pathname, headers: request.headers, body: Buffer.concat(chunks).toString("utf8") });
      if (url.pathname === "/go" && to) { response.writeHead(Number(url.searchParams.get("status") ?? 302), { location: to }); response.end(); return; }
      if (url.pathname === "/loop") { response.writeHead(302, { location: "/loop" }); response.end(); return; }
      if (url.pathname === "/hang") return;
      if (url.pathname === "/reset") { request.socket.destroy(); return; }
      if (url.pathname === "/gzip") { response.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" }); response.end(gzipSync("landed, compressed")); return; }
      if (url.pathname === "/endless") {
        response.writeHead(200, { "content-encoding": "gzip" });
        const zeros = new Readable({ read() { this.push(Buffer.alloc(64 * 1024)); } });
        const gzip = createGzip();
        response.on("close", () => { zeros.destroy(); gzip.destroy(); });
        zeros.pipe(gzip).pipe(response);
        return;
      }
      response.writeHead(200, { "content-type": "text/plain" }); response.end("landed");
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); });
  return { seen, testServer: { port: (server.address() as AddressInfo).port, ca: cert } };
}

/** `/go` on a.example, redirecting to `to` with `status`. */
const go = (to: string, status = 302) => `https://a.example/go?status=${status}&to=${encodeURIComponent(to)}`;

/** a.example and b.example stand in at the test site; private.example resolves to a private address. Counts the questions per name. */
function names(): PublicLookup & { asked(name: string): number } {
  const answers: Record<string, readonly LookupAddress[]> = { "a.example": LOOPBACK, "b.example": LOOPBACK, "private.example": [{ address: "10.0.0.1", family: 4 }] };
  const asked = new Map<string, number>();
  const lookup = ((hostname: string, callback: (error: Error | null, addresses: LookupAddress[]) => void) => {
    asked.set(hostname, (asked.get(hostname) ?? 0) + 1);
    callback(null, [...(answers[hostname] ?? [])]);
  }) as PublicLookup & { asked(name: string): number };
  lookup.asked = name => asked.get(name) ?? 0;
  return lookup;
}

const DOORS = ["sendPublicHttps", "sendPublicHttpsResponse"] as const;
type Door = typeof DOORS[number];
const FOLLOW = { check: () => undefined, credentials: [] as string[] };

interface Through {
  readonly url: string; readonly method?: string; readonly headers?: Record<string, string>; readonly body?: string;
  readonly redirect: "manual" | { check(next: URL): void; credentials: readonly string[] };
  readonly lookup: PublicLookup; readonly testServer: { port: number; ca: Buffer };
  readonly beforeEffect?: () => Promise<void>; readonly current?: () => void; readonly signal?: AbortSignal;
}

/** Sends through either door and reads the answer to its end. */
async function through(door: Door, request: Through): Promise<{ status: number; location: string | undefined }> {
  const common = { url: new URL(request.url), method: request.method ?? "GET", headers: request.headers ?? {}, signal: request.signal ?? new AbortController().signal,
    redirect: request.redirect, lookup: request.lookup, allowAddress: LOCAL_ONLY, testServer: request.testServer,
    ...(request.beforeEffect ? { beforeEffect: request.beforeEffect } : {}), current: request.current ?? (() => undefined), failure };
  if (door === "sendPublicHttps") {
    const answer = await sendPublicHttps({ ...common, ...(request.body === undefined ? {} : { body: request.body }) });
    return { status: answer.status, location: typeof answer.headers.location === "string" ? answer.headers.location : undefined };
  }
  const answer = await sendPublicHttpsResponse({ ...common, ...(request.body === undefined ? {} : { body: new TextEncoder().encode(request.body) }) });
  await answer.text();
  return { status: answer.status, location: answer.headers.get("location") ?? undefined };
}

/** Like `names`, but a.example answers a private address from its second question on: the same name, rebound for the next hop. */
function rebinding(): PublicLookup & { asked(name: string): number } {
  const lookup = names(), asked = new Map<string, number>();
  const rebound = ((hostname: string, callback: (error: Error | null, addresses: LookupAddress[]) => void) => {
    const n = (asked.get(hostname) ?? 0) + 1;
    asked.set(hostname, n);
    if (hostname === "a.example" && n > 1) callback(null, [{ address: "10.0.0.1", family: 4 }]);
    else lookup(hostname, callback);
  }) as PublicLookup & { asked(name: string): number };
  rebound.asked = name => asked.get(name) ?? 0;
  return rebound;
}

const unknownAs = (reason: PublicHttpsFailure) => (error: unknown) => error instanceof Refused && error.reason === reason && error.outcome === "unknown";
const plainAs = (reason: PublicHttpsFailure) => (error: unknown) => error instanceof Refused && error.reason === reason && error.outcome === undefined;

test("C-04 S-10 every redirect hop is resolved and checked again: a hop to an address that is not public, resolved or written, is refused before it connects, on either door", async t => {
  const { seen, testServer } = await redirectingSite(t);
  for (const door of DOORS) {
    for (const to of ["https://private.example/x", "https://10.0.0.1/x", "https://[::1]/x", "https://169.254.169.254/latest/meta-data", "https://[::ffff:127.0.0.1]/"]) {
      const lookup = names(), before = seen.length;
      await assert.rejects(through(door, { url: go(to), headers: { authorization: "Bearer secret" }, redirect: FOLLOW, lookup, testServer }), plainAs("private_address"), `${door} → ${to}`);
      assert.deepEqual(seen.slice(before).map(entry => entry.host), ["a.example"], `${door} → ${to}: only the first hop was sent`);
      if (to.includes("private.example")) assert.equal(lookup.asked("private.example"), 1, `${door}: the next hop's name was resolved again, not carried over`);
    }
    // The same name, answering a private address for the next hop: refused, not connected. After a GET that is a plain failure; after a
    // write the server took (POST, kept by a 307 within the origin), the outcome is unknown.
    for (const [method, refused] of [["GET", plainAs("private_address")], ["POST", unknownAs("private_address")]] as const) {
      const lookup = rebinding(), before = seen.length;
      await assert.rejects(through(door, { url: go("https://a.example/again", 307), method, ...(method === "POST" ? { body: "{}" } : {}), redirect: FOLLOW, lookup, testServer }),
        refused, `${door} ${method}: a.example rebound`);
      assert.equal(lookup.asked("a.example"), 2, `${door} ${method}: the same name was resolved again for the next hop`);
      assert.deepEqual(seen.slice(before).map(entry => [entry.method, entry.path]), [[method, "/go"]], `${door} ${method}: the next hop was never sent`);
    }
  }
});

test("C-04 S-10 A-54 any port is open, no address is: a name that resolves to an address that is not public is refused on every port, and so is a redirect to one on another port", async t => {
  const { port, connections } = await site(t);
  for (const sitePort of ["", ":8443", ":22", ":6379", ":11434"]) {
    for (const answer of NOT_PUBLIC) {
      await assert.rejects(sendPublicHttps({
        url: new URL(`https://self-hosted.example${sitePort}/v1`), method: "GET", headers: {}, signal: new AbortController().signal,
        lookup: resolver(answer), testServer: { port, ca: "" }, current: () => undefined, redirect: "manual", failure,
      }), refusedAs("private_address"), `${sitePort || ":443"} ${JSON.stringify(answer)}`);
    }
  }
  assert.equal(connections(), 0, "no refused request opened a connection");
  const { seen, testServer } = await redirectingSite(t);
  for (const door of DOORS) {
    for (const to of ["https://private.example:8443/x", "https://[::1]:6379/", "https://10.0.0.1:11434/api"]) {
      const before = seen.length;
      await assert.rejects(through(door, { url: go(to), redirect: FOLLOW, lookup: names(), testServer }), plainAs("private_address"), `${door} → ${to}`);
      assert.deepEqual(seen.slice(before).map(entry => entry.path), ["/go"], `${door} → ${to}: only the first hop was sent`);
    }
  }
});

test("C-04 S-10 A-54 sendPublicHttps asks for the encodings it decodes, whatever the caller wrote, and stops a compressed answer at 1 MiB decoded: an endless one is refused as too large, not by the time limit", async t => {
  const { seen, testServer } = await redirectingSite(t);
  const send = (path: string, headers: Record<string, string>) => sendPublicHttps({ url: new URL(`https://a.example${path}`), method: "GET", headers, signal: new AbortController().signal,
    lookup: names(), allowAddress: LOCAL_ONLY, testServer, current: () => undefined, redirect: "manual", failure });
  const answer = await send("/gzip", { "Accept-Encoding": "identity" });
  assert.equal(answer.body, "landed, compressed");
  assert.equal(answer.headers["content-encoding"], undefined, "the text that comes back is decoded, and says so");
  assert.equal(seen.at(-1)!.headers["accept-encoding"], "gzip, br", "the caller's accept-encoding is the door's");
  // The answer never ends: only a door that counts the decoded bytes and stops at the bound refuses it as too large; one that kept reading
  // would end at the time limit instead.
  await assert.rejects(send("/endless", {}), (error: unknown) => error instanceof Refused && error.reason === "too_large" && /Decoded response exceeds limit/u.test(error.message));
});

test("S-57 buffered HTTPS can finish after the former deadline", async t => {
  const { testServer } = await redirectingSite(t);
  const resolving = Promise.withResolvers<Parameters<PublicLookup>[1]>();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    const limit = new AbortController();
    setTimeout(() => limit.abort(), ms);
    return limit.signal;
  });
  const pending = sendPublicHttps({ url: new URL("https://a.example/"), method: "GET", headers: {}, signal: t.signal,
    lookup: (_host, callback) => resolving.resolve(callback), allowAddress: LOCAL_ONLY, testServer,
    current: () => undefined, redirect: "manual", failure });
  const answerDns = await resolving.promise;
  t.mock.timers.tick(16_000);
  answerDns(null, [...LOOPBACK]);
  assert.equal((await pending).body, "landed");
});

test("C-04 C-09 S-10 a name that never resolves ends at the time limit or with the caller's cancel, on either door, and nothing is connected", async t => {
  const { port, connections } = await site(t);
  const stuck: PublicLookup = () => undefined;
  const common = { url: new URL("https://stuck.example/"), method: "GET", headers: {}, lookup: stuck, testServer: { port, ca: "" }, current: () => undefined, redirect: "manual" as const, failure };
  await assert.rejects(sendPublicHttpsResponse({ ...common, signal: new AbortController().signal, timeoutMs: 100 }), plainAs("timeout"));
  for (const door of DOORS) {
    const cancel = new AbortController(), reason = new Error("the caller cancelled");
    const sent = door === "sendPublicHttps" ? sendPublicHttps({ ...common, signal: cancel.signal }) : sendPublicHttpsResponse({ ...common, signal: cancel.signal });
    queueMicrotask(() => cancel.abort(reason));
    await assert.rejects(sent, (error: unknown) => error === reason, door);
  }
  assert.equal(connections(), 0, "nothing was connected");
});

test("C-04 S-10 S-57 a write that reached the server and lost its answer fails with its outcome unknown: no answer by the time limit, or the connection dropped; a cancel keeps the caller's own reason", async t => {
  const { seen, testServer } = await redirectingSite(t);
  const write = (path: string, signal: AbortSignal) => ({ url: new URL(`https://a.example${path}`), method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    signal, lookup: names(), allowAddress: LOCAL_ONLY, testServer, current: () => undefined, redirect: "manual" as const, failure });
  const before = seen.length;
  await assert.rejects(sendPublicHttpsResponse({ ...write("/hang", new AbortController().signal), body: new TextEncoder().encode("{}"), timeoutMs: 300 }), unknownAs("timeout"), "no answer in time");
  await assert.rejects(sendPublicHttps(write("/reset", new AbortController().signal)), unknownAs("connect"), "sendPublicHttps: connection dropped");
  await assert.rejects(sendPublicHttpsResponse({ ...write("/reset", new AbortController().signal), body: new TextEncoder().encode("{}") }), unknownAs("connect"), "sendPublicHttpsResponse: connection dropped");
  // The caller cancels while the server holds the request: its own reason comes back, as for a cancel before it was sent (C-09).
  const cancel = new AbortController(), reason = new Error("the caller cancelled");
  const sent = sendPublicHttps(write("/hang", cancel.signal));
  while (seen.length === before + 3) await new Promise(resolve => setImmediate(resolve));
  cancel.abort(reason);
  await assert.rejects(sent, (error: unknown) => error === reason);
  assert.deepEqual(seen.slice(before).map(entry => [entry.method, entry.path]), [["POST", "/hang"], ["POST", "/reset"], ["POST", "/reset"], ["POST", "/hang"]], "each was sent once");
});

test("C-04 S-10 a redirect that is not https to https, or has credentials or nothing usable in its address, is not followed: its 3xx comes back as it is", async t => {
  const { seen, testServer } = await redirectingSite(t);
  for (const door of DOORS) {
    for (const to of ["http://b.example/", "ftp://b.example/", "https://user:pass@b.example/", "https://:pass@b.example/", "//[bad"]) {
      const lookup = names(), before = seen.length;
      assert.deepEqual(await through(door, { url: go(to), headers: { authorization: "Bearer secret" }, redirect: FOLLOW, lookup, testServer }), { status: 302, location: to }, `${door} → ${to}`);
      assert.equal(seen.length - before, 1, `${door} → ${to}: nothing was sent past the redirect`);
      assert.equal(lookup.asked("b.example"), 0, `${door} → ${to}: the next address was not even resolved`);
    }
  }
});

test("C-04 C-09 S-10 a call that loses its authority or is cancelled between hops sends no further hop", async t => {
  const { seen, testServer } = await redirectingSite(t);
  const revoked = new Error("authority taken back");
  // The first hop checks the call twice (after DNS, and when its connection asks for the address): a loss from the third check on is the next hop's.
  const losses: Array<{ name: string; beforeEffect?: () => () => Promise<void>; current?: () => () => void; abort?: boolean }> = [
    { name: "the next hop's recheck after DNS refuses", beforeEffect: () => { let checks = 0; return async () => { if (checks++ > 0) throw revoked; }; } },
    { name: "the call is no longer current before the next hop is built", current: () => { let checks = 0; return () => { if (checks++ >= 2) throw revoked; }; } },
    { name: "the call is no longer current when the next hop's connection resolves", current: () => { let checks = 0; return () => { if (checks++ >= 3) throw revoked; }; } },
    { name: "the caller cancels during the next hop's recheck", abort: true },
  ];
  for (const loss of losses) {
    for (const door of DOORS) {
      const controller = new AbortController(), before = seen.length;
      let rechecks = 0;
      const beforeEffect = loss.abort ? async () => { if (rechecks++ > 0) controller.abort(revoked); } : loss.beforeEffect?.();
      await assert.rejects(through(door, { url: go("https://b.example/next", 303), method: "POST", body: "{}", redirect: FOLLOW, lookup: names(), testServer, signal: controller.signal,
        ...(beforeEffect ? { beforeEffect } : {}), ...(loss.current ? { current: loss.current() } : {}) }), (error: unknown) => error === revoked, `${door}: ${loss.name}`);
      assert.deepEqual(seen.slice(before).map(entry => entry.host), ["a.example"], `${door}: ${loss.name}, and the next hop was never sent`);
    }
  }
});

test("C-04 S-10 credentials stay behind once a redirect leaves the origin (another host or another port), are never added back, and go along within it", async t => {
  const { seen, testServer } = await redirectingSite(t);
  const headers = { authorization: "Bearer secret", cookie: "session=1", "proxy-authorization": "Basic proxy", "X-Api-Key": "key-1", "x-trace": "kept" };
  const follow = { check: () => undefined, credentials: ["x-api-key"] };
  const carried = (entry: Seen) => ["authorization", "cookie", "proxy-authorization", "x-api-key"].filter(name => entry.headers[name] !== undefined);
  for (const door of DOORS) {
    const cases: Array<[string, string, string[]]> = [
      ["within the origin", go("https://a.example/landed"), ["authorization", "cookie", "proxy-authorization", "x-api-key"]],
      ["to another host", go("https://b.example/landed"), []],
      ["to another port of the same host", go("https://a.example:8443/landed"), []],
      ["away and back again", go(go("https://a.example/landed").replace("https://a.example", "https://b.example")), []],
    ];
    for (const [name, url, expected] of cases) {
      const before = seen.length;
      assert.equal((await through(door, { url, headers, redirect: follow, lookup: names(), testServer })).status, 200, `${door}: ${name}`);
      const hops = seen.slice(before);
      assert.deepEqual(carried(hops[0]!), ["authorization", "cookie", "proxy-authorization", "x-api-key"], `${door}: ${name}: the first hop carries them`);
      assert.deepEqual(carried(hops.at(-1)!), expected, `${door}: ${name}: the last hop`);
      assert.equal(hops.at(-1)!.headers["x-trace"], "kept", `${door}: ${name}: other headers go along`);
    }
  }
});

test("C-04 S-10 a redirect goes only where the caller's own rule lets it: anywhere else it is not followed, its 3xx comes back as it is and nothing reaches the next address", async t => {
  const { seen, testServer } = await redirectingSite(t);
  const redirect = { check: (next: URL) => { if (next.hostname === "b.example") throw new Error("not an approved domain"); }, credentials: [] };
  for (const door of DOORS) {
    for (const method of ["GET", "POST"] as const) {
      const lookup = names(), before = seen.length;
      // A POST the server took and answered with a 303: the plugin gets that 303 itself, so it knows the write was taken.
      assert.deepEqual(await through(door, { url: go("https://b.example/elsewhere", 303), method, ...(method === "POST" ? { body: "{}" } : {}),
        headers: { authorization: "Bearer secret" }, redirect, lookup, testServer }), { status: 303, location: "https://b.example/elsewhere" }, `${door} ${method}`);
      assert.deepEqual(seen.slice(before).map(entry => [entry.host, entry.method]), [["a.example", method]], `${door} ${method}: the request was sent once and nothing reached the next address`);
      assert.equal(lookup.asked("b.example"), 0, `${door} ${method}: the next address was not resolved`);
    }
  }
});

test("C-02 C-04 S-10 a body is never carried to another origin: a 307 or 308 that would is not followed, one within the origin keeps method and body, and a GET leaves body and body headers behind", async t => {
  const { seen, testServer } = await redirectingSite(t);
  const form = { "content-type": "application/x-www-form-urlencoded", "content-language": "en" };
  for (const door of DOORS) {
    for (const status of [307, 308]) {
      const before = seen.length;
      assert.deepEqual(await through(door, { url: go("https://b.example/token", status), method: "POST", headers: form, body: "client_secret=s3cret", redirect: FOLLOW, lookup: names(), testServer }),
        { status, location: "https://b.example/token" }, `${door} ${status}`);
      assert.equal(seen.length - before, 1, `${door} ${status}: the body reached no second address`);
      assert.equal((await through(door, { url: go("https://a.example/token", status), method: "POST", headers: form, body: "client_secret=s3cret", redirect: FOLLOW, lookup: names(), testServer })).status, 200);
      assert.deepEqual([seen.at(-1)!.method, seen.at(-1)!.body], ["POST", "client_secret=s3cret"], `${door} ${status}: within the origin`);
    }
    // A 302 or 303 to another origin turns the POST into a GET: no body, and none of the headers that described it, goes along.
    for (const status of [302, 303]) {
      const before = seen.length;
      assert.equal((await through(door, { url: go("https://b.example/landed", status), method: "POST", headers: { ...form, "x-trace": "kept" }, body: "client_secret=s3cret",
        redirect: FOLLOW, lookup: names(), testServer })).status, 200, `${door} ${status}`);
      const [sent, landed] = seen.slice(before);
      assert.deepEqual([sent!.method, sent!.body], ["POST", "client_secret=s3cret"]);
      assert.deepEqual([landed!.host, landed!.method, landed!.body, landed!.headers["content-type"], landed!.headers["content-length"], landed!.headers["content-language"], landed!.headers["x-trace"]],
        ["b.example", "GET", "", undefined, undefined, undefined, "kept"], `${door} ${status}: the GET carries no body`);
    }
  }
});

test("C-04 S-10 `manual`: a redirect comes back as it is and nothing more is sent, on either door", async t => {
  const { seen, testServer } = await redirectingSite(t);
  for (const door of DOORS) {
    const lookup = names(), before = seen.length;
    assert.deepEqual(await through(door, { url: go("https://b.example/next"), redirect: "manual", lookup, testServer }), { status: 302, location: "https://b.example/next" });
    assert.equal(seen.length - before, 1, door);
    assert.equal(lookup.asked("b.example"), 0, door);
  }
});

test("C-04 S-10 an OAuth token request is never redirected: a 307 from the token endpoint comes back as it is, and the client secret reaches no second address", async t => {
  const { seen, testServer } = await redirectingSite(t);
  const lookup = names();
  const fetchToken = publicOAuthFetch({ current: () => undefined }, { lookup, allowAddress: LOCAL_ONLY, testServer });
  const answer = await fetchToken(go("https://b.example/token", 307), { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=authorization_code&client_secret=s3cret" });
  assert.equal(answer.status, 307);
  assert.deepEqual(seen.map(entry => [entry.host, entry.path]), [["a.example", "/go"]], "the token endpoint alone got the request");
  assert.equal(lookup.asked("b.example"), 0);
});

test("C-04 S-10 a redirect loop ends in a failure after the first request and twenty redirects; after a write its outcome is unknown", async t => {
  const { seen, testServer } = await redirectingSite(t);
  for (const door of DOORS) {
    for (const [method, refused] of [["GET", plainAs("redirect")], ["POST", unknownAs("redirect")]] as const) {
      const before = seen.length;
      await assert.rejects(through(door, { url: "https://a.example/loop", method, redirect: FOLLOW, lookup: names(), testServer }), refused, `${door} ${method}`);
      assert.equal(seen.length - before, 21, `${door} ${method}: the first request and twenty redirects reached the site`);
    }
  }
});
