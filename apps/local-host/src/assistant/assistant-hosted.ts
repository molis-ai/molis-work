import { createHash } from "node:crypto";
import { requireSynchronous, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantContextSnapshot, AssistantMaterial, AssistantSendResult, AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import type { SendIntent } from "./assistant-inputs.js";
import { stateOf } from "./assistant-present.js";
import type { AssistantStore, StoredRound, StoredWork } from "./assistant-store.js";

/** Conversations the Host opens for something a plugin keeps: a time that came, a step of a workflow. One request opens one, and its first round is that request's, with those the Host goes on with. */
export interface HostedPorts {
  readonly actorId: string;
  readonly store: Pick<AssistantStore, "create" | "discard" | "get" | "requests" | "rounds">;
  projectTitle(projectId: string): Promise<string | null | undefined>;
  /** How the conversation stands now. */
  state(work: StoredWork): Promise<AssistantWorkState>;
  round(work: StoredWork, runId: string): Promise<Pick<AgentRunView, "phase" | "turns">>;
  start(work: StoredWork, text: string, materials: AssistantMaterial[], context: AssistantContextSnapshot | null, intent: SendIntent, caller: { beforeStart(): Promise<void>; assertBeforeStart(): void }): Promise<AssistantSendResult>;
}
/** The project's default folder, held for the round; none when the project has none the Assistant may read. */
export type HoldFolder = (project: string) => SendIntent["folder"];

export type HostedState = "running" | "waiting" | "succeeded" | "failed";
/** What a conversation's state says of its first round. One the Host cannot read now is not called over. */
export const HOSTED_STATE: Readonly<Record<AssistantWorkState, HostedState>> = {
  idle: "failed", queued: "running", running: "running", "waiting-input": "waiting", "waiting-review": "waiting", paused: "waiting", completed: "succeeded",
  failed: "failed", stopped: "failed", "needs-check": "failed", unreadable: "running",
};

interface HostedRequest {
  /** What this kind of opening is called, and whose request it is: the same words from another plugin or project are another request. */
  readonly kind: string;
  readonly surface: string;
  readonly request_id: string;
  readonly title: string;
  readonly text: string;
  readonly materials?: AssistantMaterial[];
  readonly project: LocalHostProjectReference;
  readonly mark: Pick<StoredWork, "scheduled_by" | "handed_by" | "handed_for" | "told_as">;
  readonly context: AssistantContextSnapshot | null;
  readonly intent: SendIntent;
  /** The conversation before its first round: the role it runs as. */
  prepare?(work: StoredWork): Promise<StoredWork>;
}

/** Opens the conversation and starts its first round, once per request. Nothing is left when nothing reached the model. */
export async function openHostedWork(ports: HostedPorts, request: HostedRequest, caller: ActionExecutionContext): Promise<{ work_id: string }> {
  const { store, actorId } = ports, { project, surface, title } = request;
  await caller.beforeEffect();
  // The plugin's own words for this request, within its project, as an identifier the Assistant keeps.
  const key = `${request.kind}-${createHash("sha256").update(JSON.stringify([surface, project.project_id, request.request_id])).digest("hex")}`;
  const claim = store.requests.claimRequest(actorId, key);
  if (!claim.claimed) return { work_id: claim.result.work.work_id };
  let handed = false, opened: string | undefined;
  try {
    const scopeTitle = await ports.projectTitle(project.project_id).catch(() => null);
    let work = store.create({ actor_id: actorId, title: title.trim(), scope: project.project_id, origin: { surface, plugin_id: surface }, project_ref: project, ...request.mark, ...(scopeTitle ? { scope_title: scopeTitle } : {}) });
    opened = work.work_id;
    work = await request.prepare?.(work) ?? work;
    const result = await ports.start(work, request.text, request.materials ?? [], request.context, { ...request.intent, handed: () => { handed = true; } },
      { beforeStart: async () => { await caller.beforeEffect(); }, assertBeforeStart: () => { caller.signal?.throwIfAborted(); requireSynchronous(caller.assert_authority_current?.(), "Final authority check must be synchronous"); } });
    store.requests.finishRequest(actorId, key, result);
    return { work_id: work.work_id };
  } catch (error) {
    // Nothing reached the model: the empty conversation goes, and the plugin may ask again.
    if (!handed) {
      store.requests.releaseRequest(actorId, key);
      if (opened) store.discard(actorId, opened);
    }
    throw error;
  }
}

/** A round nobody but the Host or the Assistant itself asked for. */
export const goesOnWithIt = ({ written_by }: Pick<StoredRound, "written_by">): boolean => written_by === "host" || written_by === "assistant";
/**
 * How the request went: the round it was asked in, and those the Host went on with by itself, after a wait or a part handed back. It is over with the
 * last of them. What the person went on to say there changes neither how it went nor what it answered.
 */
export async function hostedOutcome(ports: HostedPorts, work: StoredWork, withReply: boolean): Promise<{ state: HostedState; reply: string | null }> {
  const rounds = ports.store.rounds(work.work_id), at = rounds.findIndex((round, index) => index > 0 && !goesOnWithIt(round)), later = at > 0, own = (later ? rounds.slice(0, at) : rounds).at(-1);
  const read = own && (later || withReply) ? await ports.round(work, own.run_id).catch(() => null) : null;
  const state = HOSTED_STATE[!later ? await ports.state(work) : read ? stateOf(read.phase, false) : "unreadable"];
  const said = state === "running" ? undefined : read?.turns.filter(turn => turn.kind === "assistant" && turn.text?.trim()).at(-1);
  return { state, reply: withReply ? said?.text ?? null : null };
}
