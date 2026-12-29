import type { ActionReference, ActionSubject, OpenTarget, WorkEventWindow } from "@molis-ai/molis-work-contracts/platform/actions";
import { HOME_PLATFORM_BLOCKS, type FormKind } from "@molis-ai/molis-work-contracts/platform/presentation";
import type {
  HomeBlock, HomeCustomPageBlock, HomeLayout, HomeRowOverride,
  SurfaceGroup, SurfaceHomeEnable, SurfaceHomeStart, SurfaceItem, SurfaceLede, SurfaceOutlineNode, SurfacePluginCard,
} from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { SurfaceDisplayCorrection, SurfaceHomeDisplay, SurfaceHomeRowDisplay } from "@molis-ai/molis-work-design-system";
import {
  activeUiLocale, escapeHtml as e, format, icon, PLUGIN_ICON_NAMES, renderBadge, renderButton, renderFirstPageMargin, renderFirstPageNext,
  renderFirstPageSection, renderFirstPageSource, renderMenu, renderMenuItem, renderPresentationForm,
  renderProgressSegments, say, stateRingFamily, type FirstPageTurn, type PresentationFormValues,
} from "@molis-ai/molis-work-plugin-sdk/ui";

export type { HomeCustomPageBlock, HomeRowOverride };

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

// ---- home layout (batch 113 home cut 1 + 1b + 2, User 12-06 #13) ------------------------------------------------------------------

const BLOCK_TITLES = {
  lede: "workbench.home.layout.block.lede",
  since: "workbench.home.layout.block.since",
  outline: "workbench.home.layout.block.outline",
  next: "workbench.home.layout.block.next",
} as const;

const STYLE_TITLES = {
  "": "workbench.home.layout.style.auto",
  row: "workbench.home.layout.style.row",
  card: "workbench.home.layout.style.card",
} as const;

export const layoutWord = (key: string, args?: Record<string, number | string>): string => say.text({ owner: "workbench", key,
  ...(args ? { args: Object.entries(args).map(([name, value]) => typeof value === "number" ? { name, kind: "number" as const, number: value } : { name, kind: "text" as const, text: value }) } : {}) });

export const blockKey = (block: HomeBlock): string =>
  block.kind === "platform" ? "platform:" + block.block
    : block.kind === "plugin" ? "plugin:" + block.plugin_id
      : block.kind === "custom_page" ? "custom_page:" + block.block_id
        : "text:" + block.block_id;

export const rowOverrideKey = (subject: ActionSubject): string => JSON.stringify([subject.kind, subject.id]);

export function rowOverridesOf(layout: HomeLayout | null | undefined): HomeRowOverride[] {
  const raw = layout?.row_overrides;
  return Array.isArray(raw) ? raw.map(entry => ({ ...entry, subject: { ...entry.subject } })) : [];
}

/** The blocks the page draws, in order: the saved layout, then any platform block or newly installed plugin it does not name yet (shown by default, User 12-06 #13). */
export function homeBlocks(layout: HomeLayout | null | undefined, plugins: readonly string[]): HomeBlock[] {
  const blocks: HomeBlock[] = layout ? [...layout.blocks] : [];
  const named = new Set(blocks.map(blockKey));
  for (const block of HOME_PLATFORM_BLOCKS) if (!named.has("platform:" + block)) blocks.push({ kind: "platform", block });
  for (const plugin of plugins) if (!named.has("plugin:" + plugin)) blocks.push({ kind: "plugin", plugin_id: plugin });
  return blocks;
}

/** One change the person makes while adjusting or tweaking a home row, applied to the layout and saved whole. */
export type LayoutEdit =
  | { kind: "move"; index: number; by: -1 | 1 }
  | { kind: "toggle"; index: number }
  | { kind: "style"; index: number; style: "row" | "card" | "" }
  | { kind: "count"; index: number; count: number | null }
  | { kind: "text"; index: number; field: "title" | "body"; value: string }
  | { kind: "remove"; index: number }
  | { kind: "add-text"; block_id: string; draft?: { title: string; body: string } }
  | { kind: "row-hide"; subject: ActionSubject }
  | { kind: "row-form"; subject: ActionSubject; form: FormKind }
  | { kind: "row-restore"; subject: ActionSubject }
  | { kind: "row-reset-hidden" };

function withOverrides(blocks: HomeBlock[], overrides: HomeRowOverride[]): HomeLayout {
  const cleaned = overrides.filter(item => item.hidden === true || item.form !== undefined || item.pinned_position !== undefined);
  return cleaned.length ? { blocks, row_overrides: cleaned } : { blocks };
}

export function editLayout(blocks: readonly HomeBlock[], edit: LayoutEdit, currentOverrides: readonly HomeRowOverride[] = []): HomeLayout | null {
  const next = [...blocks];
  const overrides = currentOverrides.map(item => ({ ...item, subject: { ...item.subject } }));
  if (edit.kind === "add-text") return withOverrides([{ kind: "text", block_id: edit.block_id, title: edit.draft?.title ?? "", body: edit.draft?.body ?? "" }, ...next], overrides);
  if (edit.kind === "row-reset-hidden") {
    const remaining = overrides.flatMap(item => {
      if (!item.hidden) return [item];
      const { hidden: _h, ...rest } = item;
      return rest.form !== undefined || rest.pinned_position !== undefined ? [rest] : [];
    });
    return withOverrides(next, remaining);
  }
  if (edit.kind === "row-hide" || edit.kind === "row-form" || edit.kind === "row-restore") {
    const key = rowOverrideKey(edit.subject);
    const idx = overrides.findIndex(item => rowOverrideKey(item.subject) === key);
    if (edit.kind === "row-restore") {
      if (idx >= 0) overrides.splice(idx, 1);
      return withOverrides(next, overrides);
    }
    const existing = idx >= 0 ? overrides[idx]! : { subject: { ...edit.subject } };
    const updated: HomeRowOverride = edit.kind === "row-hide" ? { ...existing, hidden: true } : { ...existing, form: edit.form };
    if (idx >= 0) overrides[idx] = updated; else overrides.push(updated);
    return withOverrides(next, overrides);
  }
  const block = next[edit.index];
  if (!block) return null;
  const without = <Key extends string>(value: HomeBlock, key: Key) =>
    Object.fromEntries(Object.entries(value).filter(([name]) => name !== key)) as HomeBlock;
  switch (edit.kind) {
    case "move": {
      const to = edit.index + edit.by;
      if (to < 0 || to >= next.length) return null;
      next.splice(edit.index, 1); next.splice(to, 0, block);
      break;
    }
    case "toggle": next[edit.index] = block.hidden ? without(block, "hidden") : { ...block, hidden: true }; break;
    case "style": {
      if (block.kind !== "plugin") return null;
      const { form: _drawn, ...rest } = block;
      next[edit.index] = edit.style ? { ...rest, form: edit.style } : rest;
      break;
    }
    case "count":
      if (block.kind !== "platform" && block.kind !== "plugin") return null;
      next[edit.index] = edit.count === null ? without(block, "count") : { ...block, count: edit.count };
      break;
    case "text":
      if (block.kind !== "text") return null;
      next[edit.index] = { ...block, [edit.field]: edit.value };
      break;
    case "remove":
      if (block.kind !== "text" && block.kind !== "custom_page") return null;
      next.splice(edit.index, 1);
      break;
  }
  return withOverrides(next, overrides);
}

/** A block's name in the adjusting view. */
export function blockName(block: HomeBlock, owners: Readonly<Record<string, { name?: string } | undefined>>): string {
  if (block.kind === "platform") return layoutWord(BLOCK_TITLES[block.block]);
  if (block.kind === "plugin") return owners[block.plugin_id]?.name || layoutWord("workbench.home.plugin-name-unavailable");
  if (block.kind === "custom_page") return block.title.trim() || layoutWord("workbench.home.layout.custom-block-untitled");
  return block.title.trim() || layoutWord("workbench.home.layout.text-untitled");
}

/** The default number of rows a block opens with, when the person has not set one (「自你上次来」 opens with fewer when nothing is new). */
export const BLOCK_ROWS = { since: 6, recent: 4, next: 3, lede: 3, plugin: 5 } as const;
const defaultRows = (block: HomeBlock) =>
  block.kind === "text" || block.kind === "custom_page" || (block.kind === "platform" && block.block === "outline") ? undefined
    : block.kind === "plugin" ? BLOCK_ROWS.plugin
      : BLOCK_ROWS[block.block === "since" ? "since" : block.block === "next" ? "next" : "lede"];

const adjustBtn = (label: string, key: string, extra: Record<string, string> = {}) =>
  renderButton({ label, variant: "ghost", size: "sm", attrs: { "data-home-control": key, ...extra } });

/** The quiet controls one block carries while the person adjusts the page. */
export function adjustControls(block: HomeBlock, index: number, total: number): string {
  const key = blockKey(block);
  const count = block.kind === "platform" || block.kind === "plugin" ? block.count : undefined;
  const style = block.kind === "plugin" ? `<label class="home-adjust__field"><span>${e(layoutWord("workbench.home.layout.style"))}</span><select class="mw-select" data-home-layout-style="${index}">${
    (["", "row", "card"] as const).map(value => `<option value="${value}"${(block.form ?? "") === value ? " selected" : ""}>${e(layoutWord(STYLE_TITLES[value]))}</option>`).join("")}</select></label>` : "";
  const placeholder = defaultRows(block);
  const rows = placeholder === undefined ? "" : `<label class="home-adjust__field"><span>${e(layoutWord("workbench.home.layout.count"))}</span><input class="mw-input" type="number" min="1" step="1" inputmode="numeric" data-home-layout-count="${index}" value="${count ?? ""}" placeholder="${placeholder}"></label>`;
  // HTML drops the first newline immediately after <textarea>. Supply one before the original text.
  const text = block.kind === "text" ? `<label class="home-adjust__field"><span>${e(layoutWord("workbench.home.layout.text-title"))}</span><textarea class="mw-input" rows="1" data-home-layout-title="${index}">\n${e(block.title)}</textarea></label>`
    + `<label class="home-adjust__field home-adjust__field--wide"><span>${e(layoutWord("workbench.home.layout.text-body"))}</span><textarea class="mw-input" rows="3" data-home-layout-body="${index}">\n${e(block.body)}</textarea></label>` : "";
  const removable = block.kind === "text" || block.kind === "custom_page";
  return `<div class="home-adjust" data-home-adjust="${e(key)}">`
    + adjustBtn(layoutWord("workbench.home.layout.up"), "layout:move-up:" + index, index === 0 ? { disabled: "" } : {})
    + adjustBtn(layoutWord("workbench.home.layout.down"), "layout:move-down:" + index, index === total - 1 ? { disabled: "" } : {})
    + adjustBtn(layoutWord(block.hidden ? "workbench.home.layout.show" : "workbench.home.layout.hide"), "layout:toggle:" + index, { "aria-pressed": String(!block.hidden) })
    + style + rows + text
    + (removable ? adjustBtn(layoutWord("workbench.home.layout.remove"), "layout:remove:" + index) : "")
    + `</div>`;
}

/** The bar over the blocks while the person adjusts: add a text block, ask Assistant, undo, restore default, restore hidden rows, done. */
export function adjustBar(canUndo: boolean, custom: boolean, hiddenRowCount = 0, redo = false): string {
  return `<div class="home-adjust-bar" data-home-adjust-bar role="toolbar" aria-label="${e(layoutWord("workbench.home.layout.title"))}">`
    + adjustBtn(layoutWord("workbench.home.layout.add-text"), "layout:add-text")
    + adjustBtn(layoutWord("workbench.home.layout.ask-assistant"), "layout:ask-assistant")
    + (hiddenRowCount > 0 ? adjustBtn(layoutWord("workbench.home.layout.restore-hidden-rows", { count: hiddenRowCount }), "layout:row-reset-hidden") : "")
    + adjustBtn(layoutWord(redo ? "workbench.home.layout.redo" : "workbench.home.layout.undo"), "layout:undo", canUndo ? {} : { disabled: "" })
    + adjustBtn(layoutWord("workbench.home.layout.reset"), "layout:reset", custom ? {} : { disabled: "" })
    + renderButton({ label: layoutWord("workbench.home.layout.done"), variant: "secondary", size: "sm", attrs: { "data-home-control": "layout:done" } })
    + `</div>`;
}

/** A text block as the person wrote it: plain text, never markup (C-05). */
export function textBlockHtml(block: Extract<HomeBlock, { kind: "text" }>): string {
  const body = block.body.trim() ? `<p>${e(block.body)}</p>` : "";
  return `<section class="mw-first-page__section home-text-block" data-home-group="${e(blockKey(block))}">${block.title.trim() ? `<h2>${e(block.title)}</h2>` : ""}${body}</section>`;
}

/** Placeholder section for a `custom_page` block; its isolated `srcdoc` iframe is lazy-mounted when entering the viewport (C-05/C-10). */
export function customPageBlockHtml(block: HomeCustomPageBlock): string {
  const heading = block.title.trim() ? `<h2>${e(block.title)}</h2>` : "";
  return `<section class="mw-first-page__section home-custom-block" data-home-group="${e(blockKey(block))}" data-home-custom-block="${e(block.block_id)}" data-home-custom-asset="${e(block.asset_id)}">${heading}<div class="home-custom-block__slot" data-home-custom-slot="${e(block.asset_id)}"></div></section>`;
}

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

type RowPlace = { page?: boolean; node?: SurfaceOutlineNode; overrides?: ReadonlyMap<string, HomeRowOverride> };

function homeRowOverrideChoices(item: SurfaceItem, override: HomeRowOverride | undefined): PresentationAction[] {
  const encoded = `${encodeURIComponent(item.subject.kind)}:${encodeURIComponent(item.subject.id)}`;
  const choices: PresentationAction[] = [];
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
  const corrections = read.state === "ok" && !row.fallback
    ? place.page ? homeRowOverrideChoices(effectiveItem, override) : objectCorrections(data, group, effectiveItem, fix?.controls)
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
  layout?: HomeLayout | null; canUndo?: boolean; adjusting?: boolean; redo?: boolean;
  starting?: boolean; personal?: boolean;
}

interface Shown { item: SurfaceItem; row: SurfaceHomeRowDisplay; group: SurfaceGroup; waiting: boolean; at: string | null; turn: FirstPageTurn }

const readable = (row: SurfaceHomeRowDisplay) => row.read.state === "ok" || row.read.state === "stale";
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
  const collapsed = pool.slice(0, opening);
  const rows = view.showAll ? recent.events : collapsed, more = recent.events.length - rows.length;
  const onlySince = since && (!view.showAll || fresh.length === recent.events.length);
  const list = rows.map(event => {
    const key = "recent:" + event.id;
    if (event.open) controls.set(key, { owner_plugin_id: event.source.provider_id!, target: { kind: "recent_event",
      event: { window: recent.window, source: event.source, event_id: event.event_id, target: event.open } } });
    const title = event.open ? `<button type="button" class="mw-first-page__link" data-home-control="${e(key)}">${e(event.title)}</button>` : e(event.title);
    const summary = event.summary && event.summary !== event.title ? `<small>${e(event.summary)}</small>` : "";
    return `<div class="home-recent-row" data-home-recent="${e(event.id)}"><time datetime="${e(event.occurred_at)}">${e(format.date(event.occurred_at, sameDay(event.occurred_at) ? "time" : thisYear(event.occurred_at) ? "month-day" : "date"))}</time><div>${title}${summary}</div></div>`;
  }).join("");
  const fold = more > 0 ? { key: "more", label: home("workbench.home.since-more", more) } : view.showAll && rows.length > collapsed.length ? { key: "less", label: home("workbench.home.show-less") } : null;
  const quiet = (fold ? `<p class="mw-first-page__quiet"><button type="button" class="mw-first-page__link" data-home-control="${fold.key}" aria-expanded="${fold.key === "less"}">${e(fold.label)}</button></p>` : "")
    + recent.issues.map((_, index) => `<p class="mw-first-page__quiet" data-home-recent-issue="${index}">${e(home("workbench.home-event-actions.source-unavailable"))}</p>`).join("");
  return renderFirstPageSection({ title: home(onlySince ? "workbench.home.since" : "workbench.home.recent"), note: onlySince ? homeAt("workbench.home.since-after", view.since!) : undefined,
    attrs: { "data-home-group": "since" }, body: `<div class="home-rows mw-first-page__rows">${list || (recent.issues.length ? "" : `<p class="mw-first-page__quiet">${e(home("workbench.home.recent-empty"))}</p>`)}</div>` + quiet });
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

function nextSection(data: SurfaceHomeDisplay, shown: readonly Shown[], controls: Map<string, HomeControl>, primary = true, count: number = BLOCK_ROWS.next): string {
  const available = shown.filter(entry => readable(entry.row) && entry.item.actions.some(action => action.ref === "open"));
  const waiting = available.filter(entry => entry.waiting);
  const steps = (waiting.length ? waiting : available).slice(0, count).map((entry, index) => {
    const key = subjectKey(entry.row.owner, entry.row.subject), id = controlKey(key, "next-open");
    controls.set(id, objectControl(entry.row, "open"));
    const title = entry.row.declaration.fields.find(field => field.role === "title");
    const name = valueOf(entry.row, title?.key);
    return { title: typeof name === "string" && name ? name : ownerOf(data, entry.row.owner).name,
      why: say.text({ owner: "workbench", key: entry.waiting ? "workbench.home.next-waiting" : "workbench.home.next-continue", args: [{ name: "name", kind: "text", text: ownerOf(data, entry.row.owner).name }] }),
      button: { label: home("workbench.home.open"), variant: index === 0 && primary ? "primary" as const : "secondary" as const, attrs: { "data-home-control": id } },
      attrs: { "data-home-next": key } };
  });
  return steps.length ? renderFirstPageSection({ title: home(waiting.length ? "workbench.home.next" : "workbench.home.resume"), attrs: { "data-home-group": "next" }, body: renderFirstPageNext(steps) }) : "";
}

function pageLede(data: SurfaceHomeDisplay): { owner: string; lede: SurfaceLede; open?: NonNullable<SurfacePluginCard["open"]> } | undefined {
  const group = data.groups.find(group => group.kind === "plugin" && group.state !== "disabled" && group.owner_plugin_id && group.plugin_card?.lede);
  return group && { owner: group.owner_plugin_id!, lede: group.plugin_card!.lede!, ...(group.plugin_card!.open ? { open: group.plugin_card!.open } : {}) };
}
const citedSources = (lede: SurfaceLede | undefined) => [...new Set(lede?.sentences.flatMap(sentence => sentence.sources ?? []) ?? [])];
const openControl = (owner: string, target: NonNullable<SurfacePluginCard["open"]>, controls: Map<string, HomeControl>) => {
  const id = controlKey(owner, "open");
  controls.set(id, { owner_plugin_id: owner, target });
  return id;
};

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
    const gap = /[。！？；…」』）]$/u.test(sentence.text.trimEnd()) ? "" : " ";
    return `<span${cls ? ` class="${cls}"` : ""}${sentence.mark ? ` data-home-sentence="${sentence.mark}"` : ""}>${e(sentence.text)}</span>${cites.length ? `<sup>${cites.join(",")}</sup>` : ""}${gap}`;
  }).join("")}</p>`;
}

function factsLine(data: SurfaceHomeDisplay, count: number = BLOCK_ROWS.lede): string {
  const summaries = data.groups.filter(group => group.kind === "plugin" && group.state !== "disabled" && group.plugin_card?.summary && group.items.length)
    .slice(0, count).map(group => say.text(group.plugin_card!.summary!));
  return summaries.length ? `<p class="mw-first-page__facts" data-home-facts>${summaries.map(e).join('<span aria-hidden="true">　·　</span>')}</p>` : "";
}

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
  const more = items.length - rows.length, unread = group.state === "unreadable" || group.state === "reading" ? group.state : null;
  if (!rows.length && !unread) return "";
  // What the home has not read of this plugin is on the plugin's own page. While rows are folded away one count says both.
  const rest = group.plugin_card?.rest ?? 0, open = rest && !more ? group.plugin_card?.open : undefined, restKey = controlKey(block.plugin_id, "rest");
  if (open) controls.set(restKey, { owner_plugin_id: block.plugin_id, target: open });
  const fold = more > 0 ? { key: "more:" + key, label: home("workbench.home.since-more", more + rest) } : opened && items.length > (block.count ?? BLOCK_ROWS.plugin) ? { key: "less:" + key, label: home("workbench.home.show-less") } : null;
  const summary = group.plugin_card?.summary ? say.text(group.plugin_card.summary) : undefined;
  return renderFirstPageSection({ title: ownerOf(data, block.plugin_id).name, ...(summary ? { note: summary } : {}), attrs: { "data-home-group": key },
    body: `<div class="home-rows mw-first-page__rows">${rows.map(({ item, row }) => rowHtml(row, item, group, data, controls, false, undefined, fix, { page: true, overrides })).join("")}</div>`
      + (fold ? `<p class="mw-first-page__quiet"><button type="button" class="mw-first-page__link" data-home-control="${e(fold.key)}" aria-expanded="${fold.key.startsWith("less:")}">${e(fold.label)}</button></p>` : "")
      + (rest && !more ? `<p class="mw-first-page__quiet">${open ? `<button type="button" class="mw-first-page__link" data-home-control="${e(restKey)}">${e(home("workbench.home.since-more", rest))}</button>` : e(home("workbench.home.since-more", rest))}</p>` : "")
      + (unread ? `<p class="mw-first-page__quiet">${e(home(unread === "reading" ? "workbench.home.word.reading" : "workbench.home.word.unreadable"))}</p>` : "") });
}

function startSection(view: HomePageView, primary = true): string {
  if (view.starting) return "";
  return `<section data-home-group="start">${view.personal ? "" : `<p class="mw-first-page__facts">${e(home("workbench.home.empty"))}</p>`}${renderFirstPageNext([
    { title: home("workbench.home.start.bring"), why: home("workbench.home.start.bring-why"), html: `<a class="mw-btn mw-btn--${primary ? "primary" : "secondary"}" href="${e(view.settingsHref("workspaces"))}" data-home-start="bring">${icon("folder")}<span>${e(home("workbench.home.start.bring-do"))}</span></a>` },
    { title: home("workbench.home.start.work"), why: home("workbench.home.start.work-why"), button: { label: home("workbench.home.start.work-do"), variant: "secondary", attrs: { "data-home-control": "write" } } },
    view.arrangeHref ? { title: home("workbench.arrange.home"), why: home("workbench.arrange.home-why"), html: `<a class="mw-btn mw-btn--secondary" href="${e(view.arrangeHref)}" data-home-start="scene">${icon("grid")}<span>${e(home("workbench.arrange.home-do"))}</span></a>` }
      : { title: home("workbench.home.start.plugins"), why: home("workbench.home.start.plugins-why"), button: { label: home("workbench.home.start.plugins-do"), variant: "secondary", attrs: { "data-home-control": "picker" } } },
  ], { start: true })}</section>`;
}

function marginHtml(data: SurfaceHomeDisplay, shown: readonly Shown[], view: HomePageView, controls: Map<string, HomeControl>, numbers: ReadonlyMap<string, number>, written: boolean): string {
  const link = (key: string, control: string) => ` · <button type="button" class="mw-first-page__link" data-home-control="${e(control)}">${e(home(key))}</button>`;
  let quiet = 0;
  const groups = data.groups.filter(group => group.kind === "plugin" && group.owner_plugin_id);
  const sources = [...groups.filter(group => numbers.has(group.owner_plugin_id!)).sort((a, b) => numbers.get(a.owner_plugin_id!)! - numbers.get(b.owner_plugin_id!)!),
    ...groups.filter(group => !numbers.has(group.owner_plugin_id!))].map(group => {
    const owner = group.owner_plugin_id!, display = ownerOf(data, owner), card = group.plugin_card;
    const mine = shown.filter(entry => entry.row.owner === owner);
    const unreadable = group.state === "unreadable" || mine.some(entry => entry.row.read.state === "unreadable");
    const turn: FirstPageTurn = mine.some(entry => entry.turn === "waiting") ? "waiting" : mine.some(entry => entry.turn === "blocked") ? "blocked"
      : mine.some(entry => after(entry.at, view.since)) ? "changed" : "idle";
    const reading = !unreadable && group.state === "reading";
    if (group.state !== "disabled" && !unreadable && !reading && !mine.length && !numbers.has(owner)) { quiet++; return ""; }
    const control = (suffix: string, target: HomeControl["target"] | undefined) => {
      if (!target) return undefined;
      const id = controlKey(owner, suffix);
      controls.set(id, { owner_plugin_id: owner, target });
      return id;
    };
    const open = control("open", card?.open), enable = group.state === "disabled" ? control("enable", card?.enable) : undefined;
    const word = group.state === "disabled" ? home("workbench.home.word.disabled") : unreadable ? home("workbench.home.word.unreadable") : reading ? home("workbench.home.word.reading") : group.state === "stale" ? home("workbench.home.word.stale") : home(TURN_KEYS[turn]);
    return renderFirstPageSource({ ...(numbers.has(owner) ? { index: numbers.get(owner)! } : {}), icon: display.icon && PLUGIN_ICON_NAMES.includes(display.icon) ? display.icon : "package", name: display.name, word,
      turn: group.state === "disabled" || unreadable || reading || group.state === "stale" ? "idle" : turn, ...(open ? { control: { "data-home-control": open } } : {}),
      after: enable ? link("workbench.home.enable", enable) : unreadable ? link("workbench.home.word.reread", "refresh") : "",
      attrs: { "data-home-card": owner, "data-home-state": unreadable ? "unreadable" : group.state } });
  }).join("");
  const add = written ? "" : `<div class="mw-first-page__add" data-home-write>${e(home("workbench.home.write-hint"))} <button type="button" class="mw-first-page__link" data-home-control="picker">${e(home("workbench.home.write-link"))}</button></div>`;
  return renderFirstPageMargin({ title: home("workbench.home.sources"), note: sources ? homeReadAt(view.readAt) : undefined, sources,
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
  const inviting = Boolean(lede && !lede.lede.sentences.length && head);
  const status = waitingStatus(data.groups.find(group => group.kind === "attention"), "home");
  const filled = Boolean(status || data.recent?.events.length || data.recent?.issues.length || shown.length || lede?.lede.sentences.length || data.groups.some(group => group.kind === "plugin" && (group.state === "unreadable" || group.state === "reading" || group.state === "disabled")));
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
    ? adjustBar(Boolean(view.canUndo), Boolean(view.layout), hiddenRowCount, view.redo) + blocks.map((block, index) => `<div class="home-block${block.hidden ? " is-hidden" : ""}" data-home-block="${e(blockKey(block))}">`
      + `<div class="home-block__head"><b>${e(blockName(block, data.display.owners))}</b>${block.hidden ? `<small>${e(layoutWord("workbench.home.layout.hidden"))}</small>` : ""}</div>`
      + adjustControls(block, index, blocks.length) + (block.hidden ? "" : draw(block)) + `</div>`).join("")
    : filled || hasCustomVisible
      ? blocks.filter(block => !block.hidden).map(draw).join("") + (filled ? "" : startSection(view, !inviting))
      : head + startSection(view, !inviting);
  const margin = marginHtml(data, shown, view, controls, numbers, Boolean(lede));
  const version = lede?.lede.sentences.length && lede.open ? `<button type="button" class="mw-first-page__version" data-home-control="${e(openControl(lede.owner, lede.open, controls))}">${
    say(lede.lede.label)}${icon("chevron-down")}</button>` : "";
  return { column: status + body, margin, version };
}

export function renderHomePeek(data: SurfaceHomeDisplay, row: SurfaceHomeRowDisplay, controls: Map<string, HomeControl>, framed?: readonly FramedSurfaceControl[]) {
  const id = controlKey(subjectKey(row.owner, row.subject), "peek-open");
  controls.set(id, objectControl(row, "open"));
  return renderPresentationForm(row.declaration, "peek", { locale: activeUiLocale(), ownerDisplay: ownerOf(data, row.owner), read: row.read,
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
  return { html: head + waitingStatus(group, "position") + rows.html, count: rows.count, overflow: group.overflow?.count };
}
