import { actionReachesNetwork } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";

// Whether a version of a plugin still shows what the one before it did (S-plugin-trial, S-studio-sandbox-contained). Both are asked the same
// reads and their answers are held against each other here, in memory and for that alone: nothing of them is kept or told to anyone.

/** What can be read of a plugin without giving it anything, asking a model or reaching beyond this computer. */
export const openReads = (manifest: PluginManifest): string[] => (manifest.actions ?? []).filter(({ operation, action }) => operation === "query" && action.effect === "read"
  && !(action.input_schema as { required?: readonly unknown[] } | undefined)?.required?.length && !action.permissions.includes("model:invoke")
  && !actionReachesNetwork({ action, provider: { provider_id: manifest.plugin_uuid, title: manifest.name, kind: "plugin" } })).map(({ capability_id }) => capability_id);

/** What an entry says: its texts and figures, a figure written as text being the same figure. */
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
  else if (value && typeof value === "object") for (const inner of Object.values(value)) sayings(inner, into);
  return into;
}

export function shownIn(answer: unknown): Shown {
  const lists = new Map<string, Entry[]>(), records = new Set<string>(), figures = new Map<string, number>();
  const look = (value: unknown, at: string): void => {
    if (Array.isArray(value)) {
      lists.set(at, [...lists.get(at) ?? [], ...value.map(one => sayings(one))]);
      if (value.some(one => one && typeof one === "object")) records.add(at);
      for (const one of value) look(one, `${at}[]`);
    } else if (value && typeof value === "object") for (const [key, one] of Object.entries(value)) look(one, `${at}.${key}`);
    else if (typeof value === "number" && !at.includes("[]")) figures.set(at, value);
  };
  look(answer, "");
  return { lists, records, figures };
}

/** The list whose entries this one stands in; none for a list that stands by itself. */
const around = (at: string): string | undefined => at.includes("[]") ? at.slice(0, at.lastIndexOf("[]")) : undefined;
const filled = (shown: Shown): boolean => [...shown.lists.values()].some(entries => entries.length);

/**
 * The reads that showed something before and show none of it now, among those both answered. A list has gone out of sight when it is empty, or
 * stands empty under another name, and not one of its entries is found in any answer: one that is sorted under another list, or looks different
 * now, is still seen. Beside records, a list of mere words or figures (warnings, tags) may well come to its end, and says nothing.
 */
export function outOfSight(before: ReadonlyMap<string, Shown>, now: ReadonlyMap<string, Shown>): string[] {
  const seen = new Set([...now.values()].flatMap(({ lists }) => [...lists.values()].flatMap(entries => entries.flatMap(entry => [...entry]))));
  const isSeen = (entry: Entry) => entry.size > 0 && [...entry].filter(one => seen.has(one)).length > entry.size / 2;
  return [...before].flatMap(([id, had]) => {
    const has = now.get(id);
    if (!has) return [];
    if (!filled(had)) {
      const figures = [...had.figures].filter(([, figure]) => figure);
      return figures.length && !filled(has) && figures.every(([at]) => !has.figures.get(at)) && (!has.figures.size || figures.some(([at]) => has.figures.has(at))) ? [id] : [];
    }
    const gone = [...had.lists].some(([at, entries]) => {
      if (!entries.length || had.records.size && !had.records.has(at) || entries.some(isSeen)) return false;
      const parent = around(at), here = has.lists.get(at);
      // Inside entries that went themselves it is no loss of its own.
      if (parent !== undefined && (has.lists.get(parent)?.length ?? 0) < had.lists.get(parent)!.length) return false;
      return here ? !here.length : !filled(has) || [...has.lists].some(([other, there]) => !there.length && !had.lists.has(other));
    });
    return gone ? [id] : [];
  });
}
