import type { PLATFORM_RECEIVE_STATION, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { BoundedInferenceReceipt } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { FILE_COPY_INTAKE_INPUT_TYPE, FILE_COPY_INTAKE_OUTPUT_TYPE, type ActionAvailability, type ActionDefinition, type ActionError, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { objectLinkTemplate } from "@molis-ai/molis-work-contracts/platform/object-link";
import type { MaterialExtractor, MaterialPage, MaterialWebsiteReader } from "@molis-ai/molis-work-contracts/services/materials";
import type { PluginOwnerFilesReader } from "@molis-ai/molis-work-contracts/platform/plugin";
import { admitInput } from "./action-schema.js";
import type { StoredMaterialUse } from "./material-use.js";
export interface ShelfSlide { number: number; total: number; preview?: MaterialPage["preview"] }

export type { ShelfAdmitActionInput, ShelfRunJobInput, ShelfTryRecipeInput } from "./action-schema.js";

export const SHELF_PLUGIN_ID = "system.shelf" satisfies typeof PLATFORM_RECEIVE_STATION;

// L5-16: the Host parses Shelf's complete JSON write request in memory.
export const SHELF_WRITE_BODY_BYTES = 3_000_000;

/** Execution authority is supplied by the Host, never by a serialized Shelf request. */
/** The result of fetching a website. Only the item is stored in the shelf catalog. */
export interface ShelfWebsiteReceipt { item: ShelfItemRecord; status?: number }
/** How far a run is: reading its materials one by one, then waiting for the model, which gets them all in one request. */
export type ShelfRunProgress = { readonly phase: "reading"; readonly at: number; readonly total: number } | { readonly phase: "writing" };
export interface ShelfExecutionControl { signal?: AbortSignal; beforeEffect?(): void | Promise<void>; assertCurrent?(): void }
/**
 * The platform's material readers, as Shelf's store uses them. The original-file three are the platform's register of the file the
 * person handed in, kept under the Shelf item's id: the store never names a path.
 */
export interface ShelfMaterialPorts {
  /** No page is returned when a direct capture should keep only the link. */
  readWebsite?(...args: Parameters<MaterialWebsiteReader>): Promise<Awaited<ReturnType<MaterialWebsiteReader>> | undefined>;
  extract?: MaterialExtractor; imageTextAvailable?(): boolean;
  /** Whether `extract` reads a file of this name. */
  reads?(file_name: string): boolean;
  claimOriginal?(item_id: string): Promise<void>;
  readOriginal?(item_id: string, request?: { signal?: AbortSignal }): Promise<{ bytes: Uint8Array }>;
  releaseOriginal?(item_id: string): Promise<void>;
}

export interface ShelfModelSelection { readonly provider_id: string; readonly model_id: string }
export type ShelfAiStatus = ({ readonly available: true; readonly reason: null } | Extract<ActionAvailability, { available: false }>) & {
  readonly selected: ShelfModelSelection | null;
  /** `vision` is the person's mark in model settings: true it reads pictures, false it does not, absent when not marked (decision 51 ③). */
  readonly choices: readonly (ShelfModelSelection & { readonly label: string; readonly vision?: boolean })[];
};
/** Sources are the shelf's own copies, named by the store and never accepted from an Action input; `files` reads them. */
export interface ShelfAiPorts {
  status(selection?: ShelfModelSelection | null): ShelfAiStatus;
  generate(input: {
    recipe: Exclude<ShelfRecipeId, "extract_text">; option_id: string | null;
    /** The person's own words for this run, and the built-in action they stand in for, if any. */
    shortcut?: Pick<ShelfShortcutAction, "prompt" | "replaces">;
    selection: ShelfModelSelection; files: PluginOwnerFilesReader;
    sources: readonly {
      item_id: string; relative_path: string; name: string; kind: ShelfItemKind; mime: string;
      /** Pinned at admission. Only these children and these bytes belong to a folder. */
      folder?: { children: readonly ShelfFolderChild[]; copy_hash: string };
    }[];
    /** Fewer usable materials than this and the model is not asked. */
    minimum_count: number;
    /** Told once the materials are read and before the model is asked, so a run that then fails can still say which ones it could use. */
    used?(lines: readonly StoredMaterialUse[]): void;
  }, control: ShelfExecutionControl): Promise<{ text: string; execution?: BoundedInferenceReceipt; truncated?: boolean }>;
}

/** Provenance of an explicitly imported personal copy, never an execution authority. */
export interface ShelfArtifactSource {
  project_id: string;
  project_path: string;
  reference: ArtifactReference;
  producer_plugin_id: string;
  content_hash: string;
}
export interface ShelfArtifactPreview {
  title: string;
  text: string;
  source: ShelfArtifactSource;
  fingerprint: string;
}

/**
 * Shelf text the person explicitly saves into a project's knowledge, with where it came from. The project keeps it as an imported
 * document; the personal Shelf copy may change independently.
 */
export interface ShelfTextMaterial {
  title: string;
  text: string;
  content_hash: string;
  source: { item_id: string; kind: ShelfItemKind; group: ShelfItemGroup; source_item_ids: string[]; job_id: string | null; artifact?: ShelfArtifactSource };
}

/**
 * `shelf.items.admit`, defined once: Shelf registers its handler for this definition, and another plugin that puts a
 * file it made into the person's Shelf (Images' 放进置物架) invokes it through the action directory, never reaching
 * Shelf's implementation. Admitting reads the shelf and writes the copy, and reads a PDF's text for its preview (`materials:read`).
 * It fetches nothing and names no original file: those are `shelf.items.capture` and `shelf.items.original`.
 */
export const SHELF_ADMIT_ACTION: ActionDefinition<InferActionInput<typeof admitInput>, { item: ShelfItemRecord }> = {
  capability_id: "shelf.items.admit", operation: "command",
  action: {
    title: "Add to Shelf", description: "Place a copy of a file or text on the Shelf. Keep URLs in the text as links without fetching pages. The original stays unchanged.", kind: "operation", effect: "local_write",
    title_text: { key: "shelf.action.items-admit.title" }, description_text: { key: "shelf.action.items-admit.description" },
    scope: "home", scheduling: "concurrent", audiences: ["user", "workflow", "agent", "mcp"], permissions: ["shelf:read", "shelf:write", "materials:read"], subject_kinds: ["shelf_item"], result_subject: { id: "item.item_id" },
    undo: { capability_id: "shelf.items.discard", input: { item_id: "item.item_id", content_hash: "item.origin_hash" } },
    input_type: FILE_COPY_INTAKE_INPUT_TYPE, output_type: FILE_COPY_INTAKE_OUTPUT_TYPE,
    input_schema: admitInput,
    output_schema: {
      type: "object",
      properties: { item: { type: "object", properties: { item_id: { type: "string" }, origin_hash: { type: "string" } }, required: ["item_id", "group", "kind", "name", "mime", "size_bytes", "hidden", "status", "created_at"] } },
      required: ["item"],
    },
    result_view: { summary: "Material received", title_pointer: "/item/name",
      link: { label: "Open material", href_template: objectLinkTemplate({ surface: SHELF_PLUGIN_ID, id: "{/item/item_id}", title: "{/item/name}" }) } },
  },
};

export type ShelfItemGroup = "material" | "result" | "clipboard";
export type ShelfItemKind =
  | "pdf"
  | "image"
  | "text"
  | "markdown"
  | "url"
  | "website"
  | "file"
  | "folder";
export type ShelfJobStatus = "pending" | "running" | "succeeded" | "failed" | "cancelled";
export type ShelfRecipeId =
  | "extract_text"
  | "summarize"
  | "extract_structure"
  | "translate"
  | "to_markdown"
  | "redact"
  | "combine"
  /** A user's own action: one sentence, run on the copy. */
  | "shortcut";
/** The built-in actions that follow a method, which the person may put their own words in place of. */
export type ShelfMethodRecipe = Exclude<ShelfRecipeId, "extract_text" | "shortcut">;

/** A result row is `failed` when the run broke; it may then carry no file at all. */
export type ShelfItemStatus = "done" | "failed";

/** One file inside a staged folder. Folders expand in place, never as a second directory. */
export interface ShelfFolderChild {
  readonly relative: string;
  readonly name: string;
  readonly kind: ShelfItemKind;
  readonly size_bytes: number;
}

/** Dictionary words, kept as a key so each reader gets them in their own language. */
export interface ShelfUseReason { readonly text_key: string; readonly text_args?: ActionError["text_args"] }

/**
 * What became of one picked material in the run that made a result. Every pick has a line; a file inside a picked folder has one of its
 * own (`inside`) only when it was left out or not read whole.
 */
export interface ShelfMaterialUse {
  readonly item_id: string;
  /** The material's name, or `folder/file`. */
  readonly source: string;
  readonly inside?: true;
  readonly used: boolean;
  /** Why it was left out, or why only part of it was read. */
  readonly reason: string | null;
}

/** Whether something can read an item, or what stands in the way. */
export type ShelfReadable = "yes" | "sensitive" | "reference_only" | "no_ocr" | "format";
/** Who can read an item: this device on its own, and a model through a request. */
export interface ShelfItemReadable { readonly device: ShelfReadable; readonly model: ShelfReadable }
/** An item on a snapshot, marked with who can read it now. Never stored: the readers are this device's. */
export interface ShelfSnapshotItem extends ShelfItemRecord {
  /** An edited copy has a different revision from its original, even if the preview looks the same. */
  readonly edited_hash?: string;
  readonly readable: ShelfItemReadable;
  /** What lies there is text to read as it is: a note, a table, code, a web address. Not a page's or a document's markup. */
  readonly words: boolean;
}

export interface ShelfItemRecord {
  readonly material_use?: readonly ShelfMaterialUse[];
  /** The model stopped at its length limit, so the end may be missing. */
  readonly output_truncated?: true;
  readonly item_id: string;
  readonly artifact_source?: ShelfArtifactSource;
  /**
   * Set on a snapshot, never stored: for a copy that came from a project (`artifact_source`), `true` when that project no longer exists and
   * `false` when it does; absent when the plugin could not ask. The copy stays either way (BL-680, 用户 2026-10-26 弹窗决定); the page says
   * where it came from is gone.
   */
  readonly origin_project_deleted?: boolean;
  readonly group: ShelfItemGroup;
  readonly kind: ShelfItemKind;
  readonly name: string;
  /** Empty when a failed run left nothing to take away. */
  readonly relative_path: string;
  readonly mime: string;
  readonly size_bytes: number;
  readonly origin_hash: string;
  readonly hidden: boolean;
  readonly created_at: string;
  readonly source_item_id: string | null;
  readonly source_item_ids: readonly string[];
  readonly job_id: string | null;
  readonly preview_text: string | null;
  readonly status: ShelfItemStatus;
  readonly failure_reason: string | null;
  readonly children: readonly ShelfFolderChild[];
  /** True when the file matched a C-03 credential path (D12): kept for the person, unreadable to plugins and AI. */
  readonly sensitive?: boolean;
  /** True when a file over `MATERIAL_FILE_MAX_BYTES` was admitted by reference only without copying its bytes into Shelf (D12). */
  readonly reference_only?: boolean;
}

/** Persist only the facts needed to describe a refusal in the reader's language. */
export type ShelfJobFailure = Pick<ActionError, "code" | "text_key" | "text_args">;

export interface ShelfJobRecord {
  readonly execution?: BoundedInferenceReceipt;
  readonly job_id: string;
  readonly recipe: ShelfRecipeId;
  readonly status: ShelfJobStatus;
  readonly item_id: string;
  readonly item_ids: readonly string[];
  readonly option_id: string | null;
  readonly runtime: string;
  readonly result_item_id: string | null;
  readonly isolation: string;
  readonly error: ShelfJobFailure | null;
  readonly created_at: string;
  readonly finished_at: string | null;
}

export interface ShelfClipboardRecord {
  readonly clip_id: string;
  readonly kind: "text" | "url";
  /** The copied text, whole; lists name it by `clipLabel` and store no title (decision 91). */
  readonly body: string;
  readonly created_at: string;
  readonly fingerprint: string;
}

export type ShelfRecipeTone = "slate" | "blue" | "ochre" | "plum" | "clay";

export interface ShelfRecipeChoice<Words = TextRef> {
  readonly id: string;
  readonly hint?: Words;
  readonly title: Words;
}

export interface ShelfRecipeAvailability<Words = TextRef> {
  readonly recipe: ShelfRecipeId;
  readonly available: boolean;
  readonly label: Words;
  readonly short_title: Words;
  readonly blurb: Words;
  readonly tone: ShelfRecipeTone;
  readonly reason: string | null;
  readonly accepts: readonly ShelfItemKind[];
  readonly output_file: string;
  readonly needs_network: boolean;
  readonly requires_agent: boolean;
  readonly minimum_count: number;
  readonly choice_label: Words;
  readonly choice_hint?: Words;
  readonly choices: readonly ShelfRecipeChoice<Words>[];
  readonly default_choice: string;
}

export interface ShelfSnapshot {
  readonly ai?: ShelfAiStatus;
  readonly materials: readonly ShelfSnapshotItem[];
  readonly results: readonly ShelfSnapshotItem[];
  readonly clipboard: readonly ShelfClipboardRecord[];
  readonly recipes: readonly ShelfRecipeAvailability[];
  readonly current_clip_id: string | null;
  /** Whether this device can read text out of an image on its own. */
  readonly image_text: boolean;
  /** Jobs still going, so another surface can show progress or cancel them. */
  readonly running_jobs: readonly ShelfJobRecord[];
  /** Device settings the workbench needs to paint: actions and their order. */
  readonly settings: ShelfDeviceSettings;
  /** The revision of the action bar shown in this snapshot, for compare-and-set edits. */
  readonly action_bar_revision: string;
  /** Where the copies live, so a drag-out can hand the real file to macOS. */
  readonly root: string;
}

/** Device-local plugin preferences. Not project data and not Molis appearance. */
export type ShelfHotKeySlot = "toggle" | "capture" | "files";

export interface ShelfHotKeyChord {
  readonly key_code: number;
  readonly carbon_modifiers: number;
}

export interface ShelfHotKeys {
  readonly toggle: ShelfHotKeyChord;
  readonly capture: ShelfHotKeyChord;
  readonly files: ShelfHotKeyChord;
}

/** One line of instruction the user keeps; it runs on the copy like a recipe. */
// R8 Shelf shortcut catalog defaults (A4 #29), shared by both editors and the owner.
export const DEFAULT_SHORTCUT_KINDS: readonly ShelfItemKind[] = ["pdf", "markdown", "text", "website", "file"];

export interface ShelfShortcutAction {
  readonly id: string;
  /** Empty only with `replaces`: the built-in action then keeps its own name, in each reader's language. */
  readonly name: string;
  /** Empty with `replaces`: the built-in action's own kinds hold. */
  readonly kinds: readonly ShelfItemKind[];
  readonly prompt: string;
  /**
   * The built-in action these words stand in for when the person runs it from the Shelf. It keeps that action's place on the bar, its
   * choices, its minimum and its output file. An Agent, a Workflow or an MCP client asking for that action still gets the built-in method.
   */
  readonly replaces?: ShelfMethodRecipe;
}

/** One run of an action's words on real materials that files nothing: no item, no job row. */
export interface ShelfRecipeTrial {
  readonly text: string;
  readonly material_use: readonly ShelfMaterialUse[];
  readonly output_truncated?: true;
}

/** In-panel keys. Unlike the global chords these may be bare keys. */
export type ShelfPanelKeySlot = "hide" | "paste" | "copy" | "delete";

export interface ShelfPanelKeyChord {
  readonly code: string;
  readonly meta: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

export type ShelfPanelKeys = Readonly<Record<ShelfPanelKeySlot, ShelfPanelKeyChord>>;

export interface ShelfDeviceSettings {
  readonly model_selection?: ShelfModelSelection | null;
  readonly drop_wheel_enabled: boolean;
  readonly hotkeys: ShelfHotKeys;
  readonly panel_keys: ShelfPanelKeys;
  readonly shortcuts: readonly ShelfShortcutAction[];
  /** Action bar order: recipe ids and `shortcut:<id>`. */
  readonly action_order: readonly string[];
  readonly hidden_actions: readonly string[];
}

export interface ShelfSettingsPatch {
  readonly model_selection?: ShelfModelSelection | null;
  readonly drop_wheel_enabled?: boolean;
  readonly hotkeys?: Partial<ShelfHotKeys>;
  readonly panel_keys?: Partial<ShelfPanelKeys>;
  readonly shortcuts?: readonly ShelfShortcutAction[];
  readonly action_order?: readonly string[];
  readonly hidden_actions?: readonly string[];
}

export interface ShelfFolderEntryInput {
  readonly relative: string;
  readonly bytes: Uint8Array;
  readonly mime?: string;
}

export interface ShelfAdmitFolderInput {
  readonly name: string;
  readonly entries: readonly ShelfFolderEntryInput[];
  readonly sensitive?: boolean;
}

export interface ShelfAdmitInput {
  readonly artifact_source?: ShelfArtifactSource;
  readonly filename: string;
  readonly bytes?: Uint8Array;
  readonly mime?: string;
  readonly sensitive?: boolean;
  readonly reference_only?: boolean;
  readonly size_bytes?: number;
}

export interface ShelfJobOutcome {
  readonly job: ShelfJobRecord;
  readonly result: ShelfItemRecord | null;
  readonly origin_hash: string;
}

/** Local setting groups updated atomically; the action bar order refers to the shortcuts it contains. */
export const SHELF_PREFERENCE_FIELDS = {
  "shelf.drop_wheel": ["drop_wheel_enabled"],
  "shelf.hotkeys": ["hotkeys"],
  "shelf.panel_keys": ["panel_keys"],
  "shelf.model": ["model_selection"],
  "shelf.action_bar": ["shortcuts", "action_order", "hidden_actions"],
} as const;
export type ShelfPreferenceKey = keyof typeof SHELF_PREFERENCE_FIELDS;
export function shelfPreferenceKey(key: string): key is ShelfPreferenceKey { return Object.hasOwn(SHELF_PREFERENCE_FIELDS, key); }
