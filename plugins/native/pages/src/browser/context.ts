import { UI_ITEM_TITLE_LIMIT } from "@molis-ai/molis-work-contracts/platform/ui";
import { fieldText } from "../whole-characters.js";
import { documentMarkdown } from "../markdown.js";
import { make } from "./dom.js";
import type { SurfaceDetail } from "./dom.js";
import type { PagesPage } from "./page.js";

const uiText = globalThis.t;

export function closeMore(page: PagesPage) {
  const { moreMenu, moreButton } = page;
  if (!moreMenu || !moreButton) return;
  moreMenu.hidden = true;
  moreButton.setAttribute("aria-expanded", "false");
}

export function toggleMore(page: PagesPage) {
  const { moreMenu, moreButton } = page;
  if (!moreMenu || !moreButton) return;
  const open = moreMenu.hidden;
  moreMenu.hidden = !open;
  moreButton.setAttribute("aria-expanded", String(open));
  if (open) closeCreate(page);
}

export function closeCreate(page: PagesPage) {
  const { createMenu, createMore } = page;
  if (!createMenu || !createMore) return;
  createMenu.hidden = true;
  createMore.setAttribute("aria-expanded", "false");
}

export function toggleCreate(page: PagesPage) {
  const { createMenu, createMore } = page;
  if (!createMenu || !createMore) return;
  const open = createMenu.hidden;
  createMenu.hidden = !open;
  createMore.setAttribute("aria-expanded", String(open));
  if (open) closeMore(page);
}

export function closeMove(page: PagesPage) {
  const { moveMenu } = page;
  if (!moveMenu) return;
  const trigger = moveMenu.contains(document.activeElement)
    ? page.el<HTMLButtonElement>('[data-pages-move][aria-expanded="true"], [data-pages-move-picked][aria-expanded="true"]')
    : null;
  moveMenu.hidden = true;
  page.movingIds = [];
  page.els("[data-pages-move][aria-expanded=true], [data-pages-move-picked][aria-expanded=true]").forEach((node) => {
    node.setAttribute("aria-expanded", "false");
  });
  trigger?.focus({ preventScroll: true });
}

/** The folder menu of one document or of all the picked ones, beside the button that opened it. */
export function openMove(page: PagesPage, trigger: HTMLElement, ids: readonly string[], focusMenu: boolean) {
  const { moveMenu } = page;
  if (!moveMenu) return;
  const records = page.records.filter((item) => ids.includes(item.id));
  if (!records.length || records.some(record => record.template_key)) return;
  page.movingIds = ids;
  moveMenu.replaceChildren();
  const addItem = (folderId: string, label: string) => {
    const item = make("button", "mw-menu__item");
    item.type = "button";
    item.setAttribute("role", "menuitem");
    item.dataset.pagesMoveTo = folderId;
    const on = records.every((record) => (record.folder_id || "") === folderId);
    item.classList.toggle("is-current", on);
    item.setAttribute("aria-selected", String(on));
    item.textContent = label;
    moveMenu.append(item);
  };
  addItem("", uiText.text("pages.folder.unfiled"));
  page.folders.forEach((folder) => addItem(folder.id, folder.title || uiText.text("pages.folder.untitled")));
  page.els("[data-pages-move], [data-pages-move-picked]").forEach((node) => {
    node.setAttribute("aria-expanded", node === trigger ? "true" : "false");
  });
  moveMenu.hidden = false;
  const box = trigger.getBoundingClientRect();
  const width = Math.max(180, moveMenu.offsetWidth);
  const left = Math.min(Math.max(8, box.right - width), window.innerWidth - width - 8);
  const below = box.bottom + 4;
  const height = moveMenu.offsetHeight;
  const top = below + height > window.innerHeight - 8 ? Math.max(8, box.top - height - 4) : below;
  moveMenu.style.left = left + "px";
  moveMenu.style.top = top + "px";
  if (focusMenu) (moveMenu.querySelector<HTMLButtonElement>(".is-current") ?? moveMenu.querySelector<HTMLButtonElement>("button"))?.focus({ preventScroll: true });
}

const hasGoalSurface = (page: PagesPage) => (typeof page.host.surfaceFor === "function" ? Boolean(page.host.surfaceFor("goal")) : true);

export function fillGoalSelect(page: PagesPage) {
  const { goalSelect } = page;
  if (!goalSelect) return;
  const current = page.pendingGoalId ?? page.sel?.goal_id ?? "";
  const field = page.el("[data-pages-goal-field]");
  if (field) field.hidden = !hasGoalSurface(page);
  goalSelect.replaceChildren();
  const none = document.createElement("option");
  none.value = "";
  none.textContent = uiText.text("pages.goal.none");
  goalSelect.append(none);
  page.goals.forEach((goal) => {
    const option = document.createElement("option");
    option.value = goal.id;
    option.textContent = goal.title || uiText.text("pages.goal.untitled");
    goalSelect.append(option);
  });
  if (current && !page.goals.some(goal => goal.id === current)) {
    const unknown = document.createElement("option");
    unknown.value = current;
    unknown.textContent = uiText.text("pages.goal.unavailable");
    unknown.disabled = true;
    goalSelect.append(unknown);
  }
  goalSelect.value = current;
}

interface GoalsAnswer { readonly goals: readonly { readonly goal?: { readonly goal_id?: string; readonly title?: string }; readonly goal_id?: string; readonly title?: string }[] }

/** A retry reads only this project's choices. The selection belongs to whichever document is open when they arrive. */
export function bindGoals(page: PagesPage) {
  const retry = page.el<HTMLButtonElement>("[data-pages-goals-retry]");
  const project = page.host.projectId();
  const current = () => !page.lifetime?.signal?.aborted && page.host.projectId() === project;
  let loading = false;
  async function read() {
    if (loading || !current() || !hasGoalSurface(page)) return;
    loading = true;
    retry?.setAttribute("aria-disabled", "true");
    let goals: PagesPage["goals"] | undefined;
    try {
      const payload = await page.host.invokeAction<GoalsAnswer>({ capability_id: "goals.collection.read" }, {}, { readOnly: true });
      goals = payload.goals.map((item) => ({
        id: item.goal?.goal_id || item.goal_id || "",
        title: item.goal?.title || item.title || "",
      })).filter((item) => item.id);
    } catch {
      // A failed read leaves the last choices intact. An empty list replaces them.
    } finally {
      loading = false;
      retry?.setAttribute("aria-disabled", "false");
    }
    if (!current()) return;
    if (goals) page.goals = goals;
    fillGoalSelect(page);
    if (retry) {
      if (goals && document.activeElement === retry) page.goalSelect?.focus();
      retry.hidden = Boolean(goals);
    }
    reportFocus(page);
  }
  retry?.addEventListener("click", read);
  void read();
}

/** What the Assistant sees when the person turns to it: the open document, its version, and edits not yet saved. */
export function publishContext(page: PagesPage) {
  const { sel, bench, titleInput, editor, Editor } = page;
  const unsaved = Boolean(sel && (page.saveTimer || page.dirty));
  const context: Record<string, unknown> = { plugin_id: page.host.pluginId, surface_title: page.readText("pages.directory.name") };
  if (sel) {
    context.object = { kind: "pages_document", id: sel.id, version: sel.version, title: fieldText(titleInput.value, sel.title) };
    if (unsaved) {
      context.unsaved = true;
      const text = documentMarkdown(editor ? Editor.getDoc(editor) : sel.body, { draft: true });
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
  const goal = page.goals.find((item) => item.id === (page.pendingGoalId ?? sel.goal_id));
  const rect = editor && editor.screen();
  return { context_id: "pages:" + sel.id + ":" + focusNow.local_id, plugin_id: page.host.pluginId,
    ...(rect ? { screen: { rect } } : {}),
    activity: focusNow.activity, granularity: focusNow.granularity,
    object: { kind: "pages_document", id: sel.id, version: sel.version, title: fieldText(titleInput.value, sel.title) },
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
    targets: picked.map((record) => ({ kind: "object", role: "object", text: record.title + "\n" + documentMarkdown(record.body),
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
  if (move) move.hidden = !page.folders.length || picked.some(record => record.template_key);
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

export function togglePicked(page: PagesPage, id: string, row?: HTMLElement) {
  // Picking, not opening: the open document joins the first pick, so one ⌘-click or Space already gives two.
  if (!page.picked.size && page.sel && page.sel.id !== id) page.picked.add(page.sel.id);
  if (page.picked.has(id)) page.picked.delete(id); else page.picked.add(id);
  page.pickAnchor = id;
  page.pickFolder = row?.closest<HTMLElement>("[data-folder-id]")?.dataset.folderId;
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
  const template = Boolean(sel?.template_key), badge = page.el("[data-pages-is-template]"), keep = page.el("[data-pages-save-template]");
  if (badge) badge.hidden = !template;
  if (keep) keep.hidden = template;
  for (const dialog of page.bench.querySelectorAll<HTMLDialogElement>("dialog[data-page-id][open]")) if (dialog.dataset.pageId !== sel?.id) dialog.close();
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
