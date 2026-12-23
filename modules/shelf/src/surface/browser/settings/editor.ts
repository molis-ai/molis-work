import type {} from "@molis-ai/molis-work-plugin-sdk";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { SHORTCUT_PREFIX } from "../../../action-schema.js";
import type { ShelfItemKind, ShelfItemRecord, ShelfMethodRecipe, ShelfRecipeTrial, ShelfShortcutAction } from "../../../contract.js";
import {
  builtInTitle, methodOf, NEW_RECIPE, recipeEntry, recipeTitle, renderRecipeEditor, renderRecipeRows, renderRecipeTry, savedDraft, triable,
  type RecipeDraft, type RecipeEntry,
} from "../../recipe-editor.js";
import { escText } from "../dom.js";
import { usePane } from "../material-use.js";
import type { Snapshot } from "../model.js";
import { refreshSettings, savePatch, type SettingsPage } from "./save.js";

const uiText = globalThis.t;

/** The recipe being edited here. What the person typed for another one waits in `drafts` until it is saved or the page goes. */
interface Editing {
  slot: string | null;
  readonly drafts: Map<string, RecipeDraft>;
  materials: readonly ShelfItemRecord[];
  ticked: Set<string>;
  readonly options: Map<string, string>;
  trial: AbortController | null;
}

/** The recipes part of the settings page: the list's Edit, 加一个, the editor, and trying what is in it. */
export function installRecipeEditor(page: SettingsPage, root: HTMLElement, reload: () => Promise<void>): { rows(): string } {
  const box = root.querySelector<HTMLElement>("[data-shelf-recipe-editor]");
  const state: Editing = { slot: null, drafts: new Map(), materials: [], ticked: new Set(), options: new Map(), trial: null };
  if (!box) return { rows: () => "" };
  const part = <T extends HTMLElement>(selector: string) => box.querySelector<T>(selector);
  const entry = (): RecipeEntry | undefined => state.slot && page.settings ? recipeEntry(page.settings, state.slot) : undefined;
  const same = (a: RecipeDraft, b: RecipeDraft) => a.name.trim() === b.name.trim() && a.prompt.trim() === b.prompt.trim()
    && a.kinds.length === b.kinds.length && a.kinds.every(kind => b.kinds.includes(kind));
  const kindsOf = (open: RecipeEntry, draft: RecipeDraft) => methodOf(open)?.accepts ?? draft.kinds;
  const mark = () => {
    root.querySelectorAll<HTMLElement>("[data-shelf-action-slot]").forEach(row => {
      const on = row.dataset.shelfActionSlot === state.slot;
      row.classList.toggle("is-on", on);
      row.querySelector("[data-shelf-action-edit]")?.setAttribute("aria-pressed", String(on));
    });
  };

  const stop = () => { state.trial?.abort(); state.trial = null; };
  page.scope.own(stop);

  const paintTry = (open: RecipeEntry, draft: RecipeDraft) => {
    const place = part("[data-shelf-recipe-try]"), usable = triable(state.materials, kindsOf(open, draft));
    if (!place) return;
    state.ticked = new Set([...state.ticked].filter(id => usable.some(item => item.item_id === id)));
    if (!state.ticked.size) for (const item of usable.slice(0, open.button?.minimum_count ?? 1)) state.ticked.add(item.item_id);
    place.innerHTML = renderRecipeTry(open, usable, state.ticked, state.options.get(open.slot) ?? open.button?.default_choice ?? "");
  };
  const paint = () => {
    stop();
    const open = entry();
    box.hidden = !open;
    box.innerHTML = "";
    mark();
    if (!open) return;
    const draft = state.drafts.get(open.slot) ?? savedDraft(open);
    box.innerHTML = renderRecipeEditor(open, draft);
    part<HTMLButtonElement>("[data-shelf-recipe-save]")!.disabled = same(draft, savedDraft(open));
    paintTry(open, draft);
  };
  const readMaterials = async () => {
    const slot = state.slot;
    const snapshot = await molisWorkRequest<Snapshot>(page.api + "/", { scope: page.scope, fallback: uiText.text("shelf.settings.load-failed") });
    state.materials = snapshot.materials;
    const open = entry();
    if (open && slot === state.slot && !state.trial) paintTry(open, readDraft());
  };
  const readDraft = (): RecipeDraft => ({
    name: part<HTMLInputElement>("[data-shelf-recipe-name]")?.value ?? "",
    prompt: part<HTMLTextAreaElement>("[data-shelf-recipe-prompt]")?.value ?? "",
    kinds: [...box.querySelectorAll<HTMLInputElement>("[data-shelf-recipe-kind]:checked")].map(kind => kind.dataset.shelfRecipeKind as ShelfItemKind),
  });
  const show = async (slot: string | null) => {
    if (!page.settings) await refreshSettings(page, root);
    state.slot = slot;
    paint();
    if (!slot) return;
    box.scrollIntoView({ block: "nearest" });
    (slot === NEW_RECIPE ? part("[data-shelf-recipe-name]") : part("[data-shelf-recipe-prompt]"))?.focus({ preventScroll: true });
    await readMaterials();
  };

  const said = (selector: string, text: string, error?: unknown, fallback = "") => {
    const line = part(selector);
    if (!line || isAbort(error)) return;
    line.classList.toggle("is-error", error !== undefined);
    if (error === undefined) line.textContent = text;
    else molisWorkRequest.show(line, error, fallback);
  };

  /** Writes the list of the person's words, then shows the page as it now stands. */
  const write = async (shortcuts: readonly ShelfShortcutAction[], slot: string | null) => {
    page.settings = await savePatch(page, root, { shortcuts });
    state.drafts.delete(state.slot!);
    state.slot = slot;
    await reload();
    paint();
  };
  const save = async (open: RecipeEntry) => {
    const { name, prompt, kinds } = readDraft(), { button, action } = open, others = page.settings!.shortcuts.filter(item => item.id !== action?.id);
    const kept = button && name.trim() === builtInTitle(button) ? "" : name.trim();
    const ask = (selector: string, text: string) => { said("[data-shelf-recipe-said]", text); part(selector)?.focus(); };
    if (!button && !kept) { ask("[data-shelf-recipe-name]", uiText.text("shelf.recipes.name-needed")); return; }
    if (!prompt.trim()) { ask("[data-shelf-recipe-prompt]", uiText.text("shelf.recipes.words-needed")); return; }
    const id = action?.id ?? crypto.randomUUID();
    const next: ShelfShortcutAction = { id, name: kept, prompt: prompt.trim(), kinds: button ? [] : kinds, ...(button ? { replaces: button.recipe as ShelfMethodRecipe } : {}) };
    // The built-in words put back by hand are the built-in recipe, not a copy of it that would no longer follow it.
    const { action: _changed, ...original } = open;
    const restored = button && same({ name: kept || builtInTitle(button), prompt, kinds: [] }, { ...savedDraft(original), kinds: [] });
    await write(restored ? others : action ? page.settings!.shortcuts.map(item => item.id === id ? next : item) : [...others, next], button ? open.slot : SHORTCUT_PREFIX + id);
    said("[data-shelf-recipe-said]", uiText.text("shelf.recipes.saved"));
  };
  const remove = async (open: RecipeEntry) => {
    const name = recipeTitle(open), { button, action } = open;
    if (!action || !await page.confirm(button
      ? { title: uiText.text("shelf.recipes.restore-title", { name }), body: uiText.text("shelf.recipes.restore-body"), tone: "danger", confirmLabel: uiText.text("shelf.recipes.restore") }
      : { title: uiText.text("shelf.recipes.delete-title", { name }), body: uiText.text("shelf.recipes.restore-body"), tone: "danger", confirmLabel: uiText.text("common.control.delete") })) return;
    await write(page.settings!.shortcuts.filter(item => item.id !== action.id), button ? open.slot : null);
  };

  const tryIt = async (open: RecipeEntry) => {
    const { name, prompt, kinds } = readDraft(), item_ids = [...state.ticked], minimum = open.button?.minimum_count ?? 1;
    const run = part<HTMLButtonElement>("[data-shelf-try-run]")!, halt = part<HTMLButtonElement>("[data-shelf-try-stop]")!, result = part("[data-shelf-try-result]")!;
    if (!prompt.trim()) { said("[data-shelf-try-said]", uiText.text("shelf.recipes.words-needed")); return; }
    if (item_ids.length < minimum) { said("[data-shelf-try-said]", minimum > 1 ? uiText.text("shelf.bar.combine-needs-at-least-two") : uiText.text("shelf.panes.choose-a-material")); return; }
    const trial = state.trial = new AbortController();
    run.disabled = true;
    halt.hidden = false;
    result.hidden = true;
    said("[data-shelf-try-said]", uiText.text("shelf.recipes.trying"));
    try {
      const got = await molisWorkRequest<ShelfRecipeTrial>(page.api + "/recipes/try", {
        method: "POST", signal: trial.signal, scope: page.scope, fallback: uiText.text("shelf.recipes.try-failed"),
        body: { prompt: prompt.trim(), name: name.trim(), item_ids, ...(open.button ? { replaces: open.button.recipe, option_id: state.options.get(open.slot) ?? open.button.default_choice } : { kinds }) },
      });
      if (state.trial !== trial) return;
      said("[data-shelf-try-said]", "");
      result.innerHTML = "<h3>" + escText(uiText.text("shelf.recipes.try-result")) + "</h3>" + usePane(got) + '<div class="shelf-plain" translate="no">' + escText(got.text) + "</div>";
      result.hidden = false;
    } catch (error) {
      if (state.trial === trial) said("[data-shelf-try-said]", "", error, uiText.text("shelf.recipes.try-failed"));
    } finally {
      if (state.trial === trial) state.trial = null;
      run.disabled = false;
      halt.hidden = true;
    }
  };

  const at = (event: Event, selector: string) => (event.target as Element | null)?.closest<HTMLElement>(selector);
  const report = (work: Promise<void>) => work.catch(error => said("[data-shelf-recipe-said]", "", error, uiText.text("shelf.settings.save-failed")));
  const listen = (target: HTMLElement, name: string, handle: (event: Event) => void) => {
    target.addEventListener(name, handle);
    page.scope.own(() => target.removeEventListener(name, handle));
  };
  listen(root, "click", event => {
    const edit = at(event, "[data-shelf-action-edit]")?.closest<HTMLElement>("[data-shelf-action-slot]")?.dataset.shelfActionSlot;
    if (edit || at(event, "[data-shelf-recipe-add]")) { void report(show(edit ?? NEW_RECIPE)); return; }
    const open = entry();
    if (!open || !box.contains(event.target as Node)) return;
    if (at(event, "[data-shelf-recipe-close]")) void report(show(null));
    else if (at(event, "[data-shelf-recipe-restore], [data-shelf-recipe-delete]")) void report(remove(open));
    else if (at(event, "[data-shelf-try-run]")) void tryIt(open);
    else if (at(event, "[data-shelf-try-stop]")) { stop(); said("[data-shelf-try-said]", ""); }
  });
  listen(box, "submit", event => { event.preventDefault(); const open = entry(); if (open) void report(save(open)); });
  listen(box, "input", event => {
    const open = entry(), target = event.target as HTMLElement;
    if (!open) return;
    if (target instanceof HTMLSelectElement) { state.options.set(open.slot, target.value); return; }
    const item = target.dataset.shelfTryItem;
    if (item) { if ((target as HTMLInputElement).checked) state.ticked.add(item); else state.ticked.delete(item); return; }
    const draft = readDraft(), unchanged = same({ ...draft, kinds: kindsOf(open, draft) }, savedDraft(open));
    if (unchanged) state.drafts.delete(open.slot); else state.drafts.set(open.slot, { ...draft, kinds: kindsOf(open, draft) });
    part<HTMLButtonElement>("[data-shelf-recipe-save]")!.disabled = unchanged;
    said("[data-shelf-recipe-said]", "");
    if (target.dataset.shelfRecipeKind && !state.trial) paintTry(open, draft);
  });
  return { rows: () => page.settings ? renderRecipeRows(page.settings, state.slot) : "" };
}
