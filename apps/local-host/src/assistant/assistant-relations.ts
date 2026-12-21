import { workPartition } from "./assistant-service-shared.js";
import type { StoredWork, AssistantStore } from "./assistant-store.js";
import { ledgerDatabase } from "../context-onboarding-store.js";
import type { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import type { ContextAccess, ContextEdge, ObjectRef } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { ASSISTANT_RELATIONS, type AssistantContextSnapshot, type AssistantMaterial, type AssistantRelation } from "@molis-ai/molis-work-contracts/services/assistant";
import { hasExternalSessionContext, isExternalSessionMaterial } from "./assistant-external-sessions.js";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { HOST_ASSISTANT_WORK_CHANGED_EVENT, type HostAssistantWorkChangedPayload } from "@molis-ai/molis-work-contracts/platform/plugin";
import { runningProjectPlatforms } from "../periodic-tasks.js";
import { currentCallId } from "@molis-ai/molis-work-kernel";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { liveObservation } from "../observation-live.js";

/** The Home SQLite handle, as the storage package opens it (the App boundary does not import `node:sqlite`). */
type DatabaseSync = ReturnType<typeof openHomeSqliteDatabase>;

/** The Assistant writes its relations as itself, in its own partition of its own database. */
const ACCESS: ContextAccess = { actor_id: "module:assistant", scope: { kind: "personal", id: "assistant" } };

const RELATION_OF = new Map<string, AssistantRelation>(Object.entries(ASSISTANT_RELATIONS).map(([relation, type]) => [type, relation as AssistantRelation]));

/** How a work's objects read: where it started, what it was given, who carries it, what it produced. */
const RANK: Record<AssistantRelation, number> = { origin: 0, material: 1, session: 2, result: 3 };

/** A work, as the source of its relations. */
export interface WorkIdentity { work_id: string; project_id: string }

/** A work as the source of its relations: the partition that owns its objects and executor sessions. */
export function identity(work: Pick<StoredWork, "work_id" | "scope">): WorkIdentity {
  return { work_id: work.work_id, project_id: workPartition(work) };
}

/** A version as a relation keeps it: none when the object has no version. */
export function revisionOf(version: string | number | undefined): string | null {
  return version === undefined || version === null || version === "" ? null : String(version);
}

/** The work has a source as soon as it exists, even if its first round cannot start. */
export function linkWorkOrigin(relations: AssistantRelations, work: Pick<StoredWork, "work_id" | "scope">, context: AssistantContextSnapshot | null, delegated?: AssistantMaterial): void {
  const object = delegated?.explicit && delegated.object && !isExternalSessionMaterial(delegated) ? delegated.object
    : context?.object && !hasExternalSessionContext(context) ? context.object : undefined;
  if (!object) return;
  try { relations.link(identity(work), "origin", { kind: object.kind, id: object.id, revision: revisionOf(object.version) }, "工作从这个对象开始"); }
  catch (error) { hostLog.warn("assistant", "relation_unrecorded", error, { step: "send" }); }
}

/** Record materials only once their Send has been accepted. */
export function linkSentMaterials(relations: AssistantRelations, work: Pick<StoredWork, "work_id" | "scope">, materials: AssistantMaterial[]): void {
  const id = identity(work);
  try {
    for (const material of materials) {
      if (!material.object || isExternalSessionMaterial(material)) continue;
      relations.link(id, "material", { kind: material.object.kind, id: material.object.id, revision: material.draft ? null : revisionOf(material.object.version) },
        material.explicit ? "用户把它加入这一轮" : "用户保留了当前页面的这个对象");
    }
  } catch (error) { hostLog.warn("assistant", "relation_unrecorded", error, { step: "send" }); } // A relation that fails to record never stops the person's Send.
}

/** An object a relation points to: a Plugin's object by its subject kind, in the work's project. */
interface RelatedObject { kind: string; id: string; revision: string | null }

interface WorkRelation {
  relation: AssistantRelation;
  object: RelatedObject;
  recorded_at: string;
  cause: string;
}

/**
 * What a work started from, used, produced and handed to, as Context Ledger edges. The Assistant is the semantic
 * owner: it picks the keys and relation types. Objects stay with their owners; an edge holds the reference and the
 * revision at the time. A later revision of the same relation is a new revision of the same edge, so its history
 * shows each version the work produced.
 */
export class AssistantRelations {
  private readonly ledger;

  /** `changed` hears each work whose links changed, so the work's objects hear of it too (`host.assistant.work.changed`). */
  constructor(db: DatabaseSync, now?: () => Date, changed?: (workId: string) => void) {
    // Its tables are part of the Assistant store's baseline (ASSISTANT_STORE_BASELINE).
    this.ledger = createContextLedger(ledgerDatabase(db), {
      authorize: access => access.actor_id === ACCESS.actor_id && access.scope.kind === ACCESS.scope.kind && access.scope.id === ACCESS.scope.id,
      ...(now ? { now } : {}),
      changed: edge => changed?.(edge.source.id),
    });
  }

  private workRef(work: WorkIdentity): ObjectRef {
    return { module: "assistant", id: work.work_id, version: null, scope: ACCESS.scope, project_id: work.project_id, object_type: "work" };
  }

  private objectRef(work: WorkIdentity, object: RelatedObject): ObjectRef {
    const counter = object.revision !== null && /^[1-9]\d{0,14}$/.test(object.revision) ? Number(object.revision) : null;
    return { module: "plugins", id: object.id, version: counter, ...(object.revision !== null && counter === null ? { revision: object.revision } : {}),
      scope: ACCESS.scope, project_id: work.project_id, object_type: object.kind };
  }

  private key(work: WorkIdentity, relation: AssistantRelation, object: Pick<RelatedObject, "kind" | "id">): string {
    return JSON.stringify([work.work_id, relation, object.kind, object.id]);
  }

  /** Record (or move to a newer revision) one relation. Repeating the same one records nothing new. */
  link(work: WorkIdentity, relation: AssistantRelation, object: RelatedObject, cause: string): void {
    this.ledger.commands.put(ACCESS, { key: this.key(work, relation, object), type: ASSISTANT_RELATIONS[relation],
      source: this.workRef(work), target: this.objectRef(work, object), cause });
  }

  unlink(work: WorkIdentity, relation: AssistantRelation, object: Pick<RelatedObject, "kind" | "id">, cause: string): void {
    this.ledger.commands.remove(ACCESS, this.key(work, relation, object), cause);
  }

  /** Every current relation of one work: by kind of relation, then oldest first. */
  forWork(work: WorkIdentity): WorkRelation[] {
    return this.ledger.query.list(ACCESS, { source: this.workRef(work) }).map(edge => this.view(edge)).filter((row): row is WorkRelation => row !== null)
      .sort((a, b) => RANK[a.relation] - RANK[b.relation] || a.recorded_at.localeCompare(b.recorded_at));
  }

  /** The works that relate to one object in a project, whatever the revision they recorded. */
  forObject(projectId: string, object: Pick<RelatedObject, "kind" | "id">): Array<WorkRelation & { work_id: string }> {
    return this.ledger.query.list(ACCESS).filter(edge => edge.source.module === "assistant" && edge.target.module === "plugins"
      && edge.target.object_type === object.kind && edge.target.id === object.id && edge.target.project_id === projectId)
      .map(edge => { const row = this.view(edge); return row ? { ...row, work_id: edge.source.id } : null; })
      .filter((row): row is WorkRelation & { work_id: string } => row !== null);
  }

  private view(edge: ContextEdge): WorkRelation | null {
    const relation = RELATION_OF.get(edge.type);
    if (!relation || !edge.target.object_type) return null;
    const revision = edge.target.version !== null ? String(edge.target.version) : edge.target.revision ?? null;
    return { relation, object: { kind: edge.target.object_type, id: edge.target.id, revision }, recorded_at: edge.recorded_at, cause: edge.cause };
  }
}

/**
 * An Assistant work changed (created, a round, a state or a link): each object it relates to hears `host.assistant.work.changed@1`, sent
 * to the installation that owns the object's kind in the work's partition, while it runs. Nothing is started or stored for it; a view
 * that lists related works and declared the type in its `refresh.triggers` rereads them. A failed announcement is logged, never the
 * work's failure: the change is already committed.
 */
export async function announceAssistantWorkChanged(homeDirectory: string, store: AssistantStore, actorId: string, workId: string): Promise<void> {
  try {
    let work;
    try { work = store.get(actorId, workId); } catch { return; }
    const id = identity(work);
    const objects = new Map(store.relations.forWork(id).map(row => [JSON.stringify([row.object.kind, row.object.id]), row.object]));
    if (!objects.size) return;
    for (const { projectId, platform } of await runningProjectPlatforms(homeDirectory)) {
      if (projectId !== id.project_id) continue;
      for (const object of objects.values()) {
        const payload: HostAssistantWorkChangedPayload = { work_id: workId, subject: { kind: object.kind, id: object.id } };
        try { platform.hostEvents.notifySubjectOwner(object.kind, { event_type_id: HOST_ASSISTANT_WORK_CHANGED_EVENT, type_version: 1, payload, correlation_id: workId }); }
        catch (error) { hostLog.warn("assistant", "work_change_announce_failed", error, { project_id: projectId }); }
      }
    }
  } catch (error) { hostLog.warn("assistant", "work_change_announce_failed", error); }
}

/**
 * What the person did to one of their Assistant works through the panel, joined to that work (observation-collection design §4「助理」):
 * sending a turn, answering, running or dismissing a suggestion, undoing, reviewing, taking it back. The call's own input and result are
 * the action exit's record under the same call number, as are the rounds a turn started; this record only names the work and the item,
 * so a work's turns, deliveries and the person's responses can be read together. Recorded after the write succeeded; never throws.
 */
export function recordAssistantWorkStep(home: string, store: AssistantStore, step: string, input: unknown, output: unknown): void {
  const asked = input as { work_id?: unknown; item?: unknown }, made = output as { work?: { work_id?: unknown } } | undefined;
  const work_id = typeof asked.work_id === "string" ? asked.work_id : typeof made?.work?.work_id === "string" ? made.work.work_id : undefined;
  const live = work_id ? liveObservation(home) : undefined;
  if (!work_id || !live) return;
  try {
    const projectId = workPartition(store.get(LOCAL_PERSON_ACTOR_ID, work_id));
    const call_id = currentCallId(), item = typeof asked.item === "string" ? asked.item : undefined;
    live.sink("assistant").bind({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], ...(call_id ? { call_id } : {}) })
      .record({ fact: "assistant.work", outcome: "succeeded", stage: step, work: { work_ref: work_id },
        subjects: [{ kind: "assistant_work", id: work_id }, ...(item ? [{ kind: "assistant_item", id: item }] : [])] });
  } catch (error) { hostLog.warn("observation", "assistant_record_failed", error); }
}
