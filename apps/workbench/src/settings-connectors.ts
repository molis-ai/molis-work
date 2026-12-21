import { format, t as uiText, listArg, renderBadge, renderSwitch as toggle, renderCard, renderRadioGroup, renderSettingRow, renderStatusMark, type MwStatusTone, type StateRingState, icon as designIcon, renderPluginIconImg, renderAlert, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { type ConnectorConnectionStatus, type ConnectorAddressFacts, type ConnectorConnectionView, CONNECTOR_USES } from "@molis-ai/molis-work-contracts/services/connector-host";
import { credentialInputs, recommendedMethod, type ConnectorPrimitives, connectorCardText, connectorName, CONNECTOR_SOURCE_MAX_CHARS, CONNECTOR_SUMMARY_MAX_CHARS, connectorPurpose, renderConnectorConnect, renderConnectorWays, renderConnectorRequest } from "./settings-connector-guide.js";
import type { ConnectorSettingsCardView, ConnectorSettingsConnection, MolisWorkSettingsView } from "./settings-view.js";
import { CONNECTOR_DISPLAY_GROUPS } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { renderFunctionsSettings } from "./judgment-rules/ui.js";
import { PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { renderToggleGroup } from "@molis-ai/molis-work-design-system";
import { connectorMarkFallback, renderConnectionItem, renderConnectionProgress, renderConnectionUseMatrix, type ConnectionUseCell } from "./service-connection-parts.js";
import { renderPluginSlots } from "./settings-plugins.js";
import { RuntimePluginDirectory } from "./plugin-catalog.js";

/** Kept in the existing connection detail; the four dimensions are never collapsed into one success badge. */
export function renderConnectionStatus(status: ConnectorConnectionStatus | undefined, p: { readText(text: string, values?: Record<string, string | number>): string; escapeHtml(value: unknown): string }): string {
  if (!status) return "";
  const { escapeHtml: e } = p;
  const connectivity = { disconnected: uiText.text("workbench.settings-connection-status.disconnected"), unchecked: uiText.text("workbench.settings-connection-status.not-checked"), connected: uiText.text("workbench.settings-connection-status.connectivity-verified"), failed: uiText.text("workbench.settings-connection-status.check-failed"), unknown: uiText.text("workbench.settings-connection-status.result-unconfirmed") };
  const authorization = { "not-required": uiText.text("workbench.settings-connection-status.no-service-sign-required"), verified: uiText.text("workbench.settings-connection-status.account-verified"), unknown: uiText.text("workbench.settings-connection-status.authorization-not-yet-verified"), required: uiText.text("workbench.settings-connection-status.reauthorization-required") };
  const work = { allowed: uiText.text("workbench.settings-connection-status.current-caller-authorized"), partial: uiText.text("workbench.settings-connection-status.current-caller-partly-authorized"), blocked: uiText.text("workbench.settings-connection-status.current-caller-not-authorized"), unknown: uiText.text("workbench.settings-connection-status.no-capabilities-available-assess-permissions") };
  const capabilities = { "none-discovered": uiText.text("workbench.settings-connection-status.no-capabilities-discovered"), callable: uiText.text("workbench.settings-connection-status.callable-now"), partial: uiText.text("workbench.settings-connection-status.partly-callable"), blocked: uiText.text("workbench.settings-connection-status.currently-unavailable") };
  const last = status.last_call;
  const outcome = { succeeded: uiText.text("workbench.settings-connection-status.call-succeeded"), failed: uiText.text("workbench.settings-connection-status.call-failed"), unknown: uiText.text("workbench.settings-connection-status.result-unconfirmed") };
  // ASC-58: what a run of failed calls found, in the words of the notice that brought the person here.
  const failures = { reauth: uiText.text("workbench.settings-connection-status.sign-expired"), denied: uiText.text("workbench.settings-connection-status.key-permission-refused"), unavailable: uiText.text("workbench.settings-connection-status.service-unreachable") };
  const run = last?.current_revision && last.failures && last.failure_class ? ` · ${e(failures[last.failure_class])} · ${e(uiText.text("workbench.settings-connection-status.count-row", { count: last.failures }))}` : "";
  // What calls found is said as theirs, not as a check's result; a refused authorization outranks either in the summary.
  const byCalls = status.connectivity.source === "business-call" ? { connected: uiText.text("workbench.settings-connection-status.calls-reach-service"), failed: uiText.text("workbench.settings-connection-status.calls-cannot-reach-service") } : {};
  const reached = byCalls[status.connectivity.state as keyof typeof byCalls] ?? connectivity[status.connectivity.state];
  const summary = status.authorization.service.state === "required" ? authorization.required : reached;
  return `<details class="settings-connection-tool settings-connection-inline" data-connection-status><summary>${e(uiText.text("workbench.settings-connection-status.connection-authorization-capabilities"))} · ${e(summary)}</summary><dl>
    <dt>${e(uiText.text("workbench.settings-connection-status.config"))}</dt><dd>${e(status.configuration.state === "complete" ? uiText.text("workbench.settings-connection-status.configuration-complete") : uiText.text("workbench.settings-connection-status.configuration-incomplete"))} · ${e(status.configuration.enabled ? uiText.text("workbench.settings-connection-status.enabled") : uiText.text("workbench.settings-connection-status.switched-off"))}</dd>
    <dt>${e(uiText.text("workbench.settings-connection-status.connectivity"))}</dt><dd>${e(reached)}${status.connectivity.observed_at ? ` · <time>${e(status.connectivity.observed_at)}</time>` : ""}${status.connectivity.current === false ? ` · ${e(uiText.text("workbench.settings-connection-status.previous-check-applies-older-configuration"))}` : ""}</dd>
    <dt>${e(uiText.text("workbench.settings-connection-status.authorization"))}</dt><dd>${e(authorization[status.authorization.service.state])} · ${format.list(status.authorization.service.scopes ?? []) || uiText("workbench.settings-connection-status.service-permission-scope-unknown")}<br>${e(work[status.authorization.work.state])}${status.authorization.work.source === "current-project" ? ` · ${e(uiText.text("workbench.settings-connection-status.check-calling-permissions-connection-s-project"))}` : ""}</dd>
    <dt>${e(uiText.text("workbench.settings-connection-status.capabilities"))}</dt><dd>${e(capabilities[status.capabilities.state])}${status.capabilities.entries.length ? `<ul>${status.capabilities.entries.map(entry => `<li>${e(entry.title)} · ${e(entry.available ? uiText.text("workbench.settings-connection-status.callable-now") : entry.reason || uiText.text("workbench.settings-connection-status.currently-unavailable"))}</li>`).join("")}</ul>` : ""}</dd>
    <dt>${e(uiText.text("workbench.settings-connection-status.latest-actual-call"))}</dt><dd>${last ? `${e(outcome[last.outcome])}${run} · <time>${e(last.at)}</time>${last.current_revision ? "" : ` · ${e(uiText.text("workbench.settings-connection-status.older-configuration"))}`}` : e(uiText.text("workbench.settings-connection-status.no-calls-recorded"))}</dd>
  </dl><small>${e(uiText.text("workbench.settings-connection-status.based-configuration-current-permissions-capabilities-actual-resu"))}</small></details>`;
}

/**
 * One connected account on the service connections page (spec assistant-service-connections §13.1, plan A): what the person sees in
 * the service's open row — four plain rows (account, whether it answers and when that was checked, what it can do, who uses it) and
 * the few actions that matter — and what belongs under the service's 高级 (its name, the key, stop and remove, permission names,
 * diagnostics, the MCP developer tools). Both carry `data-connection-scope`, which the page program acts on; only the account
 * itself is the connection's row (`data-connection-row`).
 */
type Primitives = ConnectorPrimitives;

/** The last check in the current language and the reader's local time zone. */
export function checkTime(at: string): string {
  return Number.isNaN(Date.parse(at)) ? "" : format.date(at, "datetime");
}

/** The service is rate limiting this connection until then (the check's `retry_at`, at most an hour ahead); none once it has passed. */
export function limitedUntil(connection: ConnectorSettingsConnection, now = Date.now()): string | undefined {
  const at = connection.status?.connectivity.retry_at;
  return at && Date.parse(at) > now ? at : undefined;
}

const mark = (label: string, state: StateRingState, tone: MwStatusTone) => renderStatusMark({ label, state, tone, plain: true });

/** Whether the account answers, with when it was last known: stopped, signed out, rate limited, never checked, checked, or why not. */
function reachability(connection: ConnectorSettingsConnection, p: Primitives): string {
  const connectivity = connection.status?.connectivity;
  if (connection.enabled === false) return mark(uiText.text("workbench.settings-connector-account.switched-off"), "disabled", "quiet");
  if (connection.state === "disconnected") return mark(uiText.text("workbench.settings-connector-account.disconnected"), "disconnected", "quiet");
  if (connection.confirmation) return mark(uiText.text("workbench.settings-connector-account.confirm-required"), "reauth", "attention");
  if (connection.state === "reauth_required") return mark(uiText.text("workbench.settings-connector-account.signed-out-sign-again"), "reauth", "attention");
  const limited = limitedUntil(connection);
  if (limited) return `<span data-connection-retry-at="${p.escapeHtml(limited)}">${mark(uiText.text("workbench.settings-connector-account.rate-limited-service-checks-again-time", { time: checkTime(limited) }), "retrying", "hold")}</span>`;
  const time = connectivity?.observed_at ? checkTime(connectivity.observed_at) : "";
  if (!connectivity || connectivity.state === "unchecked") return mark(uiText.text("workbench.settings-connector-account.not-checked-yet"), "idle", "quiet");
  if (connectivity.state === "connected") return mark(time ? uiText.text("workbench.settings-connector-account.reachable-checked-time", { time }) : uiText.text("workbench.settings-connector-account.reachable"), "connected", "done");
  if (connectivity.state === "failed") return mark(time ? uiText.text("workbench.settings-connector-account.check-failed-time", { time }) : uiText.text("workbench.settings-connector-account.check-failed"), "failed", "blocked");
  return mark(uiText.text("workbench.settings-connector-account.result-unconfirmed"), "verify", "quiet");
}

/** What the account can do, in the service's own words; the permission names are under 高级. */
function abilities(card: ConnectorSettingsCardView | undefined, connection: ConnectorSettingsConnection): string {
  const can = (card?.capabilities ?? []).filter(entry => entry.fulfillment === "live").map(entry => entry.label);
  const tools = connection.status?.capabilities.entries.filter(entry => entry.available).length ?? 0;
  if (connection.auth_method === "mcp" && tools) return uiText.text("workbench.settings-connector-account.count-count-available", { count: tools });
  if (!can.length) return uiText.text("workbench.settings-connector-account.uses-what-service-grants");
  return can.length > 3 ? uiText.text("workbench.settings-connector-account.list-more-count", { list: listArg(can.slice(0, 3)), count: can.length }) : format.list.text(can);
}

/** Who may use the connection and whether the person may change it here: theirs, a project's, or an account an official client keeps. */
function manageable(connection: ConnectorSettingsConnection): { project: boolean; own: boolean } {
  const project = Boolean(connection.project_id);
  return { project, own: !project && (connection.source !== "external" || connection.auth_method === "cli") };
}

function checkable(connection: ConnectorSettingsConnection, card: ConnectorSettingsCardView | undefined): boolean {
  return Boolean(connection.project_id) || !connection.confirmation && connection.state !== "disconnected" && card?.declared_by !== null;
}

function scopeAttrs(connection: ConnectorSettingsConnection, p: Primitives): string {
  const e = p.escapeHtml;
  return `data-connection-scope="${e(connection.connection_id)}" data-connection-service="${e(connection.service_id)}" data-connection-auth="${e(connection.auth_method)}" data-connection-name="${e(connection.display_name)}" data-connection-revision="${e(connection.revision)}"${connection.mcp_authentication ? ` data-mcp-authentication="${e(connection.mcp_authentication)}"` : ""}${connection.mcp_endpoint ? ` data-connection-endpoint="${e(connection.mcp_endpoint)}"` : ""}`;
}

const accountName = (connection: ConnectorSettingsConnection) => connection.account_label || connection.display_name;

/**
 * 换账号 is switching among the service's accounts (§13.2, user 11-05): the places that use this one move to another connected one,
 * or to one more account logged in now; this one stays and keeps working. The choice is drawn here and shown in place.
 */
function renderSwitch(connection: ConnectorSettingsConnection, others: readonly ConnectorSettingsConnection[], p: Primitives): string {
  const { escapeHtml: e } = p;
  const items = [
    ...others.map((other, index) => ({ value: other.connection_id, label: uiText.text("workbench.settings-connector-account.account-connected", { account: accountName(other) }), checked: index === 0 })),
    { value: "add", label: uiText.text("workbench.settings-connector-account.add-another-account-sign-browser-then-switch"), checked: !others.length },
  ];
  return `<div class="settings-connection-switch" id="connection-switch-${e(connection.connection_id)}" data-connection-switch-panel hidden>
    ${renderRadioGroup({ legend: uiText.text("workbench.settings-connector-account.which-account-should-replace-account-where-used", { account: accountName(connection) }), name: `switch-${connection.connection_id}`, items })}
    <p class="mw-field__hint">${e(uiText.text("workbench.settings-connector-account.account-stays-keeps-working-what-uses-switches-over", { account: accountName(connection) }))}</p>
    <div class="settings-connection-row__actions"><button class="mw-btn mw-btn--primary" type="button" data-connection-switch-go>${e(uiText.text("workbench.settings-connector-account.switch"))}</button><button class="mw-btn mw-btn--secondary" type="button" data-connection-switch-cancel>${e(uiText.text("workbench.settings-connector-account.not-now"))}</button></div>
  </div>`;
}

/**
 * The account's four rows and its actions, in the service's open row. `others` are the service's other connected accounts this
 * person manages, the ones 换账号 can move to.
 */
export function renderConnectionAccount(connection: ConnectorSettingsConnection, card: ConnectorSettingsCardView | undefined, p: Primitives, others: readonly ConnectorSettingsConnection[] = []): string {
  const { escapeHtml: e } = p;
  const id = e(connection.connection_id), { project, own } = manageable(connection);
  const key = connection.auth_method === "token" && !connection.account_label;
  const say = (words: string) => uiText.text(words);
  const change = connection.confirmation;
  const named = connection.account_label && connection.account_label !== connection.display_name ? connection.display_name : say(key ? "workbench.settings-connector-account.kept-machine-neither-page-nor-assistant-sees" : "workbench.settings-connector-account.account-signed");
  const where = connection.target_origin ? ` · ${connection.target_origin}` : "";
  const facts = renderCard({ className: "connection-facts", body: [
    renderSettingRow({ name: say(key ? "workbench.settings-connector-account.key" : "workbench.settings-connector-account.account"), hint: `${named}${where}`,
      control: `<strong>${e(accountName(connection))}</strong>` }),
    renderSettingRow({ name: say("workbench.settings-connector-account.reachable-2"), control: `<span data-connection-state>${reachability(connection, p)}</span>`,
      ...(connection.reauth_note ? { hint: connection.reauth_note, hintAttrs: { "data-connection-reauth-note": true } }
        : { hint: say(checkable(connection, card) ? "workbench.settings-connector-account.last-check" : "workbench.settings-connector-account.checked-where-used") }) }),
    renderSettingRow({ name: say("workbench.settings-connector-account.what-can-do"), hint: say("workbench.settings-connector-account.raw-permissions-under-advanced-below"), control: `<span>${e(abilities(card, connection))}</span>` }),
    renderSettingRow({ name: say("workbench.settings-connector-account.used"), hint: say("workbench.settings-connector-account.switching-disconnecting-affects-these"), control: `<span data-connection-usages="${id}">${e(say("workbench.settings-connector-account.read-when-opened"))}</span>` }),
  ].join("") });
  const button = (variant: string, attrs: string, label: string) => `<button class="mw-btn mw-btn--${variant}" type="button" ${attrs}>${e(label)}</button>`;
  const relogin = !change && own && ["oauth", "mcp"].includes(connection.auth_method)
    && card?.method_options?.some(method => method.kind === connection.auth_method);
  const expired = connection.state === "reauth_required";
  const switchable = Boolean(relogin && connection.auth_method === "oauth" && connection.state !== "disconnected");
  const actions = connection.enabled === false ? (own || project ? button("primary", 'data-connection-manage="enable"', uiText.text("workbench.settings-connector-account.enable")) : "") : [
    change && own ? button("primary", `data-confirm-addresses="${e(change.generation)}" data-revision="${e(change.revision)}"`, say("workbench.settings-connector-account.confirm")) : "",
    relogin && expired ? button("primary", `data-connection-reauthorize="${id}" data-connection-method="${connection.auth_method}"`,
      connection.auth_method === "oauth" ? uiText.text("workbench.settings-connector-account.sign-again-account", { account: accountName(connection) }) : uiText.text("workbench.settings-connector-account.log-again")) : "",
    checkable(connection, card) ? button("secondary", `data-connection-check="${id}"`, uiText.text("workbench.settings-connector-account.check-connection")) : "",
    ...(relogin && connection.state === "connected" ? connection.missing_scopes ?? [] : []).map(scope =>
      button("secondary", `data-connection-reauthorize="${id}" data-connection-method="oauth" data-add-scope="${e(scope)}"`,
        uiText.text(connection.scope_upgrade === "reconnect" ? "workbench.service-accounts.reconnect" : "workbench.service-accounts.grant", { scope }))),
    relogin && !expired ? button("secondary", `data-connection-reauthorize="${id}" data-connection-method="${connection.auth_method}"`, uiText.text(connection.auth_method === "mcp" ? "workbench.settings-connector-account.log-again" : "workbench.settings-connector-account.reconnect")) : "",
    switchable ? button("secondary", `data-connection-switch="${id}" aria-expanded="false" aria-controls="connection-switch-${id}"`, uiText.text("workbench.settings-connector-account.switch-account")) : "",
    !change && own && connection.auth_method === "token" ? button("secondary", `data-connection-replace-open="${id}"`, uiText.text("workbench.settings-connector-account.replace-key")) : "",
    own && connection.state !== "disconnected" ? button("danger-outline", `data-connection-disconnect="${id}"`, uiText.text("workbench.settings-connector-account.disconnect")) : "",
  ].join("");
  const addresses = (values: ConnectorAddressFacts | null) => {
    if (!values) return e(say("workbench.settings-connector-account.no-confirmation"));
    const groups = [
      [say("workbench.settings-connector-account.request-addresses"), values.origins],
      [say("workbench.settings-connector-account.account-addresses"), values.account_origins],
      [say("workbench.settings-connector-account.tenant"), values.tenant],
      [say("workbench.settings-connector-account.credential-form"), values.credential],
      ["OAuth", values.oauth], ["MCP", values.mcp],
    ] as const;
    return groups.filter(([, lines]) => lines.length).map(([title, lines]) =>
      `<div><strong>${e(title)}</strong>${lines.map(line => `<div><bdi>${e(line)}</bdi></div>`).join("")}</div>`).join("");
  };
  const review = change ? renderCard({ className: "connection-facts connection-addresses", body: [
    renderSettingRow({ name: say("workbench.settings-connector-account.previous"), control: `<div>${addresses(change.previous)}</div>` }),
    renderSettingRow({ name: say("workbench.settings-connector-account.current"), hint: say("workbench.settings-connector-account.review"), control: `<div>${addresses(change.current)}</div>` }),
  ].join("") }) : "";
  const external = project || own ? "" : `<small>${e(uiText.text("workbench.settings-connector-account.credentials-managed-externally"))}</small>`;
  return `<section class="settings-connection-account" data-connection-row="${id}" ${scopeAttrs(connection, p)}>${facts}${review}
    ${connection.auth_method === "mcp" && !change && connection.enabled !== false && (project || connection.state !== "disconnected") ? mcpPermissions(connection, e) : ""}
    ${actions || external ? `<div class="settings-connection-row__actions">${actions}${external}</div>` : ""}
    ${switchable && connection.enabled !== false ? renderSwitch(connection, others, p) : ""}
    <div class="settings-connection-result" data-connection-result hidden></div>
  </section>`;
}

/** What belongs to the account under the service's 高级: its name, its key, stop and remove, permission names and diagnostics. */
export function renderConnectionManage(connection: ConnectorSettingsConnection, card: ConnectorSettingsCardView | undefined, p: Primitives): string {
  const { escapeHtml: e } = p;
  const id = e(connection.connection_id), { project, own } = manageable(connection);
  const name = e(connection.display_name);
  const credential = card ? credentialInputs(card, p) : { fields: `<input class="mw-input" type="password" autocomplete="off" aria-label="${e(uiText.text("workbench.settings-connector-account.new-token"))}" data-connector-token required>`, separator: undefined };
  const scopes = connection.status?.authorization.service.scopes;
  const button = (variant: string, attrs: string, label: string) => `<button class="mw-btn mw-btn--${variant}" type="button" ${attrs}>${e(label)}</button>`;
  return `<section class="settings-connection-manage" ${scopeAttrs(connection, p)}>
    <h4>${name}</h4>
    ${own ? `<form class="settings-connection-inline" data-connection-rename="${id}"><label class="settings-connector-field"><span>${e(uiText.text("workbench.settings-connector-account.connection-name"))}</span><input class="mw-input" value="${name}" required></label><button class="mw-btn mw-btn--secondary" type="submit">${e(uiText.text("workbench.settings-connector-account.rename"))}</button></form>` : ""}
    ${!connection.confirmation && own && connection.auth_method === "token" ? `<form class="settings-connection-inline" data-connection-replace="${id}"${credential.separator ? ` data-credential-separator="${e(credential.separator)}"` : ""}>${credential.fields}<button class="mw-btn mw-btn--secondary" type="submit">${e(uiText.text("workbench.settings-connector-account.use-new-key"))}</button></form>` : ""}
    <div class="settings-connection-row__actions">
      ${checkable(connection, card) ? button("secondary", `data-connection-preview="${id}"`, uiText.text(connection.auth_method === "mcp" ? "workbench.settings-connector-account.view-available-tools" : "workbench.settings-connector-account.view-read-results")) : ""}
      ${own || project ? `${connection.enabled === false ? "" : button("secondary", 'data-connection-manage="disable"', uiText.text("workbench.settings-connector-account.deactivate"))}${button("danger-outline", 'data-connection-manage="remove"', uiText.text("workbench.settings-connector-account.remove"))}` : ""}
    </div>
    <div class="settings-connection-scopes"><span>${e(uiText.text("workbench.settings-connector-account.raw-permissions"))}</span>${scopes?.length ? scopes.map(scope => renderBadge({ label: scope })).join("") : `<small>${e(uiText.text("workbench.settings-connector-account.service-reported-no-scopes"))}</small>`}</div>
    ${renderConnectionStatus(connection.status, p)}
    ${!project && !connection.confirmation && connection.auth_method === "mcp" && connection.state !== "disconnected" ? `<details class="settings-connection-tool"><summary>${uiText("workbench.settings-connector-account.developer-tools-call-mcp-manually")}</summary><label class="settings-connector-field"><span>${uiText("workbench.settings-connector-account.tool-name-list-tools-first")}</span><input class="mw-input" data-mcp-tool-name></label><label class="settings-connector-field"><span>${uiText("workbench.settings-connector-account.arguments-json")}</span><textarea class="mw-input" data-mcp-tool-arguments rows="4">{}</textarea></label><p>${uiText("workbench.settings-connector-account.check-scope-tool-s-description-running-performs-tool")}</p><button type="button" class="mw-btn mw-btn--secondary" data-mcp-tool-call="${id}">${uiText("workbench.settings-connector-account.run-tool")}</button></details><details class="settings-connection-tool"><summary>${uiText("workbench.settings-connector-account.developer-tools-read-mcp-resource")}</summary><label class="settings-connector-field"><span>URI</span><input class="mw-input" data-mcp-resource-uri></label><button type="button" class="mw-btn mw-btn--secondary" data-mcp-resource-read="${id}">${uiText("workbench.settings-connector-account.read-resource")}</button></details>` : ""}
    <div class="settings-connection-result" data-connection-result hidden></div>
  </section>`;
}

/** One account, one disclosure. Nothing here is sent to the tool server. */
function mcpPermissions(connection: ConnectorSettingsConnection, e: Primitives["escapeHtml"]) {
  const title = uiText.text("workbench.mcp.trust");
  return `<details class="mw-collapsible" data-mcp-permissions data-project="${e(connection.project_id ?? "")}">
    <summary>${e(uiText.text("workbench.mcp.permissions", { name: connection.display_name }))}</summary>
    <div class="mw-collapsible__body mcp-permissions" hidden>
      ${renderSettingRow({ name: title, control: toggle({ attrs: { "aria-label": title, "data-mcp-trust": true } }) })}
      <div class="mw-well" data-mcp-confirm hidden>
        <p>${e(uiText.text("workbench.mcp.confirm", { name: connection.display_name }))}</p>
        <div class="settings-connection-row__actions">
          <button type="button" class="mw-btn mw-btn--ghost" data-mcp-cancel>${uiText("common.control.cancel")}</button>
          <button type="button" class="mw-btn mw-btn--primary" data-mcp-enable>${uiText("workbench.mcp.enable")}</button>
        </div>
      </div>
      <h4>${uiText("workbench.mcp.reads")}</h4><div data-mcp-reads></div>
      <small data-mcp-state></small>
      <h4>${uiText("workbench.mcp.saved")}</h4><div data-mcp-saved></div>
      <small data-mcp-grants>${uiText("workbench.mcp.grants")}</small>
      <h4>${uiText("workbench.mcp.always-ask")}</h4><div data-mcp-ask></div>
    </div>
    <div class="settings-connection-result" role="status" data-mcp-result hidden></div>
  </details>`;
}

/** The service row's one state: the worst that needs the person first, else connected and as whom, else how it can be connected. */
export function serviceState(card: ConnectorSettingsCardView, connections: readonly ConnectorSettingsConnection[], p: Primitives): string {
  const { escapeHtml: e } = p;
  const tag = (tone: string, ring: string, label: string) => `<span class="settings-state settings-state--${tone}" data-connector-state data-mw-state="${ring}">${e(label)}</span>`;
  const live = connections.filter(connection => connection.state !== "disconnected"), on = live.filter(connection => connection.enabled !== false);
  if (on.some(connection => connection.confirmation)) return tag("warning", "reauth", uiText.text("workbench.settings-connector-account.confirm-required"));
  if (on.some(connection => connection.state === "reauth_required")) return tag("warning", "reauth", uiText.text("workbench.settings-connector-account.reauthorization-required"));
  if (on.some(connection => limitedUntil(connection))) return tag("warning", "retrying", uiText.text("workbench.settings-connector-account.rate-limited"));
  if (on.some(connection => connection.status?.connectivity.state === "failed")) return tag("danger", "failed", uiText.text("workbench.settings-connector-account.check-failed"));
  if (on.length === 1) return tag("success", "connected", uiText.text("workbench.settings-connector-account.connected-account", { account: on[0]!.account_label || on[0]!.display_name }));
  if (on.length) return tag("success", "connected", uiText.text("workbench.settings-connector-account.count-count-connected", { count: on.length }));
  if (live.length) return tag("neutral", "disabled", uiText.text("workbench.settings-connector-account.switched-off"));
  if (card.availability === "placeholder") return tag("neutral", "unavailable", uiText.text("workbench.settings-connector-account.not-available-yet"));
  return recommendedMethod(card) ? tag("neutral", "disconnected", uiText.text("workbench.settings-connector-account.disconnected-2")) : tag("neutral", "unavailable", uiText.text("workbench.settings-connector-account.not-one-click-yet"));
}

/** Connections listed for a service first: those that need the person, then those in use, then stopped and disconnected ones. */
export function connectionOrder(connection: Pick<ConnectorConnectionView, "state" | "enabled">): number {
  return connection.state === "reauth_required" ? 0 : connection.state === "disconnected" ? 3 : connection.enabled === false ? 2 : 1;
}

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
    const { symbol, letters } = connectorMarkFallback(connectorId, card?.ui_kind);
    if (symbol) return `<span class="settings-connector-mark" data-connector-mark="${escapeHtml(connectorId)}" data-on="light" aria-hidden="true">${designIcon(symbol)}</span>`;
    return `<span class="settings-connector-mark settings-connector-mark--fallback" data-connector-mark="${escapeHtml(connectorId)}" aria-hidden="true">${escapeHtml(letters)}</span>`;
  }
  return `<span class="settings-connector-mark" data-connector-mark="${escapeHtml(connectorId)}" data-on="light" aria-hidden="true">${mark}</span>`;
}

function renderNextSteps(card: ConnectorSettingsCardView, connections: readonly ConnectorConnectionView[], plugins: RuntimePluginDirectory, p: ConnectorsSettingsPrimitives): string {
  const { escapeHtml: e } = p;
  const active = connections.filter(connection => connection.state === "connected" && connection.enabled !== false);
  if (!active.length || card.availability !== "live") return "";
  const instructions: Array<{ text: string; label?: string; projectLabel?: string; href?: string; plugin?: string; kind?: string }> = [];
  if (active.some(row => row.auth_method === "mcp" && row.agent_available !== false) || (card.ui_kind === "mcp" && card.declared_by === null)) instructions.push({ text: uiText.text("workbench.settings-connectors.choose-authorized-account-in-mcp-settings"), label: uiText.text("workbench.settings-connectors.set-up-agent-tools"), href: "/settings/runtimes", kind: "mcp-tools" });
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
