import { createRuntime } from "@prologue/sdk";
import { createNodeHost, DEVELOPMENT_PACKAGE_HOSTS, type NodeHostOptions } from "@prologue/sdk/node";
import { commandBoundary } from "./command-boundary.js";

// Reached only through the package's testing entry (`testing.ts`), never from the Host's own code.
/**
 * For the sandbox isolation test only: a Node Host with exactly this boundary and a Runtime that may write its workspace, so the test
 * runs real commands through the same parameters the Agent Host gives Prologue. `beforeCommandDispatch` lets a test act right before
 * each launch, after the sandbox listed what to hide.
 */
export async function openCommandBoundary(storageRoot: string, { beforeCommandDispatch, ...options }: Pick<NodeHostOptions, "beforeCommandDispatch">
  & { readonly commandLocalPorts?: () => boolean; readonly privatePaths?: () => readonly string[] } = {}) {
  const host = createNodeHost({ storageRoot, ...commandBoundary(storageRoot, { commandHosts: DEVELOPMENT_PACKAGE_HOSTS, ...options }),
    ...(beforeCommandDispatch ? { beforeCommandDispatch } : {}) });
  const runtime = await createRuntime({ app: { appId: "molis-work.command-boundary", appVersion: "0.0.0" }, host, preset: "local-agent", posture: { sandbox: "workspace-write" } });
  return { host, runtime };
}
