import type { ActionErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import type { StudioSandboxProblem } from "./actions.js";

// What becomes of what a plugin keeps when the draft's latest build takes the installed one's place, found out on copies of it, one for each
// space of the person's (Host: apps/local-host/src/plugin-studio/rehearsal.ts). The team reads this and has never seen what is in the copy, so
// nothing here is taken from there (S-studio-sandbox-contained): codes and kinds are fixed, names are the two Manifests' own, the rest is
// counts and places.

/** What keeps a version from taking the installed one's place (decision 150): what is there would not all be there afterwards, or nobody could tell. */
export const STUDIO_REHEARSAL_STOPS = ["start-failed", "rows-left", "row-came-back", "restart-changed", "no-room", "not-tried"] as const;
/** What is different: for the person to look at, and for the team to change where nobody asked for it. */
export const STUDIO_REHEARSAL_DIFFERENCES = ["entries-gone", "entries-added", "entries-changed", "figures-changed", "read-failed", "read-gone", "entry-came-back", "old-table-written", "columns-undone",
  "row-refused", "reminder-refused", "import-refused", "import-forgotten", "no-way-back"] as const;
/** What the platform could not find out, or not whole. */
export const STUDIO_REHEARSAL_UNTOLD = ["read-not-compared", "read-unfinished", "nothing-to-compare", "import-untold", "installed-unreadable", "installed-does-not-start", "start-untold", "deletion-untold", "files-left-out"] as const;
/** What is said for whoever wants to know and holds up nothing: a read the installed version does not answer either (S-plugin-trial). */
export const STUDIO_REHEARSAL_NOTES = ["read-unanswered"] as const;
export type StudioRehearsalCode = typeof STUDIO_REHEARSAL_STOPS[number] | typeof STUDIO_REHEARSAL_DIFFERENCES[number] | typeof STUDIO_REHEARSAL_UNTOLD[number] | typeof STUDIO_REHEARSAL_NOTES[number];

export interface StudioRehearsalFinding {
  readonly code: StudioRehearsalCode;
  readonly capability_id?: string;
  readonly table?: string;
  readonly to?: string;
  /** Declared names: of an answer's fields that are other than they were, of the columns that are empty in every row that was left, or of those a table that was there has otherwise than this version declares. */
  readonly fields?: readonly string[];
  readonly count?: number;
  /** The first of them, by their places from 1: in the old table in the order of its ids, or in the installed version's answer. */
  readonly at?: readonly number[];
  readonly kind?: ActionErrorKind;
}

/** One of the spaces the plugin keeps something in, by its place among them: its name is the person's. */
export interface StudioRehearsedSpace {
  readonly place: number;
  /** The plugin does not run there while the person is only trying it. It will once they keep it, so what is found there is told, and holds up nothing now. */
  readonly held_back?: true;
  /** How long the new version took to start there, everything it copies included. */
  readonly started_ms?: number;
  /** The installed version was put back after it, and answered as before: only then is anybody told that they can go back. */
  readonly way_back?: true;
  readonly findings: readonly StudioRehearsalFinding[];
}

export interface StudioRehearsal {
  /** Nothing stands in its way in any space it runs in. */
  readonly ok: boolean;
  /** And all of it was found to be as it was: only then may it take a trial's place with nobody pressing (S-plugin-trial). */
  readonly alike: boolean;
  /** The first of what was found where it runs, and the first of what was found where it is held back. */
  readonly problems: readonly (StudioSandboxProblem & { readonly held_back?: true })[];
  readonly spaces: readonly StudioRehearsedSpace[];
}

/** How many entries a space has of what the plugin is about, and how many of them the next version shows; `after` is absent where that could not be counted. */
export interface StudioRehearsedEntries { readonly before: number; readonly after?: number }
/** One entry before and after, for the person's own page and nobody else. */
export interface StudioRehearsalTold { readonly before?: unknown; readonly after?: unknown }
/** The same, as the person sees it: whose space it is, and what the entries say. Kept in memory for as long as the versions are the same. */
export interface StudioRehearsalView {
  readonly spaces: readonly (Omit<StudioRehearsedSpace, "findings"> & { readonly partition_id: string; readonly name: string; readonly entries?: StudioRehearsedEntries; readonly findings: readonly (StudioRehearsalFinding & { /** In the reader's language. */ readonly text?: string; readonly told?: readonly StudioRehearsalTold[] })[] })[];
}

export const stopsReplacement = ({ code }: StudioRehearsalFinding): boolean => (STUDIO_REHEARSAL_STOPS as readonly string[]).includes(code);
export const isDifference = ({ code }: StudioRehearsalFinding): boolean => (STUDIO_REHEARSAL_DIFFERENCES as readonly string[]).includes(code);
type FoundInOne = readonly StudioRehearsalFinding[];
/** It did not start on a copy of this space and nobody knows why. Where the installed one does not start either, that says nothing of it. */
export const mayNotStart = (found: FoundInOne): boolean => found.some(({ code }) => code === "start-untold") && !found.some(({ code }) => code === "installed-does-not-start" || code === "installed-unreadable");
/** What is told of a space before anybody puts the version in: what stops it, what is different, and that it may not start. */
export const worthSaying = (found: FoundInOne): boolean => found.some(one => stopsReplacement(one) || isDifference(one)) || mayNotStart(found);
export const isNote = ({ code }: StudioRehearsalFinding): boolean => (STUDIO_REHEARSAL_NOTES as readonly string[]).includes(code);
/** What another finding has said already: without a start nothing comes along, what did not come along is not seen either, and a read goes with its action. `gone`: whether the version has that action no more, which is told by itself. */
export const saidAlready = ({ code, capability_id, count = 0 }: StudioRehearsalFinding, all: FoundInOne, gone: (capabilityId: string) => boolean): boolean => {
  const has = (...codes: StudioRehearsalCode[]) => all.some(one => codes.includes(one.code));
  return code === "rows-left" && has("start-failed") || code === "entries-gone" && (has("start-failed") || all.some(one => one.code === "rows-left" && (one.count ?? 0) >= count)) || code === "read-gone" && capability_id !== undefined && gone(capability_id);
};
/** What lies with this computer at the moment and not with the versions: another try may find it otherwise. */
export const worthAnotherTry = ({ spaces }: StudioRehearsal): boolean => spaces.some(({ findings }) => findings.some(({ code }) => code === "no-room" || code === "not-tried"));
