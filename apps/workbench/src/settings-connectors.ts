import { CONNECTOR_DISPLAY_GROUPS } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { t as uiText, icon as designIcon, renderPluginIconImg, renderAlert, renderButton, renderStatusMark } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderFunctionsSettings } from "./judgment-rules/settings-ui.js";
import { CONNECTOR_USES, type ConnectorConnectionView } from "@molis-ai/molis-work-contracts/services/connector-host";
import { PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { renderToggleGroup } from "@molis-ai/molis-work-design-system";
import { connectorCardText, connectorName, CONNECTOR_SOURCE_MAX_CHARS, CONNECTOR_SUMMARY_MAX_CHARS, connectorPurpose, recommendedMethod, renderConnectorConnect, renderConnectorWays } from "./settings-connector-guide.js";
import { connectionOrder, renderConnectionAccount, renderConnectionManage, serviceState } from "./settings-connector-account.js";
import { renderConnectionItem, renderConnectionProgress, renderConnectionUseMatrix, type ConnectionUseCell } from "./service-connection-parts.js";
import type { ConnectorSettingsCardView, ConnectorSettingsConnection, MolisWorkSettingsView } from "./settings-view.js";
import { renderConnectorRequest } from "./settings-connector-request.js";
import { renderPluginSlots } from "./settings-plugin-slots.js";
import { RuntimePluginDirectory } from "./runtime-plugin-directory.js";
import { pluginSettingsNavItemsFrom } from "./plugin-settings-catalog.js";
import { listWorkbenchUiContributions } from "./ui-composition.js";

const GROUP_WORD = {
  models: "workbench.settings-connectors.models",
  code: "workbench.settings-connectors.code-projects",
  mail: "workbench.settings-connectors.mail-calendar",
  docs: "workbench.settings-connectors.documents-notes",
  chat: "workbench.settings-connectors.messages",
  design: "workbench.settings-connectors.design",
  crm: "workbench.settings-connectors.customers-sales",
  search: "workbench.settings-connectors.web-search",
} as const satisfies { [G in (typeof CONNECTOR_DISPLAY_GROUPS)[number] as G["id"]]: G["title"] };

const USE_WORD = {
  source_pull: "workbench.connection-uses.source-pull",
  document_import: "workbench.connection-uses.document-import",
  assistant_read: "workbench.connection-uses.assistant-read",
  web_search: "workbench.connection-uses.web-search",
  category: "workbench.connection-uses.category",
} as const;

const agentToolsSettingsHref = () => {
  const section = pluginSettingsNavItemsFrom(listWorkbenchUiContributions()).find(item => item.settings_mcp_connections);
  return section ? `/settings/${section.section_id}` : "/settings/runtimes";
};

/**
 * 设置 › 服务连接, plan A of the service-connection decision (specs/assistant-service-connections §13.1, 2026-11-04): one column of
 * services grouped by what they are for; a press on a row opens it in place (`renderConnectionItem`), with the service's accounts —
 * four plain rows each — or its one way to connect, and a folded 高级 at the bottom for an own app, addresses, other ways, permission
 * names and diagnostics. The page program is `CONNECTORS_SETTINGS_CLIENT_SCRIPT`; what the parts do in place is
 * src/browser/service-connection-item.ts.
 */
interface ConnectorsSettingsPrimitives {
  readText(text: string, values?: Record<string, string | number>): string;
  escapeHtml(value: unknown): string;
  icon(name: "link" | "mail" | "back" | "tree"): string;
  /** Where the docs page that lists every outbound network class is read, in the interface language; no link without it. */
  networkDocHref?: string;
  /** 网页搜索, one section of this page (batch 113), drawn by `settings-web-search.ts`. */
  webSearch?: string;
}

function displayGroup(card: ConnectorSettingsCardView): string {
  if (card.ui_kind && CONNECTOR_DISPLAY_GROUPS.some(group => group.id === card.ui_kind)) return card.ui_kind;
  return CONNECTOR_DISPLAY_GROUPS.find(group => group.directory.some(id => id === card.group_id))!.id;
}

export function renderConnectorMark(connectorId: string, escapeHtml: ConnectorsSettingsPrimitives["escapeHtml"], card?: Pick<ConnectorSettingsCardView, "ui_kind" | "mark_uri">): string {
  const mark = card?.mark_uri && renderPluginIconImg(card.mark_uri, "");
  if (!mark) {
    // R8 catalog data. Marks belong to declared presentation kinds and apply to any service using one.
    const symbol = card?.ui_kind === "mcp" ? "network" : card?.ui_kind === "models" ? "sparkles" : undefined;
    if (symbol) return `<span class="settings-connector-mark" data-connector-mark="${escapeHtml(connectorId)}" data-on="light" aria-hidden="true">${designIcon(symbol)}</span>`;
    return `<span class="settings-connector-mark settings-connector-mark--fallback" data-connector-mark="${escapeHtml(connectorId)}" aria-hidden="true">${escapeHtml(connectorId.slice(0, 2).toUpperCase())}</span>`;
  }
  return `<span class="settings-connector-mark" data-connector-mark="${escapeHtml(connectorId)}" data-on="light" aria-hidden="true">${mark}</span>`;
}

function renderNextSteps(card: ConnectorSettingsCardView, connections: readonly ConnectorConnectionView[], plugins: RuntimePluginDirectory, p: ConnectorsSettingsPrimitives): string {
  const { escapeHtml: e } = p;
  const active = connections.filter(connection => connection.state === "connected" && connection.enabled !== false);
  if (!active.length || card.availability !== "live") return "";
  const instructions: Array<{ text: string; label?: string; projectLabel?: string; href?: string; plugin?: string; kind?: string }> = [];
  if (active.some(row => row.auth_method === "mcp" && row.agent_available !== false) || (card.ui_kind === "mcp" && card.declared_by === null)) instructions.push({ text: uiText.text("workbench.settings-connectors.choose-authorized-account-in-mcp-settings"), label: uiText.text("workbench.settings-connectors.set-up-agent-tools"), href: agentToolsSettingsHref(), kind: "mcp-tools" });
  if (active.some(row => row.auth_method === "mcp" && row.agent_available === false)) instructions.push({ text: uiText.text("workbench.settings-connectors.connection-uses-provider-s-native-transport-under-advanced") });
  if (active.some(row => row.auth_method === "cli")) instructions.push({ text: uiText.text("workbench.settings-connectors.account-managed-client-machine-can-check-connection-view") });
  if (active.some(row => row.auth_method === "oauth" || row.auth_method === "token")) {
    const sourcePlugin = plugins.using(PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION);
    if (card.ui_kind === "models" && card.declared_by === null) instructions.push({ text: uiText.text("workbench.settings-connectors.choose-connection-model-settings-then-pick-model-check"), label: uiText.text("workbench.settings-connectors.open-model-settings"), href: "/settings/models" });
    else if (card.uses?.includes("source_pull")) instructions.push(!sourcePlugin ? { text: uiText.text("workbench.settings-connectors.no-plugin-takes-sources") } : { text: uiText.text("workbench.settings-connectors.add-source-in-plugin", { plugin: sourcePlugin.name }), label: uiText.text("workbench.settings-connectors.choose-project-add-source"), projectLabel: uiText.text("workbench.connectors-settings.open-plugin-add-source", { plugin: sourcePlugin.name }), href: "/", plugin: sourcePlugin.plugin_id });
    else if (card.ui_kind !== "mcp" || card.declared_by !== null) instructions.push({ text: uiText.text("workbench.settings-connectors.can-check-account-s-authorization-api-connection-doesn") });
  }
  if (!instructions.length) return "";
  return `<section class="settings-connector-next" data-connector-next><h3>${uiText("workbench.settings-connectors.once-connected")}</h3>${instructions.map(step => `<div class="settings-connector-next__step"><p>${e(step.text)}</p>${step.href ? `<a class="mw-btn mw-btn--secondary" data-connector-next-link="${e(step.plugin || "")}"${step.kind ? ` data-connector-next-kind="${e(step.kind)}"` : ""}${step.projectLabel ? ` data-connector-project-label="${e(step.projectLabel)}"` : ""} href="${e(step.href)}">${e(step.label!)}</a>` : ""}</div>`).join("")}</section>`;
}

/** The folded 高级 at the bottom of a service (§13.1 ② plan A): each account's own settings, then the other ways to connect. */
function renderAdvanced(body: string, _p: ConnectorsSettingsPrimitives): string {
  return body.trim() ? `<details class="mw-collapsible settings-connector-advanced" data-slot="collapsible" data-connector-advanced><summary>${uiText("workbench.settings-connectors.advanced")}</summary><div class="mw-collapsible__body">${body}</div></details>` : "";
}

/** A service's open part: what it is, its accounts, the way to connect it (or one more account), what to do next, and 高级. */
function renderServiceBody(card: ConnectorSettingsCardView, connections: readonly ConnectorSettingsConnection[], view: Pick<MolisWorkSettingsView, "functions_settings">, plugins: RuntimePluginDirectory, p: ConnectorsSettingsPrimitives): string {
  const { readText, escapeHtml: e } = p;
  // null is the platform's own; an object names the declaring package; undefined means nothing said where the service comes from, so
  // no source line is shown rather than a trust label the page cannot back.
  const source = card.declared_by === null ? uiText.text("workbench.settings-connectors.molis-work-built")
    : card.declared_by ? connectorCardText(card.declared_by.title, CONNECTOR_SOURCE_MAX_CHARS) : undefined;
  const live = connections.filter(connection => connection.state !== "disconnected");
  const connect = renderConnectorConnect(card, p);
  const add = live.length && card.availability !== "placeholder"
    ? `<details class="mw-collapsible settings-connector-add" data-slot="collapsible" data-connector-add><summary>${uiText(recommendedMethod(card) ? "workbench.settings-connectors.add-another-account" : "workbench.settings-connectors.add-another-account-key")}</summary><div class="mw-collapsible__body settings-connector-flow">${connect}</div></details>`
    : `<div class="settings-connector-flow" data-connector-add>${connect}</div>`;
  return `<div class="settings-connector-panel" data-connector-detail="${e(card.connector_id)}">
    ${source === undefined ? "" : `<p class="settings-connector-source"><small data-connector-source>${e(uiText.text("workbench.settings-connectors.package", { package: source }))}</small></p>`}
    <div class="settings-connector-feedback" data-connector-feedback tabindex="-1" hidden></div>
    ${connections.map(connection => renderConnectionAccount(connection, card, p, connections.filter(other => other !== connection && other.state === "connected" && other.enabled !== false && !other.project_id && other.auth_method === connection.auth_method))).join("")}
    ${card.ui_kind === "models" && card.declared_by === null && view.functions_settings ? renderFunctionsSettings({ ...view.functions_settings, embedded: true, primitives: { escape: e, text: readText } }) : ""}
    ${add}
    ${renderNextSteps(card, connections, plugins, p)}
    ${renderAdvanced(connections.map(connection => renderConnectionManage(connection, card, p)).join("") + renderConnectorWays(card, p), p)}
  </div>`;
}

/**
 * 按用途 (§13.7 ①B): the services that can do something for the person, one column per use, each cell from the directory's `uses` —
 * what the services' declarations say, never a list kept here. A service with an enabled account can do it now; one without, once
 * connected. A service not in yet has no row: there is nothing to connect.
 */
function renderUseView(cards: readonly ConnectorSettingsCardView[], escapeHtml: ConnectorsSettingsPrimitives["escapeHtml"]): string {
  const order = (card: ConnectorSettingsCardView) => CONNECTOR_DISPLAY_GROUPS.findIndex(group => group.id === displayGroup(card));
  const rows = cards.map((card, index) => ({ card, index })).filter(({ card }) => card.uses?.length && card.availability !== "placeholder")
    .sort((a, b) => Number(Boolean(b.card.ready_uses?.length)) - Number(Boolean(a.card.ready_uses?.length)) || order(a.card) - order(b.card) || a.index - b.index)
    .map(({ card }) => {
      return { id: card.connector_id, mark: renderConnectorMark(card.connector_id, escapeHtml, card), name: connectorName(card),
        cells: Object.fromEntries<ConnectionUseCell>(card.uses!.map(use => [use, card.ready_uses?.includes(use) ? "ready" : "connect"])) };
    });
  if (!rows.length) return "";
  const uses = CONNECTOR_USES.map(id => ({ id, label: uiText.text(USE_WORD[id]) }));
  return `<div class="settings-connector-uses" data-connectors-uses hidden><p class="settings-connector-uses__lead">${uiText("workbench.connection-uses.lead")}</p>${renderConnectionUseMatrix({
    label: uiText.text("workbench.connection-uses.by-use"), uses, rows, connectHref: id => `#connector-${id}`,
  })}</div>`;
}

export function renderConnectorsSettings(
  view: Pick<MolisWorkSettingsView, "connectors" | "connector_connections" | "connector_setup" | "capabilities" | "functions_settings" | "plugin_slots" | "context_project" | "plugin_directory">,
  primitives: ConnectorsSettingsPrimitives,
): string {
  const { readText, escapeHtml } = primitives;
  const cards = view.connectors ?? [];
  if (view.connector_setup !== undefined) return renderConnectorRequest(view.connector_setup, cards, primitives);
  const connections = [...view.connector_connections ?? []].sort((a, b) => connectionOrder(a) - connectionOrder(b));
  const plugins = new RuntimePluginDirectory(view.plugin_directory);
  const of = (serviceId: string) => connections.filter(connection => connection.service_id === serviceId);
  // Within a group: services that have an account first, then those that connect now, then those not in yet.
  const rank = (card: ConnectorSettingsCardView) => of(card.connector_id).some(connection => connection.state !== "disconnected") ? 0 : card.availability === "placeholder" ? 2 : 1;
  const item = (card: ConnectorSettingsCardView) => {
    const purpose = connectorPurpose(card, readText);
    return renderConnectionItem({
      id: `connector-${card.connector_id}`, mark: renderConnectorMark(card.connector_id, escapeHtml, card),
      // A package writes the row's words: the row shows them within their limits, cut in whole characters; the search reads them whole.
      name: connectorName(card), caption: connectorCardText(purpose, CONNECTOR_SUMMARY_MAX_CHARS),
      state: serviceState(card, of(card.connector_id), primitives), body: renderServiceBody(card, of(card.connector_id), view, plugins, primitives),
      attrs: { "data-connector-item": card.connector_id, "data-connector-search": `${card.title} ${card.connector_id} ${purpose}`.toLowerCase() },
    }, readText);
  };
  const useView = renderUseView(cards, escapeHtml);
  const viewSwitch = useView ? renderToggleGroup({ label: uiText.text("workbench.connection-uses.view"), className: "settings-connector-view", items: [
    { value: "service", label: uiText.text("workbench.connection-uses.by-service"), current: true, attrs: { "data-connectors-view": "service" } },
    { value: "use", label: uiText.text("workbench.connection-uses.by-use"), attrs: { "data-connectors-view": "use" } },
  ] }) : "";
  const groups = CONNECTOR_DISPLAY_GROUPS.map(group => {
    const rows = cards.filter(card => displayGroup(card) === group.id).map((card, index) => ({ card, index })).sort((a, b) => rank(a.card) - rank(b.card) || a.index - b.index);
    return rows.length ? `<section class="settings-connector-subgroup" data-connector-subgroup="${group.id}"><h3>${uiText(GROUP_WORD[group.id])}</h3>${rows.map(row => item(row.card)).join("")}</section>` : "";
  }).join("");
  // A connection whose service is no longer declared (its package was removed) has no way to connect left: its row opens on the account
  // and what can still be done with it.
  const orphans = connections.filter(connection => !cards.some(card => card.connector_id === connection.service_id));
  const orphanGroup = orphans.length ? `<section class="settings-connector-subgroup" data-connector-subgroup="orphan"><h3>${uiText("workbench.settings-connectors.no-longer-catalog")}</h3>${orphans.map(connection => renderConnectionItem({
    id: `connection-${connection.connection_id}`, mark: renderConnectorMark(connection.service_id, escapeHtml), name: connection.display_name,
    caption: uiText.text("workbench.settings-connectors.plugin-that-provided-gone-connection-remains-can-be"), state: `<span class="settings-state settings-state--neutral" data-connector-state data-mw-state="unavailable">${escapeHtml(uiText.text("workbench.settings-connectors.not-catalog"))}</span>`,
    // Not a service the page can open or connect: no `data-connector-item`, no service panel, only this account and what can be done with it.
    body: `<div class="settings-connector-panel">${renderConnectionAccount(connection, undefined, primitives)}${renderAdvanced(renderConnectionManage(connection, undefined, primitives), primitives)}</div>`,
    attrs: { "data-connector-orphan": connection.connection_id, "data-connector-search": `${connection.display_name} ${connection.service_id}`.toLowerCase() },
  }, readText)).join("")}</section>` : "";
  // Under the heading, like the MCP page's link to the external-tools page: a footnote below the whole catalog is rarely seen.
  const networkDoc = primitives.networkDocHref ? `<p data-network-doc>${uiText("workbench.settings-connectors.everywhere-molis-work-goes-online-itself-models-search")}<a href="${escapeHtml(primitives.networkDocHref)}" target="_blank" rel="noopener noreferrer">${uiText("workbench.settings-connectors.where-molis-work-connects")}</a></p>` : "";
  return `<section class="settings-document" aria-labelledby="settings-title" data-connectors-settings>
    <header class="settings-heading"><div class="settings-heading-title"><h1 id="settings-title">${uiText("workbench.settings-connectors.service-connections")}</h1></div><p>${uiText("workbench.settings-connectors.connect-apps-use-bring-work-tools-into-molis")}</p>${networkDoc}</header>
    <div class="settings-body">
      <div class="settings-connector-catalog" data-connectors-list>
        <div class="settings-connector-tools"><label class="settings-connector-field settings-connector-search" data-connectors-by-service><span>${uiText("workbench.settings-connectors.search-services")}</span><input class="mw-input" type="search" data-connectors-search placeholder="${uiText("workbench.settings-connectors.search-gmail-notion-feishu")}"></label>${viewSwitch}</div>
        <div class="settings-connector-catalog" data-connectors-by-service>
          <p class="settings-connector-empty" data-connectors-no-results role="status" hidden><span>${uiText("workbench.settings-connectors.no-service-matches-try-another-word")}</span><button type="button" class="mw-btn mw-btn--secondary" data-connectors-reset>${uiText("workbench.settings-connectors.clear-search")}</button></p>
          ${groups}${orphanGroup}
        </div>
        ${useView}
      </div>
      ${primitives.webSearch ?? ""}
      ${renderPluginSlots(view, cards, connections, { readText, escapeHtml, mark: serviceId => renderConnectorMark(serviceId, escapeHtml, cards.find(card => card.connector_id === serviceId)) })}
      ${CLIENT_TEMPLATES(primitives)}
    </div>
  </section>`;
}

/**
 * What the page program draws in place, written once here so the program never writes the words or the markup again: the step
 * progress of a login and of a key (`renderConnectionProgress`), and the row's running state.
 */
function CLIENT_TEMPLATES(p: ConnectorsSettingsPrimitives): string {
  const progress = (steps: readonly string[]) => renderConnectionProgress({ steps, at: 0, state: "running" }, p.readText);
  return `<template data-connector-template="progress-login">${progress([uiText.text("workbench.settings-connectors.step-sign-in"), uiText.text("workbench.settings-connectors.step-review-access"), uiText.text("workbench.settings-connectors.step-ready")])}</template>
    <template data-connector-template="progress-key">${progress([uiText.text("workbench.settings-connectors.step-enter-key"), uiText.text("workbench.settings-connectors.step-check-key"), uiText.text("workbench.settings-connectors.step-ready")])}</template>
    <template data-connector-template="running">${renderStatusMark({ label: uiText.text("workbench.settings-connectors.connecting"), state: "running", tone: "progress", plain: true })}</template>
    <template data-connector-template="switching">${renderStatusMark({ label: uiText.text("workbench.settings-connectors.switch-account"), state: "answer", tone: "attention", plain: true })}</template>
    <template data-connector-template="reach-connected">${renderStatusMark({ label: uiText.text("workbench.settings-connectors.reachable-checked-time"), state: "connected", tone: "done", plain: true })}</template>
    <template data-connector-template="reach-failed">${renderStatusMark({ label: uiText.text("workbench.settings-connectors.check-failed-time"), state: "failed", tone: "blocked", plain: true })}</template>
    <template data-connector-template="reach-limited">${renderStatusMark({ label: uiText.text("workbench.settings-connectors.rate-limited-service-checks-again-time"), state: "retrying", tone: "hold", plain: true })}</template>
    <template data-connector-template="draft">${draftNote(p)}</template>`;
}

/** The note before 高级 when it holds changes not saved in this window: the alert as it is, and its two answers under it. */
function draftNote(_p: ConnectorsSettingsPrimitives): string {
  const answer = (attr: string, label: string) => renderButton({ label: uiText.text(label), variant: "secondary", attrs: { [attr]: "" } });
  const alert = renderAlert({ title: uiText.text("workbench.settings-connectors.advanced-has-changes-didn-t-save"), body: uiText.text("workbench.settings-connectors.kept-only-window-keys-aren-t-kept-must") });
  return `<div class="settings-connector-draft" data-connector-draft>${alert}<div class="settings-connector-actions">${answer("data-draft-resume", "workbench.settings-connectors.keep-editing")}${answer("data-draft-drop", "workbench.settings-connectors.discard-changes")}</div></div>`;
}
