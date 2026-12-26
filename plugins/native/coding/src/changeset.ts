import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingErrors } from "./words.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { codingChangedLines, codingNetChange } from "./net-change.js";
import { codingRoundTally } from "./net-change.js";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { FixedVersionRecord, ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { AgentReviewRequest, AgentReviewReceipt, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CODING_CHANGESET_TYPE, parseCodingChangeSet, parseFilePath, type CodingChangeSet, type CodingFileChange } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";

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
 * The round's change set: every text write it proposed. What an integration brought back from the session's worktree may hold several
 * rounds' work and names no single one, and a delete command or a file that is simply gone proves nothing for this round, so none is listed.
 */
export function createCodingChangeSet(sessionId: string, run: AgentRunView, rows: ReviewRow[]): CodingChangeSet {
  if (!isTerminalAgentPhase(run.phase)) throw codingErrors.invalid("Cannot fix changes until the round settles", { key: "coding.server.change-wait-turn" });
  const seen = new Set<string>();
  const files = rows.flatMap(({ request, receipt }): CodingFileChange[] => {
    const document = request.document;
    if (document.kind !== "text-edit") return [];
    // One review is one entry, whatever the list it came from: the change set does not rely on the reader never repeating one.
    if (seen.has(request.review_id)) return [];
    seen.add(request.review_id);
    if (request.run?.run_id !== run.ref.run_id || request.run.session_id !== run.ref.session_id) throw codingErrors.invalid("Review does not belong to this round", { key: "coding.server.change-review-elsewhere" });
    if (!receipt || receipt.review_id !== request.review_id) throw codingErrors.invalid("Missing or mismatched review receipt", { key: "coding.server.change-receipt-unreadable" });
    const execution = executionOf(receipt);
    parseFilePath(document.target_path.split("/"));
    if (document.exists !== (document.before_text !== null)) throw codingErrors.invalid("Inconsistent file state in the original review", { key: "common.error.invalid" });
    return [{ path: document.target_path, kind: document.exists ? "modified" as const : "added" as const,
      ...codingChangedLines(document.before_text, document.after_text),
      review: { review_id: request.review_id, before_text: document.before_text, after_text: document.after_text, decision: receipt.status, execution } }];
  });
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
