import { type Dirent, existsSync, readdirSync } from "node:fs";
import { basename } from "node:path";
import {
  assertWorkEventWindow, defineWorkEventsAction, LOCAL_PERSON_ACTOR_ID, withinWorkEventWindow,
  type WorkEventCollection, type WorkEventWindow,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginSceneName } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { AgentMemorySourceRef, AgentMemorySourceSnapshot, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { personalInputText } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { MEMORY_READ_PERMISSION, type MemoryItem, type MemoryPluginScene } from "@molis-ai/molis-work-contracts/services/memory";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  defaultPrefs, hasMemoryLedger, isCompletePrefs,
  memoryErrors, openMemoryLedger, savePreferenceLayer, theirMessage,
} from "@molis-ai/molis-work-service-memory";
import {
  acquireStorageOwner, assertStorageOwner, hasOnlyStorageOwnerFiles, hasStorageBusinessFiles, HOME_BLOCKS, HOME_SECURITY_DIRNAME, onHeldHomeSqliteReleased,
  readStorageSpace, resolveHomeDirectory, scopedMolisWorkHome, type StorageOwner,
} from "@molis-ai/molis-work-storage";
import { agentRuntimeDirectory } from "../agent-runtime-paths.js";
import { effectivePluginManifests } from "../effective-plugin-manifests.js";
import { pluginManifestRevision } from "../partition-plugin-scope.js";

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
  const scenes = new Set(effectivePluginManifests(undefined, home).flatMap(({ memory_scene }) => isPluginSceneName(memory_scene) ? [memory_scene] : []));
  // R8, directory data: plugin-declared scenes plus the platform's own two memory consumers.
  return { revision: pluginManifestRevision, taxonomy: Object.freeze([...scenes].sort().concat("assistant", "common")) };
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

/**
 * Rechecked under the storage owner, because a Home taken for new starts with no decision to forget and nothing rejected.
 * Only the installer can attest to its program directories; a storage block, a vault, a file or a link is never admitted.
 */
function assertFreshHome(home: string, owner: StorageOwner, ownsInstallDirectories?: (entries: readonly Dirent[]) => boolean): void {
  const runtime = agentRuntimeDirectory(home);
  assertStorageOwner(runtime, owner);
  const entries = readdirSync(home, { withFileTypes: true }).filter(entry => entry.name !== basename(runtime)
    && (entry.name !== "storage-space.json" || ownsInstallDirectories !== undefined || readStorageSpace(home) === null));
  if (!hasOnlyStorageOwnerFiles(runtime, owner)
    || entries.some(entry => !entry.isDirectory() || entry.name === HOME_SECURITY_DIRNAME || HOME_BLOCKS.some(block => block === entry.name))
    || entries.length && !ownsInstallDirectories?.(entries))
    throw memoryErrors.unavailable("Nonempty Home lacks a memory ledger", { key: "common.error.unavailable" });
}

function preparePreferences(home: string, newHome: boolean, owner?: StorageOwner, ownsInstallDirectories?: (entries: readonly Dirent[]) => boolean): boolean {
  if (!newHome) return openPreferences(home, false);
  const held = owner ?? acquireStorageOwner(agentRuntimeDirectory(home));
  try {
    assertFreshHome(home, held, ownsInstallDirectories);
    return openPreferences(home, true);
  } finally { if (!owner) held.release(); }
}

function openPreferences(home: string, newHome: boolean): boolean {
  const ledger = openMemoryLedger({ homeDirectory: home });
  let initialized = false;
  try {
    if (newHome) ledger.transaction(() => {
      // A concurrent supported entry may have initialized the same fresh Home first; never overwrite its choice.
      if (ledger.prefs(LOCAL_PERSON_ACTOR_ID, "personal") || ledger.prefs(LOCAL_PERSON_ACTOR_ID, "project-default")) return;
      savePreferenceLayer(ledger, LOCAL_PERSON_ACTOR_ID, "personal", defaultPrefs(), false);
      savePreferenceLayer(ledger, LOCAL_PERSON_ACTOR_ID, "project-default", defaultPrefs(), false);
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
  // classify those files. assertFreshHome repeats the check under lock.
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

/** When the first of these was said: 无痕 asks whether that was during it. */
export const saidAt = (sources: readonly AgentMemorySourceSnapshot[]): string => new Date(Math.min(...sources.map(one => one.occurred_at_ms))).toISOString();

/** When these words were last said, by the messages given; undefined where none of them has them. */
export function lastSaid(words: string, sources: readonly Pick<AgentMemorySourceSnapshot, "text" | "occurred_at_ms">[]): string | undefined {
  const at = sources.filter(one => theirMessage(words, [one.text]) !== null).map(one => one.occurred_at_ms);
  return at.length ? new Date(Math.max(...at)).toISOString() : undefined;
}

// --- Memory work events ---

const declaredWorkEvents = defineWorkEventsAction("memory.events", ["memory"], "记忆事件", [MEMORY_READ_PERMISSION], ["entry-written"]);
/** Memory remains a platform service. This source has the same person-only audience as the memory management page. */
export const memoryWorkEventsAction = { ...declaredWorkEvents, action: { ...declaredWorkEvents.action, audiences: ["user"] as const, plugin: false as const,
  title_text: { key: "workbench.memory-events.title" }, description_text: { key: "workbench.memory-events.description" } } };

/**
 * Use only the memory service's authorized, current reading; never its historical ledger text. Every partition, the personal
 * space included, shows what is used in it by name; what is used everywhere belongs to no partition and is not a partition's event.
 */
export function memoryWorkEvents(items: readonly MemoryItem[], projectId: string, window: WorkEventWindow): WorkEventCollection {
  assertWorkEventWindow(window);
  return { source: { surface: "project-settings", title: uiText.text("workbench.provider.memory"), icon: "bookmark" },
    events: items.flatMap(item => {
      const at = item.updated_at ?? item.created_at;
      if (item.state !== "active" || !at || !withinWorkEventWindow(at, window)
        || !item.spaces.includes(projectId)) return [];
      return [{ event_id: `${item.memory_id}@${item.version}`, event_kind: "entry-written", subject: { kind: "memory", id: item.memory_id },
        title: item.text, summary: uiText.text("workbench.memory-events.written"), content: "", facts: [], category: "personal", placement: "occurred",
        occurred_at: at, needs_attention: false, open: { kind: "item", surface: "project-settings", id: "memory",
          title: uiText.text("workbench.provider.memory"), label: uiText.text("workbench.memory-events.open") } }];
    }) };
}
