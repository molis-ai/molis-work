import { MEMORY_UNFILED, type MemoryRecallRequest, type MemoryRecallResponse } from "@molis-ai/molis-work-contracts/services/memory";

/**
 * All that `memory.recall` gives one reader, the way an outside tool gets it: the directory first, then every card it names and what is on none.
 * So it is only what the directory leads to; one on several cards is counted once.
 */
export async function recallEveryCard(recall: (request: MemoryRecallRequest) => Promise<MemoryRecallResponse>): Promise<MemoryRecallResponse> {
  const told = await recall({});
  if (told.items.length) throw new Error("The directory brings no memory");
  if (!told.directory) return told;
  const opened = [];
  for (const card_id of [...told.directory.cards.map(card => card.card_id), ...(told.directory.unfiled ? [MEMORY_UNFILED] : [])]) opened.push(...(await recall({ card_id })).items);
  return { ...told, items: [...new Map(opened.map(one => [one.memory_id, one])).values()] };
}
