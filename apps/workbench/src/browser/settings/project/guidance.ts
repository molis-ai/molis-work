import { composing, isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import type {
  AddProjectGuidanceResult,
  ProjectGuidanceEntryRecord as Entry,
  ProjectGuidanceView,
  DecideProjectGuidanceProposalResult as Result,
  UpdateProjectGuidanceResult,
} from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { actionButton, element, ownPage, type SettingsContainer, type RetainedSettingsPage } from "../elements.js";

function copyGuidanceReceipt(mode: string | null) {
  if (mode === "edit") return globalThis.t.text("workbench.settings.new-project-guidance-revision-active");
  if (mode === "deactivate")
    return globalThis.t.text("workbench.settings.project-guidance-was-deactivated-will-no-longer-be");
  if (mode === "restore")
    return globalThis.t.text("workbench.settings.project-guidance-was-restored-back-runtime-prompt");
  return globalThis.t.text("workbench.settings.project-guidance-was-added-will-be-used-all");
}

/** The receipt identifies the person's exact change across intervening edits and rereads. */
function guidanceUndoFor(result: AddProjectGuidanceResult | UpdateProjectGuidanceResult | Result) {
  const revision_id = "revision" in result ? result.revision.revision_id : result.revision_id;
  return result.entry && revision_id ? { guidance_id: result.entry.guidance_id, revision_id } : null;
}

function undoNotice(code?: string) {
  if (code === "projects.guidance.undo_changed") return globalThis.t.text("workbench.project-guidance.error.undo-changed");
  if (code === "projects.guidance.undo_unavailable") return globalThis.t.text("workbench.project-guidance.error.undo-unavailable");
  return null;
}

interface GuidanceCtx {
  scope: SettingsContainer;
  editor: HTMLElement;
  form: HTMLFormElement;
  routePrefix: string;
  entries: Entry[];
  errorBox: HTMLElement;
  submit: HTMLButtonElement;
  modeInput: HTMLInputElement;
  idInput: HTMLInputElement;
  kindInput: HTMLInputElement;
  contentInput: HTMLInputElement;
  reasonInput: HTMLInputElement;
  receipt: HTMLElement | null;
  editorUsed: boolean;
  saving: boolean;
  guidancePath(id?: string): string;
  remember(text: string, undo: ReturnType<typeof guidanceUndoFor>): Promise<void>;
  openEditor(mode: "add" | "edit", guidanceId?: string, trigger?: HTMLElement | null): void;
  act<T>(button: HTMLButtonElement, path: string, body: object, done: (result: T) => Promise<void>): Promise<void>;
}

function bindGuidanceSubmit(ctx: GuidanceCtx) {
  const { editor, form, errorBox, submit, modeInput, idInput, kindInput, contentInput, reasonInput } = ctx;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (ctx.saving) return;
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
    ctx.saving = true;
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
      const result = await molisWorkRequest<AddProjectGuidanceResult | UpdateProjectGuidanceResult>(ctx.guidancePath(isAdd ? "" : guidanceId), {
        method: "POST",
        body: { action: isAdd ? undefined : mode, kind: kindInput.value, content, reason },
        fallback: globalThis.t.text("workbench.settings.could-not-save-project-guidance-check-input-try"),
      });
      await (result.changed
        ? ctx.remember(copyGuidanceReceipt(mode), guidanceUndoFor(result))
        : ctx.remember(globalThis.t.text("workbench.project-guidance.unchanged"), null));
    } catch (error) {
      molisWorkRequest.show(errorBox, error);
      errorBox.hidden = false;
      ctx.saving = false;
      form.removeAttribute("aria-busy");
      enabledControls.forEach((control) => {
        control.disabled = false;
      });
      submit.textContent = submitLabel;
      submit.focus();
    }
  });
}

function loadGuidanceDraft(ctx: GuidanceCtx, search: string, cached?: RetainedSettingsPage) {
  // D0225: only an opaque, actor/project/purpose-bound one-time reference crosses the URL.
  const reference = new URLSearchParams(search).get("draft_ref");
  if (!reference) return;
  const page = cached ?? ownPage;
  let disposed = false;
  cached?.retain({ dispose() { disposed = true; } });
  const canPrefill = () => !ctx.editorUsed && !ctx.saving && (cached ? !disposed : ctx.editor.isConnected);
  // Keep the editor in the settings cache once this one-time address has been used.
  const address = page.address();
  if (address.searchParams.get("draft_ref") === reference) {
    address.searchParams.delete("draft_ref");
    page.replace(address, { history: "replace" });
  }
  void molisWorkRequest<{ text: string }>(ctx.routePrefix + "/api/contextual/draft-reference/take", {
    body: { purpose: "project-guidance", reference },
  })
    .then(async (draft) => {
      const [id, version] = JSON.parse(draft.text), project = decodeURIComponent(ctx.routePrefix.slice("/projects/".length));
      type MemoryPageRow = { memory_id: string; spaces: string[]; version: number; text: string };
      type MemoryPagePayload = { items: MemoryPageRow[]; exhausted?: boolean; cursor?: string };
      let memory: MemoryPageRow | undefined;
      let cursor: string | undefined;
      const seen = new Set<string>();
      while (canPrefill()) {
        const input = { spaces: [project], ...(cursor ? { cursor } : {}) };
        const data = await molisWorkRequest<MemoryPagePayload>(
          ctx.routePrefix + "/api/memory/page?input=" + encodeURIComponent(JSON.stringify(input)),
        );
        if (!canPrefill()) return;
        memory = data.items.find(
          (item) => item.memory_id === id && item.spaces.includes(project) && item.version === version,
        );
        if (memory || data.exhausted || !data.cursor || seen.has(data.cursor)) break;
        seen.add(data.cursor);
        cursor = data.cursor;
      }
      if (!canPrefill()) return;
      if (!memory)
        throw new Error(globalThis.t.text("workbench.settings.this-memory-has-changed-or-is-unavailable-return"));
      ctx.openEditor("add");
      ctx.kindInput.value = "convention";
      ctx.contentInput.value = memory.text.trim();
      ctx.reasonInput.value = globalThis.t.text("workbench.settings.promoted-project-memory");
    })
    .catch((failure) => {
      if (canPrefill() && ctx.receipt) {
        ctx.receipt.hidden = false;
        ctx.receipt.setAttribute("role", "alert");
        molisWorkRequest.show(ctx.receipt.querySelector<HTMLElement>("[data-guidance-receipt-text]")!, failure);
      }
    });
}

function restoreGuidanceReceipt(ctx: GuidanceCtx, receiptKey: string, revisions: ProjectGuidanceView["revisions"]) {
  if (!ctx.receipt) return;
  try {
    const saved = JSON.parse(sessionStorage.getItem(receiptKey) || "null");
    sessionStorage.removeItem(receiptKey);
    const undoButton = ctx.receipt.querySelector<HTMLButtonElement>("[data-guidance-undo]")!;
    if (saved?.text) {
      const text = ctx.receipt.querySelector<HTMLElement>("[data-guidance-receipt-text]")!;
      text.textContent = saved.text;
      ctx.receipt.hidden = false;
      const receipt = ctx.receipt;
      queueMicrotask(() => {
        if (receipt.isConnected && !receipt.hidden) receipt.scrollIntoView({ block: "nearest", behavior: "instant" });
      });
      if (undoButton && saved.undo) {
        const { guidance_id, revision_id } = saved.undo;
        const current = ctx.entries.find(entry => entry.guidance_id === guidance_id);
        const latest = revisions.find(row => row.guidance_id === guidance_id && row.revision === current?.revision);
        if (!latest || latest.revision_id !== revision_id) {
          text.textContent = undoNotice(latest ? "projects.guidance.undo_changed" : "projects.guidance.undo_unavailable");
          return;
        }
        undoButton.hidden = false;
        undoButton.addEventListener("click", () =>
          ctx.act(undoButton, ctx.guidancePath(guidance_id), {
            action: "undo", undo_revision_id: revision_id, idempotency_key: "web-project-guidance-undo-" + revision_id,
          }, () => ctx.remember(globalThis.t.text("workbench.project-guidance.undone"), null)),
        );
      }
    }
  } catch {
    /* Ignore unavailable sessionStorage when reading settings receipt. */
  }
}

function bindGuidanceControls(ctx: GuidanceCtx, closeEditor: () => void) {
  const { scope, editor, form, routePrefix } = ctx;
  const bindTrigger = (button: HTMLElement, mode: "add" | "edit", guidanceId = "") => {
    const open = () => ctx.openEditor(mode, guidanceId, button);
    button.addEventListener("click", open);
    button.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      open();
    });
  };
  scope.querySelectorAll<HTMLElement>("[data-guidance-new]").forEach((button) => bindTrigger(button, "add"));
  scope.querySelectorAll<HTMLElement>("[data-guidance-edit]").forEach((button) => bindTrigger(button, "edit", button.dataset.guidanceEdit));
  scope.querySelectorAll<HTMLButtonElement>("[data-guidance-action]").forEach((button) => {
    const mode = button.dataset.guidanceAction!,
      guidanceId = button.dataset.guidanceId;
    button.addEventListener("click", () =>
      ctx.act<UpdateProjectGuidanceResult>(button, ctx.guidancePath(guidanceId), { action: mode }, (result) =>
        ctx.remember(copyGuidanceReceipt(mode), result.changed ? guidanceUndoFor(result) : null),
      ),
    );
  });
  scope.querySelectorAll<HTMLButtonElement>("[data-guidance-proposal-decide]").forEach((button) => {
    const decision = button.dataset.guidanceProposalDecide,
      proposalId = button.dataset.proposalId!;
    button.addEventListener("click", () =>
      ctx.act<Result>(
        button,
        routePrefix + "/api/project-guidance/proposals/" + encodeURIComponent(proposalId),
        { decision },
        (result) =>
          ctx.remember(
            decision !== "accept"
              ? globalThis.t.text("workbench.project-guidance.proposal-dismissed")
              : result.applied
                ? copyGuidanceReceipt(result.applied)
                : globalThis.t.text("workbench.project-guidance.unchanged"),
            result.applied ? guidanceUndoFor(result) : null,
          ),
      ),
    );
  });
  editor.querySelectorAll<HTMLElement>("[data-guidance-editor-close]").forEach((button) => button.addEventListener("click", closeEditor));
  editor.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (composing(event)) return event.stopPropagation();
    event.preventDefault();
    closeEditor();
  });
  form.addEventListener("input", () => { ctx.errorBox.hidden = true; });
}

export function mount(scope: SettingsContainer, options: { search?: string; page?: RetainedSettingsPage } = {}) {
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
  const receipt = scope.querySelector<HTMLElement>("[data-guidance-receipt]");
  const receiptKey = "molis-work-guidance-receipt:" + routePrefix;
  let returnFocus: HTMLElement | null = null;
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
  const hideEditor = () => {
    clearTimeout(focusTimer);
    editor.hidden = true;
    editor.closest(".guidance-document")?.removeAttribute("data-editing");
  };
  const ctx: GuidanceCtx = {
    scope,
    editor,
    form,
    routePrefix,
    entries,
    errorBox: form.querySelector<HTMLElement>("[data-guidance-editor-error]")!,
    submit: form.querySelector<HTMLButtonElement>('button[type="submit"]')!,
    modeInput: form.elements.namedItem("action") as HTMLInputElement,
    idInput: form.elements.namedItem("guidance_id") as HTMLInputElement,
    kindInput: form.elements.namedItem("kind") as HTMLInputElement,
    contentInput: form.elements.namedItem("content") as HTMLInputElement,
    reasonInput: form.elements.namedItem("reason") as HTMLInputElement,
    receipt,
    editorUsed: false,
    saving: false,
    guidancePath: (id?: string) => routePrefix + "/api/project-guidance" + (id ? "/" + encodeURIComponent(id) : ""),
    async remember(text, undo) {
      try {
        sessionStorage.setItem(receiptKey, JSON.stringify({ text, undo }));
      } catch {
        /* The write stands without its receipt. */
      }
      // The settings directory may detach this page before the write or its reread completes.
      const panel = form.closest<HTMLElement>('[data-settings-panel="guidance"]');
      if (panel) panel.dataset.settingsNeedsRead = "1";
      const reread = async () => {
        try {
          await globalThis.molisWorkRereadSettings?.(form);
          ctx.saving = false;
        } catch (failure) {
          // A standalone page still shows the old revision. Only a read can restore its controls.
          if (!receipt || !form.isConnected) return;
          hideEditor();
          const saved = receipt.querySelector<HTMLElement>("[data-guidance-receipt-text]")!;
          saved.textContent = text;
          const error = element("span");
          molisWorkRequest.show(error, failure, globalThis.t.text("common.error.setting-unreadable"));
          const retry = actionButton(globalThis.t.text("common.control.retry"));
          retry.addEventListener("click", () => { retry.disabled = true; void reread(); });
          receipt.replaceChildren(saved, " ", error, " ", retry);
          receipt.hidden = false;
          receipt.scrollIntoView({ block: "nearest" });
        }
      };
      await reread();
    },
    openEditor(mode, guidanceId = "", trigger = null) {
      if (ctx.saving) return;
      ctx.editorUsed = true;
      clearTimeout(focusTimer);
      const entry = entries.find((item) => item.guidance_id === guidanceId);
      const copy = labels[mode] || labels.add;
      returnFocus =
        trigger?.nodeType === 1
          ? trigger
          : editor.isConnected && document.activeElement?.nodeType === 1
            ? (document.activeElement as HTMLElement)
            : null;
      form.reset();
      ctx.modeInput.value = mode;
      ctx.idInput.value = guidanceId;
      title.textContent = copy.title;
      description.textContent =
        entry && !entry.active ? globalThis.t.text("workbench.project-guidance.edit-restores") : copy.description;
      ctx.submit.textContent = copy.submit;
      ctx.errorBox.hidden = true;
      ctx.kindInput.value = entry ? entry.kind : trigger?.dataset.guidanceKind || "context";
      ctx.contentInput.value = entry ? entry.content : "";
      ctx.reasonInput.value = "";
      editor.hidden = false;
      editor.closest(".guidance-document")?.setAttribute("data-editing", "");
      if (!editor.isConnected) return;
      const reduceMotion = isCraftStill();
      editor.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
      focusTimer = setTimeout(() => { if (!editor.hidden) ctx.contentInput.focus(); }, reduceMotion ? 0 : 220);
    },
    async act<T>(button: HTMLButtonElement, path: string, body: object, done: (result: T) => Promise<void>) {
      if (ctx.saving || button.disabled) return;
      ctx.saving = true;
      button.disabled = true;
      const undo = "action" in body && body.action === "undo";
      const problem = undo ? receipt : scope.querySelector<HTMLElement>("[data-guidance-proposal-error]") || receipt;
      try {
        const result = await molisWorkRequest<T>(path, {
          method: "POST",
          body,
          fallback: globalThis.t.text("workbench.settings.could-not-save-project-guidance-check-input-try"),
        });
        await done(result);
        if (!ctx.saving) button.disabled = false;
      } catch (error) {
        const notice = undo && undoNotice((error as Partial<UiRequestFailure>)?.code);
        if (notice) button.hidden = true;
        if (problem) {
          problem.hidden = false;
          problem.setAttribute("role", "alert");
          molisWorkRequest.show(problem.querySelector<HTMLElement>("[data-guidance-receipt-text]") || problem, error);
        }
        if (notice) {
          try { await ctx.remember(notice, null); } catch { /* The receipt above still explains why nothing changed. */ }
        }
        ctx.saving = false;
        button.disabled = false;
      }
    },
  };
  const closeEditor = () => {
    if (ctx.saving) return;
    const focusTarget = returnFocus;
    hideEditor();
    form.reset();
    ctx.errorBox.hidden = true;
    returnFocus = null;
    focusTarget?.focus();
  };
  bindGuidanceControls(ctx, closeEditor);
  bindGuidanceSubmit(ctx);
  restoreGuidanceReceipt(ctx, receiptKey, state.revisions);
  loadGuidanceDraft(ctx, options.search ?? location.search, options.page);
}
