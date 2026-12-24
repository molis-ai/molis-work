import { declaredPrompts, resolvedPrompt } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

test("a round the runtime refuses while packing its context leaves the session usable, across a restart; the window and context use are recorded", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-start-refusal-"));
  let sent = 0;
  const modelEndpoint = await loopbackModel(t, async () => {
    sent++;
    const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
    emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 1234, output_tokens: 0 } } });
    emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Done." } });
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } });
    emit("message_stop", {});
    return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
  });
  let window: number | undefined = 64;
  const make = () => createPrologueNodeAdapter({ permissions: testPermissionService({ cautious: ["parked", "project", "test"] }), boardPermission: sameProjectBoards, app: { appId: "io.molis.refusal-test", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture", ...(window ? { context_tokens: window } : {}) }),
    resolveCredential: () => "test-only" });
  let adapter = await make();
  const directory = { canonical_path: root, realpath_verified: true };
  const role = { role_id: "reader", execution: "read-only" as const, host_tools: ["read-file"],
    prompts: [resolvedPrompt("base", "Keep this instruction. ".repeat(200), { layer: "base" as const })] };
  const start = () => adapter.start({ plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", session, directory, role_id: "reader", task: "Say done.", role } as never);
  const settle = async (ref: { session_id: string; run_id: string }) => {
    for (const until = Date.now() + 20_000; ; await new Promise(resolve => setTimeout(resolve, 10))) {
      const view = await adapter.read(ref);
      if (["completed", "failed", "stopped", "cancelled"].includes(view.phase)) return view;
      if (Date.now() > until) throw new Error("run did not finish");
    }
  };
  const session = await adapter.createSession({ title: "Refusal", project_id: "test", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "test", actor_id: "test" });
  try {
    // A 64-token window cannot hold even the pointer to the role's instructions beside room for a reply: refused before any run exists.
    await assert.rejects(start(), (error: { code?: string }) => error.code === "CONTEXT_BUDGET_EXCEEDED");
    assert.equal(sent, 0, "a reference without room to read it cannot start a model request");
    assert.equal((await adapter.readSession(session)).recovery, undefined, "a refusal is not an unknown outcome");
    assert.deepEqual((await adapter.recovery!.inspect(session)).blockers, [], "nor does it block closing a later interrupted round");

    window = undefined;
    const first = await settle((await start()).ref);
    assert.equal(first.phase, "completed");
    assert.equal(sent, 1, "the same instructions can still run when there is enough room");
    assert.deepEqual(first.frozen.model_context, { window_tokens: 120_000, window_unknown: true, prompt_includes_cache: false }, "no stated window: the runtime default, marked unknown");
    assert.deepEqual(first.usage.context, { tokens: 1234, coverage: "partial" }, "Anthropic-style cache fields were not reported, so the prompt is at least this");

    window = 64_000;
    const smaller = await settle((await start()).ref);
    assert.equal(smaller.frozen.model_context?.window_tokens, 64_000, "a model's smaller window is the one packed against");

    await adapter.close(); adapter = await make();
    const restored = await adapter.readSession(session);
    assert.equal(restored.recovery, undefined, "after a restart the refused attempt still does not block the session");
    assert.equal(restored.runs.length, 2);
    assert.equal((await settle((await start()).ref)).phase, "completed");
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test("BL-1002: existing history can require paging a second instruction before the SDK accepts a run", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-role-repack-"));
  const bodies: { system: { text: string }[]; messages: unknown[] }[] = [];
  const history = "h".repeat(15_000), request = "u".repeat(15_000);
  const endpoint = await loopbackModel(t, async (input, init) => {
    bodies.push(await new Request(input, init).json());
    if (bodies.length === 1) return cogniaModelResponse(history);
    if (bodies.length < 4) {
      const [prompt, offset] = bodies.length === 2 ? ["writer", 23_980] : ["base", 74_980];
      return cogniaScriptedResponse({ name: "read-role-prompt", input: { prompt, offset, characters: 256 } });
    }
    return cogniaModelResponse("Done.");
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService({ cautious: ["parked", "project", "test"] }), boardPermission: sameProjectBoards,
    app: { appId: "io.molis.role-repack", appVersion: "1.0.0" }, storageRoot: join(root, "sdk"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture", context_tokens: 16_384 }),
    resolveCredential: () => "test-only" });
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const directory = { canonical_path: root, realpath_verified: true };
  const owner = { project_id: "test", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "test", actor_id: "test" };
  const session = await adapter.createSession({ ...owner, title: "Role repack" });
  const run = async (task: string, prompts: ReturnType<typeof resolvedPrompt>[]) => {
    const started = await adapter.start({ ...owner, session, directory, role_id: "reader", task,
      role: { role_id: "reader", execution: "read-only", host_tools: [], prompts } });
    return new Promise<import("@molis-ai/molis-work-contracts/services/agent-host").AgentRunView>(resolve => {
      const off = adapter.observe(started.ref, view => {
        if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) { queueMicrotask(() => off()); resolve(view); }
      });
    });
  };
  assert.equal((await run(request, [])).phase, "completed");
  const prompts = [resolvedPrompt("base", "a".repeat(75_000) + "BASE-END", { layer: "base" }), resolvedPrompt("writer", "b".repeat(24_000) + "WRITER-END", { layer: "role" })];
  const second = await run("Continue.", prompts);
  assert.equal(second.phase, "completed", second.stop_reason);
  assert.equal(bodies.length, 4, "no model dispatch during the packing retry");
  const data = JSON.stringify(bodies[1]!.messages);
  assert.ok(data.includes(history) && data.includes(request), "the original history was preserved");
  assert.ok(!JSON.stringify(bodies[1]).includes("WRITER-END"));
  assert.ok(JSON.stringify(bodies[2]!.messages).includes("WRITER-END"));
  assert.ok(JSON.stringify(bodies[3]!.messages).includes("BASE-END"));
  const pointers = (items: typeof second.frozen.text_materials) => items.filter(item => item.material_id.startsWith("role-prompt:"))
    .map(item => item.material_id).sort();
  assert.deepEqual(pointers(second.frozen.text_materials), ["role-prompt:base", "role-prompt:writer"]);
  assert.equal((await adapter.readSession(session)).runs.length, 2, "only the two accepted runs were recorded");
  // The next round pages it once refused too: what it was not to give at first is given after all, and no name is mounted twice.
  const third = await run("Go on.", prompts);
  assert.equal(third.phase, "completed", third.stop_reason);
  assert.deepEqual(pointers(third.frozen.text_materials), ["role-prompt:base", "role-prompt:writer"]);
  assert.ok(!JSON.stringify(bodies.at(-1)!.messages).includes("Nothing is given under this name now."), "nor is it said to hold no longer");
});

// prologue#40 (BL-156): a normal shutdown parks a round whose only wait is the person's answer instead of cancelling it. It
// comes back with its question open and answerable; a new round before the answer is refused by the Host's own check of the
// restored session, so the runtime's SESSION_RUN_PARKED is not reached. Answered, the round ends with it and the next one
// carries the answer from the session's queue (AC-07).
test("AC-07 AC-11 a round parked on its question at shutdown comes back with that question to answer; answered, the next round carries the answer", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-parked-round-"));
  let requests = 0; const bodies: string[] = [];
  const modelEndpoint = await loopbackModel(t, async (input: string | URL | Request, init?: RequestInit) => (bodies.push(await new Request(input, init).text()), ++requests === 1)
    ? cogniaScriptedResponse({ name: "ask-user", input: { why: "确认安排", questions: [{ id: "when", prompt: "什么时候开会", options: [{ label: "今天" }, { label: "明天" }] }] } })
    : cogniaModelResponse("好的。"));
  const make = () => createPrologueNodeAdapter({ permissions: testPermissionService({ cautious: ["parked", "project", "test"] }), boardPermission: sameProjectBoards, app: { appId: "io.molis.parked-test", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), questionTypes: ["choice"], reviewQueue: new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["parked", "project", "test"] }) }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only" });
  let adapter = await make();
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const owner = { project_id: "parked", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", install_id: "test", actor_id: "person" };
  const session = await adapter.createSession({ ...owner, role_id: "helper", title: "Parked" });
  const role = { role_id: "helper", execution: "operate" as const, prompts: [], host_tools: ["ask-user"] };
  const start = () => adapter.start({ ...owner, session, role_id: "helper", role, task: "安排会议" });
  const until = async <T>(read: () => Promise<T | undefined>, what: string) => {
    for (const deadline = Date.now() + 20_000; ; await new Promise(resolve => setTimeout(resolve, 10))) {
      const found = await read();
      if (found !== undefined) return found;
      assert.ok(Date.now() < deadline, what);
    }
  };
  const asked = await start();
  const question = await until(async () => (await adapter.read(asked.ref)).awaiting_input.find(item => item.answerable && item.kind === "questionnaire"), "the round did not reach its question");

  await adapter.close(); adapter = await make();
  const restored = await adapter.readSession(session);
  assert.equal(restored.recovery?.required, true, "the parked round is not taken for a finished one");
  const view = await adapter.read(asked.ref);
  assert.equal(view.phase, "awaiting-input");
  assert.deepEqual(view.awaiting_input.map(item => item.pending_id), [question.pending_id], "its question is still the one it asked");
  await assert.rejects(start(), (error: { code?: string }) => error.code === "agent.session_busy", "no new round before it is answered or closed: the Host refuses it, the runtime is not asked");

  const report = await adapter.recovery!.inspect(session);
  assert.deepEqual(report.blockers, [], "a refused start and the parked round leave nothing unexplained");
  const parked = report.runs.find(run => run.run_id === asked.ref.run_id);
  assert.equal(parked?.can_answer, true, "parked on an open question, it can be answered");
  assert.equal(parked?.can_close, true, "or closed instead");
  assert.deepEqual(parked?.questions?.map(item => item.pending_id), [question.pending_id]);
  const reread = (await adapter.read(asked.ref)).awaiting_input.find(item => item.pending_id === question.pending_id);
  assert.equal(reread?.parked, true);
  assert.equal(reread?.answerable, true);
  await adapter.control(asked.ref, { kind: "answer", pending_id: question.pending_id, pending_revision: question.pending_revision!, answers: [{ question: 0, indexes: [1] }] });
  assert.equal((await adapter.readSession(session)).recovery, undefined, "answered, the session no longer waits for checking");
  assert.ok((await adapter.readSession(session)).queued_inputs?.some(input => input.key === `answer.${question.pending_id}`), "the answer waits for the next round");
  const heard = bodies.length;
  const next = await start();
  const ended = await until(async () => { const read = await adapter.read(next.ref); return ["completed", "failed", "stopped", "cancelled"].includes(read.phase) ? read : undefined; }, "the next round did not end");
  assert.equal(ended.phase, "completed");
  assert.match(bodies[heard]!, /answered-after-interruption/, "the next round is told the question was answered after the interruption");
  assert.match(bodies[heard]!, /明天/, "and gets the answer");
});

test("RCPT-363, 3e-0: the same session gets file and command tools only in the round given a folder", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-round-tools-"));
  const offered: string[][] = [];
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    offered.push(body.tools.map((tool: { name: string }) => tool.name));
    return cogniaModelResponse("Done.");
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["parked", "project", "test"] }) });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,
    app: { appId: "io.molis.round-tools-test", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only" });
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const host = new AgentHost({ reviews: queue, prompts: declaredPrompts });
  host.register(adapter);
  const owner = { project_id: "project", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", install_id: "test", actor_id: "person" };
  const role = { role_id: "helper", name: "Helper", execution: "operate" as const, prompts: [],
    host_tools: ["ask-user", "read-file", "list", "search", "write", "edit-file", "run-command"] };
  const authority = { manifest: { roles: [role] }, authorizedDirectories: [root] };
  const session = await host.createSession("prologue", { ...owner, role_id: role.role_id, title: "Round tools" }, authority);
  const directory = { canonical_path: root, realpath_verified: true };
  for (const folder of [false, true, false]) {
    const started = await host.start("prologue", { ...owner, session, role_id: role.role_id, task: "Report your tools.", ...(folder ? { directory } : {}) }, authority);
    assert.deepEqual(started.frozen.directory, folder ? directory : undefined);
    await new Promise<void>((resolve, reject) => {
      adapter.observe(started.ref, view => {
        if (view.phase === "completed") resolve();
        if (["failed", "stopped", "cancelled"].includes(view.phase)) reject(new Error(view.stop_reason ?? view.phase));
      });
    });
    const names = offered.at(-1)!;
    assert.ok(names.includes("ask-user"));
    for (const tool of ["read", "list", "search", "write", "edit", "run-command"]) {
      assert.equal(names.includes(tool), folder, `${tool}, folder=${folder}: ${names}`);
    }
  }
  assert.equal(offered.length, 3);
});
