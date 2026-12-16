interface Plan {
  runtime_id: string;
  plan_id: string;
  action: string;
  display_name: string;
  status: string;
  message: string;
  confirmation: string;
  backup_path?: string;
  restart_instructions: string[];
  changes: { operation: string; target_path: string; before: string; after: string }[];
}

export function install(escapeText: (value: unknown) => string) {
  const dialog = document.querySelector<HTMLDialogElement>("[data-runtime-plan-dialog]")!;
  if (!dialog) return;
  const title = dialog.querySelector<HTMLElement>("[data-runtime-plan-title]")!;
  const message = dialog.querySelector<HTMLElement>("[data-runtime-plan-message]")!;
  const changes = dialog.querySelector<HTMLElement>("[data-runtime-change-list]")!;
  const backup = dialog.querySelector<HTMLElement>("[data-runtime-plan-backup]")!;
  const restart = dialog.querySelector<HTMLElement>("[data-runtime-plan-restart]")!;
  const confirmRow = dialog.querySelector<HTMLElement>("[data-runtime-confirm-row]")!;
  const confirmInput = dialog.querySelector<HTMLInputElement>("[data-runtime-confirm]")!;
  const confirmLabel = dialog.querySelector<HTMLElement>("[data-runtime-confirm-label]")!;
  const applyButton = dialog.querySelector<HTMLButtonElement>("[data-runtime-plan-apply]")!;
  const errorBox = dialog.querySelector<HTMLElement>("[data-runtime-plan-error]")!;
  const toast = document.querySelector<HTMLElement>("[data-settings-toast], [data-toast]")!;
  let activePlan: Plan | null = null,
    previewGeneration = 0;
  // The settings page whose runtime a confirmed plan changed: it is read again when the preview closes.
  let changedPage: HTMLElement | null = null,
    planButton: HTMLElement | null = null;
  const showToast = (text: string) => {
    if (!toast) return;
    toast.textContent = text;
    toast.dataset.mwState = "done";
    toast.classList.remove("is-error");
    toast.classList.add("is-visible");
    setTimeout(() => toast.classList.remove("is-visible"), 2600);
  };
  const invalidatePlan = () => {
    previewGeneration++;
    activePlan = null;
  };
  dialog.addEventListener("cancel", invalidatePlan);
  const closeDialog = () => {
    invalidatePlan();
    dialog.close();
    const changed = changedPage;
    changedPage = null;
    if (changed) void globalThis.molisWorkRereadSettings?.(changed);
  };
  dialog
    .querySelectorAll<HTMLElement>("[data-runtime-plan-close]")
    .forEach((button) => button.addEventListener("click", closeDialog));
  confirmInput?.addEventListener("change", () => {
    applyButton.disabled = !confirmInput.checked || !activePlan || activePlan.status !== "ready";
  });
  document.addEventListener("click", async (event) => {
    const button = (event.target as Element).closest<HTMLElement>("[data-runtime-plan]");
    if (!button) return;
    const generation = ++previewGeneration;
    planButton = button;
    const runtimeId = button.dataset.runtimePlan!;
    const action = button.dataset.runtimeAction;
    activePlan = null;
    changedPage = null;
    title.textContent = globalThis.t.text("workbench.settings.preparing-connection-preview");
    message.textContent = globalThis.t.text("workbench.settings.molis-work-checking-current-runtime-config-read-only");
    changes.innerHTML = "";
    backup.textContent = globalThis.t.text("workbench.settings.checking");
    restart.textContent = globalThis.t.text("workbench.settings.checking");
    confirmRow.hidden = true;
    confirmInput.checked = false;
    applyButton.disabled = true;
    applyButton.hidden = false;
    applyButton.textContent = globalThis.t.text("workbench.settings.apply");
    errorBox.hidden = true;
    dialog.showModal();
    try {
      const plan = await molisWorkRequest<Plan>("/api/settings/runtimes/" + encodeURIComponent(runtimeId) + "/plan", {
        body: { action },
        fallback: globalThis.t.text("workbench.settings.could-not-build-runtime-connection-preview"),
      });
      if (generation !== previewGeneration || !dialog.open) return;
      activePlan = plan;
      title.textContent = globalThis.t.text(
        plan.action === "remove" ? "workbench.settings.removal-preview" : "workbench.settings.connection-preview",
        { name: plan.display_name },
      );
      message.textContent = plan.message;
      changes.innerHTML =
        (plan.changes || [])
          .map(
            (change) =>
              "<li><strong>" +
              escapeText(
                change.operation === "remove"
                  ? globalThis.t.text("workbench.settings.remove")
                  : change.operation === "replace"
                    ? globalThis.t.text("workbench.settings.replace")
                    : globalThis.t.text("workbench.settings.add"),
              ) +
              "</strong><div><p>" +
              escapeText(change.target_path) +
              "</p><small>" +
              escapeText(change.before) +
              " → " +
              escapeText(change.after) +
              "</small></div></li>",
          )
          .join("") ||
        "<li><strong>" +
          escapeText(globalThis.t.text("workbench.settings.no-change")) +
          "</strong><div><p>" +
          escapeText(globalThis.t.text("workbench.settings.no-change-detail")) +
          "</p></div></li>";
      backup.textContent = plan.backup_path || globalThis.t.text("workbench.settings.change-needs-no-backup");
      restart.textContent =
        (plan.restart_instructions || []).join(" ") || globalThis.t.text("workbench.settings.no-restart-needed");
      confirmRow.hidden = plan.status !== "ready";
      confirmLabel.textContent = plan.confirmation;
      applyButton.hidden = plan.status !== "ready";
    } catch (error) {
      if (generation !== previewGeneration || !dialog.open) return;
      molisWorkRequest.show(errorBox, error);
      errorBox.hidden = false;
      message.textContent = globalThis.t.text("workbench.settings.no-configuration-was-changed");
    }
  });
  applyButton?.addEventListener("click", async () => {
    if (!dialog.open || activePlan?.status !== "ready" || !confirmInput.checked || applyButton.disabled) return;
    const generation = previewGeneration,
      planId = activePlan.plan_id;
    const current = () => generation === previewGeneration && activePlan?.plan_id === planId && dialog.open;
    applyButton.disabled = true;
    applyButton.textContent = globalThis.t.text("workbench.settings.verifying");
    errorBox.hidden = true;
    try {
      const result = await molisWorkRequest<{ message: string }>(
        "/api/settings/runtimes/" + encodeURIComponent(activePlan.runtime_id) + "/confirm",
        {
          body: { plan_id: planId, decision: "confirmed" },
          fallback: globalThis.t.text("workbench.settings.runtime-connection-did-not-finish"),
        },
      );
      if (!current()) return;
      message.textContent = result.message;
      changes.innerHTML =
        "<li><strong>" +
        escapeText(globalThis.t.text("workbench.settings.done")) +
        "</strong><div><p>" +
        escapeText(result.message) +
        "</p></div></li>";
      confirmRow.hidden = true;
      applyButton.hidden = true;
      changedPage = planButton;
      showToast(result.message);
    } catch (error) {
      if (!current()) return;
      const reason = (error as { body?: { message?: string } }).body?.message;
      if (reason) errorBox.textContent = reason;
      else molisWorkRequest.show(errorBox, error);
      errorBox.hidden = false;
      applyButton.disabled = false;
      applyButton.textContent = globalThis.t.text("workbench.settings.confirm-again");
    }
  });
}
