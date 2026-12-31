import assert from "node:assert/strict";
import type test from "node:test";
import type { CleanupScope } from "./ordered-cleanup.js";
import http from "node:http";
import https from "node:https";
import dns from "node:dns/promises";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { syncBuiltinESMExports } from "node:module";
import { SYSTEM_PROXY_ENV_NAMES } from "@molis-ai/molis-work-host-base/pinned-http";

type FakeRequest = EventEmitter & { end(body: Uint8Array): void; destroy(): void };
/** The scripted request has the two members the transport uses; this narrows it to the type `https.request` returns. */
function isClientRequest(value: FakeRequest): value is FakeRequest & http.ClientRequest {
  return typeof value.end === "function" && typeof value.destroy === "function";
}

/** Keep the real machine's proxy settings, its bypass list included, out of this test; `proxy` is the only one it sees. Restored afterwards. */
export function isolateProxyEnvironment(t: CleanupScope, proxy?: string): void {
  const previous = SYSTEM_PROXY_ENV_NAMES.filter(name => /_proxy$/iu.test(name)).map(name => [name, process.env[name]] as const);
  for (const [name] of previous) delete process.env[name];
  if (proxy) process.env.HTTPS_PROXY = proxy;
  t.after(() => { for (const [name, value] of previous) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } });
}

/** Script only DNS and the TLS socket; the real Host transport, AnySearch protocol and public link reader run. AnySearch finds one result,
 *  `https://research.example/interviews`, whose page the reader fetches (`seen.calls` records it as `page`).
 *  `hold`: the AnySearch request is sent and not answered until `seen.answer(status)` or the caller ends it; `sent` settles once a request has gone out.
 *  `status`: AnySearch answers with this HTTP status; `reset`: the connection drops after the request is sent.
 *  `text`: AnySearch answers a search with this text in place of results, still with HTTP 200; setting `seen.text` changes it for later searches.
 *  `result`: `private` makes the one result an address on a private network (`intranet.example`, 10.0.0.5); `redirect-private` keeps the
 *  public result and has its page redirect there. Nothing answers on the private address: a connection to it fails the test. */
export function scriptAnysearchNetwork(t: test.TestContext, input: { system: string; dnsRecord?: string; proxy: boolean; hold?: boolean; status?: number; reset?: boolean;
  snippet?: string; text?: string; result?: "private" | "redirect-private" }) {
  let markSent!: () => void;
  const seen = { text: input.text, connections: 0, calls: [] as string[], arguments: [] as unknown[], recordQueries: 0, systemLookups: 0, destroyed: 0, sent: new Promise<void>(resolve => { markSent = resolve; }),
    answer: (_status?: number): void => { throw new Error("no held request to answer"); } };
  isolateProxyEnvironment(t, input.proxy ? "http://explicit-test-proxy.invalid" : undefined);
  t.mock.method(dns, "lookup", async (host: string) => {
    if (host === RESEARCH_HOST) return [{ address: RESEARCH_ADDRESS, family: 4 }];
    if (host === INTRANET_HOST) return [{ address: INTRANET_ADDRESS, family: 4 }];
    assert.equal(host, "api.anysearch.com");
    seen.systemLookups++;
    return [{ address: input.system, family: 4 }];
  });
  t.mock.method(dns, "resolve4", async (name: string) => {
    assert.equal(name, "api.anysearch.com"); seen.recordQueries++; return input.dnsRecord ? [input.dnsRecord] : [];
  });
  t.mock.method(dns, "resolve6", async (name: string) => { assert.equal(name, "api.anysearch.com"); seen.recordQueries++; return []; });
  t.mock.method(globalThis, "fetch", async () => assert.fail("no external resolver or connectivity probe"));
  t.mock.method(https, "request", (first: URL | https.RequestOptions, second?: https.RequestOptions, receive?: (response: http.IncomingMessage) => void) => {
    if (first instanceof URL) return researchPage(seen, first, second ?? {}, receive, input.result === "redirect-private");
    const options = first;
    assert.equal(options.hostname, input.proxy ? input.dnsRecord ?? input.system : "api.anysearch.com");
    assert.equal(options.servername, "api.anysearch.com");
    assert.equal(options.agent === false, !input.proxy);
    seen.connections++;
    const request: FakeRequest = Object.assign(new EventEmitter(), { end(_body: Uint8Array) { /* replaced below */ }, destroy() { /* replaced below */ } });
    request.destroy = () => { seen.destroyed++; queueMicrotask(() => request.emit("close")); };
    request.end = body => {
      const rpc = JSON.parse(Buffer.from(body).toString("utf8"));
      seen.calls.push(rpc.params.name); seen.arguments.push(rpc.params.arguments); markSent();
      const respond = (status = 200) => {
        const payload = rpc.params.name === "extract"
          ? { markdown: "# Research source\n\nUsers review interviews by linking each conclusion to the original words." }
          : { results: [{ url: input.result === "private" ? INTRANET_PAGE : "https://research.example/interviews", title: "Interview research", snippet: input.snippet ?? "Original evidence" }] };
        const bytes = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: rpc.params.name === "search" && seen.text !== undefined ? seen.text : JSON.stringify(payload) }] } }));
        const response = Object.assign(Readable.from([bytes]), { statusCode: status, complete: true, rawHeaders: [],
          headers: { "content-length": String(bytes.length) } });
        response.once("end", () => setImmediate(() => request.emit("close")));
        request.emit("response", response);
      };
      if (input.reset) { queueMicrotask(() => request.emit("error", Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }))); return; }
      if (input.hold) { seen.answer = respond; return; }
      respond(input.status);
    };
    queueMicrotask(() => {
      // The socket's real peer is the address the transport pinned.
      const socket = Object.assign(new EventEmitter(), { remoteAddress: input.proxy ? "127.0.0.1" : input.system, authorized: true });
      request.emit("socket", socket); socket.emit("secureConnect");
    });
    if (!isClientRequest(request)) throw new Error("the scripted request must stand in for a ClientRequest");
    return request;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  return seen;
}


const RESEARCH_HOST = "research.example", RESEARCH_ADDRESS = "1.1.1.2";
const INTRANET_HOST = "intranet.example", INTRANET_ADDRESS = "10.0.0.5", INTRANET_PAGE = "https://intranet.example/notes";
const RESEARCH_PAGE = "<html><head><title>Interview research</title></head><body><article><h1>Research source</h1>"
  + "<p>Users review interviews by linking each conclusion to the original words.</p></article></body></html>";

/** The page of the one search result, as the public link reader fetches it: pinned to the public address it resolved, over verified TLS. */
function researchPage(seen: { calls: string[]; connections: number }, url: URL, options: https.RequestOptions, receive?: (response: http.IncomingMessage) => void,
  redirectPrivate = false) {
  assert.equal(url.hostname, RESEARCH_HOST, "only the public result page is ever connected to");
  assert.equal(options.servername ?? url.hostname, RESEARCH_HOST, "the pinned request still names the site it reads");
  seen.connections++; seen.calls.push("page");
  const request: FakeRequest = Object.assign(new EventEmitter(), { end() {
    const bytes = Buffer.from(redirectPrivate ? "" : RESEARCH_PAGE);
    const response = Object.assign(Readable.from([bytes]), redirectPrivate
      ? { statusCode: 302, headers: { location: INTRANET_PAGE, "content-length": "0" } }
      : { statusCode: 200, headers: { "content-type": "text/html; charset=utf-8", "content-length": String(bytes.length) } });
    response.once("end", () => setImmediate(() => request.emit("close")));
    receive?.(response as http.IncomingMessage);
  }, destroy() { queueMicrotask(() => request.emit("close")); } });
  if (!isClientRequest(request)) throw new Error("the scripted request must stand in for a ClientRequest");
  return request;
}

/** Script custom RSS at the DNS/HTTPS boundary; the production pinned request, parser, plan and persistence still run. */
export function scriptRssNetwork(t: test.TestContext, bodies: ReadonlyMap<string, string>, fetched: string[],
  respond?: (url: string, headers: Headers, signal: AbortSignal | undefined) => Promise<{ status: number; body: string; etag?: string }>): void {
  t.mock.method(dns, "lookup", async (host: string) => {
    assert.ok([...bodies.keys()].some(url => new URL(url).hostname === host));
    return [{ address: "1.1.1.1", family: 4 }];
  });
  t.mock.method(https, "request", (options: https.RequestOptions, receive: (response: http.IncomingMessage) => void) => {
    assert.ok([...bodies.keys()].some(url => new URL(url).hostname === options.hostname));
    assert.equal(options.rejectUnauthorized, true);
    const url = "https://" + options.hostname + options.path;
    const request: FakeRequest = Object.assign(new EventEmitter(), { end() {
      fetched.push(url);
      const answer = async () => {
        const body = bodies.get(url);
        const result = await respond?.(url, new Headers(options.headers as Record<string, string>), options.signal);
        const bytes = Buffer.from(result?.body ?? body ?? "missing");
        const response = Object.assign(Readable.from([bytes]), { statusCode: result?.status ?? (body ? 200 : 404), headers: {
          ...(result?.etag ? { etag: result.etag } : {}),
          "content-type": "application/rss+xml", "content-length": String(bytes.length),
        } });
        receive(response as http.IncomingMessage);
      };
      void answer().catch(error => request.emit("error", error));
    }, destroy() { queueMicrotask(() => request.emit("close")); } });
    if (!isClientRequest(request)) throw new Error("the scripted request must stand in for a ClientRequest");
    return request;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
}
