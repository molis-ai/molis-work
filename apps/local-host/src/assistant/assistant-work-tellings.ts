import { HOST_ASSISTANT_WORK_CHANGED_EVENT, type HostAssistantWorkChangedPayload } from "@molis-ai/molis-work-contracts/platform/plugin";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { currentCallId } from "@molis-ai/molis-work-kernel";
import { liveObservation } from "../observation-live.js";
import { runningProjectPlatforms } from "../periodic-tasks.js";
import { identity } from "./assistant-relations.js";
import { workPartition } from "./assistant-service-shared.js";
import type { AssistantStore } from "./assistant-store.js";

/**
 * An Assistant work changed (created, a round, a state or a link): each object it relates to hears `host.assistant.work.changed@1`, sent
 * to the installation that owns the object's kind in the work's partition, while it runs. Nothing is started or stored for it; a view
 * that lists related works and declared the type in its `refresh.triggers` rereads them. A failed announcement is logged, never the
 * work's failure: the change is already committed.
 */
export async function announceAssistantWorkChanged(homeDirectory: string, store: Pick<AssistantStore, "get" | "relations">, actorId: string, workId: string): Promise<void> {
  try {
    let work;
    try { work = store.get(actorId, workId); } catch { return; }
    const id = identity(work);
    const objects = new Map(store.relations.forWork(id).map(row => [JSON.stringify([row.object.kind, row.object.id]), row.object]));
    if (!objects.size) return;
    for (const { projectId, platform } of await runningProjectPlatforms(homeDirectory)) {
      if (projectId !== id.project_id) continue;
      for (const object of objects.values()) {
        const payload: HostAssistantWorkChangedPayload = { work_id: workId, subject: { kind: object.kind, id: object.id } };
        try { platform.hostEvents.notifySubjectOwner(object.kind, { event_type_id: HOST_ASSISTANT_WORK_CHANGED_EVENT, type_version: 1, payload, correlation_id: workId }); }
        catch (error) { hostLog.warn("assistant", "work_change_announce_failed", error, { project_id: projectId }); }
      }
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
