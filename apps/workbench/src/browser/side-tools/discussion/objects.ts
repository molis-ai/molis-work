import { el, type DiscussionState, type Room } from "./room.js";
import { focusBox } from "./steps.js";
import type { DiscussionView } from "./view.js";

/** The one place to look for something of the project to send along, opened from the right and from the bottom's box. */
export function createObjectPicker(
  state: DiscussionState,
  saveAttached: () => void,
  view: DiscussionView,
  ensureReady: Room["ensureReady"],
) {
  const open = async () => {
    const dialog = document.querySelector<HTMLDialogElement>("[data-discussion-object-dialog]"),
      query = document.querySelector<HTMLInputElement>("[data-discussion-object-query]");
    if (!dialog || !query || !(await ensureReady()) || !state.room) return;
    // It is drawn in the right side, which can be folded away while the bottom is in use.
    if (dialog.parentElement !== document.body) document.body.append(dialog);
    query.value = "";
    document.querySelector("[data-im-object-choices]")?.replaceChildren();
    if (!dialog.open) dialog.showModal();
    query.focus();
  };
  return { open, bind: () => bindPicker(state, saveAttached, view, open) };
}
export type ObjectPicker = ReturnType<typeof createObjectPicker>;

function bindPicker(state: DiscussionState, saveAttached: () => void, view: DiscussionView, open: () => Promise<void>): void {
  const objectDialog = document.querySelector<HTMLDialogElement>("[data-discussion-object-dialog]");
  const objectQuery = document.querySelector<HTMLInputElement>("[data-discussion-object-query]");
  const objectChoices = document.querySelector<HTMLElement>("[data-im-object-choices]");
  if (!objectDialog || !objectQuery || !objectChoices || objectDialog.dataset.bound) return;
  objectDialog.dataset.bound = "1";
  let searchAbort: AbortController | null = null,
    searchTimer: ReturnType<typeof setTimeout> | undefined;
  const runObjectSearch = async () => {
    const q = objectQuery.value.trim();
    searchAbort?.abort();
    if (!q || !state.room) {
      objectChoices.replaceChildren();
      return;
    }
    const bridge = view.anyBridge();
    if (!bridge) return;
    const controller = (searchAbort = new AbortController());
    try {
      const res = await bridge.search(state.room.id, q, controller.signal);
      if (controller.signal.aborted) return;
      const items = res?.items || [];
      objectChoices.replaceChildren(
        ...(items.length
          ? items.map((item) => {
              const btn = el("button", "mw-disc-topic-item", item.label || item.id);
              btn.type = "button";
              btn.addEventListener("click", () => {
                state.checked.set(item.kind + ":" + item.id, item.label || item.id);
                if (!state.subjects.some((s) => s.kind === item.kind && s.id === item.id)) {
                  state.subjects.push({ kind: item.kind, id: item.id, label: item.label || item.id });
                  saveAttached();
                }
                if (objectDialog.open) objectDialog.close();
                view.paintAll();
                // The box is drawn again for what it now carries, and the dialog's opener with it.
                focusBox(state);
              });
              return btn;
            })
          : [el("p", "mw-disc-empty", globalThis.t.text("workbench.discussion.object-search-empty"))]),
      );
    } catch {
      if (controller.signal.aborted) return;
      const row = el("div", "mw-disc-search-error");
      row.setAttribute("role", "alert");
      row.dataset.imObjectSearchError = "";
      const retry = el("button", "mw-btn mw-btn--ghost mw-btn--sm", globalThis.t.text("common.control.retry"));
      retry.type = "button";
      retry.dataset.imObjectSearchRetry = "";
      retry.addEventListener("click", () => void runObjectSearch());
      row.append(el("span", "", globalThis.t.text("workbench.discussion.object-search-failed")), retry);
      objectChoices.replaceChildren(row);
    }
  };
  objectQuery.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void runObjectSearch(), 80);
  });
  for (const addBtn of document.querySelectorAll<HTMLElement>("[data-im-add-object]")) {
    if (addBtn.dataset.bound) continue;
    addBtn.dataset.bound = "1";
    addBtn.addEventListener("click", () => void open());
  }
}
