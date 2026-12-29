import { ActionError, bindActionHandler, pluginsBehind, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { assistantScheduledActions, type AssistantScheduledRunInput, type AssistantScheduledWork } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { assistantErrors, whenThere } from "./assistant-errors.js";
import { hostedOutcome, openHostedWork, type HoldFolder, type HostedPorts } from "./assistant-hosted.js";
import { workPartition } from "./assistant-service-shared.js";
import { declaredChannel } from "@molis-ai/molis-work-service-notifications";
import { AGENT_RUN_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";

export interface ScheduledWorks {
  run(input: AssistantScheduledRunInput, project: LocalHostProjectReference, caller: ActionExecutionContext, holdFolder: HoldFolder): Promise<{ work_id: string }>;
  read(ids: readonly string[], projectId: string, withReply: boolean, plugin: string | undefined): Promise<{ works: AssistantScheduledWork[] }>;
}

/**
 * A time a plugin keeps for the person came, and the Assistant is to do something then (batch 125, decision 78): one ordinary conversation is
 * opened in that project for this one time, and its first round carries out the standing words. Nobody is watching that round, so it only
 * reads (`reportOnlyAuthority`, D-23's least read): its answer is its reply. What the person says there afterwards starts rounds as in any
 * other conversation. The plugin keeps the conversation's id and nothing of what was said, and may ask only about conversations its own times opened.
 */
export function createScheduledWorks(ports: HostedPorts): ScheduledWorks {
  return {
    async run(input: AssistantScheduledRunInput, project: LocalHostProjectReference, caller: ActionExecutionContext, holdFolder: HoldFolder): Promise<{ work_id: string }> {
      const surface = caller.host_plugin?.plugin_id;
      if (!surface) throw new ActionError("actions.forbidden", "Only a plugin keeps a schedule", { text_key: "common.error.forbidden" });
      // The scope's default lets an ordinary write through; running the Assistant takes the plugin's own declaration, as `services.agents` does.
      if (!caller.permissions.includes(AGENT_RUN_PERMISSION)) throw new ActionError("actions.forbidden", "Plugin did not declare agent:run", { text_key: "common.error.forbidden" });
      const held = holdFolder(project.project_id, surface), title = input.title.trim(), asking = caller.host_plugin!;
      const channel = (id: string) => { const { channel_id, recommended } = declaredChannel(asking.declaration.manifest, id); return { channel_id, recommended }; };
      const tell = input.tell && { plugin_id: surface, install_id: asking.install_id, done: channel(input.tell.done), stuck: channel(input.tell.failed) };
      return openHostedWork(ports, { kind: "scheduled", surface, request_id: input.request_id, title, text: input.text, project, mark: { scheduled_by: surface, ...(tell ? { told_as: tell } : {}) },
        // What it is about goes as the object the conversation is on: only a pointer, read again from its owner for the round.
        context: input.about ? { source: { surface, title, plugin_id: surface }, object: { ...input.about, title }, captured_at: new Date().toISOString() } : null,
        intent: { byHost: true, report_only: true, schedule_label: title,
          ...(held ? { folder: { ...held, folder: { ...held.folder, access: "read" as const }, directory: { ...held.directory, read_only: true as const }, authority: { folder_for_round_only: true as const, readFolder: { canonical_path: held.directory.canonical_path, workspace_id: held.folder.workspace_id },
              ...(held.authority.prepareFolder ? { prepareFolder: held.authority.prepareFolder } : {}) } } } : { no_folder: { default: true } }) } }, caller);
    },

    async read(ids: readonly string[], projectId: string, withReply: boolean, plugin: string | undefined): Promise<{ works: AssistantScheduledWork[] }> {
      const works = await Promise.all(ids.map(async (work_id): Promise<AssistantScheduledWork> => {
        const work = whenThere(() => ports.store.get(ports.actorId, work_id));
        // Another project's conversation, or one this plugin's time did not open, is no more there than one that was deleted.
        if (!work || plugin === undefined || work.scheduled_by !== plugin || workPartition(work) !== projectId) return { work_id, state: "gone", reply: null };
        return { work_id, ...await hostedOutcome(ports, work, withReply) };
      }));
      return { works };
    },
  };
}

/**
 * Another plugin's call stands behind the keeper's. The round read what the keeper may, so its reply goes to the keeper and the person and not
 * through the keeper to a plugin that had it scheduled (S-observation-records ⑭).
 */
const askedByAnother = (caller: ActionExecutionContext): boolean => !!caller.answers_plugins?.length || pluginsBehind(caller).some(plugin => plugin !== caller.host_plugin?.plugin_id);

export function assistantScheduledRegistration(service: () => ScheduledWorks, project: (projectId: string) => Promise<LocalHostProjectReference>, holdFolder: HoldFolder): { definitions: ActionDefinition[]; handlers: ActionHandlerBinding[] } {
  const here = (caller: ActionExecutionContext) => {
    if (caller.project_id === null) throw assistantErrors.scope("Scheduled conversation requires a project", { key: "common.error.project-required" });
    return caller.project_id;
  };
  return { definitions: Object.values(assistantScheduledActions), handlers: [
    bindActionHandler(assistantScheduledActions.run, async (input, caller) => service().run(input, await project(here(caller)), caller, holdFolder)),
    bindActionHandler(assistantScheduledActions.read, (input, caller) => service().read(input.work_ids, here(caller), input.with_reply === true && !askedByAnother(caller), caller.host_plugin?.plugin_id)),
  ] };
}
