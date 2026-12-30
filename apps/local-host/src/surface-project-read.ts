import { randomUUID } from "node:crypto";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import type { HostPersonEntry } from "./project-host-ports.js";
import { ActionError, READ_ONLY_EFFECTS, bindActionClient, narrowAllowedEffects, requireSynchronous, type ActionCallContext, type ActionClient, type ActionSubject, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PresentationValues, PresentationValuesInput } from "@molis-ai/molis-work-contracts/platform/presentation";
import { SEARCH_PROVIDER_ID, searchActions } from "@molis-ai/molis-work-contracts/services/search";
import { SURFACES_PROVIDER_ID, surfaceCompositionActions, type SurfaceItem, type SurfaceItemAction, type SurfaceRequest } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { SurfaceHomeDisplay, SurfaceHomeRowDisplay } from "@molis-ai/molis-work-design-system";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { canonicalJsonText, actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { presentationFormFields, presentationValuesProblems } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { startSurfaceRead, type SurfaceComposePorts } from "@molis-ai/molis-work-service-surfaces";
import type { LocalHost } from "./local-host.js";
import { openProjectPersonContext } from "./local-web-actions.js";
import { pluginRouteControl } from "./plugin-actions-client.js";
import type { MolisWorkProjectRuntime } from "./project-host-options.js";
import { surfaceHomeDirectory, withSurfaceSample, type SurfaceHomeCatalogReader } from "./surface-home-directory.js";
import {
  assertHomeDisplayReader, displayedFallback, displayedRoute, homeChanged, homeObjectClick, homeOwnsView,
  invokeObservedSurfaceAction, openHomeObject, openProvedHomeObject, ownerReader,
  grantSurfaceHomeText, grantSurfaceRowText, projectHomePeek, projectPositionDisplay, rereadSurfaceFallback, surfaceRow, type HomeReadSample, type SurfaceTextGrants, type SurfaceTextScope,
} from "./surface-home-display.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import type { SurfaceSlotRecord } from "./surface-installation.js";
import {
  attentionPositionGuard, bindSurfacePlacement, canRestoreSurfaceObject, correctSurfacePosition, isPlacementKind,
  offerConsequences, positionSubjectChoices, prepareSurfacePlacement, surfaceOfferOperation, surfaceOfferSources,
  type CaptureOfferSource, type HeldSurfaceOffer, type OfferWindow, type PlacementKind, type PositionChoice,
  type PositionOfferSource, type SurfacePlacementTarget, type positionCorrection,
} from "./surface-position-offers.js";

type Transport = ReturnType<typeof pluginRouteControl>;
type DiscussionViews = NonNullable<SurfaceComposePorts["discussion"]>["views"];
type Retention = SurfaceSlotRecord | OfferWindow;
type PeekOffers = { window: OfferWindow; source?: CaptureOfferSource };
export type SurfaceProjectContext = ReturnType<typeof openProjectPersonContext> & {
  client: ActionClient; runtime: MolisWorkProjectRuntime; catalog: ReturnType<typeof surfaceHomeDirectory>; transport: Transport; homeDirectory: string;
  /** What a word grant for an answer of this context is bound to. */
  textScope: SurfaceTextScope;
  retained?: true;
};

/** A protected display position may use only providers of an already opened project and running installations. */
export function projectSurfaceContext(host: LocalHost<MolisWorkProjectRuntime>, owner: HostPersonEntry, homeDirectory: string | undefined, readCatalog: SurfaceHomeCatalogReader) {
  return <Result>(reference: LocalHostProjectReference, signal: AbortSignal, assertSource: (() => void) | undefined,
    use: (context: SurfaceProjectContext) => Result | Promise<Result>, retained?: Retention) => {
    const slot = retained && "slot" in retained ? retained : undefined;
    if (retained) signal = AbortSignal.any([signal, retained.signal]);
    const transport = pluginRouteControl(signal, () => {
      if (owner.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Host closed", { text_key: "common.error.unavailable" });
    }, assertSource);
    const wake = host.projectRest(reference.storage_key).state === "asleep"
      ? Promise.resolve().then(() => {
        retained?.assertCurrent();
        requireSynchronous(transport.assert_authority_current?.());
        return owner.withProject(reference, () => undefined);
      })
      : undefined;
    return Promise.resolve(wake).then(() => host.withExistingRuntime(reference, async runtime => {
      requireSynchronous(transport.assert_authority_current?.());
      if (!homeDirectory) throw new ActionError("actions.unavailable", "Presentation requires a Home directory", { text_key: "common.error.unavailable" });
      const original = surfaceHomeDirectory({ store: runtime.store, reference, homeDirectory, readCatalog });
      const catalog = slot ? slotCatalog(original, slot) : original;
      const authority = openProjectPersonContext(owner, reference, runtime.store, retained?.signal ?? signal);
      const caller = retained ? { ...authority.caller, assert_authority_current: (...args: Parameters<NonNullable<ActionCallContext["assert_authority_current"]>>) => {
        retained.assertCurrent(); requireSynchronous(authority.caller.assert_authority_current?.(...args));
      } } : authority.caller;
      const textScope: SurfaceTextScope = { home: homeDirectory, project_id: reference.project_id, actor_id: caller.actor_id,
        record: installation => installation.scope === "home" ? owner.shelf?.installation(installation.install_id) : pluginInstallRecords(runtime.store.db).get(installation.install_id) };
      return use({ ...authority, caller, runtime, catalog, transport, homeDirectory, textScope, client: host.actionClient(reference), ...(retained ? { retained: true } : {}) });
    }));
  };
}

function slotCatalog(original: SurfaceProjectContext["catalog"], slot: SurfaceSlotRecord): SurfaceProjectContext["catalog"] {
  slot.assertCurrent();
  const id = canonicalJsonText(slot.source.installation), matches = original.entries.filter(entry => entry.plugin.plugin_id === slot.pluginId
    && canonicalJsonText(entry.installation) === id && entry.record.state === "running");
  if (matches.length !== 1) throw homeChanged();
  const entries = original.entries.map(entry => ({ ...entry, plugin: { ...entry.plugin, slots: entry === matches[0] ? [slot.slot] : [] } }));
  return { ...original, entries, plugins: entries.map(entry => entry.plugin), assertCurrent() { slot.assertCurrent(); original.assertCurrent(); } };
}

export function displayValues(sample: HomeReadSample, client: ActionClient, caller: ActionCallContext, transport: Transport) {
  const read = bindActionClient(client, () => ({ ...caller, query_only: true, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS) }));
  return (view: ActionView, input: PresentationValuesInput, signal: AbortSignal) => read.invoke<PresentationValuesInput, PresentationValues>(
    { ...view, ...actionReferenceOf(view) }, input, { ...transport, signal, assert_authority_current: () => {
      requireSynchronous(transport.assert_authority_current?.());
      sample.assertCurrent();
    } });
}

export function composeSurface(context: SurfaceProjectContext, request: SurfaceRequest, deadline: HomeReadSample["deadline"], discussion?: DiscussionViews) {
  const { runtime, catalog, client, caller, transport } = context;
  return withSurfaceSample(runtime.store, request.slot.kind, catalog, deadline, () => bindActionClient(client, () => caller)
    .invoke({ ...surfaceCompositionActions.compose, provider_id: SURFACES_PROVIDER_ID }, request, context.retained ? undefined : transport), discussion,
    context.retained ? { signal: transport.signal!, assertCurrent: () => requireSynchronous(transport.assert_authority_current?.()) } : undefined);
}

async function preparePeekOffers(sample: HomeReadSample, context: SurfaceProjectContext, item: SurfaceItem, row: SurfaceHomeRowDisplay,
  { window, source: capture }: PeekOffers, current: () => void) {
  if (row.read.state !== "ok" || !("revision" in row.read)) return undefined;
  const route = displayedRoute(sample, item), choices = surfaceOfferSources(sample.directory, item.subject.kind);
  if (!route || !choices.length) return undefined;
  const source: PositionOfferSource = capture?.(item.owner_plugin_id, item.subject) ?? { beforeWrite: attentionPositionGuard(sample, context, item.owner_plugin_id, item.subject) };
  const proof = () => { current(); source.current?.(); source.beforeWrite?.(); };
  sample.retain(choices.flatMap(choice => [choice.source, choice.action]));
  const result = await surfaceOfferOperation(context, proof).prepare({
    subject: item.subject, values: route.action, fields: row.declaration.fields.map(field => field.key), revision: row.read.revision,
  }, choices, false);
  proof();
  return window.prepare({ choices: positionSubjectChoices(result), source, original: sample.retainGuard() });
}

export async function preparePositionPlacement(sample: HomeReadSample, context: SurfaceProjectContext, item: SurfaceItem, kind: PlacementKind,
  revision: string, { window, source: capture }: PeekOffers, current: () => void) {
  const route = displayedRoute(sample, item);
  if (!route) throw homeChanged();
  const target = bindSurfacePlacement(sample, route, item, kind, revision, context.runtime.project_id, context.metadata);
  if (!target) throw homeChanged();
  const source = capture?.(item.owner_plugin_id, item.subject) ?? {};
  const { title, description, choices } = await prepareSurfacePlacement(context, target, current, source);
  return { kind: "placement" as const, title, description, offers: window.prepare({ choices, source, original: sample.retainGuard() }) };
}

function positionAccess(sample: HomeReadSample, context: SurfaceProjectContext, prefix: string, signal: AbortSignal, request: SurfaceRequest, discussion?: DiscussionViews) {
  const { client, caller, transport } = context;
  const current = () => { requireSynchronous(transport.assert_authority_current?.()); sample.assertCurrent(); };
  const groups = sample.discussionGroups ?? sample.description.groups;
  const values = displayValues(sample, client, caller, transport);
  const issued: SurfaceTextGrants[] = [];
  const worded = <Answer extends object>(answer: Answer, grants: SurfaceTextGrants) => {
    issued.push(grants);
    return grants.text.length ? { ...answer, surface_text: grants.text } : answer;
  };
  return {
    current,
    /** An answer that is not delivered leaves no word grant behind. */
    releaseText() { for (const grants of issued.splice(0)) grants.release(); },
    captureSlot: (display: Awaited<ReturnType<typeof projectPositionDisplay>>) => captureSurfaceSlot(display, sample, context.runtime.project_id, context.metadata),
    correct(input: NonNullable<ReturnType<typeof positionCorrection>>, index = 0) {
      const group = groups[index];
      if (!group) throw homeChanged();
      return correctSurfacePosition(sample, context, request.slot, [group], input, values, discussion?.[index]?.subjects ?? request.subjects);
    },
    count() {
      current();
      const counted = groups.flatMap(group => group.items).filter(item => item.state === "ok" || item.state === "stale" && item.read_at);
      return { count: counted.length, subjects: counted.map(item => ({ kind: item.subject.kind, id: item.subject.id })), can_restore: sample.description.corrections_revision !== "0" };
    },
    async display(recovery?: ActionSubject) {
      const display = await projectPositionDisplay(sample, groups, signal, values);
      const restorable = recovery && !groups[0]?.items.some(item => subjectKey(item.subject) === subjectKey(recovery))
        && await canRestoreSurfaceObject(sample, context, request.slot, recovery, values, discussion?.[0]?.subjects ?? request.subjects ?? []);
      current();
      return worded(restorable ? { ...display, object_restore_available: true as const } : display, grantSurfaceHomeText(sample, display, { ...context.textScope, once: true }));
    },
    assertReadable(subjects: readonly ActionSubject[]) {
      current();
      const missing = subjects.some(subject => !sample.currentSubjects?.has(subjectKey(subject)));
      if (missing && sample.deadline && !sample.deadline.active) throw notInTime();
      if (missing) throw new ActionError("actions.subject_unavailable", "Selected subjects unavailable for reference", { text_key: "workbench.surfaces.error.references-unavailable" });
      return current;
    },
    async open(owner: string, target: Record<string, unknown>, groupIndex = 0, offers?: PeekOffers) {
      current();
      if (target.kind !== "object" && target.kind !== "peek" && !isPlacementKind(target.kind)) throw homeChanged();
      const group = groups[groupIndex];
      if (!group) throw homeChanged();
      const selected = homeObjectClick(target, owner, sample, [group]);
      if (!selected?.item) throw homeChanged();
      const fallback = assertHomeDisplayReader(sample, selected.entry, selected.item);
      if (fallback) {
        if (request.slot.kind === "attention") attentionPositionGuard(sample, context, selected.entry.plugin.plugin_id, selected.subject)();
        const stage = openProvedHomeObject(selected.entry, fallback, prefix);
        current();
        return stage;
      }
      if (isPlacementKind(selected.kind)) {
        if (!offers || !selected.revision) throw homeChanged();
        return preparePositionPlacement(sample, context, selected.item, selected.kind, selected.revision, offers, current);
      }
      if (selected.kind === "peek") {
        const row = await projectHomePeek(sample, selected.item, signal, values);
        current();
        const prepared = offers && await preparePeekOffers(sample, context, selected.item, row, offers, current);
        return worded({ kind: "peek" as const, row, display: selected.entry.display, ...(prepared ? { offers: prepared } : {}) }, grantSurfaceRowText(row, { ...context.textScope, once: true }));
      }
      const reader = ownerReader(sample, selected.entry, selected.subject);
      if (!reader) throw homeChanged();
      const stage = await openHomeObject(sample, selected.entry, reader, selected.subject, client, caller, transport, prefix);
      current();
      return stage;
    },
  };
}

const subjectKey = (subject: ActionSubject) => JSON.stringify([subject.kind, subject.id]);
/** Time ran out before these were read. That says nothing about them, so nobody is told to do without them: asking again may tell. */
const notInTime = () => new ActionError("actions.timeout", "Selected subjects were not read in time", { text_key: "workbench.surfaces.error.references-unread" });
export function discussionSurfaceRequest(views: DiscussionViews): SurfaceRequest {
  return { slot: { kind: "discussion" }, expanded: true,
    subjects: [...new Map(views.flatMap(view => view.subjects).map(subject => [subjectKey(subject), subject])).values()] };
}

export function projectSurfacePosition(context: ReturnType<typeof projectSurfaceContext>) {
  return <Result>(reference: LocalHostProjectReference, request: SurfaceRequest, prefix: string, signal: AbortSignal,
    assertSource: (() => void) | undefined, use: (position: ReturnType<typeof positionAccess>) => Result | Promise<Result>, discussion?: DiscussionViews, retained?: Retention) =>
    context(reference, signal, assertSource, async context => {
      const deadline = startSurfaceRead(signal);
      try {
        const sample = await composeSurface(context, request, deadline, discussion);
        const position = positionAccess(sample, context, prefix, signal, request, discussion);
        position.current();
        try { return await use(position); }
        catch (error) { position.releaseText(); throw error; }
      } finally { deadline.dispose(); }
    }, retained);
}

/** What each of these is called now, for those a discussion can bring along: proved by the same retained compose and final owner values. `late`: some were not read in time. */
async function namedObjects(context: SurfaceProjectContext, groups: DiscussionViews, deadline: ReturnType<typeof startSurfaceRead>, signal: AbortSignal) {
  const { caller, client, transport } = context;
  const sample = await composeSurface(context, discussionSurfaceRequest(groups), deadline, groups);
  const display = await projectPositionDisplay(sample, sample.discussionGroups ?? [], signal, displayValues(sample, client, caller, transport));
  requireSynchronous(transport.assert_authority_current?.()); sample.assertCurrent();
  const items = display.display.rows.flatMap(row => {
    const title = "values" in row.read ? row.read.values?.[row.declaration.fields.find(field => field.role === "title")?.key ?? ""] : undefined;
    return row.read.state === "ok" && typeof title === "string" ? [{ ...row.subject, label: title, owner: display.display.owners[row.owner]?.name }] : [];
  });
  const named = new Set(items.map(subjectKey));
  return { items, late: !deadline.active && groups.some(({ subjects }) => subjects.some(subject => !named.has(subjectKey(subject)))) };
}

/** Objects the person already has in hand, or in a draft: each for itself, also when one was made from another. */
export function projectSurfaceNames(project: ReturnType<typeof projectSurfaceContext>) {
  return (reference: LocalHostProjectReference, subjects: readonly ActionSubject[], signal: AbortSignal, assertSource: () => void) =>
    project(reference, signal, assertSource, async context => {
      const deadline = startSurfaceRead(signal);
      try {
        const { items, late } = await namedObjects(context, subjects.map(subject => ({ subjects: [subject], expanded: true as const })), deadline, signal);
        if (late) throw notInTime();
        return items;
      } finally { deadline.dispose(); }
    });
}

/** Search candidates are proved before a discussion offers them. */
export function projectSurfaceSearch(project: ReturnType<typeof projectSurfaceContext>) {
  return (reference: LocalHostProjectReference, query: string, signal: AbortSignal, assertSource: () => void) =>
    project(reference, signal, assertSource, async context => {
      const { caller, client, transport } = context;
      const deadline = startSurfaceRead(signal);
      const current = () => requireSynchronous(transport.assert_authority_current?.());
      try {
        const read = bindActionClient(client, () => ({ ...caller, query_only: true, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS) }));
        const found = await deadline.wait(read.invoke({ ...searchActions.query, provider_id: SEARCH_PROVIDER_ID },
          { query, limit: 8, scope: "project" }, { ...transport, signal: deadline.signal }));
        current();
        const timedOut = () => new ActionError("actions.timeout", "Reference search timed out", { text_key: "workbench.surfaces.error.search-timeout" });
        if (!found) throw timedOut();
        const { items, late } = await namedObjects(context, [{ subjects: found.hits.map(hit => hit.subject), expanded: true as const }], deadline, signal);
        if (late && !items.length) throw timedOut();
        const changed = new Map(found.hits.map(hit => [subjectKey(hit.subject), hit.updated_at]));
        return { items: items.map(item => ({ ...item, updated_at: changed.get(subjectKey(item)) ?? undefined })), more: late || found.next_cursor !== null };
      } finally { deadline.dispose(); }
    });
}

// --- Slot controls ---

type SlotRoute = NonNullable<ReturnType<typeof displayedRoute>>;
type SlotIntent = { label: string; primary: boolean; warning?: SurfaceItemAction["consequence"] }
  & ({ kind: "open" | "peek" } | { kind: "action"; action: ActionView; mapping: Readonly<Record<string, string>> }
    | { kind: "offers"; choices: ReturnType<typeof surfaceOfferSources> }
    | { kind: "offer"; held: HeldSurfaceOffer } | { kind: "placement"; bound: SurfacePlacementTarget }
    | { kind: "placement-choice"; choice: PositionChoice });
type DeclaredTarget = { route: SlotRoute; item: SurfaceItem; fields: readonly string[]; revision: string; key: string } & SlotIntent;
type FallbackTarget = { kind: "fallback-open"; route: Pick<SlotRoute, "entry" | "reader">; item: SurfaceItem; key: string; label: string; primary: boolean; warning?: undefined };
type SlotTarget = DeclaredTarget | FallbackTarget;

export interface RetainedSlotControls {
  readonly controls: Map<string, SlotTarget>;
  readonly catalog: HomeReadSample["catalog"];
  assertCurrent(): void;
}
export type SlotPreparation = { target: DeclaredTarget; input: unknown };

/** Keep only the exact controls, associated readers and their original tokens, with no HTTP request or old result values. */
export function captureSurfaceSlot(display: SurfaceHomeDisplay, sample: HomeReadSample, project: string,
  metadata: SurfaceProjectContext["metadata"]): RetainedSlotControls {
  const controls = new Map<string, SlotTarget>();
  const rows = new Map(display.display.rows.map(row => [subjectKey(row.subject), row]));
  for (const item of display.groups.flatMap(group => group.items)) {
    const row = rows.get(subjectKey(item.subject));
    if (!row) continue;
    if (row.fallback) {
      const fallback = displayedFallback(sample, item);
      if (fallback && item.actions.some(action => action.ref === "open")) {
        const token = randomUUID();
        controls.set(token, { key: token, kind: "fallback-open", label: readWorkbenchText("common.control.open"), primary: false, item, route: { entry: fallback.entry, reader: fallback.proof.reader } });
      }
      continue;
    }
    const route = displayedRoute(sample, item);
    if (!route || !("revision" in row.read)) continue;
    const revision = row.read.revision;
    const capture = (target: SlotIntent) => {
      const token = randomUUID();
      controls.set(token, { ...target, key: token, route, item, revision, fields: row.declaration.fields.map(field => field.key) });
    };
    const offers = row.read.state === "ok" ? surfaceOfferSources(sample.directory, item.subject.kind, view => homeOwnsView(route.entry, view)) : [];
    if (offers.length) {
      sample.retain(offers.flatMap(({ source, action }) => [source, action]));
      capture({ kind: "offers", choices: offers, label: readWorkbenchText("common.presentation.more"), primary: false });
    }
    for (const operation of item.actions) {
      if (operation.ref === "open" || operation.ref === "peek") {
        capture({ kind: operation.ref, label: operation.ref === "open" ? readWorkbenchText("common.control.open") : readWorkbenchText("common.presentation.peek"), primary: operation.primary });
        continue;
      }
      if (row.read.state !== "ok") continue;
      if (isPlacementKind(operation.ref)) {
        const bound = bindSurfacePlacement(sample, route, item, operation.ref, revision, project, metadata);
        if (bound) capture({ kind: "placement", bound, label: operation.ref === "place" ? readWorkbenchText("workbench.placement.use-project-2") : readWorkbenchText("common.presentation.hand_off"), primary: false });
        continue;
      }
      if (!operation.provider_id) continue;
      const view = [...sample.views].find(view => view.availability.available && `${view.capability_id}` === operation.ref
        && view.provider.provider_id === operation.provider_id);
      if (!view || offers.some(offer => offer.action === view)) continue;
      const mapping = operation.prepared_input ?? {};
      const required = view.action.input_schema.required;
      if (Array.isArray(required) && !required.every(field => typeof field === "string" && Object.hasOwn(mapping, field))) continue;
      capture({ kind: "action", action: view, mapping, label: view.action.title, primary: operation.primary, warning: operation.consequence });
    }
  }
  return { controls, catalog: sample.catalog, assertCurrent: sample.retainGuard() };
}

export function surfaceSlotLabels(binding: RetainedSlotControls) {
  return [...binding.controls.values()].filter(target => target.kind !== "offer" && target.kind !== "placement-choice").map(slotLabel);
}

function slotLabel(target: SlotTarget) {
  const { key, item, kind, label, primary, warning } = target;
  const command = target.kind === "offers" ? "offers" : target.kind === "placement" ? target.bound.receivers ? "hand_off" : "place"
    : target.kind === "action" && target.action.operation === "command" ? JSON.stringify(actionReferenceOf(target.action)) : undefined;
  return { key, subject: item.subject, owner: item.owner_plugin_id, kind: kind === "fallback-open" ? "open" : kind, label, primary, ...(command ? { command } : {}), ...(warning?.length ? { consequence: warning } : {}) };
}

export function slotOperation(context: SurfaceProjectContext, binding: RetainedSlotControls, prefix: string, assertRender: () => void) {
  const { transport, client, caller } = context;
  const current = () => { assertRender(); requireSynchronous(transport.assert_authority_current?.()); binding.assertCurrent(); };
  const control = { ...transport, assert_authority_current: current, async beforeEffect() { await transport.beforeEffect(); current(); } };
  const offers = surfaceOfferOperation(context, current);
  const readonly = bindActionClient(client, () => ({ ...caller, query_only: true, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS) }));
  const values = async ({ route, item }: DeclaredTarget, fields: readonly string[]) => {
    current();
    const input = { subjects: [item.subject], fields: [...fields] };
    const answer = await readonly.invoke<PresentationValuesInput, PresentationValues>({ ...route.action, ...actionReferenceOf(route.action) }, input, control);
    current();
    if (presentationValuesProblems(input, answer).length) throw homeChanged();
    const value = answer.items[0];
    if (!value || value.state !== "ok" && (value.state !== "stale" || !value.read_at)) throw homeChanged();
    return value;
  };
  const prepareInput = async (target: Extract<SlotTarget, { kind: "action" }>) => {
    const value = await values(target, [...new Set([...target.fields, ...Object.values(target.mapping)])]);
    if (value.state !== "ok" || value.revision !== target.revision) throw homeChanged();
    const input = Object.fromEntries(Object.entries(target.mapping).map(([field, source]) => [field, value.values?.[source]]));
    try { return assertActionInput(target.action.action.input_schema, input); } catch { throw homeChanged(); }
  };
  const selectChoices = (prepared: readonly SlotTarget[]) => {
    for (const [token, previous] of binding.controls) if (previous.kind === "offer" || previous.kind === "placement-choice") binding.controls.delete(token);
    for (const target of prepared) binding.controls.set(target.key, target);
    return prepared.map(slotLabel);
  };
  let words: SurfaceTextGrants | undefined;
  const execute = (view: ActionView, input: unknown) => {
    current();
    return invokeObservedSurfaceAction(client, caller, view, input, `web:request:${randomUUID()}`, control, current);
  };
  return {
    current,
    /** An answer that is not delivered leaves no word grant behind. */
    releaseText() { words?.release(); words = undefined; },
    async activate(target: SlotTarget) {
      if (target.kind === "fallback-open") {
        const proof = await rereadSurfaceFallback(target.route.reader, target.item.subject, client, caller, control, current);
        return { result: openProvedHomeObject(target.route.entry, proof, prefix) };
      }
      if (target.kind === "open") {
        await values(target, []);
        return { result: await openHomeObject({ catalog: binding.catalog, assertCurrent: current, retain: current }, target.route.entry, target.route.reader, target.item.subject, client, caller, control, prefix) };
      }
      if (target.kind === "peek") {
        const form = presentationFormFields(target.route.object, "peek");
        if (!form) throw homeChanged();
        const value = await values(target, form.fields);
        const row: SurfaceHomeRowDisplay = surfaceRow({ ...target.route, ...form, subject: target.item.subject }, value);
        words = grantSurfaceRowText(row, { ...context.textScope, once: true });
        return { result: { kind: "peek", row, owner: target.route.entry.display }, ...(words.text.length ? { surface_text: words.text } : {}) };
      }
      if (target.kind === "offers") {
        const { item, route, revision, fields } = target;
        const prepared: SlotTarget[] = (await offers.prepare({ subject: item.subject, values: route.action, fields, revision }, target.choices)).map(held =>
          ({ route, item, fields, revision, key: held.key, kind: "offer", held, label: held.offer.title, primary: false, warning: offerConsequences(held.choice.action) }));
        return { choices: selectChoices(prepared) };
      }
      if (target.kind === "placement") {
        const prepared = await prepareSurfacePlacement(context, target.bound, current);
        const choices = selectChoices(prepared.choices.map(choice => ({ ...target, key: choice.key, kind: "placement-choice", label: choice.label, warning: choice.consequence, choice })));
        return { choices, description: prepared.description };
      }
      if (target.kind === "placement-choice") {
        binding.controls.delete(target.key);
        return { preparation: { target, input: undefined } satisfies SlotPreparation };
      }
      if (target.kind === "offer") {
        await offers.version(target.held.target);
        return { preparation: { target, input: target.held.offer.input } satisfies SlotPreparation };
      }
      if (target.kind !== "action") throw homeChanged();
      const input = await prepareInput(target);
      return target.action.operation === "command" ? { preparation: { target, input } satisfies SlotPreparation }
        : { result: await execute(target.action, input) };
    },
    async confirm({ target, input }: SlotPreparation) {
      if (target.kind === "placement-choice") return target.choice.confirm(context, current);
      if (target.kind === "offer") return offers.confirm(target.held);
      if (target.kind !== "action" || target.action.operation !== "command") throw homeChanged();
      const checked = await prepareInput(target);
      if (canonicalJsonText(checked) !== canonicalJsonText(input)) throw homeChanged();
      return execute(target.action, checked);
    },
  };
}
