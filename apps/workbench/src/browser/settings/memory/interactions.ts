import { localDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import { dispatch, mutation, run } from "./commands.js";
import { itemEditor } from "./editors.js";
import { paintItems } from "./items.js";
import { readText } from "./labels.js";
import { paintSelection } from "./navigation.js";
import { el, memoryParts, type MemoryPage } from "./page.js";
import { invalidateRead, load, readPage, readPairs } from "./reading.js";

export function showInvalidTarget(root: HTMLElement) {
  const part = memoryParts(root),
    error = part("error");
  error.textContent = readText(
    "workbench.settings-memory.session-selection-incomplete-invalid-open-memory-original-session",
  );
  error.hidden = false;
  part("list").textContent = error.textContent;
  root
    .querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>("button, input, select")
    .forEach((node) => {
      node.disabled = true;
    });
}

function bindSession(page: MemoryPage) {
  const { part, root, state } = page;
  part("title").textContent = readText("workbench.settings-memory.session-memory");
  part("intro").textContent = readText("workbench.settings-memory.session-intro");
  part("clear-title").textContent = readText("workbench.settings-memory.clear-all-memories-candidates-session");
  part("clear").textContent = readText("workbench.settings-memory.clear-3");
  root
    .querySelectorAll<HTMLElement>(
      ".memory-prefs, [data-memory-pairs-section], [data-memory-changes-section], .memory-rules-note",
    )
    .forEach((node) => {
      node.hidden = true;
    });
  for (const name of ["upkeep-run", "export", "import"] as const)
    part(name).closest<HTMLElement>(".mw-setting-row")!.hidden = true;
  if (state.project) {
    const label = el("label", "memory-toolbar", readText("workbench.settings-memory.memory-scope")),
      choices = el("select", "mw-select");
    choices.dataset.memoryScopeChoice = "";
    choices.setAttribute("aria-label", readText("workbench.settings-memory.memory-scope"));
    for (const [value, title] of [
      ["personal", readText("workbench.settings-memory.personal")],
      ["project", readText("workbench.settings-memory.project")],
    ]) {
      const option = el("option", "", title);
      option.value = value;
      choices.append(option);
    }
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
}

function bindBatch(page: MemoryPage) {
  const { part, root, state } = page;
  const { selected, batchPositions } = state;
  part("selection-reset").addEventListener("click", () => {
    selected.clear();
    paintItems(page);
  });
  root.querySelectorAll<HTMLButtonElement>("[data-memory-batch-action]").forEach((node) =>
    node.addEventListener("click", async () => {
      const action = node.dataset.memoryBatchAction as "disable" | "remove",
        removing = action === "remove",
        selectedScope = state.scope;
      const items = [...selected].map(([memory_id, expected_version]) => ({ memory_id, expected_version }));
      const title = readText(
        removing ? "workbench.settings-memory.forget-selected-2" : "workbench.settings-memory.disable-selected-2",
      );
      await run(page, () => {
        const id = crypto.randomUUID();
        batchPositions.clear();
        items.forEach((item, index) => batchPositions.set(item.memory_id, index + 1));
        selected.clear();
        paintSelection(page);
        return dispatch(page, {
          id,
          path: "/batch",
          body: JSON.stringify({ scope: selectedScope, action, items, operation_id: id }),
          title,
          removal: removing,
        });
      });
    }),
  );
}

function bindTransfer(page: MemoryPage) {
  const { part, api, state } = page;
  part("export").addEventListener("click", () =>
    run(
      page,
      async () => {
        const { scope } = state;
        const body = await api.exportPackage(scope);
        const blob = new Blob([JSON.stringify(body.package, null, 2)], { type: "application/json" });
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        // The person's own calendar day, not the UTC one (CQ §8 R6).
        link.download = "molis-memory-" + scope + "-" + localDate() + ".json";
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      },
      "workbench.settings-memory.exported",
    ),
  );
  const importPackage = mutation(page);
  const upload = part("import");
  upload.addEventListener("change", () => {
    const file = upload.files?.[0];
    upload.value = "";
    if (!file) return;
    run(page, async () => {
      let pack: unknown;
      try {
        pack = JSON.parse(await file.text());
      } catch {
        throw new Error(readText("workbench.settings-memory.file-not-memory-package"));
      }
      await importPackage("/import", { scope: state.scope, package: pack });
    });
  });
}

export function bindControls(page: MemoryPage) {
  const { root, part, api, state, fail } = page;
  if (state.session) bindSession(page);
  bindBatch(page);
  bindTransfer(page);
  root.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-memory-filter]").forEach((control) => {
    control.addEventListener(control.tagName === "INPUT" ? "input" : "change", () => {
      state.filters[control.dataset.memoryFilter as keyof typeof state.filters] = control.value;
      state.selected.clear();
      void readPage(page);
    });
  });
  part("pairs-read").addEventListener("click", () => {
    void readPairs(page).catch(fail);
  });
  part("next").addEventListener("click", () => {
    if (!state.reading && state.data?.cursor)
      void readPage(page, state.data.cursor, [...state.previous, state.currentCursor]);
  });
  part("previous").addEventListener("click", () => {
    if (!state.reading && state.previous.length)
      void readPage(page, state.previous.at(-1), state.previous.slice(0, -1));
  });
  part("reload").addEventListener("click", () => {
    void (state.session ? load(page) : readPage(page));
  });
  part("add").addEventListener("click", () => {
    const slot = part("new"),
      editor = itemEditor(page, null);
    slot.replaceChildren(editor);
    slot.hidden = false;
    editor.querySelector("textarea")!.focus();
  });
  part("upkeep-run").addEventListener("click", () =>
    run(page, api.upkeep, "workbench.settings-memory.tidied-see-recent-changes"),
  );
  part("clear").addEventListener("click", async () => {
    const { scope: selectedScope, session } = state;
    const title = readText(
      session
        ? "workbench.settings-memory.clear-session-memory"
        : selectedScope === "project"
          ? "workbench.settings-memory.clear-project-s-memories"
          : "workbench.settings-memory.clear-personal-memories",
    );
    const body = readText(
      session
        ? "workbench.settings-memory.clear-session-confirm-body"
        : "workbench.settings-memory.clear-confirm-body",
    );
    if (
      !(await globalThis.molisWorkPageConfirm({
        title,
        body,
        confirmLabel: readText("workbench.settings-memory.clear-confirm-label"),
        tone: "danger",
      }))
    )
      return;
    await run(page, () => {
      const id = crypto.randomUUID();
      const input = session ? { operation_id: id } : { scope: selectedScope, operation_id: id };
      return dispatch(page, { id, path: "/clear", body: JSON.stringify(input), title, removal: true });
    });
  });
}
