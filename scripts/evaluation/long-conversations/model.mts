import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";

/**
 * The model, behind a loopback address that only this run knows. The Home is given a token that means nothing; the key is added here, in memory,
 * and is in no file, no record and no output. Every request is counted, and what kind of request it was.
 */
export type Asked = "round" | "summary-prefix" | "summary-cold" | "aside";
export interface Call {
  readonly asked: Asked; readonly round: number; readonly status: number; readonly ms: number;
  readonly input: number; readonly cached: number; readonly output: number;
  /** The tools the model called in this answer. */
  readonly tools: readonly string[];
}
interface Message { role: string; content?: unknown; tool_calls?: { function?: { name?: string } }[] }
export interface Wire { readonly tools?: { function: { name: string } }[]; readonly messages: readonly Message[] }

const textOf = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.map(part => (part as { text?: string }).text ?? "").join("") : "";
/** The runtime marks what it asks a summary with (`same-model-compactor`, `model-dialogue`), whichever way of compacting it uses. */
export function askedFor({ messages, tools }: Wire): Asked {
  const last = textOf(messages.at(-1)?.content);
  if (last.startsWith("<snapshot-task-")) return "summary-prefix";
  if (/^<(?:records|already-kept|current-request)-[0-9a-f]+/u.test(last)) return "summary-cold";
  return tools?.some(tool => tool.function.name === "read-round-text") ? "round" : "aside";
}

/** Answers by a script: what the plumbing is checked with, never what is measured. */
export type StandIn = (request: Wire, asked: Asked) => { readonly text: string } | { readonly tool: string; readonly input: object };
let ids = 0;
function standInStream(answer: ReturnType<StandIn>): string {
  const frame = (value: object) => `data: ${JSON.stringify(value)}\n\n`;
  const delta = "text" in answer ? { content: answer.text } : { tool_calls: [{ index: 0, id: `s${++ids}`, type: "function", function: { name: answer.tool, arguments: JSON.stringify(answer.input) } }] };
  return frame({ choices: [{ index: 0, delta }] }) + frame({ choices: [{ index: 0, delta: {}, finish_reason: "text" in answer ? "stop" : "tool_calls" }] })
    + frame({ choices: [], usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 0, completion_tokens: 10 } }) + "data: [DONE]\n\n";
}

export interface ModelDoor {
  readonly base_url: string;
  readonly calls: readonly Call[];
  /** Everything said to and by the model, for reading afterwards. Only made-up material passes here. */
  readonly transcript: readonly { readonly asked: Asked; readonly round: number; readonly request: Wire; readonly answer: string }[];
  /** Which of the person's rounds the calls belong to from here on. */
  round: number;
  close(): Promise<void>;
}

export async function openModel({ model, key, standIn }: { readonly model: string; readonly key?: string; readonly standIn?: StandIn }): Promise<ModelDoor> {
  if (!key && !standIn) throw new Error("Give the key in MOLIS_EVAL_API_KEY, or use --stand-in");
  const calls: Call[] = [], transcript: { asked: Asked; round: number; request: Wire; answer: string }[] = [];
  const door = { round: 0 };
  const answer = async (request: IncomingMessage, response: ServerResponse) => {
    let body = ""; for await (const chunk of request.setEncoding("utf8")) body += chunk;
    const wire = JSON.parse(body) as Wire, asked = askedFor(wire), started = Date.now(), round = door.round;
    let status = 200, text: string;
    if (standIn) text = standInStream(standIn(wire, asked));
    else {
      const abort = new AbortController(); response.on("close", () => abort.abort());
      const sent = await fetch("https://api.deepseek.com/chat/completions", { method: "POST", redirect: "error", signal: abort.signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({ ...wire, model, stream_options: { include_usage: true } }) });
      status = sent.status; text = await sent.text();
      // Its words may repeat part of the key.
      if (status !== 200) console.error(`provider ${status}`);
    }
    const figure = (name: string) => Number([...text.matchAll(new RegExp(`"${name}":\\s*(\\d+)`, "gu"))].at(-1)?.[1] ?? 0);
    const said: string[] = [], tools: string[] = [];
    for (const line of text.split("\n")) {
      if (!line.startsWith("data: {")) continue;
      const delta = (JSON.parse(line.slice(6)) as { choices?: { delta?: { content?: string | null; tool_calls?: { function?: { name?: string; arguments?: string } }[] } }[] }).choices?.[0]?.delta;
      if (delta?.content) said.push(delta.content);
      for (const call of delta?.tool_calls ?? []) { if (call.function?.name) { tools.push(call.function.name); said.push(`\n[${call.function.name}] `); } if (call.function?.arguments) said.push(call.function.arguments); }
    }
    calls.push({ asked, round, status, ms: Date.now() - started, input: figure("prompt_tokens"), cached: figure("prompt_cache_hit_tokens"), output: figure("completion_tokens"), tools });
    transcript.push({ asked, round, request: wire, answer: said.join("") });
    response.writeHead(status, { "content-type": "text/event-stream" }).end(text);
  };
  const server = createServer((request, response) => { answer(request, response).catch((error: Error) => { if (!response.headersSent) response.writeHead(502); response.end(error.name); }); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  return { base_url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, transcript,
    get round() { return door.round; }, set round(value) { door.round = value; },
    async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}
