import { HOST_ASSISTANT_WORK_CHANGED_EVENT, type HostAssistantWorkChangedPayload } from "@molis-ai/molis-work-contracts/platform/plugin";
import { actionSubjectKey, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_SCHEDULED_KIND, type AssistantScheduledWork } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { currentCallId } from "@molis-ai/molis-work-kernel";
import { liveObservation } from "../observation-live.js";
import { partitionObjectsChanged } from "../partition-platform-services.js";
import { runningProjectPlatforms } from "../periodic-tasks.js";
import { identity, whenThere, workPartition, type AssistantStore } from "@molis-ai/molis-work-service-assistant";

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
    const objects = new Map(store.relations.forWork(id).map(row => [actionSubjectKey(row.object), row.object]));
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
 * How the conversations stand that a plugin's times opened (`assistant.scheduled.run`): the plugin hears of one once it stands otherwise than
 * before, by what it keeps waiting for it (`services.due.watch` on `ASSISTANT_SCHEDULED_KIND`), so it need not stay up or ask again and again.
 * Its pages that are open hear of it too, whether or not it waits for anything: `host.assistant.work.changed@1` with the conversation alone.
 * Told of every change of a conversation; what the person went on to say there changes nothing here (`hostedOutcome`). A part it handed out is
 * part of how that time went, so a change there is looked at as one of the conversation the time opened.
 */
export function scheduledTellings(homeDirectory: string, store: Pick<AssistantStore, "get" | "list">, actorId: string, read: (workId: string, projectId: string, pluginId: string) => Promise<AssistantScheduledWork["state"]>): (workId: string) => void {
  const stood = new Map<string, { readonly project: string; readonly plugin: string; readonly state: AssistantScheduledWork["state"] }>();
  /** Scheduled works already on disk before this process started: their first `"running"` change here may be a post-restart `waiting -> running` recovery. */
  const preExisting = new Set(store.list(actorId, { archived: "any", limit: -1 }).flatMap(work => work.scheduled_by ? [work.work_id] : []));
  /** Looked at now: whether to look once more after that. */
  const looking = new Map<string, boolean>();
  const opened = (workId: string) => {
    const board = whenThere(() => store.get(actorId, workId))?.delegated_by?.taskboard_id;
    return board === undefined ? workId : store.list(actorId, { archived: "any", root_taskboard_id: board, limit: 1 })[0]?.work_id ?? workId;
  };
  const tellPages = async ({ project, plugin }: { readonly project: string; readonly plugin: string }, work_id: string) => {
    for (const { projectId, platform } of await runningProjectPlatforms(homeDirectory))
      if (projectId === project) platform.hostEvents.notifyPlugin(plugin, { event_type_id: HOST_ASSISTANT_WORK_CHANGED_EVENT, type_version: 1, payload: { work_id } satisfies HostAssistantWorkChangedPayload, correlation_id: work_id });
  };
  const look = async (workId: string) => {
    const work = whenThere(() => store.get(actorId, workId)), project = work && workPartition(work), before = stood.get(workId);
    const whose = work?.scheduled_by && project ? { project, plugin: work.scheduled_by } : before;
    if (!whose) return;
    const state = await read(workId, whose.project, whose.plugin);
    if (state === before?.state) return;
    stood.delete(workId);
    if (state !== "gone") stood.set(workId, { ...whose, state });
    // One told of again after a thousand others is looked at again by the plugin, and nothing more.
    if (stood.size > 1000) stood.delete(stood.keys().next().value!);
    const resuming = preExisting.delete(workId);
    if (!before && !resuming && state === "running") return;
    partitionObjectsChanged(homeDirectory, whose.project, whose.plugin, [{ kind: ASSISTANT_SCHEDULED_KIND, id: workId }], undefined, { gone: state === "gone", state });
    await tellPages(whose, workId);
  };
  return changed => {
    const workId = opened(changed);
    if (looking.has(workId)) { looking.set(workId, true); return; }
    looking.set(workId, false);
    void (async () => {
      try { do { looking.set(workId, false); await look(workId); } while (looking.get(workId)); }
      catch (error) { hostLog.warn("assistant", "scheduled_work_not_told", error, { work_id: workId }); }
      finally { looking.delete(workId); }
    })();
  };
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
