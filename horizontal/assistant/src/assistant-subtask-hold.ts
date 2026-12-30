import type { AssistantServicePorts } from "./assistant-service-shared.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { holdAssistantWorkLifetime } from "./assistant-work-permissions.js";

/**
 * What the person changes a sub-task under, of either kind: nothing else changes whose the conversation is meanwhile, what lets it run still does, and
 * `own` finds it to be the one they had in front of them, or refuses. `workId` is the conversation it lives in: the part itself, or the one whose
 * round sent the helper off. Asked again right before each effect (`assertCurrent`).
 */
export async function holdSubtask(store: Pick<AssistantStore, "permissionTransitions">, host: AssistantServicePorts["host"], workId: string, own: () => StoredWork) {
  const entry = store.permissionTransitions.holdWorkInput(workId);
  try {
    const work = own(), lifetime = await holdAssistantWorkLifetime(await host(), work);
    const assertCurrent = () => { entry.assertCurrent(); lifetime?.(); return own(); };
    assertCurrent();
    return { work, assertCurrent, release: () => entry.release() };
  } catch (error) { entry.release(); throw error; }
}
