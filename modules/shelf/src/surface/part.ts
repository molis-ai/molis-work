import { ActionError, type ActionAvailability, type BoundActionClient, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACT_FILE_IMPORT_ACTION, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import { PLUGIN_PROJECTS_EXIST_LIMITS, type PluginDefinition, type PluginMaterialsClient, type PluginProjectsClient, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ShelfDeviceSettings, ShelfItemRecord, ShelfMaterialPorts, ShelfModelSelection, ShelfSnapshot } from "../contract.js";
import { openShelfService, type ShelfService } from "../index.js";
import { createShelfActionHandlers, createShelfProjectActionHandlers, SHELF_PROJECT_ACTIONS, type ShelfActionPorts } from "./actions.js";
import { bindShelfPreferences } from "./device-preferences.js";
import { shelfAiPorts } from "./ai.js";
import { shelfManifest } from "./manifest.js";
import { shelfUiContribution } from "./ui.js";
import { shelfSettingsUiContribution } from "./settings-ui.js";
import { shelfRuntimeActionHandlers, shelfRuntimeActions } from "./runtime-actions.js";
import { bindPluginActionRoute } from "@molis-ai/molis-work-plugin-sdk";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { PluginRouteBinding } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ShelfRouteJobRegistry } from "./browser-jobs.js";
import { createShelfRouteHandlers } from "./route-handlers.js";
import { SHELF_HOME_ROUTES } from "./routes.js";
import { promptBodies } from "../native-markdown.js";

/** Direct capture uses S-44 for loopback HTTP. The Host verifies any pasted URL passed to readSource. */
function websiteReader(materials: PluginMaterialsClient, localPages = false): NonNullable<ShelfMaterialPorts["readWebsite"]> {
  return async (url, options = {}) => {
    await options.beforeDispatch?.();
    try {
      if (localPages && URL.canParse(url) && isLoopbackHttpUrl(new URL(url))) return await materials.readLocalPage!(url, { signal: options.signal });
      const source = await materials.readSource!(url, { signal: options.signal });
      return { text: source.text, status: source.status, ...(source.title ? { title: source.title } : {}), extractor: source.extractor, pages: source.pages ?? [], coverage: source.coverage };
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (localPages && (code === "material.source.private_address" || code === "material.source.invalid_url" || code === "material.local_page.own_endpoint")) return undefined;
      throw error;
    }
  };
}

/** The original the person handed in is registered, read and forgotten by the platform, under the Shelf item's id. */
function shelfMaterialPorts(materials: PluginMaterialsClient): ShelfMaterialPorts {
  const { claimOriginal, readOriginal, releaseOriginal } = materials;
  return { readWebsite: websiteReader(materials), extract: (source, options) => materials.extract!(source, options),
    imageTextAvailable: () => materials.imageTextAvailable?.() ?? false,
    ...(claimOriginal ? { claimOriginal: (itemId: string) => claimOriginal(itemId) } : {}),
    ...(readOriginal ? { readOriginal: (itemId: string, request?: { signal?: AbortSignal }) => readOriginal(itemId, { signal: request?.signal }) } : {}),
    ...(releaseOriginal ? { releaseOriginal: (itemId: string) => releaseOriginal(itemId) } : {}) };
}

/**
 * A copy that came from a project (`artifact_source`) stays when that project is deleted (BL-680, 用户 2026-10-26 弹窗决定): the snapshot only
 * says, per copy, whether the project it came from is still there, and the page says so in place of its link to the original. The
 * question goes through `services.projects` and carries nothing but the project ids the copies already name. A copy is left unmarked when
 * the plugin could not ask (the permission is not held, the Host could not look): the answer is unknown, not "deleted".
 */
export async function withOriginState(snapshot: ShelfSnapshot, projects: Pick<PluginProjectsClient, "exist"> | undefined): Promise<ShelfSnapshot> {
  const copies = [...snapshot.materials, ...snapshot.results];
  const ids = [...new Set(copies.flatMap(item => item.artifact_source ? [item.artifact_source.project_id] : []))];
  if (!projects || ids.length === 0) return snapshot;
  const exist: Record<string, boolean> = Object.create(null);
  for (let offset = 0; offset < ids.length; offset += PLUGIN_PROJECTS_EXIST_LIMITS.ids) {
    const batch = ids.slice(offset, offset + PLUGIN_PROJECTS_EXIST_LIMITS.ids);
    const answer = await projects.exist(batch).catch(() => null);
    if (!answer) continue;
    for (const id of batch) if (Object.hasOwn(answer, id) && typeof answer[id] === "boolean") exist[id] = answer[id];
  }
  if (Object.keys(exist).length === 0) return snapshot;
  const mark = (item: ShelfItemRecord): ShelfItemRecord => item.artifact_source && typeof exist[item.artifact_source.project_id] === "boolean"
    ? { ...item, origin_project_deleted: !exist[item.artifact_source.project_id] } : item;
  return { ...snapshot, materials: snapshot.materials.map(mark), results: snapshot.results.map(mark) };
}

/**
 * The store's methods as the actions call them; each call opens the store fresh.
 * Availability is asked outside any action (a workflow listing its steps asks it inside its own), where Shelf's files cannot be
 * read: it answers from the model choice the last action read or saved (only this instance's actions save that choice), and before
 * any has, from whether any model is configured.
 */
export function shelfStorePorts(store: (localPages?: boolean) => ShelfService, availability: (selection: ShelfModelSelection | null) => ActionAvailability,
  projects?: Pick<PluginProjectsClient, "exist">, ocrLanguages?: PluginMaterialsClient["ocrLanguages"]) {
  let selection: ShelfModelSelection | null = null;
  const remember = (settings: ShelfDeviceSettings) => { selection = settings.model_selection ?? null; return settings; };
  return {
    remember, aiAvailability: () => availability(selection),
    snapshot: async () => {
      const snapshot = store().snapshot();
      remember(snapshot.settings);
      if (!snapshot.image_text || !ocrLanguages || !snapshot.materials.some(item => item.kind === "image")) return withOriginState(snapshot, projects);
      const tags = await ocrLanguages();
      const recipes = snapshot.recipes.map(recipe => recipe.recipe === "extract_text"
        ? { ...recipe, choices: [...recipe.choices, ...tags.map(id => ({ id, title: { literal: id } }))] } : recipe);
      return withOriginState({ ...snapshot, recipes }, projects);
    },
    settings: () => remember(store().settings()),
    admit: (input, control) => store().admitFile(input, control),
    admitText: (text, title, capture, control, options) => store().admitText(text, title, capture, control, options),
    captureUrl: (url, control) => store(control?.localPages).captureUrl(url, control),
    claimOriginal: itemId => store().claimOriginal(itemId),
    admitFolder: (input, control) => store().admitFolder(input, control),
    readChild: (itemId, relative) => store().readChild(itemId, relative),
    seedSample: () => store().seedSample(),
    hide: itemId => store().hide(itemId),
    deleteCopy: itemId => store().deleteCopy(itemId),
    runJob: (job, control) => store().runJob(job, control),
    cancelJob: (jobId, control) => store().cancelJob(jobId, control),
    useAsMaterial: itemId => store().useAsMaterial(itemId),
    addClipboard: (text, extra) => store().addClipboard(text, extra),
    clipboardToMaterial: (clipId, control) => store(control?.localPages).clipboardToMaterial(clipId, control),
    deleteClipboard: clipId => store().deleteClipboard(clipId),
    writeCopy: (itemId, text, expectedContentHash) => store().writeCopy(itemId, text, expectedContentHash),
    findItem: itemId => store().findItem(itemId),
    readFile: itemId => store().readFile(itemId),
  } satisfies ShelfActionPorts & { remember: typeof remember };
}

/**
 * Shelf's module interface over the platform's services: the Host starts it once, as a platform part with a fixed identity (`ShelfPart` in
 * apps/local-host), never as an installed plugin.
 */
export function createShelfPart(): PluginDefinition {
  return { manifest: shelfManifest, prompt_bodies: promptBodies, async start(context) {
    // No start-time check of every declared permission: each platform service asks the permission service when it is used (batch 113 P3).
    const { store, model, actions, projects, extract } = shelfServices(context);
    // The sample goes on a shelf that has never held anything, once: the instance writes it itself, under its own current grants.
    await store().initialize();
    const ports = shelfStorePorts(store, selection => model.availability(selection ?? undefined), projects, context.services?.materials?.ocrLanguages);
    const routeJobs = new ShelfRouteJobRegistry(() => { context.services?.ui?.invalidate(); });
    const handlers = [...createShelfActionHandlers({ ...ports, extract }), ...bindShelfPreferences(context, store, ports.remember)];
    return { dispose: () => { routeJobs.close(); }, views: [shelfUiContribution, shelfSettingsUiContribution], actions: [...handlers,
      ...shelfRuntimeActionHandlers(context, () => ({ admit: input => store().admit(input), snapshot: () => ports.snapshot() })),
      ...SHELF_PROJECT_ACTIONS.map(definition => ({ ...definition, handle: (caller: ActionExecutionContext, input: unknown) => {
        if (!caller.project_id) throw new ActionError("actions.project_required", "Saving a Shelf item needs a project", { text_key: "workbench.shelf.error.project-required" });
        return createShelfProjectActionHandlers(caller.project_id, { readFile: id => store().readFile(id), async publish(payload, control) {
          // Only the file name is fitted to the import's 255-unit filename field (C-03 for the separators); the title travels whole.
          const name = cutHead(payload.title.replace(/[\\/\u0000-\u001f]/gu, " ").trim(), 240) || "Shelf";
          const result = await actions.dependencies!.invoke<ArtifactReference & { version: number }>(ARTIFACT_FILE_IMPORT_ACTION,
            { source: "file", filename: `${name}.md`, title: payload.title, content: payload.text, source_id: `shelf:${payload.source.item_id}` },
            { signal: control.signal, beforeEffect: () => control.beforeEffect(), assert_authority_current: control.assert_authority_current });
          return result;
        } }).find(binding => binding.capability_id === definition.capability_id)!.handle(caller, input);
      } })),
    ], routes: [...resultRoutes(context), ...SHELF_HOME_ROUTES.map(({ route_id }): PluginRouteBinding => ({ route_id, async handle(request) {
      const bound: BoundActionClient = { discover: async () => [], discoverOne: async () => undefined, invoke: (definition, input) => actions.invoke(definition, input, request.execution) };
      const handlers = createShelfRouteHandlers({
        actions: bound,
        jobs: routeJobs,
        execution: request.execution,
        invokeBackground: (definition, input, control) => actions.invoke(definition, input, control),
        ...(request.execution?.project_id ? {
          project: { title: request.execution.project_title ?? request.execution.project_id, actions: bound },
        } : {}),
      });
      return handlers[route_id]!({ params: request.params, request: { method: request.method as "GET" | "POST", pathname: request.pathname,
        query: new URLSearchParams(request.query), body: request.body && typeof request.body === "object" && !Array.isArray(request.body) ? request.body as Record<string, unknown> : {} } });
    } }))] };
  } };
}

/** A project page's results (those their producers mark `copy_out`): each route translates parameters for the registered action MCP and Agents call too. */
function resultRoutes(context: PluginStartContext) {
  const body = (value: unknown) => (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return [
    bindPluginActionRoute(context, shelfRuntimeActions.results, () => ({}), "shelf.project-results"),
    bindPluginActionRoute(context, shelfRuntimeActions.preview, request => ({ reference: { version_uuid: request.query?.version_uuid ?? "" } }), "shelf.project-result-preview"),
    bindPluginActionRoute(context, shelfRuntimeActions.receive, request => ({ reference: body(request.body).reference as never,
      expected_fingerprint: String(body(request.body).expected_fingerprint ?? "") }), "shelf.project-result-receive"),
  ];
}

/** The store opens on each call, inside the action that asks: the files service, and the folder behind it, answer only there. */
function shelfServices(context: PluginStartContext) {
  const services = context.services, files = services?.ownerFiles, model = services?.model, materials = services?.materials, actions = services?.actions;
  if (!files || !model || !materials?.extract || !materials.readSource || !materials.readLocalPage || !actions?.dependencies) throw new ActionError("actions.unredeemed", "Shelf needs file, model, material and action services", { text_key: "common.error.unavailable" });
  const readers = shelfMaterialPorts(materials), ai = shelfAiPorts(model, readers);
  const localPageReaders = { ...readers, readWebsite: websiteReader(materials, true) };
  const scope=context.sync;
  if(scope&&!scope.documents?.copies)throw new ActionError("actions.unredeemed", "Shelf sync document service is missing", { text_key: "common.error.unavailable" });
  const sync=scope?{spaceId:scope.spaceId,storage:scope.documents!.copies!,authorize:()=>scope.assertActive()}:undefined;
  return { actions, model, projects: services?.projects, extract: readers.extract,
    store: (localPages = false) => openShelfService(files.rootPath(), files, localPages ? localPageReaders : readers, ai, sync) };
}
