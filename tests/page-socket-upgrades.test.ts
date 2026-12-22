import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { WebSocket } from "ws";
import { BROWSER_SOCKET_PATH } from "@molis-ai/molis-work-contracts/services/browser";
import { COMPUTER_SOCKET_PATH } from "@molis-ai/molis-work-contracts/services/computer";
import { createSingleHomeTestWebServer } from "./fixtures/local-web-core.js";

/*
 * The one entry the page sockets (`/pty`, `/browser`, `/computer`) share (audit 2026-12-21, F1 and F2): what goes wrong on one connection
 * ends that connection. An `error` nobody listens for ends the process instead, and with it every project's running work; here it would
 * fail this test file.
 */

const TOKEN = "page-socket-upgrades-control-token-0123456789";

async function startHost(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "page-socket-upgrades-"));
  const server = createSingleHomeTestWebServer({ homeDirectory: home, controlToken: TOKEN });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const clients = new Set<{ destroy(): void }>();
  // An upgraded or abandoned connection is no longer the HTTP server's: its close would wait for them for ever.
  server.on("connection", connection => { clients.add(connection); });
  t.after(async () => {
    for (const client of clients) client.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  });
  return { port, clients };
}
type Host = Awaited<ReturnType<typeof startHost>>;

/** A signed-in page socket. */
async function connect(host: Host, path: string): Promise<WebSocket> {
  const socket = new WebSocket(`ws://127.0.0.1:${host.port}${path}`, { origin: `http://127.0.0.1:${host.port}` });
  host.clients.add({ destroy: () => socket.terminate() });
  await new Promise<void>((resolve, reject) => { socket.once("open", () => resolve()); socket.once("error", reject); });
  const first = new Promise<Record<string, unknown>>(resolve => { socket.once("message", raw => resolve(JSON.parse(String(raw)))); });
  socket.send(JSON.stringify({ type: "auth", token: TOKEN }));
  assert.equal((await first).type, "ready");
  return socket;
}

/** An upgrade request written by hand, and everything the host answers until it closes the connection. */
function upgrade(host: Host, path: string, headers: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(host.port, "127.0.0.1"), chunks: Buffer[] = [];
    host.clients.add(socket);
    socket.once("connect", () => {
      const lines = Object.entries({ Host: `127.0.0.1:${host.port}`, Connection: "Upgrade", Upgrade: "websocket",
        "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", ...headers }).map(([name, value]) => `${name}: ${value}`);
      socket.write(`GET ${path} HTTP/1.1\r\n${lines.join("\r\n")}\r\n\r\n`);
    });
    socket.on("data", chunk => chunks.push(chunk));
    socket.setTimeout(5_000, () => { socket.destroy(); reject(new Error(`${path}: the host neither answered nor closed the upgrade`)); });
    socket.once("error", reject);
    socket.once("close", () => resolve(Buffer.concat(chunks).toString("latin1")));
  });
}

for (const path of ["/pty", BROWSER_SOCKET_PATH, COMPUTER_SOCKET_PATH]) {
  test(`F1: a message over the limit on ${path} ends that connection only`, { timeout: 60_000 }, async t => {
    const host = await startHost(t);
    const other = await connect(host, path), pasting = await connect(host, path);
    const closed = new Promise<number>(resolve => pasting.once("close", code => resolve(code)));
    pasting.send(JSON.stringify({ type: "text", text: "x".repeat(1_100_000) }));
    assert.equal(await closed, 1009, "the oversize message is refused as too big");
    assert.equal(other.readyState, WebSocket.OPEN, "another connection stays open");
    const pong = new Promise<void>(resolve => other.once("pong", () => resolve()));
    other.ping(); await pong;
    await connect(host, path);
  });
}

test("F2: an upgrade no socket claims is answered 404 and closed, and a foreign page's is refused before that", { timeout: 60_000 }, async t => {
  const host = await startHost(t);
  assert.match(await upgrade(host, "/no-such-socket"), /^HTTP\/1\.1 404 Not Found\r\n/u);
  assert.match(await upgrade(host, "/no-such-socket", { Origin: "http://evil.example" }), /^HTTP\/1\.1 403 Forbidden\r\n/u);
  await connect(host, "/pty");
});
