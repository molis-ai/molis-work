/**
 * A one-shot structured request carries no tools of its own: at most the single `submit_answer` tool the Agent Host adds for a
 * schema-shaped answer (decisions Q7 and 99), never an Agent run's tool list. Anthropic names it at the top of the tool, OpenAI under
 * `function`.
 */
export function onlyAnswerTool(tools: unknown): boolean {
  if (tools === undefined) return true;
  if (!Array.isArray(tools) || tools.length !== 1) return false;
  const tool = tools[0] as { name?: unknown; function?: { name?: unknown } } | undefined;
  return (tool?.name ?? tool?.function?.name) === "submit_answer";
}
