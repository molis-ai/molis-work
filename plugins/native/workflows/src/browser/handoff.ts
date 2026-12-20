import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import { usesBriefPreset } from "../template-fields.js";
import type { WorkflowHandoff, WorkflowVerdict } from "../model.js";
import { MOD, ico, kindName, when } from "./dom.js";
import { adoptList, adoptRuns, openRun, readList, readRuns, remember } from "./nav.js";
import { settle } from "./refresh.js";
import type { WorkflowsPage } from "./page.js";
import { drawRun } from "./run.js";
import { label, readyState } from "./state.js";
import { toast } from "./toast.js";
import type { InstanceAnswer, PreviewAnswer, Run, WorkflowPayload } from "./types.js";

const uiText = globalThis.t;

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
export function handoffKey(page: WorkflowsPage, run: Run, index: number) {
  const { ui } = page;
  const step = run.steps[index]!;
  if (step.handoff) return index + ":record";
  if (ui.handoff?.index === index) return index + ":manual";
  if (index >= run.chain.links.length || run.status !== "active" || index !== run.current) return index + ":" + run.status;
  return index + ":bar:" + readyState(page, run.chain.links[index]!).ready;
}

/** The box under a step's heading: the record of its handoff, or what can be done about it now, and any model answer kept beside it. */
export function renderHandoff(page: WorkflowsPage, run: Run, index: number) {
  const step = run.steps[index]!;
  // Continuing opens the receiving station. An action shows its input separately in its own details.
  const incoming = run.chain.stations[index]?.action ? "" : handoffNote(run.steps[index - 1]?.handoff);
  const submitted = step.pending ? `<div class="wf-record__body">${dataHtml(step.pending.output, step.pending)}</div>` : "";
  return submitted + handoffBox(page, run, index) + keptHtml(step) + incoming;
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

/**
 * Hands the content over: a manual link first shows what will be handed, the others go on at once. `station` retries the station a
 * judgment stopped at (the run goes on again only through that action).
 */
export async function resumeRun(page: WorkflowsPage, index: number, manual?: { title: string; body: string }, options: { retry?: boolean; station?: boolean } = {}) {
  const { ui, view } = page;
  if (ui.busy) return;
  const run = ui.instance!, link = run.chain.links[index]!, revision = page.navId;
  const current = () => page.navId === revision && ui.instance?.instance_id === run.instance_id;
  const pending = run.steps[index]!.pending;
  const previewing = !pending && link.kind === "manual" && !manual;
  const busy = ui.busy = { index, kind: previewing ? "preview" as const : "handoff" as const }; drawRun(page);
  let finished = false;
  try {
    if (previewing) {
      const preview = await page.api<PreviewAnswer>("/instances/" + run.instance_id + "/preview", { from: index });
      if (!current()) return;
      ui.handoff = { index, mode: "manual", input: preview.input, draft: { title: preview.input.title, body: preview.input.body } };
    } else {
      const answer = options.station ? await page.api<InstanceAnswer>("/instances/" + run.instance_id + "/retry", { updated_at: run.updated_at })
        : await page.api<InstanceAnswer>("/instances/" + run.instance_id + "/continue", { from: index, updated_at: run.updated_at,
          ...(!pending ? manual : {}), ...(options.retry ? { retry_action: true } : {}) });
      if (!current()) return;
      ui.instance = answer.instance; ui.handoff = null; ui.step = answer.instance.current;
      // Only when this call's own handoff took the run to its end: an answer kept aside because another call handed on first is not.
      finished = run.status !== "done" && answer.instance.status === "done"
        && (answer.instance.steps[index]?.kept_handoffs?.length ?? 0) === (run.steps[index]?.kept_handoffs?.length ?? 0);
      if (answer.instance.steps[index]?.handoff) {
        const target = run.chain.stations[index + 1]!;
        toast(page, target.action ? uiText.text("workflows.toast.action-ran", { action: target.action.title }) : uiText.text("workflows.toast.handed-to", { next: label(page, target) }));
      }
      refreshFlow(page);
    }
  } catch (error) {
    if (!current() || isAbort(error)) return;
    const check = async () => {
      const draft = ui.handoff;
      await openRun(page, run.instance_id, undefined, revision);
      if (current() && ui.instance?.status === "active" && ui.instance.current === index && !ui.instance.steps[index]?.pending && draft) {
        ui.handoff = draft;
        drawRun(page);
      }
    };
    page.failure(error, uiText.text("workflows.error.request"), {
      // The run moved on since (a check read it again): show it as it is now rather than hand it over a second time.
      retry: manual ? undefined : () => {
        if (!current() || ui.busy) return;
        if (ui.instance?.updated_at === run.updated_at) void resumeRun(page, index, manual, options);
        else void check().catch(page.failure);
      },
      check_result: () => {
        if (current() && !ui.busy) void check().catch(page.failure);
      },
    });
    if (!previewing) await check().catch(() => undefined);
  } finally {
    const ownedBusy = ui.busy === busy;
    if (ownedBusy) ui.busy = null;
    if (current()) {
      remember(page); drawRun(page);
      // The person's own handoff took the run to its end: the moment is marked once, on the run's status.
      const status = finished ? view.querySelector(".wf-run__status") : null;
      if (status) window.molisCraft?.celebrate(status);
      if (previewing) view.querySelector<HTMLElement>("[data-wf-manual] input[name=title]")?.focus();
    } else if (ownedBusy && page.root.dataset.wfMode === "instance") drawRun(page);
    void settle(page);
  }
}

/** The workflow's runs and the list's counts, read again after a run moved. */
export function refreshFlow(page: WorkflowsPage) {
  const { ui } = page;
  if (!ui.workflow) return;
  const id = ui.workflow.workflow_id, revision = page.navId;
  readRuns(page, id).then((answer) => { if (page.navId === revision && ui.workflow?.workflow_id === id) adoptRuns(ui, answer); }).catch(() => undefined);
  readList(page).then((answer) => { if (page.navId === revision) adoptList(page, answer); }).catch(() => undefined);
}

export function selectStep(page: WorkflowsPage, index: number) {
  const { ui } = page;
  if (!ui.instance || index === ui.step) return;
  page.navId++; ui.busy = null; ui.step = index; ui.handoff = null;
  remember(page); drawRun(page);
  void settle(page);
}

export function cancelHand(page: WorkflowsPage) {
  if (page.ui.busy) return;
  page.ui.handoff = null; drawRun(page);
  page.view.querySelector<HTMLElement>("[data-wf-action=continue]")?.focus({ preventScroll: true });
  void settle(page);
}
