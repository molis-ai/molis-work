import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { artifactSubjectId, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { parseWorkspaceFileSubjectId, WORKSPACE_FILE_SUBJECT_KIND, WORKSPACE_FOLDER_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { assertMaterialRef } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { AGENT_INLINE_PICKS_MAX, AGENT_PICK_CHANGED_POLICIES, AGENT_PICKED_MATERIALS_MAX, agentHostCapabilities as agent, agentPickedMaterialKey, type AgentPickedMaterial,
  type AgentUnreadableMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingData } from "./model-data.js";
import type { AgentInputMaterial } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { codingText } from "./words.js";

/**
 * What the person brought into the next round (specs/project-knowledge PMAT-18, materials-ui-contract §2): pieces chosen in the
 * shared picker, and files, folders and definitions named with @, each by its exact reference. A round sends them as they are
 * (`AgentStartInput.materials`) and the Host reads each one as the round starts: a `+` pick as the revision picked (C13), an `@` pick
 * as its file is when the round starts (`changed: "read-latest"`). Before a write of its own that carries them (a queued round, a
 * delegation, an accepted delivery) or a live supplement, Coding has the platform check them (`agent.materials.check`); it reads none itself.
 */
export type CodingPickedMaterial = AgentPickedMaterial;
export type CodingMaterial = CodingPickedMaterial;

/** The key the Host names a pick by in its refusal too (`AgentUnreadableMaterial.key`). */
export const codingMaterialKey = (material: CodingMaterial) => agentPickedMaterialKey(material.ref);
const materialKey = codingMaterialKey;

/** Only exact material references (`{ ref, title }`, and what a changed file does, `changed`, when the pick says) are accepted. */
export function materialSelection(value: unknown): CodingMaterial[] {
  if (!Array.isArray(value) || value.length > AGENT_PICKED_MATERIALS_MAX) throw new ActionError("actions.input_invalid", "Invalid material selection or count",
    { text_key: "coding.error.material-limit", text_args: { max: AGENT_PICKED_MATERIALS_MAX } });
  const picks = value.map((item): CodingMaterial => {
    if (!item || typeof item !== "object" || typeof item.title !== "string" || (item.changed !== undefined && !AGENT_PICK_CHANGED_POLICIES.includes(item.changed))) {
      throw new ActionError("actions.input_invalid", "Invalid material reference", { text_key: "coding.error.material-invalid" });
    }
    try { assertMaterialRef(item.ref); } catch { throw new ActionError("actions.input_invalid", "Invalid material reference", { text_key: "coding.error.material-invalid" }); }
    const ref: MaterialRef = item.ref;
    return { ref, title: item.title.trim() || (ref.subject.kind === "artifact" ? codingText("coding.turn.material") : ref.subject.id), ...(item.changed ? { changed: item.changed } : {}) };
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

/**
 * Picks Coding carries past this request, checked by the platform as Coding reads them (`agent.materials.check`): before a write of its
 * own that carries them for a later round (a queued round, a delegation, an accepted delivery), the first `inline` with their text as that
 * round will read them; for a live supplement, by their head (`inline` 0), which carries the references returned. An unreadable pick, a file
 * changed since it was picked among them (C13), is refused there with `agent.material_unreadable`. Nothing is asked for no picks.
 */
export async function checkPicks(context: PluginStartContext, materials: readonly CodingMaterial[], control: Control, inline = AGENT_INLINE_PICKS_MAX): Promise<AgentInputMaterial[]> {
  if (!materials.length) return [];
  return (await context.services!.actions!.invoke(agent.checkMaterials, { materials: [...materials], changed: "refuse", inline }, control)).materials;
}

/** An `@` pick of the workspace: a file, folder or definition named as it is when the round starts, which a round in a worktree reads there itself. */
export const workspaceMention = (material: CodingMaterial) => material.changed === "read-latest"
  && (material.ref.subject.kind === WORKSPACE_FILE_SUBJECT_KIND || material.ref.subject.kind === WORKSPACE_FOLDER_SUBJECT_KIND);

/**
 * A round in a worktree reads what was named with @ there itself: the linked folder's copy would be stale, and a worktree is outside the
 * materials service's folders. Those picks (`workspaceMention`) are left to the round (`own`); the rest the Host reads as ever (`read`).
 */
export function worktreeSplit(materials: readonly CodingMaterial[], inWorktree: boolean): { read: CodingMaterial[]; own: CodingMaterial[] } {
  return inWorktree ? { read: materials.filter(pick => !workspaceMention(pick)), own: materials.filter(workspaceMention) } : { read: [...materials], own: [] };
}

/** What a round in a worktree is told of the picks it reads there itself: each one's path in the folder (a folder with a trailing "/"), a definition's line and name. */
export function worktreeReads(own: readonly CodingMaterial[]): MaterialText {
  return codingData("mentions_read_in_worktree", { items: own.map(({ ref }) => {
    const path = parseWorkspaceFileSubjectId(ref.subject.id)?.path.join("/") ?? ref.subject.id;
    return { path: ref.subject.kind === WORKSPACE_FOLDER_SUBJECT_KIND ? `${path}/` : path, ...(ref.range?.line ? { line: ref.range.line } : {}),
      ...(ref.range?.anchor ? { name: ref.range.anchor } : {}) };
  }) });
}

/** A carried pick left out of a round, and why, as the platform named it (`AgentUnreadableMaterial.failure_kind`). */
export interface LeftOutPick { pick: CodingMaterial; failure_kind: AgentUnreadableMaterial["failure_kind"] }

/**
 * Picks an earlier round carries into this one (its @ picks, `replay.mentions`), checked as the round will read them but never required:
 * the platform's refusal (`agent.material_unreadable`) names the ones that cannot be read now, and those are left out, so going on or
 * redoing a round is never stopped by a file the round itself renamed, moved or deleted. Any other refusal stands.
 */
export async function checkCarried(context: PluginStartContext, materials: readonly CodingMaterial[], control: Control): Promise<{ kept: CodingMaterial[]; left: LeftOutPick[] }> {
  try {
    await checkPicks(context, materials, control, 0);
    return { kept: [...materials], left: [] };
  } catch (error) {
    const record = error && typeof error === "object" ? error as { code?: unknown; details?: { failed_materials?: unknown } } : undefined;
    const failed = record?.code === "agent.material_unreadable" && Array.isArray(record.details?.failed_materials) ? record.details.failed_materials as AgentUnreadableMaterial[] : null;
    if (!failed?.length) throw error;
    const why = new Map(failed.map(item => [item.index, item.failure_kind]));
    return { kept: materials.filter((_, index) => !why.has(index)), left: materials.flatMap((pick, index) => why.has(index) ? [{ pick, failure_kind: why.get(index)! }] : []) };
  }
}

/** What a round is told of the carried picks left out of it (`checkCarried`): each one's title, its key, and why it cannot be read now. */
export const leftOutMentions = (left: readonly LeftOutPick[]): MaterialText =>
  codingData("mentions_left_out", { items: left.map(({ pick, failure_kind }) => ({ title: pick.title, key: codingMaterialKey(pick), failure_kind })) });
