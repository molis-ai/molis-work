import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ConnectorSetupView } from "./settings-connector-request.js";
import type { ConnectorPrimitives } from "./settings-connector-guide.js";

/** A local MCP the person runs from a program already on this machine (D5-04: Molis Work never installs it). */
export function renderLocalConnectorPlan(plan: NonNullable<ConnectorSetupView["setup"]>, p: ConnectorPrimitives): string {
  const { escapeHtml: e } = p, local = plan.local_setup!;
  const field = (label: string, value: string) => `<div class="settings-connector-field"><span>${e(uiText.text(label))}</span><code class="settings-connection-output">${e(value)}</code></div>`;
  return `<form data-connector-local data-protocol="local" data-protocol-service="${e(plan.service_id)}" class="settings-connector-guide">
    <p>${uiText("workbench.settings-connector-local.review-program-start-once-verified-will-join")}</p>
    ${field("workbench.settings-connector-local.executable", local.source.executable)}
    ${field("workbench.settings-connector-local.arguments", JSON.stringify(local.args)) + field("workbench.settings-connector-local.working-directory", local.cwd)}
    ${local.environment_names.map(name => `<label class="settings-connector-field"><span>${e(name)}</span><input class="mw-input" data-local-secret="${e(name)}" type="password" autocomplete="off" required></label>`).join("")}
    <button type="submit" class="mw-btn mw-btn--primary" data-recheck-label="${e(uiText.text("workbench.settings-connector-guide.cli-recheck"))}">${uiText("workbench.settings-connector-local.start-verify")}</button><div data-protocol-result hidden></div>
  </form>`;
}
