import net from 'node:net';

/**
 * A loopback port for a product origin that has to be known before its server exists (the Auth seed and the account environment
 * name it). The port stays bound by a placeholder until the real server takes it: a port that was only probed and let go is free
 * for the system to hand to any outgoing connection while the Auth runtime starts, and the later listen then fails with EADDRINUSE.
 */
export async function reserveLoopbackPort() {
  const holder = net.createServer();
  await new Promise((resolve, reject) => { holder.once('error', reject); holder.listen(0, '127.0.0.1', resolve); });
  const { port } = holder.address();
  let held = true;
  const release = async () => {
    if (!held) return;
    held = false;
    await new Promise(resolve => holder.close(resolve));
  };
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    /** Hands the port to `server`: the placeholder lets go of it and the server binds it in the same turn. */
    async listen(server) {
      await release();
      await new Promise((resolve, reject) => {
        const failed = error => reject(error);
        server.once('error', failed);
        server.listen(port, '127.0.0.1', () => { server.off('error', failed); resolve(); });
      });
    },
    release,
  };
}
