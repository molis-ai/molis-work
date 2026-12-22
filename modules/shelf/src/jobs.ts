import path from "node:path";
import { ActionError, actionErrorFromAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginOwnerFilesWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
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
import {
  appendEvent, assertOriginsUntouched, beforeShelfEffect, contentHash, copyTree, freezeReadOnly,
  newId, now, removeShelfTree, safeShelfChild, sha256,
} from "./copy-tree.js";
import { isShelfFailure, openShelfCopy, readShelfCopy, shelfErrors, type ShelfFailure } from "./errors.js";
import { extractionNote, extractionText, markdownFromExtract, ocrMarkdown, resultNameForExtract } from "./extract.js";
import { diskName, previewFor, resultKind, resultMime, uniqueName } from "./item-names.js";
import { normalizeShelfSettings, shortcutOutputName } from "./settings.js";

/** What a run was asked to do, settled before anything is copied. */
interface JobPlan {
  spec: { recipe: ShelfRecipeId; requires_agent: boolean };
  shortcut: ShelfShortcutAction | undefined;
  actionName: string;
  outputName: string;
  items: StoredItem[];
  optionId: string | null;
  ai: ShelfAiStatus;
}

/** A run whose input copy and `running` row are on disk. */
interface StagedJob {
  jobId: string;
  jobRoot: string;
  inputRoot: string;
  outputFile: string;
  outputName: string;
  running: ShelfJobRecord;
  workNames: string[];
}

interface JobOutcomeState {
  execution?: ShelfJobRecord["execution"];
  coverage?: readonly string[];
}

interface RunContext {
  access: CatalogAccess;
  materials: ShelfMaterialPorts;
  ai?: ShelfAiPorts;
  plan: JobPlan;
  staged: StagedJob;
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

/** Every check that needs no copy to be made: nothing is written until the request is known to be one this shelf can run. */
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
  for (const item of items) {
    if (item.group !== "material" || item.hidden) throw shelfErrors.item_not_found("Selected item is not a visible material", { key: "shelf.panes.choose-a-material" });
    if (item.sensitive) throw shelfErrors.forbidden("Sensitive material cannot be processed automatically", { key: "workbench.shelf.error.sensitive-processing" }, { floor: "C-03" });
    if (item.reference_only) throw shelfErrors.invalid("Job needs a copy of the referenced file", { key: "workbench.shelf.error.reference-job" });
    if (!spec.accepts.includes(item.kind)) {
      if (shortcut) throw shelfErrors.recipe_unavailable("Shortcut does not accept the selected material", { key: "workbench.shelf.error.shortcut-unsupported", args: { name: shortcut.name } });
      throw shelfErrors.recipe_unavailable(`${spec.recipe} does not accept ${item.kind}`, { key: "shelf.recipe.unsupported-kind" });
    }
  }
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
  return { spec, shortcut, actionName: spec.recipe === "shortcut" ? spec.label : spec.label.key, outputName, items, optionId, ai };
}

/** Copies the selected materials into a read-only `input/`, writes the manifest, and files the `running` row, all in one write. */
async function stageJob(access: CatalogAccess, plan: JobPlan, jobId: string, control?: { readonly signal?: AbortSignal; assertCurrent?(): void }): Promise<StagedJob> {
  const { spec, items, outputName, optionId } = plan;
  const jobRoot = `jobs/${jobId}`, inputRoot = `${jobRoot}/input`, outputRoot = `${jobRoot}/output`;
  const running: ShelfJobRecord = {
    job_id: jobId, recipe: spec.recipe, status: "running", item_id: items[0].item_id, item_ids: items.map((item) => item.item_id),
    option_id: optionId, runtime: spec.requires_agent ? "prologue" : localActor(items[0].kind), result_item_id: null,
    isolation: spec.requires_agent
      ? (tryUiText("shelf.jobs.isolation-agent") ?? "Selected materials only; no terminal or file-writing tools")
      : (tryUiText("shelf.jobs.isolation-local") ?? "On-device extraction; no model call"),
    error: null, created_at: now(), finished_at: null,
  };
  const workNames: string[] = [];
  await access.files.write((writer) => {
    control?.signal?.throwIfAborted();
    control?.assertCurrent?.();
    writer.mkdir(inputRoot);
    writer.mkdir(outputRoot);
    for (const item of items) {
      const name = uniqueName(diskName(item.name), (candidate) => writer.stat(`${inputRoot}/${candidate}`) !== null);
      if (item.kind === "folder") copyTree(writer, item.relative_path, `${inputRoot}/${name}`);
      else writer.copyFile(item.relative_path, `${inputRoot}/${name}`);
      workNames.push(name);
    }
    freezeReadOnly(writer, inputRoot);
    appendEvent(writer, jobRoot, tryUiText("shelf.jobs.event-copied-input") ?? "Copied to read-only input/");
    writer.replaceFileAtomic(`${jobRoot}/manifest.json`, Buffer.from(`${JSON.stringify({
      id: jobId, recipe: spec.recipe, action: plan.actionName, agent: spec.requires_agent ? "prologue" : localActor(items[0].kind),
      isolation: spec.requires_agent ? "model-input-only" : "none",
      items: items.map((item) => ({ id: item.item_id, title: item.name, checksum: item.origin_hash })),
    }, null, 2)}\n`));
    const catalog = access.from(writer);
    catalog.jobs.unshift(running);
    saveCatalog(writer, catalog);
  });
  return { jobId, jobRoot, inputRoot, outputFile: `${outputRoot}/${outputName}`, outputName, running, workNames };
}

/** The on-device path: each material is extracted through the Host's port and joined into one Markdown deliverable. */
async function extractLocally(run: RunContext): Promise<string> {
  const { access, materials, plan, staged, lifetime, beforeEffect } = run;
  const parts: string[] = [];
  for (const [index, item] of plan.items.entries()) {
    const sourceName = item.kind === "pdf" ? "source.pdf" : path.extname(item.name) ? item.name : `source.${item.mime.slice("image/".length)}`;
    const extracted = await materials.extract!({ file_name: sourceName, blob: openShelfCopy(access.files, `${staged.inputRoot}/${staged.workNames[index]}`) },
      { signal: lifetime.signal, pdfMode: "text", ...(item.kind === "image" && plan.optionId && plan.optionId !== "auto" ? { ocrLanguages: [plan.optionId] } : {}),
        limits: { maxBytes: 32 * 1024 * 1024 } });
    await beforeEffect();
    if (item.kind !== "image" && !extracted.text.trim()) throw shelfErrors.no_text("PDF has no extractable text", { key: "workbench.shelf.error.pdf-no-text" });
    const body = item.kind === "image" ? ocrMarkdown([{ name: item.name,
      lines: extracted.pages.flatMap(page => page.lines ?? (page.text ? [{ text: page.text, confidence: null }] : [])) }]) + extractionNote(extracted) : extractionText(extracted);
    parts.push(plan.items.length > 1 ? `## ${item.name}\n\n${body}` : item.kind === "image" ? body : markdownFromExtract(item.name, body));
  }
  return parts.join("\n\n");
}

async function generateWithAi(run: RunContext): Promise<string> {
  const { access, ai, plan, staged, lifetime, state, beforeEffect } = run;
  const result = await lifetime.wait(ai!.generate({
    recipe: plan.spec.recipe as Exclude<ShelfRecipeId, "extract_text">,
    option_id: plan.optionId,
    ...(plan.shortcut ? { shortcut_prompt: plan.shortcut.prompt } : {}),
    selection: plan.ai.selected!,
    files: access.files,
    root: staged.inputRoot,
    sources: plan.items.map((item, index) => ({ relative_path: staged.workNames[index], name: item.name, kind: item.kind, mime: item.mime })),
  }, { signal: lifetime.signal, beforeEffect }));
  // The answer is paid for: settings or materials that changed meanwhile do not discard it (SLIM-10), only a withdrawal does.
  state.execution = result.execution;
  state.coverage = result.coverage;
  await beforeEffect();
  return result.text;
}

/** The deliverable becomes a shelf copy of its own, so results survive job cleanup. */
function fileResult(writer: PluginOwnerFilesWriter, catalog: CatalogFile, options: {
  outputFile: string | null; outputName: string; jobId: string; sourceItemIds: readonly string[];
  status: "done" | "failed"; failureReason?: ShelfJobRecord["error"]; coverage?: readonly string[];
}): ShelfItemRecord {
  const taken = catalog.items.filter((item) => item.group === "result").map((item) => item.name);
  const name = uniqueName(options.outputName, (candidate) => taken.includes(candidate));
  const resultId = newId("item");
  const kind = resultKind(name);
  let relative = "";
  let bytes: Buffer | null = null;
  if (options.outputFile && writer.stat(options.outputFile)) {
    relative = `files/${resultId}/${diskName(name)}`;
    writer.copyFile(options.outputFile, relative);
    bytes = readShelfCopy(writer, relative);
  }
  const digest = bytes ? sha256(bytes) : "";
  const result: StoredItem = {
    item_id: resultId, group: "result", kind, name, relative_path: relative, mime: resultMime(name),
    size_bytes: bytes?.byteLength ?? 0, origin_hash: digest, copy_hash: digest, origin_realpath: null, hidden: false,
    created_at: now(), source_item_id: options.sourceItemIds[0] ?? null, source_item_ids: [...options.sourceItemIds],
    job_id: options.jobId, preview_text: bytes ? previewFor(kind, bytes) : null, children: [],
    status: options.status, failure_reason: options.failureReason ?? null,
    ...(options.coverage?.length ? { material_coverage: options.coverage } : {}),
  };
  catalog.items.unshift(result);
  return publicItem(result);
}

/** Output, result and the finished row are one write, checked again inside it: a write waits its turn, so a cancel may land first. */
function commitSuccess(run: RunContext, output: string, reuse = false): Promise<ShelfJobOutcome> {
  const { access, plan, staged, lifetime, state } = run;
  return access.files.write((writer) => {
    lifetime.assertActive();
    run.assertCurrent?.();
    const catalog = access.from(writer);
    assertRunning(catalog, staged.jobId);
    if (!reuse) {
      writer.replaceFileAtomic(staged.outputFile, Buffer.from(output));
      appendEvent(writer, staged.jobRoot, tryUiText("shelf.jobs.event-wrote-output") ?? "Wrote output/");
    } else if (!readShelfCopy(writer, staged.outputFile).equals(Buffer.from(output))) {
      throw shelfErrors.hash_changed("Output changed before registration", { key: "workbench.shelf.error.output-changed" });
    }
    const result = fileResult(writer, catalog, {
      outputFile: staged.outputFile, outputName: staged.outputName, jobId: staged.jobId,
      sourceItemIds: plan.items.map((item) => item.item_id), status: "done", coverage: state.coverage,
    });
    const finished: ShelfJobRecord = {
      ...staged.running, ...(state.execution ? { execution: state.execution } : {}),
      ...(state.coverage?.length ? { material_coverage: state.coverage } : {}),
      status: "succeeded", result_item_id: result.item_id, finished_at: now(),
    };
    catalog.jobs = catalog.jobs.map((job) => job.job_id === staged.jobId ? finished : job);
    saveCatalog(writer, catalog);
    return { job: finished, result, origin_hash: plan.items[0].origin_hash };
  });
}

async function recordFailure(run: RunContext, error: unknown): Promise<never> {
  const { access, plan, staged, state } = run;
  const refusal = isShelfFailure(error) || (error instanceof ActionError && (error.code === "actions.model_required" || error.code === "actions.configuration_unavailable"))
    ? error : shelfErrors.job_failed("Shelf job failed", { key: "shelf.panes.the-job-failed" });
  const failure: ShelfFailure = error instanceof ActionError ? error : refusal;
  const cancelled = failure.code === "shelf.cancelled";
  const reason = { code: failure.code, text_key: failure.text_key, text_args: failure.text_args };
  const execution = failure.execution ?? state.execution;
  const closed: ShelfJobRecord = {
    ...staged.running, ...(execution ? { execution } : {}), status: cancelled ? "cancelled" : "failed",
    error: cancelled ? null : reason, finished_at: now(),
  };
  await access.files.write((writer) => {
    run.lifetime.assertActive();
    run.assertCurrent?.();
    const catalog = access.from(writer);
    assertRunning(catalog, staged.jobId);
    const jobDir = cancelled ? safeShelfChild("jobs", staged.jobId) : null;
    catalog.jobs = catalog.jobs.map((job) => job.job_id === staged.jobId ? closed : job);
    if (!cancelled) {
      fileResult(writer, catalog, { outputFile: null, outputName: staged.outputName, jobId: staged.jobId, sourceItemIds: plan.items.map((item) => item.item_id), status: "failed", failureReason: reason });
    }
    saveCatalog(writer, catalog);
    if (jobDir) { removeShelfTree(writer, jobDir); access.collectLocal(writer); }
  });
  throw refusal;
}

/** Check originals once, copy materials into read-only `input/`, run AI or on-device extractor, and collect one deliverable. */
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
  const copyHashes = new Map<string, string>();
  for (const item of plan.items) copyHashes.set(item.item_id, contentHash(access.files, item));
  // C-09: re-verify authority after async original checks before staging files and catalog rows.
  await beforeShelfEffect(control);
  const staged = await stageJob(access, plan, newId("job"), control);
  const controller = new AbortController(), key = jobKey(access.root, staged.jobId);
  const lifetime = createExecutionLifetime({ signal: control?.signal ? AbortSignal.any([control.signal, controller.signal]) : controller.signal });
  activeJobs.set(key, controller);
  const state: JobOutcomeState = {};
  const beforeEffect = async () => {
    await lifetime.wait(Promise.resolve(control?.beforeEffect?.()));
    lifetime.assertActive();
    control?.assertCurrent?.();
    assertRunning(access.read(), staged.jobId);
  };
  const run: RunContext = { access, materials, ai, plan, staged, lifetime, state, beforeEffect, assertCurrent: control?.assertCurrent };
  try {
    await beforeEffect();
    for (const [index, item] of plan.items.entries()) {
      if (contentHash(access.files, item, `${staged.inputRoot}/${staged.workNames[index]}`) !== copyHashes.get(item.item_id)) {
        throw shelfErrors.hash_changed("Staged input differs from the Shelf copy", { key: "workbench.shelf.error.copy-changed" });
      }
    }
    const output = plan.spec.requires_agent ? await generateWithAi(run) : await extractLocally(run);
    try {
      return await commitSuccess(run, output);
    } catch (error) {
      // A completed output may have outlived a failed catalog write. Retry registration only.
      await beforeEffect();
      if (!access.files.stat(staged.outputFile) || !readShelfCopy(access.files, staged.outputFile).equals(Buffer.from(output))) throw error;
      return await commitSuccess(run, output, true);
    }
  } catch (error) {
    await beforeEffect();
    // The Host withheld the answer because the model or its connection was switched off or changed: also a withdrawal (C-09).
    if (error instanceof ActionError && error.code === "actions.configuration_changed") throw error;
    return await recordFailure(run, error);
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
  activeJobs.get(jobKey(access.root, jobId))?.abort(shelfErrors.cancelled("Shelf job cancelled", { key: "workbench.shelf.error.job-cancelled" }));
  return access.files.write((writer) => {
    control?.signal?.throwIfAborted();
    control?.assertCurrent?.();
    const catalog = access.from(writer);
    const live = catalog.jobs.find((entry) => entry.job_id === jobId);
    if (!live) throw shelfErrors.item_not_found("Shelf job not found", { key: "workbench.shelf.error.job-missing" });
    if (live.status !== "running") return live;
    const jobDir = safeShelfChild("jobs", live.job_id);
    const cancelled: ShelfJobRecord = { ...live, status: "cancelled", finished_at: now() };
    catalog.jobs = catalog.jobs.map((entry) => entry.job_id === jobId ? cancelled : entry);
    saveCatalog(writer, catalog);
    removeShelfTree(writer, jobDir);
    access.collectLocal(writer);
    return cancelled;
  });
}
