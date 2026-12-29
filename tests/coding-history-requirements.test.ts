import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { codingToolResponse } from "./fixtures/coding-sdk-runtime.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { compactionAnswer } from "./fixtures/compaction.js";

// Spec ai-input-receipts §20: what the person added while a round ran, and is still in force, reaches every later round after the
// conversation is compacted — checked on the request the installed SDK actually sends to the provider.
const SUPPLEMENTS = ["登录要兼容旧的 session cookie", "错误提示用中文", "不要改公开接口的名字", "超时改成 30 秒", "日志里不要写令牌", "改完补一条回归测试"];
const FILE_TAIL = "last line of the old endpoint notes";
const CODING = "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const textOf = (request: CodingProviderRequest) => JSON.stringify(request);

async function twoRounds(t: TestContext, summary: "model" | "error" | "empty") {
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  let round = 1;
  const summaries: CodingProviderRequest[] = [];
  const f = await codingProductHost(t, async (request, turn) => {
    if (compactionAnswer(request as never) !== undefined) {
      summaries.push(request);
      if (summary === "error") return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "fixture refuses the summary" } }), { status: 400, headers: { "content-type": "application/json" } });
      // The model's summary keeps only the last supplement: the runtime itself must still carry all six.
      return cogniaModelResponse(summary === "empty" ? "" : `Goal: ${SUPPLEMENTS.at(-1)}`);
    }
    if (round === 1 && turn === 1) { await held; return codingToolResponse("read", { path: "note" }); }
    return cogniaModelResponse(round === 1 ? "已按补充调整。" : "好的，继续。");
  }, { memoryExtractAside: true });
  await writeFile(join(f.directory, "note"), `login uses the old endpoint\n${"more notes about it\n".repeat(400)}${FILE_TAIL}\n`);
  const project = f.project.project_id;
  const session = await f.call<{ session: { session_id: string } }>(project, CODING + "/sessions", {});
  assert.equal(session.status, 200, JSON.stringify(session.body));
  const id = session.body.session.session_id;
  const start = async (task: string) => {
    const started = await f.call<{ run: { ref: AgentRunRef } }>(project, CODING + `/sessions/${id}/runs`, {
      task, intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    return started.body.run.ref;
  };
  const first = await start("把登录改到新接口");
  const deadline = Date.now() + 15_000;
  while (!f.requests.length) { assert.ok(Date.now() < deadline, "the first model request was sent"); await new Promise(resolve => setTimeout(resolve, 20)); }
  const control = async (body: object) => {
    const sent = await f.call(project, CODING + `/sessions/${id}/control`, { run_id: first.run_id, ...body });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    return sent.body as { steer_id?: string; input_id?: string };
  };
  const steer = async (text: string) => {
    const inputId = randomUUID();
    return control({ kind: "steer", text, mode: "next-boundary", key: `send.${inputId}`, original_input: { input_id: inputId, text, use: "supplement" } });
  };
  for (const text of SUPPLEMENTS) await steer(text);
  release();
  const ended: AgentRunView = await f.ended(first);
  assert.equal(ended.phase, "completed", ended.stop_reason ?? "");
  const steers = ended.turns.filter(turn => turn.kind === "user" && turn.steer);
  assert.deepEqual(steers.map(turn => [turn.text, turn.steer!.state]), SUPPLEMENTS.map(text => [text, "read"]), "the round read all six");
  const sent = f.requests.length;
  const compacted = await f.call<{ status?: string; error?: string }>(project, CODING + `/sessions/${id}/compact`, {});
  const read = async () => (await f.call<{ runs: AgentRunView[]; compacted?: true; usage_total: { rounds: number; compactions?: { calls: number } } }>(project, CODING + `/sessions/${id}?window=20`)).body;
  const after = await read();
  assert.equal(f.requests.length - sent, summaries.length, "nothing but the summaries was asked for");
  round = 2;
  const next = await f.ended(await start("接着把超时也改了"));
  assert.equal(next.phase, "completed", next.stop_reason ?? "");
  const opening = f.requests.slice(sent).find(request => !summaries.includes(request))!;
  return { compacted, after, opening: textOf(opening), summaries, later: await read() };
}

/** Each of the person's words, whole and once, in the order they were said. */
function assertCarried(sent: string) {
  let at = -1;
  for (const text of ["把登录改到新接口", ...SUPPLEMENTS, "接着把超时也改了"]) {
    const found = sent.indexOf(text, at + 1);
    assert.ok(found > at, `the next request carries ${text}, in the order it was said`);
    at = found;
  }
}

test("RCPT-101 compacting an idle conversation starts no round; the next actual request has all six supplements, whole and in order", { timeout: 60_000 }, async t => {
  const { compacted, after, opening, summaries, later } = await twoRounds(t, "model");
  assert.deepEqual([compacted.status, compacted.body], [200, { status: "compacted" }], JSON.stringify(compacted.body));
  assert.equal(summaries.length, 2, "one stretch and the page on where things stand");
  assert.deepEqual([after.runs.length, after.compacted], [1, true], "no round was started, and the page can say it is done");
  assert.deepEqual([after.usage_total.rounds, after.usage_total.compactions?.calls], [1, 2], "what it cost is counted, beside the rounds");
  assertCarried(opening);
  assert.ok(opening.includes(`Goal: ${SUPPLEMENTS.at(-1)}`), "the summary stands in for the rest");
  assert.ok(!opening.includes(FILE_TAIL), "what the summary covers is no longer sent");
  assert.equal(later.compacted, undefined, "the next round's own figure says how full it is");
});

for (const summary of ["error", "empty"] as const) {
  test(`RCPT-102 when the summary call ${summary === "error" ? "fails" : "comes back empty"}, the person is told and the next request has everything as before`, { timeout: 60_000 }, async t => {
    const { compacted, after, opening, summaries } = await twoRounds(t, summary);
    assert.notEqual(compacted.status, 200, "a compaction that did not happen is not reported as done");
    assert.ok(compacted.body.error, "with a reason in the person's words");
    assert.ok(summaries.length >= 1);
    assert.equal(after.compacted, undefined);
    if (summary === "empty") assert.ok(after.usage_total.compactions!.calls >= 1, "what the try cost is counted all the same");
    assertCarried(opening);
    assert.ok(opening.includes(FILE_TAIL), "nothing was taken out");
  });
}
