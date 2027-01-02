import { queuedAnswerFor } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { AnswerTarget } from "./question-editors.js";
import { problemOf, viewProblem } from "./render.js";
import type { Host, Problem, Session, View } from "./types.js";

export function createViewLifecycle(
  session: Session, readText: Host["translate"], claimOrder: (next: View) => boolean,
  callbacks: { render(): void; syncFollower(): void; streaming(): boolean; resetPages(): void; reopenReading(): void; readRole(): void; renderRecords(): void; drawBoard(): void; showWork(id: string | null): Promise<void>; release(id: string): void },
) {
  type Refusal = { work: string; answer: AnswerTarget; input: string; revision: number; problem: Problem };
  let transientProblem: Refusal | null = null;
  const waiting = ({ work, answer, input, revision }: Refusal) => {
    const view = session.view, last = view?.rounds.at(-1);
    if (!view || view.work.work_id !== work || last?.run_id !== answer.run_id) return false;
    const queued = queuedAnswerFor(view.queued_inputs, answer.run_id, answer.pending_id);
    if (queued) return queued.input_id === input && !!view.problem;
    // The answer can arrive before the stream moves this exact question into the queue.
    return view.work.revision <= revision && last.awaiting_input.some(q => q.parked && q.pending_id === answer.pending_id && q.pending_revision === answer.pending_revision);
  };
  let handingOff: string | null = null, deferredRemoval: string | null = null;
  const clearTransient = () => { transientProblem = null; };
  const showError = (next: unknown) => { if (session.signal.aborted) return; transientProblem = null; session.problem = problemOf(next); callbacks.render(); };
  const removeNow = (id: string) => { if (id !== session.curId || session.signal.aborted) return; session.works = session.works.filter(work => work.work_id !== id); void callbacks.showWork(null); callbacks.release(id); showError(new Error(readText("workbench.assistant-stream.closed"))); };
  const removed = (id: string) => { if (id !== session.curId || session.signal.aborted) return; if (handingOff === id) { deferredRemoval = id; return; } removeNow(id); };
  const snapshot = (reopened = false) => {
    if (transientProblem && (session.problem !== transientProblem.problem || !waiting(transientProblem))) {
      if (session.problem === transientProblem.problem) session.problem = null; transientProblem = null;
    }
    if (reopened) { callbacks.reopenReading(); callbacks.resetPages(); }
    callbacks.readRole(); callbacks.render(); callbacks.renderRecords(); callbacks.drawBoard();
  };
  const adoptView = (workId: string, next: View, surfaceProblem = false, answer?: AnswerTarget) => {
    if (session.curId !== workId || session.signal.aborted || next.work.work_id !== workId) return false;
    if (callbacks.streaming()) {
      // Only the answer receipt explains why the next round did not start. Page lengths change as history opens.
      if (surfaceProblem && next.problem && answer && next.rounds.at(-1)?.run_id === answer.run_id) {
        const queued = queuedAnswerFor(next.queued_inputs, answer.run_id, answer.pending_id);
        if (queued) {
          const refusal = { work: workId, answer, input: queued.input_id, revision: next.work.revision, problem: viewProblem(next.problem) };
          if (waiting(refusal)) { transientProblem = refusal; session.problem = refusal.problem; callbacks.render(); }
        }
      }
      return true;
    }
    if (session.view?.work.work_id === workId && session.view.work.revision > next.work.revision) return false;
    if (!claimOrder(next)) return false;
    session.view = next; snapshot(); callbacks.syncFollower(); return true;
  };
  const handoffFlight = {
    begin(source: string) { handingOff = source; deferredRemoval = null; },
    end(source: string, succeeded: boolean) {
      if (handingOff !== source) return false; handingOff = null;
      if (deferredRemoval !== source) return false; deferredRemoval = null;
      if (succeeded || source !== session.curId) { session.works = session.works.filter(work => work.work_id !== source); callbacks.release(source); return false; }
      removeNow(source); return true;
    },
  };
  return { clearTransient, showError, showWorkError: (id: string, next: unknown) => { if (session.curId === id) showError(next); }, removed, snapshot, adoptView, handoffFlight };
}
