import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ASSISTANT_AGENT, HOST_METHOD_OWNERS, SkillCatalog, homeAgentDefinitions, preparePrompt, replyLanguage, type CatalogSkill } from "@molis-ai/molis-work-app-local-host";
import type { ActionCallContext, ActionExecutionContext, ActionSkillRound } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SkillRef } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { SKILLS_PERMISSIONS } from "@molis-ai/molis-work-contracts/services/skills";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { replyLanguageLine } from "@molis-ai/molis-work-service-prompts";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { pagesManifest } from "@molis-ai/molis-work-plugin-pages";
import { todoManifest } from "@molis-ai/molis-work-plugin-todo";
import { shelfManifest } from "@molis-ai/molis-work-module-shelf/surface";

// 127-3 (specs/prompt-governance/spec.md §3.14): a role carries the Skills it works with, and an instruction follows a Skill instead of
// copying it.

const PACK = "242f7cad-0dfb-433e-9cec-78141a7051e4";
const skillOf = (id: string, appliesTo: string): CatalogSkill => ({
  ref: { source: { kind: "plugin", plugin_id: PACK }, install_id: "install", skill_id: id },
  declaration: { skill_id: id, name: `Skill ${id}`, summary: id, description: `Does ${id}`, applies_to: appliesTo, tools: [] }, body: `Body of ${id}`,
  pack: { plugin_id: PACK, title: "Examples", publisher_label: "Example", scope: "project" }, availability: { available: true },
  assertCurrent: () => undefined });
const refOf = (skill: CatalogSkill): SkillRef => ({ source: skill.ref.source, skill_id: skill.ref.skill_id });
const agent = (round: ActionSkillRound): ActionCallContext => ({ actor_id: "assistant", project_id: "project-a", audience: "agent",
  principal: { kind: "assistant" }, permissions: [...SKILLS_PERMISSIONS], skill_round: round });

async function withHome(run: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "role-skills-"));
  try { await run(home); } finally { await rm(home, { recursive: true, force: true }); }
}

test("a role's Skills are readable whatever their applies_to or default state, and not once the person turned one off", async () => {
  await withHome(async home => {
    // Coding's own method, a Skill nobody set (off by default) and one the person turned off.
    const definitions = homeAgentDefinitions(home), [scene, idle, closed] = [skillOf("scene", "coding"), skillOf("idle", "assistant"), skillOf("closed", "assistant")];
    const catalog = new SkillCatalog({ definitions, withSkills: async (_caller, use) => use([scene, idle, closed]), resource: () => new Uint8Array() });
    // Turned off the way the person does it, in the Home: an off that equals the default state is still kept.
    closed.pack.scope = "home";
    const person = { actor_id: "person", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...SKILLS_PERMISSIONS],
      beforeEffect: async () => undefined } as unknown as ActionExecutionContext;
    await catalog.setState(person, { install_id: "install", skill_id: "closed", state: "off", scope: "home" });
    const read = async (round: ActionSkillRound) => (await catalog.readBodies(agent(round), [scene, idle, closed].map(skill => skill.ref))).results
      .map(result => result.ok ? "ok" : result.reason);
    const assembled = [scene, idle, closed].map(refOf);
    assert.deepEqual(await read({ consumer: "assistant", named: [], round: "plain", auto_chars: 10_000 }), ["not_applicable", "off", "off"]);
    assert.deepEqual(await read({ consumer: "assistant", named: [], round: "role", auto_chars: 10_000, assembled }), ["ok", "ok", "off"]);
    assert.deepEqual(await read({ consumer: "assistant", named: [], round: "no-auto", auto_chars: 10_000, auto: false, assembled }), ["not_named", "not_named", "off"],
      "a round the person asked to run without automatic Skills reads none of the role's");
    assert.deepEqual(await read({ consumer: "assistant", named: [], round: "tight", auto_chars: [..."Body of scene"].length, assembled }), ["ok", "over_limit", "off"],
      "the role's Skills share the round's text budget");
    const listed = (await catalog.list(agent({ consumer: "assistant", named: [], assembled }), { view: "model" })).skills;
    assert.deepEqual(listed.filter(entry => entry.assembled).map(entry => entry.ref.skill_id), ["scene", "idle"]);
  });
});

test("an instruction that follows a Skill sends its body after the instructions and before the reply language, refuses when it is gone, and follows only its own plugin's or the platform's", async () => {
  await withHome(async home => {
    const definitions = homeAgentDefinitions(home), owner = "c0d3c0d3-1111-4222-8333-944444444444", other = "0dd0dd00-1111-4222-8333-944444444444";
    const follows = (skill_id: string, plugin_id = owner) => ({ prompt_id: `example.${skill_id}`, kind: "instruction" as const, class: "editable" as const, reply_language: "follow" as const,
      title: { literal: "Example" }, purpose: { literal: "Example" }, body: "Do the requested thing.", skills: [{ source: { kind: "plugin" as const, plugin_id }, skill_id }] });
    definitions.register({ owner_id: other, source: { kind: "plugin", plugin_id: other, title: "Other", state: "enabled" }, roles: [], prompts: [],
      methods: [{ skill_id: "private", name: "Private", summary: "Theirs", tools: [], body: "Another plugin's method." }] });
    definitions.register({ owner_id: owner, source: { kind: "plugin", plugin_id: owner, title: "Example", state: "enabled" }, roles: [],
      prompts: [follows("method"), follows("missing"), follows("private", other), follows("project-materials", ASSISTANT_PLUGIN_ID)],
      methods: [{ skill_id: "method", name: "Method", summary: "How", tools: [], body: "---\nname: method\n---\n\nThe method." }] });
    const system = preparePrompt(home, { owner_id: owner, prompt_id: "example.method", data: "", locale: "en" }).system;
    const at = (text: string) => system.indexOf(text);
    assert.ok(at("Do the requested thing.") >= 0 && at("Do the requested thing.") < at("The method."), system);
    assert.ok(at("The method.") < at(replyLanguageLine(replyLanguage("en").name)), "the reply language stays last");
    assert.ok(!system.includes("name: method"), "the Skill's frontmatter is not sent");
    assert.throws(() => preparePrompt(home, { owner_id: owner, prompt_id: "example.missing", data: "", locale: "en" }), /missing/);
    assert.throws(() => preparePrompt(home, { owner_id: owner, prompt_id: "example.private", data: "", locale: "en" }),
      (error: { details?: { reason?: string } }) => error.details?.reason === "not_named", "another plugin's Skill is read through the catalog, never followed");
    assert.ok(preparePrompt(home, { owner_id: owner, prompt_id: "example.project-materials", data: "", locale: "en" }).system.length > "Do the requested thing.".length,
      "a platform method may be followed");
  });
});

test("every Skill a built-in role carries or a built-in instruction follows is declared by its owner", async () => {
  // The platform's own methods (the Assistant's, Shelf's) are registered by their owner; a plugin's are its Manifest `methods`.
  const owners = new Map([...HOST_METHOD_OWNERS.map(owner => [owner.owner_id, owner.methods] as const),
    ...[codingManifest, todoManifest, pagesManifest].map(manifest => [manifest.plugin_uuid, manifest.methods ?? []] as const)]
    .map(([id, methods]) => [id, new Set(methods.map(method => method.skill_id))]));
  const declared = (ref: SkillRef) => owners.get(ref.source.plugin_id)?.has(ref.skill_id) ?? false;
  const roles = [ASSISTANT_AGENT, codingManifest.agent!, todoManifest.agent!].flatMap(agent => agent.roles);
  const carried = roles.flatMap(role => role.skills ?? []);
  assert.ok(carried.length > 0);
  for (const ref of carried) assert.ok(declared(ref), `${ref.source.plugin_id}/${ref.skill_id}`);
  const followed = [codingManifest, pagesManifest, todoManifest, shelfManifest].flatMap(manifest => manifest.prompts ?? []).flatMap(prompt => prompt.skills ?? []);
  assert.ok(followed.length > 0);
  for (const ref of followed) assert.ok(declared(ref), `${ref.source.plugin_id}/${ref.skill_id}`);
  // Every Coding role reads project materials the Assistant's way, and the builder alone carries background commands.
  for (const role of codingManifest.agent!.roles) assert.ok(role.skills?.some(ref => ref.skill_id === "project-materials"), role.role_id);
  assert.deepEqual(codingManifest.agent!.roles.filter(role => role.skills?.some(ref => ref.skill_id === "background-commands")).map(role => role.role_id), ["builder"]);
});
