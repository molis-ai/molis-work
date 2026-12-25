import type { ActionCallContext, ActionReference, ActionUserAction, ActionView, ExactActionReference, WorkExecutorSessionOpened } from "@molis-ai/molis-work-contracts/platform/actions";
import type { WorkExecutor } from "../work-executor.js";
import { assistantErrors, originalDecisionRequired, whenThere } from "./assistant-errors.js";
import { identity } from "./assistant-relations.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";

/** The person's own action client in a project, as far as the Assistant's reads of other plugins need it. */
export interface PersonActions {
  discover(): Promise<readonly ActionView[]>;
  discoverOne?(reference: ActionReference): Promise<ActionView | undefined>;
  /** `for_model`: what it answers goes to a model, so a piece the person keeps from AI is refused (`answersModel`); `audit_actor_id` says whose reading it was. */
  invoke(reference: ExactActionReference, input: unknown, as?: Pick<ActionCallContext, "for_model" | "audit_actor_id">): Promise<unknown>;
}

/** An authenticated click in the workbench, held only while that request still counts. */
export interface AssistantPersonDecision {
  readonly project_id: string;
  readonly entry: ActionUserAction | undefined;
  readonly signal: AbortSignal | undefined;
  readonly receipt?: { record(adoptionId: string): void; clear(adoptionId: string): void };
  beforeEffect(): Promise<void>;
  assertCurrent(): void;
}

export function assertPersonDecisionProject(projectId: string | null, decision?: AssistantPersonDecision): void {
  if (!projectId || projectId !== decision?.project_id || !decision.entry) {
    throw originalDecisionRequired();
  }
  decision.assertCurrent();
}

/** The store as these steps use it: a work, its relations, and its executor once the session is known. */
type SessionStore = Pick<AssistantStore, "get" | "update" | "relations">;

/** A work carried by a plugin whose session is known: the executor's own session the work is related to. */
type SessionWork = StoredWork & { executor: { kind: "plugin"; session_id: string } };

/** The work (not archived) that already carries an executor's session, if any. */
function sessionHolder(store: SessionStore, actorId: string, projectId: string, session: { kind: string; id: string }, except?: string): StoredWork | null {
  for (const row of store.relations.forObject(projectId, session)) {
    if (row.relation !== "session" || row.work_id === except) continue;
    const work = whenThere(() => store.get(actorId, row.work_id)); // Gone holds nothing; a store that cannot be read is not a free session.
    if (work && !work.archived) return work;
  }
  return null;
}

/**
 * A new work that continues a session the person started on the executor's own page: the same session, so both entries show
 * one conversation. The session must exist in this project; a session another work already carries stays with it.
 */
export async function adoptSession(store: SessionStore, actorId: string, work: StoredWork, executor: WorkExecutor, sessionId: string, assertCurrent?: () => void): Promise<StoredWork> {
  if (work.executor.kind !== "plugin") throw assistantErrors.invalid("Existing session requires new plugin work", { key: "workbench.assistant.error.new-session-only" });
  const { provider } = executor;
  const { runtime_session_id } = await executor.read(sessionId, 1);
  assertCurrent?.();
  const holder = sessionHolder(store, actorId, identity(work).project_id, { kind: provider.session_kind, id: sessionId }, work.work_id);
  if (holder) throw assistantErrors.conflict("Session already assigned to another work", { key: "workbench.assistant.error.session-taken", args: { title: holder.title } });
  const adopted = store.update(actorId, work.work_id, null, { executor: { ...work.executor, session_id: sessionId, ...(runtime_session_id ? { runtime_session_id } : {}) } });
  store.relations.link(identity(adopted), "session", { kind: provider.session_kind, id: sessionId, revision: null }, `接着用户在「${provider.title}」里开始的会话`);
  return adopted;
}

/** A session the executor just opened for this work is its own from here on, and linked to it. */
export function carriedIn(store: SessionStore, actorId: string, work: StoredWork, { title, session_kind }: Pick<WorkExecutor["provider"], "title" | "session_kind">, { session_id, runtime_session_id }: WorkExecutorSessionOpened): SessionWork {
  if (work.executor.kind !== "plugin") throw assistantErrors.invalid("Work is not assigned to a plugin", { key: "workbench.assistant.error.not-plugin" });
  const opened = store.update(actorId, work.work_id, null, { executor: { ...work.executor, session_id, runtime_session_id } });
  store.relations.link(identity(opened), "session", { kind: session_kind, id: session_id, revision: null }, `「${title}」的会话承接这项工作`);
  return opened as SessionWork;
}

/** The executor's new session for a plugin-carried work that has none yet, linked to the work; opened in `mode` when one is given. */
async function openSession(store: SessionStore, actorId: string, work: StoredWork, executor: WorkExecutor, mode?: string, assertCurrent?: () => void): Promise<SessionWork> {
  const session = await executor.open(work.title, mode ? { mode } : {});
  assertCurrent?.();
  return carriedIn(store, actorId, work, executor.provider, session);
}

/** Choosing a mode and sending for the first time share the opening, even across windows. */
export class ExecutorSessions {
  private readonly opening = new Map<string, Promise<SessionWork>>();

  async ensure(store: SessionStore, actorId: string, workId: string, executor: WorkExecutor, mode?: string, assertCurrent?: () => void): Promise<SessionWork> {
    const pending = this.opening.get(workId);
    if (pending) await pending;
    assertCurrent?.();
    const work = store.get(actorId, workId);
    if (work.executor.kind !== "plugin" || work.executor.plugin_id !== executor.provider.plugin_id) throw assistantErrors.stale("Work executor changed", { key: "workbench.assistant.error.executor-changed" });
    if (work.executor.session_id) {
      if (mode !== undefined) await executor.setMode(work.executor.session_id, mode);
      return work as SessionWork;
    }
    const opening = openSession(store, actorId, work, executor, mode, assertCurrent);
    this.opening.set(workId, opening);
    try { return await opening; }
    finally { this.opening.delete(workId); }
  }
}
