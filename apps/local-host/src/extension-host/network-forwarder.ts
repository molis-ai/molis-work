/**
 * The Host's network forwarder (batch 129-4, decision 94): the one way out to the network for a plugin the person granted
 * `local:network`. The forwarder runs in a process of its own (`network-forwarder-process.ts`), listening on numeric loopback and on a
 * Unix socket for Linux sandboxes, while the ExtensionHost's in-sandbox relay (`startForwarderRelay`) copies loopback traffic to that
 * Unix socket. The policy core (`createNetworkForwarderCore`) enforces C-04 and C-09:
 *
 * - each request carries the credential the Host issued for that one worker (`issue`); a request without a live one is refused, and
 *   revoking it (`revoke`) ends every connection opened under it at once (C-09);
 * - only `CONNECT host:port` and plain proxy requests (`GET http://host/...`) are understood; nothing else is forwarded;
 * - the target is refused by name first (`isLocalOnlyHostname`: `localhost`, `.internal`, `.local`, ...), then every address the name
 *   resolves to is checked against the shared table (`isPublicAddress`): one protected answer refuses the whole request. Fake-IP proxy
 *   placeholders (`198.18.0.0/15`) are re-verified against configured DNS servers, and connections always dial a checked address.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttpServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type Server, type ServerResponse } from "node:http";
import { connect, createServer as createNetServer, isIP, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { isLocalOnlyHostname, LOOPBACK_BIND_HOST, loopbackOrigin, bareHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import { resolvePublicAddresses, SYSTEM_PROXY_ENV_NAMES, type SystemProxyChoice } from "@molis-ai/molis-work-host-base/pinned-http";
import { onServiceEnvironmentUpdated } from "@molis-ai/molis-work-service-runtime-host";

// ---------------------------------------------------------------------------
// In-sandbox Linux loopback → Unix socket relay (`extension-host-main.ts`)
// ---------------------------------------------------------------------------

/** Relay the sandbox's loopback connections to the Host forwarder's Unix socket. The forwarder checks requests and credentials. */
export async function startForwarderRelay(socketPath: string) {
  const server = createNetServer(client => {
    const upstream = connect(socketPath);
    const close = () => { client.destroy(); upstream.destroy(); };
    client.once("error", close);
    client.once("close", close);
    upstream.once("error", close);
    upstream.once("close", close);
    client.pipe(upstream);
    upstream.pipe(client);
  });
  server.listen(0, LOOPBACK_BIND_HOST);
  await once(server, "listening");
  return {
    port: (server.address() as AddressInfo).port,
    close: () => new Promise<void>(done => server.close(() => done())),
  };
}

// ---------------------------------------------------------------------------
// Forwarder policy core (`network-forwarder-process.ts`)
// ---------------------------------------------------------------------------

/** One address a name resolved to, as `dns.lookup` gives it. */
export interface ForwarderAddress { readonly address: string; readonly family: number }

export interface ForwarderPorts {
  /** Every address the system resolver gives for a name, in its order (`dns.lookup` with `all` and `verbatim`). */
  lookup(hostname: string): Promise<readonly ForwarderAddress[]>;
  /** The A and AAAA records the machine's configured DNS servers give for a name, asked directly: the check behind a fake-IP answer. */
  records(hostname: string): Promise<readonly string[]>;
  /** A TCP connection to an address that was checked. */
  dial(target: ForwarderAddress, port: number): Socket;
  /** Optional system proxy selection for a checked destination (reuses `selectSystemProxy`). Defaults to direct. */
  proxy?(url: URL, target: ForwarderAddress): SystemProxyChoice;
  /** Open a TCP (or TLS for `https:`) connection to the chosen upstream system proxy. */
  dialProxy?(proxy: URL): Socket;
}

/**
 * Why the forwarder said no, sent back in the `Molis-Refusal` header: the credential is missing, unknown or revoked; the request is not
 * one it forwards; the target is protected; the name did not resolve; or no checked address took the connection.
 */
export type ForwarderRefusal = "credential" | "request" | "private_address" | "unresolved" | "connect";

export const FORWARDER_REFUSAL_HEADER = "molis-refusal";

export interface NetworkForwarderCore {
  /** The default HTTP listener; the caller makes it listen. */
  readonly server: Server;
  /** Another listener for the same grants and policy. */
  createListener(): Server;
  /** A new credential for one worker. */
  issue(): string;
  /** Takes a credential back and ends every connection opened under it; a request under it still being checked is refused. */
  revoke(token: string): void;
  /** Ends every connection and stops listening. */
  close(): Promise<void>;
}

interface Grant { readonly sockets: Set<Duplex>; revoked: boolean }

interface ForwarderState {
  readonly ports: ForwarderPorts;
  readonly grants: Map<string, Grant>;
  readonly open: Set<Duplex>;
  readonly listeners: Server[];
}

class Refused extends Error {
  constructor(readonly reason: ForwarderRefusal) { super(reason); }
}

const STATUS: Record<ForwarderRefusal, readonly [number, string]> = {
  credential: [407, "Proxy Authentication Required"],
  request: [400, "Bad Request"],
  private_address: [403, "Forbidden"],
  unresolved: [502, "Bad Gateway"],
  connect: [502, "Bad Gateway"],
};

// A syntax check of a DNS name (letters, digits, `-`, `_`, dots; at most 253 characters), not a word list: anything else is not a name.
const DNS_NAME = /^[a-z0-9_-]{1,63}(?:\.[a-z0-9_-]{1,63})*\.?$/u;

// The headers that belong to one hop (RFC 9110 §7.6.1) and the proxy's own, never passed on.
const HOP_HEADERS = new Set(["connection", "proxy-connection", "keep-alive", "proxy-authorization", "proxy-authenticate", "te", "trailer", "transfer-encoding", "upgrade"]);

/** The credential a request carries: the password of its `Proxy-Authorization: Basic`, which is how a proxy URL's userinfo is sent. */
function credentialOf(headers: IncomingHttpHeaders): string | undefined {
  const value = headers["proxy-authorization"];
  const basic = typeof value === "string" ? /^Basic +([A-Za-z0-9+/=]+)$/u.exec(value.trim()) : null;
  if (!basic) return undefined;
  const decoded = Buffer.from(basic[1]!, "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  return colon < 0 ? undefined : decoded.slice(colon + 1);
}

/** Host and port of a CONNECT's authority (`host:port`, `[v6]:port`); anything else is not a request this forwards. */
function connectTarget(authority: string | undefined): { readonly host: string; readonly port: number } {
  const match = authority ? /^([^/?#@\s]+):(\d{1,5})$/u.exec(authority) : null;
  if (!match) throw new Refused("request");
  return { host: canonicalHost(match[1]!), port: portOf(match[2]!) };
}

/** Host and port of a plain proxy request's absolute URL; only `http:` without credentials. */
function absoluteTarget(raw: string | undefined): { readonly url: URL; readonly host: string; readonly port: number } {
  let url: URL;
  try { url = new URL(raw ?? ""); } catch { throw new Refused("request"); }
  if (url.protocol !== "http:" || url.username || url.password) throw new Refused("request");
  return { url, host: canonicalHost(url.hostname), port: url.port ? portOf(url.port) : 80 };
}

/** The host as the URL parser writes it: numeric IPv4 shorthand (`0x7f.1`, `2130706433`) becomes dotted, IPv6 loses its brackets. */
function canonicalHost(host: string): string {
  let url: URL;
  try { url = new URL(`http://${host}/`); } catch { throw new Refused("request"); }
  if (url.username || url.password || url.port || url.pathname !== "/") throw new Refused("request");
  return bareHostname(url.hostname);
}

function portOf(text: string): number {
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Refused("request");
  return port;
}

/**
 * The addresses a target may be reached at, every one checked, or a refusal. An address written as the target is judged as it is; a name
 * is refused by its suffix before it is looked up, and then by any protected answer (fake-IP placeholders are re-checked directly).
 */
async function checkedAddresses(host: string, ports: ForwarderPorts): Promise<readonly ForwarderAddress[]> {
  let target = host;
  if (!isIP(target)) {
    const name = target.toLowerCase();
    if (!DNS_NAME.test(name) || name.length > 254) throw new Refused("request");
    if (isLocalOnlyHostname(name)) throw new Refused("private_address");
    target = name;
  }
  const resolved = await resolvePublicAddresses<ForwarderAddress>(target, {
    fakeIp: "reverify-any-placeholder",
    lookup: ports.lookup,
    lookupRecords: async name => (await ports.records(name)).map(address => ({ address, family: isIP(address) })),
  });
  if (resolved.ok) return resolved.addresses;
  if (resolved.reason === "lookup_failed" || resolved.reason === "records_failed" || resolved.reason === "empty") {
    throw new Refused("unresolved");
  }
  throw new Refused("private_address");
}

function proxyAuthorization(proxy: URL): string | undefined {
  if (!proxy.username && !proxy.password) return undefined;
  try {
    return `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`, "utf8").toString("base64")}`;
  } catch {
    throw new Refused("connect");
  }
}

function waitForSocket(socket: Socket, secure: boolean): Promise<boolean> {
  return new Promise<boolean>(done => {
    const finish = (ok: boolean) => {
      socket.off("connect", onConnect);
      socket.off("secureConnect", onSecure);
      socket.off("error", onFail);
      socket.off("close", onFail);
      done(ok);
    };
    const onConnect = () => { if (!secure) finish(true); };
    const onSecure = () => finish((socket as Socket & { authorized?: boolean }).authorized !== false);
    const onFail = () => finish(false);
    // `close` too: a socket destroyed by a revocation while it connects says neither `connect` nor `error`.
    socket.once("connect", onConnect);
    socket.once("secureConnect", onSecure);
    socket.once("error", onFail);
    socket.once("close", onFail);
  });
}

function forwardedHeaders(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  // `Connection` may name more hop-by-hop headers, but never the message's own framing: a body is sent as long as it says it is.
  const named = new Set(String(headers.connection ?? "").toLowerCase().split(",").map(token => token.trim()).filter(token => token && token !== "content-length"));
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && !HOP_HEADERS.has(name) && !named.has(name)) out[name] = value;
  }
  return out;
}

function holdSocket(state: ForwarderState, grant: Grant, socket: Duplex): void {
  grant.sockets.add(socket);
  state.open.add(socket);
  socket.once("close", () => { grant.sockets.delete(socket); state.open.delete(socket); });
}

/** The live grant a request carries; refused when it carries none. Its connection is held under it from here on. */
function grantOf(state: ForwarderState, headers: IncomingHttpHeaders, client: Duplex): Grant {
  const token = credentialOf(headers);
  const grant = token === undefined ? undefined : state.grants.get(token);
  if (!grant || grant.revoked) throw new Refused("credential");
  holdSocket(state, grant, client);
  return grant;
}

/** Whether the request may still go on: its grant is live and the plugin is still waiting for it. */
function assertWanted(grant: Grant, gone: () => boolean): void {
  if (grant.revoked) throw new Refused("credential");
  if (gone()) throw new Refused("request");
}

function routeFor(ports: ForwarderPorts, url: URL, target: ForwarderAddress): URL | undefined {
  const choice = ports.proxy ? ports.proxy(url, target) : { kind: "direct" as const };
  if (choice.kind === "direct") return undefined;
  if (choice.kind !== "proxy" || !ports.dialProxy) throw new Refused("connect");
  proxyAuthorization(choice.url);
  return choice.url;
}

/** Opens a CONNECT tunnel through an upstream HTTP/HTTPS system proxy to the vetted IP (never the unpinned hostname). */
async function tunnelViaProxy(
  state: ForwarderState, grant: Grant, gone: () => boolean, proxy: URL, target: ForwarderAddress, port: number,
): Promise<{ readonly socket: Socket; readonly head: Buffer } | null> {
  const auth = proxyAuthorization(proxy);
  const proxySocket = state.ports.dialProxy!(proxy);
  holdSocket(state, grant, proxySocket);
  if (!await waitForSocket(proxySocket, proxy.protocol === "https:")) {
    proxySocket.destroy();
    return null;
  }
  try { assertWanted(grant, gone); } catch (error) { proxySocket.destroy(); throw error; }
  const authority = `${target.family === 6 ? `[${target.address}]` : target.address}:${port}`;
  const established = await new Promise<{ readonly socket: Socket; readonly head: Buffer } | null>(done => {
    let settled = false;
    const finish = (value: { readonly socket: Socket; readonly head: Buffer } | null) => {
      if (settled) return;
      settled = true;
      done(value);
    };
    const outgoing = httpRequest({
      method: "CONNECT",
      path: authority,
      headers: { host: authority, ...(auth ? { "proxy-authorization": auth } : {}) },
      createConnection: () => proxySocket,
    });
    outgoing.once("connect", (answer, socket, head) => {
      if (answer.statusCode === 200) finish({ socket, head });
      else { socket.destroy(); finish(null); }
    });
    outgoing.on("error", () => finish(null));
    proxySocket.once("close", () => finish(null));
    outgoing.end();
  });
  if (!established) {
    proxySocket.destroy();
    return null;
  }
  try { assertWanted(grant, gone); } catch (error) { established.socket.destroy(); throw error; }
  return established;
}

/** The first checked address that takes the connection, asked one after the other; the request is checked again before each and after. */
async function connectTo(
  state: ForwarderState, grant: Grant, gone: () => boolean, host: string, addresses: readonly ForwarderAddress[], port: number,
): Promise<{ readonly socket: Socket; readonly head: Buffer }> {
  const url = new URL(`https://${isIP(host) === 6 ? `[${host}]` : host}:${port}/`);
  for (const target of addresses) {
    assertWanted(grant, gone);
    const proxy = routeFor(state.ports, url, target);
    if (proxy) {
      const tunnel = await tunnelViaProxy(state, grant, gone, proxy, target, port);
      if (tunnel) return tunnel;
      continue;
    }
    const socket = state.ports.dial(target, port);
    holdSocket(state, grant, socket);
    if (await waitForSocket(socket, false)) {
      try { assertWanted(grant, gone); } catch (error) { socket.destroy(); throw error; }
      return { socket, head: Buffer.alloc(0) };
    }
    socket.destroy();
  }
  assertWanted(grant, gone);
  throw new Refused("connect");
}

/** Opens an upstream TCP/TLS connection for a plain HTTP request, either direct to the checked IP or via the selected system proxy. */
async function connectHttp(
  state: ForwarderState, grant: Grant, gone: () => boolean, url: URL, addresses: readonly ForwarderAddress[], port: number,
): Promise<{ readonly socket: Socket; readonly target: ForwarderAddress; readonly proxy?: URL }> {
  for (const target of addresses) {
    assertWanted(grant, gone);
    const proxy = routeFor(state.ports, url, target);
    const socket = proxy ? state.ports.dialProxy!(proxy) : state.ports.dial(target, port);
    holdSocket(state, grant, socket);
    if (await waitForSocket(socket, proxy?.protocol === "https:")) {
      try { assertWanted(grant, gone); } catch (error) { socket.destroy(); throw error; }
      return { socket, target, ...(proxy ? { proxy } : {}) };
    }
    socket.destroy();
  }
  assertWanted(grant, gone);
  throw new Refused("connect");
}

function refuseRaw(client: Duplex, reason: ForwarderRefusal): void {
  const [status, text] = STATUS[reason];
  const challenge = reason === "credential" ? 'Proxy-Authenticate: Basic realm="molis"\r\n' : "";
  // Ended from this side once the refusal is written: a client that reads it and never closes holds nothing open here.
  if (client.writable) client.end(`HTTP/1.1 ${status} ${text}\r\n${challenge}Molis-Refusal: ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => client.destroy());
  else client.destroy();
}

function refuseResponse(response: ServerResponse, reason: ForwarderRefusal): void {
  if (response.headersSent) { response.destroy(); return; }
  const [status, text] = STATUS[reason];
  // The reason is always given: a failed `writeHead` leaves the site's own (rejected) reason on the response for the next one to reuse.
  response.writeHead(status, text, {
    [FORWARDER_REFUSAL_HEADER]: reason,
    connection: "close",
    "content-length": "0",
    ...(reason === "credential" ? { "proxy-authenticate": 'Basic realm="molis"' } : {}),
  });
  response.end();
}

function handleConnect(state: ForwarderState, incoming: IncomingMessage, client: Duplex, head: Buffer): void {
  client.on("error", () => client.destroy());
  let left = false, tunnelled = false;
  client.once("close", () => { left = true; });
  // The server keeps its sockets half-open: before the tunnel exists, `end` is the plugin leaving; once it exists, pipe carries it.
  client.once("end", () => {
    if (tunnelled) return;
    left = true;
    client.destroy();
  });
  // Read paused socket while checking target, keeping early bytes (a TLS hello) up to the stream's high-water mark.
  const early: Buffer[] = head.length ? [head] : [];
  let held = head.length;
  const keep = (chunk: Buffer) => {
    early.push(chunk);
    held += chunk.length;
    if (held >= client.readableHighWaterMark) client.pause();
  };
  client.on("data", keep);
  void (async () => {
    const grant = grantOf(state, incoming.headers, client);
    const { host, port } = connectTarget(incoming.url);
    const addresses = await checkedAddresses(host, state.ports);
    const { socket: upstream, head: upstreamHead } = await connectTo(state, grant, () => left, host, addresses, port);
    upstream.on("error", () => { upstream.destroy(); client.destroy(); });
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
    client.off("data", keep);
    tunnelled = true;
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (upstreamHead.length) client.write(upstreamHead);
    for (const chunk of early) upstream.write(chunk);
    client.pipe(upstream);
    upstream.pipe(client);
  })().catch(error => refuseRaw(client, error instanceof Refused ? error.reason : "connect"));
}

function handleRequest(state: ForwarderState, incoming: IncomingMessage, response: ServerResponse): void {
  let left = false;
  response.once("close", () => { left = true; });
  void (async () => {
    const grant = grantOf(state, incoming.headers, incoming.socket);
    const { url, host, port } = absoluteTarget(incoming.url);
    const addresses = await checkedAddresses(host, state.ports);
    const { socket: upstream, target, proxy } = await connectHttp(state, grant, () => left, url, addresses, port);
    response.once("close", () => upstream.destroy());
    const pinned = proxy ? new URL(url) : null;
    if (pinned) pinned.hostname = target.family === 6 ? `[${target.address}]` : target.address;
    const upstreamAuth = proxy ? proxyAuthorization(proxy) : undefined;
    const outgoing = httpRequest({
      method: incoming.method,
      path: pinned ? pinned.origin + pinned.pathname + pinned.search : url.pathname + url.search,
      headers: {
        ...forwardedHeaders(incoming.headers),
        host: url.host,
        connection: "close",
        ...(upstreamAuth ? { "proxy-authorization": upstreamAuth } : {}),
      },
      createConnection: () => upstream,
    }, answer => {
      answer.on("error", () => response.destroy());
      // A status or reason Node will not write again ends this one request and never the forwarder.
      try {
        response.writeHead(answer.statusCode ?? 502, answer.statusMessage, forwardedHeaders(answer.headers));
      } catch {
        answer.destroy();
        refuseResponse(response, "connect");
        return;
      }
      answer.pipe(response);
    });
    outgoing.on("error", () => { if (!response.headersSent) refuseResponse(response, "connect"); else response.destroy(); });
    incoming.on("error", () => outgoing.destroy());
    incoming.pipe(outgoing);
  })().catch(error => refuseResponse(response, error instanceof Refused ? error.reason : "connect"));
}

function createForwarderListener(state: ForwarderState): Server {
  const listener = createHttpServer((incoming, response) => handleRequest(state, incoming, response));
  // Every connection ends when the forwarder closes: closing never waits on a client.
  listener.on("connection", (socket: Socket) => {
    state.open.add(socket);
    socket.once("close", () => state.open.delete(socket));
  });
  listener.on("connect", (incoming: IncomingMessage, client: Duplex, head: Buffer) => handleConnect(state, incoming, client, head));
  // A plain request asking to switch protocols (a WebSocket by absolute URL) is not one this forwards; WebSockets go by CONNECT.
  listener.on("upgrade", (_incoming: IncomingMessage, client: Duplex) => refuseRaw(client, "request"));
  listener.on("clientError", (_error, client: Duplex) => client.destroy());
  state.listeners.push(listener);
  return listener;
}

export function createNetworkForwarderCore(ports: ForwarderPorts): NetworkForwarderCore {
  const state: ForwarderState = { ports, grants: new Map(), open: new Set(), listeners: [] };
  const createListener = () => createForwarderListener(state);
  return {
    server: createListener(),
    createListener,
    issue() {
      const token = randomBytes(32).toString("base64url");
      state.grants.set(token, { sockets: new Set(), revoked: false });
      return token;
    },
    revoke(token) {
      const grant = state.grants.get(token);
      if (!grant) return;
      state.grants.delete(token);
      grant.revoked = true;
      for (const socket of grant.sockets) socket.destroy();
      grant.sockets.clear();
    },
    async close() {
      for (const grant of state.grants.values()) grant.revoked = true;
      state.grants.clear();
      for (const socket of state.open) socket.destroy();
      state.open.clear();
      await Promise.all(state.listeners.map(listener => new Promise<void>(done => listener.close(() => done()))));
    },
  };
}

// ---------------------------------------------------------------------------
// Host handle on the forwarder child process
// ---------------------------------------------------------------------------

export type ForwarderRequest =
  | { readonly t: "issue"; readonly id: number }
  | { readonly t: "revoke"; readonly id: number; readonly token: string }
  | { readonly t: "env"; readonly id: number; readonly env: Readonly<Record<string, string>> }
  | { readonly t: "close"; readonly id: number };

export type ForwarderReply =
  | { readonly t: "listening"; readonly port: number; readonly socketPath?: string }
  | { readonly t: "failed"; readonly error: string }
  | { readonly t: "issued"; readonly id: number; readonly token: string }
  | { readonly t: "revoked"; readonly id: number }
  | { readonly t: "env_updated"; readonly id: number }
  | { readonly t: "closed"; readonly id: number };

export interface NetworkForwarder {
  /** The loopback TCP port the forwarder listens on. */
  readonly port: number;
  /** The Unix socket, when the Host requested one. */
  readonly socketPath?: string;
  /** A new credential for one plugin worker. */
  issue(): Promise<string>;
  /** Refuse new and pending issues while the Home stops its workers; the port stays bound (Seatbelt names it) until `close`. */
  stopIssuing(): void;
  /** Takes a credential back; resolves once every connection opened under it has ended (at once when the forwarder is gone). */
  revoke(token: string): Promise<void>;
  /** Ends every connection and the forwarder's process. */
  close(): Promise<void>;
}

/** What the forwarder's process is started with (its one argument). */
export interface ForwarderStart {
  readonly testRoutes?: Readonly<Record<string, number>>;
  /** Where to make its socket's directory, when it listens on a Unix socket too. */
  readonly socketRoot?: string;
}

export interface NetworkForwarderOptions {
  /** A listening forwarder ended; its port and socket can no longer be used by the Home's network tiers. */
  readonly onExit?: () => void;
  /** Host-only option to listen on a Unix socket as well, for Linux sandboxes; it lives under `forwarderSocketRoot()`. */
  readonly unixSocket?: boolean;
  /**
   * Host-only test endpoints: a name answered with a fixed public address whose connections land on a loopback port. The Home pool
   * never passes it, and nothing a plugin reaches can: it is an argument of the forwarder's own process, set when the Host starts it.
   */
  readonly testRoutes?: Readonly<Record<string, number>>;
}

/**
 * The proxy address a worker is given: the credential travels as the password of the URL's userinfo, which HTTP clients send as
 * `Proxy-Authorization: Basic`. On Linux the ExtensionHost replaces `port` with its in-sandbox relay's port.
 */
export function forwarderProxyUrl(token: string, port: number): string {
  const url = new URL(loopbackOrigin(port));
  url.username = "plugin";
  url.password = token;
  return url.href.replace(/\/$/u, "");
}

/** How every Molis Work Host names its forwarder socket directory in the temporary directory: what a files tier hides there (`launch.ts`). */
export const FORWARDER_SOCKET_ROOT_PREFIX = "molis-fwd-";

let socketRoot: string | undefined;

/**
 * The one directory this Host process keeps its forwarders' Unix sockets under (Linux), private to the person (`0700`) and removed when
 * the Host exits. It is known before any sandbox starts, so every Linux tier granted `local:files` masks it whole, sockets made later
 * included: a plugin that may write the person's files can then neither remove nor replace a forwarder's socket. A network tier shows
 * only its own forwarder's directory again, read-only (`launch.ts`). It sits under the system temporary directory, not the Home: a
 * socket is neither a file nor a directory, and a Home snapshot refuses any such entry.
 */
export function forwarderSocketRoot(): string {
  if (socketRoot) return socketRoot;
  const created = mkdtempSync(join(tmpdir(), FORWARDER_SOCKET_ROOT_PREFIX));
  chmodSync(created, 0o700);
  process.once("exit", () => rmSync(created, { recursive: true, force: true }));
  return socketRoot = created;
}

const forwarderUnavailable = (reason: string) => Object.assign(new Error(`The network forwarder could not start: ${reason}`), { code: "FORWARDER_UNAVAILABLE" });

function proxyEnvironmentSnapshot(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of SYSTEM_PROXY_ENV_NAMES) {
    const value = source[name];
    if (value) env[name] = value;
  }
  return env;
}

function sameProxyEnvironment(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  return SYSTEM_PROXY_ENV_NAMES.every(name => a[name] === b[name]);
}

export async function startNetworkForwarder(options: NetworkForwarderOptions = {}): Promise<NetworkForwarder> {
  // The Host's own code, started bare: none of the Host's flags (a child process takes none) and no secrets — only the
  // machine's system proxy and custom CA variables so plugin traffic honours the user's proxy while enforcing C-04.
  const entry = fileURLToPath(new URL("./network-forwarder-process.js", import.meta.url));
  const { testRoutes, unixSocket } = options;
  const start: ForwarderStart = { ...(testRoutes ? { testRoutes } : {}), ...(unixSocket ? { socketRoot: forwarderSocketRoot() } : {}) };
  const args = Object.keys(start).length ? [entry, JSON.stringify(start)] : [entry];
  let sentEnv = proxyEnvironmentSnapshot();
  const child = spawn(process.execPath, args, { stdio: ["ignore", "ignore", "inherit", "ipc"], serialization: "advanced", env: sentEnv });
  const waiting = new Map<number, (reply: ForwarderReply) => void>();
  let nextId = 0;
  let ended: Error | undefined;
  let accepting = true;
  let closing: Promise<void> | undefined;
  let unwatchEnv: (() => void) | undefined;

  const { port, socketPath } = await new Promise<Extract<ForwarderReply, { t: "listening" }>>((resolve, reject) => {
    const early = (reply: ForwarderReply) => {
      if (reply.t === "listening") resolve(reply);
      else if (reply.t === "failed") reject(forwarderUnavailable(reply.error));
    };
    child.once("message", early);
    child.once("error", error => reject(forwarderUnavailable(error.message)));
    child.once("exit", code => reject(forwarderUnavailable(`its process ended with code ${code}`)));
  }).catch(error => {
    // A forwarder that could not listen is ended before the Home tries again.
    child.kill("SIGKILL");
    throw error;
  });

  const fail = (error: Error) => {
    if (ended) return;
    ended = error;
    unwatchEnv?.();
    unwatchEnv = undefined;
    for (const answer of waiting.values()) answer({ t: "failed", error: error.message });
    waiting.clear();
    options.onExit?.();
  };
  child.on("message", (reply: ForwarderReply) => {
    if (!("id" in reply)) {
      if (reply.t === "failed") fail(forwarderUnavailable(reply.error));
      return;
    }
    const answer = waiting.get(reply.id);
    waiting.delete(reply.id);
    answer?.(reply);
  });
  child.on("error", error => fail(forwarderUnavailable(error.message)));
  const exited = new Promise<void>(done => child.once("exit", () => {
    done();
    fail(forwarderUnavailable("its process ended"));
  }));

  const ask = <T extends ForwarderReply["t"]>(request: ForwarderRequest, expected: T) => new Promise<Extract<ForwarderReply, { t: T }>>((resolve, reject) => {
    if (ended) { reject(ended); return; }
    waiting.set(request.id, reply => {
      if (reply.t === expected) resolve(reply as Extract<ForwarderReply, { t: T }>);
      else reject(ended ?? forwarderUnavailable("unexpected answer"));
    });
    child.send(request);
  });

  const pushEnv = () => {
    if (ended || closing || !child.connected) return;
    const next = proxyEnvironmentSnapshot();
    if (sameProxyEnvironment(sentEnv, next)) return;
    sentEnv = next;
    void ask({ t: "env", id: nextId++, env: next }, "env_updated").catch(() => undefined);
  };
  // Late login-shell proxy/CA completions (`completeServiceEnvironment`) reach already-running forwarders too.
  unwatchEnv = onServiceEnvironmentUpdated(pushEnv);
  pushEnv();

  // If IPC can no longer confirm revocation, only the child's exit confirms that every connection ended.
  const revoke = async (token: string): Promise<void> => {
    if (closing) return closing;
    if (ended) return exited;
    try { await ask({ t: "revoke", id: nextId++, token }, "revoked"); }
    catch (error) {
      if (!ended) throw error;
      return exited;
    }
  };

  return {
    port,
    ...(socketPath === undefined ? {} : { socketPath }),
    stopIssuing: () => { accepting = false; },
    issue: async () => {
      if (!accepting) throw forwarderUnavailable("its Home is closing");
      const { token } = await ask({ t: "issue", id: nextId++ }, "issued");
      if (accepting) return token;
      await revoke(token);
      throw forwarderUnavailable("its Home is closing");
    },
    revoke,
    close: () => closing ??= (async () => {
      accepting = false;
      unwatchEnv?.();
      unwatchEnv = undefined;
      // An IPC error ends requests before the child itself has necessarily exited.
      if (child.exitCode !== null || child.signalCode !== null) return;
      if (!ended) await ask({ t: "close", id: nextId++ }, "closed").catch(() => undefined);
      if (child.exitCode === null && child.signalCode === null) child.kill(ended ? "SIGTERM" : "SIGKILL");
      await exited;
    })(),
  };
}
