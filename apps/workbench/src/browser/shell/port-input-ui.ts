import type { Route } from "./ports.js";

export function bindPortInput(route: Route, refreshArtifactAfterWrite: (source: HTMLElement) => () => void) {
  document.addEventListener("click", async (event) => {
    const button = (event.target as HTMLElement).closest?.<HTMLInputElement>("[data-artifact-port-input]")!;
    const row = button?.closest<HTMLElement>("[data-artifact-port]")!,
      section = row?.closest<HTMLElement>("[data-artifact-port-inputs]");
    if (!section || button.disabled) return;
    const status = section.querySelector<HTMLElement>("[data-artifact-port-inputs-status]")!;
    const refresh = refreshArtifactAfterWrite(section);
    button.disabled = true;
    status.textContent = "";
    try {
      await molisWorkRequest(route("/api/artifacts/plugin-inputs"), {
        body: {
          reference: JSON.parse(section.dataset.artifactReference!),
          plugin_id: row.dataset.pluginId,
          port: row.dataset.port,
          restore: button.dataset.artifactPortInput === "restore",
        },
        fallback: globalThis.t.text("workbench.port-input-ui.could-not-change-plugin-s-input"),
      });
      refresh();
    } catch (error) {
      molisWorkRequest.show(status, error, globalThis.t.text("common.request-client.can-t-do-that-right-now-try-again"));
      button.disabled = false;
    }
  });
}
