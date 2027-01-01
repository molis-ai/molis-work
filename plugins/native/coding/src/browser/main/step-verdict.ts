import { isTerminalOrReconcilingAgentPhase, type AgentBoardStepWork, type AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { escapeHtml, format, renderButton, renderLineField, renderStateRing, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { composing, readStoredText, writeStoredText } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { StepVerdict } from "../../active-steps.js";
import { failedName } from "../../round-checks.js";
import { sendBeside } from "./composer-mount.js";
import { api, sessionPath, status } from "./helpers.js";
import type { Page } from "./page.js";

/** What was done at a step and what the person last made of this handling of it, as `GET …/steps?step=` answers. */
export type ReadStep = AgentBoardStepWork & { readonly verdict?: StepVerdict };

const SAY = "[data-step-say] textarea";
/** What is being written for a step is kept until it is handed over, also over a reload. */
const draftKey = ({ s }: Page, task: string) => `molis-coding-step-notes:${location.pathname}:${s.current}:${task}`;

/** Only what is over, by whoever did it for the person, is theirs to judge; and only once its round is, which could still take it up again. */
function judged(page: Page, task: AgentBoardTask, work: ReadStep): boolean {
  const { s } = page, run = s.allRuns.find(item => item.ref.run_id === work.run_id);
  return (work.ended === "succeeded" || work.ended === "failed") && task.holder?.kind !== "person" && !s.recovery && !s.checkpointBusy && (!run || isTerminalOrReconcilingAgentPhase(run.phase));
}

/** The person's own line at the end of a step's record: what they said of it, and what they can say. Empty while there is nothing to judge. */
export function verdictHtml(page: Page, task: AgentBoardTask, work: ReadStep): string {
  const { verdict } = work, press = (label: string, act: string, variant: "secondary" | "ghost" = "ghost") => renderButton({ label, variant, size: "sm", attrs: { "data-step-verdict": act } });
  const said = (mark: string, words: string, more = "") => `<div class="coding-step-verdict">${mark}<span>${escapeHtml(words)}</span>${more}</div>`;
  if (verdict?.status === "accepted") return said(renderStateRing({ state: "done", size: 14 }), uiText.text("coding.verdict.accepted"), judged(page, task, work) ? press(uiText.text("coding.verdict.take-back"), "none") : "");
  const handed = !verdict ? "" : (verdict.notes ? `<p class="coding-step-verdict__notes">${escapeHtml(verdict.notes)}</p>` : "") + said("", uiText.text("coding.verdict.handed"));
  if (!judged(page, task, work)) return handed;
  if (page.s.stepSaying === task.id) return handed + renderLineField({ value: "", label: uiText.text("coding.verdict.say"), ok: uiText.text("coding.verdict.send"), attrs: { "data-step-say": "" } });
  const done = work.ended === "succeeded", left = !done || work.commands.some(one => one.unpassed);
  return handed + `<div class="coding-step-verdict">${left ? press(uiText.text("coding.outcome.fix"), "fix", "secondary") + (done ? press(uiText.text("coding.verdict.accept-anyway"), "accepted") : "") : press(uiText.text("coding.verdict.accept"), "accepted", "secondary")}${left && done ? "" : press(uiText.text("coding.verdict.needs-work"), "say")}</div>`;
}

/** Drawn anew, the line has the words being written in it again, and the keyboard where it was; `to`: it goes there. */
export function keepSaying(page: Page, place: HTMLElement, held: boolean): void {
  const field = place.querySelector<HTMLTextAreaElement>(SAY);
  if (!field || !page.s.stepSaying) return;
  field.value = readStoredText(draftKey(page, page.s.stepSaying), "session") ?? "";
  window.molisFit?.(field);
  if (held) { field.focus({ preventScroll: true }); field.setSelectionRange(field.value.length, field.value.length); }
}

/** `shown`: the step whose record is on show, as it was last read. */
export function mountVerdict(page: Page, place: HTMLElement, shown: () => { readonly task: AgentBoardTask; readonly work: ReadStep } | undefined, redraw: () => void): void {
  const { lifetime, s } = page;
  let busy = false;
  /** The keyboard goes to what the person can do next. */
  const landed = () => (place.querySelector<HTMLElement>(SAY) ?? place.querySelector<HTMLElement>("[data-step-verdict]"))?.focus({ preventScroll: true });
  const save = async (task: string, action: StepVerdict["status"] | "none", generation: number, notes = "") => {
    await api(page, sessionPath(s.current) + `/steps/${encodeURIComponent(task)}/verdict`, "POST", { action, notes, generation });
    // What was read of the step says the old one: it is read again, and a plan's own card with it.
    s.stepWork = null;
    void s.ports.refresh();
  };
  const during = async (work: () => Promise<void>) => {
    if (busy) return;
    busy = true;
    const session = s.current;
    place.setAttribute("aria-busy", "true");
    try { await work(); } catch (error) { if (lifetime.alive && s.current === session) status(page, { error }); }
    finally { busy = false; place.removeAttribute("aria-busy"); if (lifetime.alive && s.current === session) { redraw(); if (!place.contains(document.activeElement)) landed(); } }
  };
  /** The AI is told first: only what it was told is called handed over. */
  const handOver = ({ task, work }: NonNullable<ReturnType<typeof shown>>, words: string, notes: string) => during(async () => {
    await sendBeside(page, s.current, words, () => undefined);
    await save(task.id, "needs-work", work.generation, notes);
    writeStoredText(draftKey(page, task.id), null, "session");
    s.stepSaying = "";
  });
  lifetime.listen(place, "click", event => {
    const act = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-step-verdict]")?.dataset.stepVerdict : undefined, at = act ? shown() : undefined;
    if (!act || !at) return;
    const { task, work } = at;
    if (act === "say") { s.stepSaying = task.id; redraw(); landed(); }
    else if (act === "fix") {
      const left = work.commands.filter(one => one.unpassed).map(failedName), what = left.length ? uiText.text("coding.outcome.fix-prompt", { what: format.list.text(left) }) : uiText.text("coding.verdict.fix-undone");
      void handOver(at, uiText.text("coding.verdict.of-step", { step: task.title, words: what }), what);
    } else void during(() => save(task.id, act === "accepted" ? "accepted" : "none", work.generation));
  });
  lifetime.listen(place, "input", event => { if (s.stepSaying && event.target instanceof HTMLTextAreaElement) writeStoredText(draftKey(page, s.stepSaying), event.target.value, "session"); });
  lifetime.listen(place, "submit", event => {
    event.preventDefault();
    const notes = place.querySelector<HTMLTextAreaElement>(SAY)?.value.trim(), at = shown();
    if (notes && at) void handOver(at, uiText.text("coding.verdict.of-step", { step: at.task.title, words: notes }), notes);
  });
  // Enter hands it over, Shift+Enter breaks the line, Escape puts the line away and keeps what is in it.
  lifetime.listen(place, "keydown", event => {
    const key = event as KeyboardEvent;
    if (!(key.target instanceof HTMLTextAreaElement) || composing(key)) return;
    if (key.key === "Enter" && !key.shiftKey) { key.preventDefault(); key.target.form?.requestSubmit(); }
    if (key.key === "Escape") { key.preventDefault(); key.stopPropagation(); s.stepSaying = ""; redraw(); landed(); }
  });
}
