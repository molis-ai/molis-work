import assert from "node:assert/strict";
import test from "node:test";

import type { RoleTemplate } from "@molis-ai/molis-work-contracts/modules/characters";
import {
  assertJson, assertJsonMatches, assertJsonSchema, inspectRoleTemplate,
  type RoleTemplateInspectionOptions, type JsonSchemaFailure,
} from "@molis-ai/molis-work-plugin-sdk";
import { platformTextOwner, pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";

const draft = { source: "draft" } as const;
// The package's words, from its Manifest: keyed `weekly.*` (`ui.locales.text_prefix`).
const pack = { source: "package", owner: pluginTextOwner({ plugin_uuid: "fb449477-ade9-4b56-8de1-4e04587b3059", ui: { locales: { text_prefix: "weekly" } } }) } as const;
const draftRole: RoleTemplate = { title: { literal: "Draft role" }, instructions: "" };
const packageRole: RoleTemplate = { title: { key: "weekly.role.editor" }, instructions: "" };
const action = { capability_id: "notes.list", provider_id: "system.connectors#mcp:notes" };
const skill = { source: { kind: "plugin" as const, plugin_id: "3fa81c26-b3c3-4aa7-acca-772ed57b1d6c" }, skill_id: "draft-summary" };

function assertProblem(value: unknown, path: string, reason: RegExp, options: RoleTemplateInspectionOptions = draft): void {
  const problems = inspectRoleTemplate(value, options);
  const problem = problems.find(problem => problem.path === path);
  assert.ok(problem, `Expected a problem at ${path}, received ${JSON.stringify(problems)}`);
  assert.match(problem.reason, reason);
}

test("SPC-C06: public role inspection accepts package and draft content without changing the input", () => {
  const role: RoleTemplate = {
    title: { key: "weekly.role.editor", args: [{ name: "count", kind: "number", number: 2 }] },
    instructions: "Review the draft and summarize changes.",
    host_tools: ["ask-user"],
    action_tools: [action],
    skills: [skill],
    materials: { key: "weekly.role.materials", fallback: "Draft notes" },
    outputs: { key: "common.done" },
    works_with: ["writer"],
  };
  const original = structuredClone(role);
  assert.deepEqual(inspectRoleTemplate(role, pack), []);
  assert.deepEqual(role, original);
  assert.deepEqual(inspectRoleTemplate({ ...draftRole, materials: { literal: "Issue notes" }, outputs: { literal: "Summary" } }, draft), []);
});

test("SPC-C06: the caller selects the text mode and package owner for every reference", () => {
  for (const field of ["title", "materials", "outputs"]) {
    assertProblem({ ...packageRole, [field]: { literal: "Hard-coded" } }, `$.${field}`, /does not take literal/u, pack);
    assertProblem({ ...draftRole, [field]: { key: "weekly.role.editor" } }, `$.${field}`, /does not take a key/u);
    assertProblem({ ...packageRole, [field]: { key: "notes.role.editor" } }, `$.${field}`, /this pack's text prefix/u, pack);
  }
  assertProblem(packageRole, "$", /plugin UUID/u, { source: "package", owner: platformTextOwner("weekly") });
  assertProblem({ ...packageRole, title: { key: "weekly.role.editor", owner: pack.owner.owner } }, "$.title", /cannot write owner/u, pack);
});

test("SPC-C06: TextRef keeps its shared exclusivity and argument rules and accepts long literals", () => {
  assertProblem({ ...packageRole, title: { key: "weekly.role.editor", literal: "Both" } }, "$.title", /Only one of key and literal/u, pack);
  assertProblem({ ...packageRole, materials: { key: "weekly.role.materials", args: [{ name: "count", kind: "number" }] } }, "$.materials", /finite number/u, pack);
  const count = { name: "count", kind: "number", number: 1 };
  assertProblem({ ...packageRole, outputs: { key: "weekly.role.outputs", args: [count, count] } }, "$.outputs", /repeated name/u, pack);
  assert.deepEqual(inspectRoleTemplate({ ...draftRole, title: { literal: "🧪".repeat(1001) } }, draft), []);
  assert.deepEqual(inspectRoleTemplate({ ...packageRole, title: { key: "weekly.role.editor", literal: undefined } }, pack), []);
});

test("SPC-C06: role instructions allow empty text and long text, and must be a string", () => {
  assert.deepEqual(inspectRoleTemplate(draftRole, draft), []);
  // Long instructions are kept as written (A7).
  assert.deepEqual(inspectRoleTemplate({ ...draftRole, instructions: `${"🧪".repeat(10_000)}x` }, draft), []);
  assertProblem({ title: draftRole.title }, "$.instructions", /string/u);
  assertProblem({ instructions: "" }, "$.title", /must be an object/u);
});

test("SPC-C06: tool lists preserve inheritance, explicit emptiness and Host name checks", () => {
  for (const toolLists of [{}, { host_tools: null, action_tools: null }, { host_tools: [], action_tools: [] }]) {
    assert.deepEqual(inspectRoleTemplate({ ...draftRole, ...toolLists }, draft), []);
  }
  const hostTools = Array.from({ length: 100 }, (_, index) => `tool-${index}`);
  assert.deepEqual(inspectRoleTemplate({ ...draftRole, host_tools: hostTools }, draft), []);
  assert.deepEqual(inspectRoleTemplate({ ...draftRole, host_tools: [...hostTools, "extra"] }, draft), []);
  assertProblem({ ...draftRole, host_tools: ["ask-user", "ask-user"] }, "$.host_tools", /Invalid or duplicate character tool/u);
  assertProblem({ ...draftRole, host_tools: ["Ask_User"] }, "$.host_tools", /Invalid or duplicate character tool/u);
  assertProblem({ ...draftRole, host_tools: new Array<string>(1) }, "$.host_tools", /bounded JSON/u);
});

test("SPC-C06: action tools reuse exact parser rules and refuse extra fields", () => {
  const maxProvider = "🧪".repeat(256);
  const actions = Array.from({ length: 100 }, (_, index) => ({ ...action, capability_id: `notes.list.${index + 1}` }));
  assert.deepEqual(inspectRoleTemplate({ ...draftRole, action_tools: actions }, draft), []);
  assert.deepEqual(inspectRoleTemplate({ ...draftRole, action_tools: [{ ...action, provider_id: maxProvider }] }, draft), []);
  assert.deepEqual(inspectRoleTemplate({ ...draftRole, action_tools: [...actions, { ...action, capability_id: "notes.list.101" }] }, draft), []);
  assertProblem({ ...draftRole, action_tools: [action, action] }, "$.action_tools", /Duplicate/u);
  for (const reference of [
    { capability_id: action.capability_id },
    { ...action, capability_id: "bad capability" },
    { ...action, provider_id: `${maxProvider}x` },
    { ...action, provider_id: "system.connectors\u0000" },
  ]) {
    assertProblem({ ...draftRole, action_tools: [reference] }, "$.action_tools", /exact identity/u);
  }
  assertProblem({ ...draftRole, action_tools: [{ ...action, version: 1 }] }, "$.action_tools[0].version", /Unknown field/u);
  assertProblem({ ...draftRole, action_tools: [{ ...action, approval: true }] }, "$.action_tools[0].approval", /Unknown field/u);
});

test("SPC-C06: Skill references use package and token rules across packs, and collaborators are locally unique IDs", () => {
  const skills = Array.from({ length: 129 }, (_, index) => ({ ...skill, source: { kind: "plugin" as const, plugin_id: `8ef17da7-fb38-4e2a-8c1f-${index.toString(16).padStart(12, "0")}` } }));
  assert.deepEqual(inspectRoleTemplate({ ...draftRole, skills, works_with: ["writer", "not-looked-up-here"] }, draft), []);
  assertProblem({ ...draftRole, skills: [{ ...skill, source: { kind: "system", plugin_id: "notes" } }] }, "$.skills[0].source", /kind: "plugin"/u);
  assertProblem({ ...draftRole, skills: [{ ...skill, skill_id: "Draft_Summary" }] }, "$.skills[0].skill_id", /Skill id/u);
  assertProblem({ ...draftRole, skills: [{ ...skill, version: 1 }] }, "$.skills[0].version", /Unknown field/u);
  assertProblem({ ...draftRole, works_with: [" "] }, "$.works_with[0]", /non-empty/u);
  assertProblem({ ...draftRole, works_with: ["writer", "writer"] }, "$.works_with[1]", /repeated/u);
});

test("SPC-C06: the template rejects injected authority and undeclared fields", () => {
  for (const field of ["actor_id", "project_id", "member_id", "install_id", "source", "origin", "owner", "approval", "extra"]) {
    assertProblem({ ...draftRole, [field]: "forged" }, `$.${field}`, /Unknown field/u);
  }
  assertProblem(Object.create(draftRole), "$", /must be an object/u);
  assertProblem([draftRole], "$", /must be an object/u);
});

test("the shared JSON validators bound JSON and use the caller's error adapter through the SDK root", () => {
  const fail: JsonSchemaFailure = (kind, reason) => assert.fail(`${kind} ${reason}`);
  const schema: unknown = {
    type: "object", properties: { choices: { type: "array", maxItems: 1, items: { type: "integer" } } },
    required: ["choices"],
  };
  assertJsonSchema(schema, fail);
  assertJson({ choices: [2] }, fail);
  assertJsonMatches(schema, { choices: [2] }, fail);
  assert.throws(() => assertJsonMatches(schema, { choices: [2, 3] }, fail, "$.setting"), /schema_mismatch \$\.setting\.choices: too many items/u);
  assert.throws(() => assertJsonSchema({ type: "string", pattern: ".*" }, fail), /invalid_schema.*Unsupported schema keyword/u);
  let deep: unknown = null;
  for (let index = 0; index < 33; index++) deep = [deep];
  assert.throws(() => assertJson(deep, fail), /invalid_json.*JSON structure exceeds limits/u);
});
