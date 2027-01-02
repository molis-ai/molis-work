import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginUuid, PLUGIN_LIBRARIES_DIRECTORY } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { ATTENTION_SYNC_COLLECTION_ID, type PluginDatabaseDeclaration, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AggregateReplicaContext } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { PluginSyncBinding, PluginSyncBusinessDatabase, PluginSyncCollectionOwner, PluginSyncIdentity, PluginSyncLibrary, SyncAggregateDefinition, SyncSectionsDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { ProjectReplicaDefinition, ProjectReplicaRows, SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { CONTEXT_LEDGER_SCHEMA, relationEdgesReplicationDefinition, relationEdgesTriggerCondition } from "@molis-ai/molis-work-module-context-ledger";
import { partitionDatabasePath, partitionRoot } from "@molis-ai/molis-work-module-projects";
import { assertPluginSyncDeclarations, bindSyncCollectionProject, collectionContextProjectSql, collectionJournalSchemaSql, compileAggregateTrackingSql, compileSyncTrackingSql, createAggregateCopy, createAggregateReplica, createWorkbenchExport, createCollectionCopy, createPluginSyncService, createProjectReplicaJournal, createProjectReplicaSection, emptyProjectReplicaRows, firstColumn, mapReplicaSequences, PROJECT_SECTIONS_INLINE_ENCODING, type ProjectSectionsExtras, receiveProjectSections, withProjectSectionsExtras } from "@molis-ai/molis-work-module-sync-replication";
import { PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL, type PluginProjectDatabaseRecord } from "@molis-ai/molis-work-plugin-runtime";
import { createSyncConflictIndex, sha256Json, syncSectionsTracking, sqliteTableExists } from "@molis-ai/molis-work-plugin-sdk";
import { sha256Hex } from "@molis-ai/molis-work-plugin-sdk/digest";
import { assertSqliteBaselineTriggers, databaseStamp, describeSqliteBaseline, FIXED_VERSIONS_SCHEMA_SQL, FIXED_VERSIONS_TABLE, type LeftInLibrary, LOCAL_JOURNAL_SCHEMA_SQL, openHomeSqliteFile, PLUGIN_JOURNAL_SCHEMA_SQL, readDatabaseSpace, readStorageSpace, runImmediateTransaction, sqliteBaselineTriggers } from "@molis-ai/molis-work-storage";
import { clearSupersededMarks, createSqliteReplica, crowdedChangeJournals, dueLocalDeletions, hasUnsentReplicaChange, readReplicaExtras, type ReplicaDatabase, replicaMarkSql, sweepLocalDeletions, syncError, writeReplicaExtras } from "@molis-ai/molis-work-sync-journal";
import { withAttentionExtras } from "@molis-ai/molis-work-service-attention";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { outlivesCall } from "./extension-host/marshal.js";
import { assertOwnPartitionFile, partitionPluginScope } from "./partition-plugin-scope.js";
import { assertPersonalSpaceAuthority } from "./personal-space.js";
import { projectApprovalSyncSelection } from "./platform-sync-catalog.js";
import { hasApprovalOutcomes, verifyPluginApprovalLinks } from "./project-replication-content.js";
import { createProjectChunkedContent } from "./project-replication-content.js";
import { createProjectEvidenceContent } from "./project-replication-content.js";
import { replicaError } from "./project-replication-content.js";
import { PLUGIN_CONSUMED_DECISIONS_SCHEMA_SQL } from "@molis-ai/molis-work-service-permissions";
import { passiveSyncRevisions } from "./sync-owner-connections.js";
import { type SyncedChange, tellingReplica } from "./synced-subjects.js";

export interface PluginSyncCollectionIdentity extends PluginSyncIdentity { readonly collection_id: string }

/** Authority belongs to a synchronization/copy operation, never to a plugin's start or saved configuration. */
export interface PluginSyncAuthority {
  readonly workbenchExport?: true;
  readonly home: string;
  readonly context: AggregateReplicaContext;
  assertCollection(identity: PluginSyncCollectionIdentity): void;
}
interface AuthorityScope { readonly authority: PluginSyncAuthority; live: boolean }
const current = new AsyncLocalStorage<AuthorityScope>();

export function withPluginSyncAuthority<T>(authority: PluginSyncAuthority, run: () => T): T;
export function withPluginSyncAuthority(authority: PluginSyncAuthority, run: () => unknown): unknown {
  authority.context.authorize();
  const scope: AuthorityScope = { authority, live: true };
  return current.run(scope, () => {
    try {
      const result = run();
      const then = result !== null && (typeof result === 'object' || typeof result === 'function') ? Reflect.get(result, 'then') : undefined;
      if (typeof then === 'function') {
        // Assimilate once inside this operation, including foreign thenables and throwing getters.
        return Promise.resolve({ then(resolve: (value: unknown) => void, reject: (reason: unknown) => void) {
          Reflect.apply(then, result, [resolve, reject]);
        } }).finally(() => { scope.live = false; });
      }
      scope.live = false;
      return result;
    } catch (error) {
      scope.live = false;
      throw error;
    }
  });
}

/** One Home whether a caller holds its path or its real path (an artifact-row library opens the real path; macOS temp folders are symlinks). */
function sameHome(held: string, used: string): boolean {
  return resolve(held) === resolve(used) || realpathSync(held) === realpathSync(used);
}

/** Called again for every adapter operation; a retained adapter grants no account or collection authority. */
export function pluginSyncAuthority(home: string, identity: PluginSyncCollectionIdentity): AggregateReplicaContext {
  const scope = current.getStore();
  if (!scope?.live || !sameHome(scope.authority.home, home)) {
    throw new ActionError('actions.forbidden', 'Plugin sync access requires an active sync or copy operation for this Home', { text_key: 'common.error.forbidden' });
  }
  const { authority } = scope;
  authority.context.authorize();
  authority.assertCollection(identity);
  const authorize = () => {
    if (!scope.live || current.getStore() !== scope) throw new ActionError('actions.forbidden', 'Plugin sync authority expired', { text_key: 'common.error.forbidden' });
    authority.context.authorize();
    authority.assertCollection(identity);
  };
  const lookup = <T>(read: () => T): T => { authorize(); const value = read(); authorize(); return value; };
  return {
    spaceId: authority.context.spaceId, authorize,
    permissionRevision: () => lookup(() => authority.context.permissionRevision?.() ?? null),
    // This pure token calculation has no owner access; only the lookup capabilities carry authority.
    ...(authority.context.conflictState ? { conflictState: authority.context.conflictState } : {}),
    project: id => lookup(() => authority.context.project(id)),
    canUploadProject: id => lookup(() => authority.context.canUploadProject(id)),
    hasArtifact: (projectId, id, version) => lookup(() => authority.context.hasArtifact(projectId, id, version)),
    ...(authority.context.hasReference ? { hasReference: (projectId: string, reference: Parameters<NonNullable<AggregateReplicaContext['hasReference']>>[1]) => lookup(() => authority.context.hasReference!(projectId, reference)) } : {}),
  };
}

/** The project the open library is bound to (`bindPluginSyncProject`); the namespaced database names its own `sync_context`. */
const LIBRARY_PROJECT_SQL = collectionContextProjectSql();
type Context = ReturnType<typeof pluginSyncAuthority>;
interface Port { readonly home: string; readonly manifest: PluginManifest; readonly approvalDb?: ReplicaDatabase; projectId(): string; assertActive(): void; authorize(permission: string): void }
type Adapter = (id: string, create: (db: ReplicaDatabase, context: Context) => SyncReplicaAdapter) => SyncReplicaAdapter;

/** Only structural owner relations are compiled. The shared journal is always the installation's namespace. */
function definitions(manifest: PluginManifest, value: SyncSectionsDefinition): ProjectReplicaDefinition[] {
  const namespace=manifest.plugin_uuid+':';
  const rooted = new Map(value.business.flatMap(owner => owner.tables).map(table => [table.name, table.record]));
  const result: ProjectReplicaDefinition[]=value.business.map(owner=>({ ...owner, assetKind:value.kind,
    journalTypes:owner.journalTypes.map(type=>namespace+type), receiptOperations:owner.receiptOperations.map(type=>namespace+type),
    tables:owner.tables.map(table=>{
      const base = {name:table.name, columns:table.columns, keys:table.keys, keepRoot:table.keepRoot, projectColumn:table.projectColumn};
      // One copy per record: the declaration was checked, so a table names its record itself or has a parent that does.
      if (value.per_record) return {...base, where: table.parent
        ? `${table.parent.column} IN (SELECT ${table.parent.key} FROM ${table.parent.table} WHERE ${firstColumn(rooted.get(table.parent.table)!)}=?)`
        : `${firstColumn(table.record!)}=?`};
      const column = table.projectColumn ?? 'project_id';
      if (table.parent) {
        const parent = table.parent, parentProject = parent.projectColumn ?? 'project_id';
        // R8 C-11: when both rows name a project, neither the parent link nor the child's project may widen the other.
        const ownScope = table.columns.includes(column) ? ` AND ${table.name}.${column}=${LIBRARY_PROJECT_SQL}` : '';
        return {...base, where:`${parent.column} IN (SELECT ${parent.key} FROM ${parent.table} WHERE ${parentProject}=?)${ownScope}`,
          projectExpression:`(SELECT ${parentProject} FROM ${parent.table} WHERE ${parent.key}=$row.${parent.column})`};
      }
      // A table without a project column belongs to its physical partition library (U3).
      return table.columns.includes(column) ? base : {...base, where:`? = ${LIBRARY_PROJECT_SQL}`, projectExpression:LIBRARY_PROJECT_SQL};
    }) }));
  for(const platform of value.platform){if(platform==='relation-edges')result.push(relationEdgesReplicationDefinition(value.kind,manifest.plugin_uuid));}
  return result;
}
function refuse():never{throw replicaError('replica_invalid');}
/** `[project, kind, project]` for the project's one copy, `[project, kind, record]` in a `per_record` collection. */
export function sectionsKeyRecord(key: string, projectId: string, kind: string, perRecord: boolean): string {
  let parts: unknown;
  try { parts = JSON.parse(key); } catch { throw replicaError('replica_key_invalid'); }
  if (!Array.isArray(parts) || parts.length !== 3 || parts[0] !== projectId || parts[1] !== kind) throw replicaError('replica_key_invalid');
  const record: unknown = parts[2];
  if (typeof record !== 'string' || !record || record.length > 200 || !perRecord && record !== projectId) throw replicaError('replica_key_invalid');
  return record;
}
function owner(db:ReplicaDatabase,context:Context,projectId:string,definition:SyncSectionsDefinition,parts:readonly ProjectReplicaDefinition[],
  validateLinked: (facts: Readonly<Record<string, ProjectReplicaRows>>, previous?: () => Readonly<Record<string, ProjectReplicaRows>>) => void) {
  const journal=definition.journal?createProjectReplicaJournal(db,projectId,parts):undefined;
  const fields=[...new Set(parts.flatMap(d=>d.sequenceFields))];
  const merges=parts.every(part=>part.merge);
  const check=(input:string)=>{context.authorize();const record=sectionsKeyRecord(input,projectId,definition.kind,definition.per_record===true);context.project(projectId);return record;};
  const sectionsOf=(record:string)=>parts.map(d=>createProjectReplicaSection(db,d,projectId,record));
  type Sections=ReturnType<typeof sectionsOf>;
  const readFacts = (sections: Sections) => Object.fromEntries(parts.map((d,i)=>[d.id,sections[i]!.read()]));
  /**
   * Another device's copy as this version reads it (decision 105), still in its wire form (sequence anchors encoded): the declared parts,
   * tables and columns it carries, and `extras` for the rest. What it lacks is filled from this device's own copy on apply.
   */
  const received=(value:unknown)=>{
    const given=receiveProjectSections(value,parts,{spaceId:context.spaceId,projectId},{invalid:refuse,mismatch:()=>{throw replicaError('replica_scope_mismatch');}},journal?['journal']:[]);
    const copy={...PROJECT_SECTIONS_INLINE_ENCODING,spaceId:context.spaceId,project:{id:projectId,title:given.title},facts:given.facts,...(journal?{journal:journal.validate(given.fields.journal)}:{})};
    return {copy,facts:given.facts,extras:given.extras};
  };
  /** This device's facts as it would send them, sequence anchors encoded: what a received copy's gaps are filled from. */
  const ownWire=(sections:Sections)=>{const facts=readFacts(sections),history=journal?.read();return (history?mapReplicaSequences(facts,fields,history.encode):facts) as Record<string,ProjectReplicaRows>;};
  const clash=():never=>{throw syncError('conflict','sync.concurrent_edits');};
  /**
   * A record gone on both devices is no clash, whoever removed it first.
   * `whole`: the copy is put in place as it is, the way the person chose it. Otherwise a change of this device's own that was not sent yet
   * is joined with it where the owner says how, and where the two cannot stand it is left for the person.
   */
  const apply=(input:string,value:unknown,whole:boolean)=>{
      const sections=sectionsOf(check(input)),joins=!whole&&merges&&hasUnsentReplicaChange(db,input);db.exec('PRAGMA defer_foreign_keys=ON');
      if(value===null){if(journal)throw replicaError('replica_invalid');if(joins&&Object.values(readFacts(sections)).some(part=>Object.values(part).some(rows=>rows.length)))clash();for(let i=parts.length-1;i>=0;i--)sections[i]!.write(emptyProjectReplicaRows(parts[i]!));writeReplicaExtras(db,input,undefined);return;}
      const {copy,extras}=received(value),own=ownWire(sections);
      const facts=Object.fromEntries(parts.map((d,i)=>[d.id,sections[i]!.fillFrom(copy.facts[d.id]??{},own[d.id])])) as Record<string,ProjectReplicaRows>;
      if(joins){
        if(Object.values(own).every(part=>Object.values(part).every(rows=>!rows.length)))clash();
        for(const part of parts)facts[part.id]=part.merge!(own[part.id]!,facts[part.id]!,projectId)??clash();
      }
      // Stable event anchors are decoded before owner validation, then verified again against the committed journal sequence.
      let restored=facts;
      if(journal){const ids=new Map(copy.journal!.events.map((e,i)=>[String(e.event_id),i+1]));
        const decode=(v:unknown)=>{if(v==='@start')return 0;if(typeof v!=='string'||!v.startsWith('@event:')||!ids.has(v.slice(7)))throw replicaError('replica_references_invalid');return ids.get(v.slice(7))!;};
        restored=mapReplicaSequences(facts,fields,decode) as Record<string,ProjectReplicaRows>;
      }
      restored=Object.fromEntries(parts.map((d,i)=>[d.id,sections[i]!.validate(restored[d.id])]));definition.validate?.(restored);
      validateLinked(restored, () => readFacts(sections));
      if(journal){const decode=journal.apply(copy.journal);restored=mapReplicaSequences(facts,fields,decode) as Record<string,ProjectReplicaRows>;
        for(const rows of Object.values(restored).flatMap(part=>Object.values(part)))for(const row of rows)if('journal_seq' in row&&'event_id' in row&&row.journal_seq!==decode('@event:'+row.event_id))throw replicaError('replica_references_invalid');}
      definition.validate?.(restored);parts.forEach((d,i)=>sections[i]!.write(sections[i]!.validate(restored[d.id])));
      if(db.prepare('PRAGMA foreign_key_check').get())throw replicaError('replica_references_invalid');
      writeReplicaExtras(db,input,extras as Record<string,unknown>|undefined);context.authorize();
  };
  return {authorize:context.authorize,conflictState:context.conflictState,authorizeKey:(input:string)=>{check(input);},canUpload:()=>context.canUploadProject(projectId),mergesConcurrent:merges,
    read(input:string){
      const sections=sectionsOf(check(input)),facts=readFacts(sections);definition.validate?.(facts);validateLinked(facts);
      const extras=readReplicaExtras(db,input) as ProjectSectionsExtras|undefined;
      // A record that is gone is a deletion, whatever another version once kept beside it; the project's one copy may be that alone.
      if((!extras||definition.per_record)&&!Object.values(facts).some(part=>Object.values(part).some(rows=>rows.length)))return null;
      const history=journal?.read();return withProjectSectionsExtras({...PROJECT_SECTIONS_INLINE_ENCODING,spaceId:context.spaceId,project:{id:projectId,title:context.project(projectId).title},
        facts:(history?mapReplicaSequences(facts,fields,history.encode):facts) as Record<string,ProjectReplicaRows>,...(history?{journal:history.value}:{})},parts,extras);
    },
    readReceived(input:string,value:unknown){check(input);if(value===null)return null;const {copy,extras}=received(value);return withProjectSectionsExtras(copy,parts,extras);},
    apply:(input:string,value:unknown)=>apply(input,value,false),
    ...(merges?{replace:(input:string,value:unknown)=>apply(input,value,true),restore:(input:string,value:unknown)=>apply(input,value,true)}:{}),
  };
}
export function createPluginSectionsBinding(port:Port,collectionId:string,definition:SyncSectionsDefinition,adapter:Adapter):PluginSyncBinding{
  const parts=definitions(port.manifest,definition);
  const collection = port.manifest.sync!.collections.find(row => row.id === collectionId)!;
  const identity = { plugin_uuid: port.manifest.plugin_uuid, collection_id: collectionId };
  const grants=()=>{
    port.assertActive();
    if(definition.journal)port.authorize('journal:project');
    if(definition.platform.includes('relation-edges')){port.authorize('context-ledger:read');port.authorize('context-ledger:write');}
    port.assertActive();
  };
  const authority=()=>{port.assertActive();grants();const context=pluginSyncAuthority(port.home,identity);context.authorize();return context;};
  const authorize=()=>{authority();grants();};
  const codec=()=>{const context=authority();return definition.journal?createProjectChunkedContent(context.spaceId,key=>{const value:unknown=JSON.parse(key);if(!Array.isArray(value)||value.length!==3||value[1]!==definition.kind||value[0]!==value[2]||typeof value[0]!=='string')throw replicaError('replica_key_invalid');return value[0];},authorize):createProjectEvidenceContent(port.home,parts,definition.kind,context.spaceId,authorize,definition.per_record===true);};
  return {collection_id:collectionId,replica:adapter(collectionId,(db,context)=>{
    const check=context.authorize;const guarded={...context,authorize(){grants();check();grants();}};
    guarded.authorize();
    const projectId = port.projectId();
    const validateLinked = (facts: Readonly<Record<string, ProjectReplicaRows>>, previous?: () => Readonly<Record<string, ProjectReplicaRows>>) => {
      if (!hasApprovalOutcomes(collection)) return;
      const approvals = pluginSyncAuthority(port.home, projectApprovalSyncSelection);
      approvals.project(projectId);
      const hasLocalDecisions = sqliteTableExists(db, "project_review_decisions");
      if (hasLocalDecisions) {
        verifyPluginApprovalLinks(db, projectId, identity, collection, facts, previous?.());
      } else if (port.approvalDb) {
        verifyPluginApprovalLinks(port.approvalDb, projectId, identity, collection, facts, previous?.());
      } else {
        const projectDbPath = partitionDatabasePath(port.home, projectId);
        if (!existsSync(projectDbPath)) {
          verifyPluginApprovalLinks(db, projectId, identity, collection, facts, previous?.());
        } else {
          const opened = openHomeSqliteFile(projectDbPath, { readOnly: true });
          try { verifyPluginApprovalLinks(opened as unknown as ReplicaDatabase, projectId, identity, collection, facts, previous?.()); }
          finally { opened.close(); }
        }
      }
      approvals.authorize();
    };
    return createSqliteReplica(db,owner(db,guarded,projectId,definition,parts,validateLinked));}),
    content:{
      encode:(...args)=>codec().encode(...args),
      async encodeAsync(key,value){
        const content=codec();
        const encoded=await (content.encodeAsync?.(key,value) ?? content.encode(key,value));
        authorize();
        return encoded;
      },
      decode:(...args)=>codec().decode(...args),
    },
    locate:key=>{const value:unknown=JSON.parse(key);return Array.isArray(value)&&typeof value[0]==='string'?'/projects/'+encodeURIComponent(value[0])+'/':null;}};
}

/** Trusted platform tables exist only in the reference scratch; they are never plugin-owned objects. */
export function sectionsPlatformPrelude(manifest:PluginManifest):string{
  const selected=(manifest.sync?.collections??[]).filter(c=>c.sections);
  const isPartition = manifest.databases?.partition !== undefined;
  return (!isPartition && selected.some(c=>c.sections!.platform.includes('relation-edges'))?CONTEXT_LEDGER_SCHEMA:'') +
    (!isPartition && selected.some(c=>c.sections!.journal)?LOCAL_JOURNAL_SCHEMA_SQL:'');
}
/** Changes to the explicitly joined platform slice participate in the same current baseline. */
export function sectionsPlatformSchema(manifest:PluginManifest,collectionId:string,namespace:string):string{
  const declared=manifest.sync?.collections.find(c=>c.id===collectionId)?.sections;if(!declared)return '';
  const mark=(project:string)=>replicaMarkSql(`json_array(${project},'${declared.kind}',${project})`).replace(/\breplica_/gu,namespace+'_replica_');
  let sql='';
  if(declared.platform.includes('relation-edges'))for(const operation of ['INSERT','UPDATE','DELETE']){
    const row=operation==='DELETE'?'OLD':'NEW';
    sql+=`CREATE TRIGGER ${namespace}_context_${operation.toLowerCase()} ${operation==='DELETE'?'BEFORE':'AFTER'} ${operation} ON context_edges WHEN ${relationEdgesTriggerCondition(row,manifest.plugin_uuid)} BEGIN ${mark(row+'.scope_id')} END;\n`;
  }
  if(declared.journal){const prefix=(manifest.plugin_uuid+':').replaceAll("'","''"), ignored=(declared.journalIgnoredTypes??[]).map(type=>"'"+prefix+type.replaceAll("'","''")+"'").join(',');sql+=`CREATE TRIGGER ${namespace}_journal AFTER INSERT ON events WHEN substr(NEW.type,1,${manifest.plugin_uuid.length+1})='${prefix}'${ignored?' AND NEW.type NOT IN ('+ignored+')':''} BEGIN ${mark('NEW.project_id')} END;\n`;}
  return sql;
}

/** Stable across activations, isolated by plugin UUID and collection: the same identity as the cloud namespace. */
export function pluginSyncNamespace(manifest: PluginManifest, collectionId: string): string {
  if (!manifest.sync?.collections.some(row => row.id === collectionId)) throw new Error('SYNC_COLLECTION_NOT_DECLARED');
  return journalNamespace(manifest, collectionId);
}

function journalNamespace(manifest: PluginManifest, collectionId: string): string {
  return 'sync_' + sha256Json([manifest.plugin_uuid, collectionId]).slice(0, 28);
}

// Plugin collection ids must start with a letter. Only the Host can bind this namespace, even for an owner without business sync.
export const fixedVersionsCollection = { id: '@fixed_versions', title: '固定版本', schema_version: 1, requires: [] } as const;
export const fixedVersionsNamespace = (manifest: PluginManifest) => journalNamespace(manifest, fixedVersionsCollection.id);
export const keepsFixedVersions = (manifest: PluginManifest) =>
  !!manifest.databases?.partition && !!manifest.artifacts?.produces?.length;

/** A collection is admitted against the declared partition library. */
export function pluginSyncLibraryManifest(manifest: PluginManifest, declaration: PluginDatabaseDeclaration): PluginManifest {
  const partition = manifest.databases?.partition;
  const matches = partition !== undefined && (partition === declaration || (partition.version === declaration.version && partition.schema === declaration.schema));
  if (!matches) throw new Error('SYNC_LIBRARY_NOT_DECLARED');
  if (manifest.sync?.collections.some(row => row.id === fixedVersionsCollection.id))
    throw new ActionError('actions.forbidden', 'The fixed version sync collection is reserved for the platform', { text_key: 'common.error.forbidden' });
  const collections = (manifest.sync?.collections ?? []).filter(collection =>
    !collection.private_document && !collection.owner_document);
  return {...manifest, ...(manifest.sync ? {sync: {...manifest.sync, collections}} : {})};
}

/** Platform technical tables are part of the whole current library baseline, never created by an adapter. */
export function pluginSyncDatabaseDeclaration<T extends PluginDatabaseDeclaration>(manifest: PluginManifest, declaration: T): T {
  manifest = pluginSyncLibraryManifest(manifest, declaration);
  assertPluginSyncDeclarations(manifest, pluginSyncBusinessTables(declaration));
  const businessObjects = Object.entries(businessShape(declaration).tables).flatMap(([table, shape]) => [table, ...shape.indexes.map(index => index.name)]);
  businessObjects.push(...sqliteBaselineTriggers(declaration.schema).keys());
  const isPartition = manifest.databases?.partition !== undefined
    && (manifest.databases.partition === declaration || (manifest.databases.partition.version === declaration.version && manifest.databases.partition.schema === declaration.schema));
  const needsConsumedDecisions = isPartition && (
    (manifest.actions ?? []).some(entry => entry.action.requires_trusted_decision === true)
    || (manifest.sync?.collections ?? []).some(collection => Boolean(collection.approval_outcomes?.length))
  );
  const checkNamespace = (namespace: string) => {
    if (businessObjects.some(name => name.toLowerCase().startsWith(namespace + '_'))) throw new Error('SYNC_TECHNICAL_NAME_RESERVED');
    return namespace;
  };
  const platformTables = [
    ...(isPartition ? [PLUGIN_JOURNAL_SCHEMA_SQL, CONTEXT_LEDGER_SCHEMA.replace(/CREATE (TABLE|INDEX) /g, "CREATE $1 IF NOT EXISTS ")] : []),
    ...(needsConsumedDecisions ? [PLUGIN_CONSUMED_DECISIONS_SCHEMA_SQL] : []),
    ...(keepsFixedVersions(manifest) ? [FIXED_VERSIONS_SCHEMA_SQL, fixedVersionsJournal(checkNamespace(fixedVersionsNamespace(manifest)))] : []),
  ];
  const technical = [...platformTables, ...(manifest.sync?.collections ?? []).map(collection => {
    const namespace = checkNamespace(pluginSyncNamespace(manifest, collection.id));
    return collectionJournalSchemaSql(namespace) + '\n' + compileSyncTrackingSql(collection.tracking ?? (collection.sections ? syncSectionsTracking(collection.sections) : []), namespace) + '\n' + compileAggregateTrackingSql(collection.aggregates ?? [], namespace) + '\n' + sectionsPlatformSchema(manifest, collection.id, namespace);
  })].join('\n');
  const base = declaration.schema.trimEnd();
  return technical ? { ...declaration, schema: base + (base.endsWith(';') ? '\n' : ';\n') + technical } : declaration;
}

// The runtime prefixes every key with the verified partition. A withdrawal is an update of the same immutable version;
// a deletion is the version leaving with its object, which another partition then records.
function fixedVersionsJournal(namespace: string): string {
  const mark = replicaMarkSql('NEW.version_uuid', '1=1', namespace), gone = replicaMarkSql('OLD.version_uuid', '1=1', namespace);
  return collectionJournalSchemaSql(namespace) + `
CREATE TRIGGER ${namespace}_fix AFTER INSERT ON ${FIXED_VERSIONS_TABLE} BEGIN ${mark} END;
CREATE TRIGGER ${namespace}_change AFTER UPDATE ON ${FIXED_VERSIONS_TABLE}
  WHEN OLD.ordinal IS NOT NEW.ordinal OR OLD.withdrawn_at IS NOT NEW.withdrawn_at BEGIN ${mark} END;
CREATE TRIGGER ${namespace}_gone AFTER DELETE ON ${FIXED_VERSIONS_TABLE} BEGIN ${gone} END;`;
}

const shapes = new Map<string, ReturnType<typeof describeSqliteBaseline>>();
function businessShape(declaration: PluginDatabaseDeclaration) {
  const cacheKey = sha256Hex(declaration.schema);
  let shape = shapes.get(cacheKey);
  if (!shape) { shape = describeSqliteBaseline(declaration); shapes.set(cacheKey, shape); }
  return shape;
}
let platformTables: ReadonlySet<string> | undefined;
export function pluginSyncBusinessTables(declaration: PluginDatabaseDeclaration): ReadonlyMap<string, ReadonlySet<string>> {
  const shape = businessShape(declaration);
  // R8 C-11: an author's DDL cannot turn the platform's journal, ledger or approval records into portable business rows.
  platformTables ??= new Set(Object.keys(describeSqliteBaseline({version: declaration.version,
    schema: [PLUGIN_JOURNAL_SCHEMA_SQL, CONTEXT_LEDGER_SCHEMA, PLUGIN_CONSUMED_DECISIONS_SCHEMA_SQL, FIXED_VERSIONS_SCHEMA_SQL].join('\n')}).tables));
  if (Object.keys(shape.tables).some(name => platformTables!.has(name.toLowerCase())))
    throw new ActionError('actions.forbidden', 'A plugin sync collection cannot own platform tables', { text_key: 'common.error.forbidden' });
  // C-11: names remapped by the replica connection cannot also be portable business tables.
  return new Map(Object.entries(shape.tables).filter(([name]) => name !== 'molis_storage_space' && !name.startsWith('replica_') && name !== 'aggregate_editor_versions' && name !== 'sync_context')
    .map(([name, table]) => [name, new Set(table.columns.map(column => column.name))]));
}

/** The tables a library holds for the platform, by name alone: also where nothing the plugin declares can be read (batch 114-4). */
export function isPlatformTable(name: string): boolean {
  kept ??= new Set([...Object.keys(describeSqliteBaseline({ version: 1, schema: [PLUGIN_JOURNAL_SCHEMA_SQL, CONTEXT_LEDGER_SCHEMA, PLUGIN_CONSUMED_DECISIONS_SCHEMA_SQL, FIXED_VERSIONS_SCHEMA_SQL, PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL].join('\n') }).tables), 'molis_storage_space']
    .map(table => table.toLowerCase()));
  // `journalNamespace`: the change journal of one collection.
  return kept.has(name.toLowerCase()) || /^sync_[0-9a-f]{28}_/iu.test(name);
}
let kept: ReadonlySet<string> | undefined;

/** Normal plugin SQL never receives the technical tables, including through a guessed name. */
export function pluginSyncBusinessRecord(manifest: PluginManifest, declaration: PluginDatabaseDeclaration): PluginProjectDatabaseRecord {
  return { plugin_id: manifest.plugin_uuid, version: declaration.version, created_at: '', objects: [...pluginSyncBusinessTables(declaration).keys()] };
}

export function pluginSyncDatabase(db: ReplicaDatabase, namespace: string): ReplicaDatabase {
  const sql = (value: string) => value.replace(/\breplica_/gu, namespace + '_replica_')
    .replace(/\baggregate_editor_versions\b/gu, namespace + '_aggregate_editor_versions')
    .replace(/\bsync_context\b/gu, namespace + '_context');
  return {
    get isTransaction() { return db.isTransaction; },
    get inTransaction() { return db.inTransaction; },
    get isOpen() { return db.isOpen; },
    get open() { return typeof db.open === 'boolean' ? db.open : undefined; },
    exec: text => db.exec(sql(text)),
    prepare: text => db.prepare(sql(text)),
  };
}

/**
 * Clears the originals of deleted records that a partition's libraries have kept for 30 days (`services.sync.retain`), whether sync is
 * selected or not and whether the plugin is enabled or not: it reads the library files that exist and starts no plugin. Only the personal
 * space of the account signed in now is touched. `assertCurrent` is asked before each library and before each commit (C-09), and what it
 * throws ends the sweep; a library that cannot be read or written is logged and left for the next one.
 */
export function sweepDeletedOriginals(home: string, partitionId: string, assertCurrent: () => void, now = Date.now()): void {
  const space = readStorageSpace(home);
  if (space?.kind !== "personal") return;
  const check = () => { assertCurrent(); assertPersonalSpaceAuthority(home, space.spaceId); };
  check();
  const directory = join(partitionRoot(home, partitionId), PLUGIN_LIBRARIES_DIRECTORY);
  if (!existsSync(directory)) return;
  for (const name of readdirSync(directory)) {
    const pluginId = name.endsWith(".db") ? name.slice(0, -".db".length) : "";
    if (!isPluginUuid(pluginId)) continue;
    check();
    try { sweepLibrary(home, partitionId, pluginId, space.spaceId, check, now); }
    catch (error) {
      check();
      hostLog.warn("sync", "deleted_originals_not_swept", error, { plugin_id: pluginId, partition_id: partitionId });
    }
  }
}

function sweepLibrary(home: string, partitionId: string, pluginId: string, spaceId: string, check: () => void, now: number): void {
  const scope = partitionPluginScope(home, partitionId, pluginId, pluginId);
  const file = assertOwnPartitionFile(home, partitionId, scope.assertOwnPath(scope.libraryPath()));
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
  const reader = openHomeSqliteFile(file, { readOnly: true, waitForLock: true });
  let due: string[] = [], crowded: string[] = [];
  try {
    if (readDatabaseSpace(reader)?.spaceId === spaceId) {
      due = dueLocalDeletions(reader as unknown as ReplicaDatabase, now);
      crowded = crowdedChangeJournals(reader as unknown as ReplicaDatabase);
    }
  }
  finally { reader.close(); }
  if (!due.length && !crowded.length) return;
  const db = openHomeSqliteFile(file, { waitForLock: true });
  try {
    runImmediateTransaction(db, () => {
      for (const namespace of due) sweepLocalDeletions(db as unknown as ReplicaDatabase, namespace, now);
      for (const namespace of crowded) clearSupersededMarks(db as unknown as ReplicaDatabase, namespace);
      check();
    });
  } finally { db.close(); }
}

/** Compare compiled triggers to the actual baseline before registering their narrowly scoped SQL effects. */
export function pluginSyncTriggers(db: ReplicaDatabase, declaration: PluginDatabaseDeclaration, manifest: PluginManifest, businessSchema: string): ReadonlyMap<string, string> {
  const triggers = platformTriggers(declaration, manifest, businessSchema);
  assertSqliteBaselineTriggers(db, triggers);
  return triggers;
}

function platformTriggers(declaration: PluginDatabaseDeclaration, manifest: PluginManifest, businessSchema: string): ReadonlyMap<string, string> {
  const business = sqliteBaselineTriggers(businessSchema);
  return new Map([...sqliteBaselineTriggers(declaration.schema, sectionsPlatformPrelude(manifest))].filter(([name]) => !business.has(name)));
}

/** What a version of a plugin has in its library, for another that runs there after it. */
export function leftInLibrary(manifest: PluginManifest): LeftInLibrary | undefined {
  const business = manifest.databases?.partition;
  return business && { tables: [...pluginSyncBusinessTables(business).keys()], triggers: platformTriggers(pluginSyncDatabaseDeclaration(manifest, business), manifest, business.schema) };
}

/** The project belongs to the open library, never to a plugin argument or incoming envelope. */
export function bindPluginSyncProject(db: ReplicaDatabase, manifest: PluginManifest, projectId?: string): void {
  const namespaces = (manifest.sync?.collections ?? []).map(collection => pluginSyncNamespace(manifest, collection.id));
  if (keepsFixedVersions(manifest)) namespaces.push(fixedVersionsNamespace(manifest));
  for (const namespace of namespaces) bindSyncCollectionProject(db, namespace, projectId);
}

/** Trusted verified-library owner. Its database accessor includes the collection's platform journal namespace. */
export interface PluginSyncLibraryPort {
  readonly databasePath?: string;
  readonly approvalDb?: ReplicaDatabase;
  inTransaction?(): boolean;
  readonly home: string;
  readonly manifest: PluginManifest;
  readonly tables: ReadonlyMap<string, ReadonlySet<string>>;
  assertActive(): void;
  authorize(permission: string): void;
  readonly readPermission: string;
  readonly writePermission: string;
  database(collectionId: string): ReplicaDatabase;
  businessDatabase(authorize: () => void): PluginSyncBusinessDatabase;
  actorId(): string;
  projectId(): string;
  retain(collectionId: string, transaction: import('@molis-ai/molis-work-contracts/platform/plugin').PluginDatabaseTransaction, key: string, value: unknown): void;
  /** Another device's writes to these things of the plugin's came in, and are there. */
  cameIn?(changes: readonly SyncedChange[]): void;
}

type PassiveSyncSample = NonNullable<ReturnType<typeof passiveSyncRevisions.get>>;
const syncLibraryRevisions = new WeakMap<PluginSyncLibrary, Map<string, PassiveSyncSample>>();

/** Passive status-revision probe captured for a collection built through `sync` (used when `binding.replica` crosses the ExtensionHost). */
export function passiveSyncLibraryRevision(sync: PluginSyncLibrary | undefined, collectionId: string): PassiveSyncSample | undefined {
  return sync ? syncLibraryRevisions.get(sync)?.get(collectionId) : undefined;
}

/** Keeps unknown Decision 105 fields in the Host's `replica_extras` table without exposing journal SQL to the plugin. */
function withCollectionExtras(db: ReplicaDatabase, owner: PluginSyncCollectionOwner): PluginSyncCollectionOwner {
  if (!owner.extractExtras && !owner.mergeExtras) return owner;
  return {
    ...owner,
    read(key) {
      const value = owner.read(key);
      if (value === null || !owner.mergeExtras) return value;
      const extras = readReplicaExtras(db, key);
      return extras ? owner.mergeExtras(key, value, extras) : value;
    },
    apply(key, value) {
      owner.apply(key, value);
      if (value === null) {
        writeReplicaExtras(db, key, undefined);
        return;
      }
      if (owner.extractExtras) {
        writeReplicaExtras(db, key, owner.extractExtras(key, value));
      }
    },
  };
}

/** Retaining this service or an adapter never retains a login lease. Every operation reads its current authority scope. */
export function pluginSyncLibrary(port: PluginSyncLibraryPort): PluginSyncLibrary {
  const collectionRevisions = new Map<string, PassiveSyncSample>();
  const authority = (collectionId: string, write = false) => {
    port.assertActive();
    const collection = port.manifest.sync?.collections.find(row => row.id === collectionId);
    if (!collection) throw new ActionError('actions.forbidden', 'Plugin did not declare this sync collection', { text_key: 'common.error.forbidden' });
    const context = pluginSyncAuthority(port.home, { plugin_uuid: port.manifest.plugin_uuid,
      collection_id: collection.id });
    const authorize = context.authorize;
    context.authorize = () => { port.assertActive(); port.authorize(port.readPermission); if (write) port.authorize(port.writePermission); authorize(); port.assertActive(); };
    context.authorize();
    return context;
  };
  const use = <T>(collectionId: string, run: (db: ReplicaDatabase, context: ReturnType<typeof pluginSyncAuthority>) => T, write = false): T => {
    const context = authority(collectionId, write);
    const db = port.database(collectionId);
    if (readDatabaseSpace(db)?.spaceId !== context.spaceId) throw new ActionError('actions.forbidden', 'Sync operation and library belong to different spaces', { text_key: 'common.error.forbidden' });
    const result = run(db, context);
    context.authorize();
    return result;
  };
  const adapter = (collectionId: string, create: (db: ReplicaDatabase, context: ReturnType<typeof pluginSyncAuthority>, until: Promise<void>) => SyncReplicaAdapter, revision?: () => string | null): SyncReplicaAdapter => {
    const call = <T>(run: (adapter: SyncReplicaAdapter) => T, write = false): T => use(collectionId, (db, context) => {
      let end!: () => void;
      const done = new Promise<void>(resolve => { end = resolve; });
      // C-11: even a row that carries a project_id cannot name a sibling library or borrow its membership.
      const partition = port.projectId();
      const own = (id: string) => {
        context.authorize();
        if (id !== partition) throw new ActionError('actions.forbidden', 'Sync record belongs to another partition', { text_key: 'common.error.forbidden' });
      };
      const scoped: typeof context = { ...context,
        project(id) { own(id); return context.project(id); },
        canUploadProject(id) { return id === partition && context.canUploadProject(id); },
        hasArtifact(id, asset, version) { own(id); return context.hasArtifact(id, asset, version); },
        ...(context.hasReference ? {hasReference(id, reference) { own(id); return context.hasReference!(id, reference); }} : {}),
      };
      try {
        const own = create(db, scoped, done), { cameIn } = port;
        return run(metadata?.subjects && cameIn ? tellingReplica(own, db, { ...metadata, plugin_uuid: port.manifest.plugin_uuid }, cameIn) : own);
      }
      finally { end(); }
    }, write);
    const metadata = port.manifest.sync?.collections.find(c => c.id === collectionId);
    const { databasePath, readPermission } = port;
    const required = [readPermission];
    if (metadata?.sections?.journal) required.push('journal:project');
    if (metadata?.sections?.platform.includes('relation-edges')) required.push('context-ledger:read', 'context-ledger:write');
    const sample = (check: (permission: string) => void) => {
      required.forEach(check);
      // Aggregate/section visibility is implemented by the Host and depends on project
      // membership + this physical library. Tracking owners may consult additional grants.
      const token = revision?.() ?? null;
      const result = token === null || !databasePath ? null : JSON.stringify([token, databaseStamp(databasePath)]);
      required.forEach(check);
      return result;
    };
    const statusRevision = () => {
      port.assertActive();
      return port.inTransaction?.() ? null : sample(perm => port.authorize(perm));
    };
    const visible = () => call(a => a.conflicts());
    const window = createSyncConflictIndex(() => {
      const scope = authority(collectionId).permissionRevision?.();
      const token = statusRevision();
      return scope == null || token === null ? null : JSON.stringify([scope, token]);
    });
    const replica: SyncReplicaAdapter = {
      statusRevision, conflictWindow: query => window(query, visible),
      authorizeKey: (key, value) => call(a => {
        if (!a.authorizeKey) throw new ActionError('actions.forbidden', 'Sync adapter has no key authorizer', { text_key: 'common.error.forbidden' });
        a.authorizeKey(key, value);
      }),
      next: options => call(a => a.next(options)), acknowledge: (key, operation, revision) => call(a => a.acknowledge(key, operation, revision)),
      receive: (event, options) => call(a => a.receive(event, options), true), cursor: () => call(a => a.cursor()), counts: () => call(a => a.counts()),
      conflicts: visible, resolve: (key, choice, revision, state) => call(a => a.resolve(key, choice, revision, state), true),
      uploadMark: key => call(a => a.uploadMark?.(key) ?? 0), renewUpload: (key, mark) => call(a => a.renewUpload?.(key, mark) ?? false),
      retryWaiting: () => call(a => a.retryWaiting!(), true), hasProjectChanges: project => call(a => a.hasProjectChanges!(project)),
      inspectConflict: key => call(a => a.inspectConflict!(key)), recoveries: () => call(a => a.recoveries!()),
      inspectRecovery: id => call(a => a.inspectRecovery!(id)), restoreRecovery: (id, choice, revision) => call(a => a.restoreRecovery!(id, choice, revision), true),
    };
    passiveSyncRevisions.set(replica, sample);
    collectionRevisions.set(collectionId, sample);
    return replica;
  };
  const businessReader = (authorize: () => void) => {
    const business = port.businessDatabase(authorize);
    return Object.freeze({prepare(sql: string) { const statement = business.prepare(sql); return Object.freeze({get: statement.get, all: statement.all}); }});
  };
  const dependencies = (definitions: readonly SyncAggregateDefinition[], authorize: () => void): readonly SyncAggregateDefinition[] => definitions.map<SyncAggregateDefinition>(definition => ({...definition,
    ...(definition.dependencies ? {dependencies: (value, context, projectId) => definition.dependencies!(value, context, projectId, businessReader(authorize))} : {}),
  }));
  const scopedBusinessDatabase = (authorize: () => void, until: Promise<void>): PluginSyncBusinessDatabase => {
    const business = port.businessDatabase(authorize);
    return outlivesCall({
      exec(sql: string) { business.exec(sql); },
      prepare(sql: string) { return outlivesCall(business.prepare(sql), until); },
    }, until);
  };
  const aggregate = (collectionId: string, definitions: readonly SyncAggregateDefinition[]) => adapter(collectionId, (db, context) => {
    const open = current.getStore()?.authority.workbenchExport ? createWorkbenchExport : createAggregateReplica;
    return open(db, dependencies(definitions, context.authorize), context);
  }, () => 'library');
  const service = createPluginSyncService({ ...port, aggregate, sections(collectionId, definition) { return createPluginSectionsBinding(port, collectionId, definition, (id, create) => adapter(id, create, () => 'library')); }, collection(collectionId, definition) {
    return adapter(collectionId, (db, context, until) => {
      const owner = definition.create(scopedBusinessDatabase(context.authorize, until), outlivesCall({ ...context, actorId: port.actorId() }, until));
      const projection = collectionId === ATTENTION_SYNC_COLLECTION_ID ? withAttentionExtras(db, owner) : withCollectionExtras(db, owner);
      const partition = port.manifest.databases?.partition ? port.projectId() : undefined;
      const scopedProjection = partition === undefined ? projection : {
        ...projection,
        authorizeKey: (key: string) => { projection.authorizeKey?.(key); context.authorize(); context.project(partition); },
        canUpload: (key: string) => {
          if (projection.canUpload && projection.canUpload(key) === false) return false;
          return context.canUploadProject(partition) !== false;
        },
        belongsToProject: (key: string, target: string, retained: () => readonly import('@molis-ai/molis-work-contracts/platform/sync-transport').SyncMutation[]) => {
          projection.belongsToProject?.(key, target, retained);
          return target === partition;
        },
      };
      return createSqliteReplica(db, { ...scopedProjection, authorize: context.authorize, conflictState: context.conflictState });
    }, definition.statusRevision ? () => definition.statusRevision!() : definition.statusScope === 'library' ? () => 'library' : undefined);
  }, collectionCopy(collectionId, definition, direction) {
    const strategy = definition.copy;
    if (!strategy) throw new ActionError('actions.input_invalid', 'Sync collection has no local copy strategy', { text_key: 'common.error.invalid' });
    const call = <T>(run: (owner: ReturnType<typeof createCollectionCopy>) => T, write = false): T => use(collectionId, (db, context) => {
      let end!: () => void;
      const done = new Promise<void>(resolve => { end = resolve; });
      try {
        const owner = definition.create(scopedBusinessDatabase(context.authorize, done), outlivesCall({ ...context, actorId: port.actorId() }, done));
        return run(createCollectionCopy(db, businessReader(context.authorize), owner, strategy, {...context, direction}));
      } finally { end(); }
    }, write);
    return {kinds: [strategy.kind], read: reference => call(owner => owner.read(reference)), snapshot: project => call(owner => owner.snapshot(project)),
      references: asset => call(owner => owner.references(asset)), fork: (asset, identity) => call(owner => owner.fork(asset, identity)), apply: asset => call(owner => owner.apply(asset), true)};
  }, copy(collectionId, definitions, direction) {
    const call = <T>(run: (owner: ReturnType<typeof createAggregateCopy>) => T, write = false): T => use(collectionId, (db, context) => run(createAggregateCopy(db, dependencies(definitions, context.authorize), {...context, direction})), write);
    return {
      kinds: definitions.flatMap(definition => definition.copy ? [definition.copy.kind] : []),
      read: reference => call(owner => owner.read(reference)), snapshot: project => call(owner => owner.snapshot(project)),
      references: asset => call(owner => owner.references(asset)), fork: (asset, identity) => call(owner => owner.fork(asset, identity)),
      apply: asset => call(owner => owner.apply(asset), true),
    };
  } });
  syncLibraryRevisions.set(service, collectionRevisions);
  return service;
}
