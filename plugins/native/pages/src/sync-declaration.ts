import { PAGES_PLUGIN_ID } from "./contract.js";
import { pagesTracking } from "./replication.js";
import type { PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

/** Folders are structural dependencies of documents, not an independently switchable option. */
export const pagesSyncDeclaration: PluginSyncDeclaration = Object.freeze({
  protocol_version: 1,
  collections: Object.freeze([
    // R8 owner catalog. The collection declares its keys, conflict rule and supported activation here.
    Object.freeze({ id: "documents",
      adapter: { projection: "owner", conflict: "keep-both", availability: "active", location: { surface: PAGES_PLUGIN_ID, project: true, record: 2, item: true } } as const,
      title: "文档与文件夹", schema_version: 1, requires: Object.freeze([]), tracking: pagesTracking }),
  ]),
});
