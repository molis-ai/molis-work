import { PAGES_ARTIFACT_TYPE_ID } from "./contract.js";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { createPagesSyncContent, pagesCollection } from "./replication.js";
import { createPartitionStores, createPluginRouteBinder, modelAvailabilityOf } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, isSharedRefusalTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginMaterialsClient, PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PAGES_DEFAULT_TEMPLATE, pagesManifest, pagesSkills } from "./manifest.js";
import { PAGES_SUBJECT_KIND, createPagesActionHandlers, pagesActions } from "./actions.js";
import type { PagesActionPorts } from "./actions.js";
import { pagesCommentActions } from "./comment-actions.js";
import { createPagesContentHandlers } from "./content-actions.js";
import { pagesErrors } from "./document.js";
import type { PagesImportFile } from "./action-schema.js";
import { preparePagesImport } from "./import-content.js";
import type { PreparedPagesImport } from "./import-content.js";
import { pictureRef } from "./picture-refs.js";
import { PagesStore } from "./store.js";
import type { PagesStores } from "./store.js";
import { pagesUiContribution } from "./ui.js";
import { promotePagesDocument, publishedPagesTemplates, readPagesFixedVersion } from "./operations.js";
import type { PublishedPagesTemplate } from "./operations.js";
import { promptBodies } from "./native-markdown.js";
import { createPagesChanges } from "./store-support.js";

/**
 * Pages as a Plugin Runtime plugin, one instance per partition. Its library is that partition's
 * own (`databases.partition`); the 成果 it pins, the model and the uploaded-file reader come from the Runtime's services.
 */
export function createPagesPlugin(): PluginDefinition {
  const saves = new WeakMap<PluginStartContext, NonNullable<PagesStores["pendingSaves"]>>();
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
        transaction => { const store = new PagesStore(transaction, partition, attempts); store.recoverExpiredGenerations(); store.sweepPictures(); },
      );
    } finally {
      recovering = false;
    }
    const fixedOrdinals = (ids: readonly string[]) => new Map([...fixed.latest(PAGES_SUBJECT_KIND, ids)].map(([id, version]) => [id, version.ordinal] as const));
    const pendingChanges = new WeakMap<PagesStore, ReturnType<typeof createPagesChanges>>();
    const pendingSaves: NonNullable<PagesStores["pendingSaves"]> = new Map();
    const stores: PagesStores = {
      pendingSaves,
      ...createPartitionStores<PagesStore, Parameters<PagesStores["write"]>[0]>(database, (db, readonly) => {
        if (readonly) return new PagesStore(db, partition, attempts).withFixedVersions(fixedOrdinals);
        const changes = createPagesChanges();
        const store = new PagesStore(db, partition, attempts, undefined, undefined, changes.record).withFixedVersions(fixedOrdinals);
        pendingChanges.set(store, changes);
        return store;
      }, {
        label: "Pages",
        afterWrite: (caller, store) => pendingChanges.get(store)?.publish(context.services?.ui, caller),
      }),
    };
    const model = context.services?.model, settings = context.services?.personSettings;
    const publishedTemplates = new Map<string, PublishedPagesTemplate | null>();
    const ports: PagesActionPorts = { ...stores,
      readFixedVersion: (id, versionUuid) => readPagesFixedVersion(fixed, id, versionUuid),
      versionChoices: id => fixed.list(PAGES_SUBJECT_KIND, id).filter(version => version.withdrawn_at === null)
        .map(({ version_uuid, ordinal }) => ({ version_uuid, ordinal })),
      publishedTemplates: () => publishedPagesTemplates(fixed, publishedTemplates),
      ...(settings ? { defaultTemplate: {
        get: () => { const value = settings.get(PAGES_DEFAULT_TEMPLATE)?.value; return typeof value === "string" ? value : null; },
        set: (key: string | null) => { if (key === null) settings.remove(PAGES_DEFAULT_TEMPLATE); else settings.set(PAGES_DEFAULT_TEMPLATE, key); },
      } } : {}),
      kept: versionUuid => fixed.readJson(versionUuid, PAGES_ARTIFACT_TYPE_ID),
      async promote(id, goalId, caller) {
        const result = await promotePagesDocument(stores, fixed, id, caller, goalId);
        const changes = createPagesChanges();
        changes.record("document", result.document.id);
        changes.publish(context.services?.ui, caller);
        return result;
      },
      modelAvailability: (): ActionAvailability => modelAvailabilityOf(model, "Pages has no text model"),
      ...(model ? { complete: async (prompt, { beforeDispatch, ...options }) => { await beforeDispatch?.(); return model.complete(prompt, options); } } : {}),
      prepareImport: (files, caller) => prepareImport(context.services?.materials, files, caller),
    };
    saves.set(context, pendingSaves);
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
  const { route, id, identified, page } = createPluginRouteBinder(context, { projectScoped: true });
  const fields = (_: PluginRouteRequest, value: Record<string, unknown>) => value;
  const picture = route(pagesActions.picture, "pages.pictures.get", request => ({ src: pictureRef(request.params.id!) }));
  return [
    route(pagesCommentActions.list, "pages.comments.list", request => ({ page_id: request.params.id, ...page(request) })),
    route(pagesCommentActions.append, "pages.comments.append", (request, value) => ({ ...value, page_id: request.params.id })),
    route(pagesActions.list, "pages.list", page),
    route(pagesActions.folders, "pages.folders.list", page),
    route(pagesActions.folderSubject, "pages.folders.get", request => ({ subject_id: request.params.id })),
    route(pagesActions.templates, "pages.templates", page),
    route(pagesActions.saveTemplate, "pages.templates.save", identified),
    route(pagesActions.defaultTemplate, "pages.templates.default", fields),
    route(pagesActions.addPicture, "pages.pictures.add", fields),
    route(pagesActions.missingPictures, "pages.pictures.missing", fields),
    { ...picture, async handle(request: PluginRouteRequest) {
      const result = await picture.handle(request);
      if (result.status !== 200) return result;
      const { media_type, base64 } = result.body as { media_type: string; base64: string };
      // `whole=1` is for the page's own files and clipboard; an <img> takes the bytes.
      if (request.query.whole === "1") return { status: 200, body: { src: `data:${media_type};base64,${base64}` } };
      return { status: 200, bytes: Buffer.from(base64, "base64"), mime: media_type, filename: `picture.${media_type.slice("image/".length)}`, disposition: "inline" as const };
    } },
    route(pagesActions.create, "pages.create", fields),
    route(pagesActions.previewImport, "pages.import.preview", fields),
    route(pagesActions.import, "pages.import", fields),
    route(pagesActions.createFolder, "pages.folders.create", fields),
    route(pagesActions.updateFolder, "pages.folders.update", identified),
    route(pagesActions.deleteFolder, "pages.folders.delete", identified),
    route(pagesActions.ai, "pages.ai", identified),
    route(pagesActions.promote, "pages.promote", identified),
    route(pagesActions.extract, "pages.extract", identified),
    route(pagesActions.versions, "pages.versions.list", request => ({ ...id(request), ...page(request) })),
    route(pagesActions.artifactDiff, "pages.versions.diff", request => ({
      id: request.params.id, before_version: versionFromQuery(request.query.before), after_version: versionFromQuery(request.query.after),
    })),
    route(pagesActions.version, "pages.versions.get", request => ({ id: request.params.id, version_uuid: versionFromQuery(request.query.version) })),
    route(pagesActions.docx, "pages.versions.docx", request => ({ id: request.params.id, version_uuid: versionFromQuery(request.query.version) })),
    route(pagesActions.get, "pages.get", id),
    route(pagesActions.update, "pages.update", identified),
    route(pagesActions.delete, "pages.delete", identified),
    route(pagesActions.discard, "pages.discard", identified),
  ];
}
