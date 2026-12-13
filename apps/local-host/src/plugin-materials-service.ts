import { materialExtractors } from "@molis-ai/molis-work-contracts/services/materials";
import { effectivePluginManifests } from "./effective-plugin-manifests.js";
import type { PluginDefinition, PluginStartContext, PluginMaterialsClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPluginMaterialsClient } from "@molis-ai/molis-work-plugin-runtime";
import { extractHomeMaterial } from "./material-home.js";
import { readMaterialUploads } from "./material-documents.js";
import { readMaterialLocalPage } from "./material-local-page.js";
import { materialImageTextAvailable, materialOcrLanguages } from "./material-native.js";
import { attachConversationFile, readConversationAttachment } from "./material-attachments.js";
import { readOriginalFile, readOriginalRange, registerOriginalFile, releaseOriginalFile } from "./material-original-files.js";
import { isRoutedMaterialLink } from "./material-paste-entry.js";
import { readMaterialSource } from "./material-source-providers.js";
import type { PluginPlatformHome } from "./home-side.js";


/**
 * The material service of a plugin that declares a material permission; a platform without a Home has none. Every plugin, built in or
 * installed, gets the same client (decision 70): a network page goes through the public-address check (C-04) and the hosts the plugin
 * passes itself. `project_id` is the project the Host started this activation for (`null` for a Home-level one): original-file
 * registrations are kept per project.
 */
export function pluginMaterialsFor(home: PluginPlatformHome | null | undefined, definition: PluginDefinition, context: PluginStartContext,
  assertActive: () => void, project_id: string | null): PluginMaterialsClient | undefined {
  if (!home) return undefined;
  return createPluginMaterialsClient(definition.manifest, {
    extractors: file => materialExtractors(effectivePluginManifests(project_id, home.directory), file),
    extract: (source, options) => extractHomeMaterial(source, options),
    readDocuments: (files, options) => readMaterialUploads(files, { signal: options.signal, timeoutMs: options.timeoutMs }),
    // The same passive check the Host's own screens use; it starts no helper.
    ocrLanguages: materialOcrLanguages,
    imageTextAvailable: () => materialImageTextAvailable(),
    readSource: (url, options, caller) => readMaterialSource(url, { home: home.directory, partitionId: project_id ?? undefined, signal: options.signal,
      pastedLink: isRoutedMaterialLink(caller, context.install_id, url) ? url : undefined,
      beforeEffect: options.beforeEffect,
      ...(options.allowedDomains ? { allowed_hosts: options.allowedDomains } : {}) }),
    readLocalPage: (url, options) => readMaterialLocalPage(url, { signal: options.signal, beforeDispatch: options.beforeEffect }),
    claimOriginal: (key, offered, options) => registerOriginalFile(home.directory, key, offered, options.beforeEffect),
    readOriginal: (key, options) => readOriginalFile(home.directory, key, { maxBytes: options.maxBytes, signal: options.signal }),
    readOriginalRange: (key, options) => readOriginalRange(home.directory, key, { offset: options.offset, length: options.length, revision: options.revision, signal: options.signal }),
    releaseOriginal: (key, options) => releaseOriginalFile(home.directory, key, options.beforeEffect),
    attach: (owner, upload, options) => attachConversationFile(home.directory, owner, upload, options),
    readAttachment: (owner, ref, request, options) => readConversationAttachment(home.directory, owner, ref, { ...request, signal: options.signal }),
  }, { install_id: context.install_id, installation_generation: context.installation_generation, project_id, assertActive, requireGrant: permission => context.requireGrant(permission) });
}
