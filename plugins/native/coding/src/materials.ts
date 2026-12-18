import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { artifactSubjectId, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { WORKSPACE_FILE_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { materialsActions, type MaterialRef, type MaterialsReadResult } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { assertMaterialRef } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { ActionError, defineErrorCodes, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { AGENT_TEXT_MATERIAL_ID_CHARS, planTextMaterial, type AgentMaterialChecklistItem, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { knowledgeActions, type KnowledgeReadResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import { codingData } from "./model-data.js";
import type { MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { createHash } from "node:crypto";
import { citationHeader, citationPrefix, citationSource } from "@molis-ai/molis-work-plugin-sdk/ui";
import { codingRefusalText, codingText } from "./words.js";

const codingMaterialErrors = defineErrorCodes("coding", { material_unreadable: "invalid" });

/**
 * What the person brought into the next round (specs/project-knowledge PMAT-18, materials-ui-contract §2): pieces chosen in the
 * shared picker, each by its exact reference. A file of the project's folders, a quote or a snapshot is read through the platform's
 * materials service (`materials.read`); any other piece through `knowledge.read`, so its owner answers with the text as it is. A live
 * reference is read again when the round starts and the round keeps the revision it actually got; a fixed version or a quote is read
 * as that exact version.
 */
export interface CodingPickedMaterial { ref: MaterialRef; title: string }
export type CodingMaterial = CodingPickedMaterial;

export const CODING_MATERIALS_MAX = 200;
export const CODING_INLINE_MATERIALS_MAX = 30;
/** One material's text: the envelope around it stays under the runtime's 20,000 for a text resource. */
const MATERIAL_TEXT_CHARS = 12_000;
export const codingMaterialKey = (material: CodingMaterial) =>
  JSON.stringify([material.ref.subject.kind, material.ref.subject.id, material.ref.pin, material.ref.range ?? null]);
const materialKey = codingMaterialKey;
const subjectOf = (material: CodingMaterial) => material.ref.subject;

/** Only exact material references (`{ ref, title }`) are accepted. */
export function materialSelection(value: unknown): CodingMaterial[] {
  if (!Array.isArray(value) || value.length > CODING_MATERIALS_MAX) throw new ActionError("actions.input_invalid", "Invalid material selection or count",
    { text_key: "coding.error.material-limit", text_args: { max: CODING_MATERIALS_MAX } });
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

/**
 * A material this round's answer may cite (91-4 CUI-11): the address the round gave it, and how many lines of its text the model
 * was given. The page turns a link to one of those lines into a marker; the address grants nothing.
 */
export interface CodingCitation { readonly material_id: string; readonly anchor: string; readonly lines: number }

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
 * Each material's text for this round (`C12..C14`, `spec.md:342`):
 * - Every chosen material is verified before the round starts. Unreadable pieces stop the round with `coding.material_unreadable`
 *   and structured `details.failed_materials` so the person can remove the unreadable piece(s) without losing their draft or healthy picks.
 * - Up to `CODING_INLINE_MATERIALS_MAX` (30) pieces travel inline (clipped at `MATERIAL_TEXT_CHARS` with a continuation pointer);
 *   pieces `31..N` travel as one structured on-demand directory resource with pinned `read_revision`s so mid-round `knowledge.read`
 *   still enforces single-revision consistency (`C13`, `C14`).
 */
async function resolveMaterialEntries(context: PluginStartContext, materials: readonly CodingMaterial[], inlineCount: number, control?: Control, prefix?: string) {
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
  const resolved: Array<{
    material: CodingMaterial;
    inline?: AgentTextMaterial;
    citation?: CodingCitation;
    overflow?: DirectoryEntry;
  }> = [];
  const failed: CodingFailedMaterial[] = [];
  for (let index = 0; index < materials.length; index += 1) {
    const material = materials[index]!;
    try {
      // Only the first 30 travel with their text (`C14`). A material after them is checked without reading its body:
      // `materials.read` head returns the current revision, and `knowledge.read` asks only for the first 200 characters. A body is
      // read when the model actually continues reading it through the pointer in the directory.
      if (index < inlineCount) {
        // Its place in what the person chose names it in this answer (SDK `citationSource`).
        const cite = prefix ? (text: string) => citationSource(prefix, index + 1, text) : undefined;
        if (material.ref.subject.kind === WORKSPACE_FILE_SUBJECT_KIND || material.ref.pin.mode === "snapshot") {
          const read = await actions!.invoke(materialsActions.read, { ref: material.ref, mode: "text" }, control);
          assertMaterialUnchanged(read);
          resolved.push({ material, ...fromMaterials(material, read, cite) });
        } else {
          const read = await actions!.invoke(knowledgeActions.read, { subject: subjectOf(material), max_chars: MATERIAL_TEXT_CHARS }, control);
          resolved.push({ material, ...fromKnowledge(material, read, cite) });
        }
      } else if (material.ref.subject.kind === WORKSPACE_FILE_SUBJECT_KIND || material.ref.pin.mode === "snapshot") {
        const read = await actions!.invoke(materialsActions.read, { ref: material.ref, mode: "head" }, control);
        assertMaterialUnchanged(read);
        resolved.push({ material, overflow: overflowFromMaterials(material, read) });
      } else {
        const read = await actions!.invoke(knowledgeActions.read, { subject: subjectOf(material), max_chars: 200 }, control);
        resolved.push({ material, overflow: overflowFromKnowledge(material, read) });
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
  return resolved;
}

/** A live supplement carries the checked references only. It does not expand the selection in the user's message. */
export async function resolveSupplementMaterials(context: PluginStartContext, materials: readonly CodingMaterial[], control: Control): Promise<import("@molis-ai/molis-work-contracts/services/agent-inputs").AgentInputMaterial[]> {
  const checked = await resolveMaterialEntries(context, materials, 0, control);
  return checked.map(({ material, overflow }) => ({
    via: material.ref.subject.kind === WORKSPACE_FILE_SUBJECT_KIND || material.ref.pin.mode === "snapshot" ? "materials.read" : "knowledge.read",
    ref: overflow!.material_ref!,
    read_revision: overflow!.read_revision!,
  }));
}

export async function resolveMaterials(context: PluginStartContext, materials: readonly CodingMaterial[], control?: Control): Promise<AgentTextMaterial[]> {
  return (await resolveRoundMaterials(context, materials, control)).materials;
}

/** The materials a round starts with, each one that travels with its text given an address its answer may cite. */
export async function resolveCitedMaterials(context: PluginStartContext, materials: readonly CodingMaterial[], control?: Control) {
  return resolveRoundMaterials(context, materials, control, citationPrefix());
}

async function resolveRoundMaterials(context: PluginStartContext, materials: readonly CodingMaterial[], control?: Control, prefix?: string): Promise<{ materials: AgentTextMaterial[]; citations: CodingCitation[] }> {
  const resolved = await resolveMaterialEntries(context, materials, CODING_INLINE_MATERIALS_MAX, control, prefix);
  const citations = resolved.flatMap(entry => entry.citation ? [entry.citation] : []);
  if (materials.length <= CODING_INLINE_MATERIALS_MAX) {
    return { materials: resolved.map(entry => entry.inline!).filter(Boolean), citations };
  }
  const inlined = resolved.slice(0, CODING_INLINE_MATERIALS_MAX).map(entry => entry.inline!);
  const rest = resolved.slice(CODING_INLINE_MATERIALS_MAX).map(entry => entry.overflow!);
  const items = rest.map(({ title, pointer }) => ({ title, ...pointer }));
  const overflowResource = planTextMaterial({
    material_id: `coding-materials-overflow@${rest.length}`,
    title: "Selected materials on demand",
    ...codingData("selected_materials", { total: materials.length, inline: inlined.length, items }),
    delivery: "on-demand",
    overflow_materials: rest.map(({ pointer: _pointer, ...item }) => item),
  });
  return { materials: [...inlined, overflowResource], citations };
}

type DirectoryEntry = AgentMaterialChecklistItem & { pointer: {
  capability_id: string;
  input: { ref: MaterialRef; mode: "text" } | { subject: KnowledgeReadResponse["subject"] | string; expected_revision: string };
} };

/**
 * A cited material read again when the person opens it (CUI-11): the revision the round read, with the permission held now. A changed
 * original or a read refused today says why instead of showing text, so no excerpt outlives the access or the lines the answer named.
 */
export async function readCitedSource(context: PluginStartContext, ref: MaterialRef, revision: string, control?: Control): Promise<{ text: string; truncated: boolean } | { problem: string }> {
  const actions = context.services?.actions;
  if (!actions) return { problem: codingText("coding.error.material-service") };
  try {
    if (ref.subject.kind === WORKSPACE_FILE_SUBJECT_KIND || ref.pin.mode === "snapshot") {
      const read = await actions.invoke(materialsActions.read, { ref, mode: "text" }, control);
      if (read.state === "changed") return { problem: codingText("coding.citation.changed") };
      return read.text === undefined ? { problem: codingText("coding.material.status.unreadable") } : { text: read.text, truncated: Boolean(read.window?.next_cursor) };
    }
    // As much as the round read of it: an answer cites no further. The rest is said to be there, never dropped silently.
    const read = await actions.invoke(knowledgeActions.read, { subject: ref.subject, max_chars: MATERIAL_TEXT_CHARS, expected_revision: revision }, control);
    return { text: read.text, truncated: read.remaining > 0 || Boolean(read.owner_truncated) };
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "knowledge.revision_changed") return { problem: codingText("coding.citation.changed") };
    return { problem: classifyMaterialReadError(error).reason };
  }
}

/** A live reference read before the round must still be the revision the person chose; a changed file stops here (`C13`). */
function assertMaterialUnchanged(read: MaterialsReadResult): void {
  if (read.ref.pin.mode === "current" && read.state === "changed") {
    throw new ActionError("actions.conflict", "Material changed before the round started", { text_key: "coding.error.material-changed" });
  }
}

function overflowFromMaterials(material: CodingPickedMaterial, read: MaterialsReadResult): DirectoryEntry {
  const fixed = materialArtifact(material);
  return {
    material_id: frozenMaterialId(material, read.read_revision),
    title: read.title || material.title,
    material_ref: readRef(material.ref, read.read_revision),
    ...(fixed ? { source_version_uuid: fixed.version_uuid } : {}),
    read_revision: read.read_revision,
    delivery: "on-demand",
    pointer: { capability_id: materialsActions.read.capability_id, input: { ref: readRef(material.ref, read.read_revision), mode: "text" } },
  };
}

function overflowFromKnowledge(material: CodingMaterial, read: KnowledgeReadResponse): DirectoryEntry {
  const fixed = materialArtifact(material), totalChars = read.text.length + Math.max(0, read.remaining);
  return {
    material_id: frozenMaterialId(material, read.revision),
    title: read.title || material.title,
    material_ref: readRef(material.ref, read.revision),
    ...(fixed ? { source_version_uuid: fixed.version_uuid } : {}),
    read_revision: read.revision,
    delivery: "on-demand",
    total_chars: totalChars,
    pointer: { capability_id: knowledgeActions.read.capability_id, input: { subject: read.ref ?? read.subject, expected_revision: read.revision } },
  };
}

/** What this round read: a live reference names the revision it got; a fixed one stays as it was. */
const readRef = (ref: MaterialRef, revision: string): MaterialRef => ref.pin.mode === "current" ? { ...ref, pin: { mode: "current", read_revision: revision } } : ref;

/** A material's citation address for the text the model is given; an empty text has no line to cite. */
type Cite = ((text: string) => ReturnType<typeof citationSource>) | undefined;
const citeOf = (cite: Cite, text: string) => cite && text ? cite(text) : undefined;

function fromMaterials(material: CodingPickedMaterial, read: MaterialsReadResult, cite?: Cite): { inline: AgentTextMaterial; citation?: CodingCitation } {
  const text = read.text ?? "";
  const clipped = Boolean(read.window?.next_cursor || read.window?.start || text.length > MATERIAL_TEXT_CHARS);
  const slice = cutHead(text, MATERIAL_TEXT_CHARS);
  const title = read.title || material.title;
  const pinnedRef = readRef(material.ref, read.read_revision);
  const cited = citeOf(cite, slice);
  const body = codingData(materialsActions.read.capability_id, { ref: pinnedRef, revision: read.read_revision, text: slice,
    ...(cited ? { cite: citationHeader(cited) } : {}),
    ...(read.selection ? { selection: read.selection } : {}), ...(read.window ? { window: read.window } : {}), clipped,
    ...(clipped ? { next: { ref: pinnedRef, mode: "text",
      ...(slice.length === text.length && read.window?.next_cursor ? { cursor: read.window.next_cursor } : {}) } } : {}) });
  const inline = envelope(material, title, read.read_revision, body, {
    delivery: clipped ? "clipped" : "full",
    total_chars: text.length,
    delivered_chars: slice.length,
  });
  return { inline, ...(cited ? { citation: { material_id: inline.material_id, ...cited } } : {}) };
}

function fromKnowledge(material: CodingMaterial, read: KnowledgeReadResponse, cite?: Cite): { inline: AgentTextMaterial; citation?: CodingCitation } {
  const clipped = read.remaining > 0 || Boolean(read.owner_truncated);
  const totalChars = read.text.length + Math.max(0, read.remaining);
  const title = read.title || material.title;
  const cited = citeOf(cite, read.text);
  const body = codingData(knowledgeActions.read.capability_id, { subject: read.ref ?? read.subject, revision: read.revision, text: read.text,
    ...(cited ? { cite: citationHeader(cited) } : {}),
    ...(clipped ? { remaining: read.remaining, owner_truncated: read.owner_truncated,
      next: { subject: read.ref ?? read.subject, expected_revision: read.revision, offset: read.end } } : {}) });
  const inline = envelope(material, title, read.revision, body, {
    delivery: clipped ? "clipped" : "full",
    total_chars: totalChars,
    delivered_chars: read.text.length,
  });
  return { inline, ...(cited ? { citation: { material_id: inline.material_id, ...cited } } : {}) };
}

function frozenMaterialId(material: CodingPickedMaterial | CodingMaterial, revision: string): string {
  const subject = subjectOf(material);
  const id = `${subject.kind}:${subject.id}@${revision}`;
  // A range or snapshot has its own identity. Hash the complete reference when the readable ID
  // is ambiguous or exceeds the round reader's ID limit, so distinct revisions stay distinct.
  if (material.ref.range || material.ref.pin.mode === "snapshot" || revision.includes("@") || id.length > AGENT_TEXT_MATERIAL_ID_CHARS) {
    return createHash("sha256").update(JSON.stringify([codingMaterialKey(material), revision])).digest("hex");
  }
  return id;
}

function envelope(
  material: CodingMaterial,
  title: string,
  revision: string,
  body: MaterialText,
  meta: { delivery: "full" | "clipped"; total_chars: number; delivered_chars: number },
): AgentTextMaterial {
  const fixed = materialArtifact(material), subject = subjectOf(material);
  const plain: AgentTextMaterial = {
    material_id: frozenMaterialId(material, revision),
    subject: { kind: subject.kind, id: subject.id },
    title, ...body, read_revision: revision,
    ...meta,
    material_ref: readRef(material.ref, revision),
  };
  const result: AgentTextMaterial = fixed ? { ...plain, source_version_uuid: fixed.version_uuid } : plain;
  // Same envelope and bound as the model-facing adapter.
  return planTextMaterial(result);
}
