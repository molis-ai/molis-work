import { escapeHtml as e, format, renderButton, renderMenuItem, renderSelect, renderStatusMark, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ConnectorDoes } from "@molis-ai/molis-work-contracts/services/connector-host";
import { MCP_DEFAULT_WAITS } from "@molis-ai/molis-work-contracts/platform/mcp-connection";
import { WEB_SEARCH_BUILTIN_SOURCE, type WebSearchSettingsView, type WebSearchSourceView, type WebSearchUse } from "@molis-ai/molis-work-contracts/services/web-search";
import { CONNECTOR_SUMMARY_MAX_CHARS, connectorCardText, connectorName, recommendedMethod } from "./settings-connector-guide.js";
import type { JudgmentModelOption } from "@molis-ai/molis-work-contracts/modules/functions";
import type { ConnectorSettingsCardView, ConnectorSettingsConnection, JudgmentSettingsView } from "./settings-view.js";

/**
 * 设置 › 外部连接 is one page (settled 2026-12-21, docs/design/whole-product/README.md#sources-124): two lines for each connection, a
 * sentence each for judgment and web search, and one box to connect another. A connection that needs the person says what happened on its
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
  if (card.declared_by === null) return uiText.text(card.ui_kind === "models" ? "workbench.connection-lines.for-models" : "workbench.connection-lines.for-tools");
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
    const time = shortTime(run?.failing_since ?? status?.connectivity.observed_at);
    return { need: true, words: time ? uiText.text("workbench.connection-lines.unreachable-at", { time }) : uiText.text("workbench.connection-lines.unreachable"), act: { name: "check", label: uiText.text("workbench.connection-lines.check-again") } };
  }
  return { need: false, words: abilityWords(connection, card) };
}

/** A key for the platform's own services is only tried where it is used; an MCP server answers a check wherever its address came from. */
export function checkable(connection: ConnectorSettingsConnection, card: ConnectorSettingsCardView | undefined): boolean {
  return Boolean(connection.project_id) || !connection.confirmation && connection.state !== "disconnected" && (card?.declared_by !== null || connection.auth_method === "mcp");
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

export function renderConnectionLine(connection: ConnectorSettingsConnection, card: ConnectorSettingsCardView | undefined): string {
  const state = connectionLineState(connection, card);
  const custom = connection.auth_method === "mcp" && card?.declared_by === null;
  const name = custom || !card ? connection.display_name : connectorName(card);
  const account = custom ? "MCP" : connection.account_label || (connection.display_name === name ? "" : connection.display_name);
  const at = connection.status?.last_call?.at ?? connection.status?.connectivity.observed_at;
  const act = state.act && renderButton({ label: state.act.label, variant: state.need ? "primary" : "secondary", size: "sm", attrs: { "data-line-act": state.act.name, "aria-label": uiText.text("workbench.connection-lines.act-on", { action: state.act.label, name }) } });
  const address = custom && connection.mcp_endpoint && connection.mcp_authentication ? JSON.stringify({ endpoint: connection.mcp_endpoint, authentication: connection.mcp_authentication,
    sign_in_header: connection.mcp_sign_in_header ?? "", ...connection.mcp_waits }) : "";
  return `<li class="connection-line${state.need ? " is-needed" : ""}" data-connection-line="${e(connection.connection_id)}" data-line-service="${e(connection.service_id)}" data-line-name="${e(name)}" data-line-revision="${e(connection.revision)}"${address ? ` data-line-address="${e(address)}"` : ""}${state.stopped ? ` data-line-stopped="${e(state.stopped.time)}"` : ""}>
    <span class="connection-line__mark">${state.need ? renderStatusMark({ label: uiText.text("workbench.connection-lines.needs-you"), state: "answer", tone: "attention", plain: true, labelAttrs: { class: "mw-sr-only" } }) : ""}</span>
    <div class="connection-line__copy"><p class="connection-line__name"><strong>${e(name)}</strong>${account ? `<span>${e(account)}</span>` : ""}</p><p class="connection-line__words" data-line-words>${e(state.words)}</p></div>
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

/** 网页搜索用[…]: the source is changed in the sentence; one without a key asks for it right there. */
export function renderWebSearchSentence(view: WebSearchSettingsView | undefined, cards: readonly ConnectorSettingsCardView[]): string {
  const engine = `<p class="connection-say">${withControls(uiText("workbench.connection-lines.browser-search", { engine: SLOTS[0] }), renderSelect({ className: "connection-say__pick", disabled: true, optionsHtml: `<option value="" disabled>${uiText("workbench.side-panel-browser.choose-engine")}</option>`, attrs: { "data-browser-search-engine": true, "aria-label": uiText.text("workbench.side-panel-browser.search-engine") } }))}<span role="alert" data-search-engine-error hidden></span></p>`;
  const words = (body: string, more = "") => `<div data-web-search-settings${more}>${body}<p class="connection-say__result" role="status" aria-live="polite" data-web-search-said hidden></p><p class="connection-say__result" role="alert" data-web-search-error hidden></p>${engine}</div>`;
  if (!view) return words(`<p class="connection-say">${uiText("workbench.connection-lines.search-unread")}</p>`);
  const option = (source: WebSearchSourceView) => `<option value="${e(source.source_id)}" data-state="${source.state}"${source.service_id ? ` data-service="${e(source.service_id)}"` : ""}${source.is_default ? " selected" : ""}>${e(source.source_id === WEB_SEARCH_BUILTIN_SOURCE ? uiText.text(source.state === "quota_exhausted" ? "workbench.connection-lines.builtin-search-used-up" : "workbench.connection-lines.builtin-search")
      : source.state === "needs_attention" ? uiText.text("workbench.connection-lines.source-attention", { source: sourceName(source) }) : sourceName(source))}</option>`;
  const gone = view.default_unusable && !view.sources.some(source => source.is_default) ? `<option value="" selected disabled>${uiText("workbench.connection-lines.source-gone")}</option>` : "";
  const pick = renderSelect({ className: "connection-say__pick", optionsHtml: gone + view.sources.map(option).join(""), attrs: { "data-web-search-pick": true, "aria-label": uiText.text("workbench.settings-web-search.default-source") } });
  const keys = view.sources.filter(source => source.kind === "service").map(source => {
    const card = cards.find(row => row.connector_id === source.service_id), label = uiText.text("workbench.connection-lines.key-of", { name: source.title });
    return `<form class="connection-say__key" data-web-search-key="${e(source.service_id)}" data-service-generation="${e(card?.generation ?? "")}" data-service-title="${e(source.title)}" hidden><input class="mw-input" type="password" autocomplete="off" required placeholder="${e(label)}" aria-label="${e(label)}">${renderButton({ label: uiText.text("workbench.connection-lines.save-key"), type: "submit" })}</form>`;
  }).join("");
  const spent = view.sources.find(source => source.is_default && source.state === "quota_exhausted");
  const broken = view.default_unusable ? `<p class="connection-say is-needed">${renderStatusMark({ label: uiText.text("workbench.connection-lines.needs-you"), state: "answer", tone: "attention", plain: true, labelAttrs: { class: "mw-sr-only" } })}${spent?.refused_at ? uiText("workbench.connection-lines.search-used-up", { time: shortTime(spent.refused_at) }) : uiText("workbench.connection-lines.search-stopped")}</p>` : "";
  const last = view.last_use ? `<p class="connection-say connection-say--quiet">${lastSearch(view.last_use)}</p>` : "";
  return words(`${broken}<p class="connection-say">${withControls(uiText("workbench.connection-lines.web-search", { source: SLOTS[0] }), pick)}</p>${last}${keys}`, ` data-web-search-default="${e(view.default_source)}"`);
}

const modelLabel = (option: JudgmentModelOption) => option.probabilities ? uiText.text("workbench.connection-lines.judgment-with-odds", { model: option.label }) : option.label;

/** A plugin's rule and one of the person's own with its name: asked once, and after 「用我的」 there is always a way back. */
function renderNamesake({ function_key, own_id, name, choice }: JudgmentSettingsView["namesakes"][number]): string {
  const ids = { "data-judgment-namesake": function_key, "data-own": own_id };
  const answer = (own: boolean, label: string, variant?: "ghost" | "primary") => renderButton({ label: uiText.text(label), size: "sm", ...(variant ? { variant } : {}), attrs: { ...ids, "data-use-own": String(own) } });
  if (choice === "own") return `<p class="connection-say connection-say--quiet">${uiText("workbench.connection-lines.judgment-own-in-use", { name })}<button class="connection-say__link" type="button" data-judgment-namesake="${e(function_key)}" data-own="${e(own_id)}" data-use-own="false">${uiText("workbench.connection-lines.judgment-switch-back")}</button></p>`;
  if (choice === "declared") return "";
  return `<div class="connection-say is-needed">${needsYou()}<span>${uiText("workbench.connection-lines.judgment-same-name", { name })}</span><span class="connection-say__answers">${answer(false, "workbench.connection-lines.judgment-keep", "ghost")}${answer(true, "workbench.connection-lines.judgment-use-mine", "primary")}</span></div>`;
}

const needsYou = () => renderStatusMark({ label: uiText.text("workbench.connection-lines.needs-you"), state: "answer", tone: "attention", plain: true, labelAttrs: { class: "mw-sr-only" } });

/**
 * 分拣、推荐和规则用[…]判断 (124-3): any connected text model, and TypeSafe is one of them; changed in the sentence like the search source.
 * One that is picked and gone gives way to the default model, and the sentence says so; with no model at all what waits is said instead.
 */
export function renderJudgmentSentence(view: JudgmentSettingsView | undefined): string {
  if (!view) return "";
  const { status: { current, follows_default, default_label, unavailable }, options, typesafe } = view;
  const words = (body: string) => `<div data-judgment-settings>${view.namesakes.map(renderNamesake).join("")}${body}<p class="connection-say__result" role="alert" data-judgment-error hidden></p></div>`;
  const key = uiText.text("workbench.connection-lines.key-of", { name: typesafe?.display_name ?? "" });
  const keyForm = typesafe ? `<form class="connection-say__key" data-judgment-key="${e(JSON.stringify(typesafe))}" hidden><input class="mw-input" type="password" autocomplete="off" required placeholder="${e(key)}" aria-label="${e(key)}">${renderButton({ label: uiText.text("workbench.connection-lines.save-key"), type: "submit" })}</form>` : "";
  const waits = (answer: string) => words(`<div class="connection-say is-needed">${needsYou()}<span>${uiText("workbench.connection-lines.judgment-no-model")}</span><span class="connection-say__answers">${answer}</span></div>${keyForm}`);
  if (!current && !options.length) return waits(`<a class="mw-btn mw-btn--primary mw-btn--sm" href="/settings/models">${uiText("workbench.connection-lines.judgment-choose-model")}</a>`);
  const option = (value: string, label: string, selected: boolean, state = "") => `<option value="${e(value)}"${state ? ` data-state="${state}"` : ""}${selected ? " selected" : ""}>${e(label)}</option>`;
  const picked = (item: JudgmentModelOption) => current !== null && !follows_default && item.provider_id === current.provider_id && item.model_id === current.model_id;
  // Nothing judges, but there is something to pick (platform credits are on and cannot be used, so nothing of the person's is taken by itself).
  const unpicked = current ? "" : `<option value="" disabled selected>${uiText("workbench.connection-lines.judgment-choose-model")}</option>`;
  const optionsHtml = unpicked + (default_label === null ? "" : option("", uiText.text("workbench.connection-lines.judgment-default", { model: default_label }), follows_default))
    + options.map(item => option(JSON.stringify([item.provider_id, item.model_id]), modelLabel(item), picked(item))).join("")
    + (typesafe ? option("typesafe", uiText.text("workbench.connection-lines.judgment-odds-unconnected", { model: typesafe.display_name }), false, "not_connected") : "")
    + option("connect", uiText.text("workbench.connection-lines.judgment-connect-model"), false, "connect");
  const pick = renderSelect({ className: "connection-say__pick", optionsHtml, attrs: { "data-judgment-pick": true, "aria-label": uiText.text("workbench.connection-lines.judgment-which") } });
  if (!current) return waits(pick);
  return words(`<p class="connection-say">${unavailable ? withControls(uiText("workbench.connection-lines.judgment-gone", { gone: unavailable.label, model: SLOTS[0] }), pick)
    : withControls(uiText("workbench.connection-lines.judgment-by", { model: SLOTS[0] }), pick)}</p>${keyForm}`);
}

const waitOptions = (values: readonly number[], chosen: number, unit: number, key: string) =>
  values.map(value => `<option value="${value * unit}"${value * unit === chosen ? " selected" : ""}>${uiText(key, { count: value })}</option>`).join("");

/** The one box: a name finds the service, an address asks for its header and the two waits right below it. */
export function renderConnectionBox(cards: readonly ConnectorSettingsCardView[], connected: ReadonlySet<string>, flows: string): string {
  const free = cards.filter(card => card.availability !== "placeholder" && card.declared_by !== null && !connected.has(card.connector_id));
  const ready = free.filter(card => { const method = recommendedMethod(card); return method?.login_ready || method?.oauth?.device?.login_ready; });
  const common = [...ready, ...free.filter(card => !ready.includes(card))].slice(0, 3);
  const pick = (card: ConnectorSettingsCardView, attrs = "") => `<button class="connection-say__link" type="button" data-box-pick="${e(card.connector_id)}"${attrs}>${e(connectorName(card))}</button>`;
  const field = (key: string, label: string, secret: boolean) => `<input class="mw-input" data-protocol-field="${key}" type="${secret ? "password" : "text"}" autocomplete="off" aria-label="${uiText(label)}" placeholder="${uiText(label)}">`;
  const wait = (key: string, options: string, label: string) => renderSelect({ className: "connection-say__pick", optionsHtml: options, attrs: { "data-protocol-field": key, "aria-label": uiText.text(label) } });
  const mcp = cards.find(card => card.declared_by === null && card.ui_kind === "mcp");
  return `<section class="connection-box" data-connection-box aria-label="${uiText("workbench.connection-lines.connect-another")}">
    <input class="mw-input connection-box__input" type="text" autocomplete="off" spellcheck="false" data-box-input placeholder="${uiText("workbench.connection-lines.box-hint")}" aria-label="${uiText("workbench.connection-lines.connect-another")}">
    <p class="connection-box__below" data-box-common${common.length ? "" : " hidden"}>${uiText("workbench.connection-lines.common")}${common.map(card => pick(card)).join("")}</p>
    <p class="connection-box__below" data-box-found hidden>${cards.map(card => pick(card, ` hidden data-box-words="${e(`${card.title} ${card.connector_id} ${card.summary}`.toLocaleLowerCase())}"`)).join("")}</p>
    <p class="connection-box__below" data-box-none hidden></p>
    ${mcp ? `<div class="connection-box__mcp" data-box-mcp hidden data-connector-detail="${e(mcp.connector_id)}"><input type="hidden" data-connector-new-name>
      <div data-protocol="mcp" data-protocol-service="${e(mcp.connector_id)}">${["endpoint", "authentication"].map(key => `<input type="hidden" data-protocol-field="${key}">`).join("")}
        <div class="connection-box__header">${field("sign_in_header", "workbench.connection-lines.header-name", false)}${field("token", "workbench.connection-lines.header-value", true)}</div>
        <p class="connection-say connection-say--quiet">${withControls(uiText("workbench.connection-lines.waits", { connect: SLOTS[0], idle: SLOTS[1] }),
          wait("connect_timeout_ms", waitOptions([10, 30, 60], MCP_DEFAULT_WAITS.connect_timeout_ms, 1_000, "workbench.connection-lines.seconds"), "workbench.connection-lines.connect-wait"),
          wait("idle_timeout_ms", waitOptions([1, 5, 15], MCP_DEFAULT_WAITS.idle_timeout_ms, 60_000, "workbench.connection-lines.minutes"), "workbench.connection-lines.idle-wait"))}</p>
        <div class="connection-box__go">${renderButton({ label: uiText.text("workbench.connection-lines.try"), attrs: { "data-protocol-start": "mcp" } })}
          <span data-box-trying hidden>${renderStatusMark({ label: uiText.text("workbench.connection-lines.trying"), state: "running", tone: "progress", plain: true })}${renderButton({ label: uiText.text("workbench.connection-lines.stop"), variant: "ghost", size: "sm", attrs: { "data-box-stop": true } })}</span></div>
        <div data-protocol-result hidden></div></div></div>` : ""}
    <div class="connection-box__flows" data-box-flows>${flows}</div>
  </section>`;
}
