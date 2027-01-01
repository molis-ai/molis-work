import type { ContextEdge, ContextLedgerRelationReader, ObjectRef } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { ActionError, platformErrorKind, type PlacementExport, type PlacementRelationResult, type PlacementRemoved, type PlacementResult, type WorkflowItemRef } from "@molis-ai/molis-work-contracts/platform/actions";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { PlacedObject, PlacementAttachKindView, PlacementConvertRequest, PlacementConvertResponse, PlacementCreateRequest, PlacementDescription, PlacementMoveResponse, PlacementOpen, PlacementRelatedItem, PlacementSpaceView, PlacementTargetPage } from "@molis-ai/molis-work-contracts/services/placement";
import {
  ACCESS, TYPES, attachRelationsOf, attachedInKey, carryExport, carryTools, convertPlacement, copyPlacement, describePlacement,
  identity, key, notMovable, placementAttachTargets, placementErrors, placementLocation, placementText, placementToolOf,
  placementTools, projectRef, readPlacementIn, ref, sha256Hex, type CarryTools, type PlacementInstanceAccess, type PlacementPorts, type PlacementRead,
} from "./operations.js";

export {
  carryObjectKeptVersions, discoverConvertTargets, prepareCarriedKeptVersions,
  type KeptVersionCarryPorts, type KeptVersionLibraryPort, type PlacementEntries, type PlacementPorts, type PlacementScope,
} from "./operations.js";
export { previewProjectCopy, executeProjectCopy, projectCopyIdentities, createProjectCopyJournal, type ProjectCopyPreviewInput, type ProjectCopySource, type ProjectCopyPreview, type ProjectCopyPreviewView, type ProjectCopyPreviewEntry, type ProjectCopyBlocker, type ProjectCopyIdentityInput, type ProjectCopyJournal, type ProjectCopyPlan, type ProjectCopyReceipt, type ProjectCopyExecution } from "./project-copy.js";
export { PublishingService, publishingErrors, PUBLISHING_SCHEMA_SQL, publishedVersionUuids, publishingReferences, publishingRows, publishingTargets, referenceIdOf, type OpenedPublication, type PublishedVersionFacts, type PublishingPlugin, type PublishingPorts, type PublishingDatabase, type PublishingRow } from "./publishing.js";
export { PUBLISHING_JOURNAL, publishingLibrarySql, publishingReplica } from "./publishing-replica.js";
export { portableContent, publisherOf, relatedLineages, validCorrespondence } from "./correspondence.js";
export { PLACEMENT_HOME_TABLES, PLACEMENT_TITLES_SCHEMA_SQL, placementTitles, type PlacementTitlesDatabase, type PlacementTitlesStore } from "./titles.js";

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
      return {
        key: edge.key, object, title: read.context?.title || this.ports.titles.get(object.kind, object.id) || placementText(this.ports, "workbench.index.untitled"),
        state: read.state, reason: read.reason && placementText(this.ports, read.reason.text_key, read.reason.text_args),
        location: read.state === "ok" ? placementLocation(this.ports, object.project_id, spaces) : null, plugin: read.plugin,
        since: edge.recorded_at, open: read.context?.open ? { project_id: object.project_id, surface: read.context.open.surface, id: read.context.open.id } : null,
      };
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
      const release = (await attachRelationsOf(this.ports, scope)).of(targetKind!)?.release;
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
    const relation = (await attachRelationsOf(this.ports, scope)).of(target.kind);
    if (!relation?.bind) throw new ActionError("placement.target_unavailable", "Target has no attachment handler", { text_key: "workbench.index.attach-target-unavailable" });
    // What the person saw when they took it goes with it: the owner may keep its revision so it can say later whether the original changed.
    const title = read.context.title || placementText(this.ports, "workbench.index.untitled");
    const subject = { kind: object.kind, id: object.id };
    const after = await scope.client.invoke(scope.caller, relation.bind, {
      subject, target: { kind: target.kind, id: target.id },
      read: { title, ...(readRevision ? { revision: readRevision } : {}) },
      ...(options?.mode ? { mode: options.mode } : {}), ...(options?.material_ref ? { material_ref: options.material_ref } : {}),
    }) as PlacementRelationResult;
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
    return { key: key("attached", projectId, target.kind, target.id, subject.kind, subject.id) };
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
    const request_id = "placement:create:" + sha256Hex(JSON.stringify([request.project_id, request.station, request.request_id]));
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
    return this.edges(TYPES.carrying).filter(edge => !moving.has(edge.key)).map(edge => `${edge.key}\n${edge.revision}\n${edge.cause}`);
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
      // Earlier objects may have waited on their owners. Do not act on a superseded record from this pass.
      if (this.ports.ledger.query.get(ACCESS, edge.key)?.revision !== edge.revision) continue;
      moving.add(edge.key);
      try {
        if (await settleCarry(this.ports, edge) !== "settled") unsettled += 1;
      } catch { unsettled += 1; }
      finally { moving.delete(edge.key); }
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
  private read(object: PlacedObject): Promise<PlacementRead> {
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
  if (result.project_id !== to || result.subject.id !== object.id || result.subject.kind !== object.kind) throw new ActionError("placement.result_mismatch", "Rollback returned a different object or location", { text_key: "workbench.index.putting-it-back-did-not-return-the" });
}

/**
 * Export where it is, put it at the target under the same id, then remove it where it was while it is still the exported revision. A remove
 * that is refused (it changed meanwhile) takes back what was put, so the object is in exactly one partition either way. The same request
 * (object, revision, target) puts the same thing again, so a retry after a cut finds it rather than making a second one. Answers whether
 * everything came along: false when the object moved but the versions its owner keeps did not yet, and the carry record is left to bring them.
 */
async function carryMove(ports: PlacementPorts, object: PlacedObject, from: string, to: string, tools: CarryTools, back = false): Promise<boolean> {
  const targetExporter = tools.targetExporter();
  if (!tools.remover || !targetExporter) throw notMovable();
  const exported = await carryExport(tools, object);
  const request = "move:" + sha256Hex(JSON.stringify([object.kind, object.id, exported.revision, from, to]));
  // Check cancellation/revocation before writing the carrying ledger edge (skip on S-35 revert `back = true`).
  if (!back) await ports.beforeEffect?.();
  // Written before the put: a cut between the put and the remove leaves this record, and `settleCarry` finishes the move or takes the put back.
  noteCarrying(ports, object, from, to, exported.revision);
  let put: PlacementResult;
  try {
    put = await tools.target.client.invoke(tools.target.caller, tools.putter, { kind: object.kind, record: exported.record, request_id: request, target_id: object.id }) as PlacementResult;
  } catch (error) {
    // Definite refusal (including a different existing copy): target never wrote, so clear the carrying edge immediately; keep it on ambiguous failures for settlement.
    const kind = error instanceof ActionError ? error.kind ?? platformErrorKind(error.code) : undefined;
    if (kind === "forbidden" || kind === "invalid" || kind === "conflict") {
      try {
        ports.ledger.commands.remove(ACCESS, carryingKey(object.kind, object.id), "placement.carry_refused");
      } catch { /* leave for settlement */ }
    }
    throw error;
  }
  const mismatch = () => new ActionError("placement.result_mismatch", "Could not confirm the written object and revision at the destination",
    { text_key: back ? "workbench.index.putting-it-back-did-not-return-the" : "workbench.index.plugin-s-move-result-doesn-t-match-request" });
  if (put?.subject?.kind !== object.kind || put.subject.id !== object.id || put.project_id !== to || typeof put.revision !== "string" || !put.revision.trim()) throw mismatch();
  // A command may return a receipt even if its owner never stored the object. Leave the carry unacknowledged until the
  // target confirms the same revision. Neither this call nor later recovery may delete the original on the receipt alone.
  const written = put.revision;
  try {
    const saved = await carryExport({ source: tools.target, exporter: targetExporter }, { ...object, project_id: to });
    if (saved.revision !== written) throw mismatch();
  } catch (error) {
    if (error instanceof ActionError && error.kind === "not_found") throw mismatch();
    throw error;
  }
  noteCarrying(ports, object, from, to, exported.revision, written);
  try {
    await removeCarried(tools, object, exported.revision);
  } catch (error) {
    try {
      const undo = await carryTools(ports, object, to, from, true);
      if (!undo) throw notMovable();
      // A missing reply can follow a committed removal. Roll back only if the original can still be read.
      await carryExport({ source: undo.target, exporter: tools.exporter }, object);
      await removeCarried(undo, object, written);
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
const carryUnsettled = () => placementErrors.carry_unsettled("Could not confirm the outcome of the previous move", { key: "workbench.placement.error.move-unconfirmed" });

async function removeCarried(tools: CarryTools, { kind, id }: PlacedObject, revision: string): Promise<void> {
  if (!tools.remover) throw notMovable();
  const result = await tools.source.client.invoke(tools.source.caller, tools.remover, { subject: { kind, id }, revision }) as PlacementRemoved;
  if (result.removed !== true || result.subject.kind !== kind || result.subject.id !== id) {
    throw new ActionError("placement.result_mismatch", "Removal was not confirmed for the requested object", { text_key: "workbench.index.plugin-s-move-result-doesn-t-match-request" });
  }
}

function noteCarrying(ports: PlacementPorts, object: PlacedObject, from: string, to: string, revision: string, written?: string): void {
  const source = identity(object.kind, object.id);
  // One ledger revision replaces the intended project with the exact object its owner acknowledged there.
  const target = written ? { ...source, project_id: to, revision: written } : projectRef(to);
  ports.ledger.commands.put(ACCESS, { key: carryingKey(object.kind, object.id), type: TYPES.carrying, source, target,
    cause: "placement.carry:" + JSON.stringify([from, revision]) });
}

const VERSIONS_LEFT = "placement.carry_versions:";

/**
 * The object has moved; only the versions its owner keeps are still to follow. Recorded in place of the carry before they are brought, so
 * what is left after a cut or a busy library is just that: finishing it asks neither partition for the object, and can undo nothing.
 */
async function carryVersions(ports: PlacementPorts, object: PlacedObject, owner: string | undefined, from: string, to: string): Promise<void> {
  if (!owner || !ports.carryKeptVersions) return;
  const carryKey = carryingKey(object.kind, object.id);
  // Replace the acknowledged object with its project in one revision, without a gap between remove and put.
  ports.ledger.commands.put(ACCESS, { key: carryKey, type: TYPES.carrying, source: identity(object.kind, object.id), target: projectRef(to), cause: VERSIONS_LEFT + JSON.stringify([from, owner]) });
  await ports.carryKeptVersions(object, owner, from, to);
}

/** The object as its owner exports it in this partition (`exported: null` when the owner says it is not there), or null when the owner cannot be reached. */
async function exportedAt(ports: PlacementPorts, object: PlacedObject, at: string, other: string): Promise<{ tools: CarryTools; exported: PlacementExport | null } | null> {
  const tools = await carryTools(ports, object, at, other, true);
  if (!tools) return null;
  try {
    return { tools, exported: await carryExport(tools, object) };
  } catch (error) {
    if (error instanceof ActionError && error.kind === "not_found") return { tools, exported: null };
    throw error;
  }
}

/**
 * Settles one carry record by what the two partitions hold now, never by what the record guesses: put never landed → nothing to do; only at
 * the target with a receipt → its location is the target; no receipt → keep both. With a receipt the original goes while it is the revision
 * carried, or else the put is taken back while
 * it is; changed in both → both are kept and the record stays ("unsettled").
 */
async function settleCarry(ports: PlacementPorts, edge: ContextEdge): Promise<"settled" | "unsettled"> {
  const kind = edge.source.object_type ?? "", id = edge.source.id;
  const written = edge.target.module === "plugins" ? edge.target.revision : undefined;
  const to = edge.target.project_id ?? edge.target.id;
  if (!kind || !id || edge.key !== carryingKey(kind, id)) return "unsettled";
  if (edge.target.module === "plugins" && (!written || !edge.target.project_id || edge.target.id !== id || edge.target.object_type !== kind)) return "unsettled";
  if (edge.cause.startsWith(VERSIONS_LEFT)) {
    const [from, owner] = JSON.parse(edge.cause.slice(VERSIONS_LEFT.length)) as [string, string];
    await ports.beforeEffect?.();
    await ports.carryKeptVersions?.({ kind, id, project_id: from }, owner, from, to);
    ports.ledger.commands.remove(ACCESS, edge.key, "placement.carried");
    return "settled";
  }
  let from: string, revision: string;
  try { [from, revision] = JSON.parse(edge.cause.slice("placement.carry:".length)) as [string, string]; } catch { return "unsettled"; }
  if (!edge.cause.startsWith("placement.carry:") || typeof from !== "string" || !from || from === to || typeof revision !== "string" || !revision) return "unsettled";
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
  if (!source || !written) return "unsettled";
  if (source.exported && source.exported.revision !== revision) {
    if (target.exported.revision !== written || !target.tools.remover) return "unsettled";
    await ports.beforeEffect?.();
    await removeCarried(target.tools, object, written);
    return done("placement.carry_undone");
  }
  if (source.exported && !source.tools.remover) return "unsettled";
  await ports.beforeEffect?.();
  if (source.exported) await removeCarried(source.tools, object, revision);
  const location = ports.ledger.query.get(ACCESS, key("location", kind, id));
  if (location?.target.id !== to) writeProjectLocation(ports, object, from, to);
  await carryVersions(ports, object, source.tools.putter.provider_id, from, to);
  return done("placement.carried");
}

/** How long a carry left unsettled waits before a background pass tries it again, unless a new one is recorded. */
export const CARRY_RETRY_MS = 5 * 60_000;

/** One settle pass, as the Host records it: how many half-done carries it found, how many are still left, and whether it stopped on an error. */
export interface CarrySettlePass {
  readonly started_at: string;
  readonly pending: number;
  readonly left: number;
  readonly failed: boolean;
}

/**
 * The Host's background settling of carries a cut left half done: one pass at a time, started by a placement call. A pass opens both
 * partitions of every carry, so one that is left unsettled (changed in both, or an owner not reachable) is tried again only once a new carry
 * is recorded or `retryMs` has passed, never on every call.
 */
export class CarrySettling {
  private running: Promise<void> | null = null;
  private lastAt = Number.NEGATIVE_INFINITY;
  private left = new Set<string>();
  private closed = false;
  private again?: ReturnType<typeof setTimeout>;

  constructor(private readonly service: Pick<PlacementService, "pendingCarryRecords" | "settleCarries">,
    private readonly options: {
      readonly now?: () => number;
      readonly retryMs?: number;
      readonly settled?: (pass: CarrySettlePass) => void;
      readonly isClosed?: () => boolean;
      /** Look again by itself after `retryMs` while something is left, for work no later call would bring up. */
      readonly retry?: boolean;
    } = {}) {}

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
