import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantMaterial, type AssistantMaterialText, type AssistantMethodSelection } from "@molis-ai/molis-work-contracts/services/assistant";
import { materialTypeOf, type MaterialUpload, CONVERSATION_ATTACHMENT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/services/materials";
import { randomUUID } from "node:crypto";
import { assistantErrors, assistantFailure } from "./assistant-errors.js";
import { isExternalSessionMaterial, isMaterialExcerpt, type ReadMaterial, MATERIAL_PART_UNITS, materialParts } from "./assistant-external-sessions.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { forgetOwnedAttachments, conversationAttachmentFile, keepConversationFile, keepReceivedFile, type KeptAttachment, type ReceivedAttachment, holdsConversationAttachment, readConversationAttachment, type AttachmentOwner, type AttachmentRead, type AttachmentReadResult } from "@molis-ai/molis-work-service-materials";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assertMaterialRef } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { ActionError, type ActionSubject, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentPickReadsMaterials } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { KNOWLEDGE_PROVIDER_ID, knowledgeActions, type KnowledgeReadResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import { roleInput, type RoleInput, readWorkSubject, workPartition, workReference, type AssistantServicePorts } from "./assistant-service-shared.js";
import { SKILL_LIMITS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { readPickedMaterials, type AgentMaterialReaders, type AgentPickFailure, type AgentPickText } from "@molis-ai/molis-work-service-agent-host";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { parseWorkspaceFileSubjectId, WORKSPACE_FILE_SUBJECT_KIND, WORKSPACE_FOLDER_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { localizeActionErrorResponse, resolveActionErrorText } from "@molis-ai/molis-work-host-base";

/** One readable chunk of a long text attachment (aligned with `assistant-round-materials` part sizing). */
export const ATTACHMENT_CHUNK_CHARS = MATERIAL_PART_UNITS;

/** One ordered chunk of an attachment's extracted text, cut only on whole-character boundaries. */
export interface AttachmentTextChunk {
  /** 1-based chunk index (`1..total`). */
  index: number;
  total: number;
  /** UTF-16 offset into the full attachment text. */
  offset: number;
  length: number;
  text: string;
}

/** Splits an attachment's text into ordered readable chunks without dropping any tail content. */
export function splitAttachmentChunks(text: string, chunkSize = ATTACHMENT_CHUNK_CHARS): AttachmentTextChunk[] {
  const parts = materialParts(text, Math.max(2, chunkSize));
  const total = parts.length;
  let offset = 0;
  return parts.map((part, idx) => {
    const chunk: AttachmentTextChunk = { index: idx + 1, total, offset, length: part.length, text: part };
    offset += part.length;
    return chunk;
  });
}

function documentContent(text: string, meta: AttachmentReadResult["attachment"]["text"]) {
  const chunks = materialParts(text).length;
  return { text, ...(meta?.pages ? { pages: meta.pages } : {}),
    ...(chunks > 1 ? { chunks, total_chars: text.length } : {}),
    ...(meta?.truncated ? { truncated: true } : {}) };
}

/**
 * The Assistant's files, kept by the platform's material service like any plugin's (platform capability audit §6): the Assistant is a
 * Home-level caller, so what the person brings to any of its works belongs to it in the Home, whichever project a work runs in. A
 * document and a picture are both kept while a round names them, and go when the last work naming them goes with its project
 * (`purgeAssistantProject`).
 */
export const ASSISTANT_ATTACHMENT_OWNER: AttachmentOwner = { plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID, project_id: null };

export interface AssistantAttachmentPort {
  /** Records whether this call kept the bytes or found an existing attachment. */
  attach(upload: MaterialUpload, options?: { signal?: AbortSignal; beforeEffect?: () => void | Promise<void> }): Promise<KeptAttachment>;
  read(ref: MaterialRef, request: AttachmentRead): Promise<AttachmentReadResult>;
  /** The same for a file the assistant's own route received (`receiving`), by where the Host put it. */
  attachReceived(file: ReceivedAttachment, options?: { signal?: AbortSignal; beforeEffect?: () => void | Promise<void> }): Promise<KeptAttachment>;
  /** Where a kept document is on this device, its bytes checked, for an answer that sends it as it reads it. */
  file(ref: MaterialRef, signal?: AbortSignal): Promise<{ attachment: AttachmentReadResult["attachment"]; path: string }>;
  /** Whether the bytes are still kept: an attachment the person can see and send again. */
  holds(ref: MaterialRef): boolean;
  /** Release attachments owned by the Assistant when no stored work or round references them. */
  forget?(refs: readonly MaterialRef[]): Promise<void>;
}

export function assistantAttachments(home: string): AssistantAttachmentPort {
  return {
    attach: (upload, options) => keepConversationFile(home, ASSISTANT_ATTACHMENT_OWNER, upload, options ?? {}),
    attachReceived: (file, options) => keepReceivedFile(home, ASSISTANT_ATTACHMENT_OWNER, file, options ?? {}),
    read: (ref, request) => readConversationAttachment(home, ASSISTANT_ATTACHMENT_OWNER, ref, request),
    file: (ref, signal) => conversationAttachmentFile(home, ASSISTANT_ATTACHMENT_OWNER, ref, signal),
    holds: ref => holdsConversationAttachment(home, ASSISTANT_ATTACHMENT_OWNER, ref),
    forget: refs => forgetOwnedAttachments(home, ASSISTANT_ATTACHMENT_OWNER, refs),
  };
}

/** A round's pictures, read for the Agent Host (`AgentStartAuthority.attachmentImage`) from the Assistant's own attachments, never another caller's. */
export function assistantAttachmentImage(port: AssistantAttachmentPort): (ref: MaterialRef) => Promise<{ media_type: string; bytes: Uint8Array }> {
  return async ref => {
    const read = await port.read(ref, { as: "image" });
    return { media_type: read.image!.media_type, bytes: read.image!.bytes };
  };
}

/** Attachment admission and readback for one person's Assistant work. Only this service can reach the Assistant's Home attachment owner. */
export class AssistantMaterialAccess {
  constructor(
    private readonly store: Pick<AssistantStore, "get" | "rounds" | "preferences"> & Partial<Pick<AssistantStore, "referencesAttachment" | "round">>,
    private readonly actorId: string,
    private readonly attachments?: AssistantAttachmentPort,
    private readonly checkEdition?: (work: StoredWork, material: ReadMaterial, signal?: AbortSignal) => Promise<void>,
  ) {}

  checkSend(input: unknown): AssistantMaterial[] {
    const materials = checkMaterials(input, this.store.preferences.budgets(this.actorId).materialsPerSend);
    checkHeldImages(materials, image => this.holdsImage(image));
    return materials;
  }

  /**
   * A file the person brings, kept by the platform's material service as a conversation attachment (platform capability audit §6, BLIND-20):
   * a picture (PNG, JPEG, GIF, WebP, by its bytes) is kept as it is, for the model to see in the round it goes with; any other file
   * is read once by the platform's readers (PDF, Word, Excel, PowerPoint, text, a picture's words). Long documents are kept whole and
   * delivered by reference. What cannot be read says why; nothing is guessed.
   */
  async readAttachment(input: { name: string; data: string } | { name: string; path: string }, control: { signal?: AbortSignal; beforeEffect?: () => void | Promise<void> } = {}): Promise<AssistantMaterial> {
    // The person's file name as they gave it (decision 91); the platform's attachment owner checks it.
    const name = typeof input?.name === "string" ? input.name.trim() : "";
    if (!name || !("path" in input) && (typeof input.data !== "string" || !input.data)) throw assistantErrors.invalid("No attachment received", { key: "workbench.assistant.error.file-missing" });
    const attachments = this.attachments;
    if (!attachments) throw assistantErrors.unsupported("Attachment storage is unavailable", { key: "common.error.invalid" });
    let kept: KeptAttachment;
    try { kept = "path" in input ? await attachments.attachReceived({ file_name: name, path: input.path }, control) : await attachments.attach({ file_name: name, data_base64: input.data }, control); }
    catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === "material.locked_pdf") throw assistantErrors.invalid("Encrypted PDF", { key: "workbench.material-native.error.locked-pdf" });
      if (code === "material.invalid_pdf" || code === "material.extraction_failed" && materialTypeOf(name) === "pdf") throw assistantErrors.invalid("Invalid PDF", { key: "workbench.material-native.error.invalid-pdf" });
      if (code === "material.locked_office") throw assistantErrors.invalid("Office document is locked", { key: "workbench.material.error.office-locked" });
      if (code === "material.office_too_old") throw assistantErrors.invalid("Office document predates Office 97", { key: "workbench.material.error.office-too-old" });
      if (code === "material.attachment.unsupported") throw assistantErrors.unsupported("Unsupported attachment format", { key: "workbench.assistant.error.file-unsupported" });
      if (code === "material.attachment.too_large") throw assistantErrors.invalid("Attachment exceeds size limits", { key: "workbench.assistant.error.file-large", args: { title: name } });
      throw assistantErrors.invalid("Attachment upload failed", { key: "workbench.assistant.error.file-unreadable", args: { title: name } });
    }
    try { return await this.useAttachment(name, kept, control.signal); }
    finally { kept.keep(); }
  }

  /** A kept attachment as this Send's material; one this call kept but cannot use is let go. */
  private async useAttachment(name: string, kept: KeptAttachment, signal?: AbortSignal): Promise<AssistantMaterial> {
    const attachments = this.attachments!, attached = kept.attachment;
    if (attached.kind === "image") {
      return { material_id: `image-${randomUUID()}`, kind: "image", title: name, explicit: true,
        image: { attachment: attached.ref, media_type: attached.media_type, byte_length: attached.byte_length } };
    }
    // A file this call kept but then cannot use (it cannot be read, or has no words) is let go again, unless a work already refers to
    // it. The same bytes found kept, or found by another offer meanwhile (on the strip, or named by a work), are someone's: `letGo` leaves them.
    const letGo = async () => {
      if (!(this.store.referencesAttachment?.(attached.ref.subject.id) ?? false)) await kept.letGo().catch(() => undefined);
    };
    const read = await attachments.read(attached.ref, { as: "text", signal }).catch(async () => {
      await letGo();
      throw assistantErrors.invalid("Attachment is unreadable", { key: "workbench.assistant.error.attachment-unreadable" });
    });
    const whole = read.text ?? "";
    if (!whole.trim()) {
      await letGo();
      const issues = attached.text?.issues.slice(0, 2);
      if (issues?.length) throw assistantErrors.invalid("Attachment extraction reported issues", {
        key: "workbench.assistant.error.file-issues", args: { title: name, issues: listArg(issues) },
      });
      throw assistantErrors.invalid("No text extracted from attachment", { key: "workbench.assistant.error.file-empty", args: { title: name } });
    }
    return { material_id: `file-${randomUUID()}`, kind: "file", title: name, explicit: true,
      file_attachment: attached.ref, ...documentContent(whole, attached.text) };
  }

  /** Reads a kept document attachment as ordered chunks (or one 1-based chunk) without cutting off the tail. */
  async readAttachmentChunks(
    ref: MaterialRef,
    options: { index?: number; chunkSize?: number; signal?: AbortSignal } = {},
  ): Promise<{ total_chars: number; chunks: AttachmentTextChunk[]; chunk?: AttachmentTextChunk; truncated?: true }> {
    const read = await this.attachments?.read(ref, { as: "text", ...(options.signal ? { signal: options.signal } : {}) }).catch(() => null);
    if (read?.attachment.kind !== "document" || !read.text?.trim()) {
      throw assistantErrors.invalid("Attachment is unreadable", { key: "workbench.assistant.error.attachment-unreadable" });
    }
    const chunks = splitAttachmentChunks(read.text, options.chunkSize);
    const upstreamTruncated = read.attachment.text?.truncated === true;
    if (options.index !== undefined) {
      if (!Number.isInteger(options.index) || options.index < 1 || options.index > chunks.length) {
        throw assistantErrors.invalid("Attachment chunk index out of range", { key: "workbench.assistant.error.chunk-range", args: { count: chunks.length } });
      }
      return {
        total_chars: read.text.length,
        chunks,
        chunk: chunks[options.index - 1]!,
        ...(upstreamTruncated ? { truncated: true as const } : {}),
      };
    }
    return {
      total_chars: read.text.length,
      chunks,
      ...(upstreamTruncated ? { truncated: true as const } : {}),
    };
  }

  /**
   * The composer supplies references. Get the text from their owner, once for each original in this Send.
   * Each original remains one material so the receiving round can read it by reference.
   */
  async documentInputs(materials: AssistantMaterial[]): Promise<AssistantMaterial[]> {
    if (!materials.some(item => item.file_attachment)) return materials;
    const textById = new Map<string, ReturnType<typeof documentContent>>();
    const resolved: AssistantMaterial[] = [];
    for (const item of materials) {
      if (item.file_attachment) {
        const ref = item.file_attachment;
        const key = JSON.stringify([ref.subject.id, ref.pin]);
        let stored = textById.get(key);
        if (!stored) {
          const read = await this.attachments?.read(ref, { as: "text" }).catch(() => null);
          if (read?.attachment.kind !== "document" || !read.text?.trim()) throw assistantErrors.invalid("Stored file is unreadable", { key: "workbench.assistant.error.file-unreadable", args: { title: item.title } });
          stored = documentContent(read.text, read.attachment.text);
          textById.set(key, stored);
        }
        resolved.push({ ...item, ...stored });
        continue;
      }
      resolved.push(item);
    }
    return resolved;
  }

  private sentMaterial(workId: string, materialId: string, runId?: string): ReadMaterial {
    const work = this.store.get(this.actorId, workId);
    const materials = runId === undefined ? this.store.rounds(work.work_id).flatMap(round => round.materials)
      : this.store.round?.(work.work_id, runId)?.materials ?? [];
    const matches = materials.filter(item => item.material_id === materialId);
    if (!matches.length) throw assistantErrors.not_found("This work does not contain the requested material", { key: "workbench.assistant.error.material-missing" });
    if (matches.length !== 1) throw assistantErrors.stale("Choose a material from a specific round", { key: "workbench.assistant.error.source-ambiguous" });
    return matches[0]!;
  }

  /** One material a round of this work brought, with its text (whole for kept file attachments, or a requested 1-based chunk), for the person to look at again. */
  async material(workId: string, materialId: string, options: { runId?: string; signal?: AbortSignal; chunk?: number; chunkSize?: number } = {}): Promise<AssistantMaterialText & { chunks?: number; chunk_index?: number; total_chars?: number }> {
    options.signal?.throwIfAborted();
    const found = this.sentMaterial(workId, materialId, options.runId);
    if (isExternalSessionMaterial(found)) throw assistantErrors.expired("External session text was not retained", { key: "workbench.assistant-source.external" });
    // What was read of the person's own terminal is only kept here: it has no owner to ask and no other edition.
    if (found.reading && found.reading.source !== "terminal") {
      if (!this.checkEdition) throw assistantErrors.scope("The source owner is unavailable", { key: "workbench.assistant-source.unavailable" });
      await this.checkEdition(this.store.get(this.actorId, workId), found, options.signal);
    }
    const read = found.file_attachment ? await this.attachments?.read(found.file_attachment, { as: "text", signal: options.signal }) : undefined;
    options.signal?.throwIfAborted();
    this.store.get(this.actorId, workId);
    if (found.file_attachment && !read) throw assistantErrors.expired("The source attachment is unavailable", { key: "workbench.assistant-source.unavailable" });
    const text = read ? read.text : found.text;
    // Where a web page came from is the material's own field, stored when it was brought; its text is never read back for it.
    const url = found.url;
    if (read && text !== undefined) {
      const chunks = splitAttachmentChunks(text, options.chunkSize);
      const requestedChunk = options.chunk;
      const chosen = requestedChunk !== undefined ? chunks[requestedChunk - 1] : undefined;
      if (requestedChunk !== undefined && !chosen) {
        throw assistantErrors.invalid("Attachment chunk index out of range", { key: "workbench.assistant.error.chunk-range", args: { count: chunks.length } });
      }
      const upstreamTruncated = read.attachment.text?.truncated === true || isMaterialExcerpt(found);
      return {
        material_id: found.material_id,
        kind: found.kind,
        title: found.title,
        text: chosen ? chosen.text : text,
        ...(upstreamTruncated ? { truncated: true } : {}),
        ...(chunks.length > 1 ? { chunks: chunks.length, total_chars: text.length } : {}),
        ...(chosen ? { chunk_index: chosen.index } : {}),
        ...(read.attachment.kind === "document" ? { original_available: true as const } : {}),
        ...(url ? { url } : {}),
        ...(found.source ? { source: { ...found.source } } : {}),
        ...(found.object ? { object: { ...found.object } } : {}),
        ...(found.draft ? { draft: true } : {}),
      };
    }
    return { material_id: found.material_id, kind: found.kind, title: found.title,
      ...(text !== undefined ? { text } : {}), ...(isMaterialExcerpt(found) ? { truncated: true } : {}),
      ...(url ? { url } : {}), ...(found.source ? { source: { ...found.source } } : {}), ...(found.object ? { object: { ...found.object } } : {}), ...(found.draft ? { draft: true } : {}) };
  }

  /** Only a document carried by one of this person's rounds may be downloaded. */
  async materialOriginal(workId: string, materialId: string, signal: AbortSignal, runId?: string): Promise<{ filename: string; file: string }> {
    signal.throwIfAborted();
    const found = this.sentMaterial(workId, materialId, runId);
    if (!found.file_attachment) throw assistantErrors.not_found("Original file not found in work", { key: "workbench.assistant.error.original-missing" });
    const kept = await this.attachments?.file(found.file_attachment, signal);
    signal.throwIfAborted();
    this.store.get(this.actorId, workId);
    if (kept?.attachment.kind !== "document") throw assistantErrors.expired("Original file is unreadable", { key: "workbench.assistant.error.original-unreadable" });
    return { filename: kept.attachment.title, file: kept.path };
  }

  /** A picture a work carried, read back for the side panel from the platform's attachments. */
  async materialImage(workId: string, materialId: string, runId?: string, signal?: AbortSignal): Promise<{ media_type: string; data: string }> {
    const found = this.sentMaterial(workId, materialId, runId);
    if (!found?.image) throw assistantErrors.not_found("Image not found in work", { key: "workbench.assistant.error.image-missing" });
    signal?.throwIfAborted();
    const gone = assistantErrors.expired("Image is no longer retained", { key: "workbench.assistant-conversation.image-no-longer-kept-add-again" });
    if (!this.holdsImage(found.image) || !this.attachments) throw gone;
    const read = await this.attachments.read(found.image.attachment, { as: "image", signal });
    signal?.throwIfAborted();
    this.store.get(this.actorId, workId);
    if (!read.image) throw gone;
    return { media_type: read.image.media_type, data: Buffer.from(read.image.bytes).toString("base64") };
  }

  /** Whether a picture's bytes are still kept for the Assistant. */
  holdsImage(image: NonNullable<AssistantMaterial["image"]>): boolean {
    return !!this.attachments?.holds(image.attachment);
  }
}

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
    const invalidMaterial = () => assistantErrors.invalid("Invalid material payload", { key: "workbench.assistant.error.material-invalid", args: { index: index + 1 } });
    if (!item || typeof item !== "object" || !["selection", "object", "text", "file", "image", "capability", "method"].includes(item.kind)
      || typeof item.title !== "string" || typeof item.explicit !== "boolean" || item.text !== undefined && typeof item.text !== "string"
      || item.url !== undefined && !isWebAddress(item.url)) {
      throw invalidMaterial();
    }
    const material_id = String(item.material_id || `m${index + 1}`);
    // A capability picked with “/”: only its exact identity travels to the model.
    // A method chosen with “/”: only its identity; the Host adds the registered body before the round.
    if (item.kind === "method") {
      return { material_id, kind: "method" as const, title: item.title, explicit: true, method: checkedMethodSelection(item.method) };
    }
    if (item.kind === "capability") {
      const cap = item.capability;
      if (!cap || !text(cap.capability_id) || !text(cap.provider_id) || typeof cap.title !== "string") throw invalidMaterial();
      const capability = { capability_id: cap.capability_id, provider_id: cap.provider_id, title: cap.title };
      return { material_id, kind: "capability" as const, title: capability.title, explicit: true, capability };
    }
    // An image the person added: only the reference the platform gave when it kept the picture as a conversation attachment.
    if (item.kind === "image") {
      const image = item.image;
      if (!image || typeof image.media_type !== "string" || !Number.isSafeInteger(image.byte_length)) throw invalidMaterial();
      try { assertMaterialRef(image.attachment); } catch { throw invalidMaterial(); }
      if (image.attachment.subject.kind !== CONVERSATION_ATTACHMENT_SUBJECT_KIND) throw invalidMaterial();
      return { material_id, kind: "image" as const, title: item.title, explicit: true,
        image: { attachment: structuredClone(image.attachment), media_type: image.media_type, byte_length: image.byte_length } };
    }
    if (item.file_attachment !== undefined) {
      const ref = item.file_attachment;
      try { assertMaterialRef(ref); } catch { throw invalidMaterial(); }
      if (item.kind !== "file" || ref.subject.kind !== CONVERSATION_ATTACHMENT_SUBJECT_KIND || ref.pin.mode !== "current" || ref.range) throw invalidMaterial();
      return { material_id, kind: "file" as const, title: item.title, explicit: true, file_attachment: structuredClone(ref) };
    }
    const source = item.source ? { source: { surface: String(item.source.surface), ...(item.source.plugin_id ? { plugin_id: String(item.source.plugin_id) } : {}), ...(item.source.title ? { title: String(item.source.title) } : {}) } } : {};
    // Picked with “@” or from project knowledge: the page's words about it are only a snippet; the Host reads the object before the round.
    if (item.reference !== undefined) {
      const reference = pickedReference(item.reference);
      if (item.kind !== "object" || !item.object || !reference) throw invalidMaterial();
      return { material_id, kind: "object" as const, title: item.title, explicit: true, reference,
        object: { kind: String(item.object.kind), id: String(item.object.id), ...(item.object.title ? { title: String(item.object.title) } : {}) },
        ...source, ...(typeof item.text === "string" ? { text: item.text } : {}) };
    }
    return { material_id, kind: item.kind, title: item.title, explicit: item.explicit, ...source,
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

const unreadWords = (title: string) => ({ key: "workbench.assistant.error.project-material", args: { title } } as const);

/** Which pick could not be read, and why: its owner's own sentence says what to do about it (a file not downloaded yet, one kept from AI). */
export function unreadPick(title: string, error: unknown): ActionError {
  const why = resolveActionErrorText(error);
  return assistantErrors.invalid("The selected source could not be read", why ? { key: "workbench.assistant.error.material-unread", args: { title, why } } : unreadWords(title),
    { source_code: error instanceof ActionError ? error.code : undefined });
}

/**
 * A piece the person picked from project knowledge, read as them through `knowledge.read` (the knowledge service asks its owner
 * again, refuses one kept from agents, and leaves a receipt). Refused or gone: the send stops and says which piece.
 */
export async function readPickedPiece(actions: { invoke(definition: { capability_id: string; provider_id: string }, input: unknown): Promise<unknown> },
  views: readonly ActionView[], material: AssistantMaterial & { reference: { subject: ActionSubject } }): Promise<ReadMaterial> {
  const reader = views.find(view => view.capability_id === knowledgeActions.read.capability_id && view.provider.provider_id === KNOWLEDGE_PROVIDER_ID && view.availability.available);
  if (!reader) throw assistantErrors.unsupported("Project knowledge is unavailable", unreadWords(material.title));
  // The knowledge service owns the page size. PMAT-42 supplies its ref and offset for the remaining text.
  const read = await actions.invoke({ capability_id: reader.capability_id, provider_id: KNOWLEDGE_PROVIDER_ID },
    { subject: material.reference.subject }).catch((error: unknown) => { throw unreadPick(material.title, error); }) as KnowledgeReadResponse;
  return { ...material, title: read.title || material.title, object: { kind: read.subject.kind, id: read.subject.id, version: read.revision, title: read.title || material.title },
    reading: { source: "project-knowledge", subject: read.ref ?? read.subject, remaining: read.remaining, excerpt: read.owner_truncated || read.remaining > 0,
      ...(read.remaining ? { offset: read.end, provider_id: KNOWLEDGE_PROVIDER_ID, capability_id: reader.capability_id } : {}) },
    text: read.text };
}

/** C-03 refusal matching `workspacePathAuthorizer` in `project-capabilities.ts`. */
export const c03WorkspaceMaterialForbidden = () => new ActionError("actions.forbidden", "Workspace path failed C-03", {
  text_key: "common.error.forbidden",
  details: { floor: "C-03" },
});

/** Enforces `C-03` on the relative workspace path encoded inside a `workspace_file` / `workspace_folder` subject id. */
function assertWorkspaceSubjectNotCredential(subject: Pick<ActionSubject, "id">): void {
  const parsed = parseWorkspaceFileSubjectId(subject.id);
  if (parsed && isCredentialPath(parsed.path.join("/"))) throw c03WorkspaceMaterialForbidden();
}

/**
 * Enforces the `C-03` credential path floor on pinned (`snapshot` / `fixed`) workspace material refs.
 * Live (`current`) reads pass through `bindLocalWebProjectAiActions` and UPS `workspacePathAuthorizer`;
 * pinned reads come from SQLite, so checking `ref.subject.id` here closes the human-captured snapshot bypass.
 */
export function assertPinnedMaterialNotCredential(ref: MaterialRef): void {
  if (ref.pin.mode !== "snapshot" && ref.pin.mode !== "fixed") return;
  assertWorkspaceSubjectNotCredential(ref.subject);
}

/**
 * B10-R5: picked references are read before work, draft, continuation or relation writes, by the platform's reader of picks with the
 * person's own readers. A live pick takes the latest revision (Decision 70, S-composer-source-call ④). Only their resolved text and the
 * platform's record of each read are stored; a pick that cannot be read refuses the send with its material id.
 */
export async function readComposerMaterials(materials: AssistantMaterial[], scope: Required<Pick<StoredWork, "project_ref">>, ports: AssistantServicePorts): Promise<AssistantMaterial[]> {
  const unreadable: Array<{ material_id: string; code: string; reason: string }> = [];
  // Project-knowledge workspace picks (`reference: { subject }`) are read later via `knowledge.read` on `scopeActions`;
  // enforce `C-03` here as well so a `workspace_file`/`workspace_folder` reference cannot bypass `personMaterialReader`.
  for (const item of materials) {
    if (!item.reference || !("subject" in item.reference)) continue;
    const { subject } = item.reference;
    if (subject.kind !== WORKSPACE_FILE_SUBJECT_KIND && subject.kind !== WORKSPACE_FOLDER_SUBJECT_KIND) continue;
    try {
      assertWorkspaceSubjectNotCredential(subject);
      if (ports.readMaterial && scope.project_ref && subject.kind === WORKSPACE_FILE_SUBJECT_KIND) {
        await ports.readMaterial(scope.project_ref, { subject, pin: { mode: "current", read_revision: "size:0" } });
      }
    } catch (error) {
      if (error instanceof ActionError && error.code === "actions.forbidden") {
        const { code, error: reason } = localizeActionErrorResponse(assistantFailure(error)).body;
        unreadable.push({ material_id: item.material_id, code, reason });
      } else if (!(error instanceof ActionError)) {
        throw error;
      }
    }
  }
  const picked = materials.flatMap(item => item.reference && "material" in item.reference ? [{ item, ref: item.reference.material }] : []);
  // Every pick is read with its text: the Assistant's own budget decides later how much of it travels inline.
  const { reads, failed } = picked.length
    ? await readPickedMaterials(picked.map(({ item, ref }) => ({ ref, title: item.title })), personReaders(picked.map(({ item }) => item), scope, ports),
      { changed: "read-latest", with_text: picked.length })
    : { reads: [], failed: [] };
  for (const failure of failed) {
    const { code, error: reason } = localizeActionErrorResponse(composerPickFailure(failure)).body;
    unreadable.push({ material_id: picked[failure.index]!.item.material_id, code, reason });
  }
  if (unreadable.length) {
    throw assistantErrors.invalid("Cannot read selected materials", { key: "workbench.assistant.error.materials-unreadable" }, { unreadable });
  }
  if (!picked.length) return materials;
  const resolved = new Map(picked.map(({ item }, index) => [item, reads[index]!]));
  return materials.map(item => { const read = resolved.get(item); return read ? resolvedPick(item, read) : item; });
}

/** Maps a pick read failure to an ActionError: preserves a reader's own refusal, or maps structured `failure_kind` when no cause was thrown. */
export function composerPickFailure(failure: Pick<AgentPickFailure, "failure_kind" | "title" | "cause">) {
  if (failure.cause !== undefined) return assistantFailure(failure.cause);
  switch (failure.failure_kind) {
    case "not_found":
      return assistantErrors.not_found("Selected material is missing", { key: "workbench.assistant-reference.missing", args: { title: failure.title } });
    case "forbidden":
      return assistantErrors.scope("Selected material is outside access scope", { key: "workbench.assistant.error.material-scope" });
    case "changed":
      return assistantErrors.stale("Selected material has changed", { key: "workbench.assistant-source.changed" });
    case "unavailable":
      return assistantErrors.invalid("Selected material cannot be read", { key: "workbench.assistant-reference.unreadable", args: { title: failure.title } });
  }
}

/**
 * The person's own readers of their picks: a file of the project's folders or what the materials service fixed of one, read back by that
 * service; any other piece through its owner's reader, current and whole. Plugin readers are discovered at most once, and only when a
 * pick needs them.
 */
function personReaders(picked: readonly AssistantMaterial[], scope: Required<Pick<StoredWork, "project_ref">>, ports: AssistantServicePorts): AgentMaterialReaders {
  const discover = async () => {
    const actions = await ports.scopeActions?.(scope);
    return actions && { actions, views: await actions.discover() };
  };
  let readers: ReturnType<typeof discover> | undefined;
  return {
    async materials(input) {
      if (!ports.readMaterial || !scope.project_ref) throw assistantErrors.scope("Material outside the work scope", { key: "workbench.assistant.error.material-scope" });
      assertPinnedMaterialNotCredential(input.ref);
      return ports.readMaterial(scope.project_ref, input.ref);
    },
    async owner({ ref }, index) {
      if (ref.pin.mode !== "current" || ref.range) throw assistantErrors.unsupported("Only current full text is supported", { key: "workbench.assistant.error.current-text-only" });
      const material = picked[index]!, directory = await (readers ??= discover());
      const found = directory && await readWorkSubject(scope.project_ref.project_id, directory.actions, directory.views, ref.subject.kind, ref.subject.id, "model", material.source);
      if (found === "missing") throw assistantErrors.not_found("Selected source is missing", { key: "workbench.assistant-reference.missing", args: { title: material.title } });
      if (!found || found === "moved") throw assistantErrors.scope("Selected source cannot be resolved in this project", { key: "workbench.assistant-source.unavailable" });
      return found;
    },
  };
}

/**
 * Reads again, as the person, a source an earlier round of this work was told of (`AgentStartAuthority.sourceStands`): its owner refuses one
 * that is gone, and the knowledge service one that is archived or excluded. Only whether it answers counts, so no reading is recorded.
 */
export function sourceStands(work: StoredWork, ports: AssistantServicePorts): (ref: MaterialRef) => Promise<unknown> {
  let actions: ReturnType<NonNullable<AssistantServicePorts["scopeActions"]>> | undefined;
  return async ref => {
    if (ref.subject.kind === CONVERSATION_ATTACHMENT_SUBJECT_KIND) {
      if (!ports.attachments?.holds(ref)) throw assistantErrors.not_found("The attached file is gone", { key: "workbench.assistant-source.unavailable" });
      return ref;
    }
    if (agentPickReadsMaterials(ref)) return personReaders([], { project_ref: workReference(work) }, ports).materials({ ref, mode: "head" });
    const client = await (actions ??= ports.scopeActions?.(work));
    if (!client) throw assistantErrors.scope("No reader for the source", { key: "workbench.assistant-source.unavailable" });
    return client.invoke({ capability_id: knowledgeActions.outline.capability_id, provider_id: KNOWLEDGE_PROVIDER_ID }, { subject: ref.subject });
  };
}

/** A pick as the round and the work keep it: its text, the object and revision read, and the platform's record of how it was read. */
function resolvedPick(material: AssistantMaterial, { text = "", ...read }: AgentPickText): ReadMaterial {
  const { reference: _reference, ...resolved } = material;
  const reading = { source: "picked" as const, read, excerpt: read.partial };
  if (read.via === "materials.read") return { ...resolved, object: { ...read.pick.ref.subject, version: read.revision, title: read.title }, reading, text };
  const subject = read.via === "owner" ? read.subject : read.pick.ref.subject;
  return { ...resolved, title: read.title, object: { ...subject, version: read.revision, title: read.title }, reading, text };
}

/** Reading a past answer grants no new access to a source. Check its original
 * owner as the person, and never substitute today's different edition. */
export async function checkMaterialEdition(work: StoredWork, material: ReadMaterial, ports: AssistantServicePorts, signal?: AbortSignal) {
  const { reading, object, reference } = material;
  if (!reading) return;
  const denied = () => assistantErrors.scope("The original is unavailable to this reader", { key: "workbench.assistant-source.unavailable" });
  const changed = () => assistantErrors.stale("The original source has changed", { key: "workbench.assistant-source.changed" });
  if (!object || reading.source === "search-snippet") throw denied();
  // A pick is read again the way it was read: through the materials service by the reference the person picked, or by its owner's own reader.
  if (reading.source === "picked" && reading.read.via === "materials.read") {
    if (!ports.readMaterial || !work.project_ref) throw denied();
    assertPinnedMaterialNotCredential(reading.read.pick.ref);
    const current = await ports.readMaterial(work.project_ref, reading.read.pick.ref, signal);
    if (current.read_revision !== object.version || current.text !== material.text) throw changed();
    return;
  }
  const reader = reading.source === "subject-owner" ? reading.reader : reading.source === "picked" && reading.read.via === "owner" ? reading.read.reader : undefined;
  if (reading.source === "picked" && !reader) throw denied();
  const actions = await ports.scopeActions?.(work, undefined, signal);
  if (!actions) throw denied();
  if (reading.source === "project-knowledge") {
    const views = await actions.discover();
    signal?.throwIfAborted();
    if (!reference || !("subject" in reference)) throw denied();
    if (reference.subject.kind === WORKSPACE_FILE_SUBJECT_KIND || reference.subject.kind === WORKSPACE_FOLDER_SUBJECT_KIND) {
      assertWorkspaceSubjectNotCredential(reference.subject);
      if (ports.readMaterial && work.project_ref && reference.subject.kind === WORKSPACE_FILE_SUBJECT_KIND) {
        try {
          await ports.readMaterial(work.project_ref, { subject: reference.subject, pin: { mode: "current", read_revision: "size:0" } }, signal);
        } catch (error) {
          signal?.throwIfAborted();
          if (error instanceof ActionError && error.code === "actions.forbidden") throw error;
          if (!(error instanceof ActionError)) throw error;
        }
      }
    }
    const current = await readPickedPiece(actions, views, { ...material, reference });
    if (current.object?.kind !== object.kind || current.object.id !== object.id || current.object.version !== object.version || current.text !== material.text) throw changed();
    return;
  }
  if (!reader) throw denied();
  const { capability_id, provider_id } = reader;
  const views = actions.discoverOne
    ? await actions.discoverOne({ capability_id, provider_id }).then(view => view ? [view] : [])
    : await actions.discover();
  signal?.throwIfAborted();
  const current = await readWorkSubject(workPartition(work), actions, views, object.kind, object.id, "person", reader);
  if (!current || current === "moved" || current === "missing") throw denied();
  if (current.context.revision !== object.version || current.context.content !== material.text) throw changed();
}
