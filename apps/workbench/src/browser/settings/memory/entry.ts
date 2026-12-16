import { createMemoryApi, sessionTarget } from "./api.js";
import { bindControls, showInvalidTarget } from "./interactions.js";
import { watchPage } from "./lifecycle.js";
import { memoryParts, showFailure, type MemoryPage } from "./page.js";
import { bindPreferences } from "./preferences.js";
import { load } from "./reading.js";
import { paint, paintPairs } from "./render.js";
import { paintRetries } from "./retries.js";
import { createState } from "./state.js";

export function mount(root: HTMLElement, search: string) {
  const project = root.dataset.project || "";
  const scope = root.dataset.memoryScope === "project" ? "project" : "personal";
  const session = sessionTarget(search, project);
  if (session === null) return showInvalidTarget(root);

  const part = memoryParts(root);
  const page: MemoryPage = {
    root,
    part,
    state: createState(scope, project, session),
    api: createMemoryApi(globalThis.molisWorkRequest, project, session),
    fail: (failure) => showFailure(part("error"), failure),
    paint: () => paint(page),
    paintPairs: (pairs) => paintPairs(page, pairs),
    paintRetries: () => paintRetries(page),
  };
  bindControls(page);
  bindPreferences(page);
  watchPage(page);
  void load(page).catch(page.fail);
}
