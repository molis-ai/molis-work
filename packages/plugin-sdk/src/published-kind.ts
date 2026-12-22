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
    bind(fixed: Pick<PluginFixedVersionsClient, "fix" | "readJson" | "matchesJson">, owner: {
      snapshot(id: string, caller: ActionExecutionContext): T | null | Promise<T | null>;
      sourceRevision?(snapshot: T): string;
      preview(snapshot: T): ReturnType<Parameters<typeof bindArtifactPreview>[2]>;
      save(snapshot: T, caller: ActionExecutionContext, copyId: string): Promise<ArtifactContinueResult["open"]>;
    }): ActionHandlerBinding[] {
      const readJson = (uuid: string) => fixed.readJson(uuid, type);
      // Track request_id -> version_uuid per bind instance so reusing a request_id for another version fails with 409 (matching dataset/form).
      const requests = new Map<string, { readonly versionUuid: string; active: number; settled: boolean }>();
      return [
        bindActionHandler(pin, async ({ subject_id }, caller) => {
          const json = await owner.snapshot(subject_id, caller);
          if (!json) throw new ActionError("actions.missing", "Published original not found", { text_key: "common.error.published-original-missing" });
          const kept = await fixed.fix({ ...schema, object_kind: kind, object_id: subject_id,
            ...(owner.sourceRevision ? { source_revision: owner.sourceRevision(json) } : {}), title: json.title || title, content: { json } });
          return { artifact: { version_uuid: kept.ref.asset_uuid }, ordinal: kept.version.ordinal, recovered: !kept.created };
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
          const copyId = publishedCopyId(caller.project_id, artifact.version_uuid, requestId);
          if (!requestId) return owner.save(value as T, caller, copyId);
          const key = JSON.stringify([caller.project_id ?? null, requestId]);
          let claim = requests.get(key);
          if (claim) {
            if (claim.versionUuid !== artifact.version_uuid) {
              throw new ActionError("actions.conflict", "The copy request was already used for a different version", { text_key: "common.error.conflict" });
            }
            claim.active += 1;
          } else {
            claim = { versionUuid: artifact.version_uuid, active: 1, settled: false };
            requests.set(key, claim);
          }
          try {
            const opened = await owner.save(value as T, caller, copyId);
            claim.settled = true;
            return opened;
          } finally {
            claim.active -= 1;
            if (!claim.settled && claim.active === 0 && requests.get(key) === claim) requests.delete(key);
          }
        }, readJson),
      ];
    },
  };
}
