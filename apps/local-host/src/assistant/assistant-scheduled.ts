import { createHash } from "node:crypto";
import { ActionError, bindActionHandler, requireSynchronous, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantContextSnapshot, AssistantSendResult, AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import { assistantScheduledActions, type AssistantScheduledRunInput, type AssistantScheduledWork } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { assistantErrors, whenThere } from "./assistant-errors.js";
import type { SendIntent } from "./assistant-inputs.js";
import { stateOf } from "./assistant-present.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { workPartition } from "./assistant-service-shared.js";
import { AGENT_RUN_PERMISSION } from "../plugin-callers.js";

interface ScheduledPorts {
  readonly actorId: string;
  readonly store: Pick<AssistantStore, "create" | "discard" | "get" | "requests" | "rounds">;
  projectTitle(projectId: string): Promise<string | null | undefined>;
  /** How the conversation stands now. */
  state(work: StoredWork): Promise<AssistantWorkState>;
  round(work: StoredWork, runId: string): Promise<Pick<AgentRunView, "phase" | "turns">>;
  start(work: StoredWork, text: string, context: AssistantContextSnapshot | null, intent: SendIntent, caller: { beforeStart(): Promise<void>; assertBeforeStart(): void }): Promise<AssistantSendResult>;
}
/** The project's default folder, held for the round; none when the project has none the Assistant may read. */
type HoldFolder = (project: string) => SendIntent["folder"];

/** What a conversation's state says of its one unattended round. One the Host cannot read now is not called over. */
const STATE: Readonly<Record<AssistantWorkState, AssistantScheduledWork["state"]>> = {
  idle: "failed", queued: "running", running: "running", "waiting-input": "waiting", "waiting-review": "waiting", paused: "waiting", completed: "succeeded",
  failed: "failed", stopped: "failed", "needs-check": "failed", unreadable: "running",
};

/**
 * A time a plugin keeps for the person came, and the Assistant is to do something then (batch 125, decision 78): one ordinary conversation is
 * opened in that project for this one time, and its first round carries out the standing words. Nobody is watching that round, so it only
 * reads (`reportOnlyAuthority`, D-23's least read): its answer is its reply. What the person says there afterwards starts rounds as in any
 * other conversation. The plugin keeps the conversation's id and nothing of what was said, and may ask only about conversations its own times opened.
 */
export class AssistantScheduledWorks {
  constructor(private readonly ports: ScheduledPorts) {}

  async run(input: AssistantScheduledRunInput, project: LocalHostProjectReference, caller: ActionExecutionContext, holdFolder: HoldFolder): Promise<{ work_id: string }> {
    const { store, actorId, projectTitle } = this.ports;
    const surface = caller.host_plugin?.plugin_id;
    if (!surface) throw new ActionError("actions.forbidden", "Only a plugin keeps a schedule", { text_key: "common.error.forbidden" });
    // The scope's default lets an ordinary write through; running the Assistant takes the plugin's own declaration, as `services.agents.run` does.
    if (!caller.permissions.includes(AGENT_RUN_PERMISSION)) throw new ActionError("actions.forbidden", "Plugin did not declare agent:run", { text_key: "common.error.forbidden" });
    await caller.beforeEffect();
    // The plugin's own words for this time, within its project, as an identifier the Assistant keeps.
    const request = `scheduled-${createHash("sha256").update(JSON.stringify([surface, project.project_id, input.request_id])).digest("hex")}`;
    const claim = store.requests.claimRequest(actorId, request);
    if (!claim.claimed) return { work_id: claim.result.work.work_id };
    let handed = false, opened: string | undefined;
    try {
      const held = holdFolder(project.project_id);
      const scopeTitle = await projectTitle(project.project_id).catch(() => null);
      const work = store.create({ actor_id: actorId, title: input.title.trim(), scope: project.project_id, origin: { surface, plugin_id: surface }, project_ref: project, scheduled_by: surface,
        ...(scopeTitle ? { scope_title: scopeTitle } : {}) });
      opened = work.work_id;
      // What it is about goes as the object the conversation is on: only a pointer, read again from its owner for the round.
      const context = input.about ? { source: { surface, title: input.title.trim(), plugin_id: surface }, object: { ...input.about, title: input.title.trim() }, captured_at: new Date().toISOString() } : null;
      const result = await this.ports.start(work, input.text, context, { byHost: true, report_only: true, schedule_label: input.title.trim(), handed: () => { handed = true; },
        ...(held ? { folder: { ...held, directory: { ...held.directory, read_only: true as const }, authority: { readFolder: { canonical_path: held.directory.canonical_path, workspace_id: held.folder.workspace_id } } } } : {}) },
        { beforeStart: async () => { await caller.beforeEffect(); }, assertBeforeStart: () => { caller.signal?.throwIfAborted(); requireSynchronous(caller.assert_authority_current?.(), "Final authority check must be synchronous"); } });
      store.requests.finishRequest(actorId, request, result);
      return { work_id: work.work_id };
    } catch (error) {
      // Nothing reached the model: the empty conversation goes, and the plugin may try this time again.
      if (!handed) {
        store.requests.releaseRequest(actorId, request);
        if (opened) store.discard(actorId, opened);
      }
      throw error;
    }
  }

  async read(ids: readonly string[], projectId: string, withReply: boolean, plugin: string | undefined): Promise<{ works: AssistantScheduledWork[] }> {
    const works = await Promise.all(ids.map(async (work_id): Promise<AssistantScheduledWork> => {
      const work = whenThere(() => this.ports.store.get(this.ports.actorId, work_id));
      // Another project's conversation, or one this plugin's time did not open, is no more there than one that was deleted.
      if (!work || plugin === undefined || work.scheduled_by !== plugin || workPartition(work) !== projectId) return { work_id, state: "gone", reply: null };
      // The time's own round is the first. What the person went on to say there changes neither how it went nor what it answered.
      const [first, later] = this.ports.store.rounds(work_id);
      const read = first && (later || withReply) ? await this.ports.round(work, first.run_id).catch(() => null) : null;
      const state = STATE[!later ? await this.ports.state(work) : read ? stateOf(read.phase, false) : "unreadable"];
      const said = state === "running" ? undefined : read?.turns.filter(turn => turn.kind === "assistant" && turn.text?.trim()).at(-1);
      return { work_id, state, reply: withReply ? said?.text ?? null : null };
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
    bindActionHandler(assistantScheduledActions.read, (input, caller) => service().read(input.work_ids, here(caller), input.with_reply === true, caller.host_plugin?.plugin_id)),
  ] };
}
