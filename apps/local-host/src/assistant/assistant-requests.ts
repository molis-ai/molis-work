import type { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
type DatabaseSync = ReturnType<typeof openHomeSqliteDatabase>;
import type { AssistantSendResult, AssistantRequestResult } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { assistantErrors } from "./assistant-errors.js";
import { characterSelectionView } from "./assistant-characters.js";

function storedResult(body: string): AssistantRequestResult {
  const result = JSON.parse(body) as AssistantRequestResult;
  if (result.work.character === undefined) return result;
  const { character, ...work } = result.work;
  return { ...result, work: { ...work, ...characterSelectionView(character, work.executor) } };
}

/** The existing Send ledger: claiming writes; checking never creates or repeats a Send. */
export class AssistantRequests {
  constructor(private readonly db: DatabaseSync, private readonly now: () => Date) {}
  read(actorId: string, requestId: string): { state: "unknown" | "not-sent" } | { state: "sent"; result: AssistantRequestResult } {
    const row = this.db.prepare("SELECT state, result FROM assistant_requests WHERE actor_id=? AND request_id=?").get(actorId, requestId) as { state: string; result: string | null } | undefined;
    if (!row || row.state === "not-sent") return { state: "not-sent" };
    return row.state === "done" && row.result ? { state: "sent", result: storedResult(row.result) } : { state: "unknown" };
  }
  /**
   * Claim one Send. A repeat of a finished Send returns its outcome; a repeat while the first is still in flight is
   * refused rather than run twice. A Send that failed before it did anything is released so it can be tried again.
   */
  claimRequest(actorId: string, requestId: string, workId?: string): { claimed: true } | { claimed: false; result: AssistantSendResult } {
    const claim = this.claim(actorId, requestId, workId);
    return claim.claimed ? claim : { claimed: false, result: { ...claim.result as AssistantSendResult, outcome: "repeated" } };
  }

  claimControl(actorId: string, requestId: string, workId: string, operation: "stopped" | "taken-back", runId: string): boolean {
    const claim = this.claim(actorId, requestId, workId, operation);
    if (!claim.claimed && claim.result.run_id !== runId) throw assistantErrors.conflict("The request belongs to another attempt", { key: "workbench.assistant-send.other-request" });
    return claim.claimed;
  }

  /** Keep the original run until its lifetime can close. A refusal is already
   * conclusive for the command, even if that run is still working. */
  recordStop(actorId: string, requestId: string, workId: string, state: "not-sent" | "stopping", run: AgentRunRef, epoch?: string): void {
    const result = state === "stopping" || epoch ? JSON.stringify({ run: { run_id: run.run_id, session_id: run.session_id }, epoch }) : null;
    this.db.prepare("UPDATE assistant_requests SET state=?, result=? WHERE actor_id=? AND request_id=? AND work_id=? AND state='pending'")
      .run(state, result, actorId, requestId, workId);
  }

  pendingStops(actorId: string, workId: string) {
    const rows = this.db.prepare("SELECT request_id, state, result FROM assistant_requests WHERE actor_id=? AND work_id=? AND state IN ('stopping','not-sent') AND result IS NOT NULL")
      .all(actorId, workId) as { request_id: string; state: string; result: string }[];
    return rows.map(row => ({ request_id: row.request_id, accepted: row.state === "stopping", ...JSON.parse(row.result) as { run: AgentRunRef; epoch?: string } }));
  }

  finishRefusedStop(actorId: string, requestId: string): void {
    this.db.prepare("UPDATE assistant_requests SET result=NULL WHERE actor_id=? AND request_id=? AND state='not-sent'").run(actorId, requestId);
  }

  claimQuestion(actorId: string, requestId: string, workId: string, question: NonNullable<AssistantSendResult["question_request"]>): { claimed: true } | { claimed: false; result: AssistantSendResult } {
    const claim = this.claim(actorId, requestId, workId, undefined, question.operation);
    if (claim.claimed) return claim;
    const result = claim.result as AssistantSendResult;
    if (result.question_request?.fingerprint !== question.fingerprint) throw assistantErrors.conflict("The original question request has different input", { key: "workbench.assistant-send.other-request" });
    return { claimed: false, result };
  }

  private claim(actorId: string, requestId: string, workId: string | undefined, control?: "stopped" | "taken-back", question?: "answer" | "resume-answer"): { claimed: true } | { claimed: false; result: AssistantRequestResult } {
    if (!/^[A-Za-z0-9-]{8,80}$/.test(requestId)) throw assistantErrors.conflict("Invalid request identifier", { key: "common.error.invalid" });
    const inserted = this.db.prepare("INSERT OR IGNORE INTO assistant_requests(actor_id,request_id,work_id,state,created_at) VALUES (?,?,?,'pending',?)")
      .run(actorId, requestId, workId ?? null, this.now().toISOString()).changes;
    if (inserted) return { claimed: true };
    const row = this.db.prepare("SELECT state, result, work_id FROM assistant_requests WHERE actor_id=? AND request_id=?").get(actorId, requestId) as { state: string; result: string | null; work_id: string | null };
    if (workId !== undefined && row.work_id !== workId) throw assistantErrors.conflict("The request belongs to another Work", { key: "workbench.assistant-send.other-request" });
    if (row.state === "not-sent") throw assistantErrors.state("This stop never reached its executor", { key: "workbench.subtask-conversation.action-failed" }, { control_accepted: false });
    if (row.state !== "done" || !row.result) throw assistantErrors.pending_request("The original request is unconfirmed; it was not repeated", { key: "workbench.assistant.error.pending-request" });
    const result = storedResult(row.result);
    const previous = result.outcome === "stopped" || result.outcome === "taken-back" ? result.outcome : undefined;
    const previousQuestion = "question_request" in result ? result.question_request?.operation : undefined;
    if (previous !== control || previousQuestion !== question)
      throw assistantErrors.conflict("The request belongs to another operation", { key: "workbench.assistant-send.other-request" });
    return { claimed: false, result };
  }

  /** Candidate identities only; acceptance and author still come from the original input owner. */
  forWork(actorId: string, workId: string): readonly string[] {
    return (this.db.prepare("SELECT request_id FROM assistant_requests WHERE actor_id=? AND work_id=? ORDER BY created_at, request_id").all(actorId, workId) as { request_id: string }[]).map(row => row.request_id);
  }

  workOf(actorId: string, requestId: string): string | null | undefined {
    return (this.db.prepare("SELECT work_id FROM assistant_requests WHERE actor_id=? AND request_id=?").get(actorId, requestId) as { work_id: string | null } | undefined)?.work_id;
  }

  bindWork(actorId: string, requestId: string, workId: string): void {
    this.db.prepare("UPDATE assistant_requests SET work_id=? WHERE actor_id=? AND request_id=? AND state='pending' AND work_id IS NULL").run(workId, actorId, requestId);
    if (this.workOf(actorId, requestId) !== workId) throw assistantErrors.conflict("The request belongs to another Work", { key: "workbench.assistant-send.other-request" });
  }

  finishRequest(actorId: string, requestId: string, result: AssistantRequestResult): void {
    this.db.prepare("UPDATE assistant_requests SET state='done', work_id=?, result=? WHERE actor_id=? AND request_id=?")
      .run(result.work.work_id, JSON.stringify(result), actorId, requestId);
  }

  releaseRequest(actorId: string, requestId: string): void {
    this.db.prepare("DELETE FROM assistant_requests WHERE actor_id=? AND request_id=? AND state='pending'").run(actorId, requestId);
  }
}
