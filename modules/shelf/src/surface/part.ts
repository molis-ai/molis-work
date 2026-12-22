import path from "node:path";
import { ARTIFACT_FILE_IMPORT_ACTION, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError, actionErrorFromAvailability, type ActionAvailability, type ActionExecutionContext, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import { promptCallData } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import {
  PLUGIN_PROJECTS_EXIST_LIMITS, type PluginDefinition, type PluginMaterialsClient, type PluginModelClient,
  type PluginModelFailure, type PluginModelImage, type PluginModelResult, type PluginProjectsClient,
  type PluginRouteBinding, type PluginStartContext,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { BoundedInferenceReceipt } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CONVERSATION_ATTACHMENT_IMAGE_TYPES, materialFormatOf, type MaterialExtraction } from "@molis-ai/molis-work-contracts/services/materials";
import { bindPluginActionRoute } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { noAi } from "../catalog-shape.js";
import type { ShelfAiPorts, ShelfAiStatus, ShelfDeviceSettings, ShelfExecutionControl, ShelfItemRecord, ShelfMaterialPorts, ShelfModelSelection, ShelfSnapshot } from "../contract.js";
import { isShelfFailure, openShelfService, SHELF_BUTTONS, shelfErrors, type ShelfFailure, type ShelfService } from "../index.js";
import { promptBodies } from "../native-markdown.js";
import { createShelfActionHandlers, createShelfProjectActionHandlers, SHELF_PROJECT_ACTIONS, type ShelfActionPorts } from "./actions.js";
import { bindShelfPreferences } from "./device-preferences.js";
import { SHELF_PREAMBLE } from "./prompts.js";
import { createShelfRouteHandlers, ShelfRouteJobRegistry } from "./route-handlers.js";
import { SHELF_HOME_ROUTES } from "./routes.js";
import { shelfRuntimeActionHandlers, shelfRuntimeActions } from "./runtime-actions.js";
import { shelfSettingsUiContribution } from "./settings-ui.js";
import { shelfManifest } from "./surface.js";
import { shelfUiContribution } from "./ui.js";

const originalImageTypes: readonly string[] = CONVERSATION_ATTACHMENT_IMAGE_TYPES;
const MAX_IMAGES = 50;

type SourceText = { source: string; text: string } | { source: string; empty_directory: true };
type SourceCoverage = { source: string } & MaterialExtraction["coverage"];

/** Extraction keeps coverage on the item so the file contains just the checked object or the complete paid reply. */
function finalizeShelfRecipeResult(result: Pick<PluginModelResult, "value" | "json_invalid" | "text">, coverage: readonly string[]): string {
  if (result.json_invalid) return result.text;
  if (result.value !== undefined) return JSON.stringify(result.value, null, 2);
  const heading = tryUiText("shelf.ai.material-coverage-heading") ?? "Material coverage:\n";
  return coverage.length ? `${result.text}\n\n---\n${heading}${coverage.map(note => `- ${note}`).join("\n")}\n` : result.text;
}

async function prepareSources(
  input: Parameters<ShelfAiPorts["generate"]>[0],
  materials: ShelfMaterialPorts,
  control: ShelfExecutionControl,
  check: () => Promise<void>,
): Promise<{ text: SourceText[]; images: PluginModelImage[]; coverage: SourceCoverage[] }> {
  const { files, root } = input, text: SourceText[] = [], images: PluginModelImage[] = [], coverage: SourceCoverage[] = [];
  let totalBytes = 0, characters = 0;
  const staged = <Content>(content: Content | null): Content => {
    if (!content) throw shelfErrors.path_invalid("Staged material could not be read", { key: "common.error.invalid" });
    return content;
  };
  const visit = async (relative: string, display: string, kind?: string, mime?: string): Promise<void> => {
    await check();
    const stat = files.stat(`${root}/${relative}`);
    if (!stat) throw shelfErrors.path_invalid("Staged material is missing", { key: "common.error.invalid" });
    if (stat.kind === "directory") {
      const entries = files.list(`${root}/${relative}`).map(entry => entry.name).sort();
      if (!entries.length) text.push({ source: display, empty_directory: true });
      for (const entry of entries) await visit(`${relative}/${entry}`, `${display}/${entry}`);
      return;
    }
    totalBytes += stat.byte_length;
    if (stat.byte_length > 32 * 1024 * 1024 || totalBytes > 128 * 1024 * 1024) throw shelfErrors.too_large("Staged materials exceed the file or batch size limit", { key: "workbench.shelf.error.file-too-large", args: { limit: 32 } });
    const format = materialFormatOf(relative);
    if (kind === "image" || format?.extractor === "image" || mime?.startsWith("image/")) {
      if (!originalImageTypes.includes(format?.mime ?? "") && !originalImageTypes.includes(mime ?? "")) throw shelfErrors.image_unsupported("Unsupported input image format", { key: "common.error.invalid" });
      if (images.length >= MAX_IMAGES) throw shelfErrors.too_large(`Model request exceeds the ${MAX_IMAGES} image limit`, { key: "common.error.invalid" });
      images.push({ bytes: staged(files.read(`${root}/${relative}`)), label: display });
      return;
    }
    const blob = staged(files.open(`${root}/${relative}`));
    if (!materials.extract) throw shelfErrors.extraction_unavailable("Material extractor unavailable", { key: "workbench.shelf.error.extract-unavailable" });
    let content: string;
    if (kind === "pdf" || format?.extractor === "pdf" || format?.extractor === "html" || format?.office) {
      const extracted = await materials.extract({ file_name: kind === "pdf" ? "source.pdf" : path.posix.basename(relative), blob },
        { signal: control.signal, pdfMode: "text", textFormat: "markdown", limits: { maxBytes: 32 * 1024 * 1024 } });
      if (extracted.coverage.status !== "sufficient" || extracted.coverage.truncated) coverage.push({ ...extracted.coverage, source: display });
      content = extracted.text;
      if (!content.trim()) throw shelfErrors.no_text("No text extracted from staged material", { key: "workbench.shelf.error.material-unreadable" });
    } else {
      const extracted = await materials.extract({ file_name: "source.txt", blob }, { signal: control.signal, textFormat: "text", limits: { maxBytes: 32 * 1024 * 1024, maxCharacters: 175_000 } });
      if (extracted.coverage.truncated) throw shelfErrors.too_large("Shelf input exceeds the model request limit", { key: "workbench.shelf.error.text-too-long", args: { limit: 175_000 } });
      content = extracted.text;
    }
    characters += content.length + display.length;
    if (characters > 175_000) throw shelfErrors.too_large("Shelf input exceeds the model request limit", { key: "workbench.shelf.error.text-too-long", args: { limit: 175_000 } });
    text.push({ source: display, text: content });
  };
  for (const source of input.sources) await visit(source.relative_path, source.name, source.kind, source.mime);
  return { text, images, coverage };
}

/** Recipes run on the Host's model service; the frozen copies are read through Shelf's own files, never a real path. */
export function shelfAiPorts(model: PluginModelClient, materials: ShelfMaterialPorts): ShelfAiPorts {
  const status = (selection?: ShelfModelSelection | null): ShelfAiStatus => {
    const choices = model.choices().map(({ provider_id, model_id, label, vision }) => ({ provider_id, model_id, label, vision }));
    const selected = selection ? choices.find(choice => choice.provider_id === selection.provider_id && choice.model_id === selection.model_id) : choices[0];
    const state = model.availability(selection ?? undefined);
    const availability = !state.available ? state : selected ? { available: true, reason: null } as const : noAi;
    return { ...availability, choices, selected: selected ? { provider_id: selected.provider_id, model_id: selected.model_id } : null };
  };
  return {
    status,
    async generate(input, control) {
      const check = async () => { control.signal?.throwIfAborted(); await control.beforeEffect?.(); control.signal?.throwIfAborted(); };
      await check();
      const availability = status(input.selection);
      if (!availability.available) throw actionErrorFromAvailability(availability);
      const { text, images, coverage } = await prepareSources(input, materials, control, check);
      await check();
      const separator = tryUiText("shelf.ai.issue-separator") ?? "; ";
      const notes = coverage.map(item => tryUiText("shelf.ai.coverage-note", {
        source: item.source, status: item.status, processed: item.processed_pages, total: item.total_pages, issues: item.issues.join(separator),
      }) ?? `${item.source}: ${item.status}, ${item.processed_pages}/${item.total_pages} pages; ${item.issues.join(separator)}`);
      const optionId = input.option_id ?? "";
      const prompt_id = input.recipe === "shortcut" ? "shelf.shortcut"
        : SHELF_BUTTONS.find(button => button.recipe === input.recipe)!.instructions.find(row => !row.options || row.options.includes(optionId))!.prompt_id;
      const call = { prompt_id, data: "", materials: { recipe: input.recipe, option: optionId, ...(input.shortcut_prompt ? { user_instruction: input.shortcut_prompt } : {}), materials: text, images: images.map(image => image.label), coverage } };
      if (promptCallData(call).text.length > 180_000) throw shelfErrors.too_large("Shelf input exceeds the model request limit", { key: "workbench.shelf.error.text-too-long", args: { limit: 180_000 } });
      const output = input.recipe === "extract_structure" && optionId === "json" ? { schema: { type: "object" }, name: "shelf_extract_structure" } : "text";
      let execution: BoundedInferenceReceipt | undefined;
      try {
        const result = await model.complete(call, { ...(input.recipe === "shortcut" ? {} : { system: SHELF_PREAMBLE }), selection: input.selection, signal: control.signal, images, output });
        execution = result.execution;
        await check();
        if (result.truncated || result.stop_reason === "max_tokens") {
          notes.push(tryUiText("shelf.ai.output-truncated") ?? "Model output reached the length limit. The end may be incomplete; split the input or continue generating if needed.");
        }
        return { text: finalizeShelfRecipeResult(result, notes), ...(execution ? { execution } : {}), coverage: notes };
      } catch (error) {
        if (error instanceof ActionError && error.code === "actions.configuration_changed") throw error;
        const source = error as PluginModelFailure;
        await check();
        const failure: ShelfFailure = isShelfFailure(error) || error instanceof ActionError ? error : shelfErrors.job_failed("Shelf generation failed", { key: "shelf.panes.the-job-failed" });
        const receipt = source?.execution ?? execution;
        if (receipt && !failure.execution) failure.execution = receipt;
        throw failure;
      }
    },
  };
}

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

function shelfMaterialPorts(materials: PluginMaterialsClient): ShelfMaterialPorts {
  const { claimOriginal, readOriginal, releaseOriginal } = materials;
  return {
    readWebsite: websiteReader(materials),
    extract: (source, options) => materials.extract!(source, options),
    imageTextAvailable: () => materials.imageTextAvailable?.() ?? false,
    ...(claimOriginal ? { claimOriginal: (itemId: string) => claimOriginal(itemId) } : {}),
    ...(readOriginal ? { readOriginal: (itemId: string, request?: { signal?: AbortSignal }) => readOriginal(itemId, { signal: request?.signal }) } : {}),
    ...(releaseOriginal ? { releaseOriginal: (itemId: string) => releaseOriginal(itemId) } : {}),
  };
}

async function withOriginState(snapshot: ShelfSnapshot, projects: Pick<PluginProjectsClient, "exist"> | undefined): Promise<ShelfSnapshot> {
  const ids = [...new Set([...snapshot.materials, ...snapshot.results].flatMap(item => item.artifact_source ? [item.artifact_source.project_id] : []))];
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

export function shelfStorePorts(
  store: (localPages?: boolean) => ShelfService,
  availability: (selection: ShelfModelSelection | null) => ActionAvailability,
  projects?: Pick<PluginProjectsClient, "exist">,
  ocrLanguages?: PluginMaterialsClient["ocrLanguages"],
) {
  let selection: ShelfModelSelection | null = null;
  const remember = (settings: ShelfDeviceSettings) => { selection = settings.model_selection ?? null; return settings; };
  return {
    remember,
    aiAvailability: () => availability(selection),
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

/** Shelf's module interface over the platform's services: the Host starts it once as a fixed platform part. */
export function createShelfPart(): PluginDefinition {
  return {
    manifest: shelfManifest,
    prompt_bodies: promptBodies,
    async start(context) {
      const { store, model, actions, projects, extract } = shelfServices(context);
      await store().initialize();
      const ports = shelfStorePorts(store, selection => model.availability(selection ?? undefined), projects, context.services?.materials?.ocrLanguages);
      const routeJobs = new ShelfRouteJobRegistry(() => { context.services?.ui?.invalidate(); });
      const handlers = [...createShelfActionHandlers({ ...ports, extract }), ...bindShelfPreferences(context, store, ports.remember)];
      return {
        dispose: () => { routeJobs.close(); },
        views: [shelfUiContribution, shelfSettingsUiContribution],
        actions: [
          ...handlers,
          ...shelfRuntimeActionHandlers(context, () => ({ admit: input => store().admit(input), snapshot: () => ports.snapshot() })),
          ...SHELF_PROJECT_ACTIONS.map(definition => ({
            ...definition,
            handle: (caller: ActionExecutionContext, input: unknown) => {
              if (!caller.project_id) throw new ActionError("actions.project_required", "Saving a Shelf item needs a project", { text_key: "workbench.shelf.error.project-required" });
              return createShelfProjectActionHandlers(caller.project_id, {
                readFile: id => store().readFile(id),
                async publish(payload, control) {
                  const name = cutHead(payload.title.replace(/[\\/\u0000-\u001f]/gu, " ").trim(), 240) || "Shelf";
                  return actions.dependencies!.invoke<ArtifactReference & { version: number }>(
                    ARTIFACT_FILE_IMPORT_ACTION,
                    { source: "file", filename: `${name}.md`, title: payload.title, content: payload.text, source_id: `shelf:${payload.source.item_id}` },
                    { signal: control.signal, beforeEffect: () => control.beforeEffect(), assert_authority_current: control.assert_authority_current },
                  );
                },
              }).find(binding => binding.capability_id === definition.capability_id)!.handle(caller, input);
            },
          })),
        ],
        routes: [
          ...resultRoutes(context),
          ...SHELF_HOME_ROUTES.map(({ route_id }): PluginRouteBinding => ({
            route_id,
            async handle(request) {
              const bound: BoundActionClient = { discover: async () => [], discoverOne: async () => undefined, invoke: (definition, input) => actions.invoke(definition, input, request.execution) };
              const routeHandlers = createShelfRouteHandlers({
                actions: bound,
                jobs: routeJobs,
                execution: request.execution,
                invokeBackground: (definition, input, control) => actions.invoke(definition, input, control),
                ...(request.execution?.project_id ? { project: { title: request.execution.project_title ?? request.execution.project_id, actions: bound } } : {}),
              });
              return routeHandlers[route_id]!({
                params: request.params,
                request: {
                  method: request.method as "GET" | "POST",
                  pathname: request.pathname,
                  query: new URLSearchParams(request.query),
                  body: request.body && typeof request.body === "object" && !Array.isArray(request.body) ? request.body as Record<string, unknown> : {},
                },
              });
            },
          })),
        ],
      };
    },
  };
}

function resultRoutes(context: PluginStartContext) {
  const body = (value: unknown) => (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return [
    bindPluginActionRoute(context, shelfRuntimeActions.results, () => ({}), "shelf.project-results"),
    bindPluginActionRoute(context, shelfRuntimeActions.preview, request => ({ reference: { version_uuid: request.query?.version_uuid ?? "" } }), "shelf.project-result-preview"),
    bindPluginActionRoute(context, shelfRuntimeActions.receive, request => ({ reference: body(request.body).reference as never, expected_fingerprint: String(body(request.body).expected_fingerprint ?? "") }), "shelf.project-result-receive"),
  ];
}

function shelfServices(context: PluginStartContext) {
  const services = context.services, files = services?.ownerFiles, model = services?.model, materials = services?.materials, actions = services?.actions;
  if (!files || !model || !materials?.extract || !materials.readSource || !materials.readLocalPage || !actions?.dependencies) {
    throw new ActionError("actions.unredeemed", "Shelf needs file, model, material and action services", { text_key: "common.error.unavailable" });
  }
  const readers = shelfMaterialPorts(materials), ai = shelfAiPorts(model, readers);
  const localPageReaders = { ...readers, readWebsite: websiteReader(materials, true) };
  const scope = context.sync;
  if (scope && !scope.documents?.copies) throw new ActionError("actions.unredeemed", "Shelf sync document service is missing", { text_key: "common.error.unavailable" });
  const sync = scope ? { spaceId: scope.spaceId, storage: scope.documents!.copies!, authorize: () => scope.assertActive() } : undefined;
  return {
    actions,
    model,
    projects: services?.projects,
    extract: readers.extract,
    store: (localPages = false) => openShelfService(files.rootPath(), files, localPages ? localPageReaders : readers, ai, sync),
  };
}
