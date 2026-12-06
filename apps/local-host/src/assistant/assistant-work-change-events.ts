import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { HOST_ASSISTANT_WORK_CHANGED_EVENT, type HostAssistantWorkChangedPayload } from "@molis-ai/molis-work-contracts/platform/plugin";
import { hostLog } from "../host-log.js";
import { runningProjectPlatforms } from "../running-project-platforms.js";
import { identity } from "./assistant-relations.js";
import type { AssistantStore } from "./assistant-store.js";

/**
 * An Assistant work changed (created, a round, a state or a link): each object it relates to hears `host.assistant.work.changed@1`, sent
 * to the installation that owns the object's kind in the work's partition, while it runs. Nothing is started or stored for it; a view
 * that lists related works and declared the type in its `refresh.triggers` rereads them. A failed announcement is logged, never the
 * work's failure: the change is already committed.
 */
export async function announceAssistantWorkChanged(homeDirectory: string, store: AssistantStore, actorId: string, workId: string): Promise<void> {
  try {
    let work;
    try { work = store.get(actorId, workId); } catch { return; }
    const id = identity(work), partition = id.project_id ?? PERSONAL_SPACE_PROJECT_ID;
    const objects = new Map(store.relations.forWork(id).map(row => [JSON.stringify([row.object.kind, row.object.id]), row.object]));
    if (!objects.size) return;
    for (const { projectId, platform } of await runningProjectPlatforms(homeDirectory)) {
      if (projectId !== partition) continue;
      for (const object of objects.values()) {
        const payload: HostAssistantWorkChangedPayload = { work_id: workId, subject: { kind: object.kind, id: object.id } };
        try { platform.hostEvents.notifySubjectOwner(object.kind, { event_type_id: HOST_ASSISTANT_WORK_CHANGED_EVENT, type_version: 1, payload, correlation_id: workId }); }
        catch (error) { hostLog.warn("assistant", "work_change_announce_failed", error, { project_id: projectId }); }
      }
    }
  } catch (error) { hostLog.warn("assistant", "work_change_announce_failed", error); }
}
