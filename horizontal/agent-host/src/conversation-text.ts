import type { AgentRunView, AgentRuntimeAdapter, AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";

/** One line per thing said or done, oldest first: the person's words and the Agent's replies whole, a tool call by its target and outcome. */
function runLines(run: AgentRunView): string[] {
  const said = run.turns.flatMap((turn, at) => {
    const text = at === 0 ? run.original_input?.text ?? turn.text : turn.steer?.original?.text ?? turn.text;
    if (!text.trim() || turn.steer?.state === "withdrawn" || turn.kind !== "user" && turn.kind !== "assistant") return [];
    const from = turn.kind === "assistant" ? "agent" : turn.steer?.source && turn.steer.source !== "person" ? "host" : "person";
    return [{ at: turn.sequence ?? 0, line: { from, text } }];
  });
  const done = run.activity.map(call => ({ at: call.sequence ?? 0, line: { from: "tool", tool: call.name, target: call.target, state: call.state } }));
  return [...said, ...done].sort((a, b) => a.at - b.at).map(({ line }) => JSON.stringify(line));
}

/**
 * What a conversation holds up to now (or up to round `through`), its running round included: first the session it took over from, or
 * the conversation it branched off up to the last round it carried over. A round further back than this session's own is looked for there.
 */
export async function conversationText(adapter: AgentRuntimeAdapter, session: AgentSessionRef, through?: string): Promise<string> {
  const { continues, forked_from, runs } = await adapter.readSession(session), lines: string[] = [];
  const upto = through === undefined ? runs.length : runs.findIndex(run => run.run_id === through) + 1, further = upto ? undefined : through;
  for (const run of runs.slice(0, upto)) lines.push(...runLines(await adapter.read(run)));
  const earlier = continues ? await conversationText(adapter, continues, further)
    : forked_from?.run ? await conversationText(adapter, forked_from.session, further ?? forked_from.run.run_id) : "";
  return [...(earlier ? [earlier] : []), ...lines].join("\n");
}
