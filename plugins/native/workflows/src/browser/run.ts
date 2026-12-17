import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { tint } from "./chain.js";
import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import { arrive, calm, fill, ico, kindName, required, settle, when } from "./dom.js";
import { dataHtml, handoffKey, renderHandoff } from "./handoff.js";
import type { WorkflowsPage } from "./page.js";
import { label, readyState, stnMeta } from "./state.js";
import type { Run, RunSummary, Station } from "./types.js";
import type { WorkflowStep } from "../model.js";

const uiText = globalThis.t;

type StepState = "done" | "stopped" | "current" | "pending";
type LinkState = "done" | "working" | "waiting" | "blocked" | "future";

export function stepState(run: RunSummary, index: number): StepState {
  const step = run.steps[index]!;
  if (step.status === "done" || (run.status === "done" && index <= run.current)) return "done";
  if (index === run.current && run.status !== "done") return run.status === "stopped" ? "stopped" : "current";
  return "pending";
}

export function linkState(page: WorkflowsPage, run: Run, index: number): LinkState {
  const { ui } = page;
  const link = run.chain.links[index]!, handoff = run.steps[index]!.handoff;
  if (handoff) return "done";
  if (ui.busy && ui.busy.kind === "handoff" && ui.busy.index === index) return "working";
  if (index === run.current && run.status === "active") return readyState(page, link).ready ? "waiting" : "blocked";
  return "future";
}

/** How the run reads in a list and in its bar. */
export function runStatus(page: WorkflowsPage, run: RunSummary) {
  if (run.status === "done") return { tone: "done", state: "done", text: uiText.text("workflows.run.done") };
  if (run.status === "stopped") return { tone: "quiet", state: "stopped", text: uiText.text("workflows.run.stopped", { n: run.current + 1 }) };
  return { tone: "progress", state: "doing", text: uiText.text("workflows.run.progress", { n: run.current + 1, total: run.chain.stations.length, plugin: label(page, run.chain.stations[run.current]!) }) };
}

export function pipsHtml(run: RunSummary) {
  return '<span class="wf-pips" aria-hidden="true">' + run.chain.stations.map((station, index) => `<i data-state="${stepState(run, index)}" style="--station-tint:${tint(station.plugin)}"></i>`).join("") + "</span>";
}

function runBarHtml(page: WorkflowsPage, run: Run) {
  const { ui } = page;
  const status = runStatus(page, run);
  return `<button class="plugin-stage-back" type="button" data-wf-action="back-to-flow" aria-label="${esc(uiText.text("workflows.run.back-to-flow"))}" title="${esc(uiText.text("workflows.run.back-to-flow"))}">${ico("chevron-right")}</button>`
    + `<div class="wf-run__title"><h1>${esc(run.title || uiText.text("workflows.flow.untitled"))}</h1><span class="wf-muted">${esc(ui.instanceWorkflowTitle || "")}</span></div>`
    + pipsHtml(run) + `<span class="mw-status mw-status--${status.tone} mw-status--plain wf-run__status" data-mw-state="${status.state}">${esc(status.text)}</span>`
    + (run.status === "active" ? `<button class="mw-btn mw-btn--ghost" type="button" data-wf-action="stop">${ico("pause")}<span>${esc(uiText.text("workflows.run.end"))}</span></button>` : "");
}

const LINK_MARK: Record<LinkState, string> = { done: "done", working: "running", waiting: "answer", blocked: "blocked", future: "idle" };

function vchainHtml(page: WorkflowsPage, run: Run, selected: number) {
  const chain = run.chain;
  return chain.stations.map((station, index) => {
    const step = run.steps[index]!, state = stepState(run, index);
    const mark = `<i data-mw-state="${state === "current" ? "doing" : state === "pending" ? "waiting" : state}"></i>`;
    let linkRow = "";
    if (index < chain.links.length) {
      const link = chain.links[index]!, ls = linkState(page, run, index), kind = kindName(link.kind);
      const text = ls === "done" ? uiText.text("workflows.run.kind-handed", { kind, time: when(step.handoff?.at) })
        : ls === "working" ? (link.kind === "ai" && !step.pending ? uiText.text("workflows.run.ai-working") : uiText.text("workflows.run.handing"))
        : ls === "waiting" ? (link.kind === "manual" ? uiText.text("workflows.run.manual-waiting") : uiText.text("workflows.run.waiting-continue", { kind }))
        : ls === "blocked" ? uiText.text("workflows.run.kind-not-connected", { kind }) : kind;
      linkRow = `<div class="wf-vlink" data-wf-vlink="${index}" data-kind="${link.kind}" data-state="${ls}"><span class="wf-vlink__line" aria-hidden="true"></span><span class="wf-vlink__label" data-mw-state="${LINK_MARK[ls]}">${esc(text)}</span></div>`;
    }
    const on = index === selected;
    const note = station.action ? (step.item ? uiText.text("workflows.run.ran-in", { place: station.action.group || uiText.text("workflows.run.the-plugin") }) : run.steps[index - 1]?.pending?.attempted_at ? uiText.text("workflows.run.unconfirmed") : state === "pending" ? uiText.text("workflows.run.not-reached") : "")
      : step.item ? step.item.title : (state === "pending" ? uiText.text("workflows.run.not-reached") : "");
    return `<button type="button" class="wf-vstep is-${state}${on ? " is-selected" : ""}" data-wf-step="${index}" tabindex="${on ? "0" : "-1"}" style="--station-tint:${tint(station.plugin)}"${on ? ' aria-current="step"' : ""}>`
      + `<span class="wf-vstep__mark">${mark}</span><span class="wf-station__icon">${ico(stnMeta(page, station.plugin).icon)}</span>`
      + `<span class="wf-vstep__copy"><strong>${esc(label(page, station))}</strong><small>${esc(note)}</small></span></button>${linkRow}`;
  }).join("");
}

export function drawRun(page: WorkflowsPage) {
  const { ui, view } = page;
  const run = ui.instance; if (!run) return;
  let article = view.querySelector<HTMLElement>(".wf-run");
  if (!article || article.dataset.id !== run.instance_id) {
    view.innerHTML = `<article class="wf-run" data-id="${esc(run.instance_id)}"><header class="plugin-stage-detail-bar wf-run__bar" data-wf-run-bar></header>`
      + `<div class="wf-run__body"><nav class="wf-vchain" data-wf-vchain aria-label="${esc(uiText.text("workflows.run.steps-heading"))}"></nav>`
      + '<section class="wf-stage"><header class="wf-stage__head" data-wf-stage-head></header><div class="wf-handoff" data-wf-handoff></div>'
      + '<div class="wf-stage__frame" data-wf-frame-slot></div></section></div></article>';
    article = required<HTMLElement>(view, ".wf-run");
    arrive(article);
    page.lastRun = { id: run.instance_id, steps: null, links: null };
  }
  patchInstance(page, article);
}

function patchInstance(page: WorkflowsPage, article: HTMLElement) {
  const { ui } = page;
  const run = ui.instance!;
  const index = Math.max(0, Math.min(ui.step, run.chain.stations.length - 1));
  const step = run.steps[index]!;
  fill(required(article, "[data-wf-run-bar]"), runBarHtml(page, run));

  const vchain = required(article, "[data-wf-vchain]");
  const stepFocus = vchain.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.wfStep : null;
  fill(vchain, vchainHtml(page, run, index));
  const steps: string[] = run.steps.map((_, at) => stepState(run, at));
  const links: string[] = run.chain.links.map((_, at) => linkState(page, run, at));
  const last = page.lastRun;
  if (last.steps && last.links && !calm()) {
    steps.forEach((value, at) => { if (last.steps![at] !== value) vchain.querySelector(`[data-wf-step="${at}"]`)?.classList.add("is-changed"); });
    links.forEach((value, at) => { if (last.links![at] !== value) vchain.querySelector(`[data-wf-vlink="${at}"]`)?.classList.add("is-changed"); });
  }
  last.steps = steps; last.links = links;
  if (stepFocus !== null && stepFocus !== undefined) vchain.querySelector<HTMLElement>(`[data-wf-step="${stepFocus}"]`)?.focus({ preventScroll: true });
  fill(required(article, "[data-wf-stage-head]"), `<span class="wf-stage__step">${esc(uiText.text("workflows.run.step-n", { n: index + 1 }))}</span><span class="wf-station__icon" style="--station-tint:${tint(step.plugin)}">${ico(stnMeta(page, step.plugin).icon)}</span><strong>${esc(label(page, run.chain.stations[index]!))}</strong>`
    + (step.item && step.plugin !== "action" ? `<span class="wf-muted">${esc(step.item.title)}</span>` : ""));
  const handoffBox = required(article, "[data-wf-handoff]");
  const actionFocus = handoffBox.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.wfAction : null;
  const key = handoffKey(page, run, index);
  fill(handoffBox, renderHandoff(page, run, index));
  if (handoffBox.dataset.key !== key) { handoffBox.dataset.key = key; settle(handoffBox.firstElementChild); }
  if (actionFocus) handoffBox.querySelector<HTMLElement>(`[data-wf-action="${actionFocus}"]`)?.focus({ preventScroll: true });

  syncFrame(page, required(article, "[data-wf-frame-slot]"), run, index);
}

/** Open what the action made, and take it back with the owner's own undo when the action declared one. */
function resultActionsHtml(step: WorkflowStep, index: number, laterRan: boolean): string {
  const link = step.result_presentation?.link;
  const open = link ? `<a class="mw-btn mw-btn--secondary" data-wf-result-link translate="no" href="${esc(link.href)}">${esc(link.label)}</a>` : "";
  const undo = step.undone_at
    ? `<span class="wf-result-undone" data-wf-undone>${ico("check")}<span>${esc(uiText.text("workflows.result.undone"))}</span></span>`
      + (laterRan ? `<span class="wf-muted" data-wf-undone-later>${esc(uiText.text("workflows.result.undone-later-steps"))}</span>` : "")
    : step.undo_sent_at && step.undo ? `<span class="wf-muted" data-wf-undo-unconfirmed>${esc(step.undo_error ? uiText.text("workflows.result.undo-failed", { error: globalThis.say.text(step.undo_error) }) : uiText.text("workflows.result.undo-unconfirmed"))}</span>`
      + `<button class="mw-btn mw-btn--secondary" type="button" data-wf-action="undo-step" data-retry="1" data-index="${index}">${ico("undo")}<span>${esc(uiText.text("workflows.result.undo-again"))}</span></button>`
    : step.undo ? `<button class="mw-btn mw-btn--secondary" type="button" data-wf-action="undo-step" data-index="${index}">${ico("undo")}<span>${esc(uiText.text("common.control.undo"))}</span></button>` : "";
  return open || undo ? `<div class="wf-result-actions">${open}${undo}</div>` : "";
}

/** The part of the stage that shows the step: what an action returned, or the plugin's own page for the item. */
function syncFrame(page: WorkflowsPage, slot: HTMLElement, run: Run, index: number) {
  const step = run.steps[index]!;
  const station: Station | undefined = run.chain.stations[index];
  if (station?.action) {
    // Undoing this step leaves the later ones as they are; the note says so only when one of them has already run.
    const laterRan = step.undone_at ? run.steps.slice(index + 1).some(later => later.arrived_at) : false;
    const key = "action:" + (step.item ? step.item.item_id : "pending") + ":" + (step.result === undefined ? "" : "done")
      + ":" + (step.undone_at ? (laterRan ? "undone-later" : "undone") : step.undo_sent_at ? `undo-sent:${step.undo_error ? JSON.stringify(step.undo_error) : ""}` : step.undo ? "undo" : "");
    if (slot.dataset.src === key) return;
    slot.dataset.src = key; slot.className = "wf-stage__frame is-empty";
    const result = step.result_presentation;
    slot.innerHTML = step.item
      ? `<div class="wf-stage__result"><div class="wf-result-summary" data-wf-result-summary><h3${result?.summary ? ' translate="no"' : ''}>${esc(result?.summary || uiText.text("workflows.result.returned"))}</h3>`
        + (result?.title ? `<p class="wf-result-title" translate="no">${esc(result.title)}</p>` : "")
        + (result?.text ? `<p class="wf-result-text" translate="no">${esc(result.text)}</p>` : "")
        + (result?.truncated ? `<p class="wf-result-note" data-wf-result-truncated>${esc(uiText.text("common.model.answer-truncated"))}</p>` : "")
        + resultActionsHtml(step, index, laterRan) + "</div>"
        + `<details class="wf-result-details" data-wf-result-technical><summary>${esc(uiText.text("workflows.result.technical"))}</summary>`
        + `<pre class="wf-rule"></pre>` + "</details>"
        + `<details class="wf-result-details"><summary>${esc(uiText.text("workflows.result.input"))}</summary>${dataHtml(step.payload || { title: "", body: "" }, run.steps[index - 1]?.handoff)}</details></div>`
      : `<div class="mw-empty wf-stage__empty"><span class="mw-empty__mark">${ico("zap")}</span><strong>${esc(uiText.text("workflows.run.not-at-step"))}</strong><p>${esc(uiText.text("workflows.run.will-run", { action: station.action.title }))}</p></div>`;
    // The full returned value can be large: it is written out only when the person opens the technical details.
    const technical = slot.querySelector<HTMLDetailsElement>("[data-wf-result-technical]");
    technical?.addEventListener("toggle", () => {
      const pre = technical.querySelector("pre");
      if (technical.open && pre && !pre.textContent) pre.textContent = JSON.stringify(step.result ?? null, null, 2);
    });
    settle(slot.firstElementChild);
    return;
  }
  if (!step.item) {
    if (slot.dataset.src === "") return;
    slot.dataset.src = "";
    slot.className = "wf-stage__frame is-empty";
    slot.innerHTML = `<div class="mw-empty wf-stage__empty"><span class="mw-empty__mark">${ico(stnMeta(page, step.plugin).icon)}</span><strong>${esc(uiText.text("workflows.run.not-at-step"))}</strong><p>${esc(uiText.text("workflows.run.will-show", { plugin: label(page, step.plugin) }))}</p></div>`;
    settle(slot.firstElementChild);
    return;
  }
  // Station id, action provider and UI surface are distinct. Never open a replacement provider's item.
  const item = step.item, binding = station?.content;
  const info = binding && page.ui.stations.find(row => (row.plugin === item.plugin || row.plugin_uuid === item.plugin || row.provider?.plugin_id === item.plugin) && row.provider?.provider_id === binding.provider_id);
  const provider = info?.supported && station?.availability?.available !== false ? info.provider : undefined;
  const surface = provider?.kind === "system" ? info?.plugin : provider?.kind === "plugin" ? provider.plugin_id : undefined;
  if (!surface) {
    delete slot.dataset.src;
    slot.className = "wf-stage__frame is-empty";
    slot.textContent = uiText.text("workflows.content-client.station-unavailable");
    return;
  }
  const src = surface + ":" + item.item_id;
  if (slot.dataset.src === src) return;
  slot.dataset.src = src;
  slot.classList.remove("is-empty");
  const region = document.createElement("div");
  region.style.cssText = "width:100%;height:100%";
  slot.replaceChildren(region);
  slot.classList.add("is-loading", "is-cold");
  const embedded = page.host.view.embed(region, { surface, itemId: item.item_id, title: item.title || label(page, step.plugin) });
  embedded.ready.then(() => {
    if (slot.dataset.src === src) slot.classList.remove("is-loading", "is-cold");
  }).catch((error) => {
    if (!region.isConnected || isAbort(error)) return;
    slot.classList.remove("is-loading", "is-cold");
    molisWorkRequest.show(region, error, uiText.text("workflows.content-client.station-unavailable"));
  });
}
