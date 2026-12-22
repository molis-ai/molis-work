import { ActionError, bindActionHandler, requireSynchronous, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AssistantContextSnapshot, AssistantSendResult, AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import { assistantScheduledActions, type AssistantScheduledWork } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { assistantErrors, whenThere } from "./assistant-errors.js";
import type { SendIntent } from "./assistant-inputs.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { workPartition } from "./assistant-service-shared.js";

interface ScheduledPorts {
  readonly actorId: string;
  readonly store: Pick<AssistantStore, "create" | "discard" | "get" | "requests">;
  projectTitle(projectId: string): Promise<string | null | undefined>;
  state(work: StoredWork): Promise<AssistantWorkState>;
  reply(work: StoredWork): Promise<string | undefined>;
  start(work: StoredWork, text: string, context: AssistantContextSnapshot | null, intent: SendIntent, caller: { beforeStart(): Promise<void>; assertBeforeStart(): void }): Promise<AssistantSendResult>;
}
type HoldFolder = (project: string, id: string) => NonNullable<SendIntent["folder"]>;
type RunInput = InferActionInput<typeof assistantScheduledActions.run.action.input_schema>;

/** What a conversation's state says of its one unattended round. One the Host cannot read now is not called over. */
const STATE: Readonly<Record<AssistantWorkState, AssistantScheduledWork["state"]>> = {
  idle: "failed", running: "running", "waiting-input": "waiting", "waiting-review": "waiting", paused: "waiting", completed: "succeeded",
  failed: "failed", stopped: "failed", "needs-check": "failed", unreadable: "running",
};

/**
 * A time a plugin keeps for the person came, and the Assistant is to do something then (batch 125, decision 78): one ordinary conversation is
 * opened in that project for this one time, and its first round carries out the standing words. Nobody is watching that round, so it only
 * reads (`reportOnlyAuthority`, D-23's least read): its answer is its reply. What the person says there afterwards starts rounds as in any
 * other conversation. The plugin keeps the conversation's id and nothing of what was said.
 */
export class AssistantScheduledWorks {
  constructor(private readonly ports: ScheduledPorts) {}

  async run(input: RunInput, project: LocalHostProjectReference, caller: ActionExecutionContext, holdFolder: HoldFolder): Promise<{ work_id: string }> {
    const { store, actorId, projectTitle } = this.ports;
    const surface = caller.host_plugin?.plugin_id;
    if (!surface) throw new ActionError("actions.forbidden", "Only a plugin keeps a schedule", { text_key: "common.error.forbidden" });
    await caller.beforeEffect();
    const claim = store.requests.claimRequest(actorId, `scheduled:${surface}:${input.request_id}`);
    if (!claim.claimed) return { work_id: claim.result.work.work_id };
    let handed = false, opened: string | undefined;
    try {
      const held = input.folder_id === undefined ? undefined : holdFolder(project.project_id, input.folder_id);
      const scopeTitle = await projectTitle(project.project_id).catch(() => null);
      const work = store.create({ actor_id: actorId, title: input.title.trim(), scope: project.project_id, origin: { surface, plugin_id: surface }, project_ref: project,
        ...(scopeTitle ? { scope_title: scopeTitle } : {}) });
      opened = work.work_id;
      // What it is about goes as the object the conversation is on: only a pointer, read again from its owner for the round.
      const context = input.about ? { source: { surface, title: input.title.trim(), plugin_id: surface }, object: { ...input.about, title: input.title.trim() }, captured_at: new Date().toISOString() } : null;
      const result = await this.ports.start(work, input.text, context, { byHost: true, report_only: true, schedule_label: input.title.trim(), handed: () => { handed = true; },
        ...(held ? { folder: { ...held, directory: { ...held.directory, read_only: true as const }, authority: { readFolder: { canonical_path: held.directory.canonical_path, workspace_id: input.folder_id! } } } } : {}) },
        { beforeStart: async () => { await caller.beforeEffect(); }, assertBeforeStart: () => { caller.signal?.throwIfAborted(); requireSynchronous(caller.assert_authority_current?.(), "Final authority check must be synchronous"); } });
      store.requests.finishRequest(actorId, `scheduled:${surface}:${input.request_id}`, result);
      return { work_id: work.work_id };
    } catch (error) {
      // Nothing reached the model: the empty conversation goes, and the plugin may try this time again.
      if (!handed) {
        store.requests.releaseRequest(actorId, `scheduled:${surface}:${input.request_id}`);
        if (opened) store.discard(actorId, opened);
      }
      throw error;
    }
  }

  async read(ids: readonly string[], projectId: string, withReply: boolean): Promise<{ works: AssistantScheduledWork[] }> {
    const works = await Promise.all(ids.map(async (work_id): Promise<AssistantScheduledWork> => {
      const work = whenThere(() => this.ports.store.get(this.ports.actorId, work_id));
      // Another project's conversation is no more there than one that was deleted.
      if (!work || workPartition(work) !== projectId) return { work_id, state: "gone", reply: null };
      const state = STATE[await this.ports.state(work)];
      return { work_id, state, reply: withReply && state !== "running" ? await this.ports.reply(work) ?? null : null };
    }));
    return { works };
  }
}

export function assistantScheduledRegistration(service: () => AssistantScheduledWorks, project: (projectId: string) => Promise<LocalHostProjectReference>, holdFolder: HoldFolder): { definitions: ActionDefinition[]; handlers: ActionHandlerBinding[] } {
  const here = (caller: ActionExecutionContext) => {
    if (caller.project_id === null) throw assistantErrors.scope("Scheduled conversation requires a project", { key: "common.error.project-required" });
    return caller.project_id;
  };
  return { definitions: Object.values(assistantScheduledActions), handlers: [
    bindActionHandler(assistantScheduledActions.run, async (input, caller) => service().run(input, await project(here(caller)), caller, holdFolder)),
    bindActionHandler(assistantScheduledActions.read, (input, caller) => service().read(input.work_ids, here(caller), input.with_reply === true)),
  ] };
}
