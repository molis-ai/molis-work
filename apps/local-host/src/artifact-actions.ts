import { sameArtifactType } from "@molis-ai/molis-work-contracts/platform/plugin-wiring";
import { lstatSync } from "node:fs";
import type { ArtifactReference, ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import {
  ActionError, errorCode, isArtifactDocumentAction, LOCAL_PERSON_ACTOR_ID,
  type ActionCallContext, type ActionClient, type ActionDefinition, type ActionProvider,
  type ActionProviderRegistration, type ArtifactLinkSubjectsResult, type FileContent, pluginsBehind,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginWiringError, portTypeKey } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { hostErrors, hostLog, logLinkSubjectsFailure, logPreviewFailure } from "@molis-ai/molis-work-host-base";
import {
  ARTIFACTS_PLUGIN_ID, ARTIFACTS_PROVIDER_ID, ARTIFACTS_PROVIDER_TITLE, ARTIFACT_ACTIONS, artifactsErrors,
  createArtifactActionHandlers, openArtifactProjectReference, pluginArtifactErrors,
  type ArtifactActionPorts, type ArtifactLinkKinds, type ArtifactPluginInput,
} from "@molis-ai/molis-work-module-artifacts";
import { createContextLedger, type ContextLedgerDatabase } from "@molis-ai/molis-work-module-context-ledger";
import { assertExistingHomeSpace, assertExistingHomeSpacePreflight, openHomeSqliteFile, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { documentImportConnections, documentImportConnectionStatus, documentImportOffers, importLocalArtifactDocument, readProjectReference } from "./artifact-document-import.js";
import { artifactLinkKinds, artifactLinkSubjectActions, artifactProducerSources, hostArtifactWords } from "./artifact-type-registry.js";
import { projectArtifactDeclaration } from "./version-bodies.js";
import { homePermissionServiceNow } from "./home-side.js";
import { refreshKeptVersionIndex } from "./publishing-record.js";
import { assertOwnPartitionFile, partitionPluginScope } from "./partition-plugin-scope.js";
import { assertIssuedArtifactReader, setOffByPluginPage } from "./plugin-callers.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { bindDeclaredDefaults, type PluginPlatform } from "./plugin-platform.js";
import { keptVersionsChanged } from "./plugin-route-operations.js";
import { resolveConfiguredHome } from "./product-home.js";
import { workspacePathAuthorizer, type WorkspacePathCheck } from "./project-capabilities.js";
import type { MolisWorkLocalHostOptions, MolisWorkProjectRuntime } from "./project-host-options.js";
import { runningProjectPluginPlatforms } from "./project-plugin-state.js";
import type { ProjectVersionStores } from "./project-version-stores.js";
import { openLibraryOriginal, versionBodyContent } from "./version-bodies.js";
import { sqliteTableExists } from "@molis-ai/molis-work-plugin-sdk";

/** The enabled plugins' input ports that take this version's type, and what each reads now (artifact-positioning, 2026-10-04). */
export function artifactPluginInputs(platforms: readonly PluginPlatform[], artifact: ArtifactVersionRecord): ArtifactPluginInput[] {
  if (platforms.length === 0) return [];
  const wanted = portTypeKey(artifact.artifact_type_id, artifact.schema_version);
  const views = platforms.map(platform => ({ platform, view: platform.wiring.view() }));
  const title = (pluginId: string) => {
    for (const { platform, view } of views) {
      const found = view.plugins.find(plugin => plugin.plugin_id === pluginId)?.title ?? platform.supervisor.manifest(pluginId)?.name;
      if (found) return found;
    }
    return pluginId;
  };
  return views.flatMap(({ view }) => view.plugins.flatMap(plugin =>
    plugin.ports.filter(port => portTypeKey(port.artifact_type_id, port.schema_version) === wanted).map(port => ({
      plugin_id: plugin.plugin_id, plugin_title: plugin.title, port: port.port,
      source: port.artifact ? (port.artifact.version_uuid === artifact.version_uuid ? "this" as const : "another-version" as const)
        : port.source ? "plugin" as const : "none" as const,
      source_title: port.source ? title(port.source.source_plugin_id) : null,
    }))));
}

/**
 * Give one input port this version, or put back its former source: the port is cleared and the Host's default wiring
 * fills it again, as when the plugins were first set up. Other ports keep what they read. Putting back applies only while
 * the port still reads this version; otherwise nothing changes and the caller gets the ports as they are. The consumer is
 * re-evaluated whenever something changed.
 */
export function bindArtifactPluginInput(platforms: readonly PluginPlatform[], artifact: ArtifactVersionRecord,
  input: { plugin_id: string; port: string; restore: boolean }, actorId: string, projectId: string): ArtifactPluginInput[] {
  if (platforms.length === 0) throw new ActionError("artifacts.unavailable", "No running plugin to bind the input", { text_key: "workbench.artifacts.error.no-plugin" });
  if (!artifactPluginInputs(platforms, artifact).some(row => row.plugin_id === input.plugin_id && row.port === input.port)) {
    throw new ActionError("actions.input_invalid", "Plugin input does not accept this artifact type", { text_key: "workbench.artifacts.error.input-type" });
  }
  const platform = platforms.find(item => item.wiring.view().plugins.some(plugin => plugin.plugin_id === input.plugin_id));
  if (!platform) throw new ActionError("artifacts.unavailable", "No running plugin to bind the input", { text_key: "workbench.artifacts.error.no-plugin" });
  try {
    if (input.restore) {
      // Only an input that still reads this very version is put back: a page that is out of date must not undo a later choice.
      const reading = platform.wiring.view().plugins.find(plugin => plugin.plugin_id === input.plugin_id)?.ports.find(port => port.port === input.port)?.artifact;
      if (reading?.version_uuid === artifact.version_uuid) {
        platform.wiring.unbind(input.plugin_id, input.port);
        bindDeclaredDefaults(platform, projectId, actorId);
      }
    } else {
      platform.wiring.bindArtifact({ target_plugin_id: input.plugin_id, target_port: input.port, version_uuid: artifact.version_uuid, actor_id: actorId });
      platform.wiring.evaluate(input.plugin_id);
    }
  } catch (error) {
    if (isPluginWiringError(error)) throw new ActionError("actions.input_invalid", "Invalid artifact input binding", { text_key: "common.error.invalid" });
    throw error;
  }
  return artifactPluginInputs(platforms, artifact);
}

/**
 * BL-566: an action grant grants the call, not every producer's body. The registered document role reads a fixed version, so the Host
 * resolves that version in the caller's project and asks every plugin in the chain about its type/schema. Neither caller input nor a
 * dependency's declaration can lend a type to another plugin. The kernel repeats this synchronous check before returning the body.
 * Platform parts are not plugins (their identities are reserved): their own policies, e.g. producer `copy_out`, still apply.
 * Preview roles convert a payload already read by the artifact client; they do not fetch a body and keep that client's type check.
 */
export function artifactDocumentAuthority(stores: (projectId: string) => ProjectVersionStores | undefined) {
  return (caller: ActionCallContext, definition: ActionDefinition, provider: ActionProvider, input: unknown) => {
    if (!isArtifactDocumentAction(definition.action)) return;
    const consumers = [...new Set([...pluginsBehind(caller, setOffByPluginPage(caller)), ...(caller.artifact_read_callers ?? []).map(installation => installation.plugin_id)])].filter(isPluginUuid);
    if (!consumers.length) return;
    const value = input && typeof input === "object" ? (input as { reference?: Partial<ArtifactReference> }).reference : undefined;
    if (!value || !isUuid(value.version_uuid)) throw new ActionError("actions.input_invalid", "Artifact read requires an exact version", { text_key: "common.error.invalid" });
    const ref: ArtifactReference = { version_uuid: value.version_uuid };
    // The provider receives input and can edit it. The final check stays bound to the originally requested fixed version.
    const projectId = caller.project_id;
    return { assertCurrent() {
      const open = projectId ? stores(projectId) : undefined;
      const item = projectId && open?.processItems.query.getArtifactVersion(projectId, ref);
      const artifact = !item && projectId && open?.artifacts.query.getArtifactVersion(projectId, ref);
      const record = item || artifact;
      if (!record || record.project_id !== projectId || record.producer_plugin_id !== provider.plugin_id
        || record.lifecycle_state !== "active" || record.availability !== "available") {
        throw pluginArtifactErrors.plugin_denied("Artifact or provider unavailable in this project", { key: "workbench.artifacts.error.read-denied" });
      }
      for (const pluginId of consumers) {
        if (pluginId === record.producer_plugin_id) continue;
        const installations = [...new Set([...(caller.artifact_read_callers ?? []), ...(caller.host_plugin ? [caller.host_plugin] : [])])]
          .filter(installation => installation.plugin_id === pluginId);
        if (!installations.length) throw pluginArtifactErrors.plugin_denied("Missing artifact installation identity", { key: "common.error.forbidden" });
        for (const installation of installations) assertIssuedArtifactReader(installation, projectId!);
        if (installations.some(({ declaration: { manifest } }) => !(artifact ? manifest.artifacts.consumes : manifest.process_items?.consumes)
          ?.some(type => sameArtifactType(type, record)))) {
          throw pluginArtifactErrors.plugin_denied("Undeclared artifact type or version", { key: "common.error.forbidden" });
        }
      }
    } };
  };
}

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
  const readPartitionLedgers = <T>(read: (query: ReturnType<typeof createContextLedger>["query"]) => T[], onIncomplete?: () => void): T[] => {
    const out: T[] = [];
    const seen = new Set<string>();
    for (const source of artifactProducerSources(runtime.project_id, home)) {
      if (!(source.artifacts?.links?.length)) continue;
      if (seen.has(source.plugin_id)) continue;
      seen.add(source.plugin_id);
      let db: ReturnType<typeof openHomeSqliteFile> | undefined;
      try {
        const scope = partitionPluginScope(home, runtime.project_id, source.plugin_id, source.plugin_id);
        const file = assertOwnPartitionFile(home, runtime.project_id, scope.assertOwnPath(scope.libraryPath()));
        const stat = lstatSync(file);
        if (!stat.isFile() || stat.nlink !== 1 || !stat.size) throw new Error("Plugin library is not a readable file");
        for (const suffix of ["-wal", "-shm", "-journal"]) assertOwnPartitionFile(home, runtime.project_id, file + suffix);
        assertExistingHomeSpacePreflight(file, home);
        const library = db = openHomeSqliteFile(file, { readOnly: true });
        assertExistingHomeSpace(library, file, home);
        if (!sqliteTableExists(library, "context_edges")) continue;
        const adapter: ContextLedgerDatabase = {
          exec: sql => library.exec(sql),
          prepare: sql => library.prepare(sql) as ReturnType<ContextLedgerDatabase["prepare"]>,
          transaction: <V>(op: () => V) => Object.assign(() => op(), { immediate: () => op() }),
        };
        out.push(...read(createContextLedger(adapter, { authorize }).query));
      } catch (error) {
        // A plugin that has kept nothing here has no library yet. Any other failure may hide links, so it is never read as "none".
        if (errorCode(error) === "ENOENT") continue;
        hostLog.warn("artifacts", "plugin_links_unread", error);
        if (onIncomplete) { onIncomplete(); continue; }
        throw artifactsErrors.links_unread("Plugin links could not be read", { key: "workbench.browser-ui.reference-links-failed" });
      } finally { db?.close(); }
    }
    return out;
  };
  return {
    get: (access, key) => main.get(access, key) ?? readPartitionLedgers(ledger => { const found = ledger.get(access, key); return found ? [found] : []; })[0] ?? null,
    list: (access, query, onIncomplete) => {
      let edges: ReturnType<typeof main.list>;
      try { edges = main.list(access, query); }
      catch (error) {
        if (!onIncomplete || error instanceof ActionError) throw error;
        onIncomplete();
        edges = [];
      }
      return [...edges, ...readPartitionLedgers(ledger => ledger.list(access, query), onIncomplete)];
    },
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
      typeTitle: (_, record) => hostArtifactWords(record)?.title ?? projectArtifactDeclaration(runtime.store.db, record)?.title ?? null,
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
      async importDocument(input, caller) {
        const saved = await runWithMolisWorkHome(home, () => importLocalArtifactDocument({ ...input }, {
          projectId: runtime.project_id, actorId: caller.actor_id, ownerActorId: LOCAL_PERSON_ACTOR_ID, routePrefix: `/projects/${encodeURIComponent(runtime.project_id)}`,
          artifacts: runtime.artifacts, signal: caller.signal,
          // A file the Host was given for this import: only on the person's own call, and only one offered to the 成果库 itself.
          ...input.source === "file" && caller.audience === "user" && caller.original_file?.install_id === ARTIFACTS_PLUGIN_ID ? { offeredPath: caller.original_file.path } : {},
          beforeDispatch: () => caller.beforeEffect(),
          beforeSave: () => caller.beforeEffect(),
        }));
        if (!saved.reused) keptVersionsChanged(pluginPagesFor(home), runtime.project_id);
        return saved;
      },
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
