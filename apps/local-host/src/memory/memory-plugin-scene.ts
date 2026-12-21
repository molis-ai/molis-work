import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { MemoryPluginScene } from "@molis-ai/molis-work-contracts/services/memory";
import { isPluginSceneName } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { SkillSceneChoice } from "@molis-ai/molis-work-contracts/services/skills";
import { matchLocale } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginNameWords, type PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { effectivePluginManifests, installedPluginDeclarations } from "../effective-plugin-manifests.js";
import { pluginManifestRevision } from "../plugin-manifest-changes.js";
import { onHeldHomeSqliteReleased, resolveHomeDirectory, scopedMolisWorkHome } from "@molis-ai/molis-work-storage";
import { declarationText, directoryWordResolver, hasHostUiText } from "../ui-text-provider.js";
import { DEFAULT_WEB_LOCALE } from "../web-locale.js";
import { activeLocale } from "@molis-ai/molis-work-host-base";

/** A caller may already hold the declaration of the exact installation it is invoking. */
export function pluginMemoryScene(pluginId: string | null | undefined, explicit?: MemoryPluginScene, projectId?: string | null, home?: string): MemoryPluginScene {
  if (explicit) return explicit;
  if (!pluginId) return "common";
  return effectivePluginManifests(projectId ?? null, home).find(manifest => manifest.plugin_uuid === pluginId)?.memory_scene ?? "common";
}

export function skillConsumerOf(pluginId: string, projectId?: string | null, home?: string): string {
  const scene = pluginMemoryScene(pluginId, undefined, projectId, home);
  return isPluginSceneName(scene) ? scene : "agent";
}

function sceneDirectory(home?: string) {
  const names = new Map<string, string>();
  for (const manifest of effectivePluginManifests(undefined, home)) {
    if (isPluginSceneName(manifest.memory_scene) && !names.has(manifest.memory_scene)) names.set(manifest.memory_scene, manifest.name);
  }
  // R8, directory data: plugin-declared scenes plus the platform's own two memory consumers.
  return { revision: pluginManifestRevision, names, taxonomy: Object.freeze([...names.keys()].sort().concat("assistant", "common")) };
}

const directories = new Map<string | undefined, ReturnType<typeof sceneDirectory>>();
onHeldHomeSqliteReleased(covers => {
  for (const key of directories.keys()) if (key && covers(key)) directories.delete(key);
});

function scenesFor(home = scopedMolisWorkHome()) {
  const key = home && resolveHomeDirectory(home);
  let directory = directories.get(key);
  if (directory?.revision !== pluginManifestRevision) directories.set(key, directory = sceneDirectory(key));
  return directory;
}

export const memorySceneTaxonomy = (home?: string): readonly string[] => scenesFor(home).taxonomy;
export function memorySceneChoices(home: string): Array<{ scene: string; name: string }> {
  const { names, taxonomy } = scenesFor(home);
  return taxonomy.filter(isPluginSceneName).map(scene => ({ scene, name: names.get(scene)! }));
}

/** One active plugin scene registered for Skill settings, authoring, import and replay in the current runtime scope. */
export interface ActiveSkillScene {
  readonly name: string;
  /** The author’s description of the work, used in a simulated trial. Only the name above is for display. */
  readonly summary: string;
  readonly scope: "home" | "project";
}

export interface ActiveSceneInstallation {
  readonly record: { readonly install_id: string; readonly plugin_id: string; readonly execution?: string; readonly state: string };
  readonly manifest?: PluginManifest;
  readonly scope: "home" | "project";
  readonly recoveryCode?: string;
  readonly readLocalePacks?: () => PluginTextReader | null;
}

/** Baseline active scenes from built-in plugins alone (used when no runtime installations snapshot is provided). */
export function builtinActiveSkillScenes(): ReadonlyMap<string, ActiveSkillScene> {
  return activeSkillScenePlugins([]);
}

/**
 * Active plugin scenes in a caller's scope (BL-skill-settings-installed-plugin-scenes): built-in plugins plus currently running,
 * healthy installed packages in the caller's scope (`home` or `home + project`). Disabled, uninstalled and recovery-failed plugins are
 * excluded immediately; built-in and Home declarations take precedence in naming.
 */
export function activeSkillScenePlugins(
  installations: readonly ActiveSceneInstallation[],
  locale?: string,
): ReadonlyMap<string, ActiveSkillScene> {
  const scenes = new Map<string, ActiveSkillScene>();
  const wordsOf = (manifest: PluginManifest, reader: PluginTextReader | null) => {
    if (!reader || !hasHostUiText()) return { name: manifest.name, summary: manifest.summary ?? "" };
    const matched = matchLocale(locale ?? activeLocale(), manifest.ui.locales?.available ?? [], reader.default || DEFAULT_WEB_LOCALE);
    const words = pluginNameWords(manifest, directoryWordResolver(reader, matched));
    return { name: words.name, summary: manifest.summary ?? "" };
  };
  for (const declaration of installedPluginDeclarations()) {
    const base = declaration.manifest;
    if (!base) continue;
    const scene = base.memory_scene;
    if (!isPluginSceneName(scene) || scenes.has(scene)) continue;
    // The running installation's words, else the package its installation runs (`declarationText`), the same for every plugin.
    const live = installations.find(item => item.record.plugin_id === base.plugin_uuid
      && item.record.state === "running" && !item.recoveryCode && item.manifest);
    const manifest = live?.manifest ?? base;
    const reader = live?.readLocalePacks?.() ?? declarationText(declaration);
    scenes.set(scene, { ...wordsOf(manifest, reader), scope: "home" });
  }
  const activeInstallations = installations
    .filter((item): item is ActiveSceneInstallation & { manifest: PluginManifest & { memory_scene: string } } => {
      const { record, manifest, recoveryCode } = item;
      if (record.state !== "running" || recoveryCode) return false;
      return Boolean(manifest && isPluginSceneName(manifest.memory_scene));
    })
    .sort((left, right) =>
      left.manifest.memory_scene.localeCompare(right.manifest.memory_scene)
      || (left.scope === "home" ? 0 : 1) - (right.scope === "home" ? 0 : 1)
      || left.record.plugin_id.localeCompare(right.record.plugin_id)
      || left.record.install_id.localeCompare(right.record.install_id));
  for (const item of activeInstallations) {
    const scene = item.manifest.memory_scene;
    if (scenes.has(scene)) continue;
    scenes.set(scene, { ...wordsOf(item.manifest, item.readLocalePacks?.() ?? null), scope: item.scope });
  }
  return scenes;
}

/** Serialized active scenes for Skill settings, capability pack reports, and install/import previews. */
export function skillSceneChoicesOf(scenes: ReadonlyMap<string, ActiveSkillScene>): SkillSceneChoice[] {
  return [...scenes.entries()].map(([scene, info]) => ({
    scene,
    name: info.name.trim() || scene,
    scope: info.scope,
  }));
}

/** Whether `applies_to` targets the Assistant, everyone (`both`), an active plugin scene in scope, or the declaring package's own `memory_scene`. */
export function skillAudienceActive(appliesTo: unknown, scenes: ReadonlyMap<string, ActiveSkillScene>, own?: unknown): boolean {
  if (appliesTo === "assistant" || appliesTo === "both") return true;
  if (!isPluginSceneName(appliesTo)) return false;
  return appliesTo === own || scenes.has(appliesTo);
}
