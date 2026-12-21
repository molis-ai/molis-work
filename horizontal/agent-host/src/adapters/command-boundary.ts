import { createRuntime } from "@prologue/sdk";
import { createNodeHost, DEVELOPMENT_PACKAGE_HOSTS } from "@prologue/sdk/node";
import { commandCaches } from "./command-caches.js";
import { resolveModelHostname } from "./node-model-dns.js";

/**
 * How this Host's commands reach the disk and the network, given to the Node Host once (65-0). Commands run in the system sandbox
 * without network unless a command asks for it (`grants.network`, reviewed like any command); one that does reaches only the common
 * development package sources (decision 98 ④), through the Host's CONNECT relay and the same address check as model calls, fake-IP
 * proxy addresses resolved by `resolveModelHostname`. A command reads and runs the whole disk except protected files, and beyond its
 * workspace and temporary directory writes only the package managers' caches (decision 99 ⑧). The person's switch and rules come
 * with 115-2.
 */
export function commandBoundary(storageRoot: string, env: NodeJS.ProcessEnv = process.env) {
  return {
    resolveHost: resolveModelHostname,
    network: { env, commandHosts: DEVELOPMENT_PACKAGE_HOSTS },
    ...commandCaches({ path: env.PATH, storageRoot }),
  };
}

/**
 * For the sandbox isolation test only: a Node Host with exactly this boundary and a Runtime that may write its workspace, so the test
 * runs real commands through the same parameters the Agent Host gives Prologue.
 */
export async function openCommandBoundary(storageRoot: string) {
  const host = createNodeHost({ storageRoot, ...commandBoundary(storageRoot) });
  const runtime = await createRuntime({ app: { appId: "molis-work.command-boundary", appVersion: "0.0.0" }, host, preset: "local-agent", posture: { sandbox: "workspace-write" } });
  return { host, runtime };
}
