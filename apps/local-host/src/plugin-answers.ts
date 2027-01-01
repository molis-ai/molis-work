import { type ActionErrorKind, actionReachesNetwork, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { StudioRehearsalFinding, StudioRehearsalTold } from "@molis-ai/molis-work-plugin-studio";

// What two versions of a plugin answer to the same reads, held against each other entry by entry: on a copy before one takes the other's place
// (S-studio-sandbox-contained), and as a trial is renewed (S-plugin-trial). Here, in memory and for that alone. Of a finding only `told` says anything of
// the person's.

/** So many of them are named by their place. */
export const NAMED = 20;
export type RehearsedFinding = StudioRehearsalFinding & { readonly told?: readonly StudioRehearsalTold[] };

/** What can be read of a plugin without giving it anything, asking a model or reaching beyond this computer. */
export const openReads = (manifest: PluginManifest): string[] => (manifest.actions ?? []).filter(({ operation, action }) => operation === "query" && action.effect === "read"
  && !(action.input_schema as { required?: readonly unknown[] } | undefined)?.required?.length && !action.permissions.includes("model:invoke")
  && !actionReachesNetwork({ action, provider: { provider_id: manifest.plugin_uuid, title: manifest.name, kind: "plugin" } })).map(({ capability_id }) => capability_id);

export type Entry = Record<string, unknown>;
export interface Answer {
  /** Its lists of records, by where they stand; a list that comes in pages is one. */
  readonly lists: ReadonlyMap<string, readonly Entry[]>;
  /** All it says outside them. */
  readonly rest: ReadonlyMap<string, unknown>;
  /** Not all of it was read. */
  readonly unfinished?: true;
}
export type Answers = ReadonlyMap<string, Answer | { readonly refused: ActionErrorKind }>;
export const answered = (answer: Answer | { readonly refused: ActionErrorKind } | undefined): answer is Answer => answer !== undefined && "lists" in answer;

const isRecords = (value: unknown): value is Entry[] => Array.isArray(value) && value.every(isRecord);

function answerOf(pages: readonly unknown[], unfinished: boolean): Answer {
  const lists = new Map<string, Entry[]>(), rest = new Map<string, unknown>();
  for (const [index, page] of pages.entries()) {
    const look = (value: unknown, at: string): void => {
      if (isRecords(value)) { const list = lists.get(at); if (list) for (const one of value) list.push(one); else lists.set(at, [...value]); }
      else if (isRecord(value)) for (const [key, one] of Object.entries(value)) look(one, at ? `${at}.${key}` : key);
      // Where the next page begins is told in the version's own way.
      else if (index === 0 && at !== "next_cursor") rest.set(at, value);
    };
    look(page, "");
  }
  return { lists, rest, ...(unfinished ? { unfinished: true } : {}) };
}

/** Whether all that was said is said still. What is said besides is no difference: a version may well tell more. */
function stillSays(now: unknown, before: unknown): boolean {
  if (before === null || before === undefined) return now === null || now === undefined;
  if (Array.isArray(before)) return Array.isArray(now) && now.length === before.length && before.every((one, index) => stillSays(now[index], one));
  if (isRecord(before)) return isRecord(now) && Object.entries(before).every(([key, one]) => stillSays(now[key], one));
  return Object.is(now, before);
}

/** The ids of the rows that were there: an entry that names one of them is that row's. */
export type Ids = ReadonlySet<unknown>;
/**
 * What entries are known by in both: of the fields in which no two of either are the same, one that names the rows they are of, and else the one
 * by which most are found again.
 */
function knownBy(before: readonly Entry[], now: readonly Entry[], ids: Ids): string | undefined {
  const own = (entries: readonly Entry[], field: string): Set<unknown> | undefined => {
    const said = new Set(entries.map(entry => entry[field]));
    return said.size === entries.length && [...said].every(one => typeof one === "string" || typeof one === "number") ? said : undefined;
  };
  let best: { readonly field: string; readonly names: boolean; readonly found: number } | undefined;
  for (const field of Object.keys(before[0] ?? {})) {
    const had = own(before, field), has = had && own(now, field);
    if (!has) continue;
    const names = [...had].every(one => ids.has(one)), found = [...had].filter(one => has.has(one)).length;
    if (found && (!best || (names === best.names ? found > best.found : names))) best = { field, names, found };
  }
  return best?.field;
}

/** What the installed version says otherwise when it is asked twice, or after it was started again: of a list, by the field. Nothing of it is held against the next version. */
export type Unsteady = ReadonlySet<string>;
export const spot = (capability_id: string, at: string, field = "") => JSON.stringify([capability_id, at, field]);

/** Names the Manifest declares for what the action answers. Any other name in an answer may be content, a record kept by its title among them. */
export function declaredFields(manifest: PluginManifest, capability_id: string): ReadonlySet<string> {
  const names = new Set<string>();
  const look = (schema: unknown): void => {
    if (!isRecord(schema)) return;
    if (isRecord(schema.properties)) for (const name of Object.keys(schema.properties)) names.add(name);
    for (const inner of Object.values(schema)) if (Array.isArray(inner)) inner.forEach(look); else look(inner);
  };
  look(manifest.actions?.find(action => action.capability_id === capability_id)?.action.output_schema);
  return names;
}

export const places = (indexes: readonly number[]) => ({ count: indexes.length, at: indexes.slice(0, NAMED).map(index => index + 1) });

/** Lists whose entries nothing tells apart: each is met by one that says the same, and what is left on both sides changed, or came or went. */
function compareUnnamed(capability_id: string, before: readonly Entry[], now: readonly Entry[]): RehearsedFinding[] {
  const fields = [...new Set(before.flatMap(entry => Object.keys(entry)))], said = (entry: Entry) => JSON.stringify(fields.map(field => entry[field] ?? null));
  const there = new Map<string, Entry[]>(), gone: number[] = [];
  for (const entry of now) { const key = said(entry); there.set(key, [...there.get(key) ?? [], entry]); }
  for (const [index, entry] of before.entries()) if (!there.get(said(entry))?.pop()) gone.push(index);
  const more = [...there.values()].flat(), told = gone.slice(0, NAMED).map((index, at) => ({ before: before[index], ...(gone.length === more.length ? { after: more[at] } : {}) }));
  if (gone.length && gone.length === more.length) return [{ code: "entries-changed", capability_id, ...places(gone), told }];
  return [...(gone.length ? [{ code: "entries-gone", capability_id, ...places(gone), told } as const] : []), ...(more.length ? [{ code: "entries-added", capability_id, count: more.length, told: more.slice(0, NAMED).map(after => ({ after })) } as const] : [])];
}

function compareLists(capability_id: string, at: string, before: readonly Entry[], now: readonly Entry[], { unsteady, ids }: Told, declared: ReadonlySet<string>): RehearsedFinding[] {
  const field = knownBy(before, now, ids);
  if (field === undefined && before.length && now.length) return compareUnnamed(capability_id, before, now);
  const found = new Map(now.map((entry, index) => [field === undefined ? index : entry[field], entry]));
  const gone: number[] = [], changed: number[] = [], fields = new Set<string>(), told: StudioRehearsalTold[] = [], met = new Set<Entry>();
  for (const [index, entry] of before.entries()) {
    const same = field === undefined ? undefined : found.get(entry[field]);
    if (!same) { gone.push(index); continue; }
    met.add(same);
    const other = Object.keys(entry).filter(name => !unsteady.has(spot(capability_id, at, name)) && !stillSays(same[name], entry[name]));
    if (!other.length) continue;
    changed.push(index);
    for (const name of other) if (declared.has(name)) fields.add(name);
    if (told.length < NAMED) told.push({ before: entry, after: same });
  }
  const more = now.filter(entry => !met.has(entry));
  return [
    ...(gone.length ? [{ code: "entries-gone", capability_id, ...places(gone), told: gone.slice(0, NAMED).map(index => ({ before: before[index] })) } as const] : []),
    ...(more.length ? [{ code: "entries-added", capability_id, count: more.length, told: more.slice(0, NAMED).map(after => ({ after })) } as const] : []),
    ...(changed.length ? [{ code: "entries-changed", capability_id, ...places(changed), ...(fields.size ? { fields: [...fields] } : {}), told } as const] : []),
  ];
}

/** What the installed version said, what it says otherwise from one time to the next, and the rows it said it of. */
export interface Told { readonly answers: Answers; readonly unsteady: Unsteady; readonly ids: Ids; readonly reminders: readonly boolean[]; /** Lists that are longer or shorter once it is started again. */ readonly restless: ReadonlySet<string> }

export function compareAnswers(capability_id: string, before: Answer, now: Answer, told: Told, declared: ReadonlySet<string>): RehearsedFinding[] {
  const { unsteady } = told;
  const findings: RehearsedFinding[] = [];
  if ([...before.lists.keys()].some(at => unsteady.has(spot(capability_id, at)))) findings.push({ code: "read-not-compared", capability_id });
  for (const [at, entries] of before.lists) {
    if (unsteady.has(spot(capability_id, at))) continue;
    const own = told.restless.has(spot(capability_id, at)), again = now.lists.get(at) ?? [];
    // Where the installed one adds to a list at each start, only what was there before either of them started is held against the other.
    if (own) {
      const there = entries.filter(entry => Object.values(entry).some(value => told.ids.has(value)));
      if (entries.length && !there.length) findings.push({ code: "read-not-compared", capability_id });
      findings.push(...compareLists(capability_id, at, there, again, told, declared).filter(({ code }) => code !== "entries-added"));
    }
    else findings.push(...compareLists(capability_id, at, entries, again, told, declared));
  }
  const other = [...before.rest].filter(([at, value]) => !unsteady.has(spot(capability_id, at)) && !stillSays(now.rest.get(at) ?? now.lists.get(at), value));
  if (other.length) {
    const fields = [...new Set(other.flatMap(([at]) => at.split(".").slice(-1)))].filter(name => declared.has(name));
    findings.push({ code: "figures-changed", capability_id, count: other.length, ...(fields.length ? { fields } : {}), told: other.slice(0, NAMED).map(([at, value]) => ({ before: value, after: now.rest.get(at) })) });
  }
  if (before.unfinished || now.unfinished) findings.push({ code: "read-unfinished", capability_id });
  return findings;
}

/** What it said the first time and not the second. */
export function unsteadyIn(first: Answers, second: Answers, ids: Ids): Unsteady {
  const unsteady = new Set<string>();
  for (const [id, before] of first) {
    const now = second.get(id);
    if (!answered(before) || !answered(now)) continue;
    for (const [at, value] of before.rest) if (!stillSays(now.rest.get(at), value)) unsteady.add(spot(id, at));
    for (const [at, entries] of before.lists) {
      const again = now.lists.get(at) ?? [];
      if (stillSays(again, entries)) continue;
      const field = knownBy(entries, again, ids), found = new Map(again.map(entry => [entry[field!], entry]));
      if (again.length !== entries.length || entries.length && (field === undefined || entries.some(entry => !found.has(entry[field])))) { unsteady.add(spot(id, at)); continue; }
      for (const entry of entries) for (const [name, value] of Object.entries(entry)) if (!stillSays(found.get(entry[field!])![name], value)) unsteady.add(spot(id, at, name));
    }
  }
  return unsteady;
}

/** Every read that needs nothing to be told, to its last page. `ask` says what one call answers, or the kind it is refused with. */
export async function readAll(manifest: PluginManifest, ask: (capability_id: string, input: object) => Promise<{ readonly output: unknown } | { readonly refused: ActionErrorKind }>, only?: ReadonlySet<string>): Promise<Answers> {
  const all = new Map<string, Answer | { readonly refused: ActionErrorKind }>();
  for (const capability_id of openReads(manifest)) {
    if (only && !only.has(capability_id)) continue;
    const pages: unknown[] = [], seen = new Set<string>(), paged = Object.hasOwn((manifest.actions!.find(action => action.capability_id === capability_id)!.action.input_schema as ActionSchema & { properties?: object }).properties ?? {}, "cursor");
    let cursor: string | undefined, refused: ActionErrorKind | undefined, unfinished = false;
    do {
      const said = await ask(capability_id, cursor === undefined ? {} : { cursor });
      if ("refused" in said) { refused = said.refused; break; }
      pages.push(said.output);
      const next = isRecord(said.output) ? said.output.next_cursor : undefined;
      cursor = typeof next === "string" ? next : undefined;
      if (cursor !== undefined && (!paged || seen.has(cursor))) { unfinished = true; break; }
      if (cursor !== undefined) seen.add(cursor);
    } while (cursor !== undefined);
    all.set(capability_id, refused && !pages.length ? { refused } : answerOf(pages, unfinished || refused !== undefined));
  }
  return all;
}
