/** Relay the sandbox's loopback connections to the Host forwarder's Unix socket. The forwarder checks requests and credentials. */
import { once } from "node:events";
import { connect, createServer, type AddressInfo } from "node:net";
import { LOOPBACK_BIND_HOST } from "@molis-ai/molis-work-contracts/platform/loopback";

export async function startForwarderRelay(socketPath: string) {
  const server = createServer(client => {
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
