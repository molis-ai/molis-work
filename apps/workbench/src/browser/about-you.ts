import { MEMORY_EVERYWHERE, type MemoryWriteRequest, type MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";

/** The card for what the person says of themselves (`ASSISTANT_MEMORY` of the Host), by its whole id. */
export const ABOUT_YOU_CARD = "system.assistant/conversation/about-you";

/** Keeps one thing the person said of themselves, as they said it, for every space. Answers with the way back. */
export async function keepAbout(text: string, said = text, whole = false): Promise<() => Promise<unknown>> {
  const body: MemoryWriteRequest = { text, said, spaces: [MEMORY_EVERYWHERE], card_id: ABOUT_YOU_CARD, kind: "fact" };
  const kept = await molisWorkRequest<MemoryWriteResult>("/api/memory/items", { body: { ...body, operation_id: crypto.randomUUID() } });
  if (kept.outcome === "refused") throw new Error(kept.reason);
  // An introduction nobody has sorted yet: the first night with a model does.
  if (whole && kept.memory) await molisWorkRequest("/api/assistant/introduction", { body: { waiting: kept.memory.memory_id } });
  return async () => { if (kept.change_id) await molisWorkRequest(`/api/memory/changes/${encodeURIComponent(kept.change_id)}/undo`, { body: { operation_id: crypto.randomUUID() } }); };
}
