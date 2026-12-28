import { createHash } from "node:crypto";
import { CONTEXT_RELATION_TYPES, type ContextAccess, type ContextEdge, type ContextLedgerApi, type ObjectRef } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import {
  ActionError, actionResultSubject, defineErrorCodes, isObjectCopier, isObjectExporter, isObjectMover, isObjectPutter, isObjectRemover, isPlacementRelationPart, isSharedRefusalTextKey, isSubjectReader, receivesText, takesSelectedText,
  type ActionCallContext, type ActionClient, type ActionReference, type ActionSubject, type ActionSubjectContext, type ActionView, type FragmentOffersInput,
  type PlacementExport, type PlacementRelationCandidates, type PlacementRelationRole, type PlacementRelationResult, type PlacementResult, type WorkflowItemRef,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { PluginFixedVersion } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { actionErrorKind, actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { listArg, say } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  PUSH_REFERENCE_KIND, type PlacedObject, type PlacementAssociation, type PlacementAttachKindView, type PlacementConvertRequest, type PlacementConvertTargetView,
  type PlacementConvertResponse, type PlacementDescription, type PlacementLocation, type PlacementMoveResponse,
  type PlacementObjectState, type PlacementOpen, type PlacementSpaceView, type PlacementTargetPage,
} from "@molis-ai/molis-work-contracts/services/placement";

/** The person's own client and context over one partition: a project or the personal space. */
export interface PlacementScope { client: PlacementClient; caller: ActionCallContext }

/** A Host's client can check just the actions asked for; without that, the whole directory is read and narrowed here. */
export interface PlacementClient extends ActionClient {
  discoverMatching?(caller: ActionCallContext, select: ActionSelect): ReturnType<ActionClient["discover"]>;
}
type ActionSelect = (definition: Pick<ActionView, "action">) => boolean;

/**
 * The actions of one partition that `select` keeps, each with whether it can be used now. Asking about every action of every plugin
 * costs the Host's one thread far more than the read it is for, and the bar beside an open object needs three such answers.
 */
async function matching({ client, caller }: PlacementScope, select: ActionSelect): Promise<readonly ActionView[]> {
  return client.discoverMatching ? client.discoverMatching(caller, select) : (await client.discover(caller)).filter(select);
}

/** How the Host has a plugin's entry (`intake`) filled in from text by its own `prepare`, without a model. */
export interface PlacementEntries {
  /** The entry has such a query and it can be asked now. */
  ready(entry: ActionView, views: readonly ActionView[]): boolean;
  /** The entry's whole input; nothing when it makes nothing of this, or would have to ask the person first. */
  input(entry: ActionView, views: readonly ActionView[], scope: PlacementScope, from: FragmentOffersInput): Promise<unknown>;
}

export interface PlacementPorts {
  /** This service's own partition of a Home-level Context Ledger. */
  ledger: ContextLedgerApi;
  /** The personal space and every project, with the names people read. */
  spaces(): Promise<readonly PlacementSpaceView[]>;
  /** Opens the partition when needed. Throws `placement.project_missing` when the project no longer exists. */
  scope(projectId: string): Promise<PlacementScope>;
  /**
   * Opens a partition to undo a move the plugin already committed. The call being refused does not get another vote:
   * its lease already failed, and checking it again would leave the object where that call put it.
   */
  revert?(projectId: string): Promise<PlacementScope>;
  /** Original dispatcher control, bound per invocation; never stored as placement data. */
  beforeEffect?(): void | Promise<void>;
  /** Last title seen for an object, so a deleted one is still named where it was used. A cache, never a fact. */
  titles: { get(kind: string, id: string): string | null; set(kind: string, id: string, title: string): void };
  /** The presentation path follows only its original source partition and never records incidental reads. */
  surfaceSource?: PlacedObject;
  /** Whether a plugin here publishes this kind (`push.kinds`). */
  publishes?(kind: string): boolean;
  /** Absent: only stations and attach kinds take content here. */
  entries?: PlacementEntries;
  /** Reads a Workbench key in the caller's language. */
  text?(key: string, vars?: TextArgs): string;
  /** What a relation's owner calls its other end in the caller's language, by the relation's `list` part. */
  noun?(list: ActionView): string | undefined;
  /**
   * Takes the versions an owner keeps of a carried object along with it (batch 111): their records go to the owner's library at `to`,
   * their bytes count as `to`'s. Called once the object is only at `to`; the same call again finds them there and does nothing.
   */
  carryKeptVersions?(object: PlacedObject, ownerPluginId: string, from: string, to: string): Promise<void>;
}

export const ACCESS: ContextAccess = { actor_id: "module:placement", scope: { kind: "personal", id: "placement" } };
export const TYPES = {
  location: "placement.location",
  used: "placement.used_in",
  derived: CONTEXT_RELATION_TYPES.derived_from,
  copied: CONTEXT_RELATION_TYPES.copied_from,
  attached: "placement.attached_in",
  carrying: "placement.carrying",
} as const;

export const identity = (kind: string, id: string): ObjectRef => ({ module: "plugins", object_type: kind, id, version: null, scope: ACCESS.scope, project_id: null });
export const projectRef = (projectId: string): ObjectRef => ({ module: "projects", id: projectId, version: null, scope: ACCESS.scope, project_id: null });
export const key = (...parts: string[]) => JSON.stringify(parts);
export const sha256Hex = (value: string) => createHash("sha256").update(value).digest("hex");
export const ref = actionReferenceOf;
const sameObject = (ref: ObjectRef, kind: string, id: string) => ref.module === "plugins" && ref.object_type === kind && ref.id === id;
/** Placement's own record that it attached an object in a project, onto one plugin's kind (D2: the target's plugin and kind are on the edge). */
export const attachedInKey = (pluginId: string, targetKind: string, object: PlacedObject, projectId: string) => key("attached_in", pluginId, targetKind, object.kind, object.id, projectId);
/** One relation of an object to a target, as the person removes it: the target's owner releases it. */
export const attachedKey = (projectId: string, target: ActionSubject, object: ActionSubject) => key("attached", projectId, target.kind, target.id, object.kind, object.id);

/** Codes this package owns beyond the platform's `placement.same_location`; the rest are raised as plain `ActionError`s where they happen. */
export const placementErrors = defineErrorCodes("placement", { relation_ambiguous: "conflict", carry_unsettled: "conflict", carry_in_progress: "conflict" });
export const notMovable = () => new ActionError("placement.not_movable", "Object cannot be moved between partitions", { text_key: "workbench.index.items-plugin-can-t-be-moved-yet-copy" });

type ReadRefusal = { text_key: string; text_args?: ActionError["text_args"] };

export type PlacementRead = { plugin: { plugin_id: string; title: string } | null } & (
  | { state: "ok"; reason: null; context: ActionSubjectContext }
  | { state: Exclude<PlacementObjectState, "ok">; reason: ReadRefusal; context: null }
);

// Placement can carry a reader's shared words, but cannot resolve its private dictionary or show its diagnostic.
function readerWords(refusal: Pick<ActionError, "text_key" | "text_args">, fallback: ReadRefusal): ReadRefusal {
  if (!refusal.text_key || !isSharedRefusalTextKey(refusal.text_key)) return fallback;
  return { text_key: refusal.text_key, text_args: refusal.text_args };
}

/** Adapt the subject owner's answer; only the owner may say the object is missing. */
export async function readPlacementIn(ports: PlacementPorts, object: PlacedObject, projectId: string): Promise<PlacementRead> {
  let scope: PlacementScope;
  try { scope = await ports.scope(projectId); }
  catch (error) {
    if (error instanceof ActionError && error.code === "placement.project_missing")
      return { state: "missing", reason: { text_key: "workbench.subject-reader.containing-project-was-deleted" }, context: null, plugin: null };
    return { state: "unavailable", reason: { text_key: "workbench.subject-reader.can-t-open-its-location-right-now" }, context: null, plugin: null };
  }
  let readers: readonly ActionView[];
  try { readers = await matching(scope, ({ action }) => isSubjectReader(action) && action.subject_kinds.includes(object.kind)); }
  catch { return { state: "unavailable", reason: { text_key: "workbench.subject-reader.cannot-be-read-now" }, context: null, plugin: null }; }
  const reader = readers.find(view => view.availability.available);
  const plugin = readers[0] ? { plugin_id: readers[0].provider.plugin_id ?? readers[0].provider.provider_id, title: readers[0].provider.title } : null;
  if (!reader) {
    const state = readers[0]?.availability;
    const unavailable = { text_key: "workbench.subject-reader.this-plugin-isn-t-enabled-or-doesn" };
    return { state: "unavailable", reason: state && !state.available ? readerWords(state, unavailable) : unavailable, context: null, plugin };
  }
  try {
    const context = await scope.client.invoke(scope.caller, actionReferenceOf(reader), { subject_id: object.id }) as ActionSubjectContext;
    if (context.title && !ports.surfaceSource) { await ports.beforeEffect?.(); ports.titles.set(object.kind, object.id, context.title); }
    return { state: "ok", reason: null, context, plugin };
  } catch (error) {
    if (actionErrorKind(error) === "not_found")
      return { state: "missing", reason: { text_key: "workbench.subject-reader.the-original-was-deleted" }, context: null, plugin };
    const unavailable = { text_key: "workbench.subject-reader.cannot-be-read-now" };
    return { state: "unavailable", reason: error instanceof ActionError ? readerWords(error, unavailable) : unavailable, context: null, plugin };
  }
}

export function placementText(ports: PlacementPorts, zh: string, vars: TextArgs = {}): string {
  // Called as `text(…)`, the port's declared translator name, so the translation check reads the keys at every `placementText` call.
  const { text } = ports;
  if (text) return text(zh, vars);
  return Object.entries(vars).reduce((text, [name, value]) => text.split(`{${name}}`).join(String(value)), zh);
}

export function placementLocation(ports: PlacementPorts, projectId: string, spaces: readonly PlacementSpaceView[]): PlacementLocation {
  if (projectId === PERSONAL_SPACE_PROJECT_ID) return { kind: "personal", project_id: projectId, title: placementText(ports, "workbench.index.personal-space"), access: "private", access_label: placementText(ports, "workbench.index.only") };
  const space = spaces.find(entry => entry.project_id === projectId);
  return { kind: "project", project_id: projectId, title: placementText(ports, "workbench.index.project-name", { name: space?.title ?? placementText(ports, "workbench.index.deleted-project") }), access: "project", access_label: placementText(ports, "workbench.index.visible-project") };
}

/** An object kept in its partition's own library is carried by its owner's three parts (`export` there, `put` at the target, `remove` there). */
export interface CarryTools { source: PlacementScope; target: PlacementScope; exporter: ActionReference; targetExporter(): ActionReference | null; putter: ActionReference; remover: ActionReference | null }

export function carryToolOf(views: readonly ActionView[], kind: string, protocol: (action: ActionView["action"]) => boolean): ActionReference | null {
  const matches = views.filter(view => protocol(view.action) && view.action.subject_kinds.includes(kind) && view.availability.available);
  if (matches.length > 1) throw new ActionError("placement.target_unavailable", "Multiple matching object transfer actions",
    { kind: "conflict", details: { subject_kind: kind, actions: matches.map(ref) }, text_key: "workbench.index.items-plugin-can-t-be-moved-yet-copy" });
  return matches[0] ? ref(matches[0]) : null;
}

/**
 * The owner's parts for carrying an object from one partition to another, or null when its kind has no `export` where it is (the owner
 * moves it itself). Found by their types in each partition, never by a capability id; one that has `export` but no `put` at the target or
 * no `remove` where it is cannot move it. `revert` opens the partitions to put an object back (the refused call does not vote again).
 */
export async function carryTools(ports: PlacementPorts, object: PlacedObject, from: string, to: string, revert = false): Promise<CarryTools | null> {
  const open = revert ? ports.revert ?? ports.scope : ports.scope;
  const source = await open(from);
  let here: readonly ActionView[];
  // A directory that cannot be read here offers no carry, as it offers no mover (`placementTools`): the move is refused as not movable.
  try { here = await source.client.discover(source.caller); } catch { return null; }
  const exporter = carryToolOf(here, object.kind, isObjectExporter);
  if (!exporter) return null;
  const target = await open(to);
  const there = await target.client.discover(target.caller);
  const putter = carryToolOf(there, object.kind, isObjectPutter);
  const remover = carryToolOf(here, object.kind, isObjectRemover);
  if (!putter) throw new ActionError("placement.target_unavailable", "Target lacks an object putter", { text_key: "workbench.index.no-plugin-here-can-receive-content" });
  // Read the copy back through the owner that accepted it, in the existing target scope.
  const targetExporter = () => carryToolOf(there.filter(view => view.provider.provider_id === putter.provider_id), object.kind, isObjectExporter);
  return { source, target, exporter, targetExporter, putter, remover };
}

export async function carryExport(tools: Pick<CarryTools, "source" | "exporter">, object: PlacedObject): Promise<PlacementExport> {
  const exported = await tools.source.client.invoke(tools.source.caller, tools.exporter, { subject: { kind: object.kind, id: object.id } }) as PlacementExport;
  if (exported?.subject?.kind !== object.kind || exported.subject.id !== object.id || typeof exported.revision !== "string" || !exported.revision.trim()
    || !exported.record || typeof exported.record !== "object" || Array.isArray(exported.record)) throw new ActionError("placement.result_mismatch", "Export did not identify the requested object and revision", { text_key: "workbench.index.plugin-s-move-result-doesn-t-match-request" });
  return exported;
}

export function placementToolOf(views: readonly ActionView[], kind: string, operation: "move" | "copy"): ActionReference | null {
  const protocol = operation === "move" ? isObjectMover : isObjectCopier;
  const matches = views.filter(view => protocol(view.action) && view.action.subject_kinds.includes(kind) && view.availability.available);
  if (matches.length > 1) {
    throw new ActionError("placement.target_unavailable", "Multiple matching placement actions", {
      kind: "conflict", details: { operation, subject_kind: kind, actions: matches.map(ref) },
      text_key: operation === "move" ? "workbench.index.items-plugin-can-t-be-moved-yet-copy" : "workbench.index.items-plugin-can-t-be-copied-elsewhere-yet",
    });
  }
  return matches[0] ? ref(matches[0]) : null;
}

export async function placementTools(ports: PlacementPorts, object: PlacedObject, operation?: "move" | "copy"): Promise<{ mover: ActionReference | null; copier: ActionReference | null; exporter: ActionReference | null }> {
  let views: readonly ActionView[];
  try {
    const scope = await ports.scope(object.project_id);
    views = await matching(scope, ({ action }) => (isObjectMover(action) || isObjectCopier(action) || isObjectExporter(action)) && action.subject_kinds.includes(object.kind));
  } catch { return { mover: null, copier: null, exporter: null }; }
  // Discovery can be unavailable; a discovered conflict must reach the caller rather than look like an absent tool.
  return {
    mover: operation === "copy" ? null : placementToolOf(views, object.kind, "move"),
    copier: operation === "move" ? null : placementToolOf(views, object.kind, "copy"),
    // An object in a partition is carried across by its owner's parts (`carryTools`): the exporter here is what offers it.
    exporter: operation ? null : carryToolOf(views, object.kind, isObjectExporter),
  };
}

/**
 * One owner's relation in one partition (「挂到…」, PG-032; specs/plugin-equal-standing/contract-design.md §2.2): the parts it declares
 * with `placement_relation`, in the platform's shape for each (`definePlacementRelationAction`), found by that declaration, never by a
 * capability id placement knows. A part the owner does not offer here (not declared, not registered, or unavailable now) is null. A
 * relation whose parts are in another shape (a background task's `serves`, kept by the mainline service) is not placement's to offer.
 */
interface AttachRelation {
  /** The declared relation name. */
  relation: string;
  /** The owner: the plugin whose objects of `target_kind` others attach to. */
  plugin_id: string;
  noun: string;
  target_kind: string;
  /** The owner's view that lists what is attached to a target (`open_view`), when it declares one. */
  open_view?: string;
  /** Whether it relates objects of this kind (its `list` part's subject kinds; none: any object). */
  relates(kind: string): boolean;
  list: ActionReference | null;
  bind: ActionReference | null;
  release: ActionReference | null;
  candidates: ActionReference | null;
  create: ActionReference | null;
}

interface AttachRelations {
  readonly all: readonly AttachRelation[];
  /** The relation whose targets are of this subject kind, if one is declared here. */
  of(kind: string): AttachRelation | null;
  /** The noun its owner gives a kind of target; null when no relation here has that kind. */
  noun(kind: string): string | null;
}

const NO_RELATIONS: AttachRelations = { all: [], of: () => null, noun: () => null };

/**
 * Every relation in a partition. One relation has one owner, and one kind of target is one relation's: two providers declaring the same
 * relation, or two relations ending on the same kind, would make "who keeps this binding" a guess, so that is refused, naming the
 * providers, and none of their actions is called.
 */
export async function attachRelationsOf(ports: Pick<PlacementPorts, "noun">, scope: PlacementScope): Promise<AttachRelations> {
  const views = (await matching(scope, ({ action }) => action.placement_relation !== undefined && isPlacementRelationPart(action, action.placement_relation.role)))
    .filter(view => view.availability.available);
  const byName = new Map<string, ActionView[]>();
  for (const view of views) byName.set(view.action.placement_relation!.relation, [...byName.get(view.action.placement_relation!.relation) ?? [], view]);
  const ambiguous = (relation: string, same: readonly ActionView[]) => {
    const owners = new Map(same.map(view => [view.provider.provider_id, view.provider]));
    const providers = [...owners.keys()];
    if (providers.length === 1) return placementErrors.relation_ambiguous("Conflicting relations from one provider", { key: "common.error.conflict" }, { relation, providers });
    const names = [...owners.values()].map(provider => provider.title_text ? say.text(provider.title_text) : provider.title);
    return placementErrors.relation_ambiguous("Multiple providers claim the same placement relation",
      { key: "workbench.index.more-than-one-plugin-keeps-relation-link-providers", args: { providers: listArg(names) } }, { relation, providers });
  };
  const all: AttachRelation[] = [];
  for (const [name, parts] of byName) {
    if (new Set(parts.map(view => view.provider.provider_id)).size > 1) throw ambiguous(name, parts);
    const play = (role: PlacementRelationRole) => {
      const found = parts.filter(view => view.action.placement_relation!.role === role);
      if (found.length > 1) throw ambiguous(name, found);
      return found[0] ? ref(found[0]) : null;
    };
    const list = parts.find(view => view.action.placement_relation!.role === "list"), target = list?.action.placement_relation!.target;
    // Without its list part a relation says neither what it ends on nor what an object is attached to: there is nothing to offer.
    if (!list || !target) continue;
    const kinds = list.action.subject_kinds;
    all.push({
      relation: name, plugin_id: list.provider.plugin_id ?? list.provider.provider_id, noun: ports.noun?.(list) ?? target.noun, target_kind: target.kind, ...(target.open_view ? { open_view: target.open_view } : {}),
      relates: kind => kinds.length === 0 || kinds.includes(kind),
      list: play("list"), bind: play("bind"), release: play("release"), candidates: play("candidates"), create: play("create"),
    });
  }
  for (const relation of all) {
    const same = all.filter(other => other.target_kind === relation.target_kind);
    if (same.length > 1) throw ambiguous(relation.target_kind, views.filter(view => same.some(one => one.relation === view.action.placement_relation!.relation)));
  }
  const of = (kind: string) => all.find(relation => relation.target_kind === kind) ?? null;
  return { all, of, noun: kind => of(kind)?.noun ?? null };
}

/** Like `attachRelationsOf`, for a partition that may be gone: it has no relations. `unread` is told of one that could not be asked now. */
async function attachRelations(ports: PlacementPorts, projectId: string, unread: () => void): Promise<AttachRelations> {
  try { return await attachRelationsOf(ports, await ports.scope(projectId)); } catch (error) {
    // A partition that is gone has no relation; a relation with two owners is a refusal, not an absence.
    if (error instanceof ActionError && error.code === "placement.relation_ambiguous") throw error;
    if (!(error instanceof ActionError && error.code === "placement.project_missing")) unread();
    return NO_RELATIONS;
  }
}

/** What one object is attached to through one relation, as its owner says; `unread` when the owner cannot answer now. */
async function attachTargetsOf(ports: PlacementPorts, projectId: string, relation: AttachRelation, subject: ActionSubject, unread: () => void): Promise<ActionSubject[]> {
  try {
    if (!relation.list) return [];
    const scope = await ports.scope(projectId);
    const result = await scope.client.invoke(scope.caller, relation.list, { subject }) as PlacementRelationResult;
    return result.targets.filter(target => target.kind === relation.target_kind);
  } catch { unread(); return []; }
}

export interface PlacementInstanceAccess {
  locate(object: PlacedObject): { object: PlacedObject; moved: boolean };
  read(object: PlacedObject): Promise<PlacementRead>;
  remember(object: PlacedObject): void;
  openOf(object: PlacedObject): Promise<PlacementOpen | null>;
  edges(type: string): ContextEdge[];
  targetTitle(projectId: string, kind: string, id: string): Promise<string | null>;
  placed(ref: ObjectRef): PlacedObject | null;
}

/** What an object is, where it lives and what it is linked to, read through one service instance (`PlacementService.describe`). */
export async function describePlacement(ports: PlacementPorts, self: PlacementInstanceAccess, input: PlacedObject): Promise<PlacementDescription> {
  const spaces = await ports.spaces();
  const located = self.locate(input);
  const object = located.object;
  const read = await self.read(object);
  const title = read.context?.title || ports.titles.get(object.kind, object.id) || placementText(ports, "workbench.index.untitled");
  const location = read.state === "missing" && read.plugin === null ? null : placementLocation(ports, object.project_id, spaces);
  const associations: PlacementAssociation[] = [];
  for (const edge of self.edges(TYPES.used).filter(edge => sameObject(edge.source, object.kind, object.id))) {
    const project = spaces.find(space => space.project_id === edge.target.id);
    associations.push({
      key: edge.key, type: "used_in", label: project ? placementText(ports, "workbench.index.used-project-name", { name: project.title }) : placementText(ports, "workbench.index.used-deleted-project"),
      target: { kind: "project", project_id: edge.target.id, title: project?.title ?? placementText(ports, "workbench.index.deleted-project") }, since: edge.recorded_at, removable: true,
    });
  }
  // A target's owner keeps the bindings in its own project: the one the object lives in, and every project it was attached in from
  // elsewhere or before a move.
  const attachedIn = new Set<string>([object.project_id]);
  for (const edge of self.edges(TYPES.attached)) if (sameObject(edge.source, object.kind, object.id)) attachedIn.add(edge.target.id);
  // The owners are whoever declares a 「挂到…」 relation in that project's directory, so the lookups below name no plugin.
  const relations = new Map<string, Promise<AttachRelations>>();
  let partly = false;
  const unread = () => { partly = true; };
  const relationsIn = (projectId: string) => {
    const cached = relations.get(projectId);
    return cached ?? relations.set(projectId, attachRelations(ports, projectId, unread)).get(projectId)!;
  };
  const bound: { project_id: string; target: ActionSubject; noun: string }[] = [];
  const subject = { kind: object.kind, id: object.id };
  for (const projectId of attachedIn) {
    for (const relation of (await relationsIn(projectId)).all) {
      if (!relation.relates(object.kind)) continue;
      for (const target of await attachTargetsOf(ports, projectId, relation, subject, unread)) bound.push({ project_id: projectId, target, noun: relation.noun });
    }
  }
  for (const binding of bound) {
    const target = await self.targetTitle(binding.project_id, binding.target.kind, binding.target.id);
    const name = target ?? placementText(ports, "workbench.index.title-unavailable");
    associations.push({
      key: attachedKey(binding.project_id, binding.target, subject), type: "attached",
      label: binding.project_id === object.project_id ? placementText(ports, "workbench.placement.attached-to", { noun: binding.noun, name })
        : placementText(ports, "workbench.placement.attached-to-with-place", { noun: binding.noun, name, place: placementLocation(ports, binding.project_id, spaces).title }),
      target: { kind: "attached", project_id: binding.project_id, object: { kind: binding.target.kind, id: binding.target.id }, noun: binding.noun, title: target ?? "" },
      since: null, removable: true,
    });
  }
  // Kept by the object's own plugin (a Feed item's Goal, a document's 「挂到…」 there): changed there, not here.
  const kept = read.context?.attached_to ?? [];
  const keptRelations = kept.length ? await relationsIn(object.project_id) : null;
  for (const subject of kept) {
    if (subject.kind === object.kind && subject.id === object.id) continue;
    if (bound.some(binding => binding.target.kind === subject.kind && binding.target.id === subject.id && binding.project_id === object.project_id)) continue;
    const noun = keptRelations!.noun(subject.kind) ?? placementText(ports, "workbench.index.attached-unknown-noun");
    const target = await self.targetTitle(object.project_id, subject.kind, subject.id);
    associations.push({
      key: null, type: "attached", label: placementText(ports, "workbench.index.noun-name-linked-plugin", { noun, name: target ?? placementText(ports, "workbench.index.title-unavailable"), plugin: read.plugin?.title ?? "" }),
      target: { kind: "attached", project_id: object.project_id, object: { kind: subject.kind, id: subject.id }, noun, title: target ?? "" }, since: null, removable: false,
    });
  }
  // A conversion names what the other end is (a Goal, or the plugin that keeps it), so a document and a Goal made from one spark read apart.
  const origin = (label: (title: string, noun: string | null) => string, kind: PlacementAssociation["type"]) => async (edge: ContextEdge, other: ObjectRef) => {
    const found = self.placed(other);
    if (!found) return;
    const otherRead = await self.read(found);
    const otherTitle = otherRead.context?.title || ports.titles.get(found.kind, found.id) || placementText(ports, "workbench.index.untitled");
    const where = otherRead.state === "missing" ? placementText(ports, "workbench.index.original-was-deleted") : placementLocation(ports, found.project_id, spaces).title;
    const noun = (await relationsIn(found.project_id)).noun(found.kind);
    const what = kind.startsWith("derived") && !noun ? otherRead.plugin?.title ?? "" : "";
    associations.push({
      key: null, type: kind, label: [label(otherTitle, noun), what, where].filter(Boolean).join(" · "),
      target: { kind: "object", object: found, title: otherTitle, state: otherRead.state, location: otherRead.state === "ok" ? placementLocation(ports, found.project_id, spaces) : null, plugin: otherRead.plugin },
      since: edge.recorded_at, removable: false,
    });
  };
  const derivedFrom = ports.ledger.query.get(ACCESS, key("derived_from", object.kind, object.id));
  if (derivedFrom) await origin((title, noun) => noun ? placementText(ports, "workbench.index.noun-title", { noun, title }) : placementText(ports, "workbench.index.title", { title }), "derived_from")(derivedFrom, derivedFrom.target);
  for (const edge of self.edges(TYPES.derived).filter(edge => sameObject(edge.target, object.kind, object.id))) {
    await origin((title, noun) => noun ? placementText(ports, "workbench.index.made-into-noun-title", { noun, title }) : placementText(ports, "workbench.index.turned-into-title", { title }), "derived_into")(edge, edge.source);
  }
  const copiedFrom = ports.ledger.query.get(ACCESS, key("copied_from", object.kind, object.id));
  if (copiedFrom) await origin(title => placementText(ports, "workbench.index.copied-title", { title }), "copied_from")(copiedFrom, copiedFrom.target);
  // Saved from a version the person published: the reference it was read through, in the project it was saved in.
  const savedFrom = ports.ledger.query.get(ACCESS, key("saved_from", object.kind, object.id));
  if (savedFrom) {
    const [id] = JSON.parse(savedFrom.target.id) as [string], reference = { kind: PUSH_REFERENCE_KIND, id, project_id: savedFrom.target.project_id ?? object.project_id };
    const found = await self.read(reference), name = found.context?.title || ports.titles.get(reference.kind, id) || placementText(ports, "workbench.index.untitled");
    associations.push({
      key: null, type: "copied_from", label: placementText(ports, "workbench.index.saved-from-title", { title: name }),
      target: { kind: "object", object: reference, title: name, state: found.state, location: null, plugin: found.plugin }, since: savedFrom.recorded_at, removable: false,
    });
  }
  for (const edge of self.edges(TYPES.copied).filter(edge => sameObject(edge.target, object.kind, object.id))) {
    await origin(title => placementText(ports, "workbench.index.copied-title-2", { title }), "copied_into")(edge, edge.source);
  }
  const tools = read.state === "ok" ? await placementTools(ports, object) : { mover: null, copier: null, exporter: null }, movable = !!(tools.mover ?? tools.exporter);
  // A plugin's object in the personal space is published to projects, or moves there: that took the place of a link or a copy from there
  // (publish-and-reference §1). What only stays there, the Shelf's material, is still used by link.
  const publishes = location?.kind === "personal" && (movable || !!ports.publishes?.(object.kind));
  return {
    state: read.state, reason: read.reason && placementText(ports, read.reason.text_key, read.reason.text_args), object, title, plugin: read.plugin, location,
    moved_from: located.moved ? placementLocation(ports, input.project_id, spaces) : null,
    associations, ...(partly ? { associations_partial: true as const } : {}),
    can: { move: movable, copy: !publishes && !!(tools.copier ?? tools.exporter), use_in_project: !publishes && read.state === "ok" && spaces.some(space => space.kind === "project" && space.project_id !== object.project_id) },
    open: read.context?.open ? { project_id: object.project_id, surface: read.context.open.surface, id: read.context.open.id } : null,
  };
}

/**
 * What can be attached to in one location, by kind: each relation that offers its candidates. Its owner names them by reference only;
 * their titles are read from them like any object's.
 */
export async function placementAttachTargets(ports: PlacementPorts, access: PlacementInstanceAccess, projectId: string, object: PlacedObject, page: PlacementTargetPage): Promise<PlacementAttachKindView[]> {
  const scope = await ports.scope(projectId);
  const kinds: PlacementAttachKindView[] = [];
  for (const relation of (await attachRelationsOf(ports, scope)).all) {
    if (!relation.candidates || !relation.bind || !relation.relates(object.kind)) continue;
    const reference = relation.candidates;
    const subject = { kind: object.kind, id: object.id };
    if (page.target_kind !== undefined && page.target_kind !== relation.target_kind) continue;
    scope.caller.signal?.throwIfAborted();
    const candidates = await scope.client.invoke(scope.caller, reference, {
      subject,
      ...(page.cursor != null ? { cursor: page.cursor } : {}),
      ...(page.page_size !== undefined ? { page_size: page.page_size } : {}),
    }) as PlacementRelationCandidates;
    const targets: PlacementAttachKindView["targets"] = [];
    for (const target of candidates.items) {
      if (target.subject.kind !== relation.target_kind) continue;
      scope.caller.signal?.throwIfAborted();
      const title = await access.targetTitle(projectId, target.subject.kind, target.subject.id);
      targets.push({ id: target.subject.id, title: title ?? "", current: target.current });
    }
    scope.caller.signal?.throwIfAborted();
    kinds.push({
      kind: relation.target_kind, noun: relation.noun, ...(relation.open_view ? { open_view: relation.open_view } : {}),
      ...(candidates.next_cursor != null ? { next_cursor: candidates.next_cursor } : {}), targets,
    });
  }
  return kinds;
}

export async function copyPlacement(ports: PlacementPorts, access: PlacementInstanceAccess, input: PlacedObject, to: string, requestId: string): Promise<PlacementMoveResponse> {
  const spaces = await ports.spaces();
  const object = access.locate(input).object;
  if (!spaces.some(space => space.project_id === to)) throw new ActionError("placement.project_missing", "Copy target not found", { text_key: "workbench.index.couldn-t-find-where-copy" });
  const carried = await carryTools(ports, object, object.project_id, to);
  let result: PlacementResult;
  if (carried) {
    // A copy is a new object at the target: the owner's `put` makes it, and the same request makes the same one again.
    const exported = await carryExport(carried, object);
    result = await carried.target.client.invoke(carried.target.caller, carried.putter, { kind: object.kind, record: exported.record, request_id: requestId }) as PlacementResult;
  } else {
    const { copier } = await placementTools(ports, object, "copy");
    if (!copier) throw new ActionError("placement.not_copyable", "Object has no copier", { text_key: "workbench.index.items-plugin-can-t-be-copied-elsewhere-yet" });
    const scope = await ports.scope(object.project_id);
    result = await scope.client.invoke(scope.caller, copier, { subject: { kind: object.kind, id: object.id }, to_project_id: to, request_id: requestId }) as PlacementResult;
  }
  if (result.project_id !== to || result.subject.kind !== object.kind) throw new ActionError("placement.result_mismatch", "Copy returned a different kind or location", { text_key: "workbench.index.plugin-returned-copy-that-doesn-t-match-request" });
  const copy = { kind: result.subject.kind, id: result.subject.id, project_id: to };
  await ports.beforeEffect?.();
  access.remember(object);
  access.remember(copy);
  ports.ledger.commands.put(ACCESS, { key: key("copied_from", copy.kind, copy.id), type: TYPES.copied,
    source: identity(copy.kind, copy.id), target: identity(object.kind, object.id), cause: "placement.copy" });
  return { object: copy, location: placementLocation(ports, to, spaces), open: await access.openOf(copy) };
}

/** The source hands its content (or what it chooses to hand over) to another plugin; the new object records where it came from. */
export async function convertPlacement(ports: PlacementPorts, access: PlacementInstanceAccess, request: PlacementConvertRequest): Promise<PlacementConvertResponse> {
  const spaces = await ports.spaces();
  if (!spaces.some(space => space.project_id === request.to_project_id)) throw new ActionError("placement.project_missing", "Save target not found", { text_key: "workbench.index.couldn-t-find-where-save" });
  const source = access.locate(request.source).object;
  const read = await access.read(source);
  // A plugin that hands its content over itself (payload) may have no object reader yet; a deleted source never converts.
  if (read.state === "missing" || (read.state !== "ok" && !request.payload)) throw new ActionError(`placement.${read.state}`, "Original object could not be read", read.reason);
  const title = (request.payload?.title ?? read.context!.title).trim() || placementText(ports, "workbench.index.untitled");
  const body = request.payload?.body ?? read.context!.content;
  const sourceTitle = read.context?.title ?? request.payload!.title;
  if (!read.context) await ports.beforeEffect?.();
  const from = read.plugin ? `${read.plugin.title} · ${sourceTitle}` : sourceTitle;
  const scope = await ports.scope(request.to_project_id);
  const views = await scope.client.discover(scope.caller);
  let created: PlacedObject, noun: string | undefined;
  if ("attach_kind" in request.to) {
    const relation = (await attachRelationsOf(ports, scope)).of(request.to.attach_kind);
    if (!relation?.create) throw new ActionError("placement.target_unavailable", "Attachment target cannot be created", { text_key: "workbench.index.attach-create-unavailable" });
    // The owner makes a target named so and attaches the source to it; it returns what the source is attached to, the new one first.
    const result = await scope.client.invoke(scope.caller, relation.create, {
      subject: { kind: source.kind, id: source.id }, name: title,
      request_id: `placement:${request.request_id}`,
      read: { title: sourceTitle, ...(read.context?.revision ? { revision: read.context.revision } : {}), excerpt: body },
    }) as PlacementRelationResult;
    const made = result.targets[0];
    if (!made || made.kind !== relation.target_kind) throw new ActionError("placement.result_mismatch", "Attachment creation returned an unexpected target", { text_key: "workbench.placement.error.result-mismatch" });
    created = { kind: made.kind, id: made.id, project_id: request.to_project_id };
    noun = relation.noun;
  } else if ("intake" in request.to) {
    const { provider_id, intake_id } = request.to.intake;
    const entry = views.find(view => view.provider.provider_id === provider_id && view.action.intake?.intake_id === intake_id && takesText(ports.entries, view, views));
    if (!entry) throw new ActionError("placement.target_unavailable", "No receiver for this content at the target", { text_key: "workbench.index.no-plugin-here-can-receive-content" });
    // Where it came from is told only of a source its owner has verified (S-placement-conversion-source); else the words are the space's own.
    const verified = read.state === "ok" && read.context?.subject.kind === source.kind && read.context.subject.id === source.id;
    const address = verified ? undefined : callersAddress(request);
    const whole = body.trim(), named = whole.split("\n", 1)[0]!.trim() === title;
    const input = await ports.entries!.input(entry, views, scope, { request_id: `placement:${request.request_id}`, fragment: {
      object: verified ? { kind: source.kind, id: source.id, title: sourceTitle, ...(read.context?.revision ? { version: read.context.revision } : {}) } : { kind: "project", id: request.to_project_id },
      granularity: "range", targets: [...(named ? [] : [{ kind: "text_range" as const, role: "heading" as const, text: title }]), ...(whole ? [{ kind: "text_range" as const, text: body }] : []),
        // An address its owner did not verify is told as words, where the person can read it.
        ...(address ? [{ kind: "text_range" as const, text: address }] : [])] } });
    if (input === undefined) throw new ActionError("placement.target_unavailable", "The entry makes nothing from this content", { text_key: "workbench.index.no-plugin-here-can-receive-content" });
    const made = actionResultSubject(entry.action, input, await scope.client.invoke(scope.caller, ref(entry), input))?.subject;
    if (!made) throw new ActionError("placement.result_mismatch", "The entry did not say what it made", { text_key: "workbench.placement.error.result-mismatch" });
    created = { kind: made.kind, id: made.id, project_id: request.to_project_id };
  } else {
    const station = request.to.station;
    // What a reader gives is text. Only a caller that hands over the content itself can have a table for a station that takes nothing else.
    const receive = views.find(view => view.action.workflow_content?.id === station && view.action.workflow_content.role === "receive" && (request.payload || receivesText(view.action.workflow_content)) && view.availability.available);
    if (!receive) throw new ActionError("placement.target_unavailable", "No receiver for this content at the target", { text_key: "workbench.index.no-plugin-here-can-receive-content" });
    // Only a source verified by its owner can supply a binding in the reserved namespace (S-placement-conversion-source).
    const url = read.state === "ok" && read.context?.subject.kind === source.kind && read.context.subject.id === source.id
      ? "molis-source://" + encodeURIComponent(source.kind) + "/" + encodeURIComponent(source.id) : callersAddress(request);
    const item = await scope.client.invoke(scope.caller, ref(receive), { title, body, source: from, ...(url === undefined ? {} : { url }), request_id: `placement:${request.request_id}` }) as WorkflowItemRef;
    // The station's object is of the kind it declares (Jelly's is a note, not a calendar entry).
    if (!receive.action.subject_kinds.includes(item.subject.kind)) throw new ActionError("placement.result_mismatch", "Receiver returned an undeclared subject kind", { text_key: "workbench.placement.error.result-mismatch" });
    created = { kind: item.subject.kind, id: item.subject.id, project_id: request.to_project_id };
  }
  const unconfirmed = (cause?: unknown) => new ActionError("actions.outcome_unknown", "Cannot confirm the created object at the destination", { cause, text_key: "workbench.placement.error.check-created" });
  const actual = ports.surfaceSource ? await access.read(created) : undefined;
  if (actual && actual.state !== "ok") throw unconfirmed();
  // Stopped after the receiver answered: its origin is not recorded any more (C-09), and the person is told to look for it there.
  try { await ports.beforeEffect?.(); } catch (error) { throw scope.caller.signal?.aborted ? unconfirmed(error) : error; }
  if (!read.context) ports.titles.set(source.kind, source.id, sourceTitle);
  access.remember(source);
  access.remember(created);
  ports.ledger.commands.put(ACCESS, { key: key("derived_from", created.kind, created.id), type: TYPES.derived,
    source: identity(created.kind, created.id), target: identity(source.kind, source.id), cause: `placement.convert:${"attach_kind" in request.to ? request.to.attach_kind : "intake" in request.to ? request.to.intake.intake_id : request.to.station}` });
  const createdRead = actual ?? await access.read(created);
  const open = actual ? actual.context?.open && { ...actual.context.open, project_id: created.project_id } || null : await access.openOf(created);
  return { object: created, title: createdRead.context?.title ?? title, location: placementLocation(ports, created.project_id, spaces), open, ...(noun ? { noun } : {}),
    ...(request.payload?.body === undefined && read.context?.truncated ? { partial: true as const } : {}) };
}

/** The address a caller says its content is from, unless it claims the namespace that only a verified source is bound in. */
const callersAddress = ({ payload }: Pick<PlacementConvertRequest, "payload">) =>
  payload?.url && !payload.url.trimStart().toLowerCase().startsWith("molis-source://") ? payload.url : undefined;

/** An entry that makes something new from text by itself: it fills in what it needs (`prepare`), and what it makes is there at once, not proposed. */
const takesText = (entries: PlacementEntries | undefined, view: ActionView, views: readonly ActionView[]): boolean => {
  const { intake } = view.action;
  return !!entries && !!intake && takesSelectedText(intake) && intake.effect !== "proposes" && view.availability.available && entries.ready(view, views);
};

/**
 * Discovers convert destinations from an already-authorized catalog view list: available `workflow_content` receivers of text
 * (deduplicated by station id), then the entries that take text of plugins whose stations do not already make that kind of object, then unambiguous `placement_relation` target kinds that offer both `list` and `create` in the shape
 * placement calls (a background task's own relation is not one). `words` names each as its owner does in the reader's language.
 */
export function discoverConvertTargets(views: readonly ActionView[], words: { station?(receive: ActionView): string; intake?(entry: ActionView): string | undefined; noun?(list: ActionView): string | undefined } = {},
  entries?: PlacementEntries): PlacementConvertTargetView[] {
  const targets: PlacementConvertTargetView[] = [];
  const seenStations = new Set<string>(), made = new Set<string>(), makes = (view: ActionView, kind: string) => key(view.provider.provider_id, kind);
  for (const view of views) {
    const station = view.action.workflow_content;
    if (station && receivesText(station) && view.availability.available && !seenStations.has(station.id)) {
      seenStations.add(station.id);
      for (const kind of view.action.subject_kinds) made.add(makes(view, kind));
      targets.push({ kind: "station", id: station.id, to: { station: station.id }, title: words.station?.(view) ?? station.title, icon: station.icon });
    }
  }
  for (const view of views) {
    const { intake } = view.action;
    if (!intake || !takesSelectedText(intake) || !takesText(entries, view, views) || made.has(makes(view, intake.item_kind))) continue;
    made.add(makes(view, intake.item_kind));
    const { provider_id } = view.provider, { intake_id } = intake;
    targets.push({ kind: "intake", id: `${provider_id}/${intake_id}`, to: { intake: { provider_id, intake_id } }, title: words.intake?.(view) ?? intake.title });
  }
  const byRelation = new Map<string, { providerId: string; listTarget?: { kind: string; noun: string }; hasCreate: boolean; ambiguous: boolean }>();
  for (const view of views) {
    const rel = view.action.placement_relation;
    if (!rel || !view.availability.available || !isPlacementRelationPart(view.action, rel.role)) continue;
    let entry = byRelation.get(rel.relation);
    if (!entry) { entry = { providerId: view.provider.provider_id, hasCreate: false, ambiguous: false }; byRelation.set(rel.relation, entry); }
    else if (entry.providerId !== view.provider.provider_id) { entry.ambiguous = true; continue; }
    if (rel.role === "list" && rel.target) entry.listTarget = { kind: rel.target.kind, noun: words.noun?.(view) ?? rel.target.noun };
    if (rel.role === "create") entry.hasCreate = true;
  }
  const attachCounts = new Map<string, number>();
  for (const entry of byRelation.values()) {
    if (!entry.ambiguous && entry.hasCreate && entry.listTarget) {
      attachCounts.set(entry.listTarget.kind, (attachCounts.get(entry.listTarget.kind) ?? 0) + 1);
    }
  }
  for (const entry of byRelation.values()) {
    if (!entry.ambiguous && entry.hasCreate && entry.listTarget && attachCounts.get(entry.listTarget.kind) === 1) {
      targets.push({ kind: "attach", id: entry.listTarget.kind, to: { attach_kind: entry.listTarget.kind }, title: entry.listTarget.noun });
    }
  }
  return targets;
}

/** One partition library's kept-version rows, opened by the Host for a single carry pass. */
export interface KeptVersionLibraryPort {
  list(objectKind: string, objectId: string): readonly PluginFixedVersion[];
  /** Atomically inserts any missing versions (already stripped of partition-local refs) and renumbers `(objectKind, objectId)`. */
  putAndRenumber(objectKind: string, objectId: string, versions: readonly PluginFixedVersion[]): void;
  /** Atomically deletes carried version rows from the source partition after target write and blob relocation succeed. */
  remove(versionUuids: readonly string[]): void;
}

/** Narrow Host storage port for carrying an object's kept versions across partitions without exposing SQLite to placement. */
export interface KeptVersionCarryPorts {
  /** Opens a partition library supporting kept versions and closes it when `use` finishes; returns `undefined` when absent or unsupported. */
  withLibrary<T>(partitionId: string, ownerPluginId: string, use: (library: KeptVersionLibraryPort) => T): T | undefined;
  /** Which of `versionUuids` were published from the personal space and therefore remain there instead of moving. */
  publishedVersionUuids(versionUuids: readonly string[]): ReadonlySet<string>;
  /** Moves local asset-blob accounting for `versionUuids` to `toPartitionId`. */
  relocateBlobs(ownerPluginId: string, versionUuids: readonly string[], toPartitionId: string): void;
}

/**
 * Selects kept versions that follow an object out of `from`: personal-space versions already published stay in the
 * personal space, and carried copies clear partition-local subject remapping (`local_refs_json`).
 */
export function prepareCarriedKeptVersions(
  versions: readonly PluginFixedVersion[],
  from: string,
  publishedVersionUuids: (versionUuids: readonly string[]) => ReadonlySet<string>,
): PluginFixedVersion[] {
  if (!versions.length) return [];
  const published = from === PERSONAL_SPACE_PROJECT_ID
    ? publishedVersionUuids(versions.map(version => version.version_uuid))
    : new Set<string>();
  return versions
    .filter(version => !published.has(version.version_uuid))
    .map(version => ({ ...version, local_refs_json: null }));
}

/**
 * Carries an object's movable kept versions from `from` to `to` through narrow Host storage ports:
 * target insert+renumber -> blob relocation -> source removal. Idempotent across retries and cuts.
 */
export function carryObjectKeptVersions(
  ports: KeptVersionCarryPorts,
  object: { readonly kind: string; readonly id: string },
  ownerPluginId: string,
  from: string,
  to: string,
): boolean {
  if (from === to) return false;
  return ports.withLibrary(from, ownerPluginId, source => {
    const carry = prepareCarriedKeptVersions(source.list(object.kind, object.id), from, ports.publishedVersionUuids);
    if (!carry.length) return false;
    const written = ports.withLibrary(to, ownerPluginId, target => {
      target.putAndRenumber(object.kind, object.id, carry);
      return true;
    });
    if (!written) {
      throw new ActionError("placement.target_unavailable", "Target project has no kept-version library for this plugin",
        { text_key: "workbench.kept-version.error.target-unavailable" });
    }
    const uuids = carry.map(version => version.version_uuid);
    ports.relocateBlobs(ownerPluginId, uuids, to);
    source.remove(uuids);
    return true;
  }) ?? false;
}
