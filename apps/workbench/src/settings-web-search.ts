import { t as uiText, escapeHtml, format, icon, renderAlert, renderButton, renderObjectRow, renderSettingRow, renderSettingsSection, renderStatusMark } from "@molis-ai/molis-work-plugin-sdk/ui";
import { WEB_SEARCH_BUILTIN_SOURCE, type WebSearchSettingsView, type WebSearchSourceView } from "@molis-ai/molis-work-contracts/services/web-search";

/**
 * 设置 › 服务连接 › 网页搜索 (specs/assistant-service-connections §13.7 ②B, user 2026-11-18; one section of 服务连接 since batch 113; unified settings card layout
 * specs/screen-polish/p5-settings.md, user 2026-11-20): the one default source of the platform's web search.
 * A row per source — the built-in AnySearch, each account of a service that declares a web search, and such services with no account
 * yet — the default marked, every other usable one with 改用这个, one with no account with 连接. A default that cannot be used is said at
 * the top with the two ways out; it is never swapped for another. The page program only marks the new default in place: the rows are
 * all drawn here.
 */
const CONNECTIONS = "/settings/connections";

function sourceName(source: Pick<WebSearchSourceView, "title" | "account_label">): string {
  return source.account_label ? `${source.title} · ${source.account_label}` : source.title;
}

function sourceRow(source: WebSearchSourceView, usable: boolean): string {
  const name = sourceName(source);
  const note = uiText.text(source.kind === "builtin" ? "workbench.settings-web-search.builtin-note"
    : source.kind === "service" ? "workbench.settings-web-search.no-account" : source.state === "ready" ? "workbench.settings-web-search.account-note" : "workbench.settings-web-search.account-attention");
  const connectHref = `${CONNECTIONS}?connector=${encodeURIComponent(source.service_id ?? "")}`;
  // A usable row carries both its 默认 mark and its 改用这个 button; the page shows the one that fits after a change.
  const end = source.kind === "service"
    ? `<a class="mw-btn mw-btn--ghost mw-btn--sm" href="${escapeHtml(connectHref)}">${icon("link")}<span>${uiText("workbench.settings-web-search.connect")}</span></a>`
    : usable
      ? `${renderStatusMark({ label: uiText.text("workbench.settings-web-search.is-default"), tone: "done", icon: "check", className: "web-search-source__current" })}${renderButton({
        label: uiText.text("workbench.settings-web-search.use-this"), variant: "secondary", size: "sm", className: "web-search-source__use",
        attrs: { "data-web-search-use": source.source_id, "data-web-search-name": name, "aria-label": uiText.text("workbench.settings-web-search.use-named", { name }) } })}`
      : source.is_default
        ? `${renderStatusMark({ label: uiText.text("workbench.settings-web-search.default-unusable"), tone: "blocked", icon: "circle-alert", className: "web-search-source__current" })}<a class="mw-btn mw-btn--ghost mw-btn--sm web-search-source__use" href="${escapeHtml(connectHref)}">${uiText("workbench.settings-web-search.fix")}</a>`
        : `<a class="mw-btn mw-btn--ghost mw-btn--sm" href="${escapeHtml(connectHref)}">${uiText("workbench.settings-web-search.fix")}</a>`;
  return renderObjectRow({
    name,
    hint: note,
    icon: source.kind === "builtin" ? "globe" : "search",
    action: end,
    className: `web-search-source${source.is_default ? " is-default" : ""}`,
    attrs: { "data-web-search-source": source.source_id, "data-state": source.state },
  });
}

function lastUse(view: WebSearchSettingsView): string {
  const use = view.last_use;
  if (!use) return uiText("workbench.settings-web-search.never");
  const who = uiText(use.audience === "user" ? "workbench.settings-web-search.by-you" : use.audience === "mcp" ? "workbench.settings-web-search.by-client"
    : use.audience === "plugin" ? "workbench.settings-web-search.by-plugin" : "workbench.settings-web-search.by-agent");
  return `${escapeHtml(sourceName(use))} · ${format.date(use.used_at, "relative")} · ${who}`;
}

export function renderWebSearchSection(view: WebSearchSettingsView | undefined): string {
  const browserSearch = renderSettingsSection({ body: renderSettingRow({
    name: uiText.text("workbench.side-panel-browser.search-engine"),
    control: `<select class="mw-input" data-browser-search-engine disabled aria-label="${uiText("workbench.side-panel-browser.search-engine")}"><option value="" disabled>${uiText("workbench.side-panel-browser.choose-engine")}</option></select>
      <span role="alert" data-search-engine-error hidden></span>`,
  }) });
  const heading = `<header><div><h2 id="web-search-title">${uiText("workbench.settings-web-search.title")}</h2><p>${uiText("workbench.settings-web-search.lead")}</p></div></header>${browserSearch}`;
  if (!view) return `<section class="settings-connection-section web-search-settings" aria-labelledby="web-search-title" data-web-search-settings>${heading}${renderSettingsSection({ body: `<p class="mw-settings-section__note">${uiText("workbench.settings-web-search.unavailable")}</p>` })}</section>`;
  const current = view.sources.find(source => source.is_default);
  const builtinOnly = view.sources.every(source => source.kind === "builtin");
  const broken = view.default_unusable ? renderAlert({
    tone: "danger", role: "alert", className: "web-search-settings__broken", attrs: { "data-web-search-broken": "" },
    title: current ? uiText.text("workbench.settings-web-search.broken-title", { name: sourceName(current) }) : uiText.text("workbench.settings-web-search.broken-gone-title"),
    body: uiText.text("workbench.settings-web-search.broken-body"),
    actions: [
      ...(current?.service_id ? [{ label: uiText.text("workbench.settings-web-search.fix"), variant: "primary" as const, size: "sm" as const, href: `${CONNECTIONS}?connector=${encodeURIComponent(current.service_id)}` }] : []),
      { label: uiText.text("workbench.settings-web-search.use-builtin"), variant: "secondary" as const, size: "sm" as const, attrs: { "data-web-search-use": WEB_SEARCH_BUILTIN_SOURCE, "data-web-search-name": "AnySearch" } },
    ],
  }) : "";
  const rows = view.sources.map(source => sourceRow(source, source.state === "ready")).join("");
  return `<section class="settings-connection-section web-search-settings" aria-labelledby="web-search-title" data-web-search-settings data-web-search-default="${escapeHtml(view.default_source)}">
    ${heading}
    ${broken}
    ${renderSettingsSection({
      title: uiText.text("workbench.settings-web-search.default-source"),
      id: "web-search-sources",
      className: "web-search-settings__sources",
      action: `<a class="mw-btn mw-btn--ghost mw-btn--sm" href="${CONNECTIONS}">${icon("plus")}<span>${uiText("workbench.settings-web-search.connect-more")}</span></a>`,
      attrs: { "data-web-search-list": true },
      body: `${rows}${builtinOnly ? `<p class="mw-settings-section__note">${uiText("workbench.settings-web-search.only-builtin")}</p>` : ""}<p class="mw-settings-section__note" data-web-search-said role="status" aria-live="polite" hidden></p><p class="settings-form-error" data-web-search-error role="alert" hidden></p>`,
    })}
    ${renderSettingsSection({
      className: "web-search-settings__facts",
      body: `${renderSettingRow({
        name: uiText.text("workbench.settings-web-search.who-uses"),
        hint: uiText.text("workbench.settings-web-search.who-uses-value"),
      })}${renderSettingRow({
        name: uiText.text("workbench.settings-web-search.last-use"),
        detail: `<span>${lastUse(view)}</span>`,
      })}`,
    })}
  </section>`;
}

export const WEB_SEARCH_SETTINGS_STYLES = `
  .web-search-settings__broken { margin: 24px 0 0; }
  .web-search-source.is-default .mw-object-row__tile { color: var(--ink); }
  .web-search-source:not(.is-default) .web-search-source__current, .web-search-source.is-default .web-search-source__use { display: none; }
`;
