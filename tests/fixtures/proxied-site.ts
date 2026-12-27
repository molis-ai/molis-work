import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttp, type RequestListener, type Server } from "node:http";
import { createServer as createHttps } from "node:https";
import { connect, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import tls from "node:tls";
import { isolateProxyEnvironment } from "./source-network.js";

export const listen = (server: Pick<Server, "listen">) => new Promise<void>(resolve => { server.listen(0, "127.0.0.1", resolve); });
const portOf = (server: Server) => (server.address() as AddressInfo).port;

/** A TLS site that this process trusts, standing in for `host`. It is reached through `computerProxy`. */
export async function trustedSite(host: string, answer: RequestListener) {
  const directory = mkdtempSync(join(tmpdir(), "trusted-site-")), file = (name: string) => join(directory, name), defaults = tls.getCACertificates("default");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", file("key"), "-out", file("cert"), "-days", "1", "-subj", `/CN=${host}`, "-addext", `subjectAltName=DNS:${host}`], { stdio: "ignore" });
  const key = readFileSync(file("key")), cert = readFileSync(file("cert"), "utf8"), server = createHttps({ key, cert }, answer);
  rmSync(directory, { recursive: true });
  tls.setDefaultCACertificates([...defaults, cert]);
  await listen(server);
  return { server, port: portOf(server), close() { server.closeAllConnections(); server.close(); tls.setDefaultCACertificates(defaults); } };
}

/** The proxy this computer goes through: it notes where it was asked to go and, unless told otherwise, leads to the stand-in. */
export async function computerProxy(t: TestContext, site: { readonly port: number }, answer: (tunnel: Socket, open: () => void) => void = (_tunnel, open) => open()) {
  const through: string[] = [], sockets = new Set<Socket>(), server = createHttp((request, response) => { through.push(`plain ${request.url}`); response.end("proxied"); });
  server.on("connection", socket => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
  server.on("connect", (request, socket: Socket) => {
    through.push(request.url!);
    socket.on("error", () => undefined);
    answer(socket, () => {
      const target = connect(site.port, "127.0.0.1", () => { socket.write("HTTP/1.1 200 OK\r\n\r\n"); target.pipe(socket); socket.pipe(target); });
      target.on("error", () => socket.destroy());
      socket.once("close", () => target.destroy());
    });
  });
  await listen(server);
  t.after(() => { for (const socket of sockets) socket.destroy(); server.close(); });
  const url = `http://127.0.0.1:${portOf(server)}`;
  isolateProxyEnvironment(t, url);
  return { through, url, open: () => sockets.size };
}
