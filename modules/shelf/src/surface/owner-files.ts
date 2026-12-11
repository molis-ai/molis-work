import type { PluginOwnerFilesDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

// R8: owner-file catalog entry, shared by storage and the sync declaration (S-64).
export const SHELF_DOCUMENT_PATH = "catalog.json";

/** Shelf's own files under the Home: the catalog, the copies on the shelf and the folders of its jobs. Nothing else is Shelf's to write. */
export const SHELF_OWNER_FILES: PluginOwnerFilesDeclaration = {
  entries: [{ name: SHELF_DOCUMENT_PATH, kind: "file" }, { name: "files", kind: "directory" }, { name: "jobs", kind: "directory" }],
  read_permission: "shelf:read",
  write_permission: "shelf:write",
};
