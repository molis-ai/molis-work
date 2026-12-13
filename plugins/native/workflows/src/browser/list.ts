import type { WorkflowChain } from "../model.js";
import { setHtmlIfChanged } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ico, kindName } from "./dom.js";
import type { WorkflowsPage } from "./page.js";
import { label } from "./state.js";
import { tint } from "./chain.js";

const uiText = globalThis.t;

/** A workflow's stations in order, joined by what hands each over. */
export function chainText(page: WorkflowsPage, chain: WorkflowChain) {
  if (!chain.stations.length) return `<span class="wf-muted">${esc(uiText.text("workflows.chain.no-stations"))}</span>`;
  return chain.stations.map((station, index) => {
    const link = chain.links[index - 1];
    return (index ? `<i class="wf-mini-link" data-kind="${link!.kind}">${esc(kindName(link!.kind))}</i>` : "")
      + `<b style="--station-tint:${tint(station.plugin)}">${esc(label(page, station))}</b>`;
  }).join("");
}

export function drawList(page: WorkflowsPage) {
  const { ui, listEl } = page;
  if (!ui.loaded) return;
  const html = !ui.workflows.length
    ? `<div class="mw-empty wf-empty"><span class="mw-empty__mark">${ico("workflow")}</span><strong>${esc(uiText.text("workflows.list.empty-title"))}</strong>`
      + `<p>${esc(uiText.text("workflows.list.empty-hint"))}</p>`
      + `<p class="wf-example"><b>Feed</b><i>${esc(kindName("function"))}</i><b>Inbox</b><i>${esc(kindName("ai"))}</i><b>Pages</b></p>`
      + `<button class="mw-btn mw-btn--secondary" type="button" data-wf-action="example">${ico("sparkles")}<span>${esc(uiText.text("workflows.list.example"))}</span></button></div>`
    : `<nav class="mw-dir__list wf-rows" aria-label="${esc(uiText.text("workflows.page.title"))}">` + ui.workflows.map((flow) => {
      const selected = ui.workflow?.workflow_id === flow.workflow_id;
      const runs = flow.instance_count ? uiText.text("workflows.list.run-count", { count: flow.instance_count }) + (flow.active_count ? " · " + uiText.text("workflows.list.active-count", { count: flow.active_count }) : "") : uiText.text("workflows.list.not-run");
      const live = flow.active_count ? `<i class="wf-row__live" title="${esc(uiText.text("workflows.list.active-count", { count: flow.active_count }))}"></i>` : "";
      return `<button type="button" class="wf-row directory-list-row${selected ? " is-selected" : ""}" data-wf-open="${esc(flow.workflow_id)}"${selected ? ' aria-current="page"' : ""}>`
        + `<span class="wf-row__title"><span>${esc(flow.title || uiText.text("workflows.flow.untitled"))}</span>${live}</span><span class="wf-row__chain" data-overflow-fade>${chainText(page, flow)}</span><span class="wf-row__meta">${esc(runs)}</span></button>`;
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
      const prior = existing.get(row.dataset.wfOpen);
      if (prior && !prior.isEqualNode(row)) prior.replaceWith(row);
      const keep = prior?.parentNode === rows ? prior : row;
      const at = rows.children.item(index);
      if (keep !== at) rows.insertBefore(keep, at);
    }
    const more = nav.nextElementSibling;
    if (!more) rows.nextElementSibling?.remove();
    else if (!rows.nextElementSibling?.isEqualNode(more)) {
      rows.nextElementSibling?.remove();
      rows.after(more);
    }
  } else setHtmlIfChanged(listEl, html);
  if (id && focus !== document.activeElement) listEl.querySelector<HTMLElement>('[data-wf-open="' + CSS.escape(id) + '"]')?.focus({ preventScroll: true });
}

/** The button that reads the next page of a list. */
export const moreHtml = (action: string) => `<button class="mw-btn mw-btn--ghost" type="button" data-wf-action="${action}">${esc(uiText.text("workflows.page.load-more"))}</button>`;
