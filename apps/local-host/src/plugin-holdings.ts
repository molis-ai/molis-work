import { actionReachesNetwork } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";

// Whether a version of a plugin still shows what the one before it kept (S-plugin-trial, S-studio-sandbox-contained). Both are asked the same
// reads, and only how much each answer holds is compared: what it says is neither kept nor told to anyone.

/** What can be read of a plugin without giving it anything, asking a model or reaching beyond this computer. */
export const openReads = (manifest: PluginManifest): string[] => (manifest.actions ?? []).filter(({ operation, action }) => operation === "query" && action.effect === "read"
  && !(action.input_schema as { required?: readonly unknown[] } | undefined)?.required?.length && !action.permissions.includes("model:invoke")
  && !actionReachesNetwork({ action, provider: { provider_id: manifest.plugin_uuid, title: manifest.name, kind: "plugin" } })).map(({ capability_id }) => capability_id);

/** How much an answer holds: the entries of each of its lists, by where the list stands, and how many of its figures are not zero. */
export interface Holding { readonly lists: ReadonlyMap<string, number>; readonly figures: number }

export function holdingOf(answer: unknown): Holding {
  const lists = new Map<string, number>();
  let figures = 0;
  const look = (value: unknown, at: string): void => {
    if (typeof value === "number") { if (value) figures += 1; }
    else if (Array.isArray(value)) { lists.set(at, (lists.get(at) ?? 0) + value.length); for (const one of value) look(one, `${at}[]`); }
    else if (value && typeof value === "object") for (const [key, one] of Object.entries(value)) look(one, `${at}.${key}`);
  };
  look(answer, "");
  return { lists, figures };
}

const sum = (counts: Iterable<number>): number => [...counts].reduce((all, one) => all + one, 0);

/** The list whose entries this one stands in; none for a list that stands by itself. */
const around = (at: string): string | undefined => at.includes("[]") ? at.slice(0, at.lastIndexOf("[]")) : undefined;

/**
 * Something was there, and the same read shows none of it now: a list that had entries is empty, and they are in no other list either; or, where
 * there was no list, every figure is zero. A list under another name, or one spread over several, still shows what it held, and one inside
 * entries that went is no loss of its own.
 */
export function outOfSight(before: Holding, now: Holding): boolean {
  const had = sum(before.lists.values());
  if (!had) return !before.lists.size && before.figures > 0 && !now.figures && !sum(now.lists.values());
  const whole = (at: string | undefined) => at === undefined || (now.lists.get(at) ?? 0) >= (before.lists.get(at) ?? 0);
  const emptied = [...before.lists].filter(([at]) => now.lists.get(at) === 0 && whole(around(at))).map(([, entries]) => entries), left = sum(now.lists.values());
  return !left || sum(emptied) > 0 && left <= had - sum(emptied);
}
