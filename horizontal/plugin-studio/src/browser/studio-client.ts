import type {
  StudioBuildResult,
  StudioDraft,
  StudioDraftCreateResult,
  StudioDraftDeleteResult,
  StudioDraftsListResult,
  StudioHost,
  StudioPackageResult,
  StudioSandboxCall,
  StudioSandboxPreview,
} from "./types.js";

const STUDIO_PROVIDER = "system.plugin-studio";
const t = globalThis.t;

function baseOrigin(): string {
  if (typeof location !== "undefined" && location.origin && location.origin !== "null") return location.origin;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="molis-work-frame-parent"]');
  if (meta?.content) return meta.content;
  const link = document.querySelector<HTMLLinkElement>('link[href^="http"]');
  return link ? new URL(link.href).origin : "";
}

/**
 * Interactive client for the Plugin Studio stage (3b package install + sandbox preview).
 * Every capability goes through `host.invokeAction` (system.plugin-studio) and installing
 * hands the standard `PluginPackageBundle` to the shell's real install sheet (`host.packageInstall`).
 */
export function studioClient(host: StudioHost): void {
  const shell = host.root.querySelector<HTMLElement>("[data-agent-studio]") ?? host.root;
  const draftsList = shell.querySelector<HTMLElement>("[data-studio-drafts]");
  const createForm = shell.querySelector<HTMLFormElement>("[data-studio-create-form]");
  const titleInput = shell.querySelector<HTMLInputElement>("[data-studio-new-title]");
  const emptyView = shell.querySelector<HTMLElement>("[data-studio-empty]");
  const detailView = shell.querySelector<HTMLElement>("[data-studio-detail]");
  const titleEl = shell.querySelector<HTMLElement>("[data-studio-title]");
  const uuidEl = shell.querySelector<HTMLElement>("[data-studio-uuid]");
  const buildBtn = shell.querySelector<HTMLButtonElement>("[data-studio-build]");
  const previewBtn = shell.querySelector<HTMLButtonElement>("[data-studio-preview]");
  const resetBtn = shell.querySelector<HTMLButtonElement>("[data-studio-sandbox-reset]");
  const deleteBtn = shell.querySelector<HTMLButtonElement>("[data-studio-delete]");
  const installBtn = shell.querySelector<HTMLButtonElement>("[data-studio-package-install]");
  const feedbackEl = shell.querySelector<HTMLElement>("[data-studio-feedback]");
  const installSlot = shell.querySelector<HTMLElement>("[data-studio-install-slot]");
  const openPreviewLink = shell.querySelector<HTMLAnchorElement>("[data-studio-open-preview]");
  const previewBody = shell.querySelector<HTMLElement>("[data-studio-preview-body]");
  const previewActions = shell.querySelector<HTMLElement>("[data-studio-preview-actions]");
  const previewOutput = shell.querySelector<HTMLElement>("[data-studio-preview-output]");
  if (!draftsList || !detailView || !emptyView) return;

  const callStudio = <T>(capabilityId: string, input: Record<string, unknown>) =>
    host.invokeAction<T>({ provider_id: STUDIO_PROVIDER, capability_id: capabilityId }, input);

  let drafts: StudioDraft[] = [];
  let selectedId: string | null = null;
  let busy = false, previewGeneration = 0;

  const selected = (): StudioDraft | undefined => drafts.find(item => item.build_uuid === selectedId);

  function setFeedback(text: string, tone: "info" | "warn" = "info"): void {
    if (!feedbackEl) return;
    if (!text) {
      feedbackEl.hidden = true;
      feedbackEl.textContent = "";
      delete feedbackEl.dataset.tone;
      return;
    }
    feedbackEl.hidden = false;
    feedbackEl.dataset.tone = tone;
    feedbackEl.textContent = text;
  }

  function clearPreview(): void {
    previewGeneration++;
    if (openPreviewLink) {
      openPreviewLink.hidden = true;
      openPreviewLink.removeAttribute("href");
      delete openPreviewLink.dataset.previewUrl;
      delete openPreviewLink.dataset.clientUrl;
    }
    if (previewBody) previewBody.textContent = t("plugin-builder.studio.preview-empty");
    if (previewActions) {
      previewActions.hidden = true;
      previewActions.replaceChildren();
    }
    if (previewOutput) {
      previewOutput.hidden = true;
      previewOutput.textContent = "";
    }
  }

  function syncButtons(): void {
    const disabled = busy || !selected();
    for (const button of [buildBtn, previewBtn, resetBtn, deleteBtn, installBtn]) {
      if (button) button.disabled = disabled;
    }
  }

  function renderDrafts(): void {
    if (!draftsList) return;
    draftsList.replaceChildren();
    if (!drafts.length) {
      const empty = document.createElement("p");
      empty.className = "as-draft-id";
      empty.textContent = t("plugin-builder.studio.empty-drafts");
      draftsList.append(empty);
    } else {
      for (const draft of drafts) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "as-draft-row";
        button.dataset.studioDraftRow = draft.build_uuid;
        if (draft.build_uuid === selectedId) button.setAttribute("aria-current", "true");
        const name = document.createElement("span");
        name.className = "as-draft-name";
        name.textContent = draft.title;
        const id = document.createElement("span");
        id.className = "as-draft-id mw-num";
        id.textContent = draft.plugin_uuid.slice(0, 8);
        button.append(name, id);
        button.addEventListener("click", () => {
          if (selectedId === draft.build_uuid) return;
          selectedId = draft.build_uuid;
          setFeedback("");
          clearPreview();
          renderDrafts();
          renderDetail();
        });
        draftsList.append(button);
      }
    }
    renderDetail();
  }

  function renderDetail(): void {
    const current = selected();
    if (!detailView || !emptyView) return;
    if (!current) {
      emptyView.hidden = false;
      detailView.hidden = true;
      syncButtons();
      return;
    }
    emptyView.hidden = true;
    detailView.hidden = false;
    if (titleEl) titleEl.textContent = current.title;
    if (uuidEl) uuidEl.textContent = current.plugin_uuid;
    syncButtons();
  }

  async function refreshDrafts(preferId?: string): Promise<void> {
    const listed = await callStudio<StudioDraftsListResult>("plugin_builder.drafts.list", {});
    if (host.scope.signal.aborted) return;
    drafts = [...listed.drafts];
    if (preferId && drafts.some(item => item.build_uuid === preferId)) selectedId = preferId;
    else if (!selectedId || !drafts.some(item => item.build_uuid === selectedId)) selectedId = drafts[0]?.build_uuid ?? null;
    renderDrafts();
  }

  async function withBusy(work: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    syncButtons();
    try {
      await work();
    } finally {
      busy = false;
      syncButtons();
    }
  }

  function renderPreview(preview: StudioSandboxPreview): void {
    if (!preview.ok) {
      clearPreview();
      const reason = preview.problems[0]?.text ?? preview.problems[0]?.code ?? "";
      if (previewBody) previewBody.textContent = t("plugin-builder.studio.preview-failed", { reason });
      setFeedback(t("plugin-builder.studio.preview-failed", { reason }), "warn");
      return;
    }
    const origin = baseOrigin();
    if (openPreviewLink && preview.preview_url) {
      openPreviewLink.hidden = false;
      openPreviewLink.href = origin ? origin + preview.preview_url : preview.preview_url;
      openPreviewLink.dataset.previewUrl = preview.preview_url;
      if (preview.client_url) openPreviewLink.dataset.clientUrl = preview.client_url;
    }
    if (previewBody) {
      previewBody.textContent = preview.has_client
        ? t("plugin-builder.studio.preview-ready")
        : t("plugin-builder.studio.preview-no-client", { count: preview.actions.length });
    }
    if (previewActions) {
      previewActions.replaceChildren();
      previewActions.hidden = preview.actions.length === 0;
      for (const action of preview.actions) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "mw-btn mw-btn--sm";
        btn.dataset.studioSandboxAction = action.capability_id;
        btn.textContent = action.capability_id;
        btn.addEventListener("click", () => {
          void withBusy(async () => {
            const current = selected();
            if (!current) return;
            const generation = previewGeneration;
            const res = await callStudio<StudioSandboxCall>("plugin_builder.sandbox.invoke", {
              build_uuid: current.build_uuid,
              capability_id: action.capability_id,
              input: {},
            });
            if (generation !== previewGeneration || selectedId !== current.build_uuid) return;
            if (previewOutput) {
              previewOutput.hidden = false;
              previewOutput.textContent = JSON.stringify(res, null, 2);
            }
          });
        });
        previewActions.append(btn);
      }
    }
    setFeedback(
      preview.has_client
        ? t("plugin-builder.studio.preview-ready")
        : t("plugin-builder.studio.preview-no-client", { count: preview.actions.length }),
      "info",
    );
  }

  if (createForm && titleInput) {
    host.scope.listen(createForm, "submit", event => {
      event.preventDefault();
      const title = titleInput.value.trim();
      if (!title) {
        titleInput.focus();
        return;
      }
      void withBusy(async () => {
        const created = await callStudio<StudioDraftCreateResult>("plugin_builder.drafts.create", { title });
        titleInput.value = "";
        clearPreview();
        setFeedback("");
        await refreshDrafts(created.draft.build_uuid);
      });
    });
  }

  if (buildBtn) {
    host.scope.listen(buildBtn, "click", () => {
      void withBusy(async () => {
        const current = selected();
        if (!current) return;
        const built = await callStudio<StudioBuildResult>("plugin_builder.build", { build_uuid: current.build_uuid });
        if (built.ok) setFeedback(t("plugin-builder.studio.build-ok"), "info");
        else setFeedback(t("plugin-builder.studio.build-has-errors", { count: built.errors.length }), "warn");
      });
    });
  }

  if (previewBtn) {
    host.scope.listen(previewBtn, "click", () => {
      void withBusy(async () => {
        const current = selected();
        if (!current) return;
        const generation = ++previewGeneration;
        const preview = await callStudio<StudioSandboxPreview>("plugin_builder.sandbox.preview", { build_uuid: current.build_uuid });
        if (generation === previewGeneration && selectedId === current.build_uuid) renderPreview(preview);
      });
    });
  }

  if (resetBtn) {
    host.scope.listen(resetBtn, "click", () => {
      void withBusy(async () => {
        const current = selected();
        if (!current) return;
        await callStudio<{ ok: true }>("plugin_builder.sandbox.reset", { build_uuid: current.build_uuid });
        clearPreview();
        setFeedback(t("plugin-builder.studio.sandbox-reset-done"), "info");
      });
    });
  }

  if (deleteBtn) {
    host.scope.listen(deleteBtn, "click", () => {
      void withBusy(async () => {
        const current = selected();
        if (!current) return;
        const ok = await host.confirm(t("plugin-builder.studio.delete-confirm", { title: current.title }), {
          danger: true,
          confirmLabel: t("plugin-builder.studio.delete-draft"),
        });
        if (!ok) return;
        await callStudio<StudioDraftDeleteResult>("plugin_builder.drafts.delete", { build_uuid: current.build_uuid });
        clearPreview();
        setFeedback("");
        await refreshDrafts();
      });
    });
  }

  if (installBtn && installSlot) {
    host.scope.listen(installBtn, "click", () => {
      void withBusy(async () => {
        const current = selected();
        if (!current) return;
        let packaged: StudioPackageResult;
        try {
          packaged = await callStudio<StudioPackageResult>("plugin_builder.package", { build_uuid: current.build_uuid });
        } catch (error) {
          const code = (error as { code?: string })?.code;
          setFeedback(
            code === "plugin_builder.package_unbuilt"
              ? t("plugin-builder.studio.package-unbuilt")
              : t("plugin-builder.studio.install-failed"),
            "warn",
          );
          return;
        }
        // Advisories never block the person's install decision (Decision 70 & 3b plan).
        if (!packaged.build_ok) setFeedback(t("plugin-builder.studio.package-build-warning"), "warn");
        const outcome = await host.packageInstall(installSlot, { bundle: packaged.bundle });
        if (outcome.status === "installed") {
          setFeedback(t("plugin-builder.studio.install-done"), "info");
          host.showToast(t("plugin-builder.studio.install-done"));
        } else if (outcome.status === "cancelled") {
          setFeedback(t("plugin-builder.studio.install-cancelled"), "info");
        } else {
          setFeedback(t("plugin-builder.studio.install-failed"), "warn");
        }
      });
    });
  }

  void refreshDrafts().catch(() => {
    renderDrafts();
  });
}
