import type {} from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { TextRef, UiPluginClientHost, UiRequestScope } from "@molis-ai/molis-work-contracts/platform/ui";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { icon, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { editableFile, isConcealedClipboard } from "../../action-schema.js";
import { unfit } from "../../readable.js";
import type {
  ShelfAiStatus,
  ShelfClipboardRecord,
  ShelfDeviceSettings,
  ShelfFolderChild,
  ShelfItemRecord,
  ShelfMaterialUse,
  ShelfJobRecord,
  ShelfRecipeAvailability,
  ShelfRecipeId,
  ShelfSettingsPatch,
  ShelfShortcutAction,
  ShelfSnapshotItem,
} from "../../contract.js";
import { SHELF_GLYPH } from "../glyphs.js";
import { escText, escapeAttr, showFailure } from "./dom.js";

const uiText = globalThis.t;

export type Item = ShelfItemRecord;
export type Child = ShelfFolderChild;
export type Clip = ShelfClipboardRecord;
export type Recipe = ShelfRecipeAvailability<string>;
export type Shortcut = ShelfShortcutAction;
export type SettingsPatch = ShelfSettingsPatch;

interface ShelfLifetime extends UiRequestScope {
  readonly alive: boolean;
  readonly signal: AbortSignal;
  listen(target: EventTarget | null | undefined, name: string, callback: (event: Event) => void | Promise<void>, options?: boolean | AddEventListenerOptions): () => void;
  whenVisible(start: (signal: AbortSignal) => (() => void) | void): () => void;
  timeout(callback: () => void, delay: number): number;
  clearTimeout(id: number): void;
  frame(callback: () => void): number;
}

export interface ShelfHost extends Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement, HTMLElement>, "root" | "scope" | "pickMaterialText" | "pluginRoute" | "pluginId" | "confirm" | "drafts" | "nativeFiles" | "loadMedia" | "downloadAll"> {
  mountPluginClient(root: Element): ShelfLifetime | null;
  readonly onRefresh?: UiPluginClientHost<HTMLElement, HTMLDialogElement, HTMLElement>["onRefresh"];
}

export interface Snapshot {
  materials: readonly ShelfSnapshotItem[];
  results: readonly ShelfSnapshotItem[];
  clipboard: readonly Clip[];
  recipes: readonly ShelfRecipeAvailability[];
  current_clip_id: string | null;
  ai?: ShelfAiStatus;
  settings?: ShelfDeviceSettings;
  action_bar_revision?: string;
  running_jobs?: readonly ShelfJobRecord[];
  root?: string;
}

export type BarKind = "empty" | "none" | "result" | "clipboard" | Item["kind"];
/** `shortcut` is an action of the person's own; their words for a built-in one are looked up where the run starts (`shelf.job`). */
interface Pending { recipe: ShelfRecipeId; option: string | null; shortcut: Shortcut | null }
export type ConfirmRecipe = Pick<Recipe, "recipe" | "short_title" | "label" | "blurb" | "tone" | "accepts" | "output_file" | "needs_network" | "requires_agent" | "minimum_count" | "choices" | "default_choice"> & Partial<Pick<Recipe, "available" | "reason" | "choice_label" | "choice_hint">>;
interface ChildRef { readonly item_id: string; readonly relative: string }
interface MaterialPreview { readonly id: string; readonly fingerprint: string }
export interface ShelfFailure extends Error { readonly code: string; readonly status: number; readonly body: unknown }
export interface Reading { render(item: { name?: string; kind?: string }, text: string): string; markdown(text: string): string }
export interface SnapshotAnswer { snapshot: Snapshot; item?: Item; clip?: Clip }

export type ShelfTab = "materials" | "results" | "clipboard";
export interface ShelfPage {
  tab: ShelfTab;
  returnTo?: ShelfTab;
  listTop?: number;
  readonly slideNumbers: Map<string, number>;
  readonly host: ShelfHost;
  readonly lifetime: ShelfLifetime;
  readonly directory: HTMLElement;
  readonly bench: HTMLElement;
  readonly stage: HTMLElement;
  readonly preview: HTMLElement;
  readonly bar: HTMLElement;
  readonly stageWorkspace: HTMLElement | null;
  readonly fileInput: HTMLInputElement | null;
  readonly search: HTMLInputElement | null;
  readonly projectPrefix: string;
  readonly api: string;
  readonly reading: Reading;
  snapshot: Snapshot;
  selected: Item | null;
  /** The result last opened on this page. */
  shownResult: string | null;
  selection: Set<string>;
  pending: Pending | null;
  choices: Record<string, string>;
  runningJob: string | null;
  selectedChild: ChildRef | null;
  openFolders: Set<string>;
  runWatch: (() => void) | null;
  selClip: Clip | null;
  clipSelection: Set<string>;
  selectionRequest?: symbol;
  clipExpanded: boolean;
  compare: boolean;
  compareSourceId: string | null;
  editing: boolean;
  editLoading: boolean;
  editDraft: string;
  editBase?: { id: string; hash: string; text: string; checkList?: boolean };
  textCache: Map<string, string>;
  /** The documents shown on this page, drawn: a document's copy never changes, so a refresh does not read it again. */
  readonly documents: Map<string, import("./slides.js").DocumentView>;
  /** Ends the document reads of the preview that is going away. */
  documentReads: AbortController;
  textVersion: number;
  editTimer: number;
  arranging: boolean;
  lastBarKind: BarKind;
  stickyHint: string | { error: unknown };
  readonly zooms: Array<{ dispose(): void }>;
  materialPreview: MaterialPreview | null;
  materialTicket: number;
  editWrites: Promise<unknown>;
  multiMode: boolean;
  loadVersion: number;
  wantedId: string | null;
  findTimer: number;
  dragSlot: string;
  dragOrder: string[] | null;
}

/** Leaving the result view stops its listener, not the underlying job. */
export function releaseRun(page: ShelfPage): void {
  page.runningJob = null;
  page.runWatch?.();
  page.runWatch = null;
  const cancel = page.bench.querySelector<HTMLElement>("[data-shelf-cancel]");
  if (cancel) cancel.hidden = true;
  for (const choice of page.bench.querySelectorAll<HTMLButtonElement | HTMLSelectElement>("[data-shelf-choice-id], [data-shelf-ocr-language]")) choice.disabled = false;
}

export const isChildPreview = (page: ShelfPage): boolean => Boolean(page.selectedChild && page.selectedChild.item_id === page.selected?.item_id);
export const hasFile = <T extends Item>(item: T | null | undefined): item is T => Boolean(item && item.relative_path);
export const isFailed = (item: Item | null | undefined): boolean => Boolean(item && item.status === "failed");
export const isEditable = (item: Item | null | undefined): boolean => !!item && editableFile(item.kind, item.name);
export const isConcealed = isConcealedClipboard;

const CAPS: Record<string, string> = { pdf: "PDF", markdown: "MD", text: "TXT", image: "IMG", website: "WEB", url: "URL", folder: "DIR" };
export const cap = (kind: string): string => CAPS[kind] ?? "FILE";

/** A later choice cancels earlier requests to open something, including after the next refresh. */
export function beginSelection(page: ShelfPage): symbol {
  page.wantedId = null;
  return page.selectionRequest = Symbol();
}

export const items = (page: ShelfPage): ShelfSnapshotItem[] => [...(page.snapshot.materials || []), ...(page.snapshot.results || [])];
export const itemById = (page: ShelfPage, id: string | null | undefined): ShelfSnapshotItem | undefined => items(page).find((item) => item.item_id === id);
export const clipById = (page: ShelfPage, id: string): Clip | undefined => (page.snapshot.clipboard || []).find((clip) => clip.clip_id === id);
export const stageBusy = (page: ShelfPage): boolean => ["is-confirm", "is-run", "is-fail"].some((name) => page.stage.classList.contains(name));
export const batch = (page: ShelfPage): ShelfSnapshotItem[] => page.selClip ? [] : items(page).filter((item) => page.selection.has(item.item_id));

export const ai = (page: ShelfPage) => page.snapshot.ai || { available: false, reason: null, choices: [], selected: null };
export const agentMissing = (page: ShelfPage): boolean => !ai(page).available;
export const aiLabel = (page: ShelfPage): string => {
  const { choices, selected } = ai(page);
  return choices.find((choice) => choice.provider_id === selected?.provider_id && choice.model_id === selected?.model_id)?.label || uiText.text("shelf.model.ai-model");
};

const recipeList = (page: ShelfPage) => page.snapshot.recipes || [];
/** The person's own words for a built-in action, when they wrote some (Settings › Shelf). Running it from here follows them. */
export const wordsFor = (page: ShelfPage, id: string): Shortcut | null => shortcutActions(page).find((action) => action.replaces === id) || null;
export function recipeFor(page: ShelfPage, id: string): Recipe | null {
  const recipe = recipeList(page).find(entry => entry.recipe === id);
  if (!recipe) return null;
  const text = (ref: TextRef) => "key" in ref ? uiText.text(ref.key) : ref.literal, named = wordsFor(page, id)?.name;
  return {
    ...recipe,
    label: named || text(recipe.label), short_title: named || text(recipe.short_title), blurb: text(recipe.blurb),
    choice_label: text(recipe.choice_label), choice_hint: recipe.choice_hint && text(recipe.choice_hint),
    choices: recipe.choices.map(choice => ({ ...choice, title: text(choice.title), hint: choice.hint && text(choice.hint) })),
  };
}
export const actIdFor = (recipe: string): string => recipe === "extract_text" ? "extract" : recipe;
export const recipeForAct = (page: ShelfPage, actId: string): Recipe | null => recipeFor(page, actId === "extract" ? "extract_text" : actId);
export const chosenOption = (page: ShelfPage, recipe: { recipe: string; default_choice?: string }): string | null => page.choices[recipe.recipe] || recipe.default_choice || null;
export const isLocalRecipe = (recipe: { requires_agent?: boolean } | null | undefined): boolean => Boolean(recipe) && recipe?.requires_agent === false;

export const actionOrder = (page: ShelfPage): string[] => {
  const order = page.snapshot.settings?.action_order;
  return Array.isArray(order) && order.length ? [...order] : recipeList(page).map((entry) => entry.recipe);
};
export const hiddenActions = (page: ShelfPage): Set<string> => new Set(page.snapshot.settings?.hidden_actions || []);
export const shortcutActions = (page: ShelfPage): readonly Shortcut[] => page.snapshot.settings?.shortcuts || [];
export const shortcutFor = (page: ShelfPage, slot: string): Shortcut | null => shortcutActions(page).find((action) => !action.replaces && "shortcut:" + action.id === slot) || null;

export function matchesPanelKey(page: ShelfPage, event: KeyboardEvent, slot: "hide" | "paste" | "copy" | "delete"): boolean {
  const chord = page.snapshot.settings?.panel_keys?.[slot];
  if (!chord) return false;
  return event.code === chord.code && event.metaKey === Boolean(chord.meta) && event.ctrlKey === Boolean(chord.ctrl)
    && event.altKey === Boolean(chord.alt) && event.shiftKey === Boolean(chord.shift);
}

/** The recipe the confirmation drawer shows: the pending built-in one, or one made up of an action of the person's own. */
export function confirmRecipe(page: ShelfPage): ConfirmRecipe | null {
  const { pending } = page;
  if (!pending) return null;
  if (pending.shortcut) {
    return {
      recipe: "shortcut", label: pending.shortcut.name, short_title: pending.shortcut.name, blurb: uiText.text("shelf.bar.run-on-a-copy-and"),
      tone: "ochre", accepts: pending.shortcut.kinds || [], output_file: "", needs_network: true, requires_agent: true, minimum_count: 1, choices: [], default_choice: "",
    };
  }
  return recipeFor(page, pending.recipe);
}

export const fileUrl = (page: ShelfPage, id: string): string => page.api + "/items/" + encodeURIComponent(id) + "/file";
export const childUrl = (page: ShelfPage, itemId: string, relative: string): string => fileUrl(page, itemId) + "?child=" + encodeURIComponent(relative);
export const childOf = (item: Item, relative: string): Child | undefined => (item.children || []).find((entry) => entry.relative === relative);

/** What the result last opened here says of one material, for that material's row: opening a result covers the list, so the rows speak once the person is back. */
export const useOf = (page: ShelfPage, item: Item): ShelfMaterialUse | undefined =>
  itemById(page, page.shownResult)?.material_use?.find((line) => !line.inside && line.item_id === item.item_id);
export function comparisonSources(page: ShelfPage): Item[] {
  const { selected } = page;
  const ids = selected?.source_item_ids?.length ? selected.source_item_ids : [selected?.source_item_id].filter((id): id is string => Boolean(id));
  return ids.map((id) => itemById(page, id)).filter(item => item !== undefined);
}

const RECIPE_ICON: Record<string, PluginIconName> = { extract: "file", summarize: "rows", extract_structure: "code", translate: "globe", redact: "shield", to_markdown: "note", combine: "impact" };
const defaultIcon = (id: string): PluginIconName => id === "use" || id === "join" ? "download" : id === "pick" ? "plus" : "list";
const defaultTone = (id: string): string => id === "extract" ? "clay" : id === "use" || id === "join" ? "ochre" : "slate";
const recipeSvg = (id: string, tone?: string): string => icon(RECIPE_ICON[id] || defaultIcon(id), "tone-" + (tone || defaultTone(id)));

function actButton(label: string, id: string, enabled: boolean, title?: string, tone?: string, userLabel = false): string {
  const words = escText(label);
  return '<button type="button" class="shelf-act" data-shelf-act="' + escapeAttr(id) + '"'
    + (enabled ? "" : ' disabled aria-disabled="true"') + ' aria-label="' + escapeAttr(label) + '" title="' + escapeAttr(title || label) + '">' + recipeSvg(id, tone)
    + (userLabel ? '<span translate="no">' + words + "</span>" : "<span>" + words + "</span>") + "</button>";
}

function actChip(page: ShelfPage, id: string, label: string, enabled: boolean, title: string, tone: string, slot: string, userLabel: boolean): string {
  const key = slot || id;
  const hide = page.arranging ? '<button type="button" class="shelf-act-hide" data-shelf-hide-act="' + escapeAttr(key) + '" title="' + escapeAttr(uiText.text("shelf.bar.remove-from-bar", { name: label })) + '">' + SHELF_GLYPH.hide + "</button>" : "";
  const grip = page.arranging ? '<span class="shelf-act-grip" aria-hidden="true"></span>' : "";
  return '<span class="shelf-act-wrap" data-shelf-act-slot="' + escapeAttr(key) + '"' + (page.arranging ? ' draggable="true"' : "") + ">" + grip + actButton(label, id, enabled, title, tone, userLabel) + hide + "</span>";
}

function moreButton(page: ShelfPage): string {
  const arrange = page.bench.querySelector<HTMLElement>("[data-shelf-arrange]");
  if (arrange) {
    arrange.textContent = page.arranging ? uiText.text("shelf.bar.done-arranging") : uiText.text("shelf.bar.arrange-actions");
    arrange.title = uiText.text("shelf.bar.manage-actions");
  }
  const label = escapeAttr(uiText.text("shelf.ui.more"));
  return '<button type="button" class="shelf-act" data-shelf-more popovertarget="shelf-file-actions" aria-label="' + label + '" title="' + label + '">' + SHELF_GLYPH.more + '</button>';
}

/** What stands in the way of reading an item (`ShelfReadable`), in words. */
export const UNREAD = {
  sensitive: "shelf.bar.is-sensitive",
  reference_only: "shelf.bar.is-reference",
  no_ocr: "shelf.bar.this-mac-has-no-on",
  format: "shelf.use.unsupported",
} as const;
type Unread = keyof typeof UNREAD;

const cannotUse = (item: Item, reason: Unread): string => uiText.text("shelf.bar.cannot-use", { name: item.name, reason: uiText.text(UNREAD[reason]) });

function chipTitle(page: ShelfPage, action: Shortcut | null, recipe: Recipe | null, enough: boolean, unread: string): string {
  if (unread) return unread;
  if (!enough && recipe?.recipe === "combine") return uiText.text("shelf.bar.combine-needs-at-least-two");
  if (action) return ai(page).available === true ? uiText.text("shelf.bar.run-on-a-copy-and") : ai(page).reason || uiText.text("shelf.bar.configure-an-ai-model-first");
  return recipe?.available === false ? recipe.reason ?? "" : recipe?.blurb ?? "";
}

function actionChip(page: ShelfPage, slot: string, picked: ShelfSnapshotItem[], hidden: Set<string>): string {
  const action = shortcutFor(page, slot);
  const recipe = action ? null : recipeFor(page, slot);
  const spec = action
    ? { id: slot, accepts: action.kinds || [], minimum: 1, tone: "ochre", label: action.name }
    : recipe ? { id: actIdFor(recipe.recipe), accepts: recipe.accepts || [], minimum: recipe.minimum_count || 1, tone: recipe.tone, label: recipe.short_title || recipe.label } : null;
  // Local actions stay usable. Model setup lives with the other optional actions.
  if (agentMissing(page) && !page.arranging && (action || recipe?.requires_agent)) return "";
  if (!spec || !picked.length) return "";
  const against = picked.map((item) => unfit({ accepts: spec.accepts, requires_agent: !recipe || recipe.requires_agent }, item, item.readable));
  if (against.includes("kind")) return "";
  const at = against.findIndex(reason => reason !== null), reason = against[at] as Unread | undefined;
  const unread = !reason ? "" : picked.length > 1 ? cannotUse(picked[at]!, reason) : uiText.text(UNREAD[reason]);
  const enough = picked.length >= spec.minimum;
  if (hidden.has(slot)) {
    return page.arranging ? '<button type="button" class="shelf-act" data-shelf-restore-act="' + escapeAttr(slot) + '">' + recipeSvg(spec.id, spec.tone) + escText(uiText.text("shelf.bar.add-back-to-bar", { name: spec.label })) + "</button>" : "";
  }
  const available = !unread && (action ? ai(page).available === true : recipe?.available !== false);
  return actChip(page, spec.id, spec.label, available && enough && !stageBusy(page), chipTitle(page, action, recipe, enough, unread), spec.tone, slot, Boolean(action || wordsFor(page, slot)?.name));
}

function paintHint(page: ShelfPage, kind: BarKind): void {
  const material = !["empty", "none", "result", "clipboard"].includes(kind);
  const choose = page.bench.querySelector<HTMLElement>("[data-shelf-choose-model]");
  if (choose) choose.hidden = !material || !agentMissing(page);
  const hint = page.bench.querySelector<HTMLElement>("[data-shelf-bar-hint]");
  if (!hint) return;
  // A search, a row's button or a key can report a result while the file toolbar is folded, several files picked or none.
  if (page.stageWorkspace?.hidden && page.stickyHint) {
    page.directory.querySelector(".shelf-side-scroll")?.before(hint);
  } else if (hint.parentElement === page.directory) {
    page.stage.querySelector(".shelf-bar-wrap")?.prepend(hint);
  }
  if (page.stickyHint) {
    hint.hidden = false;
    if (typeof page.stickyHint === "string") hint.textContent = page.stickyHint;
    else showFailure(hint, page.stickyHint.error);
    return;
  }
  // The one that turns the actions off is named: nothing here can read it, or no model can and only its text can be taken out.
  const unread = material ? batch(page).filter(({ readable }) => readable.model !== "yes") : [], stuck = unread.find(({ readable }) => readable.device !== "yes");
  if (stuck || (unread[0] && !agentMissing(page))) {
    hint.hidden = false;
    hint.textContent = stuck ? cannotUse(stuck, stuck.readable.model as Unread) : uiText.text("shelf.bar.device-only", { name: unread[0]!.name });
    return;
  }
  hint.textContent = "";
  hint.hidden = true;
}

function barActions(page: ShelfPage, kind: BarKind): string[] {
  if (kind === "result") return [actButton(uiText.text("shelf.bar.use-as-material"), "use", hasFile(page.selected))];
  if (kind === "clipboard") {
    const count = Math.max(page.clipSelection.size, page.selClip ? 1 : 0);
    return [actButton(count > 1 ? uiText.text("shelf.bar.add-to-materials") + " · " + count : uiText.text("shelf.bar.add-to-materials"), "join", true)];
  }
  const picked = batch(page), hidden = hiddenActions(page);
  return actionOrder(page).map((slot) => actionChip(page, slot, picked, hidden)).filter(Boolean);
}

export function syncShelfLayout(page: ShelfPage): void {
  page.directory.classList.toggle("is-detail", page.bench.classList.contains("is-reading") ||
    page.editing || page.compare || stageBusy(page) || (!page.selected && !page.selClip && page.bench.dataset.expanded === "true"));
}

/** Says in the hint line why something asked for did not happen. What is open, and what is being written in it, stays. */
export function showHintFailure(page: ShelfPage, error: unknown): void {
  if (!page.lifetime.alive || isAbort(error)) return;
  page.stickyHint = { error };
  renderBar(page, page.lastBarKind);
}

export function renderBar(page: ShelfPage, kind: BarKind): void {
  if (!page.lifetime.alive) return;
  syncShelfLayout(page);
  page.lastBarKind = kind;
  paintHint(page, kind);
  const child = isChildPreview(page);
  const actions = child ? [] : barActions(page, kind);
  const extra = page.bench.querySelector<HTMLElement>("[data-shelf-extra]")!;
  extra.innerHTML = page.arranging ? "" : actions.splice(1).join("");
  page.bar.classList.toggle("is-arranging", page.arranging);
  page.bar.innerHTML = child ? "" : kind === "empty" ? actButton(uiText.text("shelf.bar.new"), "pick", true)
    : '<div class="shelf-bar-scroll">' + actions.join("") + '</div>' + moreButton(page);
}
