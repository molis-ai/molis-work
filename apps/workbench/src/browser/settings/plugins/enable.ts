import type { SettingsContainer } from "../elements.js";

export function mount(scope: SettingsContainer) {
  scope.querySelectorAll<HTMLElement>("[data-settings-plugin-disabled]").forEach((card) => {
    if (card.dataset.bound === "1") return;
    card.dataset.bound = "1";
    const pluginId = card.dataset.pluginId || "";
    const projectId = card.dataset.projectId || "";
    let expectedRevision = card.dataset.expectedRevision || "";
    const statusEl = card.querySelector<HTMLElement>("[data-settings-plugin-enable-status]")!;
    const button = card.querySelector<HTMLButtonElement>("[data-settings-plugin-enable]")!;
    if (!pluginId || !projectId || !button) return;
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await molisWorkRequest("/api/settings/projects/" + encodeURIComponent(projectId) + "/plugins", {
          method: "POST",
          body: { plugin_id: pluginId, expected_revision: expectedRevision },
          fallback: globalThis.t.text("workbench.settings.plugin-enable-failed"),
        });
        await globalThis.molisWorkRereadSettings?.(card);
      } catch (failure) {
        const error = failure as Error & { body?: { details?: { committed?: boolean } } };
        if (!card.isConnected) return;
        const fallback = globalThis.t.text("workbench.settings.plugin-enable-failed");
        if (error?.body?.details?.committed === true) {
          if (statusEl) molisWorkRequest.show(statusEl, error, fallback);
          button.remove();
          return;
        }
        try {
          const { projects } = await molisWorkRequest<{
            projects: { project_id: string; revision: string; plugins: string[] }[];
          }>("/api/settings/project-plugins", {
            fallback: globalThis.t.text("workbench.settings.plugin-enable-failed"),
          });
          if (!card.isConnected) return;
          const observed = (projects || []).find((row) => row.project_id === projectId);
          if (observed?.plugins?.includes(pluginId)) {
            await globalThis.molisWorkRereadSettings?.(card);
            return;
          }
          if (observed?.revision) {
            expectedRevision = observed.revision;
            card.dataset.expectedRevision = expectedRevision;
          }
          if (statusEl) molisWorkRequest.show(statusEl, error, fallback);
          button.disabled = false;
        } catch (readError) {
          if (statusEl) molisWorkRequest.show(statusEl, readError, fallback);
          button.disabled = false;
        }
      }
    });
  });
}
