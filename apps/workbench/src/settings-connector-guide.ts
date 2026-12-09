import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ConnectorMethodOption, ConnectorSetupLink } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { ConnectorSettingsCardView } from "./settings-view.js";
import type { ConnectorSetupView } from "./settings-connector-request.js";

export interface ConnectorPrimitives {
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
  if (preferred === "token" || PLATFORM_CONNECTION_SERVICE_SET.has(card.connector_id)) return methods.find(m => m.kind === "token" && m.support === "paste");
  return undefined;
}

/** The platform's own keys: no account is behind them and nothing but a key connects them (SLIM-11 merged image-api & typesafe into ModelProviderRecord / model-api). */
export const PLATFORM_CONNECTION_SERVICE_IDS = ["model-api", "mcp-bearer"] as const;
export type PlatformConnectionServiceId = (typeof PLATFORM_CONNECTION_SERVICE_IDS)[number];
const PLATFORM_CONNECTION_SERVICE_SET: ReadonlySet<string> = new Set(PLATFORM_CONNECTION_SERVICE_IDS);

type Translate = (text: string, values?: Record<string, string | number>) => string;

/** How a method connects, in the page's language. */
export function methodLabel(method: ConnectorMethodOption, _L: Translate): string {
  if (method.kind === "oauth") return loginReady(method) ? uiText.text("workbench.settings-connector-guide.sign-account") : uiText.text("workbench.settings-connector-guide.authorize-own-app");
  if (method.kind === "mcp") return uiText.text("workbench.settings-connector-guide.connect-official-tools");
  if (method.kind === "cli") return uiText.text("workbench.settings-connector-guide.use-client-mac");
  return uiText.text("workbench.settings-connector-guide.connect-key");
}

/** A method the page prepared for one request (the request page) is drawn as its one click when it has one, else with its fields. */
export function requestGuideVariant(method: ConnectorMethodOption): "main" | "full" {
  return method.oauth && !loginReady(method) ? "full" : "main";
}

/** What each of the platform's own keys is for. */
const PLATFORM_PURPOSE: Readonly<Record<PlatformConnectionServiceId, string>> = {
  "model-api": "workbench.settings-connector-guide.choose-text-models-molis-can-use",
  "mcp-bearer": "workbench.settings-connector-guide.save-key-remote-tool-service-choose-coding",
};

/** What a connector is for: the sentence its declaration gives for it, else its summary (its words are its own; specs/font-and-skin-system FSS-36). */
export function connectorPurpose(card: ConnectorSettingsCardView, _readText: Translate): string {
  if (Object.hasOwn(PLATFORM_PURPOSE, card.connector_id)) return uiText.text(PLATFORM_PURPOSE[card.connector_id as PlatformConnectionServiceId]);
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
  return { fields, separator: composite?.separator };
}

function tokenGuide(card: ConnectorSettingsCardView, option: ConnectorMethodOption, p: ConnectorPrimitives): string {
  const { escapeHtml: e } = p;
  const { fields, separator } = credentialInputs(card, p);
  return `<form class="settings-connector-auth" data-connector-auth="${e(card.connector_id)}"${separator ? ` data-credential-separator="${e(separator)}"` : ""}>
    <ol class="settings-connector-steps"><li><strong>${uiText("workbench.settings-connector-guide.get-credentials-official-console")}</strong><p>${uiText("workbench.settings-connector-guide.open-official-page-below-sign-create-key-need")}</p>${officialLinks(option.links, p)}</li>
    <li><strong>${uiText("workbench.settings-connector-guide.come-back-here-enter-credentials")}</strong>${fields}</li></ol>
    ${card.auth_help || option.note ? `<details class="settings-connector-help"><summary>${uiText("workbench.settings-connector-guide.permission-requirements-help-filling")}</summary><p>${e((card.auth_help || option.note))}</p></details>` : ""}
    <p>${uiText("workbench.settings-connector-guide.credentials-stored-only-computer-not-shown-again-after")}</p>
    <button class="mw-btn mw-btn--primary" type="submit">${uiText(PLATFORM_CONNECTION_SERVICE_SET.has(card.connector_id) ? "workbench.settings-connector-guide.save-continue" : "workbench.settings-connector-guide.save-check-connection")}</button>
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
    const custom = card.connector_id === "mcp-bearer";
    const manual = custom || !option.login_ready && (option.mcp.client_registration === "manual" || card.card?.own_app);
    const select = (key: string, label: string, values: Array<[string, string]>, selected?: string) => `<label class="settings-connector-field"><span>${e(uiText.text(label))}</span><select class="mw-input" data-protocol-field="${key}">${values.map(([value, text]) => `<option value="${value}"${value === selected ? " selected" : ""}>${e(text)}</option>`).join("")}</select></label>`;
    const fixed = ["authentication", "transport"].map(key => { const value = setup?.[key as "authentication" | "transport"]; return value ? `<input type="hidden" data-protocol-field="${key}" value="${e(value)}">` : ""; }).join("");
    const start = primary('data-protocol-start="mcp"', uiText.text("workbench.settings-connector-guide.connect-name-tools", { name: connectorName(card) }));
    // The one-click path sends the declared address and nothing else: the settings a service may also take are under 高级.
    if (variant === "main" && !manual) body = `<p>${uiText("workbench.settings-connector-guide.after-connecting-can-view-use-tools-provider-offers")}</p><input type="hidden" data-protocol-field="endpoint" value="${e(option.mcp.endpoint)}">${fixed}${start}${manualReturn}`;
    else body = `<p>${e(option.note)}</p>${officialLinks(option.links, p)}
      ${manual ? `<p>${uiText("workbench.settings-connector-guide.service-needs-app-organization-configuration-before-authorizatio")}</p>` : ""}
      ${field("endpoint", uiText.text("workbench.settings-connector-guide.official-tool-service-address"), option.mcp.endpoint)}${custom ? select("authentication", "workbench.settings-connector-guide.authentication", [["oauth", "OAuth"], ["none", uiText.text("workbench.settings-connector-guide.no-authentication")], ["bearer", "Bearer Token"]], setup?.authentication) + select("transport", "workbench.settings-connector-guide.transport", [["http", "Streamable HTTP"], ["sse", "SSE"]], setup?.transport) : fixed}${field("client_id", uiText.text("workbench.settings-connector-guide.app-client-id-app-id-enter-if-service"))}${field("client_secret", uiText.text("workbench.settings-connector-guide.client-secret-app-secret-enter-if-service-requires"), "", true)}${field("token", uiText.text("workbench.settings-connector-guide.access-token-optional-if-service-supports"), "", true)}<div class="settings-connector-copy"><code data-mcp-callback></code><button type="button" class="mw-btn mw-btn--ghost" data-copy-code>${uiText("workbench.settings-connector-guide.copy-callback")}</button></div>${field("redirect_uri", uiText.text("workbench.settings-connector-guide.registered-https-callback-optional"))}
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

/**
 * The service's path on its row (ASC-45～47): the one click that connects it; or, when there is none yet, why, and the ways that
 * work now, each under 高级 — never a form passed off as one-click, nor a button that cannot work.
 */
export function renderConnectorConnect(card: ConnectorSettingsCardView, p: ConnectorPrimitives): string {
  const { escapeHtml: e } = p;
  if (card.availability === "placeholder") return `<div class="settings-connector-pending"><p>${e(card.unavailable_reason || uiText.text("workbench.settings-connector-guide.service-isn-t-integrated-yet-can-read-official"))}</p>${officialLinks(card.setup_links ?? [], p)}</div>`;
  const recommended = recommendedMethod(card);
  if (recommended) return `${renderCapabilities(card, p)}${renderMethodGuide(card, recommended, p, undefined, undefined, "main")}`;
  const provider = card.card?.provider ?? connectorName(card);
  const ways = [...new Set((card.method_options ?? []).map(m => m.kind))].filter(kind => Object.hasOwn(WAY, kind)).map(kind => uiText.text(WAY[kind]!, { provider }));
  return `<div class="settings-connector-pending"><p>${e(uiText.text("workbench.settings-connector-guide.not-one-click-yet-molis-work-hasn-t", { name: connectorName(card) }))}</p>
    <p>${e(ways.length ? uiText.text("workbench.settings-connector-guide.what-works-now-ways-all-under-advanced-below", { ways: ways.join(uiText.text("common.list.separator")) }) : uiText.text("workbench.settings-connector-guide.there-no-other-way-yet-can-connect-another"))}</p></div>
    ${renderCapabilities(card, p)}${ways.length ? `<button class="mw-btn mw-btn--secondary" type="button" data-connector-advanced-open>${uiText("workbench.settings-connector-guide.see-other-ways-connect")}</button>` : ""}`;
}

/**
 * The connection ways that belong under 高级 (§13.1 ② plan A): the one-click method with the person's own app or settings, the
 * service's other methods, the new connection's name, and its other official links.
 */
export function renderConnectorWays(card: ConnectorSettingsCardView, p: ConnectorPrimitives): string {
  const { readText, escapeHtml: e } = p;
  if (card.availability === "placeholder") return "";
  const recommended = recommendedMethod(card);
  const own = recommended && (recommended.oauth || recommended.mcp && recommended.kind === "mcp") ? recommended : undefined;
  const others = (card.method_options ?? []).filter(m => m !== recommended);
  const used = new Set((card.method_options ?? []).flatMap(m => m.links.map(l => l.url)));
  const extra = (card.setup_links ?? []).filter(l => !used.has(l.url));
  const way = (summary: string, note: string, body: string, kind: string) => `<details class="settings-connector-alternative" data-method-choice="${kind}"><summary>${e(summary)}<small>${e(note)}</small></summary>${body}</details>`;
  return `${own ? way(uiText.text(own.oauth ? "workbench.settings-connector-guide.use-own-app" : "workbench.settings-connector-guide.server-address-authorization-settings"), uiText.text(own.oauth ? "workbench.settings-connector-guide.when-company-requires-its-own-registered-app" : "workbench.settings-connector-guide.change-address-fill-app-details-service-asks"), renderMethodGuide(card, own, p, undefined, undefined, "own"), own.kind) : ""}
    ${others.map(m => way(methodLabel(m, readText), uiText.text(m.kind === "mcp" ? "workbench.settings-connector-guide.tool-calls" : m.kind === "cli" ? "workbench.settings-connector-guide.requires-official-client" : m.kind === "oauth" ? "workbench.settings-connector-guide.use-own-app-2" : "workbench.settings-connector-guide.get-credentials-official-console"), renderMethodGuide(card, m, p), m.kind)).join("")}
    <label class="settings-connector-field"><span>${uiText("workbench.settings-connector-guide.name-new-connection-optional")}</span><input class="mw-input" data-connector-new-name maxlength="100" placeholder="${e(connectorName(card))}" autocomplete="off"></label>
    ${card.outbound_note ? `<p>${e(card.outbound_note)}</p>` : ""}${extra.length ? officialLinks(extra, p) : ""}`;
}
