import { actionErrorBody, redactSecrets, syncFailureCode, isRecord } from '@molis-ai/molis-work-plugin-sdk';
import { SYNC_PROVIDER_ID, syncReadActions } from '@molis-ai/molis-work-contracts/modules/sync-replication';
import { ActionError, bindActionHandler, type ActionExecutionContext, type ActionProviderRegistration, assertCallerCurrent } from '@molis-ai/molis-work-contracts/platform/actions';
import { isDirectPerson } from '@molis-ai/molis-work-contracts/platform/permissions';
import { presentSyncProblems, presentSyncReason, presentSyncStatus } from './personal-catalog-sync.js';
import { withConflictPartition } from './sync-owner-connections.js';
import { hostname } from "node:os";
import type {IncomingMessage,ServerResponse} from 'node:http';
import type { LocalPersonalSync } from './personal-sync.js';
import {readLocalWebBody,sendLocalWebJson,sendLocalWebRefusal,writeLocalJson} from './web-http.js';
import {executeLocalProjectsCopy,listCopyableLocalProjects,previewLocalProjectsCopy,type LocalProjectsCopyContext} from './personal-project-copy.js';
import { homeBinding, localizeActionErrorResponse, readSyncReason, readErrorWord, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { TEAM_POLICY_DENIED } from "@molis-ai/molis-work-contracts/platform/storage";
import { syncNamespace } from "@molis-ai/molis-work-module-sync-replication";
import { projectCatalogSyncSelection } from "./platform-sync-catalog.js";
import { readCatalogAccess, teamPolicyDenied, teamReadOnlyError } from "./team-spaces.js";

const PROJECT_CATALOG_NAMESPACE = syncNamespace(projectCatalogSyncSelection);

export type SyncReadService = Pick<
  LocalPersonalSync,
  "pluginWords" | "indicatorStatus" | "settingsStatus" | "listConflicts" | "inspectConflict" | "quotaBreakdown" | "history"
> & Partial<Pick<LocalPersonalSync, "collectionTitle">>;

export interface SyncReadSource {
  readonly local: boolean;
  readonly team?: boolean;
  readonly expired?: () => boolean;
  readonly assertCurrent?: () => void;
  readonly service: () => Promise<SyncReadService | null>;
}

const syncReadSources = homeBinding<SyncReadSource>("sync-read-source");

export function bindHomeSyncReadSource(home: string, source: SyncReadSource): () => void {
  return syncReadSources.bind(home, source);
}

function unavailableSyncResponse(source: Pick<SyncReadSource, "local" | "expired">): Record<string, unknown> {
  const expired = source.expired?.() === true;
  return {
    available: false,
    reason: expired ? readErrorWord("common.error.account-session-expired")
      : source.local ? readWorkbenchText("workbench.settings-sync.local-space") : readErrorWord("common.error.sync-unavailable"),
    ...(expired ? { expired: true } : {}),
  };
}

/** Shared read-only projection used by both `GET /api/sync` and `sync.status.read`. */
async function readSyncStatus(
  service: SyncReadService,
  options: { readonly local: boolean; readonly team: boolean; readonly view?: "settings" | "indicator"; readonly includeDeviceLabel: boolean },
): Promise<Record<string, unknown>> {
  if (options.view === "indicator") {
    const status = service.indicatorStatus();
    return { available: true, ...status, ...presentSyncProblems(status.error, service.pluginWords, service.collectionTitle) };
  }
  return {
    available: true,
    ...presentSyncStatus(await service.settingsStatus(), service.pluginWords, service.collectionTitle),
    copyAvailable: !options.local && !options.team,
    ...(options.includeDeviceLabel ? { device_label: hostname(), space_kind: options.team ? "team" : "personal" } : {}),
  };
}

/** Shared conflict list projection used by both `GET /api/sync/conflicts` and `sync.conflicts.read`. */
function readSyncConflictsPage(
  service: SyncReadService,
  options: { readonly namespace: string; readonly partition?: string | null; readonly after?: string | null; readonly waiting?: boolean; readonly snapshot?: string },
) {
  const plugin = () => service.pluginWords(options.namespace);
  const page = withConflictPartition(
    options.partition ?? null,
    () => service.listConflicts(
      options.namespace,
      options.after === undefined || options.after === null
        ? undefined
        : { key: options.after, waiting: options.waiting === true, snapshot: options.snapshot ?? "" },
    ),
  );
  return { ...page, conflicts: page.conflicts.map(item => presentSyncReason(item, plugin)) };
}

/** Shared single-conflict projection used by both `GET /api/sync/conflict` and `sync.conflicts.read`. */
function readSyncConflict(service: SyncReadService, namespace: string, key: string) {
  const plugin = () => service.pluginWords(namespace);
  const conflict = service.inspectConflict(namespace, key);
  return conflict && presentSyncReason(conflict, plugin);
}

/** Shared quota breakdown read used by both `GET /api/sync/quota` and `sync.quota.read`. */
async function readSyncQuota(service: SyncReadService): Promise<Record<string, unknown>> {
  const breakdown = await service.quotaBreakdown();
  return isRecord(breakdown)
    ? breakdown as Record<string, unknown>
    : { breakdown };
}

/** Shared history reads used by both `GET /api/sync/history*` and `sync.history.read`. */
async function readSyncHistoryKeys(service: SyncReadService, namespace: string, after?: string) {
  return service.history.keys(namespace, after);
}

async function readSyncHistoryVersions(service: SyncReadService, namespace: string, key: string, before?: number) {
  return service.history.versions(namespace, key, before);
}

async function readSyncHistoryVersion(service: SyncReadService, namespace: string, key: string, revision: number) {
  return service.history.inspect(namespace, key, revision);
}

const REDACTED_NON_USER_KEYS = new Set(["device_label", "database_path"]);

/** Strips machine hostname / local paths and redacts secrets when serving non-user (`agent`, `mcp`) callers. */
function sanitizeSyncReadValue(value: unknown): unknown {
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value)) return value.map(sanitizeSyncReadValue);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (REDACTED_NON_USER_KEYS.has(key)) continue;
      out[key] = sanitizeSyncReadValue(entry);
    }
    return out;
  }
  return value;
}

function presentActionSyncResult(caller: ActionExecutionContext, result: Record<string, unknown>): Record<string, unknown> {
  return caller.audience === "user" ? result : sanitizeSyncReadValue(result) as Record<string, unknown>;
}

/**
 * Registers the `system.sync` read-only action provider (`sync.status.read`, `sync.conflicts.read`,
 * `sync.quota.read`, `sync.history.read`). Reuses the same read chain as `/api/sync/*` while enforcing
 * personal/team lease validity and secret/hostname redaction for non-user callers.
 */
export function syncStatusActionsProvider(source?: string | (() => SyncReadSource | undefined)): ActionProviderRegistration {
  const resolveSource = (): SyncReadSource => {
    const resolved = typeof source === "string" ? syncReadSources.get(source) : source?.();
    return resolved ?? { local: true, service: async () => null };
  };
  const withSyncRead = async (
    caller: ActionExecutionContext,
    read: (service: SyncReadService, current: SyncReadSource) => Promise<Record<string, unknown>> | Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    const check = (current: SyncReadSource) => {
      assertCallerCurrent(caller);
      current.assertCurrent?.();
    };
    const current = resolveSource();
    check(current);
    const service = await current.service();
    check(current);
    if (!service) return presentActionSyncResult(caller, unavailableSyncResponse(current));
    const output = await read(service, current);
    check(current);
    return presentActionSyncResult(caller, output);
  };
  return {
    provider: {
      provider_id: SYNC_PROVIDER_ID,
      title: "同步",
      title_text: { owner: "workbench", key: "workbench.provider.sync" },
      kind: "system",
    },
    definitions: Object.values(syncReadActions),
    handlers: [
      bindActionHandler(syncReadActions.status, (input, caller) =>
        withSyncRead(caller, (service, current) =>
          readSyncStatus(service, {
            local: current.local,
            team: current.team === true,
            view: input.view,
            includeDeviceLabel: caller.audience === "user",
          }))),
      bindActionHandler(syncReadActions.conflicts, (input, caller) => {
        if (!isDirectPerson(caller)) {
          throw new ActionError("actions.forbidden", "Only the person may inspect sync conflicts", { text_key: "common.error.forbidden" });
        }
        return withSyncRead(caller, service => {
          if (input.key !== undefined) {
            const conflict = readSyncConflict(service, input.namespace, input.key);
            return { available: true, conflict: conflict ?? null };
          }
          return { available: true, ...readSyncConflictsPage(service, input) };
        });
      }),
      bindActionHandler(syncReadActions.quota, (_input, caller) =>
        withSyncRead(caller, async service => ({ available: true, ...(await readSyncQuota(service)) }))),
      bindActionHandler(syncReadActions.history, (input, caller) => {
        if (!isDirectPerson(caller)) {
          throw new ActionError("actions.forbidden", "Only the person may inspect sync history", { text_key: "common.error.forbidden" });
        }
        return withSyncRead(caller, async service => {
          if (input.key === undefined) {
            if (input.revision !== undefined) {
              throw new ActionError("actions.input_invalid", "revision requires key", { text_key: "common.error.invalid" });
            }
            return { available: true, ...(await readSyncHistoryKeys(service, input.namespace, input.after)) };
          }
          if (input.revision === undefined) {
            return { available: true, ...(await readSyncHistoryVersions(service, input.namespace, input.key, input.before)) };
          }
          return { available: true, ...(await readSyncHistoryVersion(service, input.namespace, input.key, input.revision)) };
        });
      }),
    ],
  };
}

// The team protocol uses this code on both the sync and workspace routes.
export function sendTeamReadOnly(response: ServerResponse) {
  const { status, body } = localizeActionErrorResponse(teamReadOnlyError());
  writeLocalJson(response, status, { ...body, code: "TEAM_SYNC_READ_ONLY" });
}

/** The caller has already checked the current space, Origin, control token and mutation key. */
export async function serveSpaceSync(input:{request:IncomingMessage;response:ServerResponse;url:URL;spaceId:string;local:boolean;team?:boolean;teamHome?:string;readOnly?():boolean;expired?():boolean;signedIn?():boolean;service():Promise<LocalPersonalSync|null>;copy?():Promise<LocalProjectsCopyContext|null>|LocalProjectsCopyContext|null}){
  const {request,response,url}=input,query=url.searchParams,namespace=query.get('namespace')??'',key=query.get('key')??'';
  let pluginWords: LocalPersonalSync["pluginWords"] | undefined;
  let requestedNamespace = namespace;
  const plugin = () => pluginWords?.(requestedNamespace) ?? null;
  const team=input.team===true||input.teamHome!==undefined;
  const copyRequest = url.pathname.startsWith('/api/sync/copy/');
  if (copyRequest && (input.local || team)) {
    sendLocalWebRefusal(response, new ActionError("actions.conflict", "Copy requires a personal space", { text_key: "common.error.sync-personal-required" }));
    return;
  }
  try{
    const body=request.method==='POST'||request.method==='PUT'?await readLocalWebBody(request):{};
    if(query.getAll('spaceId').some(spaceId=>spaceId!==input.spaceId)
      ||Object.hasOwn(body,'spaceId')&&body.spaceId!==input.spaceId){
      sendLocalWebRefusal(response, new ActionError("actions.conflict", "Sync space changed", { text_key: "common.error.account-changed" }));return;
    }
    if(input.readOnly?.() && request.method!=='GET') {
      const allowed=request.method==='POST' && (['/api/sync/run','/api/sync/purge-trash','/api/sync/history/purge','/api/sync/subscription/lifecycle/ack'].includes(url.pathname)
        || url.pathname==='/api/sync/retry-item' && body.direction==='download');
      if(!allowed){sendTeamReadOnly(response);return;}
    }
    if (copyRequest) {
      const copyCtx = (await input.copy?.()) ?? null;
      if (!copyCtx) {
        sendLocalWebRefusal(response, new ActionError("actions.conflict", "Copy requires a personal space", { text_key: "common.error.sync-personal-required" }));
        return;
      }
      if(request.method==='GET'&&url.pathname==='/api/sync/copy/projects'){
        sendLocalWebJson(response,200,{projects:await listCopyableLocalProjects(copyCtx.sourceHome,copyCtx.sourceWithCatalog,copyCtx.authorize)});return;
      }
      if(request.method==='POST'&&url.pathname==='/api/sync/copy/preview'){
        const ids=Array.isArray(body.projectIds)?body.projectIds.filter((v):v is string=>typeof v==='string'):[];
        sendLocalWebJson(response,200,await previewLocalProjectsCopy(copyCtx,ids));return;
      }
      if(request.method==='POST'&&url.pathname==='/api/sync/copy/execute'){
        const ids=Array.isArray(body.projectIds)?body.projectIds.filter((v):v is string=>typeof v==='string'):[];
        sendLocalWebJson(response,200,await executeLocalProjectsCopy(copyCtx,{projectIds:ids,fingerprint:String(body.fingerprint??''),operationId:String(body.operationId??'')}));return;
      }
      sendLocalWebRefusal(response, new ActionError("actions.missing", "Unknown sync route", { text_key: "common.error.endpoint-not-found" }));return;
    }
    const permanentCleanup=request.method==='POST'&&(url.pathname==='/api/sync/purge-trash'||url.pathname==='/api/sync/history/purge');
    const confirmation=permanentCleanup?body:undefined;
    if(permanentCleanup&&(input.local||confirmation?.confirm!==true)){
      sendLocalWebRefusal(response, new ActionError("actions.conflict", "Sync purge unavailable or unconfirmed", {
        text_key: input.local ? "workbench.settings-sync.local-space-purge" : "common.error.sync-confirm-purge",
      }));return;
    }
    const service=await input.service();
    pluginWords = service?.pluginWords;
    if(!service&&permanentCleanup){sendLocalWebRefusal(response, new ActionError("actions.conflict", "Sync purge unavailable", { text_key: "common.error.sync-purge-disabled" }));return;}
    if(!service){
      // An expired login pauses sync until the same person signs in again; the page says so instead of hiding sync.
      const unavailable = unavailableSyncResponse(input);
      sendLocalWebJson(response, 200, request.method === "GET" && input.local && !unavailable.expired && url.pathname === "/api/sync"
        ? { ...unavailable, localAction: input.signedIn?.() ? "switch-space" : "sign-in" } : unavailable);
      return;
    }
    if (request.method === 'POST' && url.pathname === '/api/sync/subscription/lifecycle/ack') {
      if (body.spaceId !== input.spaceId || typeof body.noticeId !== 'string' || !body.noticeId) {
        throw new ActionError('actions.conflict', 'Missing notice or space', { text_key: 'common.error.account-changed' });
      }
      sendLocalWebJson(response, 200, await service.subscriptionLifecycle(body.noticeId));
      return;
    }
    if(request.method==='GET'){
      let value:unknown;
      switch(url.pathname){
        case '/api/sync':
          value = await readSyncStatus(service, {
            local: input.local,
            team,
            view: query.get('view') === 'indicator' ? 'indicator' : 'settings',
            includeDeviceLabel: true,
          });
          if (query.get('view') === 'indicator') value = { ...value as object, spaceId: input.spaceId };
          break;
        case '/api/sync/conflicts':
          value = readSyncConflictsPage(service, {
            namespace,
            partition: query.get('partition'),
            after: query.get('after'),
            waiting: query.get('waiting') === 'true',
            snapshot: query.get('snapshot') ?? '',
          });
          break;
        case '/api/sync/conflict':
          value = readSyncConflict(service, namespace, key);
          break;
        case '/api/sync/recoveries':value={items:service.recoveries(namespace)};break;
        case '/api/sync/recovery':value=service.inspectRecovery(namespace,query.get('id')??'');break;
        case '/api/sync/trash': {
          const trash=await service.trash(query.has('before')?Number(query.get('before')):undefined);
          const access=input.teamHome ? await readCatalogAccess(input.teamHome) : undefined;
          // Only the Host's project catalog cascades a purge to the project's synced contents.
          value={...trash,items:trash.items.map(item=>{
            const project=item.namespace===PROJECT_CATALOG_NAMESPACE;
            return {...item,project,...(project&&access?{
              canRestore:access.allows("restoreProject",{projectId:item.key}),canPurge:access.allows("purgeProject",{projectId:item.key}),
            }:{})};
          })};
          break;
        }
        case '/api/sync/subscription/lifecycle':value=await service.subscriptionLifecycle();break;
        case '/api/sync/quota':value=await readSyncQuota(service);break;
        case '/api/sync/history/keys':value=await readSyncHistoryKeys(service,namespace,query.get('after')??undefined);break;
        case '/api/sync/history':value=await readSyncHistoryVersions(service,namespace,key,query.has('before')?Number(query.get('before')):undefined);break;
        case '/api/sync/history/version': {
          const revision = Number(query.get('revision'));
          if (query.get('label') === '1') {
            const detail = await service.history.inspect(namespace, key, revision, true);
            value = { title: detail.preview?.title };
          } else {
            const detail = await readSyncHistoryVersion(service, namespace, key, revision);
            // Never send the wire record, pictures or embedded references alongside the text preview.
            value = detail.preview ? { ...detail, value: undefined } : detail;
          }
          break;
        }
        default:sendLocalWebRefusal(response, new ActionError("actions.missing", "Unknown sync route", { text_key: "common.error.endpoint-not-found" }));return;
      }
      sendLocalWebJson(response,200,value);return;
    }
    service.invalidateSettings();
    if(request.method==='PUT'&&url.pathname==='/api/sync/device')await service.setDevice(body.automatic);
    else if(request.method==='PUT'&&url.pathname==='/api/sync/policy')await service.save(body);
    else if(request.method==='POST'){
      const ns=String(body.namespace),asset=String(body.key),revision=Number(body.revision);
      requestedNamespace = ns;
      if(input.teamHome&&ns===PROJECT_CATALOG_NAMESPACE){
        if(url.pathname==='/api/sync/restore-trash')(await readCatalogAccess(input.teamHome)).require("restoreProject", { projectId: asset });
        if(url.pathname==='/api/sync/purge-trash')(await readCatalogAccess(input.teamHome)).require("purgeProject", { projectId: asset });
      }
      switch(url.pathname){
        case '/api/sync/run':await service.run();break;
        case '/api/sync/retry-item':await service.retryItem(ns,asset,body.direction as 'upload'|'download');break;
        case '/api/sync/resolve':
          if(!Number.isSafeInteger(body.revision)||typeof body.state!=='string'||!/^[a-f0-9]{64}$/.test(body.state))throw new ActionError('actions.conflict', 'Missing or invalid conflict review revision', { text_key: 'common.error.sync-conflict-review' });
          await service.resolve(ns,asset,body.choice as 'local'|'remote',revision,body.state);break;
        case '/api/sync/restore-recovery':await service.restoreRecovery(ns,String(body.id),body.choice as 'local'|'remote',revision);break;
        case '/api/sync/restore-trash':await service.restoreTrash(ns,asset,revision,String(body.operationId));break;
        case '/api/sync/purge-trash':await service.purgeTrash(ns,asset,revision,body.confirm===true);break;
        case '/api/sync/history/restore':await service.history.restore(ns,asset,Number(body.sourceRevision),revision,String(body.operationId));break;
        case '/api/sync/history/purge':await service.history.purge(ns,asset,Number(body.sourceRevision),revision,body.confirm===true);break;
        default:sendLocalWebRefusal(response, new ActionError("actions.missing", "Unknown sync route", { text_key: "common.error.endpoint-not-found" }));return;
      }
    }else{sendLocalWebRefusal(response, new ActionError("actions.missing", "Unknown sync route", { text_key: "common.error.endpoint-not-found" }));return;}
    service.invalidateSettings();
    sendLocalWebJson(response,200,{available:true,...presentSyncStatus(service.status(), service.pluginWords, service.collectionTitle),copyAvailable:!input.local&&!team,device_label:hostname(),space_kind:team?"team":"personal"});
  } catch (error) {
    if (!response.headersSent && !response.destroyed) {
      if (team && error && typeof error === 'object' && 'code' in error && error.code === TEAM_POLICY_DENIED) {
        sendLocalWebRefusal(response, teamPolicyDenied());return;
      }
      const failure = error instanceof ActionError ? error : new ActionError('sync.unavailable', 'Sync service unavailable', { kind:'unavailable', text_key: 'common.error.sync-unavailable' });
      const reason = syncFailureCode(failure, 'sync.unavailable');
      const details = failure.details;
      // Copy and the Host’s conflict-review prompt have their own presentation.
      const hostRefusal = url.pathname.startsWith('/api/sync/copy/') || failure.text_key === 'common.error.sync-conflict-review';
      const body = hostRefusal && !details?.reason
        ? localizeActionErrorResponse(failure).body
        : {...actionErrorBody(failure), error: readSyncReason(reason, {
          plugin, waiting: details?.sync_waiting === true,
          collection_id: typeof details?.collection_id === 'string' ? details.collection_id : undefined,
        })};
      writeLocalJson(response, 409, body);
    }
  }
}
