import type { PluginEarlierKept, PluginInUseBy, PluginReplaceEffects, PluginUninstallTarget } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { escapeHtml as escape, format, listArg, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * What the person is told where one version of a plugin takes another's place, on the sheet over a plugin's page and in the settings alike: what goes, who
 * of their places minds, which spaces it is for, what was otherwise on a copy, who is waited for, and what is kept of the version before (batch 114-4). The
 * facts are the Host's own; nothing here comes from a page or from either version.
 */
export interface ReplaceFacts {
  readonly name: string;
  readonly effects?: PluginReplaceEffects;
  readonly goes_back?: { readonly replaced_at: string; readonly untried?: true };
  readonly tried?: {
    readonly said: readonly string[];
    readonly spaces: readonly { readonly name: string; readonly before?: number; readonly after?: number }[];
    readonly found: readonly { readonly space: string; readonly text: string }[];
    readonly stops: readonly { readonly space: string; readonly text: string }[];
    readonly way_back: boolean;
    readonly minutes?: number;
  };
  readonly closed_permissions?: readonly unknown[];
  /** How far the version that goes in has come with what there was. */
  readonly copied?: { readonly done: number; readonly count: number };
}

export interface ReplaceLine {
  readonly part: string;
  readonly icon: string;
  readonly text: string;
  readonly detail?: string;
  readonly warn?: true;
  /** The person's own words, whole, where the line has only the beginning of them. */
  readonly whole?: readonly string[];
}

const say = (key: string, values?: Parameters<typeof uiText.text>[1]): string => uiText.text(key, values);
const quoted = (value: string): string => say("common.punctuation.quoted", { value });
const partName = ({ name, of }: PluginReplaceEffects["removed"][number]): string => of === undefined ? quoted(name) : say("workbench.plugin-update.field-of", { name: quoted(name), of: quoted(of) });
/** Words longer than this stand on one line, and open to all of them. */
const ONE_LINE = 60;

/** What was asked for since the installed version, in the person's own words. */
function saidLine(said: readonly string[]): ReplaceLine[] {
  const latest = said[0];
  if (latest === undefined) return [];
  const short = said.length === 1 && latest.length <= ONE_LINE && !latest.includes("\n");
  return [{ part: "said", icon: "edit", text: say("workbench.plugin-update.you-asked", { said: latest }), ...(short ? {} : { whole: said }) }];
}

function spaceLine(facts: ReplaceFacts): ReplaceLine[] {
  const counted = facts.tried?.spaces ?? (facts.effects?.spaces ?? []).map(name => ({ name }) as { name: string; before?: number; after?: number }), count = counted.length;
  if (!count) return [];
  const line = { part: "spaces", icon: "database" } as const;
  if (facts.goes_back) return count > 1 ? [{ ...line, text: say("workbench.plugin-update.back-places", { count, places: listArg(counted.map(({ name }) => name)) }) }] : [];
  const told = counted.map(({ name, before, after }) => before === undefined ? name : after === undefined || after === before ? say("workbench.plugin-update.place-count", { place: name, count: before })
    : say("workbench.plugin-update.place-differs", { place: name, before, after }));
  const only = counted[0]!;
  return [count === 1 ? { ...line, text: only.before !== undefined && only.before === only.after ? say("workbench.plugin-update.place-kept", { place: only.name, count: only.before }) : say("workbench.plugin-update.place-all", { place: told[0]! }) }
    : { ...line, text: say("workbench.plugin-update.places", { count, places: listArg(told) }), detail: say("workbench.plugin-update.later-places") }];
}

/** What is the same in several places is said once, with all of them. */
const inPlaces = (all: readonly { readonly space: string; readonly text: string }[], text: string): string => say("workbench.plugin-update.in-place", { place: listArg([...new Set(all.filter(one => one.text === text).map(({ space }) => space))]), text });

/** Everything that changes besides the version itself, each on its own line, what the person has to look at marked. */
export function replaceLines(facts: ReplaceFacts): ReplaceLine[] {
  const { effects, tried, goes_back, closed_permissions = [] } = facts, lines = saidLine(tried?.said ?? []), several = (tried?.spaces.length ?? 0) > 1;
  if (effects?.removed.length) lines.push({ part: "removed", icon: "minus", text: say(goes_back ? "workbench.plugin-update.back-removed" : "workbench.plugin-update.removed", { parts: listArg(effects.removed.map(partName)) }) });
  lines.push(...spaceLine(facts));
  for (const text of new Set(tried?.found.map(one => one.text))) lines.push({ part: "found", icon: "circle-alert", text: several ? inPlaces(tried!.found, text) : text, warn: true });
  for (const one of effects?.affected ?? []) {
    const where = [one.when_gone, one.detail, one.space].filter(Boolean).join(" · ");
    lines.push({ part: "affected", icon: "workflow", text: say(one.how === "gone" ? "workbench.plugin-update.affected-gone" : "workbench.plugin-update.affected-changed", { who: quoted(one.title) }), ...(where ? { detail: where } : {}), warn: true });
  }
  // Only where something goes does it matter who could not be asked.
  if (effects && (effects.removed.length || effects.affected.length)) {
    if (effects.not_open.length) lines.push({ part: "unknown", icon: "question", text: say("workbench.plugin-update.not-open", { places: listArg(effects.not_open) }) });
    for (const text of effects.unknown) lines.push({ part: "unknown", icon: "question", text });
  }
  if (closed_permissions.length) lines.push({ part: "closed", icon: "lock", text: say("workbench.plugin-update.closed-stay", { count: closed_permissions.length }) });
  if (tried?.minutes) lines.push({ part: "minutes", icon: "clock", text: say("workbench.plugin-update.minutes", { minutes: tried.minutes }), ...(facts.copied ? { detail: say("workbench.plugin-update.copied", { done: facts.copied.done, count: facts.copied.count }) } : {}), warn: true });
  if (effects?.numbered && !effects.again) lines.push({ part: "numbered", icon: "circle-alert", text: say("workbench.plugin-update.back-numbered"), warn: true });
  if (effects?.again) lines.push({ part: "again", icon: "history", text: say(effects.numbered ? "workbench.plugin-update.again-numbered" : "workbench.plugin-update.again") });
  if (goes_back?.untried) lines.push({ part: "untried", icon: "circle-alert", text: say("workbench.plugin-update.back-untried"), warn: true });
  return lines;
}

/** Why it cannot take the installed one's place, where it was tried and something would be left behind. */
export const stopLines = ({ tried }: ReplaceFacts): ReplaceLine[] => [...new Set(tried?.stops.map(({ text }) => text))].map(text =>
  ({ part: "stop", icon: "circle-alert", text: (tried?.spaces.length ?? 0) > 1 ? inPlaces(tried!.stops, text) : text, warn: true }));

/** What becomes of it later: that it can be undone, or what undoing hides. Nothing is promised that a try on a copy did not bear out. */
export function replaceNote({ effects, tried, goes_back }: ReplaceFacts): string {
  if (goes_back) return say("workbench.plugin-update.back-note");
  return (tried ? tried.way_back : effects?.kept) ? say("workbench.plugin-update.way-back") : "";
}

/** What of it is agreed to once for every space: their AI's allowance, which shows nobody what is in a space (S-closed-permissions). */
export const agreedEverywhere = ({ effects }: ReplaceFacts): string => effects?.more.ai ? say("workbench.plugin-update.ai-everywhere") : "";

/** Who is in the middle of something with it, each once. */
export function inUseWords(by: readonly PluginInUseBy[]): string {
  const WHO = {
    person: "workbench.plugin-update.by-person", assistant: "workbench.plugin-update.by-assistant", workflow: "workbench.plugin-update.by-workflow",
    outside_tool: "workbench.plugin-update.by-outside-tool", plugin: "workbench.plugin-update.by-plugin", background: "workbench.plugin-update.by-background",
  } as const satisfies Record<PluginInUseBy["by"], string>;
  return say("workbench.plugin-update.in-use-by", { who: listArg([...new Set(by.map(one => WHO[one.by]))].map(key => say(key))) });
}

/** Where what is waited for may be waiting for the person: the conversation it is done in. */
export const talkOf = (by: readonly PluginInUseBy[]): string | undefined => by.find(one => one.work_id !== undefined)?.work_id;

const HELD = {
  went_back: "workbench.plugin-update.held-went-back", not_all_moved: "workbench.plugin-update.held-not-all-moved", unreadable: "workbench.plugin-update.held-unreadable",
  referred_to: "workbench.plugin-update.held-referred-to", numbered: "workbench.plugin-update.held-numbered", not_open: "workbench.plugin-update.held-not-open",
} as const satisfies Record<PluginEarlierKept["held"][number]["reason"], string>;

/** What did not come along in a space, by count: the rows are still in the old tables. */
export const leftIn = ({ tables }: PluginEarlierKept["spaces"][number]): number => tables.reduce((sum, { left }) => sum + left, 0);

/** What is kept of the version before the installed one: space by space where something is left, and why it cannot be cleared yet. */
export function earlierLines(kept: PluginEarlierKept): ReplaceLine[] {
  const lines: ReplaceLine[] = [], { previous, spaces, unopened, held } = kept;
  if (kept.went_back) lines.push({ part: "since", icon: "history", text: say("workbench.plugin-update.went-back") });
  else if (previous) lines.push({ part: "since", icon: "history", text: say("workbench.plugin-update.since", { date: format.date(previous.replaced_at, "date") }) });
  const named = (state: PluginEarlierKept["spaces"][number]["state"]) => spaces.filter(one => one.state === state);
  for (const one of named("left")) lines.push({ part: "left", icon: "circle-alert", text: say("workbench.plugin-update.left-in", { place: one.name, count: leftIn(one) }), warn: true });
  for (const one of named("unreadable")) lines.push({ part: "unreadable", icon: "circle-alert", text: say("workbench.plugin-update.unreadable-in", { place: one.name }), warn: true });
  const later = named("waiting"), here = named("moved");
  if (here.length) lines.push({ part: "moved", icon: "check", text: say("workbench.plugin-update.moved-in", { places: listArg(here.map(({ name }) => name)) }) });
  if (later.length) lines.push({ part: "waiting", icon: "clock", text: say("workbench.plugin-update.waiting-in", { places: listArg(later.map(({ name }) => name)) }) });
  if (unopened) lines.push({ part: "unopened", icon: "lock", text: say("workbench.plugin-update.unopened", { count: unopened }) });
  // That a space has rows left or has not run it yet is said above; here is only what that means for the old copy.
  for (const reason of new Set(held.map(one => one.reason))) lines.push({ part: "held", icon: "lock", text: say(HELD[reason]) });
  return lines;
}

/** What the press that clears the old copy is for: the installation they were shown, and the version kept from before it, or that none was. */
export const clearOf = (plugin_id: string, target: PluginUninstallTarget, { previous }: PluginEarlierKept) => ({ plugin_id, target, replaced_at: previous?.replaced_at ?? null });

/** What came of it where a space held it back: nothing where the version before is still there to go back to, and else the rest of it is what stays. */
export const heldBack = ({ previous }: PluginEarlierKept) => previous ? "workbench.plugin-update.clear-not-yet" as const : "workbench.plugin-update.clear-held" as const;

const icon = (name: string) => `<svg aria-hidden="true"><use href="#icon-${name}"></use></svg>`;
export function replaceLinesHtml(lines: readonly ReplaceLine[]): string {
  if (!lines.length) return "";
  return `<ul class="replace-lines">${lines.map(({ part, icon: name, text, detail, warn, whole }) => {
    const said = `<span class="replace-line__text">${escape(text)}</span>`, more = detail ? `<small>${escape(detail)}</small>` : "";
    return `<li data-replace-part="${part}"${warn ? " data-warn" : ""}>${icon(name)}<div>${whole ? `<details><summary title="${escape(text)}">${said}</summary>${whole.map(words => `<p>${escape(words)}</p>`).join("")}</details>` : said}${more}</div></li>`;
  }).join("")}</ul>`;
}

/** About how wide the words are at 13px: a character of a CJK script is as wide as it is high. */
const wide = (text: string): number => [...text].reduce((sum, one) => sum + (one.codePointAt(0)! > 0x2e7f ? 13 : 7), 0);
/** How many lines of 13px some words take at a width, rather one more than one less. */
export const textRows = (text: string, width: number): number => Math.max(1, Math.ceil(wide(text) * 1.1 / Math.max(120, width)));
/** The height the lines take at a width (styles/package-install-area.ts `.replace-lines`), rounded up: what is short of it scrolls nothing. */
export function replaceLinesHeight(lines: readonly ReplaceLine[], width: number): number {
  const rows = (text: string) => textRows(text, width - 24);
  return lines.reduce((sum, { text, detail, whole }) => sum + 8 + (whole ? 1 : rows(text)) * 20 + (detail ? rows(detail) * 18 : 0), 0);
}
