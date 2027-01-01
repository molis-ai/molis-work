import { isTerminalOrReconcilingAgentPhase, type AgentBoardStepWork, type AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { escapeHtml, format, renderButton, renderLineField, renderStateRing, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { composing, readStoredText, writeStoredText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { doneAgain, type StepVerdict } from "../../active-steps.js";
import { failedName } from "../../round-checks.js";
import { tasksOf } from "./board.js";
import { sendBeside } from "./composer-mount.js";
import { api, sessionPath, status } from "./helpers.js";
import type { Page } from "./page.js";

/** What was done at a step and what the person last made of this handling of it, as `GET …/steps?step=` answers. */
export type ReadStep = AgentBoardStepWork & { readonly verdict?: StepVerdict };

const SAY = "[data-step-say] textarea";
/** What is being written for a step is kept until it is handed over, also over a reload. */
const draftKey = (session: string, task: string) => `molis-coding-step-notes:${location.pathname}:${session}:${task}`;

/** Only what is over, by whoever did it for the person, is theirs to judge; and only once its round is, which could still take it up again. A step that was done again since is judged where that was. */
function judged(page: Page, task: AgentBoardTask, work: ReadStep): boolean {
  const { s } = page, run = s.allRuns.find(item => item.ref.run_id === work.run_id);
  return (work.ended === "succeeded" || work.ended === "failed") && !doneAgain(task.id, tasksOf(page).map(one => one.id)) && task.holder?.kind !== "person" && !s.recovery && !s.checkpointBusy && (!run || isTerminalOrReconcilingAgentPhase(run.phase));
}

/** The person's own line at the end of a step's record: what they said of it, and what they can say. Empty while there is nothing to judge. */
export function verdictHtml(page: Page, task: AgentBoardTask, work: ReadStep, unknownOutcome = false): string {
  const { verdict } = work, open = judged(page, task, work), press = (key: string, act: string, variant: "secondary" | "ghost" = "ghost") => renderButton({ label: uiText.text(key), variant, size: "sm", attrs: { "data-step-verdict": act } });
  const line = (html: string) => html ? `<div class="coding-step-verdict">${html}</div>` : "", words = (key: string) => `<span>${escapeHtml(uiText.text(key))}</span>`;
  if (verdict?.status === "accepted") return line(renderStateRing({ state: "done", size: 14 }) + words("coding.verdict.accepted") + (open ? press("coding.verdict.take-back", "none") : ""));
  const notes = verdict?.notes ? `<p class="coding-step-verdict__notes">${escapeHtml(verdict.notes)}</p>` : "";
  if (open && page.s.stepSaying === task.id) return notes + line(renderLineField({ value: "", label: uiText.text("coding.verdict.say"), ok: uiText.text("coding.verdict.send"), attrs: { "data-step-say": "" } }) + press("common.control.cancel", "back"));
  if (unknownOutcome) return notes + line(words("coding.board.state.unknown-outcome") + (open ? press("coding.verdict.needs-work", "say") : ""));
  const done = work.ended === "succeeded", left = !done || work.commands.some(one => one.unpassed);
  // Once it is with the AI, what came of it is theirs to see: neither way on is pressed on them again.
  if (verdict) return notes + line(words("coding.verdict.handed") + (open ? (done ? press("coding.verdict.accept", "accepted") : "") + press("coding.verdict.needs-work", "say") : ""));
  if (!open) return "";
  return line(left ? press("coding.outcome.fix", "fix", "secondary") + (done ? press("coding.verdict.accept-anyway", "accepted") : press("coding.verdict.needs-work", "say")) : press("coding.verdict.accept", "accepted", "secondary") + press("coding.verdict.needs-work", "say"));
}

/** The keyboard goes to what the person can do next: the line they write in, else what they can press. */
function land(place: HTMLElement): void {
  const field = place.querySelector<HTMLTextAreaElement>(SAY);
  (field ?? place.querySelector<HTMLElement>("[data-step-verdict]") ?? place).focus({ preventScroll: true });
  field?.setSelectionRange(field.value.length, field.value.length);
}

/** Drawn anew, the line has the words being written in it again. `held`: the keyboard was in the record, and stays there. */
export function keepSaying(page: Page, place: HTMLElement, held: boolean): void {
  const field = page.s.stepSaying ? place.querySelector<HTMLTextAreaElement>(SAY) : null;
  if (field) { field.value = readStoredText(draftKey(page.s.current, page.s.stepSaying), "session") ?? ""; window.molisFit?.(field); }
  if (held && !place.contains(document.activeElement)) land(place);
}

/** `shown`: the step whose record is on show, as it was last read. */
export function mountVerdict(page: Page, place: HTMLElement, shown: () => { readonly task: AgentBoardTask; readonly work: ReadStep } | undefined, redraw: () => void): void {
  const { lifetime, s } = page;
  let busy = false;
  /** What now holds of the step, where it is still the one on show. */
  const holds = (session: string, task: string, generation: number, verdict: StepVerdict | null) => {
    const held = s.stepWork;
    if (s.current !== session || held?.work?.generation !== generation || shown()?.task.id !== task) return;
    const { verdict: _before, ...work } = held.work;
    held.work = { ...work, ...(verdict ? { verdict } : {}) };
  };
  // The conversation is the one the press was made in, whatever the page has turned to since.
  const save = async (session: string, task: string, action: StepVerdict["status"] | "none", generation: number, notes = "") => {
    const { verdict } = await api<{ verdict: StepVerdict | null }>(page, sessionPath(session) + `/steps/${encodeURIComponent(task)}/verdict`, "POST", { action, notes, generation });
    holds(session, task, generation, verdict);
    // A reading that left before this was written down comes back without it: the step is read once more.
    if (s.current === session) delete s.stepWork?.revision;
    // A plan's own card says it too.
    if (s.current === session) void s.ports.refresh();
  };
  const during = async (work: (session: string) => Promise<void>) => {
    if (busy) return;
    busy = true;
    const session = s.current;
    place.setAttribute("aria-busy", "true");
    try { await work(session); } catch (error) { if (lifetime.alive && s.current === session) status(page, { error }); }
    finally { busy = false; place.removeAttribute("aria-busy"); if (lifetime.alive && s.current === session) redraw(); }
  };
  /** The AI is told first: only what it was told is called handed over. Told, it is not told again, whether that could be written down or not. */
  const handOver = ({ task, work }: NonNullable<ReturnType<typeof shown>>, words: string, notes: string, written = false) => during(async session => {
    await sendBeside(page, session, words, () => undefined);
    // What they had begun to write is theirs until it is what was sent.
    if (written) writeStoredText(draftKey(session, task.id), null, "session");
    if (s.current === session && s.stepSaying === task.id) s.stepSaying = "";
    holds(session, task.id, work.generation, { status: "needs-work", notes, task: task.id, generation: work.generation, actor: "", at: new Date().toISOString() });
    await save(session, task.id, "needs-work", work.generation, notes);
  });
  lifetime.listen(place, "click", event => {
    const act = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-step-verdict]")?.dataset.stepVerdict : undefined, at = act ? shown() : undefined;
    if (!act || !at) return;
    const { task, work } = at;
    if (act === "say" || act === "back") { s.stepSaying = act === "say" ? task.id : ""; redraw(); }
    else if (act === "fix") {
      // The AI is told each command whole; the record, which has them right above, keeps them short.
      const left = work.commands.filter(one => one.unpassed), what = (whole: boolean) => left.length ? uiText.text("coding.outcome.fix-prompt", { what: format.list.text(left.map(one => failedName(one, whole))) }) : uiText.text("coding.verdict.fix-undone");
      void handOver(at, uiText.text("coding.verdict.of-step", { step: task.title, words: what(true) }), what(false));
    } else void during(session => save(session, task.id, act === "accepted" ? "accepted" : "none", work.generation));
  });
  lifetime.listen(place, "input", event => { if (s.stepSaying && event.target instanceof HTMLTextAreaElement) writeStoredText(draftKey(s.current, s.stepSaying), event.target.value, "session"); });
  lifetime.listen(place, "submit", event => {
    event.preventDefault();
    const notes = place.querySelector<HTMLTextAreaElement>(SAY)?.value.trim(), at = shown();
    if (notes && at) void handOver(at, uiText.text("coding.verdict.of-step", { step: at.task.title, words: notes }), notes, true);
  });
  // Enter hands it over, Shift+Enter breaks the line, Escape puts the line away as its button does, and keeps what is in it.
  lifetime.listen(place, "keydown", event => {
    const key = event as KeyboardEvent;
    if (!(key.target instanceof HTMLTextAreaElement) || composing(key)) return;
    if (key.key === "Enter" && !key.shiftKey) { key.preventDefault(); key.target.form?.requestSubmit(); }
    if (key.key === "Escape") { key.preventDefault(); key.stopPropagation(); s.stepSaying = ""; redraw(); }
  });
}
