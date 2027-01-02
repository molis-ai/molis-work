import { declaredPrompts } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import { parseCodingChangeSet } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import test from "node:test";

import {
  CODING_CHANGESET_TYPE,
  CODING_RUN_UPDATED_EVENT,
  codingAgentManifest,
  codingEventTypes,
  codingManifest,
  codingPrompts,
  type CodingChangeSet,
} from "@molis-ai/molis-work-plugin-coding";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { testPermissionService } from "./fixtures/test-permissions.js";

/** C2 的验收：Artifact 类型的形状、声明一致性，以及事件与角色边界校验。 */

test("Manifest 通过解析，且端口与产出类型逐项对应", () => {
  const parsed = parsePluginManifest(JSON.parse(JSON.stringify(codingManifest)));
  assert.equal(parsed.plugin_uuid, "4195638c-0ef3-4d89-9f95-e97baad5e8c8");
  // ROLE-07: Coding reads the person's roles through Characters' role actions, never a role's 成果 version.
  assert.ok(!parsed.artifacts.consumes.some(entry => entry.artifact_type_id === "character.definition.v1"));

  // Only the run report is a 成果; plans, goal context, change sets, diagrams and passages from elsewhere are process items (artifact-positioning A2).
  assert.deepEqual(parsed.artifacts.produces.map((entry) => entry.artifact_type_id), ["coding.report.v1"]);
  const produced = [...parsed.artifacts.produces, ...parsed.process_items?.produces ?? []].map((entry) => entry.artifact_type_id).sort();
  assert.deepEqual(produced, [
    "coding.diagram.v1",
    "coding.goal-context.v1",
    "coding.plan.v1",
    "coding.report.v1",
    "coding.text-excerpt.v1",
    "workspace.run-changeset.v1",
  ]);

  const outputs = (parsed.ports?.outputs ?? []).map((port) => port.artifact_type_id).sort();
  assert.deepEqual(outputs, produced.filter(type => !["coding.goal-context.v1", "coding.plan.v1", "coding.text-excerpt.v1"].includes(type)), "成果端口对应公开输出；目标输入快照和摘录只保留本轮来源");

  // What a round takes from elsewhere is picked from project knowledge and read through knowledge.read (specs/project-knowledge
  // PMAT-18); Coding has no input ports to wire.
  assert.deepEqual(parsed.ports?.inputs ?? [], []);
});

test("轮次结束的事件带上工作区、会话和轮次，还没结束或缺字段的都被拒", () => {
  const updated = codingEventTypes.find(type => type.event_type_id === CODING_RUN_UPDATED_EVENT)!;
  const payload = { workspace_id: "w1", session_id: "s1", run_id: "r1", phase: "completed" };
  assert.deepEqual(updated.validate(payload), payload);
  assert.throws(() => updated.validate(null), /run-updated object/);
  assert.throws(() => updated.validate({ ...payload, phase: "running" }), /terminal or reconciling/);
  for (const field of ["workspace_id", "session_id", "run_id"]) assert.throws(() => updated.validate({ ...payload, [field]: " " }), new RegExp(`${field}.*nonempty`));
});

test("声明的事件与带校验器的实现一一对应，不多不少", () => {
  assert.deepEqual((codingManifest.events?.publishes ?? []).map(entry => entry.event_type_id), [CODING_RUN_UPDATED_EVENT]);
  assert.deepEqual(codingEventTypes.map(type => type.event_type_id), [CODING_RUN_UPDATED_EVENT],
    "声明了却没有校验器，或有校验器却没声明，都是对不上");
  // 事件 id 必须在本插件命名空间下——平台会拒，这里先断住
  assert.match(CODING_RUN_UPDATED_EVENT, /^4195638c-0ef3-4d89-9f95-e97baad5e8c8\./);
  // 会话等的事有了结果，由平台把它作为 continue 作业交给 Coding（S-continuation-start）；Coding 不订阅任何事件
  assert.deepEqual(codingManifest.events?.subscribes, [], "Coding 不订阅任何事件");
});

test("每个角色都在 Manifest 里，并且各自的 Prompt 都声明过", () => {
  const declared = codingAgentManifest.roles.map((role) => role.role_id).sort();
  assert.deepEqual(declared, ["builder", "planner", "reader", "reviewer"]);

  const promptIds = new Set(codingPrompts.map((prompt) => prompt.prompt_id));
  for (const role of codingAgentManifest.roles) {
    for (const promptId of role.prompts ?? []) {
      assert.equal(promptIds.has(promptId), true, `${role.role_id} 引用的 ${promptId} 没有正文`);
    }
  }
});

test("只有构建者能把活分出去；评审者能跑命令，不拿写文件的工具", () => {
  const handsOut = codingAgentManifest.roles.filter(role => role.host_tools?.includes("dispatch-subagent")).map(role => role.role_id);
  assert.deepEqual(handsOut, ["builder"]);
  assert.equal(codingAgentManifest.subagents, undefined, "the helpers are the platform's, and a review is handed to the reviewer");
  const reviewer = codingAgentManifest.roles.find(role => role.role_id === "reviewer")!;
  assert.deepEqual(["run-command", "write", "edit-file", "dispatch-subagent"].filter(tool => (reviewer.host_tools as readonly string[]).includes(tool)), ["run-command"]);
});

test("只读角色拿不到会写的 Prompt", () => {
  const writingPrompts = new Set(["coding-builder"]);
  const readOnlyRoles = codingAgentManifest.roles.filter(role => role.execution === "read-only");
  assert.deepEqual(readOnlyRoles.map(role => role.role_id).sort(), ["planner", "reader"]);
  for (const role of readOnlyRoles) {
    for (const promptId of role.prompts ?? []) {
      assert.equal(writingPrompts.has(promptId), false,
        `只读的 ${role.role_id} 不该拿到 ${promptId}`);
    }
  }
});

test("变更集默认没有落盘：批准与写入是两件事", () => {
  const file = {
    path: "apps/local-host/src/connect.ts", kind: "modified" as const, added_lines: 12, removed_lines: 3,
    review: { review_id: "v", before_text: "a\n", after_text: "b\n", decision: "approved" as const, execution: "applied" as const },
  };
  const changeset: CodingChangeSet = {
    scope: "run-frozen",
    run_id: "run-4",
    applied: false,
    coverage: "text-reviews",
    origin: { session_id: "s", runtime_session_id: "r", workspace_id: "w", workspace_name: "w" },
    files: [file],
  };
  assert.equal(changeset.applied, false);
  assert.equal(changeset.scope, "run-frozen");
  // 路径是工作区相对的，不暴露授权根以外的事实
  assert.equal(changeset.files[0]!.path.startsWith("/"), false);
  assert.equal(CODING_CHANGESET_TYPE, "workspace.run-changeset.v1");
  assert.deepEqual(parseCodingChangeSet(changeset), changeset);

  const unknownFile = { ...file, review: { ...file.review, execution: "unknown" as const } };
  const unknownRecord: CodingChangeSet = { ...changeset, files: [unknownFile] };
  const savedUnknown = parseCodingChangeSet(unknownRecord);
  assert.deepEqual(savedUnknown, unknownRecord);
  assert.notEqual(savedUnknown.files[0]?.review, unknownFile.review);

  for (const [field, invalid] of [
    ["kind", { ...unknownFile, kind: [unknownFile.kind] }],
    ["decision", { ...unknownFile, review: { ...unknownFile.review, decision: [unknownFile.review.decision] } }],
    ["execution", { ...unknownFile, review: { ...unknownFile.review, execution: ["applied"] } }],
  ] as const) {
    assert.throws(() => parseCodingChangeSet({ ...unknownRecord, files: [invalid] }),
      { code: "work.workspace.invalid_payload", text_key: "common.error.invalid" }, `array instead of string for ${field}`);
  }

  assert.throws(() => parseCodingChangeSet({ ...changeset, scope: "workspace-current" }), { code: "work.workspace.invalid_payload", text_key: "common.error.invalid", message: /frozen change set/ }, "没有写入方的取值被拒绝");
  const { review: _review, ...withoutReview } = changeset.files[0]!;
  assert.throws(() => parseCodingChangeSet({ ...changeset, files: [withoutReview] }), { code: "work.workspace.invalid_payload", text_key: "common.error.invalid", message: /original file review/ }, "每个文件都带原审查，缺了就拒绝");
  const { origin: _origin, ...withoutOrigin } = changeset;
  assert.throws(() => parseCodingChangeSet(withoutOrigin), { code: "work.workspace.invalid_payload", text_key: "common.error.invalid", message: /origin/ });
  const { coverage: _coverage, ...withoutCoverage } = changeset;
  assert.throws(() => parseCodingChangeSet(withoutCoverage), { code: "work.workspace.invalid_payload", text_key: "common.error.invalid", message: /coverage/ });
});

test("只读角色拿不到改写者的 Prompt——角色各自声明自己的", async () => {
  const { codingPrompts: shippedCodingPrompts } = await import("./fixtures/shipped-prompts.js");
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
    prompts: shippedCodingPrompts,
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
