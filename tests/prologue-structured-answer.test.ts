import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPrologueNodeAdapter, type PrologueTextInput } from "@molis-ai/molis-work-service-agent-host";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

// Decision Q7 (hardcoding remediation W0-1b) and decision 99: a schema-shaped answer goes through one required "submit answer" tool whose
// arguments are the answer, else the text checked against the schema it was told — and is never dug out of prose. A protocol's own
// structured-output field is never sent: services accept it and answer in prose anyway.

const schema = { type: "object", properties: { title: { type: "string", minLength: 1 } }, required: ["title"] } as const;
type Sent = { response_format?: unknown; output_config?: { format?: unknown }; tools?: { name?: string; input_schema?: unknown; function?: { name: string; parameters: unknown } }[]; tool_choice?: unknown };
/** What the fixture provider answers next: text, and on the Anthropic line optionally one tool call with these raw arguments. */
type Reply = { text?: string; call?: { name: string; args: string } };

function anthropicStream(response: ServerResponse, reply: Reply) {
  const event = (type: string, value: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  event("message_start", { message: { id: "m", type: "message", role: "assistant", model: "reported", content: [], usage: { input_tokens: 9, output_tokens: 0 } } });
  let index = 0;
  if (reply.text !== undefined) {
    event("content_block_start", { index, content_block: { type: "text", text: "" } });
    event("content_block_delta", { index, delta: { type: "text_delta", text: reply.text } });
    event("content_block_stop", { index }); index++;
  }
  if (reply.call) {
    event("content_block_start", { index, content_block: { type: "tool_use", id: "toolu_1", name: reply.call.name, input: {} } });
    event("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: reply.call.args } });
    event("content_block_stop", { index });
  }
  event("message_delta", { delta: { stop_reason: reply.call ? "tool_use" : "end_turn" }, usage: { output_tokens: 3 } }); event("message_stop", {});
}

function openaiStream(response: ServerResponse, reply: Reply) {
  response.write(`data: ${JSON.stringify({ model: "reported", choices: [{ index: 0, delta: { content: reply.text ?? "" }, finish_reason: null }] })}\n\n`);
  if (reply.call) response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_1", type: "function",
    function: { name: reply.call.name, arguments: reply.call.args } }] }, finish_reason: null }] })}\n\n`);
  response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: reply.call ? "tool_calls" : "stop" }], usage: { prompt_tokens: 9, completion_tokens: 3 } })}\n\ndata: [DONE]\n\n`);
}

async function fixture(run: (f: { ask: (protocol: "openai-compatible" | "anthropic-compatible", reply: Reply, extra?: Partial<PrologueTextInput>) => ReturnType<Awaited<ReturnType<typeof createPrologueNodeAdapter>>["inference"]["completeTextResult"]>; sent: Sent[] }) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), "structured-answer-"));
  const sent: Sent[] = [];
  let next: Reply = {};
  const server = createServer(async (request, response) => {
    let raw = ""; for await (const chunk of request.setEncoding("utf8")) raw += chunk;
    sent.push(JSON.parse(raw));
    response.writeHead(200, { "content-type": "text/event-stream" });
    if (request.url === "/messages") anthropicStream(response, next); else openaiStream(response, next);
    response.end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.structured-answer.test", appVersion: "1.0.0" },
    storageRoot: join(home, "runtime"), modelConfiguration: async () => { throw new Error("unused"); } });
  try {
    await run({ sent, ask: (protocol, reply, extra = {}) => {
      next = reply;
      return adapter.inference.completeTextResult({ protocol, endpoint: `http://127.0.0.1:${address.port}${protocol === "anthropic-compatible" ? "/messages" : "/chat/completions"}`,
        model: "selected", prompt: "Name this.", credential_ref: "fixture", resolveCredential: () => "fixture-key", max_output_tokens: 200, timeout_ms: 15_000,
        structured: { schema, name: "naming" }, ...extra });
    } });
  } finally {
    await adapter.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
}

test("the OpenAI line gets the same one required submit tool: no protocol's own structured-output field is sent", { timeout: 30_000 }, () => fixture(async f => {
  const result = await f.ask("openai-compatible", { call: { name: "submit_answer", args: '{"title":"Weekly plan"}' } });
  assert.deepEqual(result.structured, { title: "Weekly plan" });
  assert.equal(result.kept, undefined);
  const body = f.sent.at(-1)!;
  assert.deepEqual(body.tools?.map(tool => [tool.function?.name, tool.function?.parameters]), [["submit_answer", schema]]);
  assert.equal(body.tool_choice, "required");
  assert.equal(body.response_format, undefined);
}));

test("without native output the model gets exactly one required submit tool, and its checked arguments are the answer, prose aside", { timeout: 30_000 }, () => fixture(async f => {
  const result = await f.ask("anthropic-compatible", { text: "Sure! Here is the title you asked for:", call: { name: "submit_answer", args: '{"title":"Weekly plan"}' } });
  assert.deepEqual(result.structured, { title: "Weekly plan" });
  assert.equal(result.value, '{"title":"Weekly plan"}', "the answer is the submitted arguments, not the prose around the call");
  assert.equal(result.kept, undefined);
  const body = f.sent.at(-1)!;
  assert.deepEqual(body.tools?.map(tool => [tool.name, tool.input_schema]), [["submit_answer", schema]]);
  assert.deepEqual(body.tool_choice, { type: "any" }, "toolChoice required on the Anthropic line");
  assert.equal(body.output_config?.format, undefined, "the Anthropic line's own format field is not sent either");
  assert.equal(f.sent.length, 1, "one call, no retry");
}));

test("a schema that is not an object travels under `answer` in the tool's arguments and comes back unwrapped", { timeout: 30_000 }, () => fixture(async f => {
  const list = { type: "array", items: { type: "string" } } as const;
  const result = await f.ask("anthropic-compatible", { call: { name: "submit_answer", args: '{"answer":["a","b"]}' } }, { structured: { schema: list } });
  assert.deepEqual(result.structured, ["a", "b"]);
  assert.deepEqual(f.sent.at(-1)!.tools?.[0]?.input_schema, { type: "object", properties: { answer: list }, required: ["answer"] });
}));

test("submitted arguments that do not fit are kept as the model gave them, marked invalid (TOOL_ARGUMENTS_INVALID)", { timeout: 30_000 }, () => fixture(async f => {
  const result = await f.ask("anthropic-compatible", { call: { name: "submit_answer", args: '{"title":""}' } });
  assert.equal(result.kept, "structure_invalid");
  assert.equal("structured" in result, false);
  assert.equal(result.value, '{"title":""}', "the raw arguments are kept");
  assert.equal(result.usage[0]?.output.tokens, 3, "the paid call's usage is kept");
  assert.equal(f.sent.length, 1);
}));

test("a provider that ignores the required tool answers in text, which gets only the local check: prose around JSON is never salvaged", { timeout: 30_000 }, () => fixture(async f => {
  const clean = await f.ask("anthropic-compatible", { text: '{"title":"Weekly plan"}' });
  assert.deepEqual(clean.structured, { title: "Weekly plan" });
  const chatty = 'Of course. {"title":"Weekly plan"} Let me know if you need more.';
  const kept = await f.ask("anthropic-compatible", { text: chatty });
  assert.equal(kept.kept, "structure_invalid");
  assert.equal("structured" in kept, false);
  assert.equal(kept.value, chatty, "the original text is kept whole");
}));

test("on the OpenAI line too, prose around JSON instead of the submitted call is kept whole, marked invalid", { timeout: 30_000 }, () => fixture(async f => {
  const chatty = 'Here you go: {"title":"Weekly plan"}';
  const kept = await f.ask("openai-compatible", { text: chatty });
  assert.deepEqual([kept.kept, kept.value, "structured" in kept], ["structure_invalid", chatty, false]);
}));

test("a run that reads on-demand materials keeps only the reader tool, so its answer goes the local check instead of a submit tool", { timeout: 30_000 }, () => fixture(async f => {
  const result = await f.ask("anthropic-compatible", { text: '{"title":"Weekly plan"}' },
    { text_materials: [{ material_id: "notes", title: "Notes", text: "the whole note", delivery: "on-demand" }] });
  assert.deepEqual(result.structured, { title: "Weekly plan" });
  const body = f.sent.at(-1)!;
  assert.equal(body.tools?.some(tool => tool.name === "submit_answer"), false, "no submit tool beside the reader");
  assert.notDeepEqual(body.tool_choice, { type: "any" }, "the model is not forced to call a tool");
  assert.ok(JSON.stringify(body).includes("response_schema"), "the local check carries no schema on the wire, so the model is told it");
}));
