import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { WebStorageUse } from "../../../settings-view.js";
import { addStorageStyles } from "./styles.js";
import { renderStorageRows, storageTotal, type StorageView } from "./view.js";

const mounted = new WeakMap<HTMLElement, () => void>();

/** Measures when the page is opened, and again each time it is opened. Choosing the other view or opening a row asks for nothing. */
export function mount(root: HTMLElement): void {
  const reopen = mounted.get(root);
  if (reopen) return reopen();
  addStorageStyles();
  const part = (name: string) => root.querySelector<HTMLElement>(`[data-storage-${name}]`)!;
  const total = part("total"), measuring = part("measuring"), views = part("views"), error = part("error"), retry = part("retry"), rows = part("rows");
  /** What the person opened or closed, by view and row; the largest row of a view is open until they close it. */
  const open = new Map<string, boolean>();
  let use: WebStorageUse | undefined, view: StorageView = "space", reading: AbortController | undefined, left = false;

  const draw = () => {
    if (!use) return;
    const held = document.activeElement?.closest<HTMLElement>("[data-storage-row] button");
    const row = held?.closest<HTMLElement>("[data-storage-row]")!.dataset.storageRow;
    total.textContent = storageTotal(use);
    rows.innerHTML = renderStorageRows(use, view, (key, first) => open.get(view + key) ?? first);
    if (!held) return;
    // The button that asked again is gone once nothing in its row is missing: the row itself takes the focus, or the choice of views.
    const buttons = [...rows.querySelectorAll<HTMLElement>("[data-storage-row] button")].filter(button => button.closest<HTMLElement>("[data-storage-row]")!.dataset.storageRow === row);
    (buttons.find(button => button.hasAttribute("data-storage-measure") === held.hasAttribute("data-storage-measure")) ?? buttons[0] ?? views.querySelector<HTMLElement>("button"))!.focus();
  };
  const busy = (on: boolean) => {
    measuring.hidden = !on;
    rows.setAttribute("aria-busy", String(on));
    for (const button of rows.querySelectorAll("[data-storage-measure]")) button.setAttribute("aria-disabled", String(on));
  };
  const measure = async () => {
    if (reading) return;
    const run = reading = new AbortController();
    left = false;
    // The button that asked again goes while it measures; whoever pressed it is taken to what came of it.
    const asked = [error, retry].some(place => place.contains(document.activeElement));
    error.hidden = retry.hidden = true;
    busy(true);
    try {
      const answer = await molisWorkRequest<WebStorageUse>("/api/settings/storage", { signal: run.signal });
      if (reading !== run) return;
      use = answer;
      views.hidden = false;
      draw();
      if (asked) views.querySelector<HTMLElement>("button")!.focus();
    } catch (failure) {
      if (reading !== run) return;
      if (!use) rows.replaceChildren();
      molisWorkRequest.show(error, failure, globalThis.t.text("workbench.settings-storage.failed"), { retry: () => void measure() });
      error.hidden = false;
      retry.hidden = Boolean(stepOf(failure));
      if (asked) (retry.hidden ? error.querySelector<HTMLElement>("button, a") : retry)?.focus();
    }
    reading = undefined;
    busy(false);
  };
  // Another settings page, or the settings put away: nobody waits for the sizes any more, so the Host stops measuring.
  const leave = () => {
    if (!reading) return;
    reading.abort();
    reading = undefined;
    left = true;
  };

  root.addEventListener("click", event => {
    const button = (event.target as HTMLElement).closest<HTMLElement>("button");
    if (button?.dataset.storageBy) {
      view = button.dataset.storageBy as StorageView;
      for (const choice of views.querySelectorAll<HTMLElement>("[data-storage-by]")) choice.setAttribute("aria-pressed", String(choice === button));
      draw();
    } else if (button?.dataset.storageOpen) {
      const shown = button.getAttribute("aria-expanded") !== "true";
      open.set(view + button.dataset.storageOpen, shown);
      button.setAttribute("aria-expanded", String(shown));
      (button.nextElementSibling as HTMLElement).hidden = !shown;
    } else if (button?.hasAttribute("data-storage-measure")) void measure();
  });
  new IntersectionObserver(entries => {
    if (!entries.at(-1)!.isIntersecting) leave();
    else if (left) void measure();
  }).observe(root);
  mounted.set(root, () => void measure());
  void measure();
}
