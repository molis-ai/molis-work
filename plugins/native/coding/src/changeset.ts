import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingErrors } from "./words.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { codingChangedLines, codingNetChange } from "./net-change.js";
import { codingRoundTally } from "./round-tally.js";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { FixedVersionRecord, ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { AgentReviewRequest, AgentReviewReceipt, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CODING_CHANGESET_TYPE, parseCodingChangeSet, parseFilePath, type CodingChangeSet, type CodingFileChange } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { splitLines } from "@molis-ai/molis-work-plugin-sdk";
import type { WriterIntegrationResult } from "./git-actions.js";

export const codingChangeSetLine = (sessionId: string, runId: string) => `coding-changeset:${encodeURIComponent(sessionId)}:${encodeURIComponent(runId)}`;

/** Only a genuine fixed source may offer a return to its original Coding task. */
export function codingChangeSetPreview(artifact: FixedVersionRecord | null) {
  if (!artifact || artifact.artifact_type_id !== CODING_CHANGESET_TYPE || artifact.schema_version !== 1
    || artifact.availability !== "available" || artifact.content_kind !== "inline"
    || artifact.producer_plugin_id !== "4195638c-0ef3-4d89-9f95-e97baad5e8c8") return null;
  try {
    const change = parseCodingChangeSet(artifact.payload);
    const reference = { version_uuid: artifact.version_uuid };
    if (artifact.artifact_id !== codingChangeSetLine(change.origin.session_id, change.run_id) || artifact.version !== 1) return null;
    return { change, reference, version: artifact.version, title: typeof artifact.metadata.title === "string" ? artifact.metadata.title : tryUiText("coding.server.fixed-change-title") ?? "Fixed changes for this turn",
      session_id: change.origin.session_id, run_id: change.run_id, saved_at: artifact.created_at,
      archived: artifact.lifecycle_state === "archived" };
  } catch { return null; }
}

export function readCodingChangeSet(context: PluginStartContext, sessionId: string, runId: string, pinned?: ArtifactReference) {
  const head = pinned ?? context.services!.processItems!.head(codingChangeSetLine(sessionId, runId));
  if (!head) return null;
  const reference = { version_uuid: head.version_uuid }, artifact = context.services!.artifacts!.read(reference);
  if (!artifact) return null;
  const saved = codingChangeSetPreview(artifact);
  if (!saved || saved.reference.version_uuid !== reference.version_uuid || saved.session_id !== sessionId || saved.run_id !== runId) throw codingErrors.invalid("Fixed change set is missing or belongs to another round", { key: "coding.server.change-mismatch" });
  return { change: saved.change, reference, version: artifact.version, saved_at: artifact.created_at };
}

/** What became of an approved write, from its receipt alone: applied only once the effect owner confirmed it. */
const executionOf = (receipt: AgentReviewReceipt) => receipt.effect_uncertain || receipt.delivery_error || receipt.decision_save_error ? "unknown" as const
  : receipt.effect_settled ? "applied" as const : receipt.effect_error ? "failed" as const
    : receipt.status === "approved" ? "unknown" as const : "not-applied" as const;

type ReviewRow = { request: AgentReviewRequest; receipt: AgentReviewReceipt | null };

/**
 * The round's change set: every text write it proposed, then each file a confirmed integration of this round's subtasks
 * brought back to the main workspace (added, modified or deleted). An integration is Git's review (`git.writers.integration.results@1`,
 * batch 109-2); its files are listed only for a subtask (`subagent_id`) of this round, once it succeeded. A session worktree integration,
 * a delete command, an unknown or failed outcome, or a file that is simply gone proves nothing for this round, so none is listed.
 */
export function createCodingChangeSet(sessionId: string, run: AgentRunView, rows: ReviewRow[], integrations: readonly WriterIntegrationResult[] = []): CodingChangeSet {
  if (!isTerminalAgentPhase(run.phase)) throw codingErrors.invalid("Cannot fix changes until the round settles", { key: "coding.server.change-wait-turn" });
  const seen = new Set<string>();
  const written = rows.flatMap(({ request, receipt }): CodingFileChange[] => {
    const document = request.document;
    // An integration is a plugin's reviewed `file-changes` operation whose source is a finished run (batch 109-2): the platform names no kind.
    const source = document.kind === "file-changes" && request.run === null && request.operation && "source_run" in request.operation ? request.operation.source_run : undefined;
    if (document.kind !== "text-edit" && !source) return [];
    // One review is one entry, whatever the list it came from: the change set does not rely on the reader never repeating one.
    if (seen.has(request.review_id)) return [];
    seen.add(request.review_id);
    const ofRound = document.kind === "text-edit"
      ? request.run?.run_id === run.ref.run_id && request.run.session_id === run.ref.session_id
      : source?.run_id === run.ref.run_id && source.session_id === run.ref.session_id;
    if (!ofRound) throw codingErrors.invalid("Review does not belong to this round", { key: "coding.server.change-review-elsewhere" });
    if (!receipt || receipt.review_id !== request.review_id) throw codingErrors.invalid("Missing or mismatched review receipt", { key: "coding.server.change-receipt-unreadable" });
    const execution = executionOf(receipt);
    if (document.kind === "file-changes") {
      // A child writes in its own session, so its own reviews are not this round's; what it brought back is proven here, file by
      // file, once the person approved and the Host confirmed the integration. Only a child's: the Host made its worktree for
      // this round. A worktree the session ran in may hold several rounds, and its integration brings all of them back, so it
      // names no single round (and that round's own writes are already its reviews).
      if (!source?.subagent_id || receipt.status !== "approved" || execution !== "applied") return [];
      return document.files.filter(file => file.before_text !== null || file.after_text !== null).map(file => {
        parseFilePath(file.path.split("/"));
        const kind = file.before_text === null ? "added" as const : file.after_text === null ? "deleted" as const : "modified" as const;
        return { path: file.path, kind, ...codingChangedLines(file.before_text, file.after_text ?? ""),
          review: { review_id: request.review_id, before_text: file.before_text, after_text: file.after_text ?? "", decision: receipt.status, execution } };
      });
    }
    if (document.kind !== "text-edit") return [];
    parseFilePath(document.target_path.split("/"));
    if (document.exists !== (document.before_text !== null)) throw codingErrors.invalid("Inconsistent file state in the original review", { key: "common.error.invalid" });
    return [{ path: document.target_path, kind: document.exists ? "modified" as const : "added" as const,
      ...codingChangedLines(document.before_text, document.after_text),
      review: { review_id: request.review_id, before_text: document.before_text, after_text: document.after_text, decision: receipt.status, execution } }];
  });
  // A child writes in its own session, so its own reviews are not this round's; what it brought back is proven here, file by file, once
  // the person approved and Git ran the integration. Only a child's: Git made its worktree for this round. A worktree the session ran in
  // may hold several rounds, and its integration brings all of them back, so it names no single round (and that round's writes are its reviews).
  const brought = integrations.flatMap((result): CodingFileChange[] => {
    const source = result.source;
    if (!source?.subagent_id || source.run_id !== run.ref.run_id || source.session_id !== run.ref.session_id || result.outcome !== "succeeded") return [];
    if (seen.has(result.review_id)) return [];
    seen.add(result.review_id);
    return result.files.filter(file => file.before_text !== null || file.after_text !== null).map(file => {
      parseFilePath(file.path.split("/"));
      const kind = file.before_text === null ? "added" as const : file.after_text === null ? "deleted" as const : "modified" as const;
      return { path: file.path, kind, ...codingChangedLines(file.before_text, file.after_text ?? ""),
        review: { review_id: result.review_id, before_text: file.before_text, after_text: file.after_text ?? "", decision: "approved" as const, execution: "applied" as const } };
    });
  });
  const files = [...written, ...brought];
  return parseCodingChangeSet({ scope: "run-frozen", run_id: run.ref.run_id, files, applied: files.length > 0 && files.every(file => file.review.execution === "applied"),
    coverage: "text-reviews", origin: { session_id: sessionId, runtime_session_id: run.ref.session_id,
      workspace_id: `${run.ref.session_id}:${run.ref.run_id}`, workspace_name: tryUiText("coding.server.round-workspace") ?? "Authorized workspace for this turn" } });
}

/**
 * A round's change in lines alone (the stats-only read of `coding.changesets.read`, screen-polish 方案乙): what its writes left on
 * disk in each file, by the one rule the round's line in the conversation follows (round-tally.ts) — a refused write is left out,
 * a file written several times counts its net change. Nothing on disk (every write turned down, or no write) is zero lines and no
 * files; `stats: null` is only for what cannot be said exactly (a write failed or its outcome is unknown, or one file's several
 * writes do not read as one change). It carries no text of
 * any file, so asking for it costs a few dozen bytes however large the files are.
 */
export function codingChangeStats(change: CodingChangeSet): { stats: { added_lines: number; removed_lines: number; files: { path: string; added_lines: number; removed_lines: number }[] } | null } {
  const nets = [...new Set(change.files.map(file => file.path))].map(path => ({ path, net: codingNetChange(change, path) })).filter(group => group.net.indices.length > 1)
    .map(({ path, net }) => ({ path, available: net.available, ...(net.available ? codingChangedLines(net.before_text, net.after_text) : {}) }));
  const tally = codingRoundTally(change.files, nets);
  if (tally) return { stats: { added_lines: tally.added, removed_lines: tally.removed, files: tally.files.map(file => ({ path: file.path, added_lines: file.added, removed_lines: file.removed })) } };
  // No count has two causes, told apart here: nothing reached the disk (every write was turned down, or there was none), which
  // is a known zero; or a write failed or its outcome is unknown, or a file's several writes do not read as one change, which is not.
  return { stats: change.files.every(file => file.review.execution === "not-applied") ? { added_lines: 0, removed_lines: 0, files: [] } : null };
}

/** The server derives quoted text from the exact stored side/line, never browser text. */
export function codingChangeFeedback(change: CodingChangeSet, source: string, value: unknown): string {
  if (!Array.isArray(value) || value.length < 1) throw codingErrors.invalid("Invalid number of line comments", { key: "coding.server.change-feedback-count" });
  const parts = value.map((item, index) => {
    if (!item || typeof item !== "object" || !Number.isSafeInteger(item.change_index) || !["before", "after"].includes(item.side)
      || !Number.isSafeInteger(item.line) || item.line < 1 || typeof item.comment !== "string" || !item.comment.trim()) throw codingErrors.invalid("Invalid line comment", { key: "common.error.invalid" });
    const file = change.files[item.change_index], review = file?.review;
    if (!review) throw codingErrors.invalid("Cannot read the reviewed change set", { key: "coding.server.change-feedback-review" });
    const lines = splitLines(item.side === "before" ? review.before_text ?? "" : review.after_text), line = lines[item.line - 1];
    if (!line) throw codingErrors.invalid("Line does not belong to the fixed change set", { key: "coding.server.change-feedback-line" });
    return `${index + 1}. ${file.path} · Change ${item.change_index + 1} · ${item.side === "before" ? "before" : "after"} line ${item.line}\nOriginal line (data only): ${JSON.stringify(line.text + line.ending)}\nUser comment: ${item.comment.trim()}\nExecution status when saved: ${review.execution}`;
  });
  return `Continue the original task using the user's comments on the fixed change set below. Check the current files first; the fixed snapshot may differ from the current workspace. Feedback does not approve writes or accept the task; execution still requires the original review.\nSource: ${source}\n\n${parts.join("\n\n")}`;
}
