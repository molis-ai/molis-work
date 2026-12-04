import type { PluginImageGenerationDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

/** The permissions that read, bind and generate Images' image connections; carried by Images' Manifest (`image_generation`). */
export const IMAGES_IMAGE_GENERATION: PluginImageGenerationDeclaration = {
  read_permission: "images:connections:read", write_permission: "images:connections:write", generate_permission: "images:generate" };
