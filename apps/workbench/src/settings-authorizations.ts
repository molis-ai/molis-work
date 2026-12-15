import { AUTHORIZATION_SCOPE_LISTS, exactParameterView } from "./authorization-scope-view.js";
import { escapeHtml, icon, renderButton, renderInput, renderSettingRow, renderSettingsSection, renderStatusMark, renderSwitch, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { AUTHORIZATION_OWNERS } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { WebProjectNavigation } from "./settings-navigation.js";
import { PERSONAL_CROSS_SPACE_STYLES } from "./settings-personal-cross-space.js";

const OWNER_WORD = {
  "work-delegation": "workbench.authorization.work-delegation",
  "desktop-app": "workbench.authorization.desktop-app",
  command: "workbench.authorization.command",
  browser: "workbench.authorization.browser",
  "mcp-client": "workbench.authorization.mcp-client",
  "assistant-policy": "workbench.authorization.assistant-policy",
  "uninstalled-plugin": "workbench.authorization.uninstalled-plugin",
} as const;

/**
 * 「命令执行」 (batch 105, the person's decision of 2026-12-15 ②, specimen 甲 in docs/design/batch-review-105-1b): the selected space's
 * command tier, what each tier does, and whether this computer's system sandbox is there. Drawn once; the client fills in the state
 * the Host reads and switches it through the same protected entry the approval card's 「改回谨慎」 uses.
 */
function renderCommandTierSection(): string {
  const text = (key: string) => escapeHtml(uiText.text(key));
  const facts = (iconName: "check" | "question", keys: readonly string[]) => `<ul>${keys.map(key => `<li>${icon(iconName)}<span>${text(key)}</span></li>`).join("")}</ul>`;
  const choice = (tier: "cautious" | "workspace-auto", key: string) =>
    `<button class="mw-toggle" type="button" data-authorization-tier-choice="${tier}" aria-pressed="false">${text(key)}</button>`;
  return `<div class="up-tier-section" data-authorization-tier hidden>${renderSettingsSection({
    title: uiText.text("workbench.authorization.command-tier"),
    id: "command-tier-title",
    body: `${renderSettingRow({
      name: uiText.text("workbench.authorization.command-tier-row"), hint: "", hintAttrs: { "data-authorization-tier-hint": true }, className: "up-tier-row", attrs: { "data-authorization-tier-row": true },
      control: `<div class="mw-toggle-group settings-segmented" role="group" aria-label="${text("workbench.authorization.command-tier-row")}" data-authorization-tier-switch>${choice("cautious", "workbench.authorization.command-tier-cautious")}${choice("workspace-auto", "workbench.authorization.command-tier-workspace")}</div>`,
    })}
    <p class="up-tier-msg" data-authorization-tier-status role="status" hidden>${icon("check")}<span data-authorization-tier-status-text></span>${renderButton({ variant: "ghost", size: "sm", label: uiText.text("workbench.authorization.command-tier-undo"), attrs: { "data-authorization-tier-undo": true } })}</p>
    <p class="settings-form-error up-tier-error" data-authorization-tier-error role="alert" hidden></p>
    <div class="mw-settings-section__block up-tier-facts">
      <p class="up-tier-facts__lead" data-authorization-tier-preview>${text("workbench.authorization.command-tier-preview")}</p>
      <div class="up-tier-facts__cols">
        <div class="up-tier-facts__can"><h3>${text("workbench.authorization.command-tier-can")}</h3>${facts("check", ["workbench.authorization.command-tier-can-files", "workbench.authorization.command-tier-can-offline", "workbench.authorization.command-tier-can-no-secrets"])}</div>
        <div><h3>${text("workbench.authorization.command-tier-ask")}</h3>${facts("question", ["workbench.authorization.command-tier-ask-network", "workbench.authorization.command-tier-ask-outside", "workbench.authorization.command-tier-ask-unsandboxed", "workbench.authorization.command-tier-ask-outward"])}</div>
      </div>
    </div>
    ${renderSettingRow({
      name: uiText.text("workbench.authorization.command-tier-sandbox"), hint: "", hintAttrs: { "data-authorization-tier-sandbox-hint": true },
      control: `<span id="command-tier-sandbox"><span data-authorization-tier-sandbox="present" hidden>${renderStatusMark({ label: uiText.text("workbench.authorization.command-tier-sandbox-present"), state: "connected", tone: "done" })}</span><span data-authorization-tier-sandbox="missing" hidden>${renderStatusMark({ label: uiText.text("workbench.authorization.command-tier-sandbox-missing"), state: "unavailable", tone: "blocked" })}</span></span>`,
    })}
    <p class="mw-settings-section__note up-tier-foot"><span data-authorization-tier-set hidden></span><span>${text("workbench.authorization.command-tier-back")}</span><span>${text("workbench.authorization.command-tier-stricter")}</span></p>`,
  })}</div>`;
}

/**
 * Single "Permissions & Allowances" page (Decision 70 · approved U-design `permPage` + 4 approved drafts A–D):
 * - No top tab bar: 4-way scope segmented control (All / This device / All spaces / current space, collapsing to a compact dropdown <=520px — Draft C).
 * - Summary bar with live totals by origin (Set by you / Agreed at install / You chose Allow).
 * - Unified 6 object groups merging `/api/settings/authorizations` + `/api/host/directory-grants` (Folders, AI in projects, Plugins, External services & apps, Scheduled tasks & other spaces, Not allowed), hiding empty groups with a dashed empty box when none exist (Draft D).
 * - Draft A: "先问我的事" project approval rules section directly on the page when a project is selected (no mandatory reason box, instant switch + per-object rule withdrawal).
 * - Draft B: Quiet bottom expandable read-only "过去的审批" disclosure reading `/api/settings/authorizations/reviews`.
 * - C-07/C-02 floor footer note.
 */
export function renderAuthorizationSettings(
  projects: readonly WebProjectNavigation[],
  current: string | null,
  rules = false,
) {
  const activeProject = current || (rules ? projects[0]?.project_id ?? null : null);
  const initialScope = activeProject ? "space" : "all";
  const activeProjectName = projects.find(p => p.project_id === activeProject)?.display_name ?? projects[0]?.display_name ?? "";
  const option = (id: string, title: string, selected?: boolean) =>
    `<option value="${escapeHtml(id)}"${selected ? " selected" : ""}>${escapeHtml(title)}</option>`;

  return `<section class="settings-document up-perm-page" data-authorization-settings data-scope="${initialScope}" data-view="${rules ? "rules" : "grants"}" aria-labelledby="settings-title">
    <header class="settings-heading">
      <h1 id="settings-title">${uiText("workbench.settings-sections.permissions-and-allowances")}</h1>
      <p>${escapeHtml(uiText.text("workbench.authorization.perm-lead"))}</p>
    </header>
    <div class="up-scope-wrap">
      <div class="mw-toggle-group settings-segmented up-scope" role="group" aria-label="${escapeHtml(uiText.text("workbench.authorization.scope-label"))}" data-authorization-scope-bar>
        <button class="mw-toggle" type="button" data-authorization-scope="all" aria-pressed="${String(initialScope === "all")}">${escapeHtml(uiText.text("workbench.authorization.scope-all"))}</button>
        <button class="mw-toggle" type="button" data-authorization-scope="device" aria-pressed="false">${escapeHtml(uiText.text("workbench.authorization.scope-device"))}</button>
        <button class="mw-toggle" type="button" data-authorization-scope="home" aria-pressed="false">${escapeHtml(uiText.text("workbench.authorization.scope-home"))}</button>
        ${projects.length ? `<button class="mw-toggle" type="button" data-authorization-scope="space" aria-pressed="${String(initialScope === "space")}" data-authorization-space-pill>${escapeHtml(activeProjectName)}</button>` : ""}
      </div>
      <select class="mw-select up-scope-select" data-authorization-project aria-label="${escapeHtml(uiText.text("workbench.authorization.project"))}">
        ${option("", uiText.text("workbench.authorization.all-projects"), initialScope === "all")}
        ${option("device", uiText.text("workbench.authorization.scope-device"), false)}
        ${option("home", uiText.text("workbench.authorization.scope-home"))}
        ${projects.map(project => option(project.project_id, project.display_name, initialScope === "space" && project.project_id === activeProject)).join("")}
      </select>
    </div>
    ${renderCommandTierSection()}
    <div class="up-sum" data-authorization-summary aria-live="polite"></div>
    <div class="authorization-tools up-tools">
      ${renderInput({ type: "search", placeholder: uiText.text("workbench.authorization.search-perm"), attrs: { "aria-label": uiText.text("workbench.authorization.search-perm"), "data-authorization-search": true } })}
      <select class="mw-select up-origin-filter" data-authorization-origin aria-label="${escapeHtml(uiText.text("workbench.authorization.filter-origin-label"))}">
        ${option("", uiText.text("workbench.authorization.filter-origin-all"), true)}
        ${option("hand", uiText.text("workbench.authorization.origin-hand"))}
        ${option("install", uiText.text("workbench.authorization.origin-install"))}
        ${option("approve", uiText.text("workbench.authorization.origin-approve"))}
        ${option("deny", uiText.text("workbench.authorization.origin-deny"))}
      </select>
      <select class="mw-select authorization-owner-select" data-authorization-owner aria-label="${escapeHtml(uiText.text("workbench.authorization.owner"))}">${option("", uiText.text("workbench.authorization.all-owners"))}${AUTHORIZATION_OWNERS.map(owner => option(owner, uiText.text(OWNER_WORD[owner]))).join("")}</select>
      <select class="mw-select authorization-client" data-authorization-client aria-label="${escapeHtml(uiText.text("workbench.authorization.client"))}">${option("", uiText.text("workbench.authorization.all-clients"))}</select>
      ${renderButton({ variant: "ghost", icon: "refresh", iconOnly: true, label: uiText.text("workbench.authorization.refresh"), attrs: { "data-authorization-reload": true } })}
    </div>
    <p data-authorization-error class="settings-form-error" role="alert" hidden></p>
    <div class="mw-toast up-toast" data-authorization-toast role="status" aria-live="polite" hidden></div>
    <div class="authorization-settings-body">
      <div class="up-perm-groups" data-authorization-list aria-live="polite">
        <p class="mw-settings-section__note mw-loading">${escapeHtml(uiText.text("workbench.authorization.loading"))}</p>
      </div>
      <div class="mw-empty up-empty-dashed" data-authorization-empty hidden>
        <strong class="mw-empty__title">${escapeHtml(uiText.text("workbench.authorization.empty-title"))}</strong>
        <p class="mw-empty__body">${escapeHtml(uiText.text("workbench.authorization.empty-body"))}</p>
      </div>
      <section class="authorization-detail up-detail-panel" data-authorization-detail tabindex="-1" aria-label="${escapeHtml(uiText.text("workbench.authorization.details"))}" hidden></section>
      <div class="up-rules-section" data-authorization-rules-section hidden>
        ${renderSettingsSection({
          title: uiText.text("workbench.authorization.ask-me-first"),
          id: "authorization-rules-title",
          body: `<form class="up-rule-default-form" data-authorization-rule-form>
            ${renderSettingRow({
              name: uiText.text("workbench.authorization.ask-before-external-or-delete"),
              hint: uiText.text("workbench.authorization.ask-before-external-or-delete-hint"),
              label: true,
              control: renderSwitch({ name: "requires_person", attrs: { "data-authorization-default-switch": true } }),
            })}
            <div class="up-rule-form-foot" data-authorization-rule-status-row>
              <p class="settings-form-error" data-authorization-rule-error role="alert" hidden></p>
              <p class="settings-muted" data-authorization-rule-status role="status" hidden></p>
            </div>
          </form>
          <div class="up-rule-list" data-authorization-rule-list></div>`,
        })}
      </div>
      <details class="up-reviews-disclosure" data-authorization-reviews-disclosure>
        <summary class="up-reviews-summary">${icon("chevron-right")}<span>${escapeHtml(uiText.text("workbench.authorization.past-approvals"))}</span></summary>
        <div class="up-reviews-body" data-authorization-reviews-body>
          <p class="mw-settings-section__note">${escapeHtml(uiText.text("workbench.authorization.loading"))}</p>
        </div>
      </details>
    </div>
    <template data-authorization-group-template>${renderSettingsSection({ title: " ", body: "", className: "up-perm-group" })}</template>
    <p class="up-foot-note">${icon("lock")}<span>${escapeHtml(uiText.text("workbench.authorization.floor-note"))}</span></p>
  </section>`;
}

export const AUTHORIZATION_SETTINGS_CLIENT = String.raw`
globalThis.molisWorkBindAuthorizationSettings = (container = document) => {
  const attr = name => "[data-authorization-" + name + "]", sel = attr("settings");
  const root = container.matches?.(sel) ? container : container.querySelector?.(sel);
  if (!root || root.dataset.bound) return;
  root.dataset.bound = "true";
  const part = name => root.querySelector(attr(name));
  const list = part("list"), detail = part("detail"), banner = part("error"), toast = part("toast");
  const summaryEl = part("summary"), emptyEl = part("empty");
  const project = part("project"), owner = part("owner"), client = part("client"), search = part("search"), originFilter = part("origin");
  const scopeBar = part("scope-bar"), spacePill = part("space-pill");
  const rulesSection = part("rules-section"), ruleForm = part("rule-form"), ruleList = part("rule-list");
  const ruleSwitch = part("default-switch"), ruleError = part("rule-error"), ruleStatus = part("rule-status");
  const reviewsDisclosure = part("reviews-disclosure"), reviewsBody = part("reviews-body");
  const tierSection = part("tier"), tierRow = part("tier-row"), tierSwitch = part("tier-switch"), tierHint = part("tier-hint"), tierStatus = part("tier-status");
  const tierStatusText = part("tier-status-text"), tierUndo = part("tier-undo"), tierError = part("tier-error"), tierPreview = part("tier-preview");
  const tierSandboxHint = part("tier-sandbox-hint"), tierSet = part("tier-set");
  const OWNER_WORD = {
    "work-delegation": "workbench.authorization.work-delegation",
    "desktop-app": "workbench.authorization.desktop-app",
    command: "workbench.authorization.command",
    browser: "workbench.authorization.browser",
    "mcp-client": "workbench.authorization.mcp-client",
    "assistant-policy": "workbench.authorization.assistant-policy",
    "uninstalled-plugin": "workbench.authorization.uninstalled-plugin",
  };
  const ORIGIN_WORD = {
    hand: "workbench.authorization.origin-hand",
    install: "workbench.authorization.origin-install",
    approve: "workbench.authorization.origin-approve",
    deny: "workbench.authorization.origin-deny",
  };
  const ui = globalThis.t.text;
  const who = value => (value === "local:person" || value === "web-user") ? ui("workbench.common.label") : value;
  const word = value => typeof value === "string" ? value : globalThis.say.text(value);
  const titleOf = item => item.title_text ? word(item.title_text) : item.title;
  const lower = value => String(value || "").toLocaleLowerCase();
  const el = (tag, cls, copy, props) => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, copy ? { textContent: copy } : {}, props);
  const iconSvg = (name) => { const s = el("span", "up-ic"); s.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-' + name + '"></use></svg>'; return s; };
  const button = (label, onclick, variant = "secondary", size = "sm") => el("button", "mw-btn mw-btn--" + variant + (size ? " mw-btn--" + size : ""), label, { type: "button", onclick });
  const muted = copy => el("p", "mw-settings-section__note", copy);
  const date = at => at ? format.date(at, "datetime") : "";
  const busy = (node, on) => on ? node.setAttribute("aria-busy", "true") : node.removeAttribute("aria-busy");
  const problem = (node, failure) => { molisWorkRequest.show(node, failure); node.hidden = false; };
  const showToast = (msg) => { if (!toast) return; toast.textContent = msg; toast.hidden = !msg; };
  const identity = item => JSON.stringify([item.owner, item.id]);
  const path = "/api/settings/authorizations";
  const isProjectValue = v => Boolean(v && v !== "home" && v !== "device");
  const activeProjectId = () => isProjectValue(project.value) ? project.value : null;
  const projectLabelOf = id => {
    if (!id) return "";
    const opt = [...project.options].find(o => o.value === id);
    return opt ? opt.textContent : id;
  };

  let grants = [], dirGrants = [], policy = null, selectedNarrow = null, removed = new Set();
  let authFailed = false, dirFailed = false, ownersFailed = false, allOwnersFailed = false, rulesErrorReason = null;
  let generation = 0, detailGeneration = 0, reviewsGeneration = 0, saving = false, reviewsLoaded = false;
  const dirWhen = value => value ? ui("common.generated.formatted", { value: { kind: "date", at: value, style: "datetime-with-seconds" } }) : "";
  const DIR_BY = { person: ui("workbench.settings-local-directories.page"), agent: "Agent", workflow: ui("workbench.settings-local-directories.workflow"), mcp: ui("workbench.settings-local-directories.external-client-mcp"), background: ui("workbench.settings-local-directories.background-scheduled-task") };

  const query = () => {
    const params = new URLSearchParams();
    if (project.value === "home") params.set("project", "");
    else if (isProjectValue(project.value)) params.set("project", project.value);
    return params;
  };
  const request = (params, suffix = "", options) => molisWorkRequest(path + suffix + (params.toString() ? "?" + params : ""), options);

  const scopeKindOf = (entry) => {
    if (entry.kind === "directory-grant") return entry.project_id ? "space" : entry.every_space ? "home" : "device";
    if (entry.project_id) return "space";
    if (entry.owner === "desktop-app" || entry.owner === "computer" || entry.owner === "browser" || entry.owner === "local-directory") return "device";
    return "home";
  };

  const isBlockedEntry = (entry) => entry.status === "denied" || entry.status === "blocked" || ((entry.owner === "desktop-app" || entry.owner === "browser") && entry.status === "restricted");

  const originKindOf = (entry) => {
    if (isBlockedEntry(entry)) return "deny";
    if (entry.kind === "directory-grant") return "hand";
    if (entry.owner === "plugin" || entry.owner === "uninstalled-plugin") return "install";
    if (entry.source?.kind === "approval" || entry.owner === "work-delegation" || entry.owner === "agent-review" || entry.owner === "desktop-app" || entry.owner === "command" || entry.owner === "browser") return "approve";
    return "hand";
  };

  const groupKindOf = (entry) => {
    if (isBlockedEntry(entry)) return "deny";
    if (entry.kind === "directory-grant" || entry.owner === "local-directory" || entry.owner === "workspace") return "folders";
    if (entry.owner === "plugin" || entry.owner === "uninstalled-plugin") return "plugins";
    if (entry.owner === "work-delegation" || entry.owner === "assistant-policy" || entry.owner === "command" || entry.owner === "assistant" || entry.owner === "agent") return "ai";
    if (entry.owner === "cross-space" || entry.owner === "reference" || entry.owner === "automation") return "time";
    return "ext";
  };

  const groupIconOf = (group) => ({ folders: "folder", ai: "zap", plugins: "package", ext: "link", time: "clock", deny: "blocked" }[group] || "lock");

  const syncScopeUi = () => {
    const val = project.value;
    const scope = !val ? "all" : val === "device" ? "device" : val === "home" ? "home" : "space";
    root.dataset.scope = scope;
    root.dataset.owner = owner.value;
    if (scopeBar) {
      for (const btn of scopeBar.querySelectorAll("[data-authorization-scope]")) {
        btn.setAttribute("aria-pressed", String(btn.dataset.authorizationScope === scope));
      }
      if (spacePill && isProjectValue(val)) spacePill.textContent = projectLabelOf(val);
    }
    const showClient = owner.value === "mcp-client";
    client.hidden = !showClient;
  };

  const unifiedRows = () => {
    const dirRows = dirGrants.map(g => ({
      kind: "directory-grant",
      owner: "local-directory",
      id: g.grant_id,
      title: g.root,
      hint: (g.project_id ? g.project_name : g.every_space ? ui("workbench.authorization.scope-home") : ui("workbench.authorization.scope-device")) + (g.granted_at ? " · " + date(g.granted_at) : ""),
      status: g.directory_status === "changed" ? "gone" : "active",
      project_id: g.project_id || null,
      every_space: Boolean(g.every_space),
      changes: ["revoke"],
      raw: g,
    }));
    const authRows = grants.map(g => ({
      kind: "grant",
      owner: g.owner,
      id: g.id,
      title: g.title,
      hint: [g.project_id ? projectLabelOf(g.project_id) : "", g.reason || (g.scope && g.scope[0]) || "", g.recent_use_at ? date(g.recent_use_at) : ""].filter(Boolean).join(" · "),
      status: g.status,
      project_id: g.project_id || null,
      actor: g.actor,
      scope: g.scope || [],
      source: g.source,
      changes: g.changes || [],
      expected: g.expected,
      uninstalled: g.owner === "uninstalled-plugin" || g.status === "uninstalled",
      raw: g,
    }));
    return [...dirRows, ...authRows];
  };

  const matchesFilters = (item) => {
    const scope = root.dataset.scope || "all";
    const itemScope = scopeKindOf(item);
    if (scope === "device" && itemScope !== "device") return false;
    if (scope === "home" && itemScope !== "home") return false;
    if (scope === "space") {
      const pid = activeProjectId();
      if (pid && item.project_id && item.project_id !== pid) return false;
    }
    if (owner.value && item.owner !== owner.value) return false;
    if (originFilter.value && originKindOf(item) !== originFilter.value) return false;
    const needle = lower(search.value.trim());
    if (needle) {
      const hay = [item.title, item.hint, item.actor, ...(item.scope || [])].map(lower).join(" ");
      if (!hay.includes(needle)) return false;
    }
    return true;
  };

  const paintSummary = (items) => {
    const active = items.filter(i => originKindOf(i) !== "deny" && i.status !== "revoked");
    const countOrigin = kind => active.filter(i => originKindOf(i) === kind).length;
    summaryEl.replaceChildren();
    const total = el("span"); total.append(el("b", "", ui("workbench.authorization.sum-total", { count: active.length })));
    summaryEl.append(total);
    for (const [kind, icName] of [["hand", "user"], ["install", "package"], ["approve", "check"]]) {
      const span = el("span");
      span.append(iconSvg(icName), document.createTextNode(ui(ORIGIN_WORD[kind]) + " "), el("b", "", String(countOrigin(kind))));
      summaryEl.append(span);
    }
  };

  const paintList = () => {
    const all = unifiedRows();
    const shown = all.filter(matchesFilters);
    paintSummary(shown);
    list.replaceChildren();
    const order = [
      ["folders", ui("workbench.authorization.grp-folders"), null],
      ["ai", ui("workbench.authorization.grp-ai"), ui("workbench.authorization.grp-ai-note")],
      ["plugins", ui("workbench.authorization.grp-plugins"), ui("workbench.authorization.grp-plugins-note")],
      ["ext", ui("workbench.authorization.grp-ext"), null],
      ["time", ui("workbench.authorization.grp-time"), null],
      ["deny", ui("workbench.authorization.grp-deny"), null],
    ];
    let renderedGroups = 0;
    for (const [grp, title, note] of order) {
      const rows = shown.filter(i => groupKindOf(i) === grp);
      if (!rows.length) continue;
      renderedGroups++;
      const tpl = root.querySelector("template[data-authorization-group-template]");
      const section = tpl.content.firstElementChild.cloneNode(true);
      section.dataset.authorizationGroup = grp;
      if (grp === "folders") {
        section.classList.add("local-directory-settings");
        section.dataset.localDirectorySettings = "";
      }
      const heading = section.querySelector("h2");
      if (heading) heading.textContent = grp === "folders" ? ui("workbench.settings-local-directories.local-folders") : title;
      const card = section.querySelector("div");
      if (card) card.classList.add("up-perm-card");
      for (const item of rows) {
        const isDir = item.kind === "directory-grant";
        const rowEl = el("div", isDir ? "up-grant authorization-row local-directory-grant" : "up-grant authorization-row");
        rowEl.dataset.authorizationRow = identity(item);
        if (isDir) rowEl.dataset.grantId = item.id;
        if (item.status === "revoked") rowEl.setAttribute("data-revoked", "");
        if (item.uninstalled) rowEl.setAttribute("data-away", "");
        const tile = el("span", "up-grant-tile");
        tile.append(iconSvg(groupIconOf(grp)));
        const copy = el("span", "up-grant-copy");
        const originKind = originKindOf(item);
        const originLabel = ui(ORIGIN_WORD[originKind]);
        if (isDir) {
          const g = item.raw;
          copy.append(el("code", "local-directory-root", g.root));
          const changed = g.directory_status === "changed";
          copy.append(el("p", changed ? "settings-form-error" : "up-grant-hint", changed
            ? ui("workbench.settings-local-directories.no-longer-valid-original-folder-could-not-be") : ui("workbench.settings-local-directories.folder-verified")));
          const scopeLine = (g.project_id ? ui("workbench.settings-local-directories.project-named", { name: g.project_name }) : (g.every_space ? ui("workbench.settings-local-directories.every-space") : ui("workbench.settings-local-directories.personal-space")))
            + (g.granted_at ? " · " + ui("workbench.settings-local-directories.allowed-at", { at: dirWhen(g.granted_at) }) : "");
          const hintEl = el("span", "up-grant-hint", scopeLine);
          hintEl.append(el("span", "up-origin-inline", " · " + originLabel));
          copy.append(hintEl);
          copy.append(el("p", "up-grant-hint", g.read_count
            ? ui("workbench.settings-local-directories.reads-n", { n: g.read_count }) + (g.last_read_at ? " · " + ui("workbench.settings-local-directories.last-at", { at: dirWhen(g.last_read_at) }) : "")
            : ui("workbench.settings-local-directories.not-read-yet")));
          if (Array.isArray(g.reads) && g.reads.length) {
            const details = el("details", "local-directory-reads");
            details.append(el("summary", "", ui("workbench.settings-local-directories.recent-reads")));
            const reads = el("ul", "settings-list");
            for (const read of g.reads) reads.append(el("li", "", dirWhen(read.at) + " · " + (DIR_BY[read.origin] || read.origin) + " · " + read.outcome));
            details.append(reads);
            copy.append(details);
          }
        } else {
          const strong = el("strong", "", item.title);
          if (item.uninstalled) strong.append(el("em", "up-away-tag", ui("workbench.authorization.gone-tag")));
          const hintEl = el("span", "up-grant-hint", item.status === "revoked" ? ui("workbench.authorization.revoked") : item.hint);
          const originInline = el("span", "up-origin-inline", " · " + originLabel);
          hintEl.append(originInline);
          copy.append(strong, hintEl);
        }
        const originPill = el("span", "up-origin", originLabel);
        originPill.dataset.origin = originKind;
        const actions = el("div", "up-grant-actions");
        if (item.kind === "grant" && item.changes.includes("narrow")) {
          const narrowBtn = button(ui("workbench.authorization.adjust-scope"), () => { void openNarrow(item.raw); }, "ghost", "sm");
          actions.append(narrowBtn);
        }
        if (item.status !== "revoked" && item.changes.includes("revoke")) {
          const actLabel = grp === "deny" ? ui("workbench.authorization.unblock") : isDir ? ui("workbench.settings-local-directories.withdraw") : ui("workbench.authorization.revoke");
          const actBtn = button(actLabel, () => { void revokeRow(item, actBtn); }, "secondary", "sm");
          if (isDir) actBtn.setAttribute("aria-label", ui("workbench.settings-local-directories.withdraw-named", { path: item.title }));
          actBtn.dataset.authorizationRevoke = "";
          actions.append(actBtn);
        }
        rowEl.append(tile, copy, originPill, actions);
        card.append(rowEl);
      }
      if (note) card.append(el("p", "up-grant-note", note));
      list.append(section);
    }
    const isEmpty = renderedGroups === 0;
    const loadFailed = authFailed || dirFailed || ownersFailed;
    const hasFilter = Boolean(search.value.trim() || originFilter.value || owner.value);
    if (isEmpty && loadFailed) {
      emptyEl.hidden = true;
      if (authFailed || dirFailed || allOwnersFailed) summaryEl.replaceChildren();
      return;
    }
    emptyEl.hidden = !isEmpty || hasFilter;
    if (isEmpty && hasFilter) list.append(muted(ui("workbench.authorization.empty")));
  };

  async function revokeRow(item, trigger) {
    if (saving) return;
    saving = true;
    trigger.disabled = true;
    banner.hidden = true;
    try {
      if (item.kind === "directory-grant") {
        await molisWorkRequest("/api/host/directory-grants/grant/" + encodeURIComponent(item.id), { method: "DELETE" });
        dirGrants = dirGrants.filter(g => g.grant_id !== item.id);
      } else {
        const saved = await request(query(), "", { method: "POST", body: { owner: item.owner, id: item.id, expected: item.expected, kind: "revoke" } });
        grants = grants.map(g => identity(g) === identity(saved) ? saved : g);
      }
      window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
      showToast(ui("workbench.authorization.revoked-toast", { title: item.title }));
      paintList();
    } catch (failure) {
      problem(banner, failure);
      trigger.disabled = false;
    } finally { saving = false; }
  }

  ${AUTHORIZATION_SCOPE_LISTS}
  const exactView = ${exactParameterView.toString()};
  function paintNarrowDetail(current, feedback) {
    detail.hidden = false;
    detail.replaceChildren();
    const head = el("div", "up-detail-head");
    head.append(el("h2", "", current.title), button(ui("common.control.close"), () => { selectedNarrow = null; detail.hidden = true; detail.replaceChildren(); }, "ghost", "sm"));
    detail.append(head);
    const scope = el("div", "authorization-scope"), change = el("div", "authorization-actions");
    const edits = current.changes.includes("narrow");
    const allowed = key => !removed.has(key);
    let selection, narrowBtn;
    const setAllowed = (key, on) => { on ? removed.delete(key) : removed.add(key); if (narrowBtn) narrowBtn.disabled = !removed.size; };
    const check = (labelText, checked, update) => {
      const label = el("label", "settings-check"), box = el("input", "", "", { type: "checkbox", checked, disabled: !edits, onchange: () => update(box.checked) });
      label.append(box, labelText);
      return label;
    };
    if (current.candidates?.length) {
      const operationKey = (item, index) => item.scope_index + ":" + index;
      const valueKey = (key, target, value) => JSON.stringify([key, target.key, value.id]);
      scope.append(scopeList(current.candidates, item => {
        const group = el("section", "authorization-candidate"); group.append(el("h3", "", item.title));
        if (item.exact_parameters) group.append(exactView(el, item.exact_parameters, ui("workbench.authorization.exact-parameters")));
        if (item.operations) group.append(scopeList(item.operations, (operation, index) => {
          const key = operationKey(item, index);
          const field = el("fieldset", "authorization-operation");
          const toggle = check(titleOf(operation), allowed(key), on => { setAllowed(key, on); targets.disabled = !on; });
          const targets = el("fieldset", "authorization-targets"); targets.disabled = !allowed(key);
          field.append(toggle, targets);
          targets.append(scopeList(operation.targets, target => {
            const options = el("fieldset", "authorization-targets");
            options.append(el("legend", "", titleOf(target)), scopeList(target.values, value => {
              const name = word(value.label);
              if (target.values.length === 1) return value.id ? targetId(value.id, name) : muted(name);
              const id = valueKey(key, target, value), row = el("div");
              row.append(check(name, allowed(id), on => setAllowed(id, on)), targetId(value.id, ui("workbench.authorization.object-id")));
              return row;
            }));
            return options;
          }));
          return field;
        }));
        return group;
      }));
      selection = () => current.candidates.flatMap(item => {
        if (!item.operations) return allowed(item.scope_index) ? [{ scope_index: item.scope_index }] : [];
        const operations = item.operations.flatMap((operation, index) => {
          const key = operationKey(item, index);
          if (!allowed(key)) return [];
          const targets = operation.targets.map(target => ({ key: target.key,
            ids: target.values.filter(value => allowed(valueKey(key, target, value))).map(value => value.id) }));
          return targets.every(target => target.ids.length) ? [{ row_index: index, targets }] : [];
        });
        return operations.length ? [{ scope_index: item.scope_index, operations }] : [];
      });
    }
    detail.append(scope);
    if (edits && selection) {
      narrowBtn = button(ui("workbench.authorization.narrow"), () => void saveNarrow(current, selection()), "secondary", "sm");
      narrowBtn.disabled = !removed.size;
      change.append(narrowBtn);
    }
    const status = muted(feedback || ""); status.setAttribute("role", "status"); status.dataset.authorizationStatus = "";
    const err = el("p", "settings-form-error", "", { role: "alert", hidden: true });
    detail.append(change, status, err);
    detail.report = failure => problem(err, failure);
  }

  async function openNarrow(selected) {
    const next = ++detailGeneration, params = query();
    selectedNarrow = selected;
    detail.hidden = false; detail.replaceChildren(muted(ui("workbench.authorization.loading"))); busy(detail, true);
    params.set("owner", selected.owner); params.set("id", selected.id);
    try {
      const current = await request(params);
      if (next !== detailGeneration || !root.isConnected) return;
      removed = new Set();
      paintNarrowDetail(current);
      detail.focus({ preventScroll: true });
    } catch (failure) {
      if (next === detailGeneration && root.isConnected) { detail.replaceChildren(el("p", "settings-form-error", "", { role: "alert" })); problem(detail.firstChild, failure); }
    } finally { if (next === detailGeneration) busy(detail, false); }
  }

  async function saveNarrow(current, keep) {
    if (saving) return;
    saving = true;
    try {
      const saved = await request(query(), "", { method: "POST", body: { owner: current.owner, id: current.id, expected: current.expected, kind: "narrow", keep } });
      window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
      grants = grants.map(g => identity(g) === identity(saved) ? saved : g);
      removed.clear();
      paintList();
      paintNarrowDetail(saved, ui("workbench.authorization.updated"));
    } catch (failure) { detail.report?.(failure); }
    finally { saving = false; }
  }

  const scopeName = kind => ui(kind === "project_default" ? "workbench.authorization.project-default" : kind === "ancestor_minimum" ? "workbench.authorization.ancestor-minimum" : "workbench.authorization.object-rule");
  const ruleName = r => r.scope.kind === "project_default" ? r.owner_title || ui("workbench.authorization.project-default")
    : [scopeName(r.scope.kind), r.owner_title, r.scope.subject?.id].filter(Boolean).join(" · ");

  function paintRules() {
    const pid = activeProjectId();
    if (!pid) { rulesSection.hidden = true; return; }
    if (rulesErrorReason !== null) {
      rulesSection.hidden = false;
      ruleSwitch.disabled = true;
      ruleList.replaceChildren();
      problem(ruleError, rulesErrorReason);
      return;
    }
    if (!policy) { rulesSection.hidden = true; return; }
    ruleError.hidden = true;
    rulesSection.hidden = false;
    ruleSwitch.checked = Boolean(policy.project_default_requires_person);
    ruleSwitch.disabled = saving;
    ruleList.replaceChildren();
    const activeRules = (policy.rules || []).filter(r => r.state === "active" && r.scope.kind !== "project_default");
    for (const rule of activeRules) {
      const rowEl = el("div", "up-grant up-rule-row");
      const copy = el("span", "up-grant-copy");
      copy.append(el("strong", "", ruleName(rule)), el("span", "up-grant-hint", ui(rule.requires_person ? "workbench.authorization.person-required" : "workbench.authorization.no-extra-rule") + (rule.created_at ? " · " + date(rule.created_at) : "")));
      const withdrawBtn = button(ui("workbench.authorization.revoke"), () => void submitRule({ kind: "withdraw", id: rule.id }), "ghost", "sm");
      rowEl.append(copy, withdrawBtn);
      ruleList.append(rowEl);
    }
  }

  async function submitRule(body) {
    const pid = activeProjectId();
    if (!pid || saving || !policy) return;
    const previousChecked = Boolean(policy.project_default_requires_person);
    saving = true;
    ruleSwitch.disabled = true;
    ruleError.hidden = true;
    ruleStatus.hidden = true;
    try {
      const params = new URLSearchParams({ project: pid });
      policy = await request(params, "/project-rules", { method: "POST", body });
      ruleStatus.textContent = ui("workbench.authorization.updated");
      ruleStatus.hidden = false;
      paintRules();
    } catch (failure) {
      problem(ruleError, failure);
      if (body.kind === "set") ruleSwitch.checked = previousChecked;
    } finally {
      saving = false;
      ruleSwitch.disabled = false;
    }
  }

  ruleSwitch?.addEventListener("change", () => {
    if (!policy) return;
    void submitRule({ kind: "set", scope: { kind: "project_default" }, requires_person: ruleSwitch.checked });
  });
  ruleForm?.addEventListener("submit", event => {
    event.preventDefault();
    if (!policy) return;
    void submitRule({ kind: "set", scope: { kind: "project_default" }, requires_person: ruleSwitch.checked });
  });

  // 命令执行: the Host's reading of the selected space's tier and sandbox, switched in place with a one-step undo.
  let tierState = null, tierFailure = null, tierSaving = false, tierUndoTo = null;
  const TIER_HINT = { cautious: "workbench.authorization.command-tier-hint-cautious", "workspace-auto": "workbench.authorization.command-tier-hint-workspace" };
  function paintTier() {
    const pid = activeProjectId(), state = tierState?.partition_id === pid && tierState.exists ? tierState : null;
    tierSection.hidden = !pid || !state && tierFailure === null;
    if (tierSection.hidden) return;
    if (tierFailure !== null) problem(tierError, tierFailure);
    const on = state?.tier === "workspace-auto", sandbox = state?.sandbox === true, paused = on && !sandbox;
    tierSwitch.setAttribute("aria-busy", String(tierSaving));
    for (const choice of tierSwitch.querySelectorAll("[data-authorization-tier-choice]")) {
      const value = choice.dataset.authorizationTierChoice, needsSandbox = value === "workspace-auto" && !on && !sandbox;
      choice.setAttribute("aria-pressed", String(value === state?.tier));
      // Without a working sandbox the efficient workspace would let nothing run by itself, so it is not offered; cautious always is.
      choice.disabled = !state || tierSaving || needsSandbox;
      if (needsSandbox) choice.setAttribute("aria-describedby", "command-tier-sandbox"); else choice.removeAttribute("aria-describedby");
    }
    for (const mark of tierSection.querySelectorAll("[data-authorization-tier-sandbox]")) mark.hidden = !state || (mark.dataset.authorizationTierSandbox === "present") !== sandbox;
    if (paused) tierRow.setAttribute("data-paused", ""); else tierRow.removeAttribute("data-paused");
    tierHint.textContent = state ? ui(paused ? "workbench.authorization.command-tier-hint-paused" : TIER_HINT[state.tier]) : "";
    tierPreview.hidden = on;
    tierSandboxHint.textContent = state ? ui(sandbox ? "workbench.authorization.command-tier-sandbox-present-hint" : "workbench.authorization.command-tier-sandbox-missing-hint") : "";
    tierSet.hidden = !on || !state.set_at;
    tierSet.textContent = on && state.set_at ? ui("workbench.authorization.command-tier-set", { time: { kind: "date", at: state.set_at, style: "datetime" } }) : "";
  }

  async function saveTier(tier, undoing) {
    const pid = activeProjectId(), before = tierState?.tier;
    if (!pid || !before || tierSaving) return;
    tierSaving = true;
    tierError.hidden = true;
    paintTier();
    try {
      const next = await request(new URLSearchParams({ project: pid }), "/command-tier", { method: "POST", body: { tier } });
      if (activeProjectId() !== pid || !root.isConnected) return;
      tierState = next;
      tierFailure = null;
      tierUndoTo = undoing ? null : before;
      tierStatus.hidden = undoing;
      if (!undoing) tierStatusText.textContent = ui(next.tier === "workspace-auto" ? "workbench.authorization.command-tier-on" : "workbench.authorization.command-tier-off");
    } catch (failure) { problem(tierError, failure); }
    finally {
      tierSaving = false;
      paintTier();
      // Undo takes its own line away; the switch it put back keeps the keyboard.
      if (undoing && tierStatus.hidden) tierSwitch.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
    }
  }
  tierSwitch?.addEventListener("click", event => {
    const choice = event.target.closest("[data-authorization-tier-choice]");
    if (!choice || choice.disabled || !tierState || choice.dataset.authorizationTierChoice === tierState.tier) return;
    void saveTier(choice.dataset.authorizationTierChoice, false);
  });
  tierUndo?.addEventListener("click", () => { if (tierUndoTo) void saveTier(tierUndoTo, true); });

  async function loadReviews(take) {
    const rgen = ++reviewsGeneration;
    busy(reviewsBody, true);
    reviewsBody.replaceChildren(muted(ui("workbench.authorization.loading")));
    try {
      const params = query();
      if (take) params.set("take", String(take));
      const history = await request(params, "/reviews");
      if (rgen !== reviewsGeneration || !root.isConnected) return;
      reviewsLoaded = true;
      reviewsBody.replaceChildren();
      if (!history.rows?.length) { reviewsBody.append(muted(ui("workbench.authorization.review-empty"))); return; }
      const ul = el("ul", "up-reviews-list");
      for (const item of history.rows) {
        const li = el("li", "up-review-row");
        const main = el("div", "up-review-main");
        main.append(el("strong", "", item.title), el("span", "up-grant-hint", [projectLabelOf(item.project_id), item.decision, item.source || who(item.person), date(item.at)].filter(Boolean).join(" · ")));
        li.append(main);
        ul.append(li);
      }
      reviewsBody.append(ul);
      if (history.omitted) {
        const more = Math.min(100, history.omitted);
        reviewsBody.append(button(ui("workbench.authorization.review-omitted", { count: more }), () => void loadReviews(history.rows.length + more)));
      }
    } catch (failure) {
      if (rgen !== reviewsGeneration || !root.isConnected) return;
      reviewsBody.replaceChildren();
      const err = el("p", "settings-form-error", "", { role: "alert" });
      problem(err, failure);
      reviewsBody.append(err);
    } finally {
      if (rgen === reviewsGeneration) busy(reviewsBody, false);
    }
  }

  reviewsDisclosure?.addEventListener("toggle", () => {
    if (reviewsDisclosure.open && !reviewsLoaded) void loadReviews();
  });

  async function load() {
    syncScopeUi();
    const next = ++generation;
    banner.hidden = true;
    if (ruleError) ruleError.hidden = true;
    busy(list, true);
    reviewsLoaded = false;
    if (reviewsDisclosure?.open) void loadReviews();
    try {
      const params = query();
      if (owner.value) params.set("owner", owner.value);
      if (owner.value === "mcp-client" && client.value) params.set("client", client.value);
      const pid = activeProjectId();
      // A different space starts without the last space's switch outcome or its undo.
      if (tierState?.partition_id !== pid) { tierStatus.hidden = true; tierUndoTo = null; }
      paintTier();
      const [authRes, dirRes, rulesRes, tierRes] = await Promise.allSettled([
        request(params),
        molisWorkRequest("/api/host/directory-grants"),
        pid ? request(new URLSearchParams({ project: pid }), "/project-rules") : Promise.resolve(null),
        pid ? request(new URLSearchParams({ project: pid }), "/command-tier") : Promise.resolve(null),
      ]);
      if (next !== generation || !root.isConnected) return;
      authFailed = false;
      dirFailed = false;
      ownersFailed = false;
      allOwnersFailed = false;
      rulesErrorReason = null;
      if (authRes.status === "fulfilled") {
        const answer = authRes.value;
        const last = client.value;
        client.replaceChildren(new Option(ui("workbench.authorization.all-clients"), ""));
        for (const item of answer.clients || []) client.add(new Option(item.title, item.id));
        client.value = (answer.clients || []).some(item => item.id === last) ? last : "";
        grants = answer.entries || [];
        const failed = (answer.owners || []).filter(item => item.state === "failed");
        ownersFailed = failed.length > 0;
        allOwnersFailed = failed.length > 0 && failed.length === (answer.owners || []).length;
        if (failed.length) { banner.textContent = allOwnersFailed ? ui("workbench.authorization.failed") : ui("workbench.authorization.partial", { owners: globalThis.listArg(failed.map(item => ui(OWNER_WORD[item.owner]))) }); banner.hidden = false; }
      } else {
        grants = [];
        authFailed = true;
        problem(banner, authRes.reason);
      }
      if (dirRes.status === "fulfilled") {
        dirGrants = Array.isArray(dirRes.value?.grants) ? dirRes.value.grants : [];
      } else {
        dirGrants = [];
        dirFailed = true;
        if (banner.hidden) problem(banner, dirRes.reason);
      }
      if (rulesRes.status === "fulfilled") {
        policy = rulesRes.value;
      } else {
        policy = null;
        rulesErrorReason = rulesRes.reason;
      }
      if (tierRes.status === "fulfilled") {
        tierState = tierRes.value;
        tierFailure = null;
        tierError.hidden = true;
      } else {
        tierState = null;
        tierFailure = tierRes.reason;
      }
      syncScopeUi();
      paintList();
      paintRules();
      paintTier();
    } finally {
      if (next === generation) busy(list, false);
    }
  }

  if (scopeBar) {
    for (const btn of scopeBar.querySelectorAll("[data-authorization-scope]")) {
      btn.addEventListener("click", () => {
        const target = btn.dataset.authorizationScope;
        if (target === "all") project.value = "";
        else if (target === "device") project.value = "device";
        else if (target === "home") project.value = "home";
        else if (target === "space") {
          const firstProject = [...project.options].find(o => isProjectValue(o.value));
          if (firstProject && !isProjectValue(project.value)) project.value = firstProject.value;
        }
        void load();
      });
    }
  }
  for (const select of [project, owner, client]) select.addEventListener("change", () => { void load(); });
  originFilter.addEventListener("change", paintList);
  search.addEventListener("input", paintList);
  part("reload").addEventListener("click", () => { void load(); });
  window.addEventListener("molis:authorization-changed", () => { if (root.isConnected && !saving) void load(); });
  syncScopeUi();
  void load();
};
globalThis.molisWorkBindAuthorizationSettings(document);
`;

export const AUTHORIZATION_SETTINGS_STYLES = PERSONAL_CROSS_SPACE_STYLES + `
.up-perm-page{min-width:0;max-width:100%}
.authorization-settings-body{flex:1;min-height:0;min-width:0;max-width:100%;overflow:auto;padding-bottom:40px}
.up-scope-wrap{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:12px;min-width:0;max-width:100%}
.up-scope{flex:0 1 auto}
.up-scope-select{width:auto;max-width:min(240px,100%);min-width:0}
.up-tier-section{margin-bottom:16px;min-width:0}
.up-tier-section .mw-setting-row__control{flex:none;align-self:center}
.up-tier-row[data-paused] .mw-setting-row__copy>span{color:var(--ink)}
.up-tier-msg{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin:0;padding:8px 0;color:var(--ink-soft);font-size:var(--type-note-size,12px)}
.up-tier-msg[hidden]{display:none}
.up-tier-msg>svg{flex:none;width:14px;height:14px;color:var(--green)}
.up-tier-msg>span{flex:1 1 16em;min-width:0}
.up-tier-error{margin:8px 0 0}
.up-tier-facts{padding-block:12px}
.up-tier-facts__lead{margin:0 0 8px;color:var(--muted);font-size:var(--type-note-size,12px)}
.up-tier-facts__cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px 16px}
.up-tier-facts h3{margin:0 0 4px;color:var(--ink);font-size:var(--type-note-size,12px);font-weight:var(--weight-control);line-height:1.5}
.up-tier-facts ul{display:grid;gap:2px;margin:0;padding:0;list-style:none}
.up-tier-facts li{display:flex;align-items:baseline;gap:6px;color:var(--ink-soft);font-size:var(--type-note-size,12px);line-height:1.6}
.up-tier-facts li svg{flex:none;width:12px;height:12px;color:var(--muted);transform:translateY(2px)}
.up-tier-facts__can li svg{color:var(--green)}
.up-tier-foot{display:grid;gap:2px}
.up-sum{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;margin-bottom:12px;font-size:var(--type-note-size,12px);color:var(--muted)}
.up-sum span{display:inline-flex;align-items:center;gap:4px}
.up-sum b{color:var(--ink);font-weight:var(--weight-control);font-variant-numeric:tabular-nums}
.up-ic svg{width:14px;height:14px;display:block}
.authorization-tools{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:4px 0 14px;min-width:0;max-width:100%}
.authorization-tools>input{flex:1 1 180px;min-width:0}
.authorization-tools>:is(select,.mw-select-picker){flex:0 1 auto;width:auto;max-width:min(200px,100%);min-width:0}
.up-perm-groups{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;min-width:0}
.up-perm-card{display:grid;grid-template-columns:minmax(0,1fr);gap:0;min-width:0}
.up-grant{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;padding:10px 14px;border-bottom:1px solid var(--line);min-width:0}
.up-grant:last-of-type{border-bottom:0}
.up-grant[data-revoked]{opacity:.6}
.up-grant-tile{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex:none;border-radius:var(--r-control);background:var(--surface-soft);color:var(--muted)}
.up-grant-copy{flex:1 1 200px;min-width:0;display:grid;grid-template-columns:minmax(0,1fr);gap:2px}
.up-grant-copy strong{font-size:var(--type-control-size,13px);font-weight:var(--weight-control);color:var(--ink);overflow-wrap:anywhere}
.up-grant-hint{font-size:var(--type-note-size,12px);line-height:var(--type-note-line-height,1.5);color:var(--muted);overflow-wrap:anywhere}
.local-directory-settings .local-directory-root{overflow-wrap:anywhere;white-space:break-spaces}
.local-directory-grant .up-grant-copy p{margin:0}
.local-directory-reads{margin-top:4px;font-size:var(--type-note-size,12px);color:var(--muted)}
.local-directory-reads summary{cursor:pointer}
.up-away-tag{margin-inline-start:6px;padding:1px 6px;border-radius:var(--r-tag,6px);background:var(--surface-soft);color:var(--muted);font-style:normal;font-size:var(--type-note-size,12px);font-weight:400}
.up-origin{flex:none;padding:2px 8px;border-radius:var(--r-tag,6px);background:var(--surface-soft);color:var(--muted);font-size:var(--type-note-size,12px);white-space:nowrap}
.up-origin-inline{display:none}
.up-grant-actions{flex:none;display:inline-flex;align-items:center;gap:6px;margin-inline-start:auto}
.up-grant-note{margin:0;padding:8px 14px 10px;font-size:var(--type-note-size,12px);line-height:var(--type-note-line-height,1.5);color:var(--muted);border-top:1px solid var(--line);background:var(--surface-soft)}
.up-detail-panel{margin-top:12px;padding:14px;border:1px solid var(--line);border-radius:var(--r-card);background:var(--surface)}
.up-detail-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px}
.up-detail-head h2{margin:0;font-size:var(--type-section-size,15px)}
.authorization-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.authorization-operation,.authorization-targets{min-width:0;border:0;padding:0;margin:4px 0}
.authorization-targets{padding-inline-start:12px}
.up-rules-section{margin-top:18px}
.up-rule-form-foot{padding:0 14px 8px}
.up-rule-form-foot p{margin:4px 0 0;font-size:var(--type-note-size,12px)}
.up-rule-list{border-top:1px solid var(--line)}
.up-rule-list:empty{display:none}
.up-reviews-disclosure{margin-top:16px;padding-top:10px;border-top:1px solid var(--line)}
.up-reviews-summary{display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:var(--type-control-size,13px);color:var(--muted);list-style:none}
.up-reviews-summary::-webkit-details-marker{display:none}
.up-reviews-summary svg{width:14px;height:14px;transition:transform var(--dur-hover) var(--ease-out)}
.up-reviews-disclosure[open] .up-reviews-summary svg{transform:rotate(90deg)}
.up-reviews-body{margin-top:10px}
.up-reviews-list{list-style:none;margin:0;padding:0;border:1px solid var(--line);border-radius:var(--r-card);background:var(--paper)}
.up-review-row{padding:9px 14px;border-bottom:1px solid var(--line)}
.up-review-row:last-child{border-bottom:0}
.up-review-main{display:grid;gap:2px}
.up-review-main strong{font-size:var(--type-control-size,13px);font-weight:var(--weight-control);color:var(--ink)}
@media(max-width:520px){
  .up-tier-facts__cols{grid-template-columns:minmax(0,1fr)}
  .mw-toggle-group.up-scope{display:none}
  .up-scope-wrap,.authorization-tools{min-width:0;max-width:100%}
  .up-scope-select{width:100%;max-width:100%;min-width:0}
  .authorization-tools>input{flex:1 1 100%;max-width:100%;min-width:0}
  .authorization-tools>:is(select,.mw-select-picker){flex:1 1 140px;max-width:100%;min-width:0}
  .up-grant{flex-wrap:wrap;gap:8px 10px;padding:10px 12px}
  .up-grant-actions{margin-inline-start:auto}
  .up-origin{display:none}
  .up-origin-inline{display:inline}
}
`;
