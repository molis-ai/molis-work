import { t as uiText, renderSettingRow, renderSettingsSection, renderSwitch, escapeHtml, renderListToolbar, icon, renderButton, t, renderNote, renderObjectRow } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readFileSync } from "node:fs";
import { CHARACTER_IMPORT_RUNTIMES } from "@molis-ai/molis-work-contracts/modules/characters";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { ANCHORED_MENU_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import { scriptJson } from "./plugin-directory.js";
import type { WebSettingsProject, AgentDisplayModel } from "./settings-view.js";

/** One switch of the memory preferences: the whole row is its label. The switch waits, disabled, for the page to read what is stored. */
function prefRow(key: string, title: string, description: string): string {
  return renderSettingRow({ name: title, hint: description, label: true, className: "memory-pref",
    control: renderSwitch({ disabled: true, attrs: { "data-memory-pref": key, "aria-label": title } }) });
}

/** 谁能用: one reader's switch, kept by the permission service. */
function readerRow(reader: "assistant" | "plugins" | "mcp_clients", title: string, description: string): string {
  return renderSettingRow({ name: title, hint: description, label: true, className: "memory-pref",
    control: renderSwitch({ disabled: true, attrs: { "data-memory-reader": reader, "aria-label": title } }) });
}

export function renderMemoryPreferences(personal: boolean): string {
  return `${renderSettingsSection({ title: uiText.text("workbench.settings-memory.how-memories-form"), id: "memory-form-title", className: "memory-prefs",
    body: `      ${renderSettingRow({ name: "", nameAttrs: { "data-memory-preference-source": true }, control: `<button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-memory-preference-inherit hidden>${uiText("workbench.settings-memory.follow-default")}</button>` })}
      ${prefRow("form", uiText.text("workbench.settings-memory.allow-remembering"), personal ? uiText.text("workbench.settings-memory.main-switch-off-no-new-memories-no-suggestions") : uiText.text("workbench.settings-memory.off-no-new-memories-suggestions-project"))}
      ${renderSettingRow({ name: uiText.text("workbench.settings-memory.remember-when-ask"), hint: uiText.text("workbench.settings-memory.when-say-now-remember-kept-once-told-where"), hintAttrs: { "data-memory-pref-ask-copy": true }, className: "memory-pref-static", attrs: { "data-memory-pref-ask": true }, control: `<span data-memory-pref-ask-value>${uiText("workbench.settings-memory.always")}</span>` })}
      ${prefRow("auto", uiText.text("workbench.settings-memory.keep-low-risk-preferences-lessons-automatically"), uiText.text("workbench.settings-memory.kept-automatically-when-ask-same-thing-two-different"))}
      ${prefRow("auto_merge", uiText.text("workbench.settings-memory.merge-duplicates"), uiText.text("workbench.settings-memory.merge-duplicates-hint"))}
      ${prefRow("learn_from_work", uiText.text("workbench.settings-memory.suggest-work"), uiText.text("workbench.settings-memory.when-work-ends-suggest-what-worth-keeping-accept"))}
      ${prefRow("learn_from_ui", uiText.text("workbench.settings-memory.learn-interface"), uiText.text("workbench.settings-memory.only-counts-how-often-accept-ignore-rewrite-undo"))}` })}
    ${renderSettingsSection({ title: uiText.text("workbench.settings-memory.who-can-use-them"), id: "memory-use-title", className: "memory-prefs",
      body: `      ${readerRow("assistant", uiText.text("workbench.settings-memory.assistant"), uiText.text("workbench.settings-memory.work-give-assistant-bottom-bar"))}
      ${readerRow("plugins", uiText.text("workbench.settings-memory.plugins"), uiText.text("workbench.settings-memory.plugins-read-preferences-conventions-project-facts"))}
      ${readerRow("mcp_clients", uiText.text("workbench.settings-memory.external-ai-clients"), personal ? uiText.text("workbench.settings-memory.clients-connected-over-mcp-personal-memories-closed-them") : uiText.text("workbench.settings-memory.clients-connected-over-mcp-read-only"))}` })}`;
}

const attributeJson = (value: unknown): string => escapeHtml(JSON.stringify(value));
/**
 * The memory settings page (specs/archive/memory-system §10): 个人 → 记忆 in the global settings, and 项目记忆 in a project's
 * settings. Both are the same page in a different scope; everything it shows and changes goes through `/api/memory/*`,
 * which invokes the shared directory's `memory.*` actions as the person.
 */
export function renderMemorySettings({ scope, projectId, projects }: { scope: "personal" | "project"; projectId: string | null;
  /** The person's projects a memory can be used in. The personal space is a choice of its own. */
  projects: readonly { project_id: string; display_name: string }[] }): string {
  const personal = scope === "personal";
  const choices = projects.filter((project) => project.project_id !== PERSONAL_SPACE_PROJECT_ID).map(({ project_id, display_name }) => ({ project_id, display_name }));
  const title = personal ? uiText.text("workbench.settings-memory.memory") : uiText.text("workbench.settings-memory.project-memory");
  const lead = personal
    ? uiText.text("workbench.settings-memory.preferences-habits-used-assistant-agent-work-plugins-interface")
    : uiText.text("workbench.settings-memory.project-s-conventions-background-lessons-used-only-project");
  return `<section class="settings-document memory-settings" aria-labelledby="memory-title" data-memory-settings data-memory-scope="${scope}" data-project="${projectId ?? ""}" data-memory-projects="${attributeJson(choices)}">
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
 * after installing, importing from a local Agent, and one Skill's detail. The 「能力包」 page (settings-kit.ts) draws a Skill with
 * `detail`; the plugin install review with `preview` and `enable`.
 */
export const SKILL_SETTINGS_CLIENT_SCRIPT = readFileSync(new URL("../dist/settings-skills-client.js", import.meta.url), "utf8").trim();

/**
 * 「能力包」 in settings (specs/capability-pack, decided scheme A in docs/design/capability-pack): the toolbar is drawn here, the
 * rest by the page's own program (`src/browser/kit/`), which reads `kit.catalog.list` through `/api/kit/*` as the person.
 */

export function renderKitSettings({ projectId }: { projectId: string | null }): string {
  const readText = (key: string) => escapeHtml(t.text(key));
  const options = (pairs: [string, string][]) => pairs.map(([value, label]) => `<option value="${value}">${label}</option>`).join("");
  return `<section class="settings-document kit-settings" data-kit-settings data-project="${escapeHtml(projectId ?? "")}" aria-labelledby="kit-heading">
  <template data-sk-import-sources>${CHARACTER_IMPORT_RUNTIMES.map(id => `<option value="${id}">${externalTool(id).display_name}</option>`).join("")}</template>
  <header class="settings-page-heading"><h1 id="kit-heading">${readText("workbench.kit.title")}</h1><p>${readText("workbench.kit.introduction")}</p></header>
  <div class="kit-toolbar">
    <span class="kit-search">${icon("search")}<input class="mw-input" data-slot="input" type="search" data-kit-search placeholder="${readText("workbench.kit.search-placeholder")}" aria-label="${readText("workbench.kit.search-label")}"></span>
    <select class="mw-select" data-slot="select" data-kit-kind aria-label="${readText("workbench.kit.filter-kind")}">${options([["all", readText("workbench.settings-memory.all-kinds")], ["role", readText("workbench.kit.only-roles")], ["prompt", readText("workbench.kit.only-prompts")], ["skill", readText("workbench.kit.only-skills")], ["mcp", readText("workbench.kit.only-mcp")], ["tool", readText("workbench.kit.only-tools")]])}</select>
    <select class="mw-select" data-slot="select" data-kit-group aria-label="${readText("workbench.kit.filter-state")}">${options([["all", readText("workbench.settings-knowledge.all-states")], ["on", readText("workbench.appearance-picker.use")], ["na", readText("workbench.kit.needs-attention")], ["off", readText("workbench.kit.inactive")]])}</select>
    <span class="kit-spacer"></span>
    ${projectId ? "" : `<a class="mw-btn mw-btn--ghost" href="/settings/library" data-kit-all-capabilities>${icon("book")}<span>${readText("workbench.kit.all-capabilities")}</span></a>`}
    <span class="kit-io">${renderButton({ label: t.text("workbench.skill-authoring.new-skill"), variant: "secondary", icon: "plus", attrs: { "data-kit-act": "skill-new" } })}${renderButton({ label: t.text("workbench.kit.import-file"), variant: "secondary", icon: "upload", attrs: { "data-kit-act": "import" } })}${renderButton({ label: t.text("workbench.characters.import-local"), variant: "ghost", icon: "download", attrs: { "data-kit-act": "import-local" } })}<input type="file" accept=".json,application/json" data-kit-file hidden></span>
  </div>
  <div data-kit-notice hidden></div><div class="mw-form" data-kit-local-import hidden></div>
  <div data-kit-body></div>
</section>`;
}

/**
 * The page's program, bundled by esbuild into `dist/kit-client.js` and served once as `/assets/molis-work-kit.js` with the anchored
 * menu its export button opens. Only a page that shows 「能力包」 fetches it (the user's choice, 2026-11-10): the loader below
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
