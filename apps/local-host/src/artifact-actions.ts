import { lstatSync } from "node:fs";
import { LOCAL_PERSON_ACTOR_ID, type ActionClient, type ActionDefinition, type ActionProviderRegistration, type ArtifactLinkSubjectsResult, type FileContent } from "@molis-ai/molis-work-contracts/platform/actions";
import { logLinkSubjectsFailure, logPreviewFailure } from "./host-log.js";
import { ARTIFACTS_PLUGIN_ID, ARTIFACTS_PROVIDER_ID, ARTIFACTS_PROVIDER_TITLE, ARTIFACT_ACTIONS, createArtifactActionHandlers, openArtifactProjectReference, type ArtifactActionPorts, type ArtifactLinkKinds } from "@molis-ai/molis-work-module-artifacts";
import { createContextLedger, type ContextLedgerDatabase } from "@molis-ai/molis-work-module-context-ledger";
import { artifactLinkKinds, artifactLinkSubjectActions, artifactProducerSources } from "./artifact-type-registry.js";
import { projectArtifactDeclaration } from "./declared-types.js";
import { readProjectReference } from "./project-file-reference.js";
import { workspacePathAuthorizer, type WorkspacePathCheck } from "./project-capabilities.js";
import { hostErrors } from "./host-errors.js";
import { openHomeSqliteFile, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { assertOwnPartitionFile } from "./partition-platform-services.js";
import { partitionPluginScope } from "./partition-plugin-assembly.js";
import { resolveConfiguredHome } from "./product-home.js";
import { documentImportConnections, documentImportConnectionStatus, documentImportOffers, importLocalArtifactDocument } from "./artifact-document-import.js";
import { artifactPluginInputs, bindArtifactPluginInput } from "./artifact-plugin-inputs.js";
import { refreshKeptVersionIndex } from "./kept-version-index.js";
import { openLibraryOriginal, versionBodyContent } from "./version-bodies.js";
import { homePermissionServiceNow } from "./home-side.js";
import { runningProjectPluginPlatforms } from "./project-plugins.js";
import type { MolisWorkProjectRuntime, MolisWorkLocalHostOptions } from "./project-host.js";

/**
 * 「被谁引用」's names (BL-646): the declaring plugin names its own linking objects, asked as the caller and pinned to that plugin as
 * provider; only the ids asked are kept. A plugin that cannot answer leaves its objects shown by id: a refusal (the caller may not read
 * them) is that answer, anything else is written to the Host log first.
 */
export function artifactLinkSubjectsPort(client: ActionClient | undefined, declarers: () => ReadonlyMap<string, Pick<ActionDefinition, "capability_id">> = artifactLinkSubjectActions): NonNullable<ArtifactActionPorts["linkSubjects"]> {
  return async (pluginId, ids, caller) => {
    const action = declarers().get(pluginId);
    if (!client || !action) return new Map();
    try {
      const answer = await client.invoke(caller, { capability_id: action.capability_id, provider_id: pluginId }, { ids: [...ids] }) as ArtifactLinkSubjectsResult;
      const asked = new Set(ids);
      return new Map(answer.objects.filter(item => asked.has(item.id)).map(item => [item.id, { title: item.title, open: item.open }]));
    } catch (error) { logLinkSubjectsFailure(error, pluginId); return new Map(); }
  };
}

function dynamicArtifactLinkKinds(projectId: string, home?: string): ArtifactLinkKinds {
  const current = () => artifactLinkKinds(artifactProducerSources(projectId, home));
  return {
    get size() { return current().size; },
    get: key => current().get(key),
    has: key => current().has(key),
    entries: () => current().entries(),
    keys: () => current().keys(),
    values: () => current().values(),
    forEach: (callback, thisArg) => { current().forEach(callback, thisArg); },
    [Symbol.iterator]: () => current()[Symbol.iterator](),
  };
}

function mergedArtifactLedgerQuery(runtime: MolisWorkProjectRuntime, home: string): ArtifactActionPorts["ledger"] {
  const authorize = (access: { readonly scope: { readonly kind: string; readonly id: string } }, operation: string) =>
    operation === "read" && access.scope.kind === "personal" && access.scope.id === runtime.project_id;
  const main = createContextLedger(runtime.store.db, { authorize }).query;
  const readPartitionLedgers = <T>(read: (query: ReturnType<typeof createContextLedger>["query"]) => T[]): T[] => {
    const out: T[] = [];
    const seen = new Set<string>();
    for (const source of artifactProducerSources(runtime.project_id, home)) {
      if (!(source.artifacts?.links?.length)) continue;
      if (seen.has(source.plugin_id)) continue;
      seen.add(source.plugin_id);
      let file: string;
      try {
        const scope = partitionPluginScope(home, runtime.project_id, source.plugin_id, source.plugin_id);
        file = assertOwnPartitionFile(home, runtime.project_id, scope.assertOwnPath(scope.libraryPath()));
      } catch { continue; }
      let stat: ReturnType<typeof lstatSync>;
      try { stat = lstatSync(file); } catch { continue; }
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      let db: ReturnType<typeof openHomeSqliteFile>;
      try { db = openHomeSqliteFile(file, { readOnly: true }); } catch { continue; }
      try {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='context_edges'").get()) continue;
        const adapter: ContextLedgerDatabase = {
          exec: sql => db.exec(sql),
          prepare: sql => db.prepare(sql) as ReturnType<ContextLedgerDatabase["prepare"]>,
          transaction: <V>(op: () => V) => Object.assign(() => op(), { immediate: () => op() }),
        };
        out.push(...read(createContextLedger(adapter, { authorize }).query));
      } catch { /* unreadable partition library is skipped cleanly */ } finally { db.close(); }
    }
    return out;
  };
  return {
    get: (access, key) => main.get(access, key) ?? readPartitionLedgers(ledger => { const found = ledger.get(access, key); return found ? [found] : []; })[0] ?? null,
    list: (access, query) => [...main.list(access, query), ...readPartitionLedgers(ledger => ledger.list(access, query))],
    history: (access, key) => [...main.history(access, key), ...readPartitionLedgers(ledger => ledger.history(access, key))],
  };
}

export function artifactActionProvider(runtime: MolisWorkProjectRuntime, options: Pick<MolisWorkLocalHostOptions, "homeDirectory" | "workspaceFor" | "prepareDirectory"> & { readonly checkWorkspacePath?: WorkspacePathCheck }, client?: ActionClient): ActionProviderRegistration {
  const home = options.homeDirectory ?? resolveConfiguredHome();
  const sources = () => artifactProducerSources(runtime.project_id, options.homeDirectory);
  // The platform's own provider (PG-077): no plugin id, so no plugin's enablement gates it; the id is the one it was called by as a plugin.
  const provider: ActionProviderRegistration["provider"] = { provider_id: ARTIFACTS_PROVIDER_ID, title: ARTIFACTS_PROVIDER_TITLE, title_text: { owner: "workbench", key: "common.provider.artifacts" }, kind: "system", project_id: runtime.project_id };
  return {
    provider,
    definitions: ARTIFACT_ACTIONS,
    handlers: createArtifactActionHandlers({
      projectId: runtime.project_id, artifacts: runtime.artifacts,
      ledger: mergedArtifactLedgerQuery(runtime, home),
      linkKinds: dynamicArtifactLinkKinds(runtime.project_id, options.homeDirectory),
      linkSubjects: artifactLinkSubjectsPort(client, () => artifactLinkSubjectActions(sources())),
      refreshKeptVersions: () => refreshKeptVersionIndex(home, runtime.project_id, runtime.artifacts.commands),
      typeTitle: (_, record) => projectArtifactDeclaration(runtime.store.db, record)?.title ?? null,
      searchableFields: (_, record) => projectArtifactDeclaration(runtime.store.db, record)?.searchable_fields,
      // The owner's preview, with the caller's own authority; a version the caller may not read through it has no text here.
      previewText: async (artifact, caller) => {
        const declaration = projectArtifactDeclaration(runtime.store.db, artifact);
        const preview = declaration?.preview;
        if (!preview || !client) return null;
        try {
          const content = await client.invoke(caller, { ...preview, provider_id: declaration.provider_id }, { artifact }) as FileContent;
          return content.encoding === "utf8" ? content.data : null;
        } catch (error) { logPreviewFailure(error, artifact.artifact_type_id); return null; }
      },
      // A body kept as an asset, its owner's or the 成果库's own, and the original an imported file keeps beside its body, read for the caller
      // through the one asset reader (C-11).
      keptContent: (artifact, caller, read) => versionBodyContent({ homeDirectory: home, permissions: () => homePermissionServiceNow(home) }, caller, artifact, read),
      keptOriginal: async (artifact, original, caller) => openLibraryOriginal({ homeDirectory: home, permissions: () => homePermissionServiceNow(home) }, caller, artifact, original).bytes(),
      // Plugin input ports that take a version's type (artifact-positioning, 2026-10-04); only a project whose plugins run has them.
      pluginInputs: async artifact => artifactPluginInputs(await runningProjectPluginPlatforms(runtime.store, runtime.project_id), artifact),
      bindPluginInput: async (artifact, input, caller) => {
        const platforms = await runningProjectPluginPlatforms(runtime.store, runtime.project_id);
        await caller.beforeEffect();
        return bindArtifactPluginInput(platforms, artifact, input, caller.actor_id, runtime.project_id);
      },
      importSources: () => documentImportConnectionStatus(home, runtime.project_id),
      importOffered: caller => documentImportOffers(home, runtime.project_id, caller?.locale),
      importConnections: () => documentImportConnections(home, runtime.project_id),
      importDocument: (input, caller) => runWithMolisWorkHome(home, () => importLocalArtifactDocument({ ...input }, {
        projectId: runtime.project_id, actorId: caller.actor_id, ownerActorId: LOCAL_PERSON_ACTOR_ID, routePrefix: `/projects/${encodeURIComponent(runtime.project_id)}`,
        artifacts: runtime.artifacts, signal: caller.signal,
        // A file the Host was given for this import: only on the person's own call, and only one offered to the 成果库 itself.
        ...input.source === "file" && caller.audience === "user" && caller.original_file?.install_id === ARTIFACTS_PLUGIN_ID ? { offeredPath: caller.original_file.path } : {},
        beforeDispatch: () => caller.beforeEffect(),
        beforeSave: () => caller.beforeEffect(),
      })),
      openProjectReference: async (input, caller) => {
        const workspace = await options.workspaceFor?.(runtime.project_id);
        // A default location not made yet holds no file to open; nothing makes it (§3 「碰磁盘的调用方」).
        if (workspace && options.prepareDirectory && !(await options.prepareDirectory(runtime.project_id, workspace.workspace_id, "read")).exists) {
          throw hostErrors.project_reference_not_found("Referenced project file missing", { key: "workbench.artifacts.error.project-file-missing" });
        }
        const effectiveCaller = caller ?? { principal: { kind: "system" as const }, project_id: runtime.project_id };
        const authorizePath = workspace ? workspacePathAuthorizer(options.checkWorkspacePath, runtime.project_id, [workspace], effectiveCaller) : undefined;
        const opened = openArtifactProjectReference(
          { readProjectReference: (projectRoot, locator) => readProjectReference(projectRoot, locator, resourcePath => workspace && authorizePath?.(resourcePath, workspace.workspace_id)) },
          { reference: input.reference, projectRoot: workspace?.canonical_path },
        );
        return { filename: opened.fileName, content_base64: Buffer.from(opened.content).toString("base64") };
      },
    }),
  };
}
