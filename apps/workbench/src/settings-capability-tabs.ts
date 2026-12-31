import { t as uiText, renderSelect, renderSettingRow, renderSettingsSection, renderSwitch, escapeHtml, icon, renderButton, t, renderNote } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readFileSync } from "node:fs";
import { renderDetailTrail } from "@molis-ai/molis-work-design-system/capability-pack";
import { CHARACTER_IMPORT_RUNTIMES } from "@molis-ai/molis-work-contracts/modules/characters";
import { objectLink } from "@molis-ai/molis-work-contracts/platform/object-link";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { ANCHORED_MENU_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import { scriptJson } from "./plugin-directory.js";
import type { WebSettingsProject, AgentDisplayModel } from "./settings-view.js";

/**
 * 「设置 › 记忆」 (116-3, decision 122): how memories come about, who may use them, and taking them along or out. The memories themselves are on
 * the 「记忆」 page. A project's settings hold the same switches for that project, and what is taken along or out is that project's.
 */
export function renderMemorySettings({ scope, projectId, projects }: { scope: "personal" | "project"; projectId: string | null;
  /** The person's projects a memory can be used in. The personal space is a choice of its own. */
  projects: readonly { project_id: string; display_name: string }[] }): string {
  const personal = scope === "personal", { text } = uiText;
  const choices = projects.filter((project) => project.project_id !== PERSONAL_SPACE_PROJECT_ID).map(({ project_id, display_name }) => ({ project_id, display_name }));
  // The switches wait, disabled, for the page to read what is stored.
  const pref = (key: "auto" | "learn_from_ui" | "auto_merge", name: string, hint: string) =>
    renderSettingRow({ name, hint, label: true, control: renderSwitch({ disabled: true, attrs: { "data-memory-pref": key, "aria-label": name } }) });
  const button = (label: string, attrs: Record<string, string>, variant: "secondary" | "danger-outline" = "secondary") => renderButton({ label, variant, size: "sm", attrs });
  return `<section class="settings-document memory-settings" aria-labelledby="memory-title" data-memory-settings data-memory-scope="${scope}" data-project="${escapeHtml(projectId ?? "")}" data-memory-projects="${escapeHtml(JSON.stringify(choices))}">
    <header class="settings-page-heading"><h1 id="memory-title">${escapeHtml(text(personal ? "workbench.settings-memory.memory" : "workbench.settings-memory.project-memory"))}</h1><p>${escapeHtml(text(personal ? "workbench.settings-memory.lead" : "workbench.settings-memory.project-lead"))}</p></header>
    ${renderSettingRow({ name: text("workbench.settings-memory.open"), hint: text("workbench.settings-memory.open-hint"),
        control: renderButton({ label: text("workbench.settings-memory.open-it"), size: "sm", variant: "secondary", href: objectLink(projectId ?? PERSONAL_SPACE_PROJECT_ID, { surface: "memory" }), attrs: { "data-work-surface-link": "memory" } }) })}
    <p class="settings-form-error" data-memory-error role="alert" hidden></p>
    ${renderSettingsSection({ title: text("workbench.settings-memory.how"), id: "memory-how-title", body: `
      ${pref("auto", text("workbench.settings-memory.by-itself"), text("workbench.settings-memory.by-itself-hint"))}
      ${pref("learn_from_ui", text("workbench.settings-memory.from-changes"), text("workbench.settings-memory.from-changes-hint"))}
      ${pref("auto_merge", text("workbench.settings-memory.tidy"), text("workbench.settings-memory.tidy-hint"))}
      ${personal ? renderSettingRow({ name: text("workbench.settings-memory.nightly-calls"), hint: text("workbench.settings-memory.nightly-calls-hint"), label: true,
        control: renderSelect({ disabled: true, attrs: { "data-memory-nightly": true, "aria-label": text("workbench.settings-memory.nightly-calls") }, optionsHtml: `<option value="">${uiText("workbench.settings-memory.nightly-any")}</option>` }) }) : ""}
      ${personal ? "" : renderSettingRow({ name: text("workbench.settings-memory.follow"), hint: "", hintAttrs: { "data-memory-source": true }, attrs: { "data-memory-follow": true, hidden: true }, control: button(text("workbench.settings-memory.follow-again"), { "data-memory-inherit": "" }) })}` })}
    ${renderSettingsSection({ title: text("workbench.settings-memory.who"), id: "memory-who-title",
      body: `<div data-memory-who aria-live="polite"><p class="settings-muted">${uiText("workbench.settings-memory.loading")}</p></div><p class="mw-settings-section__note">${uiText("workbench.settings-memory.who-note")}</p>` })}
    ${renderSettingsSection({ title: text("workbench.settings-memory.take"), id: "memory-take-title", body: `
      <div data-memory-unfinished hidden>${renderSettingRow({ name: text("workbench.settings-memory.unfinished"), hint: "", hintAttrs: { "data-memory-unfinished-count": true }, control: button(text("workbench.settings-memory.unfinished-go-on"), { "data-memory-go-on": "" }) })}</div>
      ${renderSettingRow({ name: text("workbench.settings-memory.export"), hint: text("workbench.settings-memory.export-hint"), control: button(text("workbench.settings-memory.export"), { "data-memory-export": "" }) })}
      ${renderSettingRow({ name: text("workbench.settings-memory.import"), hint: text("workbench.settings-memory.import-hint"),
        control: `<label class="mw-btn mw-btn--secondary mw-btn--sm">${uiText("workbench.settings-memory.import-choose")}<input type="file" accept="application/json,.json" data-memory-import hidden></label>` })}
      <div class="memory-settings-more" data-memory-import-to hidden></div>
      ${renderSettingRow({ name: text(personal ? "workbench.settings-memory.forget-all" : "workbench.settings-memory.forget-project"), hint: text(personal ? "workbench.settings-memory.forget-all-hint" : "workbench.settings-memory.forget-project-hint"),
        control: button(text("workbench.settings-memory.forget-do"), { "data-memory-forget": "", "aria-expanded": "false" }, "danger-outline") })}
      <div class="memory-settings-more" data-memory-forget-sure hidden><p>${escapeHtml(text(personal ? "workbench.settings-memory.forget-all-sure" : "workbench.settings-memory.forget-project-sure"))}</p>
        <div>${renderButton({ label: text("workbench.settings-memory.forget-yes"), variant: "danger", size: "sm", attrs: { "data-memory-forget-yes": "" } })}${button(text("workbench.settings-memory.forget-no"), { "data-memory-forget-no": "" })}</div></div>` })}
  </section>`;
}

// Settings documents carry only the loader. The Host serves the program on the first memory page.
export const MEMORY_SETTINGS_CLIENT_SCRIPT = readFileSync(new URL("../dist/settings-memory-loader.js", import.meta.url), "utf8").trim();

const clientAssetCache = new Map<string, string>();
function cachedClientAsset(relPath: string): string {
  let cached = clientAssetCache.get(relPath);
  if (cached === undefined) {
    cached = readFileSync(new URL(relPath, import.meta.url), "utf8").trim();
    clientAssetCache.set(relPath, cached);
  }
  return cached;
}

export function renderMolisWorkMemorySettingsClientScript(): string {
  return cachedClientAsset("../dist/settings-memory-client.js");
}

/**
 * 08's Skill parts (docs/design/skill-packs): the three states, the facts, a package's Skills in an install review, choosing their states
 * after installing, importing from a local Agent, and one Skill's detail. The the skill directory page (settings-kit.ts) draws a Skill with
 * `detail`; the plugin install review with `preview` and `enable`.
 */
export const SKILL_SETTINGS_CLIENT_SCRIPT = readFileSync(new URL("../dist/settings-skills-client.js", import.meta.url), "utf8").trim();

/**
 * the skill directory in settings (specs/archive/capability-pack, decided scheme A in docs/design/capability-pack): the toolbar is drawn here, the
 * rest by the page's own program (`src/browser/kit/`), which reads `kit.catalog.list` through `/api/kit/*` as the person.
 */

const DIRECTORY_TITLES = {
  kit: "workbench.kit.title", tools: "workbench.context-toolbar.tools", mcp: "workbench.kit.mcp",
  scenes: "workbench.kit.scenes",
} as const;

export function renderKitSettings({ projectId, section = "kit" }: {
  projectId: string | null; section?: keyof typeof DIRECTORY_TITLES;
}): string {
  const readText = (key: string) => escapeHtml(t.text(key));
  const options = (pairs: [string, string][]) => pairs.map(([value, label]) => `<option value="${value}">${label}</option>`).join("");
  const skills = section === "kit", scenes = section === "scenes";
  const title = readText(DIRECTORY_TITLES[section]);
  const create = renderButton({ label: t.text("workbench.skill-authoring.new-skill"), variant: "primary", icon: "plus", attrs: { "data-kit-act": "skill-new" } });
  const filters = `<div class="kit-states" data-view-switch role="group" data-kit-group aria-label="${readText("workbench.kit.filter-state")}"></div>`;
  return `<section class="settings-document kit-settings" data-kit-settings data-project="${escapeHtml(projectId ?? "")}" data-kit-section="${section}" aria-label="${title}">
  ${skills ? `<template data-sk-import-sources>${CHARACTER_IMPORT_RUNTIMES.map(id => `<option value="${id}">${externalTool(id).display_name}</option>`).join("")}</template>` : ""}
  <div class="kit-toolbar">
    <header class="settings-page-heading"><h1 id="kit-heading">${title}</h1>${scenes ? "" : "<span data-kit-count></span>"}</header>
      <span class="kit-search">${icon("search")}<input class="mw-input" data-slot="input" type="search" data-kit-search placeholder="${readText("workbench.kit.search-placeholder")}" aria-label="${readText("workbench.kit.search-label")}"></span>
    ${projectId && skills ? `<select class="mw-select" data-slot="select" data-kit-kind aria-label="${readText("workbench.kit.filter-kind")}">${options([["skill", readText("workbench.settings-skills.skills")], ["role", readText("workbench.assistant-island.role")], ["prompt", readText("workbench.settings-renderer.prompts")], ["tool", readText("workbench.context-toolbar.tools")], ["mcp", readText("workbench.kit.mcp")]])}</select>` : ""}
    ${skills ? `<span class="kit-io">${create}
      <button type="button" class="mw-btn mw-btn--ghost" popovertarget="kit-import-menu" aria-label="${readText("workbench.kit.import-menu")}">${icon("more")}</button>
      <div class="mw-menu kit-import-menu" id="kit-import-menu" popover>
        <button type="button" class="mw-menu__item" data-kit-act="import">${icon("upload")}${readText("workbench.kit.import-file")}</button>
        <button type="button" class="mw-menu__item" data-kit-act="import-local">${icon("download")}${readText("workbench.kit.find-local-skills")}</button>
        <a class="mw-menu__item" href="/projects/${encodeURIComponent(projectId || "personal")}/settings/plugins">${icon("package")}${readText("workbench.kit.manage-plugin")}</a>
      </div><input type="file" accept=".json,application/json" data-kit-file hidden></span>` : ""}
  </div>
  ${scenes ? '<div data-kit-assignment hidden></div>' : ""}
  <div class="kit-tools"${scenes ? " hidden" : ""}>${filters}${scenes ? '<span class="kit-count" data-kit-count></span>' : ""}<span class="kit-spacer"></span>
    <a class="mw-btn mw-btn--ghost mw-btn--sm" href="/settings/library${projectId ? "?project=" + encodeURIComponent(projectId) : ""}" data-kit-all-capabilities>${icon("book")}<span>${readText("workbench.kit.all-capabilities")}</span></a>
    ${skills ? renderButton({ label: t.text("workbench.kit.batch"), variant: "ghost", size: "sm", icon: "check", attrs: { "data-kit-act": "batch" } }) : ""}</div>
  <div data-kit-notice hidden></div><div class="mw-form" data-kit-local-import hidden></div>
  <div data-kit-body></div>
</section>`;
}

/**
 * The page's program, bundled by esbuild into `dist/kit-client.js` and served once as `/assets/molis-work-kit.js` with the anchored
 * menu its export button opens. Only a page that shows the skill directory fetches it (the user's choice, 2026-11-10): the loader below
 * (`src/browser/kit/loader.ts`, bundled into `dist/kit-loader.js`) is all the other settings pages carry.
 */
let kitClient: string | null = null;
export function renderMolisWorkKitClientScript(): string {
  return kitClient ??= SKILL_SETTINGS_CLIENT_SCRIPT + `${ANCHORED_MENU_CLIENT_SCRIPT}\n${cachedClientAsset("./kit-client.js")}`;
}
export const KIT_SETTINGS_LOADER_SCRIPT = readFileSync(new URL("../dist/kit-loader.js", import.meta.url), "utf8").trim();

/**
 * 设置 › 评测 (63-2b, the approved sample in docs/design/whole-product/b-eval.js). The page is a frame its own program fills: that program and its
 * styles are fetched only by a page that shows it (`/assets/molis-work-evaluation.js`), and the shared stylesheet carries none of it.
 */
export function renderEvaluationSettings(options: { readonly draft: string | null; readonly models: readonly { readonly provider_id: string; readonly provider_name: string; readonly model_id: string; readonly default?: boolean }[] }): string {
  const draft = options.draft ? ` data-ev-draft="${escapeHtml(options.draft)}"` : "";
  return `<section class="settings-document ev-page" aria-labelledby="ev-title" data-evaluation-settings data-ev-models="${escapeHtml(scriptJson(options.models))}"${draft}>
    <header class="settings-page-heading"><h1 id="ev-title">${uiText("workbench.settings-evaluation.title")}</h1></header>
    <div class="ev-body" data-ev-body><p class="ev-sub mw-loading" role="status">${uiText("workbench.settings-evaluation.loading")}</p></div>
  </section>`;
}

export function renderMolisWorkEvaluationClientScript(): string {
  return cachedClientAsset("./evaluation-client.js");
}
export const EVALUATION_SETTINGS_LOADER_SCRIPT = readFileSync(new URL("../dist/evaluation-loader.js", import.meta.url), "utf8").trim();

export interface WorkRecordsSettingsOptions {
  readonly projects: readonly Pick<WebSettingsProject, "project_id" | "display_name">[];
}

export function renderWorkRecordsSettings(options: WorkRecordsSettingsOptions): string {
  const projectsJson = escapeHtml(scriptJson(options.projects.map((p) => ({ project_id: p.project_id, display_name: p.display_name }))));
  return `<section class="settings-document wr-page" aria-labelledby="wr-title" data-work-records-settings data-wr-projects="${projectsJson}">
    <header class="settings-page-heading">
      <h1 id="wr-title">${uiText("workbench.settings-work-records.title")}</h1>
      <p>${uiText("workbench.settings-work-records.subtitle")}</p>
    </header>
    <div class="mw-tabs" data-slot="tabs">
      <div class="mw-tabs__list" role="tablist" aria-label="${uiText("workbench.settings-work-records.title")}">
        <button type="button" class="mw-tabs__tab is-active" role="tab" id="wr-tab-scope" aria-controls="wr-panel" aria-selected="true" data-wr-tab="scope">${uiText("workbench.settings-work-records.tab-scope")}</button>
        <button type="button" class="mw-tabs__tab" role="tab" id="wr-tab-clean" aria-controls="wr-panel" aria-selected="false" data-wr-tab="clean">${uiText("workbench.settings-work-records.tab-clean")}</button>
        <button type="button" class="mw-tabs__tab" role="tab" id="wr-tab-space" aria-controls="wr-panel" aria-selected="false" data-wr-tab="space">${uiText("workbench.settings-work-records.tab-space")}</button>
        <button type="button" class="mw-tabs__tab" role="tab" id="wr-tab-gaps" aria-controls="wr-panel" aria-selected="false" data-wr-tab="gaps">${uiText("workbench.settings-work-records.tab-gaps")}</button>
      </div>
    </div>
    <div data-wr-error hidden></div>
    <div class="wr-block" id="wr-panel" role="tabpanel" aria-labelledby="wr-tab-scope" data-wr-panel>
      <p class="wr-sub mw-loading" role="status">${uiText("workbench.settings-work-records.loading")}</p>
    </div>
    <dialog class="mw-dialog" data-slot="dialog" aria-labelledby="wr-dlg-title" data-wr-dialog></dialog>
  </section>`;
}

export function renderMolisWorkWorkRecordsClientScript(): string {
  return cachedClientAsset("./work-records-client.js");
}
export const WORK_RECORDS_SETTINGS_LOADER_SCRIPT = readFileSync(new URL("../dist/work-records-loader.js", import.meta.url), "utf8").trim();

/**
 * 项目资料 in a project's settings (specs/project-knowledge §8.3): every piece the project's agents can find, how far its card
 * is organized, today's organizing allowance, and who read what. Everything it shows and changes goes through
 * `/projects/<id>/api/knowledge/*`, which invokes the shared directory's `knowledge.*` actions as the person.
 */
export function renderKnowledgeSettings({ projectId }: { readText(text: string): string; projectId: string }): string {
  const state = (value: string, label: string) => `<option value="${value}">${label}</option>`;
  return `<section class="settings-document knowledge-settings" aria-labelledby="knowledge-title" data-knowledge-settings data-project="${projectId}">
    <header class="settings-page-heading"><h1 id="knowledge-title">${uiText("workbench.settings-knowledge.project-knowledge")}</h1>
      <p>${uiText("workbench.settings-knowledge.everything-agents-project-can-find-read-project-s")}</p>
      <p class="knowledge-summary" data-knowledge-summary aria-live="polite">${uiText("workbench.settings-knowledge.loading")}</p></header>
    <p class="settings-form-error" data-knowledge-error role="alert" hidden></p>
    <p class="knowledge-model-note" data-knowledge-model hidden>${uiText("workbench.settings-knowledge.no-text-model-available-yet-pieces-can-still")}
      <span class="mw-failure-actions">${renderButton({ href: "/settings/models", label: uiText.text("workbench.settings-knowledge.set-up-model") })}</span>
    </p>
    ${renderSettingsSection({ title: uiText.text("workbench.settings-knowledge.today-s-organizing-allowance"), id: "knowledge-quota-title", className: "settings-section knowledge-quota", body: `
      <div class="knowledge-quota-row">
        <div class="knowledge-quota-copy"><span data-knowledge-quota-text>${uiText("workbench.settings-knowledge.loading")}</span>
          <div class="mw-progress knowledge-quota-bar" data-slot="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-label="${uiText("workbench.settings-knowledge.organizing-allowance-used-today")}"><span data-knowledge-quota-bar style="width:0%"></span></div></div>
        <button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-knowledge-confirm hidden>${uiText("workbench.settings-knowledge.allow-another-day-s-worth")}</button>
      </div>
      <p class="settings-muted" data-knowledge-quota-note hidden>${uiText("workbench.settings-knowledge.today-s-allowance-used-up-so-organizing-has")}</p>` })}
    ${renderSettingsSection({ title: uiText.text("workbench.settings-knowledge.all-pieces"), id: "knowledge-items-title", className: "settings-section knowledge-items",
      action: `<button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-knowledge-refresh>${uiText("workbench.side-panel-files.refresh-list")}</button> <button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-knowledge-organize-all hidden>${uiText("workbench.settings-knowledge.retry-unfinished")}</button>`,
      lead: `<div class="knowledge-toolbar" role="group" aria-label="${uiText("workbench.settings-knowledge.filter-pieces")}">
        <select class="mw-select" data-knowledge-filter="state" aria-label="${uiText("workbench.settings-knowledge.organizing-state")}">
          ${state("", uiText.text("workbench.settings-knowledge.all-states"))}${state("pending", uiText.text("workbench.settings-knowledge.waiting"))}${state("ready", uiText.text("workbench.settings-knowledge.organized"))}${state("listed", uiText.text("workbench.settings-knowledge.title-only"))}${state("failed", uiText.text("workbench.settings-knowledge.failed"))}${state("over_quota", uiText.text("workbench.settings-knowledge.over-allowance"))}${state("missing", uiText.text("workbench.settings-knowledge.not-present"))}${state("changed", uiText.text("workbench.settings-knowledge.new-suggestion"))}${state("excluded", uiText.text("workbench.settings-knowledge.kept-agents"))}
        </select>
        <input class="mw-input knowledge-search" type="search" data-knowledge-filter="query" placeholder="${uiText("workbench.settings-knowledge.filter-title-source-keyword")}" aria-label="${uiText("workbench.settings-knowledge.filter-title-source-keyword")}">
      </div>`,
      body: `<div class="knowledge-batch" data-knowledge-batch hidden role="group" aria-label="${uiText("workbench.settings-knowledge.bulk-actions")}">
        <span data-knowledge-batch-count></span>
        <button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-knowledge-batch-action="organize">${uiText("workbench.settings-knowledge.organize-again")}</button>
        <button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-knowledge-batch-action="exclude">${uiText("workbench.settings-knowledge.kept-agents")}</button>
        <button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-knowledge-batch-action="include">${uiText("workbench.settings-knowledge.give-back-agents")}</button>
        <button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-knowledge-batch-action="clear">${uiText("workbench.settings-knowledge.clear-selection")}</button>
      </div>
      <label class="knowledge-select-all"><input type="checkbox" data-knowledge-select-all>${uiText("workbench.settings-knowledge.select-all-listed-pieces")}</label>
      <ul class="knowledge-list" data-knowledge-list><li class="settings-muted">${uiText("workbench.settings-knowledge.loading")}</li></ul>
      <button class="mw-btn mw-btn--ghost mw-btn--sm knowledge-more" type="button" data-knowledge-more hidden>${uiText("workbench.settings-knowledge.show-more")}</button>` })}
    ${renderSettingsSection({ title: uiText.text("workbench.settings-knowledge.recently-read"), id: "knowledge-receipts-title", className: "settings-section knowledge-receipts",
      body: `<ul class="knowledge-receipt-list" data-knowledge-receipts><li class="settings-muted">${uiText("workbench.settings-knowledge.loading")}</li></ul>` })}
  </section>`;
}

/**
 * The browser program of project knowledge: TypeScript in `src/browser/knowledge/` (tsconfig.browser.json), bundled by esbuild
 * into `dist/knowledge-client.js` when the package builds, and served once as `KNOWLEDGE_CLIENT_ASSET` (cached; the user chose
 * one asset over copies inside each page's script, 2026-10-19). It binds every 项目资料 page, also one the settings cover places
 * later, the side panel's import, and the one picker of project knowledge. It needs the page's `readText` and `molisWorkRequest`
 * first, so its tag comes after the page's own scripts.
 */
const KNOWLEDGE_CLIENT_ASSET = "/assets/molis-work-knowledge.js";
export const knowledgeClientTag = (): string => `<script src="${KNOWLEDGE_CLIENT_ASSET}"></script>`;
export function renderMolisWorkKnowledgeClientScript(): string {
  return cachedClientAsset("./knowledge-client.js");
}

/**
 * 设置 › 提示词: the prompts the system and each Plugin give the AI that a person may edit, with their edits. One textarea edits
 * the whole prompt; saving takes effect from the next turn and 恢复默认 brings the default back. The Host does not hand protected
 * prompts to this page at all. Editing changes the words a model reads; it never changes what a role may do.
 */
export function renderPromptSettings({ displayModel }: { displayModel?: AgentDisplayModel }): string {
  return `<section class="settings-document prompt-settings" aria-labelledby="settings-title" data-prompt-settings>
    <script type="application/json" data-agent-display-model="prompts">${scriptJson(displayModel ?? {})}</script>
    <div class="kit-toolbar">
      <header class="settings-page-heading"><h1 id="settings-title">${uiText("workbench.settings-prompts.prompts")}</h1><span data-kit-count></span></header>
      <span class="kit-search">${icon("search")}<input class="mw-input" type="search" data-slot="input" data-prompt-search placeholder="${uiText("workbench.settings-prompts.search-name-purpose-text")}" aria-label="${uiText("workbench.settings-prompts.search-prompts")}"></span>
    </div>
    <div class="kit-tools">
      <div class="kit-states" data-view-switch role="group" aria-label="${uiText("workbench.settings-prompts.filter")}">
        <button type="button" data-prompt-filter="all" aria-pressed="true">${uiText("workbench.settings-prompts.all")}</button>
        <button type="button" data-prompt-filter="system" aria-pressed="false">${uiText("workbench.settings-prompts.group-system")}</button>
        <button type="button" data-prompt-filter="plugin" aria-pressed="false">${uiText("workbench.settings-prompts.group-plugins")}</button>
        <button type="button" data-prompt-filter="edited" aria-pressed="false">${uiText("workbench.settings-prompts.edited")}</button>
      </div>
      <span class="kit-spacer"></span>
      <a class="mw-btn mw-btn--ghost mw-btn--sm" href="/settings/library" data-kit-all-capabilities>${icon("book")}<span>${uiText("workbench.kit.all-capabilities")}</span></a>
    </div>
    <div class="prompt-settings-body" data-prompt-body aria-live="polite"><p class="settings-muted mw-loading">${uiText("workbench.settings-prompts.loading")}</p></div>
    <template data-prompt-trail>${renderDetailTrail({ up: t.text("workbench.ui.back"), label: t.text("workbench.kit.location"), path: [t.text("workbench.settings-prompts.prompts")] })}</template>
    <template data-prompt-sync-note>${renderNote({ text: "", tone: "warning" })}</template>
    <p class="prompt-settings-foot" role="note">${icon("info")}<span>${uiText("workbench.settings-prompts.instructions-system-plugins-give-model-characters-made-some")} ${uiText("workbench.settings-prompts.editing-these-texts-never-changes-any-permission-which")}</span></p>
  </section>`;
}
