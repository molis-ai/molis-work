import type { PluginInstallDependency, PluginInstallDetails } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { escapeHtml as esc, renderStateRing, STATE_RING_FAMILIES } from "@molis-ai/molis-work-plugin-sdk/ui";

type Say = (key: string, values?: Record<string, string | number>) => string;

export const blocksInstall = (row: PluginInstallDependency) =>
  !row.optional && (row.status === "off" || row.status === "missing");

/** Compact in the common case. Longer reasons and declarations expand here without another confirmation step. */
export function installDetails(t: Say, facts: PluginInstallDetails, surface: "settings" | "frame") {
  const rows = (facts.dependencies ?? []).map(row => {
    const status = row.status === "ready" ? t("workbench.install-review.on")
      : row.status === "included" ? t("workbench.install-review.included")
      : row.status === "missing" ? t("workbench.install-review.missing") : t("workbench.install-review.off");
    const kind = row.optional ? t("workbench.install-review.optional") : t("workbench.install-review.required");
    const action = surface === "settings" && row.status === "off" && row.plugin_id && !row.optional
      ? `<button type="button" class="mw-btn mw-btn--sm mw-btn--secondary" data-slot="button" data-install-enable="${esc(row.plugin_id)}">${esc(t("workbench.settings-plugins.enable"))}</button>`
      : `<span>${esc(status)}</span>`;
    const label = row.name ? `<strong>${esc(row.name)}</strong> ` : "";
    return `<div class="install-fact" data-need="${row.optional ? "optional" : "required"}"${blocksInstall(row) ? " data-blocked" : ""}><span>${esc(kind)}</span><span>${label}${esc(row.reason)}</span>${action}</div>`;
  });
  for (const machine of facts.state_machines ?? []) {
    const states = Object.entries(machine.states).map(([id, family]) => {
      const state = STATE_RING_FAMILIES.find(entry => entry.key === family)!.states[0];
      const label = id === machine.initial ? t("workbench.install-review.initial", { state: id })
        : machine.terminal.includes(id) ? t("workbench.install-review.final", { state: id }) : id;
      return `<span>${renderStateRing({ state, size: 14 })}${esc(label)}</span>`;
    });
    rows.push(`<div class="install-fact"><span>${esc(t("workbench.install-review.states"))}</span><span class="install-states" title="${esc(machine.machine_id)}">${states.join("")}</span></div>`);
  }
  return rows.length ? `<div class="install-facts">${rows.join("")}</div>` : "";
}
