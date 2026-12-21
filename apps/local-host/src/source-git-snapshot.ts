import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
import { checkedAddress } from "@molis-ai/molis-work-host-base";
import { GIT, spawnVcsProcess, vcsEnvironment } from "./plugin-vcs-service.js";

export type SnapshotGit = (directory: string, args: readonly string[], signal: AbortSignal, resolve: string) => Promise<string>;
const OUTPUT_LIMIT = 16 * 1024 * 1024;
const REVISION = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

const hostGit: SnapshotGit = async (directory, args, signal, resolve) => {
  const env = vcsEnvironment(process.env, { ceiling: directory, configuration: [
    ["core.hooksPath", "/dev/null"], ["http.followRedirects", "false"], ["fetch.recurseSubmodules", "false"],
    ["http.curloptResolve", resolve], ["protocol.allow", "never"], ["protocol.https.allow", "always"],
  ] });
  const result = await spawnVcsProcess({ program: GIT, argv: ["-C", directory, ...args], cwd: directory, purpose: "probe",
    env, signal, output_limit: OUTPUT_LIMIT });
  if (result.exit_code !== 0) throw new Error("Repository read failed");
  return result.stdout;
};

/** Each pull owns its bare directory. No checkout, shared FETCH_HEAD, or caller-selected revision. */
export function gitSnapshot(home: string, url: URL, call: Pick<ConnectorCallControl, "current" | "beforeEffect" | "signal">, git = hostGit) {
  let directory: string, resolve: string;
  let creating: Promise<string> | undefined;
  let pending: Promise<string> | undefined;
  async function run(...args: string[]) {
    await call.beforeEffect();
    call.current();
    if (pending) throw new Error("Another snapshot operation is running");
    try {
      pending = git(directory, args, call.signal, resolve);
      const output = await pending;
      call.current();
      return output;
    } finally { pending = undefined; }
  }
  return {
    async snapshot() {
      await call.beforeEffect();
      const { address, family } = await checkedAddress(url.hostname, call.signal);
      call.current();
      resolve = url.hostname + ":" + (url.port || "443") + ":" + (family === 6 ? "[" + address + "]" : address);
      const root = join(home, "cache", "temp");
      creating = mkdir(root, { recursive: true }).then(() => mkdtemp(join(root, "source-")));
      directory = await creating;
      await run("init", "--bare", "--template=");
      await run("fetch", "--depth=1", "--no-tags", url.href, "main");
      const revision = (await run("rev-parse", "FETCH_HEAD")).trim();
      if (!REVISION.test(revision)) throw new Error("Invalid snapshot revision");
      const files = new Map<string, number>();
      for (const row of (await run("ls-tree", "-rlz", revision)).split("\0")) {
        const match = /^100(?:644|755) blob [0-9a-f]+ +(\d+)\t(.+)$/u.exec(row);
        if (match) files.set(match[2]!, Number(match[1]));
      }
      return { revision, async readText(name: string) {
        call.current();
        if (typeof name !== "string" || !files.has(name) || name.includes("\\") || name.split("/").some(part => !part || part === "." || part === "..")) {
          throw new Error("Expected a regular file in this snapshot");
        }
        if (files.get(name)! > OUTPUT_LIMIT) throw new Error("Snapshot file too large");
        return run("cat-file", "blob", revision + ":" + name);
      } };
    },
    async close() {
      await pending?.catch(() => undefined);
      const directory = await creating?.catch(() => undefined);
      if (directory) await rm(directory, { recursive: true, force: true });
    },
  };
}
