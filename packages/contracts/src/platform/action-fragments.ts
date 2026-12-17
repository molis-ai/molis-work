import type { TextRef } from "./ui-text.js";
import { inputSchemaFor } from "./action-input.js";
import { ACTION_REFERENCE_SCHEMA } from "./action-offers.js";
import type { ActionDefinition, ActionReference } from "./actions.js";
import type { SurfacePlace } from "../services/contextual.js";

/**
 * Fragment offers (specs/archive/contextual-interaction §5.1): the subject-offers pattern applied to part of an object — a word,
 * a range, one or several blocks, or several objects the person selected. A provider declares its finite choices
 * statically (so a judgment can only pick among declared keys) and prepares each one's complete input on request.
 * Preparing never writes; the chosen action runs only when the person clicks it.
 */
export const FRAGMENT_OFFERS_INPUT_TYPE = "molis.fragment-offers.input.v1";
export const FRAGMENT_OFFERS_OUTPUT_TYPE = "molis.fragment-offers.output.v1";

/**
 * Declared in `subject_kinds` by a fragment offers query whose choices fit a fragment of any object (search it, note
 * it down): platform-wide providers declare it instead of listing every kind. It is never an object's kind.
 */
export const FRAGMENT_ANY_OBJECT = "molis.any-object";

/**
 * How much of an object the person has in hand. `object` is the whole object (整篇): a choice declared for it is also
 * offered, grouped apart, while the person has only part of that object in hand (specs/archive/contextual-interaction §6.4.1).
 */
export const FRAGMENT_GRANULARITIES = ["word", "range", "block", "blocks", "objects", "object"] as const;
export type FragmentGranularity = (typeof FRAGMENT_GRANULARITIES)[number];

/** What a selected part is, as its surface knows it. */
export const FRAGMENT_ROLES = ["heading", "paragraph", "list", "task", "table", "quote", "code", "object"] as const;
export type FragmentRole = (typeof FRAGMENT_ROLES)[number];

/**
 * The person's likely purpose. A provider declares the intent of each choice; the judgment ranks intents but never
 * invents one. The UI resolves group headings from these IDs.
 */
export const FRAGMENT_INTENTS = [
  { id: "understand" },
  { id: "question" },
  { id: "expand" },
  { id: "organize" },
  { id: "relate" },
  { id: "rewrite" },
  { id: "combine" },
  { id: "capture" },
  { id: "advance" },
] as const;
export type FragmentIntent = (typeof FRAGMENT_INTENTS)[number]["id"];

/**
 * What choosing the offer does to the page, so the surface can show the right preview before anything changes:
 * - `result`: produces something to read (an answer, a comparison); nothing on the page changes;
 * - `replace`: proposes new text for the selected range; applied only after the person accepts the preview;
 * - `insert_after`: proposes text placed after the selection; same acceptance;
 * - `record`: creates or links a record elsewhere (another plugin's record, a relation, a note); its parameters are shown first.
 */
export type FragmentApply = "result" | "replace" | "insert_after" | "record";

export interface FragmentTarget {
  readonly kind: "text_range" | "block" | "object";
  readonly role?: FragmentRole;
  /** For `object` targets (several objects selected): which object this part is. */
  readonly ref?: { readonly kind: string; readonly id: string; readonly version?: string | number; readonly title?: string };
  /** The text of this part, whole as the person selected it (decision 91). */
  readonly text: string;
}

export interface FragmentOffersInput {
  readonly fragment: {
    /** What the fragment is in. `kind: "project"`: the person wrote it on the space's own page, so it is not shown or kept as a source. */
    readonly object: { readonly kind: string; readonly id: string; readonly version?: string | number; readonly title?: string };
    readonly granularity: FragmentGranularity;
    readonly targets: readonly FragmentTarget[];
    readonly heading_path?: readonly string[];
    /** What the object belongs to, when the surface knows it: another object, any plugin's (`SurfaceFocus.belongs_to`). */
    readonly belongs_to?: { readonly plugin_id: string; readonly kind: string; readonly id: string; readonly title: string };
  };
  readonly request_id: string;
}

export interface FragmentActionOffer {
  readonly offer_id: string;
  readonly title: string;
  readonly action: ActionReference;
  /** The complete input for `action`, prepared from the fragment. */
  readonly input: unknown;
  /** For an offer that writes (`record`): what it will do, in the person's words, shown before they confirm. */
  readonly summary?: string;
  /** Top-level input fields the person may change before confirming. */
  readonly editable?: readonly string[];
  /** Values the fragment could not supply; the person answers these before it can run. */
  readonly missing?: readonly { readonly field: string; readonly question: string }[];
}

/** A declared choice. The target belongs to the same provider; `granularities` narrows where it applies. */
export interface FragmentOfferChoice {
  readonly offer_id: string;
  readonly title: string;
  /** The toolbar resolves these like an intake start. The judgment retains the authored hint. */
  readonly title_text?: TextRef;
  readonly hint_text?: TextRef;
  readonly intent: FragmentIntent;
  readonly apply: FragmentApply;
  /** One plain sentence a judgment reads to tell this choice from the others. */
  readonly hint: string;
  readonly action: Pick<ActionReference, "capability_id">;
  readonly granularities?: readonly FragmentGranularity[];
  readonly roles?: readonly FragmentRole[];
  /** Offered only when the object belongs to an object of one of these kinds (`belongs_to.kind`); omitted, whatever it belongs to. */
  readonly belongs_to?: readonly string[];
  /** Offered only while the thing in hand is in one of these places (left, right panel, Assistant panel); omitted, anywhere. */
  readonly places?: readonly SurfacePlace[];
}

const id = { type: "string", minLength: 1 } as const;
const text = { type: "string" } as const;
const OBJECT_REF_SCHEMA = { type: "object", properties: { kind: id, id, version: { type: ["string", "integer"] }, title: { type: "string" } }, required: ["kind", "id"] } as const;
const TARGET_SCHEMA = {
  type: "object",
  properties: { kind: { enum: ["text_range", "block", "object"] }, role: { enum: [...FRAGMENT_ROLES] }, text,
    ref: OBJECT_REF_SCHEMA },
  required: ["kind", "text"],
} as const;
export const FRAGMENT_OFFERS_INPUT_SCHEMA = {
  type: "object",
  properties: {
    fragment: {
      type: "object",
      properties: {
        object: OBJECT_REF_SCHEMA,
        granularity: { enum: [...FRAGMENT_GRANULARITIES] },
        targets: { type: "array", minItems: 1, items: TARGET_SCHEMA },
        heading_path: { type: "array", items: { type: "string" } },
        belongs_to: { type: "object", properties: { plugin_id: id, kind: id, id: id, title: { type: "string" } },
          required: ["plugin_id", "kind", "id", "title"] },
      },
      required: ["object", "granularity", "targets"],
    },
    request_id: id,
  },
  required: ["fragment", "request_id"],
} as const;
export const FRAGMENT_OFFERS_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    offers: {
      type: "array",
      items: {
        type: "object",
        properties: {
          offer_id: id, title: id,
          action: ACTION_REFERENCE_SCHEMA,
          input: {},
          summary: { type: "string" },
          editable: { type: "array", items: id },
          missing: { type: "array", items: { type: "object", properties: { field: id, question: { type: "string", minLength: 1 } }, required: ["field", "question"] } },
        },
        required: ["offer_id", "title", "action", "input"],
      },
    },
  },
  required: ["offers"],
};

export function defineFragmentOffersAction(capabilityId: string, kinds: string[], title: string, permissions: string[],
  choices: readonly FragmentOfferChoice[], scope: "project" | "home" = "project"): ActionDefinition<FragmentOffersInput, { offers: FragmentActionOffer[] }> {
  return { capability_id: capabilityId, operation: "query", action: { title, description: "Prepare complete arguments for the provider's actual actions from the selected fragment. Do not execute those actions.", kind: "query", effect: "read", scope, scheduling: "concurrent",
    permissions, audiences: ["user", "agent", "workflow", "mcp", "plugin"], subject_kinds: kinds, fragment_offer_choices: choices,
    input_type: FRAGMENT_OFFERS_INPUT_TYPE, output_type: FRAGMENT_OFFERS_OUTPUT_TYPE, input_schema: inputSchemaFor<FragmentOffersInput>()(FRAGMENT_OFFERS_INPUT_SCHEMA), output_schema: FRAGMENT_OFFERS_OUTPUT_SCHEMA } };
}
