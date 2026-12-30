import { renderStatusMark, t as uiText, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderHint } from "@molis-ai/molis-work-design-system";
import type { ProjectGuidanceView } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createProjectSettingsFolds, renderProjectSharing, renderProjectGeneralSection, type ProjectSettingsFoldId, renderProjectDirectoriesSection } from "./project-settings-folds.js";
import type { SettingsRenderPrimitives } from "./settings-renderer.js";
import type { MolisWorkSettingsView, WebSettingsProject } from "./settings-view.js";
import { KIT_SETTINGS_LOADER_SCRIPT, renderKitSettings, MEMORY_SETTINGS_CLIENT_SCRIPT, renderMemorySettings, knowledgeClientTag, renderKnowledgeSettings } from "./settings-capability-tabs.js";
import { renderCharacters, CHARACTERS_SETTINGS_LOADER_SCRIPT } from "./characters/ui.js";
import { type MolisWorkWebView, ACCOUNT_REGISTRATION_BODY, NO_FAVICON_LINK, renderShellEnvironmentBadge } from "./document-shell.js";
import { type createWorkbenchSettingsNavigation, renderSettingsLocation } from "./settings-navigation.js";
import type { UiLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  CONTROL_CLIENT_SCRIPT as UI_REQUEST_CLIENT_SCRIPT,
  PROJECT_DIRECTORIES_CLIENT_SCRIPT,
  PROJECT_SETTINGS_CLIENT_SCRIPT,
  SETTINGS_PLUGIN_FRAME_CLIENT_SCRIPT,
  SETTINGS_REREAD_CLIENT_SCRIPT,
  SETTINGS_VIEW_HEIGHT_CLIENT_SCRIPT,
  WRITE_CHECKERS_CLIENT_SCRIPT,
} from "./browser-assets.js";
import { PLUGIN_RETAINED_ICONS, renderPluginTrustSettings } from "./settings-plugins.js";
import { appearanceClientTag, appearanceHead, type WorkbenchAppearancePorts, renderAppearanceNotice } from "./settings-appearance.js";
import { withSettingsHelp } from "./settings-help-topics.js";
import { AUTHORIZATION_SETTINGS_CLIENT, renderAuthorizationSettings } from "./settings-authorizations.js";
import { renderLanguageHead } from "./language-resource.js";

/**
 * The project settings' guidance page (specs/plugin-equal-standing/contract-design.md §9): the proposals waiting for the person, what is in
 * force by kind, what was switched off, and every revision. The platform keeps the project's guidance, so the page is the settings' own,
 * whichever plugins are enabled. Only the person writes it; the Assistant, an Agent or a workflow proposes (user 2026-12-06).
 */
export function createProjectGuidanceDocumentRenderer(ports: {
  escapeHtml: (value: unknown) => string;
  formatDate: (value: string | null | undefined) => string;
  icon: (name: PluginIconName) => string;
}) {
  const { escapeHtml, formatDate, icon } = ports;

  function renderProjectGuidanceDocument(guidance: ProjectGuidanceView): string {
    const kindMeta: Record<string, { label: string; description: string }> = {
      context: { label: uiText.text("workbench.project-guidance.project-context"), description: uiText.text("workbench.project-guidance.what-project-facts-that-remain-true") },
      requirement: { label: uiText.text("workbench.project-guidance.shared-requirement"), description: uiText.text("workbench.project-guidance.product-business-requirements-all-work-project-must-meet") },
      constraint: { label: uiText.text("workbench.project-guidance.constraint"), description: uiText.text("workbench.project-guidance.boundaries-that-no-work-may-cross") },
      convention: { label: uiText.text("workbench.project-guidance.convention"), description: uiText.text("workbench.project-guidance.naming-communication-collaboration-conventions") },
      workflow: { label: uiText.text("workbench.project-guidance.workflow"), description: uiText.text("workbench.project-guidance.project-s-stable-way-working") },
      quality_bar: { label: uiText.text("workbench.project-guidance.quality-bar"), description: uiText.text("workbench.project-guidance.shared-standard-completed-work") },
    };
    // One row's broken sources mark that row; its text and the other rows read as usual.
    const sourcesMark = (row: { sources_unreadable?: true }) =>
      row.sources_unreadable ? ` ${renderStatusMark({ label: uiText.text("workbench.project-guidance.sources-unreadable"), tone: "attention" })}` : "";
    const orderedKinds = ["context", "requirement", "constraint", "convention", "workflow", "quality_bar"];
    const sections = orderedKinds.map((kind) => {
      const entries = guidance.entries.filter((entry) => entry.kind === kind);
      const meta = kindMeta[kind]!;
      return `<section class="guidance-section" aria-labelledby="guidance-${kind}"><header class="guidance-section-heading"><h2 id="guidance-${kind}">${meta.label}</h2><p>${meta.description}</p></header><button type="button" class="mw-btn mw-btn--link guidance-category-add" data-guidance-new data-guidance-kind="${kind}" aria-label="${meta.label} · ${uiText("workbench.project-guidance.add-guidance")}">${icon("plus")}${uiText("workbench.project-guidance.add")}</button><div class="guidance-entry-list">${entries.map((entry) => `<article class="guidance-entry" data-guidance-entry="${escapeHtml(entry.guidance_id)}"><p>${escapeHtml(entry.content)}</p><footer><span class="guidance-entry-meta">${uiText("workbench.project-guidance.revision-revision-updated-time", { revision: entry.revision, time: formatDate(entry.updated_at) })}${sourcesMark(entry)}</span><span class="guidance-entry-actions"><button class="mw-btn mw-btn--link" type="button" data-guidance-edit="${escapeHtml(entry.guidance_id)}">${uiText("workbench.project-guidance.change")}</button><button class="mw-btn mw-btn--danger-outline" type="button" data-guidance-action="deactivate" data-guidance-id="${escapeHtml(entry.guidance_id)}">${uiText("workbench.project-guidance.disable")}</button></span></footer></article>`).join("")}</div></section>`;
    }).join("");
    const inactiveItems = guidance.inactive_entries.length > 0
      ? `<ul class="guidance-inactive-list">${guidance.inactive_entries.map((entry) => `<li><p>${escapeHtml(entry.content)}</p><span class="guidance-entry-actions"><button class="mw-btn mw-btn--link" type="button" data-guidance-edit="${escapeHtml(entry.guidance_id)}">${uiText("workbench.project-guidance.change")}</button><button class="mw-btn mw-btn--link" type="button" data-guidance-action="restore" data-guidance-id="${escapeHtml(entry.guidance_id)}">${uiText("workbench.project-guidance.restore-entry")}</button>${sourcesMark(entry)}</span></li>`).join("")}</ul>`
      : `<p>${uiText("workbench.project-guidance.there-no-deactivated-entries")}</p>`;
    const changeLabels: Record<string, string> = {
      created: uiText.text("workbench.project-guidance.add-2"),
      edited: uiText.text("workbench.project-guidance.change"),
      deactivated: uiText.text("workbench.project-guidance.disable"),
      restored: uiText.text("workbench.project-guidance.restore"),
    };
    const historyRows = guidance.revisions.map((revision) => {
      const stateLabel = revision.active ? uiText.text("workbench.project-guidance.active-revision") : uiText.text("workbench.project-guidance.deactivated-revision");
      return `<article class="guidance-history-row"><div><strong>${escapeHtml(changeLabels[revision.change_kind] ?? revision.change_kind)}</strong><div class="guidance-history-state${revision.active ? "" : " guidance-history-state--inactive"}">${uiText("workbench.project-guidance.revision-revision", { revision: revision.revision })} · ${stateLabel}${sourcesMark(revision)}</div></div><div><strong>${escapeHtml(kindMeta[revision.kind]?.label ?? revision.kind)}</strong><p class="guidance-history-preview">${escapeHtml(revision.content)}</p><details class="guidance-history-entry"><summary>${uiText("workbench.project-guidance.view-full-revision-change-reason")}</summary><dl class="guidance-history-full"><div><dt>${uiText("workbench.project-guidance.full-text")}</dt><dd>${escapeHtml(revision.content)}</dd></div><div><dt>${uiText("workbench.project-guidance.change-reason")}</dt><dd>${escapeHtml(revision.reason)}</dd></div><div><dt>${uiText("workbench.project-guidance.changed")}</dt><dd>${escapeHtml(revision.changed_by)}</dd></div><div><dt>${uiText("workbench.project-guidance.confirmation-record")}</dt><dd>${escapeHtml(revision.confirmation_summary)}</dd></div></dl></details></div><time datetime="${escapeHtml(revision.created_at)}">${formatDate(revision.created_at)}</time></article>`;
    }).join("");
    const proposalLabels: Record<string, string> = {
      add: uiText.text("workbench.project-guidance.proposal-add"),
      edit: uiText.text("workbench.project-guidance.proposal-edit"),
      deactivate: uiText.text("workbench.project-guidance.proposal-deactivate"),
      restore: uiText.text("workbench.project-guidance.proposal-restore"),
    };
    const known = [...guidance.entries, ...guidance.inactive_entries];
    const proposalCards = guidance.proposals.map((proposal) => {
      const current = proposal.guidance_id ? known.find((entry) => entry.guidance_id === proposal.guidance_id) : undefined;
      const kindLabel = kindMeta[proposal.kind ?? current?.kind ?? ""]?.label ?? "";
      const before = proposal.action === "edit" && current ? `<p class="guidance-proposal-before"><span>${uiText("workbench.project-guidance.proposal-now")}</span>${escapeHtml(current.content)}</p>` : "";
      const body = proposal.content ?? current?.content ?? "";
      const reason = proposal.reason ? `<p class="guidance-proposal-reason">${uiText("workbench.project-guidance.proposal-reason", { reason: proposal.reason })}</p>` : "";
      return `<article class="guidance-proposal" data-guidance-proposal="${escapeHtml(proposal.proposal_id)}"><header><strong>${escapeHtml(proposalLabels[proposal.action] ?? proposal.action)}</strong>${kindLabel ? `<span>${escapeHtml(kindLabel)}</span>` : ""}<time datetime="${escapeHtml(proposal.created_at)}">${formatDate(proposal.created_at)}</time>${sourcesMark(proposal)}</header>${before}<p>${escapeHtml(body)}</p>${reason}<footer><button class="mw-btn mw-btn--primary" type="button" data-guidance-proposal-decide="accept" data-proposal-id="${escapeHtml(proposal.proposal_id)}">${uiText("workbench.project-guidance.proposal-accept")}</button><button class="mw-btn mw-btn--secondary" type="button" data-guidance-proposal-decide="dismiss" data-proposal-id="${escapeHtml(proposal.proposal_id)}">${uiText("workbench.project-guidance.proposal-dismiss")}</button></footer></article>`;
    }).join("");
    const proposalSection = proposalCards
      ? `<section class="guidance-proposals" aria-labelledby="guidance-proposals-title"><header class="guidance-section-heading"><h2 id="guidance-proposals-title">${uiText("workbench.project-guidance.proposals-waiting")}</h2><p>${uiText("workbench.project-guidance.proposals-take-effect-after-accept")}</p></header><div class="guidance-proposal-list">${proposalCards}</div><p class="guidance-editor-error" data-guidance-proposal-error role="alert" hidden></p></section>`
      : "";
    const guidanceData = JSON.stringify(guidance).replaceAll("<", "\\u003c");
    return `<section class="guidance-document" aria-labelledby="guidance-title">
      <header class="guidance-page-header"><div><div class="settings-heading-title"><h1 id="guidance-title">${uiText("workbench.project-guidance.project-guidance")}</h1>${renderHint({ id: "settings-hint-guidance", label: uiText.text("workbench.project-guidance.how-runtime-uses"), text: uiText.text("workbench.project-guidance.only-active-revisions-sent-placed-before-round-s") })}</div><p>${uiText("workbench.project-guidance.long-term-guidance-shared-all-work-project-assistant")}</p></div><button class="mw-btn mw-btn--primary" type="button" data-guidance-new>${icon("plus")}${uiText("workbench.project-guidance.add-guidance")}</button></header>
      <div class="settings-body"><p class="project-rules-receipt" data-guidance-receipt role="status" aria-live="polite" hidden><span data-guidance-receipt-text></span> <button class="mw-btn mw-btn--link" type="button" data-guidance-undo hidden>${uiText("workbench.project-guidance.undo")}</button></p>
      <section class="guidance-editor" data-guidance-editor data-cover-layer hidden aria-labelledby="guidance-editor-title"><header><div><h2 id="guidance-editor-title" data-guidance-editor-title></h2><p data-guidance-editor-description></p></div></header><form data-guidance-form><input type="hidden" name="action"><input type="hidden" name="guidance_id"><div class="guidance-editor-body"><div class="guidance-editor-fields" data-guidance-editor-fields><label>${uiText("workbench.project-guidance.category")}<select name="kind"><option value="context">${uiText("workbench.project-guidance.project-context")}</option><option value="requirement">${uiText("workbench.project-guidance.shared-requirement")}</option><option value="constraint">${uiText("workbench.project-guidance.constraint")}</option><option value="convention">${uiText("workbench.project-guidance.convention")}</option><option value="workflow">${uiText("workbench.project-guidance.workflow")}</option><option value="quality_bar">${uiText("workbench.project-guidance.quality-bar")}</option></select></label><label>${uiText("workbench.project-guidance.guidance-text")}<textarea name="content" rows="5" placeholder="${uiText("workbench.project-guidance.write-complete-instruction-future-runtime-can-understand-follow")}"></textarea></label></div><label>${uiText("workbench.project-guidance.why-make-change")}<textarea name="reason" rows="3" placeholder="${uiText("workbench.project-guidance.reason-kept-revision-history-so-decision-remains-understandable")}"></textarea></label></div><div class="guidance-editor-actions"><p class="guidance-editor-error" data-guidance-editor-error role="alert" hidden></p><footer><button class="mw-btn mw-btn--secondary" type="button" data-guidance-editor-close>${uiText("workbench.project-guidance.cancel")}</button><button class="mw-btn mw-btn--primary" type="submit">${uiText("workbench.project-guidance.save-guidance")}</button></footer></div></form></section>
      ${proposalSection}
      <div class="guidance-settings-list">${sections}</div>
      <div class="guidance-advanced-list">
      <details class="settings-advanced guidance-history"><summary><span class="setting-copy"><strong>${uiText("workbench.project-guidance.revision-history")}</strong><span>${uiText("workbench.project-guidance.count-count", { count: guidance.revisions.length })}</span></span>${icon("chevron-down")}</summary><div class="guidance-history-list">${historyRows || `<p>${uiText("workbench.project-guidance.there-no-revision-history-yet")}</p>`}</div></details>
      <details class="settings-advanced guidance-inactive"><summary><span class="setting-copy"><strong>${uiText("workbench.project-guidance.deactivated-guidance")}</strong><span>${uiText("workbench.project-guidance.count-count-2", { count: guidance.inactive_entries.length })}</span></span>${icon("chevron-down")}</summary><div class="guidance-inactive-body">${inactiveItems}</div></details>
      </div>
      </div>
      <script type="application/json" data-project-guidance-json>${guidanceData}</script>
    </section>`;
  }

  return renderProjectGuidanceDocument;
}

type ProjectManagerPrimitives = Pick<SettingsRenderPrimitives, "readText" | "escapeHtml" | "icon" | "projectDeletionLabels">;
type ProjectFolds = ReturnType<typeof createProjectSettingsFolds>;

function projectKindShort(): string {
  return uiText.text("workbench.settings-project-manager.local-project");
}

function renderProjectDetail(project: WebSettingsProject, selected: boolean, primitives: ProjectManagerPrimitives, folds: ProjectFolds, team: MolisWorkSettingsView["team_projects"]): string {
  const { escapeHtml } = primitives;
  const id = project.project_id;
  const grant = team?.grants.find(row => row.projectId === id && !row.deleted);
  const safe = escapeHtml(id);
  const href = `/projects/${encodeURIComponent(id)}`;
  return `<article class="project-manager-detail" data-project-pane="${safe}" data-route-prefix="${href}"${selected ? "" : " hidden"} aria-labelledby="project-pane-title-${safe}">
    ${folds.renderProjectSettingsHero(project, { headingTag: "h2", showOpenTree: true, hint: renderHint({ id: `settings-hint-project-${project.project_id}`, label: uiText.text("workbench.settings-project-manager.how-applies"), text: uiText.text("workbench.settings-project-manager.project-guidance-lives-project-settings-work-planning-work") }) })}
    ${renderProjectSharing(id, team && grant && { teamId: team.teamId, role: grant.role, readOnly: team.readOnly })}
    ${!team || grant?.role === "manager" && !team.readOnly ? folds.renderGeneralBody(project) : ""}
    ${!team || grant?.role === "manager" && !team.readOnly ? folds.renderDanger() : ""}
    ${folds.renderProjectDeleteDialog(project)}
  </article>`;
}

export function renderProjectSettings(settingsView: MolisWorkSettingsView, primitives: ProjectManagerPrimitives): string {
  // The person's own projects: the personal space is a partition the platform keeps, never renamed or deleted here (batch 106, only add).
  const team = settingsView.team_projects;
  const view = { ...settingsView, projects: settingsView.projects.filter(project => project.project_id !== PERSONAL_SPACE_PROJECT_ID &&
    (!team || team.grants.some(g => g.projectId === project.project_id && !g.deleted))) };
  const { readText, escapeHtml, icon } = primitives;
  const folds = createProjectSettingsFolds({ readText, escapeHtml, icon, projectDeletionLabels: primitives.projectDeletionLabels });
  const selectedId = view.projects[0]?.project_id ?? "create";
  const rows = view.projects.map((project) => {
    const safe = escapeHtml(project.project_id);
    const checked = project.project_id === selectedId ? " checked" : "";
    return `<label class="project-manager-row" data-project-row="${safe}"><input type="radio" name="project-focus" value="${safe}"${checked}><span><strong>${escapeHtml(project.display_name)}</strong><small>${projectKindShort()}</small></span></label>`;
  }).join("");
  const creationDenied = view.can_create_project === false;
  const createChecked = selectedId === "create" ? " checked" : "";
  const details = view.projects.map((project) => renderProjectDetail(project, project.project_id === selectedId, primitives, folds, view.team_projects)).join("");
  return `<section class="project-manager" data-project-manager aria-labelledby="settings-title">
    <aside class="project-manager-index">
      <header class="project-manager-index-chrome">
        <div class="settings-heading-title"><h1 id="settings-title">${uiText("workbench.settings-project-manager.project")}</h1></div>
        <p>${uiText("workbench.settings-project-manager.count-count-device", { count: view.projects.length })}</p>
      </header>
      <div class="project-manager-list">
        <div class="project-manager-rows" role="radiogroup" aria-label="${uiText("workbench.settings-project-manager.choose-project-configure")}">
          ${rows}
          <input id="project-focus-create" class="project-manager-create-input" type="radio" name="project-focus" value="create"${createChecked}>
        </div>
        ${view.projects.length ? "" : `<p class="project-manager-empty">${uiText("workbench.settings-project-manager.no-project-yet")}</p>`}
      </div>
      <footer class="project-manager-index-actions">
        <label class="project-manager-ghost" for="project-focus-create">${icon("plus")}<span>${uiText("workbench.settings-project-manager.new-project")}</span></label>
      </footer>
    </aside>
    <div class="project-manager-stage">
      ${details}
      <article class="project-manager-detail" data-project-pane="create"${selectedId === "create" ? "" : " hidden"} aria-labelledby="create-project-title">
        <header class="project-manager-hero">
          <div>
            <div class="settings-heading-title"><h2 id="create-project-title">${uiText("workbench.settings-project-manager.create-project")}</h2>${view.projects.length ? renderHint({ id: "settings-hint-create-project", label: uiText.text("workbench.settings-project-manager.how-applies"), text: uiText.text("workbench.settings-project-manager.user-projects-not-deleted-sample-actions-normal-uninstall") }) : ""}</div>
            <p>${view.team_projects ? view.team_projects.role === "OWNER" ? uiText("workbench.sharing.create-owner") : uiText("workbench.sharing.create") : uiText("workbench.settings-project-manager.create-empty-project-then-open-workbench")}</p>
            ${team ? `<p>${team.pluginCount ? uiText("workbench.sharing.plugins", { count: team.pluginCount }) : uiText("workbench.sharing.blank")}</p>` : ""}
          </div>
        </header>
        ${creationDenied ? `<p role="status">${uiText("common.error.team-policy-denied")}</p>` : `<form class="inline-settings-form project-manager-create-form" data-project-create>
          <label>${uiText("workbench.settings-project-manager.project-name")}<input name="display_name" required placeholder="${uiText("workbench.settings-project-manager.example-new-product-launch")}"></label>
          <p class="settings-form-error" role="alert" hidden></p>
          <button class="mw-btn mw-btn--primary" type="submit">${uiText("workbench.settings-project-manager.create-open")}</button>
        </form>`}
      </article>
    </div>
  </section>`;
}

export interface ProjectSettingsPagePorts {
  accountRegistration?: boolean;
  environmentName?(): "dev" | "test" | undefined;
  appearance?: WorkbenchAppearancePorts;
  projectDeletionLabels?(projectId: string): readonly string[];
  catalogTextPacks(manifest: PluginManifest): readonly UiLocalePack[];
  readText(text: string, values?: Record<string, string | number>): string;
  escapeHtml(value: unknown): string;
  formatDate(value: string | null | undefined): string;
  icon(name: PluginIconName): string;
  htmlLang(): string;
  controlTokenMeta(token: string): string;
  renderIconSprite(): string;
  themeBootstrapScript: string;
  visualFoundationClientScript: string;
  navigation: Pick<ReturnType<typeof createWorkbenchSettingsNavigation>, "renderProjectSettingsNavigation">;
}

/** Settings page composition: the platform's project facts and presentation ports. */
export function createWorkbenchProjectSettingsPages(ports: ProjectSettingsPagePorts) {
  const { readText, escapeHtml, icon, htmlLang, controlTokenMeta, renderIconSprite } = ports;
  const { renderProjectSettingsNavigation } = ports.navigation;
  const THEME_BOOTSTRAP_SCRIPT = ports.themeBootstrapScript;
  const VISUAL_FOUNDATION_CLIENT_SCRIPT = ports.visualFoundationClientScript;
  const folds = createProjectSettingsFolds({ readText, escapeHtml, icon, projectDeletionLabels: ports.projectDeletionLabels });
  const renderGuidance = createProjectGuidanceDocumentRenderer({ escapeHtml, icon, formatDate: ports.formatDate });

  function renderHubSection(view: MolisWorkWebView, guidance: ProjectGuidanceView | undefined, section: ProjectSettingsFoldId): string {
    const raw = renderHubSectionBody(view, guidance, section);
    return withSettingsHelp(section, raw);
  }

  function renderHubSectionBody(view: MolisWorkWebView, guidance: ProjectGuidanceView | undefined, section: ProjectSettingsFoldId): string {
    if (section === "workspaces") return renderProjectDirectoriesSection(readText, view.route_prefix || `/projects/${encodeURIComponent(view.project!.project_id)}`);
    if (section === "general") return renderProjectGeneralSection(folds, view.project!);
    if (section === "guidance") return renderGuidance(guidance ?? { entries: [], inactive_entries: [], proposals: [], revisions: [] });
    if (section === "memory") return renderMemorySettings({ scope: "project", projectId: view.project!.project_id, projects: view.projects });
    if (section === "knowledge") return renderKnowledgeSettings({ readText, projectId: escapeHtml(view.project!.project_id) });
    if (section === "kit" || section === "scenes") return renderKitSettings({ projectId: view.project!.project_id, section });
    // 项目设置 › 角色 (docs/design/role-scope, plan C): this project's default and members; the person's own roles are in Settings › 角色.
    if (section === "characters") return renderCharacters({ route_prefix: view.route_prefix || `/projects/${encodeURIComponent(view.project!.project_id)}`, scope: "project", primitives: { escape: escapeHtml } });
    if (section === "plugins") return renderPluginTrustSettings({ readText, projectId: escapeHtml(view.project!.project_id), chevron: icon("chevron-down"), kinds: Object.fromEntries(Object.entries(PLUGIN_RETAINED_ICONS).map(([kind, name]) => [kind, icon(name)])) });
    return renderAuthorizationSettings(view.projects, view.project!.project_id, true);
  }

  function renderMolisWorkProjectSettingsHub(
    view: MolisWorkWebView,
    guidance?: ProjectGuidanceView,
    controlToken = "",
    open: ProjectSettingsFoldId = "general",
    embed: ProjectSettingsFoldId | null = null,
  ): string {
    const project = view.project;
    if (!project) return "";
    if (embed) return renderHubSection(view, guidance, embed);
    const appearance = ports.appearance?.current();
    const routePrefix = view.route_prefix || `/projects/${encodeURIComponent(project.project_id)}`;
    const page = renderHubSection(view, guidance, open), navigation = renderProjectSettingsNavigation(open, project);
    return `<!doctype html>
<html lang="${htmlLang()}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${NO_FAVICON_LINK}${controlTokenMeta(controlToken)}<title>${uiText("workbench.project-settings-pages.project-settings")} · ${escapeHtml(project.display_name)} · Molis Work</title>${renderLanguageHead(htmlLang())}<script>${THEME_BOOTSTRAP_SCRIPT}</script><link rel="stylesheet" href="/assets/molis-work-settings.css">${appearanceHead(appearance)}</head>
<body${ports.accountRegistration ? ACCOUNT_REGISTRATION_BODY : ''} class="settings-page project-preferences-page" data-route-prefix="${escapeHtml(routePrefix)}" data-settings-section="${open}" data-desktop-shell="false">
  <!-- THESIS: Project settings are a dedicated space for deliberate changes. OWN-WORLD: Coss neutral surfaces, fine dividers, 8px controls. STORY: Choose a category, edit the shared project contract, return to the same workspace. FIRST VIEWPORT: 224px rail, 840px content column, 24px title, settings rows with controls on the right. FORM: Independent preferences; project-settings-v2. Interaction: category navigation preserves workspace tabs; disclosures reveal advanced controls with 160ms arrow motion and reduced-motion support. FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance -->
  ${renderIconSprite()}
  <header class="project-preferences-chrome" data-tauri-drag-region="deep">${renderSettingsLocation(uiText("workbench.project-settings-pages.project-settings"), icon)}<a href="${routePrefix}" aria-label="${uiText("workbench.project-settings-pages.back-workbench")}" title="${uiText("workbench.project-settings-pages.back-workbench")}">${icon("x")}</a></header>
  <main class="settings-shell">
    ${navigation}
    <div class="settings-content" id="settings-content">${page}</div>
  </main>
  ${renderAppearanceNotice(appearance)}${renderShellEnvironmentBadge(ports.environmentName?.())}
  <script>${UI_REQUEST_CLIENT_SCRIPT}${SETTINGS_REREAD_CLIENT_SCRIPT}${SETTINGS_PLUGIN_FRAME_CLIENT_SCRIPT}${WRITE_CHECKERS_CLIENT_SCRIPT}${PROJECT_DIRECTORIES_CLIENT_SCRIPT}${PROJECT_SETTINGS_CLIENT_SCRIPT}${SETTINGS_VIEW_HEIGHT_CLIENT_SCRIPT}${MEMORY_SETTINGS_CLIENT_SCRIPT}${KIT_SETTINGS_LOADER_SCRIPT}${CHARACTERS_SETTINGS_LOADER_SCRIPT}${open === "rules" ? AUTHORIZATION_SETTINGS_CLIENT : ""}${VISUAL_FOUNDATION_CLIENT_SCRIPT}</script>${appearanceClientTag(appearance)}${knowledgeClientTag()}
</body></html>`;
  }

  function renderMolisWorkProjectGeneralSettings(
    view: MolisWorkWebView,
    guidance: ProjectGuidanceView,
    controlToken = "",
  ): string {
    return renderMolisWorkProjectSettingsHub(view, guidance, controlToken, "general");
  }

  function renderMolisWorkProjectSettings(
    view: MolisWorkWebView,
    guidance: ProjectGuidanceView,
    controlToken = "",
  ): string {
    return renderMolisWorkProjectSettingsHub(view, guidance, controlToken, "rules");
  }

  function renderMolisWorkProjectGuidanceSettings(
    view: MolisWorkWebView,
    guidance: ProjectGuidanceView,
    controlToken = "",
  ): string {
    return renderMolisWorkProjectSettingsHub(view, guidance, controlToken, "guidance");
  }

  return {
    renderMolisWorkProjectSettingsHub,
    renderMolisWorkProjectGeneralSettings,
    renderMolisWorkProjectSettings,
    renderMolisWorkProjectGuidanceSettings,
  };
}
