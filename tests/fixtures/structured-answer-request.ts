/** Decision 99: a direct call has no business tools. Chat Completions nests the forced answer tool under function. */
export function onlyAnswerTool(tools: unknown): boolean {
  if (tools === undefined) return true;
  if (!Array.isArray(tools) || tools.length !== 1) return false;
  const [tool] = tools;
  return (tool?.type === "function" ? tool.function?.name : tool?.name) === "submit_answer";
}
