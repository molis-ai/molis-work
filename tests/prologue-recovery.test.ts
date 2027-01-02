import { resolvedPrompt } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import {
  PrologueAgentAdapter,
  runViewVersion,
  waitForRunChange,
  type PrologueControlPort,
  type PrologueRuntimePort,
  type PrologueEvent,
  type PrologueRunTiming,
} from "@molis-ai/molis-work-service-agent-host/testing";
import type { AgentRunRef, AgentSessionRef, AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { startModelStandIn } from "./fixtures/model-stand-in.ts";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const owner = { project_id: "recovery-board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "recovery-install", actor_id: "user" };
const model = { protocol: "anthropic-compatible", endpoint: "https://127.0.0.1:1/v1/messages", model: "offline-fixture", credential_ref: "fixture" };

test("BL-100: packed SDK crash prefix closes the original pending call, not the later tool-call, after cold restart", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-approval-prefix-"));
  await writeFile(join(root, "report.txt"), "ORIGINAL\n");
  let requests = 0;
  const provider = createServer(async (request, response) => {
    for await (const _chunk of request) { /* consume this real protocol request */ }
    const calls = ++requests === 1
      ? [{ id: "read-source", name: "read", input: { path: "report.txt" } }]
      : [{ id: "approval-edit", name: "write", input: { path: "report.txt", text: "CHANGED\n" } },
        { id: "later-read", name: "read", input: { path: "report.txt" } }];
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(`data: ${JSON.stringify({ id: `reply-${requests}`, model: "stand-in", choices: [{ index: 0, delta: { role: "assistant", tool_calls: calls.map((call, index) => ({ index, id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.input) } })) }, finish_reason: null }] })}\n\n`);
    response.end(`data: ${JSON.stringify({ id: `reply-${requests}`, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 3, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
  const address = provider.address(); assert.ok(address && typeof address === "object");
  const endpoint = `http://127.0.0.1:${address.port}/v1/chat/completions`;
  const app = { appId: "3ed1a78e-79f1-4c35-b1ae-43938385ec3a", appVersion: "1.0.0" };
  const child = spawn(process.execPath, ["--input-type=module", "--eval", `
    import { AgentReviewQueue, createPrologueNodeAdapter } from '@molis-ai/molis-work-service-agent-host';
    import { createPermissionService, memoryPermissionDatabase } from '@molis-ai/molis-work-service-permissions';
    const root = ${JSON.stringify(root)};
    const permissions = createPermissionService(memoryPermissionDatabase());
    const adapter = await createPrologueNodeAdapter({ permissions, app: ${JSON.stringify(app)}, storageRoot: root + '/runtime', reviewQueue: new AgentReviewQueue({ permissions }),
      modelConfiguration: async () => ({ protocol: 'openai-compatible', endpoint: ${JSON.stringify(endpoint)}, model: 'stand-in', credential_ref: 'fixture' }), resolveCredential: () => 'stand-in-key' });
    const owner = ${JSON.stringify(owner)}, directory = { canonical_path: root, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: 'Pending prefix' });
    const handle = await adapter.start({ ...owner, session, directory, task: 'Read then change report.txt.', role_id: 'writer',
      role: { role_id: 'writer', execution: 'text-edit', host_tools: ['read-file', 'write'], prompts: [] } });
    await new Promise((resolve, reject) => { adapter.observe(handle.ref, view => {
      if (view.phase === 'awaiting-review' && view.activity.some(item => item.call_id === 'later-read')) resolve();
      else if (['failed', 'completed', 'cancelled'].includes(view.phase)) reject(new Error(JSON.stringify(view)));
    }); });
    // Let the SDK's queued progress commit finish; the cold read below must prove that this prefix actually survived.
    await new Promise(resolve => setTimeout(resolve, 250));
    process.stdout.write(JSON.stringify({ session, ref: handle.ref }) + '\\n');
    process.stdin.resume(); await new Promise(resolve => process.stdin.once('end', resolve));
  `], { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"] });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => child.once("exit", (code, signal) => resolve({ code, signal })));
  let stderr = "", adapter: Awaited<ReturnType<typeof createPrologueNodeAdapter>> | undefined;
  child.stderr.on("data", data => { stderr = (stderr + data).slice(-4000); });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited; await adapter?.close();
    await new Promise<void>(resolve => { provider.closeAllConnections(); provider.close(() => resolve()); });
    await rm(root, { recursive: true, force: true });
  });
  const saved = await new Promise<{ session: AgentSessionRef; ref: AgentRunRef }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`SDK did not reach its approval: ${stderr}`)), 20_000);
    let output = "";
    child.stdout.on("data", data => { output += data; if (output.includes("\n")) { clearTimeout(timer); resolve(JSON.parse(output.slice(0, output.indexOf("\n")))); } });
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("exit", code => { clearTimeout(timer); reject(new Error(`child ended before its durable prefix (${code}): ${stderr}`)); });
  });
  assert.equal(requests, 2);
  child.kill("SIGKILL"); assert.equal((await exited).signal, "SIGKILL");
  // A copied crash prefix still says awaiting-approval, but the original SDK may now say it was answered.
  // Keep all original ids and events; answer the actual pending through the public SDK without dispatching it.
  const answeredRoot = join(root, "answered-runtime");
  await cp(join(root, "runtime"), answeredRoot, { recursive: true });
  const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
  const { createRuntime } = await import(requireSdk.resolve("@prologue/sdk"));
  const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));
  const sdk = await createRuntime({ app, host: createNodeHost({ storageRoot: answeredRoot }), preset: "local-agent" });
  try {
    const pending = (await sdk.effects.pendings.readByOrigin({ session: saved.session.session_id, run: saved.ref.run_id }))
      .find((item: { kind: string; state: string }) => item.kind === "effect-approval" && item.state === "open");
    assert.ok(pending?.effectRef); assert.equal(pending.origin?.toolCall, "approval-edit");
    assert.notEqual(pending.effectRef.id, "approval-edit", "the effect id is not the tool call id");
    await sdk.effects.answer(pending.ref, { kind: "effect-approval", answer: "allow" });
    assert.equal(sdk.effects.get(pending.effectRef)?.state, "authorized");
  } finally { await sdk.shutdown(); }
  adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app, storageRoot: answeredRoot,
    modelConfiguration: async () => { throw new Error("answered history must not request a model"); } });
  const answered = (await adapter.readSession(saved.session)).latest_run!;
  assert.deepEqual(answered.activity.map(item => [item.call_id, item.state]), [["read-source", "completed"], ["approval-edit", "unknown"], ["later-read", "unknown"]]);
  assert.ok(answered.activity.every(item => !item.summary.includes("ended-awaiting-approval")));
  await adapter.close(); adapter = undefined;
  const make = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app, storageRoot: join(root, "runtime"),
    modelConfiguration: async () => { throw new Error("recovery must not request a model"); } });
  for (let read = 0; read < 2; read += 1) {
    adapter = await make();
    assert.equal((await adapter.readSessionStatus(saved.session)).status.latest_phase, "reconcile-required");
    const view = (await adapter.readSession(saved.session)).latest_run!;
    assert.deepEqual(view.ref, saved.ref);
    assert.deepEqual(view.activity.map(item => [item.call_id, item.state]), [["read-source", "completed"], ["approval-edit", "failed"], ["later-read", "unknown"]]);
    assert.equal(view.activity[1]!.ended_by, "round-ended", "the round ended while it waited for approval: it never ran");
    assert.match(view.activity[1]!.summary, / · ended-awaiting-approval$/u);
    assert.doesNotMatch(view.activity[2]!.summary, /ended-awaiting-approval/u);
    assert.equal(await readFile(join(root, "report.txt"), "utf8"), "ORIGINAL\n");
    assert.equal(requests, 2, "cold history is observation; no new model or tool dispatch");
    await adapter.close(); adapter = undefined;
  }
});

for (const result of ["saved", "failed"] as const) {
  test(`steer ${result}: control route waits for the SDK receipt and propagates failure`, async () => {
    const receipt = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const runtime: PrologueRuntimePort = {
      sessions: { create: async () => ({ ref: { id: "steer-session" } }) },
      startAgentRun: async () => ({
        run: { ref: { id: "steer-run" }, subscribe: () => () => {}, cancel: async () => {} },
        control: { state: "running", stop() {}, pause() {}, resume() {}, subscribe: () => () => {},
          steer: async ({ text }) => { assert.equal(text, "不要改测试"); entered.resolve(); await receipt.promise; return { steerId: "steer-1", replayed: false }; } },
      }), shutdown: async () => {},
    };
    const adapter = new PrologueAgentAdapter({ runtime, modelConfiguration: async () => model });
    const directory = { canonical_path: "/tmp/steer", realpath_verified: true };
    const session = await adapter.createSession({ ...owner, actor_id: "user", title: "steer" });
    const handle = await adapter.start({ ...owner, actor_id: "user", session, directory, task: "read", role_id: "reader",
      role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [] } });
    let accepted = false;
    const submission = adapter.inputs.send(handle.ref, { text: "不要改测试" }).then(() => { accepted = true; });
    await entered.promise;
    assert.equal(accepted, false);
    if (result === "saved") { receipt.resolve(); await submission; assert.equal(accepted, true); }
    else { receipt.reject(new Error("receipt failed")); await assert.rejects(submission, /receipt failed/); assert.equal(accepted, false); }
    await adapter.close();
  });
}

test("packed SDK: failed terminal ledger and frozen ownership survive restart without provider calls", { timeout: 30_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "molis-sdk-recovery-"));
  const make = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "35cf2875-ab8b-4cf1-8deb-c8a1bdf10a68", appVersion: "0.1.0" },
    storageRoot: join(root, "runtime"), modelConfiguration: async () => model,
    // Private endpoints are rejected by SDK network policy before dispatch.
    resolveCredential: () => "fixture-not-a-real-provider-key" });
  let adapter = await make();
  try {
    const directory = { canonical_path: root, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, actor_id: "local-user", title: "保留失败与草稿" });
    const request: AgentStartRequest = { ...owner, actor_id: "local-user", session, directory, task: "记住需求，不要把失败当成完成", role_id: "reader",
      role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [resolvedPrompt("base", "Report evidence, never invent success.", { layer: "base" })] } };
    const handle = await adapter.start(request);
    const before = await new Promise<Awaited<ReturnType<typeof adapter.read>>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("SDK failed to settle rejected network request")), 10_000);
      let off = () => {};
      off = adapter.observe(handle.ref, view => {
        if (!["failed", "completed", "cancelled"].includes(view.phase)) return;
        clearTimeout(timer); queueMicrotask(() => off()); resolve(view);
      });
    });
    assert.equal(before.phase, "failed");
    await adapter.close(); adapter = await make();
    const coldStatus = await adapter.readSessionStatus(session);
    assert.deepEqual(coldStatus, { owner: { ...owner, actor_id: "local-user" }, status: {
      session_id: session.session_id, latest_phase: "failed", recovery: false, checkpoint_busy: false,
    } });
    const restored = await adapter.readSession(session);
    assert.deepEqual(await adapter.readSessionStatus(session), coldStatus);
    assert.deepEqual(restored.owner, { ...owner, actor_id: "local-user" });
    assert.equal(restored.recovery, undefined);
    assert.deepEqual(restored.runs, [handle.ref]);
    assert.equal(restored.latest_run?.phase, "failed");
    assert.deepEqual(restored.latest_run?.frozen, handle.frozen);
    assert.deepEqual(restored.latest_run?.turns.map(t => [t.kind, t.text]), before.turns.map(t => [t.kind, t.text]));
    assert.equal(restored.latest_run?.stop_reason, before.stop_reason);
    assert.ok(before.ended_at);
    assert.equal(restored.latest_run?.ended_at, before.ended_at);
    assert.deepEqual(restored.latest_run?.turns, before.turns);
    assert.deepEqual(restored.latest_run?.activity, before.activity);
    await assert.rejects(adapter.control(handle.ref, { kind: "resume" }), { code: "agent.capability_unavailable", text_key: "workbench.prologue.error.history-read-only" });
    const next = await adapter.start({ ...request, task: "这是明确的新一轮" });
    assert.notEqual(next.ref.run_id, handle.ref.run_id);
    assert.equal(next.ref.session_id, session.session_id);
    await adapter.control(next.ref, { kind: "cancel" });
    // A delayed stop aimed at an older run must not overwrite the newer run's
    // persisted start index with the old control closure's captured snapshot.
    // This older handle was restored and correctly refuses control.
    await assert.rejects(adapter.control(handle.ref, { kind: "stop" }), { code: "agent.capability_unavailable", text_key: "workbench.prologue.error.history-read-only" });
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test("RC-08: the recovery report lists the supplements waiting in the session for its next round, from the runtime's own record", { timeout: 30_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "molis-sdk-inputs-"));
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "35cf2875-ab8b-4cf1-8deb-c8a1bdf10a68", appVersion: "0.1.0" },
    storageRoot: join(root, "runtime"), modelConfiguration: async () => model, resolveCredential: () => "fixture-not-a-real-provider-key" });
  try {
    const directory = { canonical_path: root, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, actor_id: "local-user", title: "排着的补充" });
    assert.deepEqual((await adapter.recovery!.inspect(session)).inputs, [], "nothing waits yet: empty is empty");
    const handle = await adapter.start({ ...owner, actor_id: "local-user", session, directory, task: "看看测试", role_id: "reader",
      role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [] } });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("SDK failed to settle rejected network request")), 10_000);
      let off = () => {};
      off = adapter.observe(handle.ref, view => { if (["failed", "completed", "cancelled"].includes(view.phase)) { clearTimeout(timer); queueMicrotask(() => off()); resolve(); } });
    });
    const personBefore = Date.now();
    const person = await adapter.inputs!.send(handle.ref, { text: "下一轮顺便看注册接口", key: "send.r1", mode: "after-run" });
    const personAfter = Date.now(), noteBefore = Date.now();
    const note = await adapter.inputs!.send(handle.ref, { text: "计划已调整", source: "host" });
    const noteAfter = Date.now();
    assert.equal(person.delivered, "queued");
    assert.equal(note.delivered, "queued", "the round had ended, so the Host's note waits too");
    const inputs = (await adapter.recovery!.inspect(session)).inputs;
    assert.ok(inputs, "the queue was read, not unknown");
    const personAt = inputs[0]?.accepted_at_ms, noteAt = inputs[1]?.accepted_at_ms;
    assert.ok(Number.isSafeInteger(personAt) && personAt! >= personBefore && personAt! <= personAfter);
    assert.ok(Number.isSafeInteger(noteAt) && noteAt! >= noteBefore && noteAt! <= noteAfter);
    assert.deepEqual(inputs, [
      { input_id: person.input_id, text: "下一轮顺便看注册接口", source: "person", key: "send.r1", accepted_at_ms: personAt },
      { input_id: note.input_id, text: "", source: "host", accepted_at_ms: noteAt },
    ]);
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test("RC-09: the next round takes what waits in the session, shows it with its receipt, and takes it once", { timeout: 60_000 }, async () => {
  const provider = await startModelStandIn("stand-in-key", "好的");
  const root = await mkdtemp(join(tmpdir(), "molis-sdk-carry-"));
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "35cf2875-ab8b-4cf1-8deb-c8a1bdf10a68", appVersion: "0.1.0" }, storageRoot: join(root, "runtime"),
    modelConfiguration: async () => ({ protocol: "openai-compatible", endpoint: provider.baseUrl + "/chat/completions", model: "stand-in", credential_ref: "fixture" }),
    resolveCredential: () => "stand-in-key" });
  const ended = (ref: Parameters<typeof adapter.observe>[0]) => new Promise<Awaited<ReturnType<typeof adapter.read>>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the round did not end")), 20_000);
    let off = () => {};
    off = adapter.observe(ref, view => { if (["failed", "completed", "cancelled"].includes(view.phase)) { clearTimeout(timer); queueMicrotask(() => off()); resolve(view); } });
  });
  try {
    const directory = { canonical_path: root, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, actor_id: "local-user", title: "带上排着的补充" });
    const round = (task: string) => adapter.start({ ...owner, actor_id: "local-user", session, directory, task, role_id: "reader", queued: "carry",
      role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [] } });
    const first = await round("看看测试");
    assert.equal((await ended(first.ref)).phase, "completed");
    const acceptedBefore = Date.now();
    const kept = await adapter.inputs!.send(first.ref, { text: "下一轮顺便看注册接口", key: "send.c1", mode: "after-run" });
    const acceptedAfter = Date.now();
    assert.equal(kept.delivered, "queued");
    assert.deepEqual((await adapter.readSession(session)).queued_inputs?.map(input => [input.input_id, input.text]), [[kept.input_id, "下一轮顺便看注册接口"]],
      "RC-18: between rounds, the session's read carries what waits for the next one");
    const acceptedAt = (await adapter.readSession(session)).queued_inputs?.[0]?.accepted_at_ms;
    assert.ok(Number.isSafeInteger(acceptedAt) && acceptedAt! >= acceptedBefore && acceptedAt! <= acceptedAfter);

    const second = await round("继续");
    const view = await ended(second.ref);
    assert.equal(view.phase, "completed");
    const readBy = view.turns.find(turn => turn.steer)?.steer?.read_by;
    assert.ok(readBy, "120-3: which reply read it");
    assert.deepEqual(view.turns.filter(turn => turn.steer).map(turn => ({ kind: turn.kind, text: turn.text, steer: turn.steer })),
      [{ kind: "user", text: "下一轮顺便看注册接口", steer: { id: kept.input_id, key: "send.c1", state: "read", read_by: readBy, source: "person", accepted_at_ms: acceptedAt } }], "the round keeps the original input identity and acceptance time when it carries the supplement");
    assert.equal(view.turns.find(turn => turn.steer)!.steer!.key, "send.c1", "RC-17: a carried supplement keeps the key it was sent under, so a lost answer can still be matched to it");
    assert.deepEqual((await adapter.recovery!.inspect(session)).inputs, [], "taken by the round, it no longer waits");
    assert.deepEqual((await adapter.readSession(session)).queued_inputs, [], "RC-18: the round ended, so the queue was read, and nothing waits (3b-2c: read and empty is [], not absent)");

    const third = await round("再继续");
    assert.deepEqual((await ended(third.ref)).turns.filter(turn => turn.steer), [], "a supplement is taken once, not into every round after it");
  } finally { await adapter.close(); await provider.close(); await rm(root, { recursive: true, force: true }); }
});

test("incomplete SDK recovery remains readable but refuses a blind restart or stale control", async () => {
  let starts = 0;
  const ref = { run_id: "interrupted-run", session_id: "interrupted-session" };
  const runtime: PrologueRuntimePort = {
    sessions: { create: async () => { throw new Error("not used"); }, restore: async () => ({ title: "中断", owner,
      recovery: { required: true, reason: "结果未知，需要核对" }, runs: [{ ref, task: "原始要求", started_at: "2026-09-20T00:00:00Z",
        frozen: { role_id: "builder", execution: "operate", model_id: "m", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null,
          directory: { canonical_path: "/tmp/original", realpath_verified: true } } }] }),
      queued: async () => [{ input_id: "input-1", text: "顺便看注册接口", source: "person" }] },
    startAgentRun: async () => { starts++; throw new Error("must not start"); }, shutdown: async () => {},
  };
  const adapter = new PrologueAgentAdapter({ runtime, modelConfiguration: async () => model });
  const session = { session_id: ref.session_id, runtime_id: "prologue" };
  const [first, second] = await Promise.all([adapter.readSession(session), adapter.readSession(session)]);
  assert.deepEqual(first, second);
  assert.equal(first.latest_run?.phase, "reconcile-required");
  assert.deepEqual(first.queued_inputs?.map(input => input.text), ["顺便看注册接口"], "RC-18: a round stopped for checking is not live; what waits shows beside 核对并继续");
  assert.equal(first.latest_run?.ended_at, null);
  assert.equal(first.latest_run?.turns[0]?.text, "原始要求");
  await assert.rejects(adapter.start({ session } as AgentStartRequest), { code: "agent.session_busy", text_key: "workbench.prologue.error.session-recovery" });
  await assert.rejects(adapter.control(ref, { kind: "stop" }), { code: "agent.capability_unavailable", text_key: "workbench.prologue.error.history-read-only" });
  assert.equal(starts, 0);
});

test("durable interrupted prefix retains content, settled tools and one closed question without claiming a live stream", async () => {
  const ref = { run_id: "prefix-run", session_id: "prefix-session" };
  const frozen = { role_id: "builder", execution: "operate" as const, model_id: "m", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null, directory: { canonical_path: "/tmp/original", realpath_verified: true } };
  const prefix: PrologueEvent[] = [
    { type: "prompt", role: "user", text: "原要求" },
    { type: "text-delta", text: "读取文件后再问你。" },
    { type: "tool-call", call: { id: "read-1", name: "read", input: { path: "README.md" } } },
    { type: "tool-result", callId: "read-1", name: "read", text: "真实文件内容", outcome: "returned" },
    { type: "tool-call", call: { id: "ask-1", name: "ask-user", input: { why: "是否执行测试？" } } },
    { type: "awaiting-input", pendingRef: { id: "question", revision: 1 }, kind: "text", why: "是否执行测试？" },
    { type: "text-delta", text: "已显示但尚未收尾的正文。" },
    { type: "prompt", role: "user", text: "不要改动测试", steerId: "steer-1" },
  ];
  for (const closed of [false, true]) {
    const runtime: PrologueRuntimePort = {
      readPendingQuestion: async () => ({ pending_id: "question", pending_revision: 1, kind: "text", prompt: "是否执行测试？", options: [], allows_free_text: true, answerable: false, unavailable_reason: "等待已关闭" }),
      sessions: { create: async () => { throw new Error("unused"); }, restore: async () => ({ title: "原会话", owner,
        ...(closed ? {} : { recovery: { required: true as const, reason: "中断需核对" } }),
        runs: [{ ref, frozen, task: "原要求", started_at: "2026-09-20T00:00:00Z",
          original_questions: [{ pending_id: "question", pending_revision: 1, kind: "text", why: "是否执行测试？" }],
          events: [...prefix, ...(closed ? [
            { type: "run-recovered", atMs: 1789900000000, transcript: "durable-prefix", operations: [], questions: [{ ref: { id: "question", revision: 1 }, kind: "text", prompt: "是否执行测试？" }] },
            { type: "failed", error: { code: "RUN_INTERRUPTED", safeMessage: "Interrupted" } },
          ] as PrologueEvent[] : [])] }] }) },
      startAgentRun: async () => { throw new Error("must not replay"); }, shutdown: async () => {},
    };
    const adapter = new PrologueAgentAdapter({ runtime, modelConfiguration: async () => model });
    try {
      const { latest_run: view } = await adapter.readSession({ session_id: ref.session_id, runtime_id: "prologue" });
      assert.equal(view?.phase, closed ? "failed" : "reconcile-required");
      assert.deepEqual(view?.turns.find(turn => turn.text === "不要改动测试")?.steer, { id: "steer-1", state: "unread", source: "person" }, "an old input without an acceptance timestamp stays unknown");
      assert.deepEqual(view?.turns.filter(turn => turn.kind === "assistant").map(turn => turn.text), ["读取文件后再问你。", "已显示但尚未收尾的正文。"]);
      assert.equal(view?.activity.find(activity => activity.call_id === "read-1")?.state, "completed");
      assert.equal(view?.activity.find(activity => activity.call_id === "ask-1")?.state, "unknown");
      assert.equal(view?.awaiting_input.length, 1);
      assert.equal(view?.awaiting_input[0]?.answerable, false);
      assert.equal(view!.usage.unavailable_reason, "interrupted");
      // The recovered notice is a Host notice the page words from `common.agent.recovered.*` (decision 97): the view keeps its facts, not text.
      if (closed) assert.deepEqual([view!.turns.at(-1)!.notice, view!.turns.at(-1)!.text, view!.turns.at(-1)!.recovered], ["recovered", "", { operations: [] }]);
      await assert.rejects(adapter.control(ref, { kind: "resume" }), { code: "agent.capability_unavailable", text_key: "workbench.prologue.error.history-read-only" });
    } finally { await adapter.close(); }
  }
});


test("replay maps user stop intent only after an actual SDK cancellation, never over completion or unknown work", async () => {
  for (const terminal of ["cancelled", "completed", "failed", "unknown"] as const) {
    const ref = { run_id: "stopped-run", session_id: "stopped-session" };
    const runtime: PrologueRuntimePort = {
      sessions: { create: async () => { throw new Error("unused"); }, restore: async () => ({ title: "停止", owner, runs: [{
        ref, task: "继续保留已发生的工作", started_at: "2026-09-20T00:00:00Z", stop_intent: "stopped",
        frozen: { role_id: "reader", execution: "read-only", model_id: "m", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null, directory: { canonical_path: "/tmp/original", realpath_verified: true } },
        ...(terminal === "unknown" ? {} : { events: [{ type: "text-delta", text: "已读到的正文" }, { type: terminal }] }),
      }] }) },
      startAgentRun: async () => { throw new Error("no replay execution"); }, shutdown: async () => {},
    };
    const adapter = new PrologueAgentAdapter({ runtime, modelConfiguration: async () => model });
    const view = await adapter.readSession({ session_id: ref.session_id, runtime_id: "prologue" });
    assert.equal(view.latest_run?.phase, terminal === "cancelled" ? "stopped" : terminal === "unknown" ? "reconcile-required" : terminal);
    if (terminal === "cancelled") {
      // The person's own stop: the page reads the category, and the developer words only say so.
      assert.equal(view.latest_run?.stop_category, "stopped");
      assert.equal(view.latest_run?.stop_reason, "Stopped");
    }
  }
});


test("packed SDK: a late stop on an ended live handle preserves later attempts across restart", { timeout: 30_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "molis-sdk-late-stop-"));
  const make = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "99bf029c-9a80-4993-a08e-9b1f270a9d01", appVersion: "0.1.0" }, storageRoot: join(root, "runtime"), modelConfiguration: async () => model, resolveCredential: () => "fixture-not-a-real-provider-key" });
  let adapter = await make();
  try {
    const directory = { canonical_path: root, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, actor_id: "user", title: "迟到停止" });
    const request: AgentStartRequest = { ...owner, actor_id: "user", session, directory, task: "保留每次失败", role_id: "reader", role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [] } };
    const settle = (ref: { run_id: string; session_id: string }) => new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("run did not end")), 10_000);
      let off = () => {};
      off = adapter.observe(ref, view => { if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) { clearTimeout(timeout); queueMicrotask(() => off()); resolve(); } });
    });
    const first = await adapter.start(request); await settle(first.ref);
    const second = await adapter.start({ ...request, task: "第二轮不能被旧控制抹掉" }); await settle(second.ref);
    await adapter.control(first.ref, { kind: "stop" });
    await adapter.close(); adapter = await make();
    const restored = await adapter.readSession(session);
    assert.deepEqual(restored.runs, [first.ref, second.ref]);
    assert.equal(restored.recovery, undefined);
    assert.equal(restored.latest_run?.turns[0]?.text, "第二轮不能被旧控制抹掉");
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test("replay keeps original question order and does not invent missing event timestamps", async () => {
  const ref = { run_id: "ordered-run", session_id: "ordered-session" };
  const started = "2026-09-20T00:00:00.000Z";
  const runtime: PrologueRuntimePort = {
    sessions: { create: async () => { throw new Error("unused"); }, restore: async () => ({ title: "过期问题", owner, runs: [{
      ref, task: "请提问", started_at: started,
      frozen: { role_id: "reader", execution: "read-only", model_id: "m", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null, directory: { canonical_path: "/tmp/original", realpath_verified: true } },
      events: [
        { type: "prompt", role: "user", text: "请提问", atMs: Date.parse(started) },
        { type: "tool-call", call: { id: "ask", name: "ask-user" } },
        { type: "awaiting-input", pendingRef: { id: "question", revision: 1 }, kind: "text", why: "名称是什么？" },
        { type: "tool-result", callId: "ask", name: "ask-user", outcome: "failed", text: "expired" },
        { type: "text-delta", text: "未收到答案。" },
        { type: "completed" },
      ],
    }] }) },
    readPendingQuestion: async () => ({ pending_id: "question", pending_revision: 1, kind: "text", prompt: "名称是什么？", options: [], allows_free_text: true, answerable: false, unavailable_reason: "已过期" }),
    startAgentRun: async () => { throw new Error("must not execute history"); }, shutdown: async () => {},
  };
  const adapter = new PrologueAgentAdapter({ runtime, modelConfiguration: async () => model });
  const view = await adapter.read(ref);
  assert.deepEqual(view.turns.map(turn => [turn.sequence, turn.at]), [[0, started], [3, null]]);
  assert.equal(view.activity[0]?.sequence, 1);
  assert.equal(view.activity[0]?.at, null);
  assert.equal(view.awaiting_input[0]?.sequence, 2, "reading the original Pending must preserve its event position");
  assert.equal(view.ended_at, null, "the recovery clock is not the original completion time");
});

for (const persistence of ["delayed", "failed"] as const) {
  test(`QEA-19/20 observation timing ${persistence}: keep SDK outcome while saving display metadata once`, async () => {
    let emit: (event: PrologueEvent) => void = () => {};
    let finish!: () => void;
    let fail!: (error: Error) => void;
    const commit = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
    let attempts = 0;
    let timing: PrologueRunTiming | undefined;
    let savedStart = "";
    const events: PrologueEvent[] = [];
    const ref = { run_id: "timed-run", session_id: "timed-session" };
    let frozenView: Awaited<ReturnType<PrologueAgentAdapter["start"]>>["frozen"];
    const runtime: PrologueRuntimePort = {
      sessions: { create: async () => ({ ref: { id: ref.session_id } }), restore: async () => ({ title: "timing", owner: { ...owner, actor_id: "user" },
        runs: [{ ref, frozen: frozenView, started_at: savedStart, task: "read the actual result", events,
          ...(persistence === "delayed" ? { timing } : {}) }] }) },
      saveRunTiming: async (run, value) => { assert.deepEqual(run, ref); attempts++; timing = structuredClone(value); await commit; },
      startAgentRun: async input => {
        savedStart = input.provenance.started_at;
        return { run: { ref: { id: ref.run_id }, subscribe: listener => { emit = event => { events.push(event); listener(event); }; return () => {}; }, cancel: async () => {} },
          control: { state: "running", stop: () => {}, pause: () => {}, resume: () => {}, steer: async () => { throw new Error("Timing tests do not steer a run"); }, subscribe: () => () => {} } };
      }, shutdown: async () => {},
    };
    let clock = Date.parse("2026-09-20T00:00:00Z");
    const adapter = new PrologueAgentAdapter({ runtime, modelConfiguration: async () => model, now: () => new Date(clock += 1000) });
    const directory = { canonical_path: "/tmp/timing", realpath_verified: true };
    const session = await adapter.createSession({ ...owner, actor_id: "user", title: "timing" });
    const handle = await adapter.start({ ...owner, actor_id: "user", session, directory, task: "read the actual result", role_id: "reader",
      role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [] } });
    frozenView = handle.frozen;
    emit({ type: "text-delta", text: "Reading " });
    emit({ type: "text-delta", text: "now." });
    emit({ type: "tool-call", call: { id: "read-1", name: "read-file", input: { path: "src/cart.ts" } } });
    emit({ type: "tool-result", callId: "read-1", name: "read-file", text: "actual source", outcome: "returned" });
    emit({ type: "text-delta", text: "Here is the result." });
    emit({ type: "completed" });
    const holding = await adapter.read(handle.ref);
    assert.equal(holding.phase, "completed");
    assert.ok(holding.ended_at);
    assert.doesNotMatch(holding.stop_reason ?? "", /正在保存显示时间/);
    assert.equal(holding.activity[0]?.output, "actual source");
    let released = false;
    const saved = new Promise<Awaited<ReturnType<typeof adapter.read>>>(resolve => {
      let off = () => {};
      off = adapter.observe(handle.ref, view => { if (released) { queueMicrotask(() => off()); resolve(view); } });
    });
    released = true;
    if (persistence === "delayed") finish(); else fail(new Error("private storage details must not escape"));
    const final = await saved;
    assert.equal(attempts, 1);
    assert.ok(final.ended_at);
    assert.equal(final.turns[1]?.at, holding.turns[1]?.at);
    assert.deepEqual(timing?.turns, final.turns.map(({ turn_id, at }) => ({ turn_id, at })));
    if (persistence === "failed") {
      assert.match(final.stop_reason!, /Display timing was not saved/);
      assert.doesNotMatch(final.stop_reason!, /private storage/);
    }
    await adapter.close();
    const restoredAdapter = new PrologueAgentAdapter({ runtime, modelConfiguration: async () => model });
    const restored = (await restoredAdapter.readSession(session)).latest_run!;
    assert.equal(restored.phase, "completed");
    assert.deepEqual(restored.turns.map(t => t.text), final.turns.map(t => t.text));
    assert.equal(restored.ended_at, persistence === "delayed" ? final.ended_at : null);
    if (persistence === "delayed") {
      assert.deepEqual(restored.turns, final.turns);
      assert.deepEqual(restored.activity, final.activity);
    }
    assert.equal(attempts, 1, "replay must not save new observation times");
    await restoredAdapter.close();
  });
}

for (const checkpointSource of ["prototype getter", "replaced own property"] as const) {
  const acceptance = checkpointSource === "prototype getter" ? "R38-RECOVERY-LIVE-01" : "R38-RECOVERY-LIVE-02";
  test(`${acceptance}: recovery close reads live checkpoints from the runtime's ${checkpointSource}`, async () => {
    const ref = { run_id: "live-checkpoint-run", session_id: "live-checkpoint-session" };
    const session = { session_id: ref.session_id, runtime_id: "prologue" };
    let closed = false, calls = 0, restores = 0;
    let checkpoints: NonNullable<PrologueRuntimePort["checkpoints"]> = {
      busy: received => { assert.deepEqual(received, session); return false; },
      list: async () => [], prepareRewind: async () => { throw new Error("unused"); },
    };
    const frozen = { role_id: "builder", execution: "operate" as const, model_id: "m", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null, directory: { canonical_path: "/tmp/original", realpath_verified: true } };
    const report = { session_id: ref.session_id, blockers: [], runs: [{ run_id: ref.run_id, version: 1, live: false, waiting: 0, can_close: true, blockers: [], operations: [] }] };
    const runtime: PrologueRuntimePort = {
      recovery: { checkSteps: async () => [], inspect: async () => closed ? { ...report, runs: [] } : report, close: async (received, id, version) => {
        calls++; assert.deepEqual(received, session); assert.equal(id, ref.run_id); assert.equal(version, 1);
        closed = true; return { ...report, runs: [] };
      } },
      sessions: { create: async () => { throw new Error("unused"); }, restore: async () => {
        restores++;
        return { title: "原会话", owner, ...(closed ? {} : { recovery: { required: true as const, reason: "需要核对" } }),
          runs: closed ? [] : [{ ref, frozen, task: "原要求", started_at: "2026-09-20T00:00:00Z" }] };
      } },
      startAgentRun: async () => { throw new Error("must not replay"); }, shutdown: async () => {},
    };
    if (checkpointSource === "prototype getter") Object.setPrototypeOf(runtime, { get checkpoints() { return checkpoints; } });
    else runtime.checkpoints = checkpoints;
    const adapter = new PrologueAgentAdapter({ runtime, modelConfiguration: async () => model });
    try {
      const before = await adapter.readSession(session);
      assert.equal(before.latest_run?.phase, "reconcile-required");
      checkpoints = { ...checkpoints, busy: received => { assert.deepEqual(received, session); return true; } };
      if (checkpointSource === "replaced own property") runtime.checkpoints = checkpoints;
      await assert.rejects(adapter.recovery!.close(session, ref.run_id, 1), { code: "agent.session_busy" });
      assert.equal(calls, 0, "busy rejection must not reach the runtime's recovery writer");
      assert.equal(closed, false, "busy rejection must leave authoritative recovery state unchanged");
      assert.equal(restores, 1, "busy rejection must not evict and reload the held session");
      assert.deepEqual(await adapter.readSession(session), { ...before, checkpoint_busy: true });
      assert.deepEqual(await adapter.recovery!.inspect(session), report);
      // R38-RECOVERY-LIVE-03: the same adapter can close and reload after checkpoints become idle.
      checkpoints = { ...checkpoints, busy: received => { assert.deepEqual(received, session); return false; } };
      if (checkpointSource === "replaced own property") runtime.checkpoints = checkpoints;
      assert.deepEqual(await adapter.recovery!.close(session, ref.run_id, 1), { ...report, runs: [] });
      assert.equal(calls, 1);
      assert.equal(closed, true);
      assert.equal(restores, 2);
      const after = await adapter.readSession(session);
      assert.equal(after.recovery, undefined);
      assert.equal(after.latest_run, null, "successful close must reload current runtime state");
    } finally { await adapter.close(); }
  });
}

test("R38-RECOVERY-LIVE-03: closing an inspected interruption refreshes the same session, excludes concurrent work and preserves failure", async () => {
  const ref = { run_id: "interrupted-close", session_id: "same-session" };
  let closed = false, calls = 0;
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const atClose = new Promise<void>(resolve => { entered = resolve; });
  const frozen = { role_id: "builder", execution: "operate" as const, model_id: "m", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null, directory: { canonical_path: "/tmp/original", realpath_verified: true } };
  const report = { session_id: ref.session_id, blockers: [], runs: [{ run_id: ref.run_id, version: 1, live: false, waiting: 0, can_close: true, blockers: [], operations: [] }] };
  const runtime: PrologueRuntimePort = {
    readPendingQuestion: async () => ({ pending_id: "question", pending_revision: 1, kind: "text", prompt: "是否执行测试？", options: [], allows_free_text: true, answerable: false, unavailable_reason: "原执行者已离线" }),
    recovery: { checkSteps: async () => [], inspect: async () => report, close: async (_session, id, version) => {
      calls++; assert.equal(id, ref.run_id); assert.equal(version, 1); entered(); await held; closed = true;
      return { ...report, runs: [] };
    } },
    sessions: { create: async () => { throw new Error("unused"); }, restore: async () => ({ title: "原会话", owner,
      ...(closed ? {} : { recovery: { required: true as const, reason: "需要核对" } }),
      runs: [{ ref, frozen, original_questions: [{ pending_id: "question", pending_revision: 1, kind: "text", why: "是否执行测试？" }], task: "原要求", started_at: "2026-09-20T00:00:00Z", ...(closed ? { events: [
        { type: "run-recovered", atMs: 1789900000000, transcript: "durable-prefix", operations: [{ summary: "修改 cart.mjs", outcome: "completed" }] },
        { type: "failed", error: { code: "RUN_INTERRUPTED", safeMessage: "Interrupted" } },
      ] as PrologueEvent[] } : {}) }] }) },
    startAgentRun: async () => { throw new Error("must not replay"); }, shutdown: async () => {},
  };
  const adapter = new PrologueAgentAdapter({ runtime, modelConfiguration: async () => model });
  const session = { session_id: ref.session_id, runtime_id: "prologue" };
  try {
    assert.equal((await adapter.readSession(session)).latest_run?.phase, "reconcile-required");
    assert.equal((await adapter.read(ref)).awaiting_input[0]?.answerable, false);
    assert.equal((await adapter.read(ref)).awaiting_input[0]?.prompt, "是否执行测试？");
    await assert.rejects(adapter.recovery!.close(session, "another-run", 1), { code: "agent.run_unknown", text_key: "workbench.agent-host.error.round-wrong-session" });
    const closing = adapter.recovery!.close(session, ref.run_id, 1);
    await atClose;
    await assert.rejects(adapter.recovery!.close(session, ref.run_id, 1), { code: "agent.session_busy", text_key: "workbench.agent-host.error.round-still-busy" });
    await assert.rejects(adapter.start({ session } as AgentStartRequest), { code: "agent.session_busy", text_key: "workbench.prologue.error.session-recovery" });
    release(); await closing;
    const view = await adapter.readSession(session);
    assert.equal(view.recovery, undefined);
    assert.equal(view.latest_run?.phase, "failed");
    assert.equal(view.latest_run?.turns[0]?.text, "原要求");
    // The settled operation stays a fact on the notice, worded by the page (decision 97), not Chinese the Host wrote.
    assert.deepEqual([view.latest_run!.turns[1]!.notice, view.latest_run!.turns[1]!.text, view.latest_run!.turns[1]!.recovered], ["recovered", "", { operations: [{ summary: "修改 cart.mjs", outcome: "completed" }] }]);
    assert.equal(view.latest_run!.turns[1]!.kind, "notice");
    assert.equal(view.latest_run!.usage.unavailable_reason, "interrupted");
    assert.equal(view.latest_run?.ended_at, null, "恢复时刻不能冒充原执行结束时刻");
    assert.equal((await adapter.read(ref)).awaiting_input[0]?.prompt, "是否执行测试？");
    assert.equal(calls, 1);
  } finally { release(); await adapter.close(); }
});

const storeDirectory = { canonical_path: "/tmp/store-session", realpath_verified: true };
function storeStartRequest(session: AgentStartRequest["session"]): AgentStartRequest {
  return { ...owner, actor_id: "user", session, directory: storeDirectory, task: "read", role_id: "reader",
    role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [] } };
}

for (const restorable of [true, false]) {
  test(`R38-STORE-01: start holds only its session and releases failure; restore=${restorable}`, { timeout: 10_000 }, async () => {
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const failure = new Error("start intent saved without a handle");
    const calls = new Map<string, number>(), titles = new Map<string, string>();
    const restored: string[] = [], unsubscribed: string[] = [];
    let created = 0, shutdown = 0;
    const runtime: PrologueRuntimePort = {
      sessions: { create: async input => {
        const id = `session-${++created}`; titles.set(id, input.title); return { ref: { id } };
      }, ...(restorable ? { restore: async (id: string) => { restored.push(id); return { title: titles.get(id)!, owner, runs: [] }; } } : {}) },
      startAgentRun: async input => {
        const id = input.session_id, count = (calls.get(id) ?? 0) + 1; calls.set(id, count);
        if (id === "session-1" && count === 1) {
          entered.resolve(); await release.promise; titles.set(id, "saved start intent"); throw failure;
        }
        return { run: { ref: { id: `${id}-run-${count}` }, subscribe: () => () => { unsubscribed.push(id + ":events"); }, cancel: async () => {} },
          control: { state: "running", stop() {}, pause() {}, resume() {}, steer: async () => ({ steerId: "steer-1", replayed: false }), subscribe: () => () => { unsubscribed.push(id + ":control"); } } };
      }, shutdown: async () => { shutdown++; },
    };
    const adapter = new PrologueAgentAdapter({ runtime, modelConfiguration: async () => model });
    const first = await adapter.createSession({ ...owner, actor_id: "user", title: "first" });
    const second = await adapter.createSession({ ...owner, actor_id: "user", title: "second" });
    const starting = adapter.start(storeStartRequest(first));
    try {
      await entered.promise;
      await assert.rejects(adapter.start(storeStartRequest(first)), { code: "agent.session_busy" });
      const other = await adapter.start(storeStartRequest(second));
      assert.equal(calls.get(second.session_id), 1, "another session starts before the first is released");
      assert.equal(calls.get(first.session_id), 1);
      // R38-STORE-03: registering a run still makes it readable, associated and followed.
      assert.equal((await adapter.read(other.ref)).turns[0]?.text, "read");
      assert.deepEqual((await adapter.readSession(second)).runs, [other.ref]);
      release.resolve();
      await assert.rejects(starting, error => error === failure);
      assert.deepEqual(restored, [], "failed start invalidates only; it must not reload immediately");
      const afterFailure = await adapter.readSession(first);
      assert.equal(afterFailure.title, restorable ? "saved start intent" : "first");
      assert.deepEqual(restored, restorable ? [first.session_id] : []);
      const retry = await adapter.start(storeStartRequest(first));
      assert.equal(calls.get(first.session_id), 2, "the failed operation released its session");
      assert.equal((await adapter.read(retry.ref)).phase, "running");
    } finally { release.resolve(); await starting.catch(() => undefined); await adapter.close(); }
    assert.equal(shutdown, 1);
    assert.deepEqual(unsubscribed.sort(), ["session-1:control", "session-1:events", "session-2:control", "session-2:events"]);
  });
}

for (const operation of ["recovery", "checkpoint"] as const) {
  test(`R38-STORE-02: ${operation} holds through rejection, releases synchronous throws and reloads only success`, { timeout: 10_000 }, async () => {
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const rejected = new Error("operation rejected"), thrown = new Error("operation threw synchronously");
    const calls = new Map<string, number>(), restores = new Map<string, number>(), closed = new Set<string>();
    let created = 0, starts = 0, otherEffects = 0;
    const perform = (id: string): Promise<void> => {
      const count = (calls.get(id) ?? 0) + 1; calls.set(id, count);
      if (id === "session-1" && count === 1) { entered.resolve(); return release.promise.then(() => { throw rejected; }); }
      if (id === "session-1" && count === 2) throw thrown;
      return Promise.resolve();
    };
    const report = (id: string) => ({ session_id: id, blockers: [], runs: closed.has(id) ? [] : [{ run_id: `child-${id}`, version: 1,
      live: false, waiting: 0, can_close: true, blockers: [], operations: [], subagent: { subagent_id: `subtask-${id}` } }] });
    const recovery: NonNullable<PrologueRuntimePort["recovery"]> = {
      checkSteps: async () => [],
      inspect: async session => report(session.session_id),
      close(session, runId, version) {
        assert.equal(this, recovery); assert.equal(runId, `child-${session.session_id}`); assert.equal(version, 1);
        if (operation !== "recovery") { otherEffects++; throw new Error("held checkpoint must exclude recovery"); }
        return perform(session.session_id).then(() => { closed.add(session.session_id); return report(session.session_id); });
      },
    };
    const checkpoints: NonNullable<PrologueRuntimePort["checkpoints"]> = {
      busy: () => false, list: async () => [],
      prepareRewind(session, checkpointId) {
        assert.equal(this, checkpoints); assert.equal(checkpointId, "checkpoint");
        if (operation !== "checkpoint") { otherEffects++; throw new Error("held recovery must exclude rewind"); }
        return perform(session.session_id).then(() => ({ reference: { owner: { kind: "agent-review" as const, project_id: owner.project_id, plugin_id: owner.plugin_id, install_id: "install" }, id: `review-${session.session_id}`, version: "proposal-1" }, review_id: `review-${session.session_id}`, run: null,
          operation: { operation_id: `rewind-${session.session_id}`, session_id: session.session_id, kind: "checkpoint-rewind" as const },
          project_id: owner.project_id, plugin_id: owner.plugin_id, kind: "rewind" as const,
          document: { kind: "rewind" as const, checkpoint_id: checkpointId, files: [] }, requested_at: "2026-10-25T00:00:00Z" }));
      },
    };
    const runtime: PrologueRuntimePort = {
      recovery, checkpoints,
      sessions: { create: async () => ({ ref: { id: `session-${++created}` } }), restore: async id => {
        restores.set(id, (restores.get(id) ?? 0) + 1); return { title: closed.has(id) ? "closed" : id, owner, runs: [] };
      } },
      startAgentRun: async () => { starts++; throw new Error("held operation must exclude start"); }, shutdown: async () => {},
    };
    const adapter = new PrologueAgentAdapter({ runtime, modelConfiguration: async () => model });
    const first = await adapter.createSession({ ...owner, actor_id: "user", title: "session-1" });
    const second = await adapter.createSession({ ...owner, actor_id: "user", title: "session-2" });
    const invoke = (session: AgentStartRequest["session"]) => operation === "recovery"
      ? adapter.recovery!.close(session, `child-${session.session_id}`, 1) : adapter.checkpoints!.prepareRewind(session, "checkpoint");
    const pending = invoke(first);
    try {
      await entered.promise;
      await assert.rejects(adapter.start(storeStartRequest(first)), { code: "agent.session_busy" });
      await assert.rejects(adapter.recovery!.close(first, `child-${first.session_id}`, 1), { code: "agent.session_busy" });
      await assert.rejects(adapter.checkpoints!.prepareRewind(first, "checkpoint"), { code: "agent.session_busy" });
      await assert.rejects(adapter.recovery!.close(first, `child-${second.session_id}`, 1), { code: "agent.run_unknown" });
      await invoke(second);
      assert.equal(calls.get(second.session_id), 1, "a different session can finish while the first is held");
      assert.equal(calls.get(first.session_id), 1);
      release.resolve(); await assert.rejects(pending, error => error === rejected);
      assert.equal(restores.get(first.session_id), undefined, "rejection must not evict/reload the session");
      assert.equal(closed.has(first.session_id), false);
      assert.equal((await adapter.readSession(first)).title, "session-1");
      await assert.rejects(invoke(first), error => error === thrown);
      assert.equal(restores.get(first.session_id), undefined, "synchronous failure also must not reload");
      await invoke(first);
      assert.equal(calls.get(first.session_id), 3);
      assert.equal(restores.get(first.session_id), operation === "recovery" ? 1 : undefined);
      assert.equal((await adapter.readSession(first)).title, operation === "recovery" ? "closed" : "session-1");
      assert.equal(starts, 0); assert.equal(otherEffects, 0);
    } finally { release.resolve(); await pending.catch(() => undefined); await adapter.close(); }
  });
}

test("restoring material reads and a denial uses exact frozen ids, completed calls and the SDK error code", async () => {
  const ref = { run_id: "material-run", session_id: "material-session" };
  const subject = { kind: "page", id: "owner-page" };
  const materialRef = { subject, pin: { mode: "current" as const, read_revision: "r2" } };
  const gateway = { provider_id: "system.materials", capability_id: "materials.read", input: { ref: materialRef, mode: "text" } };
  const read = (id: string, name: string, input: Record<string, unknown>, outcome: "returned" | "failed", text: string) => [
    { type: "tool-call" as const, call: { id, name, input } },
    { type: "tool-result" as const, callId: id, name, outcome, text },
  ];
  const runtime: PrologueRuntimePort = {
    sessions: { create: async () => { throw new Error("unused"); }, restore: async () => ({ title: "Sources", owner, runs: [{
      ref, task: "Read the second document", started_at: "2026-09-20T00:00:00Z",
      frozen: { role_id: "reader", execution: "read-only", model_id: "m", prompts: [], skills: [], mcp_tools: [], host_tools: [],
        text_materials: [{ material_id: "first", title: "同名", material_ref: materialRef, read_revision: "r2" },
          { material_id: "second", title: "同名" }], budget: null,
        directory: { canonical_path: "/tmp/original", realpath_verified: true } },
      events: [
        ...read("old", "read-capability", gateway, "returned", JSON.stringify({ ref: materialRef, read_revision: "r1", state: "ok", text: "old" })),
        ...read("fresh", "read-capability", gateway, "returned", JSON.stringify({ ref: materialRef, read_revision: "r2", state: "ok", text: "current" })),
        ...read("other", "search", { id: "first" }, "returned", JSON.stringify({ text: "同名 first second" })),
        ...read("failed", "read-round-text", { id: "first", offset: 0 }, "failed", "同名"),
        ...read("read", "read-round-text", { id: "second", offset: 0 }, "returned", JSON.stringify({ text: "first", next: null })),
        { type: "failed", error: { code: "EFFECT_NOT_AUTHORIZED", safeMessage: "許可されていません" } },
      ],
    }] }) },
    startAgentRun: async () => { throw new Error("restore must not execute"); }, shutdown: async () => {},
  };
  const adapter = new PrologueAgentAdapter({ runtime, modelConfiguration: async () => model });
  try {
    const { latest_run } = await adapter.readSession({ session_id: ref.session_id, runtime_id: "prologue" });
    assert.deepEqual(latest_run?.activity.map(activity => activity.read_material_id), [undefined, "first", undefined, undefined, "second"]);
    assert.equal(latest_run?.error_code, "EFFECT_NOT_AUTHORIZED");
  } finally { await adapter.close(); }
});

const timingOwner = { project_id: "timing-project", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "timing-install", actor_id: "user" };
const timingScenarios = ["completed", "failed", "cancelled", "stopped", "reconcile-required"] as const;
for (const scenario of timingScenarios) for (const persistence of ["delayed", "failed"] as const) {
  const reconcile = scenario === "reconcile-required", phase = reconcile ? "completed" : scenario;
  test(`QEA-19/20/83 ${scenario}: ${persistence} display timing does not change execution or reconciliation facts`, async t => {
    const commit = Promise.withResolvers<void>(), saving = Promise.withResolvers<void>();
    const writes: Array<{ run_id: string; timing: PrologueRunTiming }> = [];
    const rounds: Array<{ control: PrologueControlPort; emit(event: PrologueEvent): void; changed(): void }> = [];
    const runtime: PrologueRuntimePort = {
      sessions: { create: async () => ({ ref: { id: "timing-session" } }) },
      saveRunTiming: async (run, timing) => {
        writes.push({ run_id: run.run_id, timing: structuredClone(timing) });
        if (run.run_id === "run-1") { saving.resolve(); await commit.promise; }
      },
      startAgentRun: async () => {
        let emit = (_event: PrologueEvent) => {}, changed = () => {};
        const control: PrologueControlPort = { state: "running", stop(reason) { control.state = reason; changed(); }, pause() {}, resume() {}, async steer() { throw new Error("Timing tests do not steer a run"); },
          subscribe(listener) { changed = listener; return () => {}; } };
        rounds.push({ control, emit: event => emit(event), changed: () => changed() });
        return { run: { ref: { id: `run-${rounds.length}` }, subscribe(listener) { emit = listener; return () => {}; }, cancel: async () => {} }, control };
      }, shutdown: async () => {},
    };
    const adapter = new PrologueAgentAdapter({ runtime, modelConfiguration: async () => model });
    t.after(async () => { commit.resolve(); await adapter.close(); });
    const directory = { canonical_path: "/tmp/quality-audit-timing", realpath_verified: true };
    const session = await adapter.createSession({ ...timingOwner, title: "Timing" });
    const request: AgentStartRequest = { ...timingOwner, directory, session, task: "First request", role_id: "reader",
      role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [] } };
    const first = await adapter.start(request), round = rounds[0]!;
    round.emit({ type: "text-delta", text: "First result." });
    round.control.state = scenario === "stopped" && persistence === "delayed" ? "failed" : scenario; round.changed();
    assert.equal((await adapter.read(first.ref)).phase, reconcile ? "reconcile-required" : "running");
    await assert.rejects(adapter.start({ ...request, task: "Too early" }), { code: "agent.session_busy" });
    assert.equal(writes.length, 0);
    const waiting = reconcile ? undefined : waitForRunChange(adapter, first.ref, runViewVersion(await adapter.read(first.ref)), 25_000, AbortSignal.timeout(4_000));
    round.emit(phase !== "stopped" ? { type: phase } : persistence === "delayed"
      ? { type: "tripped", stage: "output", rail: "fixture", why: "保护内容" } : { type: "tripped", stage: "input", rail: "fixture", why: "输入不能处理" });
    await saving.promise;
    const ended = await adapter.read(first.ref);
    assert.equal(ended.phase, scenario, "SDK execution can end while its effect still needs reconciliation");
    if (waiting) assert.equal((await waiting).view.phase, phase, "the in-flight timeline wait wakes on the committed ending");
    assert.ok(ended.ended_at);
    if (phase === "stopped") { assert.equal(ended.stop_reason_code, "host"); assert.match(ended.stop_reason!, persistence === "delayed" ? /保护内容/ : /输入不能处理/); }
    assert.doesNotMatch(ended.stop_reason ?? "", /正在保存显示时间/);
    const second = await adapter.start({ ...request, task: "Second request" });
    rounds[1]!.emit({ type: "text-delta", text: "Second result in progress." });
    assert.equal((await adapter.readSession(session)).latest_run!.ref.run_id, second.ref.run_id);
    const before = (await adapter.readSession(session)).latest_run!;
    assert.equal(before.phase, "running");
    let released = false;
    const published = Promise.withResolvers<void>();
    const off = adapter.observe(first.ref, () => { if (released) published.resolve(); });
    released = true;
    if (persistence === "failed") commit.reject(new Error("private timing storage details")); else commit.resolve();
    await published.promise; off();
    assert.deepEqual((await adapter.readSession(session)).latest_run, before, "the old timing receipt cannot change the new run");
    const final = await adapter.read(first.ref);
    assert.equal(final.phase, scenario); assert.equal(final.ended_at, ended.ended_at);
    assert.deepEqual(final.turns, ended.turns);
    assert.doesNotMatch(final.stop_reason ?? "", /private timing storage details/);
    if (persistence === "failed") assert.match(final.stop_reason ?? "", /Display timing was not saved/);
    await adapter.read(first.ref);
    assert.equal(writes.filter(write => write.run_id === first.ref.run_id).length, 1);
    assert.equal(writes[0]!.timing.ended_at, ended.ended_at);
    rounds[1]?.emit({ type: "completed" });
  });
}

test("PA-22: a write left open by a crashed owner does not lock a session's index after the restart", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-storage-claims-"));
  const modelEndpoint = await loopbackModel(t, async () => {
    const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
    emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 5, output_tokens: 0 } } });
    emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Done." } });
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } });
    emit("message_stop", {});
    return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
  });
  const storageRoot = join(root, "runtime");
  const make = () => createPrologueNodeAdapter({
    permissions: testPermissionService(), boardPermission: sameProjectBoards,
    app: { appId: "io.molis.claims-test", appVersion: "1.0.0" }, storageRoot,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only",
  });
  const directory = { canonical_path: root, realpath_verified: true };
  const role = { role_id: "reader", execution: "read-only" as const, host_tools: [], prompts: [] };
  let adapter = await make();
  try {
    const session = await adapter.createSession({ title: "Claims", project_id: "test", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "test", actor_id: "test" });
    await adapter.close();
    const killed = `const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(process.argv[1]); db.exec("BEGIN IMMEDIATE");
      const { changes } = db.prepare("UPDATE records SET envelope=? WHERE kind LIKE 'molis-agent-index-%' AND id=?").run(Buffer.from("half"), process.argv[2]);
      require("node:fs").writeSync(1, String(changes)); process.kill(process.pid, "SIGKILL");`;
    assert.throws(() => execFileSync(process.execPath, ["-e", killed, join(storageRoot, "records.sqlite"), session.session_id], { stdio: ["ignore", "pipe", "ignore"] }),
      (error: { signal?: string; stdout?: Buffer }) => error.signal === "SIGKILL" && String(error.stdout) === "1", "the writer changed the index row and died inside its transaction");
    adapter = await make();
    const handle = await adapter.start({ plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", project_id: "test", install_id: "test", actor_id: "test",
      session, directory, role_id: "reader", task: "Say done.", role } as never);
    for (const until = Date.now() + 20_000; ; await new Promise(resolve => setTimeout(resolve, 10))) {
      const view = await adapter.read(handle.ref);
      if (view.phase === "completed") break;
      assert.ok(!["failed", "stopped", "cancelled"].includes(view.phase), `round ended as ${view.phase}: ${view.stop_reason}`);
      if (Date.now() > until) throw new Error("run did not finish");
    }
    assert.equal((await adapter.readSession(session)).recovery, undefined);
  } finally {
    await adapter.close();
    await rm(root, { recursive: true, force: true });
  }
});
