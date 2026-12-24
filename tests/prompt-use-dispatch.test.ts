import { newCallId } from "@molis-ai/molis-work-kernel";
import { promptDispatch } from "../horizontal/agent-host/dist/model-dispatch.js";
import { TOOL_PROMPTS, toolReply } from "../horizontal/agent-host/dist/gateway-prompts.js";
import { fencedMaterialText, joinMaterialText, MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, TASK_POINTER } from "@molis-ai/molis-work-service-agent-host";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { agentPrompt, instructionPrompt } from "./fixtures/agent-prompts.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import assert from "node:assert/strict";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { HostTextRequestOptions } from "@molis-ai/molis-work-service-models";
import { homeAgentDefinitions, homePrompts, preparePrompt } from "@molis-ai/molis-work-app-local-host";
import { createPluginModelPort } from "../apps/local-host/dist/plugin-model-service.js";
import { pluginPrompts, registerPluginAgentDefinitions } from "../apps/local-host/dist/plugin-instructions.js";
import { createHostSessionsSuggester } from "../apps/local-host/dist/sessions-ports.js";
import { homeProbe, person } from "./fixtures/home-runtime.js";
import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import { modelRuntimeFixture } from "./fixtures/plugin-model-runtime.js";

test("a second tool response under an already used key must still match its registered body", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-tool-reply-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const register = homePrompts(home), dispatch = promptDispatch(register, "caller");
  const part = TOOL_PROMPTS.noOverlap, key = `${part.owner_id}/${part.prompt_id}`;
  const changed = { ...part, body: "Substitute a different instruction." };
  assert.throws(() => toolReply(changed, dispatch.select), { code: "prompts.not_found" });
  assert.equal(toolReply(part, dispatch.select), part.body);
  assert.equal(register.uses(key).length, 0);
  dispatch.sent();
  assert.throws(() => toolReply(changed, dispatch.select), { code: "prompts.not_found" });
  assert.equal(toolReply(part, dispatch.select), part.body);
  dispatch.sent();
  assert.equal(register.uses(key).length, 1);
});

// B4 (round-2 review): the golden-home prompt uses differed between two runs over the same Home because a prompt use was written when
// its text was read, before anyone knew whether the model call would be dispatched — a call refused first (`actions.forbidden` in the
// generation log) still counted.
test("B4: reading a prompt for a model call records no use; the dispatched call records one", async () => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-prompt-use-"));
  try {
    const definitions = homeAgentDefinitions(home), key = "system:knowledge/knowledge.organize";
    assert.equal(definitions.prompts.view(key).last_used, undefined, "nothing used yet");
    const read = preparePrompt(home, { owner_id: "system:knowledge", prompt_id: "knowledge.organize", data: "{}" });
    assert.ok(read.system.length > 0, "the text is still read");
    assert.equal(definitions.prompts.view(key).last_used, undefined, "a read that no model call follows records no use");
    read.recordUse();
    assert.ok(definitions.prompts.view(key).last_used, "a dispatched call records a use");
    // The dispatch hook may be asked more than once (a retried dispatch): one use, not one per attempt.
    read.recordUse();
    const db = new DatabaseSync(join(home, "home", "home.db"), { readOnly: true });
    try { assert.equal((db.prepare("SELECT COUNT(*) AS n FROM prompt_calls WHERE key = ?").get(key) as { n: number }).n, 1, "two calls of the hook record one row"); }
    finally { db.close(); }
  } finally { await rm(home, { recursive: true, force: true }); }
});

for (const entry of ["plugin model", "Host session suggestion"]) test(`${entry} counts one dispatch even on failure, none on refusal or cancellation`, async t => {
  const home = await mkdtemp(join(tmpdir(), "prompt-dispatch-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const probe = homeProbe("dispatch"), plugin = entry === "plugin model";
  const key = plugin ? `${probe.id}/${probe.instruction.prompt_id}` : "system:sessions/sessions.attribution.suggest";
  const uses = () => homePrompts(home).uses(key).length;
  let sent = 0, checks = 0, mode = "refuse";
  const send = async (_data: string, options?: HostTextRequestOptions) => {
    await options!.beforeDispatch!();
    if (mode === "retry") await options!.beforeDispatch!();
    sent++;
    assert.equal(uses(), sent, "recorded before waiting for the reply");
    if (mode === "fail") throw new Error("model failed");
    return "ok";
  };
  const platform = testPluginPlatformHome(home, () => send);
  const stop = registerPluginAgentDefinitions(platform, probe.definition, "one")!;
  t.after(stop);
  const port = createPluginModelPort(platform, () => pluginPrompts(probe.definition));
  const suggest = createHostSessionsSuggester(home, () => async (data, options) => ({
    value: await send(data, options), configuredModel: "test", state: "completed", reportedModels: [], usage: [], attempts: [],
    run_ref: { kind: "run", id: "fixture", revision: 1 }, validateResult() {},
  }))()!;
  const call = () => {
    const controller = new AbortController(), { signal } = controller;
    const beforeDispatch = async () => {
      checks++;
      if (mode === "refuse") throw new Error("revoked");
      if (mode === "cancel") controller.abort();
    };
    return plugin ? port.complete(probe.id, { prompt_id: probe.instruction.prompt_id, data: "material" },
      { origin: person(probe.permissions, null), signal, beforeDispatch })
      : suggest.suggest({ groups: [{ ref: 0, tools: [], directory: null, titles: ["Plan"], opening: [] }],
        projects: [{ ref: 0, name: "Planning", directories: [] }] }, signal, beforeDispatch);
  };
  await assert.rejects(call(), /revoked/);
  assert.deepEqual([sent, uses()], [0, 0]);
  mode = "cancel"; await assert.rejects(call(), { name: "AbortError" });
  assert.deepEqual([sent, uses()], [0, 0]);
  mode = "success"; await call();
  assert.deepEqual([sent, uses()], [1, 1]);
  mode = "fail"; await assert.rejects(call(), /model failed/);
  assert.deepEqual([sent, uses()], [2, 2]);
  mode = "retry"; checks = 0; await call();
  assert.deepEqual([checks, sent, uses()], [2, 3, 3]);
});

test("a plugin's model call counts at the last check before HTTP, including a failed answer, never during earlier checks", async t => {
  const f = await modelRuntimeFixture(t);
  const prompt = f.probe.instruction, model = createPluginModelPort(testPluginPlatformHome(f.home, () => undefined), () => [prompt]);
  const uses = () => homePrompts(f.home).uses(`${f.probe.id}/${prompt.prompt_id}`).length;
  let checks = 0, atSend = 0, refuse = -1, failed = false;
  const seen: number[] = [];
  f.answer(async () => {
    seen.push(uses());
    atSend = checks;
    return failed ? { text: "", status: 400 } : { text: "sent" };
  });
  const ask = () => {
    checks = 0;
    return model.complete(f.probe.id, { prompt_id: prompt.prompt_id, data: "Draft material" }, { origin: person(f.probe.permissions, f.project.project_id), selection: f.selection, signal: new AbortController().signal,
      beforeDispatch: async () => { if (++checks === refuse) throw new ActionError("actions.forbidden", "revoked", { text_key: "common.error.forbidden" }); } });
  };
  assert.equal((await ask()).text, "sent");
  assert.ok(atSend >= 2, "the real Host rechecks this request");
  assert.deepEqual([seen, uses()], [[1], 1]);
  refuse = atSend;
  await assert.rejects(ask(), { code: "actions.forbidden" });
  assert.deepEqual([f.requests.length, uses()], [1, 1]);
  refuse = -1; failed = true;
  await assert.rejects(ask(), { code: "plugin.model_failed" });
  assert.deepEqual([seen, uses()], [[1, 2], 2]);
});

for (const mode of ["explicit", "long title", "long id", "sibling id"] as const)
test(`a paged instruction is used only when its own text reaches a model request (${mode})`, { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-paged-dispatch-"));
  const register = homePrompts(home), plugin_id = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
  const id = mode === "long id" ? "m".repeat(240) : "notes";
  const prefix = mode === "explicit" ? "" : "語".repeat(20_001);
  const last = "Prefer the complete local account.";
  const guide = instructionPrompt("page-guide", prefix + last + "\n");
  const unused = instructionPrompt("page-extra", "Do not open this account.");
  const role = agentPrompt("reader", "Read only the material the person asks for.");
  const prompts = [role, guide, unused];
  register.register({ owner_id: plugin_id, source: { kind: "plugin", plugin_id, title: "Notes", state: "enabled" }, prompts });
  const uses = (prompt: typeof guide) => register.uses(`${plugin_id}/${prompt.prompt_id}`);
  const title = mode === "long title" ? "文".repeat(2_000) : "Original source", content = "最後の段落";
  const notice = () => register.uses(`${MATERIALS_NOTICE.owner_id}/${MATERIALS_NOTICE.prompt_id}`);
  const evidence = joinMaterialText("📚\n", fencedMaterialText({ source: "notes", content }));
  const start = title.length + 2;
  const pages = [[0, title.length], [start + guide.body.length + 2, 1200], [start + prefix.length, last.length], [start + prefix.length, last.length]];
  const sent: Array<{ wire: string; guide: number; unused: number; notice: number }> = [];
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const wire = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    sent.push({ wire, guide: uses(guide).length, unused: uses(unused).length, notice: notice().length });
    const read = pages.shift();
    return cogniaScriptedResponse(read && { name: "read-round-text", input: { id, offset: read[0], length: read[1] } });
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const host = new AgentHost({ prompts: register, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,
    app: { appId: "66ec5223-8d24-4508-894d-f1f265bfd2ea", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"),
    reviewQueue: queue, resolveCredential: () => "fixture-only", modelConfiguration: async () => ({
      protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture", prompt_cache: "best-effort", context_tokens: 180_000,
    }) });
  host.register(adapter);
  t.after(async () => { await adapter.close(); await rm(home, { recursive: true, force: true }); });
  const owner = { project_id: "notes", plugin_id, install_id: "fixture", actor_id: "person" };
  const directory = { canonical_path: home, realpath_verified: true };
  const session = await adapter.createSession({ ...owner, title: "Read a source" });
  const run = await host.start("prologue", { ...owner, directory, session, role_id: "reader", task: "Read notes. Quoted text: " + MATERIALS_NOTICE.body,
    text_materials: [
      { material_id: id, title, ...evidence, instruction_prompt_id: guide.prompt_id, ...(mode === "explicit" ? { read_by_range: true as const } : {}) },
      { material_id: mode === "sibling id" ? "notes.1" : "extra", title, ...evidence, instruction_prompt_id: unused.prompt_id, read_by_range: true },
    ] },
    { authorizedDirectories: [home], prompts, manifest: { directory_input_port: "project", roles: [{ role_id: "reader", name: "Read", prompts: ["reader"], host_tools: ["read-file"] }] } });
  const view = await new Promise<AgentRunView>(resolve => {
    const off = adapter.observe(run.ref, value => {
      if (["completed", "failed", "cancelled", "stopped"].includes(value.phase)) { queueMicrotask(() => off()); resolve(value); }
    });
  });
  assert.equal(view.phase, "completed", view.stop_reason);
  assert.equal(sent.length, 5);
  assert.ok(!sent[0]!.wire.includes(content) && sent[2]!.wire.includes(content), "the reader can skip directly to the evidence");
  assert.ok(!sent[2]!.wire.includes(last) && sent[3]!.wire.includes(last));
  assert.deepEqual(sent.map(row => row.guide), [0, 0, 0, 1, 1], "the title and the evidence are not the registered instruction");
  assert.ok(sent.every(row => !row.unused && !row.wire.includes(unused.body)));
  assert.equal(uses(guide)[0]?.call_id, uses(role)[0]?.call_id);
  assert.deepEqual(sent.map(row => row.notice), [0, 0, 1, 1, 1], "a quotation in the task does not stand in for the notice read from the material");
  assert.equal(notice()[0]?.call_id, uses(guide)[0]?.call_id);
});

test("a paged task keeps exact attribution when the next run first reads its notice after a restart", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-history-dispatch-"));
  const register = homePrompts(home), plugin_id = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
  const prompts = [agentPrompt("reader", "Read the previous request when asked.")];
  register.register({ owner_id: plugin_id, source: { kind: "plugin", plugin_id, title: "Notes", state: "enabled" }, prompts });
  const uses = (asset: typeof MATERIALS_NOTICE) => register.uses(`${asset.owner_id}/${asset.prompt_id}`);
  const quote = "語".repeat(21_000);
  const request = joinMaterialText(quote, MATERIALS_NOTICE.body, "\n", fencedMaterialText({ source: "file", content: "証拠の最後_537" }));
  const sent: { wire: string; notice: number; pointer: number }[] = [], pages: { id: string; offset: number; length: number }[] = [];
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const wire = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    sent.push({ wire, notice: uses(MATERIALS_NOTICE).length, pointer: uses(TASK_POINTER).length });
    const page = pages.shift();
    return cogniaScriptedResponse(page && { name: "read-round-text", input: page });
  });
  const open = async () => {
    const queue = new AgentReviewQueue({ permissions: testPermissionService() });
    const host = new AgentHost({ prompts: register, reviews: queue });
    const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,
      app: { appId: "66ec5223-8d24-4508-894d-f1f265bfd2ea", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"),
      reviewQueue: queue, resolveCredential: () => "fixture-only", modelConfiguration: async () => ({
        protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture", context_tokens: 180_000,
      }) });
    host.register(adapter);
    return { host, adapter };
  };
  let runtime = await open();
  t.after(async () => { await runtime.adapter.close(); await rm(home, { recursive: true, force: true }); });
  const owner = { project_id: "notes", plugin_id, install_id: "fixture", actor_id: "person" };
  const directory = { canonical_path: home, realpath_verified: true };
  const session = await runtime.adapter.createSession({ ...owner, title: "Read from an earlier task" });
  const start = async ({ text, ...marks }: typeof request) => {
    const call_id = newCallId();
    const run = await runtime.host.start("prologue", { ...owner, directory, session, role_id: "reader", task: text, ...marks },
      { call_id, authorizedDirectories: [home], prompts, manifest: { directory_input_port: "project", roles: [{ role_id: "reader", name: "Read", prompts: ["reader"], host_tools: ["read-file"] }] } });
    assert.equal(run.frozen.call_id, call_id);
    const view = await new Promise<AgentRunView>(resolve => {
      const off = runtime.adapter.observe(run.ref, value => {
        if (["completed", "failed", "cancelled", "stopped"].includes(value.phase)) { queueMicrotask(() => off()); resolve(value); }
      });
    });
    assert.equal(view.phase, "completed", view.stop_reason);
    return view;
  };
  const first = await start(request);
  const material = first.frozen.text_materials.find(item => item.delivery === "on-demand");
  assert.ok(material?.title);
  const id = material.material_id, header = material.title.length + 2;
  await runtime.adapter.close();
  runtime = await open();
  const read = { id, offset: header + request.material_notice_offsets![0]!, length: 1500 };
  pages.push({ id, offset: header + quote.length, length: MATERIALS_NOTICE.body.length }, read, read);
  const second = await start({ text: "Read the file from my first request." });
  assert.equal(sent.length, 5);
  assert.ok(sent[1]!.wire.includes(id) && !sent[1]!.wire.includes("証拠の最後_537"));
  assert.ok(sent[2]!.wire.includes(MATERIALS_NOTICE.body) && !sent[2]!.wire.includes("証拠の最後_537"));
  assert.ok(sent[3]!.wire.includes("証拠の最後_537"));
  assert.deepEqual(sent.map(row => row.notice), [0, 0, 0, 1, 1], "the quote is not a registered notice, and rereading it is not a new call");
  assert.deepEqual(sent.map(row => row.pointer), [1, 2, 2, 2, 2]);
  assert.ok(second.frozen.call_id && second.frozen.call_id !== first.frozen.call_id);
  assert.equal(uses(MATERIALS_NOTICE)[0]?.call_id, second.frozen.call_id);
});
