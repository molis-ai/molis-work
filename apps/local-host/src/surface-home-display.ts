import { ActionError, READ_ONLY_EFFECTS, bindActionClient, findSubjectReader, isSubjectReader, narrowAllowedEffects, receivesText, requireSynchronous, type ActionCallContext, type ActionClient, type ActionReference, type ActionSubject, type ActionSubjectContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PRESENTATION_FORM_KINDS, type PresentationValues, type PresentationValuesInput } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { UiViewSelection } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SurfaceDescription, SurfaceGroup, SurfaceInstallationRef, SurfaceItem, SurfacePluginCard } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { SurfaceHomeDisplay, SurfaceHomeRowDisplay, SurfaceHomeText } from "@molis-ai/molis-work-design-system";
import { actionErrorKind, canonicalJsonText, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { isPresentationOverviewReader, isPresentationValuesReader, presentationFormFields } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { presentationFormWords } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readSurfaceSubject, readSurfaceValues, type SurfaceSubjectSummary } from "@molis-ai/molis-work-service-surfaces";
import { sameReference } from "./contextual/contextual-service.js";
import { assertStageInstallation, installedStagePath, sameInstalledRelease } from "./installed-stage-identity.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import type { pluginRouteControl } from "./plugin-actions-client.js";
import { objectStageLocation, type HomeDirectoryEntry, type withSurfaceSample } from "./surface-home-directory.js";

export type HomeReadSample = Awaited<ReturnType<typeof withSurfaceSample<SurfaceDescription>>>;
type ReadValues = (view: ActionView, input: PresentationValuesInput, signal: AbortSignal) => Promise<PresentationValues>;
const key = ({ kind, id }: ActionSubject) => JSON.stringify([kind, id]);
export const homeReference = (view: Pick<ActionView, "capability_id" | "provider">) => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id });
export const homeChanged = () => new ActionError("actions.provider_changed", "Home content changed", { text_key: "workbench.surfaces.error.home-changed" });

/** Dispatch asks once at admission; the original command asks again at beforeEffect. An allowed effect can outlive its reply. */
export function observeSurfaceCommand(caller: ActionCallContext, reference: ActionReference) {
  let admitted = false, effectChecked = false, effectAllowed = false;
  const observed = {
    ...caller,
    async validate_authority(target: ActionReference) {
      await caller.validate_authority?.(target);
      if (sameReference(target, reference)) { effectChecked ||= admitted; admitted = true; }
    },
    assert_authority_current(target?: ActionReference, permissions?: readonly string[]) {
      requireSynchronous(caller.assert_authority_current?.(target, permissions));
      if (effectChecked && target && sameReference(target, reference)) effectAllowed = true;
    },
  };
  return { caller: observed, mayHaveWritten(error: unknown) {
    return effectAllowed || error instanceof ActionError && error.code === "actions.outcome_unknown";
  } };
}

/** Shared command-delivery wrapper for surface controls and subject offers: converts post-effect failures into `actions.outcome_unknown`. */
export async function invokeObservedSurfaceAction(
  client: ActionClient,
  caller: ActionCallContext,
  action: ActionView,
  input: unknown,
  messageRef: string,
  control: Parameters<ReturnType<typeof bindActionClient>["invoke"]>[2],
  afterReturn: () => void,
): Promise<unknown> {
  let observed: ReturnType<typeof observeSurfaceCommand> | undefined, returned = false;
  const click = bindActionClient({
    ...client,
    invoke(callContext, ref, args) {
      if (action.operation !== "command") return client.invoke(callContext, ref, args);
      observed = observeSurfaceCommand(callContext, ref);
      return client.invoke(observed.caller, ref, args);
    },
  }, () => ({ ...caller, user_action: { source: "web", conversation_ref: `web:${caller.project_id}`, message_ref: messageRef } }));
  try {
    const result = await click.invoke({ ...action, ...homeReference(action) }, input, control);
    returned = true;
    afterReturn();
    return result;
  } catch (cause) {
    if (action.operation !== "command" || !returned && !observed?.mayHaveWritten(cause)) throw cause;
    if (cause instanceof ActionError && cause.code === "actions.outcome_unknown") throw cause;
    throw new ActionError("actions.outcome_unknown", "Command outcome unknown", { cause, text_key: "workbench.surfaces.error.check-result" });
  }
}

export function homeOwnsView(entry: HomeDirectoryEntry, view: ActionView) {
  return view.provider.kind === "plugin" && view.provider.plugin_id === entry.plugin.plugin_id
    && view.provider.plugin_install_id === entry.installation.install_id && view.action.scope === entry.installation.scope
    && (entry.installation.scope === "project") === (view.provider.project_id !== undefined);
}

export type SurfaceReceiver = { action: ActionView; reader: ActionView; station: string; kind: string };

export const isPlacementReceiver = (view: Omit<ActionView, "availability">) => view.operation === "command" && view.action.scope === "project"
  && view.provider.project_id !== undefined && receivesText(view.action.workflow_content);
export const isSafeSurfaceReader = (view: ActionView) => view.operation === "query" && !view.action.external && view.action.execution?.cost !== "metered"
  && !view.action.permissions.includes("model:invoke") && view.action.effect === "read";

export function availableSurfaceReceivers(sample: HomeReadSample): SurfaceReceiver[] {
  const installed = sample.catalog.entries.filter(entry => entry.record.state === "running" && entry.installation.scope === "project");
  const stations = new Map<string, ActionView[]>();
  for (const view of sample.directory) {
    if (!view.availability.available || !isPlacementReceiver(view) || !installed.some(entry => homeOwnsView(entry, view))) continue;
    const station = view.action.workflow_content!.id;
    stations.set(station, [...stations.get(station) ?? [], view]);
  }
  const readers = sample.directory.filter(view => view.action.scope === "project" && view.provider.project_id !== undefined);
  return [...stations].flatMap(([station, candidates]) => {
    const [action] = candidates, kinds = action!.action.subject_kinds;
    if (candidates.length !== 1 || kinds.length !== 1) return [];
    const ownReaders = readers.filter(view => installed.some(entry => homeOwnsView(entry, action!) && homeOwnsView(entry, view)));
    const reader = findSubjectReader(ownReaders, kinds[0]!);
    if (reader.found !== "one" || !isSafeSurfaceReader(reader.view)) return [];
    return [{ action: action!, reader: reader.view, station, kind: kinds[0]! }];
  });
}

export function ownerReader(sample: HomeReadSample, entry: HomeDirectoryEntry, subject: ActionSubject) {
  const matches = sample.directory.filter(view => view.availability.available && homeOwnsView(entry, view)
    && isSubjectReader(view.action) && view.action.subject_kinds.includes(subject.kind));
  return matches.length === 1 ? matches[0] : undefined;
}

export function displayedFallback(sample: HomeReadSample, item: Pick<SurfaceItem, "subject" | "owner_plugin_id">) {
  const proof = sample.fallbacks.get(key(item.subject));
  if (!proof || proof.plugin.plugin_id !== item.owner_plugin_id) return undefined;
  const entry = sample.catalog.entries.find(entry => entry.plugin === proof.plugin);
  if (!entry || !sample.views.has(proof.reader) || !homeOwnsView(entry, proof.reader)) throw homeChanged();
  return { entry, proof };
}

export function displayedRoute(sample: HomeReadSample, item: SurfaceItem) {
  const reader = findSubjectReader([...sample.views], item.subject.kind, { plugin_id: item.owner_plugin_id });
  if (reader.found !== "one") return undefined;
  const entry = sample.catalog.entries.find(entry => item.owner_plugin_id === entry.plugin.plugin_id && homeOwnsView(entry, reader.view));
  const object = entry?.plugin.presentation?.objects.find(object => object.kind === item.subject.kind);
  if (!entry || !object) return undefined;
  const values = [...sample.views].filter(view => homeOwnsView(entry, view) && isPresentationValuesReader(view)
    && view.action.subject_kinds.includes(item.subject.kind) && view.availability.available);
  return values.length === 1 ? { entry, reader: reader.view, action: values[0]!, object } : undefined;
}

export function surfaceRow({ entry, subject, object, fields, form }: NonNullable<ReturnType<typeof displayedRoute>> & {
  subject: ActionSubject; fields: readonly string[]; form: SurfaceItem["form"];
}, read: PresentationValues["items"][number] | undefined): SurfaceHomeRowDisplay {
  const values = read?.values && (read.state === "ok" || read.state === "stale")
    ? Object.fromEntries(Object.entries(read.values).filter(([field]) => fields.includes(field))) : undefined;
  return {
    owner: entry.plugin.plugin_id, subject, installation: entry.installation,
    declaration: {
      owner: entry.plugin.plugin_id, owner_prefix: entry.plugin.text_owner.prefix, kind: object.kind,
      fields: object.fields.filter(field => fields.includes(field.key)), forms: { [form]: { fields } },
      ...(object.status && fields.includes(object.status.field) ? { status: object.status } : {}),
    },
    read: read ? { revision: read.revision, state: read.state, ...(values ? { values } : {}), ...(read.read_at ? { read_at: read.read_at } : {}) } : { state: "unreadable" },
  };
}

function fallbackRow(item: SurfaceItem, { entry, proof }: NonNullable<ReturnType<typeof displayedFallback>>): SurfaceHomeRowDisplay {
  return {
    owner: entry.plugin.plugin_id, subject: item.subject, installation: entry.installation, fallback: true,
    declaration: { owner: entry.plugin.plugin_id, owner_prefix: entry.plugin.text_owner.prefix, kind: item.subject.kind, fields: [{ key: "title", role: "title" }], forms: { [item.form]: { fields: ["title"] } } },
    read: { revision: proof.revision, state: "ok", values: { title: proof.title } },
  };
}

async function displayRows(sample: HomeReadSample, items: readonly SurfaceItem[], signal: AbortSignal, invoke: ReadValues, peek = false, late?: Set<string>) {
  const routes = items.flatMap(item => {
    const route = !displayedFallback(sample, item) && displayedRoute(sample, item);
    const form = route && presentationFormFields(route.object, peek ? "peek" : item.form);
    return route && form ? [{ ...route, subject: item.subject, fields: form.fields, form: form.form }] : [];
  });
  const deadline = sample.deadline;
  const rows = new Map<string, SurfaceHomeRowDisplay>();
  if (routes.length) {
    if (!deadline) throw homeChanged();
    const current = () => { signal.throwIfAborted(); sample.assertCurrent(); };
    const answers = await readSurfaceValues(routes, { values: invoke }, deadline, current, late);
    for (const route of routes) {
      const id = key(route.subject), result = answers.get(id);
      if (result?.denied || result?.item?.state === "forbidden" || result?.item?.state === "deleted") throw homeChanged();
      rows.set(id, surfaceRow(route, result?.item));
    }
  }
  return items.flatMap(item => {
    const fallback = !peek && displayedFallback(sample, item);
    const row = fallback ? fallbackRow(item, fallback) : rows.get(key(item.subject));
    return row ? [row] : [];
  });
}

function surfaceActionGroups(sample: HomeReadSample, groups: readonly SurfaceGroup[]) {
  if (!groups.some(group => group.items.some(item => item.actions.some(action => action.ref === "hand_off"))) || availableSurfaceReceivers(sample).length) return groups;
  return groups.map(group => ({ ...group, items: group.items.map(item => ({ ...item, actions: item.actions.filter(action => action.ref !== "hand_off") })) }));
}

/** The one overview reader whose result a card shows; a card without exactly one has no words of its own to take. */
export function homeCardSource(sample: HomeReadSample, owner: string): SurfaceInstallationRef | undefined {
  const readers = [...sample.views].filter(view => view.provider.plugin_id === owner && isPresentationOverviewReader(view));
  const reader = readers.length === 1 ? readers[0]! : undefined;
  const scope = reader?.provider.project_id ? "project" : "home";
  return reader && sample.catalog.entries.find(entry => entry.plugin.plugin_id === owner && entry.installation.scope === scope
    && entry.installation.install_id === reader.provider.plugin_install_id)?.installation;
}

export async function projectHomeDisplay(sample: HomeReadSample, signal: AbortSignal, invoke: ReadValues): Promise<SurfaceHomeDisplay> {
  const { description, catalog } = sample;
  const ids = new Set(description.groups.flatMap(group => [...(group.owner_plugin_id ? [group.owner_plugin_id] : []),
    ...group.items.map(item => item.owner_plugin_id)]));
  const owners = Object.fromEntries(catalog.entries.filter(entry => ids.has(entry.plugin.plugin_id)).map(entry => [entry.plugin.plugin_id, entry.display]));
  const shell_keys = Object.fromEntries(catalog.entries.filter(entry => ids.has(entry.plugin.plugin_id) && entry.route).map(entry => [entry.plugin.plugin_id, entry.route!.shell]));
  const reading = new Set<string>();
  const rows = (await displayRows(sample, [...new Map(description.groups.flatMap(group => group.items).map(item => [key(item.subject), item])).values()], signal, invoke, false, reading))
    .filter(row => !reading.has(key(row.subject)));
  // What a row says is still on its way: its group says so, and the page takes the rows when they come.
  const groups = surfaceActionGroups(sample, description.groups).map(group => group.state === "ok" && group.items.some(item => reading.has(key(item.subject)))
    ? { ...group, state: "reading" as const } : group);
  const slice_partitions: Record<string, (string | null)[]> = {};
  for (const { plugin } of catalog.entries) if (ids.has(plugin.plugin_id)) {
    (slice_partitions[plugin.plugin_id] ??= []).push(plugin.scope === "home" ? null : catalog.partition);
  }
  const overview_partitions: Record<string, string | null> = {};
  for (const id of ids) {
    const source = homeCardSource(sample, id);
    if (source) overview_partitions[id] = source.scope === "home" ? null : catalog.partition;
  }
  return { ...description, slice_partitions, overview_partitions, groups, ...(sample.position ? { position: sample.position } : {}), display: { owners, shell_keys, rows } };
}

/** Keep private unreadable subjects out of the response, including disabled counts and stale handles. */
export async function projectPositionDisplay(sample: HomeReadSample, groups: readonly SurfaceGroup[], signal: AbortSignal, invoke: ReadValues): Promise<SurfaceHomeDisplay> {
  const shown = groups.map(({ excluded: _excluded, ...group }) => ({ ...group,
    items: group.items.filter(item => item.state === "ok" || item.state === "stale" && item.read_at !== undefined) }));
  const unique = [...new Map(shown.flatMap(group => group.items).map(item => [key(item.subject), item])).values()];
  const rows = (await displayRows(sample, unique, signal, invoke)).filter(row => row.read.state === "ok" || row.read.state === "stale" && row.read.read_at !== undefined);
  const available = new Set(rows.map(row => key(row.subject)));
  const ids = new Set(shown.flatMap(group => group.items.filter(item => available.has(key(item.subject)))
    .flatMap(item => [item.owner_plugin_id, ...item.merged?.map(merge => merge.owner_plugin_id) ?? []])));
  const owners = Object.fromEntries(sample.catalog.entries.filter(entry => ids.has(entry.plugin.plugin_id)).map(entry => [entry.plugin.plugin_id, entry.display]));
  const late = sample.deadline?.active === false;
  return { ...sample.description, ...(sample.position ? { position: sample.position } : {}), groups: surfaceActionGroups(sample, shown).map(group => {
    const items = group.items.filter(item => available.has(key(item.subject)));
    // What time ran out on is not simply left out: its group says that not all of it was read.
    return { ...group, ...(late && items.length < group.items.length ? { state: "unreadable" as const } : {}), items };
  }), display: { owners, rows } };
}

export async function projectHomePeek(sample: HomeReadSample, item: SurfaceItem, signal: AbortSignal, invoke: ReadValues) {
  const [row] = await displayRows(sample, [item], signal, invoke, true);
  if (!row) throw homeChanged();
  return row;
}

type StageTarget = NonNullable<SurfacePluginCard["open"]> | Extract<NonNullable<SurfacePluginCard["start"]>[number], { kind: "form" }>;
type ObjectNavigation = { id: string; title: string; surface: string };
const isPlacementRef = (kind: unknown): kind is "place" | "hand_off" => kind === "place" || kind === "hand_off";

export function stageNavigation(entry: HomeDirectoryEntry, target: StageTarget, prefix: string, object?: ObjectNavigation) {
  const route = entry.route;
  if (!route || route.view_id !== target.view_id) throw homeChanged();
  const selection: UiViewSelection = { surface: object?.surface ?? route.surface, id: route.view_id, intent: "open", ...(target.kind === "form" ? { panel: target.panel } : {}) };
  return {
    kind: "stage", owner_plugin_id: entry.plugin.plugin_id, shell_key: route.shell, installation: entry.installation, selection,
    ...(object ? { item_id: object.id, title: object.title } : {}),
    ...(route.kind === "native" ? { producer: route.owner.producer } : { frame_path: installedStagePath(prefix, entry.plugin.plugin_id, entry.installation) }),
  };
}

/** A click can only name an object and the exact release shown on the page; never a reader, provider, surface or URL. */
export function homeObjectClick(target: Record<string, unknown>, owner: string, sample: HomeReadSample, groups: readonly SurfaceGroup[] = sample.description.groups) {
  const kind = target.kind;
  const placement = isPlacementRef(kind);
  if (!placement && kind !== "object" && kind !== "open_result" && kind !== "peek") return undefined;
  const revision = typeof target.revision === "string" ? target.revision : undefined;
  const subject = target.subject;
  if (Object.keys(target).length !== (placement ? 4 : 3) || placement && (!revision || revision.length > 200)
    || !placement && Object.hasOwn(target, "revision") || !isRecord(subject) || Object.keys(subject).length !== 2
    || typeof subject.id !== "string" || !subject.id.length || subject.id.length > 1000
    || typeof subject.kind !== "string" || !subject.kind.length || subject.kind.length > 200) throw new ActionError("actions.input_invalid", "Invalid home subject", { text_key: "common.error.invalid" });
  const entry = sample.catalog.entries.find(entry => entry.plugin.plugin_id === owner && entry.record.state === "running"
    && canonicalJsonText(entry.installation, "null") === canonicalJsonText(target.installation, "null"));
  if (!entry) throw homeChanged();
  const selected: ActionSubject = { kind: subject.kind, id: subject.id };
  const item = groups.flatMap(group => group.items).find(item => item.owner_plugin_id === owner
    && item.subject.kind === selected.kind && item.subject.id === selected.id && (item.state === "ok" || item.state === "stale")
    && item.actions.some(action => action.ref === (placement || kind === "peek" ? kind : "open")));
  if (target.kind !== "open_result" && !item) throw homeChanged();
  return { kind, entry, subject: selected, item, revision };
}

export function assertHomeDisplayReader(sample: HomeReadSample, entry: HomeDirectoryEntry, item: SurfaceItem) {
  const fallback = displayedFallback(sample, item);
  if (fallback) {
    if (fallback.entry !== entry) throw homeChanged();
    return fallback.proof;
  }
  const view = ownerReader(sample, entry, item.subject);
  if (!view || !sample.views.has(view) || !entry.plugin.presentation?.objects.some(object => object.kind === item.subject.kind)) throw homeChanged();
}

export async function openHomeObject(sample: Pick<HomeReadSample, "catalog" | "retain" | "assertCurrent">, entry: HomeDirectoryEntry, reader: ActionView, subject: ActionSubject,
  client: ActionClient, caller: ActionCallContext, transport: ReturnType<typeof pluginRouteControl>, prefix: string) {
  sample.retain([reader]);
  const current = () => { requireSynchronous(transport.assert_authority_current?.()); sample.assertCurrent(); };
  current();
  const read = bindActionClient(client, () => ({ ...caller, query_only: true, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS) }));
  const result = await read.invoke<{ subject_id: string }, ActionSubjectContext>({ ...reader, ...homeReference(reader) }, { subject_id: subject.id },
    { ...transport, assert_authority_current: current });
  current();
  if (result.subject.kind !== subject.kind || result.subject.id !== subject.id) throw homeChanged();
  return openProvedHomeObject(entry, result, prefix);
}

/** The protected click can use the current request's existing subject proof. */
export function openProvedHomeObject(entry: HomeDirectoryEntry, proof: SurfaceSubjectSummary, prefix: string) {
  const target = objectStageLocation(entry, proof.open);
  if (!target) throw homeChanged();
  const { stage, viewId, id, surface } = target;
  assertStageInstallation(stage.installation.scope, stage.record, stage.installation);
  return stageNavigation(stage, { kind: "stage", view_id: viewId, installation: stage.installation }, prefix, { id, title: proof.title, surface });
}

/** A retained slot control has no old title or open result; re-read with the same exact reader on its new request. */
export async function rereadSurfaceFallback(reader: ActionView, subject: ActionSubject, client: ActionClient, caller: ActionCallContext,
  control: ReturnType<typeof pluginRouteControl>, current: () => void) {
  const read = bindActionClient(client, () => ({ ...caller, query_only: true, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS) }));
  let proof: SurfaceSubjectSummary | undefined;
  current();
  try {
    proof = await readSurfaceSubject(reader, subject, (view, input, signal, assertCurrent) =>
      read.invoke({ ...view, ...homeReference(view) }, input, { ...control, signal, assert_authority_current: assertCurrent }), control.signal ?? new AbortController().signal, current);
  } catch (error) {
    current();
    if (control.signal?.aborted || actionErrorKind(error) === "cancelled") throw new ActionError("actions.cancelled", "Read cancelled", { text_key: "common.error.cancelled" });
    if (actionErrorKind(error) === "timeout") throw new ActionError("actions.timeout", "Read timed out", { text_key: "common.error.timeout" });
    throw homeChanged();
  }
  current();
  if (!proof) throw homeChanged();
  return proof;
}

const KEYS_PER_SOURCE = 512;
interface TextSource { owner: string; installation: SurfaceInstallationRef; positions: string[]; keys: Set<string> }

function ownedKeys(value: unknown, owner: string, into: Set<string>) {
  if (Array.isArray(value)) { for (const item of value) ownedKeys(item, owner, into); return; }
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  if (record.owner === owner && typeof record.key === "string") into.add(record.key);
  for (const child of Object.values(record)) ownedKeys(child, owner, into);
}

/** What a row, card or quick look draws of its owner's words. A row carries the one form it is drawn in. */
function rowWords({ declaration, read }: SurfaceHomeRowDisplay): Iterable<string> {
  return PRESENTATION_FORM_KINDS.filter(form => declaration.forms[form]).flatMap(form => [...presentationFormWords(declaration, form, read)]);
}

function collectSources() {
  const sources = new Map<string, TextSource>();
  const add = (owner: string, installation: SurfaceInstallationRef | undefined, position: string, keys: Iterable<string>) => {
    if (!installation) return;
    const id = JSON.stringify([owner, installation.scope, installation.install_id, installation.installation_generation, installation.manifest_digest]);
    const source = sources.get(id) ?? { owner, installation, positions: [], keys: new Set<string>() };
    sources.set(id, source);
    source.positions.push(position);
    for (const key of keys) source.keys.add(key);
  };
  return { add, list: () => [...sources.values()].filter(source => source.keys.size > 0 && source.keys.size <= KEYS_PER_SOURCE) };
}

const boundKeys = (shown: unknown, owner: string) => { const keys = new Set<string>(); ownedKeys(shown, owner, keys); return keys; };
const rowPosition = (row: SurfaceHomeRowDisplay) => "row:" + JSON.stringify([row.owner, row.subject.kind, row.subject.id]);

function shownSources(sample: HomeReadSample, display: SurfaceHomeDisplay): TextSource[] {
  const { add, list } = collectSources();
  for (const group of display.groups) {
    if ((group.kind === "plugin" || group.kind === "outline") && group.owner_plugin_id)
      add(group.owner_plugin_id, homeCardSource(sample, group.owner_plugin_id), (group.kind === "outline" ? "outline:" : "group:") + group.owner_plugin_id, boundKeys(group, group.owner_plugin_id));
  }
  const items = display.groups.flatMap(group => group.items);
  for (const row of display.display.rows) {
    const notices = items.filter(item => item.owner_plugin_id === row.owner && key(item.subject) === key(row.subject)).flatMap(item => item.notices?.map(notice => notice.reason) ?? []);
    add(row.owner, row.installation, rowPosition(row), [...rowWords(row), ...boundKeys(notices, row.owner)]);
  }
  return list();
}

export interface SurfaceTextScope {
  home: string; project_id: string; actor_id: string; record(installation: SurfaceInstallationRef): PluginInstanceRecord | null | undefined;
  /** The page takes the words with one read and keeps them, so the grant ends there. The home holds its own until it is replaced or left. */
  once?: true;
}
export interface SurfaceTextGrants { text: SurfaceHomeText[]; release(): void }

/** Word grants for what this response shows (surface-composition §14.6), issued after its last check. */
export const grantSurfaceHomeText = (sample: HomeReadSample, display: SurfaceHomeDisplay, scope: SurfaceTextScope): SurfaceTextGrants =>
  grantSources(shownSources(sample, display), scope);

/** The same for one quick look, which is a row of its own and not part of the list behind it. */
export function grantSurfaceRowText(row: SurfaceHomeRowDisplay, scope: SurfaceTextScope): SurfaceTextGrants {
  const { add, list } = collectSources();
  add(row.owner, row.installation, rowPosition(row), rowWords(row));
  return grantSources(list(), scope);
}

/** The words of figures and offers: the owner's keys wherever they stand, a figure's own answer included, whose words nothing has bound yet. */
export function grantSurfaceFigureText(entries: readonly HomeDirectoryEntry[], shown: readonly { owner: string; shown: unknown }[], scope: SurfaceTextScope): SurfaceTextGrants {
  const { add, list } = collectSources();
  const wordsIn = (value: unknown, into: Set<string>) => {
    if (Array.isArray(value)) for (const item of value) wordsIn(item, into);
    else if (isRecord(value)) {
      if (typeof value.key === "string") into.add(value.key);
      for (const child of Object.values(value)) wordsIn(child, into);
    }
    return into;
  };
  for (const { owner, shown: value } of shown) {
    add(owner, entries.find(entry => entry.plugin.plugin_id === owner && entry.record.state === "running")?.installation, "figures:" + owner, wordsIn(value, new Set()));
  }
  return grantSources(list(), { ...scope, once: true });
}

function grantSources(sources: readonly TextSource[], scope: SurfaceTextScope): SurfaceTextGrants {
  const pages = pluginPagesFor(scope.home), text: SurfaceHomeText[] = [];
  for (const { owner, installation, positions, keys } of sources) {
    const project_id = installation.scope === "home" ? null : scope.project_id;
    const ref = pages.grantText(scope.project_id, {
      plugin_id: owner, project_id, actor_id: scope.actor_id, install_id: installation.install_id, installation_generation: installation.installation_generation,
    }, keys, () => {
      const now = scope.record(installation);
      if (now?.state !== "running" || now.plugin_id !== owner || !sameInstalledRelease(installation, now))
        throw new ActionError("actions.forbidden", "Home text provider changed", { text_key: "workbench.surfaces.error.home-changed" });
    }, scope.once);
    if (ref) text.push({ ref, owner, positions, partition_id: project_id });
  }
  return { text, release: () => pages.releaseText(text.map(item => item.ref), scope.project_id) };
}
