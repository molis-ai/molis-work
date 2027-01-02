import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { skillDisplayKey } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { parsePluginPackage } from "@molis-ai/molis-work-plugin-runtime";
import { parseLocalePack, pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { parseContentPackage } from "@molis-ai/molis-work-plugin-sdk";
import { BUNDLED_PACK_OPTIONS_FILE, packBundledContent, packSystemPack, readSystemPackChoice, runPluginCli } from "@molis-ai/molis-work-plugin-cli";

// The design and accessibility pack (BL-165, batch 08 slice 08-10): five Skills in a plugin with only declarations, shipped with the
// installer uninstalled. Its source is `plugins/content/design-accessibility/` (`skills/` plus the publishing choices in
// `pack-content.json`); `pack-bundled` packs it as `pack-content` packs any Skills folder and signs it in the same step. The official
// key is batch 26's (26-1): these tests sign with a publisher key made here, and the step without a key packs nothing.

const root = fileURLToPath(new URL("..", import.meta.url));
const PACK = join(root, "plugins/content/design-accessibility");
const PLUGIN_ID = "ab5074d0-0b24-4126-88f0-451866f53709";
/** Who each Skill is for: the review and copy Skills serve the assistant and Coding; keeping a design system is code work. */
const APPLIES_TO = { "accessibility-review": "both", "design-critique": "both", "design-handoff": "both", "design-system": "coding", "ux-copy": "both" };

const temporary = () => mkdtemp(join(tmpdir(), "molis-work-bundled-pack-"));

test("08-10 BL-165 SKP-01 the design and accessibility pack builds with a test publisher key into a signed content package the Host's own reading takes", async () => {
  const out = await temporary();
  try {
    const outputs = new Set<string>();
    const { file } = await packBundledContent(PACK, out, outputs);
    await assert.rejects(packBundledContent(PACK, out, outputs), { code: "plugin.package_invalid" });
    assert.equal((await packBundledContent(PACK, out, new Set())).file, file);
    assert.equal(file, join(out, `${PLUGIN_ID}.json`), "named by its plugin id, as the Host's bundled folder wants");
    const bundle = parsePluginPackage(JSON.parse(await readFile(file, "utf8")));
    const { manifest, skills } = parseContentPackage(bundle.payload);
    assert.deepEqual([manifest.runtime?.scope, manifest.publisher?.publisher_id, manifest.name, manifest.name_text],
      [undefined, "molis-work", "设计与无障碍", { key: "design-accessibility.directory.name" }], "installed in a partition like every signed package (batch 109-3): no Home scope");
    assert.deepEqual([manifest.entrypoints, manifest.permissions, manifest.capabilities, manifest.ui.contributions],
      // `capabilities.consumes` is gone with the second allow-list (batch 113 P3, decision 70), so the Manifest has nothing to list there.
      [[], [], { provides: [] }, []], "nothing to start, grant, provide or place");
    const methods = manifest.methods ?? [];
    assert.deepEqual(Object.fromEntries(methods.map(method => [method.skill_id, method.applies_to])), APPLIES_TO);
    for (const method of methods) {
      assert.equal(method.name, method.skill_id, "a SKILL.md's name is the Skill's id and its name");
      assert.ok(method.description && method.when_to_use && method.when_not_to_use && method.argument_hint, `${method.skill_id}: says when to use it and when not`);
      assert.deepEqual(method.tools, [], `${method.skill_id}: declares no tool`);
      assert.equal(method.user_invocable, undefined, `${method.skill_id}: can be named by the person`);
    }
    assert.deepEqual(Object.fromEntries(methods.map(method => [method.skill_id, (method.resources ?? []).map(resource => [resource.path, resource.role])])), {
      "accessibility-review": [
        ["skills/accessibility-review/references/wcag-21-aa-checklist.md", "reference"],
      ],
      "design-critique": [],
      "design-handoff": [
        ["skills/design-handoff/references/handoff-template.md", "reference"],
      ],
      "design-system": [
        ["skills/design-system/references/audit-checklist.md", "reference"],
      ],
      "ux-copy": [
        ["skills/ux-copy/references/zh-en-style.md", "reference"],
      ],
    }, "each resource is a reference the matching body points to; none runs");
    for (const { skill_id, body } of skills) {
      assert.equal(body, await readFile(join(PACK, "skills", skill_id, "SKILL.md"), "utf8"));
      for (const resource of methods.find(method => method.skill_id === skill_id)?.resources ?? []) {
        const relative = resource.path.slice(`skills/${skill_id}/`.length);
        assert.ok(body.includes(relative), `${skill_id}: the matching body says when to read ${resource.path}`);
        const original = await readFile(join(PACK, resource.path));
        const file = bundle.payload.files.find(f => f.path === resource.path);
        assert.equal(file?.content_base64, original.toString("base64"));
        assert.ok(!body.includes(original.toString()), "a reference is not inlined");
      }
    }
  } finally { await rm(out, { recursive: true, force: true }); }
});

test("08-10 BL-165 the signed pack carries only its own matching Chinese, English and Japanese display words", async () => {
  const out = await temporary();
  try {
    const { bundle } = await packBundledContent(PACK, out);
    const { manifest, locale_files: files } = parseContentPackage(bundle.payload);
    assert.deepEqual(Object.keys(files ?? {}).sort(), ["locales/en.json", "locales/ja.json", "locales/zh.json"]);
    assert.equal(manifest.ui.locales?.default, "zh");
    assert.deepEqual(manifest.summary_text, { key: "design-accessibility.directory.summary" });
    const expected = new Map([["design-accessibility.directory.name", manifest.name], ["design-accessibility.directory.summary", manifest.summary]]);
    const names = new Map<string, string>();
    for (const method of manifest.methods ?? []) {
      names.set(skillDisplayKey("design-accessibility", method.skill_id, "name"), method.skill_id);
      for (const field of ["description", "when_to_use", "when_not_to_use", "argument_hint"] as const) {
        expected.set(skillDisplayKey("design-accessibility", method.skill_id, field), method[field]);
      }
    }
    const options = { contentPack: true, owner: pluginTextOwner(manifest) };
    for (const locale of ["zh", "en", "ja"]) {
      const result = parseLocalePack(files![`locales/${locale}.json`]!, options);
      assert.ok(result.ok, locale);
      assert.equal(result.value.owner, PLUGIN_ID);
      assert.equal(result.value.locale, locale);
      assert.deepEqual(Object.keys(result.value.messages).sort(), [...expected.keys(), ...names.keys()].sort());
      const source = parseLocalePack(await readFile(join(PACK, "locales", `${locale}.json`), "utf8"), options);
      assert.ok(source.ok, locale);
      for (const [key, text] of Object.entries(result.value.messages)) {
        assert.ok(typeof text === "string" && text.trim().length > 0, key);
        assert.equal(text, source.value.messages[key], key);
        // Method metadata is English. Translated names come from the pack, never the machine id.
        if (names.has(key)) assert.notEqual(text, names.get(key), key);
        // The name the person gave the Assistant goes in the slot; the Manifest's own line has the ordinary word.
        else if (locale === (key.includes(".directory.") ? "zh" : "en")) assert.equal(text.replaceAll("{assistant}", "助理"), expected.get(key), key);
        if (locale === "en") assert.doesNotMatch(text, /\p{Script=Han}/u, key);
      }
    }
  } finally { await rm(out, { recursive: true, force: true }); }
});

test("08-10 pack-content.json is read strictly: a key it does not take refuses the pack by name, and nothing is written", async () => {
  const out = await temporary();
  try {
    const copy = join(out, "pack");
    await cp(PACK, copy, { recursive: true });
    const options = JSON.parse(await readFile(join(copy, BUNDLED_PACK_OPTIONS_FILE), "utf8")) as Record<string, unknown>;
    await writeFile(join(copy, BUNDLED_PACK_OPTIONS_FILE), JSON.stringify({ ...options, trust: "host" }));
    await assert.rejects(packBundledContent(copy, join(out, "bundled")), (error: unknown) => error instanceof ActionError && error.code === "plugin.package_invalid" && error.text_key === "workbench.plugin-cli.error.unknown-field" && error.text_args?.field === "trust");
    assert.equal(existsSync(join(out, "bundled")), false);
    // User decision 2026-11-28: `scope` accepts only `"project"` or `"home"`; any other value is refused by name.
    await writeFile(join(copy, BUNDLED_PACK_OPTIONS_FILE), JSON.stringify({ ...options, scope: "global" }));
    await assert.rejects(packBundledContent(copy, join(out, "bundled")), (error: unknown) => error instanceof ActionError && error.code === "plugin.package_invalid" && error.text_key === "workbench.plugin-cli.error.scope" && error.text_args?.field === "scope");
    assert.equal(existsSync(join(out, "bundled")), false);
  } finally { await rm(out, { recursive: true, force: true }); }
});

test("P1-85 C-03 content pack packing refuses symlinked pack-content.json and skills/ root escaping the project", async () => {
  const out = await temporary();
  try {
    const outside = join(out, "outside");
    await cp(PACK, outside, { recursive: true });
    const outsideSkill = join(outside, "skills", "accessibility-review", "SKILL.md");
    await writeFile(outsideSkill, (await readFile(outsideSkill, "utf8")) + "\nSECRET_OUTSIDE_CONTENT=12345\n");

    const linkedOptions = join(out, "linked-options");
    await cp(PACK, linkedOptions, { recursive: true });
    await rm(join(linkedOptions, BUNDLED_PACK_OPTIONS_FILE));
    await symlink(join(outside, BUNDLED_PACK_OPTIONS_FILE), join(linkedOptions, BUNDLED_PACK_OPTIONS_FILE));
    await assert.rejects(packBundledContent(linkedOptions, join(out, "out-1")), (error: unknown) => error instanceof ActionError && error.code === "plugin.package_invalid");
    await assert.rejects(readSystemPackChoice(linkedOptions), (error: unknown) => error instanceof ActionError && error.code === "plugin.package_invalid");
    const stderr1: string[] = [];
    assert.equal(await runPluginCli(["pack", linkedOptions, join(out, "cli-1.json")], { stdout() {}, stderr: s => stderr1.push(s) }), 1);
    assert.match(stderr1.join(""), /plugin\.package_invalid/u);

    const linkedSkills = join(out, "linked-skills");
    await cp(PACK, linkedSkills, { recursive: true });
    await rm(join(linkedSkills, "skills"), { recursive: true });
    await symlink(join(outside, "skills"), join(linkedSkills, "skills"));
    await assert.rejects(packBundledContent(linkedSkills, join(out, "out-2")), (error: unknown) => error instanceof ActionError && error.code === "plugin.package_invalid");
    const sysOptions = JSON.parse(await readFile(join(outside, BUNDLED_PACK_OPTIONS_FILE), "utf8")) as Record<string, unknown>;
    await writeFile(join(linkedSkills, BUNDLED_PACK_OPTIONS_FILE), JSON.stringify({ ...sysOptions, system: { default_state: "manual" } }));
    await assert.rejects(packSystemPack(linkedSkills, join(out, "out-3")), (error: unknown) => error instanceof ActionError && error.code === "plugin.package_invalid");
    const stderr2: string[] = [];
    assert.equal(await runPluginCli(["pack", linkedSkills, join(out, "cli-2.json")], { stdout() {}, stderr: s => stderr2.push(s) }), 1);
    assert.match(stderr2.join(""), /plugin\.package_invalid/u);
    assert.equal(existsSync(join(out, "cli-2.json")), false);
  } finally { await rm(out, { recursive: true, force: true }); }
});
