import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { openCharacters } from "./fixtures/characters-store.js";
import { CHARACTER_IMPORT_LIMITS, parseCharacterImportSnapshot, parseCharacterContent, type CharacterImportSnapshot } from "@molis-ai/molis-work-contracts/modules/characters";
import { createCharacterDiscovery } from "../apps/local-host/src/character-import-discovery.js";
const put = (path: string, body: string | Buffer) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); };
function fixture(t: { after(callback: () => void): void }) {
  const home = mkdtempSync(join(tmpdir(), "molis-character-import-")); t.after(() => rmSync(home, { recursive: true, force: true }));
  return { home, discover: createCharacterDiscovery({ userHome: home, env: { PATH: "" }, now: () => "2026-09-23T00:00:00Z" }) };
}
const all = (snapshot: CharacterImportSnapshot) => ({ rule_paths: snapshot.rules.map(rule => rule.path), skill_ids: snapshot.skills.map(skill => skill.id) });
const errorCode = (code: string) => (error: unknown) => error instanceof ActionError && error.code === code;

test("discovery snapshots preserve original rules, resource paths and binary contents without executing files", t => {
  const { home, discover } = fixture(t), root = join(home, ".codex"), skill = join(root, "skills/check");
  const rule = "原文与范围。\n" + "证据".repeat(12_000);
  put(join(root, "AGENTS.md"), rule);
  put(join(skill, "SKILL.md"), "---\nname: check\ndescription: 核对附件\n---\nRead references/rules.md.\n");
  put(join(skill, "references/rules.md"), "保留换行\n第二行\n");
  put(join(skill, "assets/sample.bin"), Buffer.from([0, 255, 2]));
  put(join(skill, "assets/large.bin"), Buffer.alloc(2 * 1024 * 1024));
  put(join(skill, "scripts/run.sh"), `touch '${join(home, "must-not-exist")}'`);
  const candidate = discover.discover({ runtime_id: "codex" })[0]!;
  assert.equal(candidate.snapshot.rules[0]!.content, rule);
  assert.equal(candidate.executable, null);
  assert.equal(candidate.snapshot.skills[0]!.compatibility, "native-only");
  assert.equal(candidate.snapshot.skills[0]!.incomplete, undefined, "scripts make it native-only, but every resource was read");
  assert.deepEqual(candidate.snapshot.skills[0]!.files.find(file => file.path === "assets/sample.bin"), { path: "assets/sample.bin", encoding: "base64", content: "AP8C" });
  assert.equal(candidate.snapshot.skills[0]!.files.find(file => file.path === "references/rules.md")!.content, "保留换行\n第二行\n");
  assert.throws(() => readFileSync(join(home, "must-not-exist")), { code: "ENOENT" });
  put(join(root, "AGENTS.md"), "Changed after preview");
  candidate.snapshot.rules[0]!.content = "browser mutation";
  assert.equal(discover.get(candidate.candidate_id)!.rules[0]!.content, rule);
  assert.equal(discover.get("unknown"), null);
});

test("discovery and storage keep full metadata, rules, Skills and resources past the former import caps", t => {
  const { home, discover } = fixture(t), root = join(home, ".claude");
  const executable = join(home, ".local", "bin", "claude");
  put(executable, "#!/bin/sh\nexit 1\n");
  chmodSync(executable, 0o755);
  const name = "章".repeat(199) + "🚀  full name";
  const description = "录".repeat(7_999) + "🧭  full description\nNext paragraph.";
  const condition = `paths:\n  - ${"sample/".repeat(1_400)}**`;
  const rule = `---\n${condition}\n---\nInspect the source.\n`;
  const count = 205;
  for (let i = 0; i < count; i++) {
    put(join(root, "rules", `${i}.md`), i === count - 1 ? rule : `Rule ${i}\n`);
    const skill = join(root, "skills", String(i));
    const source = i === count - 1 ? `---\nname: ${name}\ndescription: |-\n${description.split("\n").map(line => `  ${line}`).join("\n")}\n---\nUse the resources.\n` : `Skill ${i}\n`;
    put(join(skill, "SKILL.md"), source);
    const resources = i === count - 1 ? 305 : 20;
    for (let j = 0; j < resources; j++) put(join(skill, "references", `${j}.md`), `Resource ${i}/${j}\n`);
  }
  const { snapshot, warnings } = discover.discover({ runtime_id: "claude-code" })[0]!;
  assert.deepEqual(warnings, []);
  assert.equal(snapshot.rules.length, count);
  assert.equal(snapshot.skills.length, count);
  assert.equal(snapshot.skills.reduce((sum, skill) => sum + skill.files.length, 0), (count - 1) * 21 + 306);
  assert.deepEqual(snapshot.rules.find(item => item.path.endsWith(`/${count - 1}.md`)), {
    path: join(realpathSync(root), "rules", `${count - 1}.md`), scope: "global", condition, content: rule,
  });
  const skill = snapshot.skills.find(item => item.path.endsWith(`/${count - 1}`))!;
  assert.equal(skill.name, name);
  assert.equal(skill.description, description);
  assert.equal(skill.files.length, 306);
  assert.equal(skill.files.find(file => file.path === "references/304.md")?.content, `Resource ${count - 1}/304\n`);

  const store = openCharacters(join(home, "store"), "actor");
  t.after(() => store.close());
  const { character } = store.service.import(snapshot, all(snapshot));
  const saved = store.service.roles.snapshot(null, { kind: "personal", character_id: character.character_id });
  assert.deepEqual(saved.import_snapshot, snapshot);
});

test("selected imported contents persist, stay fixed in an admitted round and refresh on an explicit import", t => {
  const { home, discover } = fixture(t);
  put(join(home, ".codex/AGENTS.md"), "exact rule\n" + "x".repeat(22_000));
  put(join(home, ".codex/skills/check/SKILL.md"), "---\nname: check\n---\nRead guide.md.");
  put(join(home, ".codex/skills/check/guide.md"), "附件原文");
  put(join(home, ".codex/skills/check/sample.bin"), Buffer.from([255, 1, 0]));
  const snapshot = discover.discover({ runtime_id: "codex" })[0]!.snapshot;
  const db = openCharacters(join(home, "store"), "actor"), service = db.service;
  const imported = service.import(snapshot, all(snapshot));
  assert.equal(imported.replayed, false);
  const edited = service.update(imported.character.character_id, { title: "我的角色", instructions: "我的手动补充", host_tools: [] });
  assert.deepEqual(edited.import_snapshot, snapshot);
  const frozen = parseCharacterContent(service.roles.snapshot(null, { kind: "personal", character_id: edited.character_id }));
  assert.deepEqual(frozen.import_snapshot, snapshot);
  assert.deepEqual(parseCharacterContent(frozen), frozen);
  db.close();
  const reopened = openCharacters(join(home, "store"), "actor"); t.after(() => reopened.close());
  assert.deepEqual(reopened.service.get(edited.character_id), edited);
  const changed = { ...snapshot, captured_at: "2026-09-23T01:00:00Z", rules: [{ ...snapshot.rules[0]!, content: "新规则" }] };
  const replay = reopened.service.import(changed, all(changed));
  assert.equal(replay.replayed, true); assert.deepEqual(replay.character, edited); assert.equal(reopened.service.list().length, 1);
  const refreshed = reopened.service.import(changed, all(changed), { character_id: edited.character_id }).character;
  assert.equal(refreshed.character_id, edited.character_id); assert.equal(refreshed.instructions, "我的手动补充"); assert.equal(refreshed.title, "我的角色");
  assert.equal(refreshed.import_snapshot!.rules[0]!.content, "新规则");
  assert.equal(frozen.import_snapshot!.rules[0]!.content, snapshot.rules[0]!.content);
  assert.throws(() => reopened.service.import({ ...changed, config_root: "/different" }, all(changed), { character_id: edited.character_id }), errorCode("characters.invalid"));
});

test("all five runtimes retain project scope and conditional rules, and shared Skills keep real source identity", t => {
  const { home, discover } = fixture(t), project = join(home, "project");
  mkdirSync(project);
  put(join(home, ".codex/AGENTS.md"), "codex"); put(join(home, ".claude/CLAUDE.md"), "claude");
  put(join(home, ".cursor/AGENTS.md"), "cursor"); put(join(home, ".config/opencode/AGENTS.md"), "open");
  put(join(home, ".grok/GROK.md"), "grok");
  put(join(home, ".agents/skills/shared/SKILL.md"), "shared");
  put(join(project, "AGENTS.md"), "project agent"); put(join(project, "CLAUDE.md"), "project claude");
  put(join(project, ".cursor/rules/types.mdc"), "---\nglobs: '*.ts'\nalwaysApply: false\n---\nTypeScript 原文");
  put(join(project, ".claude/rules/api.md"), "---\npaths:\n  - api/**\n---\nAPI 原文");
  const candidates = discover.discover({ project_root: project });
  assert.equal(candidates.length, 5);
  for (const candidate of candidates) assert.ok(candidate.snapshot.rules.some(rule => rule.scope === "project"));
  assert.match(candidates.find(candidate => candidate.snapshot.runtime_id === "cursor")!.snapshot.rules.find(rule => rule.path.endsWith("types.mdc"))!.condition!, /globs/);
  assert.match(candidates.find(candidate => candidate.snapshot.runtime_id === "claude-code")!.snapshot.rules.find(rule => rule.path.endsWith("api.md"))!.condition!, /paths/);
  for (const runtime of ["codex", "cursor", "opencode"]) assert.ok(candidates.find(candidate => candidate.snapshot.runtime_id === runtime)!.snapshot.skills.some(skill => skill.path.endsWith(".agents/skills/shared")));
});

test("manual import excludes credentials and dependencies, and reports unreadable or oversized resources", t => {
  const { home, discover } = fixture(t), root = join(home, "custom"), skill = join(root, "skills/safe");
  put(join(root, "AGENTS.md"), "safe"); put(join(skill, "SKILL.md"), "Read references.");
  put(join(skill, ".env"), "PRIVATE"); put(join(skill, "node_modules/pkg/file.md"), "DEPENDENCY");
  put(join(skill, ".config/gcloud/access_tokens.txt"), "PRIVATE");
  const clean = discover.discover({ runtime_id: "codex", config_root: root })[0]!;
  assert.deepEqual(clean.snapshot.skills[0]!.files.map(file => file.path), ["SKILL.md"]);
  assert.equal(clean.snapshot.skills[0]!.incomplete, undefined, "intentionally excluded files do not make a skill incomplete");
  put(join(home, "outside.txt"), "OUTSIDE"); symlinkSync(join(home, "outside.txt"), join(skill, "leak.txt"));
  const oversized = "字".repeat(Math.floor(CHARACTER_IMPORT_LIMITS.fileBytes / 3) + 1);
  put(join(skill, "too-big.txt"), oversized);
  const candidate = discover.discover({ runtime_id: "codex", config_root: root })[0]!;
  assert.deepEqual(candidate.snapshot.skills[0]!.files.map(file => file.path), ["SKILL.md"]);
  assert.equal(candidate.snapshot.skills[0]!.compatibility, "native-only");
  assert.equal(candidate.snapshot.skills[0]!.incomplete, true, "the scan marks the package whose resources it left out");
  // Credentials and dependencies are packaging exclusions (#2956): left out on purpose, not reported as a missing resource.
  assert.equal(JSON.stringify(candidate.snapshot).includes("PRIVATE"), false); assert.equal(JSON.stringify(candidate.snapshot).includes("DEPENDENCY"), false);
  assert.equal(candidate.warnings.some(warning => warning.includes(".env") || warning.includes("node_modules")), false);
  assert.ok(candidate.warnings.some(warning => warning.includes("leak.txt")));
  const refusal = candidate.warnings.find(warning => warning.includes("too-big.txt"));
  assert.ok(refusal?.includes(String(CHARACTER_IMPORT_LIMITS.fileBytes)), "the reason identifies the buffer's byte limit");
  assert.throws(() => discover.discover({ config_root: root }), { code: "characters.invalid", text_key: "workbench.characters.choose-before-config" });
  assert.throws(() => discover.discover({ runtime_id: "codex", config_root: "relative" }), { code: "characters.invalid", text_key: "workbench.characters.error.config-folder" });
  const snapshot = candidate.snapshot;
  assert.throws(() => parseCharacterImportSnapshot({ ...snapshot, rules: [{ ...snapshot.rules[0], content: oversized }] }),
    { code: "characters.invalid", text_key: "workbench.characters.error.file-limit", text_args: { limit: CHARACTER_IMPORT_LIMITS.fileBytes } });
  for (const path of ["../outside", "/absolute", "foo/../../outside", "C:\\secret", "foo//bar"]) {
    assert.throws(() => parseCharacterImportSnapshot({ ...snapshot, skills: [{ ...snapshot.skills[0], files: [{ path, encoding: "utf8", content: "malicious" }] }] }),
      { code: "characters.invalid", text_key: "workbench.characters.error.resource-path" });
  }
});

test("a link inside a Skill is judged by what it leads to: credentials stay out, a root the person chose stays readable", t => {
  const { home, discover } = fixture(t), root = join(home, "custom"), skill = join(root, "skills/safe");
  put(join(skill, "SKILL.md"), "Read references."); put(join(skill, "references/guide.md"), "Guide.");
  put(join(skill, ".env"), "PRIVATE"); put(join(skill, ".aws/notes.md"), "PRIVATE"); put(join(skill, ".config/gcloud/a.txt"), "PRIVATE");
  symlinkSync(".env", join(skill, "settings.txt")); symlinkSync(".aws", join(skill, "cloud")); symlinkSync(".config/gcloud/a.txt", join(skill, "a.txt"));
  symlinkSync("references/guide.md", join(skill, "guide.md"));
  // A Skill folder that is itself a link to a credential folder of the same source.
  put(join(root, ".ssh/SKILL.md"), "PRIVATE"); symlinkSync("../.ssh", join(root, "skills/keys"));
  const { snapshot } = discover.discover({ runtime_id: "codex", config_root: root })[0]!;
  assert.deepEqual(snapshot.skills.map(item => item.files.map(file => file.path)), [["SKILL.md", "guide.md", "references/guide.md"]]);
  assert.equal(JSON.stringify(snapshot).includes("PRIVATE"), false);
  const chosen = join(home, ".ssh/tool");
  put(join(chosen, "skills/own/SKILL.md"), "Own."); put(join(chosen, "skills/own/note.md"), "Note."); symlinkSync("note.md", join(chosen, "skills/own/link.md"));
  const own = discover.discover({ runtime_id: "codex", config_root: chosen })[0]!;
  assert.deepEqual(own.snapshot.skills.map(item => item.files.map(file => file.path)), [["SKILL.md", "link.md", "note.md"]]);
});

test("an agent symlink to Grok never becomes a Cursor executable, while discovery never executes it", t => {
  const { home, discover } = fixture(t), binary = join(home, ".grok/bin/grok");
  put(binary, "#!/bin/sh\nexit 123\n"); chmodSync(binary, 0o755);
  mkdirSync(join(home, ".local/bin"), { recursive: true }); symlinkSync(binary, join(home, ".local/bin/agent"));
  assert.equal(discover.executable("grok-build"), realpathSync(binary));
  assert.equal(discover.executable("cursor"), null);
});

test("Codex plugin installation metadata selects only unambiguous installed versions and Claude uses exact index paths", t => {
  const { home, discover } = fixture(t), root = join(home, ".codex");
  put(join(root, "config.toml"), '[plugins."active@personal"]\nenabled = true\n[plugins."disabled@personal"]\nenabled = false\n');
  for (const [name, version] of [["active", "1"], ["orphan", "1"], ["disabled", "1"]]) {
    const plugin = join(root, "plugins/cache/personal", name!, version!);
    put(join(plugin, ".codex-plugin/plugin.json"), JSON.stringify({ skills: "./skills" }));
    put(join(plugin, "skills/review/SKILL.md"), name!);
  }
  const remote = join(root, "plugins/cache/remote/remote-skill");
  put(join(remote, ".codex-remote-plugin-install.json"), JSON.stringify({ schema_version: 1, remote_plugin_id: "installed" }));
  put(join(remote, "2/.codex-plugin/plugin.json"), JSON.stringify({ skills: "./skills" })); put(join(remote, "2/skills/review/SKILL.md"), "remote");
  const codex = discover.discover({ runtime_id: "codex" })[0]!;
  assert.deepEqual(codex.snapshot.skills.map(skill => skill.files[0]!.content).sort(), ["active", "remote"]);
  put(join(root, "plugins/cache/personal/active/2/.codex-plugin/plugin.json"), JSON.stringify({ skills: "./skills" }));
  put(join(root, "plugins/cache/personal/active/2/skills/review/SKILL.md"), "ambiguous");
  const ambiguous = discover.discover({ runtime_id: "codex" })[0]!;
  assert.equal(ambiguous.snapshot.skills.length, 1); assert.ok(ambiguous.warnings.some(warning => warning.includes("未唯一确定")));
  const claude = join(home, ".claude"), plugin = join(claude, "plugins/cache/market/plugin/3");
  put(join(claude, "settings.json"), JSON.stringify({ enabledPlugins: { "plugin@market": true } }));
  put(join(claude, "plugins/installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "plugin@market": [{ scope: "user", installPath: plugin }] } }));
  put(join(plugin, ".claude-plugin/plugin.json"), JSON.stringify({ skills: ["./methods"] })); put(join(plugin, "methods/check/SKILL.md"), "claude plugin");
  assert.equal(discover.discover({ runtime_id: "claude-code" })[0]!.snapshot.skills[0]!.files[0]!.content, "claude plugin");
});


test("installed Skill root symlinks preserve packages while resource links cannot leave the package", t => {
  const { home, discover } = fixture(t), source = join(home, "source/method"), skills = join(home, ".codex/skills");
  put(join(source, "SKILL.md"), "Use references/tokens.md."); put(join(source, "references/tokens.md"), "Design token documentation.");
  put(join(home, "unrelated.txt"), "Not in this package");
  symlinkSync(join(home, "unrelated.txt"), join(source, "leak.txt"));
  mkdirSync(skills, { recursive: true }); symlinkSync(source, join(skills, "method"));
  mkdirSync(join(home, ".agents/skills"), { recursive: true }); symlinkSync(source, join(home, ".agents/skills/method"));
  const candidate = discover.discover({ runtime_id: "codex" })[0]!;
  assert.equal(candidate.snapshot.skills.length, 1);
  assert.deepEqual(candidate.snapshot.skills[0]!.files.map(file => file.path), ["SKILL.md", "references/tokens.md"]);
  assert.ok(candidate.warnings.some(warning => warning.includes("leak.txt")));
});

test("Claude plugin defaults and custom Skill paths respect effective enabled state", t => {
  const { home, discover } = fixture(t), root = join(home, ".claude"), plugin = join(root, "plugins/cache/market/default/1");
  put(join(root, "plugins/installed_plugins.json"), JSON.stringify({ plugins: { "default@market": [{ scope: "user", installPath: plugin }] } }));
  put(join(plugin, ".claude-plugin/plugin.json"), JSON.stringify({ skills: "./custom" }));
  put(join(plugin, "skills/normal/SKILL.md"), "default"); put(join(plugin, "custom/extra/SKILL.md"), "extra");
  assert.equal(discover.discover({ runtime_id: "claude-code" })[0]!.snapshot.skills.length, 2);
  put(join(root, "settings.json"), JSON.stringify({ enabledPlugins: { "default@market": false } }));
  assert.equal(discover.discover({ runtime_id: "claude-code" })[0]!.snapshot.skills.length, 0);
  put(join(root, "settings.json"), "{}");
  const marketplace = join(root, "plugins/marketplaces/market");
  put(join(root, "plugins/known_marketplaces.json"), JSON.stringify({ market: { installLocation: marketplace } }));
  put(join(marketplace, ".claude-plugin/marketplace.json"), JSON.stringify({ plugins: [{ name: "default", defaultEnabled: false }] }));
  assert.equal(discover.discover({ runtime_id: "claude-code" })[0]!.snapshot.skills.length, 0);
});

test("large imported resources survive reopening the role store and admission into a round", t => {
  const { home } = fixture(t);
  const characterDb = openCharacters(join(home, "personal"), "actor");
  const binary = Buffer.alloc(7 * 1024 * 1024, 0xff).toString("base64");
  const snapshot: CharacterImportSnapshot = { runtime_id: "codex", config_root: "/fixture/codex", captured_at: "2026-09-23T00:00:00Z", rules: [],
    skills: [{ id: "large", name: "large", path: "/fixture/codex/skills/large", description: "Large complete resource package", compatibility: "native-only",
      files: [{ path: "SKILL.md", encoding: "utf8", content: "Use the six bundled fixtures." }, ...Array.from({ length: 6 }, (_, index) => ({ path: `assets/${index}.bin`, encoding: "base64" as const, content: binary }))] }] };
  let id: string;
  try {
    const { character } = characterDb.service.import(snapshot, all(snapshot));
    id = character.character_id;
    assert.ok(Buffer.byteLength(JSON.stringify(character.import_snapshot)) > 56_800_000);
  } finally { characterDb.close(); }
  const reopened = openCharacters(join(home, "personal"), "actor");
  try {
    const content = reopened.service.roles.snapshot(null, { kind: "personal", character_id: id });
    assert.equal(content.import_snapshot!.skills[0]!.files.length, 7);
    for (const file of content.import_snapshot!.skills[0]!.files.slice(1)) assert.equal(file.content, binary);
  } finally { reopened.close(); }
});


test("Skill metadata reads folded and literal YAML scalars instead of exposing block indicators", t => {
  const { home, discover } = fixture(t), root = join(home, ".codex/skills");
  const examples = [
    { id: "social-content-strategy", name: "social-content-strategy", source: "name: social-content-strategy\ndescription: >-\n  Choose how Chinese, English, or bilingual social pieces should win\n  before drafting by routing among entertaining, utility, product,\n  opinion, story, and case-led strategies.\n", description: "Choose how Chinese, English, or bilingual social pieces should win before drafting by routing among entertaining, utility, product, opinion, story, and case-led strategies." },
    { id: "optimize-text-mesh-pro", name: "optimize-text-mesh-pro", source: "name: optimize-text-mesh-pro\ndescription: >\n  Covers TextMeshPro font stacks, dynamic fallback atlases, padding and\n  sampling ratios, SDF16, AutoSize discipline, worldspace vs UGUI, and Memory\n  Profiler font-data capture.\n", description: "Covers TextMeshPro font stacks, dynamic fallback atlases, padding and sampling ratios, SDF16, AutoSize discipline, worldspace vs UGUI, and Memory Profiler font-data capture.\n" },
    { id: "literal", name: "Literal\nname", source: "name: |-\n  Literal\n  name\ndescription: |\n  Keep the first line.\n  Keep the second line.\n\n  A separate paragraph.\nallowed-tools: Read\n", description: "Keep the first line.\nKeep the second line.\n\nA separate paragraph.\n" },
    { id: "folded-paragraphs", name: "Folded name", source: "name: >-\n  Folded\n  name\ndescription: >-\n  First line\n  continues.\n\n  Second paragraph.\n    Preserve indentation.\n  Last line.\n", description: "First line continues.\nSecond paragraph.\n  Preserve indentation.\nLast line." },
    { id: "explicit-indent", name: "Explicit", source: "name: Explicit\ndescription: |2+ # preserve trailing blank line\n  First line.\n  Second line.\n\n", description: "First line.\nSecond line.\n\n" },
  ];
  for (const example of examples) put(join(root, example.id, "SKILL.md"), `---\n${example.source}---\nFull original Skill body.\n`);
  const skills = discover.discover({ runtime_id: "codex" })[0]!.snapshot.skills;
  for (const example of examples) {
    const skill = skills.find(skill => skill.path.endsWith(`/${example.id}`))!;
    assert.equal(skill.name, example.name, example.id);
    assert.equal(skill.description, example.description, example.id);
    assert.equal(skill.compatibility, example.id === "literal" ? "native-only" : "portable", example.id);
    assert.equal(skill.files.find(file => file.path === "SKILL.md")!.content, `---\n${example.source}---\nFull original Skill body.\n`);
  }
});

/** What discovery read, as a person would list it: sources in the order they were taken, relative to the home they sit in. */
function sources(home: string, candidates: ReturnType<ReturnType<typeof fixture>["discover"]["discover"]>) {
  const rel = (text: string) => text.split(realpathSync(home)).join("~").split(home).join("~");
  return candidates.map(candidate => ({
    runtime: candidate.snapshot.runtime_id, label: candidate.label, root: rel(candidate.snapshot.config_root), project: candidate.snapshot.project_root ? rel(candidate.snapshot.project_root) : null,
    rules: candidate.snapshot.rules.map(rule => `${rule.scope} ${rel(rule.path)}${rule.condition ? " (conditional)" : ""}`),
    skills: candidate.snapshot.skills.map(skill => `${rel(skill.id)} ${skill.compatibility}`),
    warnings: candidate.warnings.map(rel),
  }));
}

test("discovery takes each runtime's rules and Skills from the same places, in the same order", t => {
  const { home, discover } = fixture(t), project = join(home, "project");
  const skill = (path: string) => put(join(path, "SKILL.md"), "---\nname: s\ndescription: d\n---\nbody");
  put(join(home, ".codex/AGENTS.md"), "codex"); put(join(home, ".codex/AGENTS.override.md"), "codex override"); skill(join(home, ".codex/skills/a"));
  put(join(home, ".claude/CLAUDE.md"), "claude"); put(join(home, ".claude/rules/one.md"), "one"); put(join(home, ".claude/rules/sub/two.md"), "two"); put(join(home, ".claude/rules/.env"), "SECRET=1");
  skill(join(home, ".claude/skills/c"));
  put(join(home, ".cursor/AGENTS.md"), "cursor"); skill(join(home, ".cursor/skills/cu"));
  skill(join(home, ".config/opencode/skills/o"));
  put(join(home, ".grok/GROK.md"), "grok"); put(join(home, ".grok/AGENTS.md"), "grok agents"); put(join(home, ".grok/rules/g.md"), "g"); skill(join(home, ".grok/skills/g"));
  put(join(home, ".grok/Agents.md"), "grok agents");
  skill(join(home, ".agents/skills/shared")); skill(join(home, ".agents/skills/nested/deeper"));
  mkdirSync(project);
  put(join(project, "AGENTS.md"), "p agents"); put(join(project, "CLAUDE.md"), "p claude"); put(join(project, ".claude/CLAUDE.md"), "p claude dir"); put(join(project, "CLAUDE.local.md"), "p local");
  put(join(project, "Agents.md"), "p agents");
  put(join(project, "Claude.md"), "p claude");
  put(join(project, ".claude/rules/p.md"), "---\npaths:\n  - a/**\n---\np"); put(join(project, ".cursor/rules/t.mdc"), "---\nglobs: '*.ts'\n---\nt"); put(join(project, ".grok/rules/pg.md"), "pg");
  for (const dir of [".agents", ".codex", ".opencode", ".grok", ".claude", ".cursor"]) skill(join(project, dir, "skills", dir.slice(1)));
  const manual = join(home, "manual"); put(join(manual, "AGENTS.md"), "manual"); skill(join(manual, "skills/m"));
  const globalOnly = sources(home, discover.discover());
  const withProject = sources(home, discover.discover({ project_root: project }));
  const oneRuntime = sources(home, discover.discover({ runtime_id: "opencode", project_root: project }));
  const manualRoot = sources(home, discover.discover({ runtime_id: "codex", config_root: manual, project_root: project }));
  assert.deepEqual({ globalOnly, withProject, oneRuntime, manualRoot }, JSON.parse(readFileSync(new URL("./fixtures/character-discovery-sources.json", import.meta.url), "utf8")));
});
