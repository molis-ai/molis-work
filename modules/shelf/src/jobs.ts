import path from "node:path";
import { ActionError, actionErrorFromAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginOwnerFilesWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MATERIAL_FILE_MAX_BYTES } from "@molis-ai/molis-work-contracts/services/materials";
import { createExecutionLifetime, type ExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { SHELF_BUTTONS } from "./buttons.js";
import { publicItem, requireItem, saveCatalog, type CatalogAccess } from "./catalog.js";
import { activeJobs, jobKey, noAi, type CatalogFile, type StoredItem } from "./catalog-shape.js";
import type {
  ShelfAiPorts,
  ShelfAiStatus,
  ShelfExecutionControl,
  ShelfItemRecord,
  ShelfJobOutcome,
  ShelfJobRecord,
  ShelfMaterialPorts,
  ShelfRecipeId,
  ShelfRunJobInput,
  ShelfShortcutAction,
} from "./contract.js";
import { assertOriginsUntouched, beforeShelfEffect, newId, now, sha256 } from "./copy-tree.js";
import { isShelfFailure, openShelfCopy, shelfErrors, type ShelfFailure } from "./errors.js";
import { extractionNote, extractionText, markdownFromExtract, ocrMarkdown, resultNameForExtract } from "./extract.js";
import { diskName, previewFor, resultKind, resultMime, uniqueName } from "./item-names.js";
import { assertEnoughUsed, noText, partialReason, unusableReason, type StoredMaterialUse } from "./material-use.js";
import { tellRunProgress } from "./run-progress.js";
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

/** A run under way: its `running` row is in the catalog, and it reads the copies the shelf already keeps. */
interface StartedJob {
  running: ShelfJobRecord;
  /** What each material was when the run started. An edit in Molis Work files a new version beside it and leaves this one as it is. */
  sources: readonly StoredItem[];
}

interface JobOutcomeState {
  execution?: ShelfJobRecord["execution"];
  use?: readonly StoredMaterialUse[];
  truncated?: boolean;
}

interface RunContext {
  access: CatalogAccess;
  materials: ShelfMaterialPorts;
  ai?: ShelfAiPorts;
  plan: JobPlan;
  started: StartedJob;
  lifetime: ExecutionLifetime;
  state: JobOutcomeState;
  beforeEffect: () => Promise<void>;
  assertCurrent?: () => void;
}

/** Another request (a cancel) may have closed the row; a closed run writes nothing more. */
function assertRunning(catalog: Pick<CatalogFile, "jobs">, jobId: string): void {
  if (catalog.jobs.find((job) => job.job_id === jobId)?.status !== "running") throw shelfErrors.cancelled("Shelf job cancelled", { key: "workbench.shelf.error.job-cancelled" });
}

const localActor = (kind: StoredItem["kind"]): string => kind === "pdf" ? "pdfkit" : kind === "image" ? "vision" : "local";

/** Whether this run may read this material. Asked when the run is planned and again as it starts: the check of the originals waits in between. */
function assertUsable(item: StoredItem, spec: JobPlan["spec"], shortcut: ShelfShortcutAction | undefined): void {
  if (item.group !== "material" || item.hidden) throw shelfErrors.item_not_found("Selected item is not a visible material", { key: "shelf.panes.choose-a-material" });
  if (item.sensitive) throw shelfErrors.forbidden("Sensitive material cannot be processed automatically", { key: "workbench.shelf.error.sensitive-processing" }, { floor: "C-03" });
  if (item.reference_only) throw shelfErrors.invalid("Job needs a copy of the referenced file", { key: "workbench.shelf.error.reference-job" });
  if (!spec.accepts.includes(item.kind)) {
    if (shortcut) throw shelfErrors.recipe_unavailable("Shortcut does not accept the selected material", { key: "workbench.shelf.error.shortcut-unsupported", args: { name: shortcut.name } });
    throw shelfErrors.recipe_unavailable(`${spec.recipe} does not accept ${item.kind}`, { key: "shelf.recipe.unsupported-kind" });
  }
}

/** Every check before the run: nothing is written until the request is known to be one this shelf can run. */
function planJob(input: ShelfRunJobInput, access: CatalogAccess, ports: { materials: ShelfMaterialPorts; ai?: ShelfAiPorts }): JobPlan {
  const catalog = access.read();
  const settings = normalizeShelfSettings(catalog.settings);
  const shortcut = input.recipe === "shortcut"
    ? settings.shortcuts.find((action) => action.id === (input.shortcut_id ?? ""))
    : undefined;
  if (input.recipe === "shortcut" && !shortcut) throw shelfErrors.recipe_unavailable("Shelf shortcut not found", { key: "workbench.shelf.error.shortcut-missing" });
  const spec = shortcut
    ? { recipe: "shortcut" as const, label: shortcut.name, accepts: shortcut.kinds, minimum_count: 1, requires_agent: true }
    : SHELF_BUTTONS.find(button => button.recipe === input.recipe);
  if (!spec) throw shelfErrors.recipe_unavailable("Unknown Shelf action", { key: "shelf.recipe.unsupported-kind" });
  const itemIds = input.item_ids?.length ? [...input.item_ids] : input.item_id ? [input.item_id] : [];
  if (!itemIds.length) throw shelfErrors.empty_selection("No material selected", { key: "shelf.panes.choose-a-material" });
  const items = itemIds.map((id) => requireItem(catalog, id));
  for (const item of items) assertUsable(item, spec, shortcut);
  if (items.length < spec.minimum_count) throw shelfErrors.recipe_unavailable(`${spec.recipe} requires at least ${spec.minimum_count} materials`, { key: "shelf.bar.combine-needs-at-least-two" });
  const ai = spec.requires_agent ? ports.ai?.status(settings.model_selection) ?? noAi : noAi;
  if (spec.requires_agent && (!ai.available || !ai.selected)) throw actionErrorFromAvailability(ai.available ? noAi : ai);
  if (!spec.requires_agent && !ports.materials.extract) throw shelfErrors.extraction_unavailable("Material extractor unavailable", { key: "workbench.shelf.error.extract-unavailable" });
  if (!spec.requires_agent && items.some(item => item.kind === "image") && !(ports.materials.imageTextAvailable?.() ?? false)) throw shelfErrors.no_ocr("On-device OCR unavailable", { key: "shelf.bar.this-mac-has-no-on" });
  const optionId = spec.recipe === "shortcut" ? null
    : input.option_id && (spec.recipe === "extract_text" || spec.choices.some(choice => choice.id === input.option_id))
      ? input.option_id : spec.default_choice;
  const outputName = spec.recipe === "shortcut" ? shortcutOutputName(items[0].name, spec.label)
    : spec.recipe === "extract_text" ? resultNameForExtract(items[0].kind)
    : spec.recipe === "extract_structure" && optionId !== "json" ? "extracted.md" : spec.output_file;
  return { spec, shortcut, outputName, items, optionId, ai };
}

/** Files the `running` row and, in the same write, pins the version each material has at that moment (`paths`). */
async function startJob(access: CatalogAccess, plan: JobPlan, jobId: string, run: { paths: readonly string[] }, control?: { readonly signal?: AbortSignal; assertCurrent?(): void }): Promise<StartedJob> {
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
    if (catalog.jobs.some(job => job.job_id === jobId)) throw shelfErrors.conflict("Shelf job already exists", { key: "common.error.conflict" });
    const sources = items.map(item => ({ ...requireItem(catalog, item.item_id) }));
    for (const source of sources) {
      assertUsable(source, spec, plan.shortcut);
      if (!writer.stat(source.relative_path)) throw shelfErrors.missing_output("Shelf copy is missing", { key: "workbench.shelf.error.copy-missing" });
    }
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
async function extractLocally(run: RunContext): Promise<string> {
  const { access, materials, plan, started, lifetime, state, beforeEffect } = run;
  const parts: string[] = [], use: StoredMaterialUse[] = [];
  const read = async (item: StoredItem) => {
    const sourceName = item.kind === "pdf" ? "source.pdf" : path.extname(item.name) ? item.name : `source.${item.mime.slice("image/".length)}`;
    const extracted = await materials.extract!({ file_name: sourceName, blob: openShelfCopy(access.files, item.relative_path) },
      { signal: lifetime.signal, pdfMode: "text", ...(item.kind === "image" && plan.optionId && plan.optionId !== "auto" ? { ocrLanguages: [plan.optionId] } : {}),
        limits: { maxBytes: MATERIAL_FILE_MAX_BYTES } });
    const lines = extracted.pages.flatMap(page => page.lines ?? (page.text ? [{ text: page.text, confidence: null }] : []));
    if (!extracted.text.trim() && !(item.kind === "image" && lines.length)) throw noText("Material has no extractable text");
    const body = item.kind === "image" ? ocrMarkdown([{ name: item.name, lines }]) + extractionNote(extracted) : extractionText(extracted);
    parts.push(plan.items.length > 1 ? `## ${item.name}\n\n${body}` : item.kind === "image" ? body : markdownFromExtract(item.name, body));
    return partialReason(extracted);
  };
  for (const [index, item] of started.sources.entries()) {
    tellRunProgress({ phase: "reading", at: index + 1, total: started.sources.length });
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

async function generateWithAi(run: RunContext): Promise<string> {
  const { access, ai, plan, started, lifetime, state, beforeEffect } = run;
  const result = await lifetime.wait(ai!.generate({
    recipe: plan.spec.recipe as Exclude<ShelfRecipeId, "extract_text">,
    option_id: plan.optionId,
    ...(plan.shortcut ? { shortcut_prompt: plan.shortcut.prompt } : {}),
    selection: plan.ai.selected!,
    files: access.files,
    sources: started.sources.map(({ item_id, relative_path, name, kind, mime }) => ({ item_id, relative_path, name, kind, mime })),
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
  const { access, plan, started: { running }, lifetime, state } = run;
  return access.files.write((writer) => {
    lifetime.assertActive();
    run.assertCurrent?.();
    const catalog = access.from(writer);
    assertRunning(catalog, running.job_id);
    const result = fileResult(writer, catalog, {
      resultId, bytes: Buffer.from(output), outputName: plan.outputName, jobId: running.job_id,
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

async function recordFailure(run: RunContext, error: unknown): Promise<never> {
  const { access, plan, started: { running }, state } = run;
  const refusal = isShelfFailure(error) || (error instanceof ActionError && (error.code === "actions.model_required" || error.code === "actions.configuration_unavailable"))
    ? error : shelfErrors.job_failed("Shelf job failed", { key: "shelf.panes.the-job-failed" });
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
  const jobId = input.job_id ?? newId("job"), controller = new AbortController(), key = jobKey(access.root, jobId);
  const underWay = { controller, paths: [] as readonly string[] };
  // Known as under way before its row is written, so nobody takes that row for one a crash left behind.
  activeJobs.set(key, underWay);
  const lifetime = createExecutionLifetime({ signal: control?.signal ? AbortSignal.any([control.signal, controller.signal]) : controller.signal });
  try {
    const started = await startJob(access, plan, jobId, underWay, control);
    const beforeEffect = async () => {
      await lifetime.wait(Promise.resolve(control?.beforeEffect?.()));
      lifetime.assertActive();
      control?.assertCurrent?.();
      assertRunning(access.read(), jobId);
    };
    const run: RunContext = { access, materials, ai, plan, started, lifetime, state: {}, beforeEffect, assertCurrent: control?.assertCurrent };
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
    activeJobs.delete(key);
    lifetime.dispose();
  }
}

/** Stop a run from another request; the materials stay, no result is filed. */
export async function cancelShelfJob(access: CatalogAccess, jobId: string, control?: ShelfExecutionControl): Promise<ShelfJobRecord> {
  await beforeShelfEffect(control);
  const job = access.read().jobs.find((entry) => entry.job_id === jobId);
  if (!job) throw shelfErrors.item_not_found("Shelf job not found", { key: "workbench.shelf.error.job-missing" });
  if (job.status !== "running") return job;
  activeJobs.get(jobKey(access.root, jobId))?.controller.abort(shelfErrors.cancelled("Shelf job cancelled", { key: "workbench.shelf.error.job-cancelled" }));
  return access.files.write((writer) => {
    control?.signal?.throwIfAborted();
    control?.assertCurrent?.();
    const catalog = access.from(writer);
    const live = catalog.jobs.find((entry) => entry.job_id === jobId);
    if (!live) throw shelfErrors.item_not_found("Shelf job not found", { key: "workbench.shelf.error.job-missing" });
    if (live.status !== "running") return live;
    const cancelled: ShelfJobRecord = { ...live, status: "cancelled", finished_at: now() };
    catalog.jobs = catalog.jobs.map((entry) => entry.job_id === jobId ? cancelled : entry);
    saveCatalog(writer, catalog);
    return cancelled;
  });
}
