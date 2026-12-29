import type { ActionCallContext, ActionReference, ActionUserAction, ActionView, ExactActionReference, WorkExecutorSessionOpened } from "@molis-ai/molis-work-contracts/platform/actions";
import type { WorkExecutor } from "../work-executor.js";
import { assistantErrors, originalDecisionRequired } from "./assistant-errors.js";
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

/** A session the executor just opened for this work is its own from here on, and linked to it. */
export function carriedIn(store: SessionStore, actorId: string, work: StoredWork, { title, session_kind }: Pick<WorkExecutor["provider"], "title" | "session_kind">, { session_id, runtime_session_id }: WorkExecutorSessionOpened): SessionWork {
  if (work.executor.kind !== "plugin") throw assistantErrors.invalid("Work is not assigned to a plugin", { key: "workbench.assistant.error.not-plugin" });
  const opened = store.update(actorId, work.work_id, null, { executor: { ...work.executor, session_id, runtime_session_id } });
  store.relations.link(identity(opened), "session", { kind: session_kind, id: session_id, revision: null }, `「${title}」的会话承接这项工作`);
  return opened as SessionWork;
}
