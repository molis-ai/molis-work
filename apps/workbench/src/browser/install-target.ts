import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { enablePlugin } from "./browser-utils.js";

export interface InstallSpace { project_id: string; display_name: string; canManagePlugins: boolean }

export const installApi = (space: string) => <T = unknown>(path: string, body?: object, signal?: AbortSignal) =>
  molisWorkRequest<T>("/projects/" + encodeURIComponent(space) + "/api/plugin-trust" + path, { body, ...(signal ? { signal } : {}) });

/** A disabled installation has its own guarded switch. A non-member uses the market's revision-checked add. */
export async function turnOnDependency(space: string, plugin_id: string) {
  const api = installApi(space);
  const { plugins } = await api<{ plugins: ProjectPluginInstalledView[] }>("/overview");
  const row = plugins.find(item => item.plugin_id === plugin_id);
  if (row?.state !== "disabled") return enablePlugin(space, plugin_id);
  const { install_id, installation_generation, manifest_digest } = row;
  await api("/installed/enable", { plugin_id, expected_installation: { scope: "project", install_id, installation_generation, manifest_digest } });
}

/** Only the package crosses the handoff. Settings checks it again, in the space the person chooses. */
export const HANDED_PACKAGE_KEY = "molis-work:kit-package";
export function offerPackage(content: string) {
  try {
    sessionStorage.setItem(HANDED_PACKAGE_KEY, content);
    return true;
  } catch { return false; }
}
