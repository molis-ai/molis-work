import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import type { EvaluationSampleView } from "@molis-ai/molis-work-contracts/services/evaluation";
import { answerInRoom, evaluationBench, type RoomModel } from "@molis-ai/molis-work-app-local-host";
import { isolatedEvalHome } from "@molis-ai/molis-work-service-evaluation/harness";
import { scriptedModelServer, type ScriptedCall } from "./fixtures/connector-assistant-model.js";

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
  assert.deepEqual(done.model, { provider_id: "setup-fixture", model_id: "fixture", api_format: "anthropic-messages" });
  assert.ok(done.work.records.every(record => record.work.run_id), "only the Assistant's own rounds are collected");
  for (const file of filesUnder(room.home)) assert.ok(!readFileSync(file).includes(KEY), `${file} holds the model's key`);
});

test("S-evaluation-isolation 8: a question done in a process of its own leaves no Home behind and can be stopped", { timeout: 180_000 }, async t => {
  const ours = (name: string) => name.startsWith("molis-eval-room-") || name.startsWith("molis-eval-user-");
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
  const room = mkdtempSync(join(tmpdir(), "molis-eval-room-")), own = mkdtempSync(join(tmpdir(), "molis-eval-user-"));
  const entry = join(dirname(fileURLToPath(import.meta.resolve("@molis-ai/molis-work-app-local-host"))), "evaluation", "bench-process.js");
  const child = fork(entry, [], { execArgv: [], cwd: own, stdio: ["ignore", "ignore", "ignore", "ipc"], env: { PATH: process.env.PATH ?? "", TMPDIR: tmpdir(), HOME: own, MOLIS_WORK_HOME: room } });
  await new Promise(resolve => child.once("spawn", resolve));
  const gone = new Promise(resolve => child.once("exit", resolve));
  child.disconnect();
  await gone;
  assert.equal(existsSync(room), false);
  assert.equal(existsSync(own), false);
});
