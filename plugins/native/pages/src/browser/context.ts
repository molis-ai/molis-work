import { wholeEnds } from "../whole-characters.js";
import { docText } from "./dom.js";
import { fillGoalSelect } from "./menus.js";
import { showNote } from "./notes.js";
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
      if (text) {
        // Back off if the cut separates a supplementary Unicode character.
        const prefix = (length: number) => text.slice(0, length - ((text.codePointAt(length - 1) ?? 0) > 0xffff ? 1 : 0));
        let low = 0, high = Math.min(text.length, 20000);
        context.draft_text = prefix(high);
        if (JSON.stringify(context).length >= 32000) {
          // The receiver budgets the whole JSON string, including escaping; only the excerpt may shrink.
          while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            context.draft_text = prefix(middle);
            if (JSON.stringify(context).length < 32000) low = middle; else high = middle - 1;
          }
          context.draft_text = prefix(low);
          if (!context.draft_text) delete context.draft_text;
        }
      }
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

function pickedRect(page: PagesPage) {
  const boxes = [...page.rowsEl.querySelectorAll<HTMLElement>(".pages-doc-row[data-page-id]")]
    .filter((row) => page.picked.has(row.dataset.pageId!))
    .map((row) => row.getBoundingClientRect())
    .filter((box) => box.width > 0 && box.height > 0);
  if (!boxes.length) return null;
  const edge = (side: "left" | "right" | "top" | "bottom", pick: (...values: number[]) => number) => pick(...boxes.map((box) => box[side]));
  const left = edge("left", Math.min), right = edge("right", Math.max);
  const top = edge("top", Math.min), bottom = edge("bottom", Math.max);
  return { left, right, top, bottom, width: right - left, height: bottom - top };
}

function objectsFocus(page: PagesPage): SurfaceDetail | null {
  const picked = page.records.filter((record) => page.picked.has(record.id));
  if (picked.length < 2) return null;
  const rect = pickedRect(page);
  return { context_id: "pages-objects:" + picked.map((record) => record.id + "@" + record.version).sort().join(","),
    plugin_id: page.host.pluginId, activity: "selecting", granularity: "objects", ...(rect ? { screen: { rect, placement: "below" } } : {}),
    object: { kind: "pages_document", id: picked[0]!.id, version: picked[0]!.version, title: picked[0]!.title },
    targets: picked.slice(0, 8).map((record) => {
      const text = record.title + "\n" + docText(record.body);
      return { kind: "object", role: "object", text: wholeEnds(text.slice(0, 1500)), ...(text.length > 1500 ? { truncated: true } : {}),
        ref: { kind: "pages_document", id: record.id, version: record.version, title: record.title } };
    }) };
}

export function paintPicked(page: PagesPage) {
  page.rowsEl.querySelectorAll<HTMLElement>(".pages-doc-row[data-page-id]").forEach((row) => {
    const id = row.dataset.pageId!;
    row.classList.toggle("is-picked", page.picked.has(id));
    row.setAttribute("aria-selected", String(chosen(page, id)));
  });
}

export function togglePicked(page: PagesPage, id: string) {
  // Picking, not opening: the open document joins the first pick, so one ⌘-click or Space already gives two.
  if (!page.picked.size && page.sel && page.sel.id !== id) page.picked.add(page.sel.id);
  if (page.picked.has(id)) page.picked.delete(id); else page.picked.add(id);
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
  if (compareVersions) compareVersions.hidden = (sel?.artifact_version ?? 0) < 2;
  const diffDialog = page.el<HTMLDialogElement>("[data-pages-version-diff][open]");
  if (diffDialog && diffDialog.dataset.pageId !== sel?.id) diffDialog.close();
  if (!sel) return;
  if (starEditor) {
    starEditor.classList.toggle("is-on", Boolean(sel.starred));
    starEditor.setAttribute("aria-label", sel.starred ? uiText.text("pages.star.remove") : uiText.text("pages.star.add"));
    starEditor.title = sel.starred ? uiText.text("pages.star.remove") : uiText.text("pages.star.add");
  }
  fillGoalSelect(page);
  const artifactBar = page.el("[data-pages-artifact-bar]");
  if (artifactBar) artifactBar.textContent = sel.publication_pending ? uiText.text("pages.version.continue") : sel.artifact_version > 0 ? uiText.text("pages.version.again") : uiText.text("pages.version.save");
  if (sel.publication_pending) showNote(page, "", false);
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
  bench.addEventListener("keydown", (event) => { if (event.key === "Escape" && page.picked.size) clearPicked(page); });
  document.addEventListener?.("scroll", () => { if (page.picked.size) reportFocus(page); }, true);
  bench.addEventListener("molis:context-tool-invoke", (event) => {
    const picked = (event as CustomEvent<{ context_id: string; id: string }>).detail;
    if (page.editor && picked && page.focusShown && picked.context_id === page.focusShown.context_id) page.editor.runTool(picked.id);
  });
}
