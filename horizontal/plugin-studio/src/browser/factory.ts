import { createFailureToast, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiConfirmOptions, UiFailureSteps, UiPackageInstallOutcome, UiPackageInstallTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import type { StudioSandboxCall, StudioSandboxPreview } from "../actions.js";
import type { StudioBuildResult } from "../build.js";
import type { StudioDraft } from "../drafts.js";

interface StudioClientScope {
  readonly signal: AbortSignal;
  listen<K extends keyof HTMLElementEventMap>(target: EventTarget, type: K, listener: (event: HTMLElementEventMap[K]) => void): void;
  own(dispose: () => void): void;
}

interface StudioHost {
  readonly root: HTMLElement;
  readonly scope: StudioClientScope;
  invokeAction<Output = unknown>(reference: ActionReference, input: unknown): Promise<Output>;
  packageInstall(element: HTMLElement, target: UiPackageInstallTarget): Promise<UiPackageInstallOutcome>;
  confirm(message: string | UiConfirmOptions): Promise<boolean>;
  showToast(message: string, toneOrError?: boolean | string): void;
}

type StudioDraftsListResult = { readonly drafts: readonly StudioDraft[] };
type StudioDraftCreateResult = { readonly draft: StudioDraft };
type StudioDraftDeleteResult = { readonly removed: boolean };
type StudioPackageResult = { readonly bundle: unknown; readonly build_ok: boolean };

type DraftRow = StudioDraft & { readonly marker: string };

function draftRows(drafts: readonly StudioDraft[]): DraftRow[] {
  const titles = new Map<string, number>(), prefixes = new Map<string, number>();
  for (const { title, plugin_uuid } of drafts) {
    const prefix = plugin_uuid.slice(0, 8);
    titles.set(title, (titles.get(title) ?? 0) + 1);
    prefixes.set(prefix, (prefixes.get(prefix) ?? 0) + 1);
  }
  return drafts.map(draft => {
    const prefix = draft.plugin_uuid.slice(0, 8);
    const marker = prefixes.get(prefix) === 1 ? prefix : draft.plugin_uuid;
    return { ...draft, marker: titles.get(draft.title) === 1 ? "" : marker };
  });
}

const draftLabel = (draft: DraftRow) => draft.marker ? draft.title + " · " + draft.marker : draft.title;

interface SelectedContext {
  readonly draft: DraftRow;
  readonly atSelection: number;
  readonly sameDraft: () => boolean;
}

interface StudioDom {
  shell: HTMLElement;
  draftsList: HTMLElement;
  createForm: HTMLFormElement | null;
  titleInput: HTMLInputElement | null;
  emptyView: HTMLElement;
  detailView: HTMLElement;
  titleEl: HTMLElement | null;
  uuidEl: HTMLElement | null;
  buildBtn: HTMLButtonElement | null;
  previewBtn: HTMLButtonElement | null;
  resetBtn: HTMLButtonElement | null;
  deleteBtn: HTMLButtonElement | null;
  installBtn: HTMLButtonElement | null;
  feedbackEl: HTMLElement | null;
  installSlot: HTMLElement | null;
  openPreviewLink: HTMLAnchorElement | null;
  previewBody: HTMLElement | null;
  previewActions: HTMLElement | null;
  previewOutput: HTMLElement | null;
}

interface StudioState {
  drafts: DraftRow[];
  selectedId: string | null;
  selectionSeq: number;
  refreshSeq: number;
  previewGeneration: number;
  readonly previewReady: Set<string>;
  hasLoaded: boolean;
  loadError: unknown;
  busy: boolean;
}

const STUDIO_PROVIDER = "system.plugin-studio";
const t = globalThis.t;

function baseOrigin(): string {
  if (typeof location !== "undefined" && location.origin && location.origin !== "null") return location.origin;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="molis-work-frame-parent"]');
  if (meta?.content) return meta.content;
  const link = document.querySelector<HTMLLinkElement>('link[href^="http"]');
  return link ? new URL(link.href).origin : "";
}

function createEl<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function queryStudioDom(root: HTMLElement): StudioDom | null {
  const shell = root.querySelector<HTMLElement>("[data-agent-studio]") ?? root;
  const qs = <T extends Element>(selector: string) => shell.querySelector<T>(selector);
  const draftsList = qs<HTMLElement>("[data-studio-drafts]");
  const emptyView = qs<HTMLElement>("[data-studio-empty]");
  const detailView = qs<HTMLElement>("[data-studio-detail]");
  if (!draftsList || !detailView || !emptyView) return null;
  return {
    shell, draftsList, emptyView, detailView,
    createForm: qs<HTMLFormElement>("[data-studio-create-form]"),
    titleInput: qs<HTMLInputElement>("[data-studio-new-title]"),
    titleEl: qs<HTMLElement>("[data-studio-title]"),
    uuidEl: qs<HTMLElement>("[data-studio-uuid]"),
    buildBtn: qs<HTMLButtonElement>("[data-studio-build]"),
    previewBtn: qs<HTMLButtonElement>("[data-studio-preview]"),
    resetBtn: qs<HTMLButtonElement>("[data-studio-sandbox-reset]"),
    deleteBtn: qs<HTMLButtonElement>("[data-studio-delete]"),
    installBtn: qs<HTMLButtonElement>("[data-studio-package-install]"),
    feedbackEl: qs<HTMLElement>("[data-studio-feedback]"),
    installSlot: qs<HTMLElement>("[data-studio-install-slot]"),
    openPreviewLink: qs<HTMLAnchorElement>("[data-studio-open-preview]"),
    previewBody: qs<HTMLElement>("[data-studio-preview-body]"),
    previewActions: qs<HTMLElement>("[data-studio-preview-actions]"),
    previewOutput: qs<HTMLElement>("[data-studio-preview-output]"),
  };
}

function renderDraftRows(dom: StudioDom, state: StudioState, handlers: { select: (id: string) => void; retry: () => void }): void {
  const { draftsList, emptyView, detailView, titleEl, uuidEl } = dom;
  draftsList.replaceChildren();
  if (state.loadError !== null && !state.hasLoaded) {
    const box = createEl("div", "as-load-error");
    box.setAttribute("role", "alert");
    box.dataset.studioLoadError = "true";
    const note = createEl("p", "as-draft-id");
    molisWorkRequest.show(note, state.loadError, t("plugin-builder.studio.load-failed"), { retry: handlers.retry });
    box.append(note);
    draftsList.append(box);
  } else if (!state.drafts.length) {
    const empty = createEl("p", "as-draft-id", t("plugin-builder.studio.empty-drafts"));
    empty.dataset.studioEmptyDrafts = "true";
    draftsList.append(empty);
  } else {
    for (const draft of state.drafts) {
      const button = createEl("button", "as-draft-row");
      button.type = "button";
      button.dataset.studioDraftRow = draft.build_uuid;
      if (draft.build_uuid === state.selectedId) button.setAttribute("aria-current", "true");
      button.append(createEl("span", "as-draft-name", draft.title));
      if (draft.marker) button.append(createEl("span", "as-detail-id mw-num", draft.marker));
      button.addEventListener("click", () => handlers.select(draft.build_uuid));
      draftsList.append(button);
    }
  }
  const current = state.drafts.find(item => item.build_uuid === state.selectedId);
  const options = detailView.querySelector<HTMLDetailsElement>(".as-extra");
  if (options && options.dataset.draft !== current?.build_uuid) {
    options.open = false;
    options.dataset.draft = current?.build_uuid ?? "";
  }
  emptyView.hidden = Boolean(current);
  detailView.hidden = !current;
  if (!current) {
    const failed = state.loadError !== null && !state.hasLoaded;
    emptyView.textContent = failed ? t("plugin-builder.studio.load-failed") : t("plugin-builder.studio.select-draft");
    if (failed) emptyView.dataset.tone = "warn";
    else delete emptyView.dataset.tone;
  } else {
    if (titleEl) titleEl.textContent = draftLabel(current);
    if (uuidEl) uuidEl.textContent = current.plugin_uuid;
  }
  syncButtons(dom, state, current);
}

// The list contains source drafts. Only a successful build or a working preview tells us there is output to open.
function syncButtons(dom: StudioDom, state: StudioState, current: StudioDraft | undefined): void {
  const preview = !!current && state.previewReady.has(current.build_uuid);
  dom.buildBtn?.classList.toggle("mw-btn--primary", !preview);
  dom.previewBtn?.classList.toggle("mw-btn--primary", preview);
  const disabled = state.busy || !current;
  for (const button of [dom.buildBtn, dom.previewBtn, dom.resetBtn, dom.deleteBtn, dom.installBtn]) {
    if (button) button.disabled = disabled;
  }
}

interface StudioOps {
  call<T>(capabilityId: string, input: Record<string, unknown>): Promise<T>;
  isAborted(error: unknown): boolean;
  setFeedback(text: string, tone?: "info" | "warn"): void;
  showActionError(error: unknown, forSelection?: number, fallback?: string, steps?: UiFailureSteps): void;
  clearPreview(): void;
  refreshDrafts(preferId?: string): Promise<void>;
  withBusy(work: () => Promise<void>, forSelection?: number): Promise<void>;
  bindSelected(button: HTMLButtonElement | null, work: (ctx: SelectedContext) => Promise<void>): void;
  runForSelected(work: (ctx: SelectedContext) => Promise<void>): void;
}

function bindStudioActions(dom: StudioDom, host: StudioHost, state: StudioState, ops: StudioOps): void {
  const { openPreviewLink, previewBody, previewActions, previewOutput, createForm, titleInput, buildBtn, previewBtn, resetBtn, deleteBtn, installSlot, installBtn } = dom;
  const { call, isAborted, setFeedback, showActionError, clearPreview, refreshDrafts, withBusy, bindSelected, runForSelected } = ops;
  const renderPreview = (preview: StudioSandboxPreview, draftId: string, atSelection: number): void => {
    if (host.scope.signal.aborted || state.selectedId !== draftId || state.selectionSeq !== atSelection) return;
    if (!preview.ok) {
      state.previewReady.delete(draftId);
      clearPreview();
      const message = t("plugin-builder.studio.preview-failed", { reason: preview.problems[0]?.text ?? preview.problems[0]?.code ?? "" });
      if (previewBody) previewBody.textContent = message;
      setFeedback(message, "warn");
      return;
    }
    state.previewReady.add(draftId);
    const origin = baseOrigin();
    if (openPreviewLink && preview.preview_url) {
      openPreviewLink.hidden = false;
      openPreviewLink.href = origin ? origin + preview.preview_url : preview.preview_url;
      openPreviewLink.dataset.previewUrl = preview.preview_url;
      if (preview.client_url) openPreviewLink.dataset.clientUrl = preview.client_url;
    }
    const status = preview.has_client
      ? t("plugin-builder.studio.preview-ready")
      : t("plugin-builder.studio.preview-no-client", { count: preview.actions.length });
    if (previewBody) previewBody.textContent = status;
    if (previewActions) {
      previewActions.replaceChildren();
      previewActions.hidden = preview.actions.length === 0;
      for (const action of preview.actions) {
        const btn = createEl("button", "mw-btn mw-btn--sm", action.capability_id);
        btn.type = "button";
        btn.dataset.studioSandboxAction = action.capability_id;
        btn.addEventListener("click", () => runForSelected(async ({ draft, sameDraft }) => {
          const generation = state.previewGeneration;
          const res = await call<StudioSandboxCall>("plugin_builder.sandbox.invoke", {
            build_uuid: draft.build_uuid, capability_id: action.capability_id, input: {},
          });
          if (generation !== state.previewGeneration || !sameDraft() || !previewOutput) return;
          previewOutput.hidden = false;
          previewOutput.textContent = JSON.stringify(res, null, 2);
        }));
        previewActions.append(btn);
      }
    }
    setFeedback(status, "info");
  };

  if (createForm && titleInput) {
    host.scope.listen(createForm, "submit", event => {
      event.preventDefault();
      const title = titleInput.value.trim();
      if (!title) { titleInput.focus(); return; }
      void withBusy(async () => {
        const created = await call<StudioDraftCreateResult>("plugin_builder.drafts.create", { title });
        if (host.scope.signal.aborted) return;
        titleInput.value = "";
        clearPreview();
        setFeedback("");
        await refreshDrafts(created.draft.build_uuid);
      });
    });
  }

  bindSelected(buildBtn, async ({ draft, sameDraft }) => {
    state.previewReady.delete(draft.build_uuid);
    clearPreview();
    const built = await call<StudioBuildResult>("plugin_builder.build", { build_uuid: draft.build_uuid });
    if (built.ok) state.previewReady.add(draft.build_uuid);
    if (!sameDraft()) return;
    setFeedback(
      built.ok ? t("plugin-builder.studio.build-ok") : t("plugin-builder.studio.build-has-errors", { count: built.errors.length }),
      built.ok ? "info" : "warn",
    );
  });

  bindSelected(previewBtn, async ({ draft, atSelection }) => {
    const generation = ++state.previewGeneration;
    const preview = await call<StudioSandboxPreview>("plugin_builder.sandbox.preview", { build_uuid: draft.build_uuid });
    if (generation === state.previewGeneration) renderPreview(preview, draft.build_uuid, atSelection);
  });

  bindSelected(resetBtn, async ({ draft, sameDraft }) => {
    await call<{ ok: true }>("plugin_builder.sandbox.reset", { build_uuid: draft.build_uuid });
    if (!sameDraft()) return;
    clearPreview();
    setFeedback(t("plugin-builder.studio.sandbox-reset-done"), "info");
  });

  bindSelected(deleteBtn, async ({ draft, sameDraft }) => {
    const ok = await host.confirm({
      title: t("plugin-builder.studio.delete-draft"),
      body: t("plugin-builder.studio.delete-confirm", { title: draftLabel(draft) }),
      confirmLabel: t("plugin-builder.studio.delete-draft"),
      tone: "danger",
    });
    if (!ok || !sameDraft()) return;
    await call<StudioDraftDeleteResult>("plugin_builder.drafts.delete", { build_uuid: draft.build_uuid });
    state.previewReady.delete(draft.build_uuid);
    if (sameDraft()) { clearPreview(); setFeedback(""); }
    await refreshDrafts();
  });

  if (installSlot) {
    bindSelected(installBtn, async ({ draft, atSelection, sameDraft }) => {
      let packaged: StudioPackageResult;
      try {
        packaged = await call<StudioPackageResult>("plugin_builder.package", { build_uuid: draft.build_uuid });
      } catch (error) {
        if (isAborted(error)) return;
        const code = (error as { code?: string })?.code;
        showActionError(error, atSelection, code === "plugin_builder.package_unbuilt" ? t("plugin-builder.studio.package-unbuilt") : t("plugin-builder.studio.install-failed"));
        return;
      }
      if (!sameDraft()) return;
      // Advisories never block the person's install decision (Decision 70 & 3b plan).
      if (!packaged.build_ok) setFeedback(t("plugin-builder.studio.package-build-warning"), "warn");
      const outcome = await host.packageInstall(installSlot, { bundle: packaged.bundle });
      if (host.scope.signal.aborted) return;
      if (outcome.status === "installed") {
        if (sameDraft()) setFeedback(t("plugin-builder.studio.install-done"), "info");
        host.showToast(t("plugin-builder.studio.install-done"));
      } else if (outcome.status === "cancelled") {
        if (sameDraft()) setFeedback(t("plugin-builder.studio.install-cancelled"), "info");
      } else {
        showActionError(outcome, atSelection, t("plugin-builder.studio.install-failed"));
      }
    });
  }
}

/**
 * Interactive client for the Plugin Studio stage (3b package install + sandbox preview).
 * Every capability goes through `host.invokeAction` (system.plugin-studio) and installing
 * hands the standard `PluginPackageBundle` to the shell's real install sheet (`host.packageInstall`).
 */
function studioClient(host: StudioHost): void {
  const dom = queryStudioDom(host.root);
  if (!dom) return;

  const failureToast = createFailureToast(dom.shell, host.scope);
  const state: StudioState = {
    drafts: [], selectedId: null, selectionSeq: 0, refreshSeq: 0,
    previewGeneration: 0, previewReady: new Set(), hasLoaded: false, loadError: null, busy: false,
  };
  const selected = () => state.drafts.find(item => item.build_uuid === state.selectedId);
  const render = () => renderDraftRows(dom, state, {
    select: id => {
      if (state.selectedId === id) return;
      state.selectedId = id;
      state.selectionSeq += 1;
      ops.setFeedback("");
      ops.clearPreview();
      render();
    },
    retry: () => void loadDrafts(),
  });
  const ops: StudioOps = {
    call: (capabilityId, input) => host.invokeAction({ provider_id: STUDIO_PROVIDER, capability_id: capabilityId }, input),
    isAborted: error => host.scope.signal.aborted || isAbort(error),
    setFeedback(text, tone = "info") {
      if (!dom.feedbackEl) return;
      dom.feedbackEl.hidden = !text;
      dom.feedbackEl.textContent = text;
      if (text) dom.feedbackEl.dataset.tone = tone;
      else delete dom.feedbackEl.dataset.tone;
    },
    showActionError(error, forSelection, fallback = t("plugin-builder.studio.action-failed"), steps) {
      if (!selected() || !dom.feedbackEl || (forSelection !== undefined && state.selectionSeq !== forSelection)) {
        failureToast(error, fallback, steps);
        return;
      }
      dom.feedbackEl.hidden = false;
      dom.feedbackEl.dataset.tone = "warn";
      molisWorkRequest.show(dom.feedbackEl, error, fallback, steps);
    },
    clearPreview() {
      state.previewGeneration++;
      if (dom.openPreviewLink) {
        dom.openPreviewLink.hidden = true;
        dom.openPreviewLink.removeAttribute("href");
        delete dom.openPreviewLink.dataset.previewUrl;
        delete dom.openPreviewLink.dataset.clientUrl;
      }
      if (dom.previewBody) dom.previewBody.textContent = t("plugin-builder.studio.preview-empty");
      if (dom.previewActions) { dom.previewActions.hidden = true; dom.previewActions.replaceChildren(); }
      if (dom.previewOutput) { dom.previewOutput.hidden = true; dom.previewOutput.textContent = ""; }
    },
    async refreshDrafts(preferId) {
      const seq = ++state.refreshSeq;
      const listed = await ops.call<StudioDraftsListResult>("plugin_builder.drafts.list", {});
      if (host.scope.signal.aborted || seq !== state.refreshSeq) return;
      state.hasLoaded = true;
      state.loadError = null;
      state.drafts = draftRows(listed.drafts);
      const nextSelected = preferId && state.drafts.some(item => item.build_uuid === preferId)
        ? preferId
        : state.selectedId && state.drafts.some(item => item.build_uuid === state.selectedId)
          ? state.selectedId
          : state.drafts[0]?.build_uuid ?? null;
      if (nextSelected !== state.selectedId) {
        state.selectedId = nextSelected;
        state.selectionSeq += 1;
        ops.clearPreview();
      }
      render();
    },
    async withBusy(work, forSelection) {
      if (state.busy) return;
      state.busy = true;
      syncButtons(dom, state, selected());
      try {
        await work();
      } catch (error) {
        if (!ops.isAborted(error)) ops.showActionError(error, forSelection);
      } finally {
        state.busy = false;
        syncButtons(dom, state, selected());
      }
    },
    runForSelected(work) {
      const draft = selected();
      if (!draft) return;
      const atSelection = state.selectionSeq;
      const sameDraft = () => !host.scope.signal.aborted && state.selectedId === draft.build_uuid && state.selectionSeq === atSelection;
      void ops.withBusy(() => work({ draft, atSelection, sameDraft }), atSelection);
    },
    bindSelected(button, work) {
      if (button) host.scope.listen(button, "click", () => ops.runForSelected(work));
    },
  };

  async function loadDrafts(preferId?: string): Promise<void> {
    const seq = state.refreshSeq + 1;
    try {
      await ops.refreshDrafts(preferId);
    } catch (error) {
      if (ops.isAborted(error) || seq !== state.refreshSeq) return;
      state.loadError = error ?? {};
      if (!state.hasLoaded) render();
      else ops.showActionError(error, undefined, t("plugin-builder.studio.load-failed"), { retry: () => void loadDrafts(preferId) });
    }
  }

  bindStudioActions(dom, host, state, ops);
  void loadDrafts();
}

/** The bundle's entry: runs inside `(host) => { ... }` wrapped by esbuild banner/footer. */
declare const host: StudioHost;
studioClient(host);
