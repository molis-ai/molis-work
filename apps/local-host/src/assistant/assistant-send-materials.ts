import type { ReadMaterial } from "./assistant-external-sessions.js";
import { assertMaterialRef } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { ActionError, type ActionSubject, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantMaterial, AssistantMethodSelection } from "@molis-ai/molis-work-contracts/services/assistant";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { KNOWLEDGE_PROVIDER_ID, knowledgeActions, type KnowledgeReadResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import { CONVERSATION_ATTACHMENT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/services/materials";
import { roleInput, type RoleInput } from "./assistant-action-schema.js";
import { assistantErrors } from "./assistant-errors.js";
import { SKILL_LIMITS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";

/** A search hit, or a piece of project knowledge (its kind and id, as the knowledge picker gives them). */
function pickedReference(value: unknown): AssistantMaterial["reference"] | null {
  if (value && typeof value === "object" && "material" in value) { assertMaterialRef(value.material); return { material: value.material }; }
  const given = (value && typeof value === "object" ? value : {}) as { hit_id?: unknown; subject?: { kind?: unknown; id?: unknown } };
  // search.open validates the complete opaque hit id. A prefix could identify a different hit.
  if (typeof given.hit_id === "string" && given.hit_id) return { hit_id: given.hit_id };
  const { kind, id } = given.subject ?? {};
  return typeof kind === "string" && kind && typeof id === "string" && id ? { subject: { kind, id } } : null;
}

const text = (item: unknown): item is string => typeof item === "string" && item.length > 0;
const skillSource = (source: SkillSelection["source"] | undefined): SkillSelection["source"] | null => source?.kind === "plugin" && text(source.plugin_id)
  ? { kind: "plugin", plugin_id: source.plugin_id } : null;

/**
 * What the person chose with “/”, kept to its locator fields: a Skill's exact `SkillSelection`, or a role's Plugin id and role id.
 * Their authority is established later against the catalog and the Plugins running in the scope.
 */
export function checkedMethodSelection(value: unknown): AssistantMethodSelection {
  const row = value as AssistantMethodSelection | undefined;
  if (row?.kind === "role") return checkedRoleSelection(row);
  const ref = row?.kind === "skill" ? row.ref : undefined, source = skillSource(ref?.source);
  if (!ref || !source || !text(ref.skill_id) || ref.skill_id.length > SKILL_LIMITS.skillIdChars || !text(ref.install_id)) throw assistantErrors.invalid("Invalid skill reference", { key: "common.error.invalid" });
  return { kind: "skill", ref: { source, skill_id: ref.skill_id, install_id: ref.install_id } };
}

/** A role's material by its Plugin id (the Plugin's `plugin_uuid`) and role id; nothing else names one. */
export function checkedRoleSelection(row: RoleInput): Extract<AssistantMethodSelection, { kind: "role" }> {
  if (!row || !text(row.plugin_id) || !text(row.role_id) || row.role_id.length > roleInput.properties.role_id.maxLength) throw assistantErrors.invalid("Incomplete role reference", { key: "common.error.invalid" });
  return { kind: "role", plugin_id: row.plugin_id, role_id: row.role_id };
}

/** The materials as the page sent them, each kept to its own shape and bounds; what only the Host may add is read later. */
export function checkMaterials(value: unknown, maxMaterials: number): AssistantMaterial[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw assistantErrors.invalid("Invalid materials list", { key: "common.error.invalid" });
  const nonImageCount = value.filter(item => !item || typeof item !== "object" || (item as { kind?: unknown }).kind !== "image").length;
  if (nonImageCount > maxMaterials) throw assistantErrors.invalid("Non-image material count exceeded", { key: "workbench.assistant.error.material-limit", args: { limit: maxMaterials } });
  return value.map((raw, index) => {
    const item = raw as AssistantMaterial;
    if (!item || typeof item !== "object" || !["selection", "object", "text", "file", "image", "capability", "method"].includes(item.kind)
      || typeof item.title !== "string" || typeof item.explicit !== "boolean" || item.text !== undefined && typeof item.text !== "string"
      || item.url !== undefined && !isWebAddress(item.url)) {
      throw assistantErrors.invalid("Invalid material payload", { key: "workbench.assistant.error.material-invalid", args: { index: index + 1 } });
    }
    const material_id = String(item.material_id || `m${index + 1}`);
    // A capability picked with “/”: only its exact identity travels to the model.
    // A method chosen with “/”: only its identity; the Host adds the registered body before the round.
    if (item.kind === "method") {
      return { material_id, kind: "method" as const, title: item.title, explicit: true, method: checkedMethodSelection(item.method) };
    }
    if (item.kind === "capability") {
      const cap = item.capability;
      if (!cap || !text(cap.capability_id) || !text(cap.provider_id) || typeof cap.title !== "string") {
        throw assistantErrors.invalid("Invalid material payload", { key: "workbench.assistant.error.material-invalid", args: { index: index + 1 } });
      }
      const capability = { capability_id: cap.capability_id, provider_id: cap.provider_id, title: cap.title };
      return { material_id, kind: "capability" as const, title: capability.title, explicit: true, capability };
    }
    // An image the person added: only the reference the platform gave when it kept the picture as a conversation attachment.
    if (item.kind === "image") {
      const image = item.image;
      if (!image || typeof image.media_type !== "string" || !Number.isSafeInteger(image.byte_length)) throw assistantErrors.invalid("Invalid material payload", { key: "workbench.assistant.error.material-invalid", args: { index: index + 1 } });
      try { assertMaterialRef(image.attachment); } catch { throw assistantErrors.invalid("Invalid material payload", { key: "workbench.assistant.error.material-invalid", args: { index: index + 1 } }); }
      if (image.attachment.subject.kind !== CONVERSATION_ATTACHMENT_SUBJECT_KIND) throw assistantErrors.invalid("Invalid material payload", { key: "workbench.assistant.error.material-invalid", args: { index: index + 1 } });
      return { material_id, kind: "image" as const, title: item.title, explicit: true,
        image: { attachment: structuredClone(image.attachment), media_type: image.media_type, byte_length: image.byte_length } };
    }
    if (item.file_attachment !== undefined) {
      const ref = item.file_attachment;
      try { assertMaterialRef(ref); } catch { throw assistantErrors.invalid("Invalid material payload", { key: "workbench.assistant.error.material-invalid", args: { index: index + 1 } }); }
      if (item.kind !== "file" || ref.subject.kind !== CONVERSATION_ATTACHMENT_SUBJECT_KIND || ref.pin.mode !== "current" || ref.range) {
        throw assistantErrors.invalid("Invalid material payload", { key: "workbench.assistant.error.material-invalid", args: { index: index + 1 } });
      }
      return { material_id, kind: "file" as const, title: item.title, explicit: true, file_attachment: structuredClone(ref) };
    }
    // Picked with “@” or from project knowledge: the page's words about it are only a snippet; the Host reads the object before the round.
    if (item.reference !== undefined) {
      const reference = pickedReference(item.reference);
      if (item.kind !== "object" || !item.object || !reference) throw assistantErrors.invalid("Invalid material payload", { key: "workbench.assistant.error.material-invalid", args: { index: index + 1 } });
      return { material_id, kind: "object" as const, title: item.title, explicit: true, reference,
        object: { kind: String(item.object.kind), id: String(item.object.id), ...(item.object.title ? { title: String(item.object.title) } : {}) },
        ...(item.source ? { source: { surface: String(item.source.surface), ...(item.source.plugin_id ? { plugin_id: String(item.source.plugin_id) } : {}), ...(item.source.title ? { title: String(item.source.title) } : {}) } } : {}),
        ...(typeof item.text === "string" ? { text: item.text } : {}) };
    }
    return { material_id, kind: item.kind, title: item.title, explicit: item.explicit,
      ...(item.source ? { source: { surface: String(item.source.surface), ...(item.source.plugin_id ? { plugin_id: String(item.source.plugin_id) } : {}), ...(item.source.title ? { title: String(item.source.title) } : {}) } } : {}),
      ...(item.object ? { object: { kind: String(item.object.kind), id: String(item.object.id), ...(item.object.version !== undefined ? { version: item.object.version } : {}), ...(item.object.title ? { title: String(item.object.title) } : {}) } } : {}),
      ...(item.text !== undefined ? { text: item.text } : {}), ...(item.url !== undefined ? { url: item.url } : {}), ...(item.draft ? { draft: true } : {}) };
  });
}

/** A web page's address as a material carries it: an http or https URL, nothing else (it is offered to the person to open again). */
function isWebAddress(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try { return ["http:", "https:"].includes(new URL(value).protocol); } catch { return false; }
}

/** Each image is one the Assistant attached and the platform still keeps; another caller's, or one removed, is refused by name. */
export function checkHeldImages(materials: readonly AssistantMaterial[], holds: (image: NonNullable<AssistantMaterial["image"]>) => boolean): void {
  const images = materials.filter(item => item.kind === "image");
  for (const image of images) if (!holds(image.image!)) throw assistantErrors.invalid("Image is no longer available", { key: "workbench.assistant.error.image-gone", args: { title: image.title } });
}

/**
 * A piece the person picked from project knowledge, read as them through `knowledge.read` (the knowledge service asks its owner
 * again, refuses one kept from agents, and leaves a receipt). Refused or gone: the send stops and says which piece.
 */
export async function readPickedPiece(actions: { invoke(definition: { capability_id: string; provider_id: string }, input: unknown): Promise<unknown> },
  views: readonly ActionView[], material: AssistantMaterial & { reference: { subject: ActionSubject } }): Promise<ReadMaterial> {
  const reader = views.find(view => view.capability_id === knowledgeActions.read.capability_id && view.provider.provider_id === KNOWLEDGE_PROVIDER_ID && view.availability.available);
  const words = { key: "workbench.assistant.error.project-material", args: { title: material.title } };
  if (!reader) throw assistantErrors.unsupported("Project knowledge is unavailable", words);
  // The knowledge service owns the page size. PMAT-42 supplies its ref and offset for the remaining text.
  const read = await actions.invoke({ capability_id: reader.capability_id, provider_id: KNOWLEDGE_PROVIDER_ID },
    { subject: material.reference.subject }).catch((error: unknown) => {
    throw assistantErrors.invalid("The selected knowledge source could not be read", words, { source_code: error instanceof ActionError ? error.code : undefined });
  }) as KnowledgeReadResponse;
  return { ...material, title: read.title || material.title, object: { kind: read.subject.kind, id: read.subject.id, version: read.revision, title: read.title || material.title },
    reading: { source: "project-knowledge", subject: read.ref ?? read.subject, remaining: read.remaining, excerpt: read.owner_truncated || read.remaining > 0,
      ...(read.remaining ? { offset: read.end, provider_id: KNOWLEDGE_PROVIDER_ID, capability_id: reader.capability_id } : {}) },
    text: read.text };
}
