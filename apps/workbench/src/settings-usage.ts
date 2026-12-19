import { escapeHtml, renderSettingRow, renderSettingsSection, renderSwitch, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MolisWorkSettingsView } from "./settings-view.js";
import { scriptJson } from "./plugin-directory.js";
import { renderPriceFields } from "./model-price-fields.js";

/** Settings loads the panel and its styles on demand. No counts or model settings go into the page. */
export function renderUsageSettings(view: Pick<MolisWorkSettingsView, "projects" | "usage_names">): string {
  const names = { ...view.usage_names, project: view.projects.map(row => [row.project_id, row.display_name]) };
  return `<section class="settings-document usage-page" data-usage-settings data-usage-names="${escapeHtml(scriptJson(names))}" aria-labelledby="usage-title">
    <header class="settings-heading">
      <h1 id="usage-title">${t("workbench.settings-usage.title")}</h1>
      <p>${t("workbench.settings-usage.local")}</p>
    </header>
    ${renderSettingsSection({ body: renderSettingRow({
      name: t.text("workbench.settings-usage.show"), nameAttrs: { id: "usage-toggle" },
      hint: t.text("workbench.settings-usage.excluded"),
      control: renderSwitch({ disabled: true, attrs: { "data-usage-enabled": "", "aria-labelledby": "usage-toggle" } }),
    }) })}
    <div data-usage-body><p class="mw-loading" role="status">${t("workbench.settings-usage.loading")}</p></div>
    <dialog class="mw-dialog usage-editor" data-slot="dialog" aria-labelledby="usage-model">
      <form data-usage-form>
        <h2 id="usage-model"></h2>
        <p class="settings-muted">${t("workbench.model-price.per-million")}</p>
        ${renderPriceFields()}
        <p class="settings-muted">${t("workbench.model-price.explain")}</p>
        <div role="alert" data-usage-price-error></div>
        <footer><button type="button" class="mw-btn mw-btn--ghost" data-usage-cancel>${t("common.control.cancel")}</button>
        <button type="submit" class="mw-btn mw-btn--primary">${t("common.control.save")}</button></footer>
      </form>
    </dialog>
  </section>`;
}
