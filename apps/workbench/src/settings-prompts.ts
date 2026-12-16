import { icon, renderNote, renderObjectRow, renderSettingsSection, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentDisplayModel } from "./settings-view.js";
import { scriptJson } from "./plugin-directory.js";
/**
 * 能力包 › 提示词: the prompts the system and each Plugin give the AI that a person may edit, with their edits. One textarea edits
 * the whole prompt; saving takes effect from the next turn and 恢复默认 brings the default back. The Host does not hand protected
 * prompts to this page at all. Editing changes the words a model reads; it never changes what a role may do.
 */
export function renderPromptSettings({ displayModel }: { displayModel?: AgentDisplayModel }): string {
  return `<section class="settings-document prompt-settings" aria-labelledby="settings-title" data-prompt-settings>
    <script type="application/json" data-agent-display-model="prompts">${scriptJson(displayModel ?? {})}</script>
    <header class="settings-heading"><div class="settings-heading-title"><h1 id="settings-title">${uiText("workbench.settings-prompts.prompts")}</h1></div>
      <p>${uiText("workbench.settings-prompts.instructions-system-plugins-give-model-characters-made-some")}</p></header>
    <div class="prompt-settings-tools">
      <div class="mw-toggle-group settings-segmented" role="group" aria-label="${uiText("workbench.settings-prompts.filter")}">
        <button class="mw-toggle" type="button" data-prompt-filter="all" aria-pressed="true">${uiText("workbench.settings-prompts.all")}</button>
        <button class="mw-toggle" type="button" data-prompt-filter="edited" aria-pressed="false">${uiText("workbench.settings-prompts.edited")}</button>
      </div>
      <input class="mw-input prompt-settings-search" type="search" data-prompt-search placeholder="${uiText("workbench.settings-prompts.search-name-purpose-text")}" aria-label="${uiText("workbench.settings-prompts.search-prompts")}">
    </div>
    <div class="prompt-settings-body" data-prompt-body aria-live="polite"><p class="settings-muted mw-loading">${uiText("workbench.settings-prompts.loading")}</p></div>
    <template data-prompt-row-template>${renderObjectRow({ name: "", icon: "text", className: "prompt-row" })}</template>
    <template data-prompt-sync-note>${renderNote({ text: "", tone: "warning" })}</template>
    <template data-prompt-group="system">${renderSettingsSection({ title: uiText("workbench.settings-prompts.group-system"), body: "", className: "prompt-group" })}</template>
    <template data-prompt-group="plugin">${renderSettingsSection({ title: uiText("workbench.settings-prompts.group-plugins"), body: "", className: "prompt-group" })}</template>
    <p class="prompt-settings-foot" role="note">${icon("info")}<span>${uiText("workbench.settings-prompts.editing-these-texts-never-changes-any-permission-which")}</span></p>
  </section>`;
}
