import { matchDeclaredPageRoute, type DeclaredPageRouteMatch } from "@molis-ai/molis-work-plugin-sdk";
import { effectivePluginManifests, projectKeyOf } from "./effective-plugin-manifests.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";

export interface ProjectPageRoute extends DeclaredPageRouteMatch {
  readonly manifest: PluginManifest;
  readonly project_plugin_id: string;
}

/**
 * The page route some plugin declares (`ui.page_routes`, T-116 / PG-060) that answers this request, with the parameters it declares
 * and nothing else of the request. One matcher over every registered plugin's Manifest; the Host knows no plugin by name for it, and
 * a plugin reads what its own route means. The project's scope is already off `url.pathname`.
 */
export function matchPageRoute(url: URL, projectId: string, home?: string): ProjectPageRoute | null {
  const manifests = effectivePluginManifests(projectId, home);
  const match = matchDeclaredPageRoute(manifests, url.pathname, url.searchParams);
  if (!match) return null;
  const manifest = manifests.find(item => item.plugin_uuid === match.plugin_id)!;
  return { ...match, manifest, project_plugin_id: projectKeyOf(manifest) };
}
