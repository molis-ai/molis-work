import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { HOST_STAND_IN_IDS, ISOLATED_HOST_IDS } from "./fixtures/isolated-host.js";
import { ActionError, intakeMaterial } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { assertManifest, inspectActionDeclarations, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { registration as briefRegistration } from "@molis-ai/molis-work-plugin-work-brief/registration";
import type { ActionSceneDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { ONBOARDING_CODE_ROOT_TAKE_INPUT_SCHEMA, ONBOARDING_TAKE_RESULT_SCHEMA } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";

// An earlier import of the package root can hide an initialization cycle in these handlers.
test("AC-08 plugin action and sync handlers load before their manifest is imported", () => {
  for (const file of [
    "../plugins/native/schedule/dist/missed-runs.js",
    "../plugins/native/coding/dist/onboarding-take.js",
    "../horizontal/plugin-studio/dist/sync-owner.js",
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
  ]) assert.ok(inspectActionDeclarations([], [invalid]).some(problem => problem.includes("推荐名称")));
});

const PLUGIN_ID = "io.molis.work.coding";

function currentManifest(): Record<string, unknown> {
  return {
    schema_version: 1,
    host_api_version: 1,
    plugin_id: PLUGIN_ID,
    version: "0.1.0",
    name: "Coding",
    kind: "app",
    publisher: { publisher_id: "molis", signature: "official-coding-binding" },
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [
      { permission: "artifact:write", required: true, reason: "保存修改集与报告" },
      { permission: "artifact:read", required: true, reason: "读取项目与文件输入" },
      { permission: "agent:run", required: true, reason: "执行编码任务" },
    ],
    capabilities: { provides: [], consumes: ["projects.read.v1"] },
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
        { event_type_id: "io.molis.work.files.refreshed", type_version: 1, from_plugin_ids: ["io.molis.work.files"] },
      ],
    },
    routes: [
      { route_id: "coding.sessions", method: "GET", path: "/sessions" },
      { route_id: "coding.submit", method: "POST", path: "/sessions/:session_id/submit", permission: "agent:run" },
    ],
    requires: [{ capability_id: "projects.read.v1", version: 1, reason: "读取当前项目身份" }],
    agent: {
      directory_input_port: "project",
      roles: [
        { role_id: "reader", version: 1, name: "Reader" },
        { role_id: "writers", version: 1, name: "Writers", subagent_workspaces: "required" },
      ],
      prompts: [
        { prompt_id: "reader", version: 1 },
        { prompt_id: "writers", version: 1 },
        { prompt_id: "subagent-writer", version: 1 },
      ],
      subagents: {
        parent_role_ids: ["writers"],
        roles: [
          { role_id: "subagent-writer", version: 1, name: "Writer", execution: "workspace-write", parent_role_ids: ["writers"] },
        ],
      },
    },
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
      && error.message.includes(needle),
    `期望因为 ${needle} 被拒绝`,
  );
}

test("a Manifest keeps author declarations for ports, events, views, routes and agent", () => {
  const input = currentManifest();
  assert.deepEqual(parsePluginManifest(input), input);
});

test("malformed action permissions fail as manifest errors instead of escaping validation", () => {
  rejects(m => { m.actions = [{ capability_id: "test.read", version: 1, action: { permissions: 42 } }]; }, "不完整");
  rejects(m => { m.action_scenes = [{ scene_id: "test.received", version: 1, permissions: 42 }]; }, "不完整");
});

test("N26 D0325 SDK parsing, author assertion and Runtime share the version refusal and found/expected details", () => {
  const current = parsePluginManifest(currentManifest());
  for (const [schema_version, host_api_version] of [[2, 2], [1, 2], [2, 1]]) {
    const manifest = { ...current, schema_version, host_api_version } as typeof current;
    for (const read of [
      () => parsePluginManifest(manifest),
      () => assertManifest(manifest),
      () => new PluginRuntime(undefined, undefined, { hostIds: ISOLATED_HOST_IDS, releaseIds: HOST_STAND_IN_IDS }).install({ trust: { level: "unsigned" },
        definition: { manifest, async start() { assert.fail("an unsupported Manifest must never start"); } }, deployment: "local" }),
    ]) assert.throws(read, (error: unknown) => {
      if (!(error instanceof ActionError) || error.code !== "plugin.manifest_version_invalid" || error.kind !== "invalid") return false;
      assert.equal(error.message, "Plugin Manifest 版本不受支持");
      assert.deepEqual(error.details, { found: { schema_version, host_api_version }, expected: { schema_version: 1, host_api_version: 1 } });
      return true;
    });
  }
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
    events.publishes[0]!.event_type_id = "io.molis.work.files.refreshed";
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
  }, "slot 不合法");
  rejects((manifest) => {
    const ui = manifest.ui as { contributions: string[] };
    ui.contributions = [];
  }, "未在 ui.contributions 声明");
  rejects((manifest) => {
    (manifest.ui as { commands?: unknown[] }).commands = [];
  }, "ui.commands 已取消");
});

test("routes reject duplicate paths and permissions the Manifest never declared", () => {
  rejects((manifest) => {
    const routes = manifest.routes as Array<{ route_id: string; method: string; path: string }>;
    routes.push({ route_id: "coding.sessions-again", method: "GET", path: "/sessions" });
  }, "路由路径重复");
  rejects((manifest) => {
    const routes = manifest.routes as Array<{ permission?: string }>;
    routes[1]!.permission = "storage:private";
  }, "未声明的权限");
});

test("capability requirements must also appear in capabilities.consumes", () => {
  rejects((manifest) => {
    manifest.capabilities = { provides: [], consumes: [] };
  }, "未列入 capabilities.consumes");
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
    const agent = manifest.agent as { prompts: unknown[] };
    agent.prompts = [{ prompt_id: "writers", version: 1 }, { prompt_id: "subagent-writer", version: 1 }];
  }, "既没有声明 prompts，也没有同名 Prompt");
  // Naming a prompt the Manifest never declared is its own error.
  rejects((manifest) => {
    const agent = manifest.agent as { roles: Array<{ prompts?: string[] }> };
    agent.roles[0]!.prompts = ["nowhere"];
  }, "引用了未声明的 Prompt");
  // A child in the main workspace may run commands (each reviewed) but never write files.
  const checker = currentManifest(), declared = checker.agent as { prompts: unknown[]; subagents: { parent_role_ids: string[]; roles: Array<Record<string, unknown>> } };
  declared.subagents.parent_role_ids.push("reader");declared.prompts.push({ prompt_id: "checker", version: 1 });
  declared.subagents.roles.push({ role_id: "checker", version: 1, name: "Checker", execution: "workspace-write", parent_role_ids: ["reader"], host_tools: ["read-file", "run-command"] });
  assert.doesNotThrow(() => parsePluginManifest(checker));
  (declared.subagents.roles.at(-1)!.host_tools as string[]).push("write");
  assert.throws(() => parsePluginManifest(checker), /只能属于要求独立子目录的父角色/);
  rejects((manifest) => {
    const agent = manifest.agent as {
      roles: Array<{ role_id: string; subagent_workspaces?: string }>;
    };
    delete agent.roles[1]!.subagent_workspaces;
  }, "只能属于要求独立子目录的父角色");
});

test("ports must agree with the Artifact permissions and declarations they rely on", () => {
  rejects((manifest) => {
    manifest.permissions = [
      { permission: "agent:run", required: true, reason: "执行编码任务" },
      { permission: "artifact:read", required: true, reason: "读取输入" },
    ];
  }, "必须声明 artifact:write 权限");

  rejects((manifest) => {
    manifest.permissions = [
      { permission: "agent:run", required: true, reason: "执行编码任务" },
      { permission: "artifact:write", required: true, reason: "保存成果" },
    ];
  }, "必须声明 artifact:read 权限");

  rejects((manifest) => {
    const processItems = manifest.process_items as { produces: unknown[] };
    processItems.produces = [];
  }, "没有列入 artifacts.produces");

  rejects((manifest) => {
    const processItems = manifest.process_items as { consumes: unknown[] };
    processItems.consumes = [];
  }, "没有列入 artifacts.consumes");
});

test("embedded plugin dependencies are explicit IDs, not implicit grants or self links", () => {
  const input = currentManifest();
  const ui = input.ui as Record<string, unknown>;
  ui.embedded_plugins = ["com.example.reader"];
  assert.deepEqual(parsePluginManifest(input).ui.embedded_plugins, ["com.example.reader"]);
  for (const invalid of [[PLUGIN_ID], ["com.example.reader", "com.example.reader"], [" padded"], "com.example.reader", [null]]) {
    ui.embedded_plugins = invalid;
    assert.throws(() => parsePluginManifest(input), (error: unknown) => (error instanceof ActionError && ["plugin.manifest_invalid","plugin.entrypoint_missing","plugin.permission_invalid","plugin.declaration_invalid"].includes(error.code) && error.kind === "invalid"));
  }
});

test("RAC-589 S-74 project_reach is declared on Home-scoped actions only, and only together with the projects:reach permission", () => {
  // No shipped plugin declares it since batch 109-1 (Work Brief's personal brief went with its Home half), so a probe built on Work Brief's
  // Manifest adds one Home-scoped action that reaches the person's projects, with the permission it needs.
  const fresh = (): Record<string, unknown> => {
    const manifest = JSON.parse(JSON.stringify(briefRegistration.manifest)) as Record<string, unknown>;
    const actions = manifest.actions as Array<{ capability_id: string; action: Record<string, unknown> }>;
    const project = actions.find(definition => definition.action.scope === "project")!;
    actions.push({ ...JSON.parse(JSON.stringify(project)), capability_id: "work-brief.probe.reach", action: { ...JSON.parse(JSON.stringify(project.action)), scope: "home", project_reach: "person" } });
    (manifest.permissions as Array<Record<string, unknown>>).push({ permission: "projects:reach", required: true, reason: "probe" });
    return manifest;
  };
  const actionsOf = (manifest: Record<string, unknown>) => manifest.actions as Array<{ capability_id: string; action: Record<string, unknown> }>;
  const refused = (mutate: (manifest: Record<string, unknown>) => void, needle: string) => assert.throws(() => { const manifest = fresh(); mutate(manifest); parsePluginManifest(manifest); },
    (error: unknown) => error instanceof ActionError && error.message.includes(needle), needle);
  assert.ok(!parsePluginManifest(briefRegistration.manifest).actions!.some(definition => definition.action.project_reach !== undefined), "Work Brief itself reaches no project");
  const parsed = parsePluginManifest(fresh());
  const reaching = parsed.actions!.filter(definition => definition.action.project_reach === "person");
  assert.equal(reaching.length, 1, "the probe's Home-scoped action declares it");
  assert.ok(reaching.every(definition => definition.action.scope === "home"));
  // Declared without the permission: the installation's confirmation could not show it, so the Manifest is refused.
  refused(manifest => { manifest.permissions = (manifest.permissions as Array<{ permission: string }>).filter(item => item.permission !== "projects:reach"); }, "projects:reach");
  // A project-scoped action already runs in one project; the declaration only has a meaning for a Home-scoped one.
  refused(manifest => { actionsOf(manifest).find(definition => definition.action.scope === "project")!.action.project_reach = "person"; }, "project_reach");
  // Nothing but the person's own reach exists.
  refused(manifest => { actionsOf(manifest).find(definition => definition.action.scope === "home")!.action.project_reach = "everyone"; }, "project_reach");
  refused(manifest => { actionsOf(manifest).find(definition => definition.action.scope === "home")!.action.project_reach = true; }, "project_reach");
});


test("D0041: demo_seed refuses missing, query, wrong audience and nonempty input actions", () => {
  const base = currentManifest();
  const command = { capability_id: "sample.demo.seed", version: 1, operation: "command", action: { kind: "operation", scope: "project", subject_kinds: ["project"], title: "Seed", description: "Sample", audiences: ["workflow"], permissions: [], input_schema: { type: "object", properties: {}, additionalProperties: false }, output_schema: { type: "object", properties: {}, additionalProperties: false } } };
  const declaration = { capability_id: command.capability_id, version: 1 };
  assert.throws(() => parsePluginManifest({ ...base, demo_seed: declaration }), /demo_seed/);
  for (const action of [ { ...command, action: { ...command.action, scope: "home" } }, { ...command, operation: "query" }, { ...command, action: { ...command.action, audiences: ["user"] } }, { ...command, action: { ...command.action, input_schema: { type: "object", properties: { text: { type: "string" } }, additionalProperties: false } } } ]) {
    assert.throws(() => parsePluginManifest({ ...base, actions: [action], demo_seed: declaration }), /demo_seed/);
  }
  assert.deepEqual(parsePluginManifest({ ...base, actions: [command], demo_seed: declaration }).demo_seed, declaration);
});

test("BCD-15: a code-root intake refuses a query, Home-scoped, shared or reshaped action, a second one in the Manifest, and the retired onboarding field", () => {
  // contract-design §2.5: a plugin says it takes the person's code folder by its take action's intake, not a Manifest `onboarding` list.
  const base = currentManifest();
  const command = { capability_id: "sample.onboarding.take", version: 1, operation: "command", action: { kind: "operation", scope: "project", subject_kinds: ["project"], title: "Take", description: "Sample", audiences: ["user"], permissions: [], input_schema: ONBOARDING_CODE_ROOT_TAKE_INPUT_SCHEMA, output_schema: ONBOARDING_TAKE_RESULT_SCHEMA } };
  const intake = { intake_id: "onboarding.code-root", item_kind: "sample_session", accepts: [{ kind: "code_root" }] };
  const taking = { ...command, action: { ...command.action, intake } };
  const refuses = (run: () => unknown) => assert.throws(run, (error: { code?: string }) => error.code === "plugin.declaration_invalid");
  assert.equal(parsePluginManifest({ ...base, actions: [taking] }).actions?.[0]?.action.intake?.accepts?.[0]?.kind, "code_root");
  refuses(() => parsePluginManifest({ ...base, actions: [taking], onboarding: { takes: [{ kind: "code_root", capability_id: command.capability_id, version: 1 }] } }));
  for (const action of [{ ...taking, action: { ...taking.action, scope: "home" } }, { ...taking, operation: "query", action: { ...taking.action, kind: "query" } },
    { ...taking, action: { ...taking.action, audiences: ["user", "agent"] } }, { ...taking, action: { ...taking.action, audiences: ["workflow"] } },
    { ...taking, action: { ...taking.action, input_schema: { type: "object", properties: {}, additionalProperties: false } } },
    { ...taking, action: { ...taking.action, output_schema: { type: "object", properties: {}, additionalProperties: false } } }])
    refuses(() => parsePluginManifest({ ...base, actions: [action] }));
  for (const bad of [{ ...intake, accepts: [{ kind: "folder" }] }, { ...intake, accepts: [{ kind: "code_root" }, { kind: "code_root" }] }, { ...intake, accepts: [{ kind: "code_root", path: "/x" }] },
    { ...intake, extra: true }, { ...intake, title: "Take the folder" }, { ...intake, intake_id: "Bad Id" }])
    refuses(() => parsePluginManifest({ ...base, actions: [{ ...taking, action: { ...taking.action, intake: bad } }] }));
  // The platform hands the folder to one action of a plugin: a second take of the kind would never be called, so it is refused.
  const second = { ...taking, capability_id: "sample.onboarding.take-again", action: { ...taking.action, intake: { ...intake, intake_id: "onboarding.code-root-again" } } };
  assert.throws(() => parsePluginManifest({ ...base, actions: [taking, second] }), /一个插件只能声明一个/);
  // Coding is the first plugin to declare one, and its Manifest passes the same check.
  assert.deepEqual(parsePluginManifest(codingManifest).actions?.filter(item => intakeMaterial(item.action.intake, "code_root")).map(item => item.capability_id), ["coding.onboarding.take"]);
});

test("V16 a plugin id is a lowercase dotted reverse-domain name: one with capitals is rejected, any such name is accepted", () => {
  const manifest = {
    schema_version: 1,
    host_api_version: 1,
    plugin_id: "Com.Example.Notes",
    version: "1.0.0",
    name: "Notes",
    kind: "integration",
    publisher: { publisher_id: "local-developer", signature: "local-development-identity" },
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: "artifact:write", required: true, reason: "share notes" }],
    capabilities: { provides: [], consumes: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
  };
  assert.throws(
    () => parsePluginManifest(manifest),
    (error: unknown) => (error as { kind?: string; code?: string }).kind === "invalid" && (error as { code?: string }).code === "plugin.manifest_invalid",
  );
  for (const plugin_id of ["com.example.notes", "io.goalboard.example.notes", "studio.294ae82b-b3fe-4dd6-8e65-28613de2a18e"]) assert.equal(parsePluginManifest({ ...manifest, plugin_id }).plugin_id, plugin_id);
});
