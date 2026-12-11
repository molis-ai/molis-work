/**
 * The Host's network forwarder (batch 129-4, decision 94): the one way out to the network for a plugin the person granted
 * `local:network`. The plugin's worker reaches it as an HTTP proxy, and what the proxy lets through holds C-04 whatever the plugin asks:
 *
 * - each request carries the credential the Host issued for that one worker (`issue`); a request without a live one is refused, and
 *   revoking it (`revoke`) ends every connection opened under it at once (C-09);
 * - only `CONNECT host:port` and plain proxy requests (`GET http://host/...`) are understood; nothing else is forwarded;
 * - the target is refused by name first (`isLocalOnlyHostname`: `localhost`, `.internal` such as `metadata.google.internal`, `.local`,
 *   ...), then every address the name resolves to is checked against the shared table (`isPublicAddress`): one protected answer refuses
 *   the whole request. An address written as the target is held to the strict table, mapped IPv6 spellings and 198.18.0.0/15 included;
 * - the connection goes to an address that was checked, never to the name again, so DNS cannot change its answer between the check and
 *   the connect (rebinding).
 *
 * A fake-IP proxy (Clash, Surge, Stash) answers every name from 198.18.0.0/15 and routes that block through itself. When every protected
 * answer is such a placeholder, the name is asked again of the machine's configured DNS servers, as `resolveModelHostname` does; only
 * when every real record is public does the request go on, still to the placeholder, so the person's own proxy carries it.
 *
 * Everything outside the policy comes in through `ports`: the thread (`network-forwarder-thread.ts`) passes the system resolver and
 * plain TCP connects; nothing a plugin can reach chooses them.
 */
import { randomBytes } from "node:crypto";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type Server, type ServerResponse } from "node:http";
import { isIP, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { isLocalOnlyHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import { isProxyPlaceholderAddress, isPublicAddress } from "@molis-ai/molis-work-contracts/platform/public-address";

/** One address a name resolved to, as `dns.lookup` gives it. */
export interface ForwarderAddress { readonly address: string; readonly family: number }

export interface ForwarderPorts {
  /** Every address the system resolver gives for a name, in its order (`dns.lookup` with `all` and `verbatim`). */
  lookup(hostname: string): Promise<readonly ForwarderAddress[]>;
  /** The A and AAAA records the machine's configured DNS servers give for a name, asked directly: the check behind a fake-IP answer. */
  records(hostname: string): Promise<readonly string[]>;
  /** A TCP connection to an address that was checked. */
  dial(target: ForwarderAddress, port: number): Socket;
}

/**
 * Why the forwarder said no, sent back in the `Molis-Refusal` header: the credential is missing, unknown or revoked; the request is not
 * one it forwards; the target is protected; the name did not resolve; or no checked address took the connection.
 */
export type ForwarderRefusal = "credential" | "request" | "private_address" | "unresolved" | "connect";

export const FORWARDER_REFUSAL_HEADER = "molis-refusal";

export interface NetworkForwarderCore {
  /** The proxy itself; the caller makes it listen. */
  readonly server: Server;
  /** A new credential for one worker. */
  issue(): string;
  /** Takes a credential back and ends every connection opened under it; a request under it still being checked is refused. */
  revoke(token: string): void;
  /** Ends every connection and stops listening. */
  close(): Promise<void>;
}

interface Grant { readonly sockets: Set<Duplex>; revoked: boolean }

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
  return url.hostname.replace(/^\[|\]$/gu, "");
}

function portOf(text: string): number {
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Refused("request");
  return port;
}

/**
 * The addresses a target may be reached at, every one checked, or a refusal. An address written as the target is judged as it is; a name
 * is refused by its suffix before it is looked up, and then by any protected answer (see the file's note on fake-IP answers).
 */
async function checkedAddresses(host: string, ports: ForwarderPorts): Promise<readonly ForwarderAddress[]> {
  const family = isIP(host);
  if (family) {
    if (!isPublicAddress(host)) throw new Refused("private_address");
    return [{ address: host, family }];
  }
  const name = host.toLowerCase();
  if (!DNS_NAME.test(name) || name.length > 254) throw new Refused("request");
  if (isLocalOnlyHostname(name)) throw new Refused("private_address");
  let answers: readonly ForwarderAddress[];
  try { answers = await ports.lookup(name); } catch { throw new Refused("unresolved"); }
  if (!answers.length) throw new Refused("unresolved");
  // An answer whose family is not its address's is malformed: refused like a protected one.
  if (answers.some(answer => isIP(answer.address) !== answer.family)) throw new Refused("private_address");
  if (answers.every(answer => isPublicAddress(answer.address))) return answers;
  if (!answers.every(answer => isPublicAddress(answer.address) || isProxyPlaceholderAddress(answer.address))) throw new Refused("private_address");
  let records: readonly string[];
  try { records = await ports.records(name); } catch { throw new Refused("unresolved"); }
  if (!records.length || !records.every(record => isPublicAddress(record))) throw new Refused("private_address");
  return answers;
}

function forwardedHeaders(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  const named = new Set(String(headers.connection ?? "").toLowerCase().split(",").map(token => token.trim()).filter(Boolean));
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && !HOP_HEADERS.has(name) && !named.has(name)) out[name] = value;
  }
  return out;
}

export function createNetworkForwarderCore(ports: ForwarderPorts): NetworkForwarderCore {
  const grants = new Map<string, Grant>();
  const open = new Set<Duplex>();

  const hold = (grant: Grant, socket: Duplex) => {
    grant.sockets.add(socket);
    open.add(socket);
    socket.once("close", () => { grant.sockets.delete(socket); open.delete(socket); });
  };

  /** The live grant a request carries; refused when it carries none. Its connection is held under it from here on. */
  const grantOf = (headers: IncomingHttpHeaders, client: Duplex): Grant => {
    const token = credentialOf(headers);
    const grant = token === undefined ? undefined : grants.get(token);
    if (!grant || grant.revoked) throw new Refused("credential");
    hold(grant, client);
    return grant;
  };

  const assertLive = (grant: Grant) => { if (grant.revoked) throw new Refused("credential"); };

  /** The first checked address that takes the connection, asked one after the other; the grant is checked again before each. */
  const connectTo = async (grant: Grant, addresses: readonly ForwarderAddress[], port: number): Promise<Socket> => {
    for (const target of addresses) {
      assertLive(grant);
      const socket = ports.dial(target, port);
      hold(grant, socket);
      const connected = await new Promise<boolean>(done => {
        socket.once("connect", () => done(true));
        socket.once("error", () => done(false));
      });
      if (connected) {
        if (grant.revoked) { socket.destroy(); throw new Refused("credential"); }
        return socket;
      }
      socket.destroy();
    }
    throw new Refused("connect");
  };

  const refuseRaw = (client: Duplex, reason: ForwarderRefusal) => {
    const [status, text] = STATUS[reason];
    const challenge = reason === "credential" ? 'Proxy-Authenticate: Basic realm="molis"\r\n' : "";
    if (client.writable) client.end(`HTTP/1.1 ${status} ${text}\r\n${challenge}Molis-Refusal: ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    else client.destroy();
  };

  const refuseResponse = (response: ServerResponse, reason: ForwarderRefusal) => {
    if (response.headersSent) { response.destroy(); return; }
    const [status] = STATUS[reason];
    response.writeHead(status, {
      [FORWARDER_REFUSAL_HEADER]: reason,
      connection: "close",
      "content-length": "0",
      ...(reason === "credential" ? { "proxy-authenticate": 'Basic realm="molis"' } : {}),
    });
    response.end();
  };

  const server = createServer();

  server.on("connect", (incoming: IncomingMessage, client: Duplex, head: Buffer) => {
    client.on("error", () => client.destroy());
    void (async () => {
      const grant = grantOf(incoming.headers, client);
      const { host, port } = connectTarget(incoming.url);
      const addresses = await checkedAddresses(host, ports);
      const upstream = await connectTo(grant, addresses, port);
      upstream.on("error", () => { upstream.destroy(); client.destroy(); });
      client.on("close", () => upstream.destroy());
      upstream.on("close", () => client.destroy());
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      client.pipe(upstream);
      upstream.pipe(client);
    })().catch(error => refuseRaw(client, error instanceof Refused ? error.reason : "connect"));
  });

  server.on("request", (incoming: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      const grant = grantOf(incoming.headers, incoming.socket);
      const { url, host, port } = absoluteTarget(incoming.url);
      const addresses = await checkedAddresses(host, ports);
      const upstream = await connectTo(grant, addresses, port);
      const outgoing = httpRequest({
        method: incoming.method,
        path: url.pathname + url.search,
        headers: { ...forwardedHeaders(incoming.headers), host: url.host, connection: "close" },
        createConnection: () => upstream,
      }, answer => {
        response.writeHead(answer.statusCode ?? 502, answer.statusMessage, forwardedHeaders(answer.headers));
        answer.pipe(response);
      });
      outgoing.on("error", () => { if (!response.headersSent) refuseResponse(response, "connect"); else response.destroy(); });
      incoming.pipe(outgoing);
    })().catch(error => refuseResponse(response, error instanceof Refused ? error.reason : "connect"));
  });

  // A plain request asking to switch protocols (a WebSocket by absolute URL) is not one this forwards; WebSockets go by CONNECT.
  server.on("upgrade", (_incoming: IncomingMessage, client: Duplex) => refuseRaw(client, "request"));
  server.on("clientError", (_error, client: Duplex) => client.destroy());

  return {
    server,
    issue() {
      const token = randomBytes(32).toString("base64url");
      grants.set(token, { sockets: new Set(), revoked: false });
      return token;
    },
    revoke(token) {
      const grant = grants.get(token);
      if (!grant) return;
      grants.delete(token);
      grant.revoked = true;
      for (const socket of grant.sockets) socket.destroy();
      grant.sockets.clear();
    },
    async close() {
      for (const grant of grants.values()) grant.revoked = true;
      grants.clear();
      for (const socket of open) socket.destroy();
      open.clear();
      await new Promise<void>(done => server.close(() => done()));
    },
  };
}
