import { createHash } from "node:crypto";
import { isImageModelApiFormat } from "@molis-ai/molis-work-contracts/services/models";
import { OVERVIEW_TABLE, type PluginOwnerFilesClient, type PluginOwnerFilesReader, type PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AggregateReplicaContext } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { PluginSyncBusinessReader, PluginSyncCollectionDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { SyncBlobReference } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import type { ProjectCopyAsset, ProjectCopyIdentity, ProjectCopyReference } from "@molis-ai/molis-work-contracts/services/placement";
import { createSyncJsonContent, isIsoTimestamp, isRecord, sha256Json, sqlPlaceholders } from "@molis-ai/molis-work-plugin-sdk";
import { IMAGES_PLUGIN_ID, type GeneratedImage, type ImageJob } from "./contract.js";
import { IMAGES_ASSETS } from "./declarations.js";
import { checkedImage, imagesErrors } from "./providers.js";

export const portableColumns = ["id", "project_id", "connection_name", "api_format", "model", "prompt", "size", "aspect_ratio", "status", "error", "created_at", "finished_at"] as const;
export const imageExtensions = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" } as const;

/** The file tab and publishing use the same identity. A standalone picture opens directly by its own record. */
export function pictureId(job: ImageJob, image: GeneratedImage): string {
  return job.status === "saved" ? job.id : `${job.id}/${image.id}`;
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

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

function parsePortableImageKey(key: string, purpose: "sync" | "copy" = "sync") {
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

function asObject(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw imagesErrors.invalid("Image sync record must be an object", { key: "common.error.invalid" });
  return value;
}

function validateImageValue(value: unknown, spaceId: string, projectId: string, id: string): PortableImageRecord {
  const wire = asObject(value), project = asObject(wire.project), row = asObject(wire.record);
  if (Object.keys(wire).sort().join(",") !== "format,images,project,record,spaceId"
    || wire.format !== 1 || wire.spaceId !== spaceId
    || Object.keys(project).sort().join(",") !== "id,title" || project.id !== projectId
    || typeof project.title !== "string" || !project.title.trim()) {
    throw imagesErrors.invalid("Image sync record does not match the space or project", { key: "common.error.invalid" });
  }
  // A saved picture starts without a caption. A recipe or generation still needs its prompt.
  const uncaptioned = row.status === "saved" && row.prompt === "" && row.size === "" && row.aspect_ratio === ""
    && Array.isArray(wire.images) && wire.images.length === 1;
  if (Object.keys(row).sort().join(",") !== [...portableColumns].sort().join(",")
    || row.id !== id || row.project_id !== projectId
    || !portableColumns.every(column => typeof row[column] === "string" || (column === "finished_at" && row[column] === null))
    || (row.status === "saved"
      ? row.api_format !== "" || row.model !== "" || row.connection_name !== "" || row.finished_at !== null || row.error !== ""
      : !["succeeded", "failed", "cancelled", "interrupted"].includes(String(row.status)) || !isImageModelApiFormat(row.api_format))
    || (!uncaptioned && !String(row.prompt).trim()) || !isIsoTimestamp(row.created_at)
    || (row.finished_at !== null && !isIsoTimestamp(row.finished_at))
    || !Array.isArray(wire.images) || wire.images.length > (row.status === "saved" ? 1 : 100)) {
    throw imagesErrors.invalid("Invalid fields in synced image job", { key: "common.error.invalid" });
  }
  const ids = new Set<string>();
  for (const image of wire.images) {
    const item = asObject(image);
    if (typeof item.id !== "string" || ids.has(item.id)) throw imagesErrors.invalid("Invalid or duplicate image ID", { key: "common.error.invalid" });
    ids.add(item.id);
    portableImageBytes(image as PortableImage);
  }
  return value as PortableImageRecord;
}

/** Read only owner-recorded names through the Runtime's declared file service. */
export function readPortableImage(
  files: PluginOwnerFilesReader,
  image: GeneratedImage,
  options: { checkName?: boolean; missingMessage?: string; missingOriginal?: boolean } = {},
): PortableImage {
  const { checkName = true, missingMessage = "Local image is missing or has the wrong length", missingOriginal = false } = options;
  if (checkName && !/^[a-f0-9-]+\.(png|jpg|webp)$/.test(image.filename)) throw imagesErrors.invalid("Invalid local image filename", { key: "common.error.invalid" });
  const bytes = files.read(`${IMAGES_ASSETS}/${image.filename}`);
  if (!bytes || bytes.byteLength !== image.byte_length) {
    throw imagesErrors.invalid(missingMessage, { key: missingOriginal ? "images.error.original-missing" : "common.error.invalid" });
  }
  const value = { id: image.id, mime_type: image.mime_type, byte_length: image.byte_length, data_base64: Buffer.from(bytes).toString("base64") };
  portableImageBytes(value);
  return value;
}

function imageReference(jobId: string, image: PortableImage, bytes: Buffer): GeneratedImage {
  const filename = `${sha256Json([jobId, image.id, sha256(bytes)])}.${imageExtensions[image.mime_type]}`;
  return { id: image.id, mime_type: image.mime_type, byte_length: image.byte_length, filename };
}

/** Receive commits only already materialized, immutable content. Never opens a native path. */
function preparedImages(files: PluginOwnerFilesReader, jobId: string, images: PortableImage[]): GeneratedImage[] {
  return images.map(image => {
    const reference = imageReference(jobId, image, portableImageBytes(image)), present = readPortableImage(files, reference);
    if (present.data_base64 !== image.data_base64) throw imagesErrors.invalid("Target image differs from the retained original", { key: "common.error.invalid" });
    return reference;
  });
}

async function prepareImages(files: PluginOwnerFilesClient, jobId: string, images: PortableImage[], authorize: () => void): Promise<void> {
  const prepared = images.map(image => {
    const bytes = portableImageBytes(image);
    return { image, reference: imageReference(jobId, image, bytes), bytes };
  });
  authorize();
  await files.write(writer => {
    authorize();
    writer.mkdir(IMAGES_ASSETS);
    for (const { image, reference, bytes } of prepared) {
      authorize();
      const path = `${IMAGES_ASSETS}/${reference.filename}`;
      if (writer.stat(path)) {
        const present = readPortableImage(writer, reference);
        if (present.data_base64 !== image.data_base64) throw imagesErrors.invalid("Target image differs from the retained original", { key: "common.error.invalid" });
      } else writer.writeFile(path, bytes, "create");
    }
    authorize();
  });
  authorize();
}

export function createImagesSyncContent(context: { spaceId: string; authorize(): void }, files: PluginOwnerFilesClient) {
  const codec = createSyncJsonContent({
    ...context,
    project(_key, input, put) {
      const wire = input as { images: PortableImage[] };
      return { ...wire, images: wire.images.map(image => ({ ...image, data_base64: put(portableImageBytes(image)) })) };
    },
    async restore(_key, input, read) {
      const wire = input as { images: (Omit<PortableImage, "data_base64"> & { data_base64: SyncBlobReference })[] };
      if (!Array.isArray(wire.images) || wire.images.length > 100) throw imagesErrors.invalid("Invalid synced image list", { key: "common.error.invalid" });
      const images: PortableImage[] = [];
      for (const image of wire.images) {
        images.push({ ...image, data_base64: Buffer.from(await read(image.data_base64)).toString("base64") });
        portableImageBytes(images.at(-1)!);
      }
      return { ...wire, images };
    },
  });
  const prepare = async (key: string, value: unknown) => {
    context.authorize();
    if (value === null) return;
    const { projectId, id } = parsePortableImageKey(key);
    const wire = validateImageValue(value, context.spaceId, projectId, id);
    await prepareImages(files, id, wire.images, context.authorize);
  };
  return {
    ...codec,
    prepare,
    async decode(key: string, value: unknown, read: (reference: SyncBlobReference) => Promise<Uint8Array>) {
      const result = await codec.decode(key, value, read);
      await prepare(key, result);
      return result;
    },
  };
}

const copyKind = `${IMAGES_PLUGIN_ID}:image`;
const comparable = (value: PortableImageRecord) => JSON.stringify([
  value.format, value.spaceId, value.project.id, value.project.title,
  Object.keys(value.record).sort().map(key => [key, Reflect.get(value.record, key)]),
  value.images.map(image => [image.id, image.mime_type, image.byte_length, image.data_base64]),
]);

/** Business identity and projection only. The platform owns leases, transactions and prior-deletion checks. */
export const imagesCopy = {
  kind: copyKind,
  keys(db: PluginSyncBusinessReader, projectId: string): readonly string[] {
    // The reader is the partition's own library: every job in it is that partition's.
    return db.prepare("SELECT id FROM jobs ORDER BY id").all().map(row => JSON.stringify([projectId, "image", row.id]));
  },
  key(reference: ProjectCopyReference): string {
    if (reference.kind !== copyKind || typeof reference.projectId !== "string") throw imagesErrors.invalid("Invalid image copy reference", { key: "common.error.invalid" });
    const key = JSON.stringify([reference.projectId, "image", reference.id]);
    parsePortableImageKey(key, "copy");
    return key;
  },
  validate(asset: ProjectCopyAsset, context: AggregateReplicaContext): void {
    context.authorize();
    const { projectId, id } = parsePortableImageKey(asset.key, "copy");
    context.project(projectId);
    validateImageValue(asset.value, context.spaceId, projectId, id);
  },
  references(_asset: ProjectCopyAsset): readonly ProjectCopyReference[] { return []; },
  fork(asset: ProjectCopyAsset, identity: ProjectCopyIdentity): ProjectCopyAsset {
    const { projectId, id: originalId } = parsePortableImageKey(asset.key, "copy");
    const original = validateImageValue(asset.value, identity.sourceSpaceId, projectId, originalId);
    if (identity.sourceProjectId !== projectId || !identity.targetProjectId || identity.targetSpaceId === identity.sourceSpaceId || identity.project(projectId) !== identity.targetProjectId) {
      throw imagesErrors.invalid("Invalid space mapping for image copy", { key: "common.error.invalid" });
    }
    const id = identity.id(copyKind, originalId), value = structuredClone(original);
    if (!id || id === originalId || id.length > 80 || identity.targetProjectId === projectId) {
      throw imagesErrors.invalid("Image copy needs distinct job and project IDs", { key: "common.error.invalid" });
    }
    value.spaceId = identity.targetSpaceId;
    value.project = { id: identity.targetProjectId, title: identity.targetTitle };
    value.record.id = id;
    value.record.project_id = identity.targetProjectId;
    value.images = value.images.map(image => ({ ...image, id: identity.id(`${copyKind}.image`, image.id) }));
    validateImageValue(value, value.spaceId, identity.targetProjectId, id);
    return { key: JSON.stringify([identity.targetProjectId, "image", id]), value };
  },
  equivalent(left: unknown, right: unknown): boolean {
    return comparable(left as PortableImageRecord) === comparable(right as PortableImageRecord);
  },
};

export const imagesTracking: PluginSyncCollectionDefinition["tracking"] = [{ table: "jobs", key: [{ scope: "projectId" }, { literal: "image" }, { column: "id" }] }];

/** One partition's images (batch 108): a key names its partition (`[partition, "image", id]`), and a key of another partition is refused here. */
export function imagesCollection(files: PluginOwnerFilesReader, partition: string): PluginSyncCollectionDefinition {
  return {
    statusScope: "library", tracking: imagesTracking, copy: imagesCopy, create(db, context) {
      const local = (projectId: string, id: string) => {
        if (projectId !== partition) throw imagesErrors.invalid("Image key belongs to another project", { key: "common.error.invalid" });
        const row = db.prepare("SELECT * FROM jobs WHERE id=?").get(id);
        return row && Object.assign(row, { project_id: partition });
      };
      return {
        authorizeKey(key) { context.project(parsePortableImageKey(key).projectId); },
        belongsToProject: (key: string, projectId: string) => parsePortableImageKey(key).projectId === projectId,
        canUpload(key: string) {
          const { projectId, id } = parsePortableImageKey(key);
          return context.canUploadProject(projectId) && local(projectId, id)?.status !== "running";
        },
        read(key: string) {
          const { projectId, id } = parsePortableImageKey(key), row = local(projectId, id);
          if (!row) return null;
          if (row.status === "running") throw imagesErrors.sync_busy("Cannot read a running image job for sync", { key: "images.error.sync-busy" });
          const wire = {
            format: 1, spaceId: context.spaceId, project: { id: projectId, title: context.project(projectId).title },
            record: Object.fromEntries(portableColumns.map(column => [column, row[column]])),
            images: (JSON.parse(String(row.images_json)) as GeneratedImage[]).map(image => readPortableImage(files, image)),
          };
          return validateImageValue(wire, context.spaceId, projectId, id);
        },
        apply(key: string, value: unknown) {
          const { projectId, id } = parsePortableImageKey(key), row = local(projectId, id);
          context.project(projectId);
          if (row?.status === "running") throw imagesErrors.sync_busy("Cannot replace or delete a running image job during sync", { key: "images.error.sync-busy" });
          // A synced generation is never running here, and the device that ran it reported its end: it has no row in this partition's overview.
          db.prepare(`DELETE FROM ${OVERVIEW_TABLE} WHERE kind='background_task' AND row_id=?`).run(id);
          if (value === null) { db.prepare("DELETE FROM jobs WHERE id=?").run(id); return; }
          const wire = validateImageValue(value, context.spaceId, projectId, id), images = preparedImages(files, id, wire.images);
          const saved = { ...wire.record, request_id: `sync:${id}`, input_hash: sha256Json(wire.record), connection_id: "", runner_id: null, images_json: JSON.stringify(images) };
          // The record names its partition for the wire; the row does not keep it (the library is the partition's).
          const fields = [...portableColumns.filter(column => column !== "project_id"), "request_id", "input_hash", "connection_id", "runner_id", "images_json"] as const;
          db.prepare(`INSERT INTO jobs (${fields.join(",")}) VALUES (${sqlPlaceholders(fields.length)}) ON CONFLICT(id) DO UPDATE SET ${fields.filter(column => column !== "id").map(column => `${column}=excluded.${column}`).join(",")}`)
            .run(...fields.map(column => saved[column]));
        },
      };
    },
  };
}

export const imagesSync: PluginSyncDeclaration = {
  protocol_version: 1,
  collections: [{
    id: "saved_images", title: "图片与生成历史", schema_version: 1, requires: [],
    // R8 owner catalog. These keys, projections and conflict rules describe this collection.
    adapter: { projection: "owner", conflict: "keep-both", local_copy: true, location: { surface: IMAGES_PLUGIN_ID, project: true, record: 2 } },
    tracking: imagesTracking,
    subjects: [{ kind: "image_job", table: "jobs", id: "id" }],
  }],
};
