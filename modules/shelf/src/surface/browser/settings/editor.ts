import type {} from "@molis-ai/molis-work-plugin-sdk";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { DraftStore, formDraft, type FormDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { SHORTCUT_PREFIX } from "../../../action-schema.js";
import type { ShelfItemKind, ShelfMethodRecipe, ShelfRecipeTrial, ShelfShortcutAction, ShelfSnapshotItem } from "../../../contract.js";
import {
  builtInTitle, methodOf, NEW_RECIPE, recipeEntry, recipeTitle, recipeTryHint, renderRecipeEditor, renderRecipeRows, renderRecipeTry, savedDraft, triable,
  type RecipeDraft, type RecipeEntry,
} from "../../recipe-editor.js";
import { escText } from "../dom.js";
import { usePane } from "../material-use.js";
import type { ShelfHost, Snapshot } from "../model.js";
import { refreshSettings, savePatch, showSettingsLoadError, type SettingsPage } from "./save.js";

const uiText = globalThis.t;
/** The recipe with unsaved words, opened again when the page comes back: leaving Settings, or hiding the window, takes the page away. */
const UNSAVED = "recipe-unsaved", KINDS = "recipe-kinds:";

interface Editing {
  slot: string | null;
  opening: number;
  kindsVersion: number;
  inputVersion: number;
  /** Keeps what is typed and ticked and not saved, for the recipe that is open. Each opening has a store of its own, so its baseline is what was just drawn. */
  form: FormDraft | null;
  drafts: DraftStore;
  materials: readonly ShelfSnapshotItem[];
  ticked: Set<string>;
  readonly options: Map<string, string>;
  trial: AbortController | null;
}

/** The recipes part of the settings page: the list's Edit, 加一个, the editor, and trying what is in it. */
export function installRecipeEditor(page: SettingsPage, root: HTMLElement, host: Pick<ShelfHost, "confirm" | "drafts">, reload: () => Promise<void>): { rows(): string } {
  const box = root.querySelector<HTMLElement>("[data-shelf-recipe-editor]");
  const state: Editing = { slot: null, opening: 0, kindsVersion: 0, inputVersion: 0, form: null, drafts: new DraftStore(host.drafts), materials: [], ticked: new Set(), options: new Map(), trial: null };
  if (!box) return { rows: () => "" };
  const marks = new DraftStore(host.drafts);
  const part = <T extends HTMLElement>(selector: string) => box.querySelector<T>(selector);
  // One of the person's own that was deleted in another window meanwhile is a new recipe with the same words: saving adds it.
  const entryOf = (slot: string | null): RecipeEntry | undefined => slot && page.settings ? recipeEntry(page.settings, slot) ?? (slot.startsWith(SHORTCUT_PREFIX) ? { slot } : undefined) : undefined;
  const same = (a: RecipeDraft, b: RecipeDraft) => a.name.trim() === b.name.trim() && a.prompt.trim() === b.prompt.trim()
    && a.kinds.length === b.kinds.length && a.kinds.every(kind => b.kinds.includes(kind));
  const readDraft = (open: RecipeEntry): RecipeDraft => ({
    name: part<HTMLInputElement>("[data-shelf-recipe-name]")?.value ?? "",
    prompt: part<HTMLTextAreaElement>("[data-shelf-recipe-prompt]")?.value ?? "",
    kinds: methodOf(open)?.accepts ?? [...box.querySelectorAll<HTMLInputElement>("[data-shelf-recipe-kind]:checked")].map(kind => kind.dataset.shelfRecipeKind as ShelfItemKind),
  });

  const stop = () => { state.trial?.abort(); state.trial = null; };
  page.scope.own(() => { stop(); state.form?.stop(); });

  const said = (selector: string, text: string, error?: unknown, fallback = "") => {
    const line = part(selector);
    if (!line || isAbort(error)) return;
    line.classList.toggle("is-error", error !== undefined);
    if (error === undefined) line.textContent = text;
    else molisWorkRequest.show(line, error, fallback);
  };
  const paintTry = (open: RecipeEntry, draft: RecipeDraft) => {
    const place = part("[data-shelf-recipe-try]"), usable = triable(state.materials, draft.kinds);
    if (!place) return;
    state.ticked = new Set([...state.ticked].filter(id => usable.some(item => item.item_id === id)));
    if (!state.ticked.size) for (const item of usable.slice(0, open.button?.minimum_count ?? 1)) state.ticked.add(item.item_id);
    place.innerHTML = renderRecipeTry(open, usable, state.ticked, state.options.get(open.slot) ?? open.button?.default_choice ?? "");
  };
  /** Draws the open recipe as it is saved, then puts back what was typed for it and not saved. */
  const paint = async () => {
    stop();
    state.form?.stop();
    state.form = null;
    const open = entryOf(state.slot);
    box.hidden = !open;
    box.innerHTML = "";
    root.querySelectorAll<HTMLElement>("[data-shelf-action-slot]").forEach(row => {
      const on = row.dataset.shelfActionSlot === state.slot;
      row.classList.toggle("is-on", on);
      row.querySelector("[data-shelf-action-edit]")?.setAttribute("aria-pressed", String(on));
    });
    if (!open) return;
    const saved = savedDraft(open);
    box.innerHTML = renderRecipeEditor(open, saved);
    part<HTMLButtonElement>("[data-shelf-recipe-save]")!.disabled = true;
    paintTry(open, saved);
    const drafts = state.drafts = new DraftStore(host.drafts);
    const form = state.form = formDraft(drafts, "recipe:" + open.slot, box, { form: "[data-shelf-recipe-form]", status: part("[data-shelf-recipe-kept]")! });
    const kindsVersion = state.kindsVersion;
    await form.restore();
    if (methodOf(open) || !page.scope.alive || state.form !== form || state.kindsVersion !== kindsVersion) return;
    const kinds = await drafts.read<readonly string[]>(KINDS + open.slot).then(entry => entry.value, () => null);
    if (!page.scope.alive || state.form !== form || state.kindsVersion !== kindsVersion || !Array.isArray(kinds)) return;
    box.querySelectorAll<HTMLInputElement>("[data-shelf-recipe-kind]").forEach(kind => { kind.checked = kinds.includes(kind.dataset.shelfRecipeKind!); });
    follow(open, true);
  };
  /** The rest of the editor after the person, or a kept draft, changed something in it. */
  const follow = (open: RecipeEntry, kinds: boolean) => {
    const draft = readDraft(open), unchanged = same(draft, savedDraft(open));
    part<HTMLButtonElement>("[data-shelf-recipe-save]")!.disabled = unchanged;
    part("[data-shelf-recipe-discard]")!.hidden = unchanged;
    void marks.write(UNSAVED, unchanged ? null : open.slot).catch(() => {});
    if (kinds && !state.trial) paintTry(open, draft);
  };
  const show = async (slot: string | null, quiet = false) => {
    const opening = ++state.opening;
    const current = () => state.opening === opening && page.scope.alive;
    if (!page.settings) await refreshSettings(page, root);
    if (!current()) return;
    if (!entryOf(slot)) slot = null;
    state.slot = slot;
    await paint();
    if (!current() || !slot || state.slot !== slot) return;
    if (!quiet) {
      box.scrollIntoView({ block: "nearest" });
      (slot === NEW_RECIPE ? part("[data-shelf-recipe-name]") : part("[data-shelf-recipe-prompt]"))?.focus({ preventScroll: true });
    }
    const snapshot = await molisWorkRequest<Snapshot>(page.api + "/", { scope: page.scope, fallback: uiText.text("shelf.settings.load-failed") });
    if (!current() || state.slot !== slot) return;
    state.materials = snapshot.materials;
    const open = entryOf(state.slot);
    if (open && !state.trial) paintTry(open, readDraft(open));
  };

  const forget = async (slot: string, form: FormDraft | null, drafts: DraftStore) => {
    await form?.clear();
    await drafts.write(KINDS + slot, null).catch(() => {});
    if ((await marks.read<string>(UNSAVED).catch(() => null))?.value === slot) await marks.write(UNSAVED, null).catch(() => {});
  };
  /** Unsaved words outlive the page, so there has to be a way to drop them: back to what is saved, or gone with a recipe that is not. */
  const discard = async (open: RecipeEntry) => {
    const { form, drafts } = state;
    if (!await host.confirm({ title: uiText.text("shelf.recipes.discard-title", { name: recipeTitle(open) }), tone: "danger", confirmLabel: uiText.text("shelf.recipes.discard") })) return;
    if (!page.scope.alive || state.form !== form) return;
    await forget(open.slot, form, drafts);
    if (!page.scope.alive || state.form !== form) return;
    if (!open.button && !open.action) state.slot = null;
    await paint();
  };

  /**
   * Changes the person's words for one recipe among the ones kept now, then shows it as saved. Whoever opened another recipe meanwhile
   * stays there: only this one's unsaved words go.
   */
  const write = async (from: string, change: (kept: readonly ShelfShortcutAction[]) => { shortcuts: readonly ShelfShortcutAction[]; to: string | null }) => {
    const { form, drafts } = state, fields = box.querySelectorAll<HTMLInputElement>("[data-shelf-recipe-form] :is(input, textarea, button)"), was = [...fields].map(field => field.disabled);
    fields.forEach(field => { field.disabled = true; });
    let to: string | null = null;
    try {
      page.settings = await savePatch(page, root, current => {
        const changed = change(current.shortcuts);
        to = changed.to;
        return { shortcuts: changed.shortcuts };
      });
    }
    catch (error) { fields.forEach((field, index) => { field.disabled = was[index]!; }); throw error; }
    await forget(from, form, drafts);
    if (!page.scope.alive) return false;
    const stayed = state.slot === from && state.form === form;
    if (stayed) state.slot = to;
    // It is saved by now: a list that cannot be read again is said as that, and the editor is drawn all the same.
    try { await reload(); } catch (error) { showSettingsLoadError(root, error, () => { void reload().catch(again => showSettingsLoadError(root, again)); }); }
    if (!stayed || !page.scope.alive || state.form !== form || state.slot !== to) return false;
    const opening = state.opening;
    await paint();
    return page.scope.alive && opening === state.opening;
  };
  const save = async (open: RecipeEntry) => {
    const { name, prompt, kinds } = readDraft(open), { button, action } = open;
    const kept = button && name.trim() === builtInTitle(button) ? "" : name.trim();
    const ask = (selector: string, text: string) => { said("[data-shelf-recipe-said]", text); part(selector)?.focus(); };
    if (!button && !kept) { ask("[data-shelf-recipe-name]", uiText.text("shelf.recipes.name-needed")); return; }
    if (!prompt.trim()) { ask("[data-shelf-recipe-prompt]", uiText.text("shelf.recipes.words-needed")); return; }
    if (!kinds.length) { ask("[data-shelf-recipe-kind]", uiText.text("shelf.recipes.kinds-needed")); return; }
    // The built-in words put back by hand are the built-in recipe, not a copy of it that would no longer follow it.
    const { action: _changed, ...original } = open;
    const restored = button && same({ name: kept, prompt, kinds: [] }, { ...savedDraft(original), kinds: [] });
    const stayed = await write(open.slot, now => {
      // A built-in override belongs to its recipe. Another window may have removed it and used the old id elsewhere.
      const current = now.find(item => button ? item.replaces === button.recipe : !item.replaces && item.id === action?.id);
      if (restored) return { shortcuts: now.filter(item => item !== current), to: open.slot };
      const id = current?.id ?? crypto.randomUUID();
      const next: ShelfShortcutAction = { id, name: kept, prompt: prompt.trim(), kinds: button ? [] : kinds, ...(button ? { replaces: button.recipe as ShelfMethodRecipe } : {}) };
      return { shortcuts: current ? now.map(item => item === current ? next : item) : [...now, next], to: button ? open.slot : SHORTCUT_PREFIX + id };
    });
    if (stayed) said("[data-shelf-recipe-said]", uiText.text("shelf.recipes.saved"));
  };
  const remove = async (open: RecipeEntry) => {
    const name = recipeTitle(open), { button, action } = open, { form } = state;
    if (!action || !await host.confirm(button
      ? { title: uiText.text("shelf.recipes.restore-title", { name }), body: uiText.text("shelf.recipes.restore-body"), tone: "danger", confirmLabel: uiText.text("shelf.recipes.restore") }
      : { title: uiText.text("shelf.recipes.delete-title", { name }), body: uiText.text("shelf.recipes.delete-body"), tone: "danger", confirmLabel: uiText.text("common.control.delete") })) return;
    if (!page.scope.alive || state.form !== form) return;
    await write(open.slot, now => ({
      shortcuts: now.filter(item => button ? item.replaces !== button.recipe : item.replaces || item.id !== action.id),
      to: button ? open.slot : null,
    }));
  };

  const tryIt = async (open: RecipeEntry) => {
    const { name, prompt, kinds } = readDraft(open), item_ids = [...state.ticked], minimum = open.button?.minimum_count ?? 1;
    const run = part<HTMLButtonElement>("[data-shelf-try-run]")!, halt = part<HTMLButtonElement>("[data-shelf-try-stop]")!, result = part("[data-shelf-try-result]")!;
    if (!prompt.trim()) { said("[data-shelf-try-said]", uiText.text("shelf.recipes.words-needed")); return; }
    if (item_ids.length < minimum) { said("[data-shelf-try-said]", minimum > 1 ? uiText.text("shelf.bar.combine-needs-at-least-two") : uiText.text("shelf.panes.choose-a-material")); return; }
    if (state.trial) return;
    const trial = state.trial = new AbortController(), submitted = state.inputVersion;
    // The available materials depend on these fields. Keep the controls stable while a paid test is pending.
    const kindsControls = box.querySelectorAll<HTMLInputElement>("[data-shelf-recipe-kind]:enabled");
    const reset = () => {
      kindsControls.forEach(control => { control.disabled = false; });
      run.disabled = false;
      halt.hidden = true;
    };
    trial.signal.addEventListener("abort", reset, { once: true });
    kindsControls.forEach(control => { control.disabled = true; });
    run.disabled = true;
    halt.hidden = false;
    result.hidden = true;
    said("[data-shelf-try-said]", uiText.text("shelf.recipes.trying"));
    try {
      // It files nothing, so an answer that got lost is only a try to make again (`readOnly`).
      const got = await molisWorkRequest<ShelfRecipeTrial>(page.api + "/recipes/try", {
        method: "POST", readOnly: true, signal: trial.signal, scope: page.scope, fallback: uiText.text("shelf.recipes.try-failed"),
        body: { prompt: prompt.trim(), name: name.trim(), item_ids, ...(open.button ? { replaces: open.button.recipe, option_id: state.options.get(open.slot) ?? open.button.default_choice } : { kinds }) },
      });
      if (state.trial !== trial) return;
      said("[data-shelf-try-said]", submitted === state.inputVersion ? "" : uiText.text("shelf.recipes.previous-trial"));
      result.innerHTML = "<h3>" + escText(uiText.text("shelf.recipes.try-result")) + "</h3>" + usePane(got) + '<div class="shelf-plain" translate="no">' + escText(got.text) + "</div>";
      result.hidden = false;
    } catch (error) {
      if (state.trial === trial) said("[data-shelf-try-said]", "", error, uiText.text("shelf.recipes.try-failed"));
    } finally {
      if (state.trial === trial) {
        state.trial = null;
        reset();
      }
    }
  };

  const at = (event: Event, selector: string) => (event.target as Element | null)?.closest<HTMLElement>(selector);
  const report = (work: Promise<void>) => {
    const opening = state.opening;
    return work.catch(error => {
      if (page.scope.alive && state.opening === opening) said("[data-shelf-recipe-said]", "", error, uiText.text("shelf.settings.save-failed"));
    });
  };
  const listen = (target: HTMLElement, name: string, handle: (event: Event) => void) => {
    target.addEventListener(name, handle);
    page.scope.own(() => target.removeEventListener(name, handle));
  };
  listen(root, "click", event => {
    const edit = at(event, "[data-shelf-action-edit]")?.closest<HTMLElement>("[data-shelf-action-slot]")?.dataset.shelfActionSlot;
    if (edit || at(event, "[data-shelf-recipe-add]")) { void report(show(edit ?? NEW_RECIPE)); return; }
    const open = entryOf(state.slot);
    if (!open || !box.contains(event.target as Node)) return;
    if (at(event, "[data-shelf-recipe-close]")) void report(show(null));
    else if (at(event, "[data-shelf-recipe-discard]")) void report(discard(open));
    else if (at(event, "[data-shelf-recipe-restore], [data-shelf-recipe-delete]")) void report(remove(open));
    else if (at(event, "[data-shelf-try-run]")) void tryIt(open);
    else if (at(event, "[data-shelf-try-stop]")) { stop(); said("[data-shelf-try-said]", ""); }
  });
  listen(box, "submit", event => { event.preventDefault(); const open = entryOf(state.slot); if (open) void report(save(open)); });
  listen(box, "input", event => {
    const open = entryOf(state.slot), target = event.target as HTMLElement;
    if (!open) return;
    state.inputVersion++;
    const result = part("[data-shelf-try-result]");
    if (result && !result.hidden) said("[data-shelf-try-said]", uiText.text("shelf.recipes.previous-trial"));
    if (target instanceof HTMLSelectElement) {
      state.options.set(open.slot, target.value);
      said("[data-shelf-try-scope]", recipeTryHint(open, target.value));
      return;
    }
    const item = target.dataset.shelfTryItem;
    if (item) { if ((target as HTMLInputElement).checked) state.ticked.add(item); else state.ticked.delete(item); return; }
    const kinds = target.dataset.shelfRecipeKind !== undefined;
    if (kinds) state.kindsVersion++;
    if (kinds) void state.drafts.write(KINDS + open.slot, readDraft(open).kinds).catch(() => {});
    said("[data-shelf-recipe-said]", "");
    follow(open, kinds);
  });
  void marks.read<string>(UNSAVED).then(({ value }) => { if (value && !state.opening && page.scope.alive) return show(value, true); }).catch(() => {});
  return { rows: () => page.settings ? renderRecipeRows(page.settings, state.slot) : "" };
}
