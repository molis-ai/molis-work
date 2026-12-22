import { randomInt } from 'node:crypto';
import net from 'node:net';

// Below the ranges the system hands out for port 0 and for outgoing connections (Linux 32768-60999, macOS 49152-65535).
const FIRST_PORT = 20_000, PORT_COUNT = 10_000;

async function holdPort() {
  for (let attempt = 1; ; attempt++) {
    const holder = net.createServer();
    try {
      await new Promise((resolve, reject) => { holder.once('error', reject); holder.listen(randomInt(FIRST_PORT, FIRST_PORT + PORT_COUNT), '127.0.0.1', resolve); });
      return holder;
    } catch (error) {
      if (error.code !== 'EADDRINUSE' || attempt === 20) throw error;
    }
  }
}

/**
 * A loopback port for an origin that has to be known before its server exists (the Auth seed and the account environment name it).
 * Prefer listening on port 0 and reading the address back when nothing needs the port earlier.
 *
 * The port stays bound by a placeholder until the real server takes it. It is also one the system never hands out by itself, so it
 * stays free where no placeholder can hold it: while a child process starts, and between closing a server and listening again.
 */
export async function reserveLoopbackPort() {
  const holder = await holdPort();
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
    /** Hands the port to `server`: the placeholder lets go of it and the server binds it in the same turn. Call it again to reopen. */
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
