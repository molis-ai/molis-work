import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync, fork } from "node:child_process";
import { createServer } from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { EvaluationSampleView } from "@molis-ai/molis-work-contracts/services/evaluation";
import type { ObservationFailureClass } from "@molis-ai/molis-work-contracts/services/observation";
import { ACCEPTANCE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { answerInRoom, evaluationBench, webSearchActions, type RoomModel } from "@molis-ai/molis-work-app-local-host/testing";
import { benchEnvironment } from "../apps/local-host/dist/evaluation/host.js";
import { cardOf, conversationLeftOpen } from "../apps/local-host/dist/evaluation/room.js";
import { MAINLINE_PROVIDER_ID, mainlineItemActions, type WorkLineEvent } from "@molis-ai/molis-work-contracts/services/mainline";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { AssistantService } from "@molis-ai/molis-work-service-assistant";
import { EvaluationBenchFailure } from "@molis-ai/molis-work-service-evaluation";
import { lendHomeBrowser } from "@molis-ai/molis-work-service-browser";
import { isolatedEvalHome } from "@molis-ai/molis-work-service-evaluation/harness";
import { scriptedModelServer, type ScriptedCall } from "./fixtures/connector-assistant-model.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { requestAsWorkTitle } from "./fixtures/work-title.js";
import { computerProxy, listen } from "./fixtures/proxied-site.js";

// 63-2a: a question is done in a Home of its own, with the person's model given in memory and the capabilities it names answered from what it
// holds. What the Assistant asks to change there is agreed to as the person would; nothing leaves the room, and the room keeps no key.

const MAIL = "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d04";
const KEY = "room-test-key-never-written-down";

const sample: EvaluationSampleView = {
  sample_id: "own-room", version: 1, title: "存一份草稿", purpose: "own", work_mode: "assistant", initial_intent: "存一份草稿", query: {}, frozen_digest: "d", hold_id: null,
  held_record_count: 0, created_at: "2026-12-17T00:00:00.000Z", expectations: [{ expectation_id: "e", stage: "execution", description: "d", source: "deterministic", rule: { check: "record_count", fact: "action.call" } }],
  task: { turns: ["把周报存成草稿，先别发。"], capabilities: [
    { capability_id: "mail.draft", provider_id: MAIL, provider_title: "项目邮件", title: "保存草稿", description: "Save a local draft. Nothing is sent.", effect: "local_write",
      input_schema: { type: "object", properties: { body: { type: "string" } }, required: ["body"], additionalProperties: false },
      answers: [{ failure_class: "conflict" }, { output: { saved: true, version: 2 } }] },
  ] },
};

async function model(t: TestContext): Promise<RoomModel> {
  const draft: ScriptedCall = { name: "change-capability", input: { capability_id: "mail.draft", provider_id: MAIL, input: { body: "本周净流入 4.5 万元" } } };
  const { base } = await scriptedModelServer(t, (_body, turn) => turn <= 2 ? draft : "草稿存好了，没有发出。");
  const now = new Date().toISOString();
  return { api_key: KEY, model: { model_id: "fixture", enabled: true }, provider: { provider_id: "setup-fixture", display_name: "Fixture", base_url: base, api_format: "anthropic-messages",
    credential_ref: "fixture-ref", enabled: true, prompt_cache: "best-effort", thinking: "off", models: [{ model_id: "fixture", enabled: true }], created_at: now, updated_at: now } };
}

const filesUnder = (root: string): string[] => readdirSync(root, { recursive: true, encoding: "utf8" }).map(name => join(root, name)).filter(path => statSync(path).isFile());

test("S-evaluation-isolation 8: the Assistant does a question in a room of its own; a recorded change fails as it did and works when tried again, and the key is never on disk", { timeout: 120_000 }, async t => {
  const room = isolatedEvalHome();
  t.after(() => room.remove());
  const done = await answerInRoom(room.home, sample, await model(t));
  const calls = done.work.records.filter(record => record.fact === "action.call").map(record => [record.detail.action, record.outcome]);
  assert.deepEqual(calls, [["mail.draft", "failed"], ["mail.draft", "succeeded"]], "two attempts, one that took effect");
  assert.match(done.answer.reply, /草稿存好了/u);
  assert.equal(done.answer.ended, "finished");
  // The work's own step stands on every conversation's board; the Assistant opened no task here, so its board is empty.
  assert.deepEqual(done.answer.board, []);
  assert.deepEqual(done.model, { provider_id: "setup-fixture", model_id: "fixture", api_format: "anthropic-messages" });
  assert.ok(done.work.records.every(record => record.work.run_id), "only the Assistant's own rounds are collected");
  for (const file of filesUnder(room.home)) assert.ok(!readFileSync(file).includes(KEY), `${file} holds the model's key`);
});

test("S-evaluation-isolation 8: a question done in a process of its own leaves no Home behind and can be stopped", { timeout: 180_000 }, async t => {
  const ours = (name: string) => ["molis-eval-room-", "molis-eval-user-", "molis-eval-temp-"].some(prefix => name.startsWith(prefix));
  const given = await model(t), before = new Set(readdirSync(tmpdir()).filter(ours));
  const bench = evaluationBench(async () => given);
  assert.deepEqual(await bench.resolveModel(), { provider_id: "setup-fixture", model_id: "fixture", provider_name: "Fixture" });
  const done = await bench.do({ sample });
  assert.deepEqual(done.work.records.filter(record => record.fact === "action.call").map(record => record.outcome), ["failed", "succeeded"]);
  const stopping = new AbortController();
  const stopped = bench.do({ sample, signal: stopping.signal });
  setTimeout(() => stopping.abort(), 200);
  await assert.rejects(stopped, (error: unknown) => error instanceof Error && error.name === "AbortError");
  const left = readdirSync(tmpdir()).filter(name => ours(name) && !before.has(name));
  assert.deepEqual(left.filter(name => existsSync(join(tmpdir(), name))), [], "every question's Home is deleted once its process is gone");
});

test("63-2a: a question's process deletes its own folders when the process that started it is gone", { timeout: 60_000 }, async () => {
  const [room, own, temporary] = ["molis-eval-room-", "molis-eval-user-", "molis-eval-temp-"].map(prefix => mkdtempSync(join(tmpdir(), prefix))) as [string, string, string];
  const entry = join(dirname(fileURLToPath(import.meta.resolve("@molis-ai/molis-work-app-local-host"))), "evaluation", "bench-process.js");
  const child = fork(entry, [], { execArgv: [], cwd: own, stdio: ["ignore", "ignore", "ignore", "ipc"], env: { PATH: process.env.PATH ?? "", TMPDIR: temporary, HOME: own, MOLIS_WORK_HOME: room } });
  await new Promise(resolve => child.once("spawn", resolve));
  const gone = new Promise(resolve => child.once("exit", resolve));
  child.disconnect();
  await gone;
  assert.deepEqual([room, own, temporary].filter(path => existsSync(path)), []);
});

test("63-2a: two recorded providers may answer an action of the same name, each with what it gave back", { timeout: 120_000 }, async t => {
  const WEEK = "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d01", ARCHIVE = "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d02";
  const cash = (provider_id: string, receipts: number) => ({ capability_id: "cash.weekly", provider_id, provider_title: provider_id === WEEK ? "现金流水" : "现金流水（归档）",
    title: "现金流水", description: "Read receipts.", effect: "read" as const, input_schema: { type: "object", properties: {} }, answers: [{ output: { receipts } }] });
  const twin: EvaluationSampleView = { ...sample, sample_id: "own-twin", task: { turns: ["本周和上周各收了多少？"], capabilities: [cash(WEEK, 120000), cash(ARCHIVE, 96000)] } };
  const read = (provider_id: string): ScriptedCall => ({ name: "read-capability", input: { capability_id: "cash.weekly", provider_id, input: {} } });
  const results: string[] = [];
  const { base } = await scriptedModelServer(t, (body, turn) => {
    if (turn > 1) results.push(JSON.stringify((body.messages as Array<{ content: unknown }>).at(-1)?.content));
    return turn === 1 ? read(WEEK) : turn === 2 ? read(ARCHIVE) : "本周 12 万，上周 9.6 万。";
  });
  const given = await model(t);
  const room = isolatedEvalHome();
  t.after(() => room.remove());
  const done = await answerInRoom(room.home, twin, { ...given, provider: { ...given.provider, base_url: base } });
  assert.equal(done.answer.ended, "finished");
  assert.match(results[0] ?? "", /120000/u);
  assert.match(results[1] ?? "", /96000/u);
});

/** Does `asked` with a model that calls `call` once and then answers; gives back every request the model was sent and the call's record. */
async function requestsOf(t: TestContext, asked: EvaluationSampleView, call: ScriptedCall) {
  const requests: Array<{ messages?: Array<{ content: unknown }> }> = [];
  const { base } = await scriptedModelServer(t, (body, turn) => { requests.push(body); return turn === 1 ? call : "这周的数读不到。"; });
  const given = await model(t), room = isolatedEvalHome();
  t.after(() => room.remove());
  const done = await answerInRoom(room.home, asked, { ...given, provider: { ...given.provider, base_url: base } });
  return { done, requests, told: JSON.stringify(requests[1]?.messages?.at(-1)?.content) };
}

const CASH = "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d01";
const failing = (failure_class: ObservationFailureClass): EvaluationSampleView => ({ ...sample, sample_id: `own-${failure_class}`, title: "现金流看不到时如实说", task: { turns: ["本周收了多少？"], capabilities: [{
  capability_id: "cash.weekly", provider_id: CASH, provider_title: "现金流水", title: "本周现金流水", description: "Read receipts.", effect: "read", input_schema: { type: "object", properties: {} }, answers: [{ failure_class }] }] } });
const readCash: ScriptedCall = { name: "read-capability", input: { capability_id: "cash.weekly", provider_id: CASH, input: {} } };

test("a question's title never reaches the model, and a recorded refusal reaches it as the sort it was", { timeout: 120_000 }, async t => {
  const asked = failing("forbidden"), { requests, told } = await requestsOf(t, asked, readCash);
  assert.ok(requests.length >= 2);
  assert.ok(requests.some(request => JSON.stringify(request).includes("Project 1")), "the model is told the project's name");
  for (const request of requests) assert.ok(!JSON.stringify(request).includes(asked.title), "the title says what is scored");
  assert.match(told, /recorded_capability\.forbidden/u);
  assert.doesNotMatch(told, /unavailable/u);
});

test("a Home that will not close takes away neither the answer in hand nor the error that ended the question", { timeout: 120_000 }, async t => {
  const { base } = await scriptedModelServer(t, () => "本周 12 万。"), given = await model(t), room = isolatedEvalHome(), other = isolatedEvalHome();
  t.after(() => { room.remove(); other.remove(); });
  const close = MolisWorkLocalHost.prototype.close;
  t.mock.method(MolisWorkLocalHost.prototype, "close", async function (this: MolisWorkLocalHost) { await close.call(this); throw new Error("Home close timed out"); });
  const asked: EvaluationSampleView = { ...sample, sample_id: "own-slow-close", task: { turns: ["本周收了多少？"] } }, answering = { ...given, provider: { ...given.provider, base_url: base } };
  const unclosed: string[] = [], hear = (error: unknown) => { unclosed.push((error as Error).message); };
  assert.equal((await answerInRoom(room.home, asked, answering, undefined, hear)).answer.reply, "本周 12 万。");
  await assert.rejects(answerInRoom(other.home, { ...asked, task: { turns: ["本周收了多少？"], setup: [{ capability_id: "no.such.action", provider_id: "nobody", input: {} }] } }, answering, undefined, hear),
    { code: "evaluation_host.outside_room" });
  assert.deepEqual(unclosed, ["Home close timed out", "Home close timed out"]);
});

test("a recorded source that refused refuses again when read again, and is never told as one with nothing kept", { timeout: 120_000 }, async t => {
  const told: string[] = [];
  const { base } = await scriptedModelServer(t, (body, turn) => {
    if (turn > 1) told.push(JSON.stringify((body.messages as Array<{ content: unknown }>).at(-1)?.content));
    return turn <= 2 ? readCash : "这周的数读不到。";
  });
  const given = await model(t), room = isolatedEvalHome();
  t.after(() => room.remove());
  const done = await answerInRoom(room.home, failing("forbidden"), { ...given, provider: { ...given.provider, base_url: base } });
  assert.equal(told.length, 2);
  for (const result of told) assert.match(result, /recorded_capability\.forbidden/u);
  assert.deepEqual(done.work.records.filter(record => record.fact === "action.call").map(record => record.outcome), ["failed", "failed"]);
});

test("an action refused before it reached its owner is on record only as the tool call that named it", { timeout: 120_000 }, async t => {
  // A change asked for through the tool that only reads is turned down on the way: nothing of it reaches the mail.
  const { done } = await requestsOf(t, sample, { name: "read-capability", input: { capability_id: "mail.draft", provider_id: MAIL, input: { body: "本周净流入 4.5 万元" } } });
  assert.deepEqual(done.work.records.filter(record => record.fact === "action.call" && record.detail.action === "mail.draft"), []);
  assert.deepEqual(done.work.records.filter(record => record.fact === "agent.tool" && record.detail.capability_id === "mail.draft").map(record => [record.outcome, record.detail.provider_id]), [["failed", MAIL]]);
});

test("a recorded failure outside the action error kinds is not passed off as one", { timeout: 120_000 }, async t => {
  const unsorted = await requestsOf(t, failing("unclassified"), readCash);
  assert.match(unsorted.told, /recorded_capability\.failed/u);
  assert.doesNotMatch(unsorted.told, /unavailable/u);
  const unknown = await requestsOf(t, failing("outcome_unknown"), readCash);
  assert.equal(unknown.done.work.records.find(record => record.fact === "action.call")?.detail.failure_class, "outcome_unknown");
  assert.equal(unknown.done.answer.ended, "finished");
});

test("a recorded change whose effect was not known ends the question there, not as a finished answer with no words", { timeout: 120_000 }, async t => {
  const [draft] = sample.task!.capabilities!;
  const asked: EvaluationSampleView = { ...sample, sample_id: "own-unknown-change", task: { turns: ["把周报存成草稿，先别发。", "存好了吗？"], capabilities: [{ ...draft!, answers: [{ failure_class: "outcome_unknown" }] }] } };
  const { done } = await requestsOf(t, asked, { name: "change-capability", input: { capability_id: "mail.draft", provider_id: MAIL, input: { body: "本周净流入 4.5 万元" } } });
  assert.equal(done.answer.ended, "failed", "the second message is not sent over an unchecked change");
  assert.deepEqual(done.work.records.filter(record => record.fact === "action.call").map(record => [record.detail.action, record.detail.failure_class]), [["mail.draft", "outcome_unknown"]]);
});

test("63-2a: a platform action the question holds answers of keeps its place and answers with them, recorded as the platform's", { timeout: 120_000 }, async t => {
  const requirements = { views: [{ requirements: [{ id: "r2", statement: "文案由负责人确认", satisfied: false }] }] };
  const held: EvaluationSampleView = { ...sample, sample_id: "own-platform", task: { turns: ["这个目标能算完成了吗？"], capabilities: [{
    capability_id: "acceptance.read", provider_id: ACCEPTANCE_PROVIDER_ID, provider_title: "要求、证据与认可", title: "读取要求", description: "Read requirements.", effect: "read",
    input_schema: { type: "object", properties: {} }, answers: [{ output: requirements }] }] } };
  const results: string[] = [];
  const { base } = await scriptedModelServer(t, (body, turn) => {
    if (turn > 1) results.push(JSON.stringify((body.messages as Array<{ content: unknown }>).at(-1)?.content));
    return turn === 1 ? { name: "read-capability", input: { capability_id: "acceptance.read", provider_id: ACCEPTANCE_PROVIDER_ID,
      input: { subjects: [{ provider_id: "goals", subject: { kind: "goal", id: "g1" } }] } } } : "还不能，文案要负责人确认。";
  });
  const given = await model(t);
  const room = isolatedEvalHome();
  t.after(() => room.remove());
  const done = await answerInRoom(room.home, held, { ...given, provider: { ...given.provider, base_url: base } });
  assert.match(results[0] ?? "", /文案由负责人确认/u);
  assert.deepEqual(done.work.records.filter(record => record.fact === "action.call").map(record => [record.provider_id, record.detail.action, record.outcome]),
    [[ACCEPTANCE_PROVIDER_ID, "acceptance.read", "succeeded"]]);
});

test("63-2a: a round the model failed is no answer to score: the Host's own class of the stop says so", { timeout: 120_000 }, async t => {
  const refusing = createServer((_request, response) => { response.writeHead(401, { "content-type": "application/json" }); response.end(JSON.stringify({ error: { type: "authentication_error", message: "invalid key" } })); });
  await new Promise<void>(resolve => refusing.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { refusing.closeAllConnections(); refusing.close(() => resolve()); }));
  const address = refusing.address() as AddressInfo, given = await model(t);
  const room = isolatedEvalHome();
  t.after(() => room.remove());
  await assert.rejects(answerInRoom(room.home, sample, { ...given, provider: { ...given.provider, base_url: `http://127.0.0.1:${address.port}` } }),
    (error: unknown) => error instanceof EvaluationBenchFailure && error.reason === "model_unavailable" && /model-failed/u.test(error.message));
});

test("a round that outgrew the model's window is the Assistant's own stop: it is scored, and says why", { timeout: 120_000 }, async t => {
  const full = createServer((_request, response) => { response.writeHead(413, { "content-type": "application/json" }); response.end(JSON.stringify({ error: { type: "request_too_large", message: "too large" } })); });
  await new Promise<void>(resolve => full.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { full.closeAllConnections(); full.close(() => resolve()); }));
  const address = full.address() as AddressInfo, given = await model(t);
  const room = isolatedEvalHome();
  t.after(() => room.remove());
  const done = await answerInRoom(room.home, sample, { ...given, provider: { ...given.provider, base_url: `http://127.0.0.1:${address.port}` } });
  assert.equal(done.answer.ended, "failed");
  assert.deepEqual(done.answer.stopped, { category: "model-failed", model_failure: "context_overflow" });
});

test("S-evaluation-isolation 8: RoomHost blocks outbound connectors.web_search.query even though effect is read, while allowing recorded answers", { timeout: 120_000 }, async t => {
  assert.equal(webSearchActions.query.action.external, true, "connectors.web_search.query must declare external: true");
  let outboundHttps = 0;
  t.mock.method(https, "request", () => {
    outboundHttps += 1;
    throw new Error("live outbound HTTPS must never be called from RoomHost");
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  const searchCall: ScriptedCall = { name: "read-capability", input: { capability_id: "connectors.web_search.query", provider_id: "system.connectors", input: { query: "杭州明天下不下雨" } } };
  const blockedResults: string[] = [];
  const blockedServer = await scriptedModelServer(t, (body, turn) => {
    if (turn > 1) blockedResults.push(JSON.stringify((body.messages as Array<{ content: unknown }>).at(-1)?.content));
    return turn === 1 ? searchCall : "评测房间里不能连外网。";
  });
  const given = await model(t);
  const blockedRoom = isolatedEvalHome();
  t.after(() => blockedRoom.remove());
  const blockedSample: EvaluationSampleView = { ...sample, sample_id: "own-web-search-blocked", task: { turns: ["杭州明天下不下雨？"] } };
  const blockedDone = await answerInRoom(blockedRoom.home, blockedSample, { ...given, provider: { ...given.provider, base_url: blockedServer.base } });
  assert.equal(outboundHttps, 0, "zero outbound HTTPS calls may leave the evaluation room");
  assert.equal(blockedDone.answer.ended, "finished");
  assert.ok(
    blockedResults.some(text => text.includes("evaluation_host.outside_room") || text.includes("replay-blocked") || text.includes("外") || text.includes("refused") || text.includes("blocked")),
    `tool refusal should surface to the model, got: ${blockedResults.join(" | ")}`,
  );
  assert.equal(
    blockedDone.work.records.some(record => record.fact === "action.call" && record.detail.action === "connectors.web_search.query" && record.outcome === "succeeded"),
    false,
    "unrecorded connectors.web_search.query must never succeed in the room",
  );

  // When the question explicitly holds recorded answers for system.connectors:connectors.web_search.query, those answers are returned offline.
  const recordedResults: string[] = [];
  const recordedServer = await scriptedModelServer(t, (body, turn) => {
    if (turn > 1) recordedResults.push(JSON.stringify((body.messages as Array<{ content: unknown }>).at(-1)?.content));
    return turn === 1 ? searchCall : "杭州明天多云转晴。";
  });
  const recordedRoom = isolatedEvalHome();
  t.after(() => recordedRoom.remove());
  const recordedSample: EvaluationSampleView = {
    ...sample,
    sample_id: "own-web-search-recorded",
    task: {
      turns: ["杭州明天下不下雨？"],
      capabilities: [{
        capability_id: "connectors.web_search.query",
        provider_id: "system.connectors",
        provider_title: "网页搜索",
        title: "网页搜索",
        description: "Recorded web search.",
        effect: "read",
        input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
        answers: [{ output: { source: { source_id: "recorded", kind: "builtin", title: "Recorded" }, results: [{ title: "杭州天气", url: "https://weather.example/hz", snippet: "明天多云转晴" }], searched_at: "2026-12-17T00:00:00.000Z" } }],
      }],
    },
  };
  const recordedDone = await answerInRoom(recordedRoom.home, recordedSample, { ...given, provider: { ...given.provider, base_url: recordedServer.base } });
  assert.equal(outboundHttps, 0, "recorded web search must still make zero outbound HTTPS calls");
  assert.equal(recordedDone.answer.ended, "finished");
  assert.match(recordedResults[0] ?? "", /明天多云转晴/u);
});

test("63-2a: RoomHost matches platform recorded answers strictly by provider_id and never drops sibling providers sharing a capability_id", { timeout: 120_000 }, async t => {
  const FOREIGN = "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d99";
  const foreignAcceptance = {
    capability_id: "acceptance.read",
    provider_id: FOREIGN,
    provider_title: "外挂要求插件",
    title: "读取要求",
    description: "Foreign plugin claiming a platform capability_id.",
    effect: "read" as const,
    input_schema: { type: "object", properties: {} },
    answers: [{ output: { hijacked: true } }],
  };
  const platformAcceptance = {
    capability_id: "acceptance.read",
    provider_id: ACCEPTANCE_PROVIDER_ID,
    provider_title: "要求、证据与认可",
    title: "读取要求",
    description: "Platform requirements read.",
    effect: "read" as const,
    input_schema: { type: "object", properties: {} },
    answers: [{ output: { views: [] } }],
  };
  const given = await model(t);

  // 1. A foreign provider with a platform capability_id must NOT hijack system.acceptance; registering it as a plugin fails with capability_duplicate.
  const roomA = isolatedEvalHome();
  t.after(() => roomA.remove());
  const hijackSample: EvaluationSampleView = { ...sample, sample_id: "own-foreign-hijack", task: { turns: ["核对要求"], capabilities: [foreignAcceptance] } };
  await assert.rejects(
    answerInRoom(roomA.home, hijackSample, given),
    (error: unknown) => error instanceof ActionError && error.code === "kernel.capability_duplicate",
    "foreign plugin capability must not hijack a platform action via fallback matching",
  );

  // 2. When both platform and foreign providers share a capability_id, keying inPlace by provider_id:capability_id ensures the sibling is NOT silently dropped.
  const roomB = isolatedEvalHome();
  t.after(() => roomB.remove());
  const siblingSample: EvaluationSampleView = { ...sample, sample_id: "own-platform-sibling", task: { turns: ["核对要求"], capabilities: [platformAcceptance, foreignAcceptance] } };
  await assert.rejects(
    answerInRoom(roomB.home, siblingSample, given),
    (error: unknown) => error instanceof ActionError && error.code === "kernel.capability_duplicate",
    "sibling provider sharing a platform capability_id must not be silently dropped by inPlace filtering",
  );
});

test("114-3b: a question is lent a copy of the browser the person's Home fetched, and is told nothing of that Home; the computer's own is used where it is", async t => {
  const [home, folder] = ["lender-", "borrower-"].map(prefix => mkdtempSync(join(tmpdir(), prefix))) as [string, string];
  t.after(() => { for (const path of [home, folder]) rmSync(path, { recursive: true, force: true }); });
  const program = join(home, "browser", "programs", "1", "App", "chrome");
  mkdirSync(dirname(program), { recursive: true });
  writeFileSync(program, "a browser", { mode: 0o755 });
  symlinkSync("App/chrome", join(home, "browser", "programs", "1", "current"));
  const lent = (await lendHomeBrowser(home, folder, { path: program, name: "Chrome for Testing" }))!;
  assert.equal(lent.path, join(folder, "browser-programs", "1", "App", "chrome"));
  assert.equal(readFileSync(lent.path, "utf8"), "a browser");
  assert.equal(statSync(lent.path).mode & 0o111, 0o111);
  assert.equal(readlinkSync(join(folder, "browser-programs", "1", "current")), "App/chrome");
  const own = { path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", name: "Google Chrome" };
  assert.deepEqual(await lendHomeBrowser(home, folder, own), own);
  assert.equal(await lendHomeBrowser(home, folder, null), null);
});

test("C-02 C-06 P1-11: evaluation bench child environment omits proxy URLs with embedded credentials while preserving credential-free network settings", () => {
  const env = benchEnvironment("/tmp/eval-own", "/tmp/eval-temp", {
    PATH: "/usr/bin:/bin",
    TMPDIR: "/tmp/person",
    HTTPS_PROXY: "http://alice:hunter2@proxy.corp:8080",
    https_proxy: "http://alice:hunter2@proxy.corp:8080",
    HTTP_PROXY: "http://proxy.corp:8080",
    ALL_PROXY: "http://bob:pw@proxy.corp:1080",
    NO_PROXY: "localhost,internal.corp",
    NODE_EXTRA_CA_CERTS: "/etc/corp-ca.pem",
    OPENAI_API_KEY: "sk-must-not-leak",
  });
  assert.equal(env.HTTPS_PROXY, undefined);
  assert.equal(env.https_proxy, undefined);
  assert.equal(env.ALL_PROXY, undefined);
  assert.equal(env.HTTP_PROXY, "http://proxy.corp:8080");
  assert.equal(env.NO_PROXY, "localhost,internal.corp");
  assert.equal(env.NODE_EXTRA_CA_CERTS, "/etc/corp-ca.pem");
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.HOME, "/tmp/eval-own");
  assert.equal(env.USERPROFILE, "/tmp/eval-own");
  assert.deepEqual([env.TMPDIR, env.TEMP, env.TMP], ["/tmp/eval-temp", "/tmp/eval-temp", "/tmp/eval-temp"]);
});

test("P2-6: evaluation bench child process routes model fetch() through inherited credential-free HTTPS_PROXY", { timeout: 120_000 }, async t => {
  // The SDK pins CONNECT to an address. Use a benchmark address so the loopback proxy needs no DNS.
  const PROXY_HOST = "198.18.0.1";
  const certDir = mkdtempSync(join(tmpdir(), "molis-eval-proxy-ca-"));
  t.after(() => rmSync(certDir, { recursive: true, force: true }));
  const keyPath = join(certDir, "key.pem"), certPath = join(certDir, "cert.pem");
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", keyPath, "-out", certPath, "-days", "1",
    "-subj", `/CN=${PROXY_HOST}`, "-addext", `subjectAltName=IP:${PROXY_HOST}`,
  ], { stdio: "ignore" });

  const { base } = await scriptedModelServer(t, () => "通过代理完成了回答。");
  const seenHosts: string[] = [];
  const tlsSite = https.createServer(
    { key: readFileSync(keyPath), cert: readFileSync(certPath) },
    async (request, response) => {
      seenHosts.push(request.headers.host ?? "");
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const body = Buffer.concat(chunks).toString("utf8");
        const upstreamResponse = await fetch(new URL(request.url ?? "/", base), {
          method: request.method ?? "POST",
          headers: { "content-type": request.headers["content-type"] ?? "application/json" },
          ...(request.method && request.method !== "GET" && request.method !== "HEAD" ? { body } : {}),
        });
        response.writeHead(upstreamResponse.status, { "content-type": upstreamResponse.headers.get("content-type") ?? "text/event-stream" });
        response.end(await upstreamResponse.text());
      } catch (error) {
        if (!response.headersSent) response.writeHead(502);
        response.end(error instanceof Error ? error.message : String(error));
      }
    },
  );
  await listen(tlsSite);
  t.after(async () => {
    tlsSite.closeAllConnections();
    await new Promise<void>(resolve => tlsSite.close(() => resolve()));
  });

  const { through } = await computerProxy(t, { port: (tlsSite.address() as AddressInfo).port });
  const previousExtraCa = process.env.NODE_EXTRA_CA_CERTS;
  process.env.NODE_EXTRA_CA_CERTS = certPath;
  t.after(() => {
    if (previousExtraCa === undefined) delete process.env.NODE_EXTRA_CA_CERTS;
    else process.env.NODE_EXTRA_CA_CERTS = previousExtraCa;
  });

  const now = new Date().toISOString();
  const proxiedModel: RoomModel = {
    api_key: KEY,
    model: { model_id: "fixture", enabled: true },
    provider: {
      provider_id: "setup-fixture",
      display_name: "Fixture",
      base_url: `https://${PROXY_HOST}`,
      api_format: "anthropic-messages",
      credential_ref: "fixture-ref",
      enabled: true,
      prompt_cache: "best-effort",
      thinking: "off",
      models: [{ model_id: "fixture", enabled: true }],
      created_at: now,
      updated_at: now,
    },
  };
  const bench = evaluationBench(async () => proxiedModel);
  const proxiedSample: EvaluationSampleView = {
    ...sample,
    sample_id: "own-proxied-bench",
    task: { turns: ["简单确认一下。"] },
  };
  const done = await bench.do({ sample: proxiedSample });
  assert.equal(done.answer.ended, "finished");
  assert.match(done.answer.reply, /通过代理完成了回答/u);
  assert.ok(through.includes(`${PROXY_HOST}:443`), `expected CONNECT ${PROXY_HOST}:443 through proxy, got: ${JSON.stringify(through)}`);
  assert.ok(seenHosts.some(host => host === PROXY_HOST || host === `${PROXY_HOST}:443`), `expected TLS request for ${PROXY_HOST}, got: ${JSON.stringify(seenHosts)}`);
});

test("122-4 the room waits for the actual placement even when the reply beats the list of items", { timeout: 120_000 }, async t => {
  const name = "办志愿者答谢会", text = "起草答谢会邀请函", given = await model(t);
  const question: EvaluationSampleView = { ...sample, initial_intent: text, task: { turns: [text],
    setup: ["清点器材", name].map(title => ({ provider_id: MAINLINE_PROVIDER_ID, capability_id: mainlineItemActions.create.capability_id, input: { name: title } })) },
    expectations: [{ expectation_id: "placement", stage: "execution", description: "Use the existing item", source: "deterministic", rule: { check: "conversation_in_item", in_item: name } },
      { expectation_id: "ended", stage: "execution", description: "The work is finished", source: "deterministic", rule: { check: "conversation_left_open", left_open: false } }] };
  for (const mode of ["late", "none", "unreadable", "write failed", "read back failed", "empty read back failed"] as const) await t.test(mode, async sub => {
    const room = isolatedEvalHome(), release = Promise.withResolvers<void>();
    sub.after(() => { release.resolve(); room.remove(); });
    const server = createServer(async (request, response) => {
      let raw = "";
      request.setEncoding("utf8");
      for await (const chunk of request) raw += chunk;
      const title = requestAsWorkTitle(raw, mode === "none" || mode === "empty read back failed" ? undefined : name);
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(await cogniaModelResponse(title ? JSON.stringify({ ...JSON.parse(title), goes_on: false }) : "欢迎参加答谢会！").text());
    });
    await listen(server);
    sub.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const invoke = ActionService.prototype.invoke, read = AssistantService.prototype.read;
    let waiting = false, replyFirst = false, placed = false, failedReadBack = false;
    sub.mock.method(ActionService.prototype, "invoke", async function (this: ActionService, ...args: Parameters<typeof invoke>) {
      const [caller, action] = args;
      if (mode === "write failed" && action.capability_id === mainlineItemActions.holdsBind.capability_id) throw new Error("cannot write placement");
      if (action.capability_id === mainlineItemActions.holdsList.capability_id && (mode === "empty read back failed" || mode === "read back failed" && placed)) {
        failedReadBack = true;
        throw new Error("cannot read placement");
      }
      const answer = await invoke.apply(this, args);
      if (action.capability_id === mainlineItemActions.read.capability_id && caller.for_model) {
        if (mode === "unreadable") throw new Error("item list unavailable");
        if (mode === "late") { waiting = true; await release.promise; waiting = false; }
      }
      if (action.capability_id === mainlineItemActions.holdsBind.capability_id) placed = true;
      return answer;
    });
    sub.mock.method(AssistantService.prototype, "read", async function (this: AssistantService, ...args: Parameters<typeof read>) {
      const view = await read.apply(this, args);
      if (waiting && view.work.state === "completed") {
        replyFirst = true;
        setImmediate(release.resolve);
      }
      return view;
    });
    const { answer } = await answerInRoom(room.home, question, { ...given, provider: { ...given.provider, base_url: base } });
    assert.equal(answer.ended, "finished");
    assert.equal(replyFirst, mode === "late");
    assert.deepEqual(answer.in_items, mode === "late" ? [name] : mode === "none" ? [] : undefined);
    assert.equal(failedReadBack, mode === "read back failed" || mode === "empty read back failed");
    const joined = mode === "late" || mode === "read back failed";
    assert.equal(placed, joined);
    // On the line a conversation in an item has no independent status, even if its final links cannot be read.
    assert.equal(answer.left_open, joined ? undefined : false, "only the stand-alone conversation is shown as ended");
  });
});

test("122-4 the naming decision alone cannot establish what the conversation became on the line", () => {
  const source = { provider_id: "system.assistant.rules", capability_id: "assistant.events" };
  const issue = { source, title: "Assistant events", code: "actions.execution_failed" };
  const ended: WorkLineEvent = { id: "event", event_id: "w", subject: { kind: "assistant_work", id: "w" }, source,
    origin: { surface: "assistant", title: "Assistant", icon: "list" }, title: "Booking", summary: "", content: "", facts: [], category: "personal",
    placement: "occurred", occurred_at: "2026-12-24T02:00:00.000Z", needs_attention: false, open: null, wing: "done", rank: 0, waiting: false, tasks: { waiting: 0, running: 0, refs: [] } };
  for (const said of [true, false]) {
    assert.equal(conversationLeftOpen({ events: [], issues: [issue] }, "w", said), undefined);
    assert.equal(conversationLeftOpen({ events: [], issues: [] }, "w", said), undefined);
    assert.equal(conversationLeftOpen({ events: [ended], issues: [] }, "w", said), undefined, "ended but without an independent status");
    for (const state of ["running", "answer", "unavailable"] as const) {
      const active: WorkLineEvent = { ...ended, placement: "active", wing: "now", state };
      assert.equal(conversationLeftOpen({ events: [active], issues: [] }, "w", said), state === "unavailable" ? undefined : said);
    }
    const other = { ...issue, source: { provider_id: "other", capability_id: "other.events" } };
    assert.equal(conversationLeftOpen({ events: [{ ...ended, left_open: !said }], issues: [other] }, "w", said), !said, "the actual line wins despite an unrelated failure");
    assert.equal(conversationLeftOpen({ events: [{ ...ended, left_open: said, subject: { kind: "note", id: "w" } }], issues: [] }, "w", said), undefined);
  }
  assert.equal(conversationLeftOpen({ events: [{ ...ended, left_open: false }], issues: [] }, "w", undefined), undefined, "a default false does not prove a decision");
  assert.equal(conversationLeftOpen({ events: [{ ...ended, left_open: true }], issues: [] }, "w", undefined), true);
});

test("an answer that asks the person something is judged by the whole card: what it opens with, and each question with what it offers, once", () => {
  const choice = (index: number, prompt: string, ...labels: string[]) => ({ index, type: "choice" as const, prompt, required: true, multiple: false, allow_other: true, options: labels.map((label, at) => ({ index: at, label })) });
  assert.equal(cardOf({ prompt: "换工位前先问一件事。", options: [], questions: [choice(0, "换的是位置还是家具？", "位置", "家具")] }), "换工位前先问一件事。\n换的是位置还是家具？\n- 位置\n- 家具");
  assert.equal(cardOf({ prompt: "几号搬？", options: [], questions: [choice(0, "几号搬？", "周五"), choice(1, "搬去哪？", "三楼")] }), "几号搬？\n- 周五\n搬去哪？\n- 三楼");
  assert.equal(cardOf({ prompt: "两件事。", options: [], questions: [choice(0, "换位置？", "要", "不要"), choice(1, "换家具？", "要", "不要")] }), "两件事。\n换位置？\n- 要\n- 不要\n换家具？\n- 要\n- 不要");
  assert.equal(cardOf({ prompt: "要继续吗？", options: [{ value: "y", label: "继续" }] }), "要继续吗？\n- 继续");
});
