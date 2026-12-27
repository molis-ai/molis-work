import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile, readdir, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SkillCatalog, homeAgentDefinitions, type CatalogSkill } from "@molis-ai/molis-work-app-local-host/testing";
import { SKILLS_PERMISSIONS, skillCatalogActions, type SkillCatalogEntry, type SkillBodyReadResult } from "@molis-ai/molis-work-contracts/services/skills";
import { type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { installedPackageHost } from "./fixtures/installed-package-host.js";
import { packageAuthor } from "./fixtures/code-package.js";
import { CONTENT_PLUGIN_ID, contentBundle } from "./fixtures/content-package.js";

const action = (value: { capability_id: string }) => ({ capability_id: value.capability_id });

test("SKC-06 SKC-09: missing grants and changed declared resource bytes refuse Skill reads", { timeout: 90_000 }, async () => {
  const h = await installedPackageHost();
  try {
    const publisher = packageAuthor(); await h.install(contentBundle(publisher));
    const person = { ...h.person, permissions: [...h.person.permissions, ...SKILLS_PERMISSIONS] };
    const list = async () => (await h.client.invoke(person, action(skillCatalogActions.list), {}) as { skills: SkillCatalogEntry[] }).skills.find(row => row.pack.plugin_id === CONTENT_PLUGIN_ID)!;
    const skill = await list();
    const read = () => h.client.invoke(person, action(skillCatalogActions.readBodies), { refs: [skill.ref] }) as Promise<{ results: SkillBodyReadResult[] }>;
    const set = () => h.client.invoke(person, action(skillCatalogActions.setState), { scope: "project", install_id: skill.ref.install_id, skill_id: skill.ref.skill_id, state: "auto" });
    await assert.rejects(h.client.invoke({ ...person, permissions: [] }, action(skillCatalogActions.readBodies), { refs: [skill.ref] }), { code: "actions.forbidden" });
    await set();
    assert.equal((await read()).results[0]!.ok, true);
    // A field the action does not declare is dropped before the handler (batch 113 W1-b): naming more refs that way reads nothing more.
    assert.deepEqual(await h.client.invoke(person, action(skillCatalogActions.readBodies), { refs: [skill.ref], named: [skill.ref] }), await read());
    // SKP-11 (batch 42): a used Skill names only the entries that used it, and the listed result still meets the action's contract
    // (a contract that wanted every entry dropped all Skills from the page once one had been used).
    homeAgentDefinitions(h.home).skills.recordUse({ ref: skill.ref, name: skill.name, scope_ref: person.project_id, caller: "assistant", at: new Date().toISOString() });
    assert.deepEqual((await list()).recent_uses, { assistant: 1 });
    const bundles = async (directory: string): Promise<string[]> => (await Promise.all((await readdir(directory, { withFileTypes: true })).map(entry => entry.isDirectory() ? bundles(join(directory, entry.name)) : Promise.resolve(entry.name === "bundle.json" ? [join(directory, entry.name)] : [])))).flat();
    const file = (await bundles(join(h.home, "plugin-packages")))[0]!;
    const original = await readFile(file, "utf8"), bundle = JSON.parse(original); bundle.payload.manifest.name = "Tampered";
    await chmod(file, 0o600); await writeFile(file, JSON.stringify(bundle));
    assert.deepEqual((await read()).results[0], { ref: skill.ref, ok: false, reason: "resource_invalid" });
    await writeFile(file, original);
  } finally { await h.close(); }
});

test("SKC-12: rejected, cancelled and stale acceptance receipts record no uses; accepted history survives uninstall", async () => {
  const home = await mkdtemp(join(tmpdir(), "skill-receipt-"));
  try {
    const definitions = homeAgentDefinitions(home), controller = new AbortController();
    let current = true;
    const skill: CatalogSkill = { ref: { source: { kind: "plugin", plugin_id: "242f7cad-0dfb-433e-9cec-78141a7051e4" }, install_id: "install", skill_id: "review" },
      declaration: { skill_id: "review", name: "Review v1", summary: "Review", description: "Review a document", applies_to: "both", tools: [] }, body: "Read it", pack: { plugin_id: "242f7cad-0dfb-433e-9cec-78141a7051e4", title: "Reviews", publisher_label: "Example", scope: "project" }, availability: { available: true },
      assertCurrent: () => { if (!current) throw new Error("Installation changed"); } };
    const codingSkill: CatalogSkill = { ...skill, ref: { ...skill.ref, skill_id: "coding-review" },
      declaration: { ...skill.declaration, skill_id: "coding-review", name: "Coding Review", applies_to: "coding" }, body: "Coding body" };
    const catalog = new SkillCatalog({ definitions, withSkills: async (_caller, use) => use([skill, codingSkill]), resource: () => new Uint8Array() });
    definitions.skills.set("project-a", "install", "review", "manual", "person");
    definitions.skills.set("project-a", "install", "coding-review", "manual", "person");
    const caller: ActionExecutionContext = { actor_id: "person", project_id: "project-a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: SKILLS_PERMISSIONS,
      signal: controller.signal, beforeEffect: async () => { controller.signal.throwIfAborted(); } };
    // The round's owner records uses on the Host's own call, which carries the round (`skill_round`, specs/archive/capability-pack §2.3).
    const round: ActionExecutionContext = { ...caller, skill_round: { consumer: "assistant", named: [skill.ref] } };
    const accept = (accepted = true) => catalog.recordAcceptedUses(round, { accepted, refs: [skill.ref, skill.ref], run_ref: "run-1" });
    await accept(false); assert.deepEqual(definitions.skills.uses("install", "review"), []);
    await catalog.recordAcceptedUses(caller, { accepted: true, refs: [skill.ref] }); assert.deepEqual(definitions.skills.uses("install", "review"), [], "no trusted round selection");
    current = false; await accept(); assert.deepEqual(definitions.skills.uses("install", "review"), []);
    current = true; await accept(); assert.equal(definitions.skills.uses("install", "review").length, 1, "one receipt does not duplicate a repeated reference");
    assert.equal((await catalog.list(caller, {})).skills[0]?.last_used?.run_ref, "run-1");
    // SKP-11 (batch 42): the person sees how often each entry really used it, from the uses the rounds recorded.
    await catalog.recordAcceptedUses({ ...caller, skill_round: { consumer: "coding", named: [skill.ref] } }, { accepted: true, refs: [skill.ref], run_ref: "run-2" });
    assert.deepEqual((await catalog.list(caller, {})).skills[0]?.recent_uses, { assistant: 1, coding: 1 });
    // The person's protected preview names one Skill to read, frozen by the Host as that read's named list (without a round consumer):
    // any manual Skill opens for the person in one snapshot, and no use is recorded.
    const pageRead = await catalog.readBodies({ ...caller, skill_round: { named: [codingSkill.ref] } }, [codingSkill.ref]);
    assert.equal(pageRead.results[0]!.ok, true, "the page view may show a coding-only manual Skill it named without a round consumer");
    assert.equal((await catalog.readBodies({ ...caller, audience: "agent", skill_round: { named: [codingSkill.ref] } }, [codingSkill.ref])).results[0]!.ok, true,
      "who a Skill was written for keeps no named read from it");
    assert.equal((await catalog.readBodies(caller, [skill.ref])).results[0]!.ok, false, "without the Host's named list a manual Skill stays closed");
    await catalog.recordAcceptedUses({ ...caller, skill_round: { named: [skill.ref] } }, { accepted: true, refs: [skill.ref], run_ref: "page" });
    assert.equal(definitions.skills.uses("install", "review").length, 2, "a page view without a round consumer records no use");
    controller.abort(); await assert.rejects(accept(), { name: "AbortError" }); assert.equal(definitions.skills.uses("install", "review").length, 2);
    definitions.skills.forget("project-a", "install");
    assert.equal(definitions.skills.uses("install", "review")[0]?.name, "Review v1");
  } finally { await rm(home, { recursive: true, force: true }); }
});

// The person's decision, 2026-12-23 「装上就自动用」: installed is in use for every AI; only what the person set closes a Skill.
test("S-skill-catalog: an installed Skill is read by every AI until the person turns it off", { timeout: 90_000 }, async () => {
  const h = await installedPackageHost();
  try {
    await h.install(contentBundle(packageAuthor(), { skills: [{ id: "for-assistant", applies_to: "assistant", body: "Written for the Assistant." }, { id: "for-coding", applies_to: "coding", body: "Written for Coding." }] }));
    const person = { ...h.person, permissions: [...h.person.permissions, ...SKILLS_PERMISSIONS] };
    const listed = (await h.client.invoke(person, action(skillCatalogActions.list), {}) as { skills: SkillCatalogEntry[] }).skills.filter(row => row.pack.plugin_id === CONTENT_PLUGIN_ID);
    assert.deepEqual(listed.map(row => [row.ref.skill_id, row.state, row.settings_revision]), [["for-assistant", "auto", 0], ["for-coding", "auto", 0]], "in use, and nobody set it");
    const refs = listed.map(row => row.ref);
    const read = async (consumer: string) => (await h.client.invoke({ ...person, skill_round: { consumer, named: [], round: `${consumer}-${Math.random()}`, auto_chars: 10_000 } }, action(skillCatalogActions.readBodies), { refs }) as { results: SkillBodyReadResult[] })
      .results.map(row => row.ok ? "ok" : row.reason);
    for (const consumer of ["assistant", "coding", "agent"]) assert.deepEqual(await read(consumer), ["ok", "ok"], consumer);
    const set = (ref: typeof refs[number], state: "off" | "manual") => h.client.invoke(person, action(skillCatalogActions.setState), { scope: "project", install_id: ref.install_id, skill_id: ref.skill_id, state });
    await set(refs[0]!, "off"); await set(refs[1]!, "manual");
    for (const consumer of ["assistant", "coding", "agent"]) assert.deepEqual(await read(consumer), ["off", "not_named"], consumer);
    // Reading one takes the permission it always took.
    await assert.rejects(h.client.invoke({ ...person, permissions: [], skill_round: { consumer: "coding", named: refs } }, action(skillCatalogActions.readBodies), { refs }), { code: "actions.forbidden" });
  } finally { await h.close(); }
});
