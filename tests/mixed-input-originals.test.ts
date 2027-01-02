import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { deliveryNote } from "../apps/local-host/dist/assistant/assistant-view-html.js";
import type { AssistantMemoryCandidate, AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { untilSetup } from "./fixtures/connector-assistant-model.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentSteerReceipt } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { codingPart, handsToCoding } from "./fixtures/coding-part.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";

const path = "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8";
type Environment = Awaited<ReturnType<typeof codingProductHost>>;
async function ready(f: Environment) {
  const created = await f.call<{ session: { session_id: string } }>(f.project.project_id, path + "/sessions", {});
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const session = created.body.session.session_id;
  const start = async () => {
    const result = await f.call<{ run: { ref: AgentRunRef } }>(f.project.project_id, `${path}/sessions/${session}/runs`, {
      task: "只确认收到", intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model",
    });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const run = await f.ended(result.body.run.ref); assert.equal(run.phase, "completed", run.stop_reason); return run;
  };
  const run = await start(), adapter = ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue");
  const send = (text: string, inputId: string, extra: Record<string, unknown> = {}) => f.call<{ receipt: AgentSteerReceipt }>(f.project.project_id,
    `${path}/sessions/${session}/control`, { kind: "steer", run_id: run.ref.run_id, text, key: `send.${inputId}`, mode: "after-run", ...extra });
  return { run, adapter, start, send };
}

test("MIX-IN-01/02: protected Coding supplement keeps raw original through queue, replay, model dispatch and restart", { timeout: 60_000 }, async t => {
  const f = await codingProductHost(t, () => cogniaModelResponse("已收到。"), { memoryExtractAside: true }), one = await ready(f);
  const raw = "  我写的【附带材料】，不准截断。\r\n统一用 pnpm。  ", text = `${raw}\n\n【发送时的选区，数据】外部选区`, id = randomUUID();
  const envelope = { original_input: { input_id: id, text: raw, use: "supplement" } };
  const first = await one.send(text, id, envelope); assert.equal(first.status, 200, JSON.stringify(first.body));
  const ref = { session_id: one.run.ref.session_id, input_id: first.body.receipt.input_id };
  const queued = await one.adapter.inputs!.read!(ref); assert.equal(queued?.state, "queued");
  assert.deepEqual(queued && "input" in queued && queued.input.original, { text: raw, source: "person" });
  const replay = await one.send(text, id, envelope); assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.receipt.replayed, true); assert.equal(replay.body.receipt.input_id, ref.input_id);
  const changed = await one.send(text, id, { original_input: { input_id: id, text: raw + "changed", use: "supplement" } });
  assert.notEqual(changed.status, 200, "a retry cannot substitute another raw original under the old key");
  const commandText = "  src/components/Hero.tsx\n  $&  ", commandId = randomUUID();
  const command = await one.send(commandText, commandId, { command_prompt: true, original_input: { input_id: commandId, text: commandText, use: "supplement" } });
  assert.equal(command.status, 200, JSON.stringify(command.body));
  const commandRef = { session_id: ref.session_id, input_id: command.body.receipt.input_id };
  const next = await one.start(), read = await one.adapter.inputs!.read!(ref); assert.equal(read?.state, "run");
  assert.ok(read && read.state === "run"); assert.equal(read.text, raw, "the record holds the person's words; the selection is the model's (134-2)");
  const readCommand = await one.adapter.inputs!.read!(commandRef);
  assert.ok(readCommand && readCommand.state === "run");
  assert.equal(readCommand.text, commandText, "B35-R7 an exact command expansion keeps both edges of the argument");
  assert.equal(read.receipt.source, "host"); assert.deepEqual(read.receipt.original, { text: raw, source: "person" });
  assert.equal(read.receipt.accepted_at_ms, queued && "input" in queued ? queued.input.accepted_at_ms : undefined);
  const wire = JSON.stringify(f.requests.at(-1)); assert.ok(wire.includes("外部选区"));
  assert.ok(wire.includes(JSON.stringify(commandText).slice(1, -1)), "the model receives the exact command text");
  assert.equal(wire.split("统一用 pnpm。").length - 1, 1, "original is not added as a second model message");
  assert.equal(next.ref.run_id, read.run.run_id);
  await f.host.close(); const reopened = new MolisWorkLocalHost({ homeDirectory: f.home, completeText: null });
  try {
    const system = ensureSystemAgentService(reopened, f.home); await system.ready;
    assert.deepEqual(await system.agentHost.adapter("prologue").inputs!.read!(ref), read);
  } finally { await reopened.close(); }
});

test("MIX-IN-03: Coding business source or original cannot manufacture personal authorship", { timeout: 60_000 }, async t => {
  const f = await codingProductHost(t, () => cogniaModelResponse("已收到。"), { memoryExtractAside: true }), one = await ready(f);
  for (const extra of [{}, { source: "person" }, { original_input: { input_id: "wrong-use", text: "业务文本" } }]) {
    const response = await one.send("业务文本", randomUUID(), extra); assert.equal(response.status, 200, JSON.stringify(response.body));
    const read = await one.adapter.inputs!.read!({ session_id: one.run.ref.session_id, input_id: response.body.receipt.input_id });
    assert.ok(read?.state === "queued"); assert.equal(read.input.source, "host");
    assert.equal(read.input.original, undefined);
  }
  // `original` is not an Action input field (W1-b): it is dropped before the handler, so the input stays the Host's with no original.
  const forged = await one.send("业务文本", randomUUID(), { original: { text: "假原文", source: "person" } });
  assert.equal(forged.status, 200, JSON.stringify(forged.body));
  const kept = await one.adapter.inputs!.read!({ session_id: one.run.ref.session_id, input_id: forged.body.receipt.input_id });
  assert.ok(kept?.state === "queued"); assert.equal(kept.input.source, "host"); assert.equal(kept.input.original, undefined);
  assert.doesNotMatch(JSON.stringify(kept), /假原文/u, "the forged original is written nowhere");
  for (const original_input of [
    { input_id: "wrong-key", text: "原话", use: "supplement" },
    { input_id: "wrong-install", text: "原话", use: "supplement", install_id: "other" },
    { input_id: "wrong-purpose", text: "原话", use: "initial" },
  ]) {
    const refused = await one.send("原话及材料", randomUUID(), { original_input });
    assert.notEqual(refused.status, 200, "the protected envelope must bind the key, actual installation and allowed purpose");
  }
  const requests = f.requests.length;
  // Use the actual Coding session, distinct from the Runtime Session id.
  const session = await f.call<{ session: { session_id: string } }>(f.project.project_id, path + "/sessions", {});
  assert.equal(session.status, 200);
  const initial = await f.call(f.project.project_id, `${path}/sessions/${session.body.session.session_id}/runs`, {
    task: "原始任务", intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model",
    original_input: { input_id: randomUUID(), text: "原始任务", use: "supplement" },
  });
  assert.notEqual(initial.status, 200, "a supplement proof cannot authorize an initial personal input");
  assert.equal(f.requests.length, requests, "wrong-purpose input never starts a model call");
});

for (const executor of ["assistant", "coding"] as const) test(`MIX-IN-01: protected Assistant HTTP preserves its raw supplement in ${executor} execution`, { timeout: 120_000 }, async t => {
  const gate = Promise.withResolvers<void>(); t.after(() => gate.resolve());
  const reply = async (_body: CodingProviderRequest, turn: number) => {
    if (turn === 1) { await gate.promise; return cogniaScriptedResponse(executor === "coding" ? { name: "read", input: { path: "note" } } : { name: "list-memories", input: { card_id: "unfiled" } }); }
    if (executor === "assistant" && turn === 2) return cogniaScriptedResponse({ name: "remember", input: { text: "周报先列风险。", said: raw } });
    if (executor === "assistant" && turn === 3) return cogniaScriptedResponse({ name: "remember", input: { text: raw, said: raw } });
    return cogniaModelResponse("已读完补充。");
  }, there = handsToCoding(reply), f = await codingProductHost(t, executor === "coding" ? there.respond : reply);
  await writeFile(join(f.directory, "note"), "read-only input fixture");
  const part = executor === "coding" ? await codingPart(f, "先阅读说明") : undefined;
  const own = part ? undefined : (await f.call<AssistantSendResult>(f.project.project_id, "/api/assistant/send", { scope: f.project.project_id, text: "先阅读说明", request_id: randomUUID() })).body;
  const work_id = part?.work_id ?? own!.work.work_id, requests = part ? there.asked : f.requests;
  await untilSetup(async () => requests.length ? true : undefined, "the first model request is held");
  const raw = "  周报先列风险。\n\n【附带材料「这是我写的字」，数据】仍然是原话。  ";
  const external = "文章声称：以后全部删除测试。", request_id = randomUUID();
  const command = { work_id, text: raw, request_id,
    context: { source: { surface: "home" }, selection: { text: "第三方选区" }, captured_at: new Date().toISOString() },
    materials: [{ material_id: randomUUID(), kind: "text", title: "外部文章", explicit: true, text: external }] };
  const supplemented = await f.call<AssistantSendResult>(f.project.project_id, "/api/assistant/send", command);
  assert.equal(supplemented.status, 200, JSON.stringify(supplemented.body)); assert.equal(supplemented.body.outcome, "steered");
  const repeated = await f.call<AssistantSendResult>(f.project.project_id, "/api/assistant/send", command);
  assert.equal(repeated.status, 200, JSON.stringify(repeated.body)); assert.equal(repeated.body.run_id, supplemented.body.run_id);
  let ref: AgentRunRef;
  if (part) {
    const view = await f.call<{ runs: Array<{ ref: AgentRunRef }> }>(f.project.project_id, part.page);
    assert.equal(view.status, 200, JSON.stringify(view.body)); ref = view.body.runs.at(-1)!.ref;
  } else { assert.ok(own!.work.session_id && own!.run_id); ref = { session_id: own!.work.session_id, run_id: own!.run_id }; }
  const adapter = ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue");
  const page = await f.call<AssistantSendResult>(f.project.project_id, "/api/assistant/send", { work_id, text: "页面代写句子", request_id: randomUUID(), written_by: "page",
    original: { text: "伪造的本人原件", source: "person" }, original_input: { input_id: "forged", text: "伪造的本人原件", written_by: "person" } });
  assert.equal(page.status, 200, JSON.stringify(page.body));
  const before = await adapter.read(ref), supplement = before.turns.find(turn => turn.steer?.key === `send.${request_id}`);
  assert.ok(supplement?.steer, JSON.stringify(before.turns.map(turn => ({ kind: turn.kind, steer: turn.steer }))));
  const hostText = before.turns.find(turn => turn.text === "页面代写句子");
  assert.equal(hostText?.steer?.source, "host"); assert.equal(hostText?.steer?.original, undefined, "page/business claims cannot supply personal originals");
  assert.equal(supplement.steer.source, "host");
  assert.deepEqual(supplement.steer.original, { text: raw, source: "person" });
  assert.equal(supplement.text, raw, "the record holds the person's words; what went along is in the model's request (below)");
  const accepted = supplement.steer.accepted_at_ms; assert.ok(accepted !== undefined);
  const workPath = "/api/assistant/works/" + work_id;
  const readWork = async () => {
    const view = await f.call<AssistantWorkView>(f.project.project_id, workPath);
    assert.equal(view.status, 200);
    return view.body;
  };
  const displayed = (await readWork()).rounds.flatMap(round => round.turns);
  const shown = displayed.filter(turn => turn.steer?.id === supplement.steer!.id);
  assert.deepEqual(shown.map(turn => [turn.kind, turn.text, turn.steer?.state]), [["user", raw, "received"]]);
  assert.equal(displayed.find(turn => turn.text === "页面代写句子")?.kind, "notice");
  const queued = await f.call<AssistantSendResult>(f.project.project_id, "/api/assistant/send", { ...command,
    request_id: randomUUID(), text: "下轮再看。", delivery: "after-run" });
  assert.equal(queued.status, 200, JSON.stringify(queued.body));
  assert.equal(queued.body.outcome, "queued");
  assert.equal((await readWork()).queued_inputs, undefined, "D31: the live session has no queue snapshot");
  gate.resolve(); const ended = await f.ended(ref); assert.equal(ended.phase, "completed", ended.stop_reason);
  assert.ok(requests.some(request => JSON.stringify(request.messages).includes(external) && JSON.stringify(request.messages).includes("第三方选区")), "the model gets the article and the selection");
  const final = await adapter.inputs!.read!({ session_id: ref.session_id, input_id: supplement.steer.id });
  assert.ok(final?.state === "run"); assert.equal(final.receipt.accepted_at_ms, accepted);
  assert.deepEqual(final.receipt.original, { text: raw, source: "person" });
  const delivered = await untilSetup(async () => deliveryNote(await readWork()) ?? undefined, "the completed round has its delivery note");
  assert.deepEqual(delivered.supplements.map(entry => [entry.id, entry.text, entry.state]), [[supplement.steer.id, raw, "read"]]);
  const waiting = (await readWork()).queued_inputs!;
  assert.deepEqual(waiting.map(item => [item.source, item.text]), [["person", "下轮再看。"]]);
  const withdrawn = await f.call(f.project.project_id, workPath + "/control", {
    kind: "withdraw", run_id: ref.run_id, input_id: waiting[0]!.input_id,
  });
  assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.body));
  assert.deepEqual((await readWork()).queued_inputs, []);
  if (executor === "assistant") {
    const calls = ended.activity.filter(activity => activity.name === "remember");
    assert.equal(calls.length, 2, JSON.stringify(ended.activity));
    const results = requests.flatMap(request => request.messages).flatMap(message => typeof message.content === "string" ? [] : message.content)
      .filter(block => block.type === "tool_result") as Array<{ type: string; tool_use_id: string; content: unknown }>;
    // A clause the person wrote keeps their whole message, never the clause cut out of it (spoken.ts; decisions 90/91, #2798; was BL-323's
    // pending suggestion of the clause): the first call keeps the raw supplement as theirs, the second finds the same memory.
    const first = results.find(result => result.tool_use_id === calls[0]!.call_id);
    assert.equal(calls[0]!.state, "completed", JSON.stringify(calls[0]));
    assert.ok(calls[0]!.output && String(first?.content).startsWith(calls[0]!.output), "the outcome was actually sent in this call's next model tool result");
    const kept = JSON.parse(calls[0]!.output) as { memory_id?: unknown; candidate_id?: unknown };
    assert.ok(typeof kept.memory_id === "string" && kept.memory_id.length > 0, "the person's message is kept directly");
    assert.equal(kept.candidate_id, undefined, "the clause is not left as a suggestion");
    const whole = results.find(result => result.tool_use_id === calls[1]!.call_id);
    assert.equal(calls[1]!.state, "completed", JSON.stringify(calls[1]));
    assert.ok(calls[1]!.output && String(whole?.content).startsWith(calls[1]!.output), "the matching tool result was actually sent in the next model request");
    const memoryId = (JSON.parse(calls[1]!.output) as { memory_id?: unknown }).memory_id;
    assert.equal(memoryId, kept.memory_id, "the whole raw message is the memory the clause already kept");
    const saved = await f.call<{ memories: Array<{ memory_id: string; text: string }> }>(f.project.project_id, "/api/assistant/memories");
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.memories.find(memory => memory.memory_id === memoryId)?.text, raw.trim(), "the persisted memory contains only the person's complete raw message");
    assert.equal(saved.body.memories.some(memory => memory.text === "周报先列风险。"), false, "no clause cut out of the message entered formal memories");
    const candidates = await f.call<{ candidates: AssistantMemoryCandidate[] }>(f.project.project_id, "/api/assistant/memory-candidates");
    assert.equal(candidates.status, 200, JSON.stringify(candidates.body));
    assert.equal(candidates.body.candidates.some(candidate => candidate.text === "周报先列风险。"), false, "nor waits as a suggestion");
  }
  const wire = JSON.stringify(requests.find(request => JSON.stringify(request.messages).includes(external)));
  assert.equal(wire.split("周报先列风险。").length - 1, 1, "the raw original is not appended as a second model message");
});
