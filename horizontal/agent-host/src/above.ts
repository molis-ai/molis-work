import type { AgentConversationBoardPort } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentSubagentsCapability } from "@molis-ai/molis-work-contracts/services/agent-host";
import { theirOwn } from "./dispatch/parts.js";
import type { AgentReviewQueue } from "./reviews.js";

/** Where the runtime keeps who works for whom. */
export interface ConversationTree {
  readonly subagents?: Pick<AgentSubagentsCapability, "parentSession"> | undefined;
  readonly boards?: Pick<AgentConversationBoardPort, "handouts" | "stepOf"> | undefined;
}

/**
 * The conversation this one works for: whose sub-task it is, or whose part it does, here or in another plugin. None for one the person began, nor
 * while what goes on in a part is their own business there (`theirOwn`).
 */
export function conversationAbove({ subagents, boards }: ConversationTree, session: string): string | undefined {
  const from = boards?.handouts.session(session)?.handed_from;
  return subagents?.parentSession?.(session) ?? (from && !theirOwn(boards!, session) ? boards!.handouts.conversationOf(from.board) : undefined) ?? undefined;
}

/** All it works for, the nearest first. */
export async function conversationsAbove(tree: ConversationTree, session: string): Promise<string[]> {
  const above: string[] = [];
  for (let at: string | undefined = session; at !== undefined; ) {
    await tree.boards?.handouts.load(at);
    at = conversationAbove(tree, at);
    if (at !== undefined) above.push(at);
  }
  return above;
}

/** Reads in the record of all a session answers to, past a part that is their own business too: only then can what the person chose there be told. */
export async function loadAbove({ subagents, boards }: ConversationTree, session: string): Promise<void> {
  for (let at: string | undefined = session; at !== undefined; ) {
    await boards?.handouts.load(at);
    const from: { board: string } | undefined = boards?.handouts.session(at)?.handed_from;
    at = subagents?.parentSession?.(at) ?? (from && boards!.handouts.conversationOf(from.board)) ?? undefined;
  }
}

/** The conversations of a project for which something works that waits for the person's approval now. */
export async function awaitedFromBelow(tree: ConversationTree, reviews: Pick<AgentReviewQueue, "list">, project: string): Promise<ReadonlySet<string>> {
  const asking = new Set(reviews.list(project, "pending").flatMap(({ run }) => run ? [run.session_id] : []));
  return new Set((await Promise.all([...asking].map(session => conversationsAbove(tree, session)))).flat());
}
