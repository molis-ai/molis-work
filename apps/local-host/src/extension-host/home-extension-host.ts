/**
 * The Home's one ExtensionHost: every installed plugin's code in this Home runs in it, one worker per running instance. It is started on
 * the first plugin that needs it, confined to read only its own code and the Home's installed packages (`plugin-packages/`), and ended
 * with the Host that owns the Home.
 */
import { join, resolve } from "node:path";
import { ExtensionHost } from "./extension-host.js";
import { assertCodeRoots, extensionHostCodeRoots, extensionHostLaunch } from "./launch.js";

const hosts = new Map<string, Promise<ExtensionHost>>();

export function homeExtensionHost(homeDirectory: string): Promise<ExtensionHost> {
  const home = resolve(homeDirectory);
  const existing = hosts.get(home);
  if (existing) return existing;
  const started = (async () => {
    const roots = assertCodeRoots(extensionHostCodeRoots(home), { home, allowedInHome: [join(home, "plugin-packages")] });
    return new ExtensionHost({ launch: await extensionHostLaunch(roots) });
  })();
  hosts.set(home, started);
  // A launch that failed (another platform than macOS) is tried again on the next use, not remembered.
  started.catch(() => { if (hosts.get(home) === started) hosts.delete(home); });
  return started;
}

/** End the Home's ExtensionHost, when one was started: its plugins' workers end with it. */
export async function closeHomeExtensionHost(homeDirectory: string): Promise<void> {
  const home = resolve(homeDirectory), started = hosts.get(home);
  if (!started) return;
  hosts.delete(home);
  const host = await started.catch(() => undefined);
  await host?.stop();
}
