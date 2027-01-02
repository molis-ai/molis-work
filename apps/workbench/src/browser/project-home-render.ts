import { homeBlocks } from "@molis-ai/molis-work-contracts/services/home-blocks";
import type { ActionReference, ActionSubject, OpenTarget, WorkEventWindow } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HomePlatformBlock } from "@molis-ai/molis-work-contracts/platform/presentation";
import type {
  HomeBlock, HomeLayout, HomePieceContent, HomeRowOverride,
  SurfaceGroup, SurfaceHomeEnable, SurfaceHomeStart, SurfaceItem, SurfaceLede, SurfaceOutlineNode, SurfacePluginCard,
} from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { BackgroundTaskRow } from "@molis-ai/molis-work-contracts/services/mainline";
import { taskStopped } from "@molis-ai/molis-work-contracts/services/work-line";
import type { SurfaceDisplayCorrection, SurfaceHomeDisplay, SurfaceHomeRowDisplay } from "@molis-ai/molis-work-design-system";
import {
  activeUiLocale, escapeHtml as e, format, icon, PLUGIN_ICON_NAMES, renderBadge, renderButton, renderFirstPageMargin,
  renderFirstPageSection, renderFirstPageSource, renderMenu, renderMenuItem, renderPresentationForm,
  renderProgressSegments, say, stateRingFamily, type FirstPageTurn, type PresentationFormValues,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import { addPanel, cellHtml, editBar, figureHtml, overPage, variantOf, type AddView, type CellContent, type CellView, type EditBarView } from "./home/cells.js";
import { goingHtml } from "./home/going.js";
import { sessionsHtml, type SessionNews } from "./home/sessions.js";
import { inkHtml, pictureHtml } from "./home/pieces.js";
import type { ProposedChange, Standing } from "./home/proposal.js";
import { rowOverrideKey, rowOverridesOf, widthOf } from "./home/layout.js";


type PresentationAction = NonNullable<PresentationFormValues["actions"]>[number];
export type CorrectionControls = Map<string, SurfaceDisplayCorrection>;
export type CorrectionRender = { controls: CorrectionControls; recovery?: ActionSubject; defaults?: boolean; headerOnly?: boolean; quiet?: boolean };
export const restoreObject = "surface-correction:restore";
export const restorePosition = "surface-correction:restore-position";

const CORRECTION_KEYS = {
  "confirm-reset": "workbench.surfaces.correct.confirm-reset",
  failed: "workbench.surfaces.correct.failed",
  card: "workbench.surfaces.correct.form.card",
  chip: "workbench.surfaces.correct.form.chip",
  peek: "workbench.surfaces.correct.form.peek",
  row: "workbench.surfaces.correct.form.row",
  pin: "workbench.surfaces.correct.pin",
  remove: "workbench.surfaces.correct.remove",
  removed: "workbench.surfaces.correct.removed",
  restore: "workbench.surfaces.correct.restore",
  "restore-position": "workbench.surfaces.correct.restore-position",
  saved: "workbench.surfaces.correct.saved",
  attention: "workbench.surfaces.correct.scope.attention",
  conversation: "workbench.surfaces.correct.scope.conversation",
  discussion: "workbench.surfaces.correct.scope.discussion",
  home: "workbench.surfaces.correct.scope.home",
  "plugin-slot": "workbench.surfaces.correct.scope.plugin-slot",
} as const;

type Position = NonNullable<SurfaceHomeDisplay["position"]>;
export const hasCorrectionScope = (position: Position | undefined): position is Position & { kind: keyof typeof CORRECTION_KEYS } =>
  !!position && Object.hasOwn(CORRECTION_KEYS, position.kind);

export const correctionText = (id: keyof typeof CORRECTION_KEYS) => say.text({ owner: "workbench", key: CORRECTION_KEYS[id] });

/** What can be corrected about one thing here: a menu, or the button itself when there is only the one (「remove」 is always offered). */
export function correctionMenu(items: readonly PresentationAction[], className = "") {
  const [only, second] = items;
  if (!only) return "";
  if (!second) return renderButton({ label: only.label, variant: "ghost", icon: "x", iconOnly: true, className, attrs: { title: only.label, "data-presentation-action": only.key } });
  const more = say.text({ owner: "workbench", key: "common.presentation.more" });
  return '<details class="mw-presentation__more ' + className + '"><summary aria-haspopup="menu" aria-label="' + e(more)
    + '" class="mw-btn mw-btn--ghost mw-btn--icon mw-btn--icon-only">' + icon("more") + "</summary>"
    + renderMenu({ items: items.map(({ key, label }) => renderMenuItem({ label, attrs: { "data-presentation-action": key } })).join("") }) + "</details>";
}

export function objectCorrections(data: SurfaceHomeDisplay, group: SurfaceGroup, item: SurfaceItem, controls?: CorrectionControls): PresentationAction[] {
  const position = data.position;
  if (!controls || !position?.forms.length || item.state !== "ok") return [];
  const choices: PresentationAction[] = [], subject = item.subject, expected_revision = data.corrections_revision;
  const add = (correction: SurfaceDisplayCorrection, label: keyof typeof CORRECTION_KEYS) => {
    const key = JSON.stringify(["surface-correction", item.owner_plugin_id, subject, correction.correction, correction.form]);
    controls.set(key, correction); choices.push({ key, label: correctionText(label) });
  };
  for (const form of position.forms) if (form !== item.form && position.forms.length > 1)
    add({ correction: "form", form, subject, expected_revision }, form);
  if (position.pin && group.kind !== "attention") add({ correction: "pin", subject, expected_revision }, "pin");
  add({ correction: "remove", subject, expected_revision }, "remove");
  if (expected_revision !== "0") add({ correction: "reset", subject, expected_revision }, "restore");
  return choices;
}

const restoreButton = () => renderButton({ label: correctionText("restore-position"), variant: "ghost", className: "surface-correction-default",
  attrs: { "data-presentation-action": restorePosition } });

export function correctionHeader(data: SurfaceHomeDisplay, index: number, options: CorrectionRender | undefined) {
  const position = data.position;
  if (!options || !hasCorrectionScope(position) || !position.forms.length) return "";
  const { controls, recovery, defaults = true, headerOnly } = options, expected_revision = data.corrections_revision;
  const hasRows = !!data.groups[index]?.items.length;
  // Restoring is offered once there is something to restore.
  const settings = defaults && expected_revision !== "0";
  if (!settings && !hasRows && !recovery) return "";
  if (settings) controls.set(restorePosition, { correction: "reset", expected_revision });
  if (recovery) controls.set(restoreObject, { correction: "reset", subject: recovery, expected_revision });
  if (headerOnly) return settings ? restoreButton() : "";
  // A page that says how it is ordered in its own headings (`quiet`) shows this line only once the person has changed something.
  if (options.quiet && expected_revision === "0" && !recovery) return "";
  const reason = options.quiet ? undefined : position.reasons?.[index] ?? data.reason;
  const showScope = position.kind !== "plugin-slot" || settings || recovery;
  return '<div class="surface-correction-reason" data-surface-correction-reason><div>'
    + (reason ? "<p>" + say(reason) + "</p>" : "")
    + (showScope ? "<small>" + e(correctionText(position.kind)) + "</small>" : "") + "</div>"
    + (settings ? restoreButton() : "")
    + (recovery ? '<div class="surface-correction-recovery" role="status">' + e(correctionText("removed")) + renderButton({
      label: correctionText("restore"), variant: "ghost", attrs: { "data-presentation-action": restoreObject },
    }) + "</div>" : "") + "</div>";
}

// ---- the home's own words ------------------------------------------------------------------------------------------------------------

const BLOCK_TITLES = {
  lede: "workbench.home.layout.block.lede",
  since: "workbench.home.recent",
  going: "workbench.home.layout.block.going",
  sessions: "workbench.sessions.navigation-name",
  outline: "workbench.home.layout.block.outline",
} as const satisfies Record<HomePlatformBlock, string>;

export const layoutWord = (key: string, args?: Record<string, number | string>): string => say.text({ owner: "workbench", key,
  ...(args ? { args: Object.entries(args).map(([name, value]) => typeof value === "number" ? { name, kind: "number" as const, number: value } : { name, kind: "text" as const, text: value }) } : {}) });

const CHANGE_KEYS = { added: "workbench.home.ask.change-added", away: "workbench.home.ask.change-away", changed: "workbench.home.ask.change-changed", moved: "workbench.home.ask.change-moved" } as const satisfies Record<ProposedChange["kind"], string>;
const PIECE_TITLES = {
  picture: "workbench.home.add.picture", ink: "workbench.home.add.ink", page: "workbench.home.layout.custom-block-untitled", card: "workbench.home.add.card",
} as const satisfies Record<HomePieceContent["kind"], string>;

/** Where a page the assistant made stands. Its isolated frame is mounted when it comes into view (C-05/C-10). */
const pageHtml = (block: Extract<HomeBlock, { kind: "piece" }>, title: string): string => renderFirstPageSection({ title, attrs: { "data-home-group": "page:" + block.id,
  "data-home-custom-block": block.id, "data-home-custom-asset": block.piece_id }, body: `<div class="home-custom-block__slot" data-home-custom-slot="${e(block.piece_id)}" data-home-custom-title="${e(title)}"></div>` });

/** The default number of rows a block opens with, when the person has not set one (「自你上次来」 opens with fewer when nothing is new). */
export const BLOCK_ROWS = { going: 5, sessions: 5, since: 6, recent: 4, lede: 3, plugin: 5 } as const;

/** A text block as the person wrote it: plain text, never markup (C-05). */
export const textHtml = (body: string): string =>
  body.trim() ? `<div class="home-text-block"><p>${e(body)}</p></div>` : "";

// ---- home & position surface rendering ---------------------------------------------------------------------------------------------

type ObjectTarget = { kind: "object" | "peek" | "open_result" | "place" | "hand_off"; subject: SurfaceItem["subject"];
  installation: SurfaceHomeRowDisplay["installation"]; revision?: string };
type CardTarget = SurfaceHomeStart | SurfaceHomeEnable | NonNullable<SurfacePluginCard["open"]>;
export type HomeControl = { owner_plugin_id: string; target: CardTarget | ObjectTarget | { kind: "recent_event"; event: { window: WorkEventWindow; source: ActionReference; event_id: string; target: OpenTarget } } };
export type FramedSurfaceControl = { owner: string; subject: SurfaceItem["subject"]; kind: string; command?: string } & PresentationAction;
export const subjectKey = (owner: string, subject: SurfaceItem["subject"]) => JSON.stringify([owner, subject.kind, subject.id]);

const TURN_KEYS = {
  idle: "workbench.home.word.idle",
  changed: "workbench.home.word.changed",
  waiting: "workbench.home.word.waiting",
  blocked: "workbench.home.word.blocked",
} as const;

const home = (key: string, count?: number, numbers?: Record<string, number>): string =>
  layoutWord(key, count === undefined && !numbers ? undefined : (numbers ?? { count: count! }));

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
  return { ...data.display.owners[owner], name: data.display.owners[owner]?.name || home("workbench.home.plugin-name-unavailable"), hue: data.display.owners[owner]?.hue ?? "gray" };
}

export const isPlacementControl = (kind: string) => kind === "place" || kind === "hand_off";
function objectControl(row: SurfaceHomeRowDisplay, action: "open" | "peek" | "place" | "hand_off"): HomeControl {
  return { owner_plugin_id: row.owner, target: { kind: action === "open" ? "object" : action, installation: row.installation, subject: row.subject,
    ...(isPlacementControl(action) && row.read.state === "ok" && "revision" in row.read ? { revision: row.read.revision } : {}) } };
}

type RowPlace = { page?: boolean; pin?: boolean; node?: SurfaceOutlineNode; overrides?: ReadonlyMap<string, HomeRowOverride> };

function homeRowOverrideChoices(item: SurfaceItem, override: HomeRowOverride | undefined, pin?: boolean): PresentationAction[] {
  const encoded = `${encodeURIComponent(item.subject.kind)}:${encodeURIComponent(item.subject.id)}`;
  const choices: PresentationAction[] = [];
  const otherForm = item.form === "card" ? "row" : "card";
  choices.push({ key: `layout:row-form:${otherForm}:${encoded}`, label: correctionText(otherForm), primary: false });
  if (pin && item.state === "ok" && override?.pinned_position !== 0)
    choices.push({ key: `layout:row-pin:${encoded}`, label: correctionText("pin"), primary: false });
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
    // A row's own actions are all at rest.
    return [{ key: id, label: ref === "open" ? home("workbench.home.open") : common(ref), primary: false }];
  });
  const read = "values" in row.read && !mixed ? { ...row.read, values: Object.fromEntries(Object.entries(row.read.values ?? {}).filter(([key]) =>
    row.declaration.fields.find(field => field.key === key)?.role !== "held_in")) } : row.read;
  const corrections = read.state === "ok" && !row.fallback
    ? place.page ? homeRowOverrideChoices(effectiveItem, override, place.pin) : objectCorrections(data, group, effectiveItem, fix?.controls)
    : [];
  const peek = actions.some(action => action.key.endsWith(":peek")) && (read.state === "ok" || read.state === "stale") ? controlKey(key, "peek") : "";
  const open = actions.find(action => action.key.endsWith(":open"))?.key ?? "";
  const quiet = !!place.page && effectiveItem.form === "row";
  const moves = quiet ? actions.filter(action => action.key.endsWith(":place") || action.key.endsWith(":hand_off")) : [];
  const progress = place.node?.progress ? renderProgressSegments({ ...place.node.progress, label: home("workbench.home.progress", undefined, place.node.progress) }) : "";
  return `<div class="home-row${place.page ? " mw-first-page__row" : ""}" data-home-row="${e(key)}" data-home-owner="${e(row.owner)}" data-home-subject-kind="${e(row.subject.kind)}" data-home-subject-id="${e(row.subject.id)}"${
    place.node ? ` data-first-page-depth="${place.node.depth}"` : ""}${peek ? ` data-home-row-peek="${e(peek)}"` : ""}${place.page && !peek && open ? ` data-home-row-open="${e(open)}"` : ""}>
    ${renderPresentationForm(row.declaration, effectiveItem.form, { locale: activeUiLocale(), ownerDisplay: ownerOf(data, row.owner), read,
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

export interface HomePageView {
  since: string | null; readAt: string; settingsHref(section: string): string; arrangeHref?: string;
  showAll?: boolean; opened?: ReadonlySet<string>;
  layout?: HomeLayout | null; canUndo?: boolean; starting?: boolean; personal?: boolean;
  cells: CellView;
  /** What was handed over and has not ended, in the order it is shown. */
  going?: readonly BackgroundTaskRow[];
  /** The outside sessions with something new in them, while the project is followed. */
  sessions?: SessionNews;
  /** What can be put on the page, while it is being customized. */
  add?: Pick<AddView, "offers" | "picking" | "said">; pending?: EditBarView["pending"]; undone?: boolean;
  /** Where the page's facts were read from is unfolded. */
  sourcesOpen?: boolean;
  asking?: EditBarView["asking"];
  /** A suggested page, drawn as it would be; nothing of it is saved. */
  proposal?: { blocks: readonly HomeBlock[]; why: string; changes: readonly ProposedChange[] } | null;
  /** What a drawn block says beside itself. */
  beside?(block: Extract<HomeBlock, { kind: "piece" }>, piece: HomePieceContent): string;
}

const NOTHING: ReadonlySet<string> = new Set();
interface Shown { item: SurfaceItem; row: SurfaceHomeRowDisplay; group: SurfaceGroup; waiting: boolean; at: string | null; turn: FirstPageTurn }

const valueOf = (row: SurfaceHomeRowDisplay, key: string | undefined) => key && "values" in row.read ? row.read.values?.[key] : undefined;
function timeOf(row: SurfaceHomeRowDisplay): string | null {
  const field = row.declaration.fields.find(field => (field.role === "updated_at" || field.role === "happened_at") && typeof valueOf(row, field.key) === "string");
  const at = field ? valueOf(row, field.key) as string : "";
  return at && Number.isFinite(Date.parse(at)) ? at : null;
}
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
const thisYear = (at: string) => new Date(at).getFullYear() === new Date().getFullYear();
/** 「读于 …」 for the margin: when the page's facts were last read. */
export const homeReadAt = (at: string) => homeAt("workbench.home.read-at", at);
const homeAt = (key: string, at: string) => say.text({ owner: "workbench", key, args: [dateArg("at", at, sameDay(at) ? "time" : "datetime")] });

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
  return all;
}

function sinceSection(data: SurfaceHomeDisplay, view: HomePageView, controls: Map<string, HomeControl>, count?: number, name?: string) {
  const recent = data.recent;
  if (!recent?.events.length && !recent?.issues.length) return { body: "" };
  const fresh = recent.events.filter(event => after(event.occurred_at, view.since));
  const since = Boolean(view.since && fresh.length), pool = since ? fresh : recent.events;
  const defaultRows = since ? BLOCK_ROWS.since : BLOCK_ROWS.recent;
  const opening = Math.min(pool.length, count ?? defaultRows), more = recent.events.length - opening;
  const rows = view.showAll ? recent.events : pool.slice(0, opening);
  const onlySince = since && (!view.showAll || fresh.length === recent.events.length);
  const list = rows.map(event => {
    const key = "recent:" + event.id;
    if (event.open) controls.set(key, { owner_plugin_id: event.source.provider_id!, target: { kind: "recent_event",
      event: { window: recent.window, source: event.source, event_id: event.event_id, target: event.open } } });
    const title = event.open ? `<button type="button" class="mw-first-page__link" data-home-control="${e(key)}">${e(event.title)}</button>` : e(event.title);
    const summary = event.summary && event.summary !== event.title ? `<small>${e(event.summary)}</small>` : "";
    return `<div class="home-recent-row" data-home-recent="${e(event.id)}"><time datetime="${e(event.occurred_at)}">${e(format.date(event.occurred_at, sameDay(event.occurred_at) ? "time" : thisYear(event.occurred_at) ? "month-day" : "date"))}</time><div>${title}${summary}</div></div>`;
  }).join("");
  const fold = !more ? null : view.showAll ? { key: "less", label: home("workbench.home.show-less") } : { key: "more", label: home("workbench.home.since-more", more) };
  const quiet = (fold ? `<p class="mw-first-page__quiet"><button type="button" class="mw-first-page__link" data-home-control="${fold.key}" aria-expanded="${fold.key === "less"}">${e(fold.label)}</button></p>` : "")
    + recent.issues.map((_, index) => `<p class="mw-first-page__quiet" data-home-recent-issue="${index}">${e(home("workbench.home-event-actions.source-unavailable"))}</p>`).join("");
  const body = renderFirstPageSection({ title: name ?? home(onlySince ? "workbench.home.since" : "workbench.home.recent"), note: onlySince ? homeAt("workbench.home.since-after", view.since!) : undefined,
    attrs: { "data-home-group": "since" }, body: `<div class="home-rows mw-first-page__rows">${list || (recent.issues.length ? "" : `<p class="mw-first-page__quiet">${e(home("workbench.home.recent-empty"))}</p>`)}</div>` + quiet });
  return { body, defaultRows };
}

function outlineSections(data: SurfaceHomeDisplay, byKey: ReadonlyMap<string, SurfaceHomeRowDisplay>, controls: Map<string, HomeControl>,
  overrides: ReadonlyMap<string, HomeRowOverride>, fix?: CorrectionRender): string {
  return data.groups.filter(group => group.kind === "outline" && group.title && group.outline?.length).map(group => {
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

function pageLede(data: SurfaceHomeDisplay): { owner: string; lede: SurfaceLede; open?: NonNullable<SurfacePluginCard["open"]> } | undefined {
  const group = data.groups.find(group => group.kind === "plugin" && group.state !== "disabled" && group.owner_plugin_id && group.plugin_card?.lede);
  return group && { owner: group.owner_plugin_id!, lede: group.plugin_card!.lede!, ...(group.plugin_card!.open ? { open: group.plugin_card!.open } : {}) };
}
const citedSources = (lede: SurfaceLede | undefined) => [...new Set(lede?.sentences.flatMap(sentence => sentence.sources ?? []) ?? [])];
const openControl = (owner: string, target: NonNullable<SurfacePluginCard["open"]>, controls: Map<string, HomeControl>, subject?: SurfaceItem["subject"]) => {
  const id = controlKey(owner, subject ? `open:${subject.kind}:${subject.id}` : "open");
  // What the lede names is not a row of the page: its owner proves it when it is opened.
  controls.set(id, { owner_plugin_id: owner, target: subject ? { kind: "open_result", installation: target.installation, subject } : target });
  return id;
};
/** The newest of what the plugin writes at times the person set: which one, when, and how it begins. */
function latestHtml({ lede: { latest }, owner, open }: NonNullable<ReturnType<typeof pageLede>>, controls: Map<string, HomeControl>): string {
  if (!latest) return "";
  const at = globalThis.format.date(latest.at, sameDay(latest.at) ? "time" : thisYear(latest.at) ? "month-day-time" : "datetime");
  const inside = `<span>${say(latest.label)} <time datetime="${e(latest.at)}">${e(at)}</time></span>${latest.text ? `<strong>${e(latest.text)}</strong>` : ""}`;
  return open ? `<button type="button" class="mw-first-page__latest" data-home-latest data-home-control="${e(openControl(owner, open, controls, latest.subject))}">${inside}${icon("chevron-right")}</button>` : `<p class="mw-first-page__latest" data-home-latest>${inside}</p>`;
}

function ledeHtml(page: NonNullable<ReturnType<typeof pageLede>>, numbers: ReadonlyMap<string, number>, view: HomePageView, controls: Map<string, HomeControl>): string {
  return sentencesHtml(page, numbers, view, controls) + latestHtml(page, controls);
}
function sentencesHtml(page: NonNullable<ReturnType<typeof pageLede>>, numbers: ReadonlyMap<string, number>, view: HomePageView, controls: Map<string, HomeControl>): string {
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
    const gap = /[。！？；…」』）]$/u.test(sentence.text.trimEnd()) ? "" : " ";
    return `<span${cls ? ` class="${cls}"` : ""}${sentence.mark ? ` data-home-sentence="${sentence.mark}"` : ""}>${e(sentence.text)}</span>${cites.length ? `<sup>${cites.join(",")}</sup>` : ""}${gap}`;
  }).join("")}</p>`;
}

/** The plugins the facts line speaks for, where nobody has written the page's lede. */
const factsOf = (data: SurfaceHomeDisplay, count: number = BLOCK_ROWS.lede) =>
  data.groups.filter(group => group.kind === "plugin" && group.state !== "disabled" && group.plugin_card?.summary && group.items.length).slice(0, count);
function factsLine(data: SurfaceHomeDisplay, count?: number): string {
  const summaries = factsOf(data, count).map(group => say.text(group.plugin_card!.summary!));
  return summaries.length ? `<p class="mw-first-page__facts" data-home-facts>${summaries.map(e).join('<span aria-hidden="true">　·　</span>')}</p>` : "";
}

function pluginSection(data: SurfaceHomeDisplay, block: Extract<HomeBlock, { kind: "plugin" }>, byKey: ReadonlyMap<string, SurfaceHomeRowDisplay>,
  controls: Map<string, HomeControl>, view: HomePageView, overrides: ReadonlyMap<string, HomeRowOverride>, outlineVisible: boolean, above: ReadonlySet<string>, told: ReadonlySet<string>, fix?: CorrectionRender): string {
  const group = data.groups.find(group => group.kind === "plugin" && group.owner_plugin_id === block.plugin_id);
  if (!group) return "";
  const outlined = outlineVisible && !block.form
    ? new Set(data.groups.flatMap(g => g.kind === "outline" ? (g.outline ?? []).map(node => subjectKey(g.owner_plugin_id!, node.subject)) : []))
    : null;
  // What waits for the person is composed apart from the rest and stands first among its plugin's own: the page has one place for a thing.
  const waiting = data.groups.flatMap(from => from.kind === "attention" ? from.items.filter(item => item.owner_plugin_id === block.plugin_id) : []);
  let said = 0;
  // A local pin takes effect while the Host is still saving. Keep the position's order for ties and for everything asking for attention.
  const canPin = data.position?.kind === "home" && data.position.pin && data.position.forms.length > 0;
  const rank = (item: SurfaceItem) => overrides.get(rowOverrideKey(item.subject))?.pinned_position ?? Number.POSITIVE_INFINITY;
  const regular = canPin && overrides.size ? [...group.items].sort((a, b) => rank(a) - rank(b)) : group.items;
  const items = [...waiting, ...regular].flatMap((item, index) => {
    if (overrides.get(rowOverrideKey(item.subject))?.hidden) return [];
    const key = subjectKey(item.owner_plugin_id, item.subject);
    if (above.has(key)) { said++; return []; }
    if (outlined?.has(key)) return [];
    const row = byKey.get(key);
    return row ? [{ item: block.form ? { ...item, form: block.form } : item, row, pin: canPin && index >= waiting.length }] : [];
  });
  const key = block.id, opened = view.opened?.has(key) ?? false, rows = opened ? items : items.slice(0, block.count ?? BLOCK_ROWS.plugin);
  const more = items.length - rows.length, unread = group.state === "unreadable" || group.state === "reading" ? group.state : null;
  if (!rows.length && !unread) return "";
  // What the home has not read of this plugin is on the plugin's own page. While rows are folded away one count says both.
  const rest = group.plugin_card?.rest ?? 0, open = rest && !more ? group.plugin_card?.open : undefined, restKey = controlKey(block.plugin_id, "rest");
  if (open) controls.set(restKey, { owner_plugin_id: block.plugin_id, target: open });
  const fold = more > 0 ? { key: "more:" + key, label: home("workbench.home.since-more", more + rest) } : opened && items.length > (block.count ?? BLOCK_ROWS.plugin) ? { key: "less:" + key, label: home("workbench.home.show-less") } : null;
  // Said once: the line at the top of the page has it already.
  const summary = group.plugin_card?.summary && !told.has(block.plugin_id) ? say.text(group.plugin_card.summary) : undefined;
  return renderFirstPageSection({ title: block.name ?? ownerOf(data, block.plugin_id).name, ...(summary ? { note: summary } : {}), attrs: { "data-home-group": "plugin:" + block.plugin_id },
    body: `<div class="home-rows mw-first-page__rows">${rows.map(({ item, row, pin }) => rowHtml(row, item, group, data, controls, false, undefined, fix, { page: true, pin, overrides })).join("")}</div>`
      + (fold ? `<p class="mw-first-page__quiet"><button type="button" class="mw-first-page__link" data-home-control="${e(fold.key)}" aria-expanded="${fold.key.startsWith("less:")}">${e(fold.label)}</button></p>` : "")
      + (rest && !more ? `<p class="mw-first-page__quiet">${open ? `<button type="button" class="mw-first-page__link" data-home-control="${e(restKey)}">${e(home("workbench.home.since-more", rest))}</button>` : e(home("workbench.home.since-more", rest))}</p>` : "")
      + (said ? `<p class="mw-first-page__quiet">${e(home("workbench.home.hidden-above", said))}</p>` : "")
      + (unread ? `<p class="mw-first-page__quiet">${e(home(unread === "reading" ? "workbench.home.word.reading" : "workbench.home.word.unreadable"))}</p>` : "") });
}

/**
 * An empty page's own ways to begin, one quiet row each: what it is called, then what it does. The whole row is the way in, so no row
 * carries a button, and none of them is the page's lead: that is the input, which stands in the middle of an empty project
 * (browser/assistant/home-start.ts) and is not said again here.
 */
function startSection(view: HomePageView, empty: boolean): string {
  if (view.starting) return "";
  if (typeof document !== "undefined" && document.body?.dataset.projectReadOnly === "true") {
    return `<section class="home-start" data-home-group="start">${view.personal ? "" : `<p class="mw-first-page__facts">${e(home("workbench.home.empty"))}</p>`}</section>`;
  }
  const words = (title: string, why: string) => `<b>${e(home(title))}</b><span>${e(home(why))}</span>`;
  const bring = `<a class="home-start__row" href="${e(view.settingsHref("workspaces"))}" data-home-start="bring">${icon("folder")}${words("workbench.home.start.bring", "workbench.home.start.bring-why")}</a>`;
  const more = view.arrangeHref
    ? `<a class="home-start__row" href="${e(view.arrangeHref)}" data-home-start="scene">${icon("grid")}${words("workbench.arrange.home", "workbench.arrange.home-why")}</a>`
    : `<button type="button" class="home-start__row" data-home-control="picker">${icon("plus")}${words("workbench.home.start.plugins", "workbench.home.start.plugins-why")}</button>`;
  return `<section class="home-start" data-home-group="start"${empty && !view.personal ? " data-empty-project" : ""}>${view.personal ? "" : `<p class="mw-first-page__facts">${e(home("workbench.home.empty"))}</p>`}<div class="home-start__rows">${bring}${more}</div></section>`;
}

function marginHtml(data: SurfaceHomeDisplay, shown: readonly Shown[], view: HomePageView, controls: Map<string, HomeControl>, numbers: ReadonlyMap<string, number>, written: boolean): string {
  const link = (key: string, control: string) => ` · <button type="button" class="mw-first-page__link" data-home-control="${e(control)}">${e(home(key))}</button>`;
  let quiet = 0, unread = 0;
  const groups = data.groups.filter(group => group.kind === "plugin" && group.owner_plugin_id);
  const sources = [...groups.filter(group => numbers.has(group.owner_plugin_id!)).sort((a, b) => numbers.get(a.owner_plugin_id!)! - numbers.get(b.owner_plugin_id!)!),
    ...groups.filter(group => !numbers.has(group.owner_plugin_id!))].map(group => {
    const owner = group.owner_plugin_id!, display = ownerOf(data, owner), card = group.plugin_card;
    const mine = shown.filter(entry => entry.row.owner === owner);
    const unreadable = group.state === "unreadable" || mine.some(entry => entry.row.read.state === "unreadable");
    const turn: FirstPageTurn = mine.some(entry => entry.turn === "waiting") ? "waiting" : mine.some(entry => entry.turn === "blocked") ? "blocked"
      : mine.some(entry => after(entry.at, view.since)) ? "changed" : "idle";
    const reading = !unreadable && group.state === "reading";
    if (unreadable) unread++;
    if (group.state !== "disabled" && !unreadable && !reading && !mine.length && !numbers.has(owner)) { quiet++; return ""; }
    const control = (suffix: string, target: HomeControl["target"] | undefined) => {
      if (!target) return undefined;
      const id = controlKey(owner, suffix);
      controls.set(id, { owner_plugin_id: owner, target });
      return id;
    };
    const open = control("open", card?.open), enable = group.state === "disabled" ? control("enable", card?.enable) : undefined;
    const word = group.state === "disabled" ? home(card?.on_trial ? "workbench.plugin-trial.off-here" : "workbench.home.word.disabled") : unreadable ? home("workbench.home.word.unreadable") : reading ? home("workbench.home.word.reading") : group.state === "stale" ? home("workbench.home.word.stale") : home(TURN_KEYS[turn]);
    return renderFirstPageSource({ ...(numbers.has(owner) ? { index: numbers.get(owner)! } : {}), icon: display.icon && PLUGIN_ICON_NAMES.includes(display.icon) ? display.icon : "package", name: display.name, word,
      turn: group.state === "disabled" || unreadable || reading || group.state === "stale" ? "idle" : turn, ...(open ? { control: { "data-home-control": open } } : {}),
      after: enable ? link("workbench.home.enable", enable) : unreadable ? link("workbench.home.word.reread", "refresh") : "",
      attrs: { "data-home-card": owner, "data-home-state": unreadable ? "unreadable" : group.state } });
  }).join("");
  const add = written ? "" : `<div class="mw-first-page__add" data-home-write>${e(home("workbench.home.write-hint"))} <button type="button" class="mw-first-page__link" data-home-control="picker">${e(home("workbench.home.write-link"))}</button></div>`;
  return renderFirstPageMargin({ title: home("workbench.home.sources"), note: sources ? homeReadAt(view.readAt) : undefined, ...(unread ? { more: home("workbench.home.sources-unread", unread) } : {}), open: view.sourcesOpen ?? false, sources,
    rest: quiet ? home(sources ? "workbench.home.rest" : "workbench.home.quiet-sources", quiet)
      : sources ? undefined : home("workbench.home.no-sources"),
    foot: (sources ? add : "") + `<div class="mw-first-page__all"><button type="button" class="mw-first-page__link" data-home-control="picker">${e(home("workbench.home.all-plugins"))}</button></div>`,
    attrs: { "data-home-sources": "" } });
}

function waitingStatus(group: SurfaceGroup | undefined, where: "home" | "position"): string {
  if (group?.kind !== "attention" || group.state !== "unreadable") return "";
  const retry = where === "home" ? 'data-home-control="refresh"' : "data-home-position-retry";
  return `<p class="mw-first-page__quiet" role="status" data-home-waiting-status>${e(home("workbench.home.waiting-incomplete"))} <button type="button" class="mw-first-page__link" ${retry}>${e(home("workbench.home.word.reread"))}</button></p>`;
}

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
  const status = waitingStatus(data.groups.find(group => group.kind === "attention"), "home");
  const going = view.going ?? [], filled = Boolean(status || going.length || view.sessions?.rows.length || data.recent?.events.length || data.recent?.issues.length || shown.length || lede?.lede.sentences.length || lede?.lede.latest || data.groups.some(group => group.kind === "plugin" && (group.state === "unreadable" || group.state === "disabled")));
  const proposal = view.cells.editing ? view.proposal : undefined, look: CellView = proposal ? { ...view.cells, editing: false, suggested: true } : view.cells;
  const blocks = proposal ? [...proposal.blocks] : homeBlocks(view.layout, [...groups]);
  const outlineVisible = blocks.some(block => block.kind === "platform" && block.block === "outline" && !block.hidden);
  // One thing stands on the page once: what is under way is listed there, and the plugin it belongs to says how many of its own are.
  const underWay = new Set(data.groups.flatMap(({ items }) => items).filter(({ owner_plugin_id, subject }) => going.some(({ open }) => open?.id === subject.id && open.surface === owner_plugin_id))
    .map(({ owner_plugin_id, subject }) => subjectKey(owner_plugin_id, subject)));
  const goingAt = blocks.findIndex(block => block.kind === "platform" && block.block === "going" && !block.hidden);
  const standsAfterGoing = (block: HomeBlock) => goingAt >= 0 && blocks.indexOf(block) > goingAt;
  const factsBlock = blocks.find(block => block.kind === "platform" && block.block === "lede" && !block.hidden);
  const told = new Set(factsBlock && !head && filled ? factsOf(data, factsBlock.kind === "platform" ? factsBlock.count : undefined).map(group => group.owner_plugin_id!) : []);
  /** What the block is called and what stands in it. The name the person gave it takes the place of its own everywhere. */
  const content = (block: HomeBlock): CellContent => {
    if (block.kind === "text") {
      const body = textHtml(block.body);
      return { title: block.name ?? layoutWord("workbench.home.layout.text-untitled"), bare: !block.name, body: block.name ? renderFirstPageSection({ title: block.name, body }) : body };
    }
    if (block.kind === "figure") {
      const read = view.cells.figures.get(block.id), title = block.name ?? (read?.title ? say.text(read.title) : ownerOf(data, block.plugin_id).name), variant = variantOf(read, block.plugin_id, title);
      return { title, body: renderFirstPageSection({ title, ...(variant ? { note: variant } : {}), attrs: { "data-home-figure": block.id }, body: figureHtml(block, title, view.cells) }) };
    }
    if (block.kind === "view") {
      const offer = data.views?.find(view => view.plugin_id === block.plugin_id && view.view_id === block.view_id), title = block.name ?? offer?.title ?? ownerOf(data, block.plugin_id).name;
      // The frame is the plugin's own document, and the section keeps its shape where the plugin is not running here.
      return { title, body: renderFirstPageSection({ title, attrs: { "data-home-group": "view:" + block.id }, body: offer
        ? `<iframe class="home-view" data-height="${e(offer.height)}" title="${e(title)}" loading="lazy" src="${e(view.cells.frame(block.plugin_id, block.view_id))}"></iframe>`
        : `<p class="mw-first-page__quiet">${e(home(data.groups.some(group => group.owner_plugin_id === block.plugin_id && group.state === "disabled") ? "workbench.home.word.disabled" : "workbench.home.figure.unoffered"))}</p>` }) };
    }
    if (block.kind === "plugin") {
      return { title: block.name ?? ownerOf(data, block.plugin_id).name, body: pluginSection(data, block, byKey, controls, view, overrides, outlineVisible, standsAfterGoing(block) ? underWay : NOTHING, told, fix), defaultRows: BLOCK_ROWS.plugin };
    }
    if (block.kind === "platform") {
      const title = block.name ?? layoutWord(BLOCK_TITLES[block.block]);
      if (block.block === "lede") return { title, bare: true, body: head || (filled ? factsLine(data, block.count) : "") };
      if (block.block === "going") return { title, body: goingHtml(going, title, block.count ?? BLOCK_ROWS.going, view.opened?.has("platform:going") ?? false), defaultRows: BLOCK_ROWS.going };
      if (block.block === "sessions") return { title, body: view.sessions ? sessionsHtml(view.sessions, title, block.count ?? BLOCK_ROWS.sessions, view.opened?.has("platform:sessions") ?? false) : "", defaultRows: BLOCK_ROWS.sessions };
      if (!filled) return { title, body: "" };
      if (block.block === "since") return { title, ...sinceSection(data, view, controls, block.count, block.name) };
      return { title, body: block.block === "outline" ? outlineSections(data, byKey, controls, overrides, fix) : "" };
    }
    const piece = block.kind === "piece" ? view.cells.drawings.get(block.id) ?? data.pieces?.[block.piece_id]?.content : undefined;
    const title = block.name ?? (piece?.kind === "picture" && piece.alt || layoutWord(piece ? PIECE_TITLES[piece.kind] : block.kind === "piece" ? "workbench.home.cell.elsewhere" : "workbench.home.cell.later"));
    if (block.kind !== "piece" || !piece) return { title, body: "", told: true };
    if (piece.kind === "page") return { title, piece, body: piece.html ? pageHtml(block, title) : "", beside: view.beside?.(block, piece) ?? "" };
    // Drawn in its own place by the card itself: its order and what is open there outlast a new drawing of the page.
    if (piece.kind === "card") return { title, piece, body: renderFirstPageSection({ title, attrs: { "data-home-group": "card:" + block.id, "data-home-card-piece": block.piece_id }, body: `<div data-home-card-slot="${e(block.id)}"></div>` }) };
    const live = piece.kind === "ink" && view.cells.editing && view.cells.open === block.id;
    const body = piece.kind === "picture" ? pictureHtml(block, piece, view.cells) : piece.kind === "ink" && (live || piece.strokes.length) ? inkHtml(piece, title, live ? block.id : undefined) : "";
    return { title, piece, live, bare: !block.name, body: block.name && body ? renderFirstPageSection({ title: block.name, attrs: { "data-home-group": "own:" + block.id }, body }) : body };
  };
  // A block with nothing in it takes no room, while customizing too: there would be nothing to see of what a change does. What the person put there stays.
  const isTheirs = (block: HomeBlock) => block.kind !== "platform" && block.kind !== "plugin";
  const standing = blocks.filter(block => !block.hidden).map(block => ({ block, content: content(block) }));
  const cells = standing.filter(({ block, content }) => content.body || content.beside || view.cells.editing && isTheirs(block));
  const drawn = cells.map(({ block, content }) => cellHtml(block, blocks, content, look)).join("");
  const isOwn = cells.some(({ block }) => isTheirs(block));
  const over: EditBarView | null = view.cells.editing ? { canUndo: Boolean(view.canUndo), custom: Boolean(view.layout), hiddenRows: hiddenRowCount, pending: view.pending ?? null, undone: Boolean(view.undone), asking: view.asking ?? { busy: false },
    ...(proposal ? { proposal: { why: proposal.why, changes: proposal.changes.map(change => change.kind === "moved" ? layoutWord(CHANGE_KEYS.moved) : layoutWord(CHANGE_KEYS[change.kind], { name: content(proposal.blocks.find(block => block.id === change.id)!).title })) } } : {}) } : null;
  const body = over
    ? overPage(over) + drawn
      + (proposal ? "" : addPanel({ offers: view.add?.offers ?? null, views: data.views ?? [], picking: view.add?.picking ?? null, said: view.add?.said ?? null, ownerName: id => ownerOf(data, id).name, waiting: standing.filter(({ block, content }) => !content.body && !isTheirs(block)).map(({ content }) => content.title),
        hidden: blocks.filter(block => block.hidden && block.kind !== "kept").map(block => ({ id: block.id, title: content(block).title })) }))
    : filled || isOwn ? drawn + (filled ? "" : startSection(view, false)) : head + startSection(view, true);
  // An empty page has nothing to arrange, so the way in to arranging it stays away until there is.
  const customizable = view.cells.editing || filled || isOwn || Boolean(view.layout);
  // Where the page's facts were read from is said once there are facts: a project's empty start has none to account for. The personal space
  // is never that start (its own lines stand on it from the first day), so its foot always says it.
  const margin = over || filled || isOwn || view.personal ? marginHtml(data, shown, view, controls, numbers, Boolean(lede)) : "";
  const version = lede?.lede.sentences.length && lede.open ? `<button type="button" class="mw-first-page__version" data-home-control="${e(openControl(lede.owner, lede.open, controls, lede.lede.subject))}">${
    say(lede.lede.label)}${icon("chevron-down")}</button>` : "";
  /** Everything that can stand on the page as it is called now, what was put away too, for whoever is asked to arrange it. */
  const standings = (): Standing[] => blocks.map(block => {
    const { title, body, piece } = content(block), group = block.kind === "plugin" ? data.groups.find(group => group.kind === "plugin" && group.owner_plugin_id === block.plugin_id) : undefined;
    const waits = block.kind === "plugin" ? data.groups.flatMap(from => from.kind === "attention" ? from.items.filter(item => item.owner_plugin_id === block.plugin_id) : []).length : block.kind === "platform" && block.block === "going" ? going.filter(taskStopped).length : 0;
    const things = group ? group.items.length + waits : block.kind === "platform" && block.block === "going" ? going.length : block.kind === "platform" && block.block === "sessions" ? view.sessions?.rows.length : undefined;
    return { block, title, empty: !body, holds: [block.kind === "text" ? block.body : piece?.kind === "page" ? piece.asked : "", things === undefined ? "" : `${things} things, ${waits} waiting for the person`].filter(Boolean).join(" · ") };
  });
  /** What stands where and how wide: the page moves things to their places when this is not what it was. */
  const shape = JSON.stringify([cells.map(({ block }) => [block.id, widthOf(block)]), view.cells.editing && view.cells.open, Boolean(over), Boolean(proposal)]);
  return { column: status + body, bar: over ? editBar(over) : "", shape, margin, version, customizable, standings };
}

export function renderHomePeek(data: SurfaceHomeDisplay, row: SurfaceHomeRowDisplay, controls: Map<string, HomeControl>, framed?: readonly FramedSurfaceControl[]) {
  const id = controlKey(subjectKey(row.owner, row.subject), "peek-open");
  controls.set(id, objectControl(row, "open"));
  return renderPresentationForm(row.declaration, "peek", { locale: activeUiLocale(), ownerDisplay: ownerOf(data, row.owner), read: row.read,
    actions: framed ?? [{ key: id, label: home("workbench.home.open"), primary: true }] });
}

/** One object in a line with its name to press, for a card that holds it among other things: what its position was given to show of it, whichever form that is for. */
export function renderObjectRow(data: SurfaceHomeDisplay, { declaration, owner, read }: SurfaceHomeRowDisplay): string {
  const given = declaration.forms.row ?? declaration.forms.chip ?? declaration.forms.card;
  return renderPresentationForm({ ...declaration, forms: given ? { row: given } : {} }, "row", { locale: activeUiLocale(), ownerDisplay: ownerOf(data, owner), read, compactTime: true });
}

/** Other positions select their own group; the form, owner words, fields and row controls are the same as Home. */
export function renderPositionGroup(data: SurfaceHomeDisplay, index: number, controls: Map<string, HomeControl>, framed?: readonly FramedSurfaceControl[], fix?: CorrectionRender) {
  const group = data.groups[index];
  if (!group) return { html: "", count: 0 };
  fix?.controls.clear();
  const head = correctionHeader(data, index, fix);
  if (fix?.headerOnly) return { html: head, count: 0 };
  const rows = rowList(data, group, controls, new Map(data.display.rows.map(row => [subjectKey(row.owner, row.subject), row])), framed, fix);
  return { html: head + waitingStatus(group, "position") + rows.html, count: rows.count, overflow: group.overflow?.count };
}
