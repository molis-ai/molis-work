import { CONVERSATION_ATTACHMENT_LIMITS } from "@molis-ai/molis-work-contracts/services/materials";
import { BROUGHT_TEXT_SCRIPT } from "./brought-text.js";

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
 * What one Send may carry is the contract's `CONVERSATION_ATTACHMENT_LIMITS`, the one copy the Host checks again: a text file
 * longer than one file's share brings its beginning and its title says so, and a file past the count or the text of one Send
 * says so on its own row the moment it is attached (audit 17B §1), not when Send is pressed.
 *
 * `take` turns what the composer hands over into the Host's materials (implementation-plan §3.3): an attachment is the material
 * read for it; a source's pick is an object reference its owner checks again (`source` shown only, as `capability`). It checks
 * the same limits again, for files attached at the same moment, and the ones over say so on their own rows.
 */
export const ASSISTANT_ATTACHMENTS_FACTORY_SCRIPT = String.raw`({ readText, api }) => {
  const held = new Map(), limits = ${JSON.stringify(CONVERSATION_ATTACHMENT_LIMITS)}, bringText = ${BROUGHT_TEXT_SCRIPT};
  // A file the system names no type for (common for a dragged or synced file) is known by its name, as the Host knows it by its bytes.
  const NAMED_TYPES = { __proto__: null, png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", pdf: "application/pdf" };
  const typeOf = (file) => file.type || NAMED_TYPES[(/\.([a-z0-9]+)$/i.exec(file.name || "") || [])[1]?.toLowerCase()] || "";
  const readBase64 = (file) => new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(",")[1] || ""); reader.onerror = () => reject(reader.error); reader.readAsDataURL(file); });
  const isImage = (file) => /^image\//.test(typeOf(file)) || /\.(png|jpe?g|gif|webp|heic|heif|bmp|tiff?|svg)$/i.test(file.name);
  const isDocument = (file) => typeOf(file) === "application/pdf"
    || typeOf(file) === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    || typeOf(file) === "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    || /\.(pdf|docx|xlsx|pptx)$/i.test(file.name);
  // Legacy / non-OOXML office files are not read yet: a legacy sheet keeps its table as CSV, legacy slides and documents keep their words as PDF or plain text.
  const isSheet = (file) => /\.(xls|xlsm|ods|numbers)$/i.test(file.name);
  const isOffice = (file) => /\.(ppt|odp|key|docm?|odt|rtf|pages)$/i.test(file.name);
  const isText = (file) => /^text\//.test(file.type) || /\.(txt|md|markdown|csv|tsv|json|jsonl|ya?ml|xml|html?|css|js|mjs|ts|tsx|jsx|py|rb|go|rs|java|kt|swift|c|h|cpp|sql|sh|log|ini|toml)$/i.test(file.name);
  const refused = (file) => {
    if (isImage(file)) return "";
    if (isDocument(file)) return file.size > limits.document_bytes ? readText("workbench.assistant-attachments.file-over-25-mb-bring-only-part-need") : "";
    if (isSheet(file)) return readText("workbench.assistant-attachments.sheet-save-as-csv-or-pdf");
    if (isOffice(file)) return readText("workbench.assistant-attachments.document-save-as-pdf-or-text");
    return isText(file) ? "" : readText("workbench.assistant-attachments.only-text-documents-images-can-be-read");
  };
  const shown = (file) => /^image\/(png|jpeg|gif|webp)$/.test(typeOf(file)) && file.size <= limits.image_bytes;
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
  // One Send's tally: a material that fits is counted, one past a limit says which and is not.
  const number = (count) => ({ kind: "number", number: count, style: "decimal" });
  const fits = (sum, material) => {
    const carried = material.kind === "image" || material.reference ? 0
      : material.file_attachment ? Math.min((material.text || "").length, limits.material_text_chars)
      : (material.text || "").length;
    const next = { count: sum.count + 1, text: sum.text + carried };
    if (next.count > limits.round_materials) return readText("workbench.assistant-attachments.most-materials-time", { count: number(limits.round_materials) });
    if (next.text > limits.round_text_chars) return readText("workbench.assistant-attachments.text-over-total-bring-only-part-need", { count: number(limits.round_text_chars) });
    Object.assign(sum, next);
    return "";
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
  const read = async (file, room) => {
    if (isImage(file)) {
      const { material } = await api("/attachments", "POST", { name: file.name, data: await readBase64(file) });
      return { material_id: material.material_id, kind: "image", title: material.title, image: material.image, explicit: true };
    }
    if (isDocument(file)) {
      // The Host keeps a document only if its text fits what this Send has room for; one that does not is let go there, not kept.
      const { material } = await api("/attachments", "POST", { name: file.name, data: await readBase64(file), room });
      return { material_id: material.material_id, kind: "file", title: material.title, text: material.text,
        ...(material.file_attachment ? { file_attachment: material.file_attachment } : {}), explicit: true };
    }
    // Only as much is read as one file may bring: a character is at most four bytes.
    let head;
    const bytes = limits.material_text_chars * 4, part = file.size > bytes;
    try { head = await file.slice(0, bytes).text(); }
    catch { throw new Error(readText("workbench.assistant-attachments.can-t-read-file")); }
    // A file read in part may end in half a character: it is dropped, and the title says only the beginning came.
    if (part) head = head.replace(/\uFFFD$/u, "");
    return { material_id: "file-" + crypto.randomUUID(), kind: "file", ...bringText(file.name, head, limits.material_text_chars, part), explicit: true };
  };
  return {
    accept: ".txt,.md,.markdown,.csv,.tsv,.json,.log,.xml,.yaml,.yml,.html,.htm,.pdf,application/pdf,.docx,.xlsx,.pptx,text/*,image/png,image/jpeg,image/gif,image/webp,.heic,.heif,image/heic,image/heif",
    /** One file onto the strip, beside what the strip already carries: a file past one Send's limits says so now. */
    async upload(file, beside = []) {
      let one = named(file);
      const why = refused(one);
      if (why) return { state: "failed", reason: why };
      if (isImage(one) && !shown(one)) {
        const known = /^image\/(png|jpeg|gif|webp)$/.test(typeOf(one)), smaller = await shrink(one);
        if (!smaller) return { state: "failed", reason: readText(known ? "workbench.assistant-attachments.image-still-over-5-mb" : "workbench.assistant-attachments.only-png-jpeg-gif-web-p-images-can") };
        one = smaller;
      }
      const sum = { count: 0, text: 0 };
      beside.forEach((item) => { const material = materialOf(item); if (material) fits(sum, material); });
      // The count is known before anything is read or kept; the text only after.
      const early = fits({ ...sum }, { kind: isImage(one) ? "image" : "file" });
      if (early) return { state: "failed", reason: early };
      let material;
      try { material = await read(one, limits.round_text_chars - sum.text); }
      catch (error) {
        if (error && error.code === "assistant.limit") return { state: "failed", reason: readText("workbench.assistant-attachments.text-over-total-bring-only-part-need", { count: number(limits.round_text_chars) }) };
        throw error;
      }
      const over = fits(sum, material);
      if (over) return { state: "failed", reason: over };
      held.set(material.material_id, material);
      return { state: "attached", ref: material.material_id, title: material.title };
    },
    /** The material read for an attachment's ref, or null: what the side pane's 待发送 names it as (a picture, a file). */
    material: (ref) => held.get(ref) || null,
    take(list) {
      const materials = [], over = [], positions = new Map(), sum = { count: 0, text: 0 };
      list.forEach((item, index) => {
        const material = materialOf(item);
        if (!material) { over.push({ index, reason: readText("workbench.assistant-attachments.can-t-read-file") }); return; }
        const reason = fits(sum, material);
        if (reason) over.push({ index, reason });
        else { materials.push(material); positions.set(material.material_id, index); }
      });
      return { materials, over, positions };
    },
  };
}`;
