import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import { connect, createServer as createTcpServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { startForwarderRelay } from "../apps/local-host/dist/extension-host/network-forwarder.js";
import {
  createNetworkForwarderCore, FORWARDER_REFUSAL_HEADER, type ForwarderAddress, type ForwarderPorts, type NetworkForwarderCore,
} from "../apps/local-host/dist/extension-host/network-forwarder.js";
import { forwarderProxyUrl, startNetworkForwarder } from "../apps/local-host/dist/extension-host/network-forwarder.js";
import { selectSystemProxy, SYSTEM_PROXY_ENV_NAMES } from "@molis-ai/molis-work-host-base/pinned-http";
import { completeServiceEnvironment } from "@molis-ai/molis-work-service-runtime-host";

const run = promisify(execFile);

// Public addresses the tests' resolver answers with. The forwarder connects to them through `dial`, which sends every connection to a
// server on this machine and writes down the address the forwarder chose: a protected address in that list is a connection it let through.
const PUBLIC_V4 = "93.184.216.34";
const PUBLIC_V6 = "2606:4700:4700::1111";

let site: Server;
let echo: ReturnType<typeof createTcpServer>;
const seen: { path: string; headers: IncomingHttpHeaders; body: string }[] = [];
const hanging: (() => void)[] = [];

// Ports a test asks the forwarder for, standing for what the site on this machine does: echo bytes back, or answer an HTTP request with
// a status line Node will not write again. Any other port reaches the HTTP site, which answers `/hang` never.
const ECHO = 7, BAD_STATUS = 8, BAD_REASON = 9;

before(async () => {
  site = createServer((incoming, response) => {
    let body = "";
    incoming.setEncoding("utf8").on("data", chunk => { body += chunk; }).on("end", () => {
      seen.push({ path: incoming.url ?? "", headers: incoming.headers, body });
      if (incoming.url === "/hang") hanging.push(() => response.destroy());
      else response.end(`site:${incoming.url}`);
    });
  });
  echo = createTcpServer(socket => socket.pipe(socket));
  site.listen(0, "127.0.0.1");
  echo.listen(0, "127.0.0.1");
  await Promise.all([once(site, "listening"), once(echo, "listening")]);
});
after(async () => {
  for (const end of hanging) end();
  site.close();
  echo.close();
});

/** A server that answers every HTTP request with `statusLine` and nothing else. */
async function answering(t: TestContext, statusLine: string): Promise<number> {
  const server = createTcpServer(socket => {
    socket.once("data", () => socket.end(`${statusLine}\r\ncontent-length: 0\r\n\r\n`));
    socket.on("error", () => socket.destroy());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return (server.address() as AddressInfo).port;
}

interface Harness {
  readonly core: NetworkForwarderCore;
  readonly port: number;
  readonly dials: string[];
  readonly lookups: string[];
}

/** A forwarder whose resolver answers from `names` (and `records` for the fake-IP check), and whose connects land on this machine. */
async function harness(
  t: TestContext,
  names: Record<string, readonly string[] | (() => Promise<readonly string[]>)>,
  records: Record<string, readonly string[]> = {},
  servers: Partial<Record<number, number>> = {},
): Promise<Harness> {
  const dials: string[] = [], lookups: string[] = [];
  const ports: ForwarderPorts = {
    lookup: async hostname => {
      lookups.push(hostname);
      const answer = names[hostname];
      const addresses = typeof answer === "function" ? await answer() : answer;
      if (!addresses) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
      return addresses.map(address => ({ address, family: address.includes(":") ? 6 : 4 }));
    },
    records: async hostname => records[hostname] ?? [],
    dial: (target: ForwarderAddress, port: number): Socket => {
      dials.push(target.address);
      const local = servers[port] ?? (port === ECHO ? (echo.address() as AddressInfo).port : (site.address() as AddressInfo).port);
      return connect(local, "127.0.0.1");
    },
  };
  const core = createNetworkForwarderCore(ports);
  core.server.listen(0, "127.0.0.1");
  await once(core.server, "listening");
  t.after(() => core.close());
  return { core, port: (core.server.address() as AddressInfo).port, dials, lookups };
}

const basic = (token: string) => `Basic ${Buffer.from(`plugin:${token}`).toString("base64")}`;

interface Answer { readonly status: number; readonly refusal: string | undefined; readonly socket: Socket }

/** A CONNECT through the forwarder, with the credential when given. */
function tunnel(address: number | string, target: string, token?: string): Promise<Answer> {
  const endpoint = typeof address === "number" ? { host: "127.0.0.1", port: address } : { socketPath: address };
  return new Promise((resolve, reject) => {
    const outgoing = request({ ...endpoint, method: "CONNECT", path: target, headers: token === undefined ? {} : { "proxy-authorization": basic(token) } });
    outgoing.once("connect", (answer, socket) => resolve({ status: answer.statusCode ?? 0, refusal: answer.headers[FORWARDER_REFUSAL_HEADER] as string | undefined, socket }));
    outgoing.once("error", reject);
    outgoing.end();
  });
}

/** A plain proxy request (`GET http://...`) through the forwarder. */
function proxied(port: number, url: string, token?: string): Promise<{ status: number; refusal: string | undefined; body: string }> {
  return new Promise((resolve, reject) => {
    const outgoing = request({ host: "127.0.0.1", port, method: "GET", path: url, headers: { host: new URL(url.startsWith("http") ? url : "http://x").host, ...(token === undefined ? {} : { "proxy-authorization": basic(token) }) } }, answer => {
      let body = "";
      answer.setEncoding("utf8").on("data", chunk => { body += chunk; }).on("end", () => resolve({
        status: answer.statusCode ?? 0, refusal: answer.headers[FORWARDER_REFUSAL_HEADER] as string | undefined, body,
      }));
    });
    outgoing.once("error", reject);
    outgoing.end();
  });
}

const closed = (socket: Socket) => socket.destroyed ? Promise.resolve() : once(socket, "close").then(() => undefined);

test("S-plugin-network-forwarder a request without a live credential is refused and connects nowhere", async t => {
  const { core, port, dials } = await harness(t, { "public.example": [PUBLIC_V4] });
  const token = core.issue();
  for (const answer of [await tunnel(port, "public.example:443"), await tunnel(port, "public.example:443", "not-issued")]) {
    assert.equal(answer.status, 407);
    assert.equal(answer.refusal, "credential");
    answer.socket.destroy();
  }
  const plain = await proxied(port, "http://public.example/", `${token}x`);
  assert.deepEqual([plain.status, plain.refusal], [407, "credential"]);
  assert.deepEqual(dials, []);
});

test("S-plugin-network-forwarder an address written as the target is held to the shared table: metadata, private, loopback and mapped IPv6 are refused", async t => {
  const { core, port, dials, lookups } = await harness(t, {});
  const token = core.issue();
  const targets = [
    "169.254.169.254", "[fd00:ec2::254]", "127.0.0.1", "[::1]", "10.0.0.1", "172.16.5.4", "192.168.1.1", "100.64.0.1", "0.0.0.0",
    // IPv4 behind IPv6 spellings, and numeric shorthands the URL parser turns into 127.0.0.1.
    "[::ffff:127.0.0.1]", "[::ffff:a9fe:a9fe]", "[64:ff9b::a9fe:a9fe]", "0x7f.1", "2130706433", "0177.0.0.1",
    // A trailing dot and percent-encoding are spellings the URL parser undoes before the address is judged.
    "169.254.169.254.", "%31%32%37.0.0.1",
    // The fake-IP block is reachable only by a name; written as an address it is refused.
    "198.18.0.1",
  ];
  for (const target of targets) {
    const answer = await tunnel(port, `${target}:80`, token);
    assert.deepEqual([answer.status, answer.refusal], [403, "private_address"], target);
    answer.socket.destroy();
    const plain = await proxied(port, `http://${target}/`, token);
    assert.deepEqual([plain.status, plain.refusal], [403, "private_address"], target);
  }
  assert.deepEqual(dials, []);
  assert.deepEqual(lookups, []);
});

test("S-plugin-network-forwarder names of this machine and of private networks are refused before they are looked up", async t => {
  const { core, port, dials, lookups } = await harness(t, { "metadata.google.internal": [PUBLIC_V4], "localhost": [PUBLIC_V4] });
  const token = core.issue();
  for (const name of ["metadata.google.internal", "METADATA.Google.Internal.", "localhost", "api.localhost", "printer.local", "router.lan", "host.corp"]) {
    const answer = await tunnel(port, `${name}:80`, token);
    assert.deepEqual([answer.status, answer.refusal], [403, "private_address"], name);
    answer.socket.destroy();
  }
  assert.deepEqual(lookups, []);
  assert.deepEqual(dials, []);
});

test("S-plugin-network-forwarder a name with any protected answer is refused, whichever spelling the answer takes", async t => {
  const { core, port, dials } = await harness(t, {
    "metadata.example": ["169.254.169.254"],
    "mixed.example": [PUBLIC_V4, "10.0.0.5"],
    "mapped.example": ["::ffff:10.0.0.1"],
    "ula.example": ["fd00:ec2::254"],
    "loop.example": [PUBLIC_V6, "::1"],
  });
  const token = core.issue();
  for (const name of ["metadata.example", "mixed.example", "mapped.example", "ula.example", "loop.example"]) {
    const answer = await tunnel(port, `${name}:443`, token);
    assert.deepEqual([answer.status, answer.refusal], [403, "private_address"], name);
    answer.socket.destroy();
  }
  assert.deepEqual(dials, []);
});

test("S-plugin-network-forwarder DNS rebinding: the connection goes to the address that was checked, and the name is not looked up again", async t => {
  let asked = 0;
  const { core, port, dials, lookups } = await harness(t, { "rebind.example": async () => (asked++ === 0 ? [PUBLIC_V4] : ["169.254.169.254"]) });
  const token = core.issue();
  const first = await tunnel(port, `rebind.example:${ECHO}`, token);
  assert.equal(first.status, 200);
  first.socket.write("ping");
  const [data] = await once(first.socket, "data") as [Buffer];
  assert.equal(data.toString(), "ping");
  first.socket.destroy();
  assert.deepEqual(dials, [PUBLIC_V4]);
  assert.deepEqual(lookups, ["rebind.example"]);
  // The next request asks again and gets the protected answer: refused, and nothing more is connected.
  const second = await tunnel(port, `rebind.example:${ECHO}`, token);
  assert.deepEqual([second.status, second.refusal], [403, "private_address"]);
  second.socket.destroy();
  assert.deepEqual(dials, [PUBLIC_V4]);
});

test("S-plugin-network-forwarder a fake-IP proxy's placeholder is passed only when the name's real records are all public, and the connection goes to those records", async t => {
  const { core, port, dials } = await harness(t, 
    { "proxied.example": ["198.18.0.7"], "inside.example": ["198.18.0.8"], "unknown.example": ["198.18.0.9"] },
    { "proxied.example": [PUBLIC_V4], "inside.example": [PUBLIC_V4, "10.1.2.3"] },
  );
  const token = core.issue();
  const passed = await tunnel(port, `proxied.example:${ECHO}`, token);
  assert.equal(passed.status, 200);
  passed.socket.destroy();
  // To the real record that was checked, never to the placeholder the plugin's name was answered with.
  assert.deepEqual(dials, [PUBLIC_V4]);
  for (const name of ["inside.example", "unknown.example"]) {
    const answer = await tunnel(port, `${name}:${ECHO}`, token);
    assert.deepEqual([answer.status, answer.refusal], [403, "private_address"], name);
    answer.socket.destroy();
  }
  assert.deepEqual(dials, [PUBLIC_V4]);
});

test("S-plugin-network-forwarder a public site is reached by CONNECT and by a plain proxy request, without the forwarder's credential", async t => {
  const { core, port, dials } = await harness(t, { "public.example": [PUBLIC_V4], "v6.example": [PUBLIC_V6] });
  const token = core.issue();
  const plain = await proxied(port, "http://public.example/feed?x=1", token);
  assert.deepEqual([plain.status, plain.body], [200, "site:/feed?x=1"]);
  const forwarded = seen.at(-1)!;
  assert.equal(forwarded.headers["proxy-authorization"], undefined);
  assert.equal(forwarded.headers.host, "public.example");
  const answer = await tunnel(port, `v6.example:${ECHO}`, token);
  assert.equal(answer.status, 200);
  answer.socket.write("over v6");
  const [data] = await once(answer.socket, "data") as [Buffer];
  assert.equal(data.toString(), "over v6");
  answer.socket.destroy();
  assert.deepEqual(dials, [PUBLIC_V4, PUBLIC_V6]);
});

test("S-plugin-network-forwarder only CONNECT and plain http proxy requests are forwarded", async t => {
  const { core, port, dials } = await harness(t, { "public.example": [PUBLIC_V4] });
  const token = core.issue();
  for (const path of ["/", "https://public.example/", "ftp://public.example/", "http://user:pass@public.example/"]) {
    const answer = await proxied(port, path, token);
    assert.deepEqual([answer.status, answer.refusal], [400, "request"], path);
  }
  for (const target of ["public.example", "public.example:0", "public.example:70000", "user@public.example:443", "public.example:443/x", "bad_name!:443"]) {
    const answer = await tunnel(port, target, token);
    assert.deepEqual([answer.status, answer.refusal], [400, "request"], target);
    answer.socket.destroy();
  }
  assert.deepEqual(dials, []);
});

test("S-plugin-network-forwarder revoking a credential ends its open connections and refuses its next request, other credentials untouched", async t => {
  const { core, port } = await harness(t, { "public.example": [PUBLIC_V4] });
  const revoked = core.issue(), kept = core.issue();
  const open = await tunnel(port, `public.example:${ECHO}`, revoked);
  const neighbour = await tunnel(port, `public.example:${ECHO}`, kept);
  assert.deepEqual([open.status, neighbour.status], [200, 200]);
  core.revoke(revoked);
  await closed(open.socket);
  const next = await tunnel(port, `public.example:${ECHO}`, revoked);
  assert.deepEqual([next.status, next.refusal], [407, "credential"]);
  next.socket.destroy();
  neighbour.socket.write("still here");
  const [data] = await once(neighbour.socket, "data") as [Buffer];
  assert.equal(data.toString(), "still here");
  neighbour.socket.destroy();
});

test("S-plugin-network-forwarder a request still being checked when its credential is revoked connects nowhere", async t => {
  let answer!: (addresses: readonly string[]) => void;
  const pending = new Promise<readonly string[]>(resolve => { answer = resolve; });
  const { core, port, dials, lookups } = await harness(t, { "slow.example": () => pending });
  const token = core.issue();
  const asked = tunnel(port, `slow.example:${ECHO}`, token);
  while (!lookups.length) await new Promise(resolve => setImmediate(resolve));
  core.revoke(token);
  answer([PUBLIC_V4]);
  // The client's connection ends with the grant (or is refused if it outlives it); either way nothing was connected.
  const result = await asked.catch(() => undefined);
  if (result && !result.socket.destroyed) assert.notEqual(result.status, 200);
  result?.socket.destroy();
  assert.deepEqual(dials, []);
});

test("S-plugin-network-forwarder Node's own HTTP clients reach a public site through it with a proxy URL in their environment", async t => {
  const { core, port, dials } = await harness(t, { "public.example": [PUBLIC_V4] });
  const proxy = forwarderProxyUrl(core.issue(), port);
  const program = `
    const http = require("node:http");
    const viaFetch = await (await fetch("http://public.example/by-fetch")).text();
    const viaGet = await new Promise((done, fail) => http.get("http://public.example/by-get", r => { let b = ""; r.on("data", c => b += c).on("end", () => done(b)); }).on("error", fail));
    console.log(JSON.stringify([viaFetch, viaGet]));`;
  const { stdout } = await run(process.execPath, ["--use-env-proxy", "--input-type=commonjs", "-e", `(async () => {${program}})()`], {
    env: { HTTP_PROXY: proxy, HTTPS_PROXY: proxy }, timeout: 20_000,
  });
  assert.deepEqual(JSON.parse(stdout), ["site:/by-fetch", "site:/by-get"]);
  assert.deepEqual(dials, [PUBLIC_V4, PUBLIC_V4]);
});

test("S-plugin-network-forwarder revoking a credential ends a plain proxy request in flight", async t => {
  const { core, port } = await harness(t, { "public.example": [PUBLIC_V4] });
  const token = core.issue();
  const asked = proxied(port, "http://public.example/hang", token).then(() => "answered", () => "ended");
  while (!seen.some(request => request.path === "/hang")) await new Promise(resolve => setImmediate(resolve));
  core.revoke(token);
  assert.equal(await asked, "ended");
});

test("S-plugin-network-forwarder a request its plugin left while it was being checked connects nowhere", async t => {
  let answer!: (addresses: readonly string[]) => void;
  const pending = new Promise<readonly string[]>(resolve => { answer = resolve; });
  const { core, port, dials, lookups } = await harness(t, { "slow.example": () => pending });
  const token = core.issue();
  const arrived = once(core.server, "connection") as Promise<[Socket]>;
  const outgoing = request({ host: "127.0.0.1", port, method: "CONNECT", path: `slow.example:${ECHO}`, headers: { "proxy-authorization": basic(token) } });
  outgoing.on("error", () => {});
  outgoing.end();
  const [forwarderSide] = await arrived;
  while (!lookups.length) await new Promise(resolve => setImmediate(resolve));
  outgoing.destroy();
  // The forwarder has seen the plugin leave before the name is answered.
  if (!forwarderSide.destroyed) await once(forwarderSide, "close");
  answer([PUBLIC_V4]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(dials, []);
});

test("S-plugin-network-forwarder a site's malformed answer ends only that request, and the forwarder serves the next", async t => {
  const badStatus = await answering(t, "HTTP/1.1 099 x");
  const badReason = await answering(t, "HTTP/1.1 200 o\x01k");
  const { core, port } = await harness(t, { "public.example": [PUBLIC_V4] }, {}, { [BAD_STATUS]: badStatus, [BAD_REASON]: badReason });
  const token = core.issue();
  for (const site of [`http://public.example:${BAD_STATUS}/`, `http://public.example:${BAD_REASON}/`]) {
    const answer = await proxied(port, site, token).catch(() => undefined);
    assert.notEqual(answer?.status, 200, site);
  }
  const next = await proxied(port, "http://public.example/after", token);
  assert.deepEqual([next.status, next.body], [200, "site:/after"]);
});

test("S-plugin-network-forwarder a request's body reaches the site as sent, whatever its Connection header names", async t => {
  const { core, port } = await harness(t, { "public.example": [PUBLIC_V4] });
  const token = core.issue();
  const body = "a=1&GET /second HTTP/1.1";
  const status = await new Promise<number>((resolve, reject) => {
    const outgoing = request({ host: "127.0.0.1", port, method: "POST", path: "http://public.example/post", headers: {
      host: "public.example", "proxy-authorization": basic(token), "content-length": String(Buffer.byteLength(body)), connection: "content-length",
    } }, answer => { answer.resume(); resolve(answer.statusCode ?? 0); });
    outgoing.once("error", reject);
    outgoing.end(body);
  });
  assert.equal(status, 200);
  assert.deepEqual(seen.filter(request => request.path === "/post").map(request => request.body), [body]);
  assert.equal(seen.some(request => request.path === "/second"), false);
});

test("S-plugin-network-forwarder closing ends every connection at once, refused, idle or half-sent", async t => {
  const { core, port } = await harness(t, {});
  const refused = await tunnel(port, `public.example:${ECHO}`);
  assert.equal(refused.status, 407);
  const idle = connect(port, "127.0.0.1");
  const partial = connect(port, "127.0.0.1");
  // The forwarder ends them from its side: a reset is the expected way for them to go.
  for (const socket of [refused.socket, idle, partial]) socket.on("error", () => {});
  await Promise.all([once(idle, "connect"), once(partial, "connect")]);
  partial.write("GET http://public.example/ HTTP/1.1\r\nHost: public.example\r\n");
  const ended = [refused.socket, idle, partial].map(socket => new Promise<void>(done => { if (socket.destroyed) done(); else socket.once("close", () => done()); }));
  await core.close();
  await Promise.all(ended);
});

test("S-plugin-network-forwarder the Host's forwarder process refuses protected targets on the system resolver and a revoked credential's next request", async () => {
  const forwarder = await startNetworkForwarder();
  try {
    const token = await forwarder.issue();
    for (const target of ["169.254.169.254:80", "[fd00:ec2::254]:80", "metadata.google.internal:80", "localhost:4173", "[::ffff:127.0.0.1]:4173"]) {
      const answer = await tunnel(forwarder.port, target, token);
      assert.deepEqual([answer.status, answer.refusal], [403, "private_address"], target);
      answer.socket.destroy();
    }
    await forwarder.revoke(token);
    const after = await tunnel(forwarder.port, "169.254.169.254:80", token);
    assert.deepEqual([after.status, after.refusal], [407, "credential"]);
    after.socket.destroy();
    const url = new URL(forwarderProxyUrl(token, forwarder.port));
    assert.deepEqual([url.hostname, url.port, url.password], ["127.0.0.1", String(forwarder.port), token]);
  } finally {
    await forwarder.close();
  }
  // Closed, the forwarder's process is gone and its port takes no connection.
  const refused = await new Promise<string>(resolve => {
    const socket = connect(forwarder.port, "127.0.0.1");
    socket.once("connect", () => { socket.destroy(); resolve("connected"); });
    socket.once("error", error => resolve((error as NodeJS.ErrnoException).code ?? "error"));
  });
  assert.equal(refused, "ECONNREFUSED");
  await forwarder.revoke("anything");
});

test("S-plugin-network-forwarder the private Unix socket shares the credential and target checks and is removed on close", { timeout: 10_000 }, async t => {
  const forwarder = await startNetworkForwarder({ unixSocket: true });
  t.after(() => forwarder.close());
  assert.ok(forwarder.socketPath);
  const socketPath = forwarder.socketPath;
  const directory = dirname(socketPath);
  assert.equal((await stat(directory)).mode & 0o777, 0o700);
  const socket = await stat(socketPath);
  assert.equal(socket.isSocket(), true);
  assert.equal(socket.mode & 0o777, 0o600);

  const target = "169.254.169.254:80";
  const missing = await tunnel(socketPath, target);
  missing.socket.destroy();
  assert.deepEqual([missing.status, missing.refusal], [407, "credential"]);
  const token = await forwarder.issue();
  // The same credential is recognized on both listeners. C-04 rejects the target after authentication.
  for (const listener of [socketPath, forwarder.port]) {
    const protectedTarget = await tunnel(listener, target, token);
    protectedTarget.socket.destroy();
    assert.deepEqual([protectedTarget.status, protectedTarget.refusal], [403, "private_address"]);
  }
  await forwarder.revoke(token);
  const revoked = await tunnel(socketPath, target, token);
  revoked.socket.destroy();
  assert.deepEqual([revoked.status, revoked.refusal], [407, "credential"]);

  await forwarder.close();
  await assert.rejects(stat(directory), { code: "ENOENT" });
});

test("S-plugin-network-forwarder the relay copies bytes both ways and closes the peer when either side closes", { timeout: 10_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "mw-relay-"));
  const socketPath = join(directory, "relay.sock");
  const sockets: Socket[] = [];
  const server = createTcpServer(socket => { sockets.push(socket); });
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(done => server.close(() => done()));
    await rm(directory, { recursive: true, force: true });
  });
  server.listen(socketPath);
  await once(server, "listening", { signal: t.signal });
  const relay = await startForwarderRelay(socketPath);
  t.after(() => relay.close());

  for (const unixCloses of [false, true]) {
    const incoming = once(server, "connection", { signal: t.signal });
    const client = connect(relay.port, "127.0.0.1");
    sockets.push(client);
    const [connection] = await Promise.all([incoming, once(client, "connect", { signal: t.signal })]);
    const peer = connection[0] as Socket;
    const outbound = Buffer.from([0xff]), inbound = Buffer.from([0x00]);
    const atPeer = once(peer, "data", { signal: t.signal });
    client.write(outbound);
    assert.deepEqual(await atPeer, [outbound]);
    const atClient = once(client, "data", { signal: t.signal });
    peer.write(inbound);
    assert.deepEqual(await atClient, [inbound]);
    const [first, second] = unixCloses ? [peer, client] : [client, peer];
    const peerClosed = once(second, "close", { signal: t.signal });
    first.destroy();
    await peerClosed;
  }
});

/** Starts a local HTTP/CONNECT upstream proxy that records every request and serves echo/site answers. */
async function upstreamProxy(t: TestContext) {
  const connects: { authority: string; headers: IncomingHttpHeaders }[] = [];
  const requests: { url: string; headers: IncomingHttpHeaders }[] = [];
  const open = new Set<Socket>();
  const server = createServer((incoming, response) => {
    requests.push({ url: incoming.url ?? "", headers: incoming.headers });
    response.setHeader("proxy-authenticate", 'Basic realm="upstream"');
    response.end(`via-proxy:${incoming.url}:${incoming.headers.host}`);
  });
  server.on("connect", (incoming, client) => {
    connects.push({ authority: incoming.url ?? "", headers: incoming.headers });
    const socket = client as Socket;
    open.add(socket);
    socket.once("close", () => open.delete(socket));
    const upstream = connect((echo.address() as AddressInfo).port, "127.0.0.1");
    open.add(upstream);
    upstream.once("close", () => open.delete(upstream));
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
    upstream.once("connect", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    for (const socket of open) socket.destroy();
    await new Promise<void>(done => server.close(() => done()));
  });
  return { port: (server.address() as AddressInfo).port, connects, requests };
}

test("S-plugin-network-forwarder M20 routes checked public targets via system proxy with pinned IP, strips plugin credentials, honours NO_PROXY, and keeps C-04/C-09 intact", async t => {
  const proxy = await upstreamProxy(t);
  const proxyEnv: NodeJS.ProcessEnv = {
    HTTP_PROXY: `http://corp:s3cr3t@127.0.0.1:${proxy.port}`,
    HTTPS_PROXY: `http://corp:s3cr3t@127.0.0.1:${proxy.port}`,
    NO_PROXY: "direct.example,1.1.1.1",
  };
  const dials: string[] = [];
  const names: Record<string, readonly string[]> = {
    "public.example": [PUBLIC_V4],
    "v6.example": [PUBLIC_V6],
    "direct.example": [PUBLIC_V4],
    "ip-exempt.example": ["1.1.1.1"],
    "private.example": ["10.0.0.5"],
    "fake-private.example": ["198.18.0.12"],
  };
  const core = createNetworkForwarderCore({
    lookup: async hostname => {
      const list = names[hostname];
      if (!list) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
      return list.map(address => ({ address, family: address.includes(":") ? 6 : 4 }));
    },
    records: async hostname => hostname === "fake-private.example" ? [PUBLIC_V4, "10.1.2.3"] : [],
    dial: (target, port) => {
      dials.push(target.address);
      const local = port === ECHO ? (echo.address() as AddressInfo).port : (site.address() as AddressInfo).port;
      return connect(local, "127.0.0.1");
    },
    proxy: (url, target) => selectSystemProxy(url, target.address, proxyEnv),
    dialProxy: selected => connect(Number(selected.port), selected.hostname),
  });
  core.server.listen(0, "127.0.0.1");
  await once(core.server, "listening");
  t.after(() => core.close());
  const port = (core.server.address() as AddressInfo).port;
  const token = core.issue();

  // Plain HTTP goes via upstream HTTP proxy with the checked IP in the request target and original Host header.
  const plain = await proxied(port, "http://public.example/feed?x=1", token);
  assert.deepEqual([plain.status, plain.body], [200, `via-proxy:http://${PUBLIC_V4}/feed?x=1:public.example`]);
  assert.equal(proxy.requests.length, 1);
  assert.equal(proxy.requests[0]!.headers["proxy-authorization"], `Basic ${Buffer.from("corp:s3cr3t").toString("base64")}`,
    "upstream proxy receives its own credentials, never the plugin's token");
  assert.notEqual(proxy.requests[0]!.headers["proxy-authorization"], basic(token));
  assert.deepEqual(dials, []);

  // CONNECT goes via upstream HTTP proxy with pinned IPv4 and IPv6 authorities (no DNS rebinding at proxy).
  const v4 = await tunnel(port, `public.example:${ECHO}`, token);
  assert.equal(v4.status, 200);
  v4.socket.write("proxied-v4");
  assert.equal(((await once(v4.socket, "data")) as [Buffer])[0].toString(), "proxied-v4");
  assert.equal(proxy.connects[0]!.authority, `${PUBLIC_V4}:${ECHO}`);
  assert.equal(proxy.connects[0]!.headers["proxy-authorization"], `Basic ${Buffer.from("corp:s3cr3t").toString("base64")}`);

  const v6 = await tunnel(port, `v6.example:${ECHO}`, token);
  assert.equal(v6.status, 200);
  v6.socket.destroy();
  assert.equal(proxy.connects[1]!.authority, `[${PUBLIC_V6}]:${ECHO}`);

  // C-09: revoking the credential closes the active tunneled connection through the upstream proxy.
  core.revoke(token);
  await closed(v4.socket);

  // NO_PROXY bypasses the upstream proxy by either hostname or checked IP.
  const fresh = core.issue();
  const byHost = await proxied(port, "http://direct.example/ok", fresh);
  assert.deepEqual([byHost.status, byHost.body], [200, "site:/ok"]);
  const byIp = await tunnel(port, `ip-exempt.example:${ECHO}`, fresh);
  assert.equal(byIp.status, 200);
  byIp.socket.destroy();
  assert.deepEqual(dials, [PUBLIC_V4, "1.1.1.1"]);
  assert.equal(proxy.requests.length, 1);
  assert.equal(proxy.connects.length, 2);

  // C-04: protected addresses and names are still refused before ever contacting the upstream proxy.
  for (const blocked of ["169.254.169.254:80", "127.0.0.1:80", "[::ffff:127.0.0.1]:80", "localhost:80", "metadata.google.internal:80", "private.example:443", "fake-private.example:443"]) {
    const answer = await tunnel(port, blocked, fresh);
    assert.deepEqual([answer.status, answer.refusal], [403, "private_address"], blocked);
    answer.socket.destroy();
  }
  assert.equal(proxy.connects.length, 2, "protected targets must never reach the upstream proxy");

  // SOCKS-only or invalid proxy settings fail closed rather than bypassing direct.
  proxyEnv.HTTPS_PROXY = "socks5h://127.0.0.1:1080";
  const socks = await tunnel(port, `public.example:${ECHO}`, fresh);
  assert.deepEqual([socks.status, socks.refusal], [502, "connect"]);
  socks.socket.destroy();
  assert.deepEqual(dials, [PUBLIC_V4, "1.1.1.1"], "SOCKS refusal must not fall back to direct");

  // Malformed percent-encoding in proxy credentials fails closed before dialing any socket.
  proxyEnv.HTTPS_PROXY = `http://user%ZZ:pass@127.0.0.1:${proxy.port}`;
  const badAuth = await tunnel(port, `public.example:${ECHO}`, fresh);
  assert.deepEqual([badAuth.status, badAuth.refusal], [502, "connect"]);
  badAuth.socket.destroy();
  assert.equal(proxy.connects.length, 2, "malformed proxy credentials must fail closed before dialing upstream proxy");
});

test("S-plugin-network-forwarder M20 spawned forwarder process honours system proxy env while preserving C-04", async t => {
  const proxy = await upstreamProxy(t);
  const saved = new Map<string, string | undefined>();
  for (const key of SYSTEM_PROXY_ENV_NAMES) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  process.env.HTTP_PROXY = `http://127.0.0.1:${proxy.port}`;
  process.env.HTTPS_PROXY = `http://127.0.0.1:${proxy.port}`;
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const forwarder = await startNetworkForwarder();
  t.after(() => forwarder.close());
  const token = await forwarder.issue();

  const plain = await proxied(forwarder.port, `http://${PUBLIC_V4}/status`, token);
  assert.deepEqual([plain.status, plain.body], [200, `via-proxy:http://${PUBLIC_V4}/status:${PUBLIC_V4}`]);
  const tunneled = await tunnel(forwarder.port, `${PUBLIC_V4}:${ECHO}`, token);
  assert.equal(tunneled.status, 200);
  tunneled.socket.write("real-process-proxy");
  assert.equal(((await once(tunneled.socket, "data")) as [Buffer])[0].toString(), "real-process-proxy");
  tunneled.socket.destroy();
  assert.equal(proxy.connects.length, 1);
  assert.equal(proxy.connects[0]!.authority, `${PUBLIC_V4}:${ECHO}`);

  // Protected targets remain refused in the spawned process even with HTTP_PROXY/HTTPS_PROXY set.
  for (const blocked of ["169.254.169.254:80", "localhost:80", "metadata.google.internal:80", "127.0.0.1:4173"]) {
    const answer = await tunnel(forwarder.port, blocked, token);
    assert.deepEqual([answer.status, answer.refusal], [403, "private_address"], blocked);
    answer.socket.destroy();
  }
  assert.equal(proxy.connects.length, 1, "spawned process must never forward protected targets to the upstream proxy");
});

test("S-plugin-network-forwarder P2-8 spawned forwarder receives late completeServiceEnvironment proxy updates via IPC while keeping C-04", async t => {
  const proxy = await upstreamProxy(t);
  const saved = new Map<string, string | undefined>();
  for (const key of [...SYSTEM_PROXY_ENV_NAMES, "PATH", "MOLIS_WORK_LOCAL_TOOLS_PATH"]) {
    saved.set(key, process.env[key]);
    if (key !== "PATH") delete process.env[key];
  }
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  // Start forwarder BEFORE the login shell supplies proxy settings.
  const forwarder = await startNetworkForwarder();
  t.after(() => forwarder.close());
  const token = await forwarder.issue();

  // Late login-shell completion updates process.env and notifies live forwarders over IPC.
  await completeServiceEnvironment(process.env, {
    login: async () => ({
      HTTP_PROXY: `http://127.0.0.1:${proxy.port}`,
      HTTPS_PROXY: `http://127.0.0.1:${proxy.port}`,
    }),
    systemProxy: async () => "",
    session: async () => "",
  });
  // Wait briefly for the async IPC env update to apply in the child process.
  let plain = await proxied(forwarder.port, `http://${PUBLIC_V4}/late`, token).catch(() => ({ status: 0, refusal: undefined, body: "" }));
  const deadline = Date.now() + 2_000;
  while (plain.status !== 200 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20));
    plain = await proxied(forwarder.port, `http://${PUBLIC_V4}/late`, token).catch(() => ({ status: 0, refusal: undefined, body: "" }));
  }
  assert.deepEqual([plain.status, plain.body], [200, `via-proxy:http://${PUBLIC_V4}/late:${PUBLIC_V4}`]);
  const tunneled = await tunnel(forwarder.port, `${PUBLIC_V4}:${ECHO}`, token);
  assert.equal(tunneled.status, 200);
  tunneled.socket.write("late-proxy");
  assert.equal(((await once(tunneled.socket, "data")) as [Buffer])[0].toString(), "late-proxy");
  tunneled.socket.destroy();
  assert.equal(proxy.connects.length, 1);
  // C-04 remains enforced after the late proxy update.
  const blocked = await tunnel(forwarder.port, "169.254.169.254:80", token);
  assert.deepEqual([blocked.status, blocked.refusal], [403, "private_address"]);
  blocked.socket.destroy();
  assert.equal(proxy.connects.length, 1);
});
