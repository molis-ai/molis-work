import { isPersonsPress } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ActionError, bindActionHandler, defineSelfRunningAction, type ActionDefinition, type ActionHandlerBinding, type InferActionInput, type SelfRunning, assertCallerCurrent } from "@molis-ai/molis-work-contracts/platform/actions";
import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { assistantErrors } from "./assistant-errors.js";
import type { AssistantWaitedChange } from "@molis-ai/molis-work-contracts/services/assistant";
import { workPartition } from "./assistant-service-shared.js";
import type { ChangeWait } from "./assistant-change-waits.js";
import type { AssistantContinuations } from "./assistant-continuations.js";
import type { AssistantWaits } from "./assistant-waits.js";
import type { AssistantFollowUps } from "./assistant-followups.js";
import type { ProactiveGate } from "./assistant-proactive.js";
import type { ProactiveLooks } from "./assistant-proactive-looks.js";
import type { StoredWork } from "./assistant-store.js";
import { assistantPermissionCaller } from "./assistant-work-lifetimes.js";

const PROVIDER = "system.assistant.rules";
const waitInput = { type: "object", properties: { work_id: { type: "string", minLength: 1 }, wait_id: { type: "string", minLength: 1 } }, required: ["work_id", "wait_id"] } as const;
const stopInput = { type: "object", properties: { followup_id: { type: "string", minLength: 1 } }, required: ["followup_id"] } as const, nothing = { type: "object", properties: {} } as const;

/**
 * The timed rounds of a project's conversations, for the one table of what runs by itself (`automatic.read`). The conversation keeps them;
 * from here the person sees when each comes next and may call one off, only in the project it belongs to.
 */
const running = defineSelfRunningAction("assistant.followups.running", "List what conversations here do by themselves", []);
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
  /** Has one conversation of the project wait no more for one thing. */
  stopWait: { ...createActionDefinition<InferActionInput<typeof waitInput>, { stopped: true; work_id?: string; wait_id?: string }>("assistant.waits.stop", "local_write", { title: "Stop waiting for something",
    title_text: { key: "workbench.capability-library.system-assistant-rules--assistant-waits-stop.title" }, description_text: { key: "workbench.capability-library.system-assistant-rules--assistant-waits-stop.description" },
    description: "Have a conversation of this project wait no more for one thing, by the IDs from assistant.followups.running: nothing goes on from it. The conversation and what it waited for stay as they are. Answers with the IDs where assistant.waits.again can have it wait again for a while.",
    scope: "project", audiences: ["user", "workflow"], permissions: [], subject_kinds: [], input_schema: waitInput, output_schema: { type: "object", properties: { stopped: { const: true }, ...waitInput.properties }, required: ["stopped"] },
    undo: { capability_id: "assistant.waits.again", input: { work_id: "work_id", wait_id: "wait_id" } } }), provider_id: PROVIDER },
  /** And has it wait for that again. */
  waitAgain: { ...createActionDefinition<InferActionInput<typeof waitInput>, { waiting: true }>("assistant.waits.again", "local_write", { title: "Wait for something again",
    title_text: { key: "workbench.capability-library.system-assistant-rules--assistant-waits-again.title" }, description_text: { key: "workbench.capability-library.system-assistant-rules--assistant-waits-again.description" },
    description: "Have a conversation of this project wait again for what assistant.waits.stop gave up a moment ago, or for what did not come before its time ran out. What came meanwhile counts. Refused once that is too long ago, or a permission it needs was taken back.",
    scope: "project", audiences: ["user", "workflow"], permissions: [], subject_kinds: [], input_schema: waitInput, output_schema: { type: "object", properties: { waiting: { const: true } }, required: ["waiting"] } }), provider_id: PROVIDER },
  /** Leaves the project out of the look the Assistant takes by itself. */
  leaveOut: { ...createActionDefinition<InferActionInput<typeof nothing>, { stopped: true }>("assistant.proactive.leave-out", "local_write", { title: "Leave a project out of proactive help",
    title_text: { key: "workbench.capability-library.system-assistant-rules--assistant-proactive-leave-out.title" }, description_text: { key: "workbench.capability-library.system-assistant-rules--assistant-proactive-leave-out.description" },
    description: "Stop looking over this project by itself after the person opens it. Other projects go on. The person can take it in again in Settings.",
    scope: "project", audiences: ["user", "workflow"], permissions: [], subject_kinds: [], input_schema: nothing, output_schema: { type: "object", properties: { stopped: { const: true } }, required: ["stopped"] } }), provider_id: PROVIDER },
};

export interface LookOver { readonly gate: Pick<ProactiveGate, "latest" | "leaveOut" | "leftOut" | "pausedUntil">; readonly looks: Pick<ProactiveLooks, "halt">; enabled(): boolean }
/** The look the Assistant takes by itself, as one row of that table. Nothing while the person has not turned it on: it runs nowhere then. */
function lookRow({ gate, enabled }: LookOver, project: string): SelfRunning[] {
  if (!enabled()) return [];
  const last = gate.latest().find(one => one.project_id === project), off = gate.leftOut(project), title = readWorkbenchText("workbench.assistant-proactive.runs");
  return [{ id: "proactive", title, when: { on_open: true }, next_at: null, state: off || gate.pausedUntil() ? "off" : "on", ...(last ? { last: { at: last.started_at, state: last.ended_at ? "done" as const : "running" as const } } : {}),
    open: last?.work_id ? { kind: "item", surface: "assistant", id: last.work_id, title, label: readWorkbenchText("workbench.common.assistant") } : { kind: "surface", surface: "assistant", id: null, title, label: readWorkbenchText("workbench.common.assistant") },
    ...(off ? {} : { stop: { action: { capability_id: assistantRunningActions.leaveOut.capability_id, provider_id: PROVIDER }, input: {} } }) }];
}

interface WaitRecords { get(changeId: string): ChangeWait | undefined; shown(changeId: string): AssistantWaitedChange | undefined }
/** What a conversation waits for is the person's to end and to have back (S-continuation-start): no AI, workflow or plugin does it by itself, in whoever's name. */
const personsPress = (caller: Parameters<typeof isPersonsPress>[0]): void => { if (!isPersonsPress(caller)) throw new ActionError("actions.person_required", "Only the person ends a wait or has it back", { text_key: "common.error.forbidden" }); };
/** How it stands by now, in a few words, and whether it is for the person to see to. `hidden`: what it is about is not for who asks, and so is where that stands. */
function waitSoFar(changes: readonly AssistantWaitedChange[], hidden: boolean): { readonly so_far?: string; readonly needs?: true } {
  if (changes.some(({ cut_off }) => cut_off)) return { so_far: readWorkbenchText("workbench.assistant-wait.board-cut-off"), needs: true };
  if (changes.some(({ problem }) => problem === "no_model")) return { so_far: readWorkbenchText("workbench.assistant-wait.board-cant-tell"), needs: true };
  const count = changes.reduce((sum, { looked }) => sum + looked.length, 0), stands = !hidden && changes.length === 1 ? changes[0]!.stands : undefined;
  return count ? { so_far: uiText.text("workbench.assistant-wait.looked-at", { count }) } : stands ? { so_far: stands } : {};
}
/** What a conversation waits for, as one row: it goes on by itself, once, when that is here. `of`: the one object it waits for; `kept`: what that is called is not for who asks, and neither are words about it. */
function waitRow({ work, wait }: Awaited<ReturnType<AssistantContinuations["standingIn"]>>[number], { get: of, shown }: WaitRecords, kept: (one: ChangeWait) => boolean): SelfRunning {
  const ones = wait.conditions.flatMap(({ change_id }) => change_id && of(change_id) || []), what = wait.conditions.map(({ label }) => label).join(" · "), hidden = ones.some(kept), label = readWorkbenchText("workbench.common.assistant"), { so_far, needs } = waitSoFar(ones.flatMap(({ change_id }) => shown(change_id) ?? []), hidden);
  return { id: `wait:${wait.wait_id}`, title: hidden ? what : wait.reason, when: { awaits: hidden ? what : ones.flatMap(({ title }) => title ?? []).join(" · ") || wait.reason }, next_at: null, state: needs || work.continuation_hold ? "waiting" : "on",
    since: [wait.created_at, ...ones.map(({ created_at }) => created_at)].sort()[0]!, ...(so_far ? { so_far } : {}),
    open: { kind: "item", surface: "assistant", id: work.work_id, title: work.title || (hidden ? what : wait.reason), label },
    stop: { action: { capability_id: assistantRunningActions.stopWait.capability_id, provider_id: PROVIDER }, input: { work_id: work.work_id, wait_id: wait.wait_id } } };
}

const HOW = { started: "done", failed: "failed" } as const;
function rowOf({ followUp, work, next }: ReturnType<AssistantFollowUps<StoredWork>["running"]>[number]): SelfRunning {
  const { followup_id, label, repeat, last } = followUp, how = last && last.outcome in HOW ? HOW[last.outcome as keyof typeof HOW] : undefined;
  return { id: followup_id, title: label, when: repeat ? { rule: repeat } : { at: followUp.next_at! }, next_at: next, state: "on",
    ...(last && how ? { last: { at: last.at, state: how } } : {}),
    open: { kind: "item", surface: "assistant", id: work.work_id, title: work.title || label, label: readWorkbenchText("workbench.common.assistant") },
    stop: { action: { capability_id: assistantRunningActions.stop.capability_id, provider_id: PROVIDER }, input: { followup_id } } };
}

export function assistantRunningRegistration(followUps: () => AssistantFollowUps<StoredWork>, look: () => LookOver, waits: () => Pick<AssistantContinuations, "standingIn"> & Pick<AssistantWaits, "stop" | "again"> & { work(work_id: string): StoredWork | null }, records: () => WaitRecords): { definitions: ActionDefinition[]; handlers: ActionHandlerBinding[] } {
  const here = (project: string | null): string => {
    if (project === null) throw assistantErrors.scope("Scheduled turns are read in a project", { key: "common.error.project-required" });
    return project;
  };
  return { definitions: Object.values(assistantRunningActions), handlers: [
    bindActionHandler(assistantRunningActions.list, async (_input, caller) => {
      const project = here(caller.project_id), standing = await waits().standingIn(project);
      const kept = ({ to }: ChangeWait) => to !== "project" && to.id !== undefined && !!caller.kept_from_ai?.([{ kind: to.kind, id: to.id }]).length;
      return { items: [...lookRow(look(), project), ...followUps().running(project).map(rowOf), ...standing.map(one => waitRow(one, records(), kept))] };
    }),
    bindActionHandler(assistantRunningActions.stopWait, async ({ work_id, wait_id }, caller) => {
      personsPress(caller);
      const found = (await waits().standingIn(here(caller.project_id))).find(({ work, wait }) => work.work_id === work_id && wait.wait_id === wait_id);
      if (!found) throw assistantErrors.not_found("No such wait in this project", { key: "workbench.assistant.error.wait-gone" });
      return { stopped: true as const, ...(await waits().stop(found.work, wait_id, assistantPermissionCaller(caller)) ? { work_id, wait_id } : {}) };
    }),
    bindActionHandler(assistantRunningActions.waitAgain, async ({ work_id, wait_id }, caller) => {
      personsPress(caller);
      const project = here(caller.project_id), work = waits().work(work_id);
      if (!work || workPartition(work) !== project) throw assistantErrors.not_found("No such wait in this project", { key: "workbench.assistant.error.wait-gone" });
      await waits().again(work, wait_id, assistantPermissionCaller(caller));
      return { waiting: true as const };
    }),
    bindActionHandler(assistantRunningActions.leaveOut, async (_input, caller) => {
      const project = here(caller.project_id), { gate, looks } = look();
      await caller.beforeEffect(); assertCallerCurrent(caller);
      gate.leaveOut(project, true);
      await looks.halt(project);
      return { stopped: true as const };
    }),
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
