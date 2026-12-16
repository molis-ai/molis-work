import {
  ATTENTION_CONTENT_REPLICA_ID,
  attentionErrors,
  isAttentionId,
  type AttentionEntryRecord,
} from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { PluginAttentionDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import type {
  ProjectReplicaDefinition,
  ProjectReplicaRows,
} from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { checkAttentionEntry } from "@molis-ai/molis-work-plugin-sdk";

const statuses = ["open", "in_progress", "done", "dismissed"];
const date = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value));

/**
 * The partition's Attention handling between devices (`attention_dispositions`, batch 113 item 20). Each owner plugin keeps and syncs its
 * own entries via `ATTENTION_SYNC_COLLECTION` (`molis_attention_entries`). Saved handling only; receiving never invokes subject or judgment services.
 */
export function attentionContentReplicationDefinition(
  portable?: (value: unknown, maximumBytes: number) => void,
): ProjectReplicaDefinition {
  return {
    id: ATTENTION_CONTENT_REPLICA_ID,
    assetKind: "project_attention",
    tables: [
      {
        name: "attention_dispositions",
        columns: "project_id owner_plugin_uuid entry_id status seen_revision seen_incarnation content_digest by_actor at".split(" "),
        keys: ["project_id", "owner_plugin_uuid", "entry_id"],
      },
    ],
    journalTypes: [],
    receiptOperations: [],
    sequenceFields: [],
    validate: (rows, projectId) => validate(rows, projectId, portable),
  };
}

const selfDeclared = (row: { readonly subject_type?: unknown; readonly reason?: unknown }): PluginAttentionDeclaration => ({
  subjects: [{ type: row.subject_type as string, object_kind: String(row.subject_type), reasons: [{ id: row.reason as string }] }],
});

function validate(rows: ProjectReplicaRows, projectId: string, portable?: (value: unknown, maximumBytes: number) => void): void {
  portable?.(rows, 512 * 1024);
  for (const row of rows.attention_dispositions ?? []) {
    if (
      row.project_id !== projectId
      || !isAttentionId(row.owner_plugin_uuid)
      || !isAttentionId(row.entry_id)
      || !statuses.includes(String(row.status))
      || !Number.isSafeInteger(row.seen_revision)
      || Number(row.seen_revision) < 1
      || !isAttentionId(row.seen_incarnation)
      || typeof row.content_digest !== "string" || !/^[0-9a-f]{64}$/u.test(row.content_digest)
      || !isAttentionId(row.by_actor)
      || !date(row.at)
    ) {
      invalid();
    }
  }
}

function invalid(): never {
  throw attentionErrors.invalid_reference("Invalid replicated attention disposition", { key: "common.error.invalid" });
}

/** An entry shape check: an owner, a reference and a reason, never a copy of the object. */
export function assertAttentionEntryShape(entry: AttentionEntryRecord): void {
  if (!isAttentionId(entry.owner_plugin_uuid)) throw attentionErrors.invalid_reference("Missing or invalid attention entry owner", { key: "common.error.invalid" });
  const checked = checkAttentionEntry(entry, selfDeclared(entry));
  if ("problem" in checked) throw attentionErrors.invalid_reference("Invalid attention entry", { key: "common.error.invalid" });
}
