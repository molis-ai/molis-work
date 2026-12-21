import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import { usesBriefPreset } from "../template-fields.js";
import type { WorkflowHandoff, WorkflowStep, WorkflowVerdict } from "../model.js";
import { MOD, arrive, calm, fill, ico, kindName, label, readyState, required, settleMotion, stnMeta, when, type Run, type RunSummary, type Station, type WorkflowPayload, type WorkflowsPage } from "./page.js";

const uiText = globalThis.t;

type StepState = "done" | "stopped" | "current" | "pending";
type LinkState = "done" | "working" | "waiting" | "blocked" | "future";

function handoffNote(handoff?: WorkflowHandoff | null) {
  const note = handoff?.truncated ? uiText.text("common.model.answer-truncated")
    : handoff?.json_invalid ? uiText.text("workflows.handoff.ai-original") : "";
  return note ? `<p class="wf-result-note">${esc(note)}</p>` : "";
}

export function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

export function dataHtml(data: WorkflowPayload, handoff?: WorkflowHandoff | null) {
  const href = safeHttpUrl(data.url);
  return `<div class="wf-payload"><strong>${esc(data.title)}</strong><pre>${esc(data.body)}</pre>` + handoffNote(handoff)
    + (data.url ? (href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(data.url)}</a>` : `<span translate="no">${esc(data.url)}</span>`) : "") + "</div>";
}

function verdictHtml(verdict: WorkflowVerdict) {
  const result = verdict.status === "needs_review" ? uiText.text("workflows.verdict.needs-review")
    : verdict.choice ? uiText.text("workflows.verdict.result", { choice: verdict.choice }) : uiText.text("workflows.verdict.no-result");
  const confidence = verdict.status === "ok" && verdict.confidence != null
    ? ` · <span>${esc(uiText.text("workflows.verdict.confidence", { value: Math.round(verdict.confidence * 100) }))}</span>` : "";
  return `<span>${esc(result)}</span>${confidence}`;
}

/** What the handoff box shows, as a key: the box is only redrawn with motion when this changes. */
function handoffKey(page: WorkflowsPage, run: Run, index: number) {
  const { ui } = page;
  const step = run.steps[index]!;
  if (step.handoff) return index + ":record";
  if (ui.handoff?.index === index) return index + ":manual";
  if (index >= run.chain.links.length || run.status !== "active" || index !== run.current) return index + ":" + run.status;
  return index + ":bar:" + readyState(page, run.chain.links[index]!).ready;
}

/** What the model organised for this step after another call had already handed it on: kept for the person to read, not handed on (decision 70). */
function keptHtml(step: Run["steps"][number]) {
  const kept = step.kept_handoffs ?? [];
  if (!kept.length) return "";
  return `<details class="wf-record mw-disclosure" data-wf-kept><summary><span>${esc(uiText.text("workflows.handoff.kept"))}</span></summary><div class="wf-record__body">`
    + kept.map(handoff => `<p class="wf-record__label">${esc(when(handoff.at))}</p>${dataHtml(handoff.output, handoff)}`).join("") + "</div></details>";
}

function ruleHtml({ rule, actor }: WorkflowHandoff) {
  if (!rule) return "";
  const row = (heading: string, value: string) =>
    `<p class="wf-record__label" data-testid="handoff-rule-label">${esc(heading)}</p><pre class="wf-rule" data-testid="handoff-rule">${esc(value)}</pre>`;
  if (typeof rule === "string") {
    const heading = actor === "ai" ? uiText.text("workflows.handoff.instruction")
      : actor === "judgment" ? uiText.text("workflows.kind.judgment") : uiText.text("workflows.handoff.rule");
    return row(heading, rule);
  }
  if ("body_template" in rule) {
    return row(uiText.text("workflows.handoff.rule"), uiText.text("workflows.handoff.template", { title: rule.title_template || "{title}", body: rule.body_template }));
  }
  // The record identifies the selection. The editable prompt may have changed what that preset did.
  return usesBriefPreset(rule) ? row(uiText.text("workflows.handoff.preset"), uiText.text("workflows.example.one-page-brief")) : "";
}

function handoffBox(page: WorkflowsPage, run: Run, index: number) {
  const { ui } = page;
  const step = run.steps[index]!, chain = run.chain;
  if (step.handoff) {
    const handoff = step.handoff, next = label(page, chain.stations[index + 1]!);
    const who = handoff.actor === "ai" ? uiText.text("workflows.handoff.ai-done", { next }) : handoff.actor === "function" ? uiText.text("workflows.handoff.rule-done", { next })
      : handoff.actor === "judgment" ? uiText.text("workflows.handoff.judged", { choice: handoff.verdict?.choice || "", next }) : uiText.text("workflows.handoff.manual-done", { next });
    return `<details class="wf-record mw-disclosure"${handoff.actor === "ai" ? " open" : ""}><summary><span class="wf-handoff__kind" data-kind="${handoff.kind}">${esc(kindName(handoff.kind))}</span><span>${esc(who)}</span><span class="wf-muted">${esc(when(handoff.at))}</span></summary>`
      + `<div class="wf-record__body"><p class="wf-record__label">${handoff.actor === "ai" ? esc(uiText.text("workflows.handoff.ai-output")) : esc(uiText.text("workflows.handoff.handed-content"))}</p>${dataHtml(handoff.output, handoff)}`
      + ruleHtml(handoff)
      + (handoff.verdict ? `<p class="wf-record__label">${esc(uiText.text("workflows.handoff.judgment"))}</p><p class="wf-verdict">${verdictHtml(handoff.verdict)}</p>` : "")
      + `<button class="mw-btn mw-btn--ghost" type="button" data-wf-step="${index + 1}"><span>${esc(uiText.text("workflows.handoff.see-run", { next }))}</span>${ico("arrow")}</button></div></details>`;
  }
  if (index >= chain.links.length) {
    return run.status === "done" ? `<p class="wf-handoff__note is-done"><span data-mw-state="done" aria-hidden="true"></span><span>${esc(uiText.text("workflows.handoff.last-station"))}</span></p>` : "";
  }
  if (run.status !== "active" || index !== run.current) {
    if (run.status === "stopped" && index === run.current) {
      if (run.stopped?.from === index) {
        const { verdict, reason } = run.stopped;
        const explanation = verdict ? esc(verdict.status === "needs_review"
          ? uiText.text("workflows.handoff.judgment-hold-review")
          : verdict.choice === null ? uiText.text("workflows.handoff.judgment-hold-no-choice")
            : uiText.text("workflows.handoff.judgment-hold-choice", { choice: verdict.choice })) : "";
        const stoppedWords = esc(uiText.text(reason === "unconfirmed" ? "workflows.handoff.stopped-unconfirmed" : "workflows.handoff.stopped-returned"));
        const note = `<p class="wf-handoff__note is-held">${ico("pause")}<span>${verdict ? `<span>${explanation}</span> · ${verdictHtml(verdict)}` : `<span>${stoppedWords}</span>`}</span></p>`;
        // A judgment's own hold: the person may run that station's judgment again (`workflows.instances.retry`).
        if (chain.links[index]?.kind !== "judgment" || step.pending) return note;
        const busy = ui.busy && ui.busy.index === index;
        return note + `<p class="wf-handoff__bar"><span class="wf-muted">${esc(uiText.text("workflows.handoff.retry-station-hint"))}</span>`
          + `<button class="mw-btn mw-btn--secondary" type="button" data-wf-action="retry-station" data-index="${index}"${busy ? ' aria-disabled="true" aria-busy="true"' : ""}>`
          + `${busy ? '<span class="mw-spinner" aria-hidden="true"></span>' : ico("refresh")}<span>${esc(busy ? uiText.text("workflows.handoff.judging") : uiText.text("workflows.handoff.retry-station"))}</span></button></p>`;
      }
      return `<p class="wf-handoff__note">${ico("pause")}<span>${esc(uiText.text("workflows.handoff.ended-here"))}</span></p>`;
    }
    return "";
  }
  const link = chain.links[index]!, ready = readyState(page, link), next = label(page, chain.stations[index + 1]!);
  const busy = ui.busy && ui.busy.index === index ? ui.busy : null;
  const target = chain.stations[index + 1]!;
  if (target.action && step.pending?.attempted_at && !busy) {
    // The action was called and never confirmed: nothing repeats it until the person has checked.
    return '<div class="wf-handoff__bar wf-uncertain" role="status"><span data-mw-state="verify" aria-hidden="true"></span><span>'
      + esc(step.pending.attempt_error ? uiText.text("workflows.action.last-failed", { action: target.action.title }) : uiText.text("workflows.action.last-unconfirmed", { action: target.action.title }))
      + " · " + esc(uiText.text("workflows.action.check-first", { place: target.action.group || uiText.text("workflows.run.the-plugin") })) + "</span>"
      + `<button class="mw-btn mw-btn--secondary" type="button" data-wf-action="stop">${esc(uiText.text("workflows.run.end"))}</button>`
      + `<button class="mw-btn mw-btn--primary" type="button" data-wf-action="retry-action" data-index="${index}">${ico("refresh")}<span>${esc(uiText.text("workflows.action.run-again"))}</span></button></div>`;
  }
  if (!step.pending && ui.handoff?.index === index && ui.handoff.mode === "manual") {
    const draft = ui.handoff.draft;
    return `<form class="wf-manual" data-wf-manual><header><strong>${esc(uiText.text("workflows.manual.hand-to", { next }))}</strong><span class="wf-muted">${esc(uiText.text("workflows.manual.hint"))}</span></header>`
      + `<label class="mw-field"><span class="mw-field__label">${esc(uiText.text("workflows.field.title"))}</span><input class="mw-input" name="title" value="${esc(draft.title)}"${busy ? " disabled" : ""}></label>`
      + `<label class="mw-field"><span class="mw-field__label">${esc(uiText.text("workflows.field.body"))}</span><textarea class="mw-textarea" name="body" data-fit rows="5"${busy ? " disabled" : ""}>${esc(draft.body)}</textarea></label>`
      + `<footer><span class="wf-kbd-hint"><kbd class="mw-kbd">${esc(MOD)} ↵</kbd>${esc(uiText.text("workflows.manual.hand-over"))}<kbd class="mw-kbd">Esc</kbd>${esc(uiText.text("workflows.manual.not-now"))}</span>`
      + `<button class="mw-btn mw-btn--secondary" type="button" data-wf-action="handoff-cancel"${busy ? " disabled" : ""}>${esc(uiText.text("workflows.manual.not-now"))}</button>`
      + `<button class="mw-btn mw-btn--primary" type="submit" data-wf-action="handoff-submit"${busy ? ' data-loading aria-disabled="true"' : ""}>${busy ? '<span class="mw-spinner" aria-hidden="true"></span>' : ""}<span>${esc(uiText.text("workflows.manual.submit-to", { next }))}</span></button></footer></form>`;
  }
  if (!ready.ready) {
    return `<p class="wf-handoff__bar is-blocked">${ico("alert")}<span>${esc(uiText.text("workflows.handoff.next-blocked", { kind: kindName(link.kind), next }))} <span${ready.raw ? ' translate="no"' : ''}>${esc(ready.reason)}</span></span><button class="mw-btn mw-btn--ghost" type="button" data-wf-action="edit-link" data-link="${index}">${esc(uiText.text("workflows.handoff.configure"))}</button></p>`;
  }
  const act = step.pending ? uiText.text("workflows.manual.submit-to", { next }) : link.kind === "manual" ? uiText.text("workflows.handoff.review-and-hand", { next }) : link.kind === "ai" ? uiText.text("workflows.handoff.ai-and-hand", { next })
    : link.kind === "judgment" ? uiText.text("workflows.handoff.judge-and-hand", { next }) : uiText.text("workflows.handoff.rule-and-hand", { next });
  const working = busy ? (busy.kind === "preview" ? uiText.text("workflows.handoff.loading") : target.action && (step.pending || link.kind !== "ai" && link.kind !== "judgment") ? uiText.text("workflows.handoff.running") : step.pending ? uiText.text("workflows.run.handing") : link.kind === "ai" ? uiText.text("workflows.run.ai-working") : link.kind === "judgment" ? uiText.text("workflows.handoff.judging") : uiText.text("workflows.run.handing")) : act;
  return `<p class="wf-handoff__bar${busy ? " is-working" : ""}"><span class="wf-handoff__kind" data-kind="${link.kind}">${esc(kindName(link.kind))}</span>`
    + (step.pending ? "" : `<span>${esc(uiText.text("workflows.handoff.next", { kind: link.kind === "manual" ? uiText.text("workflows.handoff.after-person") : link.kind === "ai" ? uiText.text("workflows.handoff.after-ai") : link.kind === "judgment" ? uiText.text("workflows.handoff.after-judgment") : uiText.text("workflows.handoff.by-rule"), next }))}</span>`)
    + `<button class="mw-btn mw-btn--primary" type="button" data-wf-action="continue" data-index="${index}"${busy ? ' aria-disabled="true" aria-busy="true"' : ""}>${busy ? '<span class="mw-spinner" aria-hidden="true"></span>' : ico("arrow")}<span>${esc(working)}</span></button></p>`;
}

/** The box under a step's heading: the record of its handoff, or what can be done about it now, and any model answer kept beside it. */
function renderHandoff(page: WorkflowsPage, run: Run, index: number) {
  const step = run.steps[index]!;
  // Continuing opens the receiving station. An action shows its input separately in its own details.
  const incoming = run.chain.stations[index]?.action ? "" : handoffNote(run.steps[index - 1]?.handoff);
  const submitted = step.pending ? `<div class="wf-record__body">${dataHtml(step.pending.output, step.pending)}</div>` : "";
  return submitted + handoffBox(page, run, index) + keptHtml(step) + incoming;
}

function stepState(run: RunSummary, index: number): StepState {
  const step = run.steps[index]!;
  if (step.status === "done" || (run.status === "done" && index <= run.current)) return "done";
  if (index === run.current && run.status !== "done") return run.status === "stopped" ? "stopped" : "current";
  return "pending";
}

function linkState(page: WorkflowsPage, run: Run, index: number): LinkState {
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
  return { tone: "progress", state: "running", text: uiText.text("workflows.run.progress", { n: run.current + 1, total: run.chain.stations.length, plugin: label(page, run.chain.stations[run.current]!) }) };
}

function runBarHtml(page: WorkflowsPage, run: Run) {
  const { ui } = page;
  const status = runStatus(page, run);
  return `<button class="plugin-stage-back" type="button" data-wf-action="back-to-flow" aria-label="${esc(uiText.text("workflows.run.back-to-flow"))}" title="${esc(uiText.text("workflows.run.back-to-flow"))}">${ico("chevron-right")}</button>`
    + `<div class="wf-run__title"><h1>${esc(run.title || uiText.text("workflows.flow.untitled"))}</h1><span class="wf-muted">${esc(ui.instanceWorkflowTitle || "")}</span></div>`
    + `<span class="mw-status mw-status--${status.tone} mw-status--plain wf-run__status" data-mw-state="${status.state}">${esc(status.text)}</span>`
    + (run.status === "active" ? `<button class="mw-btn mw-btn--ghost" type="button" data-wf-action="stop">${ico("pause")}<span>${esc(uiText.text("workflows.run.end"))}</span></button>` : "");
}

const LINK_MARK: Record<LinkState, string> = { done: "done", working: "running", waiting: "answer", blocked: "blocked", future: "idle" };

function vchainHtml(page: WorkflowsPage, run: Run, selected: number) {
  const chain = run.chain;
  return chain.stations.map((station, index) => {
    const step = run.steps[index]!, state = stepState(run, index);
    const mark = `<i data-mw-state="${state === "current" ? "running" : state === "pending" ? "waiting" : state}"></i>`;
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
    return `<button type="button" class="wf-vstep is-${state}${on ? " is-selected" : ""}" data-wf-step="${index}" tabindex="${on ? "0" : "-1"}"${on ? ' aria-current="step"' : ""}>`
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
  fill(required(article, "[data-wf-stage-head]"), `<span class="wf-stage__step">${esc(uiText.text("workflows.run.step-n", { n: index + 1 }))}</span><span class="wf-station__icon">${ico(stnMeta(page, step.plugin).icon)}</span><strong>${esc(label(page, run.chain.stations[index]!))}</strong>`
    + (step.item && step.plugin !== "action" ? `<span class="wf-muted">${esc(step.item.title)}</span>` : ""));
  const handoffBoxEl = required(article, "[data-wf-handoff]");
  const actionFocus = handoffBoxEl.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.wfAction : null;
  const key = handoffKey(page, run, index);
  fill(handoffBoxEl, renderHandoff(page, run, index));
  if (handoffBoxEl.dataset.key !== key) { handoffBoxEl.dataset.key = key; settleMotion(handoffBoxEl.firstElementChild); }
  if (actionFocus) handoffBoxEl.querySelector<HTMLElement>(`[data-wf-action="${actionFocus}"]`)?.focus({ preventScroll: true });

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
    const resultSummary = result?.summary_text ? globalThis.say.text(result.summary_text) : result?.summary;
    slot.innerHTML = step.item
      ? `<div class="wf-stage__result"><div class="wf-result-summary" data-wf-result-summary><h3${resultSummary && !result?.summary_text ? ' translate="no"' : ''}>${esc(resultSummary || uiText.text("workflows.result.returned"))}</h3>`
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
    settleMotion(slot.firstElementChild);
    return;
  }
  if (!step.item) {
    if (slot.dataset.src === "") return;
    slot.dataset.src = "";
    slot.className = "wf-stage__frame is-empty";
    slot.innerHTML = `<div class="mw-empty wf-stage__empty"><span class="mw-empty__mark">${ico(stnMeta(page, step.plugin).icon)}</span><strong>${esc(uiText.text("workflows.run.not-at-step"))}</strong><p>${esc(uiText.text("workflows.run.will-show", { plugin: label(page, step.plugin) }))}</p></div>`;
    settleMotion(slot.firstElementChild);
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
