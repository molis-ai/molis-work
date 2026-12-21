import { type Dirent, existsSync, readdirSync } from "node:fs";
import { basename } from "node:path";
import {
  assertWorkEventWindow, defineWorkEventsAction, LOCAL_PERSON_ACTOR_ID, withinWorkEventWindow,
  type WorkEventCollection, type WorkEventWindow,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isPluginSceneName } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { AgentMemorySourceRef, AgentMemorySourceSnapshot, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { personalInputText } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { MEMORY_READ_PERMISSION, type MemoryItem, type MemoryPluginScene } from "@molis-ai/molis-work-contracts/services/memory";
import type { SkillSceneChoice } from "@molis-ai/molis-work-contracts/services/skills";
import { matchLocale, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  defaultPrefs, hasMemoryLedger, initializeMemoryForgetting, inspectMemoryForgetting, isCompletePrefs,
  memoryErrors, openMemoryLedger, savePreferenceLayer,
} from "@molis-ai/molis-work-service-memory";
import {
  acquireStorageOwner, hasOnlyStorageOwnerFiles, hasStorageBusinessFiles, onHeldHomeSqliteReleased,
  readStorageSpace, resolveHomeDirectory, scopedMolisWorkHome, type StorageOwner,
} from "@molis-ai/molis-work-storage";
import { pluginNameWords, type PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { agentRuntimeDirectory } from "../agent-runtime-paths.js";
import { effectivePluginManifests, installedPluginDeclarations } from "../effective-plugin-manifests.js";
import { pluginManifestRevision } from "../plugin-manifest-changes.js";
import { declarationText, directoryWordResolver, hasHostUiText } from "../ui-text-provider.js";
import { activeLocale, DEFAULT_WEB_LOCALE } from "../web-locale.js";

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

// --- Memory Home initialization ---

function homeBusinessEntries(home: string): string[] {
  return readdirSync(home).filter(entry => entry !== "storage-space.json" || readStorageSpace(home) === null);
}

/** Early ownership adds only technical files; an SDK entry, unknown file or existing ledger never becomes fresh. */
export function freshMemoryHome(home: string, owner: StorageOwner | undefined): boolean {
  if (!existsSync(home)) return true;
  const entries = homeBusinessEntries(home);
  if (entries.length === 0) return true;
  const runtime = agentRuntimeDirectory(home);
  return owner !== undefined && entries.length === 1 && entries[0] === basename(runtime) && hasOnlyStorageOwnerFiles(runtime, owner);
}

function preparePreferences(home: string, newHome: boolean, owner?: StorageOwner, ownsInstallDirectories?: (entries: readonly Dirent[]) => boolean): boolean {
  if (newHome) {
    const held = owner ?? acquireStorageOwner(agentRuntimeDirectory(home));
    try { initializeMemoryForgetting({ homeDirectory: home, storageOwner: held, assertCurrent() {} }, ownsInstallDirectories); }
    finally { if (!owner) held.release(); }
  } else {
    inspectMemoryForgetting(home);
  }
  const ledger = openMemoryLedger({ homeDirectory: home });
  let initialized = false;
  try {
    if (newHome) ledger.transaction(() => {
      // A concurrent supported entry may have initialized the same fresh Home first; never overwrite its choice.
      if (ledger.prefs(LOCAL_PERSON_ACTOR_ID, "personal") || ledger.prefs(LOCAL_PERSON_ACTOR_ID, "project-default")) return;
      savePreferenceLayer(ledger, LOCAL_PERSON_ACTOR_ID, "personal", defaultPrefs("personal", "reviewed"), false);
      savePreferenceLayer(ledger, LOCAL_PERSON_ACTOR_ID, "project-default", defaultPrefs("project", "reviewed"), false);
      initialized = true;
    });
    if (!isCompletePrefs(ledger.prefs(LOCAL_PERSON_ACTOR_ID, "personal"))
      || !isCompletePrefs(ledger.prefs(LOCAL_PERSON_ACTOR_ID, "project-default"))) {
      throw memoryErrors.unavailable("Home lacks complete memory settings", { key: "common.error.unavailable" });
    }
    return initialized;
  } finally { ledger.close(); }
}

/** Reject an obviously invalid Home without creating owner files; initialization still requires the locked checks below. */
export function preflightMemoryHome(home: string): void {
  if (hasMemoryLedger(home) || !existsSync(home)) return;
  const runtime = agentRuntimeDirectory(home);
  if (homeBusinessEntries(home).some(entry => entry !== basename(runtime)) || hasStorageBusinessFiles(runtime)) {
    throw memoryErrors.unavailable("Nonempty Home lacks a memory ledger", { key: "common.error.unavailable" });
  }
}

/** Initialize only a fresh Home's complete product prefs; an existing ledger must already contain current prefs. */
export function prepareMemoryHome(home: string, owner?: StorageOwner): boolean {
  const hasLedger = hasMemoryLedger(home);
  const newHome = !hasLedger && freshMemoryHome(home, owner);
  if (!hasLedger && !newHome) throw memoryErrors.unavailable("Nonempty Home lacks a memory ledger", { key: "common.error.unavailable" });
  return preparePreferences(home, newHome, owner);
}

/** An installer can leave its program files in place across a failed first start.
 * Only it has the validated installation pair. Normal Host opens keep the stricter preflight. */
export function prepareMemoryForInstall(home: string, ownsInstallDirectories: (entries: readonly Dirent[]) => boolean): boolean {
  // Acquiring and releasing storage ownership leaves its lock behind, even when
  // the locked recheck rejected an interrupted first install. Only storage can
  // classify those files. initializeMemoryForgetting repeats the check under lock.
  const runtime = agentRuntimeDirectory(home);
  const entries = readdirSync(home, { withFileTypes: true });
  const remaining = entries.filter(entry => entry.name !== basename(runtime) || !entry.isDirectory());
  if (!ownsInstallDirectories(remaining)) return false;
  if (remaining.length !== entries.length && (hasStorageBusinessFiles(runtime) || !readdirSync(runtime).length)) return false;
  return preparePreferences(home, true, undefined, ownsInstallDirectories);
}

// --- Memory source identity ---

/** An original's identity never changes with its consuming Run, Work, queue job or retry. */
export interface MemoryInputIdentity { actor_id: string; session_id: string; kind: "original" | "supplement"; input_id: string }
const INPUT_SOURCE_PREFIX = "molis-input:1:";

export function memoryInputSource(identity: MemoryInputIdentity): AgentMemorySourceRef {
  return { event_id: INPUT_SOURCE_PREFIX + JSON.stringify([identity.actor_id, identity.session_id, identity.kind, identity.input_id]), version: "1" };
}

export function readMemoryInputSource(ref: AgentMemorySourceRef): MemoryInputIdentity | undefined {
  if (ref.version !== "1" || !ref.event_id.startsWith(INPUT_SOURCE_PREFIX) || ref.event_id.length > 1000) return undefined;
  let fields: unknown;
  try { fields = JSON.parse(ref.event_id.slice(INPUT_SOURCE_PREFIX.length)); } catch { return undefined; }
  if (!Array.isArray(fields) || fields.length !== 4 || !fields.every(value => typeof value === "string" && value.length > 0 && value.length <= 200)
    || !["original", "supplement"].includes(fields[2])) return undefined;
  const identity: MemoryInputIdentity = { actor_id: fields[0], session_id: fields[1], kind: fields[2], input_id: fields[3] };
  return memoryInputSource(identity).event_id === ref.event_id ? identity : undefined;
}

/** Candidate material is a projection of owner facts; SourcePort still rereads each reference at commit. */
export function memoryInputSnapshots(actorId: string, views: readonly AgentRunView[]): AgentMemorySourceSnapshot[] {
  const sources = new Map<string, AgentMemorySourceSnapshot>();
  const add = (identity: MemoryInputIdentity, text: string, at: number | undefined) => {
    if (!text.trim() || at === undefined || !Number.isFinite(at)) return;
    const ref = memoryInputSource(identity);
    if (!sources.has(ref.event_id)) sources.set(ref.event_id, { ...ref, speaker: { kind: "person", id: actorId }, derivation: "original", occurred_at_ms: at, text });
  };
  for (const view of views) {
    if (["failed", "cancelled", "stopped", "reconcile-required"].includes(view.phase)) continue;
    const original = view.original_input;
    if (original?.written_by === "person") add({ actor_id: actorId, session_id: original.ref.session_id, kind: "original", input_id: original.ref.input_id }, original.text, Date.parse(original.occurred_at));
    for (const turn of view.turns) if (turn.steer && ["applied", "read"].includes(turn.steer.state)) {
      const text = personalInputText(turn.text, turn.steer);
      if (text !== undefined) add({ actor_id: actorId, session_id: view.ref.session_id, kind: "supplement", input_id: turn.steer.id }, text, turn.steer.accepted_at_ms);
    }
  }
  return [...sources.values()];
}

// --- Memory work events ---

const declaredWorkEvents = defineWorkEventsAction("memory.events", ["memory"], "记忆事件", [MEMORY_READ_PERMISSION], ["entry-written"]);
/** Memory remains a platform service. This source has the same person-only audience as the memory management page. */
export const memoryWorkEventsAction = { ...declaredWorkEvents, action: { ...declaredWorkEvents.action, audiences: ["user"] as const, plugin: false as const,
  title_text: { key: "workbench.memory-events.title" }, description_text: { key: "workbench.memory-events.description" } } };

/**
 * Use only the memory service's authorized, current reading; never its historical ledger text. Every partition, the personal
 * space included, shows its own partition memory; 本人级 memory belongs to no partition and is not a partition's event.
 */
export function memoryWorkEvents(items: readonly MemoryItem[], projectId: string, window: WorkEventWindow): WorkEventCollection {
  assertWorkEventWindow(window);
  return { source: { surface: "project-settings", title: uiText.text("workbench.provider.memory"), icon: "bookmark" },
    events: items.flatMap(item => {
      const at = item.updated_at ?? item.created_at;
      if (item.state !== "active" || !at || !withinWorkEventWindow(at, window)
        || item.scope !== "project" || item.project_id !== projectId) return [];
      return [{ event_id: `${item.memory_id}@${item.version}`, event_kind: "entry-written", subject: { kind: "memory", id: item.memory_id },
        title: item.text, summary: uiText.text("workbench.memory-events.written"), content: "", facts: [], category: "personal", placement: "occurred",
        occurred_at: at, needs_attention: false, open: { kind: "item", surface: "project-settings", id: "memory",
          title: uiText.text("workbench.provider.memory"), label: uiText.text("workbench.memory-events.open") } }];
    }) };
}
