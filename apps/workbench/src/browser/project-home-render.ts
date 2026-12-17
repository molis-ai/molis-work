import type { ActionReference, OpenTarget, WorkEventWindow } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SurfaceGroup, SurfaceHomeEnable, SurfaceHomeStart, SurfaceItem, SurfaceLede, SurfaceOutlineNode, SurfacePluginCard } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { escapeHtml as e, icon, PLUGIN_ICON_NAMES, renderBadge, renderButton, renderFirstPageMargin, renderFirstPageNext, renderFirstPageSection, renderFirstPageSource,
  renderPresentationForm, renderProgressSegments, say, stateRingFamily, type FirstPageTurn, type PresentationFormValues } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SurfaceHomeDisplay, SurfaceHomeRowDisplay } from "@molis-ai/molis-work-design-system";
import { correctionHeader, correctionMenu, correctionText, objectCorrections, type CorrectionRender } from "./project-correction-render.js";
import type { HomeBlock, HomeLayout, HomeRowOverride } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { adjustBar, adjustControls, BLOCK_ROWS, blockKey, blockName, customPageBlockHtml, homeBlocks, layoutWord, rowOverrideKey, rowOverridesOf, textBlockHtml } from "./project-home-layout.js";

type ObjectTarget = { kind: "object" | "peek" | "open_result" | "place" | "hand_off"; subject: SurfaceItem["subject"];
  installation: SurfaceHomeRowDisplay["installation"]; revision?: string };
type CardTarget = SurfaceHomeStart | SurfaceHomeEnable | NonNullable<SurfacePluginCard["open"]>;
export type HomeControl = { owner_plugin_id: string; target: CardTarget | ObjectTarget | { kind: "recent_event"; event: { window: WorkEventWindow; source: ActionReference; event_id: string; target: OpenTarget } } };
export type FramedSurfaceControl = { owner: string; subject: SurfaceItem["subject"]; kind: string; command?: string } & NonNullable<PresentationFormValues["actions"]>[number];
export const subjectKey = (owner: string, subject: SurfaceItem["subject"]) => JSON.stringify([owner, subject.kind, subject.id]);

// The document's text context is the one the workbench installed for this realm (`installLanguageText`); plugin owners' home words join it
// through the protected surface-text projection (surface-composition §14.6). Drawing never installs a second context, and the forms take
// their language from it (`locale: null`), not from the page.

const TURN_KEYS = {
  idle: "workbench.home.word.idle",
  changed: "workbench.home.word.changed",
  waiting: "workbench.home.word.waiting",
  blocked: "workbench.home.word.blocked",
} as const;

const home = (key: string, count?: number, numbers?: Record<string, number>): string => say.text({ owner: "workbench", key,
  ...(count === undefined && !numbers ? {} : { args: Object.entries(numbers ?? { count: count! }).map(([name, number]) => ({ name, kind: "number" as const, number })) }) });
const CONTROL_KEYS = {
  peek: "common.presentation.peek",
  place: "common.presentation.place",
  hand_off: "common.presentation.hand_off",
  cost: "common.presentation.cost",
  external: "common.presentation.external",
  irreversible: "common.presentation.irreversible",
} as const;

const common = (operation: string): string => say.text({ owner: "workbench",
  key: Object.hasOwn(CONTROL_KEYS, operation) ? CONTROL_KEYS[operation as keyof typeof CONTROL_KEYS] : "common.text.unavailable" });
const controlKey = (owner: string, suffix: string) => owner + ":" + suffix;
export const homeButton = (key: string, label: string, primary = false) =>
  renderButton({ label, variant: primary ? "primary" : "secondary", attrs: { "data-home-control": key } });
export const homeWord = (key: string) => home(key);
/** A home word that names a plugin; the name is the owner's display name. */
export const homeNamedWord = (key: string, name: string): string => say.text({ owner: "workbench", key,
  args: [{ name: "name", kind: "text", text: name }] });
export const presentationWord = common;
export { correctionText as surfaceCorrectionWord };

function ownerOf(data: SurfaceHomeDisplay, owner: string): PresentationFormValues["ownerDisplay"] {
  return { ...data.display.owners[owner], name: data.display.owners[owner]?.name ?? owner, hue: data.display.owners[owner]?.hue ?? "gray" };
}

export const isPlacementControl = (kind: string) => kind === "place" || kind === "hand_off";
function objectControl(row: SurfaceHomeRowDisplay, action: "open" | "peek" | "place" | "hand_off"): HomeControl {
  return { owner_plugin_id: row.owner, target: { kind: action === "open" ? "object" : action, installation: row.installation, subject: row.subject,
    ...(isPlacementControl(action) && row.read.state === "ok" && "revision" in row.read ? { revision: row.read.revision } : {}) } };
}

/** Where a row is drawn: the first page's own row (`page`), an object of an outline with its depth and count, or a plain list. */
type RowPlace = { page?: boolean; node?: SurfaceOutlineNode; overrides?: ReadonlyMap<string, HomeRowOverride> };

function homeRowOverrideChoices(item: SurfaceItem, override: HomeRowOverride | undefined): Array<NonNullable<PresentationFormValues["actions"]>[number]> {
  const encoded = `${encodeURIComponent(item.subject.kind)}:${encodeURIComponent(item.subject.id)}`;
  const choices: Array<NonNullable<PresentationFormValues["actions"]>[number]> = [];
  const otherForm = item.form === "card" ? "row" : "card";
  choices.push({ key: `layout:row-form:${otherForm}:${encoded}`, label: correctionText(otherForm), primary: false });
  choices.push({ key: `layout:row-hide:${encoded}`, label: correctionText("remove"), primary: false });
  if (override) choices.push({ key: `layout:row-restore:${encoded}`, label: correctionText("restore"), primary: false });
  return choices;
}

function rowHtml(row: SurfaceHomeRowDisplay, item: SurfaceItem, group: SurfaceGroup, data: SurfaceHomeDisplay, controls: Map<string, HomeControl>, mixed: boolean,
  framed?: readonly FramedSurfaceControl[], fix?: CorrectionRender, place: RowPlace = {}) {
  const key = subjectKey(row.owner, row.subject);
  const override = place.page ? place.overrides?.get(rowOverrideKey(row.subject)) : undefined;
  const effectiveItem = override?.form ? { ...item, form: override.form } : item;
  const actions = framed?.filter(action => subjectKey(action.owner, action.subject) === key) ?? effectiveItem.actions.flatMap(action => {
    const ref = action.ref;
    if (ref !== "open" && ref !== "peek" && ref !== "place" && ref !== "hand_off" || isPlacementControl(ref) && row.read.state !== "ok") return [];
    const id = controlKey(key, action.ref);
    controls.set(id, objectControl(row, ref));
    // The first page keeps its one primary action for the next step; a row's own actions are all at rest.
    return [{ key: id, label: ref === "open" ? home("workbench.home.open") : common(ref), primary: false }];
  });
  const read = "values" in row.read && !mixed ? { ...row.read, values: Object.fromEntries(Object.entries(row.read.values ?? {}).filter(([key]) =>
    row.declaration.fields.find(field => field.key === key)?.role !== "held_in")) } : row.read;
  // Home Cut 1b: Home rows record per-item overrides inside `home_layouts` (not `surface_corrections`); other slots keep `objectCorrections`.
  const corrections = read.state === "ok" && !row.fallback
    ? place.page ? homeRowOverrideChoices(effectiveItem, override) : objectCorrections(data, group, effectiveItem, fix?.controls)
    : [];
  const peek = actions.some(action => action.key.endsWith(":peek")) && (read.state === "ok" || read.state === "stale") ? controlKey(key, "peek") : "";
  const open = actions.find(action => action.key.endsWith(":open"))?.key ?? "";
  // On the first page a row keeps placing and handing off in the same quiet menu as its overrides; a card keeps its own operations.
  const quiet = !!place.page && effectiveItem.form === "row";
  const moves = quiet ? actions.filter(action => action.key.endsWith(":place") || action.key.endsWith(":hand_off")) : [];
  const progress = place.node?.progress ? renderProgressSegments({ ...place.node.progress, label: home("workbench.home.progress", undefined, place.node.progress) }) : "";
  return `<div class="home-row${place.page ? " mw-first-page__row" : ""}" data-home-row="${e(key)}" data-home-owner="${e(row.owner)}" data-home-subject-kind="${e(row.subject.kind)}" data-home-subject-id="${e(row.subject.id)}"${
    place.node ? ` data-first-page-depth="${place.node.depth}"` : ""}${peek ? ` data-home-row-peek="${e(peek)}"` : ""}${place.page && !peek && open ? ` data-home-row-open="${e(open)}"` : ""}>
    ${renderPresentationForm(row.declaration, effectiveItem.form, { locale: null, ownerDisplay: ownerOf(data, row.owner), read,
      // A row of the first page has no button of its own: its name opens it, and what the person may change about it is one quiet menu.
      actions: quiet ? [] : effectiveItem.form === "row" ? [...actions, ...corrections] : actions,
      notices: effectiveItem.notices?.map(({ reason }) => ({ reason })), compactTime: place.page })}
    ${effectiveItem.form === "row" && !place.page ? "" : correctionMenu([...moves, ...corrections], "surface-correction-menu")}${progress}
    ${effectiveItem.merged?.length ? renderBadge({ label: home("workbench.home.same") + " · " + effectiveItem.merged.map(merge => ownerOf(data, merge.owner_plugin_id).name).join(" · ") }) : ""}</div>`;
}

function rowList(data: SurfaceHomeDisplay, group: SurfaceGroup, controls: Map<string, HomeControl>, byKey: ReadonlyMap<string, SurfaceHomeRowDisplay>, framed?: readonly FramedSurfaceControl[], fix?: CorrectionRender) {
  const items = group.items.flatMap(item => {
    const row = byKey.get(subjectKey(item.owner_plugin_id, item.subject));
    return row ? [{ item, row }] : [];
  });
  const places = new Set(items.flatMap(({ row }) => row.declaration.fields.filter(field => field.role === "held_in")
    .map(field => "values" in row.read ? row.read.values?.[field.key] : undefined)));
  const mixed = places.has("project") && places.has("personal");
  return { html: items.map(({ item, row }) => rowHtml(row, item, group, data, controls, mixed, framed, fix)).join(""),
    count: items.filter(({ row }) => row.read.state === "ok" || row.read.state === "stale").length,
    unreadable: items.some(({ row }) => row.read.state === "unreadable") };
}

// ---- the first page (specs/screen-polish §八之二) ---------------------------------------------------------------------------------

/** What the page knows besides the composed groups: when the person was last here, when this was read. */
export interface HomePageView { since: string | null; readAt: string; settingsHref(section: string): string;
  /** The person asked for every row of 「自你上次来」, past the few it opens with. */
  showAll?: boolean;
  /** The plugin blocks the person opened past the rows they start with, by block key. */
  opened?: ReadonlySet<string>;
  /** The person's layout (null: the default arrangement), whether there is a step to go back, and whether they are adjusting it. */
  layout?: HomeLayout | null; canUndo?: boolean; adjusting?: boolean;
  /** The personal space's first card stands over the page: it already asks what to begin with, and its button is the page's one primary. */
  starting?: boolean;
  /** The personal space: a sentence just kept there (「记一句」) is in a plugin, not on this page, so the page is not called empty. */
  personal?: boolean }

interface Shown { item: SurfaceItem; row: SurfaceHomeRowDisplay; group: SurfaceGroup; waiting: boolean; at: string | null; turn: FirstPageTurn }

const readable = (row: SurfaceHomeRowDisplay) => row.read.state === "ok" || row.read.state === "stale";
const valueOf = (row: SurfaceHomeRowDisplay, key: string | undefined) => key && "values" in row.read ? row.read.values?.[key] : undefined;
function timeOf(row: SurfaceHomeRowDisplay): string | null {
  const field = row.declaration.fields.find(field => (field.role === "updated_at" || field.role === "happened_at") && typeof valueOf(row, field.key) === "string");
  const at = field ? valueOf(row, field.key) as string : "";
  return at && Number.isFinite(Date.parse(at)) ? at : null;
}
/** Whose turn an object's own state says it is: blocked when the owner maps it onto a ring that cannot go on. */
function turnOf(row: SurfaceHomeRowDisplay, waiting: boolean): FirstPageTurn {
  if (waiting) return "waiting";
  const raw = valueOf(row, row.declaration.status?.field), mapping = typeof raw === "string" ? row.declaration.status?.map[raw] : undefined;
  if (mapping?.attention === "failed") return "blocked";
  const family = mapping ? stateRingFamily(mapping.ring) : undefined;
  return family === "blocked" || family === "failed" ? "blocked" : "idle";
}
const after = (at: string | null, since: string | null) => Boolean(at && since && Date.parse(at) > Date.parse(since));
const dateArg = (name: string, at: string, style: "time" | "datetime") => ({ name, kind: "date" as const, at, style });
const sameDay = (at: string) => new Date(at).toDateString() === new Date().toDateString();
/** 「读于 …」 for the margin: when the page's facts were last read. */
export const homeReadAt = (at: string) => homeAt("workbench.home.read-at", at);
const homeAt = (key: string, at: string) => say.text({ owner: "workbench", key, args: [dateArg("at", at, sameDay(at) ? "time" : "datetime")] });

/** Every object on the page once (excluding rows hidden in `home_layouts.row_overrides`), waiting/pinned first and then latest. */
function shownObjects(data: SurfaceHomeDisplay, byKey: ReadonlyMap<string, SurfaceHomeRowDisplay>, overrides: ReadonlyMap<string, HomeRowOverride>): Shown[] {
  const seen = new Set<string>(), all: Shown[] = [];
  for (const group of data.groups) {
    if (group.kind !== "attention" && group.kind !== "plugin" && group.kind !== "outline") continue;
    for (const item of group.items) {
      if (overrides.get(rowOverrideKey(item.subject))?.hidden) continue;
      const key = subjectKey(item.owner_plugin_id, item.subject), row = byKey.get(key);
      if (!row || seen.has(key)) continue;
      seen.add(key);
      const waiting = group.kind === "attention";
      all.push({ item, row, group, waiting, at: timeOf(row), turn: turnOf(row, waiting) });
    }
  }
  const order = new Map(all.map((entry, index) => [entry, index]));
  const pinOf = (entry: Shown) => overrides.get(rowOverrideKey(entry.row.subject))?.pinned_position ?? Number.POSITIVE_INFINITY;
  return all.sort((a, b) => Number(b.waiting) - Number(a.waiting) || pinOf(a) - pinOf(b)
    || (a.waiting ? 0 : Date.parse(b.at ?? "") || 0) - (a.waiting ? 0 : Date.parse(a.at ?? "") || 0) || order.get(a)! - order.get(b)!);
}

function sinceSection(data: SurfaceHomeDisplay, view: HomePageView, controls: Map<string, HomeControl>, count?: number): string {
  const recent = data.recent;
  if (!recent) return "";
  const fresh = recent.events.filter(event => after(event.occurred_at, view.since));
  const since = Boolean(view.since && fresh.length), pool = since ? fresh : recent.events;
  const opening = count ?? (since ? BLOCK_ROWS.since : BLOCK_ROWS.recent);
  const rows = view.showAll ? recent.events : pool.slice(0, opening), more = recent.events.length - rows.length;
  const list = rows.map(event => {
    const key = "recent:" + event.id;
    if (event.open) controls.set(key, { owner_plugin_id: event.source.provider_id!, target: { kind: "recent_event",
      event: { window: recent.window, source: event.source, event_id: event.event_id, target: event.open } } });
    const title = event.open ? `<button type="button" class="mw-first-page__link" data-home-control="${e(key)}">${e(event.title)}</button>` : e(event.title);
    return `<div class="home-recent-row" data-home-recent="${e(event.id)}"><time datetime="${e(event.occurred_at)}">${e(new Date(event.occurred_at).toLocaleDateString(globalThis.document?.documentElement?.lang || undefined))}</time><div>${title}<small>${e(event.summary)}</small></div></div>`;
  }).join("");
  const fold = more > 0 ? { key: "more", label: home("workbench.home.since-more", more) } : view.showAll && rows.length > opening ? { key: "less", label: home("workbench.home.show-less") } : null;
  const quiet = (fold ? `<p class="mw-first-page__quiet"><button type="button" class="mw-first-page__link" data-home-control="${fold.key}" aria-expanded="${fold.key === "less"}">${e(fold.label)}</button></p>` : "")
    + recent.issues.map((_, index) => `<p class="mw-first-page__quiet" data-home-recent-issue="${index}">${e(home("workbench.home-event-actions.source-unavailable"))}</p>`).join("");
  return renderFirstPageSection({ title: home(since ? "workbench.home.since" : "workbench.home.recent"), note: since ? homeAt("workbench.home.since-after", view.since!) : undefined,
    attrs: { "data-home-group": "since" }, body: `<div class="home-rows mw-first-page__rows">${list || `<p class="mw-first-page__quiet">${e(home("workbench.home.recent-empty"))}</p>`}</div>` + quiet });
}

function outlineSections(data: SurfaceHomeDisplay, byKey: ReadonlyMap<string, SurfaceHomeRowDisplay>, controls: Map<string, HomeControl>,
  overrides: ReadonlyMap<string, HomeRowOverride>, fix?: CorrectionRender): string {
  return data.groups.filter(group => group.kind === "outline" && group.title && group.outline?.length).map(group => {
    // The outline names its objects; each one is an item of whichever group shows it (an object is on the surface once).
    const rows = group.outline!.flatMap(node => {
      if (overrides.get(rowOverrideKey(node.subject))?.hidden) return [];
      const key = subjectKey(group.owner_plugin_id!, node.subject), row = byKey.get(key);
      const found = data.groups.flatMap(from => from.items.filter(item => subjectKey(item.owner_plugin_id, item.subject) === key).map(item => ({ item, from })))[0];
      return row && found ? [rowHtml(row, found.item, found.from, data, controls, false, undefined, fix, { page: true, node, overrides })] : [];
    });
    return rows.length ? renderFirstPageSection({ title: say.text(group.title!), attrs: { "data-home-group": "outline:" + group.owner_plugin_id },
      body: `<div class="home-rows mw-first-page__rows">${rows.join("")}</div>` }) : "";
  }).join("");
}

/** A few steps (three unless the person set another number): what waits for the person first, then what was last worked on. The first one is the page's one ink-blue button. */
function nextSection(data: SurfaceHomeDisplay, shown: readonly Shown[], controls: Map<string, HomeControl>, primary = true, count: number = BLOCK_ROWS.next): string {
  const steps = shown.filter(entry => readable(entry.row) && entry.item.actions.some(action => action.ref === "open")).slice(0, count).map((entry, index) => {
    const key = subjectKey(entry.row.owner, entry.row.subject), id = controlKey(key, "next-open");
    controls.set(id, objectControl(entry.row, "open"));
    const title = entry.row.declaration.fields.find(field => field.role === "title");
    const name = valueOf(entry.row, title?.key);
    return { title: typeof name === "string" && name ? name : ownerOf(data, entry.row.owner).name,
      why: say.text({ owner: "workbench", key: entry.waiting ? "workbench.home.next-waiting" : "workbench.home.next-continue", args: [{ name: "name", kind: "text", text: ownerOf(data, entry.row.owner).name }] }),
      button: { label: home("workbench.home.open"), variant: index === 0 && primary ? "primary" as const : "secondary" as const, attrs: { "data-home-control": id } },
      attrs: { "data-home-next": key } };
  });
  return steps.length ? renderFirstPageSection({ title: home("workbench.home.next"), attrs: { "data-home-group": "next" }, body: renderFirstPageNext(steps) }) : "";
}

/** The one plugin whose sentences head the page: the first, in the page's order, whose card carries a lede. */
function pageLede(data: SurfaceHomeDisplay): { owner: string; lede: SurfaceLede; open?: NonNullable<SurfacePluginCard["open"]> } | undefined {
  const group = data.groups.find(group => group.kind === "plugin" && group.state !== "disabled" && group.owner_plugin_id && group.plugin_card?.lede);
  return group && { owner: group.owner_plugin_id!, lede: group.plugin_card!.lede!, ...(group.plugin_card!.open ? { open: group.plugin_card!.open } : {}) };
}
/** The sources the sentences stand on, in the order they are first cited: the page numbers them in its margin. */
const citedSources = (lede: SurfaceLede | undefined) => [...new Set(lede?.sentences.flatMap(sentence => sentence.sources ?? []) ?? [])];
const openControl = (owner: string, target: NonNullable<SurfacePluginCard["open"]>, controls: Map<string, HomeControl>) => {
  const id = controlKey(owner, "open");
  controls.set(id, { owner_plugin_id: owner, target });
  return id;
};

/**
 * The plugin's sentences under the title, each followed by the numbers of the sources it stands on. A sentence that waits for the
 * person is underlined in amber; one that changed is washed once, while the writing is newer than the person's last visit; one whose
 * source cannot be read is said as a gap. Before anything is written: one dashed box that says so, with the button to the plugin's page.
 */
function ledeHtml(page: NonNullable<ReturnType<typeof pageLede>>, numbers: ReadonlyMap<string, number>, view: HomePageView, controls: Map<string, HomeControl>): string {
  const { lede, owner, open } = page;
  if (!lede.sentences.length) {
    if (!lede.invite) return "";
    const button = open ? renderButton({ label: say.text(lede.invite.action), variant: "primary", icon: "sparkles", attrs: { "data-home-control": openControl(owner, open, controls) } }) : "";
    return `<div class="mw-first-page__ask" data-home-lede="empty"><span>${say(lede.invite.text)}</span>${button}</div>`;
  }
  const fresh = after(lede.as_of ?? null, view.since);
  const mark = { yours: "is-yours", gap: "is-gap", changed: fresh ? "is-new" : "" } as const;
  return `<p class="mw-first-page__lede" data-home-lede="${e(owner)}">${lede.sentences.map(sentence => {
    const cls = sentence.mark ? mark[sentence.mark] : "";
    const cites = (sentence.sources ?? []).flatMap(source => numbers.has(source) ? [numbers.get(source)!] : []);
    // A sentence that closes with full-width punctuation carries its own room; any other is followed by a space.
    const gap = /[。！？；…」』）]$/u.test(sentence.text.trimEnd()) ? "" : " ";
    return `<span${cls ? ` class="${cls}"` : ""}${sentence.mark ? ` data-home-sentence="${sentence.mark}"` : ""}>${e(sentence.text)}</span>${cites.length ? `<sup>${cites.join(",")}</sup>` : ""}${gap}`;
  }).join("")}</p>`;
}

/** The facts in one line when nothing has written the page into sentences: the owners' own summaries, no model. */
function factsLine(data: SurfaceHomeDisplay, count: number = BLOCK_ROWS.lede): string {
  const summaries = data.groups.filter(group => group.kind === "plugin" && group.state !== "disabled" && group.plugin_card?.summary && group.items.length)
    .slice(0, count).map(group => say.text(group.plugin_card!.summary!));
  return summaries.length ? `<p class="mw-first-page__facts" data-home-facts>${summaries.map(e).join("<span aria-hidden=\"true\">　·　</span>")}</p>` : "";
}

/**
 * A plugin's own objects, as the person placed its block: in the form they chose (or the one the page picked), the number of rows they
 * set opening it, and how many more there are one press away. When the page's visible outline already draws an item and the person has
 * not set an explicit form on this plugin block, skip the outlined duplicate so each object appears once by default (User 12-06 #13).
 */
function pluginSection(data: SurfaceHomeDisplay, block: Extract<HomeBlock, { kind: "plugin" }>, byKey: ReadonlyMap<string, SurfaceHomeRowDisplay>,
  controls: Map<string, HomeControl>, view: HomePageView, overrides: ReadonlyMap<string, HomeRowOverride>, outlineVisible: boolean, fix?: CorrectionRender): string {
  const group = data.groups.find(group => group.kind === "plugin" && group.owner_plugin_id === block.plugin_id);
  if (!group) return "";
  const outlined = outlineVisible && !block.form
    ? new Set(data.groups.flatMap(g => g.kind === "outline" ? (g.outline ?? []).map(node => subjectKey(g.owner_plugin_id!, node.subject)) : []))
    : null;
  const items = group.items.flatMap(item => {
    if (overrides.get(rowOverrideKey(item.subject))?.hidden) return [];
    const key = subjectKey(item.owner_plugin_id, item.subject);
    if (outlined?.has(key)) return [];
    const row = byKey.get(key);
    return row ? [{ item: block.form ? { ...item, form: block.form } : item, row }] : [];
  });
  const key = blockKey(block), opened = view.opened?.has(key) ?? false, rows = opened ? items : items.slice(0, block.count ?? BLOCK_ROWS.plugin);
  const more = items.length - rows.length, unreadable = group.state === "unreadable";
  if (!rows.length && !unreadable) return "";
  const fold = more > 0 ? { key: "more:" + key, label: home("workbench.home.since-more", more) } : opened && items.length > (block.count ?? BLOCK_ROWS.plugin) ? { key: "less:" + key, label: home("workbench.home.show-less") } : null;
  const summary = group.plugin_card?.summary ? say.text(group.plugin_card.summary) : undefined;
  return renderFirstPageSection({ title: ownerOf(data, block.plugin_id).name, ...(summary ? { note: summary } : {}), attrs: { "data-home-group": key },
    body: `<div class="home-rows mw-first-page__rows">${rows.map(({ item, row }) => rowHtml(row, item, group, data, controls, false, undefined, fix, { page: true, overrides })).join("")}</div>`
      + (fold ? `<p class="mw-first-page__quiet"><button type="button" class="mw-first-page__link" data-home-control="${e(fold.key)}" aria-expanded="${fold.key.startsWith("less:")}">${e(fold.label)}</button></p>` : "")
      + (unreadable ? `<p class="mw-first-page__quiet">${e(home("workbench.home.word.unreadable"))}</p>` : "") });
}

/** A project with nothing in it yet is said so, apart from one that could not be read, with three places to begin. */
function startSection(view: HomePageView, primary = true): string {
  if (view.starting) return "";
  return `<section data-home-group="start">${view.personal ? "" : `<p class="mw-first-page__facts">${e(home("workbench.home.empty"))}</p>`}${renderFirstPageNext([
    { title: home("workbench.home.start.bring"), why: home("workbench.home.start.bring-why"), html: `<a class="mw-btn mw-btn--${primary ? "primary" : "secondary"}" href="${e(view.settingsHref("workspaces"))}" data-home-start="bring">${icon("folder")}<span>${e(home("workbench.home.start.bring-do"))}</span></a>` },
    { title: home("workbench.home.start.work"), why: home("workbench.home.start.work-why"), button: { label: home("workbench.home.start.work-do"), variant: "secondary", attrs: { "data-home-control": "write" } } },
    { title: home("workbench.home.start.plugins"), why: home("workbench.home.start.plugins-why"), button: { label: home("workbench.home.start.plugins-do"), variant: "secondary", attrs: { "data-home-control": "picker" } } },
  ], { start: true })}</section>`;
}

function marginHtml(data: SurfaceHomeDisplay, shown: readonly Shown[], view: HomePageView, controls: Map<string, HomeControl>, numbers: ReadonlyMap<string, number>, written: boolean): string {
  const link = (key: string, control: string) => ` · <button type="button" class="mw-first-page__link" data-home-control="${e(control)}">${e(home(key))}</button>`;
  let quiet = 0;
  // The sources the sentences cite come first, in their numbers; the rest follow in the page's order.
  const groups = data.groups.filter(group => group.kind === "plugin" && group.owner_plugin_id);
  const sources = [...groups.filter(group => numbers.has(group.owner_plugin_id!)).sort((a, b) => numbers.get(a.owner_plugin_id!)! - numbers.get(b.owner_plugin_id!)!),
    ...groups.filter(group => !numbers.has(group.owner_plugin_id!))].map(group => {
    const owner = group.owner_plugin_id!, display = ownerOf(data, owner), card = group.plugin_card;
    const mine = shown.filter(entry => entry.row.owner === owner);
    const unreadable = group.state === "unreadable" || mine.some(entry => entry.row.read.state === "unreadable");
    const turn: FirstPageTurn = mine.some(entry => entry.turn === "waiting") ? "waiting" : mine.some(entry => entry.turn === "blocked") ? "blocked"
      : mine.some(entry => after(entry.at, view.since)) ? "changed" : "idle";
    if (group.state !== "disabled" && !unreadable && !mine.length && !numbers.has(owner)) { quiet++; return ""; }
    const control = (suffix: string, target: HomeControl["target"] | undefined) => {
      if (!target) return undefined;
      const id = controlKey(owner, suffix);
      controls.set(id, { owner_plugin_id: owner, target });
      return id;
    };
    const open = control("open", card?.open), enable = group.state === "disabled" ? control("enable", card?.enable) : undefined;
    const word = group.state === "disabled" ? home("workbench.home.word.disabled") : unreadable ? home("workbench.home.word.unreadable") : group.state === "stale" ? home("workbench.home.word.stale") : home(TURN_KEYS[turn]);
    return renderFirstPageSource({ ...(numbers.has(owner) ? { index: numbers.get(owner)! } : {}), icon: display.icon && PLUGIN_ICON_NAMES.includes(display.icon) ? display.icon : "package", name: display.name, word,
      turn: group.state === "disabled" || unreadable || group.state === "stale" ? "idle" : turn, ...(open ? { control: { "data-home-control": open } } : {}),
      after: enable ? link("workbench.home.enable", enable) : unreadable ? link("workbench.home.word.reread", "refresh") : "",
      attrs: { "data-home-card": owner, "data-home-state": unreadable ? "unreadable" : group.state } });
  }).join("");
  const add = written ? "" : `<div class="mw-first-page__add" data-home-write>${e(home("workbench.home.write-hint"))} <button type="button" class="mw-first-page__link" data-home-control="picker">${e(home("workbench.home.write-link"))}</button></div>`;
  return renderFirstPageMargin({ title: home("workbench.home.sources"), note: sources ? homeReadAt(view.readAt) : undefined, sources,
    rest: sources ? quiet ? home("workbench.home.rest", quiet) : undefined : home("workbench.home.no-sources"),
    foot: (sources ? add : "") + `<div class="mw-first-page__all"><button type="button" class="mw-first-page__link" data-home-control="picker">${e(home("workbench.home.all-plugins"))}</button></div>`,
    attrs: { "data-home-sources": "" } });
}

/**
 * The project's first page from the composed groups: what changed since the person was last here, how far each plugin's own work has
 * come, at most three next steps, and in the margin where all of it was read from. No plugin is named here and none is listed for
 * its own sake: one with nothing new is counted in a single line.
 */
export function renderHome(data: SurfaceHomeDisplay, controls: Map<string, HomeControl>, view: HomePageView, fix?: CorrectionRender) {
  controls.clear();
  fix?.controls.clear();
  const byKey = new Map(data.display.rows.map(row => [subjectKey(row.owner, row.subject), row]));
  const overridesList = rowOverridesOf(view.layout);
  const overrides = new Map(overridesList.map(entry => [rowOverrideKey(entry.subject), entry]));
  const hiddenRowCount = overridesList.filter(entry => entry.hidden).length;
  const shown = shownObjects(data, byKey, overrides);
  const lede = pageLede(data), groups = new Set(data.groups.flatMap(group => group.kind === "plugin" && group.owner_plugin_id ? [group.owner_plugin_id] : []));
  const numbers = new Map(citedSources(lede?.lede).filter(source => groups.has(source)).map((source, index) => [source, index + 1]));
  const head = lede ? ledeHtml(lede, numbers, view, controls) : "";
  // One ink-blue button on the page: the invitation to write the page up has it before any next step.
  const inviting = Boolean(lede && !lede.lede.sentences.length && head);
  const filled = Boolean(data.recent?.events.length || data.recent?.issues.length || shown.length || lede?.lede.sentences.length || data.groups.some(group => group.kind === "plugin" && (group.state === "unreadable" || group.state === "disabled")));
  // The column is the person's blocks in their order (batch 113 home cut 1 + 1b + 2); newly installed plugins append visible by default (User 12-06 #13).
  const blocks = homeBlocks(view.layout, data.groups.flatMap(group => group.kind === "plugin" && group.owner_plugin_id ? [group.owner_plugin_id] : []));
  const outlineVisible = blocks.some(block => block.kind === "platform" && block.block === "outline" && !block.hidden);
  const draw = (block: HomeBlock): string => {
    if (block.kind === "text") return textBlockHtml(block);
    if (block.kind === "custom_page") return customPageBlockHtml(block);
    if (block.kind === "plugin") return pluginSection(data, block, byKey, controls, view, overrides, outlineVisible, fix);
    if (block.kind === "platform") {
      if (!filled) return block.block === "lede" ? head : "";
      if (block.block === "lede") return head || factsLine(data, block.count);
      if (block.block === "since") return sinceSection(data, view, controls, block.count);
      if (block.block === "outline") return outlineSections(data, byKey, controls, overrides, fix);
      return nextSection(data, shown, controls, !inviting && !view.starting, block.count);
    }
    return "";
  };
  const hasCustomVisible = blocks.some(block => (block.kind === "text" || block.kind === "custom_page") && !block.hidden);
  const body = view.adjusting
    ? adjustBar(Boolean(view.canUndo), Boolean(view.layout), hiddenRowCount) + blocks.map((block, index) => `<div class="home-block${block.hidden ? " is-hidden" : ""}" data-home-block="${e(blockKey(block))}">`
      + `<div class="home-block__head"><b>${e(blockName(block, data.display.owners))}</b>${block.hidden ? `<small>${e(layoutWord("workbench.home.layout.hidden"))}</small>` : ""}</div>`
      + adjustControls(block, index, blocks.length) + (block.hidden ? "" : draw(block)) + `</div>`).join("")
    : filled || hasCustomVisible
      ? blocks.filter(block => !block.hidden).map(draw).join("") + (filled ? "" : startSection(view, !inviting))
      : head + startSection(view, !inviting);
  const margin = marginHtml(data, shown, view, controls, numbers, Boolean(lede));
  // The label of the writing the sentences are from, with its version: it opens the plugin's own page, where the versions are.
  const version = lede?.lede.sentences.length && lede.open ? `<button type="button" class="mw-first-page__version" data-home-control="${e(openControl(lede.owner, lede.open, controls))}">${
    say(lede.lede.label)}${icon("chevron-down")}</button>` : "";
  return { column: body, margin, version };
}

export function renderHomePeek(data: SurfaceHomeDisplay, row: SurfaceHomeRowDisplay, controls: Map<string, HomeControl>, framed?: readonly FramedSurfaceControl[]) {
  const id = controlKey(subjectKey(row.owner, row.subject), "peek-open");
  controls.set(id, objectControl(row, "open"));
  return renderPresentationForm(row.declaration, "peek", { locale: null, ownerDisplay: ownerOf(data, row.owner), read: row.read,
    actions: framed ?? [{ key: id, label: home("workbench.home.open"), primary: true }] });
}

/** Other positions select their own group; the form, owner words, fields and row controls are the same as Home. */
export function renderPositionGroup(data: SurfaceHomeDisplay, index: number, controls: Map<string, HomeControl>, framed?: readonly FramedSurfaceControl[], fix?: CorrectionRender) {
  const group = data.groups[index];
  if (!group) return { html: "", count: 0 };
  fix?.controls.clear();
  const head = correctionHeader(data, index, fix);
  if (fix?.headerOnly) return { html: head, count: 0 };
  const rows = rowList(data, group, controls, new Map(data.display.rows.map(row => [subjectKey(row.owner, row.subject), row])), framed, fix);
  return { html: head + rows.html, count: rows.count, overflow: group.overflow?.count };
}
