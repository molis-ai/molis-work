import { objectSchema as object, createActionDefinition, onlyTakesBack, withResultItems, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { actionAvailabilityForCaller, ActionError, bindActionHandler, type ActionAvailability, type ActionResultView, type ActionAudience, type ActionCallContext, type ActionExecutionContext, type ActionDefinition, type ActionHandlerBinding, type InferActionInput, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACT_REFERENCE_SCHEMA, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { isDirectHuman, isDirectPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import { MATERIAL_FILE_MAX_BYTES } from "@molis-ai/molis-work-contracts/services/materials";
import type {
  ShelfClipboardRecord, ShelfDeviceSettings, ShelfItemRecord, ShelfJobOutcome, ShelfJobRecord, ShelfSnapshot,
  ShelfWebsiteReceipt, ShelfAdmitFolderInput, ShelfAdmitInput, ShelfRecipeTrial, ShelfRunJobInput, ShelfTryRecipeInput, ShelfExecutionControl, ShelfAdmitActionInput, ShelfMaterialPorts,
} from "../contract.js";
import { SHELF_FOLDER_MAX_ENTRIES, clipInput, id, jobInput, tryInput, type ShelfClipboardOptions } from "../action-schema.js";
import { SHELF_ADMIT_ACTION } from "../contract.js";
import { sha256 } from "../copy-tree.js";
import { isEditableShelfItem, isHttpUrl, ITEM_KINDS, METHOD_RECIPES, shelfErrors, shelfFileTooLarge } from "../index.js";
import { assertSensitiveReadable, createShelfSearchHandlers, isDirectShelfHuman, shelfClipboardSearchEntriesAction, shelfDocumentsReadAction, shelfFileContentAction, shelfFileEntriesAction, shelfSearchEntriesAction, shelfSubjectAction, shelfTextMaterial } from "./search.js";

const text = { type: "string" } as const;
// Records are owned by the Shelf store; the contract names what callers rely on without freezing every display field.
const record = (required: readonly string[]) => ({ type: "object", required });
const item = { ...record(["item_id", "group", "kind", "name", "mime", "size_bytes", "hidden", "status", "created_at"]), properties: { item_id: id, origin_hash: text } };
const job = record(["job_id", "recipe", "status", "item_ids", "created_at"]);
const listed = { ...item, properties: { item_id: id, name: text } };
const itemId = object({ item_id: id });
// A write reads the shelf it changes; the files service asks each action for the permission of what it does.
const read = ["shelf:read"], write = [...read, "shelf:write"];
// The personal store belongs to the Home: Shelf offers these at Home scope, and the project ones for the project each call is for.
/** Clipboard history, device settings and the local folder path stay with the person at this computer. */
const LOCAL: readonly ActionAudience[] = ["user"];
const SHARED: readonly ActionAudience[] = ["user", "workflow", "agent", "mcp"];

const ACTION_TEXT = {
  snapshot: ["shelf.action.snapshot.title", "shelf.action.snapshot.description"],
  "items.list": ["shelf.action.items-list.title", "shelf.action.items-list.description"],
  "items.read": ["shelf.action.items-read.title", "shelf.action.items-read.description"],
  "items.file": ["shelf.action.items-file.title", "shelf.action.items-file.description"],
  "items.admit-folder": ["shelf.action.items-admit-folder.title", "shelf.action.items-admit-folder.description"],
  "items.capture": ["shelf.action.items-capture.title", "shelf.action.items-capture.description"],
  "items.original": ["shelf.action.items-original.title", "shelf.action.items-original.description"],
  "sample.seed": ["shelf.action.sample-seed.title", "shelf.action.sample-seed.description"],
  "items.hide": ["shelf.action.items-hide.title", "shelf.action.items-hide.description"],
  "items.delete": ["shelf.action.items-delete.title", "shelf.action.items-delete.description"],
  "items.restore": ["shelf.action.items-restore.title", "shelf.action.items-restore.description"],
  "items.discard": ["shelf.action.items-discard.title", "shelf.action.items-discard.description"],
  "items.use-material": ["shelf.action.items-use-material.title", "shelf.action.items-use-material.description"],
  "items.edit": ["shelf.action.items-edit.title", "shelf.action.items-edit.description"],
  "jobs.generate": ["shelf.action.jobs-generate.title", "shelf.action.jobs-generate.description"],
  "jobs.extract": ["shelf.action.jobs-extract.title", "shelf.action.jobs-extract.description"],
  "recipe.try": ["shelf.action.recipe-try.title", "shelf.action.recipe-try.description"],
  "jobs.cancel": ["shelf.action.jobs-cancel.title", "shelf.action.jobs-cancel.description"],
  "settings.read": ["shelf.action.settings-read.title", "shelf.action.settings-read.description"],
  "clipboard.add": ["shelf.action.clipboard-add.title", "shelf.action.clipboard-add.description"],
  "clipboard.delete": ["shelf.action.clipboard-delete.title", "shelf.action.clipboard-delete.description"],
  "clipboard.material": ["shelf.action.clipboard-material.title", "shelf.action.clipboard-material.description"],
  "material.preview": ["shelf.action.material-preview.title", "shelf.action.material-preview.description"],
  "material.save": ["shelf.action.material-save.title", "shelf.action.material-save.description"],
} as const;

/** What a command makes is a new item; one made out of another also names that one, which stays as it is. */
const MAKES = { result_subject: { id: "item.item_id" } } as const, OF_ONE = { input_subject: { id: "item_id" } } as const;
/** What it answers with is no item: a clipboard entry, a job, or nothing, since the item it names is out of the Shelf. */
const NO_ITEM = { result_subject: false } as const;
type ShelfNamed = Pick<ActionDefinition["action"], "input_subject" | "result_subject">;
/** Which item each command makes or acts on. No version is told, so an item's own edits are not taken for somebody else's. */
const NAMED: Partial<Record<keyof typeof ACTION_TEXT, ShelfNamed>> = {
  "items.admit-folder": MAKES, "items.capture": MAKES, "sample.seed": MAKES, "clipboard.material": MAKES, "items.use-material": { ...MAKES, ...OF_ONE },
  "items.original": OF_ONE, "items.edit": OF_ONE, "items.hide": { ...OF_ONE, ...NO_ITEM }, "items.delete": { ...OF_ONE, ...NO_ITEM }, "items.restore": { ...OF_ONE, ...NO_ITEM }, "items.discard": { ...OF_ONE, ...NO_ITEM },
  "jobs.generate": { ...OF_ONE, result_subject: { id: "result.item_id" } }, "jobs.extract": { ...OF_ONE, result_subject: { id: "result.item_id" } },
  "jobs.cancel": NO_ITEM, "clipboard.add": NO_ITEM, "clipboard.delete": NO_ITEM, "material.save": { ...OF_ONE, ...NO_ITEM },
};

const define = <O>() => <const S extends ActionSchema>(name: keyof typeof ACTION_TEXT, title: string, description: string, operation: ActionShape, input: S,
  output: ActionSchema, permissions: readonly string[], audiences: readonly ActionAudience[], resultView?: ActionResultView) => {
  const [titleKey, descriptionKey] = ACTION_TEXT[name];
  // The existing HTTP surface never serialized Shelf: recipes run for minutes while the panel keeps reading and cancelling.
  return createActionDefinition<InferActionInput<S>, O>(`shelf.${name}`, operation, { title, description,
    title_text: { key: titleKey }, description_text: { key: descriptionKey },
    scope: "home", scheduling: "concurrent", audiences, permissions, subject_kinds: ["shelf_item"], ...NAMED[name], input_schema: input, output_schema: output, ...(resultView ? { result_view: resultView } : {}),
    // The shelf is the person's one Home-wide store, not a space's: a plugin working in a space never reads or changes it (batch 113 P3).
    space: "home" });
};

type ShelfUndo = NonNullable<ActionDefinition["action"]["undo"]>;
const undoable = <Input, Output>(definition: ActionDefinition<Input, Output>, capability: "restore" | "discard", input: ShelfUndo["input"]): ActionDefinition<Input, Output> =>
  ({ ...definition, action: { ...definition.action, undo: { capability_id: `shelf.items.${capability}`, input } } });
/** The materials stay, and the same job can be started again. */
const startsAgain = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> => ({ ...definition, action: { ...definition.action, nothing_to_undo: true } });
/** A copy just made still has the content it came with. */
const MADE = { item_id: "item.item_id", content_hash: "item.origin_hash" } as const;
const contentHash = { type: "string", pattern: "^[a-f0-9]{64}$" } as const;

const metered = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> =>
  ({ ...definition, action: { ...definition.action, execution: { cost: "metered" } } });

function jobDefinition<const S extends ActionSchema>(name: keyof typeof ACTION_TEXT, title: string, description: string, input: S,
  cost: "none" | "metered", permissions: readonly string[]): ActionDefinition<InferActionInput<S>, ShelfJobOutcome> {
  const definition = define<ShelfJobOutcome>()(name, title, description, "local_write", input,
    object({ job, result: { anyOf: [item, { type: "null" }] }, origin_hash: text }), permissions, SHARED);
  return { ...definition, action: { ...definition.action, execution: { cost } } };
}
const AI_RECIPES = [...METHOD_RECIPES, "shortcut"] as const;

export type { ShelfAdmitActionInput };
export interface ShelfTextView { item_id: string; title: string; text: string; content_hash: string; fingerprint: string }
export const shelfActions = {
  snapshot: define<ShelfSnapshot>()("snapshot", "Read Shelf panel",
    "Read the full Shelf state, including clipboard history, device settings, and local folders, for the local UI only.", "query", object({}), { type: "object", required: ["materials", "results", "clipboard"] }, read, LOCAL),
  list: withResultItems(define<{ materials: ShelfItemRecord[]; results: ShelfItemRecord[]; running_jobs: ShelfJobRecord[] }>()("items.list", "List Shelf materials",
    "List materials, results and running Shelf jobs, excluding clipboard history and device settings.", "query", object({}),
    object({ materials: { type: "array", items: listed }, results: { type: "array", items: listed }, running_jobs: { type: "array", items: job } }), read, SHARED), { list: "materials", id: "item_id", title: "name" }),
  readText: define<ShelfTextView>()("items.read", "Read Shelf text",
    "Read the full current text of one material. Extract text first for images, PDFs and other non-text documents.", "query", itemId,
    object({ item_id: id, title: text, text, content_hash: text, fingerprint: text }), read, SHARED),
  file: define<{ name: string; mime: string; bytes_base64: string }>()("items.file", "Read original Shelf file",
    "Read raw bytes of a Shelf copy or a file inside a Shelf folder.", "query", object({ item_id: id, child: { type: "string", maxLength: 1000 } }, ["item_id"]),
    object({ name: text, mime: text, bytes_base64: text }), read, LOCAL),
  // Defined in the Shelf contract, so another plugin invokes this very definition.
  admit: SHELF_ADMIT_ACTION,
  // Version 2 names no original folder: a folder has no 原件已变 check, and only the platform keeps a path (`original`).
  admitFolder: define<{ item: ShelfItemRecord }>()("items.admit-folder", "Add folder to Shelf",
    "Copy an entire folder selected in the local UI into the Shelf (up to 32 MB).", "local_write",
    object({ name: { type: "string", minLength: 1 }, entries: { type: "array", minItems: 1, items: object({ relative: { type: "string", minLength: 1, maxLength: 1000 },
      bytes_base64: text, mime: { type: "string", maxLength: 200 } }, ["relative", "bytes_base64"]) }, sensitive: { type: "boolean" } }, ["name", "entries"]),
    object({ item }), write, LOCAL),
  capture: undoable(define<ShelfWebsiteReceipt>()("items.capture", "Save web page to Shelf",
    "Save web page content as a material. Workbench links can point to the local computer or intranet. Keep the link if the site returns no usable content.", "local_write",
    object({ url: { type: "string", minLength: 1, maxLength: 4096 } }), object({ item, status: { type: "integer" } }, ["item"]), [...write, "materials:fetch", "materials:fetch_local"], SHARED), "discard", MADE),
  original: define<{ registered: true }>()("items.original", "Register original file",
    "Register the file added from the local UI as the original for this copy so changes are checked before processing; only the platform stores the path.", "local_write",
    itemId, object({ registered: { const: true } }), [...read, "materials:original"], LOCAL),
  sample: define<{ item: ShelfItemRecord }>()("sample.seed", "Add sample material", "Add a sample material to the Shelf.", "local_write", object({}), object({ item }), write, LOCAL),
  hide: undoable(define<{ hidden: true; item_id?: string }>()("items.hide", "Hide from Shelf", "Hide an item from the list. Its copy remains available for later intake.", "local_write", itemId, object({ hidden: { const: true }, item_id: id }, ["hidden"]), write, SHARED), "restore", { item_id: "item_id" }),
  restore: define<{ restored: true }>()("items.restore", "Put back on Shelf", "Show an item that shelf.items.hide hid, or with edited_to put back the text an Agent's shelf.items.edit replaced. Refused once the item changed again.", "local_write",
    object({ item_id: id, edited_to: contentHash }, ["item_id"]), object({ restored: { const: true } }), write, SHARED),
  discard: onlyTakesBack(define<{ discarded: true }>()("items.discard", "Take back a new Shelf copy", "Remove a copy that was just put on the Shelf, using the origin_hash it came with. Refused once the copy was edited or hidden, or while a job uses it. The original stays intact.", "local_write",
    object({ item_id: id, content_hash: contentHash }), object({ discarded: { const: true } }), [...write, "materials:original"], SHARED)),
  delete: define<{ deleted: true }>()("items.delete", "Delete Shelf copy", "Delete a Shelf copy. The original stays intact. A copy in use by a running job cannot be deleted.", "destructive", itemId, object({ deleted: { const: true } }), [...write, "materials:original"], SHARED),
  useAsMaterial: undoable(define<{ item: ShelfItemRecord }>()("items.use-material", "Use result as material", "Copy a result into a new material for another processing step.", "local_write", itemId, object({ item }), write, SHARED), "discard", MADE),
  edit: undoable(define<{ item: ShelfItemRecord; content_hash: string; edited_to?: string }>()("items.edit", "Edit Shelf text", "Edit the text copy without changing the original. Previous bytes are retained. The optional expected_content_hash is advisory and cannot prevent an intervening edit.", "local_write",
    object({ item_id: id, text, expected_content_hash: { type: "string", pattern: "^[a-f0-9]{64}$" } }, ["item_id", "text"]), object({ item, content_hash: text, edited_to: contentHash }, ["item", "content_hash"]), write, SHARED), "restore", { item_id: "item.item_id", edited_to: "edited_to" }),
  generate: jobDefinition("jobs.generate", "Process Shelf materials with AI", "Process Shelf materials with the configured model. This may incur model costs. No terminal command is run.", jobInput(AI_RECIPES), "metered", [...write, "model:invoke", "materials:read", "materials:original"]),
  extract: undoable(jobDefinition("jobs.extract", "Extract Shelf text locally", "Extract text from a PDF, image, Office file or web page file locally, without network access or a model call.", jobInput(["extract_text"]), "none", [...write, "materials:read", "materials:original"]), "discard", { item_id: "result.item_id", content_hash: "result.origin_hash" }),
  tryRecipe: metered(define<ShelfRecipeTrial>()("recipe.try", "Test quick action with materials", "Run the instructions being edited on the selected materials and show the result only in the local UI without creating an item or job record; invokes the model.", "query",
    tryInput(ITEM_KINDS, METHOD_RECIPES), object({ text, material_use: { type: "array", items: record(["item_id", "source", "used"]) }, output_truncated: { const: true } }, ["text", "material_use"]),
    [...read, "model:invoke", "materials:read", "materials:original"], LOCAL)),
  cancelJob: startsAgain(define<{ job: ShelfJobRecord }>()("jobs.cancel", "Cancel Shelf job", "Stop a running job and mark it canceled. Return an already finished job unchanged.", "local_write", object({ job_id: id }), object({ job }), write, SHARED)),
  settings: define<ShelfDeviceSettings>()("settings.read", "Read Shelf settings", "Read local shortcuts, quick action order, and model selection.", "query", object({}), { type: "object" }, read, LOCAL),
  clip: define<{ clip: ShelfClipboardRecord | null }>()("clipboard.add", "Record clipboard entry",
    "Record the local clipboard; items marked concealed such as passwords are not saved.", "local_write",
    clipInput,
    object({ clip: { anyOf: [record(["clip_id", "kind", "body"]), { type: "null" }] } }), write, LOCAL),
  deleteClip: define<{ deleted: true }>()("clipboard.delete", "Delete clipboard entry", "Delete one clipboard history entry.", "destructive", object({ clip_id: id }), object({ deleted: { const: true } }), write, LOCAL),
  clipToMaterial: define<{ item: ShelfItemRecord }>()("clipboard.material", "Add clipboard entry to Shelf", "Add one clipboard history entry to the Shelf.", "local_write", object({ clip_id: id }), object({ item }),
    [...write, "materials:read", "materials:fetch", "materials:fetch_local"], LOCAL),
  searchEntries: shelfSearchEntriesAction,
  subject: shelfSubjectAction,
  readDocument: shelfDocumentsReadAction,
  files: shelfFileEntriesAction,
  fileContent: shelfFileContentAction,
  clipboardSearchEntries: shelfClipboardSearchEntriesAction,
};
export const SHELF_ACTIONS: readonly ActionDefinition[] = Object.values(shelfActions);
export const SHELF_ACTION_PERMISSIONS = [...new Set(SHELF_ACTIONS.flatMap(definition => definition.action.permissions))];

export interface ShelfCaptureControl extends ShelfExecutionControl { readonly localPages?: boolean }

function captureControl(caller: ActionExecutionContext): ShelfCaptureControl {
  // A plugin page's HTTP route also has a human audience. Its source reader must check the exact paste (D-19).
  const localPages = caller.direct_person_entry === true && isDirectHuman(caller) && !caller.parent_action && caller.user_action?.source !== "web";
  return { signal: caller.signal, beforeEffect: caller.beforeEffect, assertCurrent: () => caller.assert_authority_current?.(), localPages };
}

/** The personal Shelf store, bound by the Host to this Home. */
export interface ShelfActionPorts {
  /** Whether a recipe can reach a model now; asked outside any action, so it reads no Shelf file and no other plugin's model list. */
  aiAvailability?(): ActionAvailability;
  snapshot(): ShelfSnapshot | Promise<ShelfSnapshot>;
  settings(): ShelfDeviceSettings;
  admit(input: ShelfAdmitInput, control?: ShelfExecutionControl): ShelfItemRecord | Promise<ShelfItemRecord>;
  admitText(body: string, title?: string, capture?: boolean, control?: ShelfExecutionControl, options?: { sensitive?: boolean }): Promise<ShelfItemRecord>;
  captureUrl(url: string, control?: ShelfCaptureControl): Promise<ShelfWebsiteReceipt>;
  claimOriginal(itemId: string): Promise<void>;
  admitFolder(input: ShelfAdmitFolderInput, control?: ShelfExecutionControl): ShelfItemRecord | Promise<ShelfItemRecord>;
  readChild(itemId: string, relative: string): { name: string; mime: string; bytes: Buffer };
  seedSample(): ShelfItemRecord | Promise<ShelfItemRecord>;
  hide(itemId: string): void | Promise<void>;
  restore(itemId: string, editedTo?: string): void | Promise<void>;
  /** `asMade`: only while it still has that content. */
  deleteCopy(itemId: string, asMade?: string): void | Promise<void>;
  runJob(input: ShelfRunJobInput, control?: ShelfExecutionControl): Promise<ShelfJobOutcome>;
  tryRecipe(input: ShelfTryRecipeInput, control?: ShelfExecutionControl): Promise<ShelfRecipeTrial>;
  cancelJob(jobId: string, control?: ShelfExecutionControl): ShelfJobRecord | Promise<ShelfJobRecord>;
  useAsMaterial(itemId: string): ShelfItemRecord | Promise<ShelfItemRecord>;
  addClipboard(body: string, extra?: ShelfClipboardOptions): ShelfClipboardRecord | null | Promise<ShelfClipboardRecord | null>;
  clipboardToMaterial(clipId: string, control?: ShelfCaptureControl): Promise<ShelfItemRecord>;
  deleteClipboard(clipId: string): void | Promise<void>;
  /** `undoable`: the text it replaces is kept for `restore`. */
  writeCopy(itemId: string, text: string, expectedContentHash?: string, undoable?: boolean): ShelfItemRecord | Promise<ShelfItemRecord>;
  findItem?(itemId: string): ShelfItemRecord | undefined;
  readFile(itemId: string): { item: ShelfItemRecord; bytes: Buffer };
  openFile: import("../service.js").ShelfService["openFile"];
  extract?: ShelfMaterialPorts["extract"];
}

async function resolveItem(ports: ShelfActionPorts, itemId: string): Promise<ShelfItemRecord | undefined> {
  if (ports.findItem) return ports.findItem(itemId);
  const { materials, results } = await ports.snapshot();
  return [...materials, ...results].find(entry => entry.item_id === itemId);
}

export function createShelfActionHandlers(ports: ShelfActionPorts): ActionHandlerBinding[] {
  /** The control of a run that reads materials, once none of them is known to be sensitive (C-03). */
  const runControl = async (targetIds: readonly string[], caller: ActionExecutionContext): Promise<ShelfExecutionControl> => {
    for (const targetId of targetIds) {
      const target = await resolveItem(ports, targetId);
      if (target?.sensitive) {
        throw shelfErrors.forbidden("Sensitive material cannot be processed automatically", { key: "shelf.error.sensitive-processing" }, { floor: "C-03" });
      }
    }
    const beforeEffect = () => caller.beforeEffect();
    await beforeEffect();
    return { signal: caller.signal, beforeEffect, assertCurrent: () => caller.assert_authority_current?.() };
  };
  const runJob = async (input: ShelfRunJobInput, caller: ActionExecutionContext) =>
    ports.runJob(input, await runControl(input.item_ids?.length ? input.item_ids : input.item_id ? [input.item_id] : [], caller));
  const aiReady = ports.aiAvailability ? { availability: (caller: ActionCallContext) => actionAvailabilityForCaller(caller, ports.aiAvailability!()) } : undefined;
  function requireLocalUser(caller: ActionExecutionContext) {
    if (!isDirectPerson(caller) || !isDirectShelfHuman(caller) || caller.parent_action) {
      throw shelfErrors.forbidden("Personal Shelf settings and clipboard require the local user", { key: "common.error.forbidden" }, { floor: "C-03" });
    }
  }
  const MAX_BASE64_LENGTH = 45_000_000;
  const bytes = (encoded: string) => {
    if (encoded.length > MAX_BASE64_LENGTH) throw shelfFileTooLarge();
    if (encoded.length === 0) return Buffer.alloc(0);
    if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
      throw shelfErrors.invalid("Invalid base64 file data", { key: "common.error.invalid" });
    }
    const decoded = Buffer.from(encoded, "base64");
    if (!decoded.byteLength || decoded.toString("base64") !== encoded) throw shelfErrors.invalid("Invalid base64 file data", { key: "common.error.invalid" });
    return decoded;
  };
  return [
    bindActionHandler(shelfActions.snapshot, async (_input, caller) => {
      if (!isDirectShelfHuman(caller)) {
        throw shelfErrors.forbidden("Only the owner can read the Shelf panel snapshot", { key: "shelf.error.sensitive-read" }, { floor: "C-03" });
      }
      return await ports.snapshot();
    }),
    bindActionHandler(shelfActions.list, async (_input, caller) => {
      const { materials, results, running_jobs } = await ports.snapshot();
      const sanitize = (entry: ShelfItemRecord) => entry.sensitive && !isDirectShelfHuman(caller) ? { ...entry, preview_text: null } : entry;
      return { materials: materials.map(sanitize), results: results.map(sanitize), running_jobs: [...running_jobs] };
    }),
    bindActionHandler(shelfActions.readText, async (input, caller) => {
      const meta = await resolveItem(ports, input.item_id);
      assertSensitiveReadable(meta, caller);
      if (meta?.reference_only) throw shelfErrors.missing_output("Reference-only item has no local copy", { key: "shelf.error.reference-only" });
      const found = ports.readFile(input.item_id);
      assertSensitiveReadable(found.item, caller);
      const { payload, fingerprint } = shelfTextMaterial(found);
      return { item_id: input.item_id, title: payload.title, text: payload.text, content_hash: payload.content_hash, fingerprint };
    }),
    bindActionHandler(shelfActions.file, async (input, caller) => {
      const meta = await resolveItem(ports, input.item_id);
      assertSensitiveReadable(meta, caller);
      if (meta?.reference_only) throw shelfErrors.missing_output("Reference-only item has no local copy", { key: "shelf.error.reference-only" });
      if (input.child?.trim()) {
        const file = ports.readChild(input.item_id, input.child.trim());
        return { name: file.name, mime: file.mime, bytes_base64: file.bytes.toString("base64") };
      }
      const found = ports.readFile(input.item_id);
      assertSensitiveReadable(found.item, caller);
      return { name: found.item.name, mime: found.item.mime, bytes_base64: found.bytes.toString("base64") };
    }),
    bindActionHandler(shelfActions.admit, async (input, caller) => {
      const control = { signal: caller.signal, beforeEffect: () => caller.beforeEffect(), assertCurrent: () => caller.assert_authority_current?.() };
      // A link stays a link here: fetching its page is `capture`'s, under its own permissions.
      const typed = input.text?.trim();
      const filename = input.filename?.trim();
      const sensitive = input.sensitive === true
        || (Boolean(filename) && isCredentialPath(filename!))
        || (typeof caller.original_file?.path === "string" && isCredentialPath(caller.original_file.path));
      if (typed) {
        const title = input.title?.trim() || undefined;
        const textSensitive = sensitive || (title && isCredentialPath(title));
        return { item: await ports.admitText(typed, title, false, control, textSensitive ? { sensitive: true } : undefined) };
      }
      if (input.reference_only === true) {
        if (!isDirectShelfHuman(caller)) throw shelfErrors.forbidden("Only the owner can add a reference-only file", { key: "shelf.error.reference-owner" });
        if (!filename) throw shelfErrors.invalid("No file selected", { key: "shelf.error.file-required" });
        return { item: await ports.admit({ filename, reference_only: true, size_bytes: input.size_bytes ?? 0, mime: input.mime?.trim() || undefined, ...(sensitive ? { sensitive: true } : {}) }, control) };
      }
      if (!filename || !input.bytes_base64) throw shelfErrors.invalid("No file selected", { key: "shelf.error.file-required" });
      return { item: await ports.admit({ filename, bytes: bytes(input.bytes_base64), mime: input.mime?.trim() || undefined, ...(sensitive ? { sensitive: true } : {}) }, control) };
    }),
    bindActionHandler(shelfActions.admitFolder, async (input, caller) => {
      const control: ShelfExecutionControl = { signal: caller.signal, beforeEffect: () => caller.beforeEffect(), assertCurrent: () => caller.assert_authority_current?.() };
      control.signal?.throwIfAborted();
      control.assertCurrent?.();
      if (input.entries.length > SHELF_FOLDER_MAX_ENTRIES) throw shelfErrors.invalid("Folder exceeds the file count limit", { key: "shelf.error.folder-file-count", args: { limit: SHELF_FOLDER_MAX_ENTRIES } });
      let totalBytes = 0;
      const entries = input.entries.map(entry => {
        const decoded = bytes(entry.bytes_base64);
        totalBytes += decoded.byteLength;
        if (totalBytes > MATERIAL_FILE_MAX_BYTES) throw shelfErrors.too_large("Folder exceeds the size limit", { key: "shelf.admit.this-folder-is-over-32" });
        return { relative: entry.relative, bytes: decoded, mime: entry.mime || undefined };
      });
      await control.beforeEffect?.();
      control.signal?.throwIfAborted();
      return { item: await ports.admitFolder({ name: input.name.trim(), entries, ...(input.sensitive === true ? { sensitive: true } : {}) }, control) };
    }),
    bindActionHandler(shelfActions.capture, async (input, caller) => {
      if (caller.original_file) throw shelfErrors.forbidden("A local file intake cannot request web capture", { key: "common.error.forbidden" }, { floor: "C-03" });
      if (!isHttpUrl(input.url.trim())) throw shelfErrors.invalid("Expected an HTTP or HTTPS URL", { key: "shelf.error.url-required" });
      return ports.captureUrl(input.url.trim(), captureControl(caller));
    }),
    bindActionHandler(shelfActions.original, async input => { await ports.claimOriginal(input.item_id); return { registered: true as const }; }),
    bindActionHandler(shelfActions.sample, async () => ({ item: await ports.seedSample() })),
    bindActionHandler(shelfActions.hide, async ({ item_id }) => {
      const before = await resolveItem(ports, item_id);
      await ports.hide(item_id);
      return { hidden: true as const, ...(before && !before.hidden ? { item_id } : {}) };
    }),
    bindActionHandler(shelfActions.restore, async input => { await ports.restore(input.item_id, input.edited_to); return { restored: true as const }; }),
    bindActionHandler(shelfActions.discard, async input => { await ports.deleteCopy(input.item_id, input.content_hash); return { discarded: true as const }; }),
    bindActionHandler(shelfActions.delete, async input => { await ports.deleteCopy(input.item_id); return { deleted: true as const }; }),
    bindActionHandler(shelfActions.useAsMaterial, async (input, caller) => {
      assertSensitiveReadable(await resolveItem(ports, input.item_id), caller);
      return { item: await ports.useAsMaterial(input.item_id) };
    }),
    bindActionHandler(shelfActions.edit, async (input, caller) => {
      const current = await resolveItem(ports, input.item_id), written = Buffer.from(input.text, "utf8");
      assertSensitiveReadable(current, caller);
      // Only an Agent's edit runs without the person seeing it first, so only that one keeps what it replaced.
      const undoable = caller.audience === "agent" && !!current?.relative_path && isEditableShelfItem(current) && !written.equals(ports.readFile(input.item_id).bytes);
      const edited = await ports.writeCopy(input.item_id, input.text, input.expected_content_hash, undoable);
      return { item: edited, content_hash: shelfTextMaterial(ports.readFile(input.item_id)).payload.content_hash, ...(undoable ? { edited_to: sha256(written) } : {}) };
    }),
    bindActionHandler(shelfActions.generate, runJob, aiReady),
    bindActionHandler(shelfActions.tryRecipe, async (input, caller) => {
      if (!isDirectShelfHuman(caller)) throw shelfErrors.forbidden("Only the owner can try an action", { key: "common.error.forbidden" });
      return ports.tryRecipe(input, await runControl(input.item_ids, caller));
    }, aiReady),
    bindActionHandler(shelfActions.extract, runJob),
    bindActionHandler(shelfActions.cancelJob, async (input, caller) => ({
      job: await ports.cancelJob(input.job_id, { signal: caller.signal, beforeEffect: () => caller.beforeEffect(), assertCurrent: () => caller.assert_authority_current?.() }),
    })),
    bindActionHandler(shelfActions.settings, (_input, caller) => {
      requireLocalUser(caller);
      return ports.settings();
    }),
    bindActionHandler(shelfActions.clip, async (input, caller) => {
      requireLocalUser(caller);
      return { clip: await ports.addClipboard(input.text, { concealed: input.concealed === true, types: input.types ?? [] }) };
    }),
    bindActionHandler(shelfActions.deleteClip, async (input, caller) => {
      requireLocalUser(caller);
      await ports.deleteClipboard(input.clip_id);
      return { deleted: true as const };
    }),
    bindActionHandler(shelfActions.clipToMaterial, async (input, caller) => {
      requireLocalUser(caller);
      return { item: await ports.clipboardToMaterial(input.clip_id, captureControl(caller)) };
    }),
    ...createShelfSearchHandlers(() => ports.snapshot(), itemId => ports.readFile(itemId), itemId => ports.openFile(itemId), ports.extract),
  ];
}

/** Saving a personal copy into a project writes a project Artifact owned by the person who confirmed it. */
export interface ShelfMaterialPreview { payload: import("../contract.js").ShelfTextMaterial; fingerprint: string }
const defineProject = <O>() => <const S extends ActionSchema>(name: keyof typeof ACTION_TEXT, title: string, description: string, operation: ActionShape, input: S,
  output: ActionSchema, permissions: readonly string[]) => {
  const [titleKey, descriptionKey] = ACTION_TEXT[name];
  return createActionDefinition<InferActionInput<S>, O>(`shelf.${name}`, operation, { title, description,
    title_text: { key: titleKey }, description_text: { key: descriptionKey },
    scheduling: "concurrent", audiences: LOCAL, permissions, subject_kinds: ["shelf_item"], ...NAMED[name], input_schema: input, output_schema: output });
};
const material = object({ title: text, text, content_hash: text, source: { type: "object", required: ["item_id"] } });
export const shelfProjectActions = {
  previewMaterial: defineProject<ShelfMaterialPreview>()("material.preview", "Preview text for Project materials",
    "Preview the full text and fingerprint to save from the Shelf to the current Project materials.", "query", itemId, object({ payload: material, fingerprint: text }), read),
  saveMaterial: defineProject<{ reference: ArtifactReference; version: number; title: string }>()("material.save", "Save to Project materials",
    "Save Shelf text into the current Project materials using the previewed fingerprint (stored as an imported document in Artifacts so project Agents can find it); rejected if content changed.", "local_write",
    object({ item_id: id, expected_fingerprint: { type: "string", minLength: 1 } }),
    object({ reference: ARTIFACT_REFERENCE_SCHEMA, version: { type: "integer", minimum: 1 }, title: text }), [...read, "artifacts:read", "artifacts:write", "actions:invoke"]),
};
export const SHELF_PROJECT_ACTIONS: readonly ActionDefinition[] = Object.values(shelfProjectActions);

export interface ShelfProjectActionPorts {
  readFile(itemId: string): { item: ShelfItemRecord; bytes: Buffer };
  /** Saves the text into the project's knowledge as the caller; the same text saved again keeps its version. */
  publish(payload: ShelfMaterialPreview["payload"], caller: ActionExecutionContext): Promise<ArtifactReference & { version: number }>;
}

export function createShelfProjectActionHandlers(projectId: string, ports: ShelfProjectActionPorts): ActionHandlerBinding[] {
  const current = (caller: ActionCallContext, itemId: string) => {
    if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Saving a Shelf item needs a project", { text_key: "shelf.error.project-required" });
    const found = ports.readFile(itemId);
    if (found.item.sensitive) throw shelfErrors.forbidden("Sensitive material cannot be published to a project", { key: "shelf.error.sensitive-save" }, { floor: "C-03" });
    return shelfTextMaterial(found);
  };
  return [
    bindActionHandler(shelfProjectActions.previewMaterial, (input, caller) => current(caller, input.item_id)),
    bindActionHandler(shelfProjectActions.saveMaterial, async ({ item_id, expected_fingerprint }, caller) => {
      const value = current(caller, item_id);
      if (value.fingerprint !== expected_fingerprint) throw shelfErrors.conflict("Material changed since preview", { key: "shelf.error.material-changed" });
      await caller.beforeEffect();
      const { version_uuid, version } = await ports.publish(value.payload, caller);
      return { reference: { version_uuid }, version, title: value.payload.title };
    }),
  ];
}
