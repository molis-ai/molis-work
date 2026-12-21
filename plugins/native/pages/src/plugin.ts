import { PAGES_ARTIFACT_TYPE_ID } from "./contract.js";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { createPagesSyncContent, pagesCollection } from "./replication.js";
import { bindPluginActionRoute, projectRouteFields } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, isSharedRefusalTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ActionAvailability, ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginMaterialsClient, PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pagesManifest, pagesSkills } from "./manifest.js";
import { PAGES_SUBJECT_KIND, createPagesActionHandlers, pagesActions } from "./actions.js";
import type { PagesActionPorts } from "./actions.js";
import { pagesCommentActions } from "./comment-actions.js";
import { createPagesContentHandlers } from "./content-actions.js";
import { pagesErrors } from "./document.js";
import type { PagesImportFile } from "./action-schema.js";
import { preparePagesImport } from "./import-content.js";
import type { PreparedPagesImport } from "./import-content.js";
import { PagesStore } from "./store.js";
import type { PagesSql, PagesStores } from "./store.js";
import { pagesUiContribution } from "./ui.js";
import { promotePagesDocument, readPagesFixedVersion } from "./operations.js";
import { promptBodies } from "./native-markdown.js";
import { createPagesChanges } from "./store-support.js";

/**
 * Pages as a Plugin Runtime plugin, one instance per partition. Its library is that partition's
 * own (`databases.partition`); the 成果 it pins, the model and the uploaded-file reader come from the Runtime's services.
 */
export function createPagesPlugin(): PluginDefinition {
  const saves = new WeakMap<PluginStartContext, PagesStores["pendingSaves"]>();
  return { manifest: pagesManifest,
    syncProjection: (_id, scope) => ({ records: pagesCollection(scope.projectId), content: createPagesSyncContent(scope) }),
    prompt_bodies: promptBodies, methods: pagesSkills, async start(context) {
    // Permissions are checked lazily by each platform service on use (P1-34 / Decision 70 & 87).
    const database = context.services?.database, fixed = context.services?.fixedVersions, actions = context.services?.actions, partition = context.project_id;
    if (!partition) throw new ActionError("actions.project_required", "Pages requires a personal or project partition", { text_key: "common.error.invalid" });
    if (!database) throw new ActionError("actions.unredeemed", "Pages database is unavailable", { text_key: "common.error.unavailable" });
    if (!fixed) throw new ActionError("actions.unredeemed", "Fixed version service is unavailable", { text_key: "common.error.unavailable" });
    if (!actions) throw new ActionError("actions.unredeemed", "Action service is unavailable", { text_key: "common.error.unavailable" });
    // The generation attempts this instance started (memory only); reads and writes of this instance share them.
    const attempts = new Map<string, boolean>();
    let recovering = true;
    try {
      await database.transaction(
        async () => {
          if (!recovering) throw new ActionError("actions.plugin_unavailable", "Pages startup recovery has ended", { text_key: "common.error.unavailable" });
          context.requireGrant("storage:private");
        },
        transaction => { new PagesStore(transaction, partition, attempts).recoverExpiredGenerations(); },
      );
    } finally {
      recovering = false;
    }
    const readOnly: PagesSql = { get: (sql, parameters) => database.get(sql, parameters), all: (sql, parameters) => database.all(sql, parameters),
      run: () => { throw new ActionError("actions.execution_failed", "Cannot write through the read-only Pages store", { text_key: "common.error.internal" }); } };
    const fixedOrdinals = (ids: readonly string[]) => new Map([...fixed.latest(PAGES_SUBJECT_KIND, ids)].map(([id, version]) => [id, version.ordinal] as const));
    const stores: PagesStores = {
      pendingSaves: new Map(),
      read: run => run(new PagesStore(readOnly, partition, attempts).withFixedVersions(fixedOrdinals)),
      async write(caller, run) {
        const changes = createPagesChanges();
        const result = await database.transaction(() => caller.beforeEffect(), transaction =>
          run(new PagesStore(transaction, partition, attempts, undefined, undefined, changes.record).withFixedVersions(fixedOrdinals)));
        changes.publish(context.services?.ui, caller);
        return result;
      },
    };
    const model = context.services?.model;
    const ports: PagesActionPorts = { ...stores,
      readFixedVersion: (id, versionUuid) => readPagesFixedVersion(fixed, id, versionUuid),
      versionChoices: id => fixed.list(PAGES_SUBJECT_KIND, id).filter(version => version.withdrawn_at === null)
        .map(({ version_uuid, ordinal }) => ({ version_uuid, ordinal })),
      kept: versionUuid => fixed.readJson(versionUuid, PAGES_ARTIFACT_TYPE_ID),
      async promote(id, goalId, caller) {
        const result = await promotePagesDocument(stores, fixed, id, caller, goalId);
        const changes = createPagesChanges();
        changes.record("document", result.document.id);
        changes.publish(context.services?.ui, caller);
        return result;
      },
      modelAvailability: (): ActionAvailability => model?.availability() ?? {
        available: false, code: "actions.model_required", reason: "Pages has no text model", text_key: "common.error.model-required",
      },
      ...(model ? { complete: async (prompt, { beforeDispatch, ...options }) => { await beforeDispatch?.(); return model.complete(prompt, options); } } : {}),
      prepareImport: (files, caller) => prepareImport(context.services?.materials, files, caller),
    };
    saves.set(context, stores.pendingSaves);
    return { views: [pagesUiContribution],
      actions: [...createPagesActionHandlers(ports), ...createPagesContentHandlers(actions)],
      routes: pagesRoutes(context) };
  }, async stop(context) {
    const pending = saves.get(context);
    if (!pending) return;
    for (const { retry } of pending.values()) retry.release();
    pending.clear();
    saves.delete(context);
  } };
}

function versionFromQuery(value: string | undefined): string {
  if (!isUuid(value)) throw pagesErrors.invalid("Invalid fixed version UUID", { key: "common.error.invalid" });
  return value;
}

/** The platform's reader of uploaded files; whatever it refuses is the person's file, said the way Pages says it. */
async function prepareImport(materials: PluginMaterialsClient | undefined, files: readonly PagesImportFile[], caller: { signal?: AbortSignal }): Promise<PreparedPagesImport> {
  if (!materials?.readDocuments) throw new ActionError("actions.unredeemed", "Material document reader is unavailable", { text_key: "common.error.unavailable" });
  try {
    const batch = await materials.readDocuments(files.map(file => ({ file_name: file.name, data_base64: file.data })), { signal: caller.signal });
    caller.signal?.throwIfAborted();
    return preparePagesImport(batch);
  } catch (error) {
    caller.signal?.throwIfAborted();
    // Read by its code, not its class: another copy of the contracts makes another class.
    const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
    if (error instanceof Error && typeof code === "string" && code.startsWith("material.")) {
      // A reason the platform names in shared words (an encrypted or oversized file, say) reaches the person as it is; any other
      // reads as Pages' own sentence.
      const key = (error as { text_key?: unknown }).text_key;
      if (typeof key === "string" && isSharedRefusalTextKey(key)) throw error;
      throw pagesErrors.invalid(`Document reader refused the import (${code})`, { key: "pages.import.failed" });
    }
    throw error;
  }
}

/** The routes only map the request to an action; a `project_id` the page sends must be this project's. */
function pagesRoutes(context: PluginStartContext) {
  const route = (definition: ActionDefinition, routeId: string, input: (request: PluginRouteRequest, fields: Record<string, unknown>) => unknown) =>
    bindPluginActionRoute(context, definition, request => input(request, projectRouteFields(request, context.project_id)), routeId);
  const fields = (_: PluginRouteRequest, value: Record<string, unknown>) => value;
  const pageRequest = ({ query }: PluginRouteRequest) => ({
    ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
    ...(query.page_size !== undefined ? { page_size: Number(query.page_size) } : {}),
  });
  const identified = (request: PluginRouteRequest, value: Record<string, unknown>) => ({ ...value, id: request.params.id });
  const id = (request: PluginRouteRequest) => ({ id: request.params.id });
  return [
    route(pagesCommentActions.list, "pages.comments.list", request => ({ page_id: request.params.id, ...pageRequest(request) })),
    route(pagesCommentActions.append, "pages.comments.append", (request, value) => ({ ...value, page_id: request.params.id })),
    route(pagesActions.list, "pages.list", pageRequest),
    route(pagesActions.folders, "pages.folders.list", pageRequest),
    route(pagesActions.folderSubject, "pages.folders.get", request => ({ subject_id: request.params.id })),
    route(pagesActions.templates, "pages.templates", pageRequest),
    route(pagesActions.create, "pages.create", fields),
    route(pagesActions.previewImport, "pages.import.preview", fields),
    route(pagesActions.import, "pages.import", fields),
    route(pagesActions.createFolder, "pages.folders.create", fields),
    route(pagesActions.updateFolder, "pages.folders.update", identified),
    route(pagesActions.deleteFolder, "pages.folders.delete", identified),
    route(pagesActions.ai, "pages.ai", identified),
    route(pagesActions.promote, "pages.promote", identified),
    route(pagesActions.extract, "pages.extract", identified),
    route(pagesActions.versions, "pages.versions.list", request => ({ ...id(request), ...pageRequest(request) })),
    route(pagesActions.artifactDiff, "pages.versions.diff", request => ({
      id: request.params.id, before_version: versionFromQuery(request.query.before), after_version: versionFromQuery(request.query.after),
    })),
    route(pagesActions.get, "pages.get", id),
    route(pagesActions.update, "pages.update", identified),
    route(pagesActions.delete, "pages.delete", identified),
    route(pagesActions.discard, "pages.discard", identified),
  ];
}
