import type { SurfaceHomeDisplay, SurfaceHomeRowDisplay } from "@molis-ai/molis-work-design-system";
import { ActionError, findSubjectReader, isSubjectReader, type ActionSubject, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PresentationValues, PresentationValuesInput } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { SurfaceDescription, SurfaceGroup, SurfaceInstallationRef, SurfaceItem } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { isPresentationOverviewReader, isPresentationValuesReader, presentationFormFields } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { readSurfaceValues } from "@molis-ai/molis-work-service-surfaces";
import type { HomeDirectoryEntry } from "./surface-home-directory.js";
import type { withSurfaceSample } from "./surface-read-sample.js";

export type HomeReadSample = Awaited<ReturnType<typeof withSurfaceSample<SurfaceDescription>>>;
type ReadValues = (view: ActionView, input: PresentationValuesInput, signal: AbortSignal) => Promise<PresentationValues>;
const key = ({ kind, id }: ActionSubject) => JSON.stringify([kind, id]);
export const homeReference = (view: Pick<ActionView, "capability_id" | "provider">) => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id });
export const homeChanged = () => new ActionError("actions.provider_changed", "Home content changed", { text_key: "workbench.surfaces.error.home-changed" });

export function homeOwnsView(entry: HomeDirectoryEntry, view: ActionView) {
  return view.provider.kind === "plugin" && view.provider.plugin_id === entry.plugin.plugin_id
    && view.provider.plugin_install_id === entry.installation.install_id && view.action.scope === entry.installation.scope
    && (entry.installation.scope === "project") === (view.provider.project_id !== undefined);
}

export type SurfaceReceiver = { action: ActionView; reader: ActionView; station: string; kind: string };

export const isPlacementReceiver = (view: Omit<ActionView, "availability">) => view.operation === "command" && view.action.scope === "project"
  && view.provider.project_id !== undefined && view.action.workflow_content?.role === "receive";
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
  return { owner: entry.plugin.plugin_id, subject, installation: entry.installation, declaration: { owner: entry.plugin.plugin_id, owner_prefix: entry.plugin.text_owner.prefix, kind: object.kind,
    fields: object.fields.filter(field => fields.includes(field.key)), forms: { [form]: { fields } },
    ...(object.status && fields.includes(object.status.field) ? { status: object.status } : {}) },
    read: read ? { revision: read.revision, state: read.state, ...(values ? { values } : {}), ...(read.read_at ? { read_at: read.read_at } : {}) } : { state: "unreadable" } };
}

function fallbackRow(item: SurfaceItem, { entry, proof }: NonNullable<ReturnType<typeof displayedFallback>>): SurfaceHomeRowDisplay {
  // Give the common form renderer only the current title and its real owner.
  return { owner: entry.plugin.plugin_id, subject: item.subject, installation: entry.installation, fallback: true,
    declaration: { owner: entry.plugin.plugin_id, owner_prefix: entry.plugin.text_owner.prefix, kind: item.subject.kind, fields: [{ key: "title", role: "title" }],
      forms: { [item.form]: { fields: ["title"] } } },
    read: { revision: proof.revision, state: "ok", values: { title: proof.title } } };
}

async function displayRows(sample: HomeReadSample, items: readonly SurfaceItem[], signal: AbortSignal, invoke: ReadValues, peek = false) {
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
    const answers = await readSurfaceValues(routes, { values: invoke }, deadline, current);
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
  const owners = Object.fromEntries(catalog.entries.filter(entry => ids.has(entry.plugin.plugin_id))
    .map(entry => [entry.plugin.plugin_id, entry.display]));
  const shell_keys = Object.fromEntries(catalog.entries.filter(entry => ids.has(entry.plugin.plugin_id) && entry.route)
    .map(entry => [entry.plugin.plugin_id, entry.route!.shell]));
  // An object may stand in two groups (waiting, and in its owner's outline): it is read and listed once.
  const rows = await displayRows(sample, [...new Map(description.groups.flatMap(group => group.items).map(item => [key(item.subject), item])).values()], signal, invoke);
  const slice_partitions: Record<string, (string | null)[]> = {};
  for (const { plugin } of catalog.entries) if (ids.has(plugin.plugin_id)) {
    (slice_partitions[plugin.plugin_id] ??= []).push(plugin.scope === "home" ? null : catalog.partition);
  }
  const overview_partitions: Record<string, string | null> = {};
  for (const id of ids) {
    const source = homeCardSource(sample, id);
    if (source) overview_partitions[id] = source.scope === "home" ? null : catalog.partition;
  }
  return { ...description, slice_partitions, overview_partitions, groups: [...surfaceActionGroups(sample, description.groups)], ...(sample.position ? { position: sample.position } : {}),
    display: { owners, shell_keys, rows } };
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
  const owners = Object.fromEntries(sample.catalog.entries.filter(entry => ids.has(entry.plugin.plugin_id))
    .map(entry => [entry.plugin.plugin_id, entry.display]));
  return { ...sample.description, ...(sample.position ? { position: sample.position } : {}), groups: surfaceActionGroups(sample, shown).map(group => ({ ...group, items: group.items.filter(item => available.has(key(item.subject))) })),
    display: { owners, rows } };
}

export async function projectHomePeek(sample: HomeReadSample, item: SurfaceItem, signal: AbortSignal, invoke: ReadValues) {
  const [row] = await displayRows(sample, [item], signal, invoke, true);
  if (!row) throw homeChanged();
  return row;
}
