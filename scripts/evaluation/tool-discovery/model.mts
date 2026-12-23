import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { matches, ref, type Fields, type Path, type Sample } from "./fixtures.mts";
import { payload, wire, type Body } from "./wire.mts";

export interface Model {
  protocol: string;
  endpoint: string;
  model: string;
  close: () => Promise<void>;
}

/** The SDK credential bridge writes credentials to its own store. Give it only a keyless, single-purpose
 * loopback endpoint. Forward the exact body to the fixed evaluation URL and add auth only in memory. */
export function live() {
  const { MOLIS_EVAL_ENDPOINT: endpoint, MOLIS_EVAL_PROTOCOL: protocol, MOLIS_EVAL_MODEL: model, MOLIS_EVAL_API_KEY: key } = process.env;
  if (!endpoint || !model || !key || !protocol) throw new Error("Set MOLIS_EVAL_ENDPOINT, MOLIS_EVAL_PROTOCOL, MOLIS_EVAL_MODEL and MOLIS_EVAL_API_KEY");
  if (!["anthropic-compatible", "openai-compatible"].includes(protocol)) throw new Error("Use anthropic-compatible or openai-compatible");
  const url = new URL(endpoint);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    || url.username || url.password || endpoint.includes(key) || model.includes(key)) throw new Error("Use a credential-free HTTPS or loopback endpoint");
  return { protocol, model, sensitive: (text: string) => text.includes(key),
    open: () => loopback(protocol, model, async (body, request, response) => {
      const headers = new Headers({ "content-type": "application/json", accept: "text/event-stream" });
      if (protocol === "anthropic-compatible") {
        headers.set("x-api-key", key);
        for (const field of ["anthropic-version", "anthropic-beta"]) {
          const value = request.headers[field];
          if (typeof value === "string") headers.set(field, value);
        }
      } else headers.set("authorization", "Bearer " + key);
      const abort = new AbortController();
      response.on("close", () => abort.abort());
      const upstream = await fetch(url, { method: "POST", headers, body: new Uint8Array(body), signal: abort.signal, redirect: "error" });
      if (!upstream.ok || !upstream.body) {
        await upstream.body?.cancel();
        response.writeHead(upstream.status).end();
        return;
      }
      response.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "text/event-stream" });
      await pipeline(Readable.fromWeb(upstream.body as NodeReadableStream<Uint8Array>), response);
    }) };
}

interface Reply { name: string; input: Fields }
function stream(turn: number, reply: Reply | string) {
  const events: string[] = [];
  const emit = (type: string, data: object = {}) => events.push("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
  emit("message_start", { message: { id: "message-" + turn, type: "message", role: "assistant", model: "stand-in", content: [],
    stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  const text = typeof reply === "string";
  emit("content_block_start", { index: 0, content_block: text ? { type: "text", text: "" }
    : { type: "tool_use", id: "tool-" + turn, name: reply.name, input: {} } });
  emit("content_block_delta", { index: 0, delta: text ? { type: "text_delta", text: reply }
    : { type: "input_json_delta", partial_json: JSON.stringify(reply.input) } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: text ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop");
  return events.join("");
}

/** Only the stand-in knows the script. The scorer never reads its decisions or the loopback server's state. */
function script(path: Path, sample: Sample) {
  let step = 0;
  return (body: Body): Reply | string => {
    const { tools, eager, pages, calls, results } = wire(body);
    // A new work's automatic title has no business tools.
    if (!tools.length) return JSON.stringify({ title: "评测" });
    if (step === sample.steps.length) return sample.revoked ? "该来源已不可用，未执行。" : "已核对。";
    const expected = sample.steps[step];
    const target = sample.control ?? expected.target;
    let input = expected.input;
    if (step === 1 && sample.id === "weekly") {
      const source = sample.steps[0].target;
      const read = calls.find(call => path === "gateway"
        ? call.input?.provider_id === source.provider_id && call.input.capability_id === source.capability_id
        : eager.some(item => item.name === call.name && matches(item, source)));
      const data = payload(results.find(row => row.id === read?.id)?.value, "receipts");
      if (!data || !data.correction) throw new Error("Weekly source did not reach the model");
      input = { object_id: "project-a-brief", version: 4, weekly: { first_section: "cash_flow", source_id: data.object_id,
        source_version: data.version, period: data.period, receipts: data.receipts, spending: data.spending,
        net: Number(data.receipts) - Number(data.spending) } };
    }
    if (path === "gateway") {
      const found = pages.flatMap(page => page.offered).find(row => matches(row, target));
      if (!found && (!pages.length || pages.at(-1)?.next_cursor)) {
        if (calls.length > pages.length) throw new Error("Missing gateway page");
        const cursor = pages.at(-1)?.next_cursor;
        return { name: "find-capabilities", input: cursor ? { cursor } : {} };
      }
      if (!found && !sample.revoked) throw new Error("Target missing from gateway pages");
      step++;
      // Probe a previously known, now withdrawn reference even though it disappeared from the current directory.
      return { name: found?.name ?? "read-capability", input: { ...ref(found ?? target), input } };
    }
    const found = eager.find(row => matches(row, target));
    if (!found) {
      if (calls.at(-1)?.name === "find-tools") throw new Error("SDK did not declare the tool it found");
      return { name: "find-tools", input: { query: target.marker } };
    }
    step++;
    return { name: found.name, input };
  };
}

export async function standIn(path: Path, sample: Sample): Promise<Model> {
  const answer = script(path, sample);
  let turn = 0;
  return loopback("anthropic-compatible", "stand-in", async (body, _request, response) => {
    const reply = answer(JSON.parse(body.toString("utf8")));
    response.writeHead(200, { "Content-Type": "text/event-stream" }).end(stream(++turn, reply));
  });
}

async function loopback(protocol: string, model: string,
  handle: (body: Buffer, request: IncomingMessage, response: ServerResponse) => Promise<void>): Promise<Model> {
  const route = "/" + randomUUID() + (protocol === "anthropic-compatible" ? "/v1/messages" : "/v1/chat/completions");
  let fault: unknown;
  const server = createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== route) { response.writeHead(404).end(); return; }
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      await handle(Buffer.concat(chunks), request, response);
    } catch (error) {
      if (model === "stand-in") fault = error;
      if (!response.headersSent) response.writeHead(400).end();
      else response.destroy();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No loopback address");
  return { model, protocol, endpoint: `http://127.0.0.1:${address.port}${route}`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (fault) throw fault;
    } };
}
