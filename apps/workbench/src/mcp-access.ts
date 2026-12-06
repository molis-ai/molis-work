import { type MwTone, renderListToolbar, renderObjectRow, renderQuestionList, renderSettingRow, renderSettingsSection, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SettingsRenderPrimitives } from "./settings-renderer.js";
type Primitives = Pick<SettingsRenderPrimitives, "readText" | "escapeHtml">;

export interface McpAccessEntry {
  capability_id: string; version: number; provider_id: string;
  /** The Plugin whose action this is. Its declared title and description are shown as written. */
  plugin_id?: string;
  title: string; provider_title: string; description: string; kind: string;
  permissions: readonly string[];
  status: "ungranted" | "enabled" | "disabled" | "unavailable" | "public";
  reason?: string;
  can_enable: boolean;
  can_revoke: boolean;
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
export const mcpAccessEntryKey = (entry: Pick<McpAccessEntry, "capability_id" | "version" | "provider_id">) => JSON.stringify([entry.capability_id, entry.version, entry.provider_id]);

const tones: Partial<Record<McpAccessEntry["status"], Exclude<MwTone, "info">>> = { enabled: "success", public: "success" };
export function renderMcpAccessRows(model: Pick<McpAccessModel, "entries" | "query" | "filter">, p: Primitives): string {
  const { escapeHtml: e } = p;
  const needle = model.query.trim().toLocaleLowerCase();
  const entries = model.entries.filter(row => (!needle || `${row.title} ${row.description} ${row.provider_title} ${row.capability_id}`.toLocaleLowerCase().includes(needle))
    && (model.filter !== "granted" || row.can_revoke) && (model.filter !== "attention" || row.status === "unavailable"));
  // One capability is one row: what it is, its state, the one thing to do; who provides it and what it needs open in place.
  return `<p class="mw-settings-section__note mcp-access-count" role="status">${uiText("workbench.mcp-access.count-count", { count: entries.length })}</p>${entries.length ? entries.map(row => {
    const key = mcpAccessEntryKey(row);
    const action = (enabled: boolean, label: string) => `<button type="button" class="mw-btn mw-btn--secondary" data-mcp-grant="${e(key)}" data-grant-enabled="${enabled}">${uiText(label)}</button>`;
    return `<article class="mcp-access-row" data-grant-row="${e(key)}">${renderObjectRow({
      name: row.title, hint: row.description,
      state: { label: `${uiText.text(labels[row.status])}${row.reason ? ` · ${row.reason}` : ""}`, tone: tones[row.status] ?? "neutral",
        attrs: { "data-status": row.status, "data-mw-state": row.status === "enabled" || row.status === "public" ? "ready" : row.status === "ungranted" ? "reauth" : row.status === "disabled" ? "disabled" : "unavailable" } },
      action: `${row.can_enable ? action(true, "workbench.mcp-access.authorize-capability") : ""}${row.can_revoke ? action(false, "workbench.mcp-access.revoke-access") : ""}` || undefined,
      body: renderQuestionList({ rows: [
        { question: uiText.text("workbench.mcp-access.provider"), answer: `${e(row.provider_title)} · v${row.version} · ${uiText(row.kind === "query" ? "workbench.mcp-access.query" : row.kind === "judgment" ? "workbench.mcp-access.evaluation" : "workbench.mcp-access.action")} <code>${e(row.provider_id)}</code>` },
        { question: uiText.text("workbench.mcp-access.required-permissions"), answer: e(row.permissions.join(", ") || uiText.text("workbench.mcp-access.no-additional-permissions")) },
        { question: uiText.text("workbench.mcp-access.capabilities"), answer: `<code>${e(row.capability_id)}@${row.version}</code>` },
      ] }),
    })}</article>`;
  }).join("") : `<div class="settings-empty"><strong>${uiText("workbench.mcp-access.no-matching-capabilities")}</strong><span>${uiText("workbench.mcp-access.adjust-search-filters-select-another-scope")}</span></div>`}`;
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
