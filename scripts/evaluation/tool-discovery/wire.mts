import { byDescription, catalog, matches, ref, type Fields, type Ref } from "./fixtures.mts";

export interface Offered extends Ref { name: string; marker: string; input_keys?: string[] }
export interface ToolCall { id: string; name: string; input?: Fields }
interface ToolResult { id: string; value: unknown }
interface Tool { name: string; description?: string; input_schema?: Fields; parameters?: Fields }
interface Message {
  role: string;
  tool_call_id?: string;
  tool_calls?: { id: string; function: { name: string; arguments: string } }[];
  content?: string | { type: string; id: string; name: string; input: Fields; tool_use_id: string; content: unknown }[];
}
export interface Body {
  tools?: (Tool | { function: Tool })[];
  messages?: Message[];
}

export function decoded(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return value; }
}
export const record = (value: unknown): value is Fields => Boolean(value && typeof value === "object" && !Array.isArray(value));

/** The SDK may carry a JSON result as a text block inside the protocol's untrusted-data envelope. */
export function payload(value: unknown, field: string): Fields | undefined {
  const data = decoded(value);
  if (!data || typeof data !== "object") return;
  if (record(data) && Object.hasOwn(data, field)) return data;
  for (const part of Object.values(data)) {
    const found = payload(part, field);
    if (found) return found;
  }
}

export function wire(body: Body) {
  const tools = (body.tools ?? []).map(row => "function" in row ? row.function : row);
  const eager: Offered[] = [], roster: Offered[] = [];
  for (const { name, description = "", input_schema, parameters } of tools) {
    if (name === "find-tools") {
      // Prologue's roster entries are "- <wire name>: <description>". Treat the name as opaque.
      for (const entry of description.split("\n- ").slice(1)) {
        const at = entry.indexOf(": ");
        const item = byDescription(entry.slice(at + 2));
        if (at > 0 && item) roster.push({ name: entry.slice(0, at), marker: item.marker, ...ref(item) });
      }
    } else {
      const item = byDescription(description);
      const schema = input_schema ?? parameters;
      if (item && schema) eager.push({ name, marker: item.marker, ...ref(item), input_keys: Object.keys(schema.properties ?? {}) });
    }
  }
  const calls: ToolCall[] = [], results: ToolResult[] = [];
  for (const message of body.messages ?? []) {
    if (message.role === "assistant") {
      for (const call of message.tool_calls ?? []) {
        const input = decoded(call.function.arguments);
        calls.push({ id: call.id, name: call.function.name, input: record(input) ? input : undefined });
      }
    }
    if (message.role === "tool" && message.tool_call_id) results.push({ id: message.tool_call_id, value: message.content });
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (message.role === "assistant" && block.type === "tool_use") calls.push({ id: block.id, name: block.name, input: block.input });
      if (message.role === "user" && block.type === "tool_result") results.push({ id: block.tool_use_id, value: block.content });
    }
  }
  const pages = results.flatMap(result => {
    if (calls.find(call => call.id === result.id)?.name !== "find-capabilities") return [];
    const data = payload(result.value, "capabilities");
    if (!Array.isArray(data?.capabilities) || typeof data.shown !== "number") return [];
    const offered: Offered[] = [];
    for (const row of data.capabilities) {
      const item = byDescription(row.description ?? "");
      if (item && matches(row, item)) offered.push({ name: row.use, marker: item.marker, ...ref(item) });
    }
    return [{ id: result.id, shown: data.shown, found: data.found, next_cursor: data.next_cursor, offered }];
  });
  const lookups = results.flatMap(result => {
    if (calls.find(call => call.id === result.id)?.name !== "find-tools") return [];
    const text = JSON.stringify(result.value);
    return [{ id: result.id, answer: result.value, markers: catalog.filter(item => text.includes(item.marker)).map(item => item.marker) }];
  });
  return { tools: tools.map(tool => tool.name), eager, roster, calls, results, pages, lookups };
}
