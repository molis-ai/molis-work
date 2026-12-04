import {
  ATTENTION_CONTENT_REPLICA_ID,
  attentionErrors,
  isAttentionId,
  isAttentionName,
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
 * The partition's Attention between devices: the shared-library owners' entries and their events (deleted by the Goals-move PR, batch 113
 * item 20), and the person's handling (`attention_dispositions`), which stays. An owner with its own library lists the attention
 * collection and the platform syncs its entries. References and saved handling only; receiving never invokes the subject or judgment services.
 */
export function attentionContentReplicationDefinition(
  portable?: (value: unknown, maximumBytes: number) => void,
): ProjectReplicaDefinition {
  return {
    id: ATTENTION_CONTENT_REPLICA_ID,
    assetKind: "project_attention",
    tables: [
      {
        name: "attention_entries",
        columns:
          "project_id entry_id owner_plugin_uuid subject_type subject_id reason status detail_json revision incarnation created_at updated_at completed_at".split(" "),
        keys: ["project_id", "entry_id"],
      },
      {
        name: "attention_events",
        columns: "event_id project_id entry_id owner_plugin_uuid type subject_type subject_id at".split(" "),
        keys: ["event_id"],
      },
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
    // A revision never goes back. Adopting different content moves past the local revision, so an editor holding what was shown before
    // cannot overwrite the adopted branch; the same content coming back keeps its revision, so the person's handling of it still holds.
    restore(rows, local) {
      const previous = new Map(local.attention_entries!.map((row) => [row.entry_id, row]));
      return {
        ...rows,
        attention_entries: rows.attention_entries!.map((row) => {
          const old = previous.get(row.entry_id);
          if (!old) return row;
          const same = Object.keys(row).every((column) => column === "revision" || row[column] === old[column]);
          const revision = Math.max(Number(row.revision), Number(old.revision) + (same ? 0 : 1));
          if (!Number.isSafeInteger(revision)) invalid();
          return { ...row, revision };
        }),
      };
    },
  };
}

/** The shared table names no declaration, so a row stands for its own kind and reason; everything else is the owner's one check. */
const selfDeclared = (row: { readonly subject_type?: unknown; readonly reason?: unknown }): PluginAttentionDeclaration => ({
  subjects: [{ type: row.subject_type as string, object_kind: String(row.subject_type), reasons: [{ id: row.reason as string }] }],
});

function validate(rows: ProjectReplicaRows, projectId: string, portable?: (value: unknown, maximumBytes: number) => void): void {
  portable?.(rows, 512 * 1024);
  const unique = new Set<string>();
  for (const row of rows.attention_entries!) {
    if (row.project_id !== projectId || !isAttentionId(row.owner_plugin_uuid) || "problem" in checkAttentionEntry(row, selfDeclared(row))) invalid();
    const key = JSON.stringify([row.owner_plugin_uuid, row.subject_type, row.subject_id, row.reason]);
    if (unique.has(key)) invalid();
    unique.add(key);
  }
  const events = ["created", ...statuses, "deleted"].map((status) => `attention_entry.${status}`);
  for (const row of rows.attention_events!) {
    if (
      row.project_id !== projectId
      || !isAttentionId(row.event_id)
      || !isAttentionId(row.entry_id)
      || !isAttentionId(row.owner_plugin_uuid)
      || !isAttentionName(row.subject_type)
      || !isAttentionId(row.subject_id)
      || !events.includes(String(row.type))
      || !date(row.at)
    ) {
      invalid();
    }
  }
  for (const row of rows.attention_dispositions!) {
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
  throw attentionErrors.invalid_reference("注意事项同步的身份、状态、引用或历史无效");
}

/** An entry of the platform's table as the shape check sees it: an owner, a reference and a reason, never a copy of the object. */
export function assertAttentionEntryShape(entry: AttentionEntryRecord): void {
  if (!isAttentionId(entry.owner_plugin_uuid)) throw attentionErrors.invalid_reference("Attention 对象必须有明确的主人");
  const checked = checkAttentionEntry(entry, selfDeclared(entry));
  if ("problem" in checked) throw attentionErrors.invalid_reference(`Inbox Entry ${checked.problem}`);
}
