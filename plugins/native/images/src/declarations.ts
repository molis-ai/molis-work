import {
  OVERVIEW_TABLE_SQL,
  type PartitionPluginDatabaseDeclaration,
  type PluginImageGenerationDeclaration,
  type PluginOwnerFilesDeclaration,
} from "@molis-ai/molis-work-contracts/platform/plugin";

/** What lets the actions that make and remove the generated images write them; reading them is `images:read`. */
export const IMAGES_FILES_WRITE = "images:files:write";
export const IMAGES_FILES_READ = "images:read";

/** The generated images, one file each, under the plugin’s declared `assets/` in the owning partition (`plugin-files/<plugin_uuid>/assets/`). */
export const IMAGES_ASSETS = "assets";

export const IMAGES_OWNER_FILES: PluginOwnerFilesDeclaration = {
  entries: [{ name: IMAGES_ASSETS, kind: "directory" }], read_permission: IMAGES_FILES_READ, write_permission: IMAGES_FILES_WRITE,
};

/** Images makes pictures with the person's image models under its own permission; carried by its Manifest (`image_generation`). */
export const IMAGES_IMAGE_GENERATION: PluginImageGenerationDeclaration = { generate_permission: "images:generate" };

/**
 * The images store's one current schema (repository-anti-corruption §4.1): new stores are created from it, existing ones must already be at
 * its version. Each partition Images is enabled in keeps its own (`<partition>/libraries/<plugin_uuid>.db`, specs/unified-partition-plugins §4.2,
 * batch 108), and its pictures in that partition's plugin files; deleting a project takes both. A job carries no project of its own: the library is the partition's, and the synced and
 * copied record names the partition from its key (`[partition, "image", id]`).
 */
export const IMAGES_DATABASE: PartitionPluginDatabaseDeclaration = {
  deletion: { label: { key: "images.project-deletion.data" }, order: 90 },
  version: 1, read_permission: "storage:private", write_permission: "storage:private", schema: `
  CREATE TABLE jobs (
    id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE,
    input_hash TEXT NOT NULL, connection_id TEXT NOT NULL, connection_name TEXT NOT NULL,
    api_format TEXT NOT NULL, model TEXT NOT NULL, prompt TEXT NOT NULL,
    size TEXT NOT NULL, aspect_ratio TEXT NOT NULL, status TEXT NOT NULL,
    images_json TEXT NOT NULL, error TEXT NOT NULL,
    created_at TEXT NOT NULL, finished_at TEXT, runner_id TEXT
  );
  CREATE INDEX jobs_created ON jobs(created_at DESC, id DESC);
  -- A deleted job, whole, until its time to be taken back is over; its files stay as long. This device's own: it is not synced.
  CREATE TABLE deleted_jobs (id TEXT PRIMARY KEY, deleted_at INTEGER NOT NULL, job_json TEXT NOT NULL);
  ${OVERVIEW_TABLE_SQL}
` };
