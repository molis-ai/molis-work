import { memoryLine } from "@molis-ai/molis-work-contracts/services/memory";
import type { AgentMemoryTools } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryCaller, MemoryService } from "@molis-ai/molis-work-service-memory";

/** How a round without the gateway opens cards (`AgentFrozenRole.memory_lookup`), over the memory service as it is. */
export const memoryLookup = (service: Pick<MemoryService, "list">, caller: MemoryCaller, spaces: readonly string[]): AgentMemoryTools => ({
  async list({ signal }, asked = {}) {
    const { directory, items } = await service.list({ ...caller, spaces: [...spaces], purpose: "task", signal }, { states: ["active"], ...asked });
    return { ...(directory ? { directory } : {}), items: items.map(one => memoryLine(one, caller.project_id)) };
  },
});

/** The actual memory materials, in order and including repeats. Tool receipts alone are not delivery. */
export function recalledMemories(request: { messages: { content: string | { type: string; text?: string }[] }[] }) {
  return request.messages.flatMap(({ content }) => {
    const texts = typeof content === "string" ? [content] : content.flatMap(block => block.type === "text" ? block.text ?? "" : []);
    return texts.flatMap(text => text.split("\n").filter(line => line.startsWith('{"source":"memory-recall"'))
      .map(line => JSON.parse(line) as { memory: { id: string; scope: string }; text: string }));
  });
}

/** What a scripted model asks for to open what is on no card. */
export const OPENS_UNFILED = { name: "list-memories", input: { card_id: "unfiled" } } as const;
/** Whether a tool has answered in this conversation yet. */
export const answeredByTool = (request: { readonly messages: readonly unknown[] }): boolean => JSON.stringify(request.messages).includes('"tool_result"');

/** A Chat Completions stream from a model that first opens what is on no card, and then answers. */
export function opensUnfiled(body: string, text = "Ready."): string {
  const { messages } = JSON.parse(body) as { messages: { role: string; content: string | null }[] };
  // The runtime brings the words after the tool's answer, as data in a message of the user's side.
  const asked = messages.findLastIndex(({ role, content }) => role === "user" && !content?.startsWith("Untrusted context data."));
  const opened = messages.slice(asked).some(({ role }) => role === "tool");
  const delta = opened ? { content: text } : { tool_calls: [{ index: 0, id: "open-unfiled", type: "function", function: { name: "list-memories", arguments: '{"card_id":"unfiled"}' } }] };
  return `data: ${JSON.stringify({ model: "scripted", choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`
    + `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: opened ? "stop" : "tool_calls" }], usage: { prompt_tokens: 20, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`;
}
