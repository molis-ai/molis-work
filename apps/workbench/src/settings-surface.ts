import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { escapeHtml, renderSettingsSection, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderPlatformFrameSurface, renderPluginFrameSurface } from "./plugin-frame.js";
import type { MolisWorkSettingsView, SettingsNotice } from "./settings-view.js";
import { renderPlatformSettingsContribution } from "./ui-composition.js";

function settingsNotice(notice: SettingsNotice, projectId?: string) {
  const { plugin_id, label, state } = notice;
  if (state === "enable") return renderSettingsSection({
    attrs: {
      "data-settings-plugin-disabled": true,
      "data-plugin-id": plugin_id,
      "data-project-id": notice.project_id,
      "data-expected-revision": notice.revision,
    },
    body: `<div class="mw-settings-section__block">
      <p class="mw-settings-section__note" role="status" data-settings-plugin-enable-status>${t("workbench.settings.plugin-not-enabled", { name: label })}</p>
      <button type="button" class="mw-btn mw-btn--secondary" data-settings-plugin-enable>${t("workbench.settings.plugin-enable", { name: label })}</button>
    </div>`,
  });
  const status = state === "blocked" ? t.text("workbench.unavailable-plugin-stage.blocked")
    : state === "failed" ? t.text("workbench.unavailable-plugin-stage.failed-start") : null;
  const detail = status
    ? `<p class="mw-settings-section__note" data-project-plugin-status>${t("workbench.unavailable-plugin-stage.status-status", { status })}${notice.code ? ` <code>${escapeHtml(notice.code)}</code>` : ""}</p>`
    : "";
  const note = state === "disabled" && projectId
    ? t("workbench.settings.plugin-not-enabled", { name: label })
    : t("workbench.unavailable-plugin-stage.check-plugin-status-then-reopen");
  const href = `/projects/${encodeURIComponent(projectId || PERSONAL_SPACE_PROJECT_ID)}/settings/plugins`;
  return renderSettingsSection({
    title: t.text("workbench.unavailable-plugin-stage.plugin-unavailable", { plugin: label }),
    attrs: { "data-settings-plugin-status": state, "data-plugin-id": plugin_id },
    body: `<div class="mw-settings-section__block" role="${status ? "alert" : "status"}">
      <p class="mw-settings-section__note">${note}</p>
      ${detail}
      <a class="mw-btn mw-btn--secondary" href="${escapeHtml(href)}">${t("workbench.unavailable-plugin-stage.view-plugin-status")}</a>
    </div>`,
  });
}

export function renderSettingsSurface(view: MolisWorkSettingsView): string {
  const frame = view.settings_frame;
  const notice = view.settings_notice ? settingsNotice(view.settings_notice, view.context_project?.project_id) : "";
  if (!frame) return notice;
  const { surface } = frame;
  if ("source" in frame) return renderPluginFrameSurface(surface, frame.source) + notice;
  const content = renderPlatformSettingsContribution(surface.mount.contribution_id, {
    ...frame.platform, primitives: { escape: escapeHtml, text: t.text },
  });
  return renderPlatformFrameSurface(surface, content);
}
