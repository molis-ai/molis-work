import { actionReachesNetwork } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";

// Whether a version of a plugin still shows what the one before it did (S-plugin-trial, S-studio-sandbox-contained). Both are asked the same
// reads and their answers are held against each other here, in memory and for that alone: nothing of them is kept or told to anyone.

/** What can be read of a plugin without giving it anything, asking a model or reaching beyond this computer. */
export const openReads = (manifest: PluginManifest): string[] => (manifest.actions ?? []).filter(({ operation, action }) => operation === "query" && action.effect === "read"
  && !(action.input_schema as { required?: readonly unknown[] } | undefined)?.required?.length && !action.permissions.includes("model:invoke")
  && !actionReachesNetwork({ action, provider: { provider_id: manifest.plugin_uuid, title: manifest.name, kind: "plugin" } })).map(({ capability_id }) => capability_id);

/** What an entry says itself, lists inside it apart: its texts and figures, a figure written as text being the same figure. */
type Entry = ReadonlySet<string>;
/** What one read shows: the entries of each of its lists and its figures outside them, each by where it stands. `records`: the lists whose entries are more than a word or a figure. */
export interface Shown { readonly lists: ReadonlyMap<string, readonly Entry[]>; readonly records: ReadonlySet<string>; readonly figures: ReadonlyMap<string, number> }

function said(value: unknown): string | undefined {
  if (typeof value === "number") return String(value);
  if (typeof value !== "string" || !value.trim()) return undefined;
  const figure = Number(value);
  return Number.isFinite(figure) ? String(figure) : value.trim();
}
function sayings(value: unknown, into = new Set<string>()): Set<string> {
  const one = said(value);
  if (one !== undefined) into.add(one);
  else if (value && typeof value === "object" && !Array.isArray(value)) for (const inner of Object.values(value)) sayings(inner, into);
  return into;
}

export function shownIn(answer: unknown): Shown {
  const lists = new Map<string, Entry[]>(), records = new Set<string>(), figures = new Map<string, number>();
  const look = (value: unknown, at: string): void => {
    if (Array.isArray(value)) {
      const entries = lists.get(at) ?? [];
      lists.set(at, entries);
      for (const one of value) {
        entries.push(sayings(one));
        if (one && typeof one === "object") { records.add(at); look(one, `${at}[]`); }
      }
    } else if (value && typeof value === "object") for (const [key, one] of Object.entries(value)) look(one, `${at}.${key}`);
    else if (typeof value === "number" && !at.includes("[]")) figures.set(at, value);
  };
  look(answer, "");
  return { lists, records, figures };
}

/** The list whose entries this one stands in; none for a list that stands by itself. */
const around = (at: string): string | undefined => at.includes("[]") ? at.slice(0, at.lastIndexOf("[]")) : undefined;
const filled = (shown: Shown): boolean => [...shown.lists.values()].some(entries => entries.length);

/** Of a long list this many entries tell what became of it. */
const ASKED = 200;
/**
 * Whether most of these entries are found in no other one now. An entry is found where one says most of what it said, and most of what it alone
 * said: what it shares with other lists (whose it is, which order it belongs to) stands there whether or not the entry does.
 */
function mostlyGone(entries: readonly Entry[], elsewhere: Iterable<Entry>, now: Iterable<Entry>): boolean {
  const telling = entries.filter(({ size }) => size), step = Math.max(1, Math.ceil(telling.length / ASKED)), asked = telling.filter((_entry, index) => index % step === 0);
  if (!asked.length) return false;
  const saidBy = new Map<string, number[]>(), shared = new Set<string>(), found = new Set<number>();
  for (const [index, entry] of asked.entries()) for (const one of entry) saidBy.set(one, [...saidBy.get(one) ?? [], index]);
  for (const entry of elsewhere) for (const one of entry) if (saidBy.has(one)) shared.add(one);
  const own = asked.map(entry => [...entry].filter(one => !shared.has(one)));
  for (const entry of now) {
    const alike = new Map<number, number>();
    for (const one of entry) for (const index of saidBy.get(one) ?? []) alike.set(index, (alike.get(index) ?? 0) + 1);
    for (const [index, same] of alike) if (same > asked[index]!.size / 2 && (!own[index]!.length || own[index]!.filter(one => entry.has(one)).length > own[index]!.length / 2)) found.add(index);
  }
  return found.size * 2 < asked.length;
}

/**
 * The reads that showed something before and do not show it now, among those both answered: a list stands empty, there or under another name, and
 * most of what was in it is found in no answer. One that is sorted under another list is still seen. Beside records, a list of mere words or
 * figures (warnings, tags) may well come to its end, and says nothing. Records that came to theirs cannot be told from lost ones: they are named,
 * and the person can put the version in all the same.
 */
export function outOfSight(before: ReadonlyMap<string, Shown>, now: ReadonlyMap<string, Shown>): string[] {
  const all = function* (shown: ReadonlyMap<string, Shown>, but?: readonly Entry[]): Generator<Entry> { for (const { lists } of shown.values()) for (const entries of lists.values()) if (entries !== but) yield* entries; };
  return [...before].flatMap(([id, had]) => {
    const has = now.get(id);
    if (!has) return [];
    if (!filled(had)) {
      const figures = [...had.figures].filter(([, figure]) => figure);
      return figures.length && !filled(has) && figures.every(([at]) => !has.figures.get(at)) && (!has.figures.size || figures.some(([at]) => has.figures.has(at))) ? [id] : [];
    }
    const emptied = !filled(has) || [...has.lists].some(([at, entries]) => !entries.length && !had.lists.has(at));
    return [...had.lists].some(([at, entries]) => {
      if (!entries.length || had.records.size && !had.records.has(at)) return false;
      const parent = around(at), here = has.lists.get(at);
      // Inside entries that went themselves it is no loss of its own.
      if (parent !== undefined && (has.lists.get(parent)?.length ?? 0) < had.lists.get(parent)!.length) return false;
      return (emptied || here?.length === 0) && mostlyGone(entries, all(before, entries), all(now));
    }) ? [id] : [];
  });
}
