import { ActionError, actionErrorFromAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginOwnerFilesWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MATERIAL_FILE_MAX_BYTES } from "@molis-ai/molis-work-contracts/services/materials";
import { createExecutionLifetime, type ExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { defaultChoice, SHELF_BUTTONS } from "./buttons.js";
import { publicItem, requireItem, saveCatalog, type CatalogAccess } from "./catalog.js";
import { activeJob, noAi, registerActiveJob, unregisterActiveJob, type ActiveShelfJob, type CatalogFile, type StoredItem } from "./catalog-shape.js";
import { DEFAULT_SHORTCUT_KINDS } from "./contract.js";
import type {
  ShelfAiPorts,
  ShelfAiStatus,
  ShelfExecutionControl,
  ShelfItemRecord,
  ShelfJobOutcome,
  ShelfJobRecord,
  ShelfMaterialPorts,
  ShelfRecipeId,
  ShelfRecipeTrial,
  ShelfRunJobInput,
  ShelfShortcutAction,
  ShelfTryRecipeInput,
} from "./contract.js";
import { assertOriginsUntouched, beforeShelfEffect, newId, now, sha256 } from "./copy-tree.js";
import { isShelfFailure, openShelfCopy, shelfErrors, type ShelfFailure } from "./errors.js";
import { extractionNote, extractionText, markdownFromExtract, ocrMarkdown, resultNameForExtract } from "./extract.js";
import { diskName, previewFor, resultKind, resultMime, uniqueName } from "./item-names.js";
import { assertEnoughUsed, noText, partialReason, unusableReason, wordedUse, type StoredMaterialUse } from "./material-use.js";
import { itemReadable, readerName, unfit } from "./readable.js";
import { routeJobId, tellRunProgress } from "./run-progress.js";
import { normalizeShelfSettings, shortcutOutputName } from "./settings.js";

/** What a run was asked to do, settled before it gets a row. */
interface JobPlan {
  spec: { recipe: ShelfRecipeId; requires_agent: boolean; accepts: readonly ShelfItemRecord["kind"][]; minimum_count: number };
  shortcut: ShelfShortcutAction | undefined;
  outputName: string;
  items: StoredItem[];
  optionId: string | null;
  ai: ShelfAiStatus;
}

/** What a run reads: the copies the shelf already keeps, as each was when the run started. An edit in Molis Work files a new version beside it and leaves this one as it is. */
interface Reading {
  access: CatalogAccess;
  materials: ShelfMaterialPorts;
  ai?: ShelfAiPorts;
  plan: JobPlan;
  sources: readonly StoredItem[];
  lifetime: ExecutionLifetime;
  state: JobOutcomeState;
  beforeEffect: () => Promise<void>;
}

interface JobOutcomeState {
  execution?: ShelfJobRecord["execution"];
  use?: readonly StoredMaterialUse[];
  truncated?: boolean;
}

/** A run whose `running` row is in the catalog. */
interface RunContext extends Reading {
  running: ShelfJobRecord;
  assertCurrent?: () => void;
}

/** Another request (a cancel) may have closed the row; a closed run writes nothing more. */
function assertRunning(catalog: Pick<CatalogFile, "jobs">, jobId: string): void {
  if (catalog.jobs.find((job) => job.job_id === jobId)?.status !== "running") throw shelfErrors.cancelled("Shelf job cancelled", { key: "shelf.error.job-cancelled" });
}

const localActor = (kind: StoredItem["kind"]): string => kind === "pdf" ? "pdfkit" : kind === "image" ? "vision" : "local";

/** Whether this run may read this material. Asked when the run is planned and again as it starts: the check of the originals waits in between. */
function assertUsable(item: StoredItem, { spec, shortcut }: Pick<JobPlan, "spec" | "shortcut">, materials: ShelfMaterialPorts): void {
  if (item.group !== "material" || item.hidden) throw shelfErrors.item_not_found("Selected item is not a visible material", { key: "shelf.panes.choose-a-material" });
  if (item.sensitive) throw shelfErrors.forbidden("Sensitive material cannot be processed automatically", { key: "shelf.error.sensitive-processing" }, { floor: "C-03" });
  if (item.reference_only) throw shelfErrors.invalid("Job needs a copy of the referenced file", { key: "shelf.error.reference-job" });
  const reason = unfit(spec, item, itemReadable(item, materials));
  if (reason === "no_ocr") throw shelfErrors.no_ocr("On-device OCR unavailable", { key: "shelf.bar.this-mac-has-no-on" });
  if (reason === "format") throw shelfErrors.recipe_unavailable("Nothing here reads this file format", { key: "shelf.bar.format-unread", args: { name: item.name } });
  if (reason) {
    if (shortcut?.name) throw shelfErrors.recipe_unavailable("Shortcut does not accept the selected material", { key: "shelf.error.shortcut-unsupported", args: { name: shortcut.name } });
    throw shelfErrors.recipe_unavailable(`${spec.recipe} does not accept ${item.kind}`, { key: "shelf.recipe.unsupported-kind" });
  }
}

type JobPorts = { materials: ShelfMaterialPorts; ai?: ShelfAiPorts };

function planJob(input: ShelfRunJobInput, access: CatalogAccess, ports: JobPorts): JobPlan {
  const shortcut = input.recipe === "shortcut"
    ? normalizeShelfSettings(access.read().settings).shortcuts.find((action) => action.id === (input.shortcut_id ?? ""))
    : undefined;
  if (input.recipe === "shortcut" && !shortcut) throw shelfErrors.recipe_unavailable("Shelf shortcut not found", { key: "shelf.error.shortcut-missing" });
  return planRun(input, shortcut, access, ports);
}

/** Every check before the run: nothing is written until the request is known to be one this shelf can run. */
function planRun(input: Pick<ShelfRunJobInput, "recipe" | "item_id" | "item_ids" | "option_id">, shortcut: ShelfShortcutAction | undefined, access: CatalogAccess, ports: JobPorts): JobPlan {
  const catalog = access.read();
  const settings = normalizeShelfSettings(catalog.settings);
  const recipe = shortcut ? shortcut.replaces : input.recipe, button = SHELF_BUTTONS.find(entry => entry.recipe === recipe);
  // The person's words in place of a built-in action keep what surrounds it: which materials, how many, its choices and its file.
  const spec = button ? { recipe: input.recipe, accepts: button.accepts, minimum_count: button.minimum_count, requires_agent: button.requires_agent }
    : shortcut ? { recipe: input.recipe, accepts: shortcut.kinds, minimum_count: 1, requires_agent: true } : undefined;
  if (!spec) throw shelfErrors.recipe_unavailable("Unknown Shelf action", { key: "shelf.recipe.unsupported-kind" });
  const itemIds = input.item_ids?.length ? [...new Set(input.item_ids)] : input.item_id ? [input.item_id] : [];
  if (!itemIds.length) throw shelfErrors.empty_selection("No material selected", { key: "shelf.panes.choose-a-material" });
  const items = itemIds.map((id) => requireItem(catalog, id));
  for (const item of items) assertUsable(item, { spec, shortcut }, ports.materials);
  if (items.length < spec.minimum_count) throw shelfErrors.recipe_unavailable(`${spec.recipe} requires at least ${spec.minimum_count} materials`, { key: "shelf.bar.combine-needs-at-least-two" });
  const ai = spec.requires_agent ? ports.ai?.status(settings.model_selection) ?? noAi : noAi;
  if (spec.requires_agent && (!ai.available || !ai.selected)) throw actionErrorFromAvailability(ai.available ? noAi : ai);
  if (!spec.requires_agent && !ports.materials.extract) throw shelfErrors.extraction_unavailable("Material extractor unavailable", { key: "shelf.error.extract-unavailable" });
  const optionId = !button ? null
    : input.option_id && (button.recipe === "extract_text" || button.choices.some(choice => choice.id === input.option_id))
      ? input.option_id : defaultChoice(button);
  const outputName = !button ? shortcutOutputName(items[0].name, shortcut!.name, tryUiText("shelf.settings.default-action-name") ?? undefined)
    : button.recipe === "extract_text" ? resultNameForExtract(items[0].kind)
    : button.recipe === "extract_structure" && optionId !== "json" ? "extracted.md" : button.output_file;
  return { spec, shortcut, outputName, items, optionId, ai };
}

/** The materials as they stand now, checked once more: the check of the originals waited since they were planned. */
function pinSources(catalog: CatalogFile, files: Pick<PluginOwnerFilesWriter, "stat">, plan: JobPlan, materials: ShelfMaterialPorts): StoredItem[] {
  return plan.items.map(({ item_id }) => {
    const source = { ...requireItem(catalog, item_id) };
    assertUsable(source, plan, materials);
    if (!files.stat(source.relative_path)) throw shelfErrors.missing_output("Shelf copy is missing", { key: "shelf.error.copy-missing" });
    return source;
  });
}

/** Files the `running` row and, in the same write, pins the version each material has at that moment (`paths`). */
async function startJob(access: CatalogAccess, materials: ShelfMaterialPorts, plan: JobPlan, jobId: string, run: { paths: readonly string[] }, control?: { readonly signal?: AbortSignal; assertCurrent?(): void }): Promise<Pick<RunContext, "running" | "sources">> {
  const { spec, items, optionId } = plan;
  const running: ShelfJobRecord = {
    job_id: jobId, recipe: spec.recipe, status: "running", item_id: items[0].item_id, item_ids: items.map((item) => item.item_id),
    option_id: optionId, runtime: spec.requires_agent ? "prologue" : localActor(items[0].kind), result_item_id: null,
    isolation: spec.requires_agent
      ? (tryUiText("shelf.jobs.isolation-agent") ?? "Selected materials only; no terminal or file-writing tools")
      : (tryUiText("shelf.jobs.isolation-local") ?? "On-device extraction; no model call"),
    error: null, created_at: now(), finished_at: null,
  };
  return access.files.write((writer) => {
    control?.signal?.throwIfAborted();
    control?.assertCurrent?.();
    const catalog = access.from(writer);
    const sources = pinSources(catalog, writer, plan, materials);
    run.paths = sources.map(item => item.relative_path);
    catalog.jobs.unshift(running);
    saveCatalog(writer, catalog);
    return { running, sources };
  });
}

/**
 * The on-device path: each material is extracted through the Host's port and joined into one Markdown deliverable. One that cannot be
 * read is left out and noted.
 */
async function extractLocally(run: Reading): Promise<string> {
  const { access, materials, plan, sources, lifetime, state, beforeEffect } = run;
  const parts: string[] = [], use: StoredMaterialUse[] = [];
  const read = async (item: StoredItem) => {
    const extracted = await materials.extract!({ file_name: readerName(item), blob: openShelfCopy(access.files, item.relative_path) },
      { signal: lifetime.signal, textFormat: "markdown", ...(item.kind === "image" && plan.optionId && plan.optionId !== "auto" ? { ocrLanguages: [plan.optionId] } : {}),
        limits: { maxBytes: MATERIAL_FILE_MAX_BYTES } });
    const lines = extracted.pages.flatMap(page => page.lines ?? (page.text ? [{ text: page.text, confidence: null }] : []));
    if (!extracted.text.trim() && !(item.kind === "image" && lines.length)) throw noText("Material has no extractable text");
    const body = item.kind === "image" ? ocrMarkdown([{ name: item.name, lines }]) + extractionNote(extracted) : extractionText(extracted);
    parts.push(plan.items.length > 1 ? `## ${item.name}\n\n${body}` : item.kind === "image" ? body : markdownFromExtract(item.name, body));
    return partialReason(extracted);
  };
  for (const [index, item] of sources.entries()) {
    tellRunProgress({ phase: "reading", at: index + 1, total: sources.length });
    const line = { item_id: item.item_id, source: item.name };
    try {
      const reason = await read(item);
      use.push({ ...line, used: true, ...(reason ? { reason } : {}) });
    } catch (error) {
      // A cancel or a withdrawal may surface as the reader's own failure: ask before taking it for the file's.
      await beforeEffect();
      const reason = unusableReason(error);
      if (!reason) throw error;
      use.push({ ...line, used: false, reason });
    }
    await beforeEffect();
  }
  state.use = use;
  assertEnoughUsed(use, plan.spec.minimum_count);
  return parts.join("\n\n");
}

async function generateWithAi(run: Reading): Promise<string> {
  const { access, ai, plan, sources, lifetime, state, beforeEffect } = run;
  const result = await lifetime.wait(ai!.generate({
    recipe: plan.spec.recipe as Exclude<ShelfRecipeId, "extract_text">,
    option_id: plan.optionId,
    ...(plan.shortcut ? { shortcut: plan.shortcut } : {}),
    selection: plan.ai.selected!,
    files: access.files,
    sources: sources.map(({ item_id, relative_path, name, kind, mime, children, copy_hash }) => ({
      item_id, relative_path, name, kind, mime, ...(kind === "folder" ? { folder: { children, copy_hash } } : {}),
    })),
    minimum_count: plan.spec.minimum_count,
    used: lines => { state.use = lines; },
  }, { signal: lifetime.signal, beforeEffect }));
  // The answer is paid for: settings or materials that changed meanwhile do not discard it (SLIM-10), only a withdrawal does.
  state.execution = result.execution;
  state.truncated = result.truncated;
  await beforeEffect();
  return result.text;
}

/** Files the deliverable as a shelf copy of its own, or the row that says why there is none. */
function fileResult(writer: PluginOwnerFilesWriter, catalog: CatalogFile, options: {
  resultId: string; bytes: Buffer | null; outputName: string; jobId: string; sourceItemIds: readonly string[];
  status: "done" | "failed"; failureReason?: ShelfJobRecord["error"]; state: JobOutcomeState;
}): ShelfItemRecord {
  const { bytes, resultId, state } = options;
  const taken = catalog.items.filter((item) => item.group === "result").map((item) => item.name);
  const name = uniqueName(options.outputName, (candidate) => taken.includes(candidate));
  const kind = resultKind(name);
  const relative = bytes ? `files/${resultId}/${diskName(name)}` : "";
  // The same id and bytes on a second attempt: it lands on the file the first one left.
  if (bytes) writer.replaceFileAtomic(relative, bytes);
  const digest = bytes ? sha256(bytes) : "";
  const result: StoredItem = {
    item_id: resultId, group: "result", kind, name, relative_path: relative, mime: resultMime(name),
    size_bytes: bytes?.byteLength ?? 0, origin_hash: digest, copy_hash: digest, origin_realpath: null, hidden: false,
    created_at: now(), source_item_id: options.sourceItemIds[0] ?? null, source_item_ids: [...options.sourceItemIds],
    job_id: options.jobId, preview_text: bytes ? previewFor(kind, bytes) : null, children: [],
    status: options.status, failure_reason: options.failureReason ?? null,
    ...(state.use?.length ? { material_use: state.use } : {}), ...(state.truncated ? { output_truncated: true as const } : {}),
  };
  catalog.items.unshift(result);
  return publicItem(result);
}

/** The result and the finished row are one write, checked again inside it: a write waits its turn, so a cancel may land first. */
function commitSuccess(run: RunContext, output: string, resultId: string): Promise<ShelfJobOutcome> {
  const { access, plan, running, lifetime, state } = run;
  return access.files.write((writer) => {
    lifetime.assertActive();
    run.assertCurrent?.();
    const catalog = access.from(writer);
    assertRunning(catalog, running.job_id);
    // A redacted file may leave Shelf without its status panel. Keep the warning outside the copy itself.
    const partialCopy = (plan.shortcut?.replaces ?? plan.spec.recipe) === "redact"
      && (state.truncated || state.use?.some(line => !line.used || line.reason));
    const result = fileResult(writer, catalog, {
      resultId, bytes: Buffer.from(output), outputName: partialCopy ? "redacted.partial.md" : plan.outputName, jobId: running.job_id,
      sourceItemIds: running.item_ids, status: "done", state,
    });
    const finished: ShelfJobRecord = {
      ...running, ...(state.execution ? { execution: state.execution } : {}),
      status: "succeeded", result_item_id: result.item_id, finished_at: now(),
    };
    catalog.jobs = catalog.jobs.map((job) => job.job_id === running.job_id ? finished : job);
    saveCatalog(writer, catalog);
    return { job: finished, result, origin_hash: plan.items[0].origin_hash };
  });
}

/** What a run that broke says: Shelf's own refusal and a missing model as they are, anything else as one sentence. */
const refusalOf = (error: unknown): ShelfFailure | ActionError =>
  isShelfFailure(error) || (error instanceof ActionError && (error.code === "actions.model_required" || error.code === "actions.configuration_unavailable"))
    ? error : shelfErrors.job_failed("Shelf job failed", { key: "shelf.panes.the-job-failed" });

async function recordFailure(run: RunContext, error: unknown): Promise<never> {
  const { access, plan, running, state } = run;
  const refusal = refusalOf(error);
  const failure: ShelfFailure = error instanceof ActionError ? error : refusal;
  const cancelled = failure.code === "shelf.cancelled";
  const reason = { code: failure.code, text_key: failure.text_key, text_args: failure.text_args };
  const execution = failure.execution ?? state.execution;
  const closed: ShelfJobRecord = {
    ...running, ...(execution ? { execution } : {}), status: cancelled ? "cancelled" : "failed",
    error: cancelled ? null : reason, finished_at: now(),
  };
  await access.files.write((writer) => {
    run.lifetime.assertActive();
    run.assertCurrent?.();
    const catalog = access.from(writer);
    assertRunning(catalog, running.job_id);
    catalog.jobs = catalog.jobs.map((job) => job.job_id === running.job_id ? closed : job);
    if (!cancelled) {
      fileResult(writer, catalog, { resultId: newId("item"), bytes: null, outputName: plan.outputName, jobId: running.job_id, sourceItemIds: running.item_ids, status: "failed", failureReason: reason, state });
    }
    saveCatalog(writer, catalog);
  });
  throw refusal;
}

/** Check the originals once, read the shelf's own copies through the model or the on-device extractor, and file one deliverable. */
export async function runShelfJob(
  access: CatalogAccess,
  materials: ShelfMaterialPorts,
  ai: ShelfAiPorts | undefined,
  input: ShelfRunJobInput,
  control?: ShelfExecutionControl,
): Promise<ShelfJobOutcome> {
  await beforeShelfEffect(control);
  const plan = planJob(input, access, { materials, ai });
  await assertOriginsUntouched(materials, plan.items, control?.signal);
  // C-09: re-verify authority after async original checks before the run gets its row.
  await beforeShelfEffect(control);
  const jobId = routeJobId() ?? newId("job"), controller = new AbortController();
  const underWay: ActiveShelfJob = { controller, item_ids: plan.items.map(item => item.item_id), paths: [] };
  // Known as under way before its row is written, so nobody takes that row for one a crash left behind.
  registerActiveJob(access.root, jobId, underWay);
  const lifetime = createExecutionLifetime({ signal: control?.signal ? AbortSignal.any([control.signal, controller.signal]) : controller.signal });
  try {
    const started = await startJob(access, materials, plan, jobId, underWay, control);
    const beforeEffect = async () => {
      await lifetime.wait(Promise.resolve(control?.beforeEffect?.()));
      lifetime.assertActive();
      control?.assertCurrent?.();
      assertRunning(access.read(), jobId);
    };
    const run: RunContext = { access, materials, ai, plan, ...started, lifetime, state: {}, beforeEffect, assertCurrent: control?.assertCurrent };
    try {
      await beforeEffect();
      const output = plan.spec.requires_agent ? await generateWithAi(run) : await extractLocally(run);
      const resultId = newId("item");
      try {
        return await commitSuccess(run, output, resultId);
      } catch {
        // The answer is paid for and has no row yet: file it once more before giving it up.
        await beforeEffect();
        return await commitSuccess(run, output, resultId);
      }
    } catch (error) {
      await beforeEffect();
      // The Host withheld the answer because the model or its connection was switched off or changed: also a withdrawal (C-09).
      if (error instanceof ActionError && error.code === "actions.configuration_changed") throw error;
      return await recordFailure(run, error);
    }
  } finally {
    unregisterActiveJob(access.root, jobId, underWay);
    lifetime.dispose();
  }
}

/**
 * Runs the words the person has in the editor on real materials and hands the answer back: the same checks and the same model call as a
 * job, with no item and no job row. Until it ends it is listed with the runs, so the copies it reads cannot be deleted.
 */
export async function tryShelfRecipe(
  access: CatalogAccess,
  materials: ShelfMaterialPorts,
  ai: ShelfAiPorts | undefined,
  input: ShelfTryRecipeInput,
  control?: ShelfExecutionControl,
): Promise<ShelfRecipeTrial> {
  await beforeShelfEffect(control);
  const action: ShelfShortcutAction = {
    id: "", name: input.name?.trim() ?? "", prompt: input.prompt, kinds: input.kinds?.length ? input.kinds : DEFAULT_SHORTCUT_KINDS,
    ...(input.replaces ? { replaces: input.replaces } : {}),
  };
  const plan = planRun({ recipe: "shortcut", item_ids: input.item_ids, option_id: input.option_id }, action, access, { materials, ai });
  await assertOriginsUntouched(materials, plan.items, control?.signal);
  await beforeShelfEffect(control);
  const tryId = newId("try"), controller = new AbortController();
  let trialRun: ActiveShelfJob | undefined;
  const lifetime = createExecutionLifetime({ signal: control?.signal ? AbortSignal.any([control.signal, controller.signal]) : controller.signal });
  try {
    // Pinned and listed in one step: a delete either came before, and the material is gone here, or finds this run reading it.
    const sources = pinSources(access.read(), access.files, plan, materials);
    trialRun = { controller, item_ids: sources.map(item => item.item_id), paths: sources.map(item => item.relative_path) };
    registerActiveJob(access.root, tryId, trialRun);
    const beforeEffect = async () => {
      await lifetime.wait(Promise.resolve(control?.beforeEffect?.()));
      lifetime.assertActive();
      control?.assertCurrent?.();
    };
    const state: JobOutcomeState = {};
    try {
      const text = await generateWithAi({ access, materials, ai, plan, sources, lifetime, state, beforeEffect });
      return { text, material_use: wordedUse(state.use ?? []), ...(state.truncated ? { output_truncated: true as const } : {}) };
    } catch (error) {
      await beforeEffect();
      if (error instanceof ActionError && error.code === "actions.configuration_changed") throw error;
      throw refusalOf(error);
    }
  } finally {
    if (trialRun) unregisterActiveJob(access.root, tryId, trialRun);
    lifetime.dispose();
  }
}

/** Stop a run from another request; the materials stay, no result is filed. */
export async function cancelShelfJob(access: CatalogAccess, jobId: string, control?: ShelfExecutionControl): Promise<ShelfJobRecord> {
  await beforeShelfEffect(control);
  const job = access.read().jobs.find((entry) => entry.job_id === jobId);
  if (!job) throw shelfErrors.item_not_found("Shelf job not found", { key: "shelf.error.job-missing" });
  if (job.status !== "running") return job;
  activeJob(access.root, jobId)?.controller.abort(shelfErrors.cancelled("Shelf job cancelled", { key: "shelf.error.job-cancelled" }));
  return access.files.write((writer) => {
    control?.signal?.throwIfAborted();
    control?.assertCurrent?.();
    const catalog = access.from(writer);
    const live = catalog.jobs.find((entry) => entry.job_id === jobId);
    if (!live) throw shelfErrors.item_not_found("Shelf job not found", { key: "shelf.error.job-missing" });
    if (live.status !== "running") return live;
    const cancelled: ShelfJobRecord = { ...live, status: "cancelled", finished_at: now() };
    catalog.jobs = catalog.jobs.map((entry) => entry.job_id === jobId ? cancelled : entry);
    saveCatalog(writer, catalog);
    return cancelled;
  });
}
