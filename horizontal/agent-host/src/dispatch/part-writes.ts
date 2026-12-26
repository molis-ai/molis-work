import { readReviewWords, type AgentPartWrite, type AgentReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";
import { activeUiLocale, say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { boardsOf, theirOwn } from "./parts.js";
import type { DispatchConversation, DispatchScene } from "./port.js";

/** Which kind of write it was, for a model that did not make it: nothing of what it was to write, whom to or where. */
function kindOf(document: AgentReviewDocument): string {
  switch (document.kind) {
    // Read with nobody at a page: the language of the call where there is one.
    case "tool-operation": return document.action_text ? readReviewWords(document.action_text, text => say.text(text, { locale: activeUiLocale() ?? "en" })) : "an action";
    case "mcp": return `${document.server} · ${document.tool}`;
    case "command": return "a command";
    case "text-edit": return "a file change";
    default: return "an action";
  }
}

/**
 * The writes of a part that nobody knew the outcome of as they ended, and what the person has said of each since (`at`). Only the part's own conversation is
 * held back for one: whoever handed it out is told, or would do it over. Of its own rounds and their helpers alone: what the person has going on there for
 * themselves is none of the part's (`theirOwn`).
 */
export async function writesOf(scene: Pick<DispatchScene, "host">, part: Pick<DispatchConversation, "session_id">): Promise<Array<AgentPartWrite & { readonly at?: string }>> {
  const host = await scene.host(), { adapter, boards } = await boardsOf(scene), { session_id } = part;
  if (!session_id) return [];
  await boards.handouts.load(session_id);
  const project = boards.handouts.session(session_id)?.owner.project_id;
  if (!project) return [];
  // Where the runtime cannot be asked anew, the part is still said to be one to look at; that keeps nobody from going on.
  await host.reviews.refresh(project).catch(() => undefined);
  const found = host.reviews.list(project).flatMap(({ review_id, document, run }): Array<{ run: NonNullable<typeof run>; write: AgentPartWrite & { at?: string } }> => {
    const { effect_uncertain, holds_session, reconciliation, effect_settled } = host.reviews.receipt(review_id) ?? {};
    if (!run) return [];
    if (effect_uncertain) return holds_session === session_id ? [{ run, write: { write: kindOf(document), outcome: "unknown" } }] : [];
    return reconciliation ? [{ run, write: { write: kindOf(document), outcome: effect_settled ? "happened" : "not-happened", at: reconciliation.at } }] : [];
  });
  if (!found.length) return [];
  const own = (await adapter.readSession({ runtime_id: "prologue", session_id })).runs.filter(({ run_id }) => !theirOwn(boards, session_id, run_id)), runs = new Set(own.map(({ run_id }) => run_id));
  const helpers = found.some(({ run }) => run.session_id !== session_id) ? new Set((await Promise.all(own.map(async run => await adapter.subagents?.list(run) ?? []))).flat().map(({ child_run }) => child_run?.session_id)) : new Set<string>();
  return found.flatMap(({ run, write }) => (run.session_id === session_id ? runs.has(run.run_id) : helpers.has(run.session_id)) ? [write] : []);
}

/** The same for whoever handed the part out. */
export const toldOf = (writes: ReadonlyArray<AgentPartWrite & { readonly at?: string }>): AgentPartWrite[] => writes.map(({ at: _at, ...write }) => write);
