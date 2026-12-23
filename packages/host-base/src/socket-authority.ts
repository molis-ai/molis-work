import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { loopbackHost } from "@molis-ai/molis-work-contracts/platform/loopback";
import { webSocketAuthority } from "./web-sessions.js";

/** What binding a socket's authority needs from the socket: close it when the session is revoked, and stop listening when it closes. */
export interface AuthoritySocket {
  close(): void;
  once(event: "close", listener: () => void): unknown;
  /** A WebSocket's state (2 closing, 3 closed): a socket already closing holds no session open. */
  readonly readyState?: number;
}

/** The request the authority reads: the headers the page session and the control token live in. */
interface AuthorityRequest {
  readonly headers: IncomingMessage["headers"];
}

/** The one authority handle the three page channels (pty, browser, computer) bind their socket to. */
export type SocketAuthority = NonNullable<ReturnType<typeof webSocketAuthority>>;

/**
 * Close the socket when the authority's session is revoked, and remove that listener again when the socket closes first.
 * The same pairing every page channel needs (S-28/S-41); `snapshot` never keeps the listener after the socket is gone.
 */
export function bindSocketAuthority(authority: SocketAuthority, socket: AuthoritySocket): void {
  const close = () => socket.close();
  authority.signal?.addEventListener("abort", close, { once: true });
  socket.once("close", () => authority.signal?.removeEventListener("abort", close));
}

/**
 * Bind one WebSocket connection to the control-token authority: `proof` is the token the client sends as its first message,
 * checked by the same `webSocketAuthority` the page session uses. `null` means the proof was refused and the caller closes
 * the socket with its own error message; a returned authority also closes the socket if its session is revoked later.
 */
export function bindWebSocketAuthority(request: AuthorityRequest, controlToken: string, proof: unknown, socket: AuthoritySocket): SocketAuthority | null {
  const authority = webSocketAuthority(request as IncomingMessage, controlToken, proof);
  if (!authority) return null;
  bindSocketAuthority(authority, socket);
  // An open page socket keeps its sessions from expiring until it closes (S-web-sessions, S-account-refresh).
  authority.hold?.(socket);
  return authority;
}

/** Takes an upgrade that is its own and says so; `false` leaves the raw socket to the next one. */
export type UpgradeHandler = (request: IncomingMessage, socket: Duplex, head: Buffer) => boolean;

function refuseUpgrade(socket: Duplex, status: "400 Bad Request" | "403 Forbidden" | "404 Not Found"): void {
  socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

/** The path an upgrade asks for, or `null` when the address is none (`//[::1`). */
export function upgradePath(request: IncomingMessage): string | null {
  const address = request.url ?? "/";
  return URL.canParse(address, "http://127.0.0.1") ? new URL(address, "http://127.0.0.1").pathname : null;
}

/** The page's own origin, on a name of this machine; a client that sends no Origin is not a browser page and still has to authenticate. */
function fromOwnOrigin(request: IncomingMessage): boolean {
  const host = loopbackHost(request.headers.host);
  if (!host) return false;
  const { origin } = request.headers;
  return origin === undefined || (URL.canParse(origin) && new URL(origin).protocol === "http:" && new URL(origin).host === host);
}

/**
 * The one entry of every WebSocket upgrade a Host listener receives. Node takes its own listeners off a socket it hands over for an upgrade,
 * and an `error` nobody listens for ends the process, so the raw socket is held from this first moment, through whatever `accept` waits for.
 * Then the one Host and Origin check (S-04). An address that is none is answered 400, one `accept` does not claim 404; an upgrade it fails on is closed.
 */
export function receiveUpgrades(server: Server, accept: (...upgrade: Parameters<UpgradeHandler>) => boolean | Promise<boolean>): void {
  server.on("upgrade", (request, socket, head) => {
    socket.on("error", () => socket.destroy());
    if (!fromOwnOrigin(request)) { refuseUpgrade(socket, "403 Forbidden"); return; }
    if (upgradePath(request) === null) { refuseUpgrade(socket, "400 Bad Request"); return; }
    void (async () => accept(request, socket, head))().then(claimed => { if (!claimed) refuseUpgrade(socket, "404 Not Found"); }, () => socket.destroy());
  });
}
