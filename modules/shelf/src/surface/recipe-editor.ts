import { format, say, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shortcutIdFromSlot } from "../action-schema.js";
import { SHELF_BUTTONS, type ShelfButton } from "../buttons.js";
import { DEFAULT_SHORTCUT_KINDS, SHELF_PLUGIN_ID, type ShelfDeviceSettings, type ShelfItemKind, type ShelfItemRecord, type ShelfShortcutAction, type ShelfSnapshotItem } from "../contract.js";
import { unfit } from "../readable.js";

/** The recipes part of Settings › Shelf, drawn the same by the server and by the page after a change. */

type MethodButton = Extract<ShelfButton, { requires_agent: true }>;
export const NEW_RECIPE = "new";

export const KIND_LABELS = {
  pdf: "shelf.settings-ui.kind-pdf",
  image: "shelf.composer.images",
  markdown: "shelf.settings-ui.kind-markdown",
  text: "shelf.composer.text",
  website: "shelf.composer.web-page",
  url: "shelf.composer.link",
  file: "shelf.settings-ui.kind-file",
  folder: "shelf.composer.folder",
} as const satisfies Record<ShelfItemKind, string>;

/** One place on the bar: a built-in action with the person's words for it, if they wrote any, or an action of their own. */
export interface RecipeEntry { readonly slot: string; readonly button?: ShelfButton; readonly action?: ShelfShortcutAction }
/** What is in the editor, saved or not. */
export interface RecipeDraft { name: string; prompt: string; kinds: readonly ShelfItemKind[] }

export function recipeEntry(settings: ShelfDeviceSettings, slot: string): RecipeEntry | undefined {
  if (slot === NEW_RECIPE) return { slot };
  const id = shortcutIdFromSlot(slot), button = id ? undefined : SHELF_BUTTONS.find(entry => entry.recipe === slot);
  const action = settings.shortcuts.find(entry => button ? entry.replaces === button.recipe : entry.id === id && !entry.replaces);
  return button || action ? { slot, ...(button ? { button } : {}), ...(action ? { action } : {}) } : undefined;
}

export const methodOf = ({ button }: RecipeEntry): MethodButton | undefined => button?.requires_agent ? button : undefined;
export const builtInTitle = (button: ShelfButton): string => say.text({ owner: SHELF_PLUGIN_ID, ...button.label });
export const recipeTitle = ({ button, action }: RecipeEntry): string => action?.name || (button ? builtInTitle(button) : uiText.text("shelf.recipes.new"));

/** What the editor opens with: the person's words, else the built-in method in full. A built-in recipe with no name of the person's own has none here: its title is only shown, in each language. */
export function savedDraft(entry: RecipeEntry): RecipeDraft {
  const { action } = entry, method = methodOf(entry);
  return {
    name: action?.name ?? "",
    prompt: action?.prompt ?? (method ? say.text({ owner: SHELF_PLUGIN_ID, ...method.method }) : ""),
    kinds: method ? method.accepts : action?.kinds ?? DEFAULT_SHORTCUT_KINDS,
  };
}

const button = (label: string, attrs: string, tone = ""): string => `<button class="shelf-paper quiet${tone}" type="button" ${attrs}>${label}</button>`;

export function renderRecipeRows(settings: ShelfDeviceSettings, editing: string | null = null): string {
  return settings.action_order.map(slot => {
    const entry = recipeEntry(settings, slot);
    if (!entry) return "";
    const hidden = settings.hidden_actions.includes(slot), tag = !entry.action ? "" : entry.button ? uiText("shelf.recipes.changed") : uiText("shelf.settings-ui.my-actions");
    return `<li class="shelf-action-row${editing === slot ? " is-on" : ""}" data-shelf-action-slot="${escapeHtml(slot)}" draggable="true">
        <span class="shelf-act-grip" aria-hidden="true"></span>
        <span class="shelf-action-name"${entry.action?.name ? ' translate="no"' : ""}>${escapeHtml(recipeTitle(entry))}</span>
        ${tag ? `<span class="shelf-action-tag">${tag}</span>` : ""}
        <span class="shelf-action-ops">
          ${button("↑", `data-shelf-action-move="up" aria-label="${uiText("shelf.settings-ui.move-up")}"`)}
          ${button("↓", `data-shelf-action-move="down" aria-label="${uiText("shelf.settings-ui.move-down")}"`)}
          ${button(uiText(hidden ? "shelf.settings-ui.hidden" : "shelf.settings-ui.bar"), `data-shelf-action-visible aria-pressed="${!hidden}"`)}
          ${entry.action || methodOf(entry) ? button(uiText("shelf.settings-ui.edit"), `data-shelf-action-edit aria-pressed="${editing === slot}"`) : ""}
        </span>
      </li>`;
  }).join("");
}

function kindsField(entry: RecipeEntry, draft: RecipeDraft): string {
  const kinds = Object.keys(KIND_LABELS) as ShelfItemKind[], method = methodOf(entry);
  if (method) return `<p class="shelf-recipe-fact"><span>${uiText("shelf.settings-ui.works")}</span> ${format.list(kinds.filter(kind => method.accepts.includes(kind)).map(kind => uiText.text(KIND_LABELS[kind])))}</p>`;
  return `<fieldset class="shelf-kinds"><legend>${uiText("shelf.settings-ui.works")}</legend>${kinds.map(kind =>
    `<label class="mw-check-row"><input class="mw-check" type="checkbox" data-shelf-recipe-kind="${kind}"${draft.kinds.includes(kind) ? " checked" : ""}><span>${uiText(KIND_LABELS[kind])}</span></label>`).join("")}</fieldset>`;
}

export function renderRecipeEditor(entry: RecipeEntry, draft: RecipeDraft): string {
  const method = methodOf(entry), choice = method && say.text({ owner: SHELF_PLUGIN_ID, ...method.choice_label });
  const tag = method ? uiText(entry.action ? "shelf.recipes.changed" : "shelf.recipes.built-in") : entry.action ? uiText("shelf.settings-ui.my-actions") : "";
  return `<form class="shelf-recipe-form" data-shelf-recipe-form novalidate>
      <div class="shelf-recipe-head"><h3>${escapeHtml(recipeTitle(entry))}</h3>${tag ? `<span class="shelf-action-tag">${tag}</span>` : ""}
        <button class="shelf-paper quiet" type="button" data-shelf-recipe-close>${uiText("common.control.close")}</button></div>
      <p class="settings-hint" data-shelf-recipe-kept hidden></p>
      <label class="shelf-field"><span>${uiText("shelf.settings-ui.name")}</span><input type="text" name="name" data-shelf-recipe-name value="${escapeHtml(draft.name)}" placeholder="${method ? escapeHtml(builtInTitle(method)) : uiText("shelf.settings-ui.example-extract-contacts")}"></label>
      <label class="shelf-field"><span>${uiText("shelf.settings-ui.instruction")}</span><textarea name="prompt" data-shelf-recipe-prompt rows="${Math.min(16, Math.max(5, draft.prompt.split("\n").length + 3))}" placeholder="${uiText("shelf.settings-ui.list-every-contact-material-table")}">${escapeHtml(draft.prompt)}</textarea></label>
      ${method ? `<p class="settings-hint">${uiText("shelf.recipes.built-in-note")} ${uiText("shelf.recipes.choice-note", { label: choice! })}</p>` : ""}
      ${kindsField(entry, draft)}
      <div class="shelf-form-actions">
        <button class="shelf-primary" type="submit" data-shelf-recipe-save>${uiText("common.control.save")}</button>
        <button class="shelf-paper" type="button" data-shelf-recipe-discard hidden>${uiText("shelf.recipes.discard")}</button>
        ${method && entry.action ? `<button class="shelf-paper" type="button" data-shelf-recipe-restore>${uiText("shelf.recipes.restore")}</button>` : ""}
        ${!method && entry.action ? `<button class="shelf-paper is-danger" type="button" data-shelf-recipe-delete>${uiText("common.control.delete")}</button>` : ""}
        <span class="shelf-recipe-said" role="status" data-shelf-recipe-said></span>
      </div>
    </form>
    <div class="shelf-recipe-try" data-shelf-recipe-try></div>`;
}

/** The materials an action could run on here. */
export const triable = (materials: readonly ShelfSnapshotItem[], kinds: readonly ShelfItemKind[]): ShelfSnapshotItem[] =>
  materials.filter(item => unfit({ accepts: kinds, requires_agent: true }, item, item.readable) === null);

export function recipeTryHint(entry: RecipeEntry, option: string): string {
  const hint = methodOf(entry)?.choices.find(choice => choice.id === option)?.hint;
  return hint ? say.text({ owner: SHELF_PLUGIN_ID, ...hint }) : "";
}

export function renderRecipeTry(entry: RecipeEntry, usable: readonly ShelfItemRecord[], ticked: ReadonlySet<string>, option: string): string {
  const method = methodOf(entry), title = `<h3>${uiText("shelf.recipes.try-title")}</h3>`;
  if (!usable.length) return `${title}<p class="settings-hint">${uiText("shelf.recipes.try-empty")}</p>`;
  const choices = method ? `<label class="shelf-field"><span>${say({ owner: SHELF_PLUGIN_ID, ...method.choice_label })}</span><select class="mw-select" data-shelf-try-option>${method.choices.map(choice =>
    `<option value="${escapeHtml(choice.id)}"${choice.id === option ? " selected" : ""}>${say({ owner: SHELF_PLUGIN_ID, ...choice.title })}</option>`).join("")}</select></label>` : "";
  const hint = recipeTryHint(entry, option);
  return `${title}
      <div class="shelf-try-materials" role="group" aria-label="${uiText("shelf.recipes.try-title")}">${usable.map(item =>
        `<label class="mw-check-row"><input class="mw-check" type="checkbox" data-shelf-try-item="${escapeHtml(item.item_id)}"${ticked.has(item.item_id) ? " checked" : ""}><span translate="no">${escapeHtml(item.name)}</span></label>`).join("")}</div>
      ${choices}
      ${method ? `<p class="settings-hint" data-shelf-try-scope aria-live="polite">${escapeHtml(hint)}</p>` : ""}
      <p class="settings-hint">${uiText("shelf.recipes.try-note")}</p>
      <div class="shelf-form-actions">
        <button class="shelf-paper" type="button" data-shelf-try-run>${uiText("shelf.recipes.try-run")}</button>
        <button class="shelf-paper" type="button" data-shelf-try-stop hidden>${uiText("shelf.recipes.stop")}</button>
        <span class="shelf-recipe-said" role="status" data-shelf-try-said></span>
      </div>
      <div class="shelf-try-result" data-shelf-try-result hidden></div>`;
}
