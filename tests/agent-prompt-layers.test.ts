import { codingPrompts } from "./fixtures/shipped-prompts.js";
import { declaredPrompts, agentPrompt, declarationsOf, guidanceEntry } from "./fixtures/agent-prompts.js";
import { pageText, withPageText } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import test from "node:test";
import { readPackagedPrompts } from "@molis-ai/molis-work-plugin-sdk";
import { createRequire } from "node:module";

import {
  AGENT_PROMPT_LAYERS,
  orderPromptsByLayer,
  promptLayerOf } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { ProjectGuidancePromptEntry } from "@molis-ai/molis-work-service-prompts";
import type { AgentFrozenRole, AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentHost, WORK_POLICIES } from "@molis-ai/molis-work-service-agent-host";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host/testing";
import { renderCodingIdentity as drawCodingIdentity } from "../plugins/native/coding/dist/browser/cards.js";
import { codingAgentManifest, projectCodingIdentity } from "@molis-ai/molis-work-plugin-coding";

const renderCodingIdentity: typeof drawCodingIdentity = (...args) => withPageText("zh", ["coding"], () => drawCodingIdentity(...args));

// Coding's renderers word stable keys; the page words them through the shipped table (the default language, Chinese, here).
const zh = pageText("zh", "coding");
import { declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));

/**
 * 一轮执行的指令来自四个不同的主人：产品、角色、项目、用户。
 *
 * 以前四段塞在一个拼接字符串里，顺序是唯一的区分——于是哪一段都换不掉、看不见、测不了。
 * 这里立的是：分层、顺序、谁不能声明成谁，以及用户看得见但改不了。
 */

test("层级顺序是固定的：后面的那层在前面那层搭好的场景里说话", () => {
  assert.deepEqual([...AGENT_PROMPT_LAYERS], ["base", "role", "project", "task"]);
});

test("没写层级就是 role —— 插件自己的 prompt 绝大多数就是这个", () => {
  assert.equal(promptLayerOf({}), "role");
  assert.equal(promptLayerOf({ layer: "base" }), "base");
});

test("排序只决定哪一组在前，不打乱组内顺序", () => {
  const ordered = orderPromptsByLayer([
    { prompt_id: "r1" },
    { prompt_id: "p1", layer: "project" as const },
    { prompt_id: "b1", layer: "base" as const },
    { prompt_id: "r2" },
  ]);
  assert.deepEqual(ordered.map((entry) => entry.prompt_id), ["b1", "r1", "r2", "p1"],
    "角色点名 prompt 的顺序是它有意排的，分层不该洗牌");
});

const withLayer = (layer: string) => manifestProblems(declarationManifest({ agent: { roles: [{ role_id: "r", name: "r", prompts: ["p"] }] },
  prompts: declarationsOf([agentPrompt("p", "", { layer: layer as never })]) }));

test("包里不能声明 task 层的 prompt：任务是用户这一次写的", () => {
  assert.equal(withLayer("project"), "");
  assert.match(withLayer("task"), /layer task cannot be declared/);
});

test("不认识的层级被拒，而不是当成默认值收下", () => {
  assert.match(withLayer("system"), /layer system cannot be declared/);
});

test("Coding 自己的声明是合法的，且 base 那一段独立成层", () => {
  // Coding's roles carry catalog Skills, so its Manifest declares `skills:read` (127-3).
  assert.equal(manifestProblems(declarationManifest({ agent: codingAgentManifest, prompts: declarationsOf(codingPrompts),
    permissions: [{ permission: "skills:read", reason: "Read the Skills its roles carry" }] })), "");
  const base = codingPrompts.find((prompt) => prompt.prompt_id === "coding-base");
  assert.equal(base?.layer, "base", "产品约束不能被角色的措辞悄悄顶替");
  const roleOnly = codingPrompts.filter((prompt) => prompt.prompt_id !== "coding-base");
  assert.equal(roleOnly.every((prompt) => promptLayerOf(prompt) === "role"), true);
  // Every role receives the product limits exactly once. A command must never be the only route for file access.
  // The SDK test in prologue-writer-authority exercises the read-only parent's separate execution boundary.
  for (const role of codingAgentManifest.roles) {
    assert.deepEqual(role.prompts, ["coding-base", `coding-${role.role_id}`], role.role_id);
    const tools = new Set(role.host_tools);
    for (const tool of ["read-file", "list", "search"]) assert.ok(tools.has(tool), `${role.role_id} needs ${tool}`);
    if (tools.has("run-command") || role.execution === "text-edit") {
      assert.ok(tools.has("edit-file") && tools.has("write"), `${role.role_id} needs reviewable writes`);
    }
    if (role.execution === "read-only" && !role.subagent_workspaces) {
      for (const tool of ["edit-file", "write", "run-command"]) assert.ok(!tools.has(tool), `${role.role_id} cannot use ${tool}`);
    }
  }
  assert.doesNotMatch(base!.body, /search 只在文件内容里找文字|offset、limit/);
});

// BL-304：从 Coding 提示词里删掉的三句约束由工具自己的说明承担（Prologue #42、#43，C4）。
test("SDK 的工具说明里有 Coding 提示词不再重复的三句", async t => {
  const { createRuntime } = await import(requireSdk.resolve("@prologue/sdk"));
  const { createMemoryHost } = await import(requireSdk.resolve("@prologue/sdk/testing"));
  const runtime = await createRuntime({ app: { appId: "molis.coding-prompts", appVersion: "1.0.0" }, host: createMemoryHost(), preset: "local-agent" });
  t.after(() => runtime.shutdown());
  const tools = runtime.systemTools;
  const tool = (name: string) => tools.find((entry: { name: string }) => entry.name === name).registration;
  const search = tool("search").description;
  assert.ok(search.includes("file contents") && search.includes("not match file names") && search.includes("list"));
  const read = tool("read");
  assert.ok(read.description.includes("truncated"));
  for (const key of ["offset", "limit"]) {
    assert.ok(read.description.includes(key));
    assert.equal(read.parameters.properties[key].minimum, 1);
  }
  const children = tool("dispatch-subagent");
  const allowance = children.parameters.properties.tools.description;
  assert.ok(allowance.includes("[]") && allowance.includes("none"));
  assert.ok(children.description.includes("never wider") && allowance.includes("never gets"));
});

function hostFor(guidance: readonly ProjectGuidancePromptEntry[]) {
  const read: string[] = [];
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService(),
    projectGuidance: async projectId => { read.push(projectId); return guidance; } });
  const authority = {
    manifest: codingAgentManifest,
    authorizedDirectories: ["/tmp/ws"],
    prompts: codingPrompts,
  };
  return { host, authority, read };
}

test("项目那一层由 Agent Host 按这一轮的项目自己读，排在包的层之后，标成 project", async () => {
  const { host, authority, read } = hostFor([guidanceEntry("这个仓库先跑 typecheck")]);
  const captured: Array<{ prompt_id: string; layer?: string }> = [];
  const capabilities = Object.fromEntries(
    ["session.create", "session.read", "run.start", "run.observe", "run.control"]
      .map((key) => [key, "supported"]),
  );
  host.register({
    descriptor: {
      runtime_id: "probe",
      display_name: "probe",
      provider_version: "1.0.0",
      capabilities: { ...emptyCapabilityMatrix(), ...capabilities },
    },
    async health() {
      return { ok: true, status: "ready", message: "就绪" };
    },
    async createSession() {
      return { session_id: "session-1", runtime_id: "probe" };
    },
    async readSession(session: unknown) {
      return { session, owner: { project_id: "board-1", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install-1", actor_id: "tester" },
        title: "probe", runs: [], latest_run: null };
    },
    async start(request: AgentStartRequest & { role: AgentFrozenRole }) {
      for (const prompt of request.role.prompts) {
        captured.push({ prompt_id: prompt.prompt_id, layer: prompt.layer });
      }
      return {
        ref: { runtime_id: "probe", session_id: "session-1", run_id: "run-1" },
        frozen: {
          role_id: request.role.role_id,

          execution: request.role.execution,
          model_id: "m",
          prompts: request.role.prompts.map((prompt) => ({
            prompt_id: prompt.prompt_id, hash: prompt.hash, layer: promptLayerOf(prompt),
          })),
          skills: [], mcp_tools: [], host_tools: [...request.role.host_tools],
          text_materials: [], budget: null,
          directory: { canonical_path: "/tmp/ws", realpath_verified: true },
        },
      };
    },
  } as never);

  await host.start("probe", {
    session: { session_id: "session-1", runtime_id: "probe" },
    project_id: "board-1",
    plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8",
    install_id: "install-1",
    actor_id: "tester",
    task: "看看这个仓库",
    role_id: "reader",
    directory: { canonical_path: "/tmp/ws", realpath_verified: true },
  } as never, authority as never);

  assert.deepEqual(captured.map((entry) => entry.prompt_id),
    ["coding-base", ...WORK_POLICIES.map(policy => policy.prompt_id), "coding-reader", "project-guidance"],
    "顺序应当是 base → role → project");
  assert.equal(captured.at(-1)?.layer, "project");
  assert.deepEqual(read, ["board-1"], "读的是这一轮自己的项目，调用方不用带");
});

test("项目没确认过指引时，这一层是空的而不是塞一句「没有指引」", async () => {
  // 组合的结果只有包自己那两段——空的项目层不会变成一条指令。
  const layers = projectCodingIdentity({
    frozen: {
      role_id: "reader", execution: "read-only", model_id: "m",
      prompts: [
        { prompt_id: "coding-base", hash: "h", layer: "base" },
        { prompt_id: "coding-reader", hash: "h", layer: "role" },
      ],
      skills: [], mcp_tools: [], host_tools: ["read-file"], text_materials: [], budget: null,
      directory: { canonical_path: "/tmp/ws", realpath_verified: true },
    },
    role_name: "阅读者",
    task: "看看这个仓库",
  }).layers;
  const project = layers.find((layer) => layer.layer === "project");
  assert.deepEqual(project?.entries, []);
  assert.match(project?.absent_reason ?? "", /还没有确认过项目指引/,
    "空着要说清为什么空，不然读起来像「这里没东西可看」");
});

test("四层都出现，任务排在最后，而且任务不是包里带的", () => {
  const view = projectCodingIdentity({
    frozen: {
      role_id: "reader", execution: "read-only", model_id: "m",
      prompts: [{ prompt_id: "coding-base", hash: "h", layer: "base" }],
      skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null,
      directory: { canonical_path: "/tmp/ws", realpath_verified: true },
    },
    role_name: "阅读者",
    task: "  看看这个仓库  ",
  });
  assert.deepEqual(view.layers.map((layer) => layer.layer), ["base", "role", "project", "task"]);
  assert.equal(view.layers[3]?.entries[0]?.body, "看看这个仓库");
  assert.equal(view.layers[3]?.owner, "你");
});

test("无内置工具时，明确说明范围并保留任务空状态", () => {
  const view = projectCodingIdentity({
    frozen: {
      role_id: "reader", execution: "read-only", model_id: "m",
      prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null,
      directory: { canonical_path: "/tmp/ws", realpath_verified: true },
    },
    role_name: "阅读者",
    task: "",
  });
  const html = renderCodingIdentity({
    identity: view,
    primitives: {
      escape: (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;"),
      icon: (name) => `<i data-icon="${name}"></i>`,
      text: zh,
      formatDate: (value) => value,
    },
  });
  assert.match(html, /data-empty="true">本轮无可用的内置工具</);
  assert.match(html, /这一轮没有带任务文本/);
});

test("身份面是只读的：渲染出来不含任何控件", () => {
  const view = projectCodingIdentity({
    frozen: {
      role_id: "writer", execution: "text-edit", model_id: "m",
      prompts: [{ prompt_id: "coding-writer", hash: "h", layer: "role" }],
      skills: [], mcp_tools: [], host_tools: ["edit-file"], text_materials: [], budget: null,
      directory: { canonical_path: "/tmp/ws", realpath_verified: true },
    },
    role_name: "改写者",
    task: "改一下",
    bodies: new Map([["coding-writer", "这一轮你可以改文件"]]),
  });
  assert.equal(view.editable, false);
  const html = renderCodingIdentity({
    identity: view,
    primitives: {
      escape: (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;"),
      icon: (name) => `<i data-icon="${name}"></i>`,
      text: zh,
      formatDate: (value) => value,
    },
  });
  for (const control of ["<button", "<input", "<textarea", "<select", "contenteditable"]) {
    assert.equal(html.includes(control), false,
      `身份面上不该有 ${control}：能改就等于绕过了冻结`);
  }
  assert.match(html, /data-editable="false"/);
});

test("a packaged prompt keeps one complete body independent of the display language", () => {
  const text = "正文".repeat(10_001) + "日本語の末文";
  const manifest = { prompts: declarationsOf([agentPrompt("sample", text)]) };
  const packed = readPackagedPrompts(manifest, new Map([
    ["prompts/sample.md", Buffer.from(text)],
    ["prompts/sample.ja.md", Buffer.from("This file must never replace the original.")],
  ]));
  assert.deepEqual(packed.problems, []);
  assert.deepEqual([...packed.paths], ["prompts/sample.md"]);
  assert.equal(packed.bodies.sample, text);
});
