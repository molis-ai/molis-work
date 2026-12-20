import type { ActionDefinition, BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginExecutionControl } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ShelfRecipeId, ShelfRunJobInput } from "../contract.js";
import { isHttpUrl, SHELF_BUTTONS, shelfErrors } from "../index.js";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { ShelfRouteJobRegistry } from "./browser-jobs.js";
import { shelfPreferences } from "./device-preferences.js";
import { shelfActions, shelfProjectActions, type ShelfAdmitActionInput } from "./actions.js";
import type { ShelfPluginRouteHandler, ShelfPluginRouteResponse } from "./routes.js";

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

/** HTTP adapts path and body parameters and answers writes with the shelf; validation and business work belong to actions. */
export function createShelfRouteHandlers(options: ShelfRouteHandlerPorts): Record<string, ShelfPluginRouteHandler> {
  const call = <Input, Output>(definition: ActionDefinition<Input, Output>, input: Input) => options.actions.invoke(definition, input);
  const jobs = options.jobs ?? new ShelfRouteJobRegistry();
  const snapshot = () => call(shelfActions.snapshot, {});
  // The panel repaints from the shelf it gets back, so every write answers with it.
  const withShelf = async (body: object): Promise<ShelfPluginRouteResponse> => ({ status: 200, body: { ...body, snapshot: await snapshot() } });
  const project = () => {
    if (!options.project) throw shelfErrors.invalid("Saving a Shelf item needs a project", { key: "workbench.shelf.error.project-required" });
    return options.project;
  };
  return {
    "shelf.material.preview": async ({ params }) => {
      const scoped = project();
      const preview = await scoped.actions.invoke(shelfProjectActions.previewMaterial, { item_id: params.item_id! });
      return { status: 200, body: { ...preview, project_title: scoped.title } };
    },
    "shelf.material.save": async ({ params, request }) => ({ status: 200, body: await project().actions.invoke(shelfProjectActions.saveMaterial,
      { item_id: params.item_id!, expected_fingerprint: typeof request.body.expected_fingerprint === "string" ? request.body.expected_fingerprint : "" }) }),
    "shelf.snapshot": async () => ({ status: 200, body: await snapshot() }),
    "shelf.preference.read": async ({ request }) => ({ status: 200, body: await call<unknown, unknown>(shelfPreferences.read, request.body) }),
    "shelf.preference.write": async ({ request }) => ({ status: 200, body: await call<unknown, unknown>(shelfPreferences.write, request.body) }),
    "shelf.settings.read": async () => ({ status: 200, body: await call(shelfActions.settings, {}) }),
    "shelf.sample": async () => withShelf(await call(shelfActions.sample, {})),
    "shelf.admit": async ({ request }) => {
      const body = request.body;
      const text = stringValue(body.text);
      // A pasted or dropped link is fetched as a page.
      if (text && isHttpUrl(text)) return withShelf(await call(shelfActions.capture, { url: text }));
      const input: { -readonly [K in keyof ShelfAdmitActionInput]: ShelfAdmitActionInput[K] } = {};
      for (const key of ["text", "title", "filename", "bytes_base64", "mime"] as const) {
        const value = stringValue(body[key]);
        if (value) input[key] = value;
      }
      if (body.sensitive === true) input.sensitive = true;
      if (body.reference_only === true) {
        input.reference_only = true;
        if (typeof body.size_bytes === "number" && Number.isSafeInteger(body.size_bytes) && body.size_bytes >= 0) {
          input.size_bytes = body.size_bytes;
        }
      }
      const admitted = await call(shelfActions.admit, input);
      // The desktop shell hands the original's path to the Host beside the copy; the copy stays on the shelf if registering it fails.
      if (body.original !== true || !input.filename) return withShelf(admitted);
      const registered = await call(shelfActions.original, { item_id: admitted.item.item_id }).then(() => true, () => false);
      return withShelf({ ...admitted, original_registered: registered });
    },
    "shelf.folder": async ({ request }) => {
      const name = stringValue(request.body.name);
      const raw = Array.isArray(request.body.entries) ? request.body.entries : [];
      if (!name || !raw.length) throw shelfErrors.invalid("No folder selected", { key: "workbench.shelf.error.folder-required" });
      const entries = raw.flatMap((entry) => {
        if (!entry || typeof entry !== "object") return [];
        const record = entry as Record<string, unknown>;
        const relative = stringValue(record.relative);
        // A zero-byte child has a valid empty base64 string.
        if (!relative || typeof record.bytes_base64 !== "string") return [];
        const encoded = record.bytes_base64;
        const mime = stringValue(record.mime);
        return [{ relative, bytes_base64: encoded, ...(mime ? { mime } : {}) }];
      });
      if (!entries.length) throw shelfErrors.empty_file("Folder has no eligible files", { key: "workbench.shelf.error.folder-empty" });
      return withShelf(await call(shelfActions.admitFolder, { name, entries, ...(request.body.sensitive === true ? { sensitive: true } : {}) }));
    },
    "shelf.hide": async ({ params }) => {
      if (!params.item_id) throw shelfErrors.item_not_found("Shelf item not found", { key: "shelf.snapshot.this-material-is-no-longer" });
      await call(shelfActions.hide, { item_id: params.item_id });
      return withShelf({});
    },
    "shelf.delete": async ({ params }) => {
      if (!params.item_id) throw shelfErrors.item_not_found("Shelf item not found", { key: "shelf.snapshot.this-material-is-no-longer" });
      await call(shelfActions.delete, { item_id: params.item_id });
      return withShelf({});
    },
    "shelf.useMaterial": async ({ params }) => {
      if (!params.item_id) throw shelfErrors.item_not_found("Shelf item not found", { key: "shelf.snapshot.this-material-is-no-longer" });
      return withShelf(await call(shelfActions.useAsMaterial, { item_id: params.item_id }));
    },
    "shelf.edit": async ({ params, request }) => {
      if (!params.item_id) throw shelfErrors.item_not_found("Shelf item not found", { key: "shelf.snapshot.this-material-is-no-longer" });
      if (typeof request.body.text !== "string") throw shelfErrors.invalid("Missing text for Shelf edit", { key: "workbench.shelf.error.text-required" });
      const expectedHash = stringValue(request.body.expected_content_hash);
      return withShelf(await call(shelfActions.edit, {
        item_id: params.item_id,
        text: request.body.text,
        ...(expectedHash ? { expected_content_hash: expectedHash } : {}),
      }));
    },
    "shelf.job": async ({ request }) => {
      const recipe = stringValue(request.body.recipe) as ShelfRecipeId;
      const itemIds = Array.isArray(request.body.item_ids)
        ? request.body.item_ids.map((value) => String(value).trim()).filter(Boolean)
        : [];
      const itemId = stringValue(request.body.item_id);
      const shortcutId = stringValue(request.body.shortcut_id) || null;
      const failWithShelf = async (error: unknown) => {
        const failure = actionErrorResponse(error);
        return { ...failure, body: { ...failure.body, snapshot: await snapshot() } };
      };
      // Validate required recipe & materials synchronously BEFORE enqueuing an async job or returning 202.
      const button = recipe && recipe !== "shortcut" ? SHELF_BUTTONS.find((entry) => entry.recipe === recipe) : undefined;
      if (!recipe || (recipe !== "shortcut" && !button)) {
        return failWithShelf(shelfErrors.recipe_unavailable("Unknown Shelf action", { key: "shelf.recipe.unsupported-kind" }));
      }
      if (recipe === "shortcut" && !shortcutId) {
        return failWithShelf(shelfErrors.recipe_unavailable("Shelf shortcut not found", { key: "workbench.shelf.error.shortcut-missing" }));
      }
      const selectedIds = itemIds.length ? itemIds : itemId ? [itemId] : [];
      if (!selectedIds.length) {
        return failWithShelf(shelfErrors.empty_selection("No material selected", { key: "shelf.panes.choose-a-material" }));
      }
      const minimumCount = button?.minimum_count ?? 1;
      if (selectedIds.length < minimumCount) {
        return failWithShelf(shelfErrors.recipe_unavailable(`${recipe} requires at least ${minimumCount} materials`, { key: "shelf.bar.combine-needs-at-least-two" }));
      }
      const definition = recipe === "extract_text" ? shelfActions.extract : shelfActions.generate;
      const jobInput: ShelfRunJobInput = {
        recipe,
        ...(itemId ? { item_id: itemId } : {}),
        ...(itemIds.length ? { item_ids: itemIds } : {}),
        option_id: stringValue(request.body.option_id) || null,
        shortcut_id: shortcutId,
      };
      if (request.body.async === true) {
        const invoke = options.invokeBackground ?? ((def, input, control) => options.actions.invoke(def, input, control));
        const started = jobs.start((control) => invoke(definition, jobInput, control), options.execution);
        return { status: 202, body: { ...started, snapshot: await snapshot() } };
      }
      try {
        return await withShelf(await call(definition, jobInput));
      } catch (error) {
        // A failed run leaves a row saying why, so the caller gets the shelf back too, beside the error the SDK answers with.
        return failWithShelf(error);
      }
    },
    "shelf.job.read": async ({ params }) => {
      await snapshot();
      if (!params.job_id) throw shelfErrors.item_not_found("Shelf job not found", { key: "workbench.shelf.error.job-missing" });
      const tracked = jobs.read(params.job_id);
      if (!tracked) throw shelfErrors.item_not_found("Shelf job not found", { key: "workbench.shelf.error.job-missing" });
      return withShelf(tracked);
    },
    "shelf.job.cancel": async ({ params }) => {
      if (!params.job_id) throw shelfErrors.item_not_found("Shelf job not found", { key: "workbench.shelf.error.job-missing" });
      let cancelled: unknown;
      try {
        cancelled = await call(shelfActions.cancelJob, { job_id: params.job_id });
      } catch (error) {
        const tracked = (error as { code?: string } | null)?.code === "shelf.item_not_found" ? jobs.cancel(params.job_id) : undefined;
        if (tracked) return withShelf({ job: tracked });
        throw error;
      }
      const tracked = jobs.cancel(params.job_id);
      return withShelf(tracked ? { job: tracked } : (cancelled as object));
    },
    "shelf.clipboard": async ({ request }) => {
      const text = stringValue(request.body.text);
      if (!text) throw shelfErrors.empty_file("Clipboard is empty", { key: "shelf.rows.clipboard-is-empty" });
      const types = Array.isArray(request.body.types) ? request.body.types.map(String) : [];
      return withShelf(await call(shelfActions.clip, { text, concealed: request.body.concealed === true, types }));
    },
    "shelf.clipboard.delete": async ({ params }) => {
      if (!params.clip_id) throw shelfErrors.item_not_found("Clipboard entry not found", { key: "workbench.shelf.error.clip-missing" });
      await call(shelfActions.deleteClip, { clip_id: params.clip_id });
      return withShelf({});
    },
    "shelf.clipboard.join": async ({ params }) => {
      if (!params.clip_id) throw shelfErrors.item_not_found("Clipboard entry not found", { key: "workbench.shelf.error.clip-missing" });
      return withShelf(await call(shelfActions.clipToMaterial, { clip_id: params.clip_id }));
    },
    "shelf.file": async ({ params, request }) => {
      if (!params.item_id) throw shelfErrors.item_not_found("Shelf item not found", { key: "shelf.snapshot.this-material-is-no-longer" });
      const child = request.query.get("child")?.trim();
      const file = await call(shelfActions.file, { item_id: params.item_id, ...(child ? { child } : {}) });
      const bytes = Buffer.from(file.bytes_base64, "base64");
      return { status: 200, bytes, filename: file.name, mime: file.mime };
    },
  };
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
