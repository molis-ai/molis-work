import type { ActionDefinition } from "../platform/actions.js";
import { inputSchemaFor } from "../platform/action-input.js";
import { ACTION_SUBJECT_SCHEMA, type ActionSubject } from "../platform/action-subjects.js";
import { PRESENTATION_FIELD_ROLES, PRESENTATION_FORM_KINDS, PRESENTATION_LEDE_SENTENCES_SCHEMA, PRESENTATION_OUTLINE_NODE_SCHEMA, PRESENTATION_VALUE_STATES, SURFACE_SLOT_KINDS, type FieldRole, type FormKind,
  type PresentationLedeSentence, type PresentationStartForm, type PresentationValueState, type SurfaceSlotKind } from "../platform/presentation.js";
import { OWNED_TEXT_REF_SCHEMA, type OwnedTextRef } from "../platform/ui-text.js";
import type { ContractDescriptor } from "../platform/package.js";
import { CONTEXT_RELATION_TYPES, type ContextRelationType } from "../modules/context-ledger.js";

// The composition service's public contract (specs/shared-sources-and-surfaces §6; the service is batch 15's, specs/surface-composition).
// Given who is looking, where and at what, it lays out what to show, in which form, with which fields and actions, from the plugins'
// presentation declarations and fixed rules. The page reads object values from their owners. Home cards can carry the current
// overview's text reference and its arguments. Both actions are declared here and
// registered by the service under `SURFACES_PROVIDER_ID`.

/** The composition service's public contract (specs/shared-sources-and-surfaces §6): the two actions are declared, the provider registers them with batch 15's service. */
export const servicesSurfaceCompositionContract = {
  contractId: "io.molis.work.service.surface-composition.v1",
  kind: "service",
  schemaVersion: 1,
  maturity: "partial",
  ssot: "specs/shared-sources-and-surfaces/spec.md",
} as const satisfies ContractDescriptor;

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
  /** Home only. The person's pinned order of canonical plugin ids, applied to visible cards only. */
  home_order?: string[];
  task?: SurfaceTask;
}

/**
 * The operations the platform gives without a declaration; each is still carried out by its owner (「放进」 by the plugin it puts into).
 * An item's action `ref` is one of these or `capability_id@version` of an action in the directory.
 */
export const SURFACE_GENERIC_OPERATIONS = ["open", "peek", "place", "hand_off"] as const;
export type SurfaceGenericOperation = (typeof SURFACE_GENERIC_OPERATIONS)[number];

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
  /**
   * The plugin's overview `lede`: a few sentences for the head of the first page, with the label of the writing they are from. The
   * sentences are the plugin's stored words; the label and the invitation are bound to it like every other word of the card.
   */
  lede?: SurfaceLede;
}
export interface SurfaceLede {
  label: OwnedTextRef;
  as_of?: string;
  sentences: PresentationLedeSentence[];
  invite?: { text: OwnedTextRef; action: OwnedTextRef };
}

/** Every word here is an `OwnedTextRef`: the service binds its owner from the plugin directory, so a page finds the words without asking. */
export interface SurfaceGroup {
  kind: "attention" | "continue" | "plugin" | "slot" | "outline";
  /** Only in a `plugin` or `outline` group. */
  owner_plugin_id?: string;
  /** `disabled` and `undeclared` only in a `plugin` group. */
  state: "ok" | "unreadable" | "stale" | "disabled" | "undeclared";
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
 * The person's correction at a place: a form for an object (or for the whole place when `subject` is left out), taking an object away,
 * pinning it at a position counted from 0, or resetting the object or the place. Kept per caller and place (IUI-06).
 */
export interface SurfaceCorrectionInput {
  slot: SurfaceSlot;
  subject?: ActionSubject;
  correction: "form" | "remove" | "pin" | "reset";
  form?: FormKind;
  position?: number;
  expected_revision: string;
}
export interface SurfaceCorrectionResult { corrections_revision: string }

const text = { type: "string", minLength: 1 } as const;
const SLOT_SCHEMA = { type: "object", required: ["kind"],
  properties: { kind: { enum: SURFACE_SLOT_KINDS }, plugin_id: text, slot_id: text },
  if: { properties: { kind: { const: "plugin-slot" } } }, then: { required: ["plugin_id", "slot_id"] },
  else: { not: { anyOf: [{ required: ["plugin_id"] }, { required: ["slot_id"] }] } } } as const;
const SUBJECTS_SCHEMA = { type: "array", items: ACTION_SUBJECT_SCHEMA } as const;
const REQUEST_SCHEMA = { type: "object", required: ["slot"], properties: { slot: SLOT_SCHEMA,
  subjects: SUBJECTS_SCHEMA, delivery_subjects: { ...SUBJECTS_SCHEMA, uniqueItems: true }, expanded: { const: true }, task: { enum: SURFACE_TASKS },
  home_order: { type: "array", items: text, uniqueItems: true } },
  allOf: [
    { if: { required: ["delivery_subjects"] }, then: { required: ["subjects"], properties: { slot: { properties: { kind: { const: "conversation" } } } } } },
    { if: { required: ["expanded"] }, then: { properties: { slot: { properties: { kind: { enum: ["conversation", "discussion"] } } } } } },
    { if: { required: ["home_order"] }, then: { properties: { slot: { properties: { kind: { const: "home" } } } } } },
  ] } as const;
const ACTION_SCHEMA = { type: "object", required: ["ref", "primary"], properties: { ref: text, primary: { type: "boolean" },
  provider_id: text, prepared_input: { type: "object", additionalProperties: text }, consequence: { type: "array", items: { enum: SURFACE_CONSEQUENCES }, uniqueItems: true } },
  if: { properties: { ref: { enum: SURFACE_GENERIC_OPERATIONS } } }, then: { not: { required: ["provider_id"] } },
  else: { required: ["provider_id"], properties: { ref: { pattern: "^[^@\\s]+@[1-9]\\d*$" } } } };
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
  ref: { ...ACTION_SCHEMA.properties.ref, ...ACTION_SCHEMA.else.properties.ref }, provider_id: ACTION_SCHEMA.properties.provider_id,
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
  enable: ENABLE_SCHEMA,
  lede: { type: "object", required: ["label", "sentences"], properties: {
    label: OWNED_TEXT_REF_SCHEMA, as_of: { type: "string", format: "date-time" }, sentences: PRESENTATION_LEDE_SENTENCES_SCHEMA,
    invite: { type: "object", required: ["text", "action"], properties: { text: OWNED_TEXT_REF_SCHEMA, action: OWNED_TEXT_REF_SCHEMA } } } },
} };
const GROUP_SCHEMA = { type: "object", required: ["kind", "state", "items"], properties: {
  kind: { enum: ["attention", "continue", "plugin", "slot", "outline"] }, owner_plugin_id: text, state: { enum: ["ok", "unreadable", "stale", "disabled", "undeclared"] },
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
const CORRECTION_SCHEMA = { type: "object", required: ["slot", "correction", "expected_revision"], properties: {
  slot: SLOT_SCHEMA, subject: ACTION_SUBJECT_SCHEMA, correction: { enum: ["form", "remove", "pin", "reset"] }, form: { enum: PRESENTATION_FORM_KINDS },
  position: { type: "integer", minimum: 0 }, expected_revision: REVISION },
  oneOf: [
    { properties: { correction: { const: "form" } }, required: ["form"], not: { required: ["position"] } },
    { properties: { correction: { const: "remove" } }, required: ["subject"], not: { anyOf: [{ required: ["form"] }, { required: ["position"] }] } },
    { properties: { correction: { const: "pin" } }, required: ["subject", "position"], not: { required: ["form"] } },
    { properties: { correction: { const: "reset" } }, not: { anyOf: [{ required: ["form"] }, { required: ["position"] }] } },
  ] } as const;

/** Declared only: the composition service registers both (batch 15 S-1). The first slice is for the person and for plugins (§10 item 4). */
export const surfaceCompositionActions = {
  /** Deterministic in the first slice: no model is called. Concurrent because it waits for each owner's values action. */
  compose: {
    capability_id: "surfaces.compose",
    version: 1,
    operation: "query",
    action: { title: "组合操作面", description: "按调用方、位置和对象排出该显示哪些东西、各用什么形态、显示哪些字段、带哪些操作；不含对象字段的值或预备输入（首页上插件在概况里交的开头几句话照原样带上）；不调用模型",
      kind: "query", scope: "project", effect: "read", scheduling: "concurrent", audiences: ["user", "plugin"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<SurfaceRequest>()(REQUEST_SCHEMA), output_schema: DESCRIPTION_SCHEMA, output_type: "surfaces.description" },
  } as ActionDefinition<SurfaceRequest, SurfaceDescription>,
  /** The person's own layout, so only the person corrects it. Committed from the corrections revision the description gave. */
  correct: {
    capability_id: "surfaces.correct",
    version: 1,
    operation: "command",
    action: { title: "纠正操作面", description: "记住你在这个位置换的形态、移走或固定的东西，下次先照这个排；只影响你自己",
      kind: "operation", scope: "project", effect: "local_write", audiences: ["user"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<SurfaceCorrectionInput>()(CORRECTION_SCHEMA),
      output_schema: { type: "object", required: ["corrections_revision"], properties: { corrections_revision: REVISION } } },
  } as ActionDefinition<SurfaceCorrectionInput, SurfaceCorrectionResult>,
};

// ---- the person's home layout (batch 113 home cut 1; user 12-06: one layout per person, a change takes effect at once, undo goes back one
// step, and 「恢复默认」 brings the arrangement the plugins declare back) ----------------------------------------------------------------

/** The page's own blocks: the sentences that open it, 「自你上次来」, the plugins' outlines and 「下一步」. */
export const HOME_PLATFORM_BLOCKS = ["lede", "since", "outline", "next"] as const;
export type HomePlatformBlock = (typeof HOME_PLATFORM_BLOCKS)[number];
/** How a plugin block draws its objects. */
export const HOME_BLOCK_FORMS = ["row", "card"] as const;

/**
 * One block of the home, in the order the person put them. A plugin block shows that plugin's own objects; a text block is the person's
 * (or the assistant's) plain text, drawn as text and never as markup (C-05). `count` is how many rows the block opens with; the rest are one
 * press away, and the block says how many there are. Nothing here caps how many there may be.
 */
export type HomeCustomPageBlock = { kind: "custom_page"; block_id: string; asset_id: string; title: string; hidden?: true };
export type HomeBlock =
  | { kind: "platform"; block: HomePlatformBlock; hidden?: true; count?: number }
  | { kind: "plugin"; plugin_id: string; form?: (typeof HOME_BLOCK_FORMS)[number]; hidden?: true; count?: number }
  | { kind: "text"; block_id: string; title: string; body: string; hidden?: true };
/** Per-row override folded into the person's home layout (batch 113 home cut 1b). */
export interface HomeRowOverride {
  subject: ActionSubject;
  hidden?: true;
  form?: FormKind;
  pinned_position?: number;
}
export interface HomeLayout { blocks: HomeBlock[]; row_overrides?: HomeRowOverride[] }
/** The person's home as it is arranged now: `layout` null is the default arrangement. `can_undo` while there is a step to go back. */
export interface HomeLayoutState { layout: HomeLayout | null; can_undo: boolean }

const blockCount = { type: "integer", minimum: 1 } as const;
export const HOME_CUSTOM_PAGE_BLOCK_SCHEMA = { type: "object", required: ["kind", "block_id", "asset_id", "title"], properties: { kind: { const: "custom_page" }, block_id: text,
  asset_id: text, title: { type: "string" }, hidden: { const: true } } } as const;
const HOME_BLOCK_SCHEMA = { oneOf: [
  { type: "object", required: ["kind", "block"], properties: { kind: { const: "platform" }, block: { enum: HOME_PLATFORM_BLOCKS },
    hidden: { const: true }, count: blockCount } },
  { type: "object", required: ["kind", "plugin_id"], properties: { kind: { const: "plugin" }, plugin_id: text,
    form: { enum: HOME_BLOCK_FORMS }, hidden: { const: true }, count: blockCount } },
  { type: "object", required: ["kind", "block_id", "title", "body"], properties: { kind: { const: "text" }, block_id: text,
    title: { type: "string" }, body: { type: "string" }, hidden: { const: true } } },
] } as const;
const HOME_ROW_OVERRIDE_SCHEMA = { type: "object", required: ["subject"], properties: {
  subject: ACTION_SUBJECT_SCHEMA, hidden: { const: true }, form: { enum: PRESENTATION_FORM_KINDS }, pinned_position: { type: "integer", minimum: 0 },
} } as const;
export const HOME_LAYOUT_SCHEMA = { type: "object", required: ["blocks"],
  properties: { blocks: { type: "array", items: HOME_BLOCK_SCHEMA }, row_overrides: { type: "array", items: HOME_ROW_OVERRIDE_SCHEMA } } } as const;
const HOME_LAYOUT_STATE_SCHEMA = { type: "object", required: ["layout", "can_undo"],
  properties: { layout: { oneOf: [{ type: "null" }, HOME_LAYOUT_SCHEMA] }, can_undo: { type: "boolean" } } } as const;
const homeLayoutAction = (title: string, description: string) => ({ title, description, kind: "operation" as const, scope: "project" as const,
  effect: "local_write" as const, audiences: ["user" as const, "agent" as const], permissions: [], subject_kinds: [], output_schema: HOME_LAYOUT_STATE_SCHEMA });

/** A custom web block asset rendered inside a home `custom_page` block (batch 113 home cut 2; no version/CAS/approval/count cap). */
export interface HomeCustomPageAsset {
  asset_id: string;
  title: string;
  html: string;
  css: string;
  js: string;
  updated_at: string;
}
const HOME_CUSTOM_PAGE_ASSET_SCHEMA = { type: "object", required: ["asset_id", "title", "html", "css", "js", "updated_at"],
  properties: { asset_id: text, title: { type: "string" }, html: { type: "string" }, css: { type: "string" }, js: { type: "string" }, updated_at: { type: "string" } } } as const;

export const homeCustomPageActions = {
  read: {
    capability_id: "surfaces.home-custom-pages.read",
    version: 1,
    operation: "query",
    action: { title: "读首页自定义网页块", description: "读取本项目首页自定义网页块的 HTML/CSS/JS 内容",
      kind: "query", scope: "project", effect: "read", audiences: ["user", "agent"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<{ asset_id?: string }>()({ type: "object", properties: { asset_id: text } }),
      output_schema: { type: "object", required: ["assets"], properties: { assets: { type: "array", items: HOME_CUSTOM_PAGE_ASSET_SCHEMA } } } },
  } as ActionDefinition<{ asset_id?: string }, { assets: HomeCustomPageAsset[] }>,
  save: {
    capability_id: "surfaces.home-custom-pages.save",
    version: 1,
    operation: "command",
    action: { title: "保存首页自定义网页块", description: "保存或更新首页自定义网页块，立即生效",
      kind: "operation", scope: "project", effect: "local_write", audiences: ["user", "agent"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<{ asset_id?: string; title: string; html: string; css: string; js: string }>()({
        type: "object", required: ["title", "html", "css", "js"],
        properties: { asset_id: text, title: { type: "string" }, html: { type: "string" }, css: { type: "string" }, js: { type: "string" } },
      }),
      output_schema: { type: "object", required: ["asset"], properties: { asset: HOME_CUSTOM_PAGE_ASSET_SCHEMA } } },
  } as ActionDefinition<{ asset_id?: string; title: string; html: string; css: string; js: string }, { asset: HomeCustomPageAsset }>,
  delete: {
    capability_id: "surfaces.home-custom-pages.delete",
    version: 1,
    operation: "command",
    action: { title: "删除首页自定义网页块", description: "删除指定的首页自定义网页块",
      kind: "operation", scope: "project", effect: "local_write", audiences: ["user", "agent"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<{ asset_id: string }>()({ type: "object", required: ["asset_id"], properties: { asset_id: text } }),
      output_schema: { type: "object", required: ["deleted"], properties: { deleted: { type: "boolean" } } } },
  } as ActionDefinition<{ asset_id: string }, { deleted: boolean }>,
};

/**
 * The person's own home layout, kept per person in the project and carried only to the person's own devices. The person and the assistant
 * working for them read and change it; a change is saved as it is and drawn at once, with one step back (no confirmation, no draft, no
 * comparison of versions on one machine).
 */
export const homeLayoutActions = {
  read: {
    capability_id: "surfaces.home-layout.read",
    version: 1,
    operation: "query",
    action: { title: "读首页排法", description: "读你在这个项目首页的排法：块的顺序、哪些隐藏、各显示几条；没排过就是默认排法",
      kind: "query", scope: "project", effect: "read", audiences: ["user", "agent"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} }), output_schema: HOME_LAYOUT_STATE_SCHEMA },
  } as ActionDefinition<Record<string, never>, HomeLayoutState>,
  save: {
    capability_id: "surfaces.home-layout.save",
    version: 1,
    operation: "command",
    action: { ...homeLayoutAction("调整首页", "把你在这个项目首页的排法存成这一份，立即生效；原来那份留作撤销，只影响你自己"),
      input_schema: inputSchemaFor<{ layout: HomeLayout }>()({ type: "object", required: ["layout"], properties: { layout: HOME_LAYOUT_SCHEMA } }) },
  } as ActionDefinition<{ layout: HomeLayout }, HomeLayoutState>,
  undo: {
    capability_id: "surfaces.home-layout.undo",
    version: 1,
    operation: "command",
    action: { ...homeLayoutAction("撤销首页调整", "把首页退回上一次的排法；再撤销一次就回到刚才那份"),
      input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} }) },
  } as ActionDefinition<Record<string, never>, HomeLayoutState>,
  reset: {
    capability_id: "surfaces.home-layout.reset",
    version: 1,
    operation: "command",
    action: { ...homeLayoutAction("首页恢复默认", "把首页恢复成默认排法；原来那份留作撤销"),
      input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} }) },
  } as ActionDefinition<Record<string, never>, HomeLayoutState>,
};
