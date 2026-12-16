import { bindMcpPermissions } from "./mcp-permissions.js";
import type { Connected } from "./page.js";
interface CliStatus {
  state: string;
  version?: string;
  module_command?: string;
}
import type { ConnectionPage } from "./page.js";

export function bindTools(context: ConnectionPage) {
  const {
    box,
    protocolAction,
    connectionAction,
    api,
    protocolBody,
    completed,
    say,
    busy,
    perform,
    output,
    resultFor,
    reload,
    connectionPath,
  } = context;
  bindMcpPermissions(context);
  const connectCli = async (area: HTMLElement) =>
    completed(
      await api<Connected>("methods/cli/connect", protocolBody(area)),
      area.dataset.protocolService!,
      globalThis.t.text("workbench.connectors-settings.local-account-check-passed-connection-saved"),
    );
  // D5-04: the person installs the client; the page only shows which of the states in the markup is true (settings-connector-guide).
  const showCli = (area: HTMLElement, status: CliStatus) => {
    const view = area.querySelector<HTMLElement>("[data-cli-state]");
    if (!view) return;
    view.dataset.cliState = status.state;
    view.querySelector<HTMLElement>("[data-cli-version]")!.textContent = status.version || "";
    if (status.module_command) view.querySelector<HTMLElement>("[data-cli-module-command]")!.textContent = status.module_command;
    area.querySelectorAll<HTMLButtonElement>("[data-cli-login], [data-cli-connect], [data-cli-configure]").forEach((b) => {
      b.disabled = status.state !== "ready";
    });
  };
  // Only the person's click runs the client (methods/cli/check); showing the page never does. While it runs, every check button is off.
  protocolAction("[data-cli-detect]", async (area) => {
    const view = area.querySelector<HTMLElement>("[data-cli-state]")!,
      checks = (on: boolean) => view.querySelectorAll<HTMLButtonElement>("[data-cli-detect]").forEach((button) => busy(button, on));
    const note = view.querySelector<HTMLElement>("[data-cli-note]")!;
    view.dataset.cliBusy = "";
    checks(true);
    note.hidden = true;
    try {
      const status = await api<CliStatus>("methods/cli/check", protocolBody(area));
      showCli(area, status);
      // What the check found is said under the button that ran it; a check that did not finish is already said next to its retry.
      if (status.state === "check_failed") say(globalThis.t.text("workbench.connectors-settings.check-did-not-finish"), true);
      else {
        note.textContent = globalThis.t.text(
          status.state === "ready"
            ? "workbench.connectors-settings.client-ready-can-sign"
            : "workbench.connectors-settings.still-not-found-install-then-recheck",
        );
        note.hidden = false;
      }
    } finally {
      delete view.dataset.cliBusy;
      checks(false);
    }
  });
  protocolAction("[data-cli-connect]", connectCli);
  const watchCli = (area: HTMLElement, id: string) =>
    perform(null, resultFor(area), async () => {
      const controls = (on: boolean) =>
        area
          .querySelectorAll<HTMLButtonElement>("[data-cli-login], [data-cli-connect], [data-cli-configure], [data-cli-detect]")
          .forEach((button) => busy(button, on));
      controls(true);
      try {
        area.dataset.cliJob = id;
        area.querySelector<HTMLElement>("[data-cli-session]")!.hidden = false;
        output(resultFor(area), globalThis.t.text("workbench.connectors-settings.waiting-client-page-will-update-when-finishes"));
        while (box.isConnected) {
          const result = await api<{ output: string; status: string; operation: string }>("methods/cli/job", { job_id: id });
          area.querySelector<HTMLElement>("[data-cli-output]")!.textContent = result.output;
          if (result.status !== "running") {
            if (result.status === "succeeded")
              await (box.dataset.setupId || result.operation === "configure"
                ? reload(area.dataset.protocolService!)
                : connectCli(area));
            else
              output(
                resultFor(area),
                globalThis.t.text("workbench.connectors-settings.client-operation-did-not-finish-check-its-prompt"),
                true,
              );
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
      } finally {
        controls(false);
      }
    });
  protocolAction("[data-cli-login], [data-cli-configure]", async (area, button) => {
    const job = await api<{ job_id: string }>("methods/cli/login", {
      ...protocolBody(area),
      configure: button.hasAttribute("data-cli-configure"),
    });
    area.querySelectorAll<HTMLInputElement>("input[type=password]").forEach((input) => {
      input.value = "";
    });
    await watchCli(area, job.job_id);
  });
  box.querySelectorAll<HTMLElement>("[data-cli-job]").forEach((area) => watchCli(area, area.dataset.cliJob!));
  protocolAction("[data-cli-input], [data-cli-cancel]", async (area, button) => {
    const input = area.querySelector<HTMLInputElement>('[data-protocol-field="cli_input"]')!;
    await api("methods/cli/job", {
      job_id: area.dataset.cliJob!,
      ...(button.hasAttribute("data-cli-cancel") ? { cancel: true } : { input: input.value }),
    });
    input.value = "";
  });
  connectionAction("[data-mcp-tool-call], [data-mcp-resource-read]", async (scope, button) => {
    const body = button.hasAttribute("data-mcp-tool-call")
      ? {
          action: "call",
          name: scope.querySelector<HTMLInputElement>("[data-mcp-tool-name]")!.value.trim(),
          arguments: JSON.parse(scope.querySelector<HTMLTextAreaElement>("[data-mcp-tool-arguments]")!.value),
        }
      : { action: "read", uri: scope.querySelector<HTMLInputElement>("[data-mcp-resource-uri]")!.value.trim() };
    output(
      scope.querySelector<HTMLElement>("[data-connection-result]")!,
      globalThis.t.text("workbench.connectors-settings.done"),
      false,
      await api(connectionPath(scope.dataset.connectionScope!) + "/mcp", body),
    );
  });
}
