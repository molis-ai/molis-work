import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  ActionError, actionErrorFromAvailability, attachTakes, bindActionHandler, defineErrorCodes,
  FRAGMENT_GRANULARITIES, FRAGMENT_OFFERS_INPUT_TYPE, FRAGMENT_ROLES, intakeMaterial, isDeliveredIntake, SUBJECT_OFFERS_INPUT_TYPE, SUBJECT_OFFERS_OUTPUT_TYPE,
  type ActionAvailability, type ActionCallContext, type ActionClient, type ActionReference,
  type ActionSchema, type ActionSubject, type ActionView, type FragmentActionOffer, type FragmentOffersInput,
  type InferActionInput, type SubjectActionOffer, type SubjectOffersInput,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { webPageAddress } from "@molis-ai/molis-work-contracts/platform/object-link";
import {
  SURFACE_LANDING_POSITIONS, SURFACE_PLACES, type ContextualCandidate, type ContextualJudgeRequest,
  type SurfaceActivity, type SurfaceFocus, type SurfaceFocusTarget, type SurfaceLanding,
  type SurfaceLandingPosition, type SurfacePlace,
} from "@molis-ai/molis-work-contracts/services/contextual";
import { assertActionInput, subjectOfferChoiceKey } from "@molis-ai/molis-work-kernel";
import { contextualCandidates } from "./ranking.js";
import { createActionDefinition, objectSchema } from "@molis-ai/molis-work-plugin-sdk";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readErrorWord, readWorkbenchText, resolveActionErrorText } from "@molis-ai/molis-work-host-base";

/**
 * The one place that prepares what can be done with an object (specs/archive/contextual-interaction §6.4.3): the context row,
 * the Assistant's starting points, the Home / Dock and `home.actions.*` all ask here. Candidates themselves are derived
 * in `ranking.ts` (`contextualCandidates`); this module turns a chosen one into a complete, checked input. Judgment is not
 * here: the row asks a model, the Dock, Feed and Inbox run the rule the person bound.
 */

/** The directory under one caller's authority. */
export interface ContextualDirectory {
  discover(): readonly ActionView[] | Promise<readonly ActionView[]>;
  invoke(reference: ActionReference, input: unknown): Promise<unknown>;
}

/** A subject offer with its current input, the query that prepared it, whether it can run, and its rule key when declared. */
export interface PreparedSubjectOffer extends SubjectActionOffer { source: ActionReference; availability: ActionAvailability; recommendation_key?: string }
export interface PreparedSubjectOffers { offers: PreparedSubjectOffer[]; issues: string[]; sources: ActionReference[] }

export const sameReference = (a: ActionReference, b: ActionReference) => a.capability_id === b.capability_id && a.provider_id === b.provider_id;

/**
 * What a provider's fragment-offers query is asked for one focus: the selected parts in order, or, for a
 * whole-object action (整篇), the object itself so the provider reads its own current content.
 */
export function fragmentOffersInput(focus: SurfaceFocus, requestId: string, whole = false): FragmentOffersInput {
  const { object } = focus;
  return { request_id: requestId, fragment: { object,
    granularity: whole ? "object" : focus.granularity as FragmentOffersInput["fragment"]["granularity"],
    targets: whole ? [{ kind: "object", role: "object", ref: object, text: (focus.granularity === "object" ? focus.targets[0]?.text : undefined) || object.title || object.id }]
      : focus.targets.map(({ kind, role, ref, text }) => ({ kind, ...(role ? { role } : {}), ...(ref ? { ref } : {}), text })),
    ...(focus.surroundings?.heading_path.length ? { heading_path: focus.surroundings.heading_path } : {}),
    ...(focus.belongs_to ? { belongs_to: { plugin_id: focus.belongs_to.plugin_id, kind: focus.belongs_to.kind, id: focus.belongs_to.id, title: focus.belongs_to.title } } : {}) } };
}

/** The directory as one caller sees it. */
export const callerDirectory = (client: ActionClient, caller: ActionCallContext): ContextualDirectory =>
  ({ discover: () => client.discover(caller), invoke: (reference, input) => client.invoke(caller, reference, input) });

/**
 * The one subject offer a choice names, prepared again by the query that declared it (`source`): the check before a
 * chosen offer is shown for confirmation (context row, starting points) and before it runs (Home / Dock).
 */
export async function prepareSubjectOffer(actions: ContextualDirectory, subject: SubjectOffersInput["subject"], requestId: string, source: ActionReference,
  names: (offer: PreparedSubjectOffer) => boolean): Promise<PreparedSubjectOffer> {
  const { offers } = await prepareSubjectOffers(actions, { subject, request_id: requestId }, source);
  const offer = offers.find(names);
  if (!offer) throw new ActionError("actions.offer_changed", "Subject or offer input changed", { text_key: "workbench.contextual.error.offer-changed" });
  return offer;
}

/** Before running a chosen offer: prepared again it must be the same — action, input, title and rule key — and runnable. */
export async function confirmSubjectOffer(actions: ContextualDirectory, input: SubjectOffersInput & { offer: SubjectActionOffer & { source: ActionReference; recommendation_key?: string } }): Promise<PreparedSubjectOffer> {
  const offer = await prepareSubjectOffer(actions, input.subject, input.request_id, input.offer.source, item => item.offer_id === input.offer.offer_id);
  if (!sameReference(offer.action, input.offer.action) || !isDeepStrictEqual(offer.input, input.offer.input) || offer.title !== input.offer.title
    || (input.offer.recommendation_key !== undefined && input.offer.recommendation_key !== offer.recommendation_key)) {
    throw new ActionError("actions.offer_changed", "Subject or offer input changed", { text_key: "workbench.contextual.error.offer-changed" });
  }
  if (!offer.availability.available) throw actionErrorFromAvailability(offer.availability);
  return offer;
}

/**
 * Every provider's current offers for one object, each checked against its declaration and its action's input
 * contract. With `source`, only that provider, and it must still be there. Preparing never runs an offer.
 */
export async function prepareSubjectOffers(actions: ContextualDirectory, input: SubjectOffersInput, source?: ActionReference): Promise<PreparedSubjectOffers> {
  const directory = await actions.discover();
  const providers = directory.filter(view => view.action.input_type === SUBJECT_OFFERS_INPUT_TYPE && view.action.output_type === SUBJECT_OFFERS_OUTPUT_TYPE
    && view.action.subject_kinds.includes(input.subject.kind) && (!source || sameReference(source, { ...view, provider_id: view.provider.provider_id })));
  if (source && providers.length !== 1) throw new ActionError("actions.offer_source_changed", "Offer provider is no longer accessible", { text_key: "workbench.contextual.error.offer-changed" });
  const offers: PreparedSubjectOffer[] = [], issues: string[] = [], sources: ActionReference[] = [];
  const issue = (action: string, error: unknown) => readWorkbenchText("workbench.contextual.error.offer-issue", undefined,
    textArgs({ action, reason: resolveActionErrorText(error) ?? readErrorWord("common.error.unavailable") }));
  for (const provider of providers) {
    const providerReference = { capability_id: provider.capability_id, provider_id: provider.provider.provider_id };
    if (!provider.availability.available) { issues.push(issue(provider.action.title, actionErrorFromAvailability(provider.availability))); continue; }
    try {
      const result = await actions.invoke(providerReference, input) as { offers: SubjectActionOffer[] };
      const current = await actions.discover();
      if (!current.some(view => sameReference(providerReference, { ...view, provider_id: view.provider.provider_id }) && view.availability.available)) throw new ActionError("actions.offer_source_changed", "Provider changed during offer preparation", { text_key: "workbench.contextual.error.offer-changed" });
      const ids = new Set<string>();
      for (const offer of result.offers) {
        if (ids.has(offer.offer_id)) throw new ActionError("actions.offer_invalid", "Duplicate offer id", { text_key: "common.error.conflict" });
        ids.add(offer.offer_id);
        if (offer.action.provider_id && offer.action.provider_id !== providerReference.provider_id) throw new ActionError("actions.offer_invalid", "Offer references a different provider", { text_key: "common.error.conflict" });
        const action = { ...offer.action, provider_id: providerReference.provider_id };
        const declaration = provider.action.subject_offer_choices?.find(choice => choice.offer_id === offer.offer_id);
        if (declaration && (declaration.action.capability_id !== action.capability_id
          || !(declaration.subject_kinds ?? provider.action.subject_kinds).includes(input.subject.kind))) throw new ActionError("actions.offer_invalid", "Offer does not match its declaration", { text_key: "common.error.conflict" });
        const target = current.find(view => sameReference(action, { ...view, provider_id: view.provider.provider_id }));
        let state: ActionAvailability = target?.availability ?? { available: false, code: "actions.missing", reason: "Offer target is not accessible", text_key: "common.error.not-found" };
        // The offer carries the input as the action will get it (batch 113 W1-b): a field its schema does not declare is not shown as if it ran.
        let kept = offer.input;
        if (target && state.available) {
          try { kept = assertActionInput(target.action.input_schema, offer.input) as typeof kept; }
          catch { state = { available: false, code: "actions.input_invalid", reason: "Invalid offer input", text_key: "common.error.invalid" }; }
        }
        offers.push({ ...offer, input: kept, action, source: providerReference, availability: state,
          ...(declaration ? { recommendation_key: subjectOfferChoiceKey(providerReference, declaration) } : {}) });
      }
      sources.push(providerReference);
    } catch (error) {
      if (source) throw error;
      // Do not keep a partially accepted batch from a malformed or withdrawn provider.
      for (let i = offers.length - 1; i >= 0; i--) if (sameReference(offers[i]!.source, providerReference)) offers.splice(i, 1);
      issues.push(issue(provider.action.title, error));
    }
  }
  return { offers, issues, sources };
}

// --- One-time page draft references (D0225) ---

export const DRAFT_REFERENCE_PERMISSION = "ui:drafts";
const draftRefErrors = defineErrorCodes("contextual", { draft_missing: "not_found", draft_owner: "forbidden", draft_capacity: "conflict", draft_closed: "unavailable" });
const purposeSchema = { type: "string", minLength: 1, maxLength: 120 } as const;
const defineDraftRef = <O>() => <const S extends ActionSchema>(name: string, input: S, output: ActionSchema) =>
  createActionDefinition<InferActionInput<S>, O>(name, "local_write", { title: "交接一次性页面草稿", description: "只为当前用户和项目暂存文字；引用按用途校验、限时且只消费一次，不保存业务事实", kind: "operation", scope: "project", audiences: ["user"], permissions: [DRAFT_REFERENCE_PERMISSION], subject_kinds: [], input_schema: input, output_schema: output });

export const draftReferenceActions = {
  issue: defineDraftRef<{ reference: string; expires_at: string }>()("contextual.draft_reference.issue",
    objectSchema({ purpose: purposeSchema, text: { type: "string", minLength: 1 } } as const), objectSchema({ reference: { type: "string" }, expires_at: { type: "string" } })),
  take: defineDraftRef<{ text: string }>()("contextual.draft_reference.take",
    objectSchema({ purpose: purposeSchema, reference: { type: "string", minLength: 1, maxLength: 80 } } as const), objectSchema({ text: { type: "string" } })),
};

/** D0225: one Home lifetime, no text in a URL; no disk, second preference or business record. */
export class DraftReferences {
  private closed = false;
  private readonly drafts = new Map<string, { actor: string; project: string | null; purpose: string; text: string; expires: number; timer: ReturnType<typeof setTimeout> }>();
  private expire() { for (const [key, value] of this.drafts) if (value.expires <= Date.now()) { clearTimeout(value.timer); this.drafts.delete(key); } }
  close(): void { this.closed = true; for (const value of this.drafts.values()) clearTimeout(value.timer); this.drafts.clear(); }
  handlers() {
    return [
      bindActionHandler(draftReferenceActions.issue, async (input, caller) => {
        await caller.beforeEffect();
        if (this.closed) throw draftRefErrors.draft_closed("Draft store is closed", { key: "common.error.unavailable" });
        this.expire();
        if (this.drafts.size >= 100) throw draftRefErrors.draft_capacity("Draft store is full", { key: "workbench.contextual.error.draft-capacity" });
        const reference = randomUUID(), expires = Date.now() + 10 * 60_000;
        const timer = setTimeout(() => this.drafts.delete(reference), 10 * 60_000).unref();
        this.drafts.set(reference, { timer, actor: caller.actor_id, project: caller.project_id, purpose: input.purpose, text: input.text, expires });
        return { reference, expires_at: new Date(expires).toISOString() };
      }),
      bindActionHandler(draftReferenceActions.take, async (input, caller) => {
        await caller.beforeEffect();
        if (this.closed) throw draftRefErrors.draft_closed("Draft store is closed", { key: "common.error.unavailable" });
        this.expire();
        const value = this.drafts.get(input.reference);
        if (!value) throw draftRefErrors.draft_missing("Draft reference expired or consumed", { key: "workbench.contextual.error.draft-missing" });
        if (value.actor !== caller.actor_id || value.project !== caller.project_id || value.purpose !== input.purpose) throw draftRefErrors.draft_owner("Draft actor, project or purpose mismatch", { key: "common.error.forbidden" });
        clearTimeout(value.timer); this.drafts.delete(input.reference); return { text: value.text };
      }),
    ];
  }
}

// --- Request parsing, choice validation, and attach ---

/** Why a context request is refused: a claim of the page that does not hold (`invalid`), or one the directory has moved past (`conflict`). */
export const contextualErrors = defineErrorCodes("contextual", {
  input_invalid: "invalid", stale: "conflict", unavailable: "conflict", not_offered: "conflict", not_drafted: "conflict", empty: "conflict",
  reference_unavailable: "conflict", forbidden: "forbidden",
});

export const invalid = (field: string) => contextualErrors.input_invalid(`Invalid context request field: ${field}`, { key: "common.error.invalid" });
const ACTIVITIES: ReadonlySet<string> = new Set<SurfaceActivity>(["browsing", "selecting", "editing", "comparing", "completed"]);
const GRANULARITIES: ReadonlySet<string> = new Set(["page", "object", ...FRAGMENT_GRANULARITIES]);
const ROLES: ReadonlySet<string> = new Set(FRAGMENT_ROLES);
const PLACES: ReadonlySet<string> = new Set(SURFACE_PLACES);
const POSITIONS: ReadonlySet<string> = new Set(SURFACE_LANDING_POSITIONS);

export function readString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value) throw invalid(field);
  return value;
}

function readRef(value: unknown, field: string): SurfaceFocus["object"] {
  if (!value || typeof value !== "object") throw invalid(field);
  const ref = value as Record<string, unknown>;
  const version = ref.version;
  if (version !== undefined && typeof version !== "string" && typeof version !== "number") throw invalid(`${field}.version`);
  return { kind: readString(ref.kind, `${field}.kind`), id: readString(ref.id, `${field}.id`),
    ...(version !== undefined ? { version } : {}), ...(typeof ref.title === "string" ? { title: ref.title } : {}) };
}

const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

function readTargets(raw: unknown, field: string): SurfaceFocusTarget[] {
  if (!Array.isArray(raw)) throw invalid(field);
  return raw.map((item: unknown, index): SurfaceFocusTarget => {
    if (!item || typeof item !== "object") throw invalid(`${field}[${index}]`);
    const target = item as Record<string, unknown>;
    if (target.kind !== "text_range" && target.kind !== "block" && target.kind !== "object") throw invalid(`${field}[${index}].kind`);
    if (target.role !== undefined && !ROLES.has(String(target.role))) throw invalid(`${field}[${index}].role`);
    if (typeof target.text !== "string") throw invalid(`${field}[${index}].text`);
    return { kind: target.kind, ...(target.role !== undefined ? { role: target.role as SurfaceFocusTarget["role"] } : {}),
      ...(target.ref !== undefined ? { ref: readRef(target.ref, `${field}[${index}].ref`) } : {}),
      text: target.text,
      ...(Number.isInteger(target.anchor) ? { anchor: target.anchor as number } : {}), ...(Number.isInteger(target.head) ? { head: target.head as number } : {}) };
  });
}

function readSurroundings(raw: unknown): SurfaceFocus["surroundings"] | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const around = raw as Record<string, unknown>;
  return { heading_path: strings(around.heading_path),
    ...(typeof around.before === "string" ? { before: around.before } : {}),
    ...(typeof around.after === "string" ? { after: around.after } : {}) };
}

/** Where the person can put what is in hand: the pane on the left, the object in it and the position. */
export function readLanding(raw: unknown): SurfaceLanding {
  if (!raw || typeof raw !== "object") throw invalid("landing");
  const landing = raw as Record<string, unknown>;
  const position = readString(landing.position, "landing.position");
  if (!POSITIONS.has(position)) throw invalid("landing.position");
  const { kind, id, title } = readRef(landing.object, "landing.object");
  const version = landing.version;
  if (typeof version !== "string" && typeof version !== "number") throw invalid("landing.version");
  if (typeof version === "string" ? !version : !Number.isFinite(version)) throw invalid("landing.version");
  // A position inside an object says where: at least one part, and its editor positions. The object itself needs none.
  const targets = position === "object" ? [] : readTargets(landing.targets, "landing.targets");
  if (position !== "object" && !targets.some(target => Number.isInteger(target.anchor) && Number.isInteger(target.head))) throw invalid("landing.targets");
  const surroundings = readSurroundings(landing.surroundings);
  return { pane_id: readString(landing.pane_id, "landing.pane_id"), plugin_id: readString(landing.plugin_id, "landing.plugin_id"),
    object: { kind, id, ...(title ? { title } : {}) }, position: position as SurfaceLandingPosition, ...(targets.length ? { targets } : {}),
    ...(surroundings ? { surroundings } : {}), version, ...(landing.aimed === true ? { aimed: true as const } : {}) };
}

function readPlace(focus: Record<string, unknown>): { place?: SurfacePlace; side_tab?: string } {
  if (focus.place === undefined) return {};
  if (typeof focus.place !== "string" || !PLACES.has(focus.place)) throw invalid("focus.place");
  const place = focus.place as SurfacePlace;
  return { place, ...(place === "side" && focus.side_tab !== undefined ? { side_tab: readString(focus.side_tab, "focus.side_tab") } : {}) };
}

/** A page's claim about what the person has in hand, checked before anything else reads it. */
export function readJudgeRequest(body: Record<string, unknown>, ownerOf?: (kind: string) => string | undefined): Omit<ContextualJudgeRequest, "pane_id"> {
  const raw = body.focus;
  if (!raw || typeof raw !== "object") throw invalid("focus");
  const focus = raw as Record<string, unknown>;
  const activity = readString(focus.activity, "focus.activity");
  const granularity = readString(focus.granularity, "focus.granularity");
  if (!ACTIVITIES.has(activity)) throw invalid("focus.activity");
  if (!GRANULARITIES.has(granularity)) throw invalid("focus.granularity");
  const targets = readTargets(focus.targets, "focus.targets");
  const surroundings = readSurroundings(focus.surroundings);
  const owner = focus.belongs_to && typeof focus.belongs_to === "object" ? focus.belongs_to as Record<string, unknown> : null;
  const ownerPlugin = owner && typeof owner.plugin_id === "string" && owner.plugin_id
    ? owner.plugin_id
    : owner && typeof owner.kind === "string" ? ownerOf?.(owner.kind) : undefined;
  return {
    focus: {
      context_id: readString(focus.context_id, "focus.context_id"), plugin_id: readString(focus.plugin_id, "focus.plugin_id"),
      activity: activity as SurfaceActivity, granularity: granularity as SurfaceFocus["granularity"], object: readRef(focus.object, "focus.object"), targets,
      ...(focus.selection_text !== undefined ? { selection_text: readString(focus.selection_text, "focus.selection_text").trim() } : {}),
      ...(surroundings ? { surroundings } : {}),
      ...(focus.unsaved === true ? { unsaved: true } : {}),
      ...(owner && ownerPlugin && typeof owner.kind === "string" && typeof owner.id === "string" && typeof owner.title === "string"
        ? { belongs_to: { plugin_id: ownerPlugin, kind: owner.kind, id: owner.id, title: owner.title,
          ...(typeof owner.state === "string" ? { state: owner.state } : {}), ...(typeof owner.noun === "string" ? { noun: owner.noun } : {}) } } : {}),
      ...readPlace(focus),
    },
    ...(body.landing !== undefined ? { landing: readLanding(body.landing) } : {}),
    recent: strings(body.recent),
    pinned: strings(body.pinned),
    dismissed: strings(body.dismissed),
    ...(body.previous && typeof body.previous === "object" && typeof (body.previous as Record<string, unknown>).context_id === "string"
      ? { previous: { context_id: String((body.previous as Record<string, unknown>).context_id), primary: strings((body.previous as Record<string, unknown>).primary) } } : {}),
  };
}

/** The creation entry a sentence on a plugin's own page names: the action that creates, and which of its entries. */
export function readEntry(body: Record<string, unknown>): { readonly capability_id: string; readonly provider_id?: string; readonly intake_id: string } {
  const raw = body.action;
  if (!raw || typeof raw !== "object") throw invalid("action");
  const reference = raw as Record<string, unknown>;
  return { capability_id: readString(reference.capability_id, "action.capability_id"),
    ...(reference.provider_id !== undefined ? { provider_id: readString(reference.provider_id, "action.provider_id") } : {}),
    intake_id: readString(body.intake_id, "intake_id") };
}

/** The `prepare` query an entry declares for a passage or for a file, while its provider offers it. */
export function prepareQuery(view: ActionView, views: readonly ActionView[], material: "text" | "file"): ActionView | undefined {
  const { intake } = view.action;
  const reference = intake && !isDeliveredIntake(intake) ? (material === "file" ? intakeMaterial(intake, "file")?.prepare : intake.prepare) : undefined;
  return reference && views.find(item => item.provider.provider_id === view.provider.provider_id && item.capability_id === reference.capability_id
    && item.operation === "query" && item.action.input_type === FRAGMENT_OFFERS_INPUT_TYPE && item.availability.available);
}

/** What the entry's provider computes without a model, from a passage or from a file: the offer of that query which is named like the entry. */
export async function offerFor(view: ActionView, views: readonly ActionView[], actions: ContextualDirectory, input: FragmentOffersInput): Promise<FragmentActionOffer | undefined> {
  const query = prepareQuery(view, views, input.fragment.file ? "file" : "text");
  if (!query) return undefined;
  const { offers } = await actions.invoke({ capability_id: query.capability_id, provider_id: query.provider.provider_id }, input) as { offers: readonly FragmentActionOffer[] };
  return offers.find(item => item.offer_id === view.action.intake!.intake_id && item.action.capability_id === view.capability_id
    && (!item.action.provider_id || item.action.provider_id === view.provider.provider_id));
}

/** Preserve a model refusal and its settings action. Other disabled offers keep the contextual conflict code. */
export function unavailableChoice(state?: ActionAvailability) {
  if (state && !state.available) {
    if (state.code === "actions.model_required") return actionErrorFromAvailability(state);
    if (state.text_key) return contextualErrors.unavailable("Contextual action unavailable", { key: state.text_key, args: state.text_args });
  }
  return contextualErrors.unavailable("Contextual action unavailable", { key: "workbench.contextual.error.unavailable" });
}

/**
 * The candidate the person chose: still offered for exactly this context and still available. Whatever acts on a choice (preparing
 * its input, drafting it) starts here, so a choice made on a context that has since moved on is refused the same way everywhere.
 */
export function chosenCandidate(views: readonly ActionView[], focus: SurfaceFocus, landing: SurfaceLanding | undefined, key: string): ContextualCandidate {
  const candidate = contextualCandidates(views, focus, landing).find(item => item.key === key);
  if (!candidate) throw contextualErrors.stale("Action no longer offered for this selection", { key: "workbench.context-bus.action-no-longer-offered-what-have-open" });
  if (!candidate.available) {
    // Candidates carry only a display reason. Read the original refusal from this same directory snapshot.
    for (const ref of [candidate.source, candidate.action]) {
      const view = views.find(item => item.capability_id === ref.capability_id && item.provider.provider_id === ref.provider_id);
      if (view && !view.availability.available) throw unavailableChoice(view.availability);
    }
    throw unavailableChoice();
  }
  return candidate;
}

/**
 * The key of the creation entry a page names by the id its owner declared (`data-context-intake`), among what is offered for exactly
 * this context. One match only: two providers declaring the same id is not a name to guess between, unless the page also names the
 * plugin whose entry it is (`pluginId`).
 */
export function intakeKey(views: readonly ActionView[], focus: SurfaceFocus, landing: SurfaceLanding | undefined, intakeId: string, pluginId?: string): string {
  const named = contextualCandidates(views, focus, landing).filter(item => item.origin === "intake" && item.offer_id === intakeId
    && (pluginId === undefined || views.some(({ capability_id, provider }) => provider.plugin_id === pluginId && provider.provider_id === item.action.provider_id && capability_id === item.action.capability_id)));
  if (named.length !== 1) throw contextualErrors.stale("Destination no longer resolves uniquely", { key: "workbench.contextual.error.destination-changed" });
  return named[0]!.key;
}

/** H3's check (`confirmReferences`): whether each object is still one the person may use, read from its owner just now. */
export type ConfirmReferences = (picked: readonly ActionSubject[], kinds: readonly string[]) => Promise<boolean[]>;

function attachInput(view: ActionView, focus: SurfaceFocus, landing: SurfaceLanding): Record<string, unknown> {
  const attach = view.action.attach;
  const fields = (view.action.input_schema as { properties?: Record<string, unknown> }).properties ?? {};
  const target = landing.targets?.find(item => Number.isInteger(item.anchor) && Number.isInteger(item.head));
  const { kind, id, title } = focus.object;
  const material = attach && attachTakes(attach) === "object" ? { kind, id, title: title || id } : focus.selection_text ?? focus.targets.map(item => item.text).join("\n\n");
  if (!attach || typeof material === "string" && !material.trim()) throw contextualErrors.empty("No text to attach", { key: "workbench.context-bus.there-nothing-put" });
  const input: Record<string, unknown> = { id: landing.object.id };
  if ("expected_version" in fields) input.expected_version = landing.version;
  if (target && "anchor" in fields && "head" in fields) { input.anchor = target.anchor; input.head = target.head; }
  if (attach.material_field) input[attach.material_field] = material;
  // Words of a page of the web lead back to it, where the action keeps an address.
  const url = webPageAddress(focus.object), source = fields.source as { properties?: Record<string, unknown> } | undefined;
  if (source) input.source = { title: focus.object.title || focus.object.kind, ...(url && source.properties?.url ? { url } : {}) };
  return input;
}

const attachOfferOf = (candidate: ContextualCandidate, input: Record<string, unknown>) => ({ key: candidate.key, offer_id: candidate.offer_id, title: candidate.title,
  intent: candidate.intent, apply: candidate.apply, action: candidate.action, provider_title: candidate.provider_title, input, origin: "attach" as const,
  ...(candidate.position ? { position: candidate.position } : {}) });

/** The chosen attach, still a candidate of exactly this thing in hand and landing, with its complete input. */
async function chosenAttach(actions: ContextualDirectory, focus: SurfaceFocus, landing: SurfaceLanding | undefined, key: string) {
  if (!landing) throw contextualErrors.stale("No open destination on the left", { key: "workbench.contextual.error.open-left" });
  const views = await actions.discover();
  const candidate = chosenCandidate(views, focus, landing, key);
  const view = views.find(item => item.capability_id === candidate.action.capability_id && item.provider.provider_id === candidate.action.provider_id);
  if (candidate.origin !== "attach" || !view) throw contextualErrors.not_offered("Target is not an attachment destination", { key: "common.error.conflict" });
  return { candidate, at: landing.object, input: attachInput(view, focus, landing) };
}

/** What `prepare` answers for an attach: the action and the input it will be called with, for the owner's preview. */
export async function prepareAttach(actions: ContextualDirectory, focus: SurfaceFocus, landing: SurfaceLanding | undefined, key: string) {
  const { candidate, input } = await chosenAttach(actions, focus, landing, key);
  return attachOfferOf(candidate, input);
}

/**
 * Runs a confirmed attach through the action service, with the person's authority. Right before, the landing object is read
 * again from its owner (H3), and so is a whole object about to be referred to: gone, or not the person's to use now, and nothing
 * runs; without the check nothing runs either. A page of the web has no owner to ask: a link to it is its address.
 * The owner then compares the version.
 */
export async function runAttach(actions: ContextualDirectory, confirm: ConfirmReferences | undefined, focus: SurfaceFocus, landing: SurfaceLanding | undefined, key: string) {
  const { candidate, at, input } = await chosenAttach(actions, focus, landing, key);
  const named = [at, ...(candidate.takes === "object" && !webPageAddress(focus.object) ? [focus.object] : [])].map(({ kind, id }) => ({ kind, id }));
  const usable = confirm ? await confirm(named, named.map(one => one.kind)) : [];
  if (!named.every((_, index) => usable[index])) throw contextualErrors.reference_unavailable("Attachment reference is unavailable", { key: "workbench.contextual.error.reference-unavailable" });
  return { ...attachOfferOf(candidate, input), output: await actions.invoke(candidate.action, input) };
}
