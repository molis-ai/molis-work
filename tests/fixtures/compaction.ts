/** Loopback models distinguish SDK transports by the wire envelope, independently of the registered prompt. */
type Request = { messages?: unknown; tool_choice?: unknown };
export function userBlocks({ messages }: Request): { type: string; text?: string; content?: unknown }[] {
  if (!Array.isArray(messages)) return [];
  return messages.filter(message => message.role === "user").flatMap(({ content }) =>
    typeof content === "string" ? [{ type: "text", text: content }] : content);
}

export function compactionPath(request: Request): "prefix" | "cold" | undefined {
  const choice = request.tool_choice;
  const blocks = userBlocks(request);
  if (blocks.at(-1)?.text?.startsWith("<snapshot-task-") &&
      (choice === undefined || choice === "none" || (typeof choice === "object" && choice && "type" in choice && choice.type === "none"))) return "prefix";
  const data = blocks.length === 1 ? blocks[0]?.text : undefined;
  if (/^<(?:records|already-kept|said-before|current-request)-/u.test(data ?? "")) return "cold";
}

/** What is written: one stretch of the conversation, once, or the page on where things stand. The platform's words say which. */
export const compactionOf = (request: Request): "stretch" | "page" | undefined => !compactionPath(request) ? undefined : JSON.stringify(request).includes("one stretch of a longer conversation") ? "stretch" : "page";

/** Carry the requested fact only when it was present in the source supplied to the side call. */
export function compactionAnswer(request: Request, fact?: string, { context = false }: { context?: boolean } = {}): string | undefined {
  const path = compactionPath(request);
  if (!path) return undefined;
  if (fact) {
    const blocks = userBlocks(request);
    const found = path === "prefix"
      ? blocks.some(block => block.type === "tool_result" ? JSON.stringify(block.content)?.includes(fact)
        : context && block.text?.includes(fact))
      : blocks[0]!.text!.split("\n<record-").slice(1).some(record => {
        // The SDK escapes every '<' in the payload, so only its wire tags can open or close a record.
        const header = record.slice(0, record.indexOf(">"));
        return (header.includes('source="tool-result"') || context && header.includes('source="context-data"'))
          && record.slice(record.indexOf(">") + 1, record.indexOf("</record-")).includes(fact);
      });
    if (found) return `Evidence for the current task: ${fact}`;
  }
  return "The task is in progress. Check outstanding work against the latest receipts.";
}

/** What a runtime of a test's own freezes of the compaction the Host gave the round, over the window it assumes. */
export const frozenCompactionOf = (role: { readonly compaction?: { readonly prompt: { readonly prompt_id: string; readonly hash: string }; readonly window_ratio: number } } | undefined) =>
  role?.compaction ? { compaction: { prompt_id: role.compaction.prompt.prompt_id, hash: role.compaction.prompt.hash, above_tokens: 120_000 * role.compaction.window_ratio } } : {};
