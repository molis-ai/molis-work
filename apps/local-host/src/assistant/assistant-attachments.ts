export { OFFICE_ARCHIVE_LIMITS, type OfficeArchiveLimits } from "../office-archive-limits.js";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantMaterial, type AssistantMaterialText } from "@molis-ai/molis-work-contracts/services/assistant";
import { materialTypeOf, type MaterialUpload } from "@molis-ai/molis-work-contracts/services/materials";
import { randomUUID } from "node:crypto";
import { assistantErrors } from "./assistant-errors.js";
import { checkHeldImages, checkMaterials } from "./assistant-send-materials.js";
import { isExternalSessionMaterial, isMaterialExcerpt, type ReadMaterial } from "./assistant-external-sessions.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { forgetOwnedAttachments, keepConversationFile, type KeptAttachment, holdsConversationAttachment, readConversationAttachment, type AttachmentOwner, type AttachmentRead, type AttachmentReadResult } from "../material-attachments.js";
import { MATERIAL_PART_UNITS, materialParts } from "./assistant-material-parts.js";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
export { extractOoxmlText, OoxmlExtractionError, type ExtractOoxmlOptions, type OoxmlErrorReason } from "./ooxml-extract.js";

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
  /** Whether the bytes are still kept: an attachment the person can see and send again. */
  holds(ref: MaterialRef): boolean;
  /** Release attachments owned by the Assistant when no stored work or round references them. */
  forget?(refs: readonly MaterialRef[]): Promise<void>;
}

export function assistantAttachments(home: string): AssistantAttachmentPort {
  return {
    attach: (upload, options) => keepConversationFile(home, ASSISTANT_ATTACHMENT_OWNER, upload, options ?? {}),
    read: (ref, request) => readConversationAttachment(home, ASSISTANT_ATTACHMENT_OWNER, ref, request),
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
  async readAttachment(input: { name: string; data: string }, control: { signal?: AbortSignal; beforeEffect?: () => void | Promise<void> } = {}): Promise<AssistantMaterial> {
    // The person's file name as they gave it (decision 91); the platform's attachment owner checks it.
    const name = typeof input?.name === "string" ? input.name.trim() : "";
    if (!name || typeof input.data !== "string" || !input.data) throw assistantErrors.invalid("No attachment received", { key: "workbench.assistant.error.file-missing" });
    const attachments = this.attachments;
    if (!attachments) throw assistantErrors.unsupported("Attachment storage is unavailable", { key: "common.error.invalid" });
    let kept: KeptAttachment;
    try { kept = await attachments.attach({ file_name: name, data_base64: input.data }, control); }
    catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === "material.locked_pdf") throw assistantErrors.invalid("Encrypted PDF", { key: "workbench.material-native.error.locked-pdf" });
      if (code === "material.invalid_pdf" || code === "material.extraction_failed" && materialTypeOf(name) === "pdf") throw assistantErrors.invalid("Invalid PDF", { key: "workbench.material-native.error.invalid-pdf" });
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
    if (found.reading) {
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
  async materialOriginal(workId: string, materialId: string, signal: AbortSignal, runId?: string): Promise<{ filename: string; bytes: Uint8Array }> {
    signal.throwIfAborted();
    const found = this.sentMaterial(workId, materialId, runId);
    if (!found.file_attachment) throw assistantErrors.not_found("Original file not found in work", { key: "workbench.assistant.error.original-missing" });
    const read = await this.attachments?.read(found.file_attachment, { as: "original", signal });
    signal.throwIfAborted();
    this.store.get(this.actorId, workId);
    if (read?.attachment.kind !== "document" || !read.original) throw assistantErrors.expired("Original file is unreadable", { key: "workbench.assistant.error.original-unreadable" });
    return { filename: read.attachment.title, bytes: read.original };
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
