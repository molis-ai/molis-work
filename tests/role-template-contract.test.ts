import assert from "node:assert/strict";
import test from "node:test";

import { ROLE_TEMPLATE_SCHEMA, type RoleTemplate } from "@molis-ai/molis-work-contracts/modules/characters";
import { assertActionInput, compileActionSchema } from "@molis-ai/molis-work-kernel";

const minimalTemplate: RoleTemplate = { title: { literal: "Summarizer" }, instructions: "" };
const action = { capability_id: "notes.list", provider_id: "system.connectors#mcp:notes" };
const skill = { source: { kind: "plugin" as const, plugin_id: "3fa81c26-b3c3-4aa7-acca-772ed57b1d6c" }, skill_id: "draft-summary" };

function assertRejected(value: unknown, reason: RegExp): void {
  assert.throws(() => assertActionInput(ROLE_TEMPLATE_SCHEMA, value), { code: "actions.input_invalid", message: reason });
}

test("SPC-C06: the public role template schema accepts all eight content fields", () => {
  const template: RoleTemplate = {
    title: { key: "notes.role.summarizer" },
    instructions: "Summarize the open issues.",
    host_tools: ["ask-user"],
    action_tools: [action],
    skills: [skill],
    materials: { literal: "Issue notes" },
    outputs: { key: "notes.output.summary", fallback: "Summary" },
    works_with: ["reviewer"],
  };
  const validate = compileActionSchema(ROLE_TEMPLATE_SCHEMA);
  assert.equal(validate(template), true, JSON.stringify(validate.errors));
});

test("SPC-C06: SLIM-20-L1m tool selections may be omitted, null, empty or include every chosen entry", () => {
  assertActionInput(ROLE_TEMPLATE_SCHEMA, minimalTemplate);
  assertActionInput(ROLE_TEMPLATE_SCHEMA, { ...minimalTemplate, host_tools: null, action_tools: null });
  assertActionInput(ROLE_TEMPLATE_SCHEMA, { ...minimalTemplate, host_tools: [], action_tools: [] });
  const hostTools = Array.from({ length: 100 }, (_, index) => `tool-${index}`);
  const actions = Array.from({ length: 100 }, (_, index) => ({ ...action, capability_id: `notes.list.${index + 1}` }));
  assertActionInput(ROLE_TEMPLATE_SCHEMA, { ...minimalTemplate, host_tools: hostTools, action_tools: actions });
  const selected = { ...minimalTemplate, host_tools: [...hostTools, "extra"], action_tools: [...actions, { ...action, capability_id: "notes.list.101" }] };
  assert.deepEqual(assertActionInput(ROLE_TEMPLATE_SCHEMA, selected), selected);
});

test("SPC-C06: title and instructions are required and use their declared wire types", () => {
  assertRejected({ instructions: "" }, /\/ required/);
  assertRejected({ title: minimalTemplate.title }, /\/ required/);
  assertRejected({ ...minimalTemplate, title: "Summarizer" }, /\/title type/);
  assertRejected({ ...minimalTemplate, instructions: 1 }, /\/instructions type/);
  // Long instructions are kept as written (A7).
  assertActionInput(ROLE_TEMPLATE_SCHEMA, { ...minimalTemplate, instructions: "x".repeat(20_001) });
});

test("SPC-C06: injected identity and unknown data are dropped from a template (W1-b)", () => {
  for (const key of ["actor_id", "install_id", "project_id", "member_id", "source", "origin", "approval", "extra"]) {
    assert.deepEqual(assertActionInput(ROLE_TEMPLATE_SCHEMA, { ...minimalTemplate, [key]: "forged" }), minimalTemplate, key);
  }
  // A text names no owner: one written there is dropped, and the owner is bound from the template's own source when it is shown.
  for (const field of ["title", "materials", "outputs"]) {
    assert.deepEqual(assertActionInput(ROLE_TEMPLATE_SCHEMA, { ...minimalTemplate, [field]: { key: "notes.role.summarizer", owner: "3fa81c26-b3c3-4aa7-acca-772ed57b1d6c" } }),
      { ...minimalTemplate, [field]: { key: "notes.role.summarizer" } }, field);
  }
});

test("SPC-C06: action tools require an exact action reference", () => {
  for (const reference of [
    { capability_id: action.capability_id },
    { provider_id: action.provider_id },
  ]) {
    assertRejected({ ...minimalTemplate, action_tools: [reference] }, /\/action_tools\/0 required/);
  }
  // An approval written on the reference is dropped: the reference is the exact action, and nothing approves it in advance.
  assert.deepEqual(assertActionInput(ROLE_TEMPLATE_SCHEMA, { ...minimalTemplate, action_tools: [{ ...action, approved: true }] }), { ...minimalTemplate, action_tools: [action] });
  assertRejected({ ...minimalTemplate, action_tools: [{ ...action, provider_id: "" }] }, /\/action_tools\/0\/provider_id minLength/);
});

test("SPC-C06: Skill references and collaborator IDs have their declared shapes", () => {
  assertRejected({ ...minimalTemplate, skills: [{ skill_id: skill.skill_id }] }, /\/skills\/0 required/);
  // A Skill is named by its pack and id and always read at its latest: a version written there is dropped.
  assert.deepEqual(assertActionInput(ROLE_TEMPLATE_SCHEMA, { ...minimalTemplate, skills: [{ ...skill, version: 1 }] }), { ...minimalTemplate, skills: [skill] });
  assertRejected({ ...minimalTemplate, skills: [{ ...skill, source: { kind: "system", plugin_id: "notes" } }] }, /\/skills\/0\/source\/kind/);
  assertRejected({ ...minimalTemplate, skills: [{ ...skill, skill_id: "Draft_Summary" }] }, /\/skills\/0\/skill_id pattern/);
  assertRejected({ ...minimalTemplate, works_with: [""] }, /\/works_with\/0 minLength/);
  assertRejected({ ...minimalTemplate, works_with: ["reviewer", "reviewer"] }, /\/works_with uniqueItems/);
});
