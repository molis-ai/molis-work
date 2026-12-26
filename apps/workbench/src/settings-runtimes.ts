import { format, type MwTone, renderListToolbar, renderObjectRow, renderQuestionList, renderSettingRow, renderSettingsSection, t as uiText, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SettingsRenderPrimitives } from "./settings-renderer.js";
import type { RuntimeIntegrationDetection } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { MolisWorkSettingsView } from "./settings-view.js";

type Primitives = Pick<SettingsRenderPrimitives, "readText" | "escapeHtml">;

export interface McpAccessEntry {
  capability_id: string; provider_id: string;
  /** The Plugin whose action this is. Its declared title and description are shown as written. */
  plugin_id?: string;
  title: string; provider_title: string; description: string; kind: string;
  permissions: readonly string[];
  status: "ungranted" | "enabled" | "disabled" | "unavailable" | "public";
  reason?: string;
  can_enable: boolean;
  can_revoke: boolean;
  /** In a chosen space: not this space's own but one of the Home's (the Shelf, the connections), the same in every space. Its answer holds everywhere. */
  everywhere?: true;
}
export interface McpAccessModel {
  client_id: string | null;
  project_id: string | null;
  clients: readonly { id: string; title: string }[];
  entries: readonly McpAccessEntry[];
  /** An outside client's switch in the chosen space (on or off); null for the built-in Agent or the Home-wide view, which have none. */
  client_switch: boolean | null;
  query: string;
  filter: string;
  scope_error?: string;
}
const labels: Record<McpAccessEntry["status"], string> = { ungranted: "workbench.mcp-access.not-authorized", enabled: "workbench.mcp-access.authorized", disabled: "workbench.mcp-access.access-revoked", unavailable: "workbench.mcp-access.unavailable", public: "workbench.mcp-access.available-default" };
export const mcpAccessEntryKey = (entry: Pick<McpAccessEntry, "capability_id" | "provider_id">) => JSON.stringify([entry.capability_id, entry.provider_id]);

const tones: Partial<Record<McpAccessEntry["status"], Exclude<MwTone, "info">>> = { enabled: "success", public: "success" };
export function renderMcpAccessRows(model: Pick<McpAccessModel, "entries" | "query" | "filter">, p: Primitives): string {
  const { escapeHtml: e } = p;
  const needle = model.query.trim().toLocaleLowerCase();
  const entries = model.entries.filter(row => (!needle || `${row.title} ${row.description} ${row.provider_title} ${row.capability_id}`.toLocaleLowerCase().includes(needle))
    && (model.filter !== "granted" || row.can_revoke) && (model.filter !== "attention" || row.status === "unavailable"));
  // One capability is one row: what it is, its state, the one thing to do; who provides it and what it needs open in place.
  const render = (row: McpAccessEntry) => {
    const key = mcpAccessEntryKey(row);
    const action = (enabled: boolean, label: string) => `<button type="button" class="mw-btn mw-btn--secondary" data-mcp-grant="${e(key)}" data-grant-enabled="${enabled}">${uiText(label)}</button>`;
    return `<article class="mcp-access-row" data-grant-row="${e(key)}">${renderObjectRow({
      name: row.title, hint: row.description,
      state: { label: `${uiText.text(labels[row.status])}${row.reason ? ` · ${row.reason}` : ""}`, tone: tones[row.status] ?? "neutral",
        attrs: { "data-status": row.status, "data-mw-state": row.status === "enabled" || row.status === "public" ? "ready" : row.status === "ungranted" ? "reauth" : row.status === "disabled" ? "disabled" : "unavailable" } },
      action: `${row.can_enable ? action(true, "workbench.mcp-access.authorize-capability") : ""}${row.can_revoke ? action(false, "workbench.mcp-access.revoke-access") : ""}` || undefined,
      body: renderQuestionList({ rows: [
        { question: uiText.text("workbench.mcp-access.provider"), answer: `${e(row.provider_title)} · ${uiText(row.kind === "query" ? "workbench.mcp-access.query" : row.kind === "judgment" ? "workbench.mcp-access.evaluation" : "workbench.mcp-access.action")} <code>${e(row.provider_id)}</code>` },
        { question: uiText.text("workbench.mcp-access.required-permissions"), answer: format.list(row.permissions) || uiText("workbench.mcp-access.no-additional-permissions") },
        { question: uiText.text("workbench.mcp-access.capabilities"), answer: `<code>${e(row.capability_id)}</code>` },
      ] }),
    })}</article>`;
  };
  const here = entries.filter(row => !row.everywhere), everywhere = entries.filter(row => row.everywhere);
  const count = `<p class="mw-settings-section__note mcp-access-count" role="status">${uiText("workbench.mcp-access.count-count", { count: entries.length })}</p>`;
  return `${count}${entries.length ? `${here.map(render).join("")}${everywhere.length
    ? `<div data-mcp-everywhere-group><p class="mw-settings-section__note"><strong>${uiText("workbench.mcp-access.everywhere")}</strong><br>${uiText("workbench.mcp-access.everywhere-note")}</p>${everywhere.map(render).join("")}</div>` : ""}` : `<div class="settings-empty"><strong>${uiText("workbench.mcp-access.no-matching-capabilities")}</strong><span>${uiText("workbench.mcp-access.adjust-search-filters-select-another-scope")}</span></div>`}`;
}
/**
 * An outside client's one switch in the chosen space (batch 113 BLIND-14): on, it reads and makes ordinary changes here; a send out or a
 * deletion still waits for the person's allow of that action. The built-in Agent and the Home-wide view have no switch.
 */
function renderClientSwitch(model: Pick<McpAccessModel, "client_switch">): string {
  if (model.client_switch === null) return "";
  const on = model.client_switch;
  return renderSettingRow({ name: uiText.text("workbench.mcp-access.space-switch"), hint: uiText.text("workbench.mcp-access.space-switch-hint"),
    attrs: { "data-mcp-client-switch-row": true, "data-mw-state": on ? "ready" : "disabled" },
    control: `<button type="button" class="mw-btn mw-btn--secondary" data-mcp-client-switch="${on ? "off" : "on"}" aria-pressed="${on}">${uiText(on ? "workbench.mcp-access.turn-off" : "workbench.mcp-access.turn-on")}</button>` });
}

export function renderMcpAccess(model: McpAccessModel, projects: readonly { project_id: string; display_name: string }[], p: Primitives): string {
  const { escapeHtml: e } = p;
  const scopes = projects;
  const known = model.clients.some(client => client.id === model.client_id);
  // Who, where, then look: three rows in one card. The third row says what to do next until a client is chosen, and
  // afterwards holds the one notice that the scope on screen is no longer the scope that was loaded.
  const scope = renderSettingsSection({ body: `${renderSettingRow({ label: true, name: uiText.text("workbench.mcp-access.client"),
      control: `<select name="client" data-mcp-client><option value="">${uiText("workbench.mcp-access.select-client")}</option>${model.clients.map(client => `<option value="${e(client.id)}"${client.id === model.client_id ? " selected" : ""}>${e(client.title)}</option>`).join("")}<option value="custom"${model.client_id && !known ? " selected" : ""}>${uiText("workbench.mcp-access.other-client")}</option></select>` })}${
    renderSettingRow({ label: true, name: uiText.text("workbench.mcp-access.client-identity"), attrs: { "data-mcp-custom": true, hidden: known || !model.client_id },
      control: `<input class="mw-input" type="text" name="client_custom" value="${known ? "" : e(model.client_id ?? "")}" placeholder="runtime:my-client" aria-label="${uiText("workbench.mcp-access.client-identity")}">` })}${
    renderSettingRow({ label: true, name: uiText.text("workbench.mcp-access.access-scope"),
      hint: `${uiText.text("workbench.mcp-access.all-sessions-client-share-these-grants-each-project")}${model.client_id?.startsWith("agent:") ? ` ${uiText.text("workbench.mcp-access.built-agent-also-needs-capabilities-chosen-task-character")}` : ""}`,
      control: `<select name="project" aria-label="${uiText("workbench.mcp-access.access-scope")}"><option value="">${uiText("workbench.mcp-access.global-capabilities")}</option>${scopes.map(project => `<option value="${e(project.project_id)}"${project.project_id === model.project_id ? " selected" : ""}>${e(project.display_name)}</option>`).join("")}</select>` })}${
    renderSettingRow({ name: uiText.text("workbench.mcp-access.what-it-may-use"), attrs: { "data-mcp-access-step": true },
      hint: model.client_id ? uiText.text("workbench.mcp-access.scope-changed-select-view-capabilities-load-before-continuing") : uiText.text("workbench.mcp-access.select-client-view-its-capabilities"),
      hintAttrs: model.client_id ? { "data-mcp-scope-pending": true, role: "status", hidden: true } : {},
      control: `<button type="submit" class="mw-btn mw-btn--secondary">${uiText("workbench.mcp-access.view-capabilities")}</button>` })}` });
  return `<section class="mcp-access" data-mcp-access data-client-id="${e(model.client_id ?? "")}" data-project-id="${e(model.project_id ?? "")}">
    ${model.scope_error ? `<p class="mcp-access-feedback" role="status">${e(model.scope_error)}</p>` : ""}
    <form class="mcp-access-scope" method="get" action="/settings/runtimes">${scope}</form>
    ${model.client_id ? `<div data-mcp-access-result>${renderSettingsSection({ title: uiText.text("workbench.mcp-access.capabilities"), id: "mcp-access-capabilities-title",
      lead: `<form class="mcp-access-search" data-mcp-access-search>${renderListToolbar({ label: uiText.text("workbench.mcp-access.search-capabilities"),
        search: `<input class="mw-input" type="search" name="q" value="${e(model.query)}" placeholder="${uiText("workbench.mcp-access.name-purpose-provider")}" aria-label="${uiText("workbench.mcp-access.search-capabilities")}">`,
        filters: `<select name="filter" aria-label="${uiText("workbench.mcp-access.show")}"><option value="">${uiText("workbench.mcp-access.all")}</option><option value="granted"${model.filter === "granted" ? " selected" : ""}>${uiText("workbench.mcp-access.authorized")}</option><option value="attention"${model.filter === "attention" ? " selected" : ""}>${uiText("workbench.mcp-access.needs-attention")}</option></select>`,
        end: `<button type="submit" class="mw-btn mw-btn--secondary">${uiText("workbench.mcp-access.update-list")}</button>` })}</form><p class="mcp-access-feedback" data-mcp-access-feedback hidden></p><button type="button" class="mw-btn mw-btn--secondary" data-mcp-access-refresh hidden>${uiText("workbench.mcp-access.refresh-confirm-status")}</button>`,
      body: `${renderClientSwitch(model)}<div data-mcp-access-rows>${renderMcpAccessRows(model, p)}</div>` })}</div>` : ""}
  </section>`;
}

type RuntimePrimitives = Pick<SettingsRenderPrimitives, "readText" | "escapeHtml" | "icon" | "settingsContextHref">;

function runtimeStatePresentation(state: RuntimeIntegrationDetection["connection_state"]): { label: string; tone: Exclude<MwTone, "info">; description: string } {
  if (state === "connected") return { label: uiText.text("workbench.settings-runtimes.connected"), tone: "success", description: uiText.text("workbench.settings-runtimes.mcp-points-at-install") };
  if (state === "needs_repair") return { label: uiText.text("workbench.settings-runtimes.needs-repair"), tone: "warning", description: uiText.text("workbench.settings-runtimes.older-incomplete-molis-work-connection-was-found") };
  if (state === "conflict") return { label: uiText.text("workbench.settings-runtimes.conflict"), tone: "danger", description: uiText.text("workbench.settings-runtimes.same-named-config-not-owned") };
  if (state === "molis_work_unavailable") return { label: uiText.text("workbench.settings-runtimes.install-incomplete"), tone: "danger", description: uiText.text("workbench.settings-runtimes.check-diagnostics-repair-molis-work-install-first") };
  if (state === "not_detected") return { label: uiText.text("workbench.settings-runtimes.not-found"), tone: "neutral", description: uiText.text("workbench.settings-runtimes.that-runtime-was-not-found-machine") };
  return { label: uiText.text("workbench.settings-runtimes.not-connected"), tone: "neutral", description: uiText.text("workbench.settings-runtimes.mcp-not-written") };
}

/**
 * 「外部 AI 工具」: one tool, one object row in a card (specs/screen-polish/p5-settings.md). The row says what it is and how it
 * stands; opened, it answers where it is installed and whether it connects. A tool that needs the person shows its one action on
 * the row. What stops every tool at once — Molis Work's own install — is said once at the top with the way out beside it, and
 * no row shows a button that cannot be pressed (POLISH-32).
 */
export function renderRuntimeSettings(view: MolisWorkSettingsView, primitives: RuntimePrimitives): string {
  const { escapeHtml, settingsContextHref } = primitives;
  const plan = (runtime: RuntimeIntegrationDetection, action: "connect" | "remove", label: string) => renderButton({
    label, variant: "secondary", size: "sm", attrs: { "data-runtime-plan": runtime.runtime_id, "data-runtime-action": action },
  });
  const path = (value: string | null) => value ? `<code>${escapeHtml(value)}</code>` : escapeHtml(uiText.text("workbench.settings-runtimes.executable-not-found"));
  const diagnostics = `<a class="mw-btn mw-btn--secondary mw-btn--sm" href="${escapeHtml(settingsContextHref("/settings/diagnostics", view.context_project ?? null))}">${uiText("workbench.settings-runtimes.open-diagnostics")}</a>`;
  const row = (runtime: RuntimeIntegrationDetection) => {
    const state = runtimeStatePresentation(runtime.connection_state);
    const connected = runtime.connection_state === "connected";
    // What stops every tool at once is said once, at the top of the page; its rows stay quiet.
    const blocked = runtime.connection_state === "molis_work_unavailable", missing = runtime.connection_state === "not_detected";
    const quiet = runtimeStatePresentation("not_connected");
    const action = connected || missing || blocked ? ""
      : plan(runtime, "connect", uiText.text(runtime.connection_state === "needs_repair" ? "workbench.settings-runtimes.preview-repair" : "workbench.settings-runtimes.review-connect"));
    return renderObjectRow({
      name: runtime.display_name,
      hint: blocked ? quiet.description : state.description,
      icon: "terminal",
      state: missing ? undefined : blocked ? { label: quiet.label, tone: "neutral" } : { label: state.label, tone: state.tone },
      action,
      attrs: { "data-runtime-row": runtime.runtime_id, "data-runtime-state": runtime.connection_state },
      body: renderQuestionList({ rows: [
        { question: uiText.text("workbench.settings-runtimes.where-installed"), answer: path(runtime.executable_path) },
        { question: uiText.text("workbench.settings-runtimes.where-config"), answer: path(runtime.config_path) },
        { question: uiText.text("workbench.settings-runtimes.does-it-connect"), answer: escapeHtml(state.description),
          action: connected ? plan(runtime, "remove", uiText.text("workbench.settings-runtimes.preview-removal")) : undefined },
      ] }),
    });
  };
  const of = (...states: RuntimeIntegrationDetection["connection_state"][]) => view.runtimes.filter(runtime => states.includes(runtime.connection_state));
  const section = (title: string, id: string, runtimes: readonly RuntimeIntegrationDetection[]) => runtimes.length
    ? renderSettingsSection({ title: uiText.text(title), id, body: runtimes.map(row).join("") }) : "";
  const unavailable = runtimeStatePresentation("molis_work_unavailable");
  const notice = of("molis_work_unavailable").length ? renderSettingsSection({ attrs: { "data-runtime-notice": true }, body: renderObjectRow({
    name: unavailable.label, hint: unavailable.description, icon: "circle-alert", className: "mw-object-row--alert", action: diagnostics }) }) : "";
  const here = view.runtimes.length ? `${notice}${section("workbench.settings-runtimes.connected", "runtimes-connected", of("connected", "needs_repair"))}${
      section("workbench.settings-runtimes.can-connect", "runtimes-available", of("not_connected", "conflict", "molis_work_unavailable"))}${
      section("workbench.settings-runtimes.not-found", "runtimes-missing", of("not_detected"))}`
    : `<div class="settings-empty"><strong>${uiText("workbench.settings-runtimes.no-runtime-could-be-detected")}</strong><span>${uiText("workbench.settings-runtimes.molis-work-itself-still-works-come-back-after")}</span></div>`;
  // Two parts (batch 113 settings directory): the tools used from here, then what they may use of Molis Work (the former 对外接入).
  return `<section class="settings-document" aria-labelledby="settings-title" data-runtime-settings>
    <header class="settings-heading"><h1 id="settings-title">${uiText("workbench.settings-sections.external-ai-tools")}</h1><p>${uiText("workbench.settings-runtimes.lead")}</p></header>
    <section class="settings-connection-section" aria-labelledby="runtimes-here-title"><header><div><h2 id="runtimes-here-title">${uiText("workbench.settings-runtimes.use-them-here")}</h2><p>${uiText("workbench.settings-runtimes.goal-tree-decisions-records-work-without-any-connection")}</p></div></header>${here}</section>
    <section class="settings-connection-section" aria-labelledby="runtimes-access-title" data-mcp-settings><header><div><h2 id="runtimes-access-title">${uiText("workbench.settings-runtimes.let-them-use-molis-work")}</h2><p>${uiText("workbench.settings-runtimes.select-client-choose-what-can-read-do")}</p></div></header>
      ${view.mcp_access ? renderMcpAccess(view.mcp_access, view.projects, primitives) : ""}
      <p class="settings-form-error" data-mcp-settings-error role="alert" hidden></p>
    </section>
  </section>`;
}
