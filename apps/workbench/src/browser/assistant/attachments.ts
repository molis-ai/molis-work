import { fileText } from "@molis-ai/molis-work-plugin-sdk/file-text";
import {
  CONVERSATION_ATTACHMENT_FORMATS, CONVERSATION_ATTACHMENT_LIMITS,
} from "@molis-ai/molis-work-contracts/services/materials";
import type { AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ComposerMaterial } from "@molis-ai/molis-work-contracts/platform/composer";
import type { ComposerAttachmentState } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { readBase64 } from "../browser-utils.js";
import type { Api, ReadText } from "./types.js";

export const createMaterialTitle = (readText: ReadText) => (material: Pick<AssistantMaterial, "title" | "pages" | "chunks" | "truncated" | "terminal">) => {
  if (material.terminal) return readText("workbench.assistant-terminal.title");
  const notes = [];
  if (material.pages) notes.push(readText("workbench.assistant-attachments.pages", { count: material.pages }));
  if (material.chunks) notes.push(readText("workbench.assistant-attachments.chunks", { count: material.chunks }));
  if (material.truncated) notes.push(readText("workbench.assistant-attachments.partial"));
  return notes.length ? readText("workbench.assistant-attachments.title", { name: material.title, notes: globalThis.listArg(notes) }) : material.title;
};

/** A text short enough to travel inside the message itself. */
const INLINE_TEXT_BYTES = 8 * 1024 * 1024;

/** Keep uploaded files by reference. Only materials still on the composer's strip belong to a Send. */
export const createAttachments = ({ readText, api }: { readText: ReadText; api: Api }) => {
  const materialTitle = createMaterialTitle(readText);
  const held = new Map<string, AssistantMaterial>(), limits = CONVERSATION_ATTACHMENT_LIMITS, formats = CONVERSATION_ATTACHMENT_FORMATS;
  // A file the system names no type for (common for a dragged or synced file) is known by its name from the shared material catalog.
  const extOf = (file: File) => (/\.([a-z0-9]+)$/i.exec(file.name || "") || [])[1]?.toLowerCase() || "";
  const typeOf = (file: File) => {
    if (file.type) return file.type;
    const ext = extOf(file);
    return ext && Object.hasOwn(formats.mime_by_extension, ext) ? formats.mime_by_extension[ext] : "";
  };
  const isImage = (file: File) => /^image\//.test(typeOf(file)) || formats.image_extensions.includes(extOf(file));
  const isDocument = (file: File) => formats.document_mimes.includes(typeOf(file)) || formats.document_extensions.includes(extOf(file));
  // Office files without a reader (macro-enabled ones, Pages, Numbers, Keynote) guide export: a spreadsheet keeps its table as CSV, slides and documents keep their words as PDF or plain text.
  const isSheet = (file: File) => formats.unparsed_sheet_extensions.includes(extOf(file));
  const isOffice = (file: File) => formats.unparsed_office_extensions.includes(extOf(file));
  const isText = (file: File) => /^text\//.test(file.type) || formats.text_extensions.includes(extOf(file));
  const tooLarge = (bytes: number = limits.document_bytes) => readText("workbench.assistant-attachments.file-too-large-for-limit", { limit: String(Math.floor(bytes / 1024 / 1024)) });
  // A text the platform knows by its name can be kept as a file; one only the browser calls text travels inside the message.
  const isKnownText = (file: File) => formats.text_extensions.includes(extOf(file));
  const refused = (file: File) => {
    if (isImage(file)) return "";
    if (isDocument(file)) return file.size > limits.document_bytes ? tooLarge() : "";
    if (isSheet(file)) return readText("workbench.assistant-attachments.sheet-save-as-csv-or-pdf");
    if (isOffice(file)) return readText("workbench.assistant-attachments.document-save-as-pdf-or-text");
    if (isText(file)) return isKnownText(file) ? file.size > limits.document_bytes ? tooLarge() : "" : file.size > INLINE_TEXT_BYTES ? tooLarge(INLINE_TEXT_BYTES) : "";
    return readText("workbench.assistant-attachments.only-text-documents-images-can-be-read");
  };
  const isShownImageMime = (mime: string) => formats.shown_image_mimes.some(value => value === mime);
  const shown = (file: File) => isShownImageMime(typeOf(file)) && file.size <= limits.image_bytes;
  // A canvas encodes what it can: a browser without WebP output hands back PNG, so JPEG is asked for then.
  const encode = async (canvas: HTMLCanvasElement, type: string): Promise<Blob | null> => {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.86));
    if (blob && blob.type === type) return blob;
    if (type === "image/jpeg") return null;
    // A browser without WebP output falls back to JPEG, which has no transparency: a see-through picture goes onto white, not black.
    const flat = document.createElement("canvas");
    flat.width = canvas.width;
    flat.height = canvas.height;
    const paint = flat.getContext("2d")!;
    paint.fillStyle = "white";
    paint.fillRect(0, 0, flat.width, flat.height);
    paint.drawImage(canvas, 0, 0);
    return encode(flat, "image/jpeg");
  };
  // The picture drawn again at the same proportions, smaller each time until it fits, a few times at most; null when it cannot be.
  const shrink = async (file: File) => {
    let bitmap;
    try { bitmap = await createImageBitmap(file); } catch { return null; }
    try {
      let scale = 1;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const blob = await encode(canvas, typeOf(file) === "image/jpeg" ? "image/jpeg" : "image/webp");
        if (blob && blob.size <= limits.image_bytes) return new File([blob], file.name.replace(/\.[^.]+$/, "") + (blob.type === "image/webp" ? ".webp" : ".jpg"), { type: blob.type });
        scale *= Math.min(0.9, Math.sqrt(limits.image_bytes / Math.max(blob ? blob.size : limits.image_bytes * 2, 1)) * 0.95);
      }
      return null;
    } catch { return null; }
    finally { bitmap.close(); }
  };
  const pick = (item: Extract<ComposerMaterial, {kind: "material"}>): AssistantMaterial => {
    const { subject, pin } = item.ref;
    return { material_id: "pick-" + crypto.randomUUID(), kind: "object", title: item.title, explicit: true, reference: item.search ? { hit_id: item.search.hit_id } : { material: item.ref },
      ...(item.search ? { text: item.search.snippet, source: { surface: item.search.plugin_id, plugin_id: item.search.plugin_id, title: item.search.plugin_title } } : {}),
      object: { kind: subject.kind, id: subject.id, title: item.title, ...(pin.mode === "current" ? { version: pin.read_revision } : {}) } };
  };
  // A page's own `@` pick (`mention`) is that page's: the Assistant's composer has no `mentions`, so none is the Assistant's to send.
  const materialOf = (item: ComposerMaterial) => item.kind === "material" ? pick(item) : item.kind === "attachment" ? held.get(item.ref) || null : null;
  // A pasted picture comes without a name of its own.
  const named = (file: File) => file.name && file.name !== "image.png" ? file
    : new File([file], readText("workbench.assistant-composer.pasted-image") + "." + ((typeOf(file).split("/")[1] || "png").replace("jpeg", "jpg")), { type: typeOf(file) });
  const read = async (file: File, signal: AbortSignal): Promise<AssistantMaterial> => {
    if (isImage(file)) {
      const { material } = await api<{ material: AssistantMaterial }>("/attachments", "POST", { name: file.name, data: await readBase64(file) }, undefined, signal);
      return { material_id: material.material_id, kind: "image", title: material.title, image: material.image, explicit: true };
    }
    // A long text is kept as a file like any document: a message carries only what fits in one.
    if (isDocument(file) || file.size > INLINE_TEXT_BYTES) {
      const { material } = await api<{ material: AssistantMaterial }>("/attachments", "POST", file, undefined, signal);
      return material;
    }
    const bytes = await file.arrayBuffer().catch(() => { throw new Error(readText("workbench.assistant-attachments.can-t-read-file")); });
    const text = fileText(new Uint8Array(bytes));
    if (text === null) throw new Error(readText("workbench.material.error.encoding"));
    return { material_id: "file-" + crypto.randomUUID(), kind: "file", title: file.name, text, explicit: true };
  };
  return {
    accept: formats.accept,
    /** Read one supported file onto the strip. */
    async upload(file: File, signal: AbortSignal): Promise<ComposerAttachmentState> {
      let one = named(file);
      const why = refused(one);
      if (why) return { state: "failed", reason: why };
      if (isImage(one) && !shown(one)) {
        const known = isShownImageMime(typeOf(one)), smaller = await shrink(one);
        if (!smaller) return { state: "failed", reason: readText(known ? "workbench.assistant-attachments.image-still-over-5-mb" : "workbench.assistant-attachments.only-png-jpeg-gif-web-p-images-can") };
        one = smaller;
      }
      signal.throwIfAborted();
      const material = await read(one, signal);
      signal.throwIfAborted();
      const ref = crypto.randomUUID();
      held.set(ref, material);
      return { state: "attached", ref, title: materialTitle(material), excerpt: material.text };
    },
    release: (ref: string) => { held.delete(ref); },
    /** The material read for an attachment's ref, or null: what the side pane's 待发送 names it as (a picture, a file). */
    material: (ref: string) => held.get(ref) || null,
    take(list: readonly ComposerMaterial[]) {
      const materials: AssistantMaterial[] = [], over: { index: number; reason: string }[] = [], positions = new Map<string, number>();
      list.forEach((item, index) => {
        const material = materialOf(item);
        if (!material) { over.push({ index, reason: readText("workbench.assistant-attachments.can-t-read-file") }); return; }
        materials.push(material); positions.set(material.material_id, index);
      });
      return { materials, over, positions };
    },
  };
};
