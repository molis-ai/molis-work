import { inputSchemaFor } from "./action-types-meta.js";
import type { ActionDefinition } from "./actions.js";
import type { StateRingFamily, StateRingState } from "./ui-core-types.js";
import type { TextRef } from "./ui-surface-types.js";

// ── plugin-role-protocols.ts ──

/**
 * Typed role protocols for plugin-to-plugin discovery (Audit #10, PEQ-09).
 * Providers tag their public actions with these input/output types; consumers discover providers through
 * `services.actions.directory` by role instead of pinning a provider ID or action ID.
 */

type TypedActionShape = { readonly input_type?: string; readonly output_type?: string };

/** Role 1: File-copy intake (e.g. saving a generated image or file copy into a receiver such as Shelf). */
export const FILE_COPY_INTAKE_INPUT_TYPE = "molis.file.intake.input.v1";
export const FILE_COPY_INTAKE_OUTPUT_TYPE = "molis.file.intake.output.v1";

export function isFileCopyIntakeAction(action: TypedActionShape): boolean {
  return action.input_type === FILE_COPY_INTAKE_INPUT_TYPE && action.output_type === FILE_COPY_INTAKE_OUTPUT_TYPE;
}

/** Role 2: Fixed-artifact / process-item Markdown document export (used alongside `isArtifactPreviewAction`). */
export const ARTIFACT_DOCUMENT_INPUT_TYPE = "molis.artifacts.document.request.v1";
export const ARTIFACT_DOCUMENT_OUTPUT_TYPE = "molis.artifacts.document.v1";

export function isArtifactDocumentAction(action: TypedActionShape): boolean {
  return action.input_type === ARTIFACT_DOCUMENT_INPUT_TYPE && action.output_type === ARTIFACT_DOCUMENT_OUTPUT_TYPE;
}

/** Role 3: Material-to-document generation (4 roles discovered together on one provider). */
export const DOCUMENT_GENERATION_ROLES = ["generate", "generations.get", "generations.list", "document.get"] as const;
export type DocumentGenerationRole = (typeof DOCUMENT_GENERATION_ROLES)[number];

/**
 * An unedited preset is a choice, never a localized instruction. A person's own nonblank text
 * takes precedence over the initial choice. Persist only the effective choice or the exact words.
 * The provider owns the wording. Retry restores the same choice and the original material snapshots.
 */
export const DOCUMENT_GENERATION_MODE = {
  type: "string", enum: ["compose", "verify", "synthesize"],
  description: "Choose compose for a draft, verify for a verification checklist or synthesize to combine documents. Leave instructions empty for a preset.",
} as const;
export type DocumentGenerationMode = (typeof DOCUMENT_GENERATION_MODE.enum)[number];
export const DOCUMENT_GENERATION_REQUIREMENTS = [
  { properties: { instructions: { type: "string", minLength: 1, pattern: "\\S" } }, required: ["instructions"] },
  { properties: { instructions: { const: "" } }, required: ["mode", "instructions"] },
] as const;

export const DOCUMENT_GENERATION_PROTOCOL: Record<DocumentGenerationRole, { readonly input_type: string; readonly output_type: string }> = {
  "generate": {
    input_type: "molis.docgen.generate.input.v1",
    output_type: "molis.docgen.generate.output.v1",
  },
  "generations.get": {
    input_type: "molis.docgen.get.input.v1",
    output_type: "molis.docgen.get.output.v1",
  },
  "generations.list": {
    input_type: "molis.docgen.list.input.v1",
    output_type: "molis.docgen.list.output.v1",
  },
  "document.get": {
    input_type: "molis.docgen.document.input.v1",
    output_type: "molis.docgen.document.output.v1",
  },
};

export function documentGenerationRoleOf(action: TypedActionShape): DocumentGenerationRole | null {
  return DOCUMENT_GENERATION_ROLES.find(role =>
    DOCUMENT_GENERATION_PROTOCOL[role].input_type === action.input_type
    && DOCUMENT_GENERATION_PROTOCOL[role].output_type === action.output_type) ?? null;
}

/** Role 4: Cross-device work-progress continuity (3 roles discovered on one provider; viewer callers only need read roles). */
export const WORK_PROGRESS_CONTINUITY_ROLES = ["states.read", "progress.record", "progress.receipt"] as const;
export type WorkProgressContinuityRole = (typeof WORK_PROGRESS_CONTINUITY_ROLES)[number];

export const WORK_PROGRESS_CONTINUITY_PROTOCOL: Record<WorkProgressContinuityRole, { readonly input_type: string; readonly output_type: string }> = {
  "states.read": {
    input_type: "molis.work.continuity.states.input.v1",
    output_type: "molis.work.continuity.states.output.v1",
  },
  "progress.record": {
    input_type: "molis.work.continuity.record.input.v1",
    output_type: "molis.work.continuity.record.output.v1",
  },
  "progress.receipt": {
    input_type: "molis.work.continuity.receipt.input.v1",
    output_type: "molis.work.continuity.receipt.output.v1",
  },
};

/**
 * Role 6: Image generation (4 roles discovered together on one provider): the image models the person set up, starting one
 * picture, reading that job's state (never asking the service again), and reading a finished picture's bytes. The plugin studio
 * draws its proposals through whichever plugin declares all four, so the platform names no image plugin.
 */
export const IMAGE_GENERATION_ROLES = ["models.list", "generate", "generations.get", "image.read"] as const;
export type ImageGenerationRole = (typeof IMAGE_GENERATION_ROLES)[number];

export const IMAGE_GENERATION_PROTOCOL: Record<ImageGenerationRole, { readonly input_type: string; readonly output_type: string }> = {
  "models.list": {
    input_type: "molis.imagegen.models.input.v1",
    output_type: "molis.imagegen.models.output.v1",
  },
  "generate": {
    input_type: "molis.imagegen.generate.input.v1",
    output_type: "molis.imagegen.generate.output.v1",
  },
  "generations.get": {
    input_type: "molis.imagegen.get.input.v1",
    output_type: "molis.imagegen.get.output.v1",
  },
  "image.read": {
    input_type: "molis.imagegen.image.input.v1",
    output_type: "molis.imagegen.image.output.v1",
  },
};

// ── plugin-state-machines.ts ──

export interface StateMachineDeclaration<State extends string = string> {
  readonly machine_id: string;
  readonly version: number;
  readonly states: Readonly<Record<State, StateRingFamily>>;
  readonly initial: State;
  readonly terminal: readonly State[];
}

/** Platform owner of the read-only state machine registry (specs/state-machine-platform §4.4). */
export const STATE_MACHINES_PROVIDER_ID = "system.state-machines";

/**
 * One owner's declared machines, as the registry projects them from a definition or an installation's stored Manifest. Metadata
 * only: no business value, no secret, no content. `unknown` says why the machines could not be read; nothing is guessed.
 */
export interface StateMachineRegistryEntry {
  readonly owner: "platform" | "plugin";
  /** The declaring plugin; the owning package for a platform machine. */
  readonly owner_id: string;
  readonly scope: "platform" | "home" | "project";
  readonly source: "platform" | "installed";
  /** The installation the entry was read for; null for a platform machine and for a built-in plugin not installed in the caller's scope. */
  readonly install_id: string | null;
  /** That installation's lifecycle state; null where `install_id` is. */
  readonly installation_state: string | null;
  readonly machines: readonly StateMachineDeclaration[];
  readonly unknown?: "manifest_unavailable" | "declaration_invalid";
}

export interface StateMachineListResult {
  readonly entries: readonly StateMachineRegistryEntry[];
  /** Why no plugin has an entry: this host runs without a Home, or nothing is built in or installed in the caller's scope. */
  readonly empty_reason?: "no_home" | "no_plugins_in_scope";
}

export interface StateMachineGetResult {
  /** The owner's entry holding only the requested machine; null when no readable declaration has that id in the caller's scope. */
  readonly entry: StateMachineRegistryEntry | null;
}

const MACHINE_SCHEMA = {
  type: "object", required: ["machine_id", "version", "states", "initial", "terminal"],
  properties: {
    machine_id: { type: "string", minLength: 1 },
    version: { type: "integer", minimum: 1 },
    states: { type: "object", additionalProperties: { type: "string", maxLength: 32 } },
    initial: { type: "string" },
    terminal: { type: "array", items: { type: "string" } },
  },
} as const;

const ENTRY_SCHEMA = {
  type: "object", required: ["owner", "owner_id", "scope", "source", "install_id", "installation_state", "machines"],
  properties: {
    owner: { type: "string", enum: ["platform", "plugin"] },
    owner_id: { type: "string", minLength: 1, maxLength: 200 },
    scope: { type: "string", enum: ["platform", "home", "project"] },
    source: { type: "string", enum: ["platform", "installed"] },
    install_id: { type: ["string", "null"], maxLength: 200 },
    installation_state: { type: ["string", "null"], maxLength: 32 },
    machines: { type: "array", items: MACHINE_SCHEMA },
    unknown: { type: "string", enum: ["manifest_unavailable", "declaration_invalid"] },
  },
} as const;

export const stateMachineActions = {
  list: {
    capability_id: "state_machines.list", operation: "query",
    action: {
      kind: "query", effect: "read", scope: "home", audiences: ["user", "agent", "mcp"], permissions: [], subject_kinds: [],
      title: "List state machines",
      description: "List state machines declared by the platform and plugins in scope, including states, families and initial and terminal states. Metadata remains visible for stopped and disabled plugins. No instance data.",
      input_schema: inputSchemaFor<{ plugin_id?: string }>()({
        type: "object",
        properties: { plugin_id: { type: "string", minLength: 1, maxLength: 200 } },
      }),
      output_schema: {
        type: "object", required: ["entries"],
        properties: { entries: { type: "array", items: ENTRY_SCHEMA }, empty_reason: { type: "string", enum: ["no_home", "no_plugins_in_scope"] } },
      },
    },
  } as ActionDefinition<{ plugin_id?: string }, StateMachineListResult>,
  get: {
    capability_id: "state_machines.get", operation: "query",
    action: {
      kind: "query", effect: "read", scope: "home", audiences: ["user", "agent", "mcp"], permissions: [], subject_kinds: [],
      title: "View a state machine",
      description: "Read declaration metadata by machine_id, including states, families, initial and final states and the owning plugin or platform service. No instance data.",
      input_schema: inputSchemaFor<{ machine_id: string; install_id?: string }>()({
        type: "object", required: ["machine_id"],
        properties: {
          machine_id: { type: "string", minLength: 1 },
          install_id: { type: "string", minLength: 1, maxLength: 200 },
        },
      }),
      output_schema: {
        type: "object", required: ["entry"],
        properties: { entry: { anyOf: [ENTRY_SCHEMA, { type: "null" }] } },
      },
    },
  } as ActionDefinition<{ machine_id: string; install_id?: string }, StateMachineGetResult>,
} as const;

// ── presentation-declaration.ts ──

// The intelligent-surface declaration (specs/shared-sources-and-surfaces §5): how a plugin's objects are shown in the four basic forms,
// written in the Manifest's `presentation` field. The composition service (`services/surface-composition`) reads it, and so does a page
// that draws one form on its own (MLN-23). The checks an author and the platform both run are the SDK's (`/presentation`, `/ui`).

/** What a field is for. A form places a field by its role, never by its key (18 roles, D 轨 2026-11-04). */
export const PRESENTATION_FIELD_ROLES = ["title", "status", "summary", "excerpt", "media", "number", "progress", "due_at", "happened_at", "updated_at",
  "actor", "activity", "origin", "version", "relation", "children", "judgment", "held_in"] as const;
/**
 * `activity` is one sentence of what happened last, a `TextRef` the owner gives (a row's second line reads `actor`, `activity` and the time,
 * MLN-23). `judgment` is `{ label, reason? }`, both `TextRef`s: the owner's call on the
 * thing, whose `reason` may be a `literal` sentence the owner writes. `held_in` is a `PresentationHeldIn`. Other values are the owner's plain JSON.
 */
export type FieldRole = (typeof PRESENTATION_FIELD_ROLES)[number];

/** The four basic forms, simplest first: a form an object does not declare steps down to the one before it (IUI-03). `live` and `embed` come in the second slice; `page` is the plugin's own main area and is never declared. */
export const PRESENTATION_FORM_KINDS = ["chip", "row", "card", "peek"] as const;
export type FormKind = (typeof PRESENTATION_FORM_KINDS)[number];

/**
 * What the mark beside a state asks of the person. Display only: it colours the dot and the status tag and never makes an entry in 「等你」,
 * whose one owner is each plugin's `molis_attention_entries` plus `horizontal/attention` (its `reason` says why something came in; this says what you are asked to do).
 */
export const PRESENTATION_ATTENTION_STATES = ["needs_decision", "needs_acceptance", "failed", "partial", "stale"] as const;
export type AttentionState = (typeof PRESENTATION_ATTENTION_STATES)[number];

/**
 * The places a composed surface is drawn (`services/surface-composition`), named here because an action's `when.slots` names them.
 * `plugin-slot` is a slot a plugin's contribution opens with `accepts_forms` (`UiSlotDescriptor`, `platform/ui`). Each is a place of
 * the shell, never a plugin: `shelf` is the platform's own Shelf (docs/system/GLOSSARY.md 「平台部件名」).
 */
export const SURFACE_SLOT_KINDS = ["plugin-slot", "conversation", "discussion", "attention", "home", "shelf", "search", "side", "text"] as const;
export type SurfaceSlotKind = (typeof SURFACE_SLOT_KINDS)[number];

/** The home page's own blocks: the sentences that open it, 「自你上次来」, the conversations with work left in them and the plugins' outlines. */
export const HOME_PLATFORM_BLOCKS = ["lede", "since", "going", "sessions", "outline"] as const;
export type HomePlatformBlock = (typeof HOME_PLATFORM_BLOCKS)[number];

export interface PresentationField {
  readonly key: string;
  readonly role: FieldRole;
  /** A key of the plugin's own words; a `literal` is refused, so no interface word is written past translation. */
  readonly label?: TextRef;
}

/** One of the plugin's own states on the state ring (`ring`, a family name or one of its aliases, as `renderStateRing` takes it). */
export interface PresentationStatusMapping {
  readonly ring: StateRingState;
  readonly attention?: AttentionState;
  /**
   * The plugin's own word for this state, a key of its own words (a `literal` is refused). Shown wherever the platform draws the object,
   * so a state reads the same as on the plugin's page; the ring and the attention mark keep their look and tone. Without it the platform
   * shows its word for the ring family, or the attention mark's word (decision 97: a word belongs to its owner).
   */
  readonly label?: TextRef;
}

export interface PresentationObjectAction {
  /** `capability_id@version` of an action in the directory. The platform's own operations (open, peek, place, hand off) are never declared. */
  readonly ref: string;
  readonly primary?: boolean;
  readonly when?: { readonly status?: readonly string[]; readonly slots?: readonly SurfaceSlotKind[] };
  /** Input key → field key the input is prepared from. Prepared only: nothing is written until the person acts. */
  readonly input_from?: Readonly<Record<string, string>>;
  /** When both conditions are supplied, both must match. This notice takes the place of the original button. */
  readonly unavailable?: {
    readonly when: { readonly status?: readonly string[]; readonly codes?: readonly string[] };
    readonly reason: TextRef;
    /** The reference of another action of this object. Its own input mapping applies. */
    readonly next?: string;
  };
}

export interface PresentationObject {
  /** A search kind or an action's subject kind this plugin already declares; no new type of its own. */
  readonly kind: string;
  readonly fields: readonly PresentationField[];
  /** The plugin's own state, by the field that holds it, mapped onto the state ring and the attention mark. */
  readonly status?: { readonly field: string; readonly map: Readonly<Record<string, PresentationStatusMapping>> };
  /** The fields each form shows. A form left out is not used: the platform steps down to the next simpler one (IUI-03). */
  readonly forms: Readonly<Partial<Record<FormKind, { readonly fields: readonly string[] }>>>;
  readonly actions?: readonly PresentationObjectAction[];
  /** The text form for external Agents, terminals and notifications (IUI §4.5): one line per field key, from the same facts as the drawn forms. */
  readonly text?: { readonly lines: readonly string[] };
  /**
   * This kind can become a work item on the mainline (specs/work-mainline/contract-design.md §4). Its title, state and whether it is done
   * are read from this same declaration (a state on the `done` ring family is done), never written twice. Each part is optional and is
   * `capability_id@version` of this Manifest's own action with the shape `platform/work-items` gives it.
   */
  readonly item?: PresentationItemSource;
}

/** The three optional parts of an item source: 「建成 xx」, the owner's own relation, and the next step. */
export interface PresentationItemSource {
  readonly create?: string;
  /** `create` takes the day the object is for. The page asks the person for it; `required` makes nothing without one. */
  readonly date?: import("./work-schedule-types.js").WorkItemDate;
  /** Marks one object done from the line of matters. */
  readonly complete?: string;
  readonly related?: string;
  readonly next?: string;
}

/** An object's declaration as the platform holds it: with the owning plugin it filled in from its trusted catalog. A declaration never names one. */
/**
 * A declared object with the plugin it belongs to, as it is shown: `owner_prefix` is the first segment of that plugin's keys, from its Manifest
 * (`pluginTextOwner`), so the object's declared words bind to its owner wherever it is drawn, a page included (batch 113 W1-c2).
 */
export type OwnedPresentationObject = PresentationObject & { readonly owner: string; readonly owner_prefix: string };

/** The plugin as a whole on the home page and the Shelf: one of its own query actions, defined with `definePresentationOverviewAction`. */
export interface PresentationOverviewDeclaration {
  readonly capability_id: string;
  /** A sentence that does not change (Feed's 「同步来的资料不算你接下的工作」), so the action does not return it each time. */
  readonly note?: TextRef;
  /**
   * Where the person may start from, at most 3, each one of this Manifest's own actions with an `intake.start` (contract-design §2.4); the
   * action's `start` only picks among these, and a form to open is that intake's `start.open`.
   */
  readonly start?: readonly { readonly capability_id: string }[];
}

/**
 * What a block gives (decision 132): one figure, a set of figures, or pictures. The plugin says only this; how it is drawn is the
 * platform's list (`PRESENTATION_BLOCK_LOOKS`) and the person's choice. Rows and cards of objects are `objects` and `overview`, not a block.
 */
export const PRESENTATION_BLOCK_GIVES = ["value", "series", "media"] as const;
export type PresentationBlockGives = (typeof PRESENTATION_BLOCK_GIVES)[number];

/** The looks each kind of data can take. Which of them a given answer can honestly take is the SDK's `presentationBlockLooks`. */
export const PRESENTATION_BLOCK_LOOKS = {
  value: ["figure", "progress"],
  series: ["columns", "trend", "share", "total", "list"],
  media: ["wall", "single"],
} as const satisfies Record<PresentationBlockGives, readonly string[]>;
export type PresentationBlockLook = (typeof PRESENTATION_BLOCK_LOOKS)[PresentationBlockGives][number];

/** One thing the plugin offers to be shown outside its own page, read by one of its own query actions (`definePresentationBlockAction`). */
export interface PresentationBlockDeclaration {
  /** Stable within the plugin: where a person put the block is kept by it. */
  readonly id: string;
  readonly title: TextRef;
  readonly gives: PresentationBlockGives;
  readonly capability_id: string;
  /** The block is about one object of this kind (a table), picked when it is put on a page. Left out, it is about the plugin as a whole. */
  readonly of?: string;
  /** The look it opens with. Left out, or when the data cannot take it, the first look the data can take. */
  readonly look?: PresentationBlockLook;
}

/** An input form on this Manifest's own stage (`intake.start.open`). The Host checks that the form is bound to the declared start action. */
export interface PresentationStartForm { readonly view_id: string; readonly panel: string }

/**
 * The Manifest's `presentation`. An object it does not declare is still shown, as its icon, name, owner and 「打开」 (IUI-02).
 * `parsePluginManifest` checks it with the SDK's `validatePresentationDeclaration`, the same check an author runs (SSC-06).
 */
export interface PresentationDeclaration {
  readonly objects: readonly PresentationObject[];
  readonly overview?: PresentationOverviewDeclaration;
  /** Figures, charts and pictures the plugin offers to be shown outside its own page. */
  readonly blocks?: readonly PresentationBlockDeclaration[];
}
