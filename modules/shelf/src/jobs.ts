import type {
  ShelfAiPorts,
  ShelfExecutionControl,
  ShelfItemRecord,
  ShelfJobOutcome,
  ShelfJobRecord,
  ShelfMaterialPorts,
  ShelfRecipeId,
  ShelfRunJobInput,
} from "./contract.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginOwnerFilesWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { now, publicItem, saveCatalog, sha256, type CatalogFile, type ShelfCatalogAccess, type StoredItem } from "./catalog.js";
import { newId } from "./ids.js";
import { assertOriginsUntouched, contentHash } from "./copy-checks.js";
import { appendEvent, removeShelfTree, safeShelfChild } from "./copy-tree.js";
import { beforeShelfEffect } from "./effect.js";
import { isShelfFailure, readShelfCopy, shelfErrors, type ShelfFailure } from "./errors.js";
import { diskName, previewFor, resultKind, resultMime, uniqueTitle } from "./item-names.js";
import { activeJobs, jobKey } from "./job-registry.js";
import {
  assertStagedCopy,
  extractLocally,
  planJob,
  stageJob,
  type JobOutcomeState,
  type JobPlan,
  type StagedJob,
} from "./job-steps.js";

type RunLifetime = ReturnType<typeof createExecutionLifetime>;

/** What a run carries from its first write to its last: the plan, the staged copy, what it has learned and the withdrawal check it repeats. */
interface RunContext {
  plan: JobPlan;
  staged: StagedJob;
  lifetime: RunLifetime;
  state: JobOutcomeState;
  beforeEffect: () => Promise<void>;
  assertCurrent?: () => void;
}

/** A run of a recipe over selected materials, and the stop for a run another request started. */
export class ShelfJobs {
  constructor(private readonly access: ShelfCatalogAccess, private readonly materials: ShelfMaterialPorts, private readonly ai?: ShelfAiPorts) {}

  private get files() { return this.access.files; }

  /**
   * DropAgent `JobService.start`: check the originals once, copy the selected materials into read-only `input/`,
   * call the shared AI port (or on-device extractor) on the copy and collect one deliverable.
   */
  async runJob(input: ShelfRunJobInput, control?: ShelfExecutionControl): Promise<ShelfJobOutcome> {
    await beforeShelfEffect(control);
    const plan = planJob(input, this.access, { materials: this.materials, ai: this.ai });
    // The content is checked once, before the run starts: the original, then the shelf copy it is staged from.
    await assertOriginsUntouched(this.materials, plan.items, control?.signal);
    const copyHashes = new Map<string, string>();
    for (const item of plan.items) copyHashes.set(item.item_id, contentHash(this.files, item));

    // C-09: re-verify authority after async original checks before staging files and catalog rows.
    await beforeShelfEffect(control);
    const staged = await stageJob(this.access, plan, newId("job"), control);
    const controller = new AbortController(), key = jobKey(this.access.root, staged.jobId);
    // No run-wide timer: extraction has its own limit, the model call runs until it answers, and the person can cancel at any time.
    const lifetime = createExecutionLifetime({ signal: control?.signal ? AbortSignal.any([control.signal, controller.signal]) : controller.signal });
    activeJobs.set(key, controller);
    const state: JobOutcomeState = {};
    // Only what withdraws the run stops it (C-09): the caller's signal and grant, and the row another request may have cancelled.
    const beforeEffect = async () => {
      await lifetime.wait(Promise.resolve(control?.beforeEffect?.()));
      lifetime.assertActive();
      control?.assertCurrent?.();
      assertRunning(this.access.read(), staged.jobId);
    };
    const run: RunContext = { plan, staged, lifetime, state, beforeEffect, assertCurrent: control?.assertCurrent };
    try {
      await beforeEffect();
      assertStagedCopy(this.files, plan, staged, copyHashes);
      const output = plan.spec.requires_agent ? await this.generate(run) : await extractLocally(this.access, this.materials, plan, staged, lifetime, beforeEffect);
      try {
        return await this.commitSuccess(run, output);
      } catch (error) {
        // A completed output may have outlived a failed catalog write. Retry registration only.
        await beforeEffect();
        if (!this.files.stat(staged.outputFile) || !readShelfCopy(this.files, staged.outputFile).equals(Buffer.from(output))) throw error;
        return await this.commitSuccess(run, output, true);
      }
    } catch (error) {
      // A withdrawal writes nothing; anything else is a failure the shelf keeps a row for.
      await beforeEffect();
      // The Host withheld the answer because the model or its connection was switched off or changed: also a withdrawal (C-09).
      if (error instanceof ActionError && error.code === "actions.configuration_changed") throw error;
      return await this.recordFailure(run, error);
    } finally {
      activeJobs.delete(key);
      lifetime.dispose();
    }
  }

  /** The model path: the shared AI port reads the frozen copies and returns one deliverable. */
  private async generate(run: RunContext): Promise<string> {
    const { plan, staged, lifetime, state, beforeEffect } = run;
    const result = await lifetime.wait(this.ai!.generate({ recipe: plan.spec.recipe as Exclude<ShelfRecipeId, "extract_text">,
      option_id: plan.optionId, ...(plan.shortcut ? { shortcut_prompt: plan.shortcut.prompt } : {}), selection: plan.ai.selected!, files: this.files, root: staged.inputRoot,
      sources: plan.items.map((item, index) => ({ relative_path: staged.workNames[index], name: item.name, kind: item.kind, mime: item.mime })),
    }, { signal: lifetime.signal, beforeEffect }));
    // The answer is paid for: settings or materials that changed meanwhile do not discard it (SLIM-10), only a withdrawal does.
    state.execution = result.execution;
    state.coverage = result.coverage;
    await beforeEffect();
    return result.text;
  }

  /** Output, result and the finished row are one write, checked again inside it: a write waits its turn, so a cancel may land first. */
  private commitSuccess(run: RunContext, output: string, reuse = false): Promise<ShelfJobOutcome> {
    const { plan, staged, lifetime, state } = run;
    return this.files.write((writer) => {
      lifetime.assertActive();
      run.assertCurrent?.();
      const catalog = this.access.from(writer);
      assertRunning(catalog, staged.jobId);
      if (!reuse) {
        writer.replaceFileAtomic(staged.outputFile, Buffer.from(output));
        appendEvent(writer, staged.jobRoot, tryUiText("shelf.jobs.event-wrote-output") ?? "Wrote output/");
      } else if (!readShelfCopy(writer, staged.outputFile).equals(Buffer.from(output))) {
        throw shelfErrors.hash_changed("Output changed before registration", { key: "workbench.shelf.error.output-changed" });
      }
      const result = this.fileResult(writer, catalog, { outputFile: staged.outputFile, outputName: staged.outputName, jobId: staged.jobId,
        sourceItemIds: plan.items.map((item) => item.item_id), status: "done", coverage: state.coverage });
      const finished: ShelfJobRecord = {
        ...staged.running,
        ...(state.execution ? { execution: state.execution } : {}),
        ...(state.coverage?.length ? { material_coverage: state.coverage } : {}),
        status: "succeeded",
        result_item_id: result.item_id,
        finished_at: now(),
      };
      catalog.jobs = catalog.jobs.map((job) => job.job_id === staged.jobId ? finished : job);
      saveCatalog(writer, catalog);
      return { job: finished, result, origin_hash: plan.items[0].origin_hash };
    });
  }

  /**
   * A cancel leaves the shelf as it was; a failure leaves a row saying why, in the same write as the closed job. The caller has
   * already checked the run was not withdrawn; the write only checks that no other request closed the row meanwhile.
   */
  private async recordFailure(run: RunContext, error: unknown): Promise<never> {
    const { plan, staged, state } = run;
    // Keep the job's public refusal and the cause filed with the result distinct. A model refusal keeps its settings action.
    const refusal = isShelfFailure(error) || (error instanceof ActionError && (error.code === "actions.model_required" || error.code === "actions.configuration_unavailable"))
      ? error : shelfErrors.job_failed("Shelf job failed", { key: "shelf.panes.the-job-failed" });
    const failure: ShelfFailure = error instanceof ActionError ? error : refusal;
    const cancelled = failure.code === "shelf.cancelled";
    const reason = { code: failure.code, text_key: failure.text_key, text_args: failure.text_args };
    const execution = failure.execution ?? state.execution;
    const closed: ShelfJobRecord = {
      ...staged.running,
      ...(execution ? { execution } : {}),
      status: cancelled ? "cancelled" : "failed",
      error: cancelled ? null : reason,
      finished_at: now(),
    };
    await this.files.write((writer) => {
      run.lifetime.assertActive();
      run.assertCurrent?.();
      const catalog = this.access.from(writer);
      assertRunning(catalog, staged.jobId);
      const jobDir = cancelled ? safeShelfChild("jobs", staged.jobId) : null;
      catalog.jobs = catalog.jobs.map((job) => job.job_id === staged.jobId ? closed : job);
      if (!cancelled) this.fileResult(writer, catalog, { outputFile: null, outputName: staged.outputName, jobId: staged.jobId, sourceItemIds: plan.items.map((item) => item.item_id), status: "failed", failureReason: reason });
      saveCatalog(writer, catalog);
      if (jobDir) {
        removeShelfTree(writer, jobDir);
        this.access.collectLocal(writer);
      }
    });
    throw refusal;
  }

  /**
   * The deliverable becomes a shelf copy of its own, so results survive job
   * cleanup. An authorized failure files its reason, without exposing an invalid partial result. The caller saves `catalog`.
   */
  private fileResult(writer: PluginOwnerFilesWriter, catalog: CatalogFile, options: {
    outputFile: string | null;
    outputName: string;
    jobId: string;
    sourceItemIds: readonly string[];
    status: "done" | "failed";
    failureReason?: ShelfJobRecord["error"];
    coverage?: readonly string[];
  }): ShelfItemRecord {
    const taken = catalog.items.filter((item) => item.group === "result").map((item) => item.name);
    const name = uniqueTitle(options.outputName, taken);
    const resultId = newId("item");
    const kind = resultKind(name);
    let relative = "";
    let bytes: Buffer | null = null;
    if (options.outputFile && writer.stat(options.outputFile)) {
      relative = `files/${resultId}/${diskName(name)}`;
      writer.copyFile(options.outputFile, relative);
      bytes = readShelfCopy(writer, relative);
    }
    const result: StoredItem = {
      item_id: resultId,
      group: "result",
      kind,
      name,
      relative_path: relative,
      mime: resultMime(name),
      size_bytes: bytes?.byteLength ?? 0,
      origin_hash: bytes ? sha256(bytes) : "",
      copy_hash: bytes ? sha256(bytes) : "",
      origin_realpath: null,
      hidden: false,
      created_at: now(),
      source_item_id: options.sourceItemIds[0] ?? null,
      source_item_ids: [...options.sourceItemIds],
      job_id: options.jobId,
      preview_text: bytes ? previewFor(kind, bytes) : null,
      children: [],
      status: options.status,
      failure_reason: options.failureReason ?? null,
      ...(options.coverage?.length ? { material_coverage: options.coverage } : {}),
    };
    catalog.items.unshift(result);
    return publicItem(result);
  }

  /** Stop a run from another request; the materials stay, no result is filed. */
  async cancelJob(jobId: string, control?: ShelfExecutionControl): Promise<ShelfJobRecord> {
    await beforeShelfEffect(control);
    const job = this.access.read().jobs.find((entry) => entry.job_id === jobId);
    if (!job) throw shelfErrors.item_not_found("Shelf job not found", { key: "workbench.shelf.error.job-missing" });
    if (job.status !== "running") return job;
    activeJobs.get(jobKey(this.access.root, jobId))?.abort(shelfErrors.cancelled("Shelf job cancelled", { key: "workbench.shelf.error.job-cancelled" }));
    // Decided on the row the write finds: a run that finished in the meantime keeps its own record.
    return this.files.write((writer) => {
      control?.signal?.throwIfAborted();
      control?.assertCurrent?.();
      const catalog = this.access.from(writer);
      const live = catalog.jobs.find((entry) => entry.job_id === jobId);
      if (!live) throw shelfErrors.item_not_found("Shelf job not found", { key: "workbench.shelf.error.job-missing" });
      if (live.status !== "running") return live;
      const jobDir = safeShelfChild("jobs", live.job_id);
      const cancelled: ShelfJobRecord = { ...live, status: "cancelled", finished_at: now() };
      catalog.jobs = catalog.jobs.map((entry) => entry.job_id === jobId ? cancelled : entry);
      saveCatalog(writer, catalog);
      removeShelfTree(writer, jobDir);
      this.access.collectLocal(writer);
      return cancelled;
    });
  }
}

/** Another request (a cancel) may have closed the row; a closed run writes nothing more. */
function assertRunning(catalog: Pick<CatalogFile, "jobs">, jobId: string): void {
  if (catalog.jobs.find((job) => job.job_id === jobId)?.status !== "running") throw shelfErrors.cancelled("Shelf job cancelled", { key: "workbench.shelf.error.job-cancelled" });
}
