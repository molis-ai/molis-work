// The Skill catalog, settings and import actions (specs/archive/skill-packs/contract-design.md §6–§8, C-2): the contract alone.
// Product runtime behaviour is covered separately; the provider here answers the contract fixtures. Every refusal is asserted as
// a refusal: the schema's own `actions.input_invalid` before the stand-in is reached, `actions.output_invalid` for an answer of the wrong
// shape, or `actions.forbidden` for a caller the action is not offered to. The behaviour behind the actions (the frozen list of named
// Skills, the checks of the installation and its generation, the digests) is the catalog slice's (08-7), with the rest of SKC-05 to SKC-09.
import assert from "node:assert/strict";
import test from "node:test";
import { CHARACTER_ROLE_CONTENT_SCHEMA } from "@molis-ai/molis-work-contracts/modules/characters";
import { ActionService, assertActionInput } from "@molis-ai/molis-work-kernel";
import { inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { SKILL_LIMITS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { PLUGIN_INSTALL_WRITE } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import {
  SKILL_READ_REFUSALS, SKILL_SETTINGS_LOCKED_REASONS, SKILL_UNAVAILABLE_REASONS, SKILLS_MANAGE_PERMISSION, SKILLS_PROVIDER_ID,
  SKILLS_READ_PERMISSION, skillCatalogActions, skillErrors, skillImportActions, type SkillCatalogEntry,
} from "@molis-ai/molis-work-contracts/services/skills";

import { simulatedPrincipal } from "./fixtures/principals.js";
const declared = [...Object.values(skillCatalogActions), ...Object.values(skillImportActions)] as ActionDefinition[];
// UUID-13. Give the audiences being compared the same permissions, including the one required to install an imported pack.
const context = (audience: ActionCallContext["audience"], permissions: string[] = [SKILLS_READ_PERMISSION, SKILLS_MANAGE_PERMISSION, PLUGIN_INSTALL_WRITE]): ActionCallContext =>
  ({ actor_id: `${audience}:someone`, project_id: "p", audience, principal: simulatedPrincipal(audience), permissions });
const person = context("user");
const agent = context("agent", [SKILLS_READ_PERMISSION]);

function serving(answer: (capabilityId: string, input: unknown) => unknown = () => ({})) {
  const settled: Array<{ ok: boolean; output_mismatch?: readonly string[] }> = [];
  const service = new ActionService(undefined, { settled: (_call, _described, outcome) => { settled.push(outcome); } });
  const calls: string[] = [];
  service.registerProvider({ provider: { provider_id: SKILLS_PROVIDER_ID, title: "技能", kind: "system" }, definitions: declared,
    handlers: declared.map(definition => ({ capability_id: definition.capability_id, 
      handle: (_caller: ActionCallContext, input: unknown) => { calls.push(definition.capability_id); return answer(definition.capability_id, input); } })) });
  return { service, calls, settled };
}
const reference = (definition: unknown) => { const { capability_id } = definition as ActionDefinition; return { capability_id }; };
const code = (expected: string) => (error: unknown) => (error as ActionError).code === expected;
const invalid = code("actions.input_invalid");

const ref: SkillSelection = {
  source: { kind: "plugin", plugin_id: "b45c6ecd-d01c-48c9-aca9-56ddef7c3945" },
  skill_id: "meeting-notes", install_id: "inst-1",
};
const refNo = (n: number): SkillSelection => ({ ...ref, skill_id: `skill-${n}` });
const entry: SkillCatalogEntry = {
  ref, name: "会议纪要", description: "用户要整理会议时使用。", applies_to: "both", user_invocable: true, tools: ["find-capabilities"],
  resources: [{ path: "skills/meeting-notes/references/template.md", role: "reference", bytes: 30 }], connector_categories: ["calendar"],
  runs_scripts: false, excerpt: "# 会议纪要", pack: { plugin_id: ref.source.plugin_id, title: "会议技能", publisher_label: "示例", scope: "project" },
  state: "auto", settings_revision: 3, enabled: { at: "2026-11-07T00:00:00.000Z", by: "user:someone", scope: "project" }, availability: { available: true },
};
const setInput = { scope: "project", install_id: "inst-1", skill_id: "meeting-notes", state: "manual" };

test("the catalog and import declarations match the design and do not wait for a model", () => {
  assert.deepEqual(inspectActionDeclarations(declared, undefined), []);
  assert.deepEqual(declared.map(definition => `${definition.capability_id}:${definition.operation}:${definition.action.effect}`), [
    "skills.catalog.list:query:read",
    "skills.body.read:query:read",
    "skills.resource.read:query:read",
    "skills.scenes.set:command:local_write",
    "skills.settings.set:command:local_write",
    "skills.import.directory.select:command:local_write",
    "skills.import.preview:command:local_write",
    "skills.import.confirm:command:local_write",
  ]);
  for (const definition of declared) assert.equal(definition.action.scheduling, undefined, definition.capability_id);
  assert.equal(SKILLS_PROVIDER_ID, "system.skills");
});

test("who may call each: the catalog and its reads are the person's, a plugin's, an Agent's and MCP's; settings and import only the person's", () => {
  const { service } = serving();
  const offered = (caller: ActionCallContext) => service.discover(caller).map(view => view.capability_id).sort();
  assert.deepEqual(offered(person), declared.map(definition => definition.capability_id).sort());
  const reads = ["skills.body.read", "skills.catalog.list", "skills.resource.read"];
  assert.deepEqual(offered(context("plugin")), reads);
  assert.deepEqual(offered(agent), reads);
  assert.deepEqual(offered(context("mcp")), reads);
  assert.deepEqual(offered(context("workflow")), []);
});

test("SDIR-07 only the person can assign skills to a scene, scoped by the host", async () => {
  const seen: unknown[] = [];
  const input = { scene: "assistant", skills: [{ source: ref.source, skill_id: ref.skill_id }], expected_revision: 0 };
  const { service, calls } = serving((_, received) => {
    seen.push(received);
    return { scene: input.scene, skills: input.skills, scope: "project", revision: 1 };
  });
  const action = reference(skillCatalogActions.setScene);
  for (const caller of [context("agent"), context("plugin"), context("mcp"), context("workflow"), context("user", [SKILLS_READ_PERMISSION])])
    await assert.rejects(service.invoke(caller, action, input), code("actions.forbidden"));
  await assert.rejects(service.invoke(person, action, { ...input, expected_revision: -1 }), invalid);
  assert.deepEqual(calls, []);
  await service.invoke(person, action, { ...input, project_id: "other", actor_id: "another-person" });
  assert.deepEqual(seen, [input]);
});

test("only the person with skill management permission may open the directory picker", async () => {
  const { service, calls } = serving(() => ({ status: "cancelled" }));
  const select = reference(skillImportActions.selectDirectory);
  for (const caller of [context("agent"), context("plugin"), context("mcp"), context("workflow"), context("user", [SKILLS_READ_PERMISSION])]) {
    await assert.rejects(service.invoke(caller, select, {}), code("actions.forbidden"));
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(await service.invoke(person, select, {}), { status: "cancelled" });
  assert.deepEqual(calls, ["skills.import.directory.select"]);
});

test("SKC-05: an Agent, plugin or MCP client cannot change a state or import, whatever permission it holds; the same input from the person reaches the provider", async () => {
  const { service, calls } = serving(capability => capability === "skills.settings.set" ? entry : { preview_id: "pv", package: { plugin_id: "x", installed: false }, applies_to: "both", candidates: [], installed_skills: [] });
  for (const caller of [context("agent"), context("plugin"), context("mcp")]) {
    await assert.rejects(service.invoke(caller, reference(skillCatalogActions.setState), setInput), code("actions.forbidden"));
    await assert.rejects(service.invoke(caller, reference(skillImportActions.preview), { source: { kind: "runtime", runtime_id: "codex" } }), code("actions.forbidden"));
  }
  assert.deepEqual(calls, []);
  await service.invoke(person, reference(skillCatalogActions.setState), setInput);
  await service.invoke(person, reference(skillImportActions.preview), { source: { kind: "runtime", runtime_id: "codex" } });
  assert.deepEqual(calls, ["skills.settings.set", "skills.import.preview"]);
});

test("SKC-05: settings.set changes one Skill to one of three states from the revision read; the project and the actor never come from input", async () => {
  const received: unknown[] = [];
  const { service, calls } = serving((_, input) => { received.push(input); return entry; });
  const refused: ReadonlyArray<readonly [string, unknown]> = [
    ["an unknown state", { ...setInput, state: "on" }],
    ["enabled as a boolean", { ...setInput, state: true }],
    ["an unknown scope", { ...setInput, scope: "everywhere" }],
    ["several Skills at once", { ...setInput, skill_id: undefined, skill_ids: ["a", "b"] }],
    ["an empty skill id", { ...setInput, skill_id: "" }],
  ];
  for (const [what, input] of refused) await assert.rejects(service.invoke(person, reference(skillCatalogActions.setState), input), invalid, `accepted ${what}`);
  assert.deepEqual(calls, []);
  await service.invoke(person, reference(skillCatalogActions.setState), { scope: setInput.scope, install_id: setInput.install_id, skill_id: setInput.skill_id, state: setInput.state });
  for (const state of ["off", "auto", "manual", "inherit"]) await service.invoke(person, reference(skillCatalogActions.setState), { ...setInput, state, scope: "home" });
  assert.equal(calls.length, 5);
  // A project, a scope reference or an actor named in the input is dropped (W1-b): the change reaches the owner as the declared one.
  for (const extra of [{ project_id: "other" }, { scope_ref: "other" }, { actor_id: "someone-else" }]) {
    await service.invoke(person, reference(skillCatalogActions.setState), { ...setInput, ...extra });
    assert.deepEqual(received.at(-1), setInput, JSON.stringify(extra));
  }
});

test("XD-02 SKC-05: installing and importing write no choice of the person's: import.confirm takes no state, and a state is set only by settings.set", async () => {
  const received: unknown[] = [];
  const { service, calls } = serving((_, input) => { received.push(input); return { plugin_id: "a5f19049-0356-4e8b-ba25-d621ef86903c", version: "1.0.0" }; });
  const confirm = { preview_id: "pv-1", skill_ids: ["meeting-notes"], scope: "project" };
  for (const input of [{ ...confirm, skill_ids: [] }, { ...confirm, skill_ids: ["a", "a"] }, { ...confirm, scope: "everywhere" }]) {
    await assert.rejects(service.invoke(person, reference(skillImportActions.confirm), input), invalid);
  }
  assert.deepEqual(calls, []);
  await service.invoke(person, reference(skillImportActions.confirm), confirm);
  assert.deepEqual(calls, ["skills.import.confirm"]);
  // A state, a switch or states written beside the confirmation are dropped (W1-b): the import still writes none.
  for (const extra of [{ state: "auto" }, { enable: true }, { states: { "meeting-notes": "auto" } }]) {
    await service.invoke(person, reference(skillImportActions.confirm), { ...confirm, ...extra });
    assert.deepEqual(received.at(-1), confirm, JSON.stringify(extra));
  }
  // A disabled plugin or missing resources lock the setting.
  assert.deepEqual([...SKILL_SETTINGS_LOCKED_REASONS], ["plugin_disabled", "resource_invalid"]);
  for (const reason of SKILL_SETTINGS_LOCKED_REASONS) assert.ok((SKILL_UNAVAILABLE_REASONS as readonly string[]).includes(reason));
});

test("import.preview reads from one source: a known local Runtime, or a directory granted to this project", async () => {
  const { service, calls, settled } = serving(() => ({ preview_id: "pv", package: { plugin_id: "x", installed: false }, applies_to: "both", candidates: [], installed_skills: [] }));
  const refused = [
    { source: { kind: "runtime", runtime_id: "unknown-agent" } },
    { source: { kind: "path", path: "/Users/someone/.claude/skills" } },
    { source: { kind: "runtime", runtime_id: "codex", directory_id: "d1" } },
    { source: { kind: "project_directory", directory_id: "" } },
  ];
  for (const input of refused) await assert.rejects(service.invoke(person, reference(skillImportActions.preview), input), invalid, JSON.stringify(input));
  assert.deepEqual(calls, []);
  await service.invoke(person, reference(skillImportActions.preview), { source: { kind: "project_directory", directory_id: "d1" } });
  await service.invoke(person, reference(skillImportActions.preview), { source: { kind: "runtime", runtime_id: "claude-code" } });
  assert.equal(calls.length, 2);
  // Another project named in the input is dropped (W1-b): the directory is looked up among this project's own.
  await service.invoke(person, reference(skillImportActions.preview), { source: { kind: "project_directory", directory_id: "d1" }, project_id: "other" });
  assert.equal(calls.length, 3);
  assert.equal(settled.at(-1)?.output_mismatch, undefined);
  // Preview output missing `installed_skills` is flagged as an output mismatch.
  const missingInstalled = serving(() => ({ preview_id: "pv", package: { plugin_id: "x", installed: false }, applies_to: "both", candidates: [] }));
  await missingInstalled.service.invoke(person, reference(skillImportActions.preview), { source: { kind: "runtime", runtime_id: "claude-code" } });
  assert.ok((missingInstalled.settled.at(-1)?.output_mismatch?.length ?? 0) > 0);
});

test("SKC-06: what was named in this round is not an input: a body read carries references only, so no input can claim a manual Skill was named", async () => {
  const { service, calls } = serving((_, input) => ({ results: (input as { refs: SkillSelection[] }).refs.map(item => ({ ref: item, ok: false, reason: "not_named" })) }));
  const answer = await service.invoke(agent, reference(skillCatalogActions.readBodies), { refs: [ref] }) as { results: Array<{ reason: string }> };
  assert.equal(answer.results[0]!.reason, "not_named");
  // A claim that the Skill was named, frozen or set, written beside the references, is dropped (W1-b): the answer is the same refusal.
  for (const extra of [{ named: true }, { frozen: [ref] }, { round_skills: [ref] }, { state: "auto" }]) {
    assert.deepEqual(await service.invoke(agent, reference(skillCatalogActions.readBodies), { refs: [ref], ...extra }), answer, JSON.stringify(extra));
  }
  assert.equal(calls.length, 5);
});

// Leaving `off` Skills out for an Agent or a plugin is the Host's (08-7): the input shape lets anyone ask for a state, and grants nothing by it.
test("SKC-07: one catalog for the Assistant and Coding, ordered by who a Skill was written for and filtered by state, and naming no scope of its own", async () => {
  const { service, calls } = serving(() => ({ skills: [entry] }));
  for (const input of [{}, { applies_to: "assistant" }, { applies_to: "coding" }, { states: ["auto", "manual"] }, { applies_to: "coding", states: ["manual"] }]) {
    const answer = await service.invoke(agent, reference(skillCatalogActions.list), input) as { skills: SkillCatalogEntry[] };
    assert.deepEqual(answer.skills.map(item => item.ref), [ref]);
  }
  assert.equal(calls.length, 5);
  for (const input of [{ applies_to: "both" }, { applies_to: "Designer" }, { states: [] }, { states: ["on"] }, { states: ["auto", "auto"] }]) {
    await assert.rejects(service.invoke(agent, reference(skillCatalogActions.list), input), invalid, JSON.stringify(input));
  }
  assert.equal(calls.length, 5);
  // The catalog names no scope of its own: a project or a scope in the input is dropped (W1-b), and the list is the caller's.
  for (const input of [{ project_id: "other" }, { scope: "home" }]) {
    const answer = await service.invoke(agent, reference(skillCatalogActions.list), input) as { skills: SkillCatalogEntry[] };
    assert.deepEqual(answer.skills.map(item => item.ref), [ref], JSON.stringify(input));
  }
});

test("UUID-09 a Skill identity contains its owner UUID and Skill ID alone", () => {
  const skillRef = CHARACTER_ROLE_CONTENT_SCHEMA.properties.skills.items;
  const identity = { source: { kind: "plugin", plugin_id: "4cddea9a-0357-4f5d-8ab9-f37d41f2ea30" }, skill_id: "meeting-notes" };
  assert.deepEqual(assertActionInput(skillRef, identity), identity);
  for (const extra of [{ plugin_version: "1.0.0" }, { publisher_signature: "claimed" }]) {
    assert.deepEqual(assertActionInput(skillRef, { ...identity, source: { ...identity.source, ...extra } }), identity);
  }
});

test("SKC-08: body.read takes the selected exact references at once and nothing a caller could use to move a reference", async () => {
  const { service, calls } = serving((_, input) => ({ results: (input as { refs: SkillSelection[] }).refs.map(item => ({ ref: item, ok: true, name: "会议纪要", body: "# 正文" })) }));
  const { install_id: _install, ...noInstall } = ref;
  const refused: ReadonlyArray<readonly [string, unknown]> = [
    ["no references", { refs: [] }],
    ["the same reference twice", { refs: [ref, ref] }],
    ["a bare id", { refs: ["meeting-notes"] }],
    ["a reference with no installation", { refs: [noInstall] }],
    ["a source that is not a plugin", { refs: [{ ...ref, source: { ...ref.source, kind: "system" } }] }],
    ["a single reference instead of a list", { ref }],
  ];
  for (const [what, input] of refused) await assert.rejects(service.invoke(agent, reference(skillCatalogActions.readBodies), input), invalid, `accepted ${what}`);
  assert.deepEqual(calls, []);
  const most = Array.from({ length: 23 }, (_, n) => refNo(n));
  const answer = await service.invoke(agent, reference(skillCatalogActions.readBodies), { refs: most }) as { results: Array<{ ref: SkillSelection }> };
  assert.deepEqual(answer.results.map(item => item.ref), most);
  assert.equal(calls.length, 1);
  // A project or an actor claimed on a reference is dropped (W1-b): the read is of the exact reference, in the caller's own scope.
  for (const claim of [{ project_id: "other" }, { actor_id: "someone-else" }]) {
    const read = await service.invoke(agent, reference(skillCatalogActions.readBodies), { refs: [{ ...ref, ...claim }] }) as { results: Array<{ ref: SkillSelection }> };
    assert.deepEqual(read.results.map(item => item.ref), [ref], JSON.stringify(claim));
  }
});

test("SKC-08: a reference not read is answered with its reason, item by item, never with another version's body", async () => {
  for (const reason of ["not_current", "plugin_disabled", "off", "not_named"]) {
    assert.ok((SKILL_READ_REFUSALS as readonly string[]).includes(reason), reason);
    const { service } = serving(() => ({ results: [{ ref, ok: false, reason }] }));
    await service.invoke(agent, reference(skillCatalogActions.readBodies), { refs: [ref] });
  }
  const body = "x".repeat(65_000) + "尾页";
  const success = { results: [{ ref, ok: true, name: "会议纪要", body }] };
  const long = serving(() => success);
  assert.deepEqual(await long.service.invoke(agent, reference(skillCatalogActions.readBodies), { refs: [ref] }), success);
  assert.equal(long.settled.at(-1)?.output_mismatch?.length ?? 0, 0);
  const answers: ReadonlyArray<readonly [string, unknown]> = [
    ["a refusal with a body", { results: [{ ref, ok: false, reason: "not_current", body: "# 另一个版本" }] }],
    ["a refusal with an unknown reason", { results: [{ ref, ok: false, reason: "moved" }] }],
    ["a body without its reference", { results: [{ ok: true, name: "会议纪要", body: "# 正文" }] }],
  ];
  for (const [what, answer] of answers) {
    const { service, settled } = serving(() => answer);
    assert.deepEqual(await service.invoke(agent, reference(skillCatalogActions.readBodies), { refs: [ref] }), answer);
    assert.ok((settled.at(-1)?.output_mismatch?.length ?? 0) > 0, `expected output_mismatch for ${what}`);
  }
});

test("SKC-09: a resource is named by its reference and a path under the Skill's resource folders; the catalog entry never carries the body", async () => {
  const content = { ref, path: "skills/meeting-notes/references/template.md", role: "reference", media_type: "text/markdown", bytes: 30, sha256: "a".repeat(64), encoding: "utf8", content: "## 纪要模板" };
  const { service, calls } = serving(capability => capability === "skills.catalog.list" ? { skills: [entry] } : content);
  for (const path of ["skills/meeting-notes/SKILL.md", "/etc/passwd", "skills/meeting-notes/references/../../other/SKILL.md", "skills/meeting-notes/references/./a.md",
    "skills/meeting-notes/notes/a.md", "skills/meeting-notes/references/", "skills/meeting-notes\\references\\a.md", "skills/Meeting/references/a.md", "manifest.json",
    "skills/meeting-notes/references/a\u0000.md"]) {
    await assert.rejects(service.invoke(agent, reference(skillCatalogActions.readResource), { ref, path }), invalid, JSON.stringify(path));
  }
  assert.deepEqual(calls, []);
  // Another project named in the input is dropped (W1-b): the resource is read by its reference and path only.
  assert.deepEqual(await service.invoke(agent, reference(skillCatalogActions.readResource), { ref, path: content.path, project_id: "other" }), content);
  calls.length = 0;
  for (const path of [content.path, "skills/meeting-notes/scripts/run.py", "skills/meeting-notes/assets/img/logo.png"]) {
    await service.invoke(agent, reference(skillCatalogActions.readResource), { ref, path });
  }
  for (const wrong of [{ ...content, sha256: "not-a-digest" }, { ...content, encoding: "gzip" }, { ...content, bytes: SKILL_LIMITS.fileBytes + 1 }]) {
    const { service: other, settled } = serving(() => wrong);
    assert.deepEqual(await other.invoke(agent, reference(skillCatalogActions.readResource), { ref, path: content.path }), wrong);
    assert.ok((settled.at(-1)?.output_mismatch?.length ?? 0) > 0);
  }
  // The catalog's answer is the Skills service's own and not closed (W1-b): the service builds each entry from the declared fields and writes no body.
  const { service: offAsUnavailable, settled: offSettled } = serving(() => ({ skills: [{ ...entry, state: "off", availability: { available: false, reason: "off" } }] }));
  await offAsUnavailable.invoke(person, reference(skillCatalogActions.list), {});
  assert.ok((offSettled.at(-1)?.output_mismatch?.length ?? 0) > 0);
  const { service: validScenes, settled: validSettled } = serving(() => ({ skills: [entry], scenes: [{ scene: "coding", name: "Coding", scope: "home" }, { scene: "field-notes", name: "Field Notes", scope: "project" }] }));
  await validScenes.invoke(person, reference(skillCatalogActions.list), {});
  assert.equal(validSettled.at(-1)?.output_mismatch, undefined);
  for (const invalidScene of ["assistant", "both", "common", "agent", "Bad Scene"]) {
    const { service: badScenes, settled: badSettled } = serving(() => ({ skills: [entry], scenes: [{ scene: invalidScene, name: "Bad" }] }));
    await badScenes.invoke(person, reference(skillCatalogActions.list), {});
    assert.ok((badSettled.at(-1)?.output_mismatch?.length ?? 0) > 0, invalidScene);
  }
});

test("the refusals are declared once under the skills owner, with a kind each", () => {
  const raised = [skillErrors.not_found("x", { key: "" }), skillErrors.read_refused("x", { key: "" }, { reason: "not_named" }), skillErrors.settings_locked("x", { key: "" }),
    skillErrors.resource_undeclared("x", { key: "" }), skillErrors.scope_mismatch("x", { key: "" }), skillErrors.import_preview_unknown("x", { key: "" }), skillErrors.import_skill_unknown("x", { key: "" }), skillErrors.import_source_unavailable("x", { key: "" })];
  for (const error of raised) assert.ok(error instanceof ActionError && error.code.startsWith("skills.") && error.kind, error.code);
  assert.equal(skillErrors.settings_locked("x", { key: "" }).kind, "conflict");
  assert.equal(skillErrors.read_refused("x", { key: "" }).kind, "forbidden");
});
