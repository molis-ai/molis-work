import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { PluginFixedVersion, PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { PAGES_ARTIFACT_SCHEMA_VERSION, PAGES_ARTIFACT_TYPE_ID, type PagesRecord } from "./contract.js";
import { pagesContentOf, type PagesFixedContent } from "./fixed-content.js";
import { PAGES_SUBJECT_KIND } from "./actions.js";
import { normalizeGoalId, type PagesStores } from "./store.js";

export interface PagesPinResult {
  readonly document: PagesRecord;
  readonly artifact: ArtifactReference;
  /** The version's number on the document, for display. */
  readonly ordinal: number;
  /** True when nothing had changed since the newest version, which is answered again instead of keeping the same content twice. */
  readonly recovered: boolean;
}

/**
 * Fixes a document as it reads now (batch 111): Pages reads it, `services.fixedVersions` keeps the version (bytes first, its record second)
 * and tells the 成果库. The document's own row is never written for the pin. Handing it to a Goal (`goalId`) is excluded from the fixed
 * content and is saved only after `fixed.fix` commits, so a failed, cancelled or revoked fix never leaves `goal_id` dirty.
 */
/** The document's fixed content without room-local collab checkpoint metadata. */
export function fixedPagesContent(record: Pick<PagesRecord, "title" | "body">): PagesFixedContent {
  const { room_checkpoint: _room, ...body } = record.body;
  return { title: record.title, body };
}

export async function promotePagesDocument(stores: PagesStores, fixed: PluginFixedVersionsClient, id: string, caller: ActionExecutionContext,
  goalId?: string): Promise<PagesPinResult> {
  const goal = goalId === undefined ? undefined : normalizeGoalId(goalId);
  const current = stores.read(store => store.get(id));
  // Where this device stands in a shared room is not what the document says: kept, the same text would pin again each time someone typed.
  const content = fixedPagesContent(current);
  const pinned = await fixed.fix({ object_kind: PAGES_SUBJECT_KIND, object_id: id, artifact_type_id: PAGES_ARTIFACT_TYPE_ID,
    schema_version: PAGES_ARTIFACT_SCHEMA_VERSION, title: current.title, content: { json: content }, source_revision: String(current.version) });
  // Attach goal_id only after the fixed version commits so a failed/cancelled/revoked fix leaves the document untouched.
  const saved = goal !== undefined && current.goal_id !== goal
    ? await stores.write(caller, store => {
      const latest = store.get(id);
      return latest.goal_id === goal ? latest : store.update(id, { goal_id: goal });
    })
    : current;
  return { document: { ...saved, fixed_ordinal: pinned.version.ordinal }, artifact: { version_uuid: pinned.version.version_uuid },
    ordinal: pinned.version.ordinal, recovered: !pinned.created };
}

/** A version Pages fixed, read back whole; null when it is not one of this document's or is no Pages content. */
export async function readPagesFixedVersion(fixed: PluginFixedVersionsClient, id: string, versionUuid: string): Promise<PagesFixedContent | null> {
  const version = fixed.get(versionUuid);
  if (!version || version.object_kind !== PAGES_SUBJECT_KIND || version.object_id !== id || version.withdrawn_at !== null) return null;
  return pagesFixedContent(fixed, version);
}

export async function pagesFixedContent(fixed: PluginFixedVersionsClient, version: PluginFixedVersion): Promise<PagesFixedContent | null> {
  if (version.artifact_type_id !== PAGES_ARTIFACT_TYPE_ID || version.schema_version !== PAGES_ARTIFACT_SCHEMA_VERSION) return null;
  return pagesContentOf(await fixed.readJson(version.version_uuid, PAGES_ARTIFACT_TYPE_ID));
}
