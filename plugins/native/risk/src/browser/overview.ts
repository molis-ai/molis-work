import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { escapeHtml as esc, icon, renderAlert, renderButton, renderCollapsible, renderEmpty, renderPopover } from "@molis-ai/molis-work-plugin-sdk/ui";
import { act, atRest, choices, loading, severityGrid, statusMark } from "./parts.js";
import type { RiskPage, RiskRow, RiskStatus } from "./types.js";

/**
 * The project's risks, grouped by status (design A): one bar of filters with the page's one primary action, then open, mitigating,
 * accepted; closed ones folded at the end. The tab already names the page and the workbench the project, so no heading repeats them.
 */

const PAGE_SIZE = 100;

export async function loadOverview(page: RiskPage, more = false, refresh?: AbortSignal): Promise<void> {
  const { state } = page;
  const epoch = ++state.overviewEpoch;
  const current = () => !refresh?.aborted && page.scope.alive && state.overviewEpoch === epoch && state.view === "overview";
  const { status, impact, owner_name, linked, linkedSubject } = state.filter;
  state.loading = !more && !refresh;
  if (state.loading) page.render();
  try {
    const answer = await page.call<Page<RiskRow> & { owners: string[] }>("risk.list", {
      status, page_size: refresh ? Math.max(PAGE_SIZE, state.rows.length) : PAGE_SIZE, ...(impact ? { impact } : {}), ...(owner_name ? { owner_name } : {}),
      ...(linkedSubject ? { linked: linkedSubject } : linked ? { unlinked: linked === "none" } : {}),
      ...(more && state.next ? { cursor: state.next } : {}) });
    if (!current()) return;
    // No open risk under the default view is not no risk: a project whose risks are all closed still reaches them (RISK-04).
    const anyClosed = !more && !answer.items.length && status === "open" && !impact && !owner_name && !linked && !linkedSubject
      ? (await page.call<Page<RiskRow>>("risk.list", { status: "closed", page_size: 1 })).items.length > 0 : false;
    if (!current()) return;
    if (more) {
      const known = new Set(state.rows.map(row => row.risk_id));
      state.rows.push(...answer.items.filter(row => !known.has(row.risk_id)));
    } else state.rows = [...answer.items];
    state.owners = answer.owners;
    state.next = answer.next_cursor;
    state.anyClosed = anyClosed;
    state.overviewError = null;
  } catch (error) {
    if (!current()) return;
    if (more) throw error;
    // Not read is not none: the page says it could not read, never that there are no risks.
    state.overviewError = { error };
  } finally {
    if (state.overviewEpoch === epoch) state.loading = false;
  }
  if (current()) page.render();
}

const filtered = (page: RiskPage) => {
  const { impact, owner_name, linked, linkedSubject } = page.state.filter;
  return Boolean(impact || owner_name || linked || linkedSubject);
};

/** The kinds already linked on screen that an installed plugin still opens: no dead kind, no raw kind. */
const linkedKinds = (page: RiskPage): string[] =>
  [...new Set(page.state.rows.flatMap(risk => risk.links.filter(link => page.host.surfaceFor(link.kind)).map(link => link.kind)))];

function linkFilterPicker(): string {
  return renderPopover({ preview: true, className: "rk-pop rk-pop--form", body: `<form data-rk-form="linked-search"><label class="rk-label" for="rk-linked-query">${
    esc(globalThis.t.text("risk.filter.find-linked"))}</label><input class="mw-input mw-input--sm" id="rk-linked-query" name="query" autocomplete="off"
      placeholder="${esc(globalThis.t.text("risk.filter.search-hint"))}"></form><ul class="rk-found" data-rk-found="linked"></ul>` });
}

/** The bar over the list. `count` is left out while a new read is under way, so it never counts rows another filter chose. */
function filterBar(page: RiskPage, count: number | null): string {
  const { filter, owners } = page.state;
  const kinds = linkedKinds(page);
  const select = (label: string, key: string, value: string, options: readonly [string, string][]) =>
    `<label class="rk-filter"><span>${esc(label)}</span><select class="mw-select mw-select--sm" data-slot="select" data-rk-filter="${key}" data-rk-focus="filter-${key}">${options
      .map(([option, name]) => `<option value="${esc(option)}"${option === value ? " selected" : ""}>${esc(name)}</option>`).join("")}</select></label>`;
  const chosen = filter.linkedSubject
    ? `<span class="rk-chip"><span>${esc(filter.linkedLabel)}</span><button type="button" class="rk-chip__clear" data-rk-act="clear-linked"
        aria-label="${esc(globalThis.t.text("risk.filter.clear-linked"))}">${icon("x")}</button></span>`
    : "";
  const pick = kinds.length || filter.linkedSubject
    ? `<span class="rk-anchor">${act(globalThis.t.text("risk.filter.choose-linked"), "pick-linked", { variant: "ghost", icon: "search", value: "",
      attrs: { "data-rk-focus": "pick-linked", "aria-expanded": String(page.state.pop === "linked"), "aria-haspopup": "dialog" } })}${page.state.pop === "linked"
      ? linkFilterPicker() : ""}</span>` : "";
  const record = renderButton({ label: globalThis.t.text("risk.action.new"), variant: "primary", size: "sm", icon: "plus", attrs: { "data-rk-act": "new" } });
  return `<div class="rk-filters">${choices(globalThis.t.text("risk.filter.status"), "filter-status", [{ value: "open", label: globalThis.t.text("risk.filter.open") },
    { value: "all", label: globalThis.t.text("risk.filter.all") }, { value: "closed", label: globalThis.t.text("risk.filter.closed") }], filter.status)}
    ${select(globalThis.t.text("risk.field.impact"), "impact", filter.impact, [["", globalThis.t.text("risk.filter.any")], ["high", globalThis.t.text("risk.level.high")], ["medium", globalThis.t.text("risk.level.medium")], ["low", globalThis.t.text("risk.level.low")]])}
    ${owners.length || filter.owner_name ? select(globalThis.t.text("risk.field.owner"), "owner_name", filter.owner_name, [["", globalThis.t.text("risk.filter.any")], ...owners.map(owner => [owner, owner] as [string, string])]) : ""}
    ${select(globalThis.t.text("risk.filter.linked"), "linked", filter.linked, [["", globalThis.t.text("risk.filter.any")], ["some", globalThis.t.text("risk.filter.some-links")], ["none", globalThis.t.text("risk.filter.no-links")]])}
    ${chosen}${pick}
    <span class="rk-count">${count === null ? "" : esc(globalThis.t.text("risk.overview.count", { count }))}</span>${record}</div>`;
}

/** One risk on the sheet: where it sits on the grid, its name and what it is linked to, its owner at the end. Accepted and closed ones step back. */
function row(risk: RiskRow): string {
  const sub = risk.links.length ? globalThis.t.text("risk.overview.links", { count: risk.links.length }) : globalThis.t.text("risk.filter.no-links");
  const owner = risk.owner_name ? `<span class="rk-owner">${icon("user")}${esc(risk.owner_name)}</span>` : "";
  return `<li class="rk-row" role="button" tabindex="0" data-rk-open="${esc(risk.risk_id)}" data-risk-row data-risk-id="${esc(risk.risk_id)}"${atRest(risk.status) ? " data-dimmed" : ""}>
    <span class="rk-mark">${severityGrid(risk)}</span><span class="rk-row__text"><strong title="${esc(risk.title)}">${esc(risk.title)}</strong><small>${esc(sub)}</small></span>
    <span class="rk-row__end">${owner}</span></li>`;
}

function groups(page: RiskPage): string {
  const rows = page.state.rows;
  const grouped = (["open", "mitigating", "accepted"] as RiskStatus[]).map(status => [status, rows.filter(risk => risk.status === status)] as const)
    .filter(([, list]) => list.length);
  const closed = rows.filter(risk => risk.status === "closed");
  const sections = grouped.map(([status, list]) => `<section class="rk-group"><h3 class="rk-h">${statusMark(status)}<span class="rk-count">${list.length}</span></h3>
    <ul class="rk-list">${list.map(row).join("")}</ul></section>`).join("");
  const folded = closed.length
    ? renderCollapsible({
      summary: globalThis.t.text("risk.overview.closed", { count: closed.length }),
      className: "rk-closed",
      open: page.state.filter.status === "closed",
      body: `<ul class="rk-list">${closed.map(row).join("")}</ul>`,
    })
    : "";
  const more = page.state.next ? `<div class="rk-more">${act(globalThis.t.text("risk.overview.more"), "more", { variant: "ghost" })}</div>` : "";
  return sections + folded + more;
}

/** No risk at all in the project: the page is its empty state alone, with no filter to change. */
const barShown = (page: RiskPage) => Boolean(page.state.rows.length || filtered(page) || page.state.filter.status !== "open" || page.state.anyClosed);

function body(page: RiskPage): string {
  const { state } = page;
  // A filter being changed keeps its bar where it was (and the focus on the control), only the list below waits.
  if (state.loading) return (barShown(page) ? filterBar(page, null) : "") + loading();
  // Not read keeps the bar: a risk can still be recorded, and a filter that may be the cause can still be changed.
  if (state.overviewError) {
    return filterBar(page, null) + renderAlert({ tone: "danger", title: globalThis.t.text("risk.overview.failed"), attrs: { "data-rk-failure": "overview" } });
  }
  if (!barShown(page)) {
    return renderEmpty({ icon: "shield", title: globalThis.t.text("risk.empty.title"), body: globalThis.t.text("risk.empty.body"), action: act(globalThis.t.text("risk.action.new"), "new", { variant: "primary", icon: "plus" }) });
  }
  const top = filterBar(page, state.rows.length);
  if (!state.rows.length && state.anyClosed) {
    return top + renderEmpty({ icon: "shield", title: globalThis.t.text("risk.overview.none-open"), body: globalThis.t.text("risk.overview.none-open-body"),
      action: act(globalThis.t.text("risk.overview.show-closed"), "filter-status", { value: "closed" }) });
  }
  if (!state.rows.length) {
    return top + renderEmpty({ icon: "filter", title: globalThis.t.text("risk.overview.no-match"), body: globalThis.t.text("risk.overview.no-match-body"), action: act(globalThis.t.text("risk.overview.clear"), "clear-filter") });
  }
  return top + groups(page);
}

export function renderOverview(page: RiskPage): string {
  // The page's name for assistive technology only: the tab already shows it, so it is not drawn a second time.
  return `<div class="rk-overview"><h2 class="mw-sr-only">${esc(globalThis.t.text("risk.overview.title"))}</h2>${body(page)}</div>`;
}
