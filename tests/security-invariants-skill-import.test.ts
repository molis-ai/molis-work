import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os, { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionExecutionContext, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord, PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { SKILL_LIMITS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { CHARACTER_IMPORT_RUNTIMES } from "@molis-ai/molis-work-contracts/modules/characters";
import { skillImportActions, skillCatalogActions, SKILLS_READ_PERMISSION, type SkillCatalogEntry, type SkillImportPreview, SKILLS_MANAGE_PERMISSION } from "@molis-ai/molis-work-contracts/services/skills";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { SqlitePluginRuntimeRepository, parsePluginPackage } from "@molis-ai/molis-work-plugin-runtime";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";
import { completeContentPackagePayload, contentPackageDraft, parseContentPackage, skillDeclarationFromFrontmatter, skillFromFolder } from "@molis-ai/molis-work-plugin-sdk";
import { runPluginCli } from "@molis-ai/molis-work-plugin-cli";
import { openHomePluginStore, PLUGIN_INSTALL_PERMISSIONS, PluginInstallService, PluginPackageStore, SkillImportService, SkillImportDirectories, homeAgentDefinitions, localSkillScan, pluginInstallActions, pluginInstallProvider, suggestedAppliesTo } from "@molis-ai/molis-work-app-local-host/testing";
import { createCharacterDiscovery } from "../apps/local-host/dist/character-import-discovery.js";
import { packageAuthor, codeBundle } from "./fixtures/code-package.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { caller, installedPackageHost, sandboxTimeout } from "./fixtures/installed-package-host.js";

// S-skill-import (batch 08, 08-8): importing Skills from this machine reads only the chosen local Agent's Skills folders (Character
// import's scan, its roots, links and size limits) and makes one content package of the Skills the person picks. It is
// installed through the package install path. A Skill that cannot be imported (a frontmatter the reading
// refuses, a hyphenated key, a file outside its resource folders, a folder that is a link) is listed with its reason and leaves the
// others importable; confirming takes only the person's own preview, once, and only its importable Skills. Who a Skill is for
// (`applies_to`) is its SKILL.md's when written, else the person's choice at the confirmation, pre-selected from the source and never
// filled in by the Host (spec §9, 2026-11-08 用户定). Acceptance SKC-10.

const AT = "2026-11-08T00:00:00.000Z";
const who = { project_id: "project-one", actor_id: LOCAL_PERSON_ACTOR_ID };
const refused = (code: string) => (error: unknown) => error instanceof ActionError && error.code === code;
const reasons = (error: unknown) => (((error as ActionError).details as { problems?: Array<{ reason: string }> } | undefined)?.problems ?? []).map(problem => problem.reason);
const confirming = { capability_id: skillImportActions.confirm.capability_id, provider_id: "plugin-install" };

/** A SKILL.md with these frontmatter lines and this body. */
const skillMd = (lines: string[], body = "按步骤做。\n") => ["---", ...lines, "---", "", body].join("\n");
const good = (id: string, extra: string[] = []) => skillMd([`name: ${id}`, `description: 用户要${id}时使用。`, "applies_to: both", ...extra]);

/** Writes a Skill folder `<skills>/<folder>` with its SKILL.md and other files. */
async function writeSkill(skills: string, folder: string, markdown: string, files: Record<string, string> = {}) {
  await mkdir(join(skills, folder), { recursive: true });
  await writeFile(join(skills, folder, "SKILL.md"), markdown);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(skills, folder, path, ".."), { recursive: true });
    await writeFile(join(skills, folder, path), text);
  }
}

/** A person's home with a Claude Code Skills folder, and the install service of a project over a Home of its own. */
async function harness(hooks: { installed?(): Promise<void>; committing?(): Promise<void>; directories?: SkillImportDirectories } = {}) {
  const root = await mkdtemp(join(tmpdir(), "molis-work-skill-import-")), userHome = join(root, "user"), home = join(root, "home");
  const skills = join(userHome, ".claude", "skills");
  await mkdir(skills, { recursive: true }); await mkdir(home);
  const ledger = new MemoryPluginConsentLedger(), records: PluginInstanceRecord[] = [], packages = new PluginPackageStore(home);
  const byProject = new Map([[who.project_id, records]]);
  const recordsFor = (projectId: string) => { let rows = byProject.get(projectId); if (!rows) { rows = []; byProject.set(projectId, rows); } return rows; };
  const install = new PluginInstallService({ recordInstallConsent: async () => undefined, ledger, packages, now: () => AT,
    installInProject: async (project, release, check) => {
      check?.();
      const records = recordsFor(project);
      const manifest = release.packaged!.manifest;
      const row: PluginInstanceRecord = { install_id: manifest.plugin_uuid, package_digest: release.digest, installation_generation: "1", plugin_id: manifest.plugin_uuid, 
        publisher_id: manifest.publisher!.publisher_id, manifest_digest: "digest", deployment: "local", selected_entrypoint: "",
        grants: [], execution: "sandbox", state: "running", recovery_count: 0, last_error_code: null, installed_at: AT, updated_at: AT,
        uninstalled_at: null, retain_private_data: false };
      const store = openHomePluginStore(home);
      try { new SqlitePluginRuntimeRepository(store.db).save(row); } finally { store.db.close(); }
      for (const members of byProject.values()) {
        const index = members.findIndex(item => item.plugin_id === row.plugin_id);
        if (index >= 0) members[index] = row;
      }
      if (!records.some(item => item.plugin_id === row.plugin_id)) records.push(row);
    },
    installed: async project => { await hooks.committing?.(); return recordsFor(project).map(record => ({ record, manifest: undefined })); }, control: async () => ({ state: "disabled" }) });
  const actions = new ActionService();
  const importer = new SkillImportService({ install, directories: hooks.directories, scan: localSkillScan(userHome, {}),
    preview: (draft, owner, caller) => install.preview({ bundle: { payload: completeContentPackagePayload(draft, { publisher_id: "molis-home" }) } }, owner, caller),
    retainedOf: pluginId => packages.releasesOf(pluginId),
    installed: async (pluginId, scope, project) => {
      await hooks.installed?.();
      const record = scope === "project"
        ? recordsFor(project).find(item => item.plugin_id === pluginId)
        : recordsFor(PERSONAL_SPACE_PROJECT_ID).find(item => item.plugin_id === pluginId) ?? (() => {
            const stored = packages.record(pluginId);
            if (!stored || stored.state === "uninstalled") return undefined;
            const pkg = packages.load(pluginId, stored.package_digest).packaged;
            return pkg.manifest.runtime?.scope === "home" ? stored : undefined;
          })();
      return record && packages.load(pluginId, record.package_digest).packaged;
    },
    ...(hooks.installed ? { activeScenes: async () => { await hooks.installed!(); return new Map(); } } : {}) });
  actions.registerProvider(pluginInstallProvider(install, importer));
  const control: ActionExecutionContext = { ...who, call_id: "skill-import-test", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...PLUGIN_INSTALL_PERMISSIONS, SKILLS_MANAGE_PERMISSION],
    user_action: { source: "web", conversation_ref: "test", message_ref: "confirm" }, beforeEffect: async () => undefined };
  const service = {
    preview: (input: Parameters<SkillImportService["preview"]>[0], person: typeof who) =>
      actions.invoke({ ...control, ...person }, skillImportActions.preview, input) as Promise<SkillImportPreview>,
    confirm: (input: Parameters<SkillImportService["confirm"]>[0], person: typeof who) =>
      importer.confirm(input, person, { ...control, ...person }),
  };
  const kept = () => records.map(record => packages.load(record.plugin_id, record.package_digest).packaged!);
  const nothingWritten = () => {
    assert.equal(existsSync(join(home, "plugin-packages")), false, "no package was kept");
    assert.deepEqual(records, [], "nothing was installed");
  };
  return { root, userHome, skills, home, ledger, importer, records, recordsFor, packages, service, actions, kept, nothingWritten,
    done: () => rm(root, { recursive: true, force: true }) };
}

test("08-8 S-skill-import a frontmatter key this reading takes is read only as the declaration spells it: argument-hint is refused with argument_hint, a key it does not take is left alone", () => {
  for (const [key, spelled] of [["argument-hint", "argument_hint"], ["user-invocable", "user_invocable"], ["when-to-use", "when_to_use"], ["when-not-to-use", "when_not_to_use"], ["applies-to", "applies_to"], ["connector-categories", "connector_categories"]]) {
    assert.throws(() => skillDeclarationFromFrontmatter(skillMd(["name: notes", "description: 整理时用。", "applies_to: both", `${key}: x`])),
      (error: unknown) => refused("plugin.declaration_invalid")(error) && reasons(error).some(reason => reason.includes(`${key} must be written as ${spelled}`)), key);
  }
  // Another tool's key (Claude Code's `allowed-tools`) is that tool's: not read, not refused.
  assert.equal(skillDeclarationFromFrontmatter(skillMd(["name: notes", "description: 整理时用。", "applies_to: both", "allowed-tools: Read"])).skill_id, "notes");
});

test("SKC-10 S-skill-import the preview lists every Skill found, each that cannot be imported with its reason, reads only inside the source, and writes nothing", async () => {
  const h = await harness();
  try {
    const outside = join(h.root, "elsewhere");
    await writeSkill(h.skills, "notes", good("notes"), { "references/template.md": "## 模板\n", "scripts/run.sh": "echo hi\n" });
    await writeSkill(h.skills, "multi", skillMd(["name: multi", "description: >", "  两行", "  的说明", "applies_to: both"]));
    await writeSkill(h.skills, "nested", skillMd(["name: nested", "description: 嵌套。", "applies_to: both", "metadata:", "  author: x"]));
    await writeSkill(h.skills, "hinted", good("hinted", ["argument-hint: <周期>"]));
    await writeSkill(h.skills, "loose", good("loose"), { "reference.md": "放错了地方\n" });
    await writeSkill(h.skills, "unscoped", skillMd(["name: unscoped", "description: 没写适用范围。"]));
    await writeSkill(h.skills, "undescribed", skillMd(["name: undescribed", "applies_to: both"]));
    // A Skill folder that is a link to a folder outside the source, and a resource that is a link out of its Skill.
    await writeSkill(outside, "linked", good("linked"), { "references/secret.md": "来源之外的内容\n" });
    await symlink(join(outside, "linked"), join(h.skills, "linked"));
    await writeFile(join(outside, "leak.md"), "越界的附件\n");
    await writeSkill(h.skills, "leaky", good("leaky"));
    await mkdir(join(h.skills, "leaky", "references")); await symlink(join(outside, "leak.md"), join(h.skills, "leaky", "references", "leak.md"));

    const preview = await h.service.preview({ source: { kind: "runtime", runtime_id: "claude-code" } }, who);
    const by = new Map(preview.candidates.map(candidate => [candidate.skill_id, candidate]));
    assert.deepEqual([...by.keys()].sort(), ["hinted", "leaky", "linked", "loose", "multi", "nested", "notes", "undescribed", "unscoped"]);
    assert.deepEqual(preview.candidates.filter(item => item.importable).map(item => item.skill_id).sort(), ["leaky", "multi", "notes", "unscoped"]);
    assert.deepEqual([by.get("notes")!.file_count, by.get("notes")!.runs_scripts, by.get("notes")!.change], [3, true, "new"]);
    assert.equal(by.get("multi")!.description, "两行 的说明\n", "a description over several lines is read whole");
    assert.match(by.get("nested")!.reason!, /nesting is not supported/u);
    assert.match(by.get("hinted")!.reason!, /argument-hint must be written as argument_hint/u);
    assert.match(by.get("loose")!.reason!, /reference\.md：Not under references\/, scripts\/, assets\/:/u);
    // A SKILL.md without `applies_to` is importable, for whom the person chooses; one without `description` still is not.
    assert.deepEqual([by.get("unscoped")!.applies_to, by.get("unscoped")!.applies_to_from, by.get("unscoped")!.reason], ["both", "suggested", undefined]);
    assert.deepEqual([by.get("notes")!.applies_to, by.get("notes")!.applies_to_from], ["both", "file"]);
    assert.match(by.get("undescribed")!.reason!, /description/u);
    assert.deepEqual([by.get("nested")!.applies_to, by.get("nested")!.applies_to_from], [undefined, undefined], "a Skill that cannot be imported says no 「给谁用」");
    assert.equal(preview.applies_to, "both", "the platform names no plugin's scene: an unscoped Skill pre-selects everyone (BL-b44-coding-scene-enum)");
    assert.match(by.get("linked")!.reason!, /符号链接/u);
    assert.equal(by.get("leaky")!.file_count, 1, "a resource linking out of its Skill is not read");
    assert.equal(by.get("leaky")!.compatibility, "native-only", "and the Skill says it is incomplete");
    assert.equal(preview.package.installed, false);
    assert.match(preview.package.plugin_id, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
    h.nothingWritten();

    // Confirming a Skill the preview did not find importable, someone else's preview, or another project's: refused, nothing written.
    await assert.rejects(h.service.confirm({ preview_id: preview.preview_id, skill_ids: ["linked"], scope: "project" }, who), refused("skills.import_skill_unknown"));
    h.nothingWritten();
    const again = await h.service.preview({ source: { kind: "runtime", runtime_id: "claude-code" } }, who);
    await assert.rejects(h.service.confirm({ preview_id: again.preview_id, skill_ids: ["notes"], scope: "project" }, { ...who, actor_id: "someone-else" }), refused("skills.import_preview_unknown"));
    await assert.rejects(h.service.confirm({ preview_id: again.preview_id, skill_ids: ["notes"], scope: "project" }, { ...who, project_id: "project-two" }), refused("skills.import_preview_unknown"));
    await assert.rejects(h.service.preview({ source: { kind: "runtime", runtime_id: "codex" } }, who), refused("skills.import_source_unavailable"));
    await assert.rejects(h.service.preview({ source: { kind: "project_directory", directory_id: "any" } }, who), refused("skills.import_source_unavailable"));
    h.nothingWritten();
    const native = await h.service.preview({ source: { kind: "runtime", runtime_id: "claude-code" } }, who);
    await h.service.confirm({ preview_id: native.preview_id, skill_ids: ["leaky"], scope: "project" }, who);
    assert.equal(h.kept()[0]?.manifest.methods?.[0]?.native_only_reason, by.get("leaky")!.reason);

  } finally { await h.done(); }
});

test("SKC-10 S-skill-import confirming makes one locally built content package and installs it through the one install path; the folder changing later changes nothing installed; importing again is the upgrade", async () => {
  const h = await harness();
  try {
    await writeSkill(h.skills, "notes", good("notes"), { "references/template.md": "## 模板\n" });
    const long = good("agenda") + "\r\n" + "自身の方法。\r\n".repeat(11_000) + "Do not replace $ARGUMENTS or {{literal}}. 最後の一文🌿";
    await writeSkill(h.skills, "agenda", long);
    const source = { kind: "runtime" as const, runtime_id: "claude-code" as const };
    const first = await h.service.preview({ source }, who);
    const result = await h.service.confirm({ preview_id: first.preview_id, skill_ids: ["notes", "agenda"], scope: "project" }, who);
    assert.deepEqual(result, { plugin_id: first.package.plugin_id });
    const [installed] = h.kept();
    assert.deepEqual(installed!.manifest.entrypoints, []);
    assert.deepEqual(installed!.manifest.methods!.map(method => method.skill_id), ["notes", "agenda"]);
    assert.equal(installed!.agentBodies!.find(body => body.entry_id === "agenda")!.body, long);
    await assert.rejects(h.service.confirm({ preview_id: first.preview_id, skill_ids: ["notes"], scope: "project" }, who), refused("skills.import_preview_unknown"), "a preview is used once");

    // The folder changes: what is installed is the copy the import made.
    await writeFile(join(h.skills, "notes", "SKILL.md"), good("notes", ["when_to_use: 开会以后"]).replace("按步骤做。", "改过的正文。"));
    assert.match(h.kept()[0]!.agentBodies!.find(body => body.entry_id === "notes")!.body, /按步骤做/u);

    // Importing the same source again updates the same versionless Skill package in place (Decision 70 / P1-16).
    const second = await h.service.preview({ source }, who);
    assert.deepEqual([second.package.plugin_id, second.package.installed], [first.package.plugin_id, true]);
    assert.deepEqual(second.candidates.map(item => [item.skill_id, item.change]).sort(), [["agenda", "upgrade"], ["notes", "upgrade"]]);
    await h.service.confirm({ preview_id: second.preview_id, skill_ids: ["notes", "agenda"], scope: "project" }, who);
    const [upgraded] = h.kept();
    assert.deepEqual(upgraded!.manifest.methods!.map(method => method.skill_id), ["notes", "agenda"]);
    assert.match(upgraded!.agentBodies!.find(body => body.entry_id === "notes")!.body, /改过的正文/u);
  } finally { await h.done(); }
});

test("SKC-10 S-skill-import 给谁用: a SKILL.md without applies_to imports with the person's choice, a confirmation without one is refused, an author's value is not overridden, and the pre-selection follows the source", async () => {
  const h = await harness();
  try {
    await writeSkill(h.skills, "notes", good("notes").replace("applies_to: both", "applies_to: assistant"));
    await writeSkill(h.skills, "plain", skillMd(["name: plain", "description: 用户要整理时使用。"]));
    const source = { kind: "runtime" as const, runtime_id: "claude-code" as const }, preview = () => h.service.preview({ source }, who);
    const first = await preview(), by = new Map(first.candidates.map(item => [item.skill_id, item]));
    assert.equal(first.applies_to, "both");
    assert.deepEqual([by.get("plain")!.applies_to, by.get("plain")!.applies_to_from], ["both", "suggested"], "suggested, not yet chosen");
    assert.deepEqual([by.get("notes")!.applies_to, by.get("notes")!.applies_to_from], ["assistant", "file"]);

    // The suggestion alone does not count: a confirmation that names no choice for `plain` is refused, and nothing is written.
    await assert.rejects(h.service.confirm({ preview_id: first.preview_id, skill_ids: ["notes", "plain"], scope: "project" }, who), refused("skills.import_applies_to_invalid"));
    h.nothingWritten();
    // An author's own value is not overridden, even to the suggestion.
    for (const applies_to of [[{ skill_id: "notes", applies_to: "coding" as const }, { skill_id: "plain", applies_to: "coding" as const }],
      [{ skill_id: "notes", applies_to: "assistant" as const }, { skill_id: "plain", applies_to: "coding" as const }]]) {
      await assert.rejects(h.service.confirm({ preview_id: (await preview()).preview_id, skill_ids: ["notes", "plain"], scope: "project", applies_to }, who), refused("skills.import_applies_to_invalid"));
    }
    // A choice for a Skill not chosen, or two for one, is refused too.
    await assert.rejects(h.service.confirm({ preview_id: (await preview()).preview_id, skill_ids: ["notes"], scope: "project", applies_to: [{ skill_id: "plain", applies_to: "both" }] }, who),
      refused("skills.import_applies_to_invalid"));
    await assert.rejects(h.service.confirm({ preview_id: (await preview()).preview_id, skill_ids: ["plain"], scope: "project",
      applies_to: [{ skill_id: "plain", applies_to: "both" }, { skill_id: "plain", applies_to: "coding" }] }, who), refused("skills.import_applies_to_invalid"));
    h.nothingWritten();

    // The person's choice, not the suggestion, is what the signed package says; the author's value stays the author's.
    await h.service.confirm({ preview_id: (await preview()).preview_id, skill_ids: ["notes", "plain"], scope: "project", applies_to: [{ skill_id: "plain", applies_to: "assistant" }] }, who);
    assert.deepEqual(h.kept()[0]!.manifest.methods!.map(method => [method.skill_id, method.applies_to]), [["notes", "assistant"], ["plain", "assistant"]]);
    // Choosing again on the next import updates that Skill's applies_to in place.
    await h.service.confirm({ preview_id: (await preview()).preview_id, skill_ids: ["notes", "plain"], scope: "project", applies_to: [{ skill_id: "plain", applies_to: "both" }] }, who);
    assert.deepEqual(h.kept()[0]!.manifest.methods!.map(method => [method.skill_id, method.applies_to]), [["notes", "assistant"], ["plain", "both"]]);

    // The platform names no plugin scene (BL-b44-coding-scene-enum): every source pre-selects both, the Assistant and every plugin scene.
    for (const runtime_id of CHARACTER_IMPORT_RUNTIMES) assert.equal(suggestedAppliesTo({ kind: "runtime", runtime_id }), "both", runtime_id);
    assert.equal(suggestedAppliesTo({ kind: "project_directory", directory_id: "any" }), "both");
    // A project directory is not a source in this batch (spec §9, 2026-11-08 用户定; BACKLOG): refused before anything is read.
    await assert.rejects(h.service.preview({ source: { kind: "project_directory", directory_id: "any" } }, who), refused("skills.import_source_unavailable"));
  } finally { await h.done(); }
});

test("SKC-10 S-skill-import importing more than 128 Skills succeeds without arbitrary business count cap (only L5 file/package limits apply)", async () => {
  const h = await harness();
  try {
    const count = 135;
    for (let index = 0; index < count; index += 1) await writeSkill(h.skills, `s-${index}`, good(`s-${index}`));
    const preview = await h.service.preview({ source: { kind: "runtime", runtime_id: "claude-code" } }, who);
    assert.equal(preview.candidates.filter(item => item.importable).length, count, "the preview lists them all");
    const confirmed = await h.service.confirm({ preview_id: preview.preview_id, skill_ids: preview.candidates.map(item => item.skill_id), scope: "project" }, who);
    assert.ok(confirmed.plugin_id);
    assert.equal(h.kept()[0]?.manifest.methods?.length, count);
    assert.equal((skillImportActions.confirm.action.input_schema as { properties: { skill_ids: { maxItems?: number } } }).properties.skill_ids.maxItems, undefined);
  } finally { await h.done(); }
});

test("SKC-10 S-skill-import CLI pack packs a folder of Skills with the same packer as the import, refuses a link, and emits an installable package", async () => {
  const h = await harness();
  try {
    const folder = join(h.root, "pack"), skillsDir = join(folder, "skills"), output = join(h.root, "out.json"), lines: string[] = [];
    await writeSkill(skillsDir, "notes", good("notes"), { "references/template.md": "## 模板\n" });
    const out = { stdout: (value: string) => lines.push(value), stderr: (value: string) => lines.push(value) };
    const options = { plugin_uuid: "aa3e670a-4aa5-43ff-869d-b039ad24b771", name: "打包的技能", publisher_id: "example" };
    // `scope: "home"` packs the person's own Skill pack, a member of every partition (user decision 2026-11-28); any other scope is refused.
    await writeFile(join(folder, "pack-content.json"), JSON.stringify({ ...options, scope: "home" }));
    assert.equal(await runPluginCli(["pack", folder, join(h.root, "personal.json")], out), 0, lines.join(""));
    const personal = JSON.parse(await readFile(join(h.root, "personal.json"), "utf8")) as PluginPackageBundle;
    assert.deepEqual(parseContentPackage(personal.payload).manifest.runtime, { scope: "home" });
    lines.length = 0;
    await writeFile(join(folder, "pack-content.json"), JSON.stringify({ ...options, scope: "elsewhere" }));
    assert.equal(await runPluginCli(["pack", folder, join(h.root, "scoped-elsewhere.json")], out), 1);
    const badScope = JSON.parse(lines.join(""));
    assert.deepEqual([badScope.packed, badScope.code, badScope.text_key, badScope.text_args],
      [false, "plugin.package_invalid", "workbench.plugin-cli.error.scope", { file: "pack-content.json", field: "scope", project: "project", home: "home" }]);
    assert.equal(existsSync(join(h.root, "scoped-elsewhere.json")), false, "nothing is written");
    lines.length = 0;
    await writeFile(join(folder, "pack-content.json"), JSON.stringify(options));
    assert.equal(await runPluginCli(["pack", folder, output], out), 0, lines.join(""));
    const bundle = JSON.parse(await readFile(output, "utf8")) as PluginPackageBundle;
    assert.deepEqual(parseContentPackage(bundle.payload).manifest.methods!.map(method => method.skill_id), ["notes"]);
    assert.equal(parseContentPackage(bundle.payload).manifest.runtime, undefined, "packed for a project's partition");
    // The import's packer makes the same package from the same folder.
    const files = new Map([["SKILL.md", Buffer.from(good("notes"))], ["references/template.md", Buffer.from("## 模板\n")]]);
    assert.deepEqual(completeContentPackagePayload(contentPackageDraft({ plugin_uuid: "aa3e670a-4aa5-43ff-869d-b039ad24b771", name: "打包的技能", scope: "project",
      skills: [skillFromFolder(files)] }), { publisher_id: "example" }), bundle.payload);
    assert.equal(parsePluginPackage(bundle).payload.manifest.plugin_uuid, bundle.payload.manifest.plugin_uuid);

    await symlink(join(skillsDir, "notes", "SKILL.md"), join(skillsDir, "notes", "references", "again.md"));
    lines.length = 0;
    assert.equal(await runPluginCli(["pack", folder, join(h.root, "out-2.json")], out), 1);
    const linked = JSON.parse(lines.join(""));
    assert.deepEqual([linked.packed, linked.code, linked.text_key, linked.text_args],
      [false, "plugin.package_invalid", "workbench.plugin-cli.error.symlink", { file: "references/again.md" }]);
    assert.equal(existsSync(join(h.root, "out-2.json")), false, "nothing is written");
  } finally { await h.done(); }
});

for (const scope of ["project", "home"] as const) test(`SKC-10 SPC-15 S-skill-import in a real Host the person imports a local Skills folder through the actions, it installs as a content plugin and its Skills are registered; an Agent or a call without the person's entry is refused (${scope})`, { timeout: 90_000 }, async () => {
  const userHome = await mkdtemp(join(tmpdir(), "molis-work-user-")), was = process.env.HOME;
  process.env.HOME = userHome;
  try {
    await writeSkill(join(userHome, ".claude", "skills"), "notes", good("notes"), { "scripts/run.sh": "echo test\n" });
    await writeSkill(join(userHome, ".claude", "skills"), "plain", skillMd(["name: plain", "description: 用户要整理时使用。"])
      + "\nCompare the Bash and shell examples in the documentation.\n");
    const h = await installedPackageHost();
    try {
      const prior = contentPackageDraft({ plugin_uuid: "2b5e6c27-adfc-43cc-94c1-2c66accc9b4d", name: "Previous publication",
        scope: "home", skills: [skillFromFolder(new Map([["SKILL.md", Buffer.from(good("prior"))]]))] });
      const { preview_id: priorPreview } = await h.client.invoke(h.person, pluginInstallActions.preview, { bundle: { payload: completeContentPackagePayload(prior, { publisher_id: "Example" }) } }) as { preview_id: string };
      await h.client.invoke(h.person, pluginInstallActions.confirm, { preview_id: priorPreview, consent: true });
      const person: ActionCallContext = { ...h.person, permissions: [...h.person.permissions, SKILLS_MANAGE_PERMISSION] };
      const ref = (action: typeof skillImportActions.preview | typeof skillImportActions.confirm) => ({ capability_id: action.capability_id });
      const input = { source: { kind: "runtime", runtime_id: "claude-code" } };
      await assert.rejects(h.client.invoke({ ...caller, permissions: [SKILLS_MANAGE_PERMISSION] }, ref(skillImportActions.preview), input), { code: "actions.forbidden" }, "without the person's protected entry");
      await assert.rejects(h.client.invoke({ ...person, audience: "agent" }, ref(skillImportActions.preview), input), { code: "actions.forbidden" }, "not offered to an Agent");
      const preview = await h.client.invoke(person, ref(skillImportActions.preview), input) as
        { preview_id: string; applies_to: string; candidates: Array<{ skill_id: string; importable: boolean; applies_to_from: string }> };
      assert.deepEqual(preview.candidates.map(item => [item.skill_id, item.importable, item.applies_to_from]).sort(), [["notes", true, "file"], ["plain", true, "suggested"]]);
      assert.equal(preview.applies_to, "both");
      const selected = { skill_ids: ["notes", "plain"], scope, applies_to: [{ skill_id: "plain", applies_to: "coding" }] };
      const result = await h.client.invoke(person, confirming, { preview_id: preview.preview_id, ...selected }) as { plugin_id: string };
      // A personal pack (home) is installed once in the Home's install table and is a member of every partition (user decision 2026-11-28):
      // it runs in this project as a project's pack does, and is listed with its instance's state here.
      const listed = await h.client.invoke(h.person, pluginInstallActions.installed, {}) as
        { plugins: Array<{ plugin_id: string; state: string }> };
      assert.deepEqual(listed.plugins.filter(item => item.plugin_id === result.plugin_id).map(item => item.state), ["running"]);
      assert.deepEqual(homeAgentDefinitions(h.home).methods().filter(item => item.owner_id === result.plugin_id).map(item => item.name).sort(), ["notes", "plain"]);
      await h.reopen();
      const catalog = await h.client.invoke({ ...person, permissions: [...person.permissions, SKILLS_READ_PERMISSION] },
        { capability_id: skillCatalogActions.list.capability_id }, {}) as { skills: SkillCatalogEntry[] };
      const imported = catalog.skills.find(skill => skill.pack.plugin_id === result.plugin_id && skill.ref.skill_id === "notes")!;
      assert.equal(imported.pack.authored_here, undefined, "a folder import is separate from the personal editor");
      assert.equal(imported.state, "auto");
      assert.equal(imported.availability.available, false);
      if (!imported.availability.available) assert.equal(imported.availability.reason, "native_only");
      const plain = catalog.skills.find(skill => skill.pack.plugin_id === result.plugin_id && skill.ref.skill_id === "plain")!;
      assert.deepEqual(plain.availability, { available: true }, "mentioning Bash in prose has no effect on portability");

      // The next preview reads the package selected by the install row.
      await writeFile(join(userHome, ".claude", "skills", "notes", "SKILL.md"), good("notes").replace("按步骤做。", "更新后的正文。"));
      const nextPreview = async () => (await h.client.invoke(person, ref(skillImportActions.preview), input) as { preview_id: string }).preview_id;
      const unauthorized = await nextPreview();
      await assert.rejects(h.client.invoke({ ...person, permissions: [SKILLS_MANAGE_PERMISSION] }, confirming, { preview_id: unauthorized, ...selected }), refused("actions.forbidden"));

      const next = await h.client.invoke(person, confirming, { preview_id: await nextPreview(), ...selected }) as typeof result;
      assert.deepEqual(next, result);
      const store = new PluginPackageStore(h.home);
      const upgraded = store.load(next.plugin_id).packaged!;
      assert.equal(upgraded.manifest.plugin_uuid, next.plugin_id);
      assert.deepEqual(upgraded.manifest.methods?.map(method => method.skill_id), ["notes", "plain"]);
      assert.match(upgraded.agentBodies?.find(body => body.entry_id === "notes")?.body ?? "", /更新后的正文/);
    } finally { await h.close(); }
  } finally {
    if (was === undefined) delete process.env.HOME; else process.env.HOME = was;
    await rm(userHome, { recursive: true, force: true });
  }
});


test("SPC-15 S-skill-import a retained 9.0.0 makes the final import exceed the budget without restoring public metadata", { timeout: 90_000 }, async t => {
  const userHome = await mkdtemp(join(tmpdir(), "molis-skill-budget-user-"));
  const mockedHome = t.mock.method(os, "homedir", () => userHome);
  syncBuiltinESMExports();
  t.after(async () => { mockedHome.mock.restore(); syncBuiltinESMExports(); await rm(userHome, { recursive: true, force: true }); });
  const skillsDir = join(userHome, ".claude", "skills"), markdown = good("notes");
  await writeSkill(skillsDir, "notes", markdown);
  const h = await installedPackageHost();
  t.after(h.close);
  const person: ActionCallContext = { ...h.person, permissions: [...h.person.permissions, SKILLS_MANAGE_PERMISSION] };
  const preview = async () => await h.client.invoke(person, skillImportActions.preview, { source: { kind: "runtime", runtime_id: "claude-code" } }) as SkillImportPreview;
  const pluginId = (await preview()).package.plugin_id, body = Buffer.from(markdown);
  const pack = { plugin_uuid: pluginId, name: `从 ${externalTool("claude-code").display_name} 导入的技能`, scope: "project" as const };
  const retained = contentPackageDraft({ ...pack, skills: [skillFromFolder(new Map([["SKILL.md", body]]))] });
  const { preview_id } = await h.client.invoke(person, pluginInstallActions.preview, { bundle: { payload: completeContentPackagePayload(retained, { publisher_id: "Example" }) } }) as { preview_id: string };
  await h.client.invoke(person, pluginInstallActions.confirm, { preview_id, consent: true });
  await h.control("uninstall", { plugin_id: pluginId, keep_data: true });

  // The current selection fits exactly in the provisional version. With the retained release, its changed Skill takes version 10.
  const chunk = Buffer.alloc(SKILL_LIMITS.fileBytes, "x");
  const chunkCount = Math.floor(SKILL_LIMITS.packageBytes / SKILL_LIMITS.fileBytes);
  const files = new Map<string, Buffer>([["SKILL.md", body]]);
  for (let index = 0; index < chunkCount; index++) files.set(`assets/chunk-${index}.txt`, chunk);
  const manifestBytes = () => {
    const skill = skillFromFolder(files), { manifest } = contentPackageDraft({ ...pack, skills: [{ ...skill, files: new Map() }] });
    return Buffer.byteLength(JSON.stringify({ ...manifest, publisher: { publisher_id: "molis-home" } }));
  };
  const tailBytes = SKILL_LIMITS.packageBytes - body.length - (chunkCount - 1) * chunk.length - manifestBytes();
  assert.ok(tailBytes > 0 && tailBytes < chunk.length);
  files.set(`assets/chunk-${chunkCount - 1}.txt`, chunk.subarray(0, tailBytes));
  assert.equal([...files.values()].reduce((bytes, file) => bytes + file.length, manifestBytes()), SKILL_LIMITS.packageBytes);
  // Push the final package 16 bytes over SKILL_LIMITS.packageBytes so confirm refuses without touching the retained release.
  files.set("SKILL.md", Buffer.concat([body, Buffer.from("0123456789abcdef")]));
  await mkdir(join(skillsDir, "notes", "assets"));
  for (const [path, bytes] of files) await writeFile(join(skillsDir, "notes", path), bytes);
  const next = await preview();
  assert.equal(next.package.installed, false);
  assert.equal(next.candidates.find(skill => skill.skill_id === "notes")?.importable, true);
  await assert.rejects(h.client.invoke(person, confirming, { preview_id: next.preview_id, skill_ids: ["notes"], scope: "project" }),
    error => refused("plugin.declaration_invalid")(error) && reasons(error).some(reason => reason.includes("The content package exceeds")));
  assert.deepEqual(new PluginPackageStore(h.home).releasesOf(pluginId).map(pkg => pkg.manifest.methods!.map(method => method.skill_id)), [["notes"]]);
});

test("SKC-10 S-skill-import cancelled or revoked imports cannot commit after asynchronous reads", async () => {
  for (const stage of ["source", "commit"] as const) for (const reason of ["cancelled", "forbidden"] as const) {
    let waiting = false, entered!: () => void, resume!: () => void;
    const reached = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { resume = resolve; });
    const hook = async () => { if (waiting) { entered(); await held; } };
    const h = await harness(stage === "source" ? { installed: hook } : { committing: hook });
    try {
      await writeSkill(h.skills, "notes", good("notes"));
      const preview = await h.service.preview({ source: { kind: "runtime", runtime_id: "claude-code" } }, who);
      const controller = new AbortController(); let revoked = false;
      const context: ActionCallContext = { ...who, audience: "user", principal: { kind: "human", entry: "workbench" }, call_id: "cancel-import", permissions: [...PLUGIN_INSTALL_PERMISSIONS, SKILLS_MANAGE_PERMISSION],
        signal: controller.signal,
        assert_authority_current: reference => {
          if (revoked && reference?.capability_id === confirming.capability_id && reference.provider_id === confirming.provider_id) {
            throw new ActionError("actions.forbidden", "import confirmation revoked", { text_key: "" });
          }
        },
        user_action: { source: "web", conversation_ref: "test", message_ref: "confirm" } };
      waiting = true;
      const pending = h.actions.invoke(context, confirming, { preview_id: preview.preview_id, skill_ids: ["notes"], scope: "project" });
      const rejected = assert.rejects(pending, refused(`actions.${reason}`));
      await reached;
      if (reason === "cancelled") controller.abort(new ActionError("actions.cancelled", "cancelled", { text_key: "" })); else revoked = true;
      resume(); await rejected;
      assert.equal(existsSync(join(h.home, "plugin-packages")), false, "no package committed");
      assert.deepEqual(h.records, [], "no install committed");
    } finally { resume(); await h.done(); }
  }
});

test("SKC-10 imports span projects, selections and uninstall retain a single current package per UUID", async () => {
  const h = await harness();
  try {
    await writeSkill(h.skills, "notes", good("notes"));
    await writeSkill(h.skills, "plain", skillMd(["name: plain", "description: 整理时用。"]));
    const source = { kind: "runtime" as const, runtime_id: "claude-code" as const };
    const importInto = async (project: string, ids: string[], appliesTo: "assistant" | "coding" = "assistant") => {
      const person = { ...who, project_id: project }, preview = await h.service.preview({ source }, person);
      return h.service.confirm({ preview_id: preview.preview_id, skill_ids: ids, scope: "project",
        ...(ids.includes("plain") ? { applies_to: [{ skill_id: "plain", applies_to: appliesTo }] } : {}) }, person);
    };
    const first = await importInto(who.project_id, ["notes", "plain"]);
    await writeSkill(h.skills, "notes", good("notes").replace("按步骤做。", "新的正文。"));
    const second = await importInto("project-two", ["notes", "plain"], "coding");
    const third = await importInto("project-three", ["plain"]);
    h.records.splice(0);
    const fourth = await importInto(who.project_id, ["notes", "plain"]);
        assert.equal(new Set([first, second, third, fourth].map(row => row.plugin_id)).size, 1);
    const current = h.recordsFor(who.project_id).find(item => item.plugin_id === first.plugin_id)!;
    const kept = h.packages.load(first.plugin_id, current.package_digest);
    assert.deepEqual(kept.packaged.manifest.methods!.map(method => method.skill_id).sort(), ["notes", "plain"]);
  } finally { await h.done(); }
});

test("BL-skill-settings-installed-plugin-scenes S-skill-import: local Skill import lists active third-party sandbox scenes, binds them in scope, and refuses them immediately after disable", sandboxTimeout, async () => {
  const userHome = await mkdtemp(join(tmpdir(), "molis-work-import-scenes-")), was = process.env.HOME;
  process.env.HOME = userHome;
  try {
    await writeSkill(join(userHome, ".claude", "skills"), "plain", skillMd(["name: plain", "description: 整理田野记录时使用。"]));
    const h = await installedPackageHost();
    try {
      const person: ActionCallContext = { ...h.person, permissions: [...h.person.permissions, SKILLS_MANAGE_PERMISSION, SKILLS_READ_PERMISSION] };
      const previewRef = { capability_id: skillImportActions.preview.capability_id };
      const input = { source: { kind: "runtime", runtime_id: "claude-code" } };

      await h.install(codeBundle(packageAuthor(), undefined, { pluginId: "385463a2-081a-4f64-9ec0-c017954d5bc8", name: "Import Scene", memoryScene: "import-scene" }));

      const preview = await h.client.invoke(person, previewRef, input) as { preview_id: string; scenes?: Array<{ scene: string; name: string; scope?: string }> };
      assert.ok(preview.scenes?.some(row => row.scene === "import-scene" && row.name === "Import Scene" && row.scope === "project"));

      // Binding to a project-only scene when confirming into `home` scope is refused.
      await assert.rejects(
        h.client.invoke(person, confirming, { preview_id: preview.preview_id, skill_ids: ["plain"], scope: "home", applies_to: [{ skill_id: "plain", applies_to: "import-scene" }] }),
        refused("skills.import_applies_to_invalid"),
      );

      // Binding to the active scene in `project` scope succeeds.
      const preview2 = await h.client.invoke(person, previewRef, input) as { preview_id: string };
      const imported = await h.client.invoke(person, confirming, {
        preview_id: preview2.preview_id, skill_ids: ["plain"], scope: "project", applies_to: [{ skill_id: "plain", applies_to: "import-scene" }],
      }) as { plugin_id: string };
      const catalog = await h.client.invoke(person, { capability_id: skillCatalogActions.list.capability_id }, {}) as { skills: SkillCatalogEntry[] };
      assert.equal(catalog.skills.find(skill => skill.pack.plugin_id === imported.plugin_id && skill.ref.skill_id === "plain")?.applies_to, "import-scene");

      // Disabling the plugin immediately removes the scene from preview and refuses confirm.
      await h.control("disable", { plugin_id: "385463a2-081a-4f64-9ec0-c017954d5bc8" });
      const preview3 = await h.client.invoke(person, previewRef, input) as { preview_id: string; scenes?: Array<{ scene: string }> };
      assert.equal(preview3.scenes?.some(row => row.scene === "import-scene"), false);
      await assert.rejects(
        h.client.invoke(person, confirming, { preview_id: preview3.preview_id, skill_ids: ["plain"], scope: "project", applies_to: [{ skill_id: "plain", applies_to: "import-scene" }] }),
        refused("skills.import_applies_to_invalid"),
      );
    } finally { await h.close(); }
  } finally {
    if (was === undefined) delete process.env.HOME; else process.env.HOME = was;
    await rm(userHome, { recursive: true, force: true });
  }
});

test("BL directory import: one read bound to the person and project, expires, and confirmation uses the snapshot", async () => {
  let now = 1_000, picked = "";
  const directories = new SkillImportDirectories(async () => ({ status: "picked", path: picked }), () => now);
  const f = await harness({ directories });
  try {
    picked = join(f.root, "project-skills");
    await writeSkill(picked, "local-skill", good("local-skill"));
    await mkdir(join(picked, ".git")); await writeFile(join(picked, ".git", "ignored"), "not a skill");
    const choose = () => f.importer.selectDirectory(who, async () => {});
    const preview = (directory_id: string, person = who) => f.service.preview({ source: { kind: "project_directory", directory_id } }, person);
    const first = await choose(); assert.equal(first.status, "picked");
    await assert.rejects(preview(first.directory_id!, { ...who, project_id: "another-project" }), refused("skills.import_source_unavailable"));
    await assert.rejects(preview(first.directory_id!, { ...who, actor_id: "another-person" }), refused("skills.import_source_unavailable"));
    const found = await preview(first.directory_id!);
    assert.equal(found.candidates[0]?.name, "local-skill"); f.nothingWritten();
    await assert.rejects(preview(first.directory_id!), refused("skills.import_source_unavailable"));
    await writeFile(join(picked, "local-skill", "SKILL.md"), good("changed-after-preview"));
    await f.service.confirm({ preview_id: found.preview_id, skill_ids: ["local-skill"], scope: "project" }, who);
    assert.equal(f.kept()[0].manifest.methods?.[0].skill_id, "local-skill");
    const expired = await choose(); now += 5 * 60_000;
    await assert.rejects(preview(expired.directory_id!), refused("skills.import_source_unavailable"));
    await assert.rejects(preview(picked), refused("skills.import_source_unavailable"), "a path cannot stand in for a picker grant");
    const replaced = await choose(); const latest = await choose();
    await assert.rejects(preview(replaced.directory_id!), refused("skills.import_source_unavailable"));
    const attempts = await Promise.allSettled([preview(latest.directory_id!), preview(latest.directory_id!)]);
    assert.equal(attempts.filter(row => row.status === "fulfilled").length, 1);
  } finally { await f.done(); }
});

test("BL directory import refuses an outside skill root, outside resource and a replaced selected root", async () => {
  let picked = "";
  const directories = new SkillImportDirectories(async () => ({ status: "picked", path: picked }));
  const f = await harness({ directories });
  try {
    picked = join(f.root, "picked"); await mkdir(picked);
    const outside = join(f.root, "outside"); await writeSkill(outside, "secret-skill", good("secret-skill"));
    const attempt = async () => {
      const selected = await f.importer.selectDirectory(who, async () => {});
      return f.service.preview({ source: { kind: "project_directory", directory_id: selected.directory_id! } }, who);
    };
    await symlink(join(outside, "secret-skill"), join(picked, "escape"));
    await assert.rejects(attempt(), refused("skills.import_source_unavailable")); f.nothingWritten();
    await rm(join(picked, "escape"));
    await writeSkill(picked, "local", good("local"));
    await mkdir(join(picked, "local", "references"));
    await symlink(join(outside, "secret-skill", "SKILL.md"), join(picked, "local", "references", "escape.md"));
    await assert.rejects(attempt(), refused("skills.import_source_unavailable")); f.nothingWritten();
    const selected = await f.importer.selectDirectory(who, async () => {});
    await rm(picked, { recursive: true }); await symlink(outside, picked);
    await assert.rejects(f.service.preview({ source: { kind: "project_directory", directory_id: selected.directory_id! } }, who), refused("skills.import_source_unavailable"));
  } finally { await f.done(); }
});

test("BL directory import accepts a standalone skill repository and excludes Git metadata and Finder files", async () => {
  let picked = "";
  const f = await harness({ directories: new SkillImportDirectories(async () => ({ status: "picked", path: picked })) });
  try {
    await writeSkill(f.root, "standalone", good("standalone")); picked = join(f.root, "standalone");
    await mkdir(join(picked, ".git")); await writeFile(join(picked, ".git", "config"), "private repository metadata");
    await writeFile(join(picked, ".DS_Store"), Buffer.from([0, 1, 2]));
    const selected = await f.importer.selectDirectory(who, async () => {});
    const preview = await f.service.preview({ source: { kind: "project_directory", directory_id: selected.directory_id! } }, who);
    assert.equal(preview.candidates[0]?.name, "standalone");
    await f.service.confirm({ preview_id: preview.preview_id, skill_ids: ["standalone"], scope: "project" }, who);
    assert.equal(f.kept().length, 1);
    assert.equal(JSON.stringify(f.kept()).includes("private repository metadata"), false);
  } finally { await f.done(); }
});

test("BL-skill-import-followups ① preview reports installed_skills, change, file_count and bytes across fresh import, cancel, and re-import additions/updates/removals", async () => {
  const h = await harness();
  try {
    const notesMd = good("notes"), notesRef = "## 模板\n";
    const legacyMd = good("legacy");
    await writeSkill(h.skills, "notes", notesMd, { "references/template.md": notesRef });
    await writeSkill(h.skills, "legacy", legacyMd);
    const source = { kind: "runtime" as const, runtime_id: "claude-code" as const };

    // Fresh import: installed_skills is empty, every candidate is `new` with exact file_count and bytes.
    const fresh = await h.service.preview({ source }, who);
    assert.equal(fresh.package.installed, false);
    assert.deepEqual(fresh.installed_skills, []);
    const freshById = new Map(fresh.candidates.map(c => [c.skill_id, c]));
    assert.deepEqual(
      [freshById.get("notes")!.change, freshById.get("notes")!.file_count, freshById.get("notes")!.bytes],
      ["new", 2, Buffer.byteLength(notesMd) + Buffer.byteLength(notesRef)],
    );
    assert.deepEqual(
      [freshById.get("legacy")!.change, freshById.get("legacy")!.file_count, freshById.get("legacy")!.bytes],
      ["new", 1, Buffer.byteLength(legacyMd)],
    );

    // Cancelling before confirm writes nothing.
    h.nothingWritten();

    // Confirm fresh import.
    await h.service.confirm({ preview_id: fresh.preview_id, skill_ids: ["notes", "legacy"], scope: "project" }, who);
    assert.deepEqual(h.kept()[0]!.manifest.methods!.map(m => m.skill_id).sort(), ["legacy", "notes"]);

    // Modify `notes`, delete `legacy` from source, and add `fresh-one`.
    await writeFile(join(h.skills, "notes", "SKILL.md"), good("notes").replace("按步骤做。", "新版步骤。"));
    await rm(join(h.skills, "legacy"), { recursive: true, force: true });
    await writeSkill(h.skills, "fresh-one", good("fresh-one"));

    const reimport = await h.service.preview({ source }, who);
    assert.equal(reimport.package.installed, true);
    assert.deepEqual(
      reimport.installed_skills.map(s => [s.skill_id, s.name]).sort(),
      [["legacy", "legacy"], ["notes", "notes"]],
    );
    const reById = new Map(reimport.candidates.map(c => [c.skill_id, c]));
    assert.equal(reById.get("notes")!.change, "upgrade");
    assert.equal(reById.get("fresh-one")!.change, "new");
    assert.equal(reById.has("legacy"), false);

    // Cancelling the re-import (never calling confirm) leaves the previously installed package intact.
    assert.deepEqual(h.kept()[0]!.manifest.methods!.map(m => m.skill_id).sort(), ["legacy", "notes"]);

    // Confirming a subset (`fresh-one` only, omitting `notes` as well as missing `legacy`) replaces the package.
    await h.service.confirm({ preview_id: reimport.preview_id, skill_ids: ["fresh-one"], scope: "project" }, who);
    assert.deepEqual(h.kept()[0]!.manifest.methods!.map(m => m.skill_id), ["fresh-one"]);
  } finally { await h.done(); }
});

test("BL-skill-import-followups ② Home skill import actions accept absent project_id as personal space while preserving direct-human, general install project_id, cross-scope, and async revocation checks", async () => {
  let picked = "";
  const directories = new SkillImportDirectories(async () => ({ status: "picked", path: picked }));
  const h = await harness({ directories });
  try {
    await writeSkill(h.skills, "notes", good("notes"));
    await writeSkill(h.skills, "agenda", good("agenda"));
    picked = join(h.root, "home-dir-skills");
    await writeSkill(picked, "dir-skill", good("dir-skill"));

    const user_action = { source: "web" as const, conversation_ref: "home", message_ref: "msg-1" };
    const homeContext = (projectId: string | null | undefined = null, extra: Partial<ActionCallContext> = {}): ActionCallContext => ({
      actor_id: LOCAL_PERSON_ACTOR_ID,
      ...(projectId !== undefined ? { project_id: projectId } : {}),
      audience: "user",
      principal: { kind: "human", entry: "workbench" },
      permissions: [...PLUGIN_INSTALL_PERMISSIONS, SKILLS_MANAGE_PERMISSION],
      user_action,
      ...extra,
    } as ActionCallContext);
    const source = { kind: "runtime" as const, runtime_id: "claude-code" as const };
    const previewRef = { capability_id: skillImportActions.preview.capability_id, provider_id: "plugin-install" };
    const selectRef = { capability_id: skillImportActions.selectDirectory.capability_id, provider_id: "plugin-install" };

    // General plugin install actions MUST still require project_id.
    const bundle = codeBundle(packageAuthor());
    await assert.rejects(
      h.actions.invoke(homeContext(null), { capability_id: pluginInstallActions.preview.capability_id, provider_id: "plugin-install" }, { bundle }),
      refused("actions.project_required"),
    );

    // Direct-human authorization (user_action + isDirectHuman) is strictly preserved for skill import actions without project_id.
    await assert.rejects(h.actions.invoke(homeContext(null, { user_action: undefined }), previewRef, { source }), refused("actions.forbidden"));
    await assert.rejects(h.actions.invoke(homeContext(null, { delegated_by: "plugin-a" }), previewRef, { source }), refused("actions.forbidden"));
    await assert.rejects(
      h.actions.invoke(homeContext(null, { judgment_use: { use_id: "scene-1" } }), previewRef, { source }),
      refused("actions.forbidden"),
    );

    // Preview succeeds with project_id: null AND with project_id omitted (undefined).
    const previewNull = await h.actions.invoke(homeContext(null), previewRef, { source }) as SkillImportPreview;
    assert.equal(previewNull.package.installed, false);
    assert.deepEqual(previewNull.installed_skills, []);
    assert.deepEqual(previewNull.candidates.map(c => c.skill_id).sort(), ["agenda", "notes"]);

    // A Home preview cannot be confirmed into scope: "project" (preview remains unconsumed) or from a project caller.
    await assert.rejects(
      h.actions.invoke(homeContext(null), confirming, { preview_id: previewNull.preview_id, skill_ids: ["notes"], scope: "project" }),
      refused("skills.scope_mismatch"),
    );
    await assert.rejects(
      h.actions.invoke(homeContext("project-one"), confirming, { preview_id: previewNull.preview_id, skill_ids: ["notes"], scope: "home" }),
      refused("skills.import_preview_unknown"),
    );

    // Confirming with scope: "home" and project_id omitted (undefined) succeeds and installs into personal space.
    const confirmed = await h.actions.invoke(homeContext(undefined), confirming, {
      preview_id: previewNull.preview_id, skill_ids: ["notes", "agenda"], scope: "home",
    }) as { plugin_id: string };
    assert.equal(confirmed.plugin_id, previewNull.package.plugin_id);
    assert.deepEqual(
      h.recordsFor(PERSONAL_SPACE_PROJECT_ID).map(r => r.plugin_id),
      [confirmed.plugin_id],
    );

    // Re-previewing without project_id reports the installed home skills and marks matching candidates as upgrade.
    const nextPreview = await h.actions.invoke(homeContext(undefined), previewRef, { source }) as SkillImportPreview;
    assert.equal(nextPreview.package.installed, true);
    assert.deepEqual(nextPreview.installed_skills.map(s => s.skill_id).sort(), ["agenda", "notes"]);
    assert.deepEqual(nextPreview.candidates.map(c => [c.skill_id, c.change]).sort(), [["agenda", "upgrade"], ["notes", "upgrade"]]);

    // Directory selection + preview + confirm also work without project_id and reject cross-scope reads.
    const pickedDir = await h.actions.invoke(homeContext(null), selectRef, {}) as { status: string; directory_id?: string };
    assert.equal(pickedDir.status, "picked");
    await assert.rejects(
      h.actions.invoke(homeContext("project-one"), previewRef, { source: { kind: "project_directory", directory_id: pickedDir.directory_id! } }),
      refused("skills.import_source_unavailable"),
    );
    const dirPreview = await h.actions.invoke(homeContext(undefined), previewRef, { source: { kind: "project_directory", directory_id: pickedDir.directory_id! } }) as SkillImportPreview;
    assert.deepEqual(dirPreview.candidates.map(c => c.skill_id), ["dir-skill"]);
    const dirConfirmed = await h.actions.invoke(homeContext(null), confirming, { preview_id: dirPreview.preview_id, skill_ids: ["dir-skill"], scope: "home" }) as { plugin_id: string };
    assert.equal(dirConfirmed.plugin_id, dirPreview.package.plugin_id);
  } finally { await h.done(); }
});

test("BL-skill-import-followups ② async revocation before confirm rejects Home import without project_id and writes nothing", async () => {
  let waiting = false, entered!: () => void, resume!: () => void;
  const reached = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { resume = resolve; });
  const h = await harness({ committing: async () => { if (waiting) { entered(); await held; } } });
  try {
    await writeSkill(h.skills, "notes", good("notes"));
    const previewRef = { capability_id: skillImportActions.preview.capability_id, provider_id: "plugin-install" };
    const homeCaller: ActionCallContext = {
      actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" },
      permissions: [...PLUGIN_INSTALL_PERMISSIONS, SKILLS_MANAGE_PERMISSION],
      user_action: { source: "web", conversation_ref: "home", message_ref: "revoke-test" },
    };
    const preview = await h.actions.invoke(homeCaller, previewRef, { source: { kind: "runtime", runtime_id: "claude-code" } }) as SkillImportPreview;
    let revoked = false;
    waiting = true;
    const pending = h.actions.invoke({
      ...homeCaller,
      assert_authority_current: ref => {
        if (revoked && ref?.capability_id === confirming.capability_id && ref.provider_id === confirming.provider_id) {
          throw new ActionError("actions.forbidden", "home import confirmation revoked", { text_key: "" });
        }
      },
    }, confirming, { preview_id: preview.preview_id, skill_ids: ["notes"], scope: "home" });
    const rejected = assert.rejects(pending, refused("actions.forbidden"));
    await reached;
    revoked = true;
    resume();
    await rejected;
    assert.equal(existsSync(join(h.home, "plugin-packages")), false, "no package committed");
    assert.deepEqual(h.recordsFor(PERSONAL_SPACE_PROJECT_ID), [], "no personal install committed");
  } finally { resume(); await h.done(); }
});

test("BL-skill-import-followups ①+② real Host end-to-end: Home import without project_id and project import with project_id handle re-import removals", { timeout: 90_000 }, async t => {
  const userHome = await mkdtemp(join(tmpdir(), "molis-skill-home-e2e-"));
  const mockedHome = t.mock.method(os, "homedir", () => userHome);
  syncBuiltinESMExports();
  t.after(async () => { mockedHome.mock.restore(); syncBuiltinESMExports(); await rm(userHome, { recursive: true, force: true }); });

  await writeSkill(join(userHome, ".claude", "skills"), "notes", good("notes"), { "references/guide.md": "guide\n" });
  await writeSkill(join(userHome, ".claude", "skills"), "legacy", good("legacy"));
  const f = await serveHomeRuntime(t);
  // Cold-start Home: personal partition is NOT pre-opened before skills.import.preview/confirm without project_id.

  const homeCaller: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: [...PLUGIN_INSTALL_PERMISSIONS, SKILLS_MANAGE_PERMISSION, SKILLS_READ_PERMISSION],
    user_action: { source: "web", conversation_ref: "home", message_ref: "home-import" },
  };
  const homeClient = f.host.homeActionClient();
  const source = { kind: "runtime" as const, runtime_id: "claude-code" as const };

  // Home import with project_id: null
  const firstHome = await homeClient.invoke(homeCaller, skillImportActions.preview, { source }) as SkillImportPreview;
  assert.equal(firstHome.package.installed, false);
  assert.deepEqual(firstHome.installed_skills, []);
  await assert.rejects(
    homeClient.invoke(homeCaller, skillImportActions.confirm, { preview_id: firstHome.preview_id, skill_ids: ["notes"], scope: "project" }),
    refused("skills.scope_mismatch"),
  );
  const homeInstalled = await homeClient.invoke(homeCaller, skillImportActions.confirm, {
    preview_id: firstHome.preview_id, skill_ids: ["notes", "legacy"], scope: "home",
  }) as { plugin_id: string };
  const homeCatalog1 = await homeClient.invoke(homeCaller, skillCatalogActions.list, {}) as { skills: SkillCatalogEntry[] };
  assert.deepEqual(
    homeCatalog1.skills.filter(s => s.pack.plugin_id === homeInstalled.plugin_id).map(s => s.ref.skill_id).sort(),
    ["legacy", "notes"],
  );

  // Re-import in Home without project_id: remove `legacy` from source, add `added`, uncheck `notes` on confirm.
  await rm(join(userHome, ".claude", "skills", "legacy"), { recursive: true, force: true });
  await writeSkill(join(userHome, ".claude", "skills"), "added", good("added"));
  const secondHome = await homeClient.invoke(homeCaller, skillImportActions.preview, { source }) as SkillImportPreview;
  assert.equal(secondHome.package.installed, true);
  assert.deepEqual(secondHome.installed_skills.map(s => s.skill_id).sort(), ["legacy", "notes"]);
  assert.deepEqual(secondHome.candidates.map(c => [c.skill_id, c.change]).sort(), [["added", "new"], ["notes", "upgrade"]]);
  await homeClient.invoke(homeCaller, skillImportActions.confirm, {
    preview_id: secondHome.preview_id, skill_ids: ["added"], scope: "home",
  });
  const homeCatalog2 = await homeClient.invoke(homeCaller, skillCatalogActions.list, {}) as { skills: SkillCatalogEntry[] };
  assert.deepEqual(
    homeCatalog2.skills.filter(s => s.pack.plugin_id === homeInstalled.plugin_id).map(s => s.ref.skill_id),
    ["added"],
  );

  // Project-scoped import WITH project_id from a separate runtime source (`codex`)
  await writeSkill(join(userHome, ".codex", "skills"), "proj-a", good("proj-a"));
  await writeSkill(join(userHome, ".codex", "skills"), "proj-b", good("proj-b"));
  const project = await f.project("Skill Import Project");
  const projectCaller: ActionCallContext = { ...homeCaller, project_id: project.project_id };
  const projectClient = f.host.actionClient(project.reference);
  const codexSource = { kind: "runtime" as const, runtime_id: "codex" as const };
  const firstProj = await projectClient.invoke(projectCaller, skillImportActions.preview, { source: codexSource }) as SkillImportPreview;
  assert.equal(firstProj.package.installed, false);
  assert.deepEqual(firstProj.installed_skills, []);
  const projInstalled = await projectClient.invoke(projectCaller, skillImportActions.confirm, {
    preview_id: firstProj.preview_id, skill_ids: ["proj-a", "proj-b"], scope: "project",
  }) as { plugin_id: string };
  const secondProj = await projectClient.invoke(projectCaller, skillImportActions.preview, { source: codexSource }) as SkillImportPreview;
  assert.equal(secondProj.package.installed, true);
  assert.deepEqual(secondProj.installed_skills.map(s => s.skill_id).sort(), ["proj-a", "proj-b"]);
  await projectClient.invoke(projectCaller, skillImportActions.confirm, {
    preview_id: secondProj.preview_id, skill_ids: ["proj-a"], scope: "project",
  });
  const projCatalog = await projectClient.invoke(projectCaller, skillCatalogActions.list, {}) as { skills: SkillCatalogEntry[] };
  assert.deepEqual(
    projCatalog.skills.filter(s => s.pack.plugin_id === projInstalled.plugin_id).map(s => s.ref.skill_id),
    ["proj-a"],
  );
});

test("S-skill-import C-03 a link inside a Skill is judged by what it leads to: credentials stay out, a root the person chose stays readable", async t => {
  const home = await mkdtemp(join(tmpdir(), "skill-import-links-")), root = join(home, "custom"), skill = join(root, "skills/safe");
  t.after(() => rm(home, { recursive: true, force: true }));
  const discover = createCharacterDiscovery({ userHome: home, env: { PATH: "" }, now: () => AT });
  const put = async (path: string, text: string) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, text); };
  await put(join(skill, "SKILL.md"), "Read references."); await put(join(skill, "references/guide.md"), "Guide.");
  await put(join(skill, ".env"), "PRIVATE"); await put(join(skill, ".aws/notes.md"), "PRIVATE"); await put(join(skill, ".config/gcloud/a.txt"), "PRIVATE");
  await symlink(".env", join(skill, "settings.txt")); await symlink(".aws", join(skill, "cloud")); await symlink(".config/gcloud/a.txt", join(skill, "a.txt"));
  await symlink("references/guide.md", join(skill, "guide.md"));
  // A Skill folder that is itself a link to a credential folder of the same source.
  await put(join(root, ".ssh/SKILL.md"), "PRIVATE"); await symlink("../.ssh", join(root, "skills/keys"));
  const { snapshot } = discover.discover({ runtime_id: "codex", config_root: root })[0]!;
  assert.deepEqual(snapshot.skills.map(item => item.files.map(file => file.path)), [["SKILL.md", "guide.md", "references/guide.md"]]);
  assert.equal(JSON.stringify(snapshot).includes("PRIVATE"), false);
  // The same through a folder above the Skills: the project's own `.agents` leads to its `.ssh`.
  const project = join(home, "project");
  await put(join(project, ".ssh/skills/own/SKILL.md"), "PRIVATE"); await symlink(".ssh", join(project, ".agents"));
  assert.deepEqual(discover.discover({ runtime_id: "codex", config_root: root, project_root: project })[0]!.snapshot.skills.map(item => item.name), ["safe"]);
  await put(join(project, ".ssh/CLAUDE.md"), "PRIVATE"); await put(join(project, ".ssh/rules/r.md"), "PRIVATE"); await symlink(".ssh", join(project, ".claude"));
  await put(join(project, "CLAUDE.md"), "Project rule."); await mkdir(join(home, ".claude"));
  assert.deepEqual(discover.discover({ runtime_id: "claude-code", project_root: project })[0]!.snapshot.rules.map(rule => rule.content), ["Project rule."]);
  // A runtime's own folder was not chosen by the person either.
  await put(join(home, ".aws/skills/own/SKILL.md"), "PRIVATE"); await put(join(home, ".aws/AGENTS.md"), "PRIVATE"); await symlink(".aws", join(home, ".codex"));
  assert.doesNotMatch(JSON.stringify(discover.discover({ runtime_id: "codex" })), /PRIVATE/u);
  const chosen = join(home, ".ssh/tool");
  await put(join(chosen, "skills/own/SKILL.md"), "Own."); await put(join(chosen, "skills/own/note.md"), "Note."); await symlink("note.md", join(chosen, "skills/own/link.md"));
  const own = discover.discover({ runtime_id: "codex", config_root: chosen })[0]!;
  assert.deepEqual(own.snapshot.skills.map(item => item.files.map(file => file.path)), [["SKILL.md", "link.md", "note.md"]]);
});
