import { createHash, randomUUID } from "node:crypto";
import { uuidFromDigest } from "@molis-ai/molis-work-contracts/platform/uuid";
import {
  ActionError, bindActionHandler, bindArtifactContinue, bindArtifactPreview,
  defineArtifactCompareAction, defineArtifactContinueAction, defineArtifactPinAction, defineArtifactPreviewAction,
  isFixedArtifact,
  type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ArtifactCompareResult, type ArtifactContinueResult,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorKind } from "./errors.js";
import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";

/** Retries name the same project copy. Starting again from the library without a request id creates a new one. */
export function publishedCopyId(projectId: string | null, _versionUuid: string, requestId?: string): string {
  return requestId ? uuidFromDigest(createHash("sha256")
    .update(JSON.stringify([projectId, requestId])).digest("hex")) : randomUUID();
}

// Active in-flight claims only (deleted unconditionally in `finally` when active reaches 0), scoped per receipts client.
const activeCopyClaims = new WeakMap<object, Map<string, { readonly versionUuid: string; active: number }>>();

function claimBucket(receipts: object): Map<string, { readonly versionUuid: string; active: number }> {
  let bucket = activeCopyClaims.get(receipts);
  if (!bucket) activeCopyClaims.set(receipts, bucket = new Map());
  return bucket;
}

/**
 * Executes a continuation copy for `(projectId, requestId) -> versionUuid` backed by the persistent SQLite receipt store on `fixed`.
 * Reusing a `requestId` for a different `versionUuid` fails with 409 `actions.conflict` both concurrently and across restarts, while
 * keeping zero settled entries in memory.
 */
export async function runPublishedCopy<T>(
  receipts: Pick<PluginFixedVersionsClient, "getCopyReceipt" | "recordCopyReceipt">,
  input: { readonly projectId: string | null; readonly versionUuid: string; readonly requestId: string | undefined },
  save: (copyId: string) => Promise<T>,
): Promise<T> {
  const copyId = publishedCopyId(input.projectId, input.versionUuid, input.requestId);
  if (!input.requestId) return save(copyId);
  const prior = receipts.getCopyReceipt(input.requestId, input.projectId);
  if (prior) {
    if (prior.version_uuid !== input.versionUuid) {
      throw new ActionError("actions.conflict", "The copy request was already used for a different version", { text_key: "common.error.conflict" });
    }
    return save(prior.copy_id);
  }
  const bucket = claimBucket(receipts);
  const key = JSON.stringify([input.projectId ?? null, input.requestId]);
  let claim = bucket.get(key);
  if (claim) {
    if (claim.versionUuid !== input.versionUuid) {
      throw new ActionError("actions.conflict", "The copy request was already used for a different version", { text_key: "common.error.conflict" });
    }
    claim.active += 1;
  } else {
    claim = { versionUuid: input.versionUuid, active: 1 };
    bucket.set(key, claim);
  }
  try {
    const opened = await save(copyId);
    await receipts.recordCopyReceipt({
      request_id: input.requestId,
      version_uuid: input.versionUuid,
      copy_id: copyId,
      project_id: input.projectId,
    });
    return opened;
  } finally {
    claim.active -= 1;
    if (claim.active === 0 && bucket.get(key) === claim) bucket.delete(key);
  }
}

/** One JSON snapshot, shared by the pin and the comparison. Only the owner knows what belongs in it. */
export function definePublishedKind<T extends { title: string }>(spec: {
  kind: string;
  artifact_type_id: string;
  title: string;
  title_text: { key: string };
  read: readonly string[];
  write: readonly string[];
}) {
  const { kind, artifact_type_id: type, title, title_text, read, write } = spec;
  const schema = { artifact_type_id: type, schema_version: 1 };
  const pin = defineArtifactPinAction(type + ".pin", kind, title, [...read, "artifact:write"]);
  const preview = defineArtifactPreviewAction(type + ".preview", title, read);
  const compare = defineArtifactCompareAction(type + ".compare", title, read);
  const resume = defineArtifactContinueAction(type + ".continue", title, [...read, ...write], { item_kind: kind, artifact_types: [schema] });
  const actions: ActionDefinition[] = [pin, preview, compare, resume].map(definition => ({
    ...definition, action: { ...definition.action, scheduling: "concurrent",
      ...(definition === resume ? { invalidates: ["self", "search"] as const } : {}),
      ...(definition.operation === "command" ? { delegation: "confirmation-only" as const } : {}) },
  }));
  return {
    actions,
    produces: { ...schema, title, title_text, pin: { capability_id: pin.capability_id },
      preview: { capability_id: preview.capability_id }, compare: { capability_id: compare.capability_id } },
    push: { kind, pin_action: pin.capability_id, preview_action: preview.capability_id, continue_action: resume.capability_id },
    bind(fixed: Pick<PluginFixedVersionsClient, "fix" | "readJson" | "matchesJson" | "getCopyReceipt" | "recordCopyReceipt">, owner: {
      snapshot(id: string, caller: ActionExecutionContext): T | null | Promise<T | null>;
      sourceRevision?(snapshot: T): string;
      preview(snapshot: T): ReturnType<Parameters<typeof bindArtifactPreview>[2]>;
      save(snapshot: T, caller: ActionExecutionContext, copyId: string): Promise<ArtifactContinueResult["open"]>;
    }): ActionHandlerBinding[] {
      const readJson = (uuid: string) => fixed.readJson(uuid, type);
      return [
        bindActionHandler(pin, async ({ subject_id }, caller) => {
          const json = await owner.snapshot(subject_id, caller);
          if (!json) throw new ActionError("actions.missing", "Published original not found", { text_key: "common.error.published-original-missing" });
          const kept = await fixed.fix({ ...schema, object_kind: kind, object_id: subject_id,
            ...(owner.sourceRevision ? { source_revision: owner.sourceRevision(json) } : {}), title: json.title || title, content: { json } });
          return { artifact: { version_uuid: kept.ref.asset_uuid }, recovered: !kept.created };
        }),
        bindArtifactPreview(preview, type, (_, value) => owner.preview(value as T), readJson),
        bindActionHandler(compare, async ({ artifact }, caller): Promise<ArtifactCompareResult> => {
          if (artifact?.artifact_type_id !== type || artifact.origin?.kind !== "pinned" || !isFixedArtifact(artifact)) {
            throw new ActionError("actions.input_invalid", "Expected a fixed version of this type", { text_key: "common.error.output-type-mismatch" });
          }
          let current;
          try { current = await owner.snapshot(artifact.origin.subject.id, caller); }
          catch (error) {
            if (actionErrorKind(error) === "not_found") return { state: "missing" };
            throw error;
          }
          if (!current) return { state: "missing" };
          return { state: fixed.matchesJson(artifact.version_uuid, type, current) ? "same" : "changed" };
        }),
        bindArtifactContinue(resume, [type], async (artifact, caller, value, requestId) => {
          if (!isFixedArtifact(artifact)) throw new ActionError("actions.input_invalid", "Expected a fixed version", { text_key: "common.error.invalid" });
          return runPublishedCopy(fixed, { projectId: caller.project_id, versionUuid: artifact.version_uuid, requestId },
            copyId => owner.save(value as T, caller, copyId));
        }, readJson),
      ];
    },
  };
}
