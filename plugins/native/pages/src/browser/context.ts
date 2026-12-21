import { UI_ITEM_TITLE_LIMIT } from "@molis-ai/molis-work-contracts/platform/ui";
import { docText } from "./dom.js";
import { fillGoalSelect } from "./menus.js";
import type { PagesPage } from "./page.js";
import type { SurfaceDetail } from "./types.js";

const uiText = globalThis.t;

/** What the Assistant sees when the person turns to it: the open document, its version, and edits not yet saved. */
export function publishContext(page: PagesPage) {
  const { sel, bench, titleInput, editor, Editor } = page;
  const unsaved = Boolean(sel && (page.saveTimer || page.dirty));
  const context: Record<string, unknown> = { plugin_id: page.host.pluginId, surface_title: "Pages" };
  if (sel) {
    context.object = { kind: "pages_document", id: sel.id, version: sel.version, title: titleInput.value || sel.title };
    if (unsaved) {
      context.unsaved = true;
      const text = docText(editor ? Editor.getDoc(editor) : sel.body);
      if (text) context.draft_text = text;
    }
  }
  bench.setAttribute("data-assistant-context", JSON.stringify(context)); page.landing.report();
}


/** What the directory says is selected: the picked documents, else the open one. */
export const chosen = (page: PagesPage, id: string) => (page.picked.size ? page.picked.has(id) : page.sel?.id === id);

/**
 * What the person has in hand here, for the bar and the Assistant (specs/archive/contextual-interaction §4): the editor's
 * focus around this document, nothing for one it cannot show. Pages reports its own focus, so a list row's selection is not part of it.
 */
function surfaceFocus(page: PagesPage): SurfaceDetail | null {
  const { sel, focusNow, editor, titleInput } = page;
  if (!focusNow || !sel || page.unshowable) return null;
  const goal = page.goals.find((item) => item.id === sel.goal_id);
  const rect = editor && editor.screen();
  return { context_id: "pages:" + sel.id + ":" + focusNow.local_id, plugin_id: page.host.pluginId,
    ...(rect ? { screen: { rect } } : {}),
    activity: focusNow.activity, granularity: focusNow.granularity,
    object: { kind: "pages_document", id: sel.id, version: sel.version, title: titleInput.value || sel.title },
    targets: focusNow.targets, surroundings: focusNow.surroundings,
    ...(page.saveTimer || page.dirty ? { unsaved: true } : {}),
    ...(goal ? { belongs_to: { kind: "goal", id: goal.id, title: goal.title } } : {}) };
}

/** The workbench's bar for the picked documents stands against ours, on the side with room: the two never lie over each other. */
function besidePicked(page: PagesPage) {
  const box = page.selectionBar?.getBoundingClientRect();
  if (!box?.height) return {};
  const { left, right, top, bottom, width, height } = box;
  return { screen: { rect: { left, right, top, bottom, width, height }, placement: window.innerHeight - bottom > 56 ? "below" : "above" } };
}

function objectsFocus(page: PagesPage): SurfaceDetail | null {
  const picked = pickedRecords(page);
  if (picked.length < 2) return null;
  return { context_id: "pages-objects:" + picked.map((record) => record.id + "@" + record.version).sort().join(","),
    plugin_id: page.host.pluginId, activity: "selecting", granularity: "objects", ...besidePicked(page),
    object: { kind: "pages_document", id: picked[0]!.id, version: picked[0]!.version, title: picked[0]!.title },
    targets: picked.map((record) => ({ kind: "object", role: "object", text: record.title + "\n" + docText(record.body),
      ref: { kind: "pages_document", id: record.id, version: record.version, title: record.title } })) };
}

/** The picked documents, as the list last read them. */
export const pickedRecords = (page: PagesPage) => page.records.filter((record) => page.picked.has(record.id));

/** How many are picked and what can be done with them. Gone with the last pick: whoever was on it goes back to the list. */
function paintSelectionBar(page: PagesPage) {
  const bar = page.selectionBar;
  if (!bar) return;
  const picked = pickedRecords(page), left = !picked.length && bar.contains(document.activeElement);
  bar.hidden = !picked.length;
  if (left) page.rowsEl.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus({ preventScroll: true });
  if (!picked.length) return;
  const count = page.el("[data-pages-selection] [data-selection-count]"), move = page.el("[data-pages-move-picked]"), star = page.el("[data-pages-star-picked] span");
  if (count) count.textContent = uiText.text("pages.list.picked", { count: picked.length });
  if (move) move.hidden = !page.folders.length;
  if (star) star.textContent = picked.every((record) => record.starred) ? uiText.text("pages.star.remove") : uiText.text("pages.star.add");
}

export function paintPicked(page: PagesPage) {
  page.rowsEl.querySelectorAll<HTMLElement>(".pages-doc-row[data-page-id]").forEach((row) => {
    const id = row.dataset.pageId!;
    row.classList.toggle("is-picked", page.picked.has(id));
    row.setAttribute("aria-selected", String(chosen(page, id)));
  });
  paintSelectionBar(page);
}

export function togglePicked(page: PagesPage, id: string) {
  // Picking, not opening: the open document joins the first pick, so one ⌘-click or Space already gives two.
  if (!page.picked.size && page.sel && page.sel.id !== id) page.picked.add(page.sel.id);
  if (page.picked.has(id)) page.picked.delete(id); else page.picked.add(id);
  page.pickAnchor = id;
  paintPicked(page);
  reportFocus(page);
}

export function clearPicked(page: PagesPage) {
  if (!page.picked.size) return;
  page.picked.clear();
  paintPicked(page);
  reportFocus(page);
}

const placeOf = (detail: SurfaceDetail | null) => {
  if (!detail) return "";
  const owner = detail.belongs_to as { kind?: string; id?: string; title?: string } | undefined;
  return detail.context_id
    + (owner ? `\0${owner.kind ?? ""}:${owner.id ?? ""}:${owner.title ?? ""}` : "")
    + (detail.screen ? Object.values(detail.screen.rect).map(Math.round).join() : "");
};

export function reportFocus(page: PagesPage) {
  page.landing.report();
  const detail = objectsFocus(page) || surfaceFocus(page);
  if (placeOf(detail) === placeOf(page.focusShown)) return;
  page.focusShown = detail;
  page.bench.dispatchEvent?.(new CustomEvent("molis:surface-focus", { bubbles: true, detail }));
  if (detail) publishTools(page);
}

export function publishTools(page: PagesPage) {
  const { editor, focusShown } = page;
  if (!editor || !editor.tools || !focusShown || focusShown.granularity === "objects") return;
  const groups = editor.tools(), key = focusShown.context_id + JSON.stringify(groups);
  if (key === page.toolsKey) return;
  page.toolsKey = key;
  page.bench.dispatchEvent(new CustomEvent("molis:context-tools", { bubbles: true, detail: { context_id: focusShown.context_id, groups } }));
}

/** Hands the toolbar a small form to draw (or takes it down); true when it took it. */
export function sendPanel(page: PagesPage, detail: { node: HTMLElement | null; label?: string; onClose?: () => void; keep?: boolean }): boolean {
  const event = new CustomEvent("molis:context-panel-open", { bubbles: true, cancelable: true, detail: { context_id: page.focusShown ? page.focusShown.context_id : "", ...detail } });
  page.bench.dispatchEvent?.(event);
  return event.defaultPrevented;
}

/** The chrome around the open document: the context the Assistant reads, the focus, the star, the goal and the fixed-version button. */
export function syncEditorChrome(page: PagesPage) {
  const { sel, starEditor } = page;
  publishContext(page);
  reportFocus(page);
  const compareVersions = page.el("[data-pages-compare-versions]");
  if (compareVersions) compareVersions.hidden = (sel?.fixed_ordinal ?? 0) < 2;
  const diffDialog = page.el<HTMLDialogElement>("[data-pages-version-diff][open]");
  if (diffDialog && diffDialog.dataset.pageId !== sel?.id) diffDialog.close();
  if (!sel) return;
  // A direct link can arrive with only an id. Name the tab from the loaded document, not an unsaved title.
  const tabTitle = sel.title || uiText.text("pages.doc.untitled");
  page.host.recordSelected?.(sel.id, tabTitle.length <= UI_ITEM_TITLE_LIMIT ? tabTitle : uiText.text("pages.doc.name"));
  if (starEditor) {
    starEditor.classList.toggle("is-on", Boolean(sel.starred));
    starEditor.setAttribute("aria-label", sel.starred ? uiText.text("pages.star.remove") : uiText.text("pages.star.add"));
    starEditor.setAttribute("aria-pressed", String(Boolean(sel.starred)));
  }
  fillGoalSelect(page);
  const artifactBar = page.el("[data-pages-artifact-bar]");
  if (artifactBar) artifactBar.textContent = sel.fixed_ordinal > 0 ? uiText.text("pages.version.again") : uiText.text("pages.version.save");
}

export function markSelected(page: PagesPage, id: string) {
  page.rowsEl.querySelectorAll<HTMLElement>("[data-page-id]").forEach((row) => {
    row.classList.toggle("is-selected", row.dataset.pageId === id);
  });
  paintPicked(page);
}

/** Listeners that keep the Pages context in step: Escape clears picks, a scroll moves the picked documents' place, a tool the bar chose runs. */
export function bindContext(page: PagesPage) {
  const { bench } = page;
  bench.setAttribute("data-surface-focus", "own");
  bench.addEventListener("keydown", (event) => {
    // A menu or a dialog takes the key first.
    if (event.key !== "Escape" || !page.picked.size || document.querySelector("dialog[open]")) return;
    if ([page.moveMenu, page.createMenu, page.moreMenu].every((menu) => !menu || menu.hidden)) clearPicked(page);
  });
  // The workbench's bar stands against ours, which moves as it arrives, with the pane, and with a line said above it.
  const moved = () => { if (page.picked.size > 1) reportFocus(page); };
  page.selectionBar?.addEventListener("animationend", moved);
  if (typeof ResizeObserver === "function") {
    const sizes = new ResizeObserver(moved);
    for (const part of [page.rowsEl, page.listNote]) if (part) sizes.observe(part);
    page.lifetime?.own(() => sizes.disconnect());
  }
  const scrollListener = () => { if (page.picked.size) reportFocus(page); };
  document.addEventListener?.("scroll", scrollListener, { capture: true, ...(page.lifetime?.signal ? { signal: page.lifetime.signal } : {}) });
  bench.addEventListener("molis:context-tool-invoke", (event) => {
    const picked = (event as CustomEvent<{ context_id: string; id: string }>).detail;
    if (page.editor && picked && page.focusShown && picked.context_id === page.focusShown.context_id) page.editor.runTool(picked.id);
  });
}
