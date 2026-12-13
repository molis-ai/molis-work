import { CONVERSATION_ATTACHMENT_FORMATS, CONVERSATION_ATTACHMENT_LIMITS } from "@molis-ai/molis-work-contracts/services/materials";

export const ASSISTANT_MATERIAL_TITLE = String.raw`(material) => {
  const notes = [];
  if (material.pages) notes.push(readText("workbench.assistant-attachments.pages", { count: material.pages }));
  if (material.chunks) notes.push(readText("workbench.assistant-attachments.chunks", { count: material.chunks }));
  if (material.truncated) notes.push(readText("workbench.assistant-attachments.partial"));
  return notes.length ? readText("workbench.assistant-attachments.title", { name: material.title, notes: globalThis.listArg(notes) }) : material.title;
}`;

/**
 * The composer's upload for the Assistant (unified-input K3; specs/visual-ui-experience §composer-mentions, VUX-16, VUX-18): a
 * file picked, pasted or dropped on the composer comes here, and the composer's own strip says how it went (读取中, then its name,
 * a picture with its preview, or why it cannot go, with × to let it go; a read the Host could not do throws, so its row offers 重试). Text is read here and sent as the person's own material; a picture, a PDF,
 * or a Word file goes to the Host (`POST /api/assistant/attachments`), which keeps it as a conversation attachment of the
 * platform's material service: a picture is shown to the model in the round it is sent with, and a document is read once by the
 * platform's readers (a PDF's text or its scanned pages, Word). `refused` says why a file cannot go before anything is read
 * (other binary files would reach the model as noise; audio and video are not transcribed on this machine, batch 112; a spreadsheet
 * or a slide deck is not read yet, and the row says to save a sheet as CSV or PDF, slides or a document as PDF or plain text). A picture over what a model takes in one image,
 * or of a kind the model is not shown (HEIC and the like), is drawn again here at the same proportions, smaller, before it goes; only
 * one that still does not fit says so. How many pictures one Send shows is not counted here: the model's runtime says when a round
 * is more than it takes, and the person is told its reason (batch 113, BLIND-20).
 *
 * File sizes are checked before upload. The Host checks the count against the personal setting at Send. Text goes to the Host whole;
 * the receiving round can read longer originals by range.
 *
 * `take` turns what the composer hands over into the Host's materials (implementation-plan §3.3): an attachment is the material
 * read for it; a source's pick is an object reference its owner checks again (`source` shown only, as `capability`). It checks
 * the same limits again, for files attached at the same moment, and the ones over say so on their own rows.
 */
export const ASSISTANT_ATTACHMENTS_FACTORY_SCRIPT = String.raw`({ readText, api }) => {
  const materialTitle = ${ASSISTANT_MATERIAL_TITLE};
  const held = new Map(), limits = ${JSON.stringify(CONVERSATION_ATTACHMENT_LIMITS)}, formats = ${JSON.stringify(CONVERSATION_ATTACHMENT_FORMATS)};
  // A file the system names no type for (common for a dragged or synced file) is known by its name from the shared material catalog.
  const extOf = (file) => (/\.([a-z0-9]+)$/i.exec(file.name || "") || [])[1]?.toLowerCase() || "";
  const typeOf = (file) => {
    if (file.type) return file.type;
    const ext = extOf(file);
    return ext && Object.hasOwn(formats.mime_by_extension, ext) ? formats.mime_by_extension[ext] : "";
  };
  const readBase64 = (file) => new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(",")[1] || ""); reader.onerror = () => reject(reader.error); reader.readAsDataURL(file); });
  const isImage = (file) => /^image\//.test(typeOf(file)) || formats.image_extensions.includes(extOf(file));
  const isDocument = (file) => formats.document_mimes.includes(typeOf(file)) || formats.document_extensions.includes(extOf(file));
  // Non-OOXML office files without a direct reader guide export: a spreadsheet keeps its table as CSV, slides and documents keep their words as PDF or plain text.
  const isSheet = (file) => formats.unparsed_sheet_extensions.includes(extOf(file));
  const isOffice = (file) => formats.unparsed_office_extensions.includes(extOf(file));
  const isText = (file) => /^text\//.test(file.type) || formats.text_extensions.includes(extOf(file));
  const refused = (file) => {
    if (isImage(file)) return "";
    if (isDocument(file)) return file.size > limits.document_bytes ? readText("workbench.assistant-attachments.file-over-25-mb-bring-only-part-need") : "";
    if (isSheet(file)) return readText("workbench.assistant-attachments.sheet-save-as-csv-or-pdf");
    if (isOffice(file)) return readText("workbench.assistant-attachments.document-save-as-pdf-or-text");
    if (isText(file)) return file.size > limits.document_bytes ? readText("workbench.assistant-attachments.file-over-25-mb-bring-only-part-need") : "";
    return readText("workbench.assistant-attachments.only-text-documents-images-can-be-read");
  };
  const isShownImageMime = (mime) => formats.shown_image_mimes.includes(mime);
  const shown = (file) => isShownImageMime(typeOf(file)) && file.size <= limits.image_bytes;
  // A canvas encodes what it can: a browser without WebP output hands back PNG, so JPEG is asked for then.
  const encode = async (canvas, type) => {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.86));
    if (blob && blob.type === type) return blob;
    if (type === "image/jpeg") return null;
    // A browser without WebP output falls back to JPEG, which has no transparency: a see-through picture goes onto white, not black.
    const flat = document.createElement("canvas");
    flat.width = canvas.width;
    flat.height = canvas.height;
    const paint = flat.getContext("2d");
    paint.fillStyle = "white";
    paint.fillRect(0, 0, flat.width, flat.height);
    paint.drawImage(canvas, 0, 0);
    return encode(flat, "image/jpeg");
  };
  // The picture drawn again at the same proportions, smaller each time until it fits, a few times at most; null when it cannot be.
  const shrink = async (file) => {
    let bitmap;
    try { bitmap = await createImageBitmap(file); } catch { return null; }
    try {
      let scale = 1;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const blob = await encode(canvas, typeOf(file) === "image/jpeg" ? "image/jpeg" : "image/webp");
        if (blob && blob.size <= limits.image_bytes) return new File([blob], file.name.replace(/\.[^.]+$/, "") + (blob.type === "image/webp" ? ".webp" : ".jpg"), { type: blob.type });
        scale *= Math.min(0.9, Math.sqrt(limits.image_bytes / Math.max(blob ? blob.size : limits.image_bytes * 2, 1)) * 0.95);
      }
      return null;
    } catch { return null; }
    finally { bitmap.close(); }
  };
  const pick = (item) => {
    const { subject, pin } = item.ref;
    return { material_id: "pick-" + crypto.randomUUID(), kind: "object", title: item.title, explicit: true, reference: item.search ? { hit_id: item.search.hit_id } : { material: item.ref },
      ...(item.search ? { text: item.search.snippet, source: { surface: item.search.plugin_id, plugin_id: item.search.plugin_id, title: item.search.plugin_title } } : {}),
      object: { kind: subject.kind, id: subject.id, title: item.title, ...(pin.mode === "current" ? { version: pin.read_revision } : {}) }, capability: { ...item.source, title: item.title } };
  };
  const materialOf = (item) => item.kind === "material" ? pick(item) : held.get(item.ref) || null;
  // A pasted picture comes without a name of its own.
  const named = (file) => file.name && file.name !== "image.png" ? file
    : new File([file], readText("workbench.assistant-composer.pasted-image") + "." + ((typeOf(file).split("/")[1] || "png").replace("jpeg", "jpg")), { type: typeOf(file) });
  const read = async (file) => {
    if (isImage(file)) {
      const { material } = await api("/attachments", "POST", { name: file.name, data: await readBase64(file) });
      return { material_id: material.material_id, kind: "image", title: material.title, image: material.image, explicit: true };
    }
    if (isDocument(file)) {
      const { material } = await api("/attachments", "POST", { name: file.name, data: await readBase64(file) });
      return material;
    }
    try {
      return { material_id: "file-" + crypto.randomUUID(), kind: "file", title: file.name, text: await file.text(), explicit: true };
    } catch { throw new Error(readText("workbench.assistant-attachments.can-t-read-file")); }
  };
  return {
    accept: formats.accept,
    /** Read one supported file onto the strip. */
    async upload(file) {
      let one = named(file);
      const why = refused(one);
      if (why) return { state: "failed", reason: why };
      if (isImage(one) && !shown(one)) {
        const known = isShownImageMime(typeOf(one)), smaller = await shrink(one);
        if (!smaller) return { state: "failed", reason: readText(known ? "workbench.assistant-attachments.image-still-over-5-mb" : "workbench.assistant-attachments.only-png-jpeg-gif-web-p-images-can") };
        one = smaller;
      }
      const material = await read(one);
      held.set(material.material_id, material);
      return { state: "attached", ref: material.material_id, title: materialTitle(material) };
    },
    /** The material read for an attachment's ref, or null: what the side pane's 待发送 names it as (a picture, a file). */
    material: (ref) => held.get(ref) || null,
    take(list) {
      const materials = [], over = [], positions = new Map();
      list.forEach((item, index) => {
        const material = materialOf(item);
        if (!material) { over.push({ index, reason: readText("workbench.assistant-attachments.can-t-read-file") }); return; }
        materials.push(material); positions.set(material.material_id, index);
      });
      return { materials, over, positions };
    },
  };
}`;
