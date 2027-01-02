// Stage 3a of specs/ai-input-receipts (§3.4, §11): what the runtime's ledger says about each supplement beyond its state —
// the questions asked about it — reaches the run view through the runtime's own projection (`projectInputReceipts`), never a
// second one.
import { queuedAnswerFor } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { applyRunEvent, emptyPrologueStreamState, type PrologueEvent } from "@molis-ai/molis-work-service-agent-host/testing";
import type { AgentRunView, AgentTurnView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

/** The runtime's own projection, resolved the way the Host resolves its SDK. */
interface RuntimeReceipt { steerId: string; state: string; key?: string; questions?: Array<{ pending: string; state: string }> }
const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
const { projectInputReceipts } = await import(requireSdk.resolve("@prologue/sdk")) as { projectInputReceipts: (events: readonly unknown[]) => readonly RuntimeReceipt[] };

const until = async <T>(read: () => T | Promise<T>, what: string): Promise<NonNullable<T>> => {
  for (let i = 0; i < 400; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 25)); }
  throw new Error(`not reached: ${what}`);
};
const steers = (view: { turns: AgentTurnView[] }) => new Map(view.turns.flatMap(turn => turn.steer ? [[turn.text, turn.steer] as const] : []));

function sse(content: { tool?: { name: string; input: unknown }; text?: string }, round: number): Response {
  const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: `m-${round}`, type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: content.tool ? { type: "tool_use", id: `call-${round}`, name: content.tool.name, input: {} } : { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: content.tool ? { type: "input_json_delta", partial_json: JSON.stringify(content.tool.input) } : { type: "text_delta", text: content.text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: content.tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

test("RCPT-302 a real round's questions about its supplements reach the run view, and survive a restart", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-input-claims-")), project = join(root, "project");
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(project); await writeFile(join(project, "a.ts"), "export const api = 1;\n");
  const ids: { keep?: string; logs?: string } = {};
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  let round = 0;
  const modelEndpoint = await loopbackModel(t, async () => {
    round += 1;
    if (round === 1) { await held; return sse({ tool: { name: "read", input: { path: "a.ts" } } }, round); }
    if (round === 2) return sse({ tool: { name: "ask-user", input: { why: "日志要改成中文吗？", about: ids.logs } } }, round);
    return sse({ text: "完成。" }, round);
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const make = () => createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "molis.input-claims.test", appVersion: "1.0.0" }, storageRoot: join(root, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "test" }), resolveCredential: () => "test-only" });
  let adapter = await make();
  const owner = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "installed", actor_id: "user" }, directory = { canonical_path: project, realpath_verified: true };
  const session = await adapter.createSession({ ...owner, title: "input claims" });
  const handle = await adapter.start({ ...owner, directory, session, task: "改 a.ts 的注释", role_id: "reader", role: { role_id: "reader", execution: "text-edit", prompts: [],
    host_tools: ["read-file", "ask-user"] } });
  await until(() => round >= 1, "the first model request");
  ids.keep = (await adapter.inputs!.send(handle.ref, { text: "不要改公开接口" })).input_id;
  ids.logs = (await adapter.inputs!.send(handle.ref, { text: "日志也改成中文" })).input_id;
  release();
  const waiting = await until(async () => { const view = await adapter.read(handle.ref); if (view.phase === "failed") throw new Error(JSON.stringify(view)); return view.awaiting_input[0] && view; }, "the question about an input");
  const asked = waiting.awaiting_input[0]!;
  assert.deepEqual(steers(waiting).get("日志也改成中文")?.questions, [{ pending_id: asked.pending_id, state: "open" }], "RCPT-302 the question points at the input it is about");
  await adapter.control(handle.ref, { kind: "answer", pending_id: asked.pending_id, pending_revision: asked.pending_revision!, text: "要" });
  const done: AgentRunView = await until(async () => { const view = await adapter.read(handle.ref); return view.phase === "completed" ? view : undefined; }, "the round's end");
  assert.equal(steers(done).get("不要改公开接口")?.state, "read");
  assert.equal(steers(done).get("不要改公开接口")?.questions, undefined, "no question is invented for an input nothing was asked about");
  assert.deepEqual(steers(done).get("日志也改成中文")?.questions, [{ pending_id: asked.pending_id, state: "settled" }]);
  // The view is rebuilt from the saved ledger after a restart: the same receipts.
  await adapter.close?.();
  adapter = await make();
  const restored = await adapter.read(handle.ref);
  assert.deepEqual([...steers(restored)], [...steers(done)]);
  await adapter.close?.();
});

// RCPT-304: the run view's receipts are the runtime's projection of the same ledger, input by input, plus the one fact the
// Host adds (a round it closed on a record that stopped short read nothing more).
const prompt = (steerId: string, text: string, extra: object = {}): PrologueEvent => ({ type: "prompt", role: "user", text, steerId, atMs: 1, ...extra });
const LEDGERS: Record<string, PrologueEvent[]> = {
  "read, then withdrawn after another was read": [
    prompt("s-1", "先跑测试", { key: "send.k1" }), prompt("s-2", "别动夹具"), prompt("s-3", "改成 40 分钟"),
    { type: "steer-applied", steerId: "s-1" }, { type: "steer-applied", steerId: "s-2" }, { type: "steer-read", steerIds: ["s-1", "s-2"], callId: "c-1" },
    { type: "steer-withdrawn", steerId: "s-3" },
    { type: "completed" },
  ],
  "questions asked about inputs, one settled and one left open when the round failed": [
    prompt("s-1", "日志改中文"), prompt("s-2", "顺便升级依赖", { carried: { from: "r-0" } }),
    { type: "steer-applied", steerId: "s-1" }, { type: "steer-applied", steerId: "s-2" }, { type: "steer-read", steerIds: ["s-1", "s-2"], callId: "c-1" },
    { type: "awaiting-input", pendingRef: { id: "p-1", revision: 1 }, kind: "text", why: "全部日志吗？", about: { session: "sess", input: "s-1" } },
    { type: "pending-settled", pendingRef: { id: "p-1", revision: 1 } },
    { type: "awaiting-input", pendingRef: { id: "p-2", revision: 1 }, kind: "text", why: "升到哪个版本？", about: { session: "sess", input: "s-2" } },
    { type: "failed", error: { code: "MODEL_UNAVAILABLE", safeMessage: "down" } },
  ],
  "unread at the end, in the context or not": [
    prompt("s-1", "下一步先发布"), prompt("s-2", "不要发布"), { type: "steer-applied", steerId: "s-2" }, { type: "cancelled" },
  ],
};

for (const [name, events] of Object.entries(LEDGERS)) {
  test(`RCPT-304 the run view equals the runtime's projection of the same ledger: ${name}`, () => {
    const state = emptyPrologueStreamState();
    for (const event of events) applyRunEvent(state, event, null);
    const view = new Map(state.turns.flatMap(turn => turn.steer ? [[turn.steer.id, turn.steer] as const] : []));
    const runtime = projectInputReceipts(events);
    assert.equal(view.size, runtime.length);
    for (const receipt of runtime) {
      const steer = view.get(receipt.steerId);
      assert.equal(steer?.state, receipt.state === "accepted" ? "received" : receipt.state, receipt.steerId);
      assert.equal(steer?.key, receipt.key, `${receipt.steerId} key (RC-17: the page that sent it knows it by its key)`);
      assert.deepEqual(steer?.questions, receipt.questions?.map(question => ({ pending_id: question.pending, state: question.state })), `${receipt.steerId} questions`);
    }
  });
}

test("RCPT-304 a round the Host closed on a record that stopped short: what was not read is unread, an open question unresolved", () => {
  const state = emptyPrologueStreamState();
  for (const event of [prompt("s-1", "先跑测试"), prompt("s-2", "别动夹具"), { type: "steer-applied", steerId: "s-2" },
    { type: "awaiting-input", pendingRef: { id: "p-1", revision: 1 }, kind: "text", why: "哪个夹具？", about: { session: "sess", input: "s-2" } }] as PrologueEvent[]) applyRunEvent(state, event, null);
  assert.deepEqual([...state.turns.flatMap(turn => turn.steer ? [[turn.steer.id, turn.steer.state]] : [])], [["s-1", "received"], ["s-2", "applied"]]);
  applyRunEvent(state, { type: "run-recovered", atMs: 2, transcript: "durable-prefix", operations: [] }, null);
  assert.deepEqual(state.turns.flatMap(turn => turn.steer ? [[turn.steer.id, turn.steer.state, turn.steer.questions]] : []),
    [["s-1", "unread", undefined], ["s-2", "unread", [{ pending_id: "p-1", state: "unresolved" }]]]);
});

test("AC-R1 / AC-R2 / AC-R3: receipt state is monotonic, all terminal events mark unapplied supplements unread, speaker & acceptance survive projection, and queuedAnswerFor matches unique pending receipt", () => {
  const steer = (id: string, text: string): PrologueEvent => ({ type: "prompt", role: "user", text, steerId: id });
  const states = (state: ReturnType<typeof emptyPrologueStreamState>) =>
    Object.fromEntries(state.turns.filter(turn => turn.steer).map(turn => [turn.steer!.id, turn.steer!.state]));

  // Monotonic progression: late steer-applied after steer-read is ignored; unknown steerIds are ignored.
  const mono = emptyPrologueStreamState();
  applyRunEvent(mono, { type: "prompt", role: "user", text: "改登录页" }, null);
  applyRunEvent(mono, steer("s-1", "先跑测试"), null);
  assert.equal(mono.turns[0]!.steer, undefined, "the round's own task is not a supplement");
  assert.equal(applyRunEvent(mono, { type: "steer-applied", steerId: "s-1" }, null), true);
  assert.equal(applyRunEvent(mono, { type: "steer-read", steerIds: ["s-1"], callId: "call-1" }, null), true);
  assert.equal(applyRunEvent(mono, { type: "steer-applied", steerId: "s-1" }, null), false, "a late applied after read is no change");
  assert.equal(applyRunEvent(mono, { type: "steer-read", steerIds: ["elsewhere"], callId: "call-1" }, null), false);
  assert.deepEqual(states(mono), { "s-1": "read" });

  // All three terminal events (completed / failed / cancelled) mark unapplied/applied supplements unread while preserving read & withdrawn.
  for (const end of [{ type: "completed" }, { type: "failed", error: { code: "MODEL_UNAVAILABLE", safeMessage: "down" } }, { type: "cancelled" }] as PrologueEvent[]) {
    const state = emptyPrologueStreamState();
    applyRunEvent(state, steer("queued", "下一步先发布"), null);
    applyRunEvent(state, steer("applied", "不要发布"), null);
    applyRunEvent(state, { type: "steer-applied", steerId: "applied" }, null);
    applyRunEvent(state, steer("read", "用中文"), null);
    applyRunEvent(state, { type: "steer-applied", steerId: "read" }, null);
    applyRunEvent(state, { type: "steer-read", steerIds: ["read"], callId: "call-1" }, null);
    applyRunEvent(state, steer("withdrawn", "改成 40 分钟"), null);
    applyRunEvent(state, { type: "steer-withdrawn", steerId: "withdrawn" }, null);
    applyRunEvent(state, end, null);
    assert.deepEqual(states(state), { queued: "unread", applied: "unread", read: "read", withdrawn: "withdrawn" }, end.type);
  }

  // AC-R3: Host relay is a notice, never user/model text, and keeps its receipt; peer source & acceptedAtMs survive projection.
  const carried = emptyPrologueStreamState();
  applyRunEvent(carried, { type: "prompt", role: "user", text: "Original text", steerId: "input-1", source: "peer", acceptedAtMs: 1234 }, null);
  applyRunEvent(carried, { type: "steer-applied", steerId: "input-1" }, null);
  applyRunEvent(carried, { type: "cancelled" }, null);
  assert.deepEqual(carried.turns[0]?.steer, { id: "input-1", state: "unread", source: "peer", accepted_at_ms: 1234 });
  const relay = emptyPrologueStreamState();
  applyRunEvent(relay, { type: "prompt", role: "user", text: "（Molis 转告）用户拒绝了这次修改", steerId: "s-host", source: "app" }, null);
  applyRunEvent(relay, steer("s-person", "那就只改文案"), null);
  assert.deepEqual(relay.turns.map(turn => [turn.kind, turn.text, turn.steer?.id, turn.steer?.source, turn.steer?.accepted_at_ms]),
    [["notice", "", "s-host", "host", undefined], ["user", "那就只改文案", "s-person", "person", undefined]]);

  // queuedAnswerFor contract: rejects mismatched key/run/applied/missing left_by, returns unique match, rejects ambiguous duplicates.
  const answer = { input_id: "saved", source: "person" as const, text: "45", key: "answer.question", left_by: { run_id: "first", applied: false } };
  const wrong = [{ ...answer, key: "answer.other" }, { ...answer, left_by: { run_id: "first", applied: true } },
    { ...answer, left_by: { run_id: "second", applied: false } }, { ...answer, left_by: undefined }];
  assert.equal(queuedAnswerFor(wrong, "first", "question"), undefined);
  assert.equal(queuedAnswerFor([...wrong, answer], "first", "question")?.input_id, "saved");
  assert.equal(queuedAnswerFor([answer, { ...answer, input_id: "conflict" }], "first", "question"), undefined);
});
