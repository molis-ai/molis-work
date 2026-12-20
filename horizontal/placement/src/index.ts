import { say, listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import {
  ActionError, defineErrorCodes, isObjectCopier, isObjectExporter, isObjectMover, isObjectPutter, isObjectRemover, isPlacementRelationPart, platformErrorKind,
  type ActionCallContext, type ActionClient, type ActionReference, type ActionSubject, type ActionView, type PlacementRelationCandidates, type PlacementRelationResult,
  type PlacementExport, type PlacementRelationRole, type PlacementRemoved, type PlacementResult,
  type WorkflowItemRef,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { CONTEXT_RELATION_TYPES, type ContextAccess, type ContextEdge, type ContextLedgerApi, type ContextLedgerRelationReader, type ObjectRef } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type {
  PlacedObject, PlacementAssociation, PlacedObject as AttachedObject, PlacementAttachKindView, PlacementTargetPage, PlacementConvertRequest, PlacementConvertResponse, PlacementCreateRequest, PlacementDescription,
  PlacementLocation, PlacementMoveResponse, PlacementOpen, PlacementRelatedItem, PlacementSpaceView,
} from "@molis-ai/molis-work-contracts/services/placement";
import { PUSH_REFERENCE_KIND } from "@molis-ai/molis-work-contracts/services/placement";

import { createHash } from "node:crypto";
import { readPlacementIn, type PlacementRead } from "./subject-reader.js";
export {previewProjectCopy,type ProjectCopyPreviewInput,type ProjectCopySource,type ProjectCopyPreview,type ProjectCopyPreviewView,type ProjectCopyPreviewEntry,type ProjectCopyBlocker} from './project-copy-preview.js';
export {projectCopyIdentities,type ProjectCopyIdentityInput} from './project-copy-identity.js';
export {createProjectCopyJournal,type ProjectCopyJournal,type ProjectCopyPlan,type ProjectCopyReceipt} from './project-copy-journal.js';
export { PublishingService, publishingErrors, type OpenedPublication, type PublishedVersionFacts, type PublishingPlugin, type PublishingPorts } from "./publishing.js";
export { PUBLISHING_SCHEMA_SQL, publishedVersionUuids, publishingReferences, publishingRows, publishingTargets, PUSH_REFERENCE_COLUMNS, PUSH_TARGET_COLUMNS, PUSH_VERSION_COLUMNS, lineageIdOf, referenceIdOf, type PublishingDatabase, type PublishingRow } from "./publishing-store.js";
export {executeProjectCopy,type ProjectCopyExecution} from './project-copy-execution.js';

/** The person's own client and context over one partition: a project or the personal space. */
export interface PlacementScope { client: ActionClient; caller: ActionCallContext }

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
  /** Reads a Workbench key in the caller's language. */
  text?(key: string, vars?: TextArgs): string;
  /**
   * Takes the versions an owner keeps of a carried object along with it (batch 111): their records go to the owner's library at `to`,
   * their bytes count as `to`'s. Called once the object is only at `to`; the same call again finds them there and does nothing.
   */
  carryKeptVersions?(object: PlacedObject, ownerPluginId: string, from: string, to: string): Promise<void>;
}

const ACCESS: ContextAccess = { actor_id: "module:placement", scope: { kind: "personal", id: "placement" } };
const TYPES = { location: "placement.location", used: "placement.used_in", derived: CONTEXT_RELATION_TYPES.derived_from, copied: CONTEXT_RELATION_TYPES.copied_from, attached: "placement.attached_in",
  carrying: "placement.carrying" } as const;

const identity = (kind: string, id: string): ObjectRef => ({ module: "plugins", object_type: kind, id, version: null, scope: ACCESS.scope, project_id: null });
const projectRef = (projectId: string): ObjectRef => ({ module: "projects", id: projectId, version: null, scope: ACCESS.scope, project_id: null });
const key = (...parts: string[]) => JSON.stringify(parts);
const sameObject = (ref: ObjectRef, kind: string, id: string) => ref.module === "plugins" && ref.object_type === kind && ref.id === id;
/** Placement's own record that it attached an object in a project, onto one plugin's kind (D2: the target's plugin and kind are on the edge). */
const attachedInKey = (pluginId: string, targetKind: string, object: AttachedObject, projectId: string) => key("attached_in", pluginId, targetKind, object.kind, object.id, projectId);
/** One relation of an object to a target, as the person removes it: the target's owner releases it. */
const attachedKey = (projectId: string, target: ActionSubject, object: ActionSubject) => key("attached", projectId, target.kind, target.id, object.kind, object.id);

type Read = PlacementRead;

/** How many related objects are read back from their owners at once (M12-07). */
const RELATED_READS = 4;

/** `map` over `items` with at most `limit` calls in flight; results keep the input order. */
async function mapBounded<T, R>(items: readonly T[], limit: number, map: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const index = next++; results[index] = await map(items[index]!); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * Where an object lives and what it is linked to (specs/archive/work-placement §7.2). Object facts are always read back from
 * their owner through the shared directory; this service only owns the relations it records: where a moved object went,
 * which projects use a personal object, and what a copy or conversion came from.
 */
export class PlacementService {
  constructor(private readonly ports: PlacementPorts) {}

  async spaces(): Promise<PlacementSpaceView[]> { return [...await this.ports.spaces()]; }

  /** Moves are followed: an old reference still finds the object. */
  locate(object: PlacedObject): { object: PlacedObject; moved: boolean } {
    const edge = this.ports.ledger.query.get(ACCESS, key("location", object.kind, object.id));
    if (!edge) return { object, moved: false };
    const partition = edge.target.id;
    const source = this.ports.surfaceSource;
    if (source && object.kind === source.kind && object.id === source.id && partition !== source.project_id)
      throw new ActionError("actions.provider_changed", "Source object changed location", { text_key: "workbench.placement.error.location-changed" });
    return { object: { ...object, project_id: partition }, moved: partition !== object.project_id };
  }

  describe(input: PlacedObject): Promise<PlacementDescription> { return describePlacement(this.ports, this.access(), input); }

  /**
   * Objects from the personal space or other projects used in this project, each with whether it still opens (M12-07): only
   * this project's links are read, their objects are read back a few at a time, and the newest comes first.
   */
  async related(projectId: string): Promise<PlacementRelatedItem[]> {
    const spaces = await this.ports.spaces();
    const links = this.ports.ledger.query.list(ACCESS, { type: TYPES.used, target: projectRef(projectId) });
    const items = await mapBounded(links, RELATED_READS, async edge => {
      const object = this.placed(edge.source);
      if (!object) return null;
      const read = await this.read(object);
      return { key: edge.key, object, title: read.context?.title || this.ports.titles.get(object.kind, object.id) || placementText(this.ports, "workbench.index.untitled"),
        state: read.state, reason: read.reason && placementText(this.ports, read.reason.text_key, read.reason.text_args), location: read.state === "ok" ? placementLocation(this.ports, object.project_id, spaces) : null, plugin: read.plugin,
        since: edge.recorded_at, open: read.context?.open ? { project_id: object.project_id, surface: read.context.open.surface, id: read.context.open.id } : null };
    });
    return items.filter(item => item !== null).sort((a, b) => compareCodeUnits(b.since, a.since));
  }

  /** The object a ledger edge names, where the system last recorded it; null when it was never placed. */
  private placed(ref: ObjectRef): PlacedObject | null {
    const kind = ref.object_type ?? "";
    const edge = this.ports.ledger.query.get(ACCESS, key("location", kind, ref.id));
    return edge ? { kind, id: ref.id, project_id: edge.target.id } : null;
  }

  /** “用于项目”: a relation, not a copy; the object stays where it is and keeps its access. */
  async link(input: PlacedObject, projectId: string): Promise<{ key: string }> {
    const spaces = await this.ports.spaces();
    const target = spaces.find(space => space.project_id === projectId);
    if (!target || target.kind !== "project") throw new ActionError("placement.project_missing", "Link target project not found", { text_key: "workbench.index.project-not-found" });
    const object = this.locate(input).object;
    if (object.project_id === projectId) throw new ActionError("placement.already_here", "Object already belongs to the target project", { text_key: "workbench.index.s-already-stored-project-no-link-needed" });
    const read = await this.read(object);
    if (read.state !== "ok") throw new ActionError(`placement.${read.state}`, "Source object could not be read", read.reason);
    await this.ports.beforeEffect?.();
    const linkKey = key("used_in", object.kind, object.id, projectId);
    if (this.ports.surfaceSource && this.ports.ledger.query.get(ACCESS, linkKey)?.state === "active")
      throw new ActionError("actions.provider_changed", "Object is already linked to this project", { text_key: "workbench.placement.already-used-project" });
    this.remember(object);
    this.ports.ledger.commands.put(ACCESS, { key: linkKey, type: TYPES.used, source: identity(object.kind, object.id), target: projectRef(projectId),
      cause: "placement.link" });
    return { key: linkKey };
  }

  async unlink(linkKey: string): Promise<{ removed: boolean }> {
    let parts: unknown;
    try { parts = JSON.parse(linkKey); } catch { parts = null; }
    if (Array.isArray(parts) && parts[0] === "attached" && parts.length === 6 && parts.every(part => typeof part === "string")) {
      const [, projectId, targetKind, targetId, kind, id] = parts as string[];
      const scope = await this.ports.scope(projectId!);
      const release = (await attachRelationsOf(scope)).of(targetKind!)?.release;
      if (!release) throw new ActionError("placement.target_unavailable", "No provider can release this attachment", { text_key: "workbench.index.attach-owner-unavailable" });
      const subject = { kind: kind!, id: id! }, target = { kind: targetKind!, id: targetId! };
      const after = await scope.client.invoke(scope.caller, release, { subject, target }) as PlacementRelationResult;
      return { removed: !after.targets.some(one => one.kind === target.kind && one.id === target.id) };
    }
    if (!Array.isArray(parts) || parts[0] !== "used_in") throw new ActionError("placement.not_removable", "Link is managed by its owner", { text_key: "workbench.index.link-managed-plugin-change-there" });
    await this.ports.beforeEffect?.();
    const edge = this.ports.ledger.commands.remove(ACCESS, linkKey, "placement.unlink");
    return { removed: !!edge && edge.state === "removed" };
  }

  /** What can be attached to in one location (Goals still open, any plugin's targets), by kind, for choosing one. */
  attachTargets(projectId: string, input: PlacedObject, page: PlacementTargetPage = {}): Promise<PlacementAttachKindView[]> {
    return placementAttachTargets(this.ports, this.access(), projectId, this.locate(input).object, page);
  }

  /**
   * 「挂到…」: the target's owner records the binding; an object living elsewhere is also used in the target's project so the project
   * lists it. Placement remembers in which project, and onto which plugin's kind, it attached the object (`placement.attached_in`).
   */
  async attach(input: PlacedObject, projectId: string, target: { kind: string; id: string }, readRevision?: string,
    options?: { mode?: "live" | "fixed"; material_ref?: MaterialRef }): Promise<{ key: string }> {
    const object = this.locate(input).object;
    const read = await this.read(object);
    if (read.state !== "ok") throw new ActionError(`placement.${read.state}`, "Source object could not be read", read.reason);
    const scope = await this.ports.scope(projectId);
    const relation = (await attachRelationsOf(scope)).of(target.kind);
    if (!relation?.bind) throw new ActionError("placement.target_unavailable", "Target has no attachment handler", { text_key: "workbench.index.attach-target-unavailable" });
    // What the person saw when they took it goes with it: the owner may keep its revision so it can say later whether the original changed.
    const title = (read.context.title || placementText(this.ports, "workbench.index.untitled"));
    const subject = { kind: object.kind, id: object.id };
    const after = await scope.client.invoke(scope.caller, relation.bind, { subject, target: { kind: target.kind, id: target.id },
      read: { title, ...(readRevision ? { revision: readRevision } : {}) },
      ...(options?.mode ? { mode: options.mode } : {}), ...(options?.material_ref ? { material_ref: options.material_ref } : {}) }) as PlacementRelationResult;
    if (!after.targets.some(one => one.kind === target.kind && one.id === target.id)) throw new ActionError("placement.result_mismatch", "Binding omitted the requested target", { text_key: "workbench.placement.error.result-mismatch" });
    // A fixed version (an artifact version or captured snapshot) stands on its own; only a live-followed attachment records `placement.attached_in`.
    if (options?.mode !== "fixed" && object.kind !== "artifact") {
      await this.ports.beforeEffect?.();
      this.remember(object);
      this.ports.ledger.commands.put(ACCESS, { key: attachedInKey(relation.plugin_id, target.kind, object, projectId), type: TYPES.attached,
        source: identity(object.kind, object.id), target: projectRef(projectId), cause: "placement.attach" });
      if (object.project_id !== projectId) {
        const spaces = await this.ports.spaces();
        if (spaces.some(space => space.project_id === projectId && space.kind === "project")) {
          await this.ports.beforeEffect?.();
          this.ports.ledger.commands.put(ACCESS, { key: key("used_in", object.kind, object.id, projectId), type: TYPES.used, source: identity(object.kind, object.id),
            target: projectRef(projectId), cause: "placement.attach" });
        }
      }
    }
    return { key: attachedKey(projectId, target, subject) };
  }

  /** Something new made in one place (from a target's page or the placement panel); attached to that target when asked. */
  async create(request: PlacementCreateRequest): Promise<PlacementConvertResponse & { attached_key: string | null }> {
    const spaces = await this.ports.spaces();
    if (!spaces.some(space => space.project_id === request.project_id)) throw new ActionError("placement.project_missing", "Creation target not found", { text_key: "workbench.index.location-not-found" });
    const scope = await this.ports.scope(request.project_id);
    const views = await scope.client.discover(scope.caller);
    const create = views.find(view => view.action.workflow_content?.id === request.station && view.action.workflow_content.role === "create" && view.availability.available);
    if (!create) throw new ActionError("placement.target_unavailable", "No creator for this content at the target", { text_key: "workbench.index.kind-item-can-t-be-created-here" });
    const title = (request.title ?? "").trim() || placementText(this.ports, "workbench.index.untitled");
    const request_id = "placement:create:" + createHash("sha256").update(JSON.stringify([request.project_id, request.station, request.request_id])).digest("hex");
    const item = await scope.client.invoke(scope.caller, ref(create), { title, request_id }) as WorkflowItemRef;
    if (!create.action.subject_kinds.includes(item.subject.kind)) throw new ActionError("placement.result_mismatch", "Creator returned an undeclared subject kind", { text_key: "workbench.placement.error.result-mismatch" });
    const created: PlacedObject = { kind: item.subject.kind, id: item.subject.id, project_id: request.project_id };
    await this.ports.beforeEffect?.();
    this.remember(created);
    const attachedKey = request.attach_to ? (await this.attach(created, request.project_id, request.attach_to)).key : null;
    const createdRead = await this.read(created);
    return { object: created, title: createdRead.context?.title ?? item.title, location: placementLocation(this.ports, created.project_id, spaces), open: await this.openOf(created), attached_key: attachedKey };
  }

  async move(input: PlacedObject, to: string): Promise<PlacementMoveResponse> {
    const spaces = await this.ports.spaces();
    const carrying = carryingKey(input.kind, input.id), moving = underWay(this.ports);
    if (moving.has(carrying)) throw placementErrors.carry_in_progress("Object move is still in progress", { key: "workbench.index.item-is-being-moved" });
    moving.add(carrying);
    try { return await this.moveHeld(input, to, spaces); } finally { moving.delete(carrying); }
  }

  /** `move` with this object's carry held by this process, so the background pass leaves its record alone until it ends. */
  private async moveHeld(input: PlacedObject, to: string, spaces: readonly PlacementSpaceView[]): Promise<PlacementMoveResponse> {
    // A carry an earlier move of this object left half done (cut between its put and its remove) is finished or taken back first.
    const pending = this.ports.ledger.query.get(ACCESS, carryingKey(input.kind, input.id));
    if (pending) {
      // Versions still to follow cannot now: moving on would leave them behind, so the person is asked to try again, not to compare copies.
      const settled = await settleCarry(this.ports, pending).catch(error => {
        if (!pending.cause.startsWith(VERSIONS_LEFT)) throw error;
        throw placementErrors.carry_in_progress("Object move is still in progress", { key: "workbench.index.item-is-being-moved" }, { cause: error });
      });
      if (settled !== "settled") throw carryUnsettled();
    }
    const object = this.locate(input).object;
    if (!spaces.some(space => space.project_id === to)) throw new ActionError("placement.project_missing", "Move target not found", { text_key: "workbench.index.couldn-t-find-where-move" });
    if (object.project_id === to) throw new ActionError("placement.same_location", "Move target equals the current location", { text_key: "workbench.index.s-already-here" });
    const from = object.project_id;
    const carried = await carryTools(this.ports, object, from, to);
    if (carried) {
      const complete = await carryMove(this.ports, object, from, to, carried);
      await settleMove(this.ports, () => writeProjectLocation(this.ports, object, from, to),
        async () => {
          const back = await carryTools(this.ports, object, to, from, true);
          if (!back) throw notMovable();
          await carryMove(this.ports, object, to, from, back, true);
        });
      // Its versions still to follow: the record stays, and the next pass (or the next move of it) brings them.
      if (complete) this.ports.ledger.commands.remove(ACCESS, carryingKey(object.kind, object.id), "placement.carried");
      const moved = { ...object, project_id: to };
      return { object: moved, location: placementLocation(this.ports, to, spaces), open: await this.openOf(moved) };
    }
    const { mover } = await placementTools(this.ports, object, "move");
    if (!mover) throw new ActionError("placement.not_movable", "Object has no mover", { text_key: "workbench.index.items-plugin-can-t-be-moved-yet-copy" });
    const scope = await this.ports.scope(object.project_id);
    const result = await scope.client.invoke(scope.caller, mover, { subject: { kind: object.kind, id: object.id }, to_project_id: to }) as PlacementResult;
    if (result.subject.kind !== object.kind || result.subject.id !== object.id || result.project_id !== to) {
      throw new ActionError("placement.result_mismatch", "Move returned a different object or location", { text_key: "workbench.index.plugin-s-move-result-doesn-t-match-request" });
    }
    await settleMove(this.ports, () => writeProjectLocation(this.ports, object, from, to), () => moveBack(this.ports, object, to, from));
    const moved = { ...object, project_id: to };
    return { object: moved, location: placementLocation(this.ports, to, spaces), open: await this.openOf(moved) };
  }

  /** How many carries are recorded as not yet finished; `settleCarries` settles them. */
  pendingCarries(): number { return this.edges(TYPES.carrying).length; }

  /**
   * Each unfinished carry a background pass could settle, as it is recorded now (its key and what it carried): a new or re-recorded carry
   * reads differently. One a move here is still doing is not listed.
   */
  pendingCarryRecords(): string[] {
    const moving = underWay(this.ports);
    return this.edges(TYPES.carrying).filter(edge => !moving.has(edge.key)).map(edge => `${edge.key}\n${edge.cause}`);
  }

  /**
   * Finishes the carries a cut left half done (the Host stopped between a put and its remove): an object found in both partitions goes from
   * where it was while it is still the revision carried, or, changed there since, the put is taken back while that is unchanged. One changed in
   * both is left in both, and its record stays, so nothing either side wrote is lost. A partition whose owner cannot be reached now leaves
   * its record for the next pass. Returns how many are still unsettled.
   */
  async settleCarries(): Promise<number> {
    let unsettled = 0;
    const moving = underWay(this.ports);
    for (const edge of this.edges(TYPES.carrying)) {
      // A move under way here holds its own record: only one a cut left (an earlier process, or a move here that has ended) is settled.
      if (moving.has(edge.key)) { unsettled += 1; continue; }
      // One that fails now (an owner that throws, a list that cannot be read) stays for the next pass and does not hold up the others.
      const result = await settleCarry(this.ports, edge).catch(() => "unsettled" as const);
      if (result !== "settled") unsettled += 1;
    }
    return unsettled;
  }

  copy(input: PlacedObject, to: string, requestId: string): Promise<PlacementMoveResponse> {
    return copyPlacement(this.ports, this.access(), input, to, requestId);
  }

  /** The source hands its content (or what it chooses to hand over) to another plugin; the new object records where it came from. */
  convert(request: PlacementConvertRequest): Promise<PlacementConvertResponse> {
    return convertPlacement(this.ports, this.access(), request);
  }

  /** Read one object from its owner in its own partition. Deleted and unreadable stay distinct. */
  private read(object: PlacedObject): Promise<Read> {
    return readPlacementIn(this.ports, object, object.project_id);
  }

  private async openOf(object: PlacedObject): Promise<PlacementOpen | null> {
    const read = await this.read(object);
    return read.context?.open ? { project_id: object.project_id, surface: read.context.open.surface, id: read.context.open.id } : null;
  }

  /** The title of what the relation points at, read from its owner like any object (the target kind comes from the relation's declaration). */
  private async targetTitle(projectId: string, kind: string, id: string): Promise<string | null> {
    const read = await this.read({ kind, id, project_id: projectId });
    return read.context?.title ?? null;
  }

  /** Record where an object lives the first time the system relates it, so later moves are followed. */
  private remember(object: PlacedObject): void {
    const locationKey = key("location", object.kind, object.id);
    if (this.ports.ledger.query.get(ACCESS, locationKey)) return;
    this.ports.ledger.commands.put(ACCESS, { key: locationKey, type: TYPES.location, source: identity(object.kind, object.id),
      target: projectRef(object.project_id), cause: "placement.seen" });
  }

  private edges(type: string): ContextEdge[] { return this.ports.ledger.query.list(ACCESS, { type }); }

  /** This instance's reads and ledger writes, for the steps kept outside the class (describe, copy, convert). */
  private access(): PlacementInstanceAccess {
    return {
      locate: object => this.locate(object), read: object => this.read(object),
      remember: object => this.remember(object), openOf: object => this.openOf(object),
      edges: type => this.edges(type), targetTitle: (projectId, kind, id) => this.targetTitle(projectId, kind, id),
      placed: ref => this.placed(ref),
    };
  }
}

const ref = (view: ActionView): ActionReference => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id });

function writeProjectLocation(ports: PlacementPorts, object: PlacedObject, from: string, to: string): void {
  ports.ledger.commands.put(ACCESS, { key: key("location", object.kind, object.id), type: TYPES.location,
    source: identity(object.kind, object.id), target: projectRef(to), cause: `placement.move:${from}` });
  ports.ledger.commands.remove(ACCESS, key("used_in", object.kind, object.id, to), "placement.moved_into_project");
}

/** Records where a moved object went; when that is refused, the object is put back where it was (S-35) by `back`. */
async function settleMove(ports: PlacementPorts, write: () => void, back: () => Promise<void>): Promise<void> {
  let leased = false;
  try {
    await ports.beforeEffect?.();
    leased = true;
    write();
  } catch (error) {
    let undone = true, why: unknown;
    try {
      await back();
    } catch (failure) {
      undone = false;
      why = failure;
    }
    // S-35: the lease and the ledger edge share one fate. Once the lease was taken and the plugin could not put the object back,
    // the edge is written after all, so the ledger never says the object is where it no longer is.
    if (!undone && leased) { try { write(); } catch { /* the plugin kept the new place */ } }
    // Why it did not come back rides on the refusal, so an object the plugin kept is not left without a trace.
    if (!undone && error instanceof Error && error.cause === undefined) error.cause = why;
    throw error;
  }
}

async function moveBack(ports: PlacementPorts, object: PlacedObject, at: string, to: string): Promise<void> {
  // An object is moved back from the partition it just arrived in, so the caller's project is the place the plugin already wrote.
  const scope = await (ports.revert ?? ports.scope)(at);
  const mover = placementToolOf(await scope.client.discover(scope.caller), object.kind, "move");
  if (!mover) throw new ActionError("placement.not_movable", "No mover available for rollback", { text_key: "workbench.index.no-move-action-was-found-to-put" });
  const result = await scope.client.invoke(scope.caller, mover, { subject: { kind: object.kind, id: object.id }, to_project_id: to }) as PlacementResult;
  if (result.project_id !== to || result.subject.id !== object.id) throw new ActionError("placement.result_mismatch", "Rollback returned a different object or location", { text_key: "workbench.index.putting-it-back-did-not-return-the" });
}

/** An object kept in its partition's own library is carried by its owner's three parts (`export` there, `put` at the target, `remove` there). */
interface CarryTools { source: PlacementScope; target: PlacementScope; exporter: ActionReference; putter: ActionReference; remover: ActionReference | null }

const notMovable = () => new ActionError("placement.not_movable", "Object cannot be moved between partitions", { text_key: "workbench.index.items-plugin-can-t-be-moved-yet-copy" });

/**
 * The owner's parts for carrying an object from one partition to another, or null when its kind has no `export` where it is (the owner
 * moves it itself). Found by their types in each partition, never by a capability id; one that has `export` but no `put` at the target or
 * no `remove` where it is cannot move it. `revert` opens the partitions to put an object back (the refused call does not vote again).
 */
async function carryTools(ports: PlacementPorts, object: PlacedObject, from: string, to: string, revert = false): Promise<CarryTools | null> {
  const open = revert ? ports.revert ?? ports.scope : ports.scope;
  const source = await open(from);
  let here: readonly ActionView[];
  // A directory that cannot be read here offers no carry, as it offers no mover (`placementTools`): the move is refused as not movable.
  try { here = await source.client.discover(source.caller); } catch { return null; }
  const exporter = carryToolOf(here, object.kind, isObjectExporter);
  if (!exporter) return null;
  const target = await open(to);
  const putter = carryToolOf(await target.client.discover(target.caller), object.kind, isObjectPutter);
  const remover = carryToolOf(here, object.kind, isObjectRemover);
  if (!putter) throw new ActionError("placement.target_unavailable", "Target lacks an object putter", { text_key: "workbench.index.items-plugin-can-t-be-moved-yet-copy" });
  return { source, target, exporter, putter, remover };
}

function carryToolOf(views: readonly ActionView[], kind: string, protocol: (action: ActionView["action"]) => boolean): ActionReference | null {
  const matches = views.filter(view => protocol(view.action) && view.action.subject_kinds.includes(kind) && view.availability.available);
  if (matches.length > 1) throw new ActionError("placement.target_unavailable", "Multiple matching object transfer actions",
    { kind: "conflict", details: { subject_kind: kind, actions: matches.map(ref) }, text_key: "workbench.index.items-plugin-can-t-be-moved-yet-copy" });
  return matches[0] ? ref(matches[0]) : null;
}

async function carryExport(tools: CarryTools, object: PlacedObject): Promise<PlacementExport> {
  const exported = await tools.source.client.invoke(tools.source.caller, tools.exporter, { subject: { kind: object.kind, id: object.id } }) as PlacementExport;
  if (exported.subject.kind !== object.kind || exported.subject.id !== object.id) throw new ActionError("placement.result_mismatch", "Export returned a different object", { text_key: "workbench.index.plugin-s-move-result-doesn-t-match-request" });
  return exported;
}

/**
 * Export where it is, put it at the target under the same id, then remove it where it was while it is still the exported revision. A remove
 * that is refused (it changed meanwhile) takes back what was put, so the object is in exactly one partition either way. The same request
 * (object, revision, target) puts the same thing again, so a retry after a cut finds it rather than making a second one. Answers whether
 * everything came along: false when the object moved but the versions its owner keeps did not yet, and the carry record is left to bring them.
 */
async function carryMove(ports: PlacementPorts, object: PlacedObject, from: string, to: string, tools: CarryTools, back = false): Promise<boolean> {
  if (!tools.remover) throw notMovable();
  const exported = await carryExport(tools, object);
  const request = "move:" + createHash("sha256").update(JSON.stringify([object.kind, object.id, exported.revision, from, to])).digest("hex");
  // Check cancellation/revocation before writing the carrying ledger edge (skip on S-35 revert `back = true`).
  if (!back) await ports.beforeEffect?.();
  // Written before the put: a cut between the put and the remove leaves this record, and `settleCarry` finishes the move or takes the put back.
  noteCarrying(ports, object, from, to, exported.revision);
  let put: PlacementResult;
  try {
    put = await tools.target.client.invoke(tools.target.caller, tools.putter, { kind: object.kind, record: exported.record, request_id: request, target_id: object.id }) as PlacementResult;
  } catch (error) {
    // Definite pre-effect refusal (forbidden/invalid): target never wrote, so clear the carrying edge immediately; keep it on ambiguous failures for settlement.
    const kind = error instanceof ActionError ? error.kind ?? platformErrorKind(error.code) : undefined;
    if (kind === "forbidden" || kind === "invalid") {
      try {
        ports.ledger.commands.remove(ACCESS, carryingKey(object.kind, object.id), "placement.carry_refused");
      } catch { /* leave for settlement */ }
    }
    throw error;
  }
  if (put.subject.kind !== object.kind || put.subject.id !== object.id || put.project_id !== to) {
    throw new ActionError("placement.result_mismatch", "Put returned a different object or location", { text_key: back ? "workbench.index.putting-it-back-did-not-return-the" : "workbench.index.plugin-s-move-result-doesn-t-match-request" });
  }
  try {
    const removed = await tools.source.client.invoke(tools.source.caller, tools.remover, { subject: { kind: object.kind, id: object.id }, revision: exported.revision }) as PlacementRemoved;
    if (!removed.removed) throw new ActionError("placement.result_mismatch", "Source removal was not confirmed", { text_key: "workbench.index.plugin-s-move-result-doesn-t-match-request" });
  } catch (error) {
    const undo = await carryTools(ports, object, to, from, true).catch(() => null);
    const remover = undo?.remover ?? null;
    try {
      if (!undo || !remover) throw notMovable();
      await undo.source.client.invoke(undo.source.caller, remover, { subject: put.subject, revision: put.revision });
      // Taken back: the object is only where it was, as before the move.
      ports.ledger.commands.remove(ACCESS, carryingKey(object.kind, object.id), "placement.carry_undone");
    } catch (failure) { if (error instanceof Error && error.cause === undefined) error.cause = failure; }
    throw error;
  }
  // The object is only at `to` now, so nothing from here on may take it back. The versions its owner keeps go with it (a move taken back
  // brings them back the same way); when they cannot now (a library busy or not readable), that much stays recorded and is brought later.
  try { await carryVersions(ports, object, tools.putter.provider_id, from, to); } catch { return false; }
  // Carried back after its location was refused: no location is written for it, so it is settled here.
  if (back) ports.ledger.commands.remove(ACCESS, carryingKey(object.kind, object.id), "placement.carried_back");
  return true;
}

const carryingKey = (kind: string, id: string) => key("carrying", kind, id);

/**
 * The objects a move in this process is carrying now, per ledger (every per-call wrapper of a Host's ports spreads the same ledger, so they
 * share its `query`). Their carry records are the move's own, not ones a cut left: nothing settles them from outside while it runs.
 */
const carriesUnderWay = new WeakMap<object, Set<string>>();
function underWay(ports: PlacementPorts): Set<string> {
  let keys = carriesUnderWay.get(ports.ledger.query);
  if (!keys) carriesUnderWay.set(ports.ledger.query, keys = new Set());
  return keys;
}
const carryUnsettled = () => placementErrors.carry_unsettled("Previous move left divergent copies", { key: "workbench.index.item-changed-both-places-last-move" });

function noteCarrying(ports: PlacementPorts, object: PlacedObject, from: string, to: string, revision: string): void {
  ports.ledger.commands.put(ACCESS, { key: carryingKey(object.kind, object.id), type: TYPES.carrying, source: identity(object.kind, object.id),
    target: projectRef(to), cause: "placement.carry:" + JSON.stringify([from, revision]) });
}

const VERSIONS_LEFT = "placement.carry_versions:";

/**
 * The object has moved; only the versions its owner keeps are still to follow. Recorded in place of the carry before they are brought, so
 * what is left after a cut or a busy library is just that: finishing it asks neither partition for the object, and can undo nothing.
 */
async function carryVersions(ports: PlacementPorts, object: PlacedObject, owner: string | undefined, from: string, to: string): Promise<void> {
  if (!owner || !ports.carryKeptVersions) return;
  const key = carryingKey(object.kind, object.id);
  // The ledger answers an active record to the same target as it is, so the carry's own is closed first.
  ports.ledger.commands.remove(ACCESS, key, "placement.carried");
  ports.ledger.commands.put(ACCESS, { key, type: TYPES.carrying, source: identity(object.kind, object.id), target: projectRef(to), cause: VERSIONS_LEFT + JSON.stringify([from, owner]) });
  await ports.carryKeptVersions(object, owner, from, to);
}

/** The object as its owner exports it in this partition (`exported: null` when the owner says it is not there), or null when the owner cannot be reached. */
async function exportedAt(ports: PlacementPorts, object: PlacedObject, at: string, other: string): Promise<{ tools: CarryTools; exported: PlacementExport | null } | null> {
  const tools = await carryTools(ports, object, at, other, true);
  if (!tools) return null;
  try {
    const exported = await tools.source.client.invoke(tools.source.caller, tools.exporter, { subject: { kind: object.kind, id: object.id } }) as PlacementExport;
    return { tools, exported };
  } catch (error) {
    if (error instanceof ActionError && error.kind === "not_found") return { tools, exported: null };
    throw error;
  }
}

/**
 * Settles one carry record by what the two partitions hold now, never by what the record guesses: put never landed → nothing to do; only at
 * the target → its location is the target; in both → the original goes while it is the revision carried, or else the put is taken back while
 * it is; changed in both → both are kept and the record stays ("unsettled").
 */
async function settleCarry(ports: PlacementPorts, edge: ContextEdge): Promise<"settled" | "unsettled"> {
  const kind = edge.source.object_type ?? "", id = edge.source.id, to = edge.target.id;
  if (edge.cause.startsWith(VERSIONS_LEFT)) {
    const [from, owner] = JSON.parse(edge.cause.slice(VERSIONS_LEFT.length)) as [string, string];
    await ports.beforeEffect?.();
    await ports.carryKeptVersions?.({ kind, id, project_id: from }, owner, from, to);
    ports.ledger.commands.remove(ACCESS, edge.key, "placement.carried");
    return "settled";
  }
  let from: string, revision: string;
  try { [from, revision] = JSON.parse(edge.cause.slice("placement.carry:".length)) as [string, string]; } catch { return "unsettled"; }
  if (typeof from !== "string" || typeof revision !== "string") return "unsettled";
  const object: PlacedObject = { kind, id, project_id: from };
  const done = (cause: string) => {
    ports.ledger.commands.remove(ACCESS, edge.key, cause);
    return "settled" as const;
  };
  // Only an owner that answers "not here" says the put never landed. One that cannot be reached now (taken out, switched off, not starting,
  // its list unreadable) says nothing, so the record stays for the next pass and neither copy is touched.
  const target = await exportedAt(ports, { ...object, project_id: to }, to, from);
  if (!target) return "unsettled";
  if (!target.exported) {
    await ports.beforeEffect?.();
    return done("placement.carry_not_put");
  }
  const source = await exportedAt(ports, object, from, to);
  if (!source) return "unsettled";
  if (source && source.exported && source.exported.revision !== revision) {
    if (target.exported.revision !== revision || !target.tools.remover) return "unsettled";
    await ports.beforeEffect?.();
    await target.tools.source.client.invoke(target.tools.source.caller, target.tools.remover, { subject: { kind, id }, revision });
    return done("placement.carry_undone");
  }
  await ports.beforeEffect?.();
  if (source?.exported) {
    if (!source.tools.remover) return "unsettled";
    await source.tools.source.client.invoke(source.tools.source.caller, source.tools.remover, { subject: { kind, id }, revision });
  }
  const location = ports.ledger.query.get(ACCESS, key("location", kind, id));
  if (location?.target.id !== to) writeProjectLocation(ports, object, from, to);
  await carryVersions(ports, object, target.tools.putter.provider_id, from, to);
  return done("placement.carried");
}

/** How long a carry left unsettled waits before a background pass tries it again, unless a new one is recorded. */
export const CARRY_RETRY_MS = 5 * 60_000;

/**
 * The Host's background settling of carries a cut left half done: one pass at a time, started by a placement call. A pass opens both
 * partitions of every carry, so one that is left unsettled (changed in both, or an owner not reachable) is tried again only once a new carry
 * is recorded or `retryMs` has passed, never on every call.
 */
/** One settle pass, as the Host records it: how many half-done carries it found, how many are still left, and whether it stopped on an error. */
export interface CarrySettlePass {
  readonly started_at: string;
  readonly pending: number;
  readonly left: number;
  readonly failed: boolean;
}

export class CarrySettling {
  private running: Promise<void> | null = null;
  private lastAt = Number.NEGATIVE_INFINITY;
  private left = new Set<string>();
  private closed = false;
  private again?: ReturnType<typeof setTimeout>;

  constructor(private readonly service: Pick<PlacementService, "pendingCarryRecords" | "settleCarries">,
    private readonly options: { readonly now?: () => number; readonly retryMs?: number; readonly settled?: (pass: CarrySettlePass) => void; readonly isClosed?: () => boolean;
    /** Look again by itself after `retryMs` while something is left, for work no later call would bring up. */
    readonly retry?: boolean } = {}) {}

  private isClosed(): boolean { return this.closed || this.options.isClosed?.() === true; }

  /** Starts a pass when one is due; returns at once. */
  kick(): void {
    if (this.running || this.isClosed()) return;
    let records: string[];
    try { records = this.service.pendingCarryRecords(); } catch { return; }
    if (!records.length) return;
    const now = (this.options.now ?? Date.now)();
    if (records.every(record => this.left.has(record)) && now - this.lastAt < (this.options.retryMs ?? CARRY_RETRY_MS)) return;
    this.lastAt = now;
    clearTimeout(this.again);
    let failed = false, arrived = false;
    const pass = this.service.settleCarries().then(() => undefined, () => { failed = true; }).finally(() => {
      if (!this.isClosed()) {
        try {
          const pending = this.service.pendingCarryRecords();
          this.left = new Set(pending.filter(record => records.includes(record)));
          arrived = pending.length > this.left.size;
        } catch {
          failed = true;
        }
      }
      this.running = null;
      if (!this.isClosed()) {
        try {
          this.options.settled?.({ started_at: new Date(now).toISOString(), pending: records.length, left: this.left.size, failed });
        } catch { /* A pass that could not be told about is still settled. */ }
        // What was recorded while this pass ran has not been tried yet.
        if (arrived) this.kick();
        else if (this.options.retry && (this.left.size || failed)) {
          this.again = setTimeout(() => this.kick(), this.options.retryMs ?? CARRY_RETRY_MS);
          this.again.unref();
        }
      }
    });
    pass.catch(() => {});
    this.running = pass;
  }

  /** Stops future kicks and suppresses post-close database reads when an in-flight pass settles. */
  close(): void { this.closed = true; clearTimeout(this.again); }

  /** Resolves once the pass under way, if any, has finished. */
  idle(): Promise<void> { return this.running ?? Promise.resolve(); }
}

/** The ledger access this service writes as; the Host authorizes exactly this partition. */
export const PLACEMENT_LEDGER_ACCESS = ACCESS;

/** The caller has already read these candidates from their owners at the supplied locations. */
export function placementRelationsFor(ledger: ContextLedgerRelationReader, projectId: string, candidates: readonly PlacedObject[]): ContextEdge[] {
  const objects = candidates.filter(object => object.project_id === projectId);
  if (objects.length < 2) return [];
  const locations = new Map(objects.map(object => [key(object.kind, object.id), object.project_id]));
  const refs = [...objects.map(object => identity(object.kind, object.id)), ...Array.from(new Set(locations.values()), projectRef)];
  const edges = ledger.activeBetween(ACCESS, refs, [TYPES.location, TYPES.copied, TYPES.derived]);
  const found = new Set<string>();
  for (const edge of edges) {
    if (edge.type !== TYPES.location || edge.actor_id !== ACCESS.actor_id || !edge.source.object_type) continue;
    const object = key(edge.source.object_type, edge.source.id);
    if (edge.key === key("location", edge.source.object_type, edge.source.id) && locations.get(object) === edge.target.id) found.add(object);
  }
  return edges.filter(edge => {
    const { source, target } = edge;
    if (edge.actor_id !== ACCESS.actor_id || !source.object_type || !target.object_type) return false;
    const kind = edge.type === TYPES.copied ? "copied_from" : edge.type === TYPES.derived ? "derived_from" : undefined;
    return kind !== undefined && edge.key === key(kind, source.object_type, source.id)
      && found.has(key(source.object_type, source.id)) && found.has(key(target.object_type, target.id));
  });
}

interface PlacementInstanceAccess {
  locate(object: PlacedObject): { object: PlacedObject; moved: boolean };
  read(object: PlacedObject): Promise<Read>;
  remember(object: PlacedObject): void;
  openOf(object: PlacedObject): Promise<PlacementOpen | null>;
  edges(type: string): ContextEdge[];
  targetTitle(projectId: string, kind: string, id: string): Promise<string | null>;
  placed(ref: ObjectRef): PlacedObject | null;
}

/** What an object is, where it lives and what it is linked to, read through one service instance (`PlacementService.describe`). */
async function describePlacement(ports: PlacementPorts, self: PlacementInstanceAccess, input: PlacedObject): Promise<PlacementDescription> {
  const spaces = await ports.spaces();
  const located = self.locate(input);
  const object = located.object;
  const read = await self.read(object);
  const title = read.context?.title || ports.titles.get(object.kind, object.id) || placementText(ports, "workbench.index.untitled");
  const location = read.state === "missing" && read.plugin === null ? null : placementLocation(ports, object.project_id, spaces);
  const associations: PlacementAssociation[] = [];
  for (const edge of self.edges(TYPES.used).filter(edge => sameObject(edge.source, object.kind, object.id))) {
    const project = spaces.find(space => space.project_id === edge.target.id);
    associations.push({ key: edge.key, type: "used_in", label: project ? placementText(ports, "workbench.index.used-project-name", { name: project.title }) : placementText(ports, "workbench.index.used-deleted-project"),
      target: { kind: "project", project_id: edge.target.id, title: project?.title ?? placementText(ports, "workbench.index.deleted-project") }, since: edge.recorded_at, removable: true });
  }
  // A target's owner keeps the bindings in its own project: the one the object lives in, and every project it was attached in from
  // elsewhere or before a move.
  const attachedIn = new Set<string>([object.project_id]);
  for (const edge of self.edges(TYPES.attached)) if (sameObject(edge.source, object.kind, object.id)) attachedIn.add(edge.target.id);
  // The owners are whoever declares a 「挂到…」 relation in that project's directory, so the lookups below name no plugin.
  const relations = new Map<string, Promise<AttachRelations>>();
  const relationsIn = (projectId: string) => {
    const cached = relations.get(projectId);
    return cached ?? relations.set(projectId, attachRelations(ports, projectId)).get(projectId)!;
  };
  const bound: { project_id: string; target: ActionSubject; noun: string }[] = [];
  const subject = { kind: object.kind, id: object.id };
  for (const projectId of attachedIn) {
    for (const relation of (await relationsIn(projectId)).all) {
      if (!relation.relates(object.kind)) continue;
      for (const target of await attachTargetsOf(ports, projectId, relation, subject)) bound.push({ project_id: projectId, target, noun: relation.noun });
    }
  }
  for (const binding of bound) {
    const target = await self.targetTitle(binding.project_id, binding.target.kind, binding.target.id);
    const name = target ?? placementText(ports, "workbench.index.title-unavailable");
    associations.push({ key: attachedKey(binding.project_id, binding.target, subject), type: "attached",
      label: binding.project_id === object.project_id ? placementText(ports, "workbench.placement.attached-to", { noun: binding.noun, name })
        : placementText(ports, "workbench.placement.attached-to-with-place", { noun: binding.noun, name, place: placementLocation(ports, binding.project_id, spaces).title }),
      target: { kind: "attached", project_id: binding.project_id, object: { kind: binding.target.kind, id: binding.target.id }, noun: binding.noun, title: target ?? "" },
      since: null, removable: true });
  }
  // Kept by the object's own plugin (a Feed item's Goal, a document's 「挂到…」 there): changed there, not here.
  const kept = read.context?.attached_to ?? [];
  const keptRelations = kept.length ? await relationsIn(object.project_id) : null;
  for (const subject of kept) {
    if (subject.kind === object.kind && subject.id === object.id) continue;
    if (bound.some(binding => binding.target.kind === subject.kind && binding.target.id === subject.id && binding.project_id === object.project_id)) continue;
    const noun = keptRelations!.noun(subject.kind) ?? placementText(ports, "workbench.index.attached-unknown-noun");
    const target = await self.targetTitle(object.project_id, subject.kind, subject.id);
    associations.push({ key: null, type: "attached", label: placementText(ports, "workbench.index.noun-name-linked-plugin", { noun, name: target ?? placementText(ports, "workbench.index.title-unavailable"), plugin: read.plugin?.title ?? "" }),
      target: { kind: "attached", project_id: object.project_id, object: { kind: subject.kind, id: subject.id }, noun, title: target ?? "" }, since: null, removable: false });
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
    associations.push({ key: null, type: kind, label: [label(otherTitle, noun), what, where].filter(Boolean).join(" · "),
      target: { kind: "object", object: found, title: otherTitle, state: otherRead.state, location: otherRead.state === "ok" ? placementLocation(ports, found.project_id, spaces) : null, plugin: otherRead.plugin },
      since: edge.recorded_at, removable: false });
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
    associations.push({ key: null, type: "copied_from", label: placementText(ports, "workbench.index.saved-from-title", { title: name }),
      target: { kind: "object", object: reference, title: name, state: found.state, location: null, plugin: found.plugin }, since: savedFrom.recorded_at, removable: false });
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
    associations,
    can: { move: movable, copy: !publishes && !!(tools.copier ?? tools.exporter), use_in_project: !publishes && read.state === "ok" && spaces.some(space => space.kind === "project" && space.project_id !== object.project_id) },
    open: read.context?.open ? { project_id: object.project_id, surface: read.context.open.surface, id: read.context.open.id } : null,
  };
}

function placementText(ports: PlacementPorts, zh: string, vars: TextArgs = {}): string {
  // Called as `text(…)`, the port's declared translator name, so the translation check reads the keys at every `placementText` call.
  const { text } = ports;
  if (text) return text(zh, vars);
  return Object.entries(vars).reduce((text, [name, value]) => text.split(`{${name}}`).join(String(value)), zh);
}

function placementLocation(ports: PlacementPorts, projectId: string, spaces: readonly PlacementSpaceView[]): PlacementLocation {
  if (projectId === PERSONAL_SPACE_PROJECT_ID) return { kind: "personal", project_id: projectId, title: placementText(ports, "workbench.index.personal-space"), access: "private", access_label: placementText(ports, "workbench.index.only") };
  const space = spaces.find(entry => entry.project_id === projectId);
  return { kind: "project", project_id: projectId, title: placementText(ports, "workbench.index.project-name", { name: space?.title ?? placementText(ports, "workbench.index.deleted-project") }), access: "project", access_label: placementText(ports, "workbench.index.visible-project") };
}

function placementToolOf(views: readonly ActionView[], kind: string, operation: "move" | "copy"): ActionReference | null {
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

async function placementTools(ports: PlacementPorts, object: PlacedObject, operation?: "move" | "copy"): Promise<{ mover: ActionReference | null; copier: ActionReference | null; exporter: ActionReference | null }> {
  let views: readonly ActionView[];
  try {
    const scope = await ports.scope(object.project_id);
    views = await scope.client.discover(scope.caller);
  } catch { return { mover: null, copier: null, exporter: null }; }
  // Discovery can be unavailable; a discovered conflict must reach the caller rather than look like an absent tool.
  return { mover: operation === "copy" ? null : placementToolOf(views, object.kind, "move"),
    copier: operation === "move" ? null : placementToolOf(views, object.kind, "copy"),
    // An object in a partition is carried across by its owner's parts (`carryTools`): the exporter here is what offers it.
    exporter: operation ? null : carryToolOf(views, object.kind, isObjectExporter) };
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

/** Codes this package owns beyond the platform's `placement.same_location`; the rest are raised as plain `ActionError`s where they happen. */
const placementErrors = defineErrorCodes("placement", { relation_ambiguous: "conflict", carry_unsettled: "conflict", carry_in_progress: "conflict" });

/**
 * Every relation in a partition. One relation has one owner, and one kind of target is one relation's: two providers declaring the same
 * relation, or two relations ending on the same kind, would make "who keeps this binding" a guess, so that is refused, naming the
 * providers, and none of their actions is called.
 */
async function attachRelationsOf(scope: PlacementScope): Promise<AttachRelations> {
  const views = (await scope.client.discover(scope.caller)).filter(view => view.availability.available && view.action.placement_relation !== undefined
    && isPlacementRelationPart(view.action, view.action.placement_relation.role));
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
    all.push({ relation: name, plugin_id: list.provider.plugin_id ?? list.provider.provider_id, noun: target.noun, target_kind: target.kind, ...(target.open_view ? { open_view: target.open_view } : {}),
      relates: kind => kinds.length === 0 || kinds.includes(kind),
      list: play("list"), bind: play("bind"), release: play("release"), candidates: play("candidates"), create: play("create") });
  }
  for (const relation of all) {
    const same = all.filter(other => other.target_kind === relation.target_kind);
    if (same.length > 1) throw ambiguous(relation.target_kind, views.filter(view => same.some(one => one.relation === view.action.placement_relation!.relation)));
  }
  const of = (kind: string) => all.find(relation => relation.target_kind === kind) ?? null;
  return { all, of, noun: kind => of(kind)?.noun ?? null };
}

/** Like `attachRelationsOf`, for a partition that may be gone: it has no relations. */
async function attachRelations(ports: PlacementPorts, projectId: string): Promise<AttachRelations> {
  try { return await attachRelationsOf(await ports.scope(projectId)); } catch (error) {
    // A partition that is gone has no relation; a relation with two owners is a refusal, not an absence.
    if (error instanceof ActionError && error.code === "placement.relation_ambiguous") throw error;
    return NO_RELATIONS;
  }
}

/** What one object is attached to through one relation, as its owner says; nothing when the owner cannot answer now. */
async function attachTargetsOf(ports: PlacementPorts, projectId: string, relation: AttachRelation, subject: ActionSubject): Promise<ActionSubject[]> {
  try {
    if (!relation.list) return [];
    const scope = await ports.scope(projectId);
    const result = await scope.client.invoke(scope.caller, relation.list, { subject }) as PlacementRelationResult;
    return result.targets.filter(target => target.kind === relation.target_kind);
  } catch { return []; }
}

/**
 * What can be attached to in one location, by kind: each relation that offers its candidates. Its owner names them by reference only;
 * their titles are read from them like any object's.
 */
async function placementAttachTargets(ports: PlacementPorts, access: PlacementInstanceAccess, projectId: string, object: PlacedObject, page: PlacementTargetPage): Promise<PlacementAttachKindView[]> {
  const scope = await ports.scope(projectId);
  const kinds: PlacementAttachKindView[] = [];
  for (const relation of (await attachRelationsOf(scope)).all) {
    if (!relation.candidates || !relation.bind || !relation.relates(object.kind)) continue;
    const reference = relation.candidates;
    const subject = { kind: object.kind, id: object.id };
    if (page.target_kind !== undefined && page.target_kind !== relation.target_kind) continue;
    scope.caller.signal?.throwIfAborted();
    const candidates = await scope.client.invoke(scope.caller, reference, { subject, ...(page.cursor != null ? { cursor: page.cursor } : {}),
      ...(page.page_size !== undefined ? { page_size: page.page_size } : {}) }) as PlacementRelationCandidates;
    const targets: PlacementAttachKindView["targets"] = [];
    for (const target of candidates.items) {
      if (target.subject.kind !== relation.target_kind) continue;
      scope.caller.signal?.throwIfAborted();
      const title = await access.targetTitle(projectId, target.subject.kind, target.subject.id);
      targets.push({ id: target.subject.id, title: title ?? "", current: target.current });
    }
    scope.caller.signal?.throwIfAborted();
    kinds.push({ kind: relation.target_kind, noun: relation.noun, ...(relation.open_view ? { open_view: relation.open_view } : {}),
      ...(candidates.next_cursor != null ? { next_cursor: candidates.next_cursor } : {}), targets });
  }
  return kinds;
}

async function copyPlacement(ports: PlacementPorts, access: PlacementInstanceAccess, input: PlacedObject, to: string, requestId: string): Promise<PlacementMoveResponse> {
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
async function convertPlacement(ports: PlacementPorts, access: PlacementInstanceAccess, request: PlacementConvertRequest): Promise<PlacementConvertResponse> {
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
    const relation = (await attachRelationsOf(scope)).of(request.to.attach_kind);
    if (!relation?.create) throw new ActionError("placement.target_unavailable", "Attachment target cannot be created", { text_key: "workbench.index.attach-create-unavailable" });
    // The owner makes a target named so and attaches the source to it; it returns what the source is attached to, the new one first.
    const result = await scope.client.invoke(scope.caller, relation.create, { subject: { kind: source.kind, id: source.id }, name: title,
      request_id: `placement:${request.request_id}`,
      read: { title: sourceTitle, ...(read.context?.revision ? { revision: read.context.revision } : {}),
        excerpt: body } }) as PlacementRelationResult;
    const made = result.targets[0];
    if (!made || made.kind !== relation.target_kind) throw new ActionError("placement.result_mismatch", "Attachment creation returned an unexpected target", { text_key: "workbench.placement.error.result-mismatch" });
    created = { kind: made.kind, id: made.id, project_id: request.to_project_id };
    noun = relation.noun;
  } else {
    const station = request.to.station;
    const receive = views.find(view => view.action.workflow_content?.id === station && view.action.workflow_content.role === "receive" && view.availability.available);
    if (!receive) throw new ActionError("placement.target_unavailable", "No receiver for this content at the target", { text_key: "workbench.index.no-plugin-here-can-receive-content" });
    let url = request.payload?.url;
    // Only a source verified by its owner can supply a binding in the reserved namespace (S-placement-conversion-source).
    if (read.state === "ok" && read.context?.subject.kind === source.kind && read.context.subject.id === source.id) {
      url = "molis-source://" + encodeURIComponent(source.kind) + "/" + encodeURIComponent(source.id);
    } else if (url?.trimStart().toLowerCase().startsWith("molis-source://")) {
      url = undefined;
    }
    const item = await scope.client.invoke(scope.caller, ref(receive), { title, body, source: from, ...(url != null ? { url } : {}), request_id: `placement:${request.request_id}` }) as WorkflowItemRef;
    // The station's object is of the kind it declares (Jelly's is a note, not a calendar entry).
    if (!receive.action.subject_kinds.includes(item.subject.kind)) throw new ActionError("placement.result_mismatch", "Receiver returned an undeclared subject kind", { text_key: "workbench.placement.error.result-mismatch" });
    created = { kind: item.subject.kind, id: item.subject.id, project_id: request.to_project_id };
  }
  const actual = ports.surfaceSource ? await access.read(created) : undefined;
  if (actual && actual.state !== "ok") throw new ActionError("actions.outcome_unknown", "Cannot confirm the created object at the destination", { text_key: "workbench.placement.error.check-created" });
  await ports.beforeEffect?.();
  if (!read.context) ports.titles.set(source.kind, source.id, sourceTitle);
  access.remember(source);
  access.remember(created);
  ports.ledger.commands.put(ACCESS, { key: key("derived_from", created.kind, created.id), type: TYPES.derived,
    source: identity(created.kind, created.id), target: identity(source.kind, source.id), cause: `placement.convert:${"attach_kind" in request.to ? request.to.attach_kind : request.to.station}` });
  const createdRead = actual ?? await access.read(created);
  const open = actual ? actual.context?.open && { ...actual.context.open, project_id: created.project_id } || null : await access.openOf(created);
  return { object: created, title: createdRead.context?.title ?? title, location: placementLocation(ports, created.project_id, spaces), open, ...(noun ? { noun } : {}) };
}
