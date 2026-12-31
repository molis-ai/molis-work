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
import { RUN_MATERIAL_BYTES, type BoundedInferenceReceipt } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MATERIAL_FILE_MAX_BYTES, materialFormatOf, type MaterialExtraction } from "@molis-ai/molis-work-contracts/services/materials";
import { bindPluginActionRoute, blobFromBytes, compareCodeUnits, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { listArg, say, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { ShelfButton } from "../buttons.js";
import { openShelfCopy, readShelfCopy } from "../errors.js";
import { sha256, shelfFolderDigest, within } from "../copy-tree.js";
import { noAi, releaseActiveJobs } from "../catalog-shape.js";
import { SHELF_PLUGIN_ID } from "../contract.js";
import type { ShelfAiPorts, ShelfAiStatus, ShelfDeviceSettings, ShelfExecutionControl, ShelfItemRecord, ShelfMaterialPorts, ShelfModelSelection, ShelfSnapshot, ShelfUseReason } from "../contract.js";
import { isShelfFailure, openShelfService, SHELF_BUTTONS, shelfErrors, shelfFileTooLarge, type ShelfFailure, type ShelfService } from "../index.js";
import { assertEnoughUsed, noText, partialReason, unusableReason, type StoredMaterialUse } from "../material-use.js";
import { promptBodies } from "../native-markdown.js";
import { pictureForModel } from "../readable.js";
import { tellRunProgress } from "../run-progress.js";
import { createShelfActionHandlers, createShelfProjectActionHandlers, SHELF_PROJECT_ACTIONS, type ShelfActionPorts } from "./actions.js";
import { bindShelfPreferences } from "./device-preferences.js";
import { SHELF_PREAMBLE } from "./prompts.js";
import { createShelfRouteHandlers, ShelfRouteJobRegistry } from "./route-handlers.js";
import { SHELF_HOME_ROUTES } from "./routes.js";
import { shelfRuntimeActionHandlers, shelfRuntimeActions } from "./runtime-actions.js";
import { shelfSettingsUiContribution } from "./settings-ui.js";
import { shelfManifest } from "./surface.js";
import { shelfUiContribution } from "./ui.js";

/** R8 (A7, external model multimodal input budget): at most 50 images per Shelf model call (docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md §4). */
const MAX_IMAGES = 50;
/** R8 (A7, external model context budget): at most 175,000 cumulative material characters per Shelf model call (docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md §4). */
const SHELF_MATERIAL_MAX_CHARS = 175_000;
/** R8 (A7, external model context budget): at most 180,000 assembled request characters per Shelf model call (docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md §4). */
const SHELF_REQUEST_MAX_CHARS = 180_000;
/** Past this many, a folder's files left out for one reason are told as a count: each has its own line on the item (`material_use`). */
const NAMED_LEFT_OUT = 5;

type SourceText = { source: string; text: string };
/** What the model is told of a source it gets only part of, or none of. */
type SourceCoverage = { source: string } & (MaterialExtraction["coverage"] | { not_used: string; files?: number });
type Source = Parameters<ShelfAiPorts["generate"]>[0]["sources"][number];

/** One named place for the facts: asked for an object with nothing named in it, a model writes its whole JSON into one text field of its own. */
const FACTS = {
  type: "object", required: ["facts"],
  properties: { facts: { type: "object", description: "The extracted facts as nested JSON, one field per fact, each named for what it says. An object, never JSON written into a text." } },
};

/** An extracted object is filed alone: what was left out of it is on the item (`material_use`), not in the file. */
function finalizeShelfRecipeResult(result: Pick<PluginModelResult, "value" | "json_invalid" | "text">, coverage: readonly string[]): string {
  if (result.json_invalid) return result.text;
  if (result.value !== undefined) return JSON.stringify(isRecord(result.value) && isRecord(result.value.facts) && Object.keys(result.value).length === 1 ? result.value.facts : result.value, null, 2);
  const heading = tryUiText("shelf.ai.material-coverage-heading") ?? "Material coverage:\n";
  return coverage.length ? `${result.text}\n\n---\n${heading}${coverage.map(note => `- ${note}`).join("\n")}\n` : result.text;
}

interface PreparedSources { text: SourceText[]; images: PluginModelImage[]; coverage: SourceCoverage[]; notes: string[]; use: StoredMaterialUse[] }

/**
 * Reads the picked materials for one request. A file that cannot be read, or that this model cannot see, is left out and noted (`use`); what
 * concerns the run (its size as a whole, a missing copy, a cancel, a withdrawal) still stops it.
 */
async function prepareSources(
  input: Parameters<ShelfAiPorts["generate"]>[0],
  materials: ShelfMaterialPorts,
  control: ShelfExecutionControl,
  check: () => Promise<void>,
  seesPictures: boolean,
): Promise<PreparedSources> {
  const { files } = input, ready: PreparedSources = { text: [], images: [], coverage: [], notes: [], use: [] };
  const { text, images, coverage, notes, use } = ready;
  let totalBytes = 0, characters = 0;
  /** One file into the request; its answer is what to say when only part of it went in. */
  const readFile = async (relative: string, byteLength: number, display: string, kind?: string, mime?: string, member?: Buffer): Promise<ShelfUseReason | undefined> => {
    if (byteLength > MATERIAL_FILE_MAX_BYTES) throw shelfErrors.too_large("File exceeds the size limit", { key: "shelf.use.too-large" });
    totalBytes += byteLength;
    if (totalBytes > RUN_MATERIAL_BYTES.batch) throw shelfFileTooLarge();
    const format = materialFormatOf(relative);
    if (kind === "image" || format?.extractor === "image" || mime?.startsWith("image/")) {
      if (!pictureForModel(relative, mime)) throw shelfErrors.image_unsupported("Unsupported input image format", { key: "shelf.use.unsupported" });
      if (!seesPictures) throw shelfErrors.image_unsupported("The selected model does not read pictures", { key: "shelf.use.no-vision" });
      if (images.length >= MAX_IMAGES) throw shelfErrors.too_large(`Model request exceeds the ${MAX_IMAGES} image limit`, { key: "common.error.invalid" });
      images.push({ bytes: member ?? readShelfCopy(files, relative), label: display });
      return undefined;
    }
    const blob = member ? blobFromBytes(member) : openShelfCopy(files, relative);
    if (!materials.extract) throw shelfErrors.extraction_unavailable("Material extractor unavailable", { key: "shelf.error.extract-unavailable" });
    let content: string, partial: ShelfUseReason | undefined;
    if (kind === "pdf" || format?.extractor === "pdf" || format?.extractor === "html" || format?.office) {
      const extracted = await materials.extract({ file_name: kind === "pdf" ? "source.pdf" : path.posix.basename(relative), blob },
        { signal: control.signal, textFormat: "markdown", limits: { maxBytes: MATERIAL_FILE_MAX_BYTES } });
      content = extracted.text;
      if (!content.trim()) throw noText("No text extracted from material");
      partial = partialReason(extracted);
      if (partial) {
        const { processed_pages: processed, total_pages: total, issues } = extracted.coverage;
        coverage.push({ ...extracted.coverage, source: display });
        const reason = tryUiText(partial.text_key, partial.text_args) ?? `Partially read (${processed}/${total} pages)`;
        const note = issues.length ? tryUiText("shelf.ai.coverage-issues", { source: display, reason, issues: listArg(issues) })
          : tryUiText("shelf.ai.coverage-note", { source: display, reason });
        notes.push(note ?? [display, reason, ...issues].join("; "));
      }
    } else {
      // R8 / A7 external model context budget (175,000 cumulative material chars per Shelf call).
      const extracted = await materials.extract({ file_name: "source.txt", blob }, { signal: control.signal, textFormat: "text", limits: { maxBytes: MATERIAL_FILE_MAX_BYTES, maxCharacters: SHELF_MATERIAL_MAX_CHARS } });
      if (extracted.coverage.truncated) throw shelfErrors.too_large("Shelf input exceeds the model request limit", { key: "shelf.error.text-too-long", args: { limit: SHELF_MATERIAL_MAX_CHARS } });
      content = extracted.text;
    }
    characters += content.length + display.length;
    // R8 / A7 external model context budget (175,000 cumulative material chars per Shelf call).
    if (characters > SHELF_MATERIAL_MAX_CHARS) throw shelfErrors.too_large("Shelf input exceeds the model request limit", { key: "shelf.error.text-too-long", args: { limit: SHELF_MATERIAL_MAX_CHARS } });
    text.push({ source: display, text: content });
    return partial;
  };
  const leftOut = (display: string, reason: ShelfUseReason) => {
    coverage.push({ source: display, not_used: reason.text_key.slice("shelf.use.".length) });
    notes.push(tryUiText("shelf.ai.left-out-note", { source: display, reason: tryUiText(reason.text_key, reason.text_args) ?? "" }) ?? `${display}: not used`);
  };
  const leftOutOfFolder = (folder: string, files: readonly { display: string; reason: ShelfUseReason }[]) => {
    const alike = new Map<string, typeof files[number][]>();
    for (const file of files) alike.set(file.reason.text_key, [...alike.get(file.reason.text_key) ?? [], file]);
    for (const [text_key, group] of alike) {
      if (group.length <= NAMED_LEFT_OUT) { for (const { display, reason } of group) leftOut(display, reason); continue; }
      const [{ reason }] = group as [typeof group[number]];
      coverage.push({ source: folder, not_used: text_key.slice("shelf.use.".length), files: group.length });
      notes.push(tryUiText("shelf.ai.left-out-many-note", { source: folder, count: group.length, reason: tryUiText(reason.text_key, reason.text_args) ?? "" }) ?? `${folder}: ${group.length} files not used`);
    }
  };
  /** Reads a file, or says why it is left out. */
  const take = async (...file: Parameters<typeof readFile>): Promise<{ used: boolean; reason?: ShelfUseReason }> => {
    try {
      const reason = await readFile(...file);
      return { used: true, ...(reason ? { reason } : {}) };
    } catch (error) {
      // A cancel or a withdrawal may surface as the reader's own failure: ask before taking it for the file's.
      await check();
      const reason = unusableReason(error);
      if (!reason) throw error;
      return { used: false, reason };
    }
  };
  const changed = () => shelfErrors.hash_changed("Shelf folder contents have changed", { key: "shelf.error.folder-changed" });
  const pick = async ({ item_id, relative_path, name, kind, mime, folder }: Source): Promise<void> => {
    await check();
    const stat = files.stat(relative_path);
    if (!stat) throw shelfErrors.missing_output("Shelf copy is missing", { key: "shelf.error.copy-missing" });
    if (kind !== "folder") {
      if (stat.kind !== "file") throw changed();
      const got = await take(relative_path, stat.byte_length, name, kind, mime);
      if (!got.used) leftOut(name, got.reason!);
      use.push({ item_id, source: name, ...got });
      return;
    }
    if (stat.kind !== "directory" || !folder?.children.length) throw changed();
    // The folder is a snapshot, never a live directory. Hash the same bounded bytes the reader gets, before any model call.
    const digests: { relative: string; digest: string }[] = [], skipped: { display: string; reason: ShelfUseReason }[] = [];
    const at = use.length;
    for (const child of [...folder.children].sort((a, b) => compareCodeUnits(a.relative, b.relative))) {
      await check();
      const relative = within(relative_path, child.relative), display = `${name}/${child.relative}`;
      const entry = files.stat(relative);
      if (!entry) throw shelfErrors.missing_output("Shelf folder member is missing", { key: "shelf.error.copy-missing" });
      if (entry.kind !== "file" || entry.byte_length !== child.size_bytes || entry.byte_length > MATERIAL_FILE_MAX_BYTES) throw changed();
      const bytes = readShelfCopy(files, relative);
      digests.push({ relative: child.relative, digest: sha256(bytes) });
      const got = await take(relative, bytes.byteLength, display, child.kind, undefined, bytes);
      if (!got.used) skipped.push({ display, reason: got.reason! });
      if (got.reason) use.push({ item_id, source: display, inside: true, ...got });
    }
    if (shelfFolderDigest(digests) !== folder.copy_hash) throw changed();
    leftOutOfFolder(name, skipped);
    const left = skipped.length, used = left < folder.children.length;
    const reason = !left ? undefined : used ? { text_key: "shelf.use.folder-some-left-out", text_args: { count: left } } : { text_key: "shelf.use.folder-nothing-usable" };
    use.splice(at, 0, { item_id, source: name, used, ...(reason ? { reason } : {}) });
  };
  for (const [index, source] of input.sources.entries()) {
    tellRunProgress({ phase: "reading", at: index + 1, total: input.sources.length });
    await pick(source);
  }
  return ready;
}

/** Recipes run on the Host's model service; the copies are read through Shelf's own files, never a real path. */
export function shelfAiPorts(model: PluginModelClient, materials: ShelfMaterialPorts): ShelfAiPorts {
  const status = (selection?: ShelfModelSelection | null): ShelfAiStatus => {
    const choices = model.choices().map(({ provider_id, model_id, label, vision }) => ({ provider_id, model_id, label, vision }));
    const state = model.availability(selection ?? undefined);
    // One the person picked is asked for by itself, listed or not; with none picked, the first listed is it only when a call that names none has a model.
    const selected = state.available ? selection ?? choices[0] : undefined;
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
      const listed = availability.choices.find(choice => choice.provider_id === input.selection.provider_id && choice.model_id === input.selection.model_id);
      const seesPictures = (listed ?? model.availability(input.selection)).vision !== false;
      const { text, images, coverage, notes, use } = await prepareSources(input, materials, control, check, seesPictures);
      await check();
      input.used?.(use);
      assertEnoughUsed(use, input.minimum_count);
      const optionId = input.option_id ?? "";
      const { shortcut } = input, recipe = shortcut ? shortcut.replaces : input.recipe;
      // A redacted copy is made to be given away, and a material's name may hold the very thing that is to be hidden: the model is told no name, and none is written into the file. The item says what was left out.
      const unnamed = recipe === "redact", filed = unnamed ? [] : notes;
      const pictures = unnamed ? images.map((image, index) => ({ ...image, label: `Picture ${index + 1}` })) : images;
      const button = SHELF_BUTTONS.find(entry => entry.recipe === recipe && entry.requires_agent) as Extract<ShelfButton, { requires_agent: true }> | undefined;
      const built = button?.instructions.find(row => !row.options || row.options.includes(optionId));
      // The person's words answer in the language the built-in action would have: a translation or a redaction never follows the interface's.
      const prompt_id = !shortcut ? built!.prompt_id : built?.reply_language === "none" ? "shelf.shortcut.source" : "shelf.shortcut";
      const choice = shortcut && button?.choices.find(entry => entry.id === optionId);
      // The request is the person's own, so it stays outside the fence that tells the model to obey nothing in the materials.
      const request = { recipe: recipe ?? input.recipe, option: optionId,
        ...(shortcut ? { user_instruction: shortcut.prompt } : {}),
        ...(choice ? { choice_name: say.text({ owner: SHELF_PLUGIN_ID, ...choice.title }), choice_requirement: button!.choice_meanings[choice.id] } : {}) };
      const call = { prompt_id, data: JSON.stringify(request), materials: {
        materials: unnamed ? text.map((one, index) => ({ ...one, source: `Material ${index + 1}` })) : text, images: pictures.map(image => image.label), coverage: unnamed ? [] : coverage } };
      // R8 / A7 external model context budget (180,000 assembled request chars per Shelf call).
      if (promptCallData(call).text.length > SHELF_REQUEST_MAX_CHARS) throw shelfErrors.too_large("Shelf input exceeds the model request limit", { key: "shelf.error.text-too-long", args: { limit: SHELF_REQUEST_MAX_CHARS } });
      const output = recipe === "extract_structure" && optionId === "json" ? { schema: FACTS, name: "shelf_extract_structure" } : "text";
      let execution: BoundedInferenceReceipt | undefined;
      tellRunProgress({ phase: "writing" });
      try {
        const result = await model.complete(call, { system: SHELF_PREAMBLE, selection: input.selection, signal: control.signal, images: pictures, output });
        execution = result.execution;
        await check();
        const truncated = result.truncated || result.stop_reason === "max_tokens";
        if (truncated && !unnamed) {
          filed.push(tryUiText("shelf.ai.output-truncated") ?? "Model output reached the length limit. The end may be incomplete; split the input or continue generating if needed.");
        }
        return { text: finalizeShelfRecipeResult(result, filed), ...(execution ? { execution } : {}), ...(truncated ? { truncated } : {}) };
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
  // The platform's own readers are part of the running Host: asked once, for every item on the shelf. `documents` is `readDocuments`'s.
  let own: ReadonlySet<string> | undefined;
  const extensions = () => own ??= new Set(materials.extractors?.().filter(reader => reader.plugin_uuid === null && reader.extractor !== "documents").flatMap(reader => reader.extensions));
  return {
    reads: name => extensions().has(path.extname(name).toLowerCase()),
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
  const mark = <Item extends ShelfItemRecord>(item: Item): Item => item.artifact_source && typeof exist[item.artifact_source.project_id] === "boolean"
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
    restore: (itemId, editedTo) => store().restore(itemId, editedTo),
    deleteCopy: (itemId, asMade) => store().deleteCopy(itemId, asMade),
    runJob: (job, control) => store().runJob(job, control),
    tryRecipe: (input, control) => store().tryRecipe(input, control),
    cancelJob: (jobId, control) => store().cancelJob(jobId, control),
    useAsMaterial: itemId => store().useAsMaterial(itemId),
    addClipboard: (text, extra) => store().addClipboard(text, extra),
    clipboardToMaterial: (clipId, control) => store(control?.localPages).clipboardToMaterial(clipId, control),
    deleteClipboard: clipId => store().deleteClipboard(clipId),
    writeCopy: (itemId, text, expectedContentHash, undoable) => store().writeCopy(itemId, text, expectedContentHash, undoable),
    findItem: itemId => store().findItem(itemId),
    readFile: itemId => store().readFile(itemId),
    openFile: itemId => store().openFile(itemId),
  } satisfies ShelfActionPorts & { remember: typeof remember };
}

/** Shelf's module interface over the platform's services: the Host starts it once as a fixed platform part. */
export function createShelfPart(): PluginDefinition {
  return {
    manifest: shelfManifest,
    prompt_bodies: promptBodies,
    async start(context) {
      const { root, store, model, actions, projects, extract } = shelfServices(context);
      await store().initialize();
      const ports = shelfStorePorts(store, selection => model.availability(selection ?? undefined), projects, context.services?.materials?.ocrLanguages);
      const routeJobs = new ShelfRouteJobRegistry(() => { context.services?.ui?.invalidate(); });
      const handlers = [...createShelfActionHandlers({ ...ports, extract }), ...bindShelfPreferences(context, store, ports.remember)];
      return {
        dispose: () => { routeJobs.close(); releaseActiveJobs(root); },
        views: [shelfUiContribution, shelfSettingsUiContribution],
        actions: [
          ...handlers,
          ...shelfRuntimeActionHandlers(context, () => ({ admit: (...args) => store().admit(...args), snapshot: () => ports.snapshot() })),
          ...SHELF_PROJECT_ACTIONS.map(definition => ({
            ...definition,
            handle: (caller: ActionExecutionContext, input: unknown) => {
              if (!caller.project_id) throw new ActionError("actions.project_required", "Saving a Shelf item needs a project", { text_key: "shelf.error.project-required" });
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
                  body: isRecord(request.body) ? request.body : {},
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
    root: files.rootPath(),
    actions,
    model,
    projects: services?.projects,
    extract: readers.extract,
    store: (localPages = false) => openShelfService(files.rootPath(), files, localPages ? localPageReaders : readers, ai, sync),
  };
}
