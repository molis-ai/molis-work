import { join } from "node:path";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { atomicWriteFileSync, openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { assertRestorableArtifactVersions, assertRestorableInto, openProjectVersionStores, restoreArtifactVersions, WORK_ASSET_RESTORE_ACTOR_ID, type RestoredArtifactVersion } from "./project-version-stores.js";
import { LocalProjectDatabase } from "./project-database-schema.js";
import { MolisWorkProjectCatalog } from "./project-catalog.js";
import {
  IMPORTED_DOCUMENT_TYPE, WORK_ASSET_BUNDLE_FORMAT, WORK_ASSET_BUNDLE_MAX_BYTES, WORK_ASSET_BUNDLE_VERSION, WORK_ASSET_VERSION_MAX_BYTES,
  type ArtifactJsonValue, type WorkAssetBundle, type WorkAssetLeftOut, type WorkAssetVersion,
} from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { PluginDataSectionSnapshot } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isPrefixedUuid, isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  ARTIFACTS_PLUGIN_ID, artifactContentDigest, artifactContentSize, canonicalArtifactJson, keptOriginalOf, LIBRARY_BODY_MEDIA_TYPE, libraryBodyOf,
  libraryBytesBodyOf, libraryOriginalAsset, normalizeArtifactPayload, withLibraryLines, type KeptOriginal, type LibraryAsset,
} from "@molis-ai/molis-work-module-artifacts";

const assetErrors = defineErrorCodes("assets", {
  invalid: "invalid", content_mismatch: "invalid", unsupported_history: "invalid", invalid_destination: "invalid",
});
const invalid = (message: string) => assetErrors.invalid(message, { key: "workbench.work-assets.error.invalid" });
/** Bytes that are not the ones the bundle recorded: the bundle is refused whole, as one that cannot be read. */
const mismatch = (message: string) => assetErrors.content_mismatch(message, { key: "workbench.work-assets.error.invalid" });

/** What a restore tells the person, as words of the workbench dictionary (decision 97); the command line says them in its language. */
export interface WorkAssetRestoreWarning {
  readonly key: string;
  readonly args?: Readonly<Record<string, string | number>>;
}

/** Why a version came without its body, in the words the restore says it with. */
const LEFT_OUT = {
  too_large: "workbench.work-assets.warning.left-too-large",
  bundle_full: "workbench.work-assets.warning.left-bundle-full",
  unavailable: "workbench.work-assets.warning.left-unavailable",
} as const satisfies Record<WorkAssetLeftOut, string>;
const MEBIBYTE = 1024 * 1024;

/** A version's body once it is checked against the digest and size the bundle records: what the restore keeps of it. */
type CheckedBody =
  | { readonly kind: "json"; readonly payload: ArtifactJsonValue; readonly original: { readonly bytes: Uint8Array; readonly named: KeptOriginal } | null }
  | { readonly kind: "bytes"; readonly bytes: Uint8Array }
  | { readonly kind: "unavailable"; readonly reason: WorkAssetLeftOut };
type CheckedVersion = WorkAssetVersion & { readonly body: CheckedBody };
type CheckedBundle = Omit<WorkAssetBundle, "artifacts"> & { readonly artifacts: readonly CheckedVersion[] };

function validSection(section: unknown): section is PluginDataSectionSnapshot {
  if (!section || typeof section !== "object") return false;
  const s = section as Record<string, unknown>;
  return typeof s.plugin_id === "string" && s.plugin_id.length > 0 && s.plugin_id.length <= 200
    && typeof s.section_id === "string" && s.section_id.length > 0 && s.section_id.length <= 200
    && typeof s.schema_version === "number" && Number.isSafeInteger(s.schema_version) && s.schema_version >= 1
    && (s.title === undefined || (typeof s.title === "string"))
    && Array.isArray(s.items);
}

/** Base64 as the bundle writes it; anything that does not decode back to the same text is refused, never read as other bytes. */
function base64(value: unknown): Uint8Array {
  if (typeof value !== "string") throw invalid("Bundled bytes are not base64");
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) throw invalid("Bundled bytes are not base64");
  return bytes;
}
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/**
 * A version's body, checked against what the bundle records before anything is created: a JSON body by the digest and size of its canonical form,
 * bytes by their own, and the original an imported file keeps beside its body by the digest and size the body names. A body brought for a version
 * over the per-version limit is refused as well.
 */
function checkedBody(version: WorkAssetVersion): CheckedBody {
  const content = version.content as WorkAssetVersion["content"] | undefined;
  if (content?.kind === "unavailable") {
    if (!Object.hasOwn(LEFT_OUT, content.reason)) throw invalid("Unknown reason a body was left out");
    return { kind: "unavailable", reason: content.reason };
  }
  if (content?.kind === "bytes") {
    // JSON travels as JSON, so its digest is checked on its canonical form.
    if (version.media_type === LIBRARY_BODY_MEDIA_TYPE) throw invalid("A JSON body is bundled as JSON");
    const bytes = base64(content.data_base64);
    if (bytes.byteLength > WORK_ASSET_VERSION_MAX_BYTES) throw invalid("Bundled version over its size limit");
    if (bytes.byteLength < 1 || `sha256:${sha256(bytes)}` !== version.content_digest || bytes.byteLength !== version.size_bytes) throw mismatch("Bundled bytes do not match their digest");
    return { kind: "bytes", bytes };
  }
  if (content?.kind !== "json") throw invalid("Unknown bundled content");
  let payload: ArtifactJsonValue, canonical: string;
  try { payload = normalizeArtifactPayload(content.payload); canonical = canonicalArtifactJson(payload); }
  catch { throw invalid("Bundled body is not JSON"); }
  if (artifactContentDigest(canonical) !== version.content_digest || artifactContentSize(canonical) !== version.size_bytes) throw mismatch("Bundled body does not match its digest");
  // An imported file's original over the inline size is kept beside its body: it comes exactly when the body names one.
  const named = version.artifact_type_id === IMPORTED_DOCUMENT_TYPE ? keptOriginalOf(payload, () => invalid("Bundled body names an original it cannot have")) : null;
  if ((named === null) !== (content.original === undefined)) throw invalid("Bundled original does not match its body");
  if (!named) {
    if (version.size_bytes > WORK_ASSET_VERSION_MAX_BYTES) throw invalid("Bundled version over its size limit");
    return { kind: "json", payload, original: null };
  }
  const bytes = base64(content.original!.data_base64);
  if (version.size_bytes + bytes.byteLength > WORK_ASSET_VERSION_MAX_BYTES) throw invalid("Bundled version over its size limit");
  if (sha256(bytes) !== named.sha256 || bytes.byteLength !== named.size_bytes) throw mismatch("Bundled original does not match its body");
  return { kind: "json", payload, original: { bytes, named } };
}

/** How many bytes a checked body brings. */
const broughtBytes = (version: CheckedVersion) => version.body.kind === "unavailable" ? 0 : version.size_bytes + (version.body.kind === "json" ? version.body.original?.bytes.byteLength ?? 0 : 0);

function bundleInput(value: unknown): CheckedBundle {
  if (!value || typeof value !== "object") throw invalid("Expected a work asset bundle");
  const b = value as WorkAssetBundle;
  // One version of the format, before 1.0: no older bundles exist to read.
  if (b.format !== WORK_ASSET_BUNDLE_FORMAT || b.version !== WORK_ASSET_BUNDLE_VERSION || typeof b.source_project_id !== "string" || !b.source_project_id || b.source_project_id.length > 200 || typeof b.title !== "string" || !Array.isArray(b.artifacts) || !Array.isArray(b.sections) || !b.sections.every(validSection) || !Array.isArray(b.dependencies)) throw invalid("Invalid asset bundle format");
  let total = 0;
  const artifacts = b.artifacts.map((a): CheckedVersion => {
    if (!a || typeof a.owner_actor_id !== "string" || !a.owner_actor_id || !a.producer || !a.content || !isUuid(a.version_uuid)) throw invalid("Invalid bundled artifact");
    if (!a.origin || typeof a.title !== "string" || !a.title.trim() || typeof a.media_type !== "string" || !Array.isArray(a.trace)) throw invalid("Missing artifact origin, title or media type");
    if (typeof a.content_digest !== "string" || !/^sha256:[0-9a-f]{64}$/u.test(a.content_digest) || !Number.isSafeInteger(a.size_bytes) || a.size_bytes < 0) throw invalid("Invalid bundled digest or size");
    if (a.supersedes_version !== null) throw assetErrors.unsupported_history("Asset bundle cannot restore partial version history", { key: "workbench.work-assets.error.history" });
    const checked = { ...a, body: checkedBody(a) };
    total += broughtBytes(checked);
    if (total > WORK_ASSET_BUNDLE_MAX_BYTES) throw invalid("Asset bundle over its size limit");
    return checked;
  });
  return { ...b, artifacts };
}

/**
 * A bundled version as the project rebuilt from it keeps it: its row, with the producer, type and digest the bundle recorded, and its body kept by
 * the 成果库 in this project (never in the producer's own store), as JSON or as bytes of the row's media type, with an imported file's original
 * beside it. A body the bundle did not bring is the `unavailable://` placeholder. The assets are named by the project and version, so the same
 * bundle restored again puts the same ones.
 */
function restoredVersion(projectId: string, a: CheckedVersion): { readonly row: RestoredArtifactVersion; readonly assets: ReadonlyArray<LibraryAsset & { readonly content: Uint8Array }> } {
  const { body, content: _content, content_digest, size_bytes, trace, ...fields } = a;
  const row = { ...fields, trace: [...trace] };
  if (body.kind === "unavailable") {
    return {
      row: {
        ...row,
        unavailable_reason: body.reason,
        content: { kind: "reference", content_ref: `unavailable://${a.version_uuid}`, digest: content_digest, size_bytes, available: false },
      },
      assets: [],
    };
  }
  const record = { project_id: projectId, version_uuid: a.version_uuid, artifact_id: a.artifact_id, media_type: a.media_type };
  if (body.kind === "bytes") {
    const kept = libraryBytesBodyOf(record, body.bytes);
    return { row: { ...row, content: kept.content }, assets: [kept.asset] };
  }
  const kept = libraryBodyOf(record, body.payload);
  const original = body.original ? [{ ...libraryOriginalAsset(record, body.original.named.mime), content: body.original.bytes }] : [];
  return { row: { ...row, content: kept.content }, assets: [...original, kept.asset] };
}

/**
 * Explicit local restore, never a browser upload. Preserves selected immutable content, not private Home state. Every body is checked against
 * the bundle before anything is created; the bodies are kept by the 成果库 in the new project, after the restore's checks and before the rows, and
 * a restore that is refused or fails lets go of what it put, unless a row names it.
 */
export async function restoreWorkAssets(value: unknown, directory: string): Promise<{ restored: number; project_id: string; warnings: WorkAssetRestoreWarning[] }> {
  const bundle=bundleInput(value);
  assertRestorableArtifactVersions(bundle.artifacts);
  const {project,snapshot,snapshotPath}=await withCatalog({homeDirectory:directory},async catalog=>{
    // Persist the Host-owned recovery identity before creation. The source identifier
    // never becomes a destination filesystem path or an arbitrary catalog identity.
    const snapshotDirectory=join(directory,"continuity");mkdirSync(snapshotDirectory,{recursive:true,mode:0o700});
    const snapshotPath=join(snapshotDirectory,encodeURIComponent(bundle.source_project_id)+".json");
    const initial={source_project_id:bundle.source_project_id,project_id:"project-onboarding-"+randomUUID(),title:bundle.title,sections:bundle.sections,warnings:[]};
    try{writeFileSync(snapshotPath,JSON.stringify(initial,null,2),{flag:"wx",mode:0o600});}
    catch(error){if(!(error && typeof error === "object" && "code" in error && error.code === "EEXIST"))throw error;}
    const snapshot=JSON.parse(readFileSync(snapshotPath,"utf8")) as typeof initial;
    if(snapshot.source_project_id!==bundle.source_project_id || !isPrefixedUuid(snapshot.project_id,"project-onboarding-"))throw assetErrors.invalid_destination("Invalid asset restore record", { key: "workbench.work-assets.error.destination" });
    const project=await catalog.createProject({project_id:snapshot.project_id,display_name:bundle.title,actor_id:WORK_ASSET_RESTORE_ACTOR_ID});
    return {project,snapshot,snapshotPath};
  });
  const store=new LocalProjectDatabase(project.database_path,{existingOnly:true});
  try {
    const versions=bundle.artifacts.map(a=>restoredVersion(project.project_id,a)), rows=versions.map(v=>v.row);
    // The bundle's lines take their turns with any other write of them in this Host, as an import's do (`withLibraryLine`).
    const restored=await withLibraryLines(project.project_id,rows.map(row=>row.artifact_id),async()=>{
      assertRestorableInto(store,project.project_id,rows);
      const assets=openAssetBlobStore(directory),put=new Map<string,string>();
      try {
        for(const {row,assets:kept} of versions)for(const asset of kept){put.set(asset.asset_uuid,row.version_uuid);await assets.put(asset);}
        return restoreArtifactVersions(store,project.project_id,rows);
      } catch(error) {
        const query=openProjectVersionStores(store).artifacts.query;
        assets.release(ARTIFACTS_PLUGIN_ID,[...put].filter(([,version_uuid])=>!query.getArtifactVersion(project.project_id,{version_uuid})).map(([asset])=>asset));
        throw error;
      }
    });
    const installedPlugins=pluginInstallRecords(store.db).list();
    const usable=(pluginId:string)=>installedPlugins.some(p=>p.plugin_id===pluginId&&p.state!=="uninstalled"&&p.state!=="quarantined");
    const named=(a:CheckedVersion)=>({title:a.title,version:a.version});
    const warnings:WorkAssetRestoreWarning[]=[
      // The plugin is not named: it is not here to give its name (decision 97). Its versions are kept and read once it is installed here.
      ...bundle.artifacts.filter(a=>!usable(a.producer.plugin_id)).map(a=>({key:"workbench.work-assets.warning.producer-missing",args:named(a)})),
      ...bundle.artifacts.flatMap(a=>a.body.kind==="unavailable"?[{key:LEFT_OUT[a.body.reason],args:{...named(a),
        ...a.body.reason==="too_large"?{limit:WORK_ASSET_VERSION_MAX_BYTES/MEBIBYTE}:a.body.reason==="bundle_full"?{limit:WORK_ASSET_BUNDLE_MAX_BYTES/MEBIBYTE}:{}}}]:[]),
      {key:"workbench.work-assets.warning.history-not-migrated"}];
    atomicWriteFileSync(snapshotPath,JSON.stringify({...snapshot,title:bundle.title,sections:bundle.sections,warnings},null,2));
    return {restored:restored.length,project_id: project.project_id,warnings};
  } finally {store.close();}
}
/** The regular local Host and Artifact browser can read the restored versions; this lists their rows, and their bodies stay in the asset store. */
export async function readRestoredAssets(directory: string, sourceProjectId: string) {
  const snapshot=JSON.parse(readFileSync(join(directory,"continuity",encodeURIComponent(sourceProjectId)+".json"),"utf8")) as {source_project_id:string;project_id:string;sections:PluginDataSectionSnapshot[];warnings:WorkAssetRestoreWarning[]};
  if(snapshot.source_project_id!==sourceProjectId)throw assetErrors.invalid_destination("Restore record belongs to another project", { key: "workbench.work-assets.error.destination" });
  const project=await withCatalog({homeDirectory:directory},catalog=>catalog.getProject(snapshot.project_id));
  const store=new LocalProjectDatabase(project.database_path,{existingOnly:true});
  try {
    const artifacts=openProjectVersionStores(store).artifacts.query.listArtifacts(project.project_id);
    return {title:project.display_name,sections:snapshot.sections,artifacts,warnings:snapshot.warnings};
  } finally {store.close();}
}

async function withCatalog<T>(options: { homeDirectory: string }, operation: (catalog: MolisWorkProjectCatalog) => T | Promise<T>): Promise<T> {
  const catalog = await MolisWorkProjectCatalog.open(options);
  try { return await operation(catalog); } finally { catalog.close(); }
}
