import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { ActionCallContext, ActionClient, ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { WORK_ASSET_BUNDLE_FORMAT, WORK_ASSET_BUNDLE_MAX_BYTES, WORK_ASSET_BUNDLE_VERSION, WORK_ASSET_VERSION_MAX_BYTES, type ArtifactReference, type ArtifactVersionRecord, type WorkAssetBundle, type WorkAssetContent, type WorkAssetVersion } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ImError, clientId, textInput } from "../errors.js";
import { transaction, type ServerDatabase } from "../database.js";
import { Identity, type Member, type Role, type Session } from "../identity.js";
import { ServerEvents } from "../events.js";

export interface ProjectScope { id: string; title: string; item_ids: string[]; artifacts: ArtifactReference[] }
export interface ProgressCommand { command_id: string; project_id: string; item_id: string; cursor: number; summary: string; next_step: string; next_actor: string }
interface BoundActions { client: ActionClient; caller: ActionCallContext }
export type ActionFactory = (input: { projectId: string; memberId: string; validate: () => void; signal: AbortSignal }) => BoundActions;
interface WorkItemProjection { item_id: string; title: string; outcome: string; status: string; cursor: number; can_record: boolean; summary: string; next_step: string; next_actor: string; updated_at: string | null }
/** What `artifacts.read` answers for one version; with `bytes_up_to`, the bytes it carried or how many it held back. */
interface ArtifactRead { selected: ArtifactVersionRecord | null; content_base64?: string; original_base64?: string; withheld_bytes?: number }

/** Platform actions Continuity uses directly (independent of any project plugin). */
export const CONTINUITY_BASE_ACTIONS = [
  { capability_id: "artifacts.read", provider_id: "system.artifacts" },
] as const satisfies readonly ActionReference[];

async function readArtifactAction(bound: BoundActions, input: unknown): Promise<ArtifactRead> {
  const reference = CONTINUITY_BASE_ACTIONS[0];
  await bound.caller.validate_authority?.(reference);
  bound.caller.signal?.throwIfAborted();
  const result = await bound.client.invoke(bound.caller, reference, input);
  await bound.caller.validate_authority?.(reference);
  return result as ArtifactRead;
}

function count(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) throw new ImError("im.continuity.invalid_version", "Invalid work item version", 400, { text_key: "common.error.invalid" });
  return Number(value);
}

export function progressInput(value: Record<string, unknown>, projectId: string): ProgressCommand {
  const allowed = ["command_id", "project_id", "item_id", "cursor", "summary", "next_step", "next_actor"];
  if (Object.keys(value).some(k => !allowed.includes(k)) || value.project_id !== projectId) {
    throw new ImError("im.continuity.invalid_input", "Progress input has unexpected fields or a different project", 400, { text_key: "common.error.invalid" });
  }
  const optional = (v: unknown) => v === "" || v === undefined ? "" : textInput(v, "followup");
  return {
    command_id: clientId(value.command_id),
    project_id: projectId,
    item_id: textInput(value.item_id, "id", 128),
    cursor: count(value.cursor),
    summary: textInput(value.summary, "progress"),
    next_step: optional(value.next_step),
    next_actor: optional(value.next_actor),
  };
}

export class ContinuityService {
  private readonly active = new Set<{ session: Session; projectId: string; controller: AbortController }>();
  constructor(readonly db: ServerDatabase, readonly identity: Identity, readonly events: ServerEvents, private readonly factory: ActionFactory) {}
  static validateProject(scope: ProjectScope) {
    if (!scope || typeof scope !== "object") throw new ImError("im.continuity.invalid_scope", "Missing or malformed project sharing scope", 400, { text_key: "workbench.local-collab.error.scope-required" });
    textInput(scope.id, "id", 128);
    textInput(scope.title, "project");
    if (!Array.isArray(scope.item_ids) || !Array.isArray(scope.artifacts)) {
      throw new ImError("im.continuity.invalid_scope", "Missing or malformed project sharing scope", 400, { text_key: "workbench.local-collab.error.scope-required" });
    }
    scope.item_ids.forEach(id => textInput(id, "id", 128));
    return scope.artifacts.map(ref => {
      if (!isUuid(ref?.version_uuid)) throw new ImError("im.continuity.invalid_version", "Invalid shared artifact version UUID", 400, { text_key: "common.error.invalid" });
      return { version_uuid: ref.version_uuid };
    });
  }
  /** Local operator API, never exposed as a browser mutation. Existing ids are required. */
  registerProject(scope: ProjectScope, ownerId: string): void {
    const artifacts = ContinuityService.validateProject(scope);
    transaction(this.db, () => {
      const old = this.db.prepare("SELECT owner_id FROM mw_projects WHERE id=?").get(scope.id) as { owner_id: string } | undefined;
      if (old && old.owner_id !== ownerId) throw new ImError("im.continuity.owner_conflict", "Project belongs to another member", 409, { text_key: "workbench.local-collab.error.owner-conflict" });
      this.db.prepare("INSERT INTO mw_projects VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,scope_json=excluded.scope_json").run(scope.id, scope.title, ownerId, JSON.stringify({ item_ids: scope.item_ids, artifacts }));
      this.db.prepare("INSERT OR IGNORE INTO mw_access VALUES (?,?,'owner')").run(scope.id, ownerId);
    });
  }
  /** Desktop reconnects carry the catalog name only. Membership and shared items stay local. */
  syncProjectTitle({ id, title }: Pick<ProjectScope, "id" | "title">): void {
    this.db.prepare("UPDATE mw_projects SET title=? WHERE id=? AND title<>?").run(title, id, title);
  }
  /** The member a registered project belongs to, or null when it is not registered. */
  projectOwner(projectId: string): Member | null {
    return this.db.prepare("SELECT m.id,m.display_name FROM mw_projects p JOIN mw_members m ON m.id=p.owner_id WHERE p.id=?").get(projectId) as Member | undefined ?? null;
  }
  /**
   * Everyone a registered project belongs to, the owner of the first one first. Only this machine's operator registers projects, so
   * someone who was invited is never among them, whatever they can reach.
   */
  projectOwners(): Member[] {
    return this.db.prepare("SELECT m.id,m.display_name FROM mw_projects p JOIN mw_members m ON m.id=p.owner_id GROUP BY m.id ORDER BY MIN(p.rowid)").all() as Member[];
  }
  /**
   * Closes every registered project that is not in `allowed`: its members lose access and its open invitations stop working.
   * The records and history stay, so listing a project again restores only its owner. Returns the ids it closed.
   */
  closeProjectsExcept(allowed: ReadonlySet<string>): string[] {
    return transaction(this.db, () => {
      const closed = (this.db.prepare("SELECT id FROM mw_projects").all() as { id: string }[]).map(project => project.id).filter(id => !allowed.has(id));
      for (const id of closed) {
        this.db.prepare("DELETE FROM mw_access WHERE project_id=?").run(id);
        this.db.prepare("UPDATE mw_codes SET consumed=1 WHERE project_id=? AND kind='invite'").run(id);
      }
      return closed;
    });
  }
  scope(projectId: string): ProjectScope {
    const row = this.db.prepare("SELECT title,scope_json FROM mw_projects WHERE id=?").get(projectId) as { title: string; scope_json: string } | undefined;
    if (!row) throw new ImError("im.continuity.not_found", "Shared project not found", 404, { text_key: "workbench.index.project-not-found" });
    return { ...JSON.parse(row.scope_json), id: projectId, title: row.title };
  }
  projects(session: Session) {
    const member = this.identity.requireMember(session);
    return this.db.prepare("SELECT p.id,p.title,a.role FROM mw_projects p JOIN mw_access a ON a.project_id=p.id WHERE a.member_id=? ORDER BY p.rowid").all(member.id) as { id: string; title: string; role: Role }[];
  }
  members(projectId: string) {
    return this.db.prepare("SELECT m.id,m.display_name,a.role FROM mw_access a JOIN mw_members m ON m.id=a.member_id WHERE a.project_id=? ORDER BY a.rowid").all(projectId) as { id: string; display_name: string; role: Role }[];
  }
  private async authorized<T>(session: Session, projectId: string, minimum: Role, operation: (bound: BoundActions, validate: () => void, role: Role) => Promise<T>): Promise<T> {
    const member = this.identity.requireMember(session), controller = new AbortController();
    const validate = () => { controller.signal.throwIfAborted(); return this.identity.access(session, projectId, minimum); };
    const active = { session, projectId, controller };
    this.active.add(active);
    try {
      const role = validate();
      const bound = this.factory({ projectId, memberId: member.id, validate, signal: controller.signal });
      await bound.client.discover(bound.caller);
      validate();
      const result = await operation(bound, validate, role);
      validate();
      return result;
    } finally { this.active.delete(active); }
  }
  private items(itemIds: string[]): WorkItemProjection[] {
    if (!itemIds.length) return [];
    throw new ImError("im.continuity.progress_unavailable", "No progress provider enabled for this project", 503, { text_key: "workbench.local-collab.error.progress-unavailable" });
  }
  private async artifacts(bound: BoundActions, scope: ProjectScope): Promise<ArtifactVersionRecord[]> {
    const records: ArtifactVersionRecord[] = [];
    for (const reference of scope.artifacts) records.push(selectedRecord(await readArtifactAction(bound, { reference, with_content: true }), reference));
    return records;
  }
  async read(session: Session, projectId: string) {
    return this.authorized(session, projectId, "viewer", async (bound, validate, role) => {
      const scope = this.scope(projectId);
      if (role !== "owner") assertNothingPrivate(scope);
      const items = this.items(scope.item_ids);
      const artifacts = await this.artifacts(bound, scope);
      validate();
      return {
        project: { id: scope.id, title: scope.title, role },
        items,
        artifacts: artifacts.map(a => ({
          version_uuid: a.version_uuid, artifact_id: a.artifact_id, version: a.version, title: a.title,
          plugin_id: a.producer_plugin_id, availability: a.availability,
          content: a.payload !== null ? (typeof a.payload === "string" ? a.payload : JSON.stringify(a.payload, null, 2)) : "",
        })),
        members: this.members(projectId),
      };
    });
  }
  async invite(session: Session, projectId: string, role: unknown) {
    if (role !== "viewer" && role !== "editor") throw new ImError("im.continuity.invalid_role", "Invalid invitation role", 400, { text_key: "workbench.local-collab.error.role-required" });
    return this.authorized(session, projectId, "owner", async (_bound, validate) => {
      assertNothingPrivate(this.scope(projectId));
      validate();
      return this.identity.code("invite", session.member_id!, { projectId, role, session });
    });
  }
  revoke(session: Session, projectId: string, memberId: string): void {
    this.identity.access(session, projectId, "owner");
    if (memberId === session.member_id) throw new ImError("im.continuity.owner_required", "Project owner cannot revoke their own access", 409, { text_key: "workbench.local-collab.error.owner-required" });
    transaction(this.db, () => {
      this.db.prepare("DELETE FROM mw_access WHERE project_id=? AND member_id=? AND role!='owner'").run(projectId, memberId);
      // Outstanding project invites are invalidated too; an old link cannot restore access.
      this.db.prepare("UPDATE mw_codes SET consumed=1 WHERE project_id=? AND kind='invite'").run(projectId);
      this.events.append({ scopeKind: "project", scopeId: projectId, kind: "access", entityId: memberId });
    });
    for (const active of this.active) {
      if (active.projectId === projectId && active.session.member_id === memberId) {
        active.controller.abort(new ImError("im.identity.forbidden", "Project access revoked", 403, { text_key: "workbench.local-collab.error.access-revoked" }));
      }
    }
    this.events.notify();
  }
  deviceRevoked(deviceId: string): void {
    for (const active of this.active) {
      if (active.session.id === deviceId) {
        active.controller.abort(new ImError("im.identity.unauthenticated", "Device disconnected", 401, { text_key: "workbench.local-collab.error.device-expired" }));
      }
    }
    this.events.notify();
  }
  async progress(session: Session, input: ProgressCommand): Promise<{ saved: true; event_id: string; replayed: boolean }> {
    return this.authorized(session, input.project_id, "editor", async () => {
      if (!this.scope(input.project_id).item_ids.includes(input.item_id)) throw new ImError("im.continuity.item_denied", "Work item outside the sharing scope", 403, { text_key: "workbench.local-collab.error.item-denied" });
      throw new ImError("im.continuity.progress_unavailable", "No progress provider enabled for this project", 503, { text_key: "workbench.local-collab.error.progress-unavailable" });
    });
  }
  /**
   * The work-assets bundle of the versions this project shares (batch 111-3b): each with its body, read through the 成果库 for this member as any
   * read of it is (C-11). A body that is not JSON, and the original an imported file keeps beside its body, travel as base64. A version over
   * the per-version limit, one that no longer fits in the bundle, and one whose body cannot be read come without it and say why; the page tells
   * the person which. Nothing else of the project travels: no event history, permissions or acceptance records, and no paths or credentials.
   */
  async assets(session: Session, projectId: string): Promise<WorkAssetBundle> {
    return this.authorized(session, projectId, "viewer", async (bound, validate, role) => {
      const scope = this.scope(projectId);
      if (role !== "owner") assertNothingPrivate(scope);
      const artifacts: WorkAssetVersion[] = [];
      let carried = 0;
      for (const reference of scope.artifacts) {
        const bytes_up_to = Math.min(WORK_ASSET_VERSION_MAX_BYTES, WORK_ASSET_BUNDLE_MAX_BYTES - carried);
        const read = await readArtifactAction(bound, { reference, with_content: true, bytes_up_to });
        const a = selectedRecord(read, reference), content = bundledContent(a, read);
        if (content.kind !== "unavailable") carried += a.size_bytes + (read.original_base64 === undefined ? 0 : Buffer.byteLength(read.original_base64, "base64"));
        artifacts.push({
          version_uuid: a.version_uuid, artifact_id: a.artifact_id, version: a.version, artifact_type_id: a.artifact_type_id, schema_version: a.schema_version,
          owner_actor_id: a.owner_actor_id, producer: { plugin_id: a.producer_plugin_id },
          content, content_digest: a.content_digest, size_bytes: a.size_bytes, metadata: typeof a.metadata.title === "string" ? { title: a.metadata.title } : {}, scope: a.scope,
          // A 成果 travels with its origin, title and media type; its trace names process items that stay on the source device.
          origin: a.origin, title: a.title, media_type: a.media_type, trace: [], availability: a.availability, lifecycle_state: a.lifecycle_state, supersedes_version: null,
        });
      }
      this.items(scope.item_ids);
      validate();
      return {
        format: WORK_ASSET_BUNDLE_FORMAT, version: WORK_ASSET_BUNDLE_VERSION, source_project_id: projectId, title: scope.title, sections: [], artifacts,
        dependencies: artifacts.map(a => ({ plugin_id: a.producer.plugin_id, credential_required: a.content.kind === "unavailable" && a.content.reason === "unavailable" })),
      };
    });
  }
}

/** Every fixed version is its owner's own: a project that has selected any admits no other member and answers none. */
function assertNothingPrivate(scope: ProjectScope): void {
  if (scope.artifacts.length) throw new ImError("im.continuity.private_artifact", "Shared version is still private", 403, { text_key: "workbench.local-collab.error.artifact-private" });
}

/** The version a read answered, once it is the one asked for. */
function selectedRecord(result: ArtifactRead, reference: ProjectScope["artifacts"][number]): ArtifactVersionRecord {
  if (!result.selected || result.selected.version_uuid !== reference.version_uuid) throw new ImError("im.continuity.artifact_missing", "Shared artifact version unavailable", 503, { text_key: "workbench.local-collab.error.artifact-unavailable" });
  return result.selected;
}

/**
 * A version's body as the bundle carries it: JSON (with the original an imported file keeps beside it), bytes, or why it has none. A version
 * the 成果库 held back is over the per-version limit, or no longer fits in what the bundle has left.
 */
function bundledContent(record: ArtifactVersionRecord, read: ArtifactRead): WorkAssetContent {
  if (read.withheld_bytes !== undefined) return { kind: "unavailable", reason: read.withheld_bytes > WORK_ASSET_VERSION_MAX_BYTES ? "too_large" : "bundle_full" };
  if (read.content_base64 !== undefined) return { kind: "bytes", data_base64: read.content_base64 };
  if (record.payload === null) return { kind: "unavailable", reason: "unavailable" };
  return { kind: "json", payload: record.payload, ...read.original_base64 === undefined ? {} : { original: { data_base64: read.original_base64 } } };
}
