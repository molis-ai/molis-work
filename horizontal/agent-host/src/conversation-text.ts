import type { AgentRunView, AgentRuntimeAdapter, AgentSessionRef, AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { personalInputText } from "@molis-ai/molis-work-contracts/services/agent-inputs";

/** `unrecorded`: a round's task whose start kept no original (one the Host or a plugin opened, queued or handed on), or a supplement without a source. */
export type ConversationLine = { readonly from: "person" | "agent" | "host" | "unrecorded"; readonly text: string }
  | { readonly from: "tool"; readonly tool: string; readonly target: string; readonly state: string };
/** A session's place among its conversation's: its own rounds, and where the earlier ones are. */
type ConversationPart = Pick<AgentSessionView, "continues" | "forked_from" | "runs">;

/** Who wrote what a round was given: its task by the original it was started with, a supplement by its own source. */
function writerOf(run: AgentRunView, { text, steer }: AgentRunView["turns"][number], first: boolean): "person" | "host" | "unrecorded" {
  if (!steer) return first ? run.original_input?.written_by ?? "unrecorded" : "person";
  return steer.source === undefined ? "unrecorded" : personalInputText(text, steer) === undefined ? "host" : "person";
}

/** One line per thing said or done, oldest first: the person's words and the Agent's replies whole, a tool call by its target and outcome. */
function runLines(run: AgentRunView): ConversationLine[] {
  const said = run.turns.flatMap((turn, at) => {
    const text = at === 0 ? run.original_input?.text ?? turn.text : turn.steer?.original?.text ?? turn.text;
    if (!text.trim() || turn.steer?.state === "withdrawn" || turn.kind !== "user" && turn.kind !== "assistant") return [];
    return [{ at: turn.sequence ?? 0, line: { from: turn.kind === "assistant" ? "agent" as const : writerOf(run, turn, at === 0), text } }];
  });
  const done = run.activity.map(call => ({ at: call.sequence ?? 0, line: { from: "tool" as const, tool: call.name, target: call.target, state: call.state } }));
  return [...said, ...done].sort((a, b) => a.at - b.at).map(({ line }) => line);
}

/**
 * What a conversation holds in the rounds `part` names (or up to round `through`): first the session it took over from, or the
 * conversation it branched off up to the last round it carried over. A round further back than this session's own is looked for there.
 */
export async function conversationLines(adapter: AgentRuntimeAdapter, { continues, forked_from, runs }: ConversationPart, through?: string): Promise<ConversationLine[]> {
  const lines: ConversationLine[] = [];
  const upto = through === undefined ? runs.length : runs.findIndex(run => run.run_id === through) + 1, further = upto ? undefined : through;
  for (const run of runs.slice(0, upto)) lines.push(...runLines(await adapter.read(run)));
  const earlier = continues ? await conversationLines(adapter, await adapter.readSession(continues), further)
    : forked_from?.run ? await conversationLines(adapter, await adapter.readSession(forked_from.session), further ?? forked_from.run.run_id) : [];
  return [...earlier, ...lines];
}

/**
 * The whole conversation up to now, its running round included, as one line of JSON per thing said or done. For a model going on with it: a
 * task with no recorded writer reads as the person's request there, as it did in the conversation itself.
 */
export async function conversationText(adapter: AgentRuntimeAdapter, session: AgentSessionRef): Promise<string> {
  return (await conversationLines(adapter, await adapter.readSession(session)))
    .map(line => JSON.stringify(line.from === "unrecorded" ? { ...line, from: "person" } : line)).join("\n");
}
