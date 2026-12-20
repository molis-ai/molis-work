import type {
  ProjectGuidanceEntryRecord as Entry,
  ProjectGuidanceView,
  DecideProjectGuidanceProposalResult as Result,
  UpdateProjectGuidanceResult,
} from "@molis-ai/molis-work-contracts/modules/project-guidance";
import type { SettingsContainer } from "../elements.js";

export function mount(scope: SettingsContainer, options: { search?: string } = {}) {
  const editor = scope.querySelector<HTMLElement>("[data-guidance-editor]")!;
  const form = scope.querySelector<HTMLFormElement>("[data-guidance-form]")!;
  const dataNode = scope.querySelector("[data-project-guidance-json], #project-guidance-data");
  if (!editor || !form || !dataNode || editor.dataset.bound === "1") return;
  editor.dataset.bound = "1";
  const container = scope instanceof HTMLElement ? scope : null;
  const routePrefix =
    container?.closest<HTMLElement>("[data-route-prefix]")?.dataset.routePrefix ||
    container?.dataset.routePrefix ||
    document.body.dataset.routePrefix ||
    "";
  const state: ProjectGuidanceView = JSON.parse(dataNode.textContent || "{}");
  const entries = [...(state.entries || []), ...(state.inactive_entries || [])];
  const title = editor.querySelector<HTMLElement>("[data-guidance-editor-title]")!;
  const description = editor.querySelector<HTMLElement>("[data-guidance-editor-description]")!;
  const errorBox = form.querySelector<HTMLElement>("[data-guidance-editor-error]")!;
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const modeInput = form.elements.namedItem("action") as HTMLInputElement;
  const idInput = form.elements.namedItem("guidance_id") as HTMLInputElement;
  const kindInput = form.elements.namedItem("kind") as HTMLInputElement;
  const contentInput = form.elements.namedItem("content") as HTMLInputElement;
  const reasonInput = form.elements.namedItem("reason") as HTMLInputElement;
  let returnFocus: HTMLElement | null = null;
  let saving = false;
  let focusTimer: ReturnType<typeof setTimeout> | undefined;
  const labels = {
    add: {
      title: globalThis.t.text("workbench.settings.add-project-guidance"),
      description: globalThis.t.text("workbench.settings.after-saving-immediately-becomes-long-term-context-shared"),
      submit: globalThis.t.text("workbench.settings.save-guidance"),
    },
    edit: {
      title: globalThis.t.text("workbench.settings.edit-project-guidance"),
      description: globalThis.t.text("workbench.settings.previous-revision-remains-history-below"),
      submit: globalThis.t.text("workbench.settings.save-new-revision"),
    },
  };
  const receiptKey = "molis-work-guidance-receipt:" + routePrefix;
  const guidancePath = (id?: string) =>
    routePrefix + "/api/project-guidance" + (id ? "/" + encodeURIComponent(id) : "");
  // What puts an entry back as it was before this write: the page's undo (D-16), sent through the same route as the person.
  const undoFor = (applied: string | null, entry: Entry | null, before?: Entry | null) => {
    if (!entry) return null;
    if (applied === "add" || applied === "restore")
      return { path: guidancePath(entry.guidance_id), body: { action: "deactivate" } };
    if (applied === "deactivate") return { path: guidancePath(entry.guidance_id), body: { action: "restore" } };
    if (applied === "edit" && before)
      return {
        path: guidancePath(entry.guidance_id),
        body: { action: "edit", kind: before.kind, content: before.content },
      };
    return null;
  };
  // After a write this page is read again in place; the new page's binding shows the receipt, and its undo, once.
  const remember = async (text: string, undo: ReturnType<typeof undoFor>) => {
    try {
      sessionStorage.setItem(receiptKey, JSON.stringify({ text, undo }));
    } catch {
      /* The write stands without its receipt. */
    }
    saving = false;
    await globalThis.molisWorkRereadSettings?.(form);
  };
  const openEditor = (mode: keyof typeof labels, guidanceId = "", trigger: HTMLElement | null = null) => {
    if (saving) return;
    clearTimeout(focusTimer);
    const entry = entries.find((item) => item.guidance_id === guidanceId);
    const copy = labels[mode] || labels.add;
    returnFocus =
      trigger?.nodeType === 1
        ? trigger
        : document.activeElement?.nodeType === 1
          ? (document.activeElement as HTMLElement)
          : null;
    form.reset();
    modeInput.value = mode;
    idInput.value = guidanceId;
    title.textContent = copy.title;
    description.textContent = copy.description;
    submit.textContent = copy.submit;
    errorBox.hidden = true;
    if (entry) {
      kindInput.value = entry.kind;
      contentInput.value = entry.content;
    } else {
      kindInput.value = trigger?.dataset.guidanceKind || "context";
      contentInput.value = "";
    }
    reasonInput.value = "";
    editor.hidden = false;
    editor.closest(".guidance-document")?.setAttribute("data-editing", "");
    const reduceMotion = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    editor.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
    focusTimer = setTimeout(
      () => {
        if (!editor.hidden) contentInput.focus();
      },
      reduceMotion ? 0 : 220,
    );
  };
  const closeEditor = () => {
    if (saving) return;
    clearTimeout(focusTimer);
    const focusTarget = returnFocus;
    editor.hidden = true;
    editor.closest(".guidance-document")?.removeAttribute("data-editing");
    form.reset();
    errorBox.hidden = true;
    returnFocus = null;
    focusTarget?.focus();
  };
  const bindEditorTrigger = (button: HTMLElement, mode: keyof typeof labels, guidanceId = "") => {
    const open = () => openEditor(mode, guidanceId, button);
    button.addEventListener("click", open);
    button.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      open();
    });
  };
  scope.querySelectorAll<HTMLElement>("[data-guidance-new]").forEach((button) => {
    bindEditorTrigger(button, "add");
  });
  scope.querySelectorAll<HTMLElement>("[data-guidance-edit]").forEach((button) => {
    bindEditorTrigger(button, "edit", button.dataset.guidanceEdit);
  });
  // Switching an entry off or back on is one click, with an undo; nothing to fill in (D-16).
  const act = async (
    button: HTMLButtonElement,
    path: string,
    body: object,
    done: (result: Result) => Promise<void>,
  ) => {
    if (saving || button.disabled) return;
    saving = true;
    button.disabled = true;
    const problem = scope.querySelector<HTMLElement>("[data-guidance-proposal-error]")! || receipt;
    try {
      await done(
        await molisWorkRequest<Result>(path, {
          method: "POST",
          body,
          fallback: globalThis.t.text("workbench.settings.could-not-save-project-guidance-check-input-try"),
        }),
      );
      if (button.isConnected && !saving) button.disabled = false;
    } catch (error) {
      saving = false;
      button.disabled = false;
      if (problem) {
        problem.hidden = false;
        problem.setAttribute("role", "alert");
        molisWorkRequest.show(problem.querySelector<HTMLElement>("[data-guidance-receipt-text]")! || problem, error);
      }
    }
  };
  scope.querySelectorAll<HTMLButtonElement>("[data-guidance-action]").forEach((button) => {
    const mode = button.dataset.guidanceAction!,
      guidanceId = button.dataset.guidanceId;
    button.addEventListener("click", () =>
      act(button, guidancePath(guidanceId), { action: mode }, (result) =>
        remember(copyReceipt(mode), undoFor(mode, result.entry, null)),
      ),
    );
  });
  // A proposal from the Assistant, an Agent or a workflow is written only when the person accepts it (user 2026-12-06).
  scope.querySelectorAll<HTMLButtonElement>("[data-guidance-proposal-decide]").forEach((button) => {
    const decision = button.dataset.guidanceProposalDecide,
      proposalId = button.dataset.proposalId!;
    const proposal = (state.proposals || []).find((item) => item.proposal_id === proposalId);
    const before = proposal?.guidance_id ? entries.find((item) => item.guidance_id === proposal.guidance_id) : null;
    button.addEventListener("click", () =>
      act(
        button,
        routePrefix + "/api/project-guidance/proposals/" + encodeURIComponent(proposalId),
        { decision },
        (result) =>
          remember(
            decision === "accept"
              ? copyReceipt(result.applied)
              : globalThis.t.text("workbench.project-guidance.proposal-dismissed"),
            decision === "accept" ? undoFor(result.applied, result.entry, before) : null,
          ),
      ),
    );
  });
  editor.querySelectorAll<HTMLElement>("[data-guidance-editor-close]").forEach((button) => {
    button.addEventListener("click", closeEditor);
  });
  editor.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    closeEditor();
  });
  form.addEventListener("input", () => {
    errorBox.hidden = true;
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saving) return;
    const mode = modeInput.value;
    const guidanceId = idInput.value;
    const content = String(contentInput.value || "").trim();
    const reason = String(reasonInput.value || "").trim();
    if (!content) {
      errorBox.textContent = globalThis.t.text("workbench.settings.enter-project-guidance-text");
      errorBox.hidden = false;
      contentInput.focus();
      return;
    }
    const submitLabel = submit.textContent;
    saving = true;
    errorBox.hidden = true;
    form.setAttribute("aria-busy", "true");
    const enabledControls = [
      ...editor.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
        "button, input, select, textarea",
      ),
    ].filter((control) => !control.disabled);
    enabledControls.forEach((control) => {
      control.disabled = true;
    });
    submit.disabled = true;
    submit.textContent = globalThis.t.text("workbench.settings.saving");
    try {
      const isAdd = mode === "add";
      const before = entries.find((item) => item.guidance_id === guidanceId) || null;
      const result = await molisWorkRequest<UpdateProjectGuidanceResult>(guidancePath(isAdd ? "" : guidanceId), {
        method: "POST",
        body: { action: isAdd ? undefined : mode, kind: kindInput.value, content, reason },
        fallback: globalThis.t.text("workbench.settings.could-not-save-project-guidance-check-input-try"),
      });
      await remember(copyReceipt(mode), undoFor(mode, result.entry, before));
    } catch (error) {
      molisWorkRequest.show(errorBox, error);
      errorBox.hidden = false;
      saving = false;
      form.removeAttribute("aria-busy");
      enabledControls.forEach((control) => {
        control.disabled = false;
      });
      submit.textContent = submitLabel;
      submit.focus();
    }
  });
  const receipt = scope.querySelector<HTMLElement>("[data-guidance-receipt]")!;
  try {
    const saved = JSON.parse(sessionStorage.getItem(receiptKey) || "null");
    sessionStorage.removeItem(receiptKey);
    const undoButton = receipt?.querySelector<HTMLButtonElement>("[data-guidance-undo]")!;
    if (receipt && saved?.text) {
      receipt.querySelector<HTMLElement>("[data-guidance-receipt-text]")!.textContent = saved.text;
      receipt.hidden = false;
      queueMicrotask(() => {
        if (receipt.isConnected && !receipt.hidden) receipt.scrollIntoView({ block: "nearest", behavior: "instant" });
      });
      if (undoButton && saved.undo) {
        undoButton.hidden = false;
        undoButton.addEventListener("click", () =>
          act(undoButton, saved.undo.path, saved.undo.body, () =>
            remember(globalThis.t.text("workbench.project-guidance.undone"), null),
          ),
        );
      }
    }
  } catch {
    /* Ignore unavailable sessionStorage when reading settings receipt. */
  }
  // D0225: only an opaque, actor/project/purpose-bound one-time reference crosses the URL.
  const reference = new URLSearchParams(options.search || location.search).get("draft_ref");
  if (reference) {
    if (new URLSearchParams(location.search).has("draft_ref")) history.replaceState(null, "", location.pathname);
    else if (container?.dataset.settingsSearch) delete container.dataset.settingsSearch;
    void molisWorkRequest<{ text: string }>(routePrefix + "/api/contextual/draft-reference/take", {
      body: { purpose: "project-guidance", reference },
    })
      .then(async (draft) => {
        const [id, version] = JSON.parse(draft.text);
        type MemoryPageRow = { memory_id: string; scope: string; version: number; text: string };
        type MemoryPagePayload = { items: MemoryPageRow[]; exhausted?: boolean; cursor?: string };
        let memory: MemoryPageRow | undefined;
        let cursor: string | undefined;
        const seen = new Set<string>();
        while (editor.isConnected) {
          const input = { scope: "project", ...(cursor ? { cursor } : {}) };
          const data = await molisWorkRequest<MemoryPagePayload>(
            routePrefix + "/api/memory/page?input=" + encodeURIComponent(JSON.stringify(input)),
          );
          if (!editor.isConnected) return;
          memory = data.items.find(
            (item) => item.memory_id === id && item.scope === "project" && item.version === version,
          );
          if (memory || data.exhausted || !data.cursor || seen.has(data.cursor)) break;
          seen.add(data.cursor);
          cursor = data.cursor;
        }
        if (!editor.isConnected) return;
        if (!memory)
          throw new Error(globalThis.t.text("workbench.settings.this-memory-has-changed-or-is-unavailable-return"));
        openEditor("add");
        kindInput.value = "convention";
        contentInput.value = memory.text.trim();
        reasonInput.value = globalThis.t.text("workbench.settings.promoted-project-memory");
      })
      .catch((failure) => {
        if (receipt?.isConnected) {
          receipt.hidden = false;
          receipt.setAttribute("role", "alert");
          molisWorkRequest.show(receipt.querySelector<HTMLElement>("[data-guidance-receipt-text]")!, failure);
        }
      });
  }
  function copyReceipt(mode: string | null) {
    if (mode === "edit") return globalThis.t.text("workbench.settings.new-project-guidance-revision-active");
    if (mode === "deactivate")
      return globalThis.t.text("workbench.settings.project-guidance-was-deactivated-will-no-longer-be");
    if (mode === "restore")
      return globalThis.t.text("workbench.settings.project-guidance-was-restored-back-runtime-prompt");
    return globalThis.t.text("workbench.settings.project-guidance-was-added-will-be-used-all");
  }
}
