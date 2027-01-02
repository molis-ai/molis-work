import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

/** What happens to one request: `answer` is damaged on its way back, `request` on its way there, `reset` has the connection reset before any answer. */
export type Damage = "answer" | "request" | "reset";

/**
 * A model service over real TLS, reached through a relay that flips one byte of an encrypted record. `damage` says what happens to each
 * request in turn; past its end requests go through untouched. `connections` counts what reached the relay, one per send (nothing is kept alive).
 */
export async function damagedTlsModel(t: TestContext, damage: readonly Damage[], respond: (response: ServerResponse) => void) {
  const directory = mkdtempSync(join(tmpdir(), "damaged-tls-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "key.pem", "-out", "cert.pem", "-days", "1",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"], { cwd: directory, stdio: "ignore" });
  const caFile = join(directory, "cert.pem");
  const relayed = new Map<number, { spoilAnswer: boolean; client: Socket }>(), sockets = new Set<Socket>();
  let connections = 0, answered = 0;
  const service = createHttpsServer({ key: readFileSync(join(directory, "key.pem")), cert: readFileSync(caFile) }, async (request, response) => {
    request.resume();
    await once(request, "end");
    const relay = relayed.get(request.socket.remotePort!)!, what = damage[answered++];
    if (what === "reset") { relay.client.resetAndDestroy(); return; }
    relay.spoilAnswer = what === "answer";
    response.setHeader("connection", "close");
    respond(response);
  });
  service.on("tlsClientError", () => {});
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  const flip = (bytes: Buffer, at: number) => { const spoiled = Buffer.from(bytes); spoiled[at]! ^= 0xff; return spoiled; };
  const relay = createServer(client => {
    const turn = connections++;
    const upstream = connect((service.address() as AddressInfo).port, "127.0.0.1");
    for (const socket of [client, upstream]) { sockets.add(socket); socket.on("error", () => {}); socket.on("close", () => { sockets.delete(socket); client.destroy(); upstream.destroy(); }); }
    const state = { spoilAnswer: false, client };
    let spoilRequest = damage[turn] === "request";
    upstream.on("connect", () => relayed.set(upstream.localPort!, state));
    // Only the opening hello starts with 0x16. What the client sends next ends with its request, and the last byte of a record belongs to its check.
    client.on("data", bytes => { const spoil = spoilRequest && bytes[0] !== 0x16; if (spoil) { spoilRequest = false; answered++; } upstream.write(spoil ? flip(bytes, bytes.length - 1) : bytes); });
    // Byte 5 is the first one after the header of the first record, so nothing of the answer is readable.
    upstream.on("data", bytes => { const spoil = state.spoilAnswer; state.spoilAnswer = false; client.write(spoil ? flip(bytes, 5) : bytes); });
  });
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    service.closeAllConnections();
    await Promise.all([relay, service].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  });
  return { caFile, endpoint: `https://127.0.0.1:${(relay.address() as AddressInfo).port}/v1/messages`, get connections() { return connections; } };
}
