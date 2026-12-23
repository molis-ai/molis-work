import { CONVERSATION_ATTACHMENT_IMAGE_TYPES, materialFormatOf } from "@molis-ai/molis-work-contracts/services/materials";
import { editableFile } from "./action-schema.js";
import type { ShelfItemReadable, ShelfItemRecord, ShelfMaterialPorts, ShelfReadable, ShelfRecipeAvailability } from "./contract.js";

type Named = Pick<ShelfItemRecord, "kind" | "name" | "mime">;

/** The name the platform's readers are given: they go by the extension, and Shelf also knows a PDF or a picture by its type alone. */
export function readerName({ kind, name, mime }: Named): string {
  if (kind === "pdf") return "source.pdf";
  return kind === "image" && materialFormatOf(name)?.extractor !== "image" ? `source.${mime.slice("image/".length)}` : name;
}

/** Whether a picture of this format can go into a model request as it is. */
export const pictureForModel = (name: string, mime = ""): boolean =>
  [materialFormatOf(name)?.mime, mime].some(type => (CONVERSATION_ATTACHMENT_IMAGE_TYPES as readonly (string | undefined)[]).includes(type));

/** What can read this item, as the platform's own readers answer for its name: the page, the bar and the job check all go by this one mark. */
export function itemReadable(item: Named & Pick<ShelfItemRecord, "sensitive" | "reference_only">, materials: ShelfMaterialPorts): ShelfItemReadable {
  const both = (answer: ShelfReadable): ShelfItemReadable => ({ device: answer, model: answer });
  if (item.sensitive) return both("sensitive");
  if (item.reference_only) return both("reference_only");
  const read = materials.reads?.(readerName(item)) ? "yes" : "format";
  switch (item.kind) {
    case "image":
      return { device: read === "yes" && !materials.imageTextAvailable?.() ? "no_ocr" : read, model: pictureForModel(item.name, item.mime) ? "yes" : "format" };
    // What is in a folder is read file by file, and each one that cannot be is left out of the run.
    case "folder": case "markdown": case "text": case "url": case "website": return { device: read, model: "yes" };
    default: return editableFile(item.kind, item.name) ? both("yes") : both(read);
  }
}

/** Whether the bytes of this item are its words: what can be quoted, or go into a document as text. */
export const itemWords = ({ kind, name }: Named): boolean => kind === "url" || kind === "website" || editableFile(kind, name);

/**
 * Why an action cannot take this item: it is not one the action is for (`kind`), or nothing here can read it. Null when it can. What is
 * text already has nothing for this device to turn into text.
 */
export function unfit(action: Pick<ShelfRecipeAvailability, "accepts" | "requires_agent">, item: Pick<ShelfItemRecord, "kind" | "name">, readable: ShelfItemReadable): "kind" | Exclude<ShelfReadable, "yes"> | null {
  if (!action.accepts.includes(item.kind) || (!action.requires_agent && editableFile(item.kind, item.name))) return "kind";
  const answer = action.requires_agent ? readable.model : readable.device;
  return answer === "yes" ? null : answer;
}
