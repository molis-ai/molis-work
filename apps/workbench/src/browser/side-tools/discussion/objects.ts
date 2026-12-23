import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { el, searchFailure, smallButton, type DiscussionState, type Room } from "./room.js";
import { askName, focusBox } from "./steps.js";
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
    if (!dialog || !query) return;
    if (!(await ensureReady()) || !state.room) return void (await askName(state, view.setError));
    // It is drawn in the right side, which can be folded away while the bottom is in use.
    if (dialog.parentElement !== document.body) document.body.append(dialog);
    query.value = "";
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
    searchTimer: ReturnType<typeof setTimeout> | undefined,
    looking = false, // what is typed now has no answer yet
    onward = false; // Enter was pressed before it had one
  /** Puts in what was found. Whoever was among the last ones, or asked to go on, is at the first of these. */
  const show = (...found: HTMLElement[]) => {
    const at = document.activeElement,
      go = (onward && at === objectQuery) || objectChoices.contains(at);
    looking = onward = false;
    objectChoices.replaceChildren(...found);
    if (go) (objectChoices.querySelector("button") ?? objectQuery).focus();
  };
  const runObjectSearch = async () => {
    const q = objectQuery.value.trim();
    searchAbort?.abort();
    if (!q || !state.room) return show();
    const bridge = view.anyBridge();
    if (!bridge) return show();
    const controller = (searchAbort = new AbortController());
    try {
      const res = await bridge.search(state.room.id, q, controller.signal);
      if (controller.signal.aborted) return;
      const items = res?.items || [];
      show(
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
      const retry = smallButton(globalThis.t.text("common.control.retry"), () => void runObjectSearch()),
        row = searchFailure(globalThis.t.text("workbench.discussion.object-search-failed"), retry);
      row.dataset.imObjectSearchError = "";
      retry.dataset.imObjectSearchRetry = "";
      show(row);
    }
  };
  objectQuery.addEventListener("input", () => {
    clearTimeout(searchTimer);
    // An answer to the words before these is no answer to these.
    searchAbort?.abort();
    looking = true;
    onward = false;
    searchTimer = setTimeout(() => void runObjectSearch(), 80);
  });
  // Its form closes the dialog, which is what the button beside it is for. Enter goes on to what was found.
  objectQuery.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || composing(event)) return;
    event.preventDefault();
    if (looking) onward = true;
    else objectChoices.querySelector("button")?.focus();
  });
  // However it closes, nothing found before is there the next time, or once access has ended.
  objectDialog.addEventListener("close", () => {
    clearTimeout(searchTimer);
    searchAbort?.abort();
    looking = onward = false;
    objectChoices.replaceChildren();
  });
  for (const addBtn of document.querySelectorAll<HTMLElement>("[data-im-add-object]")) {
    if (addBtn.dataset.bound) continue;
    addBtn.dataset.bound = "1";
    addBtn.addEventListener("click", () => void open());
  }
}
