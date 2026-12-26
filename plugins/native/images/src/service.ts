import { randomUUID } from "node:crypto";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  PluginBackgroundClient,
  PluginDatabase,
  PluginDueClient,
  PluginDueOutcome,
  PluginExecutionControl,
  PluginImageGenerationClient,
  PluginImageModelSelection,
  PluginImageModelState,
  PluginOwnerFilesClient,
  PluginSyncClient,
  PluginSyncContext,
  PluginUiClient,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { createExecutionLifetime, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import type { ImageGenerateInput } from "./actions.js";
import { IMAGE_JOB_TOPICS } from "./constants.js";
import { IMAGES_PLUGIN_ID, imageJobFailure, type GeneratedImage, type ImageJob, type ImageJobFailure, type ImageModel } from "./contract.js";
import { IMAGES_ASSETS } from "./declarations.js";
import { checkedImage, generateProviderImages, imagesErrors, isImagesFailure } from "./providers.js";
import { imageExtensions, pictureId, readPortableImage } from "./replication.js";
import { INTERRUPTED, ImagesStore } from "./store.js";

export type ImagesControl = Omit<PluginExecutionControl, "project_id">;

/**
 * How long a generation may be under way before the platform wakes Images in its partition to settle it (batch 108): a job whose process
 * stopped, or whose partition went to sleep, is marked interrupted then, and the person is told, without any other plugin or partition waking.
 */
export const IMAGES_JOB_DEADLINE_MS = 30 * 60_000;
const dueKey = (id: string) => `job:${id}`;

// A replacement activation can reclaim this directory while a prior job is committing its file references.
const staging = new Set<string>();

export interface ImagesServiceOptions {
  /** The partition this instance serves: its library holds only that partition's jobs. */
  projectId: string;
  sync?: PluginSyncContext;
  syncClient?: PluginSyncClient;
  database: PluginDatabase;
  /** This partition's due entries: one per generation under way. */
  due?: PluginDueClient;
  files: PluginOwnerFilesClient;
  imageGeneration: PluginImageGenerationClient;
  background: PluginBackgroundClient;
  ui?: Pick<PluginUiClient, "invalidate">;
}

interface JobRun extends Pick<ImagesServiceOptions, "files" | "imageGeneration"> {
  job: ImageJob;
  staging: Set<string>;
  model: PluginImageModelSelection;
  /** Where that model stood when the job started. */
  started: PluginImageModelState;
  control: ImagesControl;
  current(): void;
  read(): ImageJob;
  write<T>(control: ImagesControl, apply: (store: ImagesStore) => T): Promise<T>;
}

const BLANK_FIELD_ERRORS = {
  size: "images.error.size-blank",
  aspect_ratio: "images.error.ratio-blank",
  description: "images.error.description-blank",
  project: "images.error.project-blank",
} as const;

function textField(value: unknown, field: keyof typeof BLANK_FIELD_ERRORS): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw imagesErrors.invalid(`Blank image job field: ${field}`, { key: BLANK_FIELD_ERRORS[field] });
  return text;
}

const optionalText = (value: string | undefined, field: "size" | "aspect_ratio"): string =>
  value === undefined || value === "" ? "" : textField(value, field);

function assertOpen(closed: boolean): void {
  if (closed) throw imagesErrors.closed("Images service has stopped", { key: "common.error.unavailable" });
}

function requirePartition(expected: string, value: unknown): string {
  const projectId = textField(value, "project");
  if (projectId !== expected) throw imagesErrors.not_found("Image job not found in this project", { key: "images.error.job-not-found" });
  return projectId;
}

function readAssetFile(files: PluginOwnerFilesClient, image: GeneratedImage) {
  const bytes = files.read(`${IMAGES_ASSETS}/${image.filename}`);
  if (!bytes) throw imagesErrors.not_found("Image file not found", { key: "images.error.file-missing" });
  return { bytes: Buffer.from(bytes), mime: image.mime_type, filename: image.filename };
}

function withInterruption(interruptions: Map<string, { projectId: string; at: string }>, job: ImageJob): ImageJob {
  const stopped = interruptions.get(job.id);
  return job.status === "running" && stopped ? { ...job, status: "interrupted", error: INTERRUPTED, finished_at: stopped.at } : job;
}

function failureReason(error: unknown): ImageJobFailure {
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "";
  if (error && typeof error === "object" && "kind" in error && error.kind === "timeout") return "timeout";
  if (code === "host.image_provider_failed") return "provider_failed";
  if (code === "host.image_runtime_unavailable") return "runtime_unavailable";
  if (code === "host.image_model_changed") return "connection_changed";
  if (isImagesFailure(error)) return imageJobFailure(code.slice("images.".length)) || "failed";
  return "failed";
}

async function runImageJob(run: JobRun): Promise<"recorded" | "interrupted"> {
  const { job, model, started, control } = run;
  const staged: string[] = [];
  let sent = false;
  const check = () => {
    control.signal?.throwIfAborted();
    requireSynchronous(control.assert_authority_current?.());
    run.current();
    if (run.read().status !== "running") throw imagesErrors.cancelled("Image job is no longer running", { key: "images.status.cancelled" });
    const state = run.imageGeneration.inspect(model);
    if (!started.authorization_id || state.authorization_id !== started.authorization_id) {
      throw imagesErrors.connection_changed("Image job authorization is no longer active", { key: "images.error.account-disconnected" });
    }
    // Before the vendor is asked, a changed service stops the job: nothing is paid yet and nothing is lost.
    if (!sent && state.revision !== started.revision) {
      throw imagesErrors.connection_changed("Image model changed before dispatch", { key: "images.failure.connection_changed" });
    }
  };
  const lifetime = createExecutionLifetime({ signal: control.signal, monitor: { intervalMs: 200, check } });
  const guarded: PluginExecutionControl = {
    ...control,
    signal: lifetime.signal,
    assert_authority_current: () => { lifetime.assertActive(); check(); },
    beforeEffect: async () => { lifetime.assertActive(); check(); await control.beforeEffect(); lifetime.assertActive(); check(); },
  };
  try {
    check();
    const images = await generateProviderImages(
      {
        model, expected_revision: started.revision, prompt: job.prompt,
        ...(job.size ? { size: job.size } : {}), ...(job.aspect_ratio ? { aspect_ratio: job.aspect_ratio } : {}),
      },
      lifetime.signal,
      async (request, signal) => {
        check();
        sent = true;
        return (await run.imageGeneration.generate(request, { signal })).images;
      },
    );
    await guarded.beforeEffect();
    const saved: GeneratedImage[] = [];
    await run.files.write(writer => {
      for (const image of images) {
        const id = randomUUID(), filename = `${id}.${imageExtensions[image.mime]}`;
        requireSynchronous(guarded.assert_authority_current?.());
        staged.push(filename);
        run.staging.add(filename);
        writer.writeFile(`${IMAGES_ASSETS}/${filename}`, image.bytes, "create");
        saved.push({ id, filename, mime_type: image.mime, byte_length: image.bytes.length });
      }
    });
    await run.write(guarded, store => store.finish(job.id, "succeeded", saved, ""));
  } catch (error) {
    // Revocation or cancellation also disallows writing a failure for the old run.
    try { await guarded.beforeEffect(); } catch { return "interrupted"; }
    await run.write(guarded, store => store.finish(job.id, "failed", [], failureReason(error)));
  } finally {
    for (const filename of staged) run.staging.delete(filename);
    lifetime.dispose();
  }
  // Unreferenced files from a partial write are reclaimed during the next authorized plugin start.
  return "recorded";
}

function invalidateJobs(ui: Pick<PluginUiClient, "invalidate"> | undefined, closed: boolean, ids: readonly string[], control: ImagesControl): void {
  if (ids.length && !closed && !control.signal?.aborted) {
    try { ui?.invalidate({ topics: IMAGE_JOB_TOPICS, subjects: ids.map(id => ({ kind: "image_job", id })) }); }
    catch { /* The view's authority may end after commit. The committed job still belongs to the caller. */ }
  }
}

async function writeJobs<T>(
  options: ImagesServiceOptions,
  isClosed: () => boolean,
  control: ImagesControl,
  apply: (store: ImagesStore) => T,
): Promise<T> {
  const changedJobs: string[] = [];
  const result = await options.database.transaction(transaction => {
    assertOpen(isClosed());
    control.signal?.throwIfAborted();
    requireSynchronous(control.assert_authority_current?.());
    return apply(new ImagesStore(transaction, options.projectId, options.syncClient, changedJobs));
  }, { before: () => control.beforeEffect() });
  invalidateJobs(options.ui, isClosed(), changedJobs, control);
  return result;
}

async function writeJobsWithRecovery<T>(
  options: ImagesServiceOptions,
  isClosed: () => boolean,
  interruptions: Map<string, { projectId: string; at: string }>,
  projectId: string,
  control: ImagesControl,
  apply: (store: ImagesStore) => T,
): Promise<T> {
  const stopped = [...interruptions].filter(([, entry]) => entry.projectId === projectId);
  const result = await writeJobs(options, isClosed, control, store => {
    for (const [id, entry] of stopped) store.finish(id, "interrupted", [], INTERRUPTED, entry.at);
    return apply(store);
  });
  for (const [id] of stopped) interruptions.delete(id);
  return result;
}

export class ImagesService {
  private readonly store: ImagesStore;
  private readonly active = new Map<string, AbortController>();
  private readonly interruptions = new Map<string, { projectId: string; at: string }>();
  private closed = false;

  constructor(private readonly options: ImagesServiceOptions) {
    this.store = new ImagesStore({
      get: (sql, values) => options.database.get(sql, values),
      all: (sql, values) => options.database.all(sql, values),
      run: () => { throw imagesErrors.invalid("Cannot write through the image job reader", { key: "common.error.invalid" }); },
      savepoint: () => { throw imagesErrors.invalid("Cannot create a savepoint through the image job reader", { key: "common.error.invalid" }); },
    }, options.projectId);
  }

  /** Jobs a stopped process left running are interrupted; this is the plugin's own database and needs no file grant. */
  async recover(control: ImagesControl): Promise<void> {
    await writeJobs(this.options, () => this.closed, control, store => store.recoverInterrupted());
  }

  /** Tidying, not recovery: files no job refers to. A start whose installation cannot read and write the files skips it (the next one that can does it). */
  async reclaimAssets(control: ImagesControl): Promise<void> {
    const referenced = this.store.referencedFiles();
    const unreferenced = this.options.files.list(IMAGES_ASSETS).filter(entry => entry.kind === "file" && !referenced.has(entry.name)).map(entry => entry.name);
    if (unreferenced.length) {
      await this.options.files.write(writer => {
        requireSynchronous(control.assert_authority_current?.());
        const current = this.store.referencedFiles();
        for (const name of unreferenced) if (!staging.has(name) && !current.has(name)) writer.removeTree(`${IMAGES_ASSETS}/${name}`);
      });
    }
  }

  listModels(): readonly ImageModel[] {
    assertOpen(this.closed);
    return this.options.imageGeneration.models();
  }

  canStartOrReplay(projectId: string | null | undefined): boolean {
    return this.listModels().some(model => model.available) || (projectId === this.options.projectId && this.store.hasJobs());
  }

  listJobs(projectId: string): ImageJob[] {
    assertOpen(this.closed);
    requirePartition(this.options.projectId, projectId);
    return this.store.listJobs().map(job => withInterruption(this.interruptions, job));
  }

  historyPage(projectId: string, request: PageRequest): Page<ImageJob> {
    assertOpen(this.closed);
    requirePartition(this.options.projectId, projectId);
    const page = this.store.historyPage(request);
    return { ...page, items: page.items.map(job => withInterruption(this.interruptions, job)) };
  }

  getJob(projectId: string, id: string): ImageJob {
    assertOpen(this.closed);
    requirePartition(this.options.projectId, projectId);
    return withInterruption(this.interruptions, this.store.getJob(id));
  }

  async deleteJob(projectId: string, id: string, control: ImagesControl): Promise<void> {
    requirePartition(this.options.projectId, projectId);
    const stored = this.store.getJob(id);
    if (stored.status === "running" && this.interruptions.has(stored.id)) {
      await writeJobsWithRecovery(this.options, () => this.closed, this.interruptions, stored.project_id, control, () => undefined);
    }
    const snapshot = this.getJob(projectId, id), sync = this.options.sync;
    const retained = sync ? {
      spaceId: sync.spaceId, job: snapshot, authorize: () => sync.assertActive(),
      images: snapshot.images.map(image => readPortableImage(this.options.files, image, {
        checkName: false, missingMessage: "Cannot retain original image for deletion", missingOriginal: true,
      })),
    } : undefined;
    const job = await writeJobs(this.options, () => this.closed, control, store => store.deleteJob(snapshot.id, retained));
    // With its time goes what that time told. The record is deleted, and its files go, also when that does not work.
    try { this.options.due?.cancel(dueKey(job.id)); } catch { /* What was told stays until it is seen. */ }
    if (job.images.length) {
      try {
        await this.options.files.write(writer => {
          requireSynchronous(control.assert_authority_current?.());
          const referenced = this.store.referencedFiles();
          for (const image of job.images) if (!referenced.has(image.filename)) writer.removeTree(`${IMAGES_ASSETS}/${image.filename}`);
        });
      } catch (error) {
        // The row is already gone. A failed command will not deliver its metadata's invalidation.
        invalidateJobs(this.options.ui, this.closed, [job.id], control);
        throw error;
      }
    }
  }

  async start(projectId: string, input: ImageGenerateInput, control: ImagesControl): Promise<ImageJob> {
    assertOpen(this.closed);
    const projectIdValue = requirePartition(this.options.projectId, projectId), requestId = input.request_id.trim();
    const normalized = {
      model: input.model ?? null, prompt: input.prompt.trim(),
      size: optionalText(input.size, "size"), aspect_ratio: optionalText(input.aspect_ratio, "aspect_ratio"),
    };
    const inputHash = sha256Json(normalized);
    const existing = this.store.findRequest(requestId, inputHash);
    if (existing) return withInterruption(this.interruptions, existing);
    const { model: named } = input, models = this.listModels();
    const model = models.find(item => named ? item.provider_id === named.provider_id && item.model_id === named.model_id : item.is_default);
    if (!model) throw named ? imagesErrors.not_found("Selected image model not found", { key: "images.service.unavailable" })
      : imagesErrors.model_unavailable("No image model can be used", { key: "images.error.service-required" });
    const selection = { provider_id: model.provider_id, model_id: model.model_id }, started = this.options.imageGeneration.inspect(selection);
    if (!started.available) throw imagesErrors.model_unavailable("Selected image model is unavailable", { key: "images.error.connection-unavailable" });
    if (model.api_format === "gemini-images" ? normalized.size : normalized.aspect_ratio) {
      throw imagesErrors.invalid("Image dimensions do not match the model's protocol", { key: "images.error.dimensions" });
    }
    const job: ImageJob = {
      id: randomUUID(), project_id: projectIdValue, request_id: requestId, connection_id: model.provider_id,
      connection_name: model.provider_name, api_format: model.api_format, model: model.model_id, prompt: normalized.prompt,
      size: normalized.size, aspect_ratio: normalized.aspect_ratio, status: "running", images: [], error: "",
      created_at: new Date().toISOString(), finished_at: null,
    };
    const controller = new AbortController();
    // Registered before the first await: closing the service also cancels jobs still being admitted.
    this.active.set(job.id, controller);
    let admit!: (accepted: boolean) => void;
    const admitted = new Promise<boolean>(resolve => { admit = resolve; });
    const open = () => { controller.signal.throwIfAborted(); assertOpen(this.closed); };
    let recorded = false;
    try {
      const execution = await this.options.background.start(async background => {
        if (!await admitted) return;
        const outcome = await runImageJob({
          staging, files: this.options.files, imageGeneration: this.options.imageGeneration, job, model: selection, started,
          control: background, current: open,
          read: () => this.store.getJob(job.id), write: (check, apply) => writeJobs(this.options, () => this.closed, check, apply),
        });
        recorded = outcome === "recorded";
      }, { signal: controller.signal });
      void execution.result.catch(() => { controller.abort(); }).finally(async () => {
        if (await admitted && !recorded && !this.closed) this.interruptions.set(job.id, { projectId: job.project_id, at: new Date().toISOString() });
        this.active.delete(job.id);
      });
      const duplicate = await writeJobsWithRecovery(this.options, () => this.closed, this.interruptions, projectIdValue, control, store => {
        open();
        if (this.options.imageGeneration.inspect(selection).revision !== started.revision) throw imagesErrors.connection_changed("Image model changed before admission", { key: "images.failure.connection_changed" });
        return store.insertJob(job, inputHash, [...this.active.keys()]);
      });
      admit(!duplicate);
      if (duplicate) { execution.cancel(); return withInterruption(this.interruptions, duplicate); }
      this.options.due?.register({ entry_key: dueKey(job.id), due_at: new Date(Date.parse(job.created_at) + IMAGES_JOB_DEADLINE_MS).toISOString() });
      void execution.result.finally(() => { if (recorded && !this.closed) try { this.options.due?.cancel(dueKey(job.id)); } catch { /* The deadline settles it instead. */ } }).catch(() => {});
      return job;
    } catch (error) {
      admit(false); controller.abort(); this.active.delete(job.id); throw error;
    }
  }

  async cancel(projectId: string, id: string, control: ImagesControl): Promise<ImageJob> {
    const job = this.getJob(projectId, id);
    if (job.status === "running") {
      await writeJobs(this.options, () => this.closed, control, store => store.finish(job.id, "cancelled", [], ""));
      this.active.get(job.id)?.abort();
    }
    if (this.getJob(job.project_id, job.id).status === "cancelled") this.options.due?.cancel(dueKey(job.id));
    return this.getJob(job.project_id, job.id);
  }

  readImage(projectId: string, jobId: string, imageId: string): { bytes: Buffer; mime: GeneratedImage["mime_type"]; filename: string } {
    const image = this.getJob(projectId, jobId).images.find(item => item.id === imageId);
    if (!image) throw imagesErrors.not_found("Image not found in job", { key: "images.error.image-not-found" });
    return readAssetFile(this.options.files, image);
  }

  /** Resolve an owner subject, never a caller-supplied filename. */
  picture(projectId: string, id: string) {
    const job = this.getJob(projectId, id.split("/", 1)[0]!);
    const image = job.images.find(item => pictureId(job, item) === id);
    if (!image) throw imagesErrors.not_found("Image subject not found in job", { key: "images.error.image-not-found" });
    const file = readAssetFile(this.options.files, image);
    if (file.bytes.length !== image.byte_length) throw imagesErrors.invalid_image("Stored image length does not match the record", { key: "common.error.upstream" });
    return { ...checkedImage(file.bytes, file.mime), job, image };
  }

  saveRecipe(id: string, recipe: Pick<ImageJob, "prompt" | "size" | "aspect_ratio">, control: ImagesControl) {
    return writeJobs(this.options, () => this.closed, control, store => store.saveCopy(id, recipe));
  }

  savePicture(id: string, picture: ReturnType<typeof checkedImage>, control: ImagesControl) {
    // One file for the winning insert. The writer and the database both recheck the original caller.
    return this.options.files.write(async writer => {
      let created: string | undefined;
      try {
        return await writeJobs(this.options, () => this.closed, control, store => store.saveCopy(id, { prompt: "", size: "", aspect_ratio: "" }, () => {
          const imageId = randomUUID(), filename = `${imageId}.${imageExtensions[picture.mime]}`;
          const path = `${IMAGES_ASSETS}/${filename}`;
          writer.writeFile(path, picture.bytes, "create");
          created = path;
          return { id: imageId, filename, mime_type: picture.mime, byte_length: picture.bytes.length };
        }));
      } catch (error) {
        if (created) try { writer.removeTree(created); } catch { /* After revocation only the next authorized start may reclaim it. */ }
        throw error;
      }
    });
  }

  editCopy(id: string, prompt: string, control: ImagesControl) {
    return writeJobs(this.options, () => this.closed, control, store => store.editCopy(id, textField(prompt, "description")));
  }

  async due(entryKey: string, control: ImagesControl): Promise<PluginDueOutcome> {
    if (!entryKey.startsWith("job:")) return {};
    const id = entryKey.slice("job:".length), row = this.store.findJob(id);
    if (!row || (row.status !== "running" && row.status !== "interrupted")) return {};
    if (this.active.has(id)) {
      this.options.due?.register({ entry_key: entryKey, due_at: new Date(Date.now() + IMAGES_JOB_DEADLINE_MS).toISOString() });
      return {};
    }
    if (row.status === "running") await writeJobs(this.options, () => this.closed, control, store => store.finish(id, "interrupted", [], INTERRUPTED));
    return { reminder: { channel_id: "unfinished", title: row.prompt, interrupted: true, open: { surface: IMAGES_PLUGIN_ID, id } } };
  }

  close(): void { this.closed = true; for (const controller of this.active.values()) controller.abort(); this.active.clear(); }
}
