import { EFFECT_CLASSES, type ActionDefinition, type EffectClass, type ExactActionReference } from "../platform/actions.js";
import { ACTION_SUBJECT_SCHEMA, defineActionUsagesAction, inputSchemaFor, type ActionSubject } from "../platform/action-types-meta.js";
import { SKILL_APPLIES_TO_SCHEMA } from "../platform/plugin-agent.js";
import { HOME_PLATFORM_BLOCKS, PRESENTATION_BLOCK_GIVES, PRESENTATION_BLOCK_LOOKS, PRESENTATION_FIELD_ROLES, PRESENTATION_FORM_KINDS, PRESENTATION_LEDE_SENTENCES_SCHEMA, presentationLedeLatestSchema, PRESENTATION_OUTLINE_NODE_SCHEMA, PRESENTATION_VALUE_STATES, SURFACE_SLOT_KINDS, type PresentationBlockAnswer, type PresentationBlockDeclaration, type PresentationBlockGives, type PresentationBlockLook, type FieldRole, type FormKind, type HomePlatformBlock, type PresentationLedeLatest, type PresentationLedeSentence, type PresentationStartForm, type PresentationValueState, type SurfaceSlotKind } from "../platform/presentation.js";
import { OWNED_TEXT_REF_SCHEMA, type OwnedTextRef } from "../platform/ui-surface-types.js";
import { CONTEXT_RELATION_TYPES, type ContextRelationType } from "../modules/context-ledger.js";
import { HOME_BLOCK_WIDTHS, type HomeBlockWidth } from "./home-blocks.js";
import { SKILL_SELECTION_SCHEMA, SKILLS_READ_PERMISSION, type SkillCatalogEntry } from "./skills.js";

// The composition service's public contract (specs/shared-sources-and-surfaces §6; the service is batch 15's, specs/surface-composition).
// Given who is looking, where and at what, it lays out what to show, in which form, with which fields and actions, from the plugins'
// presentation declarations and fixed rules. The page reads object values from their owners. Home cards can carry the current
// overview's text reference and its arguments. Both actions are declared here and
// registered by the service under `SURFACES_PROVIDER_ID`.

export const SURFACES_PROVIDER_ID = "system.surfaces";

/** What the person is doing (IUI §5, basis 4). The first slice's rules do not read it; it is there for the assistant's composition. */
export const SURFACE_TASKS = ["writing", "reviewing", "finding", "handing-off", "discussing"] as const;
export type SurfaceTask = (typeof SURFACE_TASKS)[number];

/**
 * A place. A `plugin-slot` names the plugin and one of its contributions' slots (`UiSlotDescriptor.slot_id`, a slot with `accepts_forms`);
 * no other kind takes either. `plugin_id` names where, never who asks.
 */
export interface SurfaceSlot { kind: SurfaceSlotKind; plugin_id?: string; slot_id?: string }
export interface SurfaceRequest {
  slot: SurfaceSlot;
  subjects?: ActionSubject[];
  /** Conversation only. A unique subset of `subjects`, where the response delivered the object rather than mentioning it. */
  delivery_subjects?: ActionSubject[];
  /** Conversation or discussion only. Open the folded subjects in this same place. */
  expanded?: true;
  task?: SurfaceTask;
}

/**
 * The operations the platform gives without a declaration; each is still carried out by its owner (「放进」 by the plugin it puts into).
 * An item's action `ref` is one of these or `capability_id@version` of an action in the directory.
 */
export const SURFACE_GENERIC_OPERATIONS = ["open", "peek", "place", "hand_off"] as const;

/** Written beside the button, from the action's metadata, never from a declaration (IUI-08). */
export const SURFACE_CONSEQUENCES = ["external", "cost", "irreversible"] as const;
export type SurfaceConsequence = (typeof SURFACE_CONSEQUENCES)[number];

export interface SurfaceItemAction {
  ref: string;
  /** Required for directory actions. Generic operations do not name a provider. */
  provider_id?: string;
  primary: boolean;
  /** Input key → field key, as the declaration's `input_from`; never a value. The value is read with the authority of the click. */
  prepared_input?: Record<string, string>;
  consequence?: SurfaceConsequence[];
}

export interface SurfaceItemNotice { reason: OwnedTextRef; next?: SurfaceItemAction }

export interface SurfaceItem {
  subject: ActionSubject;
  /** From the plugin directory, for plan B's colour block and band; never what a plugin says. */
  owner_plugin_id: string;
  form: FormKind;
  state: PresentationValueState;
  /** The time of the old values as returned by the authorised reader, when known. */
  read_at?: string;
  /** Which fields to show. Their values are not here: the page reads them with the owner's values action. */
  fields: Array<{ key: string; role: FieldRole }>;
  actions: SurfaceItemAction[];
  notices?: SurfaceItemNotice[];
  /** Objects shown as this one, joined by a relation of `CONTEXT_RELATION_TYPES`. One the caller cannot read is left out. */
  merged?: Array<{ subject: ActionSubject; owner_plugin_id: string; relation: ContextRelationType }>;
}

/**
 * What was left out of a group. Only `disabled`: a `forbidden` count would itself tell what the caller cannot see. `count` and
 * `owner_plugin_id` go to the `user` audience only; to a plugin a group says no more than that something was left out.
 */
export interface SurfaceExclusion { reason: "disabled"; count?: number; owner_plugin_id?: string }

/** The release the person saw. Navigation and commands must recheck this installation at the time of the click. */
export interface SurfaceInstallationRef {
  scope: "project" | "home";
  install_id: string;
  installation_generation: string;
  manifest_digest: string;
}

/** A concrete directory action. A card never carries a generic operation or prepared inputs. */
export type SurfaceCardAction = Pick<SurfaceItemAction, "ref" | "primary" | "consequence"> & { provider_id: string };

export type SurfaceHomeStart = { installation: SurfaceInstallationRef; action: SurfaceCardAction } &
  ({ kind: "invoke" } | ({ kind: "form" } & PresentationStartForm));
export type SurfaceHomeEnable =
  | { kind: "project_membership"; installation: SurfaceInstallationRef & { scope: "project" }; action: SurfaceCardAction; expected_revision: string }
  | { kind: "project_installation"; installation: SurfaceInstallationRef & { scope: "project" }; action: SurfaceCardAction }
  | { kind: "home_plugin_settings"; installation: SurfaceInstallationRef & { scope: "home" } };

export interface SurfacePluginCard {
  revision?: string;
  summary?: OwnedTextRef;
  note?: OwnedTextRef;
  start?: SurfaceHomeStart[];
  open?: { kind: "stage"; installation: SurfaceInstallationRef; view_id: string };
  enable?: SurfaceHomeEnable;
  /** With `disabled`: the person is only trying it in their own space, and it is back here by itself once they keep it. */
  on_trial?: true;
  /** How many more the plugin has than the home read of it. */
  rest?: number;
  /**
   * The plugin's overview `lede`: a few sentences for the head of the first page, with the label of the writing they are from. The
   * sentences are the plugin's stored words; the label and the invitation are bound to it like every other word of the card.
   */
  lede?: SurfaceLede;
}
export interface SurfaceLede {
  label: OwnedTextRef;
  subject?: ActionSubject;
  as_of?: string;
  sentences: PresentationLedeSentence[];
  invite?: { text: OwnedTextRef; action: OwnedTextRef };
  latest?: PresentationLedeLatest<OwnedTextRef>;
}

/** Every word here is an `OwnedTextRef`: the service binds its owner from the plugin directory, so a page finds the words without asking. */
export interface SurfaceGroup {
  kind: "attention" | "continue" | "plugin" | "slot" | "outline";
  /** Only in a `plugin` or `outline` group. */
  owner_plugin_id?: string;
  /**
   * `disabled` and `undeclared` only in a `plugin` group. `reading` only on the home a person has open: the owner has not answered yet, and
   * the page takes the answer when it comes. `unreadable` says a read failed.
   */
  state: "ok" | "reading" | "unreadable" | "stale" | "disabled" | "undeclared";
  /** With `stale`. */
  read_at?: string;
  excluded?: SurfaceExclusion[];
  /** 「另有 N 件」: counts only what the caller can read; `label` takes `count`. */
  hidden_above?: { count: number; label: OwnedTextRef };
  /** Readable items folded in this group until the person expands the same place. */
  overflow?: { count: number; label?: OwnedTextRef };
  /** Home's trusted card facts, only in a plugin group. */
  plugin_card?: SurfacePluginCard;
  title?: OwnedTextRef;
  /**
   * Only in an `outline` group, on the home after the plugin groups: how far one plugin's own work has come, from its overview's
   * `outline`, in the owner's order. A node names an object shown on this surface: an item of this group, or of the group that
   * already shows it (an object is on a surface once). An object the caller cannot read has no node.
   */
  outline?: SurfaceOutlineNode[];
  items: SurfaceItem[];
}

/** Where an `outline` group's item stands in the tree, and the owner's real count for it. */
export interface SurfaceOutlineNode {
  subject: ActionSubject;
  depth: 0 | 1;
  progress?: { done: number; total: number };
}

export interface SurfaceDescription {
  composed_by: "rules" | "assistant";
  /** The same request, declarations, values, authority and corrections give the same revision (IUI-04); a change of authority alone changes it. */
  revision: string;
  /** The revision of the caller's corrections at this place, which `surfaces.correct@1` takes as `expected_revision`. */
  corrections_revision: string;
  groups: SurfaceGroup[];
  /** Why it is laid out like this (IUI-06). */
  reason?: OwnedTextRef;
}

/**
 * The person's correction at a place: a form for an object (or for a non-home place when `subject` is left out), taking an object away,
 * pinning it with a zero-based order among pinned objects, or resetting the object or the place. Kept per caller and place (IUI-06).
 */
export interface SurfaceCorrectionInput {
  slot: SurfaceSlot;
  subject?: ActionSubject;
  correction: "form" | "remove" | "pin" | "reset";
  form?: FormKind;
  position?: number;
  expected_revision?: string;
}
export interface SurfaceCorrectionResult { corrections_revision: string }

/**
 * One thing a model may put on a surface for the person (IUI §3 principle 4): an action of the directory, which every connected MCP
 * server's tools are too, or a Skill of the catalog. It names the thing and says what choosing it means; its input schema, its body and its
 * connection stay with their owners, and it grants nothing: the click is checked like any other call.
 */
export type SurfaceCandidate = SurfaceActionCandidate | SurfaceSkillCandidate;
interface SurfaceCandidateWords {
  title: string;
  description: string;
  /** Whose it is: the plugin, the platform part, the MCP server or the Skill's pack. */
  provider: string;
}
export interface SurfaceActionCandidate extends SurfaceCandidateWords, Pick<SurfaceCardAction, "ref" | "provider_id" | "consequence"> {
  /** `mcp_tool`: its words come from an outside server. */
  kind: "action" | "mcp_tool";
  effect: EffectClass;
  subject_kinds: string[];
  /** Its declaration asks for input, which has to be prepared or filled in before it runs. */
  needs_input: boolean;
}
export interface SurfaceSkillCandidate extends SurfaceCandidateWords, Pick<SkillCatalogEntry, "when_to_use" | "applies_to"> {
  kind: "skill";
  skill: SkillCatalogEntry["ref"];
}

/** One block an enabled plugin offers here (decision 132): what a page can put, whoever wrote the plugin. */
export interface SurfaceBlockOffer extends Pick<PresentationBlockDeclaration, "gives" | "of" | "look"> {
  readonly plugin_id: string;
  readonly block_id: string;
  readonly title: OwnedTextRef;
}
/** A block where a page has put it: which one, about which object, in which of its variants. */
export interface SurfaceBlockRequest { plugin_id: string; block_id: string; subject?: ActionSubject; choice?: string }
/**
 * `disabled`: its plugin is off here. `unoffered`: no plugin here offers it (removed, or gone from a new version). `answer` is the owner's,
 * with its words still unbound: `owner_prefix` binds them where they are drawn. `looks` are those this answer can take, the one it opens with first.
 */
export type SurfaceBlockResult =
  | { state: "ok"; title: OwnedTextRef; gives: PresentationBlockGives; owner_prefix: string; answer: PresentationBlockAnswer; looks: PresentationBlockLook[] }
  | { state: "forbidden" | "deleted" | "unreadable" | "disabled" | "unoffered"; title?: OwnedTextRef };

const text = { type: "string", minLength: 1 } as const;
const BLOCK_GIVES = { enum: PRESENTATION_BLOCK_GIVES } as const;
const BLOCK_LOOK = { enum: Object.values(PRESENTATION_BLOCK_LOOKS).flat() };
const BLOCK_OFFER_SCHEMA = { type: "object", required: ["plugin_id", "block_id", "title", "gives"],
  properties: { plugin_id: text, block_id: text, title: OWNED_TEXT_REF_SCHEMA, gives: BLOCK_GIVES, of: text, look: BLOCK_LOOK } };
const BLOCK_REQUEST_SCHEMA = { type: "object", required: ["plugin_id", "block_id"], properties: { plugin_id: text, block_id: text, subject: ACTION_SUBJECT_SCHEMA, choice: text } } as const;
const BLOCK_RESULT_SCHEMA = { type: "object", required: ["state"], properties: { state: { enum: ["ok", "forbidden", "deleted", "unreadable", "disabled", "unoffered"] },
  title: OWNED_TEXT_REF_SCHEMA, gives: BLOCK_GIVES, owner_prefix: text, answer: { type: "object" }, looks: { type: "array", items: BLOCK_LOOK } },
  if: { properties: { state: { const: "ok" } } }, then: { required: ["title", "gives", "owner_prefix", "answer", "looks"] } };
const SLOT_SCHEMA = { type: "object", required: ["kind"],
  properties: { kind: { enum: SURFACE_SLOT_KINDS }, plugin_id: text, slot_id: text },
  if: { properties: { kind: { const: "plugin-slot" } } }, then: { required: ["plugin_id", "slot_id"] },
  else: { not: { anyOf: [{ required: ["plugin_id"] }, { required: ["slot_id"] }] } } } as const;
const SUBJECTS_SCHEMA = { type: "array", items: ACTION_SUBJECT_SCHEMA } as const;
const REQUEST_SCHEMA = { type: "object", required: ["slot"], properties: { slot: SLOT_SCHEMA,
  subjects: SUBJECTS_SCHEMA, delivery_subjects: { ...SUBJECTS_SCHEMA, uniqueItems: true }, expanded: { const: true }, task: { enum: SURFACE_TASKS } },
  allOf: [
    { if: { required: ["delivery_subjects"] }, then: { required: ["subjects"], properties: { slot: { properties: { kind: { const: "conversation" } } } } } },
    { if: { required: ["expanded"] }, then: { properties: { slot: { properties: { kind: { enum: ["conversation", "discussion"] } } } } } },
  ] } as const;
const ACTION_SCHEMA = { type: "object", required: ["ref", "primary"], properties: { ref: text, primary: { type: "boolean" },
  provider_id: text, prepared_input: { type: "object", additionalProperties: text }, consequence: { type: "array", items: { enum: SURFACE_CONSEQUENCES }, uniqueItems: true } },
  if: { properties: { ref: { enum: SURFACE_GENERIC_OPERATIONS } } }, then: { not: { required: ["provider_id"] } },
  else: { required: ["provider_id"], properties: { ref: { pattern: "^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$" } } } };
const NOTICE_SCHEMA = { type: "object", required: ["reason"], properties: {
  reason: OWNED_TEXT_REF_SCHEMA, next: { ...ACTION_SCHEMA, required: [...ACTION_SCHEMA.required, "provider_id"] },
} };
const MERGED_SCHEMA = { type: "object", required: ["subject", "owner_plugin_id", "relation"],
  properties: { subject: ACTION_SUBJECT_SCHEMA, owner_plugin_id: text, relation: { enum: Object.values(CONTEXT_RELATION_TYPES) } } };
const ITEM_SCHEMA = { type: "object", required: ["subject", "owner_plugin_id", "form", "state", "fields", "actions"], properties: {
  subject: ACTION_SUBJECT_SCHEMA, owner_plugin_id: text, form: { enum: PRESENTATION_FORM_KINDS }, state: { enum: PRESENTATION_VALUE_STATES },
  read_at: { type: "string", format: "date-time" },
  fields: { type: "array", items: { type: "object", required: ["key", "role"],
    properties: { key: text, role: { enum: PRESENTATION_FIELD_ROLES } } } },
  actions: { type: "array", items: ACTION_SCHEMA }, notices: { type: "array", items: NOTICE_SCHEMA }, merged: { type: "array", items: MERGED_SCHEMA } },
  if: { properties: { state: { const: "stale" } } }, then: {}, else: { not: { required: ["read_at"] } } };
const EXCLUSION_SCHEMA = { type: "object", required: ["reason"],
  properties: { reason: { const: "disabled" }, count: { type: "integer", minimum: 1 }, owner_plugin_id: text } };
const REVISION = text;
const INSTALLATION = { type: "object", required: ["scope", "install_id", "installation_generation", "manifest_digest"],
  properties: { scope: { enum: ["project", "home"] }, install_id: text, installation_generation: text, manifest_digest: text } } as const;
export const PROJECT_INSTALLATION = { ...INSTALLATION, properties: { ...INSTALLATION.properties, scope: { const: "project" } } } as const;
const HOME_INSTALLATION = { ...INSTALLATION, properties: { ...INSTALLATION.properties, scope: { const: "home" } } };
const CARD_ACTION = { type: "object", required: ["ref", "provider_id", "primary"], properties: {
  ref: { ...ACTION_SCHEMA.properties.ref, ...ACTION_SCHEMA.else.properties.ref, not: { enum: SURFACE_GENERIC_OPERATIONS } }, provider_id: ACTION_SCHEMA.properties.provider_id,
  primary: ACTION_SCHEMA.properties.primary, consequence: ACTION_SCHEMA.properties.consequence,
} };
const START_SCHEMA = { oneOf: [
  { type: "object", required: ["kind", "action", "installation"],
    properties: { kind: { const: "invoke" }, action: CARD_ACTION, installation: INSTALLATION } },
  { type: "object", required: ["kind", "action", "installation", "view_id", "panel"],
    properties: { kind: { const: "form" }, action: CARD_ACTION, installation: INSTALLATION,
      view_id: text, panel: text } },
] };
const ENABLE_SCHEMA = { oneOf: [
  { type: "object", required: ["kind", "installation", "action", "expected_revision"],
    properties: { kind: { const: "project_membership" }, installation: PROJECT_INSTALLATION, action: CARD_ACTION, expected_revision: REVISION } },
  { type: "object", required: ["kind", "installation", "action"],
    properties: { kind: { const: "project_installation" }, installation: PROJECT_INSTALLATION, action: CARD_ACTION } },
  { type: "object", required: ["kind", "installation"],
    properties: { kind: { const: "home_plugin_settings" }, installation: HOME_INSTALLATION } },
] };
const PLUGIN_CARD_SCHEMA = { type: "object", properties: {
  revision: { type: "string" },
  summary: OWNED_TEXT_REF_SCHEMA, note: OWNED_TEXT_REF_SCHEMA,
  start: { type: "array", minItems: 1, uniqueItems: true, items: START_SCHEMA },
  open: { type: "object", required: ["kind", "installation", "view_id"],
    properties: { kind: { const: "stage" }, installation: INSTALLATION, view_id: text } },
  enable: ENABLE_SCHEMA, on_trial: { const: true }, rest: { type: "integer", minimum: 1 },
  lede: { type: "object", required: ["label", "sentences"], properties: {
    label: OWNED_TEXT_REF_SCHEMA, subject: ACTION_SUBJECT_SCHEMA, as_of: { type: "string", format: "date-time" }, sentences: PRESENTATION_LEDE_SENTENCES_SCHEMA,
    invite: { type: "object", required: ["text", "action"], properties: { text: OWNED_TEXT_REF_SCHEMA, action: OWNED_TEXT_REF_SCHEMA } }, latest: presentationLedeLatestSchema(OWNED_TEXT_REF_SCHEMA) } },
} };
const GROUP_SCHEMA = { type: "object", required: ["kind", "state", "items"], properties: {
  kind: { enum: ["attention", "continue", "plugin", "slot", "outline"] }, owner_plugin_id: text, state: { enum: ["ok", "reading", "unreadable", "stale", "disabled", "undeclared"] },
  read_at: { type: "string", format: "date-time" }, excluded: { type: "array", items: EXCLUSION_SCHEMA },
  hidden_above: { type: "object", required: ["count", "label"], properties: { count: { type: "integer", minimum: 1 }, label: OWNED_TEXT_REF_SCHEMA } },
  overflow: { type: "object", required: ["count"], properties: { count: { type: "integer", minimum: 1 }, label: OWNED_TEXT_REF_SCHEMA } },
  plugin_card: PLUGIN_CARD_SCHEMA, title: OWNED_TEXT_REF_SCHEMA, items: { type: "array", items: ITEM_SCHEMA },
  outline: { type: "array", items: PRESENTATION_OUTLINE_NODE_SCHEMA } },
  allOf: [
    { if: { properties: { kind: { const: "plugin" } } }, then: {}, else: { not: { required: ["plugin_card"] } } },
    { if: { properties: { kind: { const: "outline" } } }, then: { required: ["outline", "owner_plugin_id", "title"] }, else: { not: { required: ["outline"] } } },
  ] };
const DESCRIPTION_SCHEMA = { type: "object", required: ["composed_by", "revision", "corrections_revision", "groups"], properties: {
  composed_by: { enum: ["rules", "assistant"] }, revision: REVISION, corrections_revision: REVISION, groups: { type: "array", items: GROUP_SCHEMA }, reason: OWNED_TEXT_REF_SCHEMA } };
// `expected_revision` stays a top-level property, where the Kernel looks for the version a command commits from.
const CORRECTION_SCHEMA = { type: "object", required: ["slot", "correction"], properties: {
  slot: SLOT_SCHEMA, subject: ACTION_SUBJECT_SCHEMA, correction: { enum: ["form", "remove", "pin", "reset"] }, form: { enum: PRESENTATION_FORM_KINDS },
  position: { type: "integer", minimum: 0 }, expected_revision: REVISION },
  oneOf: [
    { properties: { correction: { const: "form" } }, required: ["form"], not: { required: ["position"] } },
    { properties: { correction: { const: "remove" } }, required: ["subject"], not: { anyOf: [{ required: ["form"] }, { required: ["position"] }] } },
    { properties: { correction: { const: "pin" } }, required: ["subject", "position"], not: { required: ["form"] } },
    { properties: { correction: { const: "reset" } }, not: { anyOf: [{ required: ["form"] }, { required: ["position"] }] } },
  ] } as const;

const CANDIDATE_WORDS = { title: { type: "string" }, description: { type: "string" }, provider: { type: "string" } } as const;
const CANDIDATE_SCHEMA = { oneOf: [
  { type: "object", required: ["kind", "title", "description", "provider", "ref", "provider_id", "effect", "subject_kinds", "needs_input"],
    properties: { kind: { enum: ["action", "mcp_tool"] }, ...CANDIDATE_WORDS, ref: text, provider_id: text, consequence: ACTION_SCHEMA.properties.consequence,
      effect: { enum: EFFECT_CLASSES }, subject_kinds: { type: "array", items: text }, needs_input: { type: "boolean" } } },
  { type: "object", required: ["kind", "title", "description", "provider", "skill", "applies_to"],
    properties: { kind: { const: "skill" }, ...CANDIDATE_WORDS, skill: SKILL_SELECTION_SCHEMA, when_to_use: { type: "string" }, applies_to: SKILL_APPLIES_TO_SCHEMA } },
] };

/** Declared only: the composition service registers them (batch 15 S-1). The first slice is for the person and for plugins (§10 item 4). */
export const surfaceCompositionActions = {
  /** Deterministic in the first slice: no model is called. Concurrent because it waits for each owner's values action. */
  compose: {
    capability_id: "surfaces.compose",
    operation: "query",
    action: { title: "Compose a surface", description: "Determine what to show for the caller, location and object, including presentation, fields and actions. Exclude field values and prepared inputs except original plugin overview excerpts on Home. Do not call a model.",
      kind: "query", scope: "project", effect: "read", scheduling: "concurrent", audiences: ["user", "plugin"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<SurfaceRequest>()(REQUEST_SCHEMA), output_schema: DESCRIPTION_SCHEMA, output_type: "surfaces.description" },
  } as ActionDefinition<SurfaceRequest, SurfaceDescription>,
  /** The person's own layout, so only the person corrects it. Committed from the corrections revision the description gave. */
  correct: {
    capability_id: "surfaces.correct",
    operation: "command",
    action: { title: "Correct a surface", description: "Save the person's layout, removal and pinning choices for the next visit to this location. Affect only that person.",
      kind: "operation", scope: "project", effect: "local_write", audiences: ["user"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<SurfaceCorrectionInput>()(CORRECTION_SCHEMA),
      output_schema: { type: "object", required: ["corrections_revision"], properties: { corrections_revision: REVISION } } },
  } as ActionDefinition<SurfaceCorrectionInput, SurfaceCorrectionResult>,
  /** Read from the caller's own directory and Skill catalog on every call, for a surface that lets a model choose among all of it. The home and its cards ask for less and list their own. */
  candidates: {
    capability_id: "surfaces.candidates",
    operation: "query",
    action: { title: "List what a surface can be composed from", description: "List every action, connected MCP tool and enabled Skill this person can use here and an AI may propose, with its exact identity, purpose, owner, effect and whether it needs input. Return no input schemas or Skill bodies. Run nothing.",
      kind: "query", scope: "project", effect: "read", scheduling: "concurrent", audiences: ["user"], permissions: [SKILLS_READ_PERMISSION], subject_kinds: [],
      input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} }),
      output_schema: { type: "object", required: ["candidates"], properties: { candidates: { type: "array", items: CANDIDATE_SCHEMA } } } },
  } as ActionDefinition<Record<string, never>, { candidates: SurfaceCandidate[] }>,
  /** Reads no owner: only what the enabled plugins declare and this caller can read. */
  blocks: {
    capability_id: "surfaces.blocks.list",
    operation: "query",
    action: { title: "List display blocks", description: "List the figures, charts and pictures that enabled plugins offer to be shown on a page, with what each gives and the kind of object it is about. Read no values.",
      kind: "query", scope: "project", effect: "read", scheduling: "concurrent", audiences: ["user", "plugin", "agent"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} }),
      output_schema: { type: "object", required: ["blocks"], properties: { blocks: { type: "array", items: BLOCK_OFFER_SCHEMA } } } },
  } as ActionDefinition<Record<string, never>, { blocks: SurfaceBlockOffer[] }>,
  /** Every block is read from its owner with the caller's own permissions; one that fails says so and costs the others nothing. */
  readBlocks: {
    capability_id: "surfaces.blocks.read",
    operation: "query",
    action: { title: "Read display blocks", description: "Read the current figures or pictures of display blocks, in the order asked for, with the looks each can be drawn in. No changes or model calls.",
      kind: "query", scope: "project", effect: "read", scheduling: "concurrent", audiences: ["user", "plugin", "agent"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<{ blocks: SurfaceBlockRequest[] }>()({ type: "object", required: ["blocks"], properties: { blocks: { type: "array", items: BLOCK_REQUEST_SCHEMA } } }),
      output_schema: { type: "object", required: ["results"], properties: { results: { type: "array", items: BLOCK_RESULT_SCHEMA } } } },
  } as ActionDefinition<{ blocks: SurfaceBlockRequest[] }, { results: SurfaceBlockResult[] }>,
};

// ---- the person's home layout (batch 113 home cut 1; user 12-06: one layout per person, a change takes effect at once, undo goes back one
// step, and 「恢复默认」 brings the arrangement the plugins declare back) ----------------------------------------------------------------

/** The page's own blocks: the sentences that open it, 「自你上次来」, the conversations with work left in them, what is new in the outside sessions the person follows, and the plugins' outlines. */
export { HOME_PLATFORM_BLOCKS, type HomePlatformBlock };
/** How a plugin block draws its objects. */
export const HOME_BLOCK_FORMS = ["row", "card"] as const;
export const HOME_PICTURE_HEIGHTS = ["short", "medium", "tall"] as const;
/** How much of the page's six columns a block takes. A narrow page puts every block on its own row. */
export { HOME_BLOCK_WIDTHS, type HomeBlockWidth };

/** What every block has, whatever is in it. `id` is the block's own, so the same content can stand on the page twice. */
export interface HomeBlockFrame {
  id: string;
  /** Left out: the whole row. */
  width?: HomeBlockWidth;
  /** The name the person gave it, in place of its own. */
  name?: string;
  untitled?: true;
  /** A quiet ground behind it. */
  tinted?: true;
  hidden?: true;
}
/**
 * What stands in a block, in the order the person put them. A `plugin` block shows that plugin's own objects as rows or cards and a `figure` block
 * one of its declared blocks (`presentation.blocks`), a `view` block what the plugin draws itself (`ui.views[].slot: "home"`); a `text` block is plain text, drawn as text and never as markup (C-05); a `piece` is the
 * person's own content, kept beside the layout: a picture keeps its shape, or fills the `height` it was given, `whole` when nothing of it may be cut off. `count` is how many rows a block opens with: the rest are one press away. A `kept` block is one
 * this version does not know: it is carried as it came and not drawn, so an older device never loses what a newer one put. Nothing here caps
 * how many there may be.
 */
export type HomeBlockContent =
  | { kind: "platform"; block: HomePlatformBlock; count?: number }
  | { kind: "plugin"; plugin_id: string; form?: (typeof HOME_BLOCK_FORMS)[number]; count?: number }
  | { kind: "figure"; plugin_id: string; block_id: string; subject?: ActionSubject; choice?: string; look?: PresentationBlockLook }
  | { kind: "view"; plugin_id: string; view_id: string }
  | { kind: "text"; body: string }
  | { kind: "piece"; piece_id: string; height?: (typeof HOME_PICTURE_HEIGHTS)[number]; whole?: true }
  | { kind: "kept"; value: Record<string, unknown> };
export type HomeBlock = HomeBlockFrame & HomeBlockContent;
/** What a plugin draws itself and offers for the home. Its title is already in the page's language. */
export interface HomeViewOffer { plugin_id: string; view_id: string; title: string; height: "short" | "medium" | "tall" }
/** Per-row override folded into the person's home layout (batch 113 home cut 1b). */
export interface HomeRowOverride {
  subject: ActionSubject;
  hidden?: true;
  form?: FormKind;
  pinned_position?: number;
}
export interface HomeLayout { blocks: HomeBlock[]; row_overrides?: HomeRowOverride[] }
/** The person's home as it is arranged now: `layout` null is the default arrangement. `can_undo` while there is a step to go back. */
export interface HomeLayoutState { layout: HomeLayout | null; can_undo: boolean;
  /** On a write that changed it: names that change, for `surfaces.home-layout.undo` to take back that one and no other. */
  change_id?: string }

const blockCount = { type: "integer", minimum: 1 } as const;
const homeBlock = <const Required extends readonly string[], const Properties extends Record<string, unknown>>(required: Required, properties: Properties) => ({ type: "object", required: ["id", "kind", ...required], properties: {
  id: text, width: { enum: HOME_BLOCK_WIDTHS }, name: { type: "string" }, untitled: { const: true }, tinted: { const: true }, hidden: { const: true }, ...properties } } as const);
const HOME_BLOCK_SCHEMA = { oneOf: [
  homeBlock(["block"], { kind: { const: "platform" }, block: { enum: HOME_PLATFORM_BLOCKS }, count: blockCount }),
  homeBlock(["plugin_id"], { kind: { const: "plugin" }, plugin_id: text, form: { enum: HOME_BLOCK_FORMS }, count: blockCount }),
  homeBlock(["plugin_id", "block_id"], { kind: { const: "figure" }, plugin_id: text, block_id: text, subject: ACTION_SUBJECT_SCHEMA, choice: text, look: BLOCK_LOOK }),
  homeBlock(["plugin_id", "view_id"], { kind: { const: "view" }, plugin_id: text, view_id: text }),
  homeBlock(["body"], { kind: { const: "text" }, body: { type: "string" } }),
  homeBlock(["piece_id"], { kind: { const: "piece" }, piece_id: text, height: { enum: HOME_PICTURE_HEIGHTS }, whole: { const: true } }),
  homeBlock(["value"], { kind: { const: "kept" }, value: { type: "object" } }),
] } as const;
const HOME_ROW_OVERRIDE_SCHEMA = { type: "object", required: ["subject"], properties: {
  subject: ACTION_SUBJECT_SCHEMA, hidden: { const: true }, form: { enum: PRESENTATION_FORM_KINDS }, pinned_position: { type: "integer", minimum: 0 },
} } as const;
export const HOME_LAYOUT_SCHEMA = { type: "object", required: ["blocks"],
  properties: { blocks: { type: "array", items: HOME_BLOCK_SCHEMA }, row_overrides: { type: "array", items: HOME_ROW_OVERRIDE_SCHEMA } } } as const;

/**
 * The person's own content on the home: a picture, a drawing, a page the assistant made and a card kept from a conversation. A piece never
 * changes once written: an edit writes a new one and the block points at it, so stepping the layout back brings the content back with it.
 */
export type HomePieceContent =
  | { kind: "picture"; asset: string; media_type: string; pixel_width: number; pixel_height: number; alt: string }
  | { kind: "ink"; view_width: number; view_height: number; strokes: HomeInkStroke[] }
  | { kind: "page"; html: string; css: string; js: string; asked: string }
  | { kind: "card"; items: HomeCardItem[] };
export const HOME_INK_TONES = ["ink", "accent", "amber", "red"] as const;
/** `points` run x, y, x, y in the drawing's own measure. */
export interface HomeInkStroke { tone: (typeof HOME_INK_TONES)[number]; size: number; points: number[] }
/** One thing on a kept card: an object, a figure, or something to do. Only references are kept; what they show and allow is read again each time. `off`: taken off, and can be put back. `done_at`: when the person last had it done from a card. `unsure`: it was started and nobody knows whether it was done, so the person is told to look before doing it again. */
export type HomeCardItem = (
  | { kind: "object"; subject: ActionSubject }
  | { kind: "figure"; plugin_id: string; block_id: string; subject?: ActionSubject }
  | { kind: "action"; title: string; summary: string; reference: ExactActionReference; input: Record<string, unknown>; done_at?: string; unsure?: true }) & { off?: true };
export interface HomePiece { piece_id: string; content: HomePieceContent; created_at: string }
/** A picture as it was kept, before a piece shows it. */
export interface HomePictureKept { asset: string; media_type: string }

const measure = { type: "number", exclusiveMinimum: 0 } as const;
const FIGURE_REF = { plugin_id: text, block_id: text, subject: ACTION_SUBJECT_SCHEMA } as const;
const TAKEN_OFF = { const: true } as const;
export const HOME_PIECE_CONTENT_SCHEMA = { oneOf: [
  { type: "object", required: ["kind", "asset", "media_type", "pixel_width", "pixel_height", "alt"], properties: { kind: { const: "picture" }, asset: text, media_type: text,
    pixel_width: measure, pixel_height: measure, alt: { type: "string" } } },
  { type: "object", required: ["kind", "view_width", "view_height", "strokes"], properties: { kind: { const: "ink" }, view_width: measure, view_height: measure,
    strokes: { type: "array", items: { type: "object", required: ["tone", "size", "points"], properties: { tone: { enum: HOME_INK_TONES }, size: measure,
      points: { type: "array", minItems: 2, items: { type: "number" } } } } } } },
  { type: "object", required: ["kind", "html", "css", "js", "asked"], properties: { kind: { const: "page" }, html: { type: "string" }, css: { type: "string" }, js: { type: "string" }, asked: { type: "string" } } },
  { type: "object", required: ["kind", "items"], properties: { kind: { const: "card" }, items: { type: "array", minItems: 1, items: { oneOf: [
    { type: "object", required: ["kind", "subject"], properties: { kind: { const: "object" }, off: TAKEN_OFF, subject: ACTION_SUBJECT_SCHEMA } },
    { type: "object", required: ["kind", "plugin_id", "block_id"], properties: { kind: { const: "figure" }, off: TAKEN_OFF, ...FIGURE_REF } },
    { type: "object", required: ["kind", "title", "summary", "reference", "input"], properties: { kind: { const: "action" }, off: TAKEN_OFF, title: text, summary: { type: "string" }, reference: { type: "object", required: ["capability_id", "provider_id"], properties: { capability_id: text, provider_id: text } }, input: { type: "object" }, unsure: TAKEN_OFF, done_at: { type: "string", format: "date-time" } } },
  ] } } } },
] } as const;

const HOME_LAYOUT_STATE_SCHEMA = { type: "object", required: ["layout", "can_undo"],
  properties: { layout: { oneOf: [{ type: "null" }, HOME_LAYOUT_SCHEMA] }, can_undo: { type: "boolean" }, change_id: text } };
const UNDO_LAYOUT = { undo: { capability_id: "surfaces.home-layout.undo", input: { change_id: "change_id" } } } as const;
const homeLayoutAction = (title: string, description: string) => ({ title, description, kind: "operation" as const, scope: "project" as const,
  effect: "local_write" as const, audiences: ["user" as const, "agent" as const], permissions: [], subject_kinds: [], output_schema: HOME_LAYOUT_STATE_SCHEMA });

/** `pieces` are the new contents this arrangement points at, written with it or not at all. */
export interface HomeLayoutSave {
  layout: HomeLayout;
  pieces?: Pick<HomePiece, "piece_id" | "content">[];
  /** An assistant drawing changes just this block, if it still shows the page the person asked to edit. */
  replacing?: { block_id: string; piece_id: string; suggest_name?: true };
  /** For a merge or a kept card, the layout the change was based on, including an empty home. */
  reviewed_layout?: HomeLayout | null;
}

const homeUsages = defineActionUsagesAction("surfaces.home-layout.usages", "Home page usages", []);

/**
 * The person's own home layout, kept per person in the project and carried only to the person's own devices. The person and the assistant
 * working for them read and change it; a change is saved as it is and drawn at once, with one step back (no confirmation, no draft, no
 * comparison of versions on one machine).
 */
export const homeLayoutActions = {
  read: {
    capability_id: "surfaces.home-layout.read",
    operation: "query",
    action: { title: "View home layout", description: "Read the person's home layout for the project, including block order, visibility and item counts. Return the default if no layout has been saved.",
      kind: "query", scope: "project", effect: "read", audiences: ["user", "agent"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} }), output_schema: HOME_LAYOUT_STATE_SCHEMA },
  } as ActionDefinition<Record<string, never>, HomeLayoutState>,
  save: {
    capability_id: "surfaces.home-layout.save",
    operation: "command",
    action: { ...homeLayoutAction("Customize home", "Save this person's home layout for the project and apply it immediately. Keep the prior layout for undo. Other people are unaffected. This only arranges that page; it shows nothing in the conversation."), ...UNDO_LAYOUT,
      input_schema: inputSchemaFor<HomeLayoutSave>()({ type: "object", required: ["layout"], properties: { layout: HOME_LAYOUT_SCHEMA,
        replacing: { type: "object", required: ["block_id", "piece_id"], properties: { block_id: text, piece_id: text, suggest_name: { const: true } } },
        reviewed_layout: { oneOf: [{ type: "null" }, HOME_LAYOUT_SCHEMA] },
        pieces: { type: "array", items: { type: "object", required: ["piece_id", "content"], properties: { piece_id: text, content: HOME_PIECE_CONTENT_SCHEMA } } } } }) },
  } as ActionDefinition<HomeLayoutSave, HomeLayoutState>,
  undo: {
    capability_id: "surfaces.home-layout.undo",
    operation: "command",
    action: { ...homeLayoutAction("Undo a layout change", "Restore the previous project home layout. Undoing again returns to the layout just replaced. Give change_id to take back only that change: refused once the layout changed again."),
      input_schema: inputSchemaFor<{ change_id?: string }>()({ type: "object", properties: { change_id: text } }) },
  } as ActionDefinition<{ change_id?: string }, HomeLayoutState>,
  reset: {
    capability_id: "surfaces.home-layout.reset",
    operation: "command",
    action: { ...homeLayoutAction("Reset home layout", "Reset the project home layout to its default and keep the previous one for undo."), ...UNDO_LAYOUT,
      input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} }) },
  } as ActionDefinition<Record<string, never>, HomeLayoutState>,
  /** What stands on it of a plugin, or keeps an action of one: for whoever asks where that is used. */
  usages: { ...homeUsages, action: { ...homeUsages.action, audiences: ["user", "agent"] } } as typeof homeUsages,
};
