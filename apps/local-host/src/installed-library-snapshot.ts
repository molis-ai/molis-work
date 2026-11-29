import type { SqliteSnapshotOptions } from "@molis-ai/molis-work-storage";

interface Library {plugin_id:string; publisher_signature:string; store_name:string; version:number; schema_digest:string}

/**
 * A signed package's library in a Home snapshot: carried at its recorded version, with its publisher and declaration digest. The library is
 * not checked against the package's declared schema without opening the plugin (user decision 2026-11-28: no offline library inspection).
 */
export function installedSnapshotOptions(_home:string, library:Library): SqliteSnapshotOptions {
  return {requireSpace:true,version:library.version,inspect() {
    return {publisher_signature:library.publisher_signature,declaration_sha256:library.schema_digest};
  }};
}
