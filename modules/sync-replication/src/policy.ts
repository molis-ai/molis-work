import { SYNC_POLICY_ID_BYTES, SYNC_POLICY_MAX_SELECTIONS, type SpaceSyncPolicy } from "@molis-ai/molis-work-contracts/modules/sync-replication";
import { splitFields } from "@molis-ai/molis-work-plugin-sdk";
import { syncNamespace } from "./namespace.js";
import { syncError } from "./sync-errors.js";

const POLICY_KEYS = ["spaceId", "revision", "selections"] as const;
const SELECTION_KEYS = ["plugin_uuid", "collection_id", "cascade_children"] as const;

/** Wire validation with unknown fields preserved verbatim for round-trip caching & save (P1-09 / Decision 105). */
export function preserveSpaceSyncPolicy(input: unknown, expectedSpaceId: string): { policy: SpaceSyncPolicy; wire: Record<string, unknown> } {
  const { fields: value, rest: topRest } = splitFields(input, POLICY_KEYS, invalid);
  if (!("spaceId" in value) || !("revision" in value) || !("selections" in value)) invalid();
  if (typeof value.spaceId !== "string" || !value.spaceId || value.spaceId !== expectedSpaceId) {
    throw syncError("scope", "sync.policy_space_mismatch");
  }
  if (!Number.isSafeInteger(value.revision) || Number(value.revision) < 0
    || !Array.isArray(value.selections) || value.selections.length > SYNC_POLICY_MAX_SELECTIONS) invalid();
  const keys = new Set<string>();
  const wireSelections: Record<string, unknown>[] = [];
  const selections = value.selections.map(item => {
    const { fields: row, rest: itemRest } = splitFields(item, SELECTION_KEYS, invalid);
    const fields = ["plugin_uuid", "collection_id"] as const;
    for (const field of fields) if (typeof row[field] !== "string" || !row[field].trim() || Buffer.byteLength(row[field], "utf8") > SYNC_POLICY_ID_BYTES || row[field] !== row[field].trim()) invalid();
    if (row.cascade_children !== undefined && row.cascade_children !== true) invalid();
    // One selection per owner and collection.
    const key = JSON.stringify(fields.map(field => row[field]));
    if (keys.has(key)) invalid();
    keys.add(key);
    const known = Object.freeze({
      plugin_uuid: row.plugin_uuid as string,
      collection_id: row.collection_id as string,
      ...(row.cascade_children === true ? { cascade_children: true as const } : {}),
    });
    wireSelections.push({ ...itemRest, ...known });
    return known;
  });
  const policy = Object.freeze({ spaceId: value.spaceId, revision: Number(value.revision), selections: Object.freeze(selections) });
  const wire: Record<string, unknown> = { ...topRest, spaceId: policy.spaceId, revision: policy.revision, selections: wireSelections };
  return { policy, wire };
}

/**
 * Rebuilds a `PUT /v1/policy` body from validated host-declared selections while preserving any unknown
 * top-level or per-selection fields from the previously cached server policy and the caller's input.
 * Known fields (`plugin_uuid`, `collection_id`, `cascade_children`) always come from host registrations / cached policy.
 */
export function buildSpaceSyncPolicyWire(
  known: SpaceSyncPolicy,
  rawInput: unknown,
  previousRaw?: unknown,
): Record<string, unknown> {
  const prevTop = previousRaw && typeof previousRaw === "object" && !Array.isArray(previousRaw)
    ? splitFields(previousRaw, POLICY_KEYS, invalid)
    : undefined;
  const inTop = rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)
    ? splitFields(rawInput, POLICY_KEYS, invalid)
    : undefined;
  const prevSelByNs = new Map<string, Record<string, unknown>>();
  if (Array.isArray(prevTop?.fields.selections)) {
    for (const item of prevTop.fields.selections) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const { fields: row, rest } = splitFields(item, SELECTION_KEYS, invalid);
      if (typeof row.plugin_uuid === "string" && typeof row.collection_id === "string") {
        prevSelByNs.set(syncNamespace({ plugin_uuid: row.plugin_uuid, collection_id: row.collection_id }), rest);
      }
    }
  }
  const inSelByNs = new Map<string, Record<string, unknown>>();
  if (Array.isArray(inTop?.fields.selections)) {
    for (const item of inTop.fields.selections) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const { fields: row, rest } = splitFields(item, SELECTION_KEYS, invalid);
      if (typeof row.plugin_uuid === "string" && typeof row.collection_id === "string") {
        inSelByNs.set(syncNamespace({ plugin_uuid: row.plugin_uuid, collection_id: row.collection_id }), rest);
      }
    }
  }
  const selections = known.selections.map(selection => {
    const ns = syncNamespace(selection);
    return {
      ...(prevSelByNs.get(ns) ?? {}),
      ...(inSelByNs.get(ns) ?? {}),
      plugin_uuid: selection.plugin_uuid,
      collection_id: selection.collection_id,
      ...(selection.cascade_children === true ? { cascade_children: true as const } : {}),
    };
  });
  return {
    ...(prevTop?.rest ?? {}),
    ...(inTop?.rest ?? {}),
    spaceId: known.spaceId,
    revision: known.revision,
    selections,
  };
}

/** Wire validation only, not authorization or persistence. Known fields are read; any other field is ignored. */
export function parseSpaceSyncPolicy(input: unknown, expectedSpaceId: string): SpaceSyncPolicy {
  return preserveSpaceSyncPolicy(input, expectedSpaceId).policy;
}

function invalid(): never { throw syncError("invalid", "sync.policy_invalid"); }
