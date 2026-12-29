import { workPartition } from "./assistant-service-shared.js";
import type { StoredWork } from "./assistant-store.js";
import type { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import type { ContextAccess, ContextEdge, ContextLedgerApi, ObjectRef } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { ASSISTANT_RELATIONS, type AssistantContextSnapshot, type AssistantMaterial, type AssistantRelation } from "@molis-ai/molis-work-contracts/services/assistant";
import { hasExternalSessionContext, isExternalSessionMaterial } from "./assistant-external-sessions.js";
import { hostLog } from "@molis-ai/molis-work-host-base";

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
  try { relations.link(identity(work), "origin", { kind: object.kind, id: object.id, revision: revisionOf(object.version) }, "assistant.opened_on"); }
  catch (error) { hostLog.warn("assistant", "relation_unrecorded", error, { step: "send" }); }
}

/** Record materials only once their Send has been accepted. */
export function linkSentMaterials(relations: AssistantRelations, work: Pick<StoredWork, "work_id" | "scope">, materials: AssistantMaterial[]): void {
  const id = identity(work);
  try {
    for (const material of materials) {
      if (!material.object || isExternalSessionMaterial(material)) continue;
      relations.link(id, "material", { kind: material.object.kind, id: material.object.id, revision: material.draft ? null : revisionOf(material.object.version) },
        material.explicit ? "assistant.attached" : "assistant.kept_from_page");
    }
  } catch (error) { hostLog.warn("assistant", "relation_unrecorded", error, { step: "send" }); } // A relation that fails to record never stops the person's Send.
}

/** The Context Ledger the relations are kept in, on the connection of the Assistant's own tables, opened for this one owner. */
export type OpenRelationsLedger = (db: ReturnType<typeof openHomeSqliteDatabase>, options: RelationsLedgerOptions) => ContextLedgerApi;
export interface RelationsLedgerOptions { authorize(access: ContextAccess): boolean; now?: () => Date; changed(edge: ContextEdge): void }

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
  constructor(open: (options: RelationsLedgerOptions) => ContextLedgerApi, now?: () => Date, changed?: (workId: string) => void) {
    this.ledger = open({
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

  /** Record (or move to a newer revision) one relation. Repeating the same one records nothing new. `cause`: a code for what brought it about, kept in its history and read by nobody but a developer. */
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
