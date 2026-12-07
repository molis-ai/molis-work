import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantMaterial, type AssistantMaterialText } from "@molis-ai/molis-work-contracts/services/assistant";
import { CONVERSATION_ATTACHMENT_LIMITS, type MaterialUpload } from "@molis-ai/molis-work-contracts/services/materials";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { randomUUID } from "node:crypto";
import { assistantErrors } from "./assistant-errors.js";
import { checkHeldImages, checkMaterials } from "./assistant-send-materials.js";
import { isExternalSessionMaterial } from "./assistant-external-sessions.js";
import type { AssistantStore } from "./assistant-store.js";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { forgetOwnedAttachments, keepConversationFile, type KeptAttachment, holdsConversationAttachment, readConversationAttachment, type AttachmentOwner, type AttachmentRead, type AttachmentReadResult } from "../material-attachments.js";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { MATERIAL_PART_UNITS, materialParts } from "./assistant-material-parts.js";
export { extractOoxmlText, OOXML_LIMITS, OoxmlExtractionError, type ExtractOoxmlOptions, type OoxmlErrorReason, type OoxmlLimits } from "./ooxml-extract.js";

const { material_text_chars: MAX_ATTACHMENT_TEXT, round_text_chars: MAX_MATERIAL_TEXT } = CONVERSATION_ATTACHMENT_LIMITS;
/** One readable chunk of a long text attachment (aligned with `assistant-round-materials` part sizing). */
export const ATTACHMENT_CHUNK_CHARS = MATERIAL_PART_UNITS;
const TOO_LONG = "材料正文合计过长，请只带需要的片段";
const said = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^[A-Z_]+:\s*/, "");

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

export type ChunkedAssistantMaterial = AssistantMaterial & {
  pages?: number;
  truncated?: boolean;
  chunks?: number;
  total_chars?: number;
  chunk?: { index: number; total: number; offset: number; length: number; total_chars: number };
};

/**
 * The Assistant's files, kept by the platform's material service like any plugin's (platform capability audit §6): the Assistant is a
 * Home-level caller, so what the person brings to any of its works belongs to it in the Home, whichever project a work runs in. A
 * document and a picture are both kept while a round names them, and go when the last work naming them goes with its project
 * (`purgeAssistantProject`).
 */
export const ASSISTANT_ATTACHMENT_OWNER: AttachmentOwner = { plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID, project_id: null };

export interface AssistantAttachmentPort {
  /**
   * `admit` sees a newly read document's text before it is kept, and refuses it by throwing: then nothing is kept. `created` says
   * whether this call kept the bytes or found the same ones already kept (on the strip, or named by a work).
   */
  attach(upload: MaterialUpload, options?: { signal?: AbortSignal; beforeEffect?: () => void | Promise<void>; admit?: (text: string) => void }): Promise<KeptAttachment>;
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
    private readonly store: Pick<AssistantStore, "get" | "rounds"> & Partial<Pick<AssistantStore, "referencesAttachment">>,
    private readonly actorId: string,
    private readonly attachments?: AssistantAttachmentPort,
  ) {}

  checkSend(input: unknown): AssistantMaterial[] {
    const materials = checkMaterials(input);
    checkHeldImages(materials, image => this.holdsImage(image));
    return materials;
  }

  /**
   * A file the person brings, kept by the platform's material service as a conversation attachment (platform capability audit §6, BLIND-20):
   * a picture (PNG, JPEG, GIF, WebP, by its bytes) is kept as it is, for the model to see in the round it goes with; any other file
   * is read once by the platform's readers (PDF, Word, Excel, PowerPoint, text, a picture's words). Long documents are kept whole and
   * delivered as readable chunks rather than silently cut to their beginning. What cannot be read says why; nothing is guessed.
   * `room` is how much text the Send still has room for: a document that does not fit is refused (`assistant.limit`) before it is kept.
   */
  async readAttachment(input: { name: string; data: string; room?: number }, control: { signal?: AbortSignal; beforeEffect?: () => void | Promise<void> } = {}): Promise<ChunkedAssistantMaterial> {
    const name = typeof input?.name === "string" ? cutHead(input.name.trim(), 200) : "";
    if (!name || typeof input.data !== "string" || !input.data) throw assistantErrors.invalid("没有收到文件");
    const attachments = this.attachments;
    if (!attachments) throw assistantErrors.unsupported("当前环境不能保存附件");
    const room = typeof input.room === "number" ? Math.max(0, input.room) : Infinity;
    const tooLong = () => assistantErrors.limit(TOO_LONG);
    let kept: KeptAttachment;
    let refused = false;
    const admit = (text: string) => {
      // Short attachments must fit `room` whole; long attachments are read in chunks so at least the first chunk must fit `room`.
      const needed = text.length > MAX_ATTACHMENT_TEXT ? splitAttachmentChunks(text)[0]!.length : text.length;
      if (needed <= room) return;
      refused = true;
      throw tooLong();
    };
    try { kept = await attachments.attach({ file_name: name, data_base64: input.data }, { ...control, admit }); }
    catch (error) {
      if (refused) throw tooLong();
      throw (error as { code?: string }).code === "material.attachment.unsupported" ? assistantErrors.unsupported(said(error)) : assistantErrors.invalid(said(error));
    }
    try { return await this.useAttachment(name, kept, room, control.signal); }
    finally { kept.keep(); }
  }

  /** A kept attachment as this Send's material; one this call kept but cannot use is let go. */
  private async useAttachment(name: string, kept: KeptAttachment, room: number, signal?: AbortSignal): Promise<ChunkedAssistantMaterial> {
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
    const read = await attachments.read(attached.ref, { as: "text", signal }).catch(async error => {
      await letGo();
      throw assistantErrors.invalid(said(error));
    });
    const whole = read.text ?? "";
    if (!whole.trim()) {
      await letGo();
      const issues = attached.text?.issues.slice(0, 2);
      const details = issues?.length ? uiText.text("common.punctuation.in-parens", { value: issues.join(uiText.text("common.list.separator")) }) : "";
      const title = uiText.text("common.punctuation.quoted", { value: name });
      throw assistantErrors.invalid(`${title}里没有读到文字${details}`);
    }
    const chunks = splitAttachmentChunks(whole);
    const chunked = whole.length > MAX_ATTACHMENT_TEXT;
    const needed = chunked ? chunks[0]!.length : whole.length;
    // The same bytes kept before (on the strip already, or named by a work) were not read again: still someone's, refused as they are.
    if (needed > room) throw assistantErrors.limit(TOO_LONG);
    const upstreamTruncated = attached.text?.truncated === true;
    const pages = attached.text?.pages ?? undefined;
    const noteParts: string[] = [];
    if (pages) noteParts.push(`${pages} 页`);
    if (chunked) noteParts.push(`共 ${chunks.length} 段`);
    if (upstreamTruncated) noteParts.push("只取了前面一部分");
    const note = noteParts.join(uiText.text("common.list.separator"));
    return {
      material_id: `file-${randomUUID()}`,
      kind: "file",
      title: name + (note ? `（${note}）` : ""),
      text: whole,
      file_attachment: attached.ref,
      explicit: true,
      ...(pages ? { pages } : {}),
      ...(chunked ? { chunks: chunks.length, total_chars: whole.length } : {}),
      ...(upstreamTruncated ? { truncated: true } : {}),
    };
  }

  /** Reads a kept document attachment as ordered chunks (or one 1-based chunk) without cutting off the tail. */
  async readAttachmentChunks(
    ref: MaterialRef,
    options: { index?: number; chunkSize?: number; signal?: AbortSignal } = {},
  ): Promise<{ total_chars: number; chunks: AttachmentTextChunk[]; chunk?: AttachmentTextChunk; truncated?: true }> {
    const read = await this.attachments?.read(ref, { as: "text", ...(options.signal ? { signal: options.signal } : {}) }).catch(() => null);
    if (read?.attachment.kind !== "document" || !read.text?.trim()) {
      throw assistantErrors.invalid("附件已读不到，请重新添加");
    }
    const chunks = splitAttachmentChunks(read.text, options.chunkSize);
    const upstreamTruncated = read.attachment.text?.truncated === true;
    if (options.index !== undefined) {
      if (!Number.isInteger(options.index) || options.index < 1 || options.index > chunks.length) {
        throw assistantErrors.invalid(`附件分段编号超出范围（共 ${chunks.length} 段）`);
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
   * Long attachments (past `material_text_chars`) are expanded into ordered readable chunks instead of silently cutting to the beginning.
   */
  async documentInputs(materials: AssistantMaterial[]): Promise<ChunkedAssistantMaterial[]> {
    if (!materials.some(item => item.file_attachment)) return materials;
    const textById = new Map<string, { text: string; truncated: boolean }>();
    let total = 0;
    const resolved: ChunkedAssistantMaterial[] = [];
    for (const item of materials) {
      if (item.file_attachment) {
        const ref = item.file_attachment;
        const key = JSON.stringify([ref.subject.id, ref.pin]);
        let stored = textById.get(key);
        if (!stored) {
          const read = await this.attachments?.read(ref, { as: "text" }).catch(() => null);
          if (read?.attachment.kind !== "document" || !read.text?.trim()) throw assistantErrors.invalid(`文件「${item.title}」已读不到，请重新添加`);
          stored = { text: read.text, truncated: read.attachment.text?.truncated === true };
          textById.set(key, stored);
        }
        if (stored.text.length > MAX_ATTACHMENT_TEXT) {
          const chunks = splitAttachmentChunks(stored.text);
          for (const chunk of chunks) {
            resolved.push({
              ...item,
              material_id: chunk.index === 1 ? item.material_id : `${item.material_id}#part-${chunk.index}`,
              title: `${item.title}（${chunk.index}/${chunk.total}）`,
              text: chunk.text,
              chunks: chunk.total,
              total_chars: stored.text.length,
              chunk: { index: chunk.index, total: chunk.total, offset: chunk.offset, length: chunk.length, total_chars: stored.text.length },
              ...(stored.truncated ? { truncated: true as const } : {}),
            });
          }
          continue;
        }
        total += stored.text.length;
        if (total > MAX_MATERIAL_TEXT) throw assistantErrors.invalid(TOO_LONG);
        resolved.push({ ...item, text: stored.text, ...(stored.truncated ? { truncated: true as const } : {}) });
        continue;
      }
      // Same budget as the composer's ordinary text. Images and registered capabilities have their own limits.
      if (item.kind !== "image" && item.kind !== "capability" && !item.reference) total += item.text?.length ?? 0;
      if (total > MAX_MATERIAL_TEXT) throw assistantErrors.invalid(TOO_LONG);
      resolved.push(item);
    }
    return resolved;
  }

  private sentMaterial(workId: string, materialId: string): AssistantMaterial {
    const work = this.store.get(this.actorId, workId);
    const found = this.store.rounds(work.work_id).flatMap(round => round.materials).find(item => item.material_id === materialId);
    if (!found) throw assistantErrors.not_found("这项工作里没有这份材料");
    return found;
  }

  /** One material a round of this work brought, with its text (whole for kept file attachments, or a requested 1-based chunk), for the person to look at again. */
  async material(workId: string, materialId: string, options: { chunk?: number; chunkSize?: number } = {}): Promise<AssistantMaterialText & { chunks?: number; chunk_index?: number; total_chars?: number }> {
    const found = this.sentMaterial(workId, materialId);
    const read = found.file_attachment ? await this.attachments?.read(found.file_attachment, { as: "text" }) : undefined;
    const text = read ? read.text ?? "" : typeof found.text === "string" ? found.text
      : isExternalSessionMaterial(found) ? "（外部会话内容仅在发送当轮提供给模型，不在助理记录中留存原文）" : undefined;
    // A page brought from the browser says where it came from on its first line.
    const url = text?.match(/^来源：\s*(https?:\/\/\S+)/u)?.[1];
    if (read && text !== undefined) {
      const partMatch = /#part-(\d+)$/u.exec(found.material_id);
      const chunks = splitAttachmentChunks(text, options.chunkSize);
      const requestedChunk = options.chunk ?? (partMatch ? Number.parseInt(partMatch[1]!, 10) : undefined);
      const chosen = requestedChunk !== undefined ? chunks[requestedChunk - 1] : undefined;
      if (requestedChunk !== undefined && !chosen) {
        throw assistantErrors.invalid(`附件分段编号超出范围（共 ${chunks.length} 段）`);
      }
      const upstreamTruncated = read.attachment.text?.truncated === true;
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
      ...(text !== undefined ? { text: cutHead(text, MAX_ATTACHMENT_TEXT), ...(text.length > MAX_ATTACHMENT_TEXT ? { truncated: true } : {}) } : {}),
      ...(url ? { url } : {}), ...(found.source ? { source: { ...found.source } } : {}), ...(found.object ? { object: { ...found.object } } : {}), ...(found.draft ? { draft: true } : {}) };
  }

  /** Only a document carried by one of this person's rounds may be downloaded. */
  async materialOriginal(workId: string, materialId: string, signal: AbortSignal): Promise<{ filename: string; bytes: Uint8Array }> {
    const found = this.sentMaterial(workId, materialId);
    if (!found.file_attachment) throw assistantErrors.not_found("这项工作里没有这份原件");
    const read = await this.attachments?.read(found.file_attachment, { as: "original", signal });
    this.store.get(this.actorId, workId);
    if (read?.attachment.kind !== "document" || !read.original) throw assistantErrors.expired("这份原件已读不到，请重新添加");
    return { filename: read.attachment.title, bytes: read.original };
  }

  /** A picture a work carried, read back for the side panel from the platform's attachments. */
  async materialImage(workId: string, materialId: string): Promise<{ media_type: string; data: string }> {
    const work = this.store.get(this.actorId, workId);
    const found = this.store.rounds(work.work_id).flatMap(round => round.materials).find(item => item.material_id === materialId && item.kind === "image" && item.image);
    if (!found?.image) throw assistantErrors.not_found("这项工作里没有这张图片");
    const gone = assistantErrors.expired("这张图片已不在了，需要时请重新添加这张图片。");
    if (!this.holdsImage(found.image) || !this.attachments) throw gone;
    const read = await this.attachments.read(found.image.attachment, { as: "image" }).catch(() => { throw gone; });
    if (!read.image) throw gone;
    return { media_type: read.image.media_type, data: Buffer.from(read.image.bytes).toString("base64") };
  }

  /** Whether a picture's bytes are still kept for the Assistant. */
  holdsImage(image: NonNullable<AssistantMaterial["image"]>): boolean {
    return !!this.attachments?.holds(image.attachment);
  }
}
