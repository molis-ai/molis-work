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

/** What a conversation holds up to now, its running round included and the sessions it ran in before this one first. */
export async function conversationText(adapter: AgentRuntimeAdapter, session: AgentSessionRef): Promise<string> {
  const { continues, runs } = await adapter.readSession(session), lines: string[] = [];
  for (const run of runs) lines.push(...runLines(await adapter.read(run)));
  return [...(continues ? [await conversationText(adapter, continues)] : []), ...lines].join("\n");
}
