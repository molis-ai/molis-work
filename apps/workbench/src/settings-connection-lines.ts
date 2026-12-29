import { escapeHtml as e, format, icon, renderButton, renderInputGroup, renderListToolbar, renderMenuItem, renderObjectRow, renderSelect, renderSettingRow, renderSettingsSection, renderStatusMark, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { CONNECTOR_DISPLAY_GROUPS } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { ConnectorDoes } from "@molis-ai/molis-work-contracts/services/connector-host";
import { MCP_DEFAULT_WAITS } from "@molis-ai/molis-work-contracts/platform/mcp-connection";
import { WEB_SEARCH_BUILTIN_SOURCE, type WebSearchSettingsView, type WebSearchSourceView, type WebSearchUse } from "@molis-ai/molis-work-contracts/services/web-search";
import { CONNECTOR_SUMMARY_MAX_CHARS, connectorCardText, connectorName, recommendedMethod } from "./settings-connector-guide.js";
import type { ConnectorSettingsCardView, ConnectorSettingsConnection } from "./settings-view.js";

/**
 * 设置 › 外部连接 is one page (settled 2026-12-21, docs/design/whole-product/README.md#sources-124): two lines for each connection,
 * search preferences and one box to find or connect a service. A connection that needs the person says what happened on its
 * own line, with the button beside it; what is rarely used waits behind 「⋯」.
 */
export interface ConnectionLineState {
  /** The person has to do something: the line gets the mark and `act` its button. */
  readonly need: boolean;
  readonly words: string;
  readonly act?: { readonly name: "login" | "key" | "confirm" | "check" | "on" | "detail"; readonly label: string };
  /** Its sign-in ran out (when, if known): the line is said again with who has stopped once that has been read. */
  readonly stopped?: { readonly time: string };
}

/** Stands in a sentence for a control while its words are read and escaped; the control's markup then takes its place. */
const SLOTS = ["\uE000", "\uE001"] as const;
const withControls = (words: string, ...controls: readonly string[]) => controls.reduce((line, control, index) => line.replace(SLOTS[index]!, () => control), words);

const SAME_DAY = (at: Date, now: Date) => at.toDateString() === now.toDateString();
/** 10:20 today, otherwise the day. */
function shortTime(at: string | undefined, now = new Date()): string {
  const date = at ? new Date(at) : undefined;
  return !date || Number.isNaN(date.getTime()) ? "" : format.date(date.toISOString(), SAME_DAY(date, now) ? "time" : "month-day");
}

/** 「看、找文件；上传、改名前先问你；新改的文件进信息流」, from what the service declares. */
export function doesWords(does: ConnectorDoes | undefined): string {
  if (!does?.verbs.length) return "";
  const has = (verb: ConnectorDoes["verbs"][number]) => does.verbs.includes(verb);
  const looks = has("read") && has("find") ? "both" : has("find") ? "find" : has("read") ? "read" : undefined;
  const parts: string[] = [];
  if (looks) {
    const things = does.things ?? uiText.text("workbench.connection-lines.its-content");
    parts.push(looks === "both" ? uiText.text("workbench.connection-lines.reads-finds", { things })
      : looks === "find" ? uiText.text("workbench.connection-lines.finds", { things }) : uiText.text("workbench.connection-lines.reads", { things }));
  }
  if (has("write")) {
    const writes = does.writes ?? uiText.text("workbench.connection-lines.any-change");
    parts.push(parts.length ? uiText.text("workbench.connection-lines.writes", { writes }) : uiText.text("workbench.connection-lines.writes-first", { writes }));
  }
  if (has("watch")) {
    const watches = does.watches ?? uiText.text("workbench.connection-lines.updates");
    parts.push(parts.length ? uiText.text("workbench.connection-lines.watches", { watches }) : uiText.text("workbench.connection-lines.watches-first", { watches }));
  }
  return parts.reduce((first, then) => uiText.text("workbench.connection-lines.and-then", { first, then }));
}

function abilityWords(connection: ConnectorSettingsConnection, card: ConnectorSettingsCardView | undefined): string {
  if (!card) return uiText.text("workbench.connection-lines.plugin-gone");
  if (connection.auth_method === "mcp") {
    const count = connection.status?.capabilities.entries.length ?? 0;
    return count ? uiText.text("workbench.connection-lines.tools", { count }) : uiText.text("workbench.connection-lines.tools-unread");
  }
  if (card.declared_by === null) return uiText.text("workbench.connection-lines.for-tools");
  // Signing in through the service's own client only reads (`cli.read`); its actions take an account signed in here.
  if (connection.auth_method === "cli") return uiText.text("workbench.connection-lines.own-client");
  return connectorCardText(doesWords(card.does) || card.card?.purpose || card.summary, CONNECTOR_SUMMARY_MAX_CHARS);
}

export function connectionLineState(connection: ConnectorSettingsConnection, card: ConnectorSettingsCardView | undefined, now = Date.now()): ConnectionLineState {
  const status = connection.status, own = !connection.project_id && (connection.source !== "external" || connection.auth_method === "cli");
  if (connection.enabled === false) return { need: false, words: uiText.text("workbench.connection-lines.off"), ...(own || connection.project_id ? { act: { name: "on", label: uiText.text("workbench.connection-lines.turn-on") } } : {}) };
  if (connection.confirmation) return { need: true, words: uiText.text("workbench.connection-lines.address-changed"), act: { name: "detail", label: uiText.text("workbench.connection-lines.look") } };
  const again: ConnectionLineState["act"] = !own || !card ? { name: "detail", label: uiText.text("workbench.connection-lines.look") }
    : connection.auth_method === "token" ? { name: "key", label: uiText.text("workbench.connection-lines.new-key") }
    : { name: "login", label: uiText.text("workbench.connection-lines.sign-in-again") };
  // A project's own server is reached when a session uses it; not being connected right now stops nothing.
  if (connection.state === "disconnected" && !connection.project_id) return { need: false, words: uiText.text("workbench.connection-lines.disconnected"), act: again };
  const run = status?.last_call?.current_revision ? status.last_call : undefined;
  const denied = run?.failure_class === "denied";
  if (connection.state === "reauth_required" || denied || run?.failure_class === "reauth") {
    // A check that still passed says nothing about when the sign-in ran out.
    const time = shortTime(run?.failing_since ?? (status?.connectivity.state === "failed" ? status.connectivity.observed_at : undefined));
    if (denied) return { need: true, words: uiText.text("workbench.connection-lines.withdrawn"), act: again };
    return { need: true, act: again,
      words: connection.reauth_note ?? (time ? uiText.text("workbench.connection-lines.expired-at", { time }) : uiText.text("workbench.connection-lines.expired")),
      ...(connection.reauth_note ? {} : { stopped: { time } }) };
  }
  const retry = status?.connectivity.retry_at;
  if (retry && Date.parse(retry) > now) return { need: false, words: uiText.text("workbench.connection-lines.slow-down", { time: shortTime(retry) }) };
  if (status?.connectivity.state === "failed" || run?.failure_class === "unavailable") {
    if (!checkable(connection, card)) return { need: true, words: uiText.text(card ? "workbench.connectors.error.check-in-use" : "workbench.connection-lines.plugin-gone"),
      act: { name: "detail", label: uiText.text("workbench.connection-lines.look") } };
    const time = shortTime(run?.failing_since ?? status?.connectivity.observed_at);
    return { need: true, words: time ? uiText.text("workbench.connection-lines.unreachable-at", { time }) : uiText.text("workbench.connection-lines.unreachable"), act: { name: "check", label: uiText.text("workbench.connection-lines.check-again") } };
  }
  return { need: false, words: abilityWords(connection, card) };
}

/** A key for the platform's own services is only tried where it is used; an MCP server answers a check wherever its address came from. */
export function checkable(connection: ConnectorSettingsConnection, card: ConnectorSettingsCardView | undefined): boolean {
  return Boolean(connection.project_id) || !connection.confirmation && connection.state !== "disconnected" && (Boolean(card && card.declared_by !== null) || connection.auth_method === "mcp");
}

function reachWords(connection: ConnectorSettingsConnection): string {
  if (connection.local_program) return uiText.text(connection.local_program.isolated ? "workbench.connection-lines.reach-isolated" : "workbench.connection-lines.reach-everything");
  if (connection.missing_scopes?.length) return uiText.text("workbench.connection-lines.reach-read-only");
  const address = connection.mcp_endpoint ?? connection.target_origin;
  return address && URL.canParse(address) ? new URL(address).host : uiText.text("workbench.connection-lines.reach-account");
}

/** 「⋯」: who uses it and what it reaches, then the few actions; removing says what stops and what stays before it is done. */
function renderMore(connection: ConnectorSettingsConnection, card: ConnectorSettingsCardView | undefined, name: string): string {
  const id = e(connection.connection_id), menu = `connection-more-${id}`;
  const project = Boolean(connection.project_id), own = !project && (connection.source !== "external" || connection.auth_method === "cli");
  const can = own && card !== undefined && !connection.confirmation, live = connection.enabled !== false && connection.state !== "disconnected";
  const item = (act: string, icon: Parameters<typeof renderMenuItem>[0]["iconName"], key: string, danger = false) =>
    renderMenuItem({ label: uiText.text(key), iconName: icon, danger, attrs: { "data-line-act": act } });
  const items = [
    live && checkable(connection, card) ? item("check", "refresh", "workbench.connection-lines.check") : "",
    can && live && connection.auth_method === "oauth" ? item("switch", "switch", "workbench.connection-lines.switch-account") : "",
    can && connection.auth_method === "token" ? item("key", "key", "workbench.connection-lines.new-key") : "",
    can && live && connection.auth_method === "mcp" ? item("login", "user", "workbench.connection-lines.sign-in-again") : "",
    own || project ? item(connection.enabled === false ? "on" : "off", "pause", connection.enabled === false ? "workbench.connection-lines.turn-on" : "workbench.connection-lines.turn-off") : "",
    connection.local_program ? item(connection.local_program.isolated ? "free" : "isolate", "shield", connection.local_program.isolated ? "workbench.connection-lines.free" : "workbench.connection-lines.isolate") : "",
    item("detail", "info", "workbench.connection-lines.details"),
    own || project ? item("remove", "trash", "workbench.connection-lines.remove", true) : "",
  ].join("");
  return `${renderButton({ label: uiText.text("workbench.connection-lines.more", { name }), variant: "ghost", size: "icon", icon: "more", iconOnly: true, className: "connection-line__more",
    attrs: { "data-anchored-menu": true, popovertarget: menu, "aria-controls": menu, "aria-haspopup": "menu", "aria-expanded": "false" } })}
    <div class="mw-menu mw-anchored-menu connection-more" id="${menu}" popover="auto">
      <div data-more-actions>
        <dl class="connection-more__facts"><div><dt>${uiText("workbench.connection-lines.used-by")}</dt><dd data-line-usages>${uiText("workbench.connection-lines.reading")}</dd></div>
          <div><dt>${uiText("workbench.connection-lines.reaches")}</dt><dd>${e(reachWords(connection))}</dd></div></dl>
        <div role="menu" aria-label="${uiText("workbench.connection-lines.more", { name })}">${items}</div>
      </div>
      <div class="connection-more__remove" data-more-remove hidden>
        <strong>${uiText("workbench.connection-lines.remove-title", { name })}</strong>
        <p data-remove-words>${uiText("workbench.connection-lines.remove-words")}</p>
        ${connection.enabled === false ? "" : `<p>${uiText("workbench.connection-lines.pause-instead")}</p>`}
        <div class="connection-more__answers">${renderButton({ label: uiText.text("common.control.cancel"), variant: "ghost", attrs: { "data-line-act": "remove-cancel" } })}
          ${connection.enabled === false ? "" : renderButton({ label: uiText.text("workbench.connection-lines.turn-off"), variant: "secondary", attrs: { "data-line-act": "off" } })}
          ${renderButton({ label: uiText.text("workbench.connection-lines.remove"), variant: "danger", attrs: { "data-line-act": "remove-confirm" } })}</div>
      </div>${connection.local_program?.isolated ? `
      <div class="connection-more__remove" data-more-free hidden>
        <strong>${uiText("workbench.connection-lines.free-title", { name })}</strong>
        <p>${uiText("workbench.connection-lines.free-words")}</p>
        <div class="connection-more__answers">${renderButton({ label: uiText.text("common.control.cancel"), variant: "ghost", attrs: { "data-line-act": "free-cancel" } })}
          ${renderButton({ label: uiText.text("workbench.connection-lines.free"), variant: "danger", attrs: { "data-line-act": "free-confirm" } })}</div>
      </div>` : ""}
    </div>`;
}

export function renderConnectionLine(connection: ConnectorSettingsConnection, card: ConnectorSettingsCardView | undefined, mark = ""): string {
  const state = connectionLineState(connection, card);
  const custom = connection.auth_method === "mcp" && card?.declared_by === null;
  const service = custom || !card ? connection.display_name : connectorName(card);
  const account = custom ? "MCP" : connection.account_label || (connection.display_name === service ? "" : connection.display_name);
  // The same service can have multiple accounts. Menus, confirmations and receipts must identify the one selected.
  const name = !custom && account && account !== service ? uiText.text("workbench.connection-lines.source-account", { source: service, account }) : service;
  const at = connection.status?.last_call?.at ?? connection.status?.connectivity.observed_at;
  const act = state.act && renderButton({ label: state.act.label, variant: state.need ? "primary" : "secondary", size: "sm", attrs: { "data-line-act": state.act.name, "aria-label": uiText.text("workbench.connection-lines.act-on", { action: state.act.label, name }) } });
  const address = custom && connection.mcp_endpoint && connection.mcp_authentication ? JSON.stringify({ endpoint: connection.mcp_endpoint, authentication: connection.mcp_authentication,
    sign_in_header: connection.mcp_sign_in_header ?? "", ...connection.mcp_waits }) : "";
  return `<li class="connection-line${state.need ? " is-needed" : ""}" data-connection-line="${e(connection.connection_id)}" data-line-service="${e(connection.service_id)}" data-line-name="${e(name)}" data-line-revision="${e(connection.revision)}"${address ? ` data-line-address="${e(address)}"` : ""}${state.stopped ? ` data-line-stopped="${e(state.stopped.time)}"` : ""}>
    <span class="connection-line__mark">${mark}${state.need ? renderStatusMark({ label: uiText.text("workbench.connection-lines.needs-you"), state: "answer", tone: "attention", plain: true, labelAttrs: { class: "mw-sr-only" } }) : ""}</span>
    <div class="connection-line__copy"><p class="connection-line__name"><strong>${e(service)}</strong>${account ? `<span>${e(account)}</span>` : ""}</p><p class="connection-line__words" data-line-words>${e(state.words)}</p></div>
    <div class="connection-line__side">${act ?? (at ? `<time datetime="${e(at)}">${e(shortTime(at))}</time>` : "")}${renderMore(connection, card, name)}</div>
  </li>`;
}

function lastSearch({ audience, used_at, source_id, title, account_label }: WebSearchUse): string {
  const key = audience === "user" ? "workbench.connection-lines.last-search-user" : audience === "mcp" ? "workbench.connection-lines.last-search-client"
    : audience === "plugin" ? "workbench.connection-lines.last-search-plugin" : "workbench.connection-lines.last-search-agent";
  return uiText(key, { time: shortTime(used_at), source: source_id === WEB_SEARCH_BUILTIN_SOURCE ? uiText.text("workbench.connection-lines.builtin-search") : sourceName({ title, account_label }) });
}

const sourceName = (source: Pick<WebSearchSourceView, "title" | "account_label">) =>
  source.account_label ? uiText.text("workbench.connection-lines.source-account", { source: source.title, account: source.account_label }) : source.title;

/** The assistant's source and the address bar's search engine are independent choices. */
export function renderWebSearchSentence(view: WebSearchSettingsView | undefined, cards: readonly ConnectorSettingsCardView[]): string {
  const engine = renderSettingRow({
    name: uiText.text("workbench.connection-lines.browser-search"), hint: uiText.text("workbench.connection-lines.browser-hint"),
    control: renderSelect({ disabled: true, optionsHtml: `<option value="" disabled>${uiText("workbench.side-panel-browser.choose-engine")}</option>`,
      attrs: { "data-browser-search-engine": true, "aria-label": uiText.text("workbench.side-panel-browser.search-engine") } }),
    detail: '<span role="alert" data-search-engine-error hidden></span>',
  });
  const words = (body: string, source?: string) => renderSettingsSection({
    title: uiText.text("workbench.connection-lines.search-settings"), className: "connection-says",
    attrs: { "data-web-search-settings": true, "data-web-search-default": source },
    body: `${body}<p class="connection-say__result" role="status" data-web-search-said hidden></p><p class="connection-say__result" role="alert" data-web-search-error hidden></p>${engine}`,
  });
  if (!view) return words(`<p class="connection-say">${uiText("workbench.connection-lines.search-unread")}</p>`);
  const option = (source: WebSearchSourceView) => `<option value="${e(source.source_id)}" data-state="${source.state}"${source.service_id ? ` data-service="${e(source.service_id)}"` : ""}${source.is_default ? " selected" : ""}>${e(source.source_id === WEB_SEARCH_BUILTIN_SOURCE ? uiText.text(source.state === "quota_exhausted" ? "workbench.connection-lines.builtin-search-used-up" : "workbench.connection-lines.builtin-search")
      : source.state === "needs_attention" ? uiText.text("workbench.connection-lines.source-attention", { source: sourceName(source) }) : sourceName(source))}</option>`;
  const gone = view.default_unusable && !view.sources.some(source => source.is_default) ? `<option value="" selected disabled>${uiText("workbench.connection-lines.source-gone")}</option>` : "";
  const pick = renderSelect({ optionsHtml: gone + view.sources.map(option).join(""), attrs: { "data-web-search-pick": true, "aria-label": uiText.text("workbench.settings-web-search.default-source") } });
  const keys = view.sources.filter(source => source.kind === "service").map(source => {
    const card = cards.find(row => row.connector_id === source.service_id), label = uiText.text("workbench.connection-lines.key-of", { name: source.title });
    const help = "web-search-help-" + e(source.service_id);
    return `<form class="connection-say__key" data-web-search-key="${e(source.service_id)}" data-service-generation="${e(card?.generation ?? "")}" data-service-title="${e(source.title)}" hidden>
      <p class="mw-muted" id="${help}">${e(card?.auth_help || label)}</p>
      <input class="mw-input" type="password" autocomplete="off" required placeholder="${e(label)}" aria-label="${e(label)}" aria-describedby="${help}">
      ${renderButton({ label: uiText.text("workbench.connection-lines.save-key"), type: "submit" })}</form>`;
  }).join("");
  const spent = view.sources.find(source => source.is_default && source.state === "quota_exhausted");
  const broken = view.default_unusable ? `<p class="connection-say is-needed">${renderStatusMark({ label: uiText.text("workbench.connection-lines.needs-you"), state: "answer", tone: "attention", plain: true, labelAttrs: { class: "mw-sr-only" } })}${spent?.refused_at ? uiText("workbench.connection-lines.search-used-up", { time: shortTime(spent.refused_at) }) : uiText("workbench.connection-lines.search-stopped")}</p>` : "";
  const web = renderSettingRow({
    name: uiText.text("workbench.connection-lines.web-search"), hint: uiText.text("workbench.connection-lines.web-hint"), control: pick,
    detail: view.last_use ? `<span>${lastSearch(view.last_use)}</span>` : "",
  });
  return words(broken + web + keys, view.default_source);
}

const waitOptions = (values: readonly number[], chosen: number, unit: number, key: string) =>
  values.map(value => `<option value="${value * unit}"${value * unit === chosen ? " selected" : ""}>${uiText(key, { count: value })}</option>`).join("");

/** The row uses the same recommendation as the setup it opens. */
function directoryAction(card: ConnectorSettingsCardView, connected: boolean): string {
  if (connected) return uiText.text("workbench.connection-lines.manage");
  if (card.availability === "placeholder") return uiText.text("workbench.connection-lines.unavailable");
  const method = recommendedMethod(card);
  if (method?.kind === "token") return uiText.text("workbench.connection-lines.enter-key");
  if (method) return uiText.text("workbench.connection-lines.connect");
  return uiText.text(card.method_options?.length ? "workbench.connection-lines.ways" : "workbench.connection-lines.unavailable");
}

/** Browsing and search share the complete set of services, including connected accounts and built-in setup paths. */
function serviceDirectory(cards: readonly ConnectorSettingsCardView[], connected: ReadonlySet<string>, mark: (id: string) => string) {
  const groups = new Map<string, string[]>();
  for (const card of cards) {
    const group = card.declared_by === null && card.ui_kind === "mcp" ? "custom"
      : CONNECTOR_DISPLAY_GROUPS.find(row => row.directory.some(id => id === card.group_id))?.id ?? "custom";
    const entries = groups.get(group) ?? [];
    const name = connectorName(card), action = directoryAction(card, connected.has(card.connector_id));
    const words = [card.title, card.connector_id, card.summary, card.card?.purpose, ...(card.capabilities ?? []).map(item => item.label)].join(" ").toLowerCase();
    entries.push(renderObjectRow({
      name, mark: mark(card.connector_id), className: "connection-choice",
      hint: connectorCardText(card.card?.purpose ?? card.summary, CONNECTOR_SUMMARY_MAX_CHARS),
      attrs: { "data-box-entry": card.connector_id, "data-box-name": card.title.toLowerCase(), "data-box-words": words },
      action: renderButton({ label: action, variant: "ghost", icon: "chevron-right",
        attrs: { "data-box-pick": card.connector_id, "aria-label": uiText.text("workbench.connection-lines.act-on", { action, name }) } }),
    }));
    groups.set(group, entries);
  }
  const sections: { id: string; title: string }[] = [];
  for (const group of CONNECTOR_DISPLAY_GROUPS) {
    if (!groups.has(group.id)) continue;
    const key: (typeof CONNECTOR_DISPLAY_GROUPS)[number]["title"] = group.title;
    sections.push({ id: group.id, title: uiText(key) });
  }
  if (groups.has("custom")) sections.push({ id: "custom", title: uiText("workbench.connection-lines.custom") });
  const filter = sections.length > 1 ? renderSelect({
    attrs: { "data-box-category": true, "aria-label": uiText.text("workbench.connection-lines.category") },
    optionsHtml: `<option value="">${uiText("workbench.connection-lines.all-categories")}</option>`
      + sections.map(group => `<option value="${group.id}">${group.title}</option>`).join(""),
  }) : "";
  const body = sections.map(group => `<section class="connection-category" data-box-group="${group.id}"><h3>${group.title}</h3>${groups.get(group.id)!.join("")}</section>`).join("");
  return { filter, body };
}

/** A service's setup takes the directory's place. An address asks for its header and the two waits right below the input. */
export function renderConnectionBox(cards: readonly ConnectorSettingsCardView[], connected: ReadonlySet<string>, flows: string, mark: (id: string) => string): string {
  const field = (key: string, label: string, secret: boolean) => `<input class="mw-input" data-protocol-field="${key}" type="${secret ? "password" : "text"}" autocomplete="off" aria-label="${uiText(label)}" placeholder="${uiText(label)}">`;
  const wait = (key: string, options: string, label: string) => renderSelect({ className: "connection-say__pick", optionsHtml: options, attrs: { "data-protocol-field": key, "aria-label": uiText.text(label) } });
  const mcp = cards.find(card => card.declared_by === null && card.ui_kind === "mcp");
  const label = uiText.text("workbench.connection-lines.connect-another");
  const hint = uiText.text(mcp ? "workbench.connection-lines.box-hint" : "workbench.connection-lines.name-hint");
  if (!cards.length) return renderSettingsSection({ title: label, body: `<p class="connection-say connection-say--quiet">${uiText("workbench.connection-lines.no-services")}</p>` });
  const directory = serviceDirectory(cards, connected, mark);
  const search = renderInputGroup({
    className: "connection-box__search", start: icon("search"),
    control: `<input class="mw-input" type="search" autocomplete="off" spellcheck="false" data-box-input placeholder="${e(hint)}" aria-label="${e(hint)}">`,
    end: renderButton({ label: uiText.text("common.control.clear"), icon: "x", iconOnly: true, variant: "ghost", size: "icon", attrs: { "data-box-clear": true } }),
  });
  return renderSettingsSection({
    title: label, className: "connection-box", attrs: { "data-connection-box": true },
    action: `<span role="status" data-box-count>${uiText("workbench.connection-lines.count", { count: cards.length })}</span>
      ${renderButton({ label: uiText.text("workbench.connection-lines.back"), variant: "ghost", size: "sm", icon: "back", attrs: { "data-box-back": true, hidden: true } })}`,
    body: `${renderListToolbar({ label, search, filters: `<span data-box-filter>${directory.filter}</span>` })}
    <div data-box-found>${directory.body}</div>
    <div class="connection-box__below" data-box-none hidden><span data-box-message></span>
      ${renderButton({ label: uiText.text("workbench.connection-lines.search-all"), variant: "link", attrs: { "data-box-reset": true, hidden: true } })}</div>
    ${mcp ? `<div class="connection-box__mcp" data-box-mcp hidden data-connector-detail="${e(mcp.connector_id)}"><input type="hidden" data-connector-new-name>
      <div data-protocol="mcp" data-protocol-service="${e(mcp.connector_id)}">${["endpoint", "authentication"].map(key => `<input type="hidden" data-protocol-field="${key}">`).join("")}
        <div class="connection-box__header">${field("sign_in_header", "workbench.connection-lines.header-name", false)}${field("token", "workbench.connection-lines.header-value", true)}</div>
        <p class="connection-say connection-say--quiet">${withControls(uiText("workbench.connection-lines.waits", { connect: SLOTS[0], idle: SLOTS[1] }),
          wait("connect_timeout_ms", waitOptions([10, 30, 60], MCP_DEFAULT_WAITS.connect_timeout_ms, 1_000, "workbench.connection-lines.seconds"), "workbench.connection-lines.connect-wait"),
          wait("idle_timeout_ms", waitOptions([1, 5, 15], MCP_DEFAULT_WAITS.idle_timeout_ms, 60_000, "workbench.connection-lines.minutes"), "workbench.connection-lines.idle-wait"))}</p>
        <div class="connection-box__go">${renderButton({ label: uiText.text("workbench.connection-lines.try"), attrs: { "data-protocol-start": "mcp" } })}
          <span data-box-trying hidden>${renderStatusMark({ label: uiText.text("workbench.connection-lines.trying"), state: "running", tone: "progress", plain: true })}${renderButton({ label: uiText.text("workbench.connection-lines.stop"), variant: "ghost", size: "sm", attrs: { "data-box-stop": true } })}</span></div>
        <div data-protocol-result hidden></div></div></div>` : ""}
    <div class="connection-box__flows" data-box-flows>${flows}</div>`,
  });
}
