/** The Coding settings frame's MCP form. */
export const CODING_SETTINGS_STYLES = `
  .coding-settings details { margin-block: 12px; }
  .coding-settings summary { cursor: pointer; overflow-wrap: anywhere; }
  .coding-settings .mw-select { max-width: 100%; }
  .coding-settings .coding-mcp-fields:not([hidden]) { display: grid; gap: 12px; }
`;

import type { UiPageData } from "@molis-ai/molis-work-plugin-sdk";
import { escapeHtml, renderButton, renderSettingRow, renderSettingsOverview, renderSettingsSection, renderSwitch, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { CODING_PLUGIN_ID } from "../../contract.js";

type Connection = { readonly connection_id: string; readonly display_name: string; readonly mcp_endpoint?: string };

export function renderCodingSettings({ settings, data }: UiPageData) {
  if (!settings?.project) throw new Error("Missing project settings");
  const { project } = settings;
  const connections = (data as { mcp_connections?: readonly Connection[] } | undefined)?.mcp_connections ?? [];
  return `<section class="settings-document coding-settings" data-coding-settings>
    <style>${CODING_SETTINGS_STYLES}</style>
    ${renderSettingsOverview(settings)}
    ${renderSettingsSection({ title: uiText.text("coding.settings.look.title"), attrs: { "aria-label": uiText.text("coding.settings.look.title") }, body: renderSettingRow({ name: uiText.text("coding.look.each-time"), hint: uiText.text("coding.settings.look.hint"), label: true,
      control: renderSwitch({ checked: true, disabled: true, attrs: { "data-coding-look-setting": "" } }) }) + `<p class="mw-settings-section__note" role="status" data-coding-look-status></p>` })}
    <div data-coding-mcp-settings data-prefix="${escapeHtml(project.href)}">
      ${renderSettingsSection({ title: uiText.text("coding.settings.mcp.title"), attrs: { "aria-label": uiText.text("coding.settings.mcp.title") }, body: `${renderSettingRow({
        name: uiText.text("coding.settings.project-line", { name: project.name }), nameAttrs: { "data-coding-project-line": true },
        hint: uiText.text("coding.settings.mcp.note"),
        control: `<a class="mw-btn mw-btn--secondary" href="/settings/${CODING_PLUGIN_ID}">${escapeHtml(uiText.text("coding.settings.switch-project"))}</a>`,
      })}<div class="mw-settings-section__block" data-mcp-servers></div>` })}
      ${renderSettingsSection({ title: uiText.text("coding.settings.mcp.add"), titleAttrs: { "data-mcp-form-title": true }, body: `<form data-mcp-config hidden class="mw-settings-section__block coding-mcp-fields">
          <label class="mw-field">${escapeHtml(uiText.text("coding.settings.mcp.name"))}<input class="mw-input" name="label" required aria-label="${escapeHtml(uiText.text("coding.settings.mcp.name-label"))}"></label>
          <label class="mw-field">${escapeHtml(uiText.text("coding.settings.mcp.transport"))}<select class="mw-select" name="transport" aria-label="${escapeHtml(uiText.text("coding.settings.mcp.transport-label"))}"><option value="http">${escapeHtml(uiText.text("coding.settings.mcp.transport.http"))}</option><option value="stdio">${escapeHtml(uiText.text("coding.settings.mcp.transport.stdio"))}</option></select></label>
          <div data-mcp-stdio class="coding-mcp-fields">
            <label class="mw-field">${escapeHtml(uiText.text("coding.settings.granted-workspace"))}<select class="mw-select" name="workspace" aria-label="${escapeHtml(uiText.text("coding.settings.mcp.workspace-label"))}"></select></label>
            <label class="mw-field">${escapeHtml(uiText.text("coding.settings.mcp.executable"))}<input class="mw-input" name="executable" aria-label="${escapeHtml(uiText.text("coding.settings.mcp.executable-label"))}"></label>
            <label class="mw-field">${escapeHtml(uiText.text("coding.settings.mcp.argv"))}<textarea class="mw-textarea" name="argv" aria-label="${escapeHtml(uiText.text("coding.settings.mcp.argv-label"))}">[]</textarea></label>
            <p>${escapeHtml(uiText.text("coding.settings.mcp.stdio-note"))}</p>
          </div>
          <div data-mcp-http class="coding-mcp-fields" hidden>
            <label class="mw-field">${escapeHtml(uiText.text("coding.settings.mcp.endpoint"))}<input class="mw-input" name="endpoint" aria-label="${escapeHtml(uiText.text("coding.settings.mcp.endpoint-label"))}" placeholder="https://example.com/mcp"></label>
            <label class="mw-field">${escapeHtml(uiText.text("coding.settings.mcp.auth"))}<select class="mw-select" name="auth" aria-label="${escapeHtml(uiText.text("coding.settings.mcp.auth-label"))}"><option value="none">${escapeHtml(uiText.text("coding.settings.mcp.auth.none"))}</option><option value="connection">${escapeHtml(uiText.text("coding.settings.mcp.auth.connection"))}</option><option value="keep-existing">${escapeHtml(uiText.text("coding.settings.mcp.auth.keep"))}</option></select></label>
            <label class="mw-field">${escapeHtml(uiText.text("coding.settings.mcp.account"))}<select class="mw-select" name="auth_connection_id" aria-label="${escapeHtml(uiText.text("coding.settings.mcp.account-label"))}"><option value="">${escapeHtml(uiText.text("coding.settings.mcp.choose-connection"))}</option>${connections.map(connection => `<option value="${escapeHtml(connection.connection_id)}"${connection.mcp_endpoint ? ` data-mcp-endpoint="${escapeHtml(connection.mcp_endpoint)}"` : ""}>${escapeHtml(connection.display_name)}</option>`).join("")}</select></label><p>${escapeHtml(uiText.text("coding.settings.mcp.http-note"))}</p><a href="/settings/connections">${escapeHtml(uiText.text("coding.settings.mcp.connections"))}</a>
          </div>
          <label class="mw-field">${escapeHtml(uiText.text("coding.settings.mcp.connect-wait"))}<select class="mw-select" name="connect_timeout_ms">${[10, 30, 60].map(seconds => `<option value="${seconds * 1000}">${escapeHtml(uiText.text("coding.settings.mcp.wait-seconds", { count: seconds }))}</option>`).join("")}</select></label>
          <label class="mw-field">${escapeHtml(uiText.text("coding.settings.mcp.idle-wait"))}<select class="mw-select" name="idle_timeout_ms">${[1, 5, 15].map(minutes => `<option value="${minutes * 60_000}"${minutes === 5 ? " selected" : ""}>${escapeHtml(uiText.text("coding.settings.mcp.wait-minutes", { count: minutes }))}</option>`).join("")}</select></label>
          <label class="mw-check-row"><input class="mw-check" type="checkbox" name="enabled" checked>${escapeHtml(uiText.text("coding.settings.mcp.enabled"))}</label>
          <div>${renderButton({label:uiText.text("coding.settings.mcp.save"),type:"submit"})} ${renderButton({label:uiText.text("coding.settings.mcp.reset"),variant:"ghost",attrs:{"data-mcp-reset":""}})}</div>
        </form><p class="mw-settings-section__note" role="status" data-mcp-status>${escapeHtml(uiText.text("coding.settings.mcp.loading"))}</p>` })}
    </div>
  </section>`;
}
