import { definePluginSyncErrors } from "@molis-ai/molis-work-plugin-sdk";

export const syncError = definePluginSyncErrors("issues", {
  "issues.error.scope_other_user": "issues.error.scope-other-user",
  "issues.error.sync_image_encoding": "issues.error.sync-image-encoding",
  "issues.error.sync_image_format": "issues.error.sync-image-format",
  "issues.error.sync_image_ref": "issues.error.sync-image-ref",
  "issues.error.sync_images_invalid": "issues.error.sync-images-invalid",
  "issues.error.sync_invalid": "issues.error.sync-invalid",
  "issues.error.sync_scope": "issues.error.sync-scope",
} as const);
