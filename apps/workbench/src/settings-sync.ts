import { readFileSync } from "node:fs";
import { renderButton, renderSettingRow, renderSettingsSection, renderSwitch, t } from "@molis-ai/molis-work-plugin-sdk/ui";

export function renderSyncSettings(_L: (text: string) => string): string {
  const device = renderSettingsSection({
    title: t.text("workbench.settings-sync.device-cloud"),
    body: renderSettingRow({
      name: t.text("workbench.settings-sync.automatic-sync-device"), label: true,
      hint: t.text("workbench.settings-sync.only-affects-device-sync-now-remains-available-when"),
      control: renderSwitch({ attrs: { "data-sync-automatic": true, "aria-label": t.text("workbench.settings-sync.automatic-sync-device") } }),
    }) + renderSettingRow({
      name: t.text("workbench.settings-sync.capacity"), attrs: { "data-sync-quota-details": true },
      fold: { label: t.text("workbench.settings-sync.quota-details"), labelAttrs: { "data-sync-quota": true }, body: "<dl data-sync-quota-rows></dl>" },
    }),
  });
  const content = renderSettingsSection({
    title: t.text("workbench.settings-sync.content-sync"),
    action: `<div data-sync-draft hidden><span role="status">${t("workbench.settings-sync.unsaved")}</span>
      ${renderButton({ label: t.text("workbench.settings-sync.save-sync-settings"), type: "submit", variant: "secondary" })}</div>`,
    body: '<div data-sync-fields></div>',
  });
  const tool = (name: string, hint: string, hook: string, copy = false) => renderSettingRow({
    name, hint, attrs: copy ? { "data-sync-copy-row": true, hidden: true } : {},
    control: renderButton({ label: t.text("common.control.open"), variant: "secondary", attrs: { [hook]: true, "aria-label": name, hidden: copy } }),
  });
  const recovery = renderSettingsSection({
    title: t.text("workbench.settings-sync.recovery"), attrs: { "data-sync-tools": true, hidden: true },
    body: renderSettingRow({ name: t.text("workbench.settings-sync.retained-versions"), attrs: { "data-sync-history": true },
      fold: { label: t.text("common.control.open"), body: "<div data-sync-versions></div>" } })
      + tool(t.text("workbench.settings-sync.trash"), t.text("workbench.settings-sync.trash-hint"), "data-sync-trash")
      + tool(t.text("workbench.settings-sync.project-recycle-bin"), t.text("workbench.settings-sync.projects-hint"), "data-sync-projects")
      + tool(t.text("workbench.settings-sync.copy-local-projects"), t.text("workbench.settings-sync.copy-hint"), "data-sync-copy-local", true),
  });
  return `<section class="settings-document" data-sync-settings aria-labelledby="settings-title">
    <header class="settings-heading"><h1 id="settings-title">${t("workbench.settings-sync.sync")}</h1></header>
    <div class="sync-overview">
      <div><strong data-sync-status role="status" class="mw-loading">${t("workbench.settings-sync.loading")}</strong>
        <div data-sync-identity class="settings-muted"></div></div>
      <div data-sync-account></div>
      <div data-sync-actions hidden>
        ${renderButton({ label: t.text("workbench.settings-sync.reload"), variant: "ghost", attrs: { "data-sync-reload": true } })}
        ${renderButton({ label: t.text("workbench.settings-sync.sync-now"), variant: "primary", attrs: { "data-sync-run": true } })}
      </div>
    </div>
    <p class="settings-form-error" data-sync-error role="alert" hidden></p>
    ${renderButton({ label: t.text("common.control.retry"), variant: "secondary", attrs: { "data-sync-retry": true, hidden: true } })}
    <div data-sync-conflicts></div>
    <form data-sync-form hidden>${device}${content}
      <p class="settings-muted">${t("workbench.settings-sync.choose-what-sync-personal-space-turning-sync-off")}</p>
    </form>
    ${recovery}
  </section>`;
}

export const SYNC_SETTINGS_CLIENT_SCRIPT = readFileSync(new URL("../dist/settings-sync-loader.js", import.meta.url), "utf8").trim();
