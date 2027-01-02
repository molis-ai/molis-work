import type { AttentionSurfaceEntry } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { CONTEXT_RELATION_TYPES, type ContextRelationType } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { findSubjectReader, type ActionSubject, type ActionView, type SubjectReaderLookup } from "@molis-ai/molis-work-contracts/platform/actions";
import { type FormKind, type PresentationObject, type PresentationValueItem } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { SurfaceGroup, SurfaceItem } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { actionErrorKind, compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import { isPresentationValuesReader } from "@molis-ai/molis-work-plugin-sdk/presentation";
import type { ComposeRead } from "./composition.js";
import { formAt, operationsFor, ownsView } from "./operations.js";
import { subjectKey, viewKey, viewRevision, type SurfacePlugin, type SurfaceRelation } from "./ports.js";
import { isSurfaceFallbackReader, readRuleValues, readSurfaceSubject } from "./values.js";

export type ObjectSource =
  | { subject: ActionSubject; kind: "request" }
  | { subject: ActionSubject; kind: "attention"; entry: AttentionSurfaceEntry }
  | { subject: ActionSubject; kind: "overview"; plugin: SurfacePlugin }
  /** An object of the plugin's overview `outline`: read like an overview object, shown in the outline group. */
  | { subject: ActionSubject; kind: "outline"; plugin: SurfacePlugin };

interface Candidate {
  subject: ActionSubject;
  plugin: SurfacePlugin;
  reader: SubjectReaderLookup;
  object?: PresentationObject;
  values?: ActionView;
  requested: boolean;
  inOverview: boolean;
  inOutline: boolean;
  entries: AttentionSurfaceEntry[];
}

type ObjectRoute = Pick<Candidate, "reader" | "object" | "values"> & { plugin?: SurfacePlugin };

export interface Projected {
  item: SurfaceItem;
  revision?: string;
  dependencies: readonly ActionView[];
  attention?: { entry: AttentionSurfaceEntry; rank: number };
  inOverview: boolean;
  inOutline: boolean;
  pin: number;
  projectId: string | null;
  simpler: boolean;
  adjusted: boolean;
}

/** Group only the candidates proven readable in this call, in the order supplied by the position. */
function mergeRelated(items: readonly SurfaceItem[], relations: readonly SurfaceRelation[], attention: ReadonlySet<string>) {
  const byKey = new Map(items.map(item => [subjectKey(item.subject), item]));
  const links = new Map<string, Array<{ key: string; type: ContextRelationType }>>();
  const derived = new Set<string>();
  const add = (key: string, other: string, type: ContextRelationType) => {
    const existing = links.get(key);
    if (existing) existing.push({ key: other, type });
    else links.set(key, [{ key: other, type }]);
  };
  const used = relations.filter(relation => {
    const child = subjectKey(relation.derived), origin = subjectKey(relation.origin);
    if (child === origin || !byKey.has(child) || !byKey.has(origin)) return false;
    if (relation.type !== CONTEXT_RELATION_TYPES.copied_from && relation.type !== CONTEXT_RELATION_TYPES.derived_from) return false;
    derived.add(child);
    add(child, origin, relation.type);
    add(origin, child, relation.type);
    return true;
  });

  // Away from Attention, start with origins. A cycle still has a deterministic representative in position order.
  const keys = [...byKey.keys()];
  const roots = [...keys.filter(key => attention.has(key)),
    ...keys.filter(key => !attention.has(key) && !derived.has(key)), ...keys.filter(key => !attention.has(key) && derived.has(key))];
  const seen = new Set<string>();
  const representatives = new Map<string, SurfaceItem>();
  for (const root of roots) {
    if (seen.has(root)) continue;
    seen.add(root);
    const merged: NonNullable<SurfaceItem["merged"]> = [];
    const visit = [root];
    for (const current of visit) for (const link of links.get(current) ?? []) {
      if (seen.has(link.key)) continue;
      seen.add(link.key);
      visit.push(link.key);
      const item = byKey.get(link.key)!;
      merged.push({ subject: item.subject, owner_plugin_id: item.owner_plugin_id, relation: link.type });
    }
    const item = byKey.get(root)!;
    representatives.set(root, merged.length ? { ...item, merged } : item);
  }
  return { representatives, used };
}

function eligibleSources(read: ComposeRead, sources: readonly ObjectSource[]) {
  const subjects = new Map<string, ObjectSource[]>();
  const removed = new Set(read.corrections.corrections.flatMap(choice => choice.correction === "remove" && choice.subject ? [subjectKey(choice.subject)] : []));
  if (!read.position.forms.length) return subjects;
  for (const source of sources) {
    const key = subjectKey(source.subject);
    if (read.position.refuse.has(source.subject.kind) || removed.has(key)) continue;
    const existing = subjects.get(key);
    if (existing) existing.push(source);
    else subjects.set(key, [source]);
  }
  return subjects;
}

function objectRoutes(read: ComposeRead) {
  const { plugins, views } = read;
  const routes = new Map<string, ObjectRoute>();
  const values = views.filter(view => view.availability.available && isPresentationValuesReader(view));
  return (kind: string, ownerPluginId?: string): ObjectRoute => {
    const cacheKey = `${kind}\0${ownerPluginId ?? ""}`;
    const existing = routes.get(cacheKey);
    if (existing) return existing;
    const reader = findSubjectReader(views, kind, ownerPluginId ? { plugin_id: ownerPluginId } : undefined);
    const view = reader.found === "one" || reader.found === "unavailable" ? reader.view : undefined;
    const plugin = view ? plugins.find(plugin => ownsView(plugin, view) && plugin.scope === view.action.scope) : undefined;
    const object = reader.found === "one" && plugin?.state === "running" && !plugin.home?.unavailable ? plugin.presentation?.objects.find(entry => entry.kind === kind) : undefined;
    const ownedValues = object && plugin ? values.filter(action => ownsView(plugin, action) && action.action.scope === view?.action.scope
      && action.action.subject_kinds.includes(kind)) : [];
    const route = { reader, plugin, object, values: ownedValues.length === 1 ? ownedValues[0] : undefined };
    routes.set(cacheKey, route);
    return route;
  };
}

function pickCandidates(read: ComposeRead, sources: readonly ObjectSource[], routeFor: ReturnType<typeof objectRoutes>) {
  const { plugins, views } = read;
  const candidates: Candidate[] = [];
  // Attention records identify their owner plugin, not one of its installations.
  const switchedOff = (plugin: SurfacePlugin) => plugin.state === "disabled" && !plugin.home?.unavailable;
  const disabledOwners = new Set(plugins.filter(switchedOff).map(plugin => plugin.plugin_id));
  for (const plugin of plugins) if (!switchedOff(plugin)) disabledOwners.delete(plugin.plugin_id);
  const disabled = new Map<string, number>();
  const countDisabled = (owner: string) => disabled.set(owner, (disabled.get(owner) ?? 0) + 1);
  let unproved = false;

  for (const offers of eligibleSources(read, sources).values()) {
    const subject = offers[0]!.subject;
    const requested = offers.some(source => source.kind === "request");
    const facts = offers.flatMap(source => source.kind === "attention" ? [source.entry] : []);
    for (const owner of new Set(facts.map(entry => entry.owner_plugin_id))) {
      if (disabledOwners.has(owner)) countDisabled(owner);
    }
    const offerOwners = new Set<string>();
    for (const source of offers) {
      if (source.kind === "attention") offerOwners.add(source.entry.owner_plugin_id);
      else if (source.kind === "overview" || source.kind === "outline") offerOwners.add(source.plugin.plugin_id);
    }
    const route = routeFor(subject.kind, offerOwners.size === 1 ? [...offerOwners][0] : undefined);
    const { reader } = route;
    const view = reader.found === "one" || reader.found === "unavailable" ? reader.view : undefined;
    const fallback = view || !requested ? [] : plugins.filter(plugin => views.some(action => ownsView(plugin, action)
      && action.action.search_source?.kinds.some(kind => kind.kind === subject.kind)));
    const plugin = route.plugin ?? (fallback.length === 1 ? fallback[0] : undefined);
    const entries = facts.filter(entry => entry.owner_plugin_id === plugin?.plugin_id);
    const inOverview = offers.some(source => source.kind === "overview" && source.plugin === plugin);
    const inOutline = offers.some(source => source.kind === "outline" && source.plugin === plugin);
    if (!plugin || (!requested && !entries.length && !inOverview && !inOutline)) {
      if (requested) unproved = true;
      continue;
    }
    if (plugin.state !== "running") {
      if (requested) {
        if (plugin.state === "disabled") countDisabled(plugin.plugin_id);
        else unproved = true;
      }
      continue;
    }
    candidates.push({ ...route, subject, plugin, entries, inOverview, inOutline, requested });
  }
  return { candidates, disabled, unproved };
}

/** Decisions first, then acceptance, then failures: what the owner declared the entry's reason asks, else what the object's status maps to. */
function attentionRank(entry: AttentionSurfaceEntry, object: PresentationObject | undefined, status: string | undefined): number {
  const category = entry.attention ?? (status === undefined ? undefined : object?.status?.map[status]?.attention);
  return category === "needs_decision" ? 0 : category === "needs_acceptance" ? 1 : category === "failed" ? 2 : 3;
}

const compareAttention = (left: NonNullable<Projected["attention"]>, right: NonNullable<Projected["attention"]>) =>
  left.rank - right.rank || Date.parse(right.entry.entered_at) - Date.parse(left.entry.entered_at);

function compareProjected(left: Projected, right: Projected): number {
  if (left.attention && right.attention) return compareAttention(left.attention, right.attention);
  if (left.attention || right.attention) return left.attention ? -1 : 1;
  return left.pin - right.pin;
}

interface RuleAnswer { item?: PresentationValueItem; denied?: true }
interface FallbackAnswer { revision: string; canOpen: boolean }

async function readFallbacks(read: ComposeRead, jobs: readonly { subject: ActionSubject; plugin: SurfacePlugin; reader: ActionView }[], late: Set<string>) {
  const answers = new Map<string, FallbackAnswer>();
  const { current, deadline, ports } = read;
  const unanswered = await deadline.read(jobs, current, ({ reader, subject }, signal) => readSurfaceSubject(reader, subject, ports.subject, signal, current), (job, result) => {
    if ("value" in result && result.value) {
      const proof = { ...job, ...result.value };
      answers.set(subjectKey(job.subject), { revision: proof.revision, canOpen: ports.keepFallback?.(proof) === true && proof.open !== undefined });
    }
  });
  for (const { subject } of unanswered) late.add(subjectKey(subject));
  return answers;
}

function stateFor(candidate: Candidate, answer: RuleAnswer | undefined): SurfaceItem["state"] {
  if (answer?.item) return answer.item.state;
  if (answer?.denied) return "forbidden";
  const availability = candidate.reader.found === "unavailable" ? candidate.reader.view.availability : undefined;
  return availability && !availability.available && actionErrorKind({ code: availability.code, message: availability.reason }) === "forbidden" ? "forbidden" : "stale";
}

function renderCandidate(candidate: Candidate, answer: RuleAnswer | undefined, fallback: FallbackAnswer | undefined, read: ComposeRead): Projected | undefined {
  const { request, position, delivered, corrections, views, ports } = read;
  const { subject, plugin, object } = candidate;
  const key = subjectKey(subject);
  const choices = corrections.corrections.filter(choice => choice.subject && subjectKey(choice.subject) === key);
  const value = answer?.item, state = fallback ? "ok" : stateFor(candidate, answer);
  const revision = fallback?.revision ?? (value?.state === "ok" || value?.state === "stale" && value.read_at !== undefined ? value.revision : undefined);
  const readable = revision !== undefined;
  if (!readable && (!object || !candidate.requested)) return undefined;
  const base: FormKind = request.slot.kind === "conversation" ? delivered.has(key) ? "card" : "chip"
    : request.slot.kind === "home" ? "row" : position.forms.at(-1)!;
  const preference = [choices.find(choice => choice.correction === "form")?.form,
    corrections.corrections.find(choice => choice.correction === "form" && !choice.subject)?.form].find(form => form && position.forms.includes(form));
  const chosenForm = preference ?? base;
  const display = formAt(position, chosenForm, readable ? object : undefined);
  const status = object?.status ? value?.values?.[object.status.field] : undefined;
  const ruleStatus = typeof status === "string" ? status : undefined;
  const { actions, notices, dependencies } = readable && object && display.fields.length ? operationsFor(object, plugin, display.form, request.slot, ruleStatus, views, ports.diagnostic)
    : { actions: (fallback ? fallback.canOpen : readable) ? [{ ref: "open", primary: false }] : [], notices: undefined, dependencies: [] };
  const attention = candidate.entries.map(entry => ({ entry, rank: attentionRank(entry, object, ruleStatus) })).sort(compareAttention)[0];
  const pin = choices.find(choice => choice.correction === "pin")?.position;
  const item: SurfaceItem = { subject, owner_plugin_id: plugin.plugin_id, state, ...display,
    actions: request.slot.kind === "home" && !attention ? actions.map(action => ({ ...action, primary: false })) : actions,
    ...(notices ? { notices } : {}), ...(state === "stale" && value?.read_at ? { read_at: value.read_at } : {}) };
  return { item, revision, attention, inOverview: candidate.inOverview, inOutline: candidate.inOutline, dependencies,
    pin: pin ?? Number.POSITIVE_INFINITY, adjusted: Boolean(readable && (preference || !attention && pin !== undefined)),
    projectId: plugin.scope === "home" ? null : ports.caller.project_id, simpler: Boolean(readable && display.form !== chosenForm) };
}

export function groupState(projected: readonly Projected[], unreadable: boolean, reading = false): Pick<SurfaceGroup, "state" | "read_at"> {
  if (unreadable) return { state: "unreadable" };
  if (reading) return { state: "reading" };
  if (projected.length && projected.every(row => row.item.state === "stale" && row.item.read_at)) {
    return { state: "stale", read_at: projected.map(row => row.item.read_at!).sort((a, b) => Date.parse(a) - Date.parse(b))[0] };
  }
  return { state: "ok" };
}

export function readAttention(read: ComposeRead) {
  read.current();
  if (!read.deadline.active) return { sources: [], unreadable: true };
  try {
    let unreadable = false;
    const entries = read.ports.attention(() => { unreadable = true; });
    return { sources: entries.map(entry => ({ subject: entry.subject, kind: "attention", entry } satisfies ObjectSource)), unreadable };
  } catch (error) {
    read.current();
    if (actionErrorKind(error) === "forbidden") throw error;
    return { sources: [], unreadable: true };
  }
}

function readViews(candidates: readonly Candidate[]): ActionView[] {
  return candidates.flatMap(({ reader, values }) => [...(reader.found === "one" ? [reader.view] : []), ...(values ? [values] : [])]);
}

export function retainDisplayedOperations(read: ComposeRead, rows: readonly Projected[]) {
  const selected = [...new Set(rows.flatMap(row => row.dependencies))];
  read.retain(selected);
  return selected.sort((a, b) => compareCodeUnits(viewKey(a), viewKey(b))).map(viewRevision);
}

export async function composeObjects(read: ComposeRead, sources: readonly ObjectSource[]) {
  const { ports, request, plugins, deadline, current, retain } = read;
  const { candidates, disabled, unproved } = pickCandidates(read, sources, objectRoutes(read));
  const fallbackJobs = candidates.flatMap(({ subject, plugin, reader, object }) => !object && reader.found === "one" && !plugin.home?.unavailable
    && (plugin.scope === "home" || reader.view.provider.project_id === ports.caller.project_id) && isSurfaceFallbackReader(reader.view)
    ? [{ subject, plugin, reader: reader.view }] : []);
  const fallbackKeys = new Set(fallbackJobs.map(job => subjectKey(job.subject)));
  const readers = candidates.filter(candidate => candidate.object && (request.slot.kind !== "home" || candidate.values)
    || fallbackKeys.has(subjectKey(candidate.subject)));
  retain(readViews(readers));
  const late = new Set<string>();
  const answers = await readRuleValues(candidates.flatMap(candidate => candidate.values && candidate.object
    ? [{ subject: candidate.subject, action: candidate.values, object: candidate.object }] : []), ports, deadline, current, late);
  const fallbackAnswers = await readFallbacks(read, fallbackJobs, late);
  let unreadable = false, unreadableAttention = false, readingAttention = false;
  const unreadableOwners = new Set<string>(), readingOwners = new Set<string>();
  const rendered = candidates.flatMap(candidate => {
    const key = subjectKey(candidate.subject), answer = answers.get(key), fallback = fallbackAnswers.get(key);
    if (!fallback && stateFor(candidate, answer) === "stale" && !answer?.item?.read_at) {
      const reading = deadline.progressive && late.has(key);
      unreadable = true;
      if (candidate.entries.length) { if (reading) readingAttention = true; else unreadableAttention = true; }
      if ((candidate.inOverview || candidate.inOutline) && (candidate.values || !candidate.object)) (reading ? readingOwners : unreadableOwners).add(candidate.plugin.plugin_id);
    }
    const projection = renderCandidate(candidate, answer, fallback, read);
    return projection ? [projection] : [];
  }).sort(compareProjected);
  const readable = rendered.filter(row => row.revision !== undefined);
  current();
  ports.keepCurrentSubjects?.(readable.filter(row => row.item.state === "ok").map(row => row.item.subject));
  // Placement records relations between objects in partitions only; a Home-level row (system content) has none.
  const placed = readable.flatMap(row => row.projectId === null ? [] : [{ ...row.item.subject, project_id: row.projectId }]);
  const relations = placed.length > 1 && deadline.active ? ports.relations(placed) : [];
  const merge = (rows: readonly Projected[]) => {
    const proved = rows.filter(row => row.revision !== undefined);
    const preferred = new Set(proved.filter(row => row.attention).map(row => subjectKey(row.item.subject)));
    const { representatives, used } = mergeRelated(proved.map(row => row.item), relations, preferred);
    return { used, visible: rows.flatMap(row => {
      if (row.revision === undefined) return [row];
      const item = representatives.get(subjectKey(row.item.subject));
      return item ? [{ ...row, item }] : [];
    }) };
  };
  const { visible, used } = merge(rendered);
  const excluded: SurfaceGroup["excluded"] = disabled.size ? ports.caller.audience === "user"
    ? [...disabled].map(([owner_plugin_id, count]) => ({ reason: "disabled", owner_plugin_id, count })) : [{ reason: "disabled" }] : undefined;
  const owners = new Set(rendered.map(row => row.item.owner_plugin_id));
  if (request.slot.plugin_id) owners.add(request.slot.plugin_id);
  const declarations = plugins.filter(plugin => owners.has(plugin.plugin_id)).map(plugin => [plugin.scope, plugin.install_id, plugin.revision])
    .sort((a, b) => compareCodeUnits(JSON.stringify(a), JSON.stringify(b)));
  const renderedKeys = new Set(rendered.map(row => subjectKey(row.item.subject)));
  const exposed = readViews(request.slot.kind === "attention" || request.slot.kind === "home"
    ? readers.filter(candidate => renderedKeys.has(subjectKey(candidate.subject))) : readers);
  const facts = { declarations, authority: exposed.sort((a, b) => compareCodeUnits(viewKey(a), viewKey(b))).map(viewRevision),
    values: readable.map(row => [row.item.subject, row.revision, row.attention?.entry]), relations: used };
  return { visible, readable, excluded, unreadable, unreadableAttention, readingAttention, unreadableOwners, readingOwners, unproved, facts,
    forDiscussion(subjects: readonly ActionSubject[]) {
      const bySubject = new Map(readable.map(row => [subjectKey(row.item.subject), row]));
      return merge(subjects.flatMap(subject => {
        const row = bySubject.get(subjectKey(subject));
        return row ? [row] : [];
      }).sort(compareProjected)).visible;
    } };
}
