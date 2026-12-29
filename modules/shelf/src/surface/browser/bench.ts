import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { joinClips, saveSettings } from "./admit.js";
import { fillConfirm } from "./confirm.js";
import { closest, post } from "./dom.js";
import { beginSelection, chosenOption, items, recipeForAct, renderBar, shortcutFor, type ShelfPage, type SnapshotAnswer } from "./model.js";
import { expandShelfStage, flushEdit, focusEditor, paintPreview, syncShelfStage } from "./preview.js";
import { putClick } from "./put.js";
import { applySnapshot, stopEdit, paintLists } from "./rows.js";

type Handler = (page: ShelfPage, event: Event) => boolean | Promise<boolean>;

/** Leave no hidden selection behind a group change, a search or the multi-select controls. */
export function clearShelfSelection(page: ShelfPage): void {
  beginSelection(page);
  page.selected = page.selClip = page.selectedChild = page.compareSourceId = page.pending = null;
  page.documents.clear();
  page.selection.clear();
  page.clipSelection.clear();
  page.editing = page.compare = page.arranging = false;
  page.returnTo = undefined;
  page.stickyHint = "";
  expandShelfStage(page, false);
  paintLists(page);
  paintPreview(page);
}

/** Fold back to the original row. A result opened by a run returns to the source list. */
const collapseClick: Handler = async (page, event) => {
  const back = closest(event, "[data-shelf-collapse]") as HTMLButtonElement | null;
  if (!back) return false;
  event.preventDefault();
  if (back.disabled) return true;
  if (page.bench.classList.contains("is-reading") && !page.editing && !page.compare) {
    page.bench.classList.remove("is-reading");
    syncShelfStage(page);
    return true;
  }
  const editor = page.preview.querySelector<HTMLTextAreaElement>("[data-shelf-editor]");
  back.disabled = true;
  if (editor) editor.readOnly = true;
  try {
    await flushEdit(page);
  } catch {
    editor?.focus();
    return true;
  } finally {
    back.disabled = false;
    if (editor) editor.readOnly = false;
  }
  const current = page.selected?.item_id ?? page.selClip?.clip_id;
  const child = page.selectedChild?.relative;
  page.tab = page.returnTo ?? page.tab;
  clearShelfSelection(page);
  if (page.listTop != null) page.directory.querySelector(".shelf-side-scroll")!.scrollTop = page.listTop;
  page.listTop = undefined;
  const previous = [...page.directory.querySelectorAll<HTMLElement>("[role=option]")].find(row =>
    (row.dataset.shelfItem ?? row.dataset.shelfClip) === current && row.dataset.shelfChild === child);
  (previous?.checkVisibility() ? previous : page.search)?.focus({ preventScroll: true });
  return true;
};

/** A failed result's way back to the materials it came from. */
const retryClick: Handler = (page, event) => {
  if (!closest(event, "[data-shelf-retry]") || !page.selected) return false;
  const back = (page.selected.source_item_ids || []).filter((id) => items(page).some((item) => item.item_id === id));
  if (!back.length) return true;
  page.selected = items(page).find((item) => item.item_id === back[0]) || null;
  page.selection = new Set(back);
  page.selClip = null;
  page.pending = null;
  paintLists(page);
  paintPreview(page);
  syncShelfStage(page);
  return true;
};

const sourceClick: Handler = (page, event) => {
  const button = closest(event, "[data-shelf-source]");
  if (!button || !page.compare) return false;
  page.compareSourceId = button.dataset.shelfSource ?? null;
  paintPreview(page);
  return true;
};

/** Native popover handles dismissal and keyboard focus. The commands keep their original handlers. */
const moreClick: Handler = (page, event) => {
  if (!closest(event, "[data-shelf-arrange]")) return false;
  page.arranging = !page.arranging;
  renderBar(page, page.lastBarKind);
  return true;
};

/** Taking an action off the bar, or putting it back. */
const hiddenActionClick: Handler = async (page, event) => {
  const hide = closest(event, "[data-shelf-hide-act]")?.dataset.shelfHideAct;
  const restore = closest(event, "[data-shelf-restore-act]")?.dataset.shelfRestoreAct;
  const slot = hide || restore;
  if (!slot) return false;
  try { await saveSettings(page, now => ({ hidden_actions: [...now.hidden_actions.filter(entry => entry !== slot), ...(hide ? [slot] : [])] })); }
  catch (error) { if (page.lifetime.alive && !isAbort(error)) page.stickyHint = { error }; }
  renderBar(page, page.lastBarKind);
  return true;
};

const pickClick: Handler = (page, event) => {
  if (!closest(event, "[data-shelf-act=pick]")) return false;
  page.fileInput?.click();
  return true;
};

const choiceClick: Handler = (page, event) => {
  const item = closest(event, "[data-shelf-choice-id]");
  if (!item || !page.pending || page.stage.classList.contains("is-run")) return false;
  page.pending = { ...page.pending, option: item.dataset.shelfChoiceId ?? null };
  page.choices[page.pending.recipe] = page.pending.option ?? "";
  fillConfirm(page);
  return true;
};

/** Save edits before turning the result into a material. */
async function useResult(page: ShelfPage): Promise<void> {
  if (!page.selected || page.selected.group !== "result" || !page.selected.relative_path) return;
  const { item_id } = page.selected;
  try {
    if (page.editing) await stopEdit(page);
    if (!page.lifetime.alive || page.selected?.item_id !== item_id) return;
    const payload = await post<SnapshotAnswer>(page, "/items/" + encodeURIComponent(item_id) + "/use-material");
    if (page.selected?.item_id === item_id && !page.editing) applySnapshot(page, payload.snapshot, payload.item?.item_id);
  } catch (error) {
    if (!page.lifetime.alive || isAbort(error)) return;
    if (page.editing) { focusEditor(page); return; }
    page.stickyHint = { error };
    renderBar(page, page.lastBarKind);
  }
}

/** One of the bar's actions: ask for confirmation, use a result as material, or join clips. */
const actClick: Handler = async (page, event) => {
  const act = closest(event, "[data-shelf-act]");
  if (act?.getAttribute("aria-disabled") === "true" || (page.arranging && act?.closest("[data-shelf-act-slot]"))) return true;
  const slot = act?.dataset.shelfAct || "";
  const shortcut = slot.startsWith("shortcut:") ? shortcutFor(page, slot) : null;
  const recipe = !shortcut && act ? recipeForAct(page, slot) : null;
  if ((shortcut || recipe) && page.selected && !page.selClip) {
    const selected = page.selected.item_id;
    if (page.editing) {
      try { await stopEdit(page); }
      catch { page.preview.querySelector<HTMLTextAreaElement>("[data-shelf-editor]")?.focus(); return true; }
    }
    if (!page.lifetime.alive || page.selected?.item_id !== selected || page.selClip || page.selectedChild) return true;
    page.pending = recipe ? { recipe: recipe.recipe, option: chosenOption(page, recipe), shortcut: null } : { recipe: "shortcut", option: null, shortcut };
    page.stage.classList.add("is-confirm");
    fillConfirm(page);
    paintLists(page);
    renderBar(page, page.lastBarKind);
    return true;
  }
  try {
    if (slot === "use") await useResult(page);
    else if (slot === "join") {
      const ids = page.clipSelection.size ? [...page.clipSelection] : (page.selClip ? [page.selClip.clip_id] : []);
      if (ids.length) await joinClips(page, ids);
    }
  } catch (error) {
    if (page.lifetime.alive && !isAbort(error)) {
      page.stickyHint = { error };
      renderBar(page, page.lastBarKind);
    }
  }
  return true;
};

const HANDLERS: readonly Handler[] = [collapseClick, putClick, retryClick, sourceClick, moreClick, hiddenActionClick, pickClick, choiceClick, actClick];

/** Only the inline workspace dispatches file commands. */
export async function benchClick(page: ShelfPage, event: Event): Promise<void> {
  if (!closest(event, "[data-shelf-stage-workspace]")) return;
  const command = closest(event, "[data-shelf-more-menu] :is(button, a)");
  // Send opens the destination picker at the command's bounds. Keep it visible until the handler dispatches.
  for (const handler of HANDLERS) if (await handler(page, event)) break;
  if (command) page.bench.querySelector<HTMLElement>("[data-shelf-more-menu]:popover-open")?.hidePopover();
}

