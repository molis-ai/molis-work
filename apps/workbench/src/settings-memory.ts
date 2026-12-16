import { renderMemoryPreferences } from "./settings-memory-preferences.js";
import { escapeHtml, t as uiText, renderListToolbar, renderSettingRow, renderSettingsSection } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readFileSync } from "node:fs";

const attributeJson = (value: unknown): string => escapeHtml(JSON.stringify(value));
/**
 * The memory settings page (specs/archive/memory-system §10): 个人 → 记忆 in the global settings, and 项目记忆 in a project's
 * settings. Both are the same page in a different scope; everything it shows and changes goes through `/api/memory/*`,
 * which invokes the shared directory's `memory.*` actions as the person.
 */
export function renderMemorySettings({ scope, projectId, projects = [] }: { scope: "personal" | "project"; projectId: string | null;
  /** On the personal page: the partitions a memory can be moved into, the personal space included (the move itself goes through that partition's own route). */
  projects?: readonly { project_id: string; display_name: string }[] }): string {
  const personal = scope === "personal";
  const title = personal ? uiText.text("workbench.settings-memory.memory") : uiText.text("workbench.settings-memory.project-memory");
  const lead = personal
    ? uiText.text("workbench.settings-memory.preferences-habits-used-assistant-agent-work-plugins-interface")
    : uiText.text("workbench.settings-memory.project-s-conventions-background-lessons-used-only-project");
  return `<section class="settings-document memory-settings" aria-labelledby="memory-title" data-memory-settings data-memory-scope="${scope}" data-project="${projectId ?? ""}"${personal && projects.length ? ` data-memory-projects="${attributeJson(projects.map(({ project_id, display_name }) => ({ project_id, display_name })))}"` : ""}>
    <header class="settings-page-heading memory-heading"><h1 id="memory-title" data-memory-title>${title}</h1><p data-memory-intro>${lead}</p>
      <p class="settings-muted" data-memory-session-owner hidden></p>
      <p class="memory-summary" data-memory-summary aria-live="polite">${uiText("workbench.settings-memory.loading")}</p></header>
    <p class="settings-form-error" data-memory-error role="alert" hidden></p>
    ${renderSettingsSection({ title: uiText.text("workbench.settings-memory.operations-waiting-retry"), id: "memory-retries-title", attrs: { "data-memory-retries": true, hidden: true },
      body: `      <p class="mw-settings-section__note">${uiText("workbench.settings-memory.resume-unfinished")}</p>
      <ul class="memory-list" data-memory-retry-list></ul>` })}
    ${renderSettingsSection({ title: uiText.text("workbench.settings-memory.recent-changes"), id: "memory-changes-title", className: "memory-changes", attrs: { "data-memory-changes-section": true, hidden: true },
      body: `      <ul class="memory-change-list" data-memory-changes></ul>` })}
    ${renderSettingsSection({ title: uiText.text("workbench.settings-memory.waiting"), id: "memory-candidates-title", className: "memory-candidates", attrs: { "data-memory-candidates-section": true, hidden: true },
      body: `      <p class="mw-settings-section__note">${uiText("workbench.settings-memory.suggested-work-how-use-interface-held-back-write")}</p>
      <ul class="memory-list" data-memory-candidates></ul>` })}
    ${renderSettingsSection({ title: personal ? uiText.text("workbench.settings-memory.my-memories") : uiText.text("workbench.settings-memory.project-s-memories"), id: "memory-items-title", className: "memory-items",
      lead: renderListToolbar({ label: uiText.text("workbench.settings-memory.filter-memories"),
        search: `<input class="mw-input memory-search" type="search" data-memory-filter="query" placeholder="${uiText("workbench.settings-memory.search-memories")}" aria-label="${uiText("workbench.settings-memory.search-memories")}">`,
        filters: `<select class="mw-select" data-memory-filter="scene" aria-label="${uiText("workbench.settings-memory.scene")}"><option value="">${uiText("workbench.settings-memory.all-scenes")}</option><option value="assistant">${uiText("workbench.settings-memory.assistant")}</option><option value="common">${uiText("workbench.settings-memory.common")}</option><option value="unclassified">${uiText("workbench.settings-memory.unclassified")}</option></select><select class="mw-select" data-memory-filter="state" aria-label="${uiText("workbench.settings-memory.state")}"><option value="">${uiText("workbench.settings-memory.all-states")}</option><option value="active">${uiText("workbench.settings-memory.active")}</option><option value="disabled">${uiText("workbench.settings-memory.state-disabled")}</option></select>`,
        more: { label: uiText.text("workbench.settings-memory.more-filters"), body: `<select class="mw-select" data-memory-filter="kind" aria-label="${uiText("workbench.settings-memory.kind")}"><option value="">${uiText("workbench.settings-memory.all-kinds")}</option><option value="preference">${uiText("workbench.settings-memory.preference")}</option><option value="convention">${uiText("workbench.settings-memory.convention")}</option><option value="fact">${uiText("workbench.settings-memory.background-fact")}</option><option value="experience">${uiText("workbench.settings-memory.lesson")}</option><option value="habit">${uiText("workbench.settings-memory.habit")}</option><option value="project-decision">${uiText("workbench.settings-memory.project-decision")}</option></select><select class="mw-select" data-memory-filter="lifecycle" aria-label="${uiText("workbench.settings-memory.retention")}"><option value="">${uiText("workbench.settings-memory.all-retention-types")}</option><option value="long-term">${uiText("workbench.settings-memory.long-term")}</option><option value="short-term">${uiText("workbench.settings-memory.short-term")}</option><option value="session">${uiText("workbench.settings-memory.within-session")}</option></select><select class="mw-select" data-memory-filter="source" aria-label="${uiText("workbench.settings-memory.source")}"><option value="">${uiText("workbench.settings-memory.all-sources")}</option><option value="said">${uiText("workbench.settings-memory.said")}</option><option value="accepted">${uiText("workbench.settings-memory.accepted")}</option><option value="auto">${uiText("workbench.settings-memory.kept-automatically")}</option><option value="manual">${uiText("workbench.settings-memory.added")}</option><option value="imported">${uiText("workbench.settings-memory.imported")}</option><option value="plugin">${uiText("workbench.settings-memory.kept-plugin")}</option></select><select class="mw-select" data-memory-filter="expired" aria-label="${uiText("workbench.settings-memory.expiry-state")}"><option value="">${uiText("workbench.settings-memory.all-expiry-states")}</option><option value="true">${uiText("workbench.settings-memory.expired-2")}</option><option value="false">${uiText("workbench.settings-memory.not-expired")}</option></select>` },
        end: `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-memory-add>${uiText("workbench.settings-memory.add")}</button>` }),
      body: `      <div class="memory-toolbar" data-memory-batch>
        <span class="settings-muted" data-memory-selected aria-live="polite"></span>
        <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-memory-batch-action="disable" disabled>${uiText("workbench.settings-memory.disable-selected")}</button>
        <button type="button" class="mw-btn mw-btn--danger-outline mw-btn--sm" data-memory-batch-action="remove" disabled>${uiText("workbench.settings-memory.forget-selected")}</button>
        <button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-memory-selection-reset>${uiText("workbench.settings-memory.clear-selection")}</button>
      </div>
      <ul class="memory-list" data-memory-batch-results aria-live="polite" hidden></ul>
      <div class="memory-editor-slot" data-memory-new hidden></div>
      <ul class="memory-list" data-memory-list><li class="settings-muted">${uiText("workbench.settings-memory.loading")}</li></ul>
      <nav class="memory-toolbar" aria-label="${uiText("workbench.settings-memory.pages")}">
        <button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-memory-previous disabled>${uiText("workbench.settings-memory.previous-page")}</button>
        <button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-memory-next disabled>${uiText("workbench.settings-memory.next-page")}</button>
        <button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-memory-reload>${uiText("workbench.settings-memory.reload")}</button>
        <span class="settings-muted" data-memory-page-status aria-live="polite"></span>
      </nav>` })}
    ${renderMemoryPreferences(personal)}
    ${renderSettingsSection({ title: uiText.text("workbench.settings-memory.tidying-data"), id: "memory-data-title", className: "memory-data",
      body: `      <div data-memory-pairs-section>${renderSettingRow({ name: uiText.text("workbench.settings-memory.possible-duplicates-conflicts"), nameAttrs: { id: "memory-pairs-title" }, hint: uiText.text("workbench.settings-memory.pairs-found-while-tidying-keep-one-other-switched"), control: `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-memory-pairs-read>${uiText("workbench.settings-memory.review-possible-duplicates-conflicts")}</button>` })}
        <ul class="memory-list" data-memory-pairs></ul></div>
      ${renderSettingRow({ name: uiText.text("workbench.settings-memory.tidying"), hint: uiText.text("workbench.settings-memory.once-day-expired-long-unused-ones-switched-off"), hintAttrs: { "data-memory-upkeep": true }, control: `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-memory-upkeep-run>${uiText("workbench.settings-memory.tidy-now")}</button>` })}
      ${renderSettingRow({ name: uiText.text("workbench.settings-memory.export"), hint: uiText.text("workbench.settings-memory.download-memory-package-keys-local-paths-taken-out"), control: `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-memory-export>${uiText("workbench.settings-memory.export")}</button>` })}
      ${renderSettingRow({ name: uiText.text("workbench.settings-memory.imported"), hint: uiText.text("workbench.settings-memory.choose-memory-package-what-already-kept-skipped-damaged"), control: `<label class="mw-btn mw-btn--secondary mw-btn--sm memory-import">${uiText("workbench.settings-memory.imported")}<input type="file" accept="application/json,.json" data-memory-import hidden></label>` })}
      ${renderSettingRow({ name: personal ? uiText.text("workbench.settings-memory.clear-personal-memories") : uiText.text("workbench.settings-memory.clear-project-s-memories"), nameAttrs: { "data-memory-clear-title": true }, control: `<button class="mw-btn mw-btn--danger-outline mw-btn--sm" type="button" data-memory-clear>${uiText("workbench.settings-memory.clear")}</button>` })}
      <p class="settings-muted" data-memory-clear-status aria-live="polite" hidden></p>` })}
    ${personal ? `<p class="settings-muted memory-rules-note">${uiText("workbench.settings-memory.interaction-rules-such-dont-interrupt-while-i-write")} <a href="/settings/assistant">${uiText("workbench.settings-memory.assistant-settings")}</a></p>` : ""}
  </section>`;
}

// Settings documents carry only the loader. The Host serves the program on the first memory page.
export const MEMORY_SETTINGS_CLIENT_SCRIPT = readFileSync(new URL("../dist/settings-memory-loader.js", import.meta.url), "utf8").trim();

let client: string | undefined;
export function renderMolisWorkMemorySettingsClientScript(): string {
  return client ??= readFileSync(new URL("../dist/settings-memory-client.js", import.meta.url), "utf8").trim();
}
