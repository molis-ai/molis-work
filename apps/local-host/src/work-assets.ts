import { join } from "node:path";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { atomicWriteFileSync } from "@molis-ai/molis-work-storage";
import { assertRestorableArtifactVersions, openProjectVersionStores, restoreArtifactVersions, WORK_ASSET_RESTORE_ACTOR_ID } from "./project-version-stores.js";
import { LocalProjectDatabase } from "./project-database.js";
import { MolisWorkProjectCatalog } from "./project-catalog.js";
import type { RegisterArtifactVersionInput } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { PluginDataSectionSnapshot } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isPrefixedUuid, isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

const assetErrors = defineErrorCodes("assets", {
  invalid: "invalid", external_reference: "invalid", unsupported_history: "invalid", invalid_destination: "invalid",
});

type Asset = Omit<RegisterArtifactVersionInput,"project_id"|"actor_id"|"team_share_authorized"> & {
  owner_actor_id:string;availability:"available"|"unavailable";lifecycle_state:"active"|"archived";
};
interface AssetBundle {
  format:"molis-work-assets";version:1;source_project_id:string;title:string;
  sections:PluginDataSectionSnapshot[];artifacts:Asset[];
  dependencies:{plugin_id:string;credential_required:boolean}[];
  notes:string[];
}
function validSection(section: unknown): section is PluginDataSectionSnapshot {
  if (!section || typeof section !== "object") return false;
  const s = section as Record<string, unknown>;
  return typeof s.plugin_id === "string" && s.plugin_id.length > 0 && s.plugin_id.length <= 200
    && typeof s.section_id === "string" && s.section_id.length > 0 && s.section_id.length <= 200
    && typeof s.schema_version === "number" && Number.isSafeInteger(s.schema_version) && s.schema_version >= 1
    && (s.title === undefined || (typeof s.title === "string"))
    && Array.isArray(s.items);
}
function bundleInput(value: unknown): AssetBundle {
  if (!value || typeof value !== "object") throw assetErrors.invalid("Expected a work asset bundle", { key: "workbench.work-assets.error.invalid" });
  const b=value as AssetBundle;
  if (b.format !== "molis-work-assets" || b.version !== 1 || typeof b.source_project_id !== "string" || !b.source_project_id || b.source_project_id.length > 200 || typeof b.title !== "string" || !Array.isArray(b.artifacts) || !Array.isArray(b.sections) || !b.sections.every(validSection) || !Array.isArray(b.dependencies)) throw assetErrors.invalid("Invalid asset bundle format", { key: "workbench.work-assets.error.invalid" });
  for (const a of b.artifacts) {
    if (!a || typeof a.owner_actor_id !== "string" || !a.owner_actor_id || !a.producer || !a.content || !["inline","reference"].includes(a.content.kind) || !isUuid(a.version_uuid)) throw assetErrors.invalid("Invalid bundled artifact", { key: "workbench.work-assets.error.invalid" });
    if (!a.origin || typeof a.title !== "string" || !a.title.trim() || typeof a.media_type !== "string") throw assetErrors.invalid("Missing artifact origin, title or media type", { key: "workbench.work-assets.error.invalid" });
    // External locations never become filesystem paths or network requests during restore.
    if (a.content.kind === "reference" && (a.content.available !== false || !a.content.content_ref.startsWith("unavailable://"))) throw assetErrors.external_reference("Bundled external reference must remain disconnected", { key: "workbench.work-assets.error.external" });
    if (a.supersedes_version !== null) throw assetErrors.unsupported_history("Asset bundle cannot restore partial version history", { key: "workbench.work-assets.error.history" });
  }
  return b;
}
/** Explicit local restore, never a browser upload. Preserves selected immutable content, not private Home state. */
export async function restoreWorkAssets(value: unknown, directory: string) {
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
    const restored=restoreArtifactVersions(store,project.project_id,bundle.artifacts);
    const installedPlugins=pluginInstallRecords(store.db).list();
    const warnings=[...new Set(bundle.artifacts.filter(a=>!installedPlugins.some(p=>p.plugin_id===a.producer.plugin_id&&p.state!=="uninstalled"&&p.state!=="quarantined")).map(a=>`此目标项目尚未安装可用插件 ${a.producer.plugin_id}，固定内容已保留。`)),
      ...bundle.artifacts.filter(a=>a.content.kind === "reference").map(a=>`成果 ${a.artifact_id} v${a.version} 需要重新连接来源；未导入私人凭据。`),
      "插件数据分段摘要可读取；原项目的完整执行历史、权限和认可记录未迁移。"];
    atomicWriteFileSync(snapshotPath,JSON.stringify({...snapshot,title:bundle.title,sections:bundle.sections,warnings},null,2));
    return {restored:restored.length,project_id: project.project_id,warnings};
  } finally {store.close();}
}
/** The regular local Host and Artifact browser can read the restored versions. */
export async function readRestoredAssets(directory: string, sourceProjectId: string) {
  const snapshot=JSON.parse(readFileSync(join(directory,"continuity",encodeURIComponent(sourceProjectId)+".json"),"utf8")) as {source_project_id:string;project_id:string;sections:PluginDataSectionSnapshot[];warnings:string[]};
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
