import { format, listArg, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { StudioEarlier, StudioRemovalsAsked } from "../actions.js";
import { isDifference, isNote, mayNotStart, saidAlready, stopsReplacement, type StudioRehearsalTold, type StudioRehearsalView } from "../rehearsal.js";
import { partKey, type StudioNamedPart, type StudioUsedAt } from "../removed.js";
import { esc, glyph, key, press, t } from "./page.js";

// Changing a plugin that is in use (batch 114-4, the specimen's 「改已装的」): what may go, how the new version did on copies of what the person keeps, and what
// is still to do once it is in. All of it is read from the record and from their own data, on their own page; the team has the counts and places alone.

/** What is read besides the draft's own record, as far as it is known; absent while it is not. */
export interface ChangeFacts {
  readonly removals?: StudioRemovalsAsked;
  /** `of`: the version it was tried with. Null where it could not be tried. */
  readonly update?: { readonly of: string; readonly told: StudioRehearsalView | null };
  readonly after?: StudioEarlier;
}
export interface ChangeState {
  readonly busy: string | null;
  /** They left the newer version where it is. */
  readonly stays: boolean;
  /** It is being tried now: nothing else says so, as it may also not have been begun, or have come to nothing. */
  readonly trying: boolean;
  /** The work on it did not come to its end: how far it is, in place of "ready", and whether it can be gone on with from here. */
  readonly unfinished: string | null;
  readonly resumes: boolean;
  /** What the new version has no more, whatever they said of it. */
  readonly gone: readonly StudioNamedPart[];
  /** Findings they showed the assistant, by `shownKey`. */
  readonly shown: ReadonlySet<string>;
}

const line = (name: string, icon: PluginIconName | "ring", body: string, note = "", end = "", more = ""): string => `<li ${key(name)} data-on><span class="as-mark">${icon === "ring" ? renderStateRing({ state: "answer", label: "" }) : glyph(icon)}</span><span class="as-line">${esc(body)}${note ? `<span class="as-why">${esc(note)}</span>` : ""}${more}</span>${end ? `<span class="as-end">${end}</span>` : ""}</li>`;
const lines = (all: readonly string[]): string => all.some(Boolean) ? `<ul class="as-lines">${all.join("")}</ul>` : "";
const lead = (text: string, note: string): string => `<h2 class="as-lead">${esc(text)}</h2>${note && `<p class="as-note">${esc(note)}</p>`}`;
const buttons = (...all: string[]): string => `<div class="as-buttons">${all.join("")}</div>`;
const quoted = (value: string): string => t("common.punctuation.quoted", { value });
const partName = ({ name, of_name }: StudioNamedPart): string => of_name === undefined ? quoted(name) : t("plugin-builder.page.cut.of", { name: quoted(name), of: quoted(of_name) });
const place = ({ title, detail, space }: StudioUsedAt): string => [title, detail, space].filter(Boolean).join(" · ");

/** What the team would leave out of their plugin: who uses it and how often, and theirs to say. */
export function cutView({ parts, not_open, unknown }: StudioRemovalsAsked, { busy }: Pick<ChangeState, "busy">): string {
  const open = parts.filter(one => one.state === "asked");
  if (!open.length) return "";
  const names = listArg(open.map(partName));
  const uses = open.map(one => {
    const used = one.used_at.filter(({ enabled }) => enabled), { times } = one, total = times ? times.person + times.assistant + times.others : 0;
    const counted = one.kind !== "action" ? "" : times === null ? t("plugin-builder.page.cut.no-record") : total ? t(times.others ? "plugin-builder.page.cut.times-others" : "plugin-builder.page.cut.times", { count: total, person: times.person, by_assistant: times.assistant, ...(times.others ? { others: times.others } : {}) }) : t("plugin-builder.page.cut.not-used");
    return (open.length > 1 ? line(`cut:${partKey(one)}`, "minus", partName(one), counted, `<span class="as-buttons">${press("cut-keep", t("plugin-builder.page.cut.keep"), { value: partKey(one), disabled: busy !== null })}${press("cut", t("plugin-builder.page.cut.remove"), { variant: "secondary", value: partKey(one), disabled: busy !== null })}</span>`) : counted ? line(`cut-times:${partKey(one)}`, "clock", counted) : "")
      + used.map((at, index) => line(`cut-used:${partKey(one)}:${index}`, "workflow", t("plugin-builder.page.cut.used", { place: place(at) }), at.when_gone)).join("");
  });
  return lead(t("plugin-builder.page.cut.title", { names }), t("plugin-builder.page.cut.note"))
    + lines([...uses, not_open.length ? line("cut-closed", "question", t("plugin-builder.page.cut.closed", { places: listArg(not_open.map(quoted)) })) : "", ...unknown.map((text, index) => line(`cut-unknown:${index}`, "question", text))])
    + buttons(press("cut", t(open.length > 1 ? "plugin-builder.page.cut.remove-all" : "plugin-builder.page.cut.remove"), { variant: "primary", size: "md", loading: busy === "cut" }), press("cut-keep", t(open.length > 1 ? "plugin-builder.page.cut.keep-all" : "plugin-builder.page.cut.keep"), { variant: "secondary", size: "md", loading: busy === "cut-keep" }));
}

/** The person's own words for an entry: what it says, and nothing of how it is kept. */
function entryWords(entry: unknown, fields?: readonly string[]): string {
  if (entry === undefined || entry === null) return t("plugin-builder.page.told.nothing");
  if (typeof entry !== "object") return String(entry);
  const all = Object.entries(entry).filter(([, value]) => value !== null && typeof value !== "object" && value !== ""), named = all.filter(([name]) => fields?.includes(name)), rest = all.filter(([name]) => name !== "id" && !fields?.includes(name));
  return [...rest, ...named].map(([name, value]) => named.some(([one]) => one === name) ? `${name}: ${String(value)}` : String(value)).slice(0, 8).join(" · ") || t("plugin-builder.page.told.nothing");
}
type Finding = StudioRehearsalView["spaces"][number]["findings"][number];
export const shownKey = (space: string, finding: number, entry: number): string => `${space} ${finding} ${entry}`;
/** What a finding is about, before and after, each entry with the press that lets the assistant see that one and no other. */
function toldView(space: string, finding: Finding, index: number, { shown, busy }: ChangeState): string {
  const told = finding.told ?? [];
  if (!told.length) return "";
  const entry = ({ before, after }: StudioRehearsalTold, at: number) => {
    const name = shownKey(space, index, at), seen = shown.has(name);
    return `<li ${key(`told:${name}`)}><span>${before === undefined ? "" : `<span>${esc(t("plugin-builder.page.told.before", { entry: entryWords(before, finding.fields) }))}</span>`}${after === undefined && before !== undefined && finding.code === "rows-left" ? "" : `<span>${esc(t("plugin-builder.page.told.after", { entry: entryWords(after, finding.fields) }))}</span>`}</span>`
      + (seen ? `<span class="as-why">${esc(t("plugin-builder.page.told.shown"))}</span>` : press("show-entry", t("plugin-builder.page.told.show"), { value: name, loading: busy === `show-entry ${name}`, attrs: { title: t("plugin-builder.page.told.show-note") } })) + "</li>";
  };
  return `<details class="as-told-entries" ${key(`told:${space}:${index}`)}><summary>${esc(t("plugin-builder.page.told.look"))}</summary><ul>${told.map(entry).join("")}</ul><p class="as-note">${esc(t("plugin-builder.page.told.show-note"))}</p></details>`;
}

/** One entry of theirs as the file the assistant is given: that one, what it is about, and nothing of any other. */
export const entryFile = ({ code, capability_id }: Pick<Finding, "code" | "capability_id">, { before, after }: StudioRehearsalTold): string =>
  `The person shows this one entry of theirs. It is what the finding "${code}"${capability_id ? ` of ${capability_id}` : ""} is about.\nWith the installed version: ${JSON.stringify(before ?? null, null, 2)}\nWith this draft: ${JSON.stringify(after ?? null, null, 2)}\n`;

/** What came of the try that the person would have mended: what keeps the version out first, and else what is otherwise. */
export const foundIn = (told: StudioRehearsalView | null | undefined): string | null => {
  const all = (told?.spaces ?? []).flatMap(({ held_back, findings }) => held_back ? [] : findings.filter(one => !isNote(one)));
  return (all.find(stopsReplacement) ?? all.find(isDifference) ?? (mayNotStart(all) ? all.find(({ code }) => code === "start-untold") : undefined))?.text ?? null;
};

/** How many entries each place shows now and would show with the new version, as the platform counted them; each can be looked at as it would be. */
function countsView(spaces: StudioRehearsalView["spaces"]): string {
  const cell = (value: number | undefined) => value === undefined ? "—" : format.number(value);
  return `<table class="as-counts" ${key("counts")}><thead><tr><th scope="col">${esc(t("plugin-builder.page.counts.place"))}</th><th scope="col">${esc(t("plugin-builder.page.counts.now"))}</th><th scope="col">${esc(t("plugin-builder.page.counts.after"))}</th><td>${press("use", t("plugin-builder.page.counts.mine"), { value: "own", attrs: { "data-name": "" } })}</td></tr></thead><tbody>${spaces.map(({ partition_id, name, entries, held_back }) =>
    `<tr ${key(`count:${partition_id}`)}><th scope="row">${esc(name)}${held_back ? `<span class="as-why">${esc(t("plugin-builder.page.counts.held-back"))}</span>` : ""}</th><td>${cell(entries?.before)}</td><td${entries?.after !== undefined && entries.after < entries.before ? " data-less" : ""}>${cell(entries?.after)}</td><td>${press("use", t("plugin-builder.page.counts.look"), { value: partition_id, attrs: { "data-name": name, "aria-label": t("plugin-builder.page.counts.look-named", { name }) } })}</td></tr>`).join("")}</tbody></table>`;
}

/** The new version is made and not in use: how it did in the installed one's place on copies of what they keep, and the press that puts it in, which is not there where something would be left behind. */
export function updateView(update: ChangeFacts["update"], state: ChangeState, wentBack: boolean): string {
  const { busy, stays, unfinished, resumes, gone } = state;
  if (stays) return lead(t("plugin-builder.page.stay.title"), t("plugin-builder.page.stay.note")) + buttons(press("look-again", t("plugin-builder.page.stay.look"), { variant: "secondary", size: "md" }));
  // Nothing of theirs is in it: there was nothing to try it on.
  const spaces = update?.told?.spaces ?? [];
  const named = (capability: string) => gone.some(({ kind, id }) => kind === "action" && id === capability);
  const all = spaces.flatMap(space => space.held_back ? [] : space.findings.map((finding, index) => ({ space, finding, index })).filter(({ finding }) => !isNote(finding) && !saidAlready(finding, space.findings, named)));
  const without = gone.length ? line("without", "minus", t("plugin-builder.page.update.without", { names: listArg(gone.map(partName)) })) : "";
  /** What is found in the same words in several places, or more than once in one, is one line; one with entries to look at stands by itself. */
  const places = (one: typeof all[number]) => one.finding.told?.length ? [one.space.name] : [...new Set(all.filter(({ finding }) => !finding.told?.length && finding.text === one.finding.text).map(({ space }) => space.name))];
  const once = (list: typeof all) => list.filter((one, at) => one.finding.told?.length || list.findIndex(({ finding }) => !finding.told?.length && finding.text === one.finding.text) === at);
  const stops = all.filter(({ finding }) => stopsReplacement(finding)), differs = all.filter(({ finding }) => !stopsReplacement(finding)), several = spaces.length > 1;
  const words = (one: typeof all[number], { space, finding, index } = one) => line(`found:${space.partition_id}:${index}`, stopsReplacement(finding) || isDifference(finding) ? "ring" : "question", several ? t("plugin-builder.page.told.in-place", { place: listArg(places(one)), text: finding.text ?? "" }) : finding.text ?? "", "", "", toldView(space.partition_id, finding, index, state));
  const count = spaces.filter(({ held_back }) => !held_back).reduce((sum, { entries }) => sum + (entries?.before ?? 0), 0), counts = count ? countsView(spaces) : "", unseen = all.some(({ finding }) => finding.told?.length) ? `<p class="as-note" ${key("unseen-by-team")}>${esc(t("plugin-builder.page.told.unseen"))}</p>` : "";
  const not = press("stay", t("plugin-builder.page.stay"), { size: "md" });
  // Nothing is wrong with the version: it was this computer that had no room, or could not finish.
  const once_more = stops.length > 0 && stops.every(({ finding }) => finding.code === "not-tried" || finding.code === "no-room");
  if (stops.length) return lead(t("plugin-builder.page.update.stops"), t("plugin-builder.page.update.stops-note")) + counts + lines([...once(stops).map(one => words(one)), without, ...once(differs).map(one => words(one))]) + unseen
    + buttons(once_more ? press("tell-again", t("plugin-builder.page.update.try-once-more"), { variant: "primary", size: "md", loading: busy === "tell-again" }) : press("mend", t("plugin-builder.page.update.have-fixed"), { variant: "primary", size: "md", loading: busy === "mend" }), not);
  const title = wentBack ? t("plugin-builder.page.back.title") : unfinished ?? (count ? t("plugin-builder.page.update.tried", { count }) : t("plugin-builder.page.update.ready"));
  // Not tried yet: the sheet tries it before it asks.
  const worry = !update || differs.some(({ finding }) => isDifference(finding)) || spaces.some(({ findings, held_back }) => !held_back && mayNotStart(findings));
  return lead(title, t(wentBack ? "plugin-builder.page.back.note" : count ? "plugin-builder.page.update.tried-note" : "plugin-builder.page.update.ready-note")) + counts + lines([without, ...once(differs).map(one => words(one))]) + unseen
    + buttons(resumes && !wentBack ? press("go-on", t("plugin-builder.page.go-on"), { variant: "secondary", size: "md", loading: busy === "go-on" }) : "", press("swap", t(wentBack ? "plugin-builder.page.back.again" : worry ? "plugin-builder.page.update.review" : "plugin-builder.page.update.use-new"), { variant: "primary", size: "md", loading: busy === "swap" }), foundIn(update?.told) !== null && !resumes ? press("mend", t("plugin-builder.page.update.mend"), { variant: "secondary", size: "md", loading: busy === "mend" }) : "", not);
}

/** What they have is in place and does not start. Nothing of theirs is lost, and where there is a version to go back to, that is the next thing to do. */
export function stoppedView(after: StudioEarlier | undefined, { busy }: Pick<ChangeState, "busy">): string {
  const earlier = after?.earlier, back = earlier?.previous !== undefined && !earlier.went_back;
  // Until it is read whether there is one, nothing is said of it.
  return lead(t("plugin-builder.page.after.stopped-title"), after === undefined ? "" : t(back ? "plugin-builder.page.after.stopped-note" : "plugin-builder.page.after.stopped-alone"))
    + (back ? buttons(press("earlier", t("plugin-builder.page.after.go-back"), { variant: "primary", size: "md", loading: busy === "earlier" })) : "");
}

/** What the last version that went in left to do: rows that did not come along, places whose turn it is when they are opened, who still uses what is gone, and the way back. */
export function afterView({ earlier, follow }: StudioEarlier, { busy }: Pick<ChangeState, "busy">): string {
  const kept = earlier?.previous || earlier?.held.length || earlier?.clears ? earlier : null, goes_back = earlier?.previous !== undefined, left = (earlier?.spaces ?? []).filter(({ state }) => state === "left"), later = (earlier?.spaces ?? []).filter(({ state }) => state === "waiting"), unread = (earlier?.spaces ?? []).filter(({ state }) => state === "unreadable"), here = (earlier?.spaces ?? []).filter(({ state }) => state === "moved");
  const count = (one: typeof left[number]) => one.tables.reduce((sum, table) => sum + table.left, 0);
  const all = [
    ...left.map(one => line(`left:${one.project_id}`, "ring", t("plugin-builder.page.after.left", { place: one.name, count: count(one) }), t("plugin-builder.page.after.left-note"), press("mend-left", t("plugin-builder.page.update.have-fixed"), { variant: "secondary", loading: busy === "mend-left" }))),
    ...follow.map((at, index) => line(`follow:${index}`, "ring", t("plugin-builder.page.after.follow", { place: place(at) }), [t("plugin-builder.page.after.follow-note"), at.when_gone].filter(Boolean).join(" · "), at.href ? `<a class="mw-btn mw-btn--secondary mw-btn--sm" href="${esc(at.href)}">${esc(t("plugin-builder.page.after.follow-go"))}</a>` : "")),
    ...unread.map(one => line(`unreadable:${one.project_id}`, "ring", t("plugin-builder.page.after.unreadable", { place: one.name }))),
    !left.length && here.length ? line("moved", "check", t("plugin-builder.page.after.moved", { places: listArg(here.map(({ name }) => quoted(name))) })) : "",
    later.length ? line("later", "clock", t("plugin-builder.page.after.later", { places: listArg(later.map(({ name }) => quoted(name))) })) : "",
    earlier?.unopened ? line("unopened", "question", t("plugin-builder.page.after.unopened", { count: earlier.unopened })) : "",
    kept && !kept.went_back ? line("before", "undo", t(goes_back ? "plugin-builder.page.after.before" : "plugin-builder.page.after.old-data"), goes_back ? t("plugin-builder.page.after.before-note") : "", press("earlier", t("plugin-builder.page.after.before-look"), { variant: "secondary", loading: busy === "earlier" })) : "",
  ];
  return lines(all);
}
