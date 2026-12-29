import { randomUUID } from "node:crypto";
import { ActionError, READ_ONLY_EFFECTS, bindActionClient, findSubjectReader, isIrreversible, isSubjectReader, narrowAllowedEffects, requireSynchronous, type ActionReference, type ActionSubject, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { PRESENTATION_FORM_KINDS, type FormKind, type PresentationValues, type PresentationValuesInput } from "@molis-ai/molis-work-contracts/platform/presentation";
import { PLACEMENT_PROVIDER_ID, placementActions, type PlacedObject } from "@molis-ai/molis-work-contracts/services/placement";
import { SURFACES_PROVIDER_ID, surfaceCompositionActions, type SurfaceConsequence, type SurfaceCorrectionInput, type SurfaceGroup, type SurfaceItem, type SurfaceSlot } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { subjectOfferChoices } from "@molis-ai/molis-work-kernel";
import { canonicalJsonText, isRecord, sameActionReference, actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { isPresentationValuesReader, presentationFormFields, presentationValuesProblems } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { receiverTitle, resolveActionLibraryWords } from "./action-words.js";
import { attentionSurfaceEntries } from "@molis-ai/molis-work-service-attention";
import { attentionIn } from "./attention-owners.js";
import { confirmSubjectOffer, prepareSubjectOffers, type PreparedSubjectOffer } from "./contextual/contextual-service.js";
import { withSurfacePlacementCall, type SurfacePlacementCall } from "./placement-actions.js";
import { withSlotCorrectionCatalog } from "./surface-home-directory.js";
import { availableSurfaceReceivers, displayedFallback, displayedRoute, homeChanged, homeOwnsView, invokeObservedSurfaceAction, isPlacementReceiver, isSafeSurfaceReader, type HomeReadSample, type SurfaceReceiver } from "./surface-home-display.js";
import type { SurfaceProjectContext } from "./surface-project-read.js";
import { webSurfaceSession } from "@molis-ai/molis-work-host-base";

// --- Offer operations (subject offers) ---

type Choice = { source: ActionView; action: ActionView; offerId: string };
export type SurfaceOfferObject = { subject: ActionSubject; values: ActionView; fields: readonly string[]; revision: string };
export type HeldSurfaceOffer = { target: SurfaceOfferObject; choice: Choice; offer: PreparedSubjectOffer; request: string; key: string };

/** The original directory can offer another plugin's operations in a workbench peek; framed slots keep their owner restriction. */
export function surfaceOfferSources(directory: readonly ActionView[], kind: string, permits: (view: ActionView) => boolean = () => true) {
  const find = (ref: ActionReference) => directory.find(view => view.availability.available && permits(view) && sameActionReference(ref, actionReferenceOf(view)));
  return subjectOfferChoices(directory, kind).flatMap(choice => {
    const source = find(choice.source), action = find(choice.action);
    return choice.availability.available && source && action && isSafeSurfaceReader(source)
      ? [{ source, action, offerId: choice.offer_id }] : [];
  });
}

export function offerConsequences(view: ActionView): SurfaceConsequence[] {
  return [
    ...(view.action.external ? ["external" as const] : []),
    ...(view.action.execution?.cost === "metered" ? ["cost" as const] : []),
    ...(isIrreversible(view.action.effect) ? ["irreversible" as const] : []),
  ];
}

export const surfaceOfferLabel = (held: HeldSurfaceOffer) =>
  ({ key: held.key, label: held.offer.title, consequence: offerConsequences(held.choice.action) });

export function surfaceOfferOperation({ client, caller, transport }: SurfaceProjectContext, current: () => void) {
  const control = {
    signal: transport.signal, locale: transport.locale, assert_authority_current: current,
    async beforeEffect() { await transport.beforeEffect(); current(); },
  };
  const readonly = bindActionClient(client, () => ({ ...caller, query_only: true, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS) }));
  const read = (view: ActionView, input: unknown) => readonly.invoke({ ...view, ...actionReferenceOf(view) }, input, control);
  const directory = (source: ActionView, targets: readonly ActionView[]) => ({
    discover() { current(); return [source, ...new Set(targets)]; },
    invoke(ref: ActionReference, input: unknown) {
      current();
      if (!sameActionReference(ref, actionReferenceOf(source))) throw homeChanged();
      return read(source, input);
    },
  });
  async function version({ subject, values, fields, revision }: SurfaceOfferObject) {
    current();
    const input: PresentationValuesInput = { subjects: [subject], fields: [...fields] };
    const answer = await read(values, input) as PresentationValues;
    current();
    const value = answer.items?.[0];
    if (presentationValuesProblems(input, answer).length || value?.state !== "ok" || value.revision !== revision) throw homeChanged();
  }
  return {
    version,
    async prepare(target: SurfaceOfferObject, choices: readonly Choice[], recheck = true) {
      if (recheck) await version(target); else current();
      const request = randomUUID(), sources = new Map<ActionView, Choice[]>(), prepared: HeldSurfaceOffer[] = [];
      for (const choice of choices) sources.set(choice.source, [...sources.get(choice.source) ?? [], choice]);
      for (const [source, declarations] of sources) {
        const result = await prepareSubjectOffers(directory(source, declarations.map(choice => choice.action)),
          { subject: target.subject, request_id: request }, actionReferenceOf(source));
        for (const offer of result.offers) {
          const choice = declarations.find(({ action, offerId }) => offerId === offer.offer_id && sameActionReference(offer.action, actionReferenceOf(action)));
          if (choice && offer.availability.available) prepared.push({ target, choice, offer, request, key: randomUUID() });
        }
      }
      current();
      return prepared;
    },
    async confirm(held: HeldSurfaceOffer, beforeWrite?: () => void) {
      const { target, choice: { source, action }, offer, request } = held;
      await version(target);
      const proof = await confirmSubjectOffer(directory(source, [action]), { subject: target.subject, request_id: request, offer });
      current(); beforeWrite?.();
      const result = await invokeObservedSurfaceAction(client, caller, action, proof.input, `web:request:${request}`,
        { ...control, async beforeEffect() { await control.beforeEffect(); beforeWrite?.(); } }, current);
      return { title: proof.title, result };
    },
  };
}

// --- Offer windows ---

type OfferIntent = { intent: "cancel"; prepared: string } | { intent: "confirm"; prepared: string; choice: string };
export interface PositionOfferSource { current?(): void; beforeWrite?(): void }
export type CaptureOfferSource = (owner: string, subject: ActionSubject) => PositionOfferSource;
export type PositionChoice = {
  key: string; label: string; consequence: SurfaceConsequence[];
  confirm(context: SurfaceProjectContext, current: () => void, beforeWrite?: () => void): Promise<{ title: string; result: unknown; request_id?: string }>;
};
type Binding = { choices: readonly PositionChoice[]; source: PositionOfferSource; original(): void };
export const positionSubjectChoices = (offers: readonly HeldSurfaceOffer[]): PositionChoice[] => offers.map(offer => ({
  ...surfaceOfferLabel(offer), confirm: (context, current, beforeWrite) => surfaceOfferOperation(context, current).confirm(offer, beforeWrite),
}));
const expired = () => new ActionError("actions.offer_changed", "Original offer changed", { text_key: "workbench.surfaces.error.offer-changed" });
const opaque = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9-]{36}$/u.test(value);

export function positionOfferIntent(value: unknown): OfferIntent | null {
  if (value === undefined) return null;
  if (isRecord(value) && opaque(value.prepared)) {
    if (value.intent === "cancel" && Object.keys(value).length === 2) return { intent: value.intent, prepared: value.prepared };
    if (value.intent === "confirm" && Object.keys(value).length === 3 && opaque(value.choice)) return { intent: value.intent, prepared: value.prepared, choice: value.choice };
  }
  throw new ActionError("actions.input_invalid", "Invalid offer request", { text_key: "common.error.invalid" });
}

interface TrackedOfferWindow extends OfferWindow { readonly claimed: boolean }
const windows = new WeakMap<AbortSignal, Map<string, TrackedOfferWindow>>();
/** Memory safety bound per live web session; evicts the oldest unclaimed offer FIFO instead of wall-clock expiring offers (Decision 88 / D8). */
const WINDOWS_PER_SESSION = 4;

export interface OfferWindow {
  readonly scope: string;
  readonly signal: AbortSignal;
  assertCurrent(): void;
  close(): void;
  closeUnlessPrepared(): void;
  prepare(binding: Binding): { prepared: string; choices: Array<Omit<PositionChoice, "confirm">> } | undefined;
  claim(choice: string): (context: SurfaceProjectContext) => Promise<{ title: string; result: unknown }>;
}

export function beginPositionOffer(scope: string): OfferWindow | undefined {
  const session = webSurfaceSession();
  if (!session) return undefined;
  const entries = windows.get(session) ?? new Map<string, TrackedOfferWindow>();
  if (entries.size >= WINDOWS_PER_SESSION) {
    const oldestIdle = [...entries.values()].find(entry => !entry.claimed);
    if (!oldestIdle) return undefined;
    oldestIdle.close();
  }
  windows.set(session, entries);
  const id = randomUUID(), controller = new AbortController();
  const assertCurrent = () => { session.throwIfAborted(); controller.signal.throwIfAborted(); };
  let binding: Binding | undefined, claimed = false;
  const close = () => {
    entries.delete(id); session.removeEventListener("abort", close);
    binding = undefined; controller.abort(expired());
  };
  session.addEventListener("abort", close, { once: true });
  const window: TrackedOfferWindow = {
    scope, signal: controller.signal, get claimed() { return claimed; }, assertCurrent, close,
    closeUnlessPrepared() { if (!binding || claimed) close(); },
    prepare(value) {
      assertCurrent();
      if (!value.choices.length) return undefined;
      binding = value;
      return { prepared: id, choices: value.choices.map(({ key, label, consequence }) => ({ key, label, consequence })) };
    },
    claim(choice) {
      assertCurrent();
      const original = binding, selected = original?.choices.find(item => item.key === choice);
      if (claimed || !original || !selected) throw expired();
      claimed = true;
      return context => {
        const current = () => {
          assertCurrent(); requireSynchronous(context.transport.assert_authority_current?.());
          original.original(); original.source.current?.();
        };
        current();
        return selected.confirm(context, current, original.source.beforeWrite);
      };
    },
  };
  entries.set(id, window);
  return window;
}

/** Claim synchronously, before opening the project or waiting on a provider; cancel can still abort an executing window. */
export function takePositionOffer(scope: string, intent: OfferIntent) {
  const session = webSurfaceSession(), window = session && windows.get(session)?.get(intent.prepared);
  if (!window || window.scope !== scope) throw expired();
  if (intent.intent === "cancel") { window.close(); return null; }
  return { window, confirm: window.claim(intent.choice) };
}

export async function withPositionOfferWindow<Result>(scope: string, needed: boolean, use: (window: OfferWindow | undefined) => Promise<Result>) {
  const window = needed ? beginPositionOffer(scope) : undefined;
  try { return await use(window); }
  catch (error) { window?.close(); throw error; }
  finally { window?.closeUnlessPrepared(); }
}

// --- Surface placement ---

export type PlacementKind = "place" | "hand_off";
export const isPlacementKind = (kind: unknown): kind is PlacementKind => kind === "place" || kind === "hand_off";
export const needsPositionWindow = (kind: unknown) => kind === "peek" || isPlacementKind(kind);
const placementAction = <Name extends keyof typeof placementActions>(name: Name) => ({ ...placementActions[name], provider_id: PLACEMENT_PROVIDER_ID });
type DisplayRoute = NonNullable<ReturnType<typeof displayedRoute>>;
type Registered = Omit<ActionView, "availability">;

type PlacementSource = { object: SurfaceOfferObject; reader: ActionView; source: PlacedObject; original: string };
type ReceiverChoice = SurfaceReceiver & { original: string; current(): void };
type PlacementBinding = PlacementSource & { receiver?: ReceiverChoice; revision: string };
export type SurfacePlacementTarget = PlacementSource & { receivers?: readonly ReceiverChoice[] };

function originalMetadata(views: readonly Registered[], source: ActionView, kind: string, receiver?: SurfaceReceiver) {
  return JSON.stringify(views.filter(view => view.action.scope === source.action.scope && isSubjectReader(view.action) && view.action.subject_kinds.includes(kind)
    || receiver && (isPlacementReceiver(view) && view.action.workflow_content?.id === receiver.station || isSubjectReader(view.action) && view.action.scope === "project" && view.action.subject_kinds.includes(receiver.kind)))
    .map(view => canonicalJsonText([actionReferenceOf(view), view.provider.plugin_install_id, view.action])).sort());
}

export function bindSurfacePlacement(sample: HomeReadSample, route: DisplayRoute, item: SurfaceItem, kind: PlacementKind, revision: string, project: string,
  metadata: readonly Registered[]): SurfacePlacementTarget | undefined {
  if (route.entry.installation.scope === "home") return undefined;
  if (item.form !== "card" || item.state !== "ok" || !item.actions.some(operation => operation.ref === kind) || !isSafeSurfaceReader(route.reader)) return undefined;
  const form = presentationFormFields(route.object, "card"), subject = item.subject;
  const original = findSubjectReader(sample.directory.filter(view => view.action.scope === route.reader.action.scope), subject.kind, { provider_id: route.reader.provider.provider_id });
  if (!form || original.found !== "one" || original.view !== route.reader) return undefined;
  const available = kind === "hand_off" ? availableSurfaceReceivers(sample) : undefined;
  if (available && !available.length) return undefined;
  const receivers = available?.map(receiver => ({ ...receiver, current: sample.pin([receiver.action, receiver.reader]), original: originalMetadata(metadata, route.reader, subject.kind, receiver) }));
  const names = kind === "place" ? ["describe", "spaces", "link"] as const : ["describe", "convert"] as const;
  const placement = names.map(name => sample.directory.find(view => view.availability.available && sameActionReference(actionReferenceOf(view), placementAction(name))));
  if (placement.some(view => !view)) return undefined;
  sample.retain([route.reader, route.action, ...placement.flatMap(view => view ? [view] : [])]);
  return { object: { subject, values: route.action, fields: form.fields, revision }, reader: route.reader, source: { ...subject, project_id: project }, receivers, original: originalMetadata(metadata, route.reader, subject.kind) };
}

const checkPlacementDirectory = (binding: PlacementSource & { receiver?: ReceiverChoice }, context: SurfaceProjectContext, current: () => void) => () => {
  current();
  const { receiver } = binding;
  receiver?.current();
  if (originalMetadata(context.inspect(), binding.reader, binding.source.kind, receiver) !== (receiver?.original ?? binding.original)) throw homeChanged();
};

function placementControl(context: SurfaceProjectContext, current: () => void) {
  return { signal: context.transport.signal, locale: context.transport.locale, assert_authority_current: current, async beforeEffect() { await context.transport.beforeEffect(); current(); } };
}

function protectedPlacementCall(context: SurfaceProjectContext, binding: PlacementSource & { receiver?: SurfaceReceiver }, effect: SurfacePlacementCall["effect"]) {
  const project = context.caller.project_id;
  if (!project) throw homeChanged();
  return { effect, source: binding.source, reader: binding.reader, receiver: binding.receiver, actor: context.caller.actor_id, project, client: context.client };
}

function placementChoice(binding: PlacementBinding, choice: { project: string; name: string }): PositionChoice {
  const request = randomUUID(), warning = binding.receiver ? offerConsequences(binding.receiver.action) : [];
  return {
    key: randomUUID(), label: choice.name, consequence: warning,
    async confirm(context, current, beforeWrite) {
      const valid = checkPlacementDirectory(binding, context, current), write = () => { valid(); beforeWrite?.(); };
      await surfaceOfferOperation(context, write).version(binding.object);
      const actions = bindActionClient(context.client, () => context.caller);
      const call = { ...protectedPlacementCall(context, binding, binding.receiver ? "convert" : "link"), revision: binding.revision, beforeWrite: write };
      write();
      const result = await withSurfacePlacementCall(call, async () => binding.receiver
        ? actions.invoke(placementAction("convert"), { source: binding.source, to: { station: binding.receiver.station }, to_project_id: choice.project, request_id: request }, placementControl(context, valid))
        : actions.invoke(placementAction("link"), { object: binding.source, project_id: choice.project }, placementControl(context, valid)));
      try { valid(); }
      catch (cause) { throw new ActionError("actions.outcome_unknown", "Command outcome unknown", { cause, text_key: "workbench.surfaces.error.check-result" }); }
      return {
        title: "title" in result ? uiText.text("workbench.index.turned-into-title", { title: result.title }) : uiText.text("workbench.placement.used-project-project", { project: choice.name }),
        result, ...(binding.receiver ? { request_id: request } : {}),
      };
    },
  };
}

export async function prepareSurfacePlacement(context: SurfaceProjectContext, bound: SurfacePlacementTarget, current: () => void, source: PositionOfferSource = {}) {
  const valid = checkPlacementDirectory(bound, context, () => { current(); source.current?.(); source.beforeWrite?.(); });
  await surfaceOfferOperation(context, valid).version(bound.object);
  const client = bindActionClient(context.client, () => ({ ...context.caller, query_only: true, allowed_effects: narrowAllowedEffects(context.caller.allowed_effects, READ_ONLY_EFFECTS) }));
  const call: SurfacePlacementCall = protectedPlacementCall(context, bound, "describe");
  const description = await withSurfacePlacementCall(call, () => client.invoke(placementAction("describe"), { object: bound.source }, placementControl(context, valid)));
  if (description.state !== "ok" || !call.checkedRevision || description.object.project_id !== bound.source.project_id) throw homeChanged();
  const { receivers, ...original } = bound;
  const binding = { ...original, revision: call.checkedRevision };
  if (receivers) {
    valid();
    const words = resolveActionLibraryWords(receivers.map(receiver => receiver.action), { locale: context.transport.locale });
    const choices = receivers.map(receiver => placementChoice({ ...binding, receiver }, { project: call.project, name: receiverTitle(words, receiver.action) }));
    return { title: uiText.text("common.presentation.hand_off"), description: uiText.text("workbench.placement.original-stays-new-item-records-where-came"), choices };
  }
  const { spaces } = await client.invoke(placementAction("spaces"), {}, placementControl(context, valid));
  const used = new Set(description.associations.flatMap(edge => edge.type === "used_in" && edge.target.kind === "project" ? [edge.target.project_id] : []));
  const choices = description.can.use_in_project ? spaces.filter(space => space.kind === "project" && space.project_id !== description.location?.project_id
    && space.project_id !== bound.source.project_id && !used.has(space.project_id))
    .map(space => placementChoice(binding, { project: space.project_id, name: space.title })) : [];
  valid();
  return { title: uiText.text("workbench.placement.use-project-2"), description: uiText.text("workbench.placement.stays-place-project-only-gets-link", { place: description.location?.title ?? uiText.text("workbench.placement.its-current-location") }), choices };
}

// --- Position corrections ---

type Correction = Omit<SurfaceCorrectionInput, "slot" | "position">;
type ReadValuesFn = (view: ActionView, input: PresentationValuesInput, signal: AbortSignal) => Promise<PresentationValues>;
const sameSubject = (a: ActionSubject, b: ActionSubject) => a.kind === b.kind && a.id === b.id;
const nonEmptyStr = (value: unknown, limit?: number): value is string => typeof value === "string" && value.length > 0 && (limit === undefined || value.length <= limit);
const invalidCorrection = () => new ActionError("actions.input_invalid", "Invalid display correction request", { text_key: "common.error.invalid" });
const hiddenSubject = () => new ActionError("actions.subject_unavailable", "Original subject inaccessible", { text_key: "workbench.surfaces.error.unreadable" });

export function positionRecovery(value: unknown): ActionSubject | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || Object.keys(value).length !== 2 || !nonEmptyStr(value.kind) || !nonEmptyStr(value.id)) throw invalidCorrection();
  return { kind: value.kind, id: value.id };
}

export function positionCorrection(value: unknown): Correction | null {
  if (value === undefined) return null;
  if (!isRecord(value) || Object.keys(value).some(key => !["correction", "expected_revision", "subject", "form"].includes(key))) throw invalidCorrection();
  const { correction, expected_revision, subject, form } = value;
  if ((correction !== "form" && correction !== "remove" && correction !== "pin" && correction !== "reset")
    || (expected_revision !== undefined && (!nonEmptyStr(expected_revision, 32) || !/^(?:0|[1-9][0-9]*)$/u.test(expected_revision)))) throw invalidCorrection();
  if (correction === "form" ? !PRESENTATION_FORM_KINDS.includes(form as FormKind) : form !== undefined) throw invalidCorrection();
  const revisionField = expected_revision !== undefined ? { expected_revision } : {};
  if (subject === undefined) {
    if (correction !== "reset") throw invalidCorrection();
    return { correction, ...revisionField };
  }
  return { correction, ...revisionField, subject: positionRecovery(subject), ...(form ? { form: form as FormKind } : {}) };
}

/** Capture the actual item from this read, then query only that owner/subject to recheck its membership and revision. */
export function attentionPositionGuard(sample: HomeReadSample, { runtime, homeDirectory }: Pick<SurfaceProjectContext, "runtime" | "homeDirectory">, owner: string, subject: ActionSubject) {
  const { project_id: projectId, store } = runtime;
  const original = sample.attention?.find(entry => entry.owner_plugin_id === owner && sameSubject(entry.subject, subject));
  if (!original) throw homeChanged();
  return () => {
    const [entry] = attentionSurfaceEntries(attentionIn(store.db, homeDirectory, projectId), original);
    if (!entry || entry.revision !== original.revision || entry.entered_at !== original.entered_at || entry.reason !== original.reason) throw homeChanged();
  };
}

async function proveKnownReference(sample: HomeReadSample, subject: ActionSubject, read: ReadValuesFn) {
  const reader = findSubjectReader(sample.directory, subject.kind);
  if ((reader.found !== "one" && reader.found !== "ambiguous") || !sample.deadline?.active) throw hiddenSubject();
  const candidates = reader.found === "one" ? [reader.view] : reader.views;
  const proven: string[] = [];
  for (const view of candidates) {
    const entry = sample.catalog.entries.find(item => homeOwnsView(item, view));
    if (!entry) continue;
    const answers = sample.directory.filter(item => homeOwnsView(entry, item) && isPresentationValuesReader(item) && item.availability.available
      && item.action.subject_kinds.includes(subject.kind));
    if (answers.length !== 1) continue;
    sample.retain([view, answers[0]!]);
    const input = { subjects: [subject], fields: [] };
    const result = await sample.deadline.wait(read(answers[0]!, input, sample.deadline.signal));
    if (!result || presentationValuesProblems(input, result).length || result.items[0]?.state !== "ok") continue;
    proven.push(entry.plugin.plugin_id);
  }
  if (proven.length !== 1) throw hiddenSubject();
  return proven[0]!;
}

const knownReference = (sample: HomeReadSample, slot: SurfaceSlot, subject: ActionSubject, known: readonly ActionSubject[]) =>
  slot.kind === "attention" ? sample.attention?.some(entry => sameSubject(entry.subject, subject)) : known.some(item => sameSubject(item, subject));

export async function canRestoreSurfaceObject(sample: HomeReadSample, context: SurfaceProjectContext, slot: SurfaceSlot, subject: ActionSubject,
  read: ReadValuesFn, known: readonly ActionSubject[]) {
  if (!knownReference(sample, slot, subject, known)) return false;
  try {
    const owner = await proveKnownReference(sample, subject, read);
    if (slot.kind === "attention") attentionPositionGuard(sample, context, owner, subject)();
    return true;
  } catch (error) {
    if (error instanceof ActionError && error.code === "actions.subject_unavailable") return false;
    throw error;
  }
}

/** The renderer supplies no actor, scope, or slot identity. A hidden reset needs a real current source reference. */
export async function correctSurfacePosition(sample: HomeReadSample, context: SurfaceProjectContext, slot: SurfaceSlot, groups: readonly SurfaceGroup[],
  input: Correction, read: ReadValuesFn, known: readonly ActionSubject[] = []) {
  const { client, caller, transport } = context;
  let sourceCurrent: (() => void) | undefined;
  const current = () => {
    requireSynchronous(transport.assert_authority_current?.());
    sample.assertCurrent(); sourceCurrent?.();
  };
  current();
  if (input.subject) {
    const subject = input.subject;
    const group = groups.find(group => group.items.some(item => item.state === "ok" && sameSubject(item.subject, subject)));
    const item = group?.items.find(item => item.state === "ok" && sameSubject(item.subject, subject));
    if (item && displayedFallback(sample, item)) throw hiddenSubject();
    if (input.correction === "pin" && (!sample.position?.pin || group?.kind === "attention")) throw invalidCorrection();
    const related = knownReference(sample, slot, subject, known);
    if (!item && (input.correction !== "reset" || !related)) throw hiddenSubject();
    const owner = item?.owner_plugin_id ?? await proveKnownReference(sample, subject, read);
    if (slot.kind === "attention") sourceCurrent = attentionPositionGuard(sample, context, owner, subject);
  }
  current();
  const action = bindActionClient(client, () => caller);
  const apply = () => action.invoke({ ...surfaceCompositionActions.correct, provider_id: SURFACES_PROVIDER_ID },
    { ...input, slot, ...(input.correction === "pin" ? { position: 0 } : {}) },
    { signal: transport.signal, locale: transport.locale, assert_authority_current: current, async beforeEffect() { await transport.beforeEffect(); current(); } });
  const result = slot.kind === "plugin-slot" ? await withSlotCorrectionCatalog(context.runtime.store, sample.catalog, apply) : await apply();
  current();
  return result;
}
