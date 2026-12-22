import { localDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import { dispatch, invalidateRead, itemEditor, load, mutation, readPage, readPairs, run } from "./editors.js";
import {
  button,
  createMemoryApi,
  createState,
  el,
  memoryParts,
  readText,
  restoreCommands,
  sessionTarget,
  showFailure,
  type MemoryPage,
} from "./model.js";
import { bindPreferences, paint, paintItems, paintPairs } from "./render.js";

function showInvalidTarget(root: HTMLElement) {
  const part = memoryParts(root);
  const error = part("error");
  error.textContent = readText("workbench.settings-memory.session-selection-incomplete-invalid-open-memory-original-session");
  error.hidden = false;
  part("list").textContent = error.textContent;
  root.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>("button, input, select").forEach((node) => { node.disabled = true; });
}

function paintRetries(page: MemoryPage) {
  const { part, state, api, root, fail } = page;
  const { pendingCommands, operationsCursor } = state;
  part("retries").hidden = !pendingCommands.size && !operationsCursor;
  part("retries").querySelector("h2")!.textContent = readText(
    pendingCommands.size ? "workbench.settings-memory.operations-waiting-retry" : "workbench.settings-memory.check-original-operations",
  );
  const list = part("retry-list");
  const existing = new Map([...list.querySelectorAll<HTMLElement>("[data-memory-command]")].map((row) => [row.dataset.memoryCommand, row]));
  for (const command of pendingCommands.values()) {
    const retained = existing.get(command.id);
    if (retained) {
      retained.querySelector("strong")!.textContent = command.title;
      retained.querySelector("button")!.setAttribute("aria-label", readText("workbench.settings-memory.retry-operation-named", { title: command.title }));
      existing.delete(command.id);
      continue;
    }
    const row = el("li", "memory-row");
    const retry = button(readText("workbench.settings-memory.retry-operation"), "mw-btn--secondary", readText("workbench.settings-memory.retry-operation-named", { title: command.title }));
    retry.dataset.memoryRetry = "";
    retry.addEventListener("click", () =>
      run(page, () => dispatch(page, command), command.path === "/import" || command.path === "/clear" ? undefined : "workbench.settings-memory.operation-completed"),
    );
    row.dataset.memoryCommand = command.id;
    row.append(el("strong", "memory-row-copy", command.title), retry);
    list.append(row);
  }
  for (const row of existing.values()) row.remove();
  list.querySelector("[data-memory-more-operations]")?.remove();
  if (!operationsCursor) return;
  const more = button(readText("workbench.settings-memory.find-more-original-operations"), "mw-btn--secondary");
  more.dataset.memoryMoreOperations = "";
  more.addEventListener("click", async () => {
    more.disabled = true;
    try {
      const result = await api.operations(state.scope, operationsCursor);
      if (root.isConnected) restoreCommands(page, result, false);
    } catch (failure) {
      if (root.isConnected) fail(failure);
    } finally {
      more.disabled = false;
    }
  });
  list.append(more);
}

function bindSession(page: MemoryPage) {
  const { part, root, state } = page;
  part("title").textContent = readText("workbench.settings-memory.session-memory");
  part("intro").textContent = readText("workbench.settings-memory.session-intro");
  part("clear-title").textContent = readText("workbench.settings-memory.clear-all-memories-candidates-session");
  part("clear").textContent = readText("workbench.settings-memory.clear-3");
  root.querySelectorAll<HTMLElement>(".memory-prefs, [data-memory-pairs-section], [data-memory-changes-section], .memory-rules-note").forEach((node) => { node.hidden = true; });
  for (const name of ["upkeep-run", "export", "import"] as const) part(name).closest<HTMLElement>(".mw-setting-row")!.hidden = true;
  if (!state.project) return;
  const label = el("label", "memory-toolbar", readText("workbench.settings-memory.memory-scope"));
  const choices = el("select", "mw-select");
  choices.dataset.memoryScopeChoice = "";
  choices.setAttribute("aria-label", readText("workbench.settings-memory.memory-scope"));
  for (const [value, title] of [["personal", readText("workbench.settings-memory.personal")], ["project", readText("workbench.settings-memory.project")]])
    choices.append(el("option", "", title, { value }));
  choices.value = state.scope;
  choices.addEventListener("change", () => {
    state.scope = choices.value === "project" ? "project" : "personal";
    state.selected.clear();
    invalidateRead(page);
    void load(page);
  });
  label.append(choices);
  root.querySelector(".memory-heading")!.append(label);
}

function bindBatchAndTransfer(page: MemoryPage) {
  const { part, root, api, state } = page;
  const { selected, batchPositions } = state;
  part("selection-reset").addEventListener("click", () => { selected.clear(); paintItems(page); });
  root.querySelectorAll<HTMLButtonElement>("[data-memory-batch-action]").forEach((node) =>
    node.addEventListener("click", async () => {
      const action = node.dataset.memoryBatchAction as "disable" | "remove";
      const removing = action === "remove";
      const selectedScope = state.scope;
      const items = [...selected].map(([memory_id, expected_version]) => ({ memory_id, expected_version }));
      const title = readText(removing ? "workbench.settings-memory.forget-selected-2" : "workbench.settings-memory.disable-selected-2");
      await run(page, () => {
        const id = crypto.randomUUID();
        batchPositions.clear();
        items.forEach((item, index) => batchPositions.set(item.memory_id, index + 1));
        selected.clear();
        page.paint();
        return dispatch(page, { id, path: "/batch", body: JSON.stringify({ scope: selectedScope, action, items, operation_id: id }), title, removal: removing });
      });
    }),
  );
  part("export").addEventListener("click", () =>
    run(page, async () => {
      const { scope } = state;
      const body = await api.exportPackage(scope);
      const link = el("a", "", null, {
        href: URL.createObjectURL(new Blob([JSON.stringify(body.package, null, 2)], { type: "application/json" })),
        download: "molis-memory-" + scope + "-" + localDate() + ".json",
      });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }, "workbench.settings-memory.exported"),
  );
  const importPackage = mutation(page);
  const upload = part("import");
  upload.addEventListener("change", () => {
    const file = upload.files?.[0];
    upload.value = "";
    if (!file) return;
    run(page, async () => {
      let pack: unknown;
      try { pack = JSON.parse(await file.text()); } catch { throw new Error(readText("workbench.settings-memory.file-not-memory-package")); }
      await importPackage("/import", { scope: state.scope, package: pack });
    });
  });
}

export function bindControls(page: MemoryPage) {
  const { root, part, api, state, fail } = page;
  if (state.session) bindSession(page);
  bindBatchAndTransfer(page);
  root.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-memory-filter]").forEach((control) => {
    control.addEventListener(control.tagName === "INPUT" ? "input" : "change", () => {
      state.filters[control.dataset.memoryFilter as keyof typeof state.filters] = control.value;
      state.selected.clear();
      void readPage(page);
    });
  });
  part("pairs-read").addEventListener("click", () => { void readPairs(page).catch(fail); });
  part("next").addEventListener("click", () => { if (!state.reading && state.data?.cursor) void readPage(page, state.data.cursor, [...state.previous, state.currentCursor]); });
  part("previous").addEventListener("click", () => { if (!state.reading && state.previous.length) void readPage(page, state.previous.at(-1), state.previous.slice(0, -1)); });
  part("reload").addEventListener("click", () => { void (state.session ? load(page) : readPage(page)); });
  part("add").addEventListener("click", () => {
    const slot = part("new");
    const editor = itemEditor(page, null);
    slot.replaceChildren(editor);
    slot.hidden = false;
    editor.querySelector("textarea")!.focus();
  });
  part("upkeep-run").addEventListener("click", () => run(page, api.upkeep, "workbench.settings-memory.tidied-see-recent-changes"));
  part("clear").addEventListener("click", async () => {
    const { scope: selectedScope, session } = state;
    const title = readText(
      session ? "workbench.settings-memory.clear-session-memory" : selectedScope === "project" ? "workbench.settings-memory.clear-project-s-memories" : "workbench.settings-memory.clear-personal-memories",
    );
    const body = readText(session ? "workbench.settings-memory.clear-session-confirm-body" : "workbench.settings-memory.clear-confirm-body");
    if (!(await globalThis.molisWorkPageConfirm({ title, body, confirmLabel: readText("workbench.settings-memory.clear-confirm-label"), tone: "danger" }))) return;
    await run(page, () => {
      const id = crypto.randomUUID();
      return dispatch(page, { id, path: "/clear", body: JSON.stringify(session ? { operation_id: id } : { scope: selectedScope, operation_id: id }), title, removal: true });
    });
  });
}

function watchPage(page: MemoryPage) {
  const { root, state, fail } = page;
  let staleElsewhere = false;
  const listening = new AbortController();
  const { signal } = listening;
  const reloadIfIdle = () => {
    if (!root.isConnected) return listening.abort();
    if (state.busy || state.reading || root.querySelector("dialog[open], textarea, .memory-editor-slot:not([hidden]):not(:empty)")) {
      staleElsewhere = true;
      return;
    }
    staleElsewhere = false;
    load(page).catch(fail);
  };
  document.addEventListener("molis-work:memory-changed", reloadIfIdle, { signal });
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") hiddenAt = Date.now();
    else if (staleElsewhere || (hiddenAt && Date.now() - hiddenAt >= 30_000)) reloadIfIdle();
  }, { signal });
  root.addEventListener("focusin", () => { if (staleElsewhere) reloadIfIdle(); }, { signal });
  document.addEventListener("click", (event) => {
    root.querySelectorAll<HTMLDetailsElement>(".memory-more[open]").forEach((menu) => {
      if (event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    });
  }, { signal });
  window.addEventListener("pagehide", () => invalidateRead(page), { signal });
  window.addEventListener("pageshow", (event) => { if (event.persisted && root.isConnected) void load(page).catch(fail); }, { signal });
  const memoryObserver = new MutationObserver((_, observer) => {
    if (root.isConnected) return;
    listening.abort();
    observer.disconnect();
    invalidateRead(page);
  });
  for (let ancestor = root.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
    memoryObserver.observe(ancestor, { childList: true });
    if (ancestor.matches("[data-settings-stage-body], main")) break;
  }
}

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
