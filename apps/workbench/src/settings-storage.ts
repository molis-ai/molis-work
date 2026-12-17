import { escapeHtml, renderSkeleton, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";

/**
 * 设置 › 存储占用 (batch 111-3a). Nothing is measured to draw it: its program (`browser/settings/storage/entry.ts`), loaded with the page, asks for
 * the sizes when the page is on screen. It frees nothing itself and only says where that is done.
 */
export function renderStorageSettings(projectId: string | null): string {
  const pluginsHref = `/projects/${encodeURIComponent(projectId ?? PERSONAL_SPACE_PROJECT_ID)}/settings/plugins`;
  const by = (view: "space" | "plugin", label: string) => `<button type="button" aria-pressed="${view === "space"}" data-storage-by="${view}">${label}</button>`;
  return `<section class="settings-document storage-page" data-storage-settings aria-labelledby="settings-title">
    <header class="settings-heading"><h1 id="settings-title">${uiText("workbench.settings-storage.title")}</h1></header>
    <div class="storage-head">
      <p role="status"><strong data-storage-total></strong><span class="settings-muted mw-loading" data-storage-measuring>${uiText("workbench.settings-storage.measuring")}</span></p>
      <div class="mw-toggle-group settings-segmented" role="group" aria-label="${uiText("workbench.settings-storage.view")}" data-storage-views hidden>${
        by("space", uiText("workbench.settings-storage.by-space"))}${by("plugin", uiText("workbench.settings-storage.by-plugin"))}</div>
    </div>
    <p class="settings-form-error" role="alert" data-storage-error hidden></p>
    <button type="button" class="mw-btn mw-btn--secondary" data-storage-measure data-storage-retry hidden>${uiText("common.control.retry")}</button>
    <ul class="storage-rows" data-storage-rows aria-busy="true">${["100%", "62%", "40%"].map(width => `<li class="storage-waiting" style="width:${width}">${renderSkeleton()}</li>`).join("")}</ul>
    <p class="storage-note">${uiText("workbench.settings-storage.what-counts")}</p>
    <p class="storage-note">${uiText("workbench.settings-storage.free-up")} <a href="${escapeHtml(pluginsHref)}">${uiText("workbench.settings-storage.uninstall-plugins")}</a> <a href="/settings/projects">${uiText("workbench.settings-storage.delete-projects")}</a></p>
  </section>`;
}
