import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginInstanceRecord, PluginManifest, PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MemoryPluginConsentLedger, PluginRuntime, SqlitePluginRuntimeRepository, resolvePluginActivation } from "@molis-ai/molis-work-plugin-runtime";
import { PluginInstallService, PluginPackageStore, homeAgentDefinitions, pluginControlActions, pluginInstallActions } from "@molis-ai/molis-work-app-local-host";
import { SKILLS_PERMISSIONS, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { CONTENT_PLUGIN_ID, MEETING_NOTES, contentPackageParts, contentPayload, forgedBundle, signedContentPackage, type ContentPackageOptions } from "./fixtures/content-package.js";
import { caller, installedPackageHost } from "./fixtures/signed-package-host.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import { newPublisher } from "./fixtures/code-package.js";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";

// S-content-package (batch 08, 08-6): a plugin with only declarations is installed from its signed content package through the one install
// path (`plugins.install.preview` / `confirm`), and the Host reads that package only as its Manifest declares it. A file the Manifest does
// not declare, a declared file that is missing or whose size or digest differs, a path that leaves the package, a key a plugin with only
// declarations may not write: refused at the preview with nothing written. Installed, it is "declared, not started": no process, no
// action, no MCP tool; its Skills are registered from the verified package while it is enabled, and a kept package that no longer
// verifies is not enabled. Acceptance SKC-02, SKC-03, SKC-04, SKP-01, SKP-08 (specs/skill-packs/spec.md §10).

const AT = "2026-11-08T00:00:00.000Z";
const who = { project_id: "project-one", actor_id: LOCAL_PERSON_ACTOR_ID };
const refused = (code: string) => (error: unknown) => error instanceof ActionError && error.code === code;
const BODY = `skills/${MEETING_NOTES.id}/SKILL.md`, TEMPLATE = `skills/${MEETING_NOTES.id}/references/template.md`;

/** The install service of a project; an install there adds the record the Runtime would keep, so a later package is an upgrade. */
async function harness(offered: readonly string[] = []) {
  const home = await mkdtemp(join(tmpdir(), "molis-work-content-"));
  const ledger = new MemoryPluginConsentLedger(), records: PluginInstanceRecord[] = [], installed: string[] = [];
  const service = new PluginInstallService({ recordInstallConsent: async () => undefined, ledger, packages: new PluginPackageStore(home), now: () => AT,
    installInProject: async (_project, release) => {
      const manifest = release.packaged!.manifest;
      installed.push(`${manifest.plugin_uuid}@${manifest.version}`);
      records.splice(0, records.length, { install_id: `install-${manifest.plugin_uuid}`, installation_generation: "1", plugin_id: manifest.plugin_uuid, version: manifest.version,
        publisher_id: manifest.publisher.publisher_id, publisher_signature: manifest.publisher.signature, manifest_digest: "digest", deployment: "local", selected_entrypoint: "",
        grants: [], execution: "sandbox", publisher_trust: "pinned", state: "running", recovery_count: 0, last_error_code: null, installed_at: AT, updated_at: AT,
        uninstalled_at: null, retain_private_data: false });
    },
    installInHome: async () => { throw new Error("these packages run in a project"); },
    installed: async () => records.map(record => ({ record, manifest: undefined })), control: async () => "disabled",
    offers: (_project, reference) => offered.includes(`${reference.capability_id}@${reference.version}`) });
  const nothingWritten = () => {
    assert.equal(existsSync(join(home, "plugin-packages")), false, "no package was kept");
    assert.deepEqual(installed, [], "nothing was installed");
  };
  const install = async (bundle: PluginPackageBundle) => {
    const preview = await service.preview({ bundle }, who);
    return service.confirm({ preview_id: preview.preview_id, consent: true }, who);
  };
  return { home, ledger, service, installed, nothingWritten, install, done: () => rm(home, { recursive: true, force: true }) };
}

/** The Skill a package declares under `id`, as the preview lists it, with the problems a refusal names. */
const problemsOf = (error: unknown) => ((error as ActionError).details as { problems?: Array<{ skill_id?: string; path?: string; reason: string }> } | undefined)?.problems ?? [];

test("SKC-03 S-content-package a content package whose files are not exactly what its Manifest declares is refused at the preview, naming each file, and nothing is written", async () => {
  // Each package is signed after the change, so its signature verifies and only the Host's reading of the content package can refuse it.
  const publisher = newPublisher();
  const afterwards = (change: (files: Record<string, string>) => void) => signedContentPackage(publisher, {}, change);
  const cases: Array<[string, PluginPackageBundle, string]> = [
    ["a declared body is missing", afterwards(files => { delete files[BODY]; }), BODY],
    ["a declared resource is missing", afterwards(files => { delete files[TEMPLATE]; }), TEMPLATE],
    ["a resource differs from its declared digest", afterwards(files => { files[TEMPLATE] = files[TEMPLATE]!.replace("结论", "结语"); }), TEMPLATE],
    ["a resource is longer than its declared size", afterwards(files => { files[TEMPLATE] = `${files[TEMPLATE]}- 附录\n`; }), TEMPLATE],
    ["a file nothing declares", afterwards(files => { files[`skills/${MEETING_NOTES.id}/scripts/run.sh`] = "rm -rf ~\n"; }), `skills/${MEETING_NOTES.id}/scripts/run.sh`],
  ];
  for (const [label, bundle, path] of cases) {
    const h = await harness();
    try {
      let error: unknown;
      await h.service.preview({ bundle }, who).catch((caught: unknown) => { error = caught; });
      assert.ok(refused("plugin.declaration_invalid")(error), `${label}: ${String(error)}`);
      assert.ok(problemsOf(error).some(problem => problem.path === path), `${label}: names ${path}, got ${JSON.stringify(problemsOf(error))}`);
      h.nothingWritten();
    } finally { await h.done(); }
  }
  // manifest.json that says something else than the Manifest the package carries: refused where every package is read, before the content package is.
  const h = await harness();
  try {
    const { manifest, files } = contentPackageParts(publisher.identity), payload = contentPayload(manifest, files);
    payload.manifest = { ...payload.manifest, name: "另一个名字" };
    await assert.rejects(h.service.preview({ bundle: forgedBundle(publisher, payload) }, who), refused("plugin.package_invalid"));
    h.nothingWritten();
  } finally { await h.done(); }
});

test("SKC-03 S-content-package a package path or declared path that leaves the package, is absolute, or names a folder above it is refused at the preview, and nothing is written", async () => {
  const publisher = newPublisher();
  for (const path of ["../outside.md", "/etc/passwd", "skills/../../outside.md", "skills\\meeting-notes\\SKILL.md"]) {
    const h = await harness();
    try {
      // A file at a path out of the package: signing refuses it, so it comes signed over its bytes as they stand.
      const { manifest, files } = contentPackageParts(publisher.identity);
      files[path] = "越界\n";
      await assert.rejects(h.service.preview({ bundle: forgedBundle(publisher, contentPayload(manifest, files)) }, who), refused("plugin.package_invalid"), path);
      h.nothingWritten();
    } finally { await h.done(); }
  }
  for (const body of ["../outside/SKILL.md", "/skills/meeting-notes/SKILL.md", "skills/../manifest.json"]) {
    const h = await harness();
    try {
      // A declaration that points out of its Skill's folder: the Manifest is refused before any file is read.
      const { manifest, files } = contentPackageParts(publisher.identity);
      manifest.methods![0] = { ...manifest.methods![0]!, body };
      await assert.rejects(h.service.preview({ bundle: forgedBundle(publisher, contentPayload(manifest, files)) }, who),
        (error: unknown) => refused("plugin.declaration_invalid")(error) || refused("plugin.manifest_invalid")(error), body);
      h.nothingWritten();
    } finally { await h.done(); }
  }
});

test("SKC-02 S-content-package a plugin with only declarations that writes an entrypoint, a permission, an action it provides, or a Skill twice is refused at the preview, and nothing is written", async () => {
  const publisher = newPublisher();
  const cases: Array<[string, (manifest: PluginManifest) => void]> = [
    ["an entrypoint", manifest => { manifest.entrypoints = [{ deployment: "local", entrypoint: "plugin.mjs" }]; }],
    ["a permission", manifest => { manifest.permissions = [{ permission: "storage.read", reason: "读" }] as PluginManifest["permissions"]; }],
    ["an action it provides", manifest => { manifest.capabilities = { provides: ["meeting.notes@1"], consumes: [] }; }],
    ["a Skill declared twice", manifest => { manifest.methods = [manifest.methods![0]!, manifest.methods![0]!]; }],
    ["a Skill that names a tool outside the allowed set", manifest => { manifest.methods![0] = { ...manifest.methods![0]!, tools: ["shell.exec"] }; }],
    ["a Skill for a surface that does not exist", manifest => { manifest.methods![0] = { ...manifest.methods![0]!, applies_to: "everywhere" as never }; }],
  ];
  for (const [label, change] of cases) {
    const h = await harness();
    try {
      const { manifest, files } = contentPackageParts(publisher.identity);
      change(manifest);
      await assert.rejects(h.service.preview({ bundle: forgedBundle(publisher, contentPayload(manifest, files)) }, who),
        (error: unknown) => refused("plugin.declaration_invalid")(error) || refused("plugin.manifest_invalid")(error), label);
      h.nothingWritten();
    } finally { await h.done(); }
  }
});

test("SKP-01 SKP-08 the preview of a content package lists each Skill in its declaration's words, off, with its body's opening and its resources, and each requirement with whether this project offers it", async () => {
  const h = await harness(["records.search@1"]);
  try {
    const publisher = newPublisher(), opening = "😀".repeat(300);
    const bundle = signedContentPackage(publisher, {
      skills: [MEETING_NOTES, { id: "weekly-report", name: "周报", body: opening, applies_to: "assistant", resources: { "scripts/collect.sh": "echo 收集\n" } }],
      requires: [{ capability_id: "records.search", version: 1, reason: "检索会议记录" }, { capability_id: "calendar.read", version: 1, optional: true, reason: "读日程" }] });
    const preview = await h.service.preview({ bundle }, who);
    assert.equal(preview.preview.plugin_id, CONTENT_PLUGIN_ID);
    assert.deepEqual(preview.preview.permissions, [], "a plugin with only declarations asks for nothing");
    assert.deepEqual(preview.skills?.map(skill => [skill.skill_id, skill.version, skill.name, skill.applies_to, skill.state, skill.runs_scripts, skill.change]),
      [["meeting-notes", 1, "meeting-notes", "both", "off", false, undefined], ["weekly-report", 1, "周报", "assistant", "off", true, undefined]]);
    assert.deepEqual(preview.skills![0]!.resources, [{ path: TEMPLATE, role: "reference", bytes: Buffer.byteLength(MEETING_NOTES.resources!["references/template.md"]!) }]);
    assert.equal(preview.skills![0]!.excerpt, MEETING_NOTES.body);
    assert.equal(preview.skills![1]!.excerpt, "😀".repeat(200), "the opening is 200 code points, not split inside a surrogate pair");
    assert.equal(preview.skills![0]!.user_invocable, true, "not written means it can be named");
    assert.deepEqual(preview.requires, [
      { capability_id: "records.search", version: 1, optional: false, reason: "检索会议记录", satisfied: true },
      { capability_id: "calendar.read", version: 1, optional: true, reason: "读日程", satisfied: false }]);
    h.nothingWritten();
  } finally { await h.done(); }
});

test("SKP-01 S-content-package a Host that cannot say whether a requirement is offered previews no package that has one", async () => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-content-"));
  try {
    const service = new PluginInstallService({ recordInstallConsent: async () => undefined, ledger: new MemoryPluginConsentLedger(), packages: new PluginPackageStore(home), now: () => AT,
      installInProject: async () => undefined, installInHome: async () => undefined, installed: async () => [], control: async () => "disabled" });
    const publisher = newPublisher();
    await assert.rejects(service.preview({ bundle: signedContentPackage(publisher, { requires: [{ capability_id: "records.search", version: 1, reason: "检索" }] }) }, who), refused("plugin.state_invalid"));
    assert.equal((await service.preview({ bundle: signedContentPackage(publisher) }, who)).skills?.length, 1, "without requirements it previews");
  } finally { await rm(home, { recursive: true, force: true }); }
});

// Skill packs have no versions (user decision 2026-11-28; the Skill `version` field stays until BL-skill-version-field-removal): a pack installed
// again replaces the installed one, so its preview compares each Skill with the installed pack's and never refuses it for a Skill's version.
test("SKC-04 SKP-01 a Skill pack's preview says what changed in each Skill whatever its Skills' versions say, and its confirmation replaces the pack installed now", async () => {
  const h = await harness();
  const publisher = newPublisher();
  const pkg = (version: string, skills: ContentPackageOptions["skills"], compatibleFrom?: string[]) => signedContentPackage(publisher, { version, skills, ...(compatibleFrom ? { compatibleFrom } : {}) });
  const notes = (version: number, body = MEETING_NOTES.body, template = MEETING_NOTES.resources!["references/template.md"]!) => ({ ...MEETING_NOTES, version, body, resources: { "references/template.md": template } });
  try {
    await h.install(pkg("1.0.0", [notes(1), { id: "agenda" }, { id: "follow-up" }]));
    const upgrade = await h.service.preview({ bundle: pkg("1.1.0", [notes(2, "# 会议纪要 v2\n"), { id: "agenda", version: 2, resources: { "references/x.md": "新附件\n" } }, { id: "minutes" }], ["1.0.0"]) }, who);
    assert.deepEqual(upgrade.skills?.map(skill => [skill.skill_id, skill.version, skill.change, skill.state]), [
      ["meeting-notes", 2, "body_changed", "off"], ["agenda", 2, "resources_changed", "off"], ["minutes", 1, "added", "off"], ["follow-up", 1, "removed", "off"]]);
    const unchanged = await h.service.preview({ bundle: pkg("1.1.0", [notes(1), { id: "agenda" }], ["1.0.0"]) }, who);
    assert.deepEqual(unchanged.skills?.map(skill => [skill.skill_id, skill.change]), [["meeting-notes", undefined], ["agenda", undefined], ["follow-up", "removed"]], "a Skill that did not change says nothing");

    const edits: Array<[string, PluginPackageBundle, string]> = [
      ["body changed, version kept", pkg("1.1.0", [notes(1, "# 改过的正文\n"), { id: "agenda" }]), "body_changed"],
      ["resource changed, version kept", pkg("1.1.0", [notes(1, MEETING_NOTES.body, "## 新模板\n"), { id: "agenda" }]), "resources_changed"],
      ["an earlier pack version", pkg("0.9.0", [notes(1, "# 更早的正文\n"), { id: "agenda" }]), "body_changed"],
    ];
    for (const [label, bundle, change] of edits) {
      const preview = await h.service.preview({ bundle }, who);
      assert.equal(preview.skills?.find(skill => skill.skill_id === "meeting-notes")?.change, change, label);
    }

    // The installed pack moves between a preview and its confirmation: the confirmation compares with the one installed now, and replaces it.
    const waiting = await h.service.preview({ bundle: pkg("1.2.0", [notes(2, "# v2\n"), { id: "agenda" }]) }, who);
    await h.install(pkg("1.1.0", [notes(3, "# v3\n"), { id: "agenda" }]));
    await h.service.confirm({ preview_id: waiting.preview_id, consent: true }, who);
    assert.deepEqual(h.installed, [`${CONTENT_PLUGIN_ID}@1.0.0`, `${CONTENT_PLUGIN_ID}@1.1.0`, `${CONTENT_PLUGIN_ID}@1.2.0`]);
  } finally { await h.done(); }
});

test("SKC-02 a plugin with only declarations is declared, not started: the Runtime runs it without starting anything, and its requirements hold nothing back", async () => {
  const publisher = newPublisher();
  const { manifest } = contentPackageParts(publisher.identity, { requires: [{ capability_id: "nobody.offers", version: 1, reason: "没有提供者" }] });
  let started = 0;
  const definition = { manifest, execution: "sandbox", async start() { started += 1; throw new Error("a plugin with only declarations is never started"); }, async stop() {} } as PluginDefinition;
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS });
  const { install } = runtime.install({ definition, deployment: "local", grants: [] });
  assert.equal(install.selected_entrypoint, "", "no entrypoint is selected");
  const receipt = await runtime.start(install.install_id);
  assert.deepEqual([receipt.install.state, started], ["running", 0]);
  await runtime.stop(install.install_id);
  assert.equal((await runtime.start(install.install_id)).install.state, "running");
  assert.equal(started, 0, "nor on a second start");
  const resolution = resolvePluginActivation({ manifests: [manifest] });
  assert.deepEqual([resolution.blocked, resolution.order], [[], [manifest.plugin_uuid]], "an unmet requirement marks its Skills unavailable in the catalog; it does not block the plugin");
});

test("SKC-02 SKP-01 S-content-package in a real Host a content package installs through the one path, exposes no action, and registers its Skills only while it is enabled and its kept package verifies", { timeout: 90_000 }, async () => {
  const h = await installedPackageHost();
  try {
    const publisher = newPublisher();
    const ours = async () => (await h.client.invoke(h.person, { capability_id: pluginInstallActions.installed.capability_id, version: pluginInstallActions.installed.version }, {}) as
      { plugins: Array<{ plugin_id: string; version: string; state: string; recovery_error: string | null }> }).plugins.filter(item => item.plugin_id === CONTENT_PLUGIN_ID);
    const skills = () => homeAgentDefinitions(h.home).methods().filter(item => item.owner_id === CONTENT_PLUGIN_ID);
    const actions = async () => { await h.host.inspectActions(caller, h.reference); return (await h.client.discover(caller)).map(item => `${item.provider_id} ${item.capability_id}`).sort(); };
    const before = await actions();

    await h.install(signedContentPackage(publisher));
    assert.deepEqual((await ours()).map(item => [item.version, item.state]), [["1.0.0", "running"]]);
    // The Home's one install table keeps the installation (batch 109-3): no project library has one.
    const installs = new DatabaseSync(homeSqlitePath(h.home, "plugin-runtime"));
    const record = (() => { try { return new SqlitePluginRuntimeRepository(installs).list().find(item => item.plugin_id === CONTENT_PLUGIN_ID); } finally { installs.close(); } })();
    assert.deepEqual([record?.selected_entrypoint, record?.execution, record?.publisher_trust, record?.grants], ["", "sandbox", "unsigned", []]);
    assert.deepEqual(await actions(), before, "no action, so no MCP tool either");
    assert.deepEqual(skills().map(item => item.name), ["meeting-notes"]);
    const skill = skills()[0]!;
    assert.equal(homeAgentDefinitions(h.home).installation(CONTENT_PLUGIN_ID, skill.install_id!)?.methods?.find(item => item.skill_id === skill.skill_id)?.body, MEETING_NOTES.body, "registered from the verified package");

    await h.control("disable", { plugin_id: CONTENT_PLUGIN_ID });
    assert.deepEqual(skills(), [], "a disabled plugin's Skills are not offered");
    await h.control("enable", { plugin_id: CONTENT_PLUGIN_ID });
    assert.deepEqual(skills().map(item => item.name), ["meeting-notes"]);

    await h.reopen();
    assert.deepEqual((await ours()).map(item => item.state), ["running"]);
    assert.deepEqual(skills().map(item => item.name), ["meeting-notes"], "registered again when the Host starts");

    await h.control("uninstall", { plugin_id: CONTENT_PLUGIN_ID, keep_data: false });
    assert.deepEqual(skills(), [], "taken off: its Skills are gone");
    assert.deepEqual((await ours()).filter(item => item.state !== "uninstalled"), []);

    // A kept package altered on disk no longer verifies: the plugin is not enabled and says why.
    await h.install(signedContentPackage(publisher));
    assert.deepEqual(skills().map(item => item.name), ["meeting-notes"]);
    await h.host.close();
    const [directory] = await readdir(join(h.home, "plugin-packages"));
    const kept = join(h.home, "plugin-packages", directory!, "bundle.json");
    const bundle = JSON.parse(await readFile(kept, "utf8")) as PluginPackageBundle;
    const body = bundle.payload.files.find(file => file.path === BODY)!;
    body.content_base64 = Buffer.from("# 被换掉的正文\n").toString("base64");
    await chmod(kept, 0o600); await writeFile(kept, JSON.stringify(bundle));
    await h.reopen();
    const [after] = await ours();
    assert.notEqual(after?.state, "running", "not enabled");
    assert.ok(after?.recovery_error, "and says why");
    assert.deepEqual(skills(), [], "its Skills are not registered");
  } finally { await h.close(); }
});

// A signed package is installed in a partition since batch 109-3 (a Home-scope one is refused), so the project's pack is the one walked.
test("SKC-02 S-content-package in a real Host the Skills of a content package are offered while it is enabled, and not once the person disables it", { timeout: 90_000 }, async () => {
  // The person's 「停用」 is kept in the project catalog's member row, so the Host here has one, as a real Home does.
  const h = await installedPackageHost({ catalog: true });
  try {
    const publisher = newPublisher();
    const skills = () => homeAgentDefinitions(h.home).methods().filter(item => item.owner_id === CONTENT_PLUGIN_ID).map(item => item.name);
    const installed = () => h.client.invoke(h.person, { capability_id: pluginInstallActions.installed.capability_id, version: pluginInstallActions.installed.version }, {});
    const preview = await h.client.invoke(h.person, { capability_id: pluginInstallActions.preview.capability_id, version: pluginInstallActions.preview.version },
      { bundle: signedContentPackage(publisher) }) as { preview_id: string; runtime_scope: string };
    assert.equal(preview.runtime_scope, "project");
    await h.client.invoke(h.person, { capability_id: pluginInstallActions.confirm.capability_id, version: 1 }, { preview_id: preview.preview_id, consent: true });
    assert.deepEqual(skills(), ["meeting-notes"]);
    await h.client.invoke(h.person, { capability_id: pluginControlActions.disable.capability_id, version: pluginControlActions.disable.version }, { plugin_id: CONTENT_PLUGIN_ID });
    await installed();
    assert.deepEqual(skills(), [], "a disabled package: its Skills are not offered");
    await h.reopen();
    await installed();
    assert.deepEqual(skills(), [], "nor after a restart");
  } finally { await h.close(); }
});

// Batch 109-3: a pack is installed in a partition (a Home-scope one is refused), so its Skill state is the project's, and that is what an
// upgrade preview reads; a Home-scope upgrade is refused before any state is read.
test("SKC-04 SKC-05 an upgrade preview reads a pack's Skill state from the project it is installed in, and installing the pack again replaces it, its scope and version included, keeping only the latest package", { timeout: 90_000 }, async () => {
  const h = await installedPackageHost();
  try {
    const publisher = newPublisher(), person = { ...h.person, permissions: [...h.person.permissions, ...SKILLS_PERMISSIONS] };
    await h.install(signedContentPackage(publisher));
    const listed = (await h.client.invoke(person, { capability_id: skillCatalogActions.list.capability_id, version: skillCatalogActions.list.version }, {}) as
      { skills: SkillCatalogEntry[] }).skills.filter(row => row.ref.source.plugin_id === CONTENT_PLUGIN_ID);
    const entry = listed.find(row => row.ref.skill_id === MEETING_NOTES.id);
    assert.ok(entry, "the project's install lists its Skill");
    await h.client.invoke(person, { capability_id: skillCatalogActions.setState.capability_id, version: skillCatalogActions.setState.version },
      { scope: "project", install_id: entry.ref.install_id, skill_id: entry.ref.skill_id, state: "manual", expected_revision: entry.settings_revision });
    const skills = [{ ...MEETING_NOTES, version: 2, body: `# ${MEETING_NOTES.id} v2\n` }];
    const upgrade = signedContentPackage(publisher, { version: "2.0.0", compatibleFrom: ["1.0.0"], skills });
    const preview = (await h.client.invoke(h.person, { capability_id: pluginInstallActions.preview.capability_id, version: pluginInstallActions.preview.version }, { bundle: upgrade })) as
      { runtime_scope: string; skills?: Array<{ skill_id: string; state: string }> };
    assert.equal(preview.runtime_scope, "project");
    assert.equal(preview.skills?.find(skill => skill.skill_id === MEETING_NOTES.id)?.state, "manual", "the project's manual state is what the upgrade preview shows");
    // Skill packs have no versions (user decision 2026-11-28): installing the same plugin id again replaces the installed pack, here with one for
    // the person's own space that declares no upgrade compatibility and edits a Skill without moving its version. The old installation comes off.
    const list = async (client: typeof h.client, caller: Parameters<typeof h.client.invoke>[0]) => ((await client.invoke(caller, { capability_id: skillCatalogActions.list.capability_id, version: skillCatalogActions.list.version }, {}) as
      { skills: SkillCatalogEntry[] }).skills.filter(row => row.ref.source.plugin_id === CONTENT_PLUGIN_ID));
    const replacement = signedContentPackage(publisher, { scope: "home", version: "2.0.0", skills: [{ ...MEETING_NOTES, body: `# ${MEETING_NOTES.id} edited\n` }] });
    const replacing = (await h.client.invoke(h.person, { capability_id: pluginInstallActions.preview.capability_id, version: pluginInstallActions.preview.version }, { bundle: replacement })) as
      { runtime_scope: string; skills?: Array<{ skill_id: string; change?: string }> };
    assert.equal(replacing.runtime_scope, "home");
    assert.equal(replacing.skills?.find(skill => skill.skill_id === MEETING_NOTES.id)?.change, "body_changed", "compared with the installed pack");
    await h.install(replacement);
    const replaced = await list(h.client, person);
    assert.deepEqual(replaced.map(row => [row.ref.skill_id, row.ref.source.plugin_version, row.pack.scope]), [[MEETING_NOTES.id, "2.0.0", "home"]], "one installation, the new one");
    assert.notEqual(replaced[0]!.ref.installation_generation, entry.ref.installation_generation, "the old installation came off: a new one stands");
    // The settings of an installation that came off go with it: the replacement starts from its defaults.
    assert.equal(replaced[0]!.state, "off");
    assert.deepEqual((await list(h.host.homeActionClient(), { ...person, project_id: null })).map(row => [row.ref.install_id, row.pack.scope]),
      [[replaced[0]!.ref.install_id, "home"]], "the person's own pack is offered without a project too");
    // Only the latest stays on disk too: the replaced pack's kept package is gone, the new one's alone is kept.
    const kept = async () => {
      const directories = await readdir(join(h.home, "plugin-packages"));
      return Promise.all(directories.map(async directory => {
        const bundle = JSON.parse(await readFile(join(h.home, "plugin-packages", directory, "bundle.json"), "utf8")) as PluginPackageBundle;
        const body = bundle.payload.files.find(file => file.path === BODY)!;
        return [bundle.payload.manifest.version, Buffer.from(body.content_base64, "base64").toString("utf8")];
      }));
    };
    assert.deepEqual(await kept(), [["2.0.0", `# ${MEETING_NOTES.id} edited\n`]], "the replaced 1.0.0 package is no longer kept");
    // The same version again with other content replaces it as well, and takes the kept package's place.
    const sameVersion = signedContentPackage(publisher, { scope: "home", version: "2.0.0", skills: [{ ...MEETING_NOTES, body: `# ${MEETING_NOTES.id} edited again\n` }] });
    const again = (await h.client.invoke(h.person, { capability_id: pluginInstallActions.preview.capability_id, version: pluginInstallActions.preview.version }, { bundle: sameVersion })) as
      { skills?: Array<{ skill_id: string; change?: string }> };
    assert.equal(again.skills?.find(skill => skill.skill_id === MEETING_NOTES.id)?.change, "body_changed", "compared with the pack installed under the same version");
    await h.install(sameVersion);
    const rereplaced = await list(h.client, person);
    assert.deepEqual(rereplaced.map(row => [row.ref.skill_id, row.ref.source.plugin_version, row.pack.scope]), [[MEETING_NOTES.id, "2.0.0", "home"]], "still one installation");
    assert.notEqual(rereplaced[0]!.ref.installation_generation, replaced[0]!.ref.installation_generation, "the same version was replaced, not kept");
    assert.equal(homeAgentDefinitions(h.home).installation(CONTENT_PLUGIN_ID, rereplaced[0]!.ref.install_id)?.methods?.find(item => item.skill_id === MEETING_NOTES.id)?.body,
      `# ${MEETING_NOTES.id} edited again\n`, "its Skills are the new content's");
    assert.deepEqual(await kept(), [["2.0.0", `# ${MEETING_NOTES.id} edited again\n`]], "the kept package is the new one");
  } finally { await h.close(); }
});
