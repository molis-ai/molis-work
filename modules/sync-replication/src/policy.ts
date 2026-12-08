import type { SpaceSyncPolicy } from "@molis-ai/molis-work-contracts/modules/sync-replication";
import { syncError } from "./sync-errors.js";
/** Wire validation only, not authorization or persistence. Known fields are read; any other field is ignored. */
export function parseSpaceSyncPolicy(input: unknown, expectedSpaceId: string): SpaceSyncPolicy {
  const value = object(input, ["spaceId", "revision", "selections"]);
  if (typeof value.spaceId !== "string" || !value.spaceId || value.spaceId !== expectedSpaceId) {
    throw syncError("scope", "同步配置不属于当前空间");
  }
  if (!Number.isSafeInteger(value.revision) || Number(value.revision) < 0
    || !Array.isArray(value.selections) || value.selections.length > 1000) invalid();
  const keys = new Set<string>();
  const selections = value.selections.map(item => {
    const row = object(item, ["plugin_uuid", "collection_id"]);
    const fields = ["plugin_uuid", "collection_id"] as const;
    for (const field of fields) if (typeof row[field] !== "string" || !row[field].trim() || row[field].length > 500 || row[field] !== row[field].trim()) invalid();
    if (row.cascade_children !== undefined && row.cascade_children !== true) invalid();
    // One selection per owner and collection.
    const key = JSON.stringify(fields.map(field => row[field]));
    if (keys.has(key)) invalid();
    keys.add(key);
    return Object.freeze({ plugin_uuid: row.plugin_uuid as string, collection_id: row.collection_id as string,
      ...(row.cascade_children === true ? { cascade_children: true as const } : {}) });
  });
  return Object.freeze({ spaceId: value.spaceId, revision: Number(value.revision), selections: Object.freeze(selections) });
}

/** Required fields must be present; fields this reader does not know are ignored, never interpreted. */
function object(value: unknown, required: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const record = value as Record<string, unknown>;
  if (required.some(key => !(key in record))) invalid();
  return record;
}
function invalid(): never { throw syncError("invalid", "同步配置格式不合法"); }
