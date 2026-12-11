/**
 * A one-shot structured request carries no tools of its own: at most the single `submit_answer` tool the Agent Host adds on a protocol
 * without native structured output (decision Q7), never an Agent run's tool list.
 */
export function onlyAnswerTool(tools: unknown): boolean {
  return tools === undefined || (Array.isArray(tools) && tools.length === 1 && (tools[0] as { name?: unknown } | undefined)?.name === "submit_answer");
}
