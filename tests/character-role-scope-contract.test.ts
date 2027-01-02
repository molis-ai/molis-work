import assert from "node:assert/strict";
import test from "node:test";
import type { ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  BLUEPRINT_PART_ORIGIN_SCHEMA,
  BLUEPRINT_SOURCE_SCHEMA,
  CHARACTER_DEFAULT_SELECTION_SCHEMA,
  CHARACTER_EFFECTIVE_SELECTION_SCHEMA,
  CHARACTER_ROLE_READ_INPUT_SCHEMA,
  CHARACTER_ROLE_READ_OUTPUT_SCHEMA,
  CHARACTER_ROLE_READ_RESULT_SCHEMA,
  CHARACTER_ROLE_REF_SCHEMA,
  CHARACTER_TEMPLATE_ADOPTION_RESULT_SCHEMA,
  ROLE_TEMPLATE_SCHEMA,
  characterRoleActions,
  type BlueprintPartOrigin,
  type BlueprintSource,
  type CharacterDefaultSelection,
  type CharacterRole,
  type CharacterRoleReadInput,
  type CharacterRoleReadOutput,
  type CharacterRoleReadQuery,
  type CharacterRoleReadResult,
  type CharacterSectionStatus,
  type CharacterTaskSelection,
  type CharacterTemplateAdoptionInput,
  type CharacterTemplateAdoptionResult,
  type EffectiveCharacterSelection,
  type PersonalCharacterRef,
  type ProjectCharacterMemberRef,
  type ProjectCharacterRef,
  type RoleTemplate,
} from "@molis-ai/molis-work-contracts/modules/characters";
import { assertActionInput, compileActionSchema } from "@molis-ai/molis-work-kernel";
import { inspectCharacterTemplateAdoption } from "@molis-ai/molis-work-plugin-sdk";

const personalRef = { kind: "personal", character_id: "writer" } satisfies PersonalCharacterRef;
const projectRef = { kind: "project", member_id: "weekly-writer" } satisfies ProjectCharacterMemberRef;
const resolvedMember = { ...projectRef, original: personalRef } satisfies ProjectCharacterRef;
const follow = { mode: "follow" } satisfies CharacterSectionStatus;
const override = { mode: "override", original_changed: true } satisfies CharacterSectionStatus;
const personalRole = {
  layer: "personal", state: "active", current: personalRef, origin: null,
} satisfies CharacterRole;
const projectRole = {
  layer: "project", state: "active", current: resolvedMember, origin: null,
  sections: { work_style: follow, capabilities: follow },
} satisfies CharacterRole;
const packageSource = { kind: "package", plugin_id: "b46b38cf-2a54-4c20-a7e8-aeadb47025b9" } satisfies BlueprintSource;
const draftSource = { kind: "draft", draft_id: "weekly-draft", revision: 1 } satisfies BlueprintSource;
const packageOrigin = { source: packageSource, part_id: "writer" } satisfies BlueprintPartOrigin;
const draftOrigin = { source: draftSource, part_id: "writer" } satisfies BlueprintPartOrigin;
const created = { outcome: "created", origin: packageOrigin, role: { ...projectRole, origin: packageOrigin } } satisfies CharacterTemplateAdoptionResult;
const reused = { outcome: "reused", origin: draftOrigin, role: personalRole } satisfies CharacterTemplateAdoptionResult;

function accepts(schema: ActionSchema, ...values: unknown[]): void {
  const validate = compileActionSchema(schema);
  for (const value of values) assert.equal(validate(value), true, JSON.stringify({ value, errors: validate.errors }));
}

/** W1-b: a field the schema does not declare is dropped, at any depth; what is kept is the declared value. */
function drops(schema: ActionSchema, ...pairs: ReadonlyArray<readonly [unknown, unknown]>): void {
  for (const [value, kept] of pairs) assert.deepEqual(assertActionInput(schema, value), kept, JSON.stringify(value));
}

function rejects(schema: ActionSchema, ...values: unknown[]): void {
  for (const value of values) {
    assert.throws(() => assertActionInput(schema, value), { code: "actions.input_invalid" }, JSON.stringify(value));
  }
}

test("RSC-C01 a resolved role identifies its original and project member", () => {
  accepts(CHARACTER_ROLE_REF_SCHEMA, personalRef, resolvedMember);
  rejects(CHARACTER_ROLE_REF_SCHEMA, projectRef, { ...resolvedMember, original: resolvedMember },
    { ...personalRef, character_id: "" }, { ...resolvedMember, member_id: "" }, { artifact_id: "foreign", version: 3 });
  drops(CHARACTER_ROLE_REF_SCHEMA, [{ ...resolvedMember, project_id: "forged-project" }, resolvedMember]);
});

test("RSC-C01 each member section can follow or have its own override", () => {
  const workStyleOverride = {
    ...projectRole, sections: { work_style: override, capabilities: follow },
  } satisfies CharacterRole;
  const capabilitiesOverride = {
    ...projectRole, state: "disabled", sections: { work_style: follow, capabilities: { ...override, original_changed: false } },
  } satisfies CharacterRole;
  const roleResult = (role: CharacterRole) => ({ kind: "role", role }) satisfies CharacterRoleReadResult;
  accepts(CHARACTER_ROLE_READ_RESULT_SCHEMA,
    roleResult(personalRole), roleResult(projectRole), roleResult(workStyleOverride), roleResult(capabilitiesOverride));
  rejects(CHARACTER_ROLE_READ_RESULT_SCHEMA,
    { kind: "role", role: { ...projectRole, sections: { work_style: follow } } },
    { kind: "role", role: { ...projectRole, sections: { work_style: { mode: "copy" }, capabilities: follow } } },
    { kind: "role", role: { ...projectRole, sections: { work_style: { ...override, mode: "follow" }, capabilities: follow } } },
    { kind: "role", role: { ...projectRole, current: personalRef } },
  );
  // A section, an owner or content the result does not declare is dropped: the role read is the declared one.
  drops(CHARACTER_ROLE_READ_RESULT_SCHEMA,
    [{ kind: "role", role: { ...projectRole, sections: { ...projectRole.sections, materials: follow } } }, roleResult(projectRole)],
    [{ kind: "role", role: { ...personalRole, owner_actor_id: "forged-owner" } }, roleResult(personalRole)],
    [{ kind: "role", role: { ...personalRole, title: "role content" } }, roleResult(personalRole)]);
});

test("RSC-C02 defaults and effective selections keep their scope and source", () => {
  const assistant = { kind: "assistant" } satisfies CharacterTaskSelection;
  const defaults = [
    { layer: "personal", selection: personalRef },
    { layer: "personal", selection: null },
    { layer: "project", selection: projectRef },
    { layer: "project", selection: null },
    { layer: "project", selection: assistant },
  ] satisfies CharacterDefaultSelection[];
  accepts(CHARACTER_DEFAULT_SELECTION_SCHEMA, ...defaults);
  rejects(CHARACTER_DEFAULT_SELECTION_SCHEMA,
    { layer: "personal", selection: projectRef },
    { layer: "personal", selection: assistant },
    { layer: "project", selection: personalRef },
  );
  // A default names a member, not a version of it, and no project or actor: what else is written is dropped.
  drops(CHARACTER_DEFAULT_SELECTION_SCHEMA,
    [{ layer: "project", selection: resolvedMember }, { layer: "project", selection: projectRef }],
    [{ layer: "project", selection: { ...projectRef, project_id: "forged-project" } }, { layer: "project", selection: projectRef }],
    [{ layer: "project", selection: null, actor_id: "forged-actor" }, { layer: "project", selection: null }]);

  const effective = [
    { kind: "role", source: "task", role: resolvedMember },
    { kind: "role", source: "task", role: personalRef },
    { kind: "role", source: "project", role: resolvedMember },
    { kind: "role", source: "personal", role: personalRef },
    { kind: "assistant", source: "task" },
    { kind: "assistant", source: "project" },
    { kind: "assistant", source: "assistant" },
    { kind: "assistant", source: "assistant", stopped_project_default: projectRef },
  ] satisfies EffectiveCharacterSelection[];
  accepts(CHARACTER_EFFECTIVE_SELECTION_SCHEMA, ...effective);
  rejects(CHARACTER_EFFECTIVE_SELECTION_SCHEMA,
    { kind: "role", source: "project", role: personalRef },
    { kind: "role", source: "personal", role: resolvedMember },
    { kind: "role", source: "task", role: resolvedMember, stopped_project_default: projectRef },
    { kind: "assistant", source: "task", stopped_project_default: projectRef },
    { kind: "assistant", source: "project", stopped_project_default: projectRef },
    { kind: "assistant", source: "assistant", stopped_project_default: personalRef },
  );
});

test("RSC-C03 adoption keeps source identity separate from the role's own origin", () => {
  accepts(BLUEPRINT_SOURCE_SCHEMA, packageSource, draftSource);
  rejects(BLUEPRINT_SOURCE_SCHEMA,
    { ...packageSource, draft_id: "other-source" },
    { ...draftSource, revision: Number.MAX_SAFE_INTEGER + 1 },
    { ...draftSource, revision: 0 },
  );
  accepts(BLUEPRINT_PART_ORIGIN_SCHEMA, packageOrigin, draftOrigin);
  // An installation, a version or an actor written beside the source is dropped: the source's identity is its declared fields only
  // (a package is its `plugin_uuid`; Plugins have no version, decision 70).
  drops(BLUEPRINT_SOURCE_SCHEMA, [{ ...packageSource, installation_id: "forged-installation" }, packageSource], [{ ...packageSource, version: "1.2.0" }, packageSource]);
  rejects(BLUEPRINT_PART_ORIGIN_SCHEMA, { ...packageOrigin, part_id: "" });
  drops(BLUEPRINT_PART_ORIGIN_SCHEMA, [{ ...draftOrigin, actor_id: "forged-actor" }, draftOrigin]);
  accepts(CHARACTER_TEMPLATE_ADOPTION_RESULT_SCHEMA, created, reused);
  rejects(CHARACTER_TEMPLATE_ADOPTION_RESULT_SCHEMA,
    { ...created, outcome: "updated" },
    { ...created, origin: null },
  );
  drops(CHARACTER_TEMPLATE_ADOPTION_RESULT_SCHEMA,
    [{ ...created, origin: { ...packageOrigin, source: { ...packageSource, installation_id: "forged-installation" } } }, created],
    [{ ...reused, role: { ...personalRole, origin: { ...draftOrigin, actor_id: "forged-actor" } } }, { ...reused, role: { ...personalRole, origin: draftOrigin } }]);
});

test("RSC-C03 a read batch accepts 1 to 128 role or request queries", () => {
  const byProjectRole = { by: "role", role: projectRef } satisfies CharacterRoleReadQuery;
  const byPersonalRole = { by: "role", role: personalRef } satisfies CharacterRoleReadQuery;
  const byProjectRequest = { by: "request", layer: "project", request_id: "adoption-1:writer" } satisfies CharacterRoleReadQuery;
  const byPersonalRequest = { by: "request", layer: "personal", request_id: "adoption-2:writer" } satisfies CharacterRoleReadQuery;
  const fullBatch = { queries: Array.from({ length: 128 }, (_, index) => ({
    ...byProjectRequest, request_id: `adoption-1:part-${index}`,
  })) } satisfies CharacterRoleReadInput;
  const inputs = [
    { queries: [byProjectRole] },
    { queries: [byProjectRole, byPersonalRole, byProjectRequest, byPersonalRequest] },
    fullBatch,
  ] satisfies CharacterRoleReadInput[];
  accepts(CHARACTER_ROLE_READ_INPUT_SCHEMA, ...inputs);
  rejects(CHARACTER_ROLE_READ_INPUT_SCHEMA,
    byProjectRole,
    { queries: [] },
    { queries: [...fullBatch.queries, byProjectRole] },
    { queries: [{ ...byProjectRole, request_id: byProjectRequest.request_id }] },
    { queries: [{ ...byProjectRequest, role: projectRef }] },
    { queries: [{ ...byProjectRequest, request_id: "" }] },
  );
  // A project, actor, installation or authority written in a query is dropped: the read is in the caller's own scope.
  drops(CHARACTER_ROLE_READ_INPUT_SCHEMA,
    [{ queries: [byProjectRole], project_id: "forged-project" }, { queries: [byProjectRole] }],
    [{ queries: [{ ...byProjectRole, actor_id: "forged-actor" }] }, { queries: [byProjectRole] }],
    [{ queries: [{ ...byProjectRole, role: { ...projectRef, project_id: "forged-project" } }] }, { queries: [byProjectRole] }],
    [{ queries: [{ ...byProjectRequest, installation_id: "forged-installation" }] }, { queries: [byProjectRequest] }],
    [{ queries: [{ ...byPersonalRequest, authority: { actor_id: "forged-actor" } }] }, { queries: [byPersonalRequest] }]);
});

test("RSC-C03 read results distinguish a missing role from a receipt with no current role", () => {
  const missing = { kind: "missing" } satisfies CharacterRoleReadResult;
  const role = { kind: "role", role: projectRole } satisfies CharacterRoleReadResult;
  const detached = { kind: "receipt", receipt: created, current: null } satisfies CharacterRoleReadResult;
  const current = {
    kind: "receipt", receipt: created, current: { ...created.role, state: "disabled" },
  } satisfies CharacterRoleReadResult;
  const results = [
    { results: [missing] },
    { results: [role, detached, missing, current] },
    { results: Array.from({ length: 128 }, () => missing) },
  ] satisfies CharacterRoleReadOutput[];
  accepts(CHARACTER_ROLE_READ_RESULT_SCHEMA, missing, role, detached, current);
  accepts(CHARACTER_ROLE_READ_OUTPUT_SCHEMA, ...results);
  rejects(CHARACTER_ROLE_READ_OUTPUT_SCHEMA,
    detached,
    { results: [] },
    { results: Array.from({ length: 129 }, () => missing) },
    { results: [{ kind: "receipt", receipt: created }] },
    { results: [{ ...missing, receipt: created }] },
    { results: [{ ...role, current: null }] },
  );
  drops(CHARACTER_ROLE_READ_OUTPUT_SCHEMA, [{ results: [detached], pending: true }, { results: [detached] }]);
});

const { fromTemplate, read: readRoleAction } = characterRoleActions;
const adoptionSource = { kind: "package", plugin_id: "ee5e4d8b-2074-4fe2-93e3-287d9beb944a" } as const;
const adoptionOrigin = { source: adoptionSource, part_id: "weekly-writer" };
const adoptionRequest = { origin: adoptionOrigin, request_id: "weekly-adoption:weekly-writer" };
const adoptionPersonal = { kind: "personal", character_id: "writer" } as const;
const adoptionMember = { kind: "project", member_id: "weekly-writer" } as const;
const adoptionCreate = {
  ...adoptionRequest, layer: "project", selection: { kind: "create" },
  template: { title: { literal: "Weekly writer" }, instructions: "Summarize the week.", host_tools: null, action_tools: [] },
} satisfies CharacterTemplateAdoptionInput;
const reusePersonal = { ...adoptionRequest, layer: "personal", selection: { kind: "reuse", role: adoptionPersonal } } satisfies CharacterTemplateAdoptionInput;
const reuseProject = {
  ...adoptionRequest, layer: "project", selection: { kind: "reuse", role: adoptionMember },
} satisfies CharacterTemplateAdoptionInput;

test("SPC-C06: the public write admits only creation and the two observed reuse paths", () => {
  assert.deepEqual([fromTemplate.capability_id, fromTemplate.operation, fromTemplate.action.scope, fromTemplate.action.audiences],
    ["characters.from_template", "command", "project", ["user"]]);
  const schema = fromTemplate.action.input_schema;
  for (const input of [adoptionCreate, { ...adoptionCreate, layer: "personal" }, reusePersonal, reuseProject]) assertActionInput(schema, input);

  // An actor, an installation, a role beside "create" or a project on the member is dropped (W1-b): what is kept is the declared request.
  for (const [input, kept] of [
    [{ ...adoptionCreate, actor_id: "someone-else" }, adoptionCreate],
    [{ ...adoptionCreate, origin: { ...adoptionOrigin, source: { ...adoptionSource, install_id: "forged-install" } } }, adoptionCreate],
    [{ ...adoptionCreate, selection: { kind: "create", role: adoptionPersonal } }, adoptionCreate],
    [{ ...reuseProject, selection: { ...reuseProject.selection, role: { ...adoptionMember, project_id: "other-project" } } }, reuseProject],
  ] as const) assert.deepEqual(assertActionInput(schema, input), kept, JSON.stringify(input));
  for (const input of [
    { ...reusePersonal, template: adoptionCreate.template },
    { ...reusePersonal, selection: { kind: "reuse", role: adoptionMember } },
    { ...reuseProject, request_id: " " },
  ]) assert.throws(() => assertActionInput(schema, input), { code: "actions.input_invalid" }, JSON.stringify(input));
});

test("SPC-C06: creation reuses template semantics after localization and checks the final role title", () => {
  assert.deepEqual(inspectCharacterTemplateAdoption(adoptionCreate), []);
  assert.deepEqual(inspectCharacterTemplateAdoption(reuseProject), []);
  for (const template of [
    { ...adoptionCreate.template, title: { key: "weekly.role.title" } },
    { ...adoptionCreate.template, title: { literal: " " } },
  ]) assert.equal(inspectCharacterTemplateAdoption({ ...adoptionCreate, template })[0]?.path, "$.template.title");
  // A long title is kept as written (A7).
  assert.deepEqual(inspectCharacterTemplateAdoption({ ...adoptionCreate, template: { ...adoptionCreate.template, title: { literal: "𠮷".repeat(61) } } }), []);
  const actionRef = { capability_id: "notes.list", provider_id: "system.connectors#mcp:notes" };
  assert.equal(inspectCharacterTemplateAdoption({ ...adoptionCreate, template: { ...adoptionCreate.template, action_tools: [actionRef, actionRef] } })[0]?.path, "$.template.action_tools");
});

test("SPC-C06: batch reads retain the fixed original and the old receipt when its member is detached", () => {
  assert.deepEqual([readRoleAction.capability_id, readRoleAction.operation, readRoleAction.action.scope, readRoleAction.action.audiences],
    ["characters.roles.read", "query", "project", ["user"]]);
  const input: CharacterRoleReadInput = {
    queries: [{ by: "role", role: adoptionMember }, { by: "request", layer: "project", request_id: adoptionRequest.request_id }],
  };
  assertActionInput(readRoleAction.action.input_schema, input);
  assert.throws(() => assertActionInput(readRoleAction.action.input_schema, { queries: [{ by: "role", role: adoptionMember, request_id: adoptionRequest.request_id }] }), { code: "actions.input_invalid" });
  // A project written on a query is dropped: the read is in the caller's own project.
  const byRequest = { by: "request", layer: "project", request_id: adoptionRequest.request_id } as const;
  assert.deepEqual(assertActionInput(readRoleAction.action.input_schema, { queries: [{ ...byRequest, project_id: "other-project" }] }), { queries: [byRequest] });

  const receipt: CharacterTemplateAdoptionResult = {
    outcome: "created", origin: adoptionOrigin, role: {
      layer: "project", state: "active", origin: adoptionOrigin,
      current: { ...adoptionMember, original: adoptionPersonal },
      sections: { work_style: { mode: "follow" }, capabilities: { mode: "follow" } },
    },
  };
  const output: CharacterRoleReadOutput = { results: [{ kind: "missing" }, { kind: "receipt", receipt, current: null }] };
  const validateReceipt = compileActionSchema(fromTemplate.action.output_schema!);
  const validateRead = compileActionSchema(readRoleAction.action.output_schema!);
  assert.equal(validateReceipt(receipt), true, JSON.stringify(validateReceipt.errors));
  assert.equal(validateRead(output), true, JSON.stringify(validateRead.errors));
  assert.equal(validateRead({ results: [{ kind: "receipt", receipt }] }), false);
  assert.equal(validateRead({ results: [{ kind: "missing", receipt }] }), false);
  assert.equal(validateReceipt({ ...receipt, role: { ...receipt.role, current: adoptionPersonal } }), false);
});

const minimalTemplate: RoleTemplate = { title: { literal: "Summarizer" }, instructions: "" };
const templateAction = { capability_id: "notes.list", provider_id: "system.connectors#mcp:notes" };
const templateSkill = { source: { kind: "plugin" as const, plugin_id: "3fa81c26-b3c3-4aa7-acca-772ed57b1d6c" }, skill_id: "draft-summary" };

function assertTemplateRejected(value: unknown, reason: RegExp): void {
  assert.throws(() => assertActionInput(ROLE_TEMPLATE_SCHEMA, value), { code: "actions.input_invalid", message: reason });
}

test("SPC-C06: the public role template schema accepts all eight content fields", () => {
  const template: RoleTemplate = {
    title: { key: "notes.role.summarizer" },
    instructions: "Summarize the open issues.",
    host_tools: ["ask-user"],
    action_tools: [templateAction],
    skills: [templateSkill],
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
  const actions = Array.from({ length: 100 }, (_, index) => ({ ...templateAction, capability_id: `notes.list.${index + 1}` }));
  assertActionInput(ROLE_TEMPLATE_SCHEMA, { ...minimalTemplate, host_tools: hostTools, action_tools: actions });
  const selected = { ...minimalTemplate, host_tools: [...hostTools, "extra"], action_tools: [...actions, { ...templateAction, capability_id: "notes.list.101" }] };
  assert.deepEqual(assertActionInput(ROLE_TEMPLATE_SCHEMA, selected), selected);
});

test("SPC-C06: title and instructions are required and use their declared wire types", () => {
  assertTemplateRejected({ instructions: "" }, /\/ required/);
  assertTemplateRejected({ title: minimalTemplate.title }, /\/ required/);
  assertTemplateRejected({ ...minimalTemplate, title: "Summarizer" }, /\/title type/);
  assertTemplateRejected({ ...minimalTemplate, instructions: 1 }, /\/instructions type/);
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
    { capability_id: templateAction.capability_id },
    { provider_id: templateAction.provider_id },
  ]) {
    assertTemplateRejected({ ...minimalTemplate, action_tools: [reference] }, /\/action_tools\/0 required/);
  }
  // An approval written on the reference is dropped: the reference is the exact action, and nothing approves it in advance.
  assert.deepEqual(assertActionInput(ROLE_TEMPLATE_SCHEMA, { ...minimalTemplate, action_tools: [{ ...templateAction, approved: true }] }), { ...minimalTemplate, action_tools: [templateAction] });
  assertTemplateRejected({ ...minimalTemplate, action_tools: [{ ...templateAction, provider_id: "" }] }, /\/action_tools\/0\/provider_id minLength/);
});

test("SPC-C06: Skill references and collaborator IDs have their declared shapes", () => {
  assertTemplateRejected({ ...minimalTemplate, skills: [{ skill_id: templateSkill.skill_id }] }, /\/skills\/0 required/);
  // A Skill is named by its pack and id and always read at its latest: a version written there is dropped.
  assert.deepEqual(assertActionInput(ROLE_TEMPLATE_SCHEMA, { ...minimalTemplate, skills: [{ ...templateSkill, version: 1 }] }), { ...minimalTemplate, skills: [templateSkill] });
  assertTemplateRejected({ ...minimalTemplate, skills: [{ ...templateSkill, source: { kind: "system", plugin_id: "notes" } }] }, /\/skills\/0\/source\/kind/);
  assertTemplateRejected({ ...minimalTemplate, skills: [{ ...templateSkill, skill_id: "Draft_Summary" }] }, /\/skills\/0\/skill_id pattern/);
  assertTemplateRejected({ ...minimalTemplate, works_with: [""] }, /\/works_with\/0 minLength/);
  assertTemplateRejected({ ...minimalTemplate, works_with: ["reviewer", "reviewer"] }, /\/works_with uniqueItems/);
});
