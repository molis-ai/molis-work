import assert from "node:assert/strict";
import test from "node:test";

import { CODING_ROLE_IDS, CODING_RUN_UPDATED_EVENT, codingAgentManifest, codingEventTypes, codingManifest, codingPrompts } from "@molis-ai/molis-work-plugin-coding";

/** Coding 发出的事件：工作区和轮次会被别的插件拿去用，所以逐项校验而不是信任。 */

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
  assert.deepEqual(declared, [...CODING_ROLE_IDS].sort());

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
  for (const role of codingAgentManifest.roles) {
    if (role.execution !== "read-only") continue;
    for (const promptId of role.prompts ?? []) {
      assert.equal(writingPrompts.has(promptId), false,
        `只读的 ${role.role_id} 不该拿到 ${promptId}`);
    }
  }
});
