import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { SKILLS_PERMISSIONS, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { SkillCatalog, homeAgentDefinitions, type CatalogSkill } from "@molis-ai/molis-work-app-local-host/testing";
import { installedPackageHost } from "./fixtures/installed-package-host.js";

test("SDIR-07 a scene is a scoped choice, separate from recommendations and the person's activation settings", async t => {
  const home = await mkdtemp(join(tmpdir(), "skill-scenes-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const definitions = homeAgentDefinitions(home);
  const plugin = "39118601-276f-43fe-84ee-2dbb379fd92b";
  const source = { kind: "plugin" as const, plugin_id: plugin };
  const review = { source, skill_id: "review" }, write = { source, skill_id: "write" };
  const entries = [review, write].map((ref, i): CatalogSkill => ({
    ref: { ...ref, install_id: "example" }, declaration: { skill_id: ref.skill_id, name: ref.skill_id, description: "Review a document", summary: "Review", tools: [], applies_to: "assistant" },
    default_state: "manual", body: "Review this draft.", availability: { available: true }, assertCurrent() {},
    pack: { plugin_id: plugin, title: "Examples", publisher_label: "Example", scope: i ? "project" : "home" },
  }));
  const scenes = new Map([["editing", { name: "Editing", scope: "project" as const, summary: "Edit" }]]);
  const catalog = new SkillCatalog({ definitions, withSkills: async (_caller, use) => use(entries, scenes), resource: () => { throw new Error("unused"); } });
  const user = (project_id: string | null): ActionExecutionContext => ({ actor_id: "person", project_id, audience: "user", permissions: [...SKILLS_PERMISSIONS],
    principal: { kind: "human", entry: "workbench" }, beforeEffect: async () => {} });
  const global = user(null), local = user("alpha");
  const initial = { scene: "assistant", expected_revision: 0, skills: [review] };
  await assert.rejects(catalog.setScene(global, { ...initial, scene: "editing" }), { code: "skills.scope_mismatch" });
  await assert.rejects(catalog.setScene(global, { ...initial, skills: [write] }), { code: "skills.not_found" });
  await assert.rejects(catalog.setScene(local, { ...initial, skills: [review, review] }), { code: "actions.reference_invalid" });
  await assert.rejects(catalog.setScene({ ...local, assert_authority_current: () => { throw new Error("revoked"); } }, initial), /revoked/);
  const homeChoice = await catalog.setScene(global, initial);
  const selected = (space = "alpha", scene = "assistant") => definitions.skills.scene(space, scene);
  assert.deepEqual(selected(), homeChoice);
  const override = await catalog.setScene(local, { ...initial, skills: [], expected_revision: homeChoice.revision });
  assert.deepEqual(selected().skills, []);
  assert.deepEqual(selected("beta").skills, [review]);
  await assert.rejects(catalog.setScene(local, { ...initial, expected_revision: homeChoice.revision }), { code: "skills.settings_locked" });
  await catalog.setScene(local, { scene: initial.scene, expected_revision: override.revision, skills: "inherit" });
  assert.deepEqual(selected(), homeChoice);
  await catalog.setScene(local, { ...initial, scene: "editing", skills: [review, write] });
  const assembled = selected("alpha", "editing").skills;
  assert.deepEqual(assembled, [review, write]);
  assert.deepEqual(selected("beta", "editing").skills, []);
  assert.equal((await catalog.list(local, {})).skills[0]!.state, "manual");
  const read = async (auto?: false) => (await catalog.readBodies({ ...local, audience: "agent",
    skill_round: { consumer: "editing", named: [], assembled, auto } }, entries.map(row => row.ref))).results.map(row => row.ok ? row.body : row.reason);
  assert.deepEqual(await read(), ["Review this draft.", "Review this draft."]);
  assert.deepEqual(await read(false), ["not_named", "not_named"]);
  await catalog.setState(local, { state: "off", skill_id: "review", install_id: "example", scope: "project" });
  assert.deepEqual(await read(), ["off", "Review this draft."]);
  assert.deepEqual(selected().skills, [review]);
});

test("SDIR-07 the scene editor uses the person's existing manage permission", async t => {
  const host = await installedPackageHost();
  t.after(() => host.close());
  const action = { capability_id: skillCatalogActions.setScene.capability_id };
  const input = { scene: "assistant", skills: [], expected_revision: 0 };
  await assert.rejects(host.client.invoke({ ...host.person, permissions: [] }, action, input), { code: "actions.forbidden" });
  await host.client.invoke({ ...host.person, permissions: [...host.person.permissions, ...SKILLS_PERMISSIONS] }, action, input);
  assert.equal(homeAgentDefinitions(host.home).skills.scene(host.person.project_id, "assistant").scope, "project");
});
