import type { PluginOwnerFilesDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

/** What lets the actions that make and remove the generated images write them; reading them is `images:read`. */
export const IMAGES_FILES_WRITE = "images:files:write";
export const IMAGES_FILES_READ = "images:read";

/** The generated images, one file each, under the plugin’s declared `assets/` in the owning partition (`plugin-files/<plugin_uuid>/assets/`). */
export const IMAGES_ASSETS = "assets";

export const IMAGES_OWNER_FILES: PluginOwnerFilesDeclaration = {
  entries: [{ name: IMAGES_ASSETS, kind: "directory" }], read_permission: IMAGES_FILES_READ, write_permission: IMAGES_FILES_WRITE,
};
