import { isImageModelApiFormat } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { GeneratedImage, ImageJob } from "./contract.js";
import { imagesErrors } from "./error.js";
import { checkedImage } from "./providers.js";

export const portableColumns = ['id','project_id','connection_name','api_format','model','prompt','size','aspect_ratio','status','error','created_at','finished_at'] as const;
export const imageExtensions = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" } as const;

/** The file tab and publishing use the same identity. A standalone picture opens directly by its own record. */
export function pictureId(job: ImageJob, image: GeneratedImage): string {
  return job.status === "saved" ? job.id : job.id + "/" + image.id;
}

export interface PortableImage {
  id: string;
  mime_type: GeneratedImage["mime_type"];
  byte_length: number;
  data_base64: string;
}

interface PortableImageRecord {
  format: 1;
  spaceId: string;
  project: { id: string; title: string };
  record: Record<(typeof portableColumns)[number], string | null>;
  images: PortableImage[];
}

export function parsePortableImageKey(key: string, purpose: "sync" | "copy" = "sync") {
  const parts: unknown = JSON.parse(key);
  if (!Array.isArray(parts) || parts.length !== 3 || parts[1] !== "image"
    || !parts.every(part => typeof part === "string" && part.length > 0 && part.length <= 80)) {
    throw imagesErrors.invalid(purpose === "copy" ? "Invalid image copy key" : "Invalid image sync key", { key: "common.error.invalid" });
  }
  return { projectId: String(parts[0]), id: String(parts[2]) };
}

export function portableImageBytes(value: PortableImage): Buffer {
  if (!value || Object.keys(value).sort().join(",") !== "byte_length,data_base64,id,mime_type"
    || typeof value.id !== "string" || !value.id || value.id.length > 100
    || !Object.hasOwn(imageExtensions, value.mime_type) || typeof value.data_base64 !== "string"
    || !Number.isSafeInteger(value.byte_length) || value.byte_length < 1) {
    throw imagesErrors.invalid("Invalid synced image format", { key: "common.error.invalid" });
  }
  const bytes = Buffer.from(value.data_base64, "base64");
  if (bytes.length !== value.byte_length || bytes.toString("base64") !== value.data_base64) {
    throw imagesErrors.invalid("Synced image failed its integrity check", { key: "common.error.invalid" });
  }
  try {
    checkedImage(bytes, value.mime_type);
  } catch {
    throw imagesErrors.invalid("Synced image bytes do not match the media type", { key: "common.error.invalid" });
  }
  return bytes;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw imagesErrors.invalid("Image sync record must be an object", { key: "common.error.invalid" });
  return value as Record<string, unknown>;
}

export function validateImageValue(value: unknown, spaceId: string, projectId: string, id: string): PortableImageRecord {
  const wire = object(value), project = object(wire.project), row = object(wire.record);
  if (Object.keys(wire).sort().join(",") !== "format,images,project,record,spaceId"
    || wire.format !== 1 || wire.spaceId !== spaceId
    || Object.keys(project).sort().join(",") !== "id,title" || project.id !== projectId
    || typeof project.title !== "string" || !project.title.trim()) {
    throw imagesErrors.invalid("Image sync record does not match the space or project", { key: "common.error.invalid" });
  }
  if (Object.keys(row).sort().join(",") !== [...portableColumns].sort().join(",")
    || row.id !== id || row.project_id !== projectId
    || !portableColumns.every(column => typeof row[column] === "string" || (column === "finished_at" && row[column] === null))
    || (row.status === "saved"
      ? row.api_format !== "" || row.model !== "" || row.connection_name !== "" || row.finished_at !== null || row.error !== ""
      : !["succeeded", "failed", "cancelled", "interrupted"].includes(String(row.status)) || !isImageModelApiFormat(row.api_format))
    || !String(row.prompt).trim() || !Number.isFinite(Date.parse(String(row.created_at)))
    || (row.finished_at !== null && !Number.isFinite(Date.parse(String(row.finished_at))))
    || !Array.isArray(wire.images) || wire.images.length > (row.status === "saved" ? 1 : 100)) {
    throw imagesErrors.invalid("Invalid fields in synced image job", { key: "common.error.invalid" });
  }
  const ids = new Set<string>();
  for (const image of wire.images) {
    const item = object(image);
    if (typeof item.id !== "string" || ids.has(item.id)) throw imagesErrors.invalid("Invalid or duplicate image ID", { key: "common.error.invalid" });
    ids.add(item.id);
    portableImageBytes(image as PortableImage);
  }
  return value as PortableImageRecord;
}
