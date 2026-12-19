import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { artifactSubjectId, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { WORKSPACE_FILE_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { materialsActions, type MaterialRef, type MaterialsReadResult } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { assertMaterialRef } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { ActionError, defineErrorCodes, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { AGENT_INLINE_PICKS_MAX, AGENT_PICK_HEAD_CHARS, AGENT_PICK_TEXT_CHARS, AGENT_PICKED_MATERIALS_MAX, agentPickedMaterialKey, type AgentPickedMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentInputMaterial } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { knowledgeActions } from "@molis-ai/molis-work-contracts/services/knowledge";
import { codingRefusalText, codingText } from "./words.js";

const codingMaterialErrors = defineErrorCodes("coding", { material_unreadable: "invalid" });

/**
 * What the person brought into the next round (specs/project-knowledge PMAT-18, materials-ui-contract §2): pieces chosen in the
 * shared picker, each by its exact reference. A round sends them as they are (`AgentStartInput.materials`) and the Host reads each one
 * as the round starts. Coding reads them itself only to check them before a write of its own that carries them (a queued round, a
 * delegation, an accepted delivery), and for a live supplement.
 */
export type CodingPickedMaterial = AgentPickedMaterial;
export type CodingMaterial = CodingPickedMaterial;

/** The key the Host names a pick by in its refusal too (`AgentUnreadableMaterial.key`). */
export const codingMaterialKey = (material: CodingMaterial) => agentPickedMaterialKey(material.ref);
const materialKey = codingMaterialKey;
const subjectOf = (material: CodingMaterial) => material.ref.subject;

/** Only exact material references (`{ ref, title }`) are accepted. */
export function materialSelection(value: unknown): CodingMaterial[] {
  if (!Array.isArray(value) || value.length > AGENT_PICKED_MATERIALS_MAX) throw new ActionError("actions.input_invalid", "Invalid material selection or count",
    { text_key: "coding.error.material-limit", text_args: { max: AGENT_PICKED_MATERIALS_MAX } });
  const picks = value.map((item): CodingMaterial => {
    if (!item || typeof item !== "object" || typeof item.title !== "string") throw new ActionError("actions.input_invalid", "Invalid material reference", { text_key: "coding.error.material-invalid" });
    try { assertMaterialRef(item.ref); } catch { throw new ActionError("actions.input_invalid", "Invalid material reference", { text_key: "coding.error.material-invalid" }); }
    const ref: MaterialRef = item.ref;
    return { ref, title: item.title.trim() || (ref.subject.kind === "artifact" ? codingText("coding.turn.material") : ref.subject.id) };
  });
  if (new Set(picks.map(materialKey)).size !== picks.length) throw new ActionError("actions.input_invalid", "Duplicate material selection", { text_key: "coding.error.material-duplicate" });
  return picks;
}

/** An exact fixed version a request names (a change set's expected version). */
export function artifactReferenceOf(value: unknown): ArtifactReference {
  const item = value as Partial<ArtifactReference> | null;
  if (!isUuid(item?.version_uuid)) throw new ActionError("actions.input_invalid", "Invalid material version UUID", { text_key: "common.error.invalid" });
  return { version_uuid: item.version_uuid };
}

export function savedMaterials(context: PluginStartContext, sessionId: string): CodingMaterial[] {
  const value = context.services?.storage?.get(`materials:${sessionId}`);
  return typeof value === "string" ? materialSelection(JSON.parse(value)) : [];
}

/** The 成果 version a material is, when it is one; null for anything else (a live piece, a quote or a snapshot of a folder file). */
export const materialArtifact = (material: CodingMaterial): ArtifactReference | null => material.ref.pin.mode === "fixed" ? material.ref.pin.version : null;

/** A 成果 version as a material, by its exact reference. */
export const artifactMaterial = (version: ArtifactReference, title: string): CodingPickedMaterial =>
  ({ ref: { subject: { kind: "artifact", id: artifactSubjectId(version) }, pin: { mode: "fixed", version } }, title });

type Control = Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">;

export interface CodingFailedMaterial {
  index: number;
  key: string;
  title: string;
  reason: string;
  failure_kind?: "not_found" | "forbidden" | "unavailable";
  error_code?: string;
  version_uuid?: string;
}

function classifyMaterialReadError(error: unknown): { failure_kind: "not_found" | "forbidden" | "unavailable"; error_code?: string; reason: string } {
  const rec = error && typeof error === "object" ? error as { code?: unknown; kind?: unknown; category?: unknown } : null;
  const code = typeof rec?.code === "string" ? rec.code : undefined;
  const kind = typeof rec?.kind === "string" ? rec.kind : typeof rec?.category === "string" ? rec.category : "";
  if (kind === "forbidden" || code === "actions.forbidden" || code === "actions.plugin_permission" || code === "knowledge.scope" || code === "knowledge.excluded") {
    return { failure_kind: "forbidden", ...(code ? { error_code: code } : {}), reason: codingText("coding.material.reason.forbidden") };
  }
  if (kind === "not_found" || code === "actions.missing" || code === "knowledge.unknown" || code?.endsWith(".not_found")) {
    return { failure_kind: "not_found", ...(code ? { error_code: code } : {}), reason: codingText("coding.material.reason.deleted") };
  }
  return { failure_kind: "unavailable", ...(code ? { error_code: code } : {}), reason: codingRefusalText(error, "coding.material.status.unreadable") };
}

/**
 * Each chosen material checked as it is now (`C12`, `C13`): an unreadable one stops the write with `coding.material_unreadable` and
 * structured `details.failed_materials`, so the person can remove the unreadable piece(s) without losing their draft or healthy picks.
 * The first `withText` are read with their text, as a round reads them (`AGENT_INLINE_PICKS_MAX`, `AGENT_PICK_TEXT_CHARS`); the rest
 * only by their head: `materials.read` head returns the current revision, and `knowledge.read` its first characters. Nothing read is kept
 * but each piece's reader and the revision it got.
 */
async function checkedMaterials(context: PluginStartContext, materials: readonly CodingMaterial[], withText: number, control?: Control): Promise<AgentInputMaterial[]> {
  const actions = context.services?.actions;
  if (materials.length && !actions) {
    throw codingMaterialErrors.material_unreadable("Project material service is missing", { key: "coding.error.material-service" }, {
      failed_materials: materials.map((material, index): CodingFailedMaterial => ({
        index,
        key: materialKey(material),
        title: material.title,
        reason: codingText("coding.error.material-service"),
        failure_kind: "unavailable",
      })),
    });
  }
  const checked: AgentInputMaterial[] = [];
  const failed: CodingFailedMaterial[] = [];
  for (let index = 0; index < materials.length; index += 1) {
    const material = materials[index]!;
    try {
      if (material.ref.subject.kind === WORKSPACE_FILE_SUBJECT_KIND || material.ref.pin.mode === "snapshot") {
        const read = await actions!.invoke(materialsActions.read, { ref: material.ref, mode: index < withText ? "text" : "head" }, control);
        assertMaterialUnchanged(read);
        checked.push({ via: "materials.read", ref: readRef(material.ref, read.read_revision), read_revision: read.read_revision });
      } else {
        const read = await actions!.invoke(knowledgeActions.read, { subject: subjectOf(material), max_chars: index < withText ? AGENT_PICK_TEXT_CHARS : AGENT_PICK_HEAD_CHARS }, control);
        checked.push({ via: "knowledge.read", ref: readRef(material.ref, read.revision), read_revision: read.revision });
      }
    } catch (error) {
      control?.signal?.throwIfAborted();
      const classified = classifyMaterialReadError(error);
      const fixed = materialArtifact(material);
      failed.push({
        index,
        key: materialKey(material),
        title: material.title,
        reason: classified.reason,
        failure_kind: classified.failure_kind,
        ...(classified.error_code ? { error_code: classified.error_code } : {}),
        ...(fixed ? { version_uuid: fixed.version_uuid } : {}),
      });
    }
  }
  if (failed.length) {
    const first = failed[0]!;
    const args = { title: first.title, reason: first.reason };
    throw codingMaterialErrors.material_unreadable("Selected materials could not be read", failed.length === 1
      ? { key: "coding.error.material-unreadable", args }
      : { key: "coding.error.materials-unreadable", args: { ...args, count: failed.length } }, { failed_materials: failed });
  }
  return checked;
}

/** A write that carries picks for a later round (a queued round, a delegation, an accepted delivery) checks them first, as that round will read them. */
export async function checkMaterials(context: PluginStartContext, materials: readonly CodingMaterial[], control?: Control): Promise<void> {
  await checkedMaterials(context, materials, AGENT_INLINE_PICKS_MAX, control);
}

/** A live supplement carries the checked references only. It does not expand the selection in the user's message. */
export async function resolveSupplementMaterials(context: PluginStartContext, materials: readonly CodingMaterial[], control: Control): Promise<AgentInputMaterial[]> {
  return checkedMaterials(context, materials, 0, control);
}

/** A live reference read before the round must still be the revision the person chose; a changed file stops here (`C13`). */
function assertMaterialUnchanged(read: MaterialsReadResult): void {
  if (read.ref.pin.mode === "current" && read.state === "changed") {
    throw new ActionError("actions.conflict", "Material changed before the round started", { text_key: "coding.error.material-changed" });
  }
}

/** What was read: a live reference names the revision it got; a fixed one stays as it was. */
const readRef = (ref: MaterialRef, revision: string): MaterialRef => ref.pin.mode === "current" ? { ...ref, pin: { mode: "current", read_revision: revision } } : ref;
