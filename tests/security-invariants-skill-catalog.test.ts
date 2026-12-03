import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile, readdir, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalHost, SkillCatalog, homeAgentDefinitions, type CatalogSkill } from "@molis-ai/molis-work-app-local-host";
import { SKILLS_PERMISSIONS, skillCatalogActions, type SkillCatalogEntry, type SkillBodyReadResult } from "@molis-ai/molis-work-contracts/services/skills";
import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { installedPackageHost } from "./fixtures/signed-package-host.js";
import { newPublisher } from "./fixtures/sandbox-package.js";
import { CONTENT_PLUGIN_ID, MEETING_NOTES, signedContentPackage } from "./fixtures/content-package.js";

const action = (value: { capability_id: string; version: number }) => ({ capability_id: value.capability_id, version: value.version });

test("SKC-06 SKC-08 SKC-09: missing grants, revoked publisher and changed signed bytes refuse Skill reads", { timeout: 90_000 }, async () => {
  const h = await installedPackageHost();
  try {
    const publisher = newPublisher(); await h.install(signedContentPackage(publisher));
    const person = { ...h.person, permissions: [...h.person.permissions, ...SKILLS_PERMISSIONS] };
    const list = async () => (await h.client.invoke(person, action(skillCatalogActions.list), {}) as { skills: SkillCatalogEntry[] }).skills.find(row => row.pack.plugin_id === CONTENT_PLUGIN_ID)!;
    const skill = await list();
    const read = () => h.client.invoke(person, action(skillCatalogActions.readBodies), { refs: [skill.ref] }) as Promise<{ results: SkillBodyReadResult[] }>;
    const set = () => h.client.invoke(person, action(skillCatalogActions.setState), { scope: "project", install_id: skill.ref.install_id, skill_id: skill.ref.skill_id, state: "auto", expected_revision: 0 });
    await assert.rejects(h.client.invoke({ ...person, permissions: [] }, action(skillCatalogActions.readBodies), { refs: [skill.ref] }));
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
    h.ledger.revokePublisher(skill.ref.source.publisher_signature, new Date().toISOString());
    const refused = (await read()).results[0]!;
    assert.equal(refused.ok, false); if (!refused.ok) assert.equal(refused.reason, "publisher_revoked");
    await assert.rejects(set(), { code: "skills.settings_locked" });
  } finally { await h.close(); }
});

for (const kind of ["body", "resource"] as const) test(`S-skill-catalog SKC-08 SKC-09: an in-flight ${kind} read refuses a publisher revoked during action inspection`, { timeout: 90_000 }, async t => {
  const h = await installedPackageHost();
  try {
    const publisher = newPublisher();
    await h.install(signedContentPackage(publisher));
    const person = { ...h.person, permissions: [...h.person.permissions, ...SKILLS_PERMISSIONS] }, client = h.client;
    const listed = await client.invoke(person, action(skillCatalogActions.list), {}) as { skills: SkillCatalogEntry[] };
    const skill = listed.skills.find(row => row.pack.plugin_id === CONTENT_PLUGIN_ID && row.ref.skill_id === MEETING_NOTES.id);
    assert.ok(skill);
    await client.invoke(person, action(skillCatalogActions.setState), { scope: "project", install_id: skill.ref.install_id,
      skill_id: skill.ref.skill_id, state: "auto", expected_revision: 0 });

    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const inspect = LocalHost.prototype.inspectActions;
    const held = t.mock.method(LocalHost.prototype, "inspectActions", async function (this: LocalHost<unknown>, ...args: Parameters<typeof inspect>) {
      const directory = await inspect.apply(this, args);
      const [caller, reference] = args;
      // The action handler carries its execution guard. Earlier transport and Runtime preparation inspections do not.
      if ("beforeEffect" in caller && caller.actor_id === person.actor_id && reference?.project_id === person.project_id) {
        entered.resolve();
        await release.promise;
      }
      return directory;
    });
    const pending = kind === "body"
      ? client.invoke(person, action(skillCatalogActions.readBodies), { refs: [skill.ref] })
      : client.invoke(person, action(skillCatalogActions.readResource), { ref: skill.ref, path: "skills/meeting-notes/references/template.md" });
    try {
      await Promise.race([entered.promise, pending.then(() => assert.fail("the read answered before its directory wait"))]);
      // The real revocation updates the pin while the old installation is still present. No project refresh intervenes.
      assert.ok(h.service().revokePublisher(publisher.identity).revoked_at);
      release.resolve();
      if (kind === "body") assert.deepEqual(await pending, { results: [{ ref: skill.ref, ok: false, reason: "publisher_revoked" }] });
      else await assert.rejects(pending, error => error instanceof ActionError && error.code === "skills.read_refused" && error.details?.reason === "publisher_revoked");
    } finally {
      release.resolve();
      await pending.catch(() => undefined);
      held.mock.restore();
    }
  } finally { await h.close(); }
});

test("SKC-12: rejected, cancelled and stale acceptance receipts record no uses; accepted history survives uninstall", async () => {
  const home = await mkdtemp(join(tmpdir(), "skill-receipt-"));
  try {
    const definitions = homeAgentDefinitions(home), controller = new AbortController();
    let current = true;
    const skill: CatalogSkill = { ref: { source: { kind: "plugin", plugin_id: "242f7cad-0dfb-433e-9cec-78141a7051e4", plugin_version: "1.0.0", publisher_signature: "signature" }, install_id: "install", installation_generation: "generation-1", skill_id: "review", version: 1 },
      declaration: { skill_id: "review", version: 1, name: "Review v1", summary: "Review", description: "Review a document", applies_to: "both", tools: [] }, body: "Read it", pack: { plugin_id: "242f7cad-0dfb-433e-9cec-78141a7051e4", title: "Reviews", version: "1.0.0", publisher_label: "Example", trust: "pinned", scope: "project" }, availability: { available: true },
      assertCurrent: () => { if (!current) throw new Error("Installation changed"); }, assertPublisher: () => undefined };
    const codingSkill: CatalogSkill = { ...skill, ref: { ...skill.ref, skill_id: "coding-review" },
      declaration: { ...skill.declaration, skill_id: "coding-review", name: "Coding Review", applies_to: "coding" }, body: "Coding body" };
    const catalog = new SkillCatalog({ definitions, withSkills: async (_caller, use) => use([skill, codingSkill]), resource: () => new Uint8Array(), publishers: () => new Map() });
    definitions.skills.set("project-a", "install", "review", "manual", 0, "person");
    definitions.skills.set("project-a", "install", "coding-review", "manual", 0, "person");
    const caller: ActionExecutionContext = { actor_id: "person", project_id: "project-a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: SKILLS_PERMISSIONS,
      signal: controller.signal, beforeEffect: async () => { controller.signal.throwIfAborted(); } };
    // The round's owner records uses on the Host's own call, which carries the round (`skill_round`, specs/capability-pack §2.3).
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
    // any manual Skill opens for the person in one snapshot, non-user callers without a consumer remain restricted, and no use is recorded.
    const pageRead = await catalog.readBodies({ ...caller, skill_round: { named: [codingSkill.ref] } }, [codingSkill.ref]);
    assert.equal(pageRead.results[0]!.ok, true, "the page view may show a coding-only manual Skill it named without a round consumer");
    assert.deepEqual((await catalog.readBodies({ ...caller, audience: "agent", skill_round: { named: [codingSkill.ref] } }, [codingSkill.ref])).results[0],
      { ref: codingSkill.ref, ok: false, reason: "not_applicable" }, "an agent caller without a consumer cannot read a coding-only Skill");
    assert.equal((await catalog.readBodies(caller, [skill.ref])).results[0]!.ok, false, "without the Host's named list a manual Skill stays closed");
    await catalog.recordAcceptedUses({ ...caller, skill_round: { named: [skill.ref] } }, { accepted: true, refs: [skill.ref], run_ref: "page" });
    assert.equal(definitions.skills.uses("install", "review").length, 2, "a page view without a round consumer records no use");
    controller.abort(); await assert.rejects(accept()); assert.equal(definitions.skills.uses("install", "review").length, 2);
    definitions.skills.forget("project-a", "install");
    assert.equal(definitions.skills.uses("install", "review")[0]?.name, "Review v1");
    assert.equal(definitions.skills.uses("install", "review")[0]?.ref.version, 1);
  } finally { await rm(home, { recursive: true, force: true }); }
});
