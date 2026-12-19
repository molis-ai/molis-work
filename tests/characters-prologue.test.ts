import { compactionAnswer } from "./fixtures/compaction.js";
import { newCallId } from "@molis-ai/molis-work-kernel";
import { homePrompts } from "@molis-ai/molis-work-app-local-host";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import { declaredPrompts, agentPrompt, guidanceEntry } from "./fixtures/agent-prompts.js";
import { PROJECT_GUIDANCE, projectGuidancePrompt, type ProjectGuidancePromptEntry } from "@molis-ai/molis-work-service-prompts";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import type { AgentFrozenCharacter, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { answeringTitles } from "./fixtures/background-calls.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { reply } from "./fixtures/fixture-replies.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

function completionResponse(text = "Fixture complete."): Response {
  const events: string[] = [];
  const emit = (type: string, data: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  emit("message_start", { message: { id: "msg_character", type: "message", role: "assistant", model: "fixture-model", content: [], stop_reason: null, usage: { input_tokens: 30, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 8 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

test("a long Character delivers its complete frozen instructions, rules, and Skill files through the role reader", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-character-material-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ownInstructions = "Give a verifiable result.\r\n\r\n".repeat(500) + "Final instruction.";
  const savedRule = "Keep the local notes as evidence.\n".repeat(1_000) + "End of rule.";
  const savedSkill = "Report each  finding.\n".repeat(1_000) + "End of Skill, 📚.";
  const skillName = "Review the evidence in detail · ".repeat(10) + "📚";
  const skillDescription = "Keep the original evidence and its  spacing.\n".repeat(220) + "End of description.";
  const register = homePrompts(root), plugin_id = "9f8aac01-d4ee-4b60-b8ed-3b996c1dcb98";
  const requests: string[] = [];
  const profile: AgentFrozenCharacter = { ref: { kind: "personal", character_id: "material-profile" }, character_id: "material-profile",
    title: "Verifier", instructions: ownInstructions, host_tools: null, project_id: null, owner_actor_id: "u", saved_at: "2026-09-22T00:00:00Z",
    import_snapshot: { runtime_id: "codex", config_root: root, captured_at: "2026-09-22T00:00:00Z",
      rules: [{ path: join(root, "AGENTS.md"), scope: "global", content: savedRule }],
      skills: [{ id: "review", name: skillName, description: skillDescription, path: join(root, "review"), compatibility: "portable",
        files: [{ path: "SKILL.md", encoding: "utf8", content: savedSkill }] }] } };
  type Block = { type: string; content?: string };
  let received = "", next: number | null = 0, pages = 0;
  const endpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { system: unknown; tools: Array<{ name: string }>; messages: Array<{ content: string | Block[] }> };
    requests.push(JSON.stringify({ system: body.system, tools: body.tools }));
    const last = body.messages.flatMap(message => typeof message.content === "string" ? [] : message.content).filter(block => block.type === "tool_result").at(-1);
    if (last) {
      const page = JSON.parse(last.content!) as { text: string; next_offset: number | null };
      received += page.text;
      next = page.next_offset;
      pages++;
    } else {
      assert.ok(body.tools.some(tool => tool.name === "read-role-prompt"));
      assert.ok(!JSON.stringify(body.system).includes("End of Skill"));
    }
    return next === null ? reply() : reply({ name: "read-role-prompt", input: { prompt: `Character ${profile.character_id}`, offset: next, characters: 12_000 } });
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    app: { appId: "io.molis.character-material-test", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  try {
    const host = new AgentHost({ prompts: register, permissions: testPermissionService() }); host.register(adapter);
    const owner = { project_id: "p", plugin_id, install_id: "i", actor_id: "u" }, directory = { canonical_path: root, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: "Character materials" });
    const authority: AgentStartAuthority = { call_id: newCallId(), manifest: { roles: [{ role_id: "reader", name: "Reader", prompts: ["base"], host_tools: ["read-file"] }],
      characters: { selection: "optional-role", scope: "owner", role_ids: ["reader"] } },
      prompts: [agentPrompt("base", "Review the evidence.")], authorizedDirectories: [root],
      resolveCharacter: () => profile, readCharacter: () => profile };
    register.register({ owner_id: plugin_id, source: { kind: "plugin", plugin_id, title: "Import", state: "enabled" }, prompts: [...authority.prompts!] });
    const handle = await host.start("prologue", { ...owner, directory, session, role_id: "reader", character: profile.ref, task: "Use the frozen role.", budget: { max_turns: 20 } }, authority);
    const view = await new Promise<AgentRunView>(resolve => {
      const off = adapter.observe(handle.ref, value => {
        if (["completed", "failed", "cancelled"].includes(value.phase)) { queueMicrotask(() => off()); resolve(value); }
      });
    });
    assert.equal(view.phase, "completed", view.stop_reason);
    assert.equal(handle.frozen.call_id, authority.call_id);
    assert.ok(pages > 1 && next === null);
    for (const original of [savedRule, savedSkill, skillName, skillDescription, ownInstructions]) assert.ok(received.includes(original), "every original is readable verbatim");
    assert.ok(view.frozen.text_materials.some(material => material.delivery === "on-demand"));
    for (const id of ["character.import", "name.read-only", "duty.read-only", "tool.read-role"]) {
      const clause = register.inForce("system:agent-host", id);
      assert.ok(requests.every(request => request.split(clause.body).length === 2), id);
      const uses = register.uses(clause.use.key);
      assert.deepEqual(uses.map(item => item.call_id), [handle.frozen.call_id], id);
      assert.ok(!JSON.stringify(uses).includes("End of Skill"));
    }
    assert.ok(received.includes("SKILL.md") && received.includes("AGENTS.md"));
    assert.ok(received.includes('"scope":"global"'));
  } finally { await adapter.close(); }
});

test("packed SDK consumes the Host-frozen Character instructions and narrowed tools, and restores the exact source after restart", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-character-sdk-")), requests: any[] = [];
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => completionResponse(text), async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)));
    return completionResponse();
  }));
  const make = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "c1075047-a79e-4f3f-899c-71ca74f5b58f", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture-model", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  let adapter: Awaited<ReturnType<typeof make>> | undefined;
  try {
    adapter = await make(); const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService(), projectGuidance: async () => [guidanceEntry("PROJECT_MARKER")] }); host.register(adapter);
    const owner = { project_id: "b", plugin_id: "caller", install_id: "i", actor_id: "u" }, directory = { canonical_path: root, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: "Character freeze" });
    const original: AgentFrozenCharacter = { ref: { kind: "personal", character_id: "profile" }, character_id: "profile", title: "Verifier",
      instructions: "CHARACTER_FIXED_V2: cite actual evidence.", host_tools: ["read-file"], project_id: null, owner_actor_id: "u", saved_at: "2026-09-22T00:00:00Z" };
    const expected = structuredClone(original), resolved = Promise.withResolvers<void>();
    const authority: AgentStartAuthority = { manifest: { roles: [{ role_id: "reader", name: "Reader", prompts: ["base", "reader"], host_tools: ["read-file", "search"] }], characters: { selection: "optional-role", scope: "owner", role_ids: ["reader"] } },
      authorizedDirectories: [root], prompts: [agentPrompt("base", "BASE_MARKER", { layer: "base" }), agentPrompt("reader", "ROLE_MARKER", { layer: "role" })],
      resolveCharacter: () => { resolved.resolve(); return original; }, readCharacter: () => structuredClone(expected) };
    const task = "Inspect the repository without changing files.";
    const starting = host.start("prologue", { ...owner, session, directory, task, role_id: "reader", character: { kind: "personal", character_id: "profile" } }, authority);
    await resolved.promise;
    original.instructions = "LATER_UNPUBLISHED_EDIT"; original.host_tools!.push("search");
    const handle = await starting;
    const view = await new Promise<AgentRunView>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("fixture did not finish")), 10_000); let off = () => {};
      off = adapter!.observe(handle.ref, value => { if (["completed", "failed", "cancelled"].includes(value.phase)) { clearTimeout(timer); queueMicrotask(() => off()); resolve(value); } });
    });
    assert.equal(view.phase, "completed", view.stop_reason); assert.equal(requests.length, 1);
    const system = JSON.stringify(requests[0].system);
    const duty = homePrompts(root).inForce("system:agent-host", "duty.read-only").body;
    assert.equal(system.split(duty).length, 2, "a role's responsibility is spoken once");
    assert.ok(!system.includes(`You are ${duty}`) && !system.includes(`You are ${original.title}`));
    assert.ok(!system.includes(homePrompts(root).inForce("system:agent-host", "character.import").body));
    assert.ok(system.includes(expected.instructions), system); assert.ok(!system.includes("LATER_UNPUBLISHED_EDIT"));
    assert.ok(!/\b(list|search)\b/.test(system), "SDK must not prescribe tools outside this frozen read-only scope");
    assert.ok(system.indexOf("BASE_MARKER") < system.indexOf("ROLE_MARKER"));
    assert.ok(system.indexOf("ROLE_MARKER") < system.indexOf(expected.instructions));
    assert.ok(system.indexOf(expected.instructions) < system.indexOf("PROJECT_MARKER"));
    const names = (requests[0].tools ?? []).map((tool: { name: string }) => tool.name);
    assert.ok(names.includes("read"), JSON.stringify(names)); assert.ok(!names.includes("search"), JSON.stringify(names));
    assert.deepEqual(view.frozen.character, expected); assert.deepEqual(view.frozen.host_tools, ["read-file"]); assert.equal(view.turns[0]?.text, task);
    await adapter.close(); adapter = await make();
    assert.deepEqual((await adapter.readSession(session)).latest_run?.frozen.character, expected);
    assert.equal(requests.length, 1, "restoring history never asks the model to regenerate Character context");
  } finally { await adapter?.close(); await rm(root, { recursive: true, force: true }); }
});

// Use the actual product prompts and one persistent SDK session: short marker
// fixtures alone cannot detect truncation or a stale persona on the next run.
test("packed SDK sends full Coding prompts and the current Character on consecutive runs", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-coding-character-wire-"));
  const start = "文".repeat(68_000), last = "项目说明最后一句📚";
  // The project layer is the project's: the Agent Host reads it for each round, and only the long round's project has stated any.
  let guidance: readonly ProjectGuidancePromptEntry[] = [];
  const longLayer = projectGuidancePrompt([guidanceEntry(start + last)]);
  let fetchProject = false;
  const requests: any[] = [];
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => completionResponse(text), async (_url: unknown, init: RequestInit) => {
    const request = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    const snapshot = compactionAnswer(request);
    if (snapshot !== undefined) return completionResponse(snapshot);
    requests.push(request);
    if (fetchProject) {
      fetchProject = false;
      return cogniaScriptedResponse({ name: "read-role-prompt", input: { prompt: `${PROJECT_GUIDANCE.owner_id}/${PROJECT_GUIDANCE.prompt_id}`, offset: longLayer.indexOf(last), characters: 100 } });
    }
    return completionResponse();
  }));
  const host = new AgentHost({ prompts: declaredPrompts, reviews: new AgentReviewQueue({ permissions: testPermissionService() }), projectGuidance: async () => guidance });
  const instructionChars = 58_000;
  const adapter = await createPrologueNodeAdapter({ budgets: { ...DEFAULT_ASSISTANT_BUDGETS, instructionChars }, permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "36150fc9-5642-4e92-aa07-590cd61cd052", appVersion: "1.0.0" },
    storageRoot: join(root, "runtime"), reviewQueue: host.reviews,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture-model", credential_ref: "fixture", prompt_cache: "off" }),
    resolveCredential: () => "fixture-only" });
  try {
    host.register(adapter);
    const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "u" };
    const directory = { canonical_path: root, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: "Coding Character delivery" });
    const instructions = [
      "你的职责是把修改与验证闭环。先用简短清单说明本任务的完成条件，再读取真实代码并做必要的最小修改。修改后运行项目已有的相关测试，以实际命令回执判断结果。最终逐项列出完成条件、对应证据和仍未验证的事项；未实际运行或无法证明的内容标为 UNVERIFIED，不把推断写成通过。遵守原有权限与宿主审查。",
      "你的职责是完成有据可查、少打断用户的代码检查。用户已经给出文件路径时，先用读取文件工具直接读取该文件和约定文档；只有路径未知或读取失败才搜索定位，不要仅为列目录运行命令。读完要求后列出具体完成条件，核对实现和已有相关测试，再运行必要的测试命令取得实际回执；不要把静态阅读当作测试通过。没有发现需要修改的问题就保留文件原样，不额外改文档或扩展范围。最终将每条结论对应到代码、实际测试回执或未验证项；证据不足标为 UNVERIFIED，不把推断写成通过。遵守调用方工具范围和宿主审查，不请求永久放行。",
    ];
    const tail = "长角色末尾：只依据实际回执报告结果。";
    instructions.push("角色说明。".repeat(4_000).slice(0, 20_000 - tail.length) + tail);
    // Each choice resolves at the start of its round.
    const profile = (version: number): AgentFrozenCharacter => ({ ref: { kind: "personal", character_id: `profile-${version}` }, character_id: `profile-${version}`,
      title: "Verifier", instructions: instructions[version - 1]!, host_tools: null, project_id: null, owner_actor_id: "u", saved_at: "2026-09-22T00:00:00Z" });
    const choice = (version: number) => ({ kind: "personal" as const, character_id: `profile-${version}` });
    const numberOf = (id: string) => Number(id.slice("profile-".length));
    const authority: AgentStartAuthority = { manifest: codingAgentManifest, authorizedDirectories: [root], prompts: [...codingPrompts],
      resolveCharacter: selection => profile(numberOf((selection as { character_id: string }).character_id)), readCharacter: ref => { assert.ok(ref.kind === "personal"); return profile(numberOf(ref.character_id)); } };
    const task = "请检查 shipping.mjs 是否符合 README 的要求，完成这次代码检查。";
    for (const version of [null, 1, 2, 3, null]) {
      const before = requests.length;
      const handle = await host.start("prologue", { ...owner, session, directory, task, role_id: "builder",
        ...(version ? { character: choice(version) } : {}) }, authority);
      const view = await new Promise<AgentRunView>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Coding fixture did not finish")), 10_000); let off = () => {};
        off = adapter.observe(handle.ref, value => { if (["completed", "failed", "cancelled"].includes(value.phase)) { clearTimeout(timer); queueMicrotask(() => off()); resolve(value); } });
      });
      assert.equal(view.phase, "completed", view.stop_reason);
      assert.equal(requests.length, before + 1);
      const wireSystem = requests.at(-1).system;
      const system = typeof wireSystem === "string" ? wireSystem : wireSystem.map((block: { text: string }) => block.text).join("\n");
      for (const id of ["coding-base", "coding-builder"]) assert.ok(system.includes(codingPrompts.find(prompt => prompt.prompt_id === id)!.body), `missing full ${id}`);
      for (let i = 0; i < instructions.length; i++) assert.equal(system.includes(instructions[i]!), version === i + 1, `wrong Character body on run ${before + 1}`);
      assert.ok(!system.includes("[truncated:"));
      assert.equal(view.frozen.character?.character_id ?? null, version ? choice(version).character_id : null);
      // A round without a plan keeps its role's board tools; the Host's board hook bounds what they reach.
      assert.deepEqual(view.frozen.host_tools, codingAgentManifest.roles.find(role => role.role_id === "builder")!.host_tools);
      assert.ok(["board-read", "board-report"].every(name => requests.at(-1).tools.some((tool: { name: string }) => tool.name === name)), "ordinary Character runs keep the board tools");
    }
    const beforeLong = requests.length;
    fetchProject = true; guidance = [guidanceEntry(start + last)];
    const paged = await host.start("prologue", { ...owner, session, directory, task, role_id: "builder", character: choice(2) }, authority);
    const finished = await new Promise<AgentRunView>(resolve => {
      const off = adapter.observe(paged.ref, view => {
        if (["completed", "failed", "cancelled"].includes(view.phase)) { queueMicrotask(() => off()); resolve(view); }
      });
    });
    assert.equal(finished.phase, "completed", finished.stop_reason);
    assert.ok(JSON.stringify(requests[beforeLong].system).includes(instructions[1]!));
    assert.ok(!JSON.stringify(requests[beforeLong]).includes(last));
    assert.ok(requests.slice(beforeLong + 1).some(r => JSON.stringify(r.messages).includes(last)), "project guidance is available through its last sentence");
    assert.equal(host.reviews.list("b", "pending").length, 0);
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});
