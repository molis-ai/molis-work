import { bindActionHandler, defineSelfRunningAction, type ActionDefinition, type ActionHandlerBinding, type InferActionInput, type SelfRunning, assertCallerCurrent } from "@molis-ai/molis-work-contracts/platform/actions";
import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { assistantErrors } from "./assistant-errors.js";
import type { AssistantFollowUps } from "./assistant-followups.js";
import type { StoredWork } from "./assistant-store.js";

const PROVIDER = "system.assistant.rules";
const stopInput = { type: "object", properties: { followup_id: { type: "string", minLength: 1 } }, required: ["followup_id"] } as const;

/**
 * The timed rounds of a project's conversations, for the one table of what runs by itself (`automatic.read`). The conversation keeps them;
 * from here the person sees when each comes next and may call one off, only in the project it belongs to.
 */
const running = defineSelfRunningAction("assistant.followups.running", "List scheduled turns in this project", []);
export const assistantRunningActions = {
  list: { ...running, provider_id: PROVIDER, action: { ...running.action, title_text: { key: "workbench.capability-library.system-assistant-rules--assistant-followups-running.title" },
    description_text: { key: "workbench.capability-library.system-assistant-rules--assistant-followups-running.description" } } },
  stop: { ...createActionDefinition<InferActionInput<typeof stopInput>, { stopped: true; followup_id: string }>("assistant.followups.stop", "local_write", { title: "Call off a scheduled turn",
    title_text: { key: "workbench.capability-library.system-assistant-rules--assistant-followups-stop.title" }, description_text: { key: "workbench.capability-library.system-assistant-rules--assistant-followups-stop.description" },
    description: "Call off one scheduled turn of a conversation in this project, by an ID from assistant.followups.running. The conversation stays.",
    scope: "project", audiences: ["user", "agent", "workflow"], permissions: [], subject_kinds: [], input_schema: stopInput, output_schema: { type: "object", properties: { stopped: { const: true }, followup_id: stopInput.properties.followup_id }, required: ["stopped", "followup_id"] },
    undo: { capability_id: "assistant.followups.resume", input: { followup_id: "followup_id" } } }), provider_id: PROVIDER },
  resume: { ...createActionDefinition<InferActionInput<typeof stopInput>, { resumed: true }>("assistant.followups.resume", "local_write", { title: "Put a called-off turn back",
    title_text: { key: "workbench.capability-library.system-assistant-rules--assistant-followups-resume.title" }, description_text: { key: "workbench.capability-library.system-assistant-rules--assistant-followups-resume.description" },
    description: "Put back a scheduled turn that assistant.followups.stop called off. Refused once its only time has passed or its conversation is gone.",
    scope: "project", audiences: ["user", "agent"], permissions: [], subject_kinds: [], input_schema: stopInput, output_schema: { type: "object", properties: { resumed: { const: true } }, required: ["resumed"] } }), provider_id: PROVIDER },
};

const HOW = { started: "done", failed: "failed" } as const;
function rowOf({ followUp, work, next }: ReturnType<AssistantFollowUps<StoredWork>["running"]>[number]): SelfRunning {
  const { followup_id, label, repeat, last } = followUp, how = last && last.outcome in HOW ? HOW[last.outcome as keyof typeof HOW] : undefined;
  return { id: followup_id, title: label, when: repeat ? { rule: repeat } : { at: followUp.next_at! }, next_at: next, state: "on",
    ...(last && how ? { last: { at: last.at, state: how } } : {}),
    open: { kind: "item", surface: "assistant", id: work.work_id, title: work.title || label, label: readWorkbenchText("workbench.common.assistant") },
    stop: { action: { capability_id: assistantRunningActions.stop.capability_id, provider_id: PROVIDER }, input: { followup_id } } };
}

export function assistantRunningRegistration(followUps: () => AssistantFollowUps<StoredWork>): { definitions: ActionDefinition[]; handlers: ActionHandlerBinding[] } {
  const here = (project: string | null): string => {
    if (project === null) throw assistantErrors.scope("Scheduled turns are read in a project", { key: "common.error.project-required" });
    return project;
  };
  return { definitions: Object.values(assistantRunningActions), handlers: [
    bindActionHandler(assistantRunningActions.list, (_input, caller) => ({ items: followUps().running(here(caller.project_id)).map(rowOf) })),
    bindActionHandler(assistantRunningActions.stop, async ({ followup_id }, caller) => {
      const project = here(caller.project_id);
      if (!followUps().running(project).some(({ followUp }) => followUp.followup_id === followup_id)) throw assistantErrors.not_found("Follow-up missing from this project", { key: "workbench.assistant.error.schedule-gone" });
      await caller.beforeEffect(); assertCallerCurrent(caller);
      await followUps().remove(followup_id);
      return { stopped: true as const, followup_id };
    }),
    bindActionHandler(assistantRunningActions.resume, async ({ followup_id }, caller) => {
      const project = here(caller.project_id);
      if (followUps().removedIn(followup_id) !== project) throw assistantErrors.not_found("Follow-up missing from this project", { key: "workbench.assistant.error.schedule-gone" });
      await caller.beforeEffect(); assertCallerCurrent(caller);
      followUps().restore(followup_id);
      return { resumed: true as const };
    }),
  ] };
}
