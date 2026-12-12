import { t as uiText, escapeHtml, renderButton, renderSettingRow, renderSettingsSection, renderSwitch } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MolisWorkSettingsView } from "./settings-view.js";

/**
 * 运行 (specs/proactive-assistant/resident-runtime-design.md §5): whether the desktop opens at login and whether Molis Work keeps running
 * with the window closed. Both are the desktop's own (the system's login items, `config/desktop.json`), read and changed through its native
 * commands, so the section stays hidden until the page program finds them (`molisWorkBindUpdateSettings`): a page fetched into the
 * settings area carries no desktop marker, and a browser has no such switches at all.
 */
function runningSection(): string {
  const toggle = (key: "launch_at_login" | "keep_running", title: string, description: string) => renderSettingRow({
    name: uiText.text(title), nameAttrs: { id: `running-${key}` }, hint: uiText.text(description), label: true,
    control: renderSwitch({ disabled: true, attrs: { "data-running-setting": key, "aria-labelledby": `running-${key}` } }),
  });
  return renderSettingsSection({
    title: uiText.text("workbench.settings-running.title"), className: "settings-section", attrs: { "data-running-switches": true, hidden: true },
    body: toggle("launch_at_login", "workbench.settings-running.launch-at-login", "workbench.settings-running.launch-at-login-hint")
      + toggle("keep_running", "workbench.settings-running.keep-running", "workbench.settings-running.keep-running-hint")
      + `<p class="settings-form-error" role="alert" data-running-error hidden></p>`,
  });
}

/**
 * 设置 › 运行与更新 (运行 folded in by batch 113): the desktop's two running switches and the version in use. There is no way back to an
 * earlier version: the Home has no upgrade or rollback engine (zero migration, decision 70).
 */
export function renderUpdateSettings(view: MolisWorkSettingsView): string {
  const current = view.diagnostics.version ?? uiText.text("workbench.settings-update.unknown-version");
  const version = renderSettingsSection({ className: "settings-section", attrs: { "aria-label": uiText.text("workbench.settings-update.version") },
    body: renderSettingRow({ name: uiText.text("workbench.settings-update.current-version"), hint: "Molis Work", control: `<span class="setting-number">${escapeHtml(current)}</span>` }) });
  return `<section class="settings-document" aria-labelledby="settings-title" data-update-settings>
    <header class="settings-heading"><div class="settings-heading-title"><h1 id="settings-title" tabindex="-1">${uiText("workbench.settings-sections.running-and-updates")}</h1></div></header>
    <div hidden data-running-open>${renderButton({ label: uiText.text("workbench.settings-running.open"), variant: "secondary", size: "sm" })}</div>
    ${runningSection()}${version}
  </section>`;
}
