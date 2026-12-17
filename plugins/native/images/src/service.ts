import { IMAGES_PLUGIN_ID } from "./contract.js";
import type { ImageConnectionInput, ImageGenerateInput } from "./action-schema.js";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { imageExtensions, pictureId, portableImageBytes } from "./portable-record.js";
import { createHash, randomUUID } from "node:crypto";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabase, PluginExecutionControl, PluginOwnerFilesClient, PluginImageGenerationClient, PluginBackgroundClient, PluginDueClient, PluginDueOutcome, PluginSyncContext, PluginSyncClient, PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { GeneratedImage, ImageConnection, ImageJob } from "./contract.js";
import { imagesErrors } from "./error.js";
import { checkedImage, normalizeImageBaseUrl } from "./providers.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ImagesStore, INTERRUPTED, pageCursor, pagePosition } from "./store.js";
import type { ImagesConnectionChanges, ImagesConnections, StoredConnection } from "./connections.js";
import { runImageJob } from "./service-job.js";
import { IMAGES_ASSETS } from "./owner-files.js";
import { IMAGES_PAGE_SIZE } from "./limits.js";
import { IMAGE_JOB_TOPICS } from "./refresh.js";

export type ImagesControl = Omit<PluginExecutionControl, "project_id">;

/**
 * How long a generation may be under way before the platform wakes Images in its partition to settle it (batch 108): a job whose process
 * stopped, or whose partition went to sleep, is marked interrupted then, and the person is told, without any other plugin or partition waking.
 */
export const IMAGES_JOB_DEADLINE_MS = 30 * 60_000;
const dueKey = (id: string) => `job:${id}`;

// A service and its account slot belong to one Home installation. Only simultaneous edits share this guard.
const changingConnections = new Set<string>();

export interface ImagesServiceOptions {
  installationGeneration: string;
  /** The partition this instance serves: its library holds only that partition's jobs. */
  projectId: string;
  sync?:PluginSyncContext;
  syncClient?:PluginSyncClient;
  database: PluginDatabase;
  /** The person's image services (`person_settings`), shared by every partition. */
  connections: ImagesConnections;
  /** This partition's due entries: one per generation under way. */
  due?: PluginDueClient;
  files: PluginOwnerFilesClient;
  imageGeneration: PluginImageGenerationClient;
  background: PluginBackgroundClient;
  ui?: Pick<PluginUiClient, "invalidate">;
}

// A replacement activation can reclaim this directory while a prior job is committing its file references.
const staging = new Set<string>();

export class ImagesService {
  private readonly store: ImagesStore;
  private readonly active = new Map<string, AbortController>();
  private readonly interruptions = new Map<string, { projectId: string; at: string }>();
  private closed = false;

  constructor(private readonly options: ImagesServiceOptions) {
    this.store = new ImagesStore({ get: (sql, values) => options.database.get(sql, values), all: (sql, values) => options.database.all(sql, values),
      run: () => { throw imagesErrors.invalid("Cannot write through the image job reader", { key: "common.error.invalid" }); },
      savepoint: () => { throw imagesErrors.invalid("Cannot create a savepoint through the image job reader", { key: "common.error.invalid" }); } }, options.projectId);
  }

  /** Jobs a stopped process left running are interrupted; this is the plugin's own database and needs no file grant. */
  async recover(control: ImagesControl): Promise<void> {
    await this.write(control, store => store.recoverInterrupted());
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

  listConnections(): ImageConnection[] {
    this.assertOpen();
    return this.options.connections.list().map(connection => this.publicConnection(connection));
  }

  connectionPage({ cursor, page_size = IMAGES_PAGE_SIZE }: PageRequest): Page<ImageConnection> {
    this.assertOpen();
    const compare = (left: Pick<StoredConnection, "created_at" | "id">, right: typeof left) => {
      if (left.created_at !== right.created_at) return left.created_at < right.created_at ? -1 : 1;
      return left.id === right.id ? 0 : left.id < right.id ? -1 : 1;
    };
    let remaining = this.options.connections.list();
    if (cursor != null) {
      const [created_at, id] = pagePosition(cursor);
      const position = { created_at, id };
      remaining = remaining.filter(row => compare(row, position) > 0);
    }
    remaining.sort(compare);
    const items = remaining.slice(0, page_size).map(row => this.publicConnection(row));
    const last = items.at(-1);
    return { items, next_cursor: last && remaining.length > items.length ? pageCursor(last) : null };
  }

  canStartOrReplay(projectId: string | null | undefined): boolean {
    this.assertOpen();
    return this.options.connections.tryList().some(connection => !connection.deleting && this.publicConnection(connection).available)
      || (projectId === this.options.projectId && this.store.hasJobs());
  }

  /**
   * The service's protocol, address and model. The account is not Images' to choose: the person connects one on the platform's connection
   * card, which pins it to this service's address (`host.connectionNeed`); a service saved without one is unavailable until then.
   * Creating a new paid image-generation service endpoint or changing a saved service's address is the person's own act only (user decision 108 / A2 U-03):
   * without `changesAddress` it is refused before anything is written. The services are the person's settings, so another caller is already refused at their first read (S-person-settings-private).
   */
  async saveConnection(input: ImageConnectionInput, control: ImagesControl, may: { readonly changesAddress: boolean } = { changesAddress: false }): Promise<ImageConnection> {
    this.assertOpen();
    if (input.id !== undefined && input.create_id !== undefined) {
      throw imagesErrors.invalid("Image service update cannot include create_id", { key: "common.error.invalid" });
    }
    const id = input.id ?? input.create_id ?? randomUUID();
    return this.changeConnection(id, async () => {
      const previous = this.options.connections.get(id, true);
      if (input.id !== undefined && !previous) throw imagesErrors.not_found("Image service to update not found", { key: "images.error.service-not-found" });
      if (previous?.deleting) throw imagesErrors.connection_pending("Cannot update an image service pending deletion", { key: "images.service.delete-pending" });
      const now = new Date().toISOString();
      const connection: StoredConnection = { id, name: input.name.trim(), api_format: input.api_format,
        base_url: normalizeImageBaseUrl(input.base_url), model: input.model.trim(),
        created_at: previous?.created_at ?? now, updated_at: now };
      if (input.id === undefined && previous) {
        if (previous.name !== connection.name || previous.model !== connection.model || previous.base_url !== connection.base_url
          || previous.api_format !== connection.api_format) throw imagesErrors.request_conflict("Image service creation ID reused with different settings", { key: "images.error.service-conflict" });
        return this.publicConnection(previous);
      }
      if (!may.changesAddress && (!previous || previous.base_url !== connection.base_url)) {
        throw imagesErrors.address_person_only(previous ? "Only a person can change an image service URL" : "Only a person can create an image service",
          { key: previous ? "images.error.service-address-person-only" : "images.error.service-create-person-only" });
      }
      await this.settle(control, connections => connections.save(connection));
      return this.publicConnection(connection);
    });
  }

  async deleteConnection(key: string, control: ImagesControl): Promise<void> {
    return this.changeConnection(key, async () => {
      const existing = this.options.connections.get(key, true);
      if (!existing) throw imagesErrors.not_found("Image service to delete not found", { key: "images.error.service-not-found" });
      await this.settle(control, connections => connections.planDelete(key));
      try {
        const bound = this.options.imageGeneration.inspect({ slot_id: key, base_url: existing.base_url });
        if (bound.connection_id) await this.options.imageGeneration.unbind(key);
        await this.settle(control, connections => connections.delete(key));
      } catch {
        control.signal?.throwIfAborted();
        requireSynchronous(control.assert_authority_current?.());
        throw imagesErrors.connection_pending("Image service deletion did not finish", { key: "images.service.delete-pending" }, { service_id: key });
      }
    });
  }

  private async changeConnection<T>(id: string, change: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([this.options.installationGeneration, id]);
    if (changingConnections.has(key)) throw imagesErrors.connection_changed("Another image service change is in progress", { key: "images.error.service-changing" });
    changingConnections.add(key);
    try { return await change(); } finally { changingConnections.delete(key); }
  }

  private executionState(job: ImageJob): ImageJob {
    const stopped = this.interruptions.get(job.id);
    return job.status === "running" && stopped ? { ...job, status: "interrupted", error: INTERRUPTED, finished_at: stopped.at } : job;
  }

  listJobs(projectId: string): ImageJob[] { this.assertOpen(); this.partition(projectId); return this.store.listJobs().map(job => this.executionState(job)); }
  historyPage(projectId: string, request: PageRequest): Page<ImageJob> {
    this.assertOpen();
    this.partition(projectId);
    const page = this.store.historyPage(request);
    return { ...page, items: page.items.map(job => this.executionState(job)) };
  }
  getJob(projectId: string, id: string): ImageJob { this.assertOpen(); this.partition(projectId); return this.executionState(this.store.getJob(id)); }

  async deleteJob(projectId: string, id: string, control: ImagesControl): Promise<void> {
    this.partition(projectId);
    const stored = this.store.getJob(id);
    if (stored.status === "running" && this.interruptions.has(stored.id)) {
      await this.writeWithRecovery(stored.project_id, control, () => undefined);
    }
    const snapshot=this.getJob(projectId,id),sync=this.options.sync;
    const retained=sync?{spaceId:sync.spaceId,job:snapshot,authorize:()=>sync.assertActive(),images:snapshot.images.map(image=>{
      const bytes=this.options.files.read(`${IMAGES_ASSETS}/${image.filename}`);if(!bytes||bytes.byteLength!==image.byte_length)throw imagesErrors.invalid("Cannot retain original image for deletion", { key: "images.error.original-missing" });
      const portable={id:image.id,mime_type:image.mime_type,byte_length:image.byte_length,data_base64:Buffer.from(bytes).toString('base64')};portableImageBytes(portable);return portable;
    })}:undefined;
    const job = await this.write(control, store => store.deleteJob(snapshot.id,retained));
    if (job.images.length) {
      try {
        await this.options.files.write(writer => {
          requireSynchronous(control.assert_authority_current?.());
          const referenced = this.store.referencedFiles();
          for (const image of job.images) if (!referenced.has(image.filename)) writer.removeTree(`${IMAGES_ASSETS}/${image.filename}`);
        });
      } catch (error) {
        // The row is already gone. A failed command will not deliver its metadata's invalidation.
        this.invalidateJobs([job.id], control);
        throw error;
      }
    }
  }

  async start(projectId: string, input: ImageGenerateInput, control: ImagesControl): Promise<ImageJob> {
    this.assertOpen();
    const projectIdValue = this.partition(projectId), requestId = input.request_id.trim();
    const normalized = { connection_id: input.connection_id, prompt: input.prompt.trim(),
      size: optionalText(input.size, "size"), aspect_ratio: optionalText(input.aspect_ratio, "aspect_ratio") };
    const inputHash = createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
    const existing = this.store.findRequest(requestId, inputHash);
    if (existing) return this.executionState(existing);
    // An Agent or a workflow may not read the person's services: it starts with the one this instance last read for the person (connections.ts).
    const connection = this.options.connections.tryList().find(item => item.id === normalized.connection_id);
    if (!connection) throw imagesErrors.not_found("Selected image service not found", { key: "images.service.unavailable" });
    if (connection.deleting) throw imagesErrors.connection_pending("Cannot generate with an image service pending deletion", { key: "images.service.delete-pending" });
    if (connection.api_format === "gemini-images" && normalized.size || connection.api_format === "openai-images" && normalized.aspect_ratio) {
      throw imagesErrors.invalid("Image dimensions do not match the service protocol", { key: "images.error.dimensions" });
    }
    const state = this.options.imageGeneration.inspect({ slot_id: connection.id, base_url: connection.base_url });
    if (!state.available) throw imagesErrors.key_required("Selected image service connection is unavailable", { key: "images.error.connection-unavailable" });
    const job: ImageJob = { id: randomUUID(), project_id: projectIdValue, request_id: requestId, connection_id: connection.id,
      connection_name: connection.name, api_format: connection.api_format, model: connection.model, prompt: normalized.prompt,
      size: normalized.size, aspect_ratio: normalized.aspect_ratio, status: "running", images: [], error: "", created_at: new Date().toISOString(), finished_at: null };
    const controller = new AbortController();
    // Registered before the first await: closing the service also cancels jobs still being admitted.
    this.active.set(job.id, controller);
    let admit!: (accepted: boolean) => void;
    const admitted = new Promise<boolean>(resolve => { admit = resolve; });
    const open = () => { controller.signal.throwIfAborted(); this.assertOpen(); };
    // Before the vendor is asked, a changed connection stops the job: nothing is paid yet and nothing is lost.
    const current = () => {
      open();
      const latest = this.options.connections.tryList().find(item => item.id === connection.id);
      if (!latest || latest.deleting || latest.base_url !== connection.base_url || latest.api_format !== connection.api_format || latest.model !== connection.model) {
        throw imagesErrors.connection_changed("Image service changed before dispatch", { key: "images.failure.connection_changed" });
      }
    };
    let recorded = false;
    try {
      const execution = await this.options.background.start(async background => {
        if (!await admitted) return;
        const outcome = await runImageJob({ staging, files: this.options.files, imageGeneration: this.options.imageGeneration, job, connection, binding: state,
          control: background, current: open, unchanged: current,
          read: () => this.store.getJob(job.id), write: (check, apply) => this.write(check, apply) });
        recorded = outcome === "recorded";
      }, { signal: controller.signal });
      void execution.result.catch(() => { controller.abort(); }).finally(async () => {
        if (await admitted && !recorded && !this.closed) this.interruptions.set(job.id, { projectId: job.project_id, at: new Date().toISOString() });
        this.active.delete(job.id);
      });
      const duplicate = await this.writeWithRecovery(projectIdValue, control, store => { current();
        const latest = this.options.imageGeneration.inspect({ slot_id: connection.id, base_url: connection.base_url });
        if (!latest.available || latest.revision !== state.revision) throw imagesErrors.connection_changed("Image connection changed before admission", { key: "images.failure.connection_changed" });
        return store.insertJob(job, inputHash, [...this.active.keys()]); });
      admit(!duplicate);
      if (duplicate) { execution.cancel(); return this.executionState(duplicate); }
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
      await this.write(control, store => store.finish(job.id, "cancelled", [], ""));
      this.active.get(job.id)?.abort();
    }
    if (this.getJob(job.project_id, job.id).status === "cancelled") this.options.due?.cancel(dueKey(job.id));
    return this.getJob(job.project_id, job.id);
  }

  readImage(projectId: string, jobId: string, imageId: string): { bytes: Buffer; mime: GeneratedImage["mime_type"]; filename: string } {
    const image = this.getJob(projectId, jobId).images.find(item => item.id === imageId);
    if (!image) throw imagesErrors.not_found("Image not found in job", { key: "images.error.image-not-found" });
    return this.readFile(image);
  }

  /** Resolve an owner subject, never a caller-supplied filename. */
  picture(projectId: string, id: string) {
    const job = this.getJob(projectId, id.split("/", 1)[0]!);
    const image = job.images.find(item => pictureId(job, item) === id);
    if (!image) throw imagesErrors.not_found("Image subject not found in job", { key: "images.error.image-not-found" });
    const file = this.readFile(image);
    if (file.bytes.length !== image.byte_length) throw imagesErrors.invalid_image("Stored image length does not match the record", { key: "common.error.upstream" });
    return { ...checkedImage(file.bytes, file.mime), job, image };
  }

  private readFile(image: GeneratedImage) {
    const bytes = this.options.files.read(`${IMAGES_ASSETS}/${image.filename}`);
    if (!bytes) throw imagesErrors.not_found("Image file not found", { key: "images.error.file-missing" });
    return { bytes: Buffer.from(bytes), mime: image.mime_type, filename: image.filename };
  }

  saveRecipe(id: string, recipe: Pick<ImageJob, "prompt" | "size" | "aspect_ratio">, control: ImagesControl) {
    return this.write(control, store => store.saveCopy(id, recipe));
  }

  savePicture(id: string, picture: ReturnType<typeof checkedImage>, control: ImagesControl) {
    // One file for the winning insert. The writer and the database both recheck the original caller.
    return this.options.files.write(async writer => {
      let created: string | undefined;
      try {
        return await this.write(control, store => store.saveCopy(id, { prompt: "image", size: "", aspect_ratio: "" }, () => {
          const imageId = randomUUID(), filename = imageId + "." + imageExtensions[picture.mime];
          const path = IMAGES_ASSETS + "/" + filename;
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
    return this.write(control, store => store.editCopy(id, textField(prompt, "description")));
  }

  /**
   * A generation's deadline fell due (`onDue`): one this process still runs gets another; one no process runs any more (the Host stopped, or
   * this partition slept) is marked interrupted, and the person is told once. Anything else is already settled: nothing to say.
   */
  async due(entryKey: string, control: ImagesControl): Promise<PluginDueOutcome> {
    if (!entryKey.startsWith("job:")) return {};
    const id = entryKey.slice("job:".length), row = this.store.findJob(id);
    if (!row || (row.status !== "running" && row.status !== "interrupted")) return {};
    if (this.active.has(id)) {
      this.options.due?.register({ entry_key: entryKey, due_at: new Date(Date.now() + IMAGES_JOB_DEADLINE_MS).toISOString() });
      return {};
    }
    if (row.status === "running") await this.write(control, store => store.finish(id, "interrupted", [], INTERRUPTED));
    return { reminder: { title: row.prompt, interrupted: true, open: { surface: IMAGES_PLUGIN_ID, id } } };
  }

  close(): void { this.closed = true; for (const controller of this.active.values()) controller.abort(); this.active.clear(); }

  /** Only a new authorized write in this project can persist the executor's observed end time. Keep it across rollbacks. */
  private async writeWithRecovery<T>(projectId: string, control: ImagesControl, apply: (store: ImagesStore) => T): Promise<T> {
    const stopped = [...this.interruptions].filter(([, entry]) => entry.projectId === projectId);
    const result = await this.write(control, store => {
      for (const [id, entry] of stopped) store.finish(id, "interrupted", [], INTERRUPTED, entry.at);
      return apply(store);
    });
    for (const [id] of stopped) this.interruptions.delete(id);
    return result;
  }

  /** One change to the person's services, written once after the call's own checks (`ImagesConnections.batch`). */
  private async settle<T>(control: ImagesControl, apply: (connections: ImagesConnectionChanges) => T): Promise<T> {
    this.assertOpen();
    await control.beforeEffect();
    this.assertOpen();
    control.signal?.throwIfAborted();
    requireSynchronous(control.assert_authority_current?.());
    return this.options.connections.batch(apply);
  }

  private async write<T>(control: ImagesControl, apply: (store: ImagesStore) => T): Promise<T> {
    const changedJobs: string[] = [];
    const result = await this.options.database.transaction(() => control.beforeEffect(), transaction => {
      this.assertOpen();
      control.signal?.throwIfAborted();
      requireSynchronous(control.assert_authority_current?.());
      return apply(new ImagesStore(transaction, this.options.projectId, this.options.syncClient, changedJobs));
    });
    this.invalidateJobs(changedJobs, control);
    return result;
  }

  private invalidateJobs(ids: readonly string[], control: ImagesControl): void {
    if (ids.length && !this.closed && !control.signal?.aborted) {
      try { this.options.ui?.invalidate({ topics: IMAGE_JOB_TOPICS, subjects: ids.map(id => ({ kind: "image_job", id })) }); }
      catch { /* The view's authority may end after commit. The committed job still belongs to the caller. */ }
    }
  }

  private publicConnection(connection: StoredConnection): ImageConnection {
    const { deleting, ...settings } = connection;
    if (deleting) return { ...settings, has_key: false, available: false, unavailable_reason: uiText.text("images.service.delete-pending") };
    const state = this.options.imageGeneration.inspect({ slot_id: connection.id, base_url: connection.base_url });
    return { ...settings, has_key: state.has_key, available: state.available,
      ...(!state.available ? { unavailable_reason: state.reason || uiText.text("images.error.connection-unavailable") } : {}),
      ...(state.connection_id ? { auth_connection_id: state.connection_id } : {}) };
  }
  /** The caller's project, which is this partition: another partition's jobs are in another library, so none is found here. */
  private partition(value: unknown): string {
    const projectId = project(value);
    if (projectId !== this.options.projectId) throw imagesErrors.not_found("Image job not found in this project", { key: "images.error.job-not-found" });
    return projectId;
  }

  private assertOpen(): void { if (this.closed) throw imagesErrors.closed("Images service has stopped", { key: "common.error.unavailable" }); }
}

const FIELD_LABELS = {
  size: "images.result.size", aspect_ratio: "images.result.ratio", description: "images.field.description", project: "images.field.project",
} as const;

/** A text field the person writes, taken whole with its edge whitespace trimmed. */
function textField(value: unknown, field: keyof typeof FIELD_LABELS): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw imagesErrors.invalid(`Blank image job field: ${field}`, { key: "images.error.field-blank", args: { field: uiText.text(FIELD_LABELS[field]) } });
  return text;
}
function optionalText(value: string | undefined, field: "size" | "aspect_ratio"): string { return value === undefined || value === "" ? "" : textField(value, field); }
function project(value: unknown): string { return textField(value, "project"); }
