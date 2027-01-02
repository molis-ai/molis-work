import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { SKILLS_PERMISSIONS, skillCatalogActions, type SkillBodyReadResult, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { completeContentPackagePayload, parseContentPackage, skillDeclarationFromFrontmatter, skillFromFolder, stripSkillFrontmatter } from "@molis-ai/molis-work-plugin-sdk";
import { fixedUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { contentDraftFromFolder, readBundledPackOptions } from "@molis-ai/molis-work-plugin-cli";
import { SHELF_BUTTONS } from "@molis-ai/molis-work-module-shelf";
import { createShelfPart, SHELF_PLUGIN_ID, shelfManifest } from "@molis-ai/molis-work-module-shelf/surface";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { DEMO_PROJECT_ID, homeAgentDefinitions, molisWorkHostProjectReference, preparePrompt, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { caller, installedPackageHost, sandboxTimeout } from "./fixtures/installed-package-host.js";

// Batch 41, 41-2 (用户 2026-11-14 定, specs/prologue-strategies/skill.md §10): the planning and breakdown methods are a Skill pack
// that comes with the system — `plugins/content/planning-methods`, whose pack-content.json writes `system` — not a library of the
// Goals plugin. Every Home has its Skills in the catalog with no install, each `auto` until the person changes it; switching one off
// is kept. Only the UI directory varies with locale. Readers always get the declared file.

const root = fileURLToPath(new URL("..", import.meta.url));
const PACK = join(root, "plugins/content/planning-methods");
const PLUGIN_ID = "475194e3-663f-4855-87af-a64ff4b4b3d0";
const ref = (action: { capability_id: string }) => ({ capability_id: action.capability_id });
const publisher = { publisher_id: "molis-work" };

test("SKL-41-2 planning skills all ship one declared document to the assistant", async () => {
  const folders = readdirSync(join(PACK, "skills")).sort();
  assert.ok(folders.length > 0);
  const draft = await contentDraftFromFolder(join(PACK, "skills"), await readBundledPackOptions(PACK));
  const { manifest, skills } = parseContentPackage(completeContentPackagePayload(draft, publisher));
  assert.deepEqual(skills.map(item => item.skill_id).sort(), folders);
  for (const { skill_id, body } of skills) {
    const original = readFileSync(join(PACK, "skills", skill_id, "SKILL.md"), "utf8");
    const method = skillDeclarationFromFrontmatter(original);
    assert.equal(method.skill_id, skill_id);
    assert.equal(method.applies_to, "assistant");
    assert.deepEqual(manifest.methods!.find(item => item.skill_id === skill_id), method);
    assert.equal(body, original);
    assert.doesNotMatch(body, /## (事件类型|事件字段|默认要求|Event types|Event fields|Default requirements)/, skill_id);
  }
});

test("SKL-41-2 packaging refuses secondary bodies at folder, manifest and package boundaries", async () => {
  const draft = await contentDraftFromFolder(join(PACK, "skills"), await readBundledPackOptions(PACK));
  const methods = draft.manifest.methods as Array<{ skill_id: string }>;
  const original = readFileSync(join(PACK, "skills", methods[0]!.skill_id, "SKILL.md"));
  const extra = { path: `skills/${methods[0]!.skill_id}/SKILL.en.md`, content_base64: original.toString("base64") };
  const invalid = { code: "plugin.declaration_invalid" };
  assert.throws(() => skillFromFolder(new Map([["SKILL.md", original], ["SKILL.en.md", original]])), invalid);
  assert.throws(() => completeContentPackagePayload({ ...draft, manifest: { ...draft.manifest,
    methods: methods.map((method, index) => index ? method : { ...method, locales: ["en"] }) } }, publisher), invalid);
  assert.throws(() => completeContentPackagePayload({ ...draft, files: [...draft.files, extra] }, publisher), invalid);
});

test("PRM-17 writing, commit drafts and Skill editing each send the named Agent method exactly once", sandboxTimeout, async t => {
  const h = await installedPackageHost();
  t.after(() => h.close());
  const person = { ...h.person, permissions: SKILLS_PERMISSIONS };
  const { skills } = await h.client.invoke(person, ref(skillCatalogActions.list), {}) as { skills: SkillCatalogEntry[] };
  for (const [pluginId, skillId, consumer, prompts] of [
    [PAGES_PLUGIN_ID, "pages-writing", "assistant", ["pages.writing-assistant"]],
    [CODING_PLUGIN_ID, "commit-messages", "coding", ["coding.commit-draft"]],
    [ASSISTANT_PLUGIN_ID, "skill-authoring", "assistant", ["skills.draft", "skills.revise"]],
  ] as const) {
    const entry = skills.find(item => item.pack.plugin_id === pluginId && item.ref.skill_id === skillId);
    assert.ok(entry, skillId);
    const refs = [entry.ref];
    const agent = { ...person, audience: "agent" as const, skill_round: { consumer, named: refs } };
    const read = () => h.client.invoke(agent, ref(skillCatalogActions.readBodies), { refs }) as Promise<{ results: SkillBodyReadResult[] }>;
    const platform = pluginId === ASSISTANT_PLUGIN_ID;
    if (!platform) {
      const set = (state: "off" | "manual") => h.client.invoke(person, ref(skillCatalogActions.setState),
        { scope: "project", install_id: entry.ref.install_id, skill_id: skillId, state });
      await set("off");
      assert.deepEqual((await read()).results, [{ ref: entry.ref, ok: false, reason: "off" }]);
      await set("manual");
    }
    const { results } = await read();
    assert.deepEqual(results.map(result => result.ref), refs);
    const result = results[0]!;
    assert.ok(result.ok, skillId);
    const body = stripSkillFrontmatter(result.body).trim();
    assert.ok(body, skillId);

    // Resolve plugin instructions from this installation, and the Skill editor from the Host's own register.
    const registration = platform ? undefined : homeAgentDefinitions(h.home).installation(pluginId, entry.ref.install_id);
    if (!platform) assert.ok(registration, skillId);
    for (const prompt_id of prompts) {
      const request = preparePrompt(h.home, { owner_id: platform ? "system:skills" : pluginId, prompt_id, data: "", locale: "en",
        declared: registration?.prompts, declared_methods: registration?.methods });
      assert.equal(request.instructionParts().filter(part => part.body === body).length, 1, prompt_id);
      assert.equal(request.system.split(body).length, 2, prompt_id);
    }
  }
});

test("SKL-41-2 a new Home lists system Skills without installation, localizes their names and honors each pack's default state", sandboxTimeout, async t => {
  const base = await mkdtemp(join(tmpdir(), "molis-work-system-skills-")), home = join(base, "home");
  await mkdir(home);
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const databasePath = join(home, "project.sqlite"); seedDemoBoard(databasePath);
  try {
    const client = host.actionClient(molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID }));
    const person = { ...caller, permissions: SKILLS_PERMISSIONS, user_action: { source: "management" as const, conversation_ref: "41-2:skills", message_ref: "41-2:set" } };
    const ours = async (locale: string, pluginId = PLUGIN_ID) => (await client.invoke({ ...person, locale }, ref(skillCatalogActions.list), {}) as { skills: SkillCatalogEntry[] }).skills.filter(skill => skill.pack.plugin_id === pluginId);
    const expectedCount = readdirSync(join(PACK, "skills")).length;
    const zh = await ours("zh"), en = await ours("en");
    assert.equal(zh.length, expectedCount);
    assert.equal(en.length, expectedCount);
    const expectedDefault = (skillId: string) => skillId.startsWith("industry-") || skillId.startsWith("overlay-") ? "manual" : "auto";
    assert.ok(zh.every(skill => skill.state === expectedDefault(skill.ref.skill_id) && skill.settings_revision === 0 && skill.pack.plugin_id === PLUGIN_ID && !skill.pack.authored_here && skill.availability.available && skill.applies_to === "assistant" && !skill.enabled));
    const pick = (list: SkillCatalogEntry[]) => list.find(skill => skill.ref.skill_id === "work-analyze-decide")!;
    assert.deepEqual([pick(zh).pack.title, pick(zh).name, pick(en).pack.title, pick(en).name], ["规划与拆解", "分析与决策", "Planning and breakdown", "Analyze and decide"]);
    const body = async (locale: string) => ((await client.invoke({ ...person, locale }, ref(skillCatalogActions.readBodies), { refs: [pick(zh).ref] }) as { results: SkillBodyReadResult[] }).results[0]!);
    const text = (result: SkillBodyReadResult) => result.ok ? result.body : assert.fail(`refused: ${result.reason}`);
    const ja = await ours("ja");
    assert.notEqual(pick(ja).name, pick(en).name);
    for (const locale of ["zh", "en", "ja"]) {
      const { skills } = await client.invoke({ ...person, locale }, ref(skillCatalogActions.list), { view: "model" }) as { skills: SkillCatalogEntry[] };
      const model = skills.filter(s => s.pack.plugin_id === PLUGIN_ID);
      assert.deepEqual(model.map(row => row.ref), zh.map(row => row.ref));
      const { results } = await client.invoke({ ...person, locale }, ref(skillCatalogActions.readBodies), { refs: model.map(s => s.ref) }) as { results: SkillBodyReadResult[] };
      const namedResults = (await client.invoke({ ...person, locale, audience: "agent" as const, skill_round: { consumer: "assistant" as const, named: model.map(s => s.ref) } },
        ref(skillCatalogActions.readBodies), { refs: model.map(s => s.ref) }) as { results: SkillBodyReadResult[] }).results;
      assert.equal(results.length, model.length);
      assert.equal(namedResults.length, model.length);
      for (const [index, skill] of model.entries()) {
        const original = readFileSync(join(PACK, "skills", skill.ref.skill_id, "SKILL.md"), "utf8");
        const method = skillDeclarationFromFrontmatter(original);
        assert.deepEqual([skill.name, skill.description, skill.when_to_use, skill.when_not_to_use, skill.argument_hint],
          [method.name, method.description, method.when_to_use, method.when_not_to_use, method.argument_hint]);
        if (expectedDefault(skill.ref.skill_id) === "manual") {
          assert.deepEqual(results[index], { ref: skill.ref, ok: false, reason: "not_named" });
        } else {
          assert.equal(text(results[index]!), original);
        }
        assert.equal(text(namedResults[index]!), original);
      }
    }

    const agent = { ...person, audience: "agent" as const, skill_round: { consumer: "assistant" as const, named: [] } };
    await t.test("Shelf buttons and a named Agent read the same six material recipes", async () => {
      // Shelf's own methods, which the Host lists as its content (no pack, no installation).
      const directory = join(root, "modules/shelf"), pluginId = SHELF_PLUGIN_ID;
      const skills = await ours("en", pluginId);
      const refs = skills.map(skill => skill.ref);
      const ids = ["combine", "extract-structure", "redact", "summarize", "to-markdown", "translate"];
      assert.deepEqual(refs.map(item => item.skill_id).sort(), ids);
      assert.ok(skills.every(skill => skill.state === "manual" && skill.applies_to === "both"));
      for (const locale of ["zh", "en", "ja"]) {
        const { messages } = JSON.parse(readFileSync(join(directory, "locales", locale + ".json"), "utf8"));
        const entries = await ours(locale, pluginId);
        assert.equal(entries.length, ids.length);
        for (const entry of entries) {
          const prefix = "shelf.skill." + entry.ref.skill_id;
          const owner = shelfManifest.name_text!;
          assert.equal(entry.pack.title, "key" in owner ? messages[owner.key] : owner.literal);
          assert.deepEqual([entry.name, entry.description, entry.when_to_use, entry.when_not_to_use],
            [messages[prefix + ".name"], messages[prefix + ".description"], messages[prefix + ".when-to-use"], messages[prefix + ".when-not-to-use"]]);
        }
      }
      const { manifest, prompt_bodies } = createShelfPart();
      assert.deepEqual(SHELF_BUTTONS.filter(button => button.requires_agent).map(button => button.skill.skill_id).sort(), ids);
      assert.equal(SHELF_BUTTONS.length, ids.length + 1);
      for (const button of SHELF_BUTTONS) {
        if (button.recipe === "extract_text") {
          assert.equal(button.skill, null);
          assert.deepEqual(button.instructions, []);
          assert.equal(button.needs_network, false);
          continue;
        }
        const skill = refs.find(item => item.skill_id === button.skill.skill_id);
        assert.ok(skill);
        assert.deepEqual(button.skill, { source: skill.source, skill_id: skill.skill_id });
        assert.ok(button.choices.some(choice => choice.id === button.default_choice));
        for (const { id } of button.choices) {
          const selected: readonly { prompt_id: string }[] = button.instructions.filter(entry => !entry.options || entry.options.includes(id));
          assert.equal(selected.length, 1, `${button.recipe}/${id}`);
          const prompt = manifest.prompts!.find(entry => entry.prompt_id === selected[0]!.prompt_id);
          assert.ok(prompt && prompt_bodies![prompt.prompt_id]?.trim());
          assert.deepEqual(prompt.skills, [button.skill]);
          assert.equal(prompt.class, "internal", "what a recipe does is edited as a whole in Settings > Shelf");
        }
      }
      const named = { ...agent, skill_round: { ...agent.skill_round, named: refs } };
      const { results } = await client.invoke(named, ref(skillCatalogActions.readBodies), { refs }) as { results: SkillBodyReadResult[] };
      assert.deepEqual(results.map(result => result.ref), refs);
      for (const result of results) {
        assert.equal(text(result).trimEnd(), readFileSync(join(directory, "methods", result.ref.skill_id + ".md"), "utf8").trimEnd());
      }
    });
    await t.test("the assistant reads the ten declared plugin development chapters by name, without maintainer or Prologue material", async () => {
      const directory = join(root, "plugins/content/plugin-development");
      const { pluginId } = await readBundledPackOptions(directory);
      const declared: { name: string; source: string }[] = JSON.parse(readFileSync(join(directory, "skill-sources.json"), "utf8"));
      const sources = new Set(declared.map(item => item.source));
      assert.equal(declared.length, 10);
      assert.equal(sources.size, declared.length);
      assert.ok(!sources.has("skills/molis-plugin-dev/host.md"));
      assert.ok([...sources].every(path => !path.startsWith("skills/molis-prologue-ai/")));

      const skills = await ours("en", pluginId);
      const refs = skills.map(skill => skill.ref);
      assert.deepEqual(refs.map(item => item.skill_id).sort(), declared.map(item => item.name).sort());
      assert.ok(skills.every(skill => skill.applies_to === "assistant" && skill.state === "manual" && !skill.resources.length));
      const unnamed = await client.invoke(agent, ref(skillCatalogActions.readBodies), { refs }) as { results: SkillBodyReadResult[] };
      assert.deepEqual(unnamed.results, refs.map(ref => ({ ref, ok: false, reason: "not_named" })));
      const named = { ...agent, skill_round: { ...agent.skill_round, named: refs } };
      const { results } = await client.invoke(named, ref(skillCatalogActions.readBodies), { refs }) as { results: SkillBodyReadResult[] };
      assert.deepEqual(results.map(result => result.ref), refs);
      for (const result of results) {
        const { source, ...fields } = declared.find(item => item.name === result.ref.skill_id)!;
        const markdown = text(result);
        assert.partialDeepStrictEqual(skillDeclarationFromFrontmatter(markdown), fields);
        // The pack ships without the repository: its links keep only their words, or name the pack's Skill they point to.
        const words = (body: string) => body.replace(/\[([^\]]+)\]\([^)\s]+\)/g, "$1").replace(/ \(Skill `[a-z0-9-]+`\)/g, "");
        const shipped = stripSkillFrontmatter(markdown);
        assert.ok(![...shipped.matchAll(/\]\(([^)\s]+)\)/g)].some(([, target]) => !/^(?:[a-z]+:|#)/i.test(target!)), `${source}: no repository link`);
        const original = stripSkillFrontmatter(readFileSync(join(root, source), "utf8"));
        const appendix = original.indexOf("## In this repository");
        const publicText = appendix < 0 ? original : original.slice(0, appendix).replace(/<!-- end-public-skill -->\s*$/u, "").trimEnd() + "\n";
        assert.equal(words(shipped), words(publicText), source);
        assert.ok(!shipped.includes("<!-- end-public-skill -->") && !shipped.includes("## In this repository"), source);
        for (const internal of ["plugins/native/", "plugins/official-integrations/", "pnpm t1", "scripts/run-tests.mjs", "@molis-ai/molis-work-test-kit", "createIsolatedPluginHarness"]) {
          assert.ok(!shipped.includes(internal), `${source} ships a contributor-only reference to ${internal}`);
        }
      }
    });

    await t.test("daily reports and picking up work are ready to use, and show what they rely on", async () => {
      const directory = join(root, "plugins/content/daily-work");
      const { pluginId } = await readBundledPackOptions(directory);
      const ids = ["resume-work", "work-report"];
      for (const locale of ["zh", "en", "ja"]) {
        const { messages } = JSON.parse(readFileSync(join(directory, "locales", locale + ".json"), "utf8"));
        const skills = await ours(locale, pluginId);
        assert.deepEqual(skills.map(skill => skill.ref.skill_id).sort(), ids);
        for (const skill of skills) {
          const words = "daily-work.skill." + skill.ref.skill_id;
          assert.equal(skill.pack.title, messages["daily-work.directory.name"]);
          assert.deepEqual([skill.name, skill.description, skill.when_to_use, skill.when_not_to_use, skill.argument_hint],
            ["name", "description", "when-to-use", "when-not-to-use", "argument-hint"].map(field => fixedUiText(messages[`${words}.${field}`], locale)));
          assert.deepEqual([skill.state, skill.applies_to, skill.availability.available], ["auto", "assistant", true], "in use from the first start, with nothing to install");
          const { tools } = skillDeclarationFromFrontmatter(readFileSync(join(directory, "skills", skill.ref.skill_id, "SKILL.md"), "utf8"));
          assert.ok(tools.length);
          assert.deepEqual(skill.tools, tools, "the person sees every tool the Skill says it uses");
        }
      }
      // An Agent nobody named a Skill to reads both, whole.
      const refs = (await ours("en", pluginId)).map(skill => skill.ref);
      const { results } = await client.invoke(agent, ref(skillCatalogActions.readBodies), { refs }) as { results: SkillBodyReadResult[] };
      assert.deepEqual(results.map(text), refs.map(item => readFileSync(join(directory, "skills", item.skill_id, "SKILL.md"), "utf8")));
    });

    await t.test("117-5 proactive help: one Skill for each kind of thing the Assistant may say by itself", async () => {
      const directory = join(root, "plugins/content/proactive-help"), { pluginId } = await readBundledPackOptions(directory);
      const folders = readdirSync(join(directory, "skills")).sort();
      for (const locale of ["zh", "en", "ja"]) {
        const { messages } = JSON.parse(readFileSync(join(directory, "locales", locale + ".json"), "utf8")), skills = await ours(locale, pluginId);
        assert.deepEqual(skills.map(skill => skill.ref.skill_id).sort(), folders);
        assert.ok(skills.every(skill => skill.proactive), "each may be taken up with nobody asking");
        assert.deepEqual(skills.filter(skill => skill.proactive === "habit").map(skill => skill.ref.skill_id).sort(), ["let-tools-do-it", "usual-step"], "what says how the person works rests on what they did");
        for (const skill of skills) {
          assert.deepEqual([skill.name, skill.description, skill.when_to_use, skill.when_not_to_use],
            ["name", "description", "when-to-use", "when-not-to-use"].map(field => messages[`proactive-help.skill.${skill.ref.skill_id}.${field}`]));
          assert.deepEqual([skill.state, skill.applies_to, skill.availability.available], ["auto", "assistant", true]);
        }
      }
    });

    const seen = async () => (await client.invoke(agent, ref(skillCatalogActions.list), {}) as { skills: SkillCatalogEntry[] }).skills.some(skill => skill.ref.skill_id === "work-analyze-decide" && skill.pack.plugin_id === PLUGIN_ID);
    assert.equal(await seen(), true, "an Agent sees it without anyone having enabled it");
    const set = (state: "off" | "auto" | "manual") => client.invoke(person, ref(skillCatalogActions.setState),
      { scope: "project", install_id: pick(zh).ref.install_id, skill_id: "work-analyze-decide", state }) as Promise<SkillCatalogEntry>;
    const off = await set("off");
    assert.equal(off.state, "off");
    assert.ok(off.settings_revision > 0, "off is the person's choice here, so it is kept");
    assert.equal(pick(await ours("zh")).state, "off");
    assert.equal(await seen(), false);
    const closed = await body("zh");
    assert.equal(closed.ok ? "read" : closed.reason, "off");
    assert.equal((await set("auto")).state, "auto");
    assert.equal(await seen(), true);
  } finally { await host.close(); await rm(base, { recursive: true, force: true }); }
});
