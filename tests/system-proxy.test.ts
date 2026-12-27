import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { createServer as createHttp } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before, type TestContext } from "node:test";
import { WebSocketServer } from "ws";
import { fetchModelList } from "@molis-ai/molis-work-service-agent-host/testing";
import { readSource, sendPublicHttps, sendPublicHttpsResponse, type PublicHttpsFailure } from "@molis-ai/molis-work-host-base";
import { followSystemProxy, selectSystemProxy } from "@molis-ai/molis-work-host-base/pinned-http";
import { teamRealtimeSocket } from "../apps/local-host/dist/team-realtime-socket.js";
import { computerProxy, listen, trustedSite } from "./fixtures/proxied-site.js";
import { isolateProxyEnvironment } from "./fixtures/source-network.js";

// Everything the Host opens goes out the way the person's computer does (J-1, F-1): a machine that reaches the internet only through a proxy
// can sign in, connect a service and list a model's names, not only chat. A real proxy and a real TLS site stand in for the network.

const ADDRESS = "93.184.216.34", HOST = "site.example", ANSWER = JSON.stringify({ data: [{ id: "one" }] });
const lookup = (_host: string, done: (error: Error | null, rows: { address: string; family: 4 }[]) => void) => done(null, [{ address: ADDRESS, family: 4 }]);
const failure = (reason: PublicHttpsFailure, detail: string) => Object.assign(new Error(detail), { reason });
const seen: string[] = [];
let site: Awaited<ReturnType<typeof trustedSite>>;

before(async () => {
  site = await trustedSite(HOST, (request, response) => { seen.push(`${request.headers.host}${request.url}`); response.end(ANSWER); });
  new WebSocketServer({ server: site.server }).on("connection", (socket, request) => { seen.push(`${request.headers.host} upgraded`); socket.send("ready"); });
});
after(() => site.close());
const proxied = (t: TestContext, answer?: Parameters<typeof computerProxy>[2]) => { seen.length = 0; return computerProxy(t, site, answer); };

const send = (over: Partial<Parameters<typeof sendPublicHttps>[0]> = {}) => sendPublicHttps({ url: new URL(`https://${HOST}/plugin`), method: "GET", headers: {}, signal: new AbortController().signal,
  redirect: "manual", lookup, current() {}, failure, ...over });

test("a connected service, a remote MCP server, a feed, a model's list and the team's live channel all go through the computer's proxy", async t => {
  const { through } = await proxied(t), signal = new AbortController().signal;
  assert.equal((await send()).body, ANSWER);
  const streamed = await sendPublicHttpsResponse({ url: new URL(`https://${HOST}/mcp`), method: "POST", headers: {}, body: Buffer.from("{}"), signal, redirect: "manual", lookup, current() {}, failure });
  assert.equal(await streamed.text(), ANSWER);
  assert.equal((await readSource(new URL(`https://${HOST}/rss`), "typed", undefined, { signal, current() {}, async beforeEffect() {} }, { lookup: async () => [ADDRESS] })).body, ANSWER);
  assert.equal((await fetchModelList({ url: new URL(`https://${HOST}/v1/models`), headers: {} }, signal, async () => [ADDRESS])).body, ANSWER);
  assert.deepEqual(through, Array(4).fill(`${ADDRESS}:443`), "the proxy is asked for the address that was checked");
  assert.deepEqual(seen, ["/plugin", "/mcp", "/rss", "/v1/models"].map(path => HOST + path), "the site is asked by its own name");
  const socket = await teamRealtimeSocket({ endpoint: `https://${HOST}`, teamId: "team", lease: { signal, assertCurrent() {}, accessToken: async () => "token" } }, { channel: "hints" }, signal);
  t.after(() => socket.terminate());
  assert.deepEqual([through.at(-1), seen.at(-1)], [`${HOST}:443`, `${HOST} upgraded`]);
});

test("requests made with fetch follow the same proxy, and this computer's own services never do", async t => {
  const { through, url } = await proxied(t), own = createHttp((_request, response) => { response.end("own"); });
  await listen(own);
  t.after(() => own.close());
  followSystemProxy({ HTTPS_PROXY: url, HTTP_PROXY: url });
  assert.equal(await (await fetch(`https://${HOST}/login`)).text(), ANSWER);
  assert.equal(await (await fetch(`http://127.0.0.1:${(own.address() as AddressInfo).port}/`)).text(), "own");
  assert.deepEqual(through, [`${HOST}:443`]);
  // The person's word that all go directly holds for these requests as for the rest.
  followSystemProxy({ HTTPS_PROXY: url, HTTP_PROXY: url, NO_PROXY: "corp.com, *" });
  await fetch(`https://${HOST}/login`, { signal: AbortSignal.timeout(2_000) }).catch(() => undefined);
  assert.equal(through.length, 1);
  followSystemProxy({ HTTPS_PROXY: url });
  followSystemProxy({ ALL_PROXY: "socks5://127.0.0.1:1" });
  await fetch(`https://${HOST}/login`, { signal: AbortSignal.timeout(2_000) }).catch(() => undefined);
  assert.equal(through.length, 1, "a setting that comes later takes the place of the one before, though it names no proxy these requests can use");
});

test("a call withdrawn while the proxy is still opening the way sends nothing (C-09)", async t => {
  let withdrawn = false;
  await proxied(t, (_tunnel, open) => { withdrawn = true; open(); });
  await assert.rejects(send({ method: "POST", body: "secret", current() { if (withdrawn) throw new Error("withdrawn"); } }), /^Error: withdrawn$/u);
  assert.deepEqual(seen, []);
  withdrawn = false;
  await assert.rejects(readSource(new URL(`https://${HOST}/rss`), "typed", undefined, { signal: new AbortController().signal, current() { if (withdrawn) throw new Error("withdrawn"); }, async beforeEffect() {} }, { lookup: async () => [ADDRESS] }), /^Error: withdrawn$/u);
  assert.deepEqual(seen, []);
  const silent = await proxied(t, tunnel => { tunnel.resume().once("end", () => tunnel.destroy()); }), cancel = new AbortController();
  const waiting = send({ signal: cancel.signal });
  await until(() => silent.through.length > 0);
  cancel.abort(new Error("cancelled"));
  await assert.rejects(waiting, /cancelled/u);
  await until(() => silent.open() === 0);
});

/** Waits for what must come; a case that never does fails instead of holding the run. */
const until = async (come: () => boolean) => { const end = Date.now() + 5_000; while (!come()) { assert.ok(Date.now() < end, "it never came"); await new Promise(resolve => setTimeout(resolve, 5)); } };

test("a proxy that says no and keeps the connection, or breaks it, costs that one request: nothing stays open and nothing ends the service", async t => {
  const access = { endpoint: `https://${HOST}`, teamId: "team", lease: { signal: new AbortController().signal, assertCurrent() {}, accessToken: async () => "token" } };
  const refused: Record<string, () => Promise<void>> = {
    service: () => assert.rejects(send(), { reason: "connect" }),
    models: () => assert.rejects(fetchModelList({ url: new URL(`https://${HOST}/v1/models`), headers: {} }, new AbortController().signal, async () => [ADDRESS]), { code: "agent.model_list.unreachable" }),
    team: () => assert.rejects(teamRealtimeSocket(access, { channel: "hints" }, new AbortController().signal), /TEAM_REALTIME_UNAVAILABLE/u),
  };
  for (const [name, request] of Object.entries(refused)) for (const broken of [false, true]) {
    const proxy = await proxied(t, tunnel => { tunnel.write("HTTP/1.1 403 Forbidden\r\n\r\n"); if (broken) setTimeout(() => tunnel.resetAndDestroy(), 5); else tunnel.resume().once("end", () => tunnel.destroy()); });
    await request();
    assert.equal(proxy.through.length, 1, name);
    await until(() => proxy.open() === 0);
  }
  const silent = await proxied(t, tunnel => { tunnel.resume().once("end", () => tunnel.destroy()); }), leave = new AbortController();
  const waiting = teamRealtimeSocket(access, { channel: "hints" }, leave.signal).catch(() => undefined);
  await until(() => silent.through.length > 0);
  leave.abort();
  await waiting;
  await until(() => silent.open() === 0);
});

test("the proxy is asked for an IPv4 address where the site has one, and a site that shows another's certificate is refused", async t => {
  const { through } = await proxied(t);
  const both = (_host: string, done: (error: Error | null, rows: { address: string; family: 4 | 6 }[]) => void) => done(null, [{ address: "2606:2800:220:1::1", family: 6 }, { address: ADDRESS, family: 4 }]);
  assert.equal((await send({ lookup: both })).status, 200);
  assert.equal((await readSource(new URL(`https://${HOST}/rss`), "typed", undefined, { signal: new AbortController().signal, current() {}, async beforeEffect() {} }, { lookup: async () => ["2606:2800:220:1::1", ADDRESS] })).status, 200);
  assert.deepEqual(through, [`${ADDRESS}:443`, `${ADDRESS}:443`]);
  seen.length = 0;
  await assert.rejects(send({ url: new URL("https://another.example/plugin") }), { reason: "connect" });
  assert.deepEqual(seen, []);
});

test("a write that was sent and redirected to where only a SOCKS proxy leads is not known to have failed (S-57)", async t => {
  isolateProxyEnvironment(t);
  process.env.ALL_PROXY = "socks5://127.0.0.1:1";
  const first = await trustedSite("first.example", (_request, response) => { response.writeHead(303, { location: `https://${HOST}/next` }).end(); });
  t.after(() => first.close());
  const outcomes: unknown[] = [];
  await assert.rejects(send({ url: new URL(`https://first.example:${first.port}/write`), method: "POST", body: "x", redirect: { check() {}, credentials: [] }, allowAddress: () => true,
    lookup: (host, done) => done(null, [{ address: host === HOST ? ADDRESS : "127.0.0.1", family: 4 }]), failure: (reason, detail, outcome) => { outcomes.push(outcome); return failure(reason, detail); } }), { reason: "connect" });
  assert.deepEqual(outcomes, ["unknown"]);
});

test("a proxy that refuses, and a computer with only a SOCKS proxy, are said, never gone around", async t => {
  await proxied(t, tunnel => { tunnel.end("HTTP/1.1 403 Forbidden\r\n\r\n"); });
  await assert.rejects(send(), { reason: "connect" });
  isolateProxyEnvironment(t);
  process.env.ALL_PROXY = "socks5://127.0.0.1:1";
  await assert.rejects(send(), { text_key: "common.error.socks-proxy" });
  await assert.rejects(fetchModelList({ url: new URL(`https://${HOST}/v1/models`), headers: {} }, new AbortController().signal, async () => [ADDRESS]), { text_key: "common.error.socks-proxy" });
  assert.deepEqual(seen, []);
});

test("a name the person exempts stands for everything under it, as in curl, Git and the conversation's own requests", () => {
  const choose = (host: string, no_proxy: string) => selectSystemProxy(new URL(`https://${host}/`), ADDRESS, { HTTPS_PROXY: "http://proxy.corp:1", no_proxy }).kind;
  for (const entry of ["corp.com", ".corp.com", "*.corp.com"]) assert.deepEqual([choose("wiki.corp.com", entry), choose("corp.com", entry), choose("notcorp.com", entry)], ["direct", "direct", "proxy"], entry);
  assert.deepEqual([choose(HOST, ADDRESS), choose(HOST, "184.216.34")], ["direct", "proxy"]);
});

test("a fake-IP proxy's answer for a model service is an ordinary address, with or without a proxy setting", async t => {
  isolateProxyEnvironment(t);
  let asked: unknown;
  const https = (options: { lookup(name: string, options: object, done: (error: unknown, address: string) => void): void }) => { asked = options; throw new Error("stop"); };
  await assert.rejects(fetchModelList({ url: new URL("https://api.example/v1/models"), headers: {} }, new AbortController().signal, async () => ["198.18.0.58"], { https: https as never }), { code: "agent.model_list.unreachable" });
  assert.ok(asked);
});
