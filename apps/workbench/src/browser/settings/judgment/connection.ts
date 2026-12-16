import type { JudgmentRuleSettingsStatus } from "@molis-ai/molis-work-contracts/modules/functions";

// Delegation survives a partial refresh of the connection panel.
const t = globalThis.t.text;
const post = (body: { clear: true } | { connection_id: string }) =>
  molisWorkRequest<JudgmentRuleSettingsStatus>("/api/functions/settings", {
    body,
    fallback: t("workbench.settings-client.could-not-save"),
  });
const save = async (root: HTMLElement, clear: boolean) => {
  const field = root.querySelector<HTMLSelectElement>("[data-functions-connection]")!;
  const status = root.querySelector<HTMLElement>("[data-functions-settings-status]")!;
  const buttons = root.querySelectorAll<HTMLButtonElement>("[data-functions-key-save], [data-functions-key-clear]");
  buttons.forEach((btnEl) => {
    btnEl.disabled = true;
  });
  try {
    const payload = await post(clear ? { clear: true } : { connection_id: field.value });
    if (!root.isConnected) return;
    if (clear) {
      field.value = "";
      field.dispatchEvent(new Event("change", { bubbles: true }));
    }
    status.dataset.source = payload.source;
    status.textContent =
      payload.source === "env"
        ? t("workbench.settings-client.typesafe-api-key")
        : payload.has_credential
          ? t("workbench.settings-client.judgment-service-configured")
          : t("workbench.settings-client.no-account-connection-selected-yet");
    root.querySelector<HTMLButtonElement>("[data-functions-key-clear]")!.hidden = !field.value;
  } catch (error) {
    molisWorkRequest.show(status, error, t("workbench.settings-client.could-not-save"));
  } finally {
    buttons.forEach((btnEl) => {
      btnEl.disabled = false;
    });
  }
};
document.addEventListener("submit", (event) => {
  if (!(event.target as Element).matches("[data-functions-settings-form]")) return;
  event.preventDefault();
  void save((event.target as Element).closest<HTMLElement>("[data-functions-settings]")!, false);
});
document.addEventListener("click", (event) => {
  const btnEl = (event.target as Element).closest<HTMLButtonElement>("[data-functions-key-clear]");
  if (!btnEl) return;
  void save(btnEl.closest<HTMLElement>("[data-functions-settings]")!, true);
});
