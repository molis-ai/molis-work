import { execFileSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";

/** Repositories under `root` served by Git's own http backend on this computer, so a remote has an address that names a repository and a push lands. */
export async function gitHttpServer(t: TestContext, root: string) {
  const server = createServer((request, response) => {
    const { pathname, search } = new URL(request.url!, "http://localhost");
    const backend = spawn("git", ["http-backend"], { env: { ...process.env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: "1", REQUEST_METHOD: request.method, PATH_INFO: pathname, QUERY_STRING: search.slice(1),
      CONTENT_TYPE: request.headers["content-type"] ?? "", REMOTE_USER: "test", REMOTE_ADDR: "127.0.0.1", ...(request.headers["content-encoding"] ? { HTTP_CONTENT_ENCODING: String(request.headers["content-encoding"]) } : {}) } });
    request.pipe(backend.stdin);
    const parts: Buffer[] = [];
    backend.stdout.on("data", part => parts.push(part));
    backend.on("close", () => {
      const all = Buffer.concat(parts), end = all.indexOf("\r\n\r\n");
      const heads = all.subarray(0, end).toString().split("\r\n").map(line => line.split(/:\s*/u) as [string, string]);
      response.writeHead(Number(heads.find(([name]) => name === "Status")?.[1]?.slice(0, 3) ?? 200), Object.fromEntries(heads.filter(([name]) => name !== "Status")));
      response.end(all.subarray(end + 4));
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    /** A bare repository `owner/name`, by its address and with what its branch holds. */
    repository(name: string) {
      const path = join(root, `${name}.git`);
      mkdirSync(dirname(path), { recursive: true });
      execFileSync("git", ["init", "-q", "--bare", "-b", "main", path]);
      return { url: `${origin}/${name}.git`, key: `${origin}/${name}`, head: () => { try { return execFileSync("git", ["-C", path, "rev-parse", "main"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } } };
    },
  };
}
