import { HOST_ASSISTANT_WORK_CHANGED_EVENT, type HostAssistantWorkChangedPayload } from "@molis-ai/molis-work-contracts/platform/plugin";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { currentCallId } from "@molis-ai/molis-work-kernel";
import { liveObservation } from "../observation-live.js";
import { runningProjectPlatforms } from "../periodic-tasks.js";
import { identity, workPartition, type AssistantStore } from "@molis-ai/molis-work-service-assistant";

/**
 * An Assistant work changed (created, a round, a state or a link): `host.assistant.work.changed@1` goes to the installation that owns the
 * kind of each object it relates to, and to the plugin whose time opened it, in the work's partition while they run. How a part it handed
 * out stands is part of how that time went, so that plugin hears of the conversation it opened then too. Nothing is started or stored for
 * it; a view that declared the type in its `refresh.triggers` rereads what it shows. A failed announcement is logged, never the work's
 * failure: the change is already committed. `subtasks`: only a sub-task moved, which nothing is related to.
 */
export async function announceAssistantWorkChanged(homeDirectory: string, store: Pick<AssistantStore, "get" | "list" | "relations">, actorId: string, workId: string, subtasks = false): Promise<void> {
  try {
    let work;
    try { work = store.get(actorId, workId); } catch { return; }
    const id = identity(work);
    const objects = new Map(subtasks ? [] : store.relations.forWork(id).map(row => [JSON.stringify([row.object.kind, row.object.id]), row.object]));
    const opened = work.delegated_by ? store.list(actorId, { archived: "any", root_taskboard_id: work.delegated_by.taskboard_id, limit: 1 })[0] : work;
    const keeper = opened?.scheduled_by !== undefined && workPartition(opened) === id.project_id ? opened.scheduled_by : undefined;
    if (!objects.size && keeper === undefined) return;
    const tell = (projectId: string, about: string, send: (event: { event_type_id: string; type_version: number; payload: HostAssistantWorkChangedPayload; correlation_id: string }) => unknown, subject?: HostAssistantWorkChangedPayload["subject"]) => {
      try { send({ event_type_id: HOST_ASSISTANT_WORK_CHANGED_EVENT, type_version: 1, payload: { work_id: about, ...(subject ? { subject } : {}) }, correlation_id: about }); }
      catch (error) { hostLog.warn("assistant", "work_change_announce_failed", error, { project_id: projectId }); }
    };
    for (const { projectId, platform } of await runningProjectPlatforms(homeDirectory)) {
      if (projectId !== id.project_id) continue;
      for (const { kind, id: object } of objects.values()) tell(projectId, workId, event => platform.hostEvents.notifySubjectOwner(kind, event), { kind, id: object });
      if (keeper !== undefined) tell(projectId, opened!.work_id, event => platform.hostEvents.notifyPlugin(keeper, event));
    }
  } catch (error) { hostLog.warn("assistant", "work_change_announce_failed", error); }
}

/**
 * What the person did to one of their Assistant works through the panel, joined to that work (observation-collection design §4「助理」):
 * sending a turn, answering, running or dismissing a suggestion, undoing, reviewing, taking it back. The call's own input and result are
 * the action exit's record under the same call number, as are the rounds a turn started; this record only names the work and the item,
 * so a work's turns, deliveries and the person's responses can be read together. Recorded after the write succeeded; never throws.
 */
export function recordAssistantWorkStep(home: string, store: Pick<AssistantStore, "get">, step: string, input: unknown, output: unknown): void {
  const asked = input as { work_id?: unknown; item?: unknown }, made = output as { work?: { work_id?: unknown } } | undefined;
  const work_id = typeof asked.work_id === "string" ? asked.work_id : typeof made?.work?.work_id === "string" ? made.work.work_id : undefined;
  const live = work_id ? liveObservation(home) : undefined;
  if (!work_id || !live) return;
  try {
    const projectId = workPartition(store.get(LOCAL_PERSON_ACTOR_ID, work_id));
    const call_id = currentCallId(), item = typeof asked.item === "string" ? asked.item : undefined;
    live.sink("assistant").bind({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], ...(call_id ? { call_id } : {}) })
      .record({ fact: "assistant.work", outcome: "succeeded", stage: step, work: { work_ref: work_id },
        subjects: [{ kind: "assistant_work", id: work_id }, ...(item ? [{ kind: "assistant_item", id: item }] : [])] });
  } catch (error) { hostLog.warn("observation", "assistant_record_failed", error); }
}
