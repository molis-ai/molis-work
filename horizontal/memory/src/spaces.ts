import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  isMemorySpaces, MEMORY_EVERYWHERE,
  type MemoryCardAccess, type MemoryConsumer, type MemoryFormalKind, type MemoryMetaRecord, type MemoryPrefs, type MemoryScope, type MemorySpaces,
} from "@molis-ai/molis-work-contracts/services/memory";
import { memoryErrors, type MemoryCaller } from "./support.js";

/**
 * What the permission service answers about the person's memories, asked anew each time (C-09). `space` is the personal space for the
 * person's own memories (used everywhere or only there), or a project.
 */
export interface MemoryReaderAccess {
  /** 谁能用: whether this reader may use the memories of a space. */
  mayUse(space: string, reader: MemoryReaderIdentity): boolean;
  /** 互通: whether the personal space and this project may read each other. */
  crosses(projectId: string): boolean;
  /** The projects there are, for a reader in the personal space. */
  projects(): readonly string[];
}
/**
 * Who reads: a plugin is known by its UUID, its Agents included; the platform's own AI has none. `for_plugin`: the Assistant is doing a piece of that
 * plugin's work, and what it answers goes there.
 */
export interface MemoryReaderIdentity { consumer: MemoryConsumer; plugin_id?: string | null; for_plugin?: string }
/** Everyone a memory given to this reader reaches: each of them must be allowed it. */
export const reached = (reader: MemoryReaderIdentity): MemoryReaderIdentity[] => reader.for_plugin ? [reader, { consumer: "agent", plugin_id: reader.for_plugin }] : [reader];
/** Whether what it is given reaches a plugin's AI, which gets less of a memory than the Assistant does. */
export const reachesPlugin = (reader: Pick<MemoryReaderIdentity, "plugin_id" | "for_plugin">): boolean => !!(reader.plugin_id || reader.for_plugin);

/** The space a call works in. One that belongs to no project works in the personal space. */
export const spaceOf = (caller: Pick<MemoryCaller, "project_id">): string => caller.project_id ?? PERSONAL_SPACE_PROJECT_ID;

/** Which of the person's two sets of switches a space is under. */
export const switchesOf = (space: string): { scope: MemoryScope; project_id: string | null } =>
  space === MEMORY_EVERYWHERE || space === PERSONAL_SPACE_PROJECT_ID ? { scope: "personal", project_id: null } : { scope: "project", project_id: space };

type PrefsFor = (actorId: string, scope: MemoryScope, projectId: string | null) => MemoryPrefs;
type Reader = Pick<MemoryCaller, "actor_id" | "project_id" | "consumer" | "plugin_id" | "for_plugin" | "session_id"> & { person?: boolean };
/** What the rule asks: the switches, the permission service, and whether this conversation is given anything from before (无痕). */
export interface MemorySpaceRule { prefsFor: PrefsFor; access: MemoryReaderAccess; gives(reader: Reader): boolean }

/**
 * The one answer to which spaces a reader binds, asked when a call or a Run starts and again at every read:
 *  - the project it works in, while that project's memory is on and the reader may use it;
 *  - everywhere, while the person's own memory is on and the reader may use it;
 *  - the personal space, under the same switches, from inside it or while it and this project may read each other;
 *  - from inside the personal space, each project it may read across to, under that project's own switches;
 *  - none in a conversation the person keeps from everything earlier.
 * Whoever does a piece of another's work may use what both of them may.
 * `automatic` leaves out the spaces the person set not to come up by themselves (`task_recall`).
 */
export function bindableSpaces(reader: Reader, ports: MemorySpaceRule, automatic = false): string[] {
  if (!ports.gives(reader)) return [];
  const here = spaceOf(reader), open = (space: string) => {
    const { scope, project_id } = switchesOf(space), prefs = ports.prefsFor(reader.actor_id, scope, project_id);
    return prefs.enabled && (!automatic || prefs.task_recall) && reached(reader).every(one => ports.access.mayUse(space === MEMORY_EVERYWHERE ? PERSONAL_SPACE_PROJECT_ID : space, one));
  };
  const inPersonal = here === PERSONAL_SPACE_PROJECT_ID, own = open(MEMORY_EVERYWHERE), spaces: string[] = [];
  if (own) spaces.push(MEMORY_EVERYWHERE);
  if (!inPersonal && open(here)) spaces.push(here);
  if (own && (inPersonal || ports.access.crosses(here))) spaces.push(PERSONAL_SPACE_PROJECT_ID);
  // The personal space is a project of its own in the Home's list; it is already in.
  if (inPersonal) for (const project of ports.access.projects()) if (project !== here && ports.access.crosses(project) && open(project)) spaces.push(project);
  return spaces;
}

/** How a plugin's AI reads: the person's preferences and conventions, and a project's facts and experiences in that project only. */
export const pluginReadsKind = (kind: MemoryFormalKind | string | undefined, spaces: readonly string[], here: string): boolean =>
  kind === "preference" || kind === "convention" || (kind === "fact" || kind === "experience") && here !== PERSONAL_SPACE_PROJECT_ID && spaces.includes(here);

/**
 * Where a memory filed on a card is used: `card.everywhere` widens it to `["*"]`, except plugin-originated writes
 * whose kind a plugin cannot read back from `["*"]` stay locked to `[here]` (S-memory-spaces, decision 139 ④).
 */
export function cardMemorySpaces(
  caller: { readonly person?: boolean; readonly consumer?: string; readonly plugin_id?: string | null; readonly for_plugin?: string },
  kind: MemoryFormalKind | string | undefined,
  here: string,
  everywhere: boolean,
): MemorySpaces {
  const fromPlugin = !caller.person && (reachesPlugin(caller) || caller.consumer === "plugin");
  return everywhere && (!fromPlugin || pluginReadsKind(kind, [MEMORY_EVERYWHERE], here)) ? [MEMORY_EVERYWHERE] : [here];
}

/**
 * Whether a reader's call may be handed this memory once its spaces allow it: a plugin's own memories are read by that plugin alone, and
 * what a card lets through is `access` (谁会翻), as any AI is given when no card says otherwise.
 */
export function readableBy(caller: Pick<MemoryCaller, "person" | "consumer" | "plugin_id" | "for_plugin" | "project_id">, meta: Pick<MemoryMetaRecord, "spaces" | "plugin_id"> & { readonly kind: MemoryFormalKind | undefined },
  access: MemoryCardAccess = "usual"): boolean {
  if (caller.person) return true;
  if (meta.plugin_id && meta.plugin_id !== caller.plugin_id || access === "none") return false;
  if (access === "full") return true;
  return !reachesPlugin(caller) && caller.consumer !== "plugin" || pluginReadsKind(meta.kind, meta.spaces, spaceOf(caller));
}

export const usedIn = (spaces: readonly string[], wanted: readonly string[] | undefined): boolean => !wanted || spaces.some(space => wanted.includes(space));
/** Whether everything the wanted spaces reach is already reached. */
export const covers = (spaces: readonly string[], wanted: readonly string[]): boolean =>
  spaces.includes(MEMORY_EVERYWHERE) || wanted.every(space => spaces.includes(space));
/** Where a memory is used, and by which Character alone if by one. */
export const placeKey = (place: Pick<MemoryMetaRecord, "spaces" | "character_id">): string => JSON.stringify({ spaces: [...place.spaces].sort(), character_id: place.character_id });
/** Whether two found to say the same, or otherwise, are still used in the same places: the person is asked about them only while they are. */
export const stillMeet = (a: Parameters<typeof placeKey>[0], b: Parameters<typeof placeKey>[0]): boolean => placeKey(a) === placeKey(b);
/** The same places, whatever their order. */
export const sameSpaces = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every(space => b.includes(space));

/**
 * Where something new is used: only the space it is saved from, unless the person names another. Nothing an AI or a plugin sends can
 * widen it (decision 122 ③).
 */
export function newMemorySpaces(caller: MemoryCaller, asked: MemorySpaces | undefined): MemorySpaces {
  const here = [spaceOf(caller)];
  if (asked === undefined || sameSpaces(asked, here)) return here;
  if (!isMemorySpaces(asked)) throw memoryErrors.invalid("Invalid spaces for a memory", { key: "workbench.memory.error.scope-invalid" });
  if (!caller.person) throw memoryErrors.forbidden("Only the person chooses where a memory is used", { key: "workbench.memory.error.person-only" });
  if (caller.project_id !== null) {
    const allowed = new Set([spaceOf(caller), MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID]);
    if (asked.some(space => !allowed.has(space)))
      throw memoryErrors.scope("Requested memory space is outside the current project", { key: "workbench.memory.error.operation-scope" });
  }
  return [...asked].sort();
}
