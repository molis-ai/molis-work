import { declaredRule, declaredScene } from "./fixtures/declared-rules.js";
import { ActionError, intakeMaterial } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { assertManifest, defineGoalCheckAction, inspectActionDeclarations, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionSceneDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { ONBOARDING_CODE_ROOT_TAKE_INPUT_SCHEMA, ONBOARDING_TAKE_RESULT_SCHEMA } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { agentPrompt, declarationsOf, instructionPrompt } from "./fixtures/agent-prompts.js";
import { declarationManifest, declarationIssues, declarationRefusal } from "./fixtures/declaration-manifest.js";

// An earlier import of the package root can hide an initialization cycle in these handlers.
test("ARCV-08 plugin action and sync handlers load before their manifest is imported", () => {
  for (const file of [
    "../plugins/native/schedule/dist/runs-overview.js",
    "../plugins/native/coding/dist/onboarding-take.js",
  ]) {
    execFileSync(process.execPath, ["--input-type=module", "--eval", "await import(process.argv[1])", new URL(file, import.meta.url).href]);
  }
});

test("scene result labels belong to a finite recommendation contract", () => {
  const scene: ActionSceneDefinition = { scene_id: "example.review", version: 1, title: "Review", description: "Review the original note", trigger: "Note submitted",
    scope: "project", subject_kinds: ["note"], permissions: [], input_schema: { type: "object" },
    result_type: "molis.behavior-recommendation.v1", recommendation_labels: { ack: "Accept" },
    result_schema: { type: "object", properties: { suggested_behavior_ids: { type: "array", items: { enum: ["ack", "later"] } } } } };
  assert.deepEqual(inspectActionDeclarations([], [scene]), []);
  for (const invalid of [
    { ...scene, recommendation_labels: { absent: "Not in contract" } },
    { ...scene, recommendation_labels: { ack: " " } },
    { ...scene, recommendation_source: "subject-offers" },
    { ...scene, result_type: "molis.judgment.v1" },
    { ...scene, result_schema: { type: "object" } },
  ]) assert.ok(inspectActionDeclarations([], [invalid]).some(problem => problem.includes("recommendation_labels")));
});

const PLUGIN_ID = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";

function currentManifest(): Record<string, unknown> {
  return {
    plugin_uuid: PLUGIN_ID,
    name: "Coding",
    publisher: { publisher_id: "molis" },
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [
      { permission: "artifact:write", reason: "保存修改集与报告" },
      { permission: "artifact:read", reason: "读取项目与文件输入" },
      { permission: "agent:run", reason: "执行编码任务" },
    ],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    // Port values are process items: exchange data kept out of the 成果库 (artifact-positioning A2).
    process_items: {
      produces: [{ artifact_type_id: "coding.change-set", schema_version: 1 }],
      consumes: [
        { artifact_type_id: "projects.project", schema_version: 1 },
        { artifact_type_id: "files.selection", schema_version: 1 },
      ],
    },
    ui: {
      contributions: [`${PLUGIN_ID}.session`],
      views: [{ view_id: "session", slot: "stage", title: "Coding", accepts_objects: true }],
    },
    ports: {
      inputs: [
        { port: "project", artifact_type_id: "projects.project", schema_version: 1 },
        { port: "files", artifact_type_id: "files.selection", schema_version: 1, optional: true },
      ],
      outputs: [{ port: "change-set", artifact_type_id: "coding.change-set", schema_version: 1 }],
      input_groups: [{ group_id: "project-only", title: "只用项目", ports: ["project"] }],
    },
    events: {
      publishes: [{ event_type_id: `${PLUGIN_ID}.file-changed`, type_version: 1 }],
      subscribes: [
        { event_type_id: "4d58cf59-d69d-4fb8-8bfe-246a66520f93.refreshed", type_version: 1, from_plugin_ids: ["4d58cf59-d69d-4fb8-8bfe-246a66520f93"] },
      ],
    },
    routes: [
      { route_id: "coding.sessions", method: "GET", path: "/sessions" },
      { route_id: "coding.submit", method: "POST", path: "/sessions/:session_id/submit", permission: "agent:run" },
    ],
    requires: [{ capability_id: "projects.read.v1", reason: "读取当前项目身份" }],
    agent: {
      directory_input_port: "project",
      roles: [
        { role_id: "reader", name: "Reader" },
        { role_id: "writers", name: "Writers", subagent_workspaces: "required" },
      ],
      subagents: {
        parent_role_ids: ["writers"],
        roles: [
          { role_id: "subagent-writer", name: "Writer", execution: "operate", parent_role_ids: ["writers"] },
        ],
      },
    },
    prompts: declarationsOf(["reader", "writers", "subagent-writer"].map(id => agentPrompt(id, ""))),
  };
}

function rejects(mutate: (manifest: Record<string, unknown>) => void, needle: string): void {
  const input = currentManifest();
  mutate(input);
  assert.throws(
    () => parsePluginManifest(input),
    (error: unknown) =>
      (error instanceof ActionError && error.kind === "invalid")
      && error.code === "plugin.declaration_invalid"
      && declarationIssues(error).includes(needle),
    `期望因为 ${needle} 被拒绝`,
  );
}

// Batch 113 W1-c review: a Manifest's id stands in routes and file names. It is a plugin's UUID or a platform part's `system.<name>`, and a
// `system.` id has the same shape as everywhere else (lower-case letters, digits and hyphens), not whatever follows the prefix.
test("S-reserved-host-prefix a Manifest whose id is system. followed by anything but a name is refused as plugin.manifest_invalid", () => {
  for (const id of ["system.../x", "system.A b", "system.", "system.shelf/../../etc", "system.a.b"]) {
    assert.throws(() => parsePluginManifest(declarationManifest({ plugin_uuid: id })), { code: "plugin.manifest_invalid" }, id);
  }
  assert.equal(parsePluginManifest(declarationManifest({ plugin_uuid: "system.shelf" })).plugin_uuid, "system.shelf", "a platform part's own id reads");
});

test("a Manifest keeps author declarations for ports, events, views, routes and agent", () => {
  const input = currentManifest();
  assert.deepEqual(parsePluginManifest(input), input);
});

test("malformed action permissions fail as manifest errors instead of escaping validation", () => {
  rejects(m => { m.actions = [{ capability_id: "test.read", action: { effect: "read", permissions: 42 } }]; }, "incomplete");
  rejects(m => { m.action_scenes = [{ scene_id: "test.received", version: 1, permissions: 42 }]; }, "incomplete");
});

test("port declarations reject duplicates and groups that name an undeclared port", () => {
  rejects((manifest) => {
    const ports = manifest.ports as { inputs: unknown[] };
    ports.inputs.push({ port: "project", artifact_type_id: "projects.project", schema_version: 1 });
  }, "输入端口重复");
  rejects((manifest) => {
    const ports = manifest.ports as { input_groups: Array<{ ports: string[] }> };
    ports.input_groups[0]!.ports = ["nowhere"];
  }, "未声明的输入端口");
});

test("events stay inside the Plugin namespace and subscriptions must name their sources", () => {
  rejects((manifest) => {
    const events = manifest.events as { publishes: Array<{ event_type_id: string }> };
    events.publishes[0]!.event_type_id = "4d58cf59-d69d-4fb8-8bfe-246a66520f93.refreshed";
  }, "命名空间");
  rejects((manifest) => {
    const events = manifest.events as { publishes: Array<{ event_type_id: string }> };
    events.publishes[0]!.event_type_id = "host.shutdown";
  }, "保留事件");
  rejects((manifest) => {
    const events = manifest.events as { subscribes: Array<{ from_plugin_ids: string[] }> };
    events.subscribes[0]!.from_plugin_ids = [];
  }, "显式限定来源");
  rejects((manifest) => {
    const events = manifest.events as { subscribes: Array<{ from_plugin_ids: string[] }> };
    events.subscribes[0]!.from_plugin_ids = ["*"];
  }, "来源声明无效");
});

test("views must resolve to declared contributions; ui.commands is retired and refused (BL-363)", () => {
  rejects((manifest) => {
    const ui = manifest.ui as { views: Array<{ slot: string }> };
    ui.views[0]!.slot = "floating";
  }, "invalid slot");
  rejects((manifest) => {
    const ui = manifest.ui as { contributions: string[] };
    ui.contributions = [];
  }, "not declared in ui.contributions");
  rejects((manifest) => {
    (manifest.ui as { commands?: unknown[] }).commands = [];
  }, "ui.commands is obsolete");
});

test("routes reject duplicate paths and permissions the Manifest never declared", () => {
  rejects((manifest) => {
    const routes = manifest.routes as Array<{ route_id: string; method: string; path: string }>;
    routes.push({ route_id: "coding.sessions-again", method: "GET", path: "/sessions" });
  }, "Duplicate route path");
  rejects((manifest) => {
    const routes = manifest.routes as Array<{ permission?: string }>;
    routes[1]!.permission = "storage:private";
  }, "undeclared permission");
});

test("agent block is checked against the Plugin's own ports, prompts and subagent parents", () => {
  rejects((manifest) => {
    const agent = manifest.agent as { directory_input_port: string };
    agent.directory_input_port = "files-elsewhere";
  }, "directory_input_port");
  // A role that names no prompts and has no prompt sharing its id runs with no
  // instructions at all, so it is still rejected — only the wording moved once
  // roles were allowed to name their own prompts.
  rejects((manifest) => {
    manifest.prompts = declarationsOf([agentPrompt("writers", ""), agentPrompt("subagent-writer", "")]);
  }, "既没有声明 prompts，也没有同名 Prompt");
  // Naming a prompt the Manifest never declared is its own error.
  rejects((manifest) => {
    const agent = manifest.agent as { roles: Array<{ prompts?: string[] }> };
    agent.roles[0]!.prompts = ["nowhere"];
  }, "引用了未声明的 Prompt");
  // A child in the main workspace may run commands (each reviewed) but never write files.
  const checker = currentManifest(), declared = checker.agent as { subagents: { parent_role_ids: string[]; roles: Array<Record<string, unknown>> } };
  declared.subagents.parent_role_ids.push("reader");(checker.prompts as unknown[]).push(...declarationsOf([agentPrompt("checker", "")]));
  declared.subagents.roles.push({ role_id: "checker", name: "Checker", execution: "operate", parent_role_ids: ["reader"], host_tools: ["read-file", "run-command"] });
  assert.doesNotThrow(() => parsePluginManifest(checker));
  (declared.subagents.roles.at(-1)!.host_tools as string[]).push("write");
  assert.throws(() => parsePluginManifest(checker), declarationRefusal(/只能属于要求独立子目录的父角色/));
  rejects((manifest) => {
    const agent = manifest.agent as {
      roles: Array<{ role_id: string; subagent_workspaces?: string }>;
    };
    delete agent.roles[1]!.subagent_workspaces;
  }, "只能属于要求独立子目录的父角色");
});

test("a goal check must be the plugin's own action, written with defineGoalCheckAction", () => {
  const check = defineGoalCheckAction("coding.goal.check", []);
  const declare = (actions: unknown[]) => (manifest: Record<string, unknown>) => {
    manifest.actions = actions;
    (manifest.agent as Record<string, unknown>).conversation_board = { goal_verifier_action: check.capability_id };
  };
  const input = currentManifest();
  declare([check])(input);
  assert.equal(parsePluginManifest(input).agent!.conversation_board!.goal_verifier_action, "coding.goal.check");
  rejects(declare([]), "defineGoalCheckAction");
  rejects(declare([{ ...check, action: { ...check.action, output_type: undefined } }]), "defineGoalCheckAction");
});

test("ports must agree with the Artifact permissions and declarations they rely on", () => {
  rejects((manifest) => {
    manifest.permissions = [
      { permission: "agent:run", reason: "执行编码任务" },
      { permission: "artifact:read", reason: "读取输入" },
    ];
  }, "require declaring artifact:write permission");

  rejects((manifest) => {
    manifest.permissions = [
      { permission: "agent:run", reason: "执行编码任务" },
      { permission: "artifact:write", reason: "保存成果" },
    ];
  }, "require declaring artifact:read permission");

  rejects((manifest) => {
    const processItems = manifest.process_items as { produces: unknown[] };
    processItems.produces = [];
  }, "missing from artifacts.produces");

  rejects((manifest) => {
    const processItems = manifest.process_items as { consumes: unknown[] };
    processItems.consumes = [];
  }, "missing from artifacts.consumes");
});

test("BCD-15: a code-root intake refuses a query, Home-scoped, shared or reshaped action, a second one in the Manifest, and the retired onboarding field", () => {
  // contract-design §2.5: a plugin says it takes the person's code folder by its take action's intake, not a Manifest `onboarding` list.
  const base = currentManifest();
  const command = { capability_id: "sample.onboarding.take", operation: "command", action: { kind: "operation", effect: "local_write", scope: "project", subject_kinds: ["project"], title: "Take", description: "Sample", audiences: ["user"], permissions: [], input_schema: ONBOARDING_CODE_ROOT_TAKE_INPUT_SCHEMA, output_schema: ONBOARDING_TAKE_RESULT_SCHEMA } };
  const intake = { intake_id: "onboarding.code-root", item_kind: "sample_session", accepts: [{ kind: "code_root" }] };
  const taking = { ...command, action: { ...command.action, intake } };
  const refuses = (run: () => unknown) => assert.throws(run, (error: { code?: string }) => error.code === "plugin.declaration_invalid");
  assert.equal(parsePluginManifest({ ...base, actions: [taking] }).actions?.[0]?.action.intake?.accepts?.[0]?.kind, "code_root");
  assert.throws(() => parsePluginManifest({ ...base, actions: [taking], onboarding: { takes: [{ kind: "code_root", capability_id: command.capability_id }] } }),
    { code: "plugin.manifest_invalid", details: { reason: "unknown_field", field: "onboarding" } });
  for (const action of [{ ...taking, action: { ...taking.action, scope: "home" } }, { ...taking, operation: "query", action: { ...taking.action, kind: "query" } },
    { ...taking, action: { ...taking.action, audiences: ["user", "agent"] } }, { ...taking, action: { ...taking.action, audiences: ["workflow"] } },
    { ...taking, action: { ...taking.action, input_schema: { type: "object", properties: {} } } },
    { ...taking, action: { ...taking.action, output_schema: { type: "object", properties: {} } } }])
    refuses(() => parsePluginManifest({ ...base, actions: [action] }));
  for (const bad of [{ ...intake, accepts: [{ kind: "folder" }] }, { ...intake, accepts: [{ kind: "code_root" }, { kind: "code_root" }] }, { ...intake, accepts: [{ kind: "code_root", path: "/x" }] },
    { ...intake, extra: true }, { ...intake, title: "Take the folder" }, { ...intake, intake_id: "Bad Id" }])
    refuses(() => parsePluginManifest({ ...base, actions: [{ ...taking, action: { ...taking.action, intake: bad } }] }));
  // The platform hands the folder to one action of a plugin: a second take of the kind would never be called, so it is refused.
  const second = { ...taking, capability_id: "sample.onboarding.take-again", action: { ...taking.action, intake: { ...intake, intake_id: "onboarding.code-root-again" } } };
  assert.throws(() => parsePluginManifest({ ...base, actions: [taking, second] }), declarationRefusal(/only one is allowed/));
  // Coding is the first plugin to declare one, and its Manifest passes the same check.
  assert.deepEqual(parsePluginManifest(codingManifest).actions?.filter(item => intakeMaterial(item.action.intake, "code_root")).map(item => item.capability_id), ["coding.onboarding.take"]);
});

test("V16 a plugin_uuid is a lowercase UUID: a reverse-domain name, capitals and a version-0 or wrong-variant UUID are rejected, a UUID is accepted", () => {
  const manifest = {
    plugin_uuid: "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9",
    name: "Notes",
    publisher: { publisher_id: "local-developer" },
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: "artifact:write", reason: "share notes" }],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
  };
  for (const plugin_uuid of ["io.goalboard.example.notes", "A4D6E0E9-9848-4B54-A96D-DE5CF5F1C1C9", "a4d6e0e9-9848-0b54-a96d-de5cf5f1c1c9", "a4d6e0e9-9848-4b54-c96d-de5cf5f1c1c9"]) {
    assert.throws(
      () => parsePluginManifest({ ...manifest, plugin_uuid }),
      (error: unknown) => (error as { kind?: string; code?: string }).kind === "invalid" && (error as { code?: string }).code === "plugin.manifest_invalid",
      plugin_uuid,
    );
  }
  for (const plugin_uuid of ["a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", "294ae82b-b3fe-8dd6-8e65-28613de2a18e"]) assert.equal(parsePluginManifest({ ...manifest, plugin_uuid }).plugin_uuid, plugin_uuid);
  // SLIM-08 / Decision 70: manifest.publisher is optional display-only metadata; identity is plugin_uuid alone.
  const { publisher: _omitted, ...withoutPublisher } = manifest;
  assert.equal(parsePluginManifest(withoutPublisher).publisher, undefined);
  assert.throws(
    () => parsePluginManifest({ ...withoutPublisher, publisher: { publisher_id: "  " } }),
    (error: unknown) => (error as { code?: string }).code === "plugin.manifest_invalid",
  );
});

test("A1 S-105 parsePluginManifest rejects unknown top-level fields and unknown keys in permissions", () => {
  const manifest = {
    plugin_uuid: "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9",
    name: "Notes",
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: "storage:private", reason: "store notes" }],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
  };
  for (const retired of [
    { ...manifest, version: "1.0.0" },
    { ...manifest, consumes: ["other.action"] },
    { ...manifest, signature: { algorithm: "ed25519", value: "abc" } },
    { ...manifest, capabilities: { provides: [], consumes: ["other.action"] } },
  ]) {
    assert.throws(
      () => parsePluginManifest(retired),
      (error: unknown) => (error as { code?: string }).code === "plugin.manifest_invalid",
    );
  }
  assert.throws(
    () => parsePluginManifest({
      ...manifest,
      permissions: [{ permission: "storage:private", reason: "store notes", unknown_security_flag: true }],
    }),
    (error: unknown) => (error as { code?: string }).code === "plugin.permission_invalid",
  );
  const valid = parsePluginManifest(manifest);
  for (const field of ["kind", "future_platform_hint", "constructor", "__proto__"]) {
    const extra = { ...valid, [field]: true };
    for (const validate of [parsePluginManifest, assertManifest]) {
      assert.throws(() => validate(extra), { code: "plugin.manifest_invalid", details: { reason: "unknown_field", field } });
    }
  }
});

test("a scene's default rule cannot share its instruction identity with a second declaration", () => {
  const scene = declaredScene("fixture.route", declaredRule("example_next"));
  const input = declarationManifest({
    permissions: ["fixture:read", "fixture:write"].map(permission => ({ permission, reason: "Route the selected item" })),
    action_scenes: [scene],
  });
  const withPrompt = (id: string) => ({ ...input, prompts: declarationsOf([instructionPrompt(id, "")]) });
  assert.doesNotThrow(() => parsePluginManifest(withPrompt("judgment.unrelated")));
  assert.throws(() => parsePluginManifest(withPrompt("judgment.example-next")), { code: "plugin.declaration_invalid" });
});
