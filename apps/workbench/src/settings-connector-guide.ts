import { listArg, renderCheckbox, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ConnectorMethodOption, ConnectorSetupLink, ConnectorMethodKind } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { ConnectorSettingsCardView } from "./settings-view.js";

export interface ConnectorPrimitives {
  localConnections?: boolean;
  readText(text: string, values?: Record<string, string | number>): string;
  escapeHtml(value: unknown): string;
  icon(name: "link" | "mail" | "back" | "tree"): string;
}

/** A package declares a card's name, summary and source line with no length limit: these are the limits the card shows, in characters. */
const CONNECTOR_NAME_MAX_CHARS = 120;
export const CONNECTOR_SUMMARY_MAX_CHARS = 400;
/** The source line's package name and the card's title are both display text a package provides (the title from the service declaration, the source line from the declaring plugin's Manifest name or its id when that has no name), so they share the same limit. */
export const CONNECTOR_SOURCE_MAX_CHARS = CONNECTOR_NAME_MAX_CHARS;

/** Cut a card's words to `max` whole characters (code points, as the action schemas count), the last one 「…」; never half of one. */
export function connectorCardText(text: string, max: number): string {
  const characters = [...text];
  return characters.length <= max ? text : characters.slice(0, max - 1).join("") + "…";
}

/** A service's declared name wherever the page says it, outside the card too (request header, device code, guide text): the card's limit. */
export const connectorName = (card: Pick<ConnectorSettingsCardView, "title">): string => connectorCardText(card.title, CONNECTOR_NAME_MAX_CHARS);

/** Whether the page can sign in for the person now: the method's login is ready, or the service also takes a device code and the product has a client for it. */
export function loginReady(method?: ConnectorMethodOption): boolean {
  return Boolean(method?.login_ready || method?.oauth?.device?.login_ready);
}

export function recommendedMethod(card: ConnectorSettingsCardView): ConnectorMethodOption | undefined {
  const methods = card.method_options ?? [];
  const preferred = card.card?.preferred_method;
  const client = preferred === "cli" && methods.find(m => m.kind === "cli" && m.cli?.state === "ready");
  if (client) return client;
  const direct = methods.find(m => m.kind === "oauth" && loginReady(m))
    ?? methods.find(m => m.kind === "mcp" && m.login_ready);
  if (direct) return direct;
  if (methods.length === 1 && methods[0]?.kind === "token" && methods[0].support === "paste") return methods[0];
  if (preferred === "mcp") return methods.find(m => m.mcp);
  if (preferred === "token") return methods.find(m => m.kind === "token" && m.support === "paste");
  return undefined;
}

/** How a method connects, in the page's language. */
function methodLabel(method: ConnectorMethodOption): string {
  if (method.kind === "oauth") return loginReady(method) ? uiText.text("workbench.settings-connector-guide.sign-account") : uiText.text("workbench.settings-connector-guide.authorize-own-app");
  if (method.kind === "mcp") return uiText.text("workbench.settings-connector-guide.connect-mcp");
  if (method.kind === "cli") return uiText.text("workbench.settings-connector-guide.use-client-mac");
  return uiText.text("workbench.settings-connector-guide.connect-key");
}

/** A method the page prepared for one request (the request page) is drawn as its one click when it has one, else with its fields. */
export function requestGuideVariant(method: ConnectorMethodOption): "main" | "full" {
  return method.oauth && !loginReady(method) ? "full" : "main";
}

/** What a connector is for: the sentence its declaration gives for it, else its summary (its words are its own; specs/font-and-skin-system FSS-36). */
export function connectorPurpose(card: ConnectorSettingsCardView): string {
  return card.card?.purpose ?? card.summary;
}

export function officialLinks(links: readonly ConnectorSetupLink[], p: ConnectorPrimitives): string {
  const seen = new Set<string>();
  return `<nav class="settings-connector-links" aria-label="${uiText("workbench.settings-connector-guide.official-page-opens-browser")}">${links.filter(link => {
    if (!link.url.startsWith("https://") || seen.has(link.url)) return false;
    seen.add(link.url); return true;
  }).map(link => `<a href="${p.escapeHtml(link.url)}" target="_blank" rel="noopener noreferrer" data-connector-method-link>${p.icon("link")}${p.escapeHtml(link.label)}</a>`).join("")}</nav>`;
}

export function credentialInputs(card: ConnectorSettingsCardView, p: ConnectorPrimitives): { fields: string; separator?: string } {
  const { escapeHtml: e } = p;
  const composite = card.card?.credential;
  const fields = composite ? composite.fields.map(({ label, type, placeholder }) => `<label class="settings-connector-field"><span>${e(label)}</span><input class="mw-input" data-credential-part type="${e(type)}" autocomplete="off" placeholder="${e(placeholder ?? "")}" required></label>`).join("")
    : `<label class="settings-connector-field"><span>${card.token_label ? e(card.token_label) : uiText("workbench.settings-connector-guide.api-key-access-token")}</span><input class="mw-input" type="password" autocomplete="off" data-connector-token="${e(card.connector_id)}" placeholder="${e(card.token_placeholder || "")}" required></label>`;
  // Verification may use the service's quota, including when replacing a key.
  const help = card.auth_help ? `<p class="mw-muted">${e(card.auth_help)}</p>` : "";
  return { fields: help + fields, separator: composite?.separator };
}

function tokenGuide(card: ConnectorSettingsCardView, option: ConnectorMethodOption, p: ConnectorPrimitives): string {
  const { escapeHtml: e } = p;
  const { fields, separator } = credentialInputs(card, p);
  const instructions = option.note && option.note !== card.auth_help ? e(option.note) : uiText("workbench.settings-connector-guide.open-official-page-below-sign-create-key-need");
  return `<form class="settings-connector-auth" data-connector-auth="${e(card.connector_id)}"${card.generation ? ` data-service-generation="${e(card.generation)}"` : ""}${card.declared_by === null ? " data-platform-key" : ""}${separator ? ` data-credential-separator="${e(separator)}"` : ""}>
    <ol class="settings-connector-steps"><li><strong>${uiText("workbench.settings-connector-guide.get-credentials-official-console")}</strong><p>${instructions}</p>${officialLinks(option.links, p)}</li>
    <li><strong>${uiText("workbench.settings-connector-guide.come-back-here-enter-credentials")}</strong>${fields}</li></ol>
    <p>${uiText("workbench.settings-connector-guide.credentials-stored-only-computer-not-shown-again-after")}</p>
    <button class="mw-btn mw-btn--primary" type="submit">${uiText(card.declared_by === null ? "workbench.settings-connector-guide.save-continue" : "workbench.settings-connector-guide.save-check-connection")}</button>
    <div data-protocol-result hidden></div></form>`;
}

/**
 * Where a method's guide is drawn. `full`: every field the method takes (another way to connect, under 高级, and the request page).
 * `main`: the one-click path on the service's row, with nothing to fill in — an OAuth login with the product's app, a tool service at
 * its declared address. `own`: the same method with the person's own app or settings, under 高级 (§13.1 ② plan A).
 */
export type MethodGuideVariant = "full" | "main" | "own";

export function renderMethodGuide(card: ConnectorSettingsCardView, option: ConnectorMethodOption, p: ConnectorPrimitives, setup?: ConnectorSetupView["setup"], cliJob?: string, variant: MethodGuideVariant = "full"): string {
  const { escapeHtml: e } = p;
  const field = (key: string, label: string, value = "", secret = false, placeholder = "", required = false) => `<label class="settings-connector-field"><span>${e(label)}</span><input class="mw-input" data-protocol-field="${e(key)}" type="${secret ? "password" : "text"}" autocomplete="off" value="${e(value)}" placeholder="${e(placeholder)}"${required ? " required" : ""}></label>`;
  const manualReturn = `<div data-oauth-return hidden>${field("returned_url", uiText.text("workbench.settings-connector-guide.full-return-address-browser"), "", true)}<button class="mw-btn mw-btn--secondary" type="button" data-oauth-complete>${uiText("workbench.settings-connector-guide.confirm-authorization-result")}</button></div>`;
  const primary = (attrs: string, label: string) => `<button class="mw-btn mw-btn--primary" type="button" ${attrs}>${e(label)}</button>`;
  let body = "";
  if (option.kind === "token" && option.support === "paste") body = tokenGuide(card, option, p);
  else if (option.oauth) {
    const dedicated = Boolean(option.oauth.device?.login_ready);
    const ready = dedicated || Boolean(option.login_ready);
    // An own app always needs its fields; the full guide needs them only while the product's own app is not ready.
    const own = variant === "own" || !ready;
    const provider = card.card?.provider ?? connectorName(card);
    const start = (label: string) => primary(`data-protocol-start="oauth"${dedicated && variant === "main" ? ` data-device-login="${e(provider)}"` : ""}`, label);
    if (variant === "main") body = `<ol class="settings-connector-steps"><li><strong>${e(uiText.text("workbench.settings-connector-guide.sign-name-browser-agree", { name: provider }))}</strong><p>${uiText("workbench.settings-connector-guide.come-back-here-yourself-nothing-copy")}</p></li></ol>
      ${option.oauth.note ? `<p>${e(option.oauth.note)}</p>` : ""}${start(uiText.text("workbench.settings-connector-guide.connect-name", { name: connectorName(card) }))}${manualReturn}`;
    else body = `<ol class="settings-connector-steps"><li><strong>${uiText("workbench.settings-connector-guide.open-official-console-prepare-app")}</strong>${officialLinks(option.links, p)}<p>${uiText("workbench.settings-connector-guide.if-don-t-have-developer-access-ask-app")}</p></li>
      <li><strong>${uiText("workbench.settings-connector-guide.register-callback-url")}</strong><p>${uiText("workbench.settings-connector-guide.add-address-below-app-s-allowed-callback-urls")}</p><div class="settings-connector-copy"><code data-oauth-callback${option.oauth.callback_path ? ` data-callback-path="${e(option.oauth.callback_path)}"` : ""}${option.oauth.callback_host ? ` data-callback-host="${e(option.oauth.callback_host)}"` : ""}${ready ? ` data-account-callback="${e(card.connector_id)}"` : ""}></code><button type="button" class="mw-btn mw-btn--ghost" data-copy-code>${uiText("common.control.copy")}</button></div></li>
      <li><strong>${uiText("workbench.settings-connector-guide.enter-app-details")}</strong>${field("client_id", uiText.text("workbench.settings-connector-guide.app-client-id"), "", false, "", own)}${field("client_secret", uiText.text(option.oauth.client_secret_required ? "workbench.settings-connector-guide.app-client-secret" : "workbench.settings-connector-guide.client-secret-optional"), "", true, "", own && option.oauth.client_secret_required)}${option.oauth.fields.map(f => field(`setting:${f.key}`, f.label, "", false, f.placeholder, own && f.required)).join("")}</li></ol>
      ${option.oauth.note ? `<p>${e(option.oauth.note)}</p>` : ""}
      ${field("redirect_uri", uiText.text("workbench.settings-connector-guide.https-callback-url-optional"))}<p>${uiText("workbench.settings-connector-guide.use-only-when-service-doesn-t-accept-local")}</p>
      ${start(uiText.text("workbench.settings-connector-guide.sign-app"))}${manualReturn}`;
  } else if (option.mcp) {
    const custom = card.declared_by === null && card.ui_kind === "mcp";
    const manual = custom || setup?.authentication === "bearer"
      || !option.login_ready && (option.mcp.client_registration === "manual" || card.card?.own_app || setup && setup.authentication !== "none");
    const select = (key: string, label: string, values: Array<[string, string]>, selected?: string) => `<label class="settings-connector-field"><span>${e(uiText.text(label))}</span><select class="mw-input" data-protocol-field="${key}">${values.map(([value, text]) => `<option value="${value}"${value === selected ? " selected" : ""}>${e(text)}</option>`).join("")}</select></label>`;
    const fixed = ["authentication"].map(key => { const value = setup?.[key as "authentication"]; return value ? `<input type="hidden" data-protocol-field="${key}" value="${e(value)}">` : ""; }).join("");
    const start = primary('data-protocol-start="mcp"', uiText.text("workbench.settings-connector-guide.connect-name-tools", { name: connectorName(card) }));
    // The one-click path sends the declared address and nothing else: the settings a service may also take are under 高级.
    if (variant === "main" && !manual) body = `<p>${e(option.note)}</p>
      <p>${uiText("workbench.settings-connector-guide.tool-permissions")}</p>
      <input type="hidden" data-protocol-field="endpoint" value="${e(option.mcp.endpoint)}">${fixed}${start}${manualReturn}`;
    else body = `<p>${e(option.note)}</p>${officialLinks(option.links, p)}
      ${option.mcp.note ? `<p>${e(option.mcp.note)}</p>` : ""}
      ${field("endpoint", uiText.text("workbench.settings-connector-guide.mcp-address"), option.mcp.endpoint)}${custom ? select("authentication", "workbench.settings-connector-guide.authentication", [["oauth", "OAuth"], ["none", uiText.text("workbench.settings-connector-guide.no-authentication")], ["bearer", uiText.text("workbench.connection-service.mcp-bearer.token")]], setup?.authentication) : fixed}${field("client_id", uiText.text("workbench.settings-connector-guide.app-client-id-app-id-enter-if-service"))}${field("client_secret", uiText.text("workbench.settings-connector-guide.client-secret-app-secret-enter-if-service-requires"), "", true)}${field("token", uiText.text("workbench.settings-connector-guide.mcp-bearer-input"), "", true)}<div class="settings-connector-copy"><code data-mcp-callback></code><button type="button" class="mw-btn mw-btn--ghost" data-copy-code>${uiText("workbench.settings-connector-guide.copy-callback")}</button></div>${field("redirect_uri", uiText.text("workbench.settings-connector-guide.registered-https-callback-optional"))}
      ${variant === "own" ? primary('data-protocol-start="mcp"', uiText.text("workbench.settings-connector-guide.connect-these-settings")) : start}${manualReturn}`;
  } else if (option.cli) {
    const cli = option.cli, ready = cli.state === "ready";
    // PowerShell is Microsoft's, not the service's: a module client says so instead of calling it the service's official tool.
    body = `<p>${cli.powershell_module ? uiText("workbench.settings-connector-guide.cli-why-powershell", { name: connectorName(card) }) : uiText("workbench.settings-connector-guide.cli-why", { name: connectorName(card), program: cli.binary })}</p>
      ${card.card?.client_note ? `<p>${e(card.card.client_note)}</p>` : ""}
      ${renderCliState(cli, p)}
      ${(cli.environment_fields ?? []).map(input => field(`setting:${input.name}`, input.label, "", input.secret)).join("")}
      <div class="settings-connector-actions"><button class="mw-btn mw-btn--primary" type="button" data-cli-login${ready ? "" : " disabled"}>${uiText("workbench.settings-connector-guide.sign-connect")}</button><button class="mw-btn mw-btn--secondary" type="button" data-cli-connect${ready ? "" : " disabled"}>${uiText("workbench.settings-connector-guide.connect-signed-account")}</button></div>
      ${option.cli.note ? `<details class="settings-connector-help"><summary>${uiText("workbench.settings-connector-guide.client-instructions")}</summary><p>${e(option.cli.note)}</p>${officialLinks(option.links, p)}</details>` : ""}
      ${option.cli.setup_available ? `<button type="button" class="mw-btn mw-btn--secondary" data-cli-configure${ready ? "" : " disabled"}>${uiText("workbench.settings-connector-guide.configure-client")}</button>` : ""}
      <div data-cli-session hidden><p>${uiText("workbench.settings-connector-guide.follow-client-s-prompts-finish-signing-some-clients")}</p><pre class="settings-connection-output" data-cli-output aria-live="polite"></pre>${field("cli_input", uiText.text("workbench.settings-connector-guide.client-input-sends-enter-if-left-blank"), "", true)}<div class="settings-connector-actions"><button type="button" class="mw-btn mw-btn--secondary" data-cli-input>${uiText("workbench.settings-connector-guide.send")}</button><button type="button" class="mw-btn mw-btn--ghost" data-cli-cancel>${uiText("workbench.settings-connector-guide.end-operation")}</button></div></div>`;
  } else body = `<p>${e(option.note)}</p>${officialLinks(option.links, p)}`;
  return `<section class="settings-connector-method" data-connector-method="${option.kind}" data-method-support="${option.support}"><div data-protocol="${option.kind}" data-protocol-service="${e(card.connector_id)}"${cliJob ? ` data-cli-job="${e(cliJob)}"` : ""} class="settings-connector-flow">${body}${option.kind === "token" ? "" : '<div data-protocol-result hidden></div>'}</div></section>`;
}

/** The client's name as people know it: a client that needs a PowerShell module runs in PowerShell (`pwsh`); any other is its program. */
const cliProgram = (cli: NonNullable<ConnectorMethodOption["cli"]>) => cli.powershell_module ? uiText.text("workbench.settings-connector-guide.powershell") : cli.binary;

/**
 * Whether this machine has the service's official client (D5-04: the person installs it; Molis Work never does). Every state is in the
 * markup and `data-cli-state` shows the contract's `state`. Showing the page runs nothing: what only running the client can tell (a
 * PowerShell module, the version) waits in `unchecked` for the person's 「检查这台电脑」. 「装好了，再检查」 follows only once the page
 * has said what is missing, and `check_failed` offers the check again with no install command; while a check runs its button is off.
 */
function renderCliState(cli: NonNullable<ConnectorMethodOption["cli"]>, p: ConnectorPrimitives): string {
  const { escapeHtml: e } = p, program = cliProgram(cli);
  const check = (key: string) => `<button class="mw-btn mw-btn--secondary" type="button" data-cli-detect>${uiText(key)}</button>`;
  return `<div class="settings-connector-cli" data-cli-state="${cli.state}" aria-live="polite">
    <div data-cli-when="unchecked"><p>${uiText("workbench.settings-connector-guide.cli-unchecked", { program })}</p>${check("workbench.settings-connector-guide.cli-check")}</div>
    <div data-cli-when="missing_program"><p>${uiText("workbench.settings-connector-guide.cli-missing-program", { program })}</p>${officialLinks([{ label: uiText.text("workbench.settings-connector-guide.official-installation-name", { name: program }), url: cli.install_url }], p)}${check("workbench.settings-connector-guide.cli-recheck")}</div>
    <div data-cli-when="missing_module"><p>${uiText("workbench.settings-connector-guide.cli-missing-module")}</p><div class="settings-connector-copy settings-connector-copy--line"><code data-cli-module-command>${e(cli.module_command ?? "")}</code><button type="button" class="mw-btn mw-btn--ghost" data-copy-code>${uiText("common.control.copy")}</button></div>${check("workbench.settings-connector-guide.cli-recheck")}</div>
    <div data-cli-when="check_failed"><p>${uiText("workbench.settings-connector-guide.cli-check-failed")}</p>${check("workbench.settings-connector-guide.cli-retry")}</div>
    <p data-cli-when="ready">${uiText("workbench.settings-connector-guide.cli-ready", { program })}<span class="settings-connector-cli__version" data-cli-version>${e(cli.version ?? "")}</span></p>
    <p data-cli-note hidden></p>
    <p class="settings-connector-cli__checking" data-cli-checking>${uiText("workbench.settings-connector-guide.cli-checking", { program })}</p>
  </div>`;
}

/** What a service can and cannot do, in its own words (§13.1: 「能读通知、看仓库」, never permission names). */
export function renderCapabilities(card: ConnectorSettingsCardView, p: ConnectorPrimitives): string {
  if (!card.capabilities?.length) return "";
  return `<ul class="settings-connector-capabilities">${card.capabilities.map(c => `<li data-fulfillment="${c.fulfillment}"><span>${uiText(c.fulfillment === "live" ? "workbench.settings-connector-guide.can" : "workbench.settings-connector-guide.not-supported-yet")}</span>${p.escapeHtml(c.label)}</li>`).join("")}</ul>`;
}

const WAY: Record<string, string> = { oauth: "workbench.settings-connector-guide.sign-own-provider-app", token: "workbench.settings-connector-guide.paste-api-key", cli: "workbench.settings-connector-guide.sign-official-client-machine", mcp: "workbench.settings-connector-guide.connect-provider-s-official-tools" };

function localConnectionNotice(p: ConnectorPrimitives): string {
  return p.localConnections ? `<p class="mw-muted">${uiText("workbench.settings-connector-guide.local-scope")}</p>` : "";
}

/**
 * The service's path on its row (ASC-45～47): the one click that connects it; or, when there is none yet, why, and the ways that
 * work now, each under 高级 — never a form passed off as one-click, nor a button that cannot work.
 */
export function renderConnectorConnect(card: ConnectorSettingsCardView, p: ConnectorPrimitives): string {
  const { escapeHtml: e } = p;
  if (card.availability === "placeholder") return `<div class="settings-connector-pending"><p>${e(card.unavailable_reason || uiText.text("workbench.settings-connector-guide.service-isn-t-integrated-yet-can-read-official"))}</p>${officialLinks(card.setup_links ?? [], p)}</div>`;
  const recommended = recommendedMethod(card);
  if (recommended) return `${localConnectionNotice(p)}${renderCapabilities(card, p)}${renderMethodGuide(card, recommended, p, undefined, undefined, "main")}`;
  const provider = card.card?.provider ?? connectorName(card);
  const ways = [...new Set((card.method_options ?? []).map(m => m.kind))].filter(kind => Object.hasOwn(WAY, kind)).map(kind => uiText.text(WAY[kind]!, { provider }));
  return `${localConnectionNotice(p)}<div class="settings-connector-pending"><p>${e(uiText.text("workbench.settings-connector-guide.not-one-click-yet-molis-work-hasn-t", { name: connectorName(card) }))}</p>
    <p>${e(ways.length ? uiText.text("workbench.settings-connector-guide.what-works-now-ways-all-under-advanced-below", { ways: listArg(ways) }) : uiText.text("workbench.settings-connector-guide.there-no-other-way-yet-can-connect-another"))}</p></div>
    ${renderCapabilities(card, p)}${ways.length ? `<button class="mw-btn mw-btn--secondary" type="button" data-connector-advanced-open>${uiText("workbench.settings-connector-guide.see-other-ways-connect")}</button>` : ""}`;
}

/**
 * The connection ways that belong under 高级 (§13.1 ② plan A): the one-click method with the person's own app or settings, the
 * service's other methods, the new connection's name, and its other official links.
 */
export function renderConnectorWays(card: ConnectorSettingsCardView, p: ConnectorPrimitives): string {
  const { escapeHtml: e } = p;
  if (card.availability === "placeholder") return "";
  const recommended = recommendedMethod(card);
  const own = recommended && (recommended.oauth || recommended.mcp && recommended.kind === "mcp") ? recommended : undefined;
  const others = (card.method_options ?? []).filter(m => m !== recommended);
  const used = new Set((card.method_options ?? []).flatMap(m => m.links.map(l => l.url)));
  const extra = (card.setup_links ?? []).filter(l => !used.has(l.url));
  const way = (summary: string, note: string, body: string, kind: string) => `<details class="settings-connector-alternative" data-method-choice="${kind}"><summary>${e(summary)}<small>${e(note)}</small></summary>${body}</details>`;
  return `${own ? way(uiText.text(own.oauth ? "workbench.settings-connector-guide.use-own-app" : "workbench.settings-connector-guide.server-address-authorization-settings"), uiText.text(own.oauth ? "workbench.settings-connector-guide.when-company-requires-its-own-registered-app" : "workbench.settings-connector-guide.change-address-fill-app-details-service-asks"), renderMethodGuide(card, own, p, undefined, undefined, "own"), own.kind) : ""}
    ${others.map(m => way(methodLabel(m), uiText.text(m.kind === "mcp" ? "workbench.settings-connector-guide.tool-calls" : m.kind === "cli" ? "workbench.settings-connector-guide.requires-official-client" : m.kind === "oauth" ? "workbench.settings-connector-guide.use-own-app-2" : "workbench.settings-connector-guide.get-credentials-official-console"), renderMethodGuide(card, m, p), m.kind)).join("")}
    <label class="settings-connector-field"><span>${uiText("workbench.settings-connector-guide.name-new-connection-optional")}</span><input class="mw-input" data-connector-new-name placeholder="${e(connectorName(card))}" autocomplete="off"></label>
    ${card.outbound_note ? `<p>${e(card.outbound_note)}</p>` : ""}${extra.length ? officialLinks(extra, p) : ""}`;
}

/** A local MCP the person runs from a program already on this machine (D5-04: Molis Work never installs it). */
export function renderLocalConnectorPlan(plan: NonNullable<ConnectorSetupView["setup"]>, p: ConnectorPrimitives): string {
  const { escapeHtml: e } = p, local = plan.local_setup!;
  const localField = (label: string, value: string) => `<div class="settings-connector-field"><span>${e(uiText.text(label))}</span><code class="settings-connection-output">${e(value)}</code></div>`;
  return `<form data-connector-local data-protocol="local" data-protocol-service="${e(plan.service_id)}" class="settings-connector-guide">
    <p>${uiText("workbench.settings-connector-local.review-program-start-once-verified-will-join")}</p>
    ${localField("workbench.settings-connector-local.executable", local.source.executable)}
    ${localField("workbench.settings-connector-local.arguments", JSON.stringify(local.args)) + localField("workbench.settings-connector-local.working-directory", local.cwd)}
    ${local.environment_names.map(name => `<label class="settings-connector-field"><span>${e(name)}</span><input class="mw-input" data-local-secret="${e(name)}" type="password" autocomplete="off" required></label>`).join("")}
    <div class="settings-connector-field">${renderCheckbox({ label: uiText.text("workbench.settings-connector-local.isolated"), checked: true, attrs: { "data-local-isolated": true, "aria-describedby": "local-isolated-note" } })}<p id="local-isolated-note">${uiText("workbench.settings-connector-local.isolated-note")}</p></div>
    <button type="submit" class="mw-btn mw-btn--primary" data-recheck-label="${e(uiText.text("workbench.settings-connector-guide.cli-recheck"))}">${uiText("workbench.settings-connector-local.start-verify")}</button><div data-protocol-result hidden></div>
  </form>`;
}

export interface ConnectorSetupView {
  id: string;
  status: "prepared" | "pending" | "connected" | "cancelled" | "failed" | "expired";
  connection_id: string;
  expires_at: number;
  setup?: { service_id: string; method: ConnectorMethodKind; display_name: string; connection_id?: string; endpoint?: string; authentication?: "none" | "bearer" | "oauth"; transport?: "http" | "stdio";
    local_setup?: { source: { kind: "executable"; executable: string }; args: string[]; cwd: string; environment_names: string[] } };
  presentation?: { authorization_url?: string; user_code?: string; cli_job?: string };
}

/** The requested method uses the existing protected form; none of its input is sent through the conversation. */
export function renderConnectorRequest(request: ConnectorSetupView | null, cards: readonly ConnectorSettingsCardView[], p: ConnectorPrimitives): string {
  const { escapeHtml: e } = p, plan = request?.setup;
  const card = cards.find(row => row.connector_id === plan?.service_id);
  const option = card?.method_options?.find(row => row.kind === plan?.method);
  if (!request || !plan || !card || (!option && !plan.local_setup)) return `<section class="settings-document"><h1>${uiText("workbench.settings-connector-request.connection-request-no-longer-active")}</h1><p>${uiText("workbench.settings-connector-request.return-conversation-prepare-new-request-existing-connections-una")}</p></section>`;
  const retry = request.status === "failed" && plan.method === "cli", prepared = request.status === "prepared" || retry, pending = request.status === "pending";
  // A different address can require different credentials. Never describe it as the default or assume one-click login.
  const selected = option?.mcp && plan.endpoint && plan.endpoint !== option.mcp.endpoint
    ? { ...option, login_ready: false, mcp: { endpoint: plan.endpoint, client_registration: option.mcp.client_registration } } : option;
  const message = uiText.text(retry ? "workbench.settings-connector-request.client-not-connected-check-sign-in-retry" : prepared ? "workbench.settings-connector-request.complete-step-here-credentials-kept-out-assistant-conversation" : pending ? plan.local_setup ? "workbench.settings-connector-request.checking-local-program-closing-page-does-not" : "workbench.settings-connector-request.waiting-authorization-closing-page-does-not-cancel-connection"
    : request.status === "connected" ? "workbench.settings-connector-request.connection-saved-check-use-its-capabilities-verify-what" : "workbench.settings-connector-request.connection-request-did-not-complete-return-conversation-check");
  return `<section class="settings-document" data-connectors-settings data-setup-id="${e(request.id)}" data-open-connector="${e(card.connector_id)}" data-setup-connection="${e(plan.connection_id ?? "")}">
    <div data-connectors-list hidden></div>
    <section class="settings-connector-detail" data-connector-detail="${e(card.connector_id)}">
      <header class="settings-heading"><h2 tabindex="-1">${e(plan.display_name)}</h2><p>${e(plan.local_setup ? uiText.text("workbench.settings-connector-request.local-mcp") : connectorName(card))}</p></header>
      ${prepared || pending ? localConnectionNotice(p) : ""}
      <p data-connector-feedback>${e(message)}</p><div class="settings-body">
      ${prepared ? `${plan.local_setup ? renderLocalConnectorPlan(plan, p) : renderMethodGuide(card, selected!, p, plan, request.presentation?.cli_job, requestGuideVariant(selected!))}<input data-connector-new-name type="hidden" value="${e(plan.display_name)}">` : ""}
      ${pending ? `<div data-protocol="${e(plan.method)}" data-protocol-service="${e(card.connector_id)}" data-pending-setup="${e(request.id)}" data-setup-expires="${request.expires_at}"><div data-protocol-result></div>
        ${request.presentation?.authorization_url ? `<a class="mw-btn mw-btn--secondary" href="${e(request.presentation.authorization_url)}" target="_blank" rel="noopener noreferrer">${uiText("workbench.settings-connector-request.reopen-official-authorization-page")}</a>` : ""}
        ${request.presentation?.user_code ? `<p>${e(uiText.text("workbench.settings-connector-request.enter-device-code-name-code", { name: connectorName(card), code: request.presentation.user_code }))}</p>` : ""}</div>` : ""}
      <footer class="settings-connector-actions settings-connector-request__footer">${prepared || pending ? `<button class="mw-btn mw-btn--ghost" data-setup-cancel>${uiText("workbench.settings-connector-request.cancel-connection-request")}</button>` : ""}
      ${card.connector_id === "model-api"
        ? `<a class="mw-btn mw-btn--secondary" href="/settings/models">${uiText("common.recovery.open-model-settings")}</a>`
        : `<a class="mw-btn mw-btn--secondary" href="/settings/connections">${uiText("workbench.settings-connector-request.view-all-connections")}</a>`}</footer>
      </div>
    </section>
  </section>`;
}
