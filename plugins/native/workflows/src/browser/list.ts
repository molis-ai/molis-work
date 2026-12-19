import type { WorkflowChain } from "../model.js";
import { setHtmlIfChanged } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ico, kindName } from "./dom.js";
import type { WorkflowsPage } from "./page.js";
import type { StationInfo } from "./types.js";
import { label } from "./state.js";

const uiText = globalThis.t;

/**
 * The markup each row on screen was drawn from. The platform decorates rows after they are drawn (the state ring beside a name
 * with a run under way, the overflow fade), so a reread compares what it would draw with what was drawn, not with the live node.
 */
const drawn = new WeakMap<Element, string>();

/** A workflow's stations in order, joined by what hands each over. */
export function chainText(page: WorkflowsPage, chain: WorkflowChain) {
  if (!chain.stations.length) return `<span class="wf-muted">${esc(uiText.text("workflows.chain.no-stations"))}</span>`;
  return chain.stations.map((station, index) => {
    const link = chain.links[index - 1];
    return (index ? `<i class="wf-mini-link" data-kind="${link!.kind}">${esc(kindName(link!.kind))}</i>` : "")
      + `<b>${esc(label(page, station))}</b>`;
  }).join("");
}

/** Picks up to three enabled content stations dynamically from the project's live station list (preferring the canonical feed -> inbox -> pages example when all three are enabled). */
export function exampleStations(stations: readonly StationInfo[]): StationInfo[] {
  const supported = stations.filter((info) => info.supported);
  if (!supported.length) return [];
  const byId = (id: string) => supported.find((info) => info.plugin === id);
  const classic = [byId("feed"), byId("inbox"), byId("pages")];
  if (classic.every((info): info is StationInfo => Boolean(info))) return classic;
  const first = supported.find((info) => info.receives === false) ?? supported[0]!;
  const receivers = supported.filter((info) => info.plugin !== first.plugin && info.receives !== false);
  if (receivers.length >= 2) return [first, receivers[0]!, receivers[1]!];
  if (receivers.length === 1) return [first, receivers[0]!];
  return [first];
}

function examplePreviewHtml(picked: readonly StationInfo[]): string {
  if (picked.length >= 3) {
    return `<p class="wf-example"><b>${esc(picked[0]!.label)}</b><i>${esc(kindName("function"))}</i><b>${esc(picked[1]!.label)}</b><i>${esc(kindName("ai"))}</i><b>${esc(picked[2]!.label)}</b></p>`;
  }
  if (picked.length === 2) {
    return `<p class="wf-example"><b>${esc(picked[0]!.label)}</b><i>${esc(kindName("ai"))}</i><b>${esc(picked[1]!.label)}</b></p>`;
  }
  if (picked.length === 1) {
    return `<p class="wf-example"><b>${esc(picked[0]!.label)}</b></p>`;
  }
  return "";
}

export function drawList(page: WorkflowsPage) {
  const { ui, listEl } = page;
  if (!ui.loaded) return;
  const picked = exampleStations(ui.stations);
  const html = !ui.workflows.length
    ? `<div class="mw-empty wf-empty"><span class="mw-empty__mark">${ico("workflow")}</span><strong>${esc(uiText.text("workflows.list.empty-title"))}</strong>`
      + `<p>${esc(uiText.text("workflows.list.empty-hint"))}</p>`
      + examplePreviewHtml(picked)
      + (picked.length
        ? `<button class="mw-btn mw-btn--secondary" type="button" data-wf-action="example">${ico("sparkles")}<span>${esc(uiText.text("workflows.list.example"))}</span></button></div>`
        : `<button class="mw-btn mw-btn--secondary" type="button" data-wf-action="new">${ico("plus")}<span>${esc(uiText.text("workflows.ui.new-flow"))}</span></button></div>`)
    : `<nav class="mw-dir__list wf-rows" aria-label="${esc(uiText.text("workflows.page.title"))}">` + ui.workflows.map((flow) => {
      const selected = ui.workflow?.workflow_id === flow.workflow_id;
      const runs = flow.instance_count ? uiText.text("workflows.list.run-count", { count: flow.instance_count }) + (flow.active_count ? " · " + uiText.text("workflows.list.active-count", { count: flow.active_count }) : "") : uiText.text("workflows.list.not-run");
      // A run under way shows as the platform's state ring beside the name (the count says how many where there is room for it).
      const live = flow.active_count ? `<span class="wf-row__live" data-mw-state="running" role="img" aria-label="${esc(uiText.text("workflows.list.active-count", { count: flow.active_count }))}"></span>` : "";
      const title = flow.title || uiText.text("workflows.flow.untitled");
      return `<button type="button" class="wf-row directory-list-row${selected ? " is-selected" : ""}" data-wf-open="${esc(flow.workflow_id)}" data-frame-asset-title="${esc(title)}"${selected ? ' aria-current="page"' : ""}>`
        + `<span class="wf-row__title"><span>${esc(title)}</span>${live}</span><span class="wf-row__chain" data-overflow-fade>${chainText(page, flow)}</span><span class="wf-row__meta">${esc(runs)}</span></button>`;
    }).join("") + "</nav>" + (ui.listCursor ? moreHtml("more-flows") : "");
  // A reread with nothing new keeps the very rows on screen, so a press under way when a refresh notice lands still ends on its button.
  const focus = document.activeElement;
  const id = focus instanceof HTMLElement && listEl.contains(focus) ? focus.dataset.wfOpen : undefined;
  const rows = listEl.querySelector<HTMLElement>(".wf-rows");
  if (rows && ui.workflows.length) {
    const next = listEl.ownerDocument.createElement("template");
    next.innerHTML = html;
    const nav = next.content.querySelector<HTMLElement>(".wf-rows")!;
    const existing = new Map([...rows.querySelectorAll<HTMLElement>("[data-wf-open]")].map(row => [row.dataset.wfOpen, row]));
    const incoming = [...nav.querySelectorAll<HTMLElement>("[data-wf-open]")];
    const wanted = new Set(incoming.map(row => row.dataset.wfOpen));
    for (const [key, row] of existing) if (!wanted.has(key)) row.remove();
    for (const [index, row] of incoming.entries()) {
      const prior = existing.get(row.dataset.wfOpen), markup = row.outerHTML;
      if (prior && drawn.get(prior) !== markup) prior.replaceWith(row);
      const keep = prior?.parentNode === rows ? prior : row;
      drawn.set(keep, markup);
      const at = rows.children.item(index);
      if (keep !== at) rows.insertBefore(keep, at);
    }
    const more = nav.nextElementSibling;
    if (!more) rows.nextElementSibling?.remove();
    else if (!rows.nextElementSibling?.isEqualNode(more)) {
      rows.nextElementSibling?.remove();
      rows.after(more);
    }
  } else if (setHtmlIfChanged(listEl, html)) for (const row of listEl.querySelectorAll("[data-wf-open]")) drawn.set(row, row.outerHTML);
  if (id && focus !== document.activeElement) listEl.querySelector<HTMLElement>('[data-wf-open="' + CSS.escape(id) + '"]')?.focus({ preventScroll: true });
}

/** The button that reads the next page of a list. */
export const moreHtml = (action: string) => `<button class="mw-btn mw-btn--ghost" type="button" data-wf-action="${action}">${esc(uiText.text("workflows.page.load-more"))}</button>`;
