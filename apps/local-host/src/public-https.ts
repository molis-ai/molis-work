/**
 * One https request to a public address: the Host's side of every door a plugin has to the network (generated plugins'
 * `hostNetwork`, `services.connections`, remote MCP and OAuth). The caller has settled the address and the headers; this decides only how it leaves:
 *
 * - every address the connection actually uses is public (resolved inside the connection, so DNS cannot be switched
 *   to a private address between a check and the connect), and the call is rechecked after DNS, right before the connect;
 * - every request opens its own connection, never one from a pool: a reused connection does not resolve the name again,
 *   so the recheck after DNS would not run and a call that lost its authority meanwhile would still be sent;
 * - a redirect is followed only when the caller says how (`redirect`), and then each hop is a request of its own: resolved again,
 *   every address checked again, the call rechecked before it connects, a new connection, and the credentials left behind when the
 *   origin changes (C-04, S-10). A redirect that may not be followed (not https, credentials in its address, outside the caller's own
 *   rule, a body to carry to another origin) is not followed: its 3xx comes back as it is and nothing more is sent;
 * - S-57 limits a buffered response to 1 MiB on the wire and after decoding. Both doors honour the caller's
 *   cancellation. A streaming request also honours a caller-supplied deadline until its final hop answers.
 *
 * Both doors (`sendPublicHttps` buffers the answer, `sendPublicHttpsResponse` streams it) open every hop with `openPinned` and follow
 * with `follow`; there is no other way out. It holds no error codes of its own: each caller turns a failure into its own refusal (`failure`).
 */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { Agent as HttpAgent, type ClientRequest, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest, type RequestOptions } from "node:https";
import { isIP } from "node:net";
import { Readable, type Duplex, type Transform } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { isLoopbackHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import { isPublicAddress } from "@molis-ai/molis-work-contracts/platform/public-address";
import { materialSourceErrors } from "@molis-ai/molis-work-contracts/services/materials";

// L5-16 / S-57: bound both the wire body and the decoded body buffered by the Host.
const MAX_BODY = 1024 * 1024;
export const DOCUMENT_RESPONSE_BYTES = 2 * 1024 * 1024;
// A UTF-16 code unit occupies at most three bytes in a valid UTF-8 response.
const MAIL_RESPONSE_CHARS = 4_000_000;
const READER_BYTES = { document_import: DOCUMENT_RESPONSE_BYTES, recent_mail: 3 * MAIL_RESPONSE_CHARS, material: 1024 * 1024 };
const NO_BODY_STATUSES = new Set([101, 204, 205, 304]);
/** How many redirects one request follows. It stops a loop between sites; it is not a quota (the WHATWG fetch value). */
const MAX_REDIRECTS = 20;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** Left behind whenever a redirect leaves the origin, whatever the caller lists. */
const ORIGIN_CREDENTIALS = ["authorization", "cookie", "proxy-authorization"];
/** Headers that describe a body, dropped with it when a redirect turns the request into a GET (WHATWG fetch). */
const BODY_HEADERS = ["content-type", "content-encoding", "content-language", "content-location", "content-length"];
/**
 * What the buffered door asks for, set by it on every request. `readEncodedBody` decodes deflate too, but the door does not ask for it:
 * some servers send deflate without its zlib wrapper, which would fail to decode, while gzip and br are sent one way only.
 */
const ACCEPT_ENCODING = "gzip, br";

/** Environment variables governing system proxy selection and custom CA trust for upstream HTTPS proxies. */
export const SYSTEM_PROXY_ENV_NAMES = [
  "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
] as const;

export type SystemProxyChoice =
  | { readonly kind: "direct" }
  | { readonly kind: "proxy"; readonly url: URL }
  | { readonly kind: "socks" }
  | { readonly kind: "invalid" };

/** Select on the site's name before replacing it with the vetted IP. Both names can be exempted by NO_PROXY. */
export function selectSystemProxy(url: URL, address: string, env: NodeJS.ProcessEnv = process.env): SystemProxyChoice {
  const host = url.hostname.toLowerCase(), ip = isIP(address) === 6 ? `[${address}]` : address;
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  const exempt = (env.no_proxy ?? env.NO_PROXY ?? "").toLowerCase().split(/[\s,]+/u).some(entry => {
    if (!entry) return false;
    if (entry === "*") return true;
    const parts = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/u.exec(entry);
    if (!parts || (parts[2] && parts[2] !== port)) return entry === address;
    const name = parts[1]!;
    return [host, ip].some(candidate => name.startsWith(".") || name.startsWith("*.")
      ? candidate.endsWith(name.replace(/^\*/u, "")) : candidate === name);
  });
  if (exempt || isLoopbackHostname(address)) return { kind: "direct" };
  const proxy = (url.protocol === "https:" ? env.https_proxy || env.HTTPS_PROXY : env.http_proxy || env.HTTP_PROXY) || env.all_proxy || env.ALL_PROXY;
  if (!proxy) return { kind: "direct" };
  const parsed = URL.parse(proxy.includes("://") ? proxy : `http://${proxy}`);
  if (parsed && ["http:", "https:"].includes(parsed.protocol)) return { kind: "proxy", url: parsed };
  if (parsed && ["socks:", "socks4:", "socks4a:", "socks5:", "socks5h:"].includes(parsed.protocol)) return { kind: "socks" };
  return { kind: "invalid" };
}

function systemProxy(url: URL, address: string): string | undefined {
  const choice = selectSystemProxy(url, address);
  if (choice.kind === "direct") return undefined;
  if (choice.kind === "proxy") return choice.url.href;
  // Node ignores unsupported schemes. Report the setting before creating a request.
  const reason = { reason: "proxy_configuration" };
  if (choice.kind === "socks") {
    throw materialSourceErrors.unavailable("Only a SOCKS proxy is configured", { key: "common.error.socks-proxy" }, reason);
  }
  throw materialSourceErrors.unavailable("The HTTP proxy setting is invalid", { key: "common.error.http-proxy-configuration" }, reason);
}

/** Select the system route for the original name. A proxy receives the checked IP as its destination, while Host and TLS identify the original site. */
export function pinnedHttpOptions(url: URL, address: string): RequestOptions {
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  const family = isIP(address);
  const target = new URL(url);
  target.hostname = family === 6 ? `[${address}]` : address;
  const proxy = systemProxy(url, address);
  if (!proxy) {
    return {
      agent: false,
      lookup(name, options, callback) {
        if (name !== host) { callback(new Error("Unexpected DNS name for pinned connection"), "", family); return; }
        if (options.all) callback(null, [{ address, family }]); else callback(null, address, family);
      },
    };
  }
  const options = { keepAlive: false, proxyEnv: { HTTP_PROXY: proxy, HTTPS_PROXY: proxy } };
  return {
    agent: url.protocol === "https:" ? new HttpsAgent(options) : new HttpAgent(options),
    hostname: address,
    servername: isIP(host) ? undefined : host,
    path: url.protocol === "http:" ? target.origin + target.pathname + target.search : url.pathname + url.search,
  };
}

/** Why a body could not be read: over the limit (on the wire, or once decoded), an encoding nobody decodes, a broken one, or the stream. */
export interface EncodedBodyFailures {
  tooLarge(decoded: boolean): Error;
  unsupported(encoding: string): Error;
  invalid(message: string): Error;
  interrupted(): Error;
  read(error: Error): Error;
}

/**
 * Reads a body sent with `content-encoding` `encoding` (none, identity, gzip, br or deflate) into its decoded bytes. Both the bytes on the
 * wire and the decoded bytes stay within `maxBytes`, so a small compressed answer cannot unfold past it. An empty body is empty whatever
 * its encoding says (a HEAD, a 204 or a 304 may name one).
 */
export function readEncodedBody(source: Readable, encoding: string, maxBytes: number, failures: EncodedBodyFailures): Promise<Buffer> {
  const normalized = encoding.trim().toLowerCase();
  const decoded = decoderOf(normalized, source);
  if (!decoded) {
    source.destroy();
    return Promise.reject(failures.unsupported(normalized));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    let wireBytes = 0;
    let decodedBytes = 0;
    const chunkEncoding = source.readableEncoding ?? "utf8";
    const chunks: Uint8Array[] = [];
    const settle = (error: Error | undefined, result: Buffer) => {
      if (settled) return;
      settled = true;
      if (error) source.destroy();
      if (decoded !== source) decoded.destroy();
      if (error) reject(error);
      else resolve(result);
    };
    const fail = (error: Error) => settle(error, Buffer.alloc(0));
    source.on("error", error => fail(failures.read(error)));
    source.on("aborted", () => fail(failures.interrupted()));
    source.on("data", (chunk: Uint8Array | string) => {
      wireBytes += Buffer.byteLength(chunk, chunkEncoding);
      if (wireBytes > maxBytes) fail(failures.tooLarge(false));
    });
    if (decoded !== source) {
      // Registered before the pipe's own: an empty body ends here, before the decoder is told it ended with nothing to decode.
      source.on("end", () => {
        if (wireBytes === 0) settle(undefined, Buffer.alloc(0));
      });
      decoded.on("error", () => fail(failures.invalid("Response decompression failed")));
    }
    decoded.on("data", (chunk: Uint8Array | string) => {
      decodedBytes += Buffer.byteLength(chunk, chunkEncoding);
      if (decodedBytes > maxBytes) fail(failures.tooLarge(true));
      else chunks.push(typeof chunk === "string" ? Buffer.from(chunk, chunkEncoding) : chunk);
    });
    decoded.on("end", () => settle(undefined, Buffer.concat(chunks)));
    if (decoded !== source) source.pipe((decoded as Transform).setDefaultEncoding(chunkEncoding));
  });
}

/** The stream that yields the decoded bytes: the body itself when it is not encoded, a decoder, or `null` for an encoding nobody decodes. */
function decoderOf(encoding: string, source: Readable): Readable | null {
  if (!encoding || encoding === "identity") return source;
  if (encoding === "gzip" || encoding === "x-gzip") return createGunzip();
  if (encoding === "br") return createBrotliDecompress();
  if (encoding === "deflate") return createInflate();
  return null;
}

/**
 * Loopback, private, link-local, shared, multicast and reserved ranges, in both families: the sandbox proxy's own policy
 * (IPv6 only inside 2000::/3, so every mapped, embedded and transition spelling of a private address is refused), with one
 * exception.
 */
export function publicAddress(address: string): boolean {
  // 198.18.0.0/15 stays reachable (the user's decision, 2026-09-27): a proxy in fake-IP mode (Clash, Surge, Stash)
  // answers every name from it and connects by that name; without such a proxy nothing is routed there. Plugins
  // reach sites only by an approved name, never by an address they write themselves.
  return isPublicAddress(address, { fakeIpProxy: true });
}

export type PublicLookup = (hostname: string, callback: (error: Error | null, addresses: LookupAddress[]) => void) => void;
/**
 * Why a request did not come back: a private address, the time limit, an answer over 1 MiB, reading it, more redirects than one request
 * follows, or anything else on the way. A failure after a write (not GET or HEAD) reached the server, or after the hop that failed was
 * sent, comes with `outcome: 'unknown'` (S-57): the server may have taken it.
 */
export type PublicHttpsFailure = "private_address" | "timeout" | "too_large" | "read" | "redirect" | "connect";
/** Only for tests: a local TLS server standing in for every site, by its port and the certificate to trust. */
export interface PublicHttpsTestServer { readonly port: number; readonly ca: string | Buffer; }

/**
 * What happens to a 3xx answer. Every caller chooses; there is no default.
 * - `'manual'`: it comes back as it is and nothing more is sent.
 * - `check` and `credentials`: it is followed where it may go. `check` is the caller's own rule for where its first request may go,
 *   run on every next address; when it throws, the redirect is not followed and its 3xx comes back as it is (the same as an address
 *   that is not https, has credentials in it, or would carry a body to another origin by a 307 or 308: a body can hold a credential
 *   too). `credentials` names the headers the caller added that carry a credential, left behind (with `authorization`, `cookie` and
 *   `proxy-authorization`) once a hop leaves the origin, and never added back.
 */
export type PublicHttpsRedirect = "manual" | { check(next: URL): void; readonly credentials: readonly string[] };

export interface PublicHttpsRequest {
  readonly url: URL;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  readonly signal: AbortSignal;
  readonly redirect: PublicHttpsRedirect;
  /** Rechecked after each hop's address is known, right before its connection opens. */
  beforeEffect?(): Promise<void>;
  current(): void;
  /** How names resolve; the default is the system resolver. Tests pass their own. */
  readonly lookup?: PublicLookup;
  /** Only for tests: which addresses a connection may use (a local server), and that server. The request still opens its own connection. */
  allowAddress?(address: string): boolean;
  readonly testServer?: PublicHttpsTestServer;
  failure(reason: PublicHttpsFailure, detail: string, outcome?: "unknown"): Error;
}

export interface PublicHttpsResponse {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
  readonly bytes?: Buffer;
}

/** One request on the way: where it goes and what it carries. A redirect makes the next one. */
interface Hop {
  readonly url: URL;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
}

/** What every hop of one request shares: its checks, its limits and how a failure reads. */
interface Way {
  readonly allowed: (address: string) => boolean;
  readonly resolve: PublicLookup;
  /** Ends the wait for an answer (the caller's cancel or the time limit). */
  readonly stop: AbortSignal;
  /** Rejects when `stop` aborts. */
  readonly stopped: Promise<never>;
  /** Handed to the connection: it ends the answer too. */
  readonly connection: AbortSignal;
  readonly signal: AbortSignal;
  readonly testServer?: PublicHttpsTestServer;
  beforeEffect?(): Promise<void>;
  current(): void;
  timeoutFailure?(): Error | undefined;
  readonly outcome: Outcome;
  /** The caller's refusal, with the outcome `outcome` gives it. */
  failure(reason: PublicHttpsFailure, detail: string): Error;
}

/** Failures that lose the answer to a request that was sent. */
const LOST_ANSWER = new Set<PublicHttpsFailure>(["read", "connect", "timeout"]);
/** Failures of a later hop, or of following at all (too many redirects): after a write was sent, its outcome is not known either. */
const AFTER_A_WRITE = new Set<PublicHttpsFailure>(["read", "connect", "timeout", "private_address", "redirect"]);
const NOT_A_WRITE = new Set(["GET", "HEAD"]);

/**
 * Whether a failure leaves the outcome unknown (S-57), the same for both doors: losing the answer to the hop that was sent (an answer
 * came back or the request was flushed), or any failure after a write (not GET or HEAD) was sent on an earlier or this hop, since the
 * server may have taken it before it redirected. A GET or HEAD stopped at a later hop is a plain failure; a cancel or a revocation is
 * not a failure here and keeps its own refusal.
 */
class Outcome {
  #hopSent = false;
  #wrote = false;
  /** A hop begins: nothing of it has been sent yet. */
  begin(): void {
    this.#hopSent = false;
  }
  sent(method: string): void {
    this.#hopSent = true;
    if (!NOT_A_WRITE.has(method.toUpperCase())) this.#wrote = true;
  }
  of(reason: PublicHttpsFailure): "unknown" | undefined {
    return (this.#hopSent && LOST_ANSWER.has(reason)) || (this.#wrote && AFTER_A_WRITE.has(reason)) ? "unknown" : undefined;
  }
}

/**
 * The one connection of one request: never pooled (a reused connection would skip the recheck), and its errors listened to from the
 * moment it is made. A connection can fail before the request has taken it (an address the system refuses to connect to); unheard, that
 * error would end the Host's process instead of the request. Here it ends the request (`onError`), which reports it as its failure.
 */
class OneConnection extends HttpsAgent {
  readonly #onError: (error: Error) => void;
  constructor(onError: (error: Error) => void) {
    super({ keepAlive: false });
    this.#onError = onError;
  }
  override createConnection(options: RequestOptions, callback?: (error: Error | null, stream: Duplex) => void): Duplex | null | undefined {
    const connection = super.createConnection(options, callback);
    connection?.on("error", this.#onError);
    return connection;
  }
}

const systemLookup: PublicLookup = (hostname, callback) => dnsLookup(hostname, { all: true, verbatim: true }, callback);

/**
 * One hop: its name resolved, every address public, the call rechecked, then a connection of its own pinned to the checked addresses
 * (the call asked again when the connection asks for its address). Resolves with the answer's head; the body is the caller's to read.
 */
async function openPinned(hop: Hop, way: Way): Promise<IncomingMessage> {
  way.outcome.begin();
  const host = hop.url.hostname.replace(/^\[|\]$/gu, "");
  const literal = isIP(host);
  const addresses: LookupAddress[] = literal
    ? [{ address: host, family: literal as 4 | 6 }]
    : await Promise.race([new Promise<LookupAddress[]>((done, fail) => way.resolve(host, (error, rows) => {
        if (error) fail(way.failure("connect", "Website DNS lookup failed")); else done(rows);
      })), way.stopped]);
  // An answer whose family is not its address's is malformed: refused like an address that is not public, before anything connects.
  if (!addresses.length || addresses.some(item => isIP(item.address) !== item.family || !way.allowed(item.address))) throw way.failure("private_address", "Local or private address refused");
  await Promise.race([Promise.resolve(way.beforeEffect?.()), way.stopped]);
  if (way.stop.aborted) throw way.timeoutFailure?.() ?? way.signal.reason;
  way.current();
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(hop.headers)) if (name.toLowerCase() !== "content-length") headers[name] = value;
  if (hop.body !== undefined) headers["content-length"] = String(typeof hop.body === "string" ? Buffer.byteLength(hop.body) : hop.body.byteLength);
  // No wait between the final current check and constructing the actual request. DNS is pinned to the addresses checked above.
  return await Promise.race([new Promise<IncomingMessage>((done, fail) => {
    let revoked: { error: unknown } | undefined, answered = false;
    // Answered on the next tick, as the system resolver always does: an answer handed back while the connection is still being made lets
    // a connection that fails at once fail before anyone listens to it, which would end the process. The tick hands back only the
    // addresses checked above, and the call is rechecked inside it, right before they are handed back: a cancel or a revocation that
    // lands between the request and the tick still stops it.
    const lookup = (_hostname: string, lookupOptions: { all?: boolean } | undefined, callback: (error: Error | null, address: string | LookupAddress[], family?: number) => void) => {
      process.nextTick(() => {
        try {
          way.stop.throwIfAborted();
          way.current();
        } catch (error) {
          revoked = { error };
          callback(Object.assign(new Error("Invocation cancelled or grant revoked"), { code: "INVOCATION_REVOKED" }), []);
          return;
        }
        if (lookupOptions?.all) callback(null, addresses);
        else callback(null, addresses[0]!.address, addresses[0]!.family);
      });
    };
    // Waiting for an answer ends with the call or the time limit; the answer itself is bounded by the door.
    const unanswered = () => { if (!answered) outgoing?.destroy(); };
    // The connection's own errors end the request; one raised before the request exists is held for it.
    let outgoing: ClientRequest | undefined, early: Error | undefined;
    const agent = new OneConnection(error => { if (outgoing) outgoing.destroy(error); else early ??= error; });
    try {
      outgoing = httpsRequest({
        protocol: "https:",
        hostname: host,
        port: way.testServer?.port ?? (hop.url.port ? Number(hop.url.port) : 443),
        path: hop.url.pathname + hop.url.search,
        method: hop.method,
        headers,
        lookup: lookup as never,
        servername: literal ? undefined : host,
        signal: way.connection,
        agent,
        ...(way.testServer ? { ca: way.testServer.ca } : {}),
      }, response => {
        if (way.stop.aborted) {
          response.destroy();
          return;
        }
        // A response proves this transport reached the server, including an early response during an upload.
        answered = true;
        way.outcome.sent(hop.method);
        way.stop.removeEventListener("abort", unanswered);
        done(response);
      });
    } catch {
      // Making the connection can throw as it is made (the system refused it at once): nothing was sent.
      fail(way.failure("connect", "Request creation failed"));
      return;
    }
    const request = outgoing;
    way.stop.addEventListener("abort", unanswered, { once: true });
    // ClientRequest finish means flushed to the underlying system; constructing or queueing the request is not dispatch evidence.
    request.once("finish", () => way.outcome.sent(hop.method));
    // Nothing is written before the socket is handed over; a reused one would have skipped the recheck, so it is never written to.
    request.once("socket", () => { if (request.reusedSocket) request.destroy(new Error("Reused socket bypassed invocation recheck")); });
    request.on("error", error => {
      way.stop.removeEventListener("abort", unanswered);
      if ((error as { code?: string }).code === "INVOCATION_REVOKED") fail(revoked ? revoked.error : error);
      else if (way.stop.aborted) fail(way.timeoutFailure?.() ?? way.signal.reason);
      else if (way.signal.aborted) fail(way.signal.reason);
      else fail(way.failure("connect", "Website connection failed"));
    });
    if (early) {
      request.destroy(early);
      return;
    }
    if (hop.body !== undefined) request.write(hop.body);
    request.end();
  }), way.stopped]);
}

/**
 * Sends `first` and, when the caller follows redirects, each hop it leads to; resolves with the last answer's head. A redirect that may
 * not be followed is that answer: it comes back as it is, so the caller sees what the server answered to what was sent, and nothing
 * more is sent. Only what cannot come back as it is fails: a next hop that cannot be made (`openPinned`), and more than `MAX_REDIRECTS`.
 */
async function follow(first: Hop, redirect: PublicHttpsRedirect, way: Way): Promise<IncomingMessage> {
  let hop = first;
  for (let followed = 0; ; followed++) {
    const response = await openPinned(hop, way);
    const status = response.statusCode ?? 0, location = response.headers.location;
    if (redirect === "manual" || !REDIRECT_STATUSES.has(status) || typeof location !== "string") return response;
    const next = nextHop(hop, status, location, redirect);
    if (next === undefined) return response;
    // The redirect's own body is never read: its connection closes here, and the next hop opens one of its own.
    response.destroy();
    if (followed === MAX_REDIRECTS) throw way.failure("redirect", "Website redirect limit exceeded");
    hop = next;
  }
}

/**
 * Where a redirect leads, and what goes with it, or `undefined` when it may not be followed: not https, credentials in its address,
 * outside the caller's own rule, or a body to carry to another origin. Credentials stay at the origin they were written for.
 */
function nextHop(hop: Hop, status: number, location: string, redirect: Exclude<PublicHttpsRedirect, "manual">): Hop | undefined {
  let url: URL;
  try { url = new URL(location, hop.url); } catch { return undefined; }
  if (url.protocol !== "https:" || url.username || url.password) return undefined;
  try { redirect.check(url); } catch { return undefined; }
  const method = hop.method.toUpperCase();
  const toGet = status === 303 ? method !== "HEAD" : (status === 301 || status === 302) && method === "POST";
  const leaves = url.origin !== hop.url.origin;
  if (leaves && !toGet && hop.body !== undefined) return undefined;
  const dropped = new Set([...(leaves ? [...ORIGIN_CREDENTIALS, ...redirect.credentials.map(name => name.toLowerCase())] : []), ...(toGet ? BODY_HEADERS : [])]);
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(hop.headers)) if (!dropped.has(name.toLowerCase())) headers[name] = value;
  return { url, method: toGet ? "GET" : hop.method, headers, ...(toGet || hop.body === undefined ? {} : { body: hop.body }) };
}

// L5-16: the Host chooses the buffer for the operation. Slots and OAuth retain the S-57 ceiling.
export async function sendPublicHttps(request: PublicHttpsRequest, reader?: keyof typeof READER_BYTES): Promise<PublicHttpsResponse> {
  const limit = reader ? READER_BYTES[reader] : MAX_BODY;
  const { url, method, body, signal, failure } = request;
  const outcome = new Outcome();
  const problem = (reason: PublicHttpsFailure, detail: string) => failure(reason, detail, outcome.of(reason));
  signal.throwIfAborted();
  let abort!: () => void;
  const stopped = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  stopped.catch(() => {});
  const way: Way = {
    allowed: request.allowAddress ?? publicAddress,
    resolve: request.lookup ?? systemLookup,
    stop: signal,
    stopped,
    connection: signal,
    signal,
    ...(request.testServer ? { testServer: request.testServer } : {}),
    ...(request.beforeEffect ? { beforeEffect: () => request.beforeEffect!() } : {}),
    current: () => request.current(),
    outcome,
    failure: problem,
  };
  // The door reads what it asked for, so it asks itself: a caller's own accept-encoding could name one it cannot decode.
  const headers: Record<string, string> = { "accept-encoding": ACCEPT_ENCODING };
  for (const [name, value] of Object.entries(request.headers)) if (name.toLowerCase() !== "accept-encoding") headers[name] = value;
  try {
    const response = await follow({ url, method, headers, ...(body === undefined ? {} : { body }) }, request.redirect, way);
    const encoding = String(response.headers["content-encoding"] ?? "");
    if (reader && Number(response.headers["content-length"]) > limit) {
      response.destroy();
      throw problem("too_large", "Response exceeds the reader limit");
    }
    const data = await Promise.race([readEncodedBody(response, encoding, limit, {
      tooLarge: decoded => problem("too_large", decoded ? "Decoded response exceeds limit" : "Response exceeds limit"),
      unsupported: () => problem("read", "Unsupported response encoding"),
      invalid: () => problem("read", "Response decompression failed"),
      interrupted: () => signal.aborted ? signal.reason : problem("read", "Response stream interrupted"),
      read: () => signal.aborted ? signal.reason : problem("read", "Response read failed"),
    }), stopped]);
    // What comes back is the decoded text: the headers that described the encoded bytes no longer do.
    const { "content-encoding": _encoding, "content-length": _length, ...decodedHeaders } = response.headers;
    const encoded = encoding.trim() !== "" && encoding.trim().toLowerCase() !== "identity";
    const text = reader === "document_import" ? new TextDecoder("utf-8", { fatal: true }).decode(data) : data.toString("utf8");
    if (reader === "recent_mail" && text.length > MAIL_RESPONSE_CHARS) throw problem("too_large", "Response exceeds the reader limit");
    return { status: response.statusCode ?? 0, headers: encoded ? decodedHeaders : response.headers, body: text, ...(reader === "material" ? { bytes: data } : {}) };
  } finally { signal.removeEventListener("abort", abort); }
}

export interface PublicHttpsStreamRequest {
  readonly url: URL;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: Uint8Array;
  readonly signal: AbortSignal;
  readonly redirect: PublicHttpsRedirect;
  /** How long until the last hop answers; the streamed body after that is the caller's. */
  readonly timeoutMs?: number;
  beforeEffect?(): Promise<void>;
  current(): void;
  readonly lookup?: PublicLookup;
  allowAddress?(address: string): boolean;
  readonly testServer?: PublicHttpsTestServer;
  failure(reason: PublicHttpsFailure, detail: string, outcome?: "unknown"): Error;
}

/**
 * Streaming DNS-pinned HTTPS request returning a Web `Response` (for remote MCP Streamable HTTP / SSE / OAuth discovery, S-10).
 * Every hop is opened by `openPinned`, so each one is checked as the first; the time limit covers all hops up to the last answer.
 */
export async function sendPublicHttpsResponse(request: PublicHttpsStreamRequest): Promise<Response> {
  const { url, method, body, signal, failure, timeoutMs } = request;
  const outcome = new Outcome();
  const problem = (reason: PublicHttpsFailure, detail: string) => failure(reason, detail, outcome.of(reason));
  signal.throwIfAborted();
  const connectTimeout = timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs);
  const connectStop = connectTimeout ? AbortSignal.any([signal, connectTimeout]) : signal;
  let abortConnect!: () => void;
  const stopped = new Promise<never>((_resolve, reject) => {
    abortConnect = () => reject(connectTimeout?.aborted ? problem("timeout", "Remote service timed out") : signal.reason);
    connectStop.addEventListener("abort", abortConnect, { once: true });
  });
  stopped.catch(() => {});
  const way: Way = {
    allowed: request.allowAddress ?? publicAddress,
    resolve: request.lookup ?? systemLookup,
    stop: connectStop,
    stopped,
    connection: signal,
    signal,
    ...(request.testServer ? { testServer: request.testServer } : {}),
    ...(request.beforeEffect ? { beforeEffect: () => request.beforeEffect!() } : {}),
    current: () => request.current(),
    timeoutFailure: () => connectTimeout?.aborted ? problem("timeout", "Remote service timed out") : undefined,
    outcome,
    failure: problem,
  };
  try {
    const incoming = await follow({ url, method, headers: request.headers, ...(body === undefined ? {} : { body }) }, request.redirect, way);
    const status = incoming.statusCode ?? 0;
    const responseHeaders = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (Array.isArray(value)) {
        for (const item of value) responseHeaders.append(name, item);
      } else if (typeof value === "string") {
        responseHeaders.set(name, value);
      }
    }
    const bodyStream = NO_BODY_STATUSES.has(status) || method.toUpperCase() === "HEAD"
      ? (incoming.resume(), null)
      : Readable.toWeb(incoming) as ConstructorParameters<typeof Response>[0];
    return new Response(bodyStream, { status, statusText: incoming.statusMessage ?? "", headers: responseHeaders });
  } finally {
    connectStop.removeEventListener("abort", abortConnect);
  }
}
