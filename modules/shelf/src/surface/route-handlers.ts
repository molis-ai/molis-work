import { randomUUID } from "node:crypto";
import type { ActionDefinition, BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginExecutionControl } from "@molis-ai/molis-work-contracts/platform/plugin";
import { actionErrorResponse, type ActionErrorBody } from "@molis-ai/molis-work-plugin-sdk";
import type { ShelfItemRecord, ShelfJobOutcome, ShelfJobRecord, ShelfRecipeId, ShelfRunJobInput, ShelfRunProgress } from "../contract.js";
import { jobFailureText } from "../errors.js";
import { isHttpUrl, SHELF_BUTTONS, shelfErrors } from "../index.js";
import { shelfActions, shelfProjectActions, type ShelfAdmitActionInput } from "./actions.js";
import { withRunProgress } from "../run-progress.js";
import { shelfPreferences } from "./device-preferences.js";
import type { ShelfPluginRouteHandler, ShelfPluginRouteResponse } from "./routes.js";

export type ShelfRouteJobStatus = "running" | "succeeded" | "failed" | "cancelled";

export interface ShelfRouteJobView {
  readonly job_id: string;
  readonly status: ShelfRouteJobStatus;
  /** Only while it runs. */
  readonly progress?: ShelfRunProgress;
  readonly job?: ShelfJobRecord;
  readonly result?: ShelfItemRecord | null;
  readonly error_status?: number;
  readonly error_body?: Readonly<Record<string, unknown>>;
}

interface TrackedJob {
  readonly job_id: string;
  readonly controller: AbortController;
  readonly disposeRetained: () => void;
  readonly recordSettled: () => void;
  status: ShelfRouteJobStatus;
  settled: boolean;
  progress?: ShelfRunProgress;
  job?: ShelfJobRecord;
  result?: ShelfItemRecord | null;
  error_status?: number;
  error_body?: Omit<ActionErrorBody, "error">;
}

const MAX_SETTLED_JOBS = 64;
/** R8 product preset: the page shows the start of a document, as much as a PDF keeps for its preview. */
const DOCUMENT_PREVIEW = 20_000;

function cancelEntry(entry: TrackedJob) {
  const failure = shelfErrors.cancelled("Shelf job cancelled", { key: "shelf.error.job-cancelled" });
  entry.status = "cancelled";
  entry.error_status = 409;
  entry.error_body = { code: failure.code, text_key: failure.text_key };
  return failure;
}

/**
 * Tracks browser-initiated Shelf jobs by their own unique `job_id` so `POST /jobs { async: true }` returns the exact
 * `job_id` immediately, `POST /jobs/:job_id/cancel` cancels strictly that job (never a sibling Agent/MCP job), and
 * each step of its reading and its settlement push an `/api/events` SSE invalidation without polling (`data-13`).
 */
export class ShelfRouteJobRegistry {
  private readonly entries = new Map<string, TrackedJob>();
  private readonly settledOrder: string[] = [];

  constructor(private readonly onChanged?: () => void) {}

  start(
    run: (control: PluginExecutionControl) => Promise<ShelfJobOutcome>,
    execution?: PluginExecutionControl,
  ): { readonly job_id: string; readonly status: "running" } {
    const job_id = `sjob_${randomUUID()}`;
    const controller = new AbortController();
    const retained = execution?.retainBackgroundAuthority?.();
    let disposed = false;
    const disposeRetained = () => {
      if (disposed) return;
      disposed = true;
      try { retained?.dispose?.(); } catch { /* already released */ }
    };
    const signal = retained?.signal ? AbortSignal.any([controller.signal, retained.signal]) : controller.signal;
    const bgControl: PluginExecutionControl = {
      signal,
      beforeEffect: async () => { signal.throwIfAborted(); if (retained) await retained(); },
      assert_authority_current: () => { signal.throwIfAborted(); retained?.assertCurrent(); },
      ...(execution?.locale ? { locale: execution.locale } : {}),
    };
    const recordSettled = () => {
      if (entry.settled) return;
      entry.settled = true;
      this.settledOrder.push(job_id);
      while (this.settledOrder.length > MAX_SETTLED_JOBS) {
        const oldest = this.settledOrder.shift();
        if (oldest && this.entries.get(oldest)?.status !== "running") this.entries.delete(oldest);
      }
    };
    const entry: TrackedJob = { job_id, controller, disposeRetained, recordSettled, status: "running", settled: false };
    this.entries.set(job_id, entry);
    const markSettled = () => { disposeRetained(); recordSettled(); this.notify(); };

    const told = (progress: ShelfRunProgress) => {
      if (entry.status !== "running") return;
      entry.progress = progress;
      this.notify();
    };
    void Promise.resolve().then(() => withRunProgress(job_id, told, () => run(bgControl))).then(
      (outcome) => {
        if (entry.status !== "running") return;
        entry.status = "succeeded";
        entry.job = outcome.job;
        entry.result = outcome.result;
        markSettled();
      },
      (error) => {
        if (entry.status !== "running") return;
        const failure = actionErrorResponse(error);
        const { error: _diagnostic, ...refusal } = failure.body;
        if (controller.signal.aborted || refusal.code === "shelf.cancelled") cancelEntry(entry);
        else { entry.status = "failed"; entry.error_status = failure.status; entry.error_body = refusal; }
        markSettled();
      },
    ).finally(disposeRetained);
    return { job_id, status: "running" };
  }

  read(jobId: string): ShelfRouteJobView | undefined {
    const entry = this.entries.get(jobId);
    if (!entry) return undefined;
    return {
      job_id: entry.job_id,
      status: entry.status,
      ...(entry.progress && entry.status === "running" ? { progress: entry.progress } : {}),
      ...(entry.job !== undefined ? { job: entry.job } : {}),
      ...(entry.result !== undefined ? { result: entry.result } : {}),
      ...(entry.error_status !== undefined ? { error_status: entry.error_status } : {}),
      ...(entry.error_body && { error_body: { ...entry.error_body, error: jobFailureText(entry.error_body) } }),
    };
  }

  cancel(jobId: string, row?: ShelfJobRecord): ShelfRouteJobView | undefined {
    const entry = this.entries.get(jobId);
    if (!entry) return undefined;
    if (row) entry.job = row;
    if (entry.status === "running") {
      entry.controller.abort(cancelEntry(entry));
      entry.disposeRetained();
      entry.recordSettled();
      this.notify();
    }
    return this.read(jobId);
  }

  close(): void {
    for (const entry of this.entries.values()) {
      if (entry.status === "running") entry.controller.abort(cancelEntry(entry));
      entry.disposeRetained();
    }
    this.entries.clear();
    this.settledOrder.length = 0;
  }

  private notify(): void {
    try { this.onChanged?.(); } catch { /* SSE invalidation is best-effort after state commit */ }
  }
}

export interface ShelfRouteHandlerPorts {
  /** Home-scoped personal Shelf actions. */
  readonly actions: BoundActionClient;
  /** Present only when the panel is opened inside a project. */
  readonly project?: { readonly title: string; readonly actions: BoundActionClient };
  /** Tracks async browser jobs by their own `job_id` so cancel never targets a sibling job. */
  readonly jobs?: ShelfRouteJobRegistry;
  /** Live route execution control, used to retain background authority for async browser jobs. */
  readonly execution?: PluginExecutionControl;
  /** Invokes a Home Shelf action with a retained background execution control. */
  readonly invokeBackground?: <Input, Output>(definition: ActionDefinition<Input, Output>, input: Input, control?: PluginExecutionControl) => Promise<Output>;
}

const stringValue = (value: unknown): string => typeof value === "string" ? value.trim() : "";

function requireParam(value: string | undefined, message: string, key: string): string {
  if (!value) throw shelfErrors.item_not_found(message, { key });
  return value;
}

const requireItemId = (value: string | undefined) => requireParam(value, "Shelf item not found", "shelf.snapshot.this-material-is-no-longer");
const requireJobId = (value: string | undefined) => requireParam(value, "Shelf job not found", "shelf.error.job-missing");
const requireClipId = (value: string | undefined) => requireParam(value, "Clipboard entry not found", "shelf.error.clip-missing");

/** HTTP adapts path and body parameters and answers writes with the shelf; validation and business work belong to actions. */
export function createShelfRouteHandlers(options: ShelfRouteHandlerPorts): Record<string, ShelfPluginRouteHandler> {
  const call = <Input, Output>(definition: ActionDefinition<Input, Output>, input: Input) => options.actions.invoke(definition, input);
  const jobs = options.jobs ?? new ShelfRouteJobRegistry();
  const snapshot = () => call(shelfActions.snapshot, {});
  const withShelf = async (body: object): Promise<ShelfPluginRouteResponse> => ({ status: 200, body: { ...body, snapshot: await snapshot() } });
  const project = () => {
    if (!options.project) throw shelfErrors.invalid("Saving a Shelf item needs a project", { key: "shelf.error.project-required" });
    return options.project;
  };
  return {
    "shelf.material.preview": async ({ params }) => {
      const scoped = project();
      return { status: 200, body: { ...await scoped.actions.invoke(shelfProjectActions.previewMaterial, { item_id: params.item_id! }), project_title: scoped.title } };
    },
    "shelf.material.save": async ({ params, request }) => ({
      status: 200,
      body: await project().actions.invoke(shelfProjectActions.saveMaterial, { item_id: params.item_id!, expected_fingerprint: typeof request.body.expected_fingerprint === "string" ? request.body.expected_fingerprint : "" }),
    }),
    "shelf.snapshot": async () => ({ status: 200, body: await snapshot() }),
    "shelf.preference.read": async ({ request }) => ({ status: 200, body: await call<unknown, unknown>(shelfPreferences.read, request.body) }),
    "shelf.preference.write": async ({ request }) => ({ status: 200, body: await call<unknown, unknown>(shelfPreferences.write, request.body) }),
    "shelf.settings.read": async () => ({ status: 200, body: await call(shelfActions.settings, {}) }),
    "shelf.sample": async () => withShelf(await call(shelfActions.sample, {})),
    "shelf.admit": async ({ request }) => {
      // Caller identity comes from the host. A claimed principal must not change which action checks the link.
      const { principal: _untrusted, ...body } = request.body;
      const text = stringValue(body.text);
      // Only a bare pasted link requests a fetch. Files, sensitive inputs and the desktop's capture:false detour only save the input.
      if (text && isHttpUrl(text) && Object.keys(body).every(key => key === "text")) {
        return withShelf(await call(shelfActions.capture, { url: text }));
      }
      const input: { -readonly [K in keyof ShelfAdmitActionInput]: ShelfAdmitActionInput[K] } = {};
      for (const key of ["text", "title", "filename", "bytes_base64", "mime"] as const) {
        const value = stringValue(body[key]);
        if (value) input[key] = value;
      }
      if (body.sensitive === true) input.sensitive = true;
      if (body.reference_only === true) {
        input.reference_only = true;
        if (typeof body.size_bytes === "number" && Number.isSafeInteger(body.size_bytes) && body.size_bytes >= 0) input.size_bytes = body.size_bytes;
      }
      const admitted = await call(shelfActions.admit, input);
      if (text || body.original !== true || !input.filename) return withShelf(admitted);
      const registered = await call(shelfActions.original, { item_id: admitted.item.item_id }).then(() => true, () => false);
      return withShelf({ ...admitted, original_registered: registered });
    },
    "shelf.folder": async ({ request }) => {
      const name = stringValue(request.body.name);
      const raw = Array.isArray(request.body.entries) ? request.body.entries : [];
      if (!name || !raw.length) throw shelfErrors.invalid("No folder selected", { key: "shelf.error.folder-required" });
      const entries = raw.map((entry) => {
        if (!entry || typeof entry !== "object") throw shelfErrors.invalid("Invalid folder entry", { key: "shelf.error.folder-conflict" });
        const record = entry as Record<string, unknown>;
        const relative = stringValue(record.relative);
        if (!relative || typeof record.bytes_base64 !== "string") throw shelfErrors.invalid("Missing folder entry path or content", { key: "shelf.error.folder-conflict" });
        const mime = stringValue(record.mime);
        return { relative, bytes_base64: record.bytes_base64, ...(mime ? { mime } : {}) };
      });
      return withShelf(await call(shelfActions.admitFolder, { name, entries, ...(request.body.sensitive === true ? { sensitive: true } : {}) }));
    },
    "shelf.hide": async ({ params }) => { await call(shelfActions.hide, { item_id: requireItemId(params.item_id) }); return withShelf({}); },
    "shelf.delete": async ({ params }) => { await call(shelfActions.delete, { item_id: requireItemId(params.item_id) }); return withShelf({}); },
    "shelf.useMaterial": async ({ params }) => withShelf(await call(shelfActions.useAsMaterial, { item_id: requireItemId(params.item_id) })),
    "shelf.edit": async ({ params, request }) => {
      const item_id = requireItemId(params.item_id);
      if (typeof request.body.text !== "string") throw shelfErrors.invalid("Missing text for Shelf edit", { key: "shelf.error.text-required" });
      const expectedHash = stringValue(request.body.expected_content_hash);
      return withShelf(await call(shelfActions.edit, { item_id, text: request.body.text, ...(expectedHash ? { expected_content_hash: expectedHash } : {}) }));
    },
    "shelf.job": async ({ request }) => {
      const recipe = stringValue(request.body.recipe) as ShelfRecipeId;
      const itemIds = Array.isArray(request.body.item_ids) ? request.body.item_ids.map((value) => String(value).trim()).filter(Boolean) : [];
      const itemId = stringValue(request.body.item_id);
      const shortcutId = stringValue(request.body.shortcut_id) || null;
      const failWithShelf = async (error: unknown) => {
        const failure = actionErrorResponse(error);
        return { ...failure, body: { ...failure.body, snapshot: await snapshot() } };
      };
      const button = recipe && recipe !== "shortcut" ? SHELF_BUTTONS.find((entry) => entry.recipe === recipe) : undefined;
      if (!recipe || (recipe !== "shortcut" && !button)) return failWithShelf(shelfErrors.recipe_unavailable("Unknown Shelf action", { key: "shelf.recipe.unsupported-kind" }));
      if (recipe === "shortcut" && !shortcutId) return failWithShelf(shelfErrors.recipe_unavailable("Shelf shortcut not found", { key: "shelf.error.shortcut-missing" }));
      const selectedIds = itemIds.length ? itemIds : itemId ? [itemId] : [];
      if (!selectedIds.length) return failWithShelf(shelfErrors.empty_selection("No material selected", { key: "shelf.panes.choose-a-material" }));
      const minimumCount = button?.minimum_count ?? 1;
      if (new Set(selectedIds).size < minimumCount) return failWithShelf(shelfErrors.recipe_unavailable(`${recipe} requires at least ${minimumCount} materials`, { key: "shelf.bar.combine-needs-at-least-two" }));
      const definition = recipe === "extract_text" ? shelfActions.extract : shelfActions.generate;
      // This is the person's own run: a recipe they changed follows the words they keep for it now, whatever the page last read.
      const words = button?.requires_agent ? (await call(shelfActions.settings, {})).shortcuts.find((action) => action.replaces === recipe) : undefined;
      const jobInput: ShelfRunJobInput = {
        recipe: words ? "shortcut" : recipe,
        ...(itemId ? { item_id: itemId } : {}),
        ...(itemIds.length ? { item_ids: itemIds } : {}),
        option_id: stringValue(request.body.option_id) || null,
        shortcut_id: words?.id ?? shortcutId,
      };
      if (request.body.async === true) {
        const invoke = options.invokeBackground ?? ((def, input, control) => options.actions.invoke(def, input, control));
        const current = await snapshot();
        return { status: 202, body: { ...jobs.start((control) => invoke(definition, jobInput, control), options.execution), snapshot: current } };
      }
      try { return await withShelf(await call(definition, jobInput)); }
      catch (error) { return failWithShelf(error); }
    },
    "shelf.recipe.try": async ({ request }) => ({ status: 200, body: await call<unknown, unknown>(shelfActions.tryRecipe, request.body) }),
    "shelf.job.read": async ({ params }) => {
      const current = await snapshot();
      const tracked = jobs.read(requireJobId(params.job_id));
      if (!tracked) throw shelfErrors.item_not_found("Shelf job not found", { key: "shelf.error.job-missing" });
      return { status: 200, body: { ...tracked, snapshot: current } };
    },
    "shelf.job.cancel": async ({ params }) => {
      const job_id = requireJobId(params.job_id);
      // The action checks authority even before a pending launch has a catalog row.
      const cancel = () => call(shelfActions.cancelJob, { job_id });
      const missing = (error: unknown) => (error as { code?: string } | null)?.code === "shelf.item_not_found";
      let result;
      try { result = await cancel(); }
      catch (error) {
        const pending = missing(error) && jobs.cancel(job_id);
        if (!pending) throw error;
        // The row may have committed between the authorized lookup and the abort. Now no new row can start.
        try { result = await cancel(); }
        catch (late) { if (missing(late)) return withShelf({ job: pending }); throw late; }
      }
      const tracked = result.job.status === "cancelled" && jobs.cancel(job_id, result.job);
      return withShelf(tracked ? { job: tracked } : result);
    },
    "shelf.clipboard": async ({ request }) => {
      const text = stringValue(request.body.text);
      if (!text) throw shelfErrors.empty_file("Clipboard is empty", { key: "shelf.rows.clipboard-is-empty" });
      const types = Array.isArray(request.body.types) ? request.body.types.map(String) : [];
      return withShelf(await call(shelfActions.clip, { text, concealed: request.body.concealed === true, types }));
    },
    "shelf.clipboard.delete": async ({ params }) => { await call(shelfActions.deleteClip, { clip_id: requireClipId(params.clip_id) }); return withShelf({}); },
    "shelf.clipboard.join": async ({ params }) => withShelf(await call(shelfActions.clipToMaterial, { clip_id: requireClipId(params.clip_id) })),
    "shelf.file": async ({ params, request }) => {
      const item_id = requireItemId(params.item_id);
      const child = request.query.get("child")?.trim();
      const file = await call(shelfActions.file, { item_id, ...(child ? { child } : {}) });
      return { status: 200, bytes: Buffer.from(file.bytes_base64, "base64"), filename: file.name, mime: file.mime };
    },
    // What a Word or Excel file says, for the page to show: read when it is opened and never kept on the item, whose readers may not read documents.
    "shelf.text": async ({ params, request }) => {
      const number = request.query.get("slide");
      const { content, truncated, slide } = await call(shelfActions.readDocument, {
        subject_id: requireItemId(params.item_id), page_size: DOCUMENT_PREVIEW, ...(number !== null && { slide: Number(number) }),
      });
      return { status: 200, body: { text: content, truncated, ...(slide && { slide }) } };
    },
  };
}
