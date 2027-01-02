import { declaredPrompts } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { parseCodingChangeSet } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import test from "node:test";

import {
  CODING_ARTIFACT_TYPES,
  CODING_CHANGESET_TYPE,
  codingManifest,
  inspectDiagram,
  type CodingChangeSet,
  type CodingDiagram,
} from "@molis-ai/molis-work-plugin-coding";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { excerptTitle } from "../plugins/native/coding/dist/excerpts.js";

/** C2 的验收：三个 Artifact 类型的形状、声明一致性，以及图的结构校验。 */

test("Manifest 通过解析，且端口与产出类型逐项对应", () => {
  const parsed = parsePluginManifest(JSON.parse(JSON.stringify(codingManifest)));
  assert.equal(parsed.plugin_uuid, "4195638c-0ef3-4d89-9f95-e97baad5e8c8");
  // ROLE-07: Coding reads the person's roles through Characters' role actions, never a role's 成果 version.
  assert.ok(!parsed.artifacts.consumes.some(entry => entry.artifact_type_id === "character.definition.v1"));

  // Only the run report is a 成果; plans, goal context, change sets, diagrams and passages from elsewhere are process items (artifact-positioning A2).
  assert.deepEqual(parsed.artifacts.produces.map((entry) => entry.artifact_type_id), ["coding.report.v1"]);
  const produced = [...parsed.artifacts.produces, ...parsed.process_items?.produces ?? []].map((entry) => entry.artifact_type_id).sort();
  assert.deepEqual(produced, [...CODING_ARTIFACT_TYPES].sort());

  const outputs = (parsed.ports?.outputs ?? []).map((port) => port.artifact_type_id).sort();
  assert.deepEqual(outputs, produced.filter(type => !["coding.goal-context.v1", "coding.plan.v1", "coding.text-excerpt.v1"].includes(type)), "成果端口对应公开输出；目标输入快照和摘录只保留本轮来源");

  // What a round takes from elsewhere is picked from project knowledge and read through knowledge.read (specs/project-knowledge
  // PMAT-18); Coding has no input ports to wire.
  assert.deepEqual(parsed.ports?.inputs ?? [], []);
});

test("图是结构不是标记：负载里没有任何可执行的地方", () => {
  const diagram: CodingDiagram = {
    title: "三种失败路径",
    run_id: "run-1",
    nodes: [
      { node_id: "probe", label: "probe 失败", column: 0, row: 0 },
      { node_id: "missing", label: "没装", detail: "给安装命令", column: 1, row: 0, tone: "accent" },
    ],
    edges: [{ from: "probe", to: "missing", kind: "solid" }],
  };
  assert.deepEqual(inspectDiagram(diagram), []);
  // 负载里只有文本与数字，没有 svg / html / script 这类字段
  const keys = new Set(Object.keys(diagram.nodes[0]!));
  for (const forbidden of ["svg", "html", "markup", "script", "href"]) {
    assert.equal(keys.has(forbidden), false, `节点不该有 ${forbidden} 字段`);
  }
});

test("连线指向不存在的节点会被指出来，而不是画出一张不是那个意思的图", () => {
  const broken: CodingDiagram = {
    title: "坏掉的图",
    run_id: "run-2",
    nodes: [{ node_id: "a", label: "A", column: 0, row: 0 }],
    edges: [{ from: "a", to: "ghost", kind: "dashed" }],
  };
  const problems = inspectDiagram(broken);
  assert.equal(problems.length, 1);
  // R4C3-01: the production inspector still refuses an edge whose node is absent.
  assert.equal(problems[0]?.code, "coding.diagram.unknown_node");
  // DIFF-02: the diagnostic identifies the bad endpoint. The person gets the shared words.
  assert.ok(problems[0] instanceof ActionError);
  assert.equal(problems[0].text_key, "common.error.invalid");
  assert.ok(problems[0].message.includes(broken.edges[0]!.to));
  assert.equal(problems[0].kind, "invalid");
});

test("节点 id 重复会被指出来", () => {
  const dup: CodingDiagram = {
    title: "重复",
    run_id: "run-3",
    nodes: [
      { node_id: "a", label: "A", column: 0, row: 0 },
      { node_id: "a", label: "又一个 A", column: 1, row: 0 },
    ],
    edges: [],
  };
  assert.deepEqual(inspectDiagram(dup).map(problem => [problem.code, problem.text_key]), [["coding.diagram.duplicate_node", "common.error.invalid"]]);
});

test("变更集默认没有落盘：批准与写入是两件事", () => {
  const changeset: CodingChangeSet = {
    scope: "run-frozen",
    run_id: "run-4",
    applied: false,
    coverage: "text-reviews",
    origin: { session_id: "s", runtime_session_id: "r", workspace_id: "w", workspace_name: "w" },
    files: [{ path: "apps/local-host/src/connect.ts", kind: "modified", added_lines: 12, removed_lines: 3,
      review: { review_id: "v", before_text: "a\n", after_text: "b\n", decision: "approved", execution: "applied" } }],
  };
  assert.equal(changeset.applied, false);
  assert.equal(changeset.scope, "run-frozen");
  // 路径是工作区相对的，不暴露授权根以外的事实
  assert.equal(changeset.files[0]!.path.startsWith("/"), false);
  assert.equal(CODING_CHANGESET_TYPE, "workspace.run-changeset.v1");
  assert.deepEqual(parseCodingChangeSet(changeset), changeset);
  assert.throws(() => parseCodingChangeSet({ ...changeset, scope: "workspace-current" }), { code: "work.workspace.invalid_payload", text_key: "common.error.invalid", message: /frozen change set/ }, "没有写入方的取值被拒绝");
  const { review: _review, ...withoutReview } = changeset.files[0]!;
  assert.throws(() => parseCodingChangeSet({ ...changeset, files: [withoutReview] }), { code: "work.workspace.invalid_payload", text_key: "common.error.invalid", message: /original file review/ }, "每个文件都带原审查，缺了就拒绝");
  const { origin: _origin, ...withoutOrigin } = changeset;
  assert.throws(() => parseCodingChangeSet(withoutOrigin), { code: "work.workspace.invalid_payload", text_key: "common.error.invalid", message: /origin/ });
  const { coverage: _coverage, ...withoutCoverage } = changeset;
  assert.throws(() => parseCodingChangeSet(withoutCoverage), { code: "work.workspace.invalid_payload", text_key: "common.error.invalid", message: /coverage/ });
});

test("只读角色拿不到改写者的 Prompt——角色各自声明自己的", async () => {
  const { codingAgentManifest } = await import("@molis-ai/molis-work-plugin-coding"), { codingPrompts } = await import("./fixtures/shipped-prompts.js");
  const { AgentHost, WORK_POLICIES } = await import("@molis-ai/molis-work-service-agent-host");
  const { emptyCapabilityMatrix } = await import("@molis-ai/molis-work-service-agent-host/testing");

  const seen: string[][] = [];
  const capabilities = emptyCapabilityMatrix();
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() });
  host.register({
    descriptor: { runtime_id: "probe", display_name: "probe", provider_version: "1", capabilities },
    async health() { return { ok: true, status: "ready", message: "ok" }; },
    async createSession() { return { session_id: "s", runtime_id: "probe" }; },
    // Start checks the run against the session's recorded owner, as a real adapter reports it.
    async readSession() { return { session: { session_id: "s", runtime_id: "probe" }, owner: { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install", actor_id: "actor" } }; },
    async start(request: { role?: { prompts: Array<{ prompt_id: string }>; role_id: string; version: number; execution: string } }) {
      seen.push(request.role!.prompts.map((prompt) => prompt.prompt_id));
      return { ref: { run_id: "r", session_id: "s" }, frozen: { ...request.role!, model_id: "m", skills: [], mcp_tools: [], text_materials: [], budget: null, directory: { canonical_path: "/tmp/ws", realpath_verified: true } } };
    },
    async read() { throw new Error("未使用"); },
    observe() { return () => {}; },
    async control() {},
    async readCommandOutput() { throw new Error("未使用"); },
  } as never);

  const authority = {
    manifest: codingAgentManifest,
    authorizedDirectories: ["/tmp/ws"],
    prompts: codingPrompts,
  };
  const base = {
    project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install", actor_id: "actor",
    session: { session_id: "s", runtime_id: "probe" },
    task: "看看这段代码",
    directory: { canonical_path: "/tmp/ws", realpath_verified: true },
  };
  await host.start("probe", { ...base, role_id: "reader" } as never, authority as never);
  assert.deepEqual(seen[0], ["coding-base", ...WORK_POLICIES.map(policy => policy.prompt_id), "coding-reader"]);
  assert.equal(seen[0]?.includes("coding-builder"), false, "只读角色绝不能拿到「你可以改文件」那段");
});

test("C-02 the name of a kept excerpt has no part of a key in it: it is cut only once keys are out of it", () => {
  const key = ["ghp", "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zQ7Zz"].join("_");
  for (let pad = 0; pad < 45; pad++) {
    const title = excerptTitle({ session_id: "s", text: `${"a".repeat(pad)} ${key} and what follows it`, source: { kind: "file", id: "f" } });
    assert.ok(!/Ab3|ghp_/.test(title) && title.length <= 41, title);
  }
  assert.equal(excerptTitle({ session_id: "s", text: "Short words.", source: { kind: "file", id: "f" } }), "Short words.");
});
