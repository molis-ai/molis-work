import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { checkText } from "./assistant-service-shared.js";

/** The person names a work: every conversation can be renamed (there is no main conversation named by who it is with). */
export function renameWork(store: Pick<AssistantStore, "update">, actorId: string, workId: string, revision: number, title: string): StoredWork {
  return store.update(actorId, workId, revision, { title: checkText(title, "标题", 120).trim() });
}
