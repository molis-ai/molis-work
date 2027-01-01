import type { KnowledgeStandingRequest, KnowledgeStandingResponse } from "@molis-ai/molis-work-contracts/services/knowledge";

/** What the knowledge service says of what it is asked about (`knowledge.standing`) when all of it can still be read. */
export const allStand = (input: unknown): KnowledgeStandingResponse =>
  ({ standing: ((input as Partial<KnowledgeStandingRequest> | undefined)?.subjects ?? []).map(subject => ({ subject, refused: null })), waiting: [] });
