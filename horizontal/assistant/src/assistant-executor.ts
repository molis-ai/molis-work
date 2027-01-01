import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { RelayedWords, TaskPromptDelivery } from "@molis-ai/molis-work-service-agent-host";
import type { OwnedPrompt, PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { ActionCallContext, ActionReference, ActionUserAction, ActionView, ExactActionReference, WorkExecutorSessionOpened, HostOfferedOriginalInput, WorkExecutorTelling } from "@molis-ai/molis-work-contracts/platform/actions";
import type { GivenWith } from "./assistant-service-shared.js";
import type { WorkExecutor } from "./work-executor.js";
import { assistantErrors, originalDecisionRequired } from "./assistant-errors.js";
import { identity } from "./assistant-relations.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";

/** The person's own action client in a project, as far as the Assistant's reads of other plugins need it. */
export interface PersonActions {
  /** With `select`, only the actions it keeps are checked and listed. */
  discover(select?: (definition: Pick<ActionView, "action">) => boolean): Promise<readonly ActionView[]>;
  discoverOne?(reference: ActionReference): Promise<ActionView | undefined>;
  /** `for_model` keeps excluded material from the model (`answersModel`), `audit_actor_id` says whose reading it was.
   * `assertCurrent` keeps the initiating work's check alongside the person's for this call alone. */
  invoke(reference: ExactActionReference, input: unknown, as?: Pick<ActionCallContext, "for_model" | "audit_actor_id"> & { assertCurrent?(): void }): Promise<unknown>;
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
export function carriedIn(store: SessionStore, actorId: string, work: StoredWork, { session_kind }: Pick<WorkExecutor["provider"], "session_kind">, { session_id, runtime_session_id }: WorkExecutorSessionOpened): SessionWork {
  if (work.executor.kind !== "plugin") throw assistantErrors.invalid("Work is not assigned to a plugin", { key: "workbench.assistant.error.not-plugin" });
  const opened = store.update(actorId, work.work_id, null, { executor: { ...work.executor, session_id, runtime_session_id } });
  store.relations.link(identity(opened), "session", { kind: session_kind, id: session_id, revision: null }, "assistant.session");
  return opened as SessionWork;
}

/** What one Assistant dispatch hands the executor beyond the action input: original text, named Skills, whose words open it. */
export interface ExecutorHanded {
  pageInstruction?: OwnedPrompt;
  /** The pieces of work it is for (`StoredWork.handed_for`): what the executor changes meanwhile was changed for them. */
  pieces_of_work?: ActionCallContext["pieces_of_work"];
  /** The plugins given what comes of it, and what nothing is read by for it (`givenWith`): the executor's rounds are kept as narrow. */
  given?: GivenWith;
  roles?: { start(): TaskPromptDelivery | undefined; uses: readonly PromptUse[] };
  original?: Omit<HostOfferedOriginalInput, "action">;
  /** What the Assistant itself has a part do that another plugin took: its round there opens with these words, and they are not the person's (S-agent-handover). */
  own_words?: string;
  /** Words a page wrote for the person, for the executor's steer: what its round shows instead of the text the model gets. */
  relayed?: RelayedWords;
  /** The delegating round's frozen named list (specs/archive/capability-pack/contract-design.md §2.3, `from: "host"`). */
  skills?: readonly SkillSelection[];
  /** What whoever has the round started tells the person of it itself (`frozen.caller_tells`). */
  tells?: readonly WorkExecutorTelling[];
}
