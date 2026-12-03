import { installHostUiText, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SKILLS_PERMISSIONS, skillCatalogActions, type SkillBodyReadResult, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime";
import { packBundledContent, packBundledDraft, runPluginCli } from "@molis-ai/molis-work-plugin-cli";
import { DEMO_PROJECT_ID, MolisWorkLocalHost, PLUGIN_INSTALL_PERMISSIONS, PluginInstallService, SandboxPackageStore, bundledPackagesDirectory, homeAgentDefinitions,
  molisWorkHostProjectReference, pluginInstallActions, seedDemoBoard, type BundledPluginList } from "@molis-ai/molis-work-app-local-host";
import { signedContentPackage } from "./fixtures/content-package.js";
import { fixturePublisher, newPublisher, signedPackage } from "./fixtures/sandbox-package.js";
import { caller, mac } from "./fixtures/signed-package-host.js";

// S-bundled-packages (batch 08, 08-10): the packages a release ships uninstalled (「随包带上、还没装」, specs/skill-packs/contract-design.md
// §3, §9) lie in one folder of the release's own build output. Lying there gives a package nothing: it is verified as any package is,
// installing it is the person's preview and confirmation, its publisher is not pinned in advance, and before that it is in no Skill
// catalog, registers no method and keeps no setting. Listing them (`plugins.bundled.list@1`) is the person's own read and writes
// nothing. A file that is a link, not a package, altered, unsigned, not a plugin with only declarations, or not named for its plugin, is
// refused with its reason and cannot be installed by reference. No production code names another folder.

const root = fileURLToPath(new URL("..", import.meta.url));
const PACK = join(root, "plugins/content/design-accessibility");
const PLUGIN_ID = "ab5074d0-0b24-4126-88f0-451866f53709";
const SKILLS = ["accessibility-review", "design-critique", "design-handoff", "design-system", "ux-copy"];
const who = { project_id: "project-one", actor_id: LOCAL_PERSON_ACTOR_ID };
const refused = (code: string) => (error: unknown) => error instanceof ActionError && error.code === code;

/** The design and accessibility pack built with a test publisher key into a bundled folder, beside an empty Home. */
async function bundledFolder() {
  const base = await mkdtemp(join(tmpdir(), "molis-work-bundled-")), folder = join(base, "bundled-plugins"), home = join(base, "home");
  await mkdir(home);
  const publisher = newPublisher();
  const { file } = await packBundledContent(PACK, folder, publisher.signer);
  /** Changes one Skill's body in the bundled file, after it was signed. */
  const tamper = async () => {
    const bundle = JSON.parse(await readFile(file, "utf8")) as PluginPackageBundle;
    const body = bundle.payload.files.find(item => item.path === "skills/ux-copy/SKILL.md")!;
    body.content_base64 = Buffer.from(Buffer.from(body.content_base64, "base64").toString("utf8").replace("界面文字", "随便写写")).toString("base64");
    await writeFile(file, JSON.stringify(bundle));
  };
  return { base, folder, home, file, publisher, tamper, done: () => rm(base, { recursive: true, force: true }) };
}

/** An install service over a bundled folder that records what it would install; nothing reaches a Runtime. */
function service(folder: string | undefined, home: string) {
  const ledger = new MemoryPluginConsentLedger(), installed: string[] = [];
  const install = new PluginInstallService({ ledger, packages: new SandboxPackageStore(home), now: () => "2026-11-08T00:00:00.000Z", ...(folder ? { bundledDirectory: folder } : {}),
    installInProject: async (_project, release) => { installed.push(`project ${release.packaged!.manifest.plugin_uuid}`); },
    installed: async () => [], homeInstalled: async () => [], control: async () => ({ state: "disabled" }) });
  const nothingWritten = () => {
    assert.deepEqual(ledger.publishers(), [], "no publisher was pinned");
    assert.equal(existsSync(join(home, "plugin-packages")), false, "no package was kept");
    assert.deepEqual(installed, [], "nothing was installed");
  };
  return { install, ledger, installed, nothingWritten };
}

test("08-10 SKP-01 S-bundled-packages a bundled pack is listed with who signed it, listing writes nothing, and it installs only through the preview and the person's confirmation with its publisher not pinned in advance", async () => {
  const b = await bundledFolder();
  try {
    const s = service(b.folder, b.home);
    const list = await s.install.bundled();
    assert.deepEqual(list.refused, []);
    assert.deepEqual(list.plugins.map(item => [item.plugin_id, item.version, item.name, item.runtime_scope, item.publisher.publisher_id, item.publisher.key_id, item.publisher.pinned_label, item.publisher.revoked]),
      [[PLUGIN_ID, "1.0.0", "设计与无障碍", "project", "molis-work", b.publisher.identity, null, false]], "a signed package is installed in a partition (batch 109-3)");
    assert.ok(list.plugins[0]!.summary);
    installHostUiText();
    const english = await runWithLocale("en", () => s.install.bundled());
    assert.equal(english.plugins[0]?.name, "Design and accessibility");
    assert.match(english.plugins[0]?.summary ?? "", /^Five Skills for design critique/);
    s.nothingWritten();

    const preview = await s.install.preview({ bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }, who);
    assert.deepEqual([preview.runtime_scope, preview.preview.trust, preview.preview.publisher_pinned, preview.publisher.pinned_label], ["project", "pinned", false, null],
      "the same trust as any signed package; the release pins nobody");
    assert.deepEqual(preview.skills?.map(skill => [skill.skill_id, skill.state]), SKILLS.map(id => [id, "off"]), "installing enables nothing");
    const englishPreview = await runWithLocale("en", () => s.install.preview({ bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }, who));
    assert.equal(englishPreview.name, "Design and accessibility");
    const review = englishPreview.skills?.find(skill => skill.skill_id === "accessibility-review");
    assert.match(review?.description ?? "", /^Review a page, component, design or piece of interface code/);
    assert.equal(review?.argument_hint, "<要审查的页面、组件、截图或代码>");
    assert.match(review?.excerpt ?? "", /无障碍审查/);
    s.nothingWritten();
    await assert.rejects(s.install.confirm({ preview_id: preview.preview_id, consent: true }, who), refused("plugin.publisher_untrusted"), "the person must trust the publisher first");
    s.nothingWritten();

    const again = await s.install.preview({ bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }, who);
    assert.deepEqual(await s.install.confirm({ preview_id: again.preview_id, consent: true, pin_label: "Molis Work（测试密钥）" }, who),
      { plugin_id: PLUGIN_ID, version: "1.0.0", publisher_key_id: b.publisher.identity });
    assert.deepEqual(s.installed, [`project ${PLUGIN_ID}`]);
    assert.deepEqual((await s.install.bundled()).plugins.map(item => item.publisher.pinned_label), ["Molis Work（测试密钥）"]);
  } finally { await b.done(); }
});

test("08-10 S-bundled-packages a bundled file altered after signing is listed as refused and cannot be installed by reference; nothing is written", async () => {
  const b = await bundledFolder();
  try {
    await b.tamper();
    const s = service(b.folder, b.home);
    const list = await s.install.bundled();
    assert.deepEqual(list.plugins, []);
    assert.deepEqual(list.refused.map(item => [item.file, item.code]), [[`${PLUGIN_ID}.json`, "plugin.signature_invalid"]]);
    await assert.rejects(s.install.preview({ bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }, who), refused("plugin.signature_invalid"));
    s.nothingWritten();
  } finally { await b.done(); }
});

test("08-10 S-bundled-packages a link, a file that is not a package, an unsigned or sandbox package, or one not named for its plugin is refused with its reason, and the rest are still listed", async () => {
  const b = await bundledFolder();
  try {
    const publisher = newPublisher(), outside = join(b.base, "outside.json");
    const unsigned = signedContentPackage(publisher, { pluginId: "4d5587e9-8f38-4cfb-bfa1-3115dbacea8c" });
    await writeFile(outside, JSON.stringify(signedContentPackage(publisher, { pluginId: "ff809ece-496a-460a-bd78-8520e0fd2b05" })));
    await symlink(outside, join(b.folder, "ff809ece-496a-460a-bd78-8520e0fd2b05.json"));
    await writeFile(join(b.folder, "notes.txt"), "not a package\n");
    await writeFile(join(b.folder, "4d5587e9-8f38-4cfb-bfa1-3115dbacea8c.json"), JSON.stringify({ ...unsigned, signature: null, publisher_key: null }));
    await writeFile(join(b.folder, "8ac99420-3784-42f9-a28d-0a040ed89686"), JSON.stringify(signedContentPackage(publisher, { pluginId: "ec816a07-64a6-4a90-a5d1-0df59fc85458" })));
    const app = signedPackage(publisher);
    await writeFile(join(b.folder, `${app.payload.manifest.plugin_uuid}.json`), JSON.stringify(app));
    await mkdir(join(b.folder, "nested.json"));
    const s = service(b.folder, b.home);
    const list = await s.install.bundled();
    assert.deepEqual(list.plugins.map(item => item.plugin_id), [PLUGIN_ID], "the good one is still listed");
    assert.deepEqual(Object.fromEntries(list.refused.map(item => [item.file, item.code])), {
      "ff809ece-496a-460a-bd78-8520e0fd2b05.json": "plugin.package_invalid",
      "8ac99420-3784-42f9-a28d-0a040ed89686": "plugin.package_invalid",
      "4d5587e9-8f38-4cfb-bfa1-3115dbacea8c.json": "plugin.signature_invalid",
      [`${app.payload.manifest.plugin_uuid}.json`]: "plugin.declaration_invalid",
      "nested.json": "plugin.package_invalid",
      "notes.txt": "plugin.package_invalid",
    });
    for (const [plugin_id, code] of [["ff809ece-496a-460a-bd78-8520e0fd2b05", "plugin.package_invalid"], ["4d5587e9-8f38-4cfb-bfa1-3115dbacea8c", "plugin.signature_invalid"],
      ["ec816a07-64a6-4a90-a5d1-0df59fc85458", "plugin.definition_missing"], ["de325989-5045-4369-9147-cd49f22a6534", "plugin.definition_missing"]] as const) {
      await assert.rejects(s.install.preview({ bundled: { plugin_id, version: "1.0.0" } }, who), refused(code), plugin_id);
    }
    await assert.rejects(s.install.preview({ bundled: { plugin_id: PLUGIN_ID, version: "0.9.0" } }, who), refused("plugin.definition_missing"), "only the version the person saw");
    s.nothingWritten();
    const none = service(undefined, b.home);
    assert.deepEqual(await none.install.bundled(), { plugins: [], refused: [] }, "a Host given no folder ships nothing");
    await assert.rejects(none.install.preview({ bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }, who), refused("plugin.definition_missing"));
  } finally { await b.done(); }
});

test("08-10 S-bundled-packages pack-bundled without a publisher key packs nothing and says the official key is batch 26's", async () => {
  const out = await mkdtemp(join(tmpdir(), "molis-work-bundled-"));
  try {
    const target = join(out, "bundled-plugins");
    await assert.rejects(packBundledContent(PACK, target, undefined), (error: unknown) => error instanceof ActionError && error.code === "plugin.publisher_key_missing" && /26-9/u.test(error.message));
    assert.equal(existsSync(target), false, "no folder, no file");
    const lines: string[] = [], output = { stdout: (text: string) => lines.push(text), stderr: (text: string) => lines.push(text) };
    assert.equal(await runPluginCli(["pack-bundled", PACK, target], output), 1, lines.join(""));
    assert.equal(JSON.parse(lines.at(-1)!).code, "plugin.publisher_key_missing");
    assert.equal(existsSync(target), false, "the command writes nothing either");
  } finally { await rm(out, { recursive: true, force: true }); }
});

test("08-10 S-bundled-packages the bundled folder is the release's own, beside the Host's code, and no production code hands the Host another", () => {
  const hostEntry = fileURLToPath(import.meta.resolve("@molis-ai/molis-work-app-local-host"));
  assert.equal(bundledPackagesDirectory(), join(dirname(hostEntry), "bundled-plugins"), "in the Host package's build output, which the release copies");
  const action = pluginInstallActions.bundled.action;
  assert.deepEqual([action.audiences, action.effect, action.permissions, action.scope], [["user"], "read", ["plugin-install:read"], "home"], "the person's own read");
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "apps", "packages", "horizontal", "modules", "plugins", "server", "tooling", "scripts", "examples"],
    { cwd: root, encoding: "utf8" }).split("\0").filter(file => /\.(?:ts|tsx|mts|mjs)$/u.test(file) && !/(?:^|\/)(?:tests?|dist|node_modules)\//u.test(file) && !/\.test\.[cm]?[tj]sx?$/u.test(file));
  const given: string[] = [];
  for (const file of files) {
    const text = readFileSync(join(root, file), "utf8");
    if (!text.includes("bundledPluginsDirectory")) continue;
    const visit = (node: ts.Node): void => {
      if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && node.name.getText() === "bundledPluginsDirectory") given.push(file);
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true));
  }
  assert.deepEqual(given, [], "only a test gives the Host a bundled folder");
});

test("08-10 SKP-01 SKC-02 S-bundled-packages in a real Host the bundled design and accessibility pack is listed to the person only, registers nothing until it is installed through preview and confirm, then its five Skills come from the verified package; altered, it is refused", { timeout: 90_000 }, async () => {
  const b = await bundledFolder();
  const host = new MolisWorkLocalHost({ homeDirectory: b.home, completeText: null, bundledPluginsDirectory: b.folder });
  const databasePath = join(b.home, "project.sqlite"); seedDemoBoard(databasePath);
  const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
  try {
    const client = host.actionClient(reference);
    const person = { ...caller, permissions: PLUGIN_INSTALL_PERMISSIONS, user_action: { source: "management" as const, conversation_ref: "08-10:install", message_ref: "08-10:confirm" } };
    const ref = (action: { capability_id: string; version: number }) => ({ capability_id: action.capability_id, version: action.version });
    const ours = () => homeAgentDefinitions(b.home).methods().filter(item => item.owner_id === PLUGIN_ID).map(item => item.name).sort();
    // Installed in the project the person installs it from (batch 109-3: no signed package is installed in the Home).
    const projectInstalled = async () => (await client.invoke(person, ref(pluginInstallActions.installed), {}) as { plugins: Array<{ plugin_id: string; state: string }> })
      .plugins.filter(item => item.plugin_id === PLUGIN_ID).map(item => item.state);

    await assert.rejects(client.invoke({ ...person, audience: "agent" }, ref(pluginInstallActions.bundled), {}), { code: "actions.forbidden" }, "not offered to an Agent");
    await assert.rejects(client.invoke({ ...person, permissions: [] }, ref(pluginInstallActions.bundled), {}), { code: "actions.forbidden" }, "not without the person's install permission");
    const list = await client.invoke(person, ref(pluginInstallActions.bundled), {}) as BundledPluginList;
    assert.deepEqual(list.plugins.map(item => [item.plugin_id, item.publisher.pinned_label]), [[PLUGIN_ID, null]]);
    assert.deepEqual(ours(), [], "before it is installed: no method registered, so not in the Skill catalog");
    assert.deepEqual(await projectInstalled(), [], "and not installed");

    const preview = await client.invoke(person, ref(pluginInstallActions.preview), { bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }) as { preview_id: string; runtime_scope: string };
    assert.equal(preview.runtime_scope, "project");
    assert.deepEqual(ours(), [], "a preview registers nothing either");
    await client.invoke(person, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true, pin_label: "Molis Work（测试密钥）" });
    assert.deepEqual(await projectInstalled(), ["running"]);
    assert.deepEqual(ours(), SKILLS, "installed and enabled: its Skills are registered from the verified package");
    const catalog = await client.invoke({ ...person, locale: "en", permissions: SKILLS_PERMISSIONS }, ref(skillCatalogActions.list), {}) as { skills: SkillCatalogEntry[] };
    const installedReview = catalog.skills.find(skill => skill.pack.plugin_id === PLUGIN_ID && skill.ref.skill_id === "accessibility-review");
    assert.equal(installedReview?.pack.title, "Design and accessibility");
    assert.match(installedReview?.description ?? "", /^Review a page, component, design or piece of interface code/);
    assert.equal(installedReview?.argument_hint, "<要审查的页面、组件、截图或代码>");
    assert.match(installedReview?.excerpt ?? "", /Accessibility review/);

    await b.tamper();
    const after = await client.invoke(person, ref(pluginInstallActions.bundled), {}) as BundledPluginList;
    assert.deepEqual([after.plugins, after.refused.map(item => item.code)], [[], ["plugin.signature_invalid"]]);
    await assert.rejects(client.invoke(person, ref(pluginInstallActions.preview), { bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }), /Plugin 内容或签名已改变/u);
    await assert.rejects(client.invoke(person, ref(pluginInstallActions.preview), { bundle: {}, bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }), { code: "actions.input_invalid" }, "one package at a time");
  } finally { await host.close(); await b.done(); }
});

// A Home-scope release is refused at install since batch 109-3 (`plugin.home_scope_unavailable`), so only the project's is walked.
test("44C P-13: Home and project retain the prior signed release across restart until the person confirms the replacement", mac, async t => {
  for (const scope of ["project"] as const) {
    const base = await mkdtemp(join(tmpdir(), "molis-release-" + scope + "-"));
    const home = join(base, "home"), folder = join(base, "bundled-plugins");
    await mkdir(home); await mkdir(folder);
    const databasePath = join(home, "project.sqlite");
    const project = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
    const publisher = fixturePublisher("44C-release-continuity");
    const issue = async (revision: number, signer = publisher) => {
      const bundle = signedContentPackage(signer, { pluginId: PLUGIN_ID, scope, version: revision + ".0.0",
        ...(revision === 2 ? { compatibleFrom: ["1.0.0"] } : {}), skills: [{ id: "notebook-review", version: revision,
          name: "Notebook review", body: "Read notebook edition " + revision + " in " + scope + "." }] });
      await writeFile(join(folder, PLUGIN_ID + ".json"), JSON.stringify(bundle));
    };
    // A board with no Home catalog: every installation is a member of it, across each restart.
    const open = () => new MolisWorkLocalHost({ homeDirectory: home, completeText: null, bundledPluginsDirectory: folder, membersWithoutCatalog: "every shipped plugin" });
    await issue(1);
    let host = open();
    try {
      seedDemoBoard(databasePath);
      const person = { ...caller, permissions: PLUGIN_INSTALL_PERMISSIONS, user_action: { source: "management" as const, conversation_ref: "notebook-editions", message_ref: "install" } };
      const skills = async () => {
        const catalog = await host.actionClient(project).invoke({ ...person, permissions: SKILLS_PERMISSIONS }, skillCatalogActions.list, {}) as { skills: SkillCatalogEntry[] };
        return catalog.skills.filter(row => row.pack.plugin_id === PLUGIN_ID);
      };
      const check = async (revision: number) => {
        const [entry] = await skills();
        assert.equal(entry?.pack.version, revision + ".0.0", scope);
        assert.ok(entry?.availability.available, scope);
        const client = host.actionClient(project), reader = { ...person, permissions: SKILLS_PERMISSIONS };
        if (entry.state !== "auto") await client.invoke(reader, skillCatalogActions.setState, {
          install_id: entry.ref.install_id, skill_id: entry.ref.skill_id, expected_revision: entry.settings_revision, scope: "project", state: "auto",
        });
        const { results } = await client.invoke(reader, skillCatalogActions.readBodies, { refs: [entry.ref] }) as { results: SkillBodyReadResult[] };
        assert.ok(results[0]?.ok, JSON.stringify(results[0]));
        assert.equal(results[0].body, "Read notebook edition " + revision + " in " + scope + ".");
        return entry.ref;
      };
      const install = async (revision: number) => {
        const client = host.actionClient(project), version = revision + ".0.0";
        const view = await client.invoke(person, pluginInstallActions.preview, { bundled: { plugin_id: PLUGIN_ID, version } }) as { preview_id: string; runtime_scope: string };
        assert.equal(view.runtime_scope, scope);
        const receipt = await client.invoke(person, pluginInstallActions.confirm, { preview_id: view.preview_id, consent: true, pin_label: "Notebook test publisher" }) as { version: string; publisher_key_id: string };
        assert.deepEqual([receipt.version, receipt.publisher_key_id], [version, publisher.identity]);
      };
      assert.deepEqual(await skills(), []);
      await install(1);
      await check(1);
      await host.close();
      await issue(2);
      host = open();
      await check(1);
      await install(2);
      const last = await check(2);
      await host.close();
      await issue(2, fixturePublisher("44C-replacement-release-signer"));
      host = open();
      assert.ok((await skills()).every(row => !row.availability.available), scope);
      const rejected = await host.actionClient(project).invoke({ ...person, permissions: SKILLS_PERMISSIONS }, skillCatalogActions.readBodies, { refs: [last] }) as { results: SkillBodyReadResult[] };
      assert.equal(rejected.results.length, 1);
      assert.equal(rejected.results[0]?.ok, false, "the prior signer's Skill is unavailable after restart");
      t.diagnostic(scope + " served v1 after restart with v2 bundled, served v2 after confirmation, and withdrew it after the release signer changed");
    } finally { await host.close(); await rm(base, { recursive: true, force: true }); }
  }
});

// 用户 2026-11-14 定（specs/prologue-strategies/skill.md §10）: until Molis Work has a publisher key of its own (batch 26, 26-1) the
// official packs ship unsigned (`<plugin_id>.draft.json`), and the Home that installs one signs it with its own publisher identity —
// the trust of a Skill folder imported from this machine, no more. Lying there still gives it nothing; a Host that cannot sign lists none.
test("S-bundled-packages an unsigned bundled pack is signed by this Home only when the person installs it, through the same preview and confirmation; a draft with a publisher, beside a signed one, or on a Host that cannot sign is refused", { timeout: 90_000 }, async () => {
  const base = await mkdtemp(join(tmpdir(), "molis-work-bundled-draft-")), folder = join(base, "bundled-plugins"), home = join(base, "home");
  await mkdir(home);
  const { file } = await packBundledDraft(PACK, folder);
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, bundledPluginsDirectory: folder });
  const databasePath = join(home, "project.sqlite"); seedDemoBoard(databasePath);
  const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
  try {
    const client = host.actionClient(reference);
    const person = { ...caller, permissions: PLUGIN_INSTALL_PERMISSIONS, user_action: { source: "management" as const, conversation_ref: "41:install", message_ref: "41:confirm" } };
    const ref = (action: { capability_id: string; version: number }) => ({ capability_id: action.capability_id, version: action.version });
    const ours = () => homeAgentDefinitions(home).methods().filter(item => item.owner_id === PLUGIN_ID).map(item => item.name).sort();
    const list = async () => await client.invoke(person, ref(pluginInstallActions.bundled), {}) as BundledPluginList;

    const before = await list();
    assert.deepEqual(before.plugins.map(item => [item.plugin_id, item.signed_here, item.publisher.key_id, item.publisher.pinned_label]), [[PLUGIN_ID, true, "", null]], "listed as this Home's to sign; the Home has no identity yet");
    assert.equal(existsSync(join(home, "config", "plugin-publisher.json")), false, "listing makes no identity");
    assert.deepEqual(ours(), [], "and registers nothing");
    await assert.rejects(client.invoke({ ...person, audience: "agent" }, ref(pluginInstallActions.preview), { bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }), { code: "actions.forbidden" }, "an Agent cannot have it signed");

    const preview = await client.invoke(person, ref(pluginInstallActions.preview), { bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }) as { preview_id: string; publisher: { key_id: string; pinned_label: string | null } };
    assert.deepEqual(ours(), [], "signing for the preview installs nothing");
    assert.equal(preview.publisher.pinned_label, null, "this Home's publisher is not pinned in advance either");
    await client.invoke(person, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true, pin_label: "这台电脑" });
    assert.deepEqual(ours(), SKILLS, "installed by the person's confirmation: its Skills are registered from the package this Home signed");
    const after = await list();
    assert.deepEqual(after.plugins.map(item => [item.publisher.key_id, item.publisher.pinned_label]), [[preview.publisher.key_id, "这台电脑"]], "and the list names the identity it was signed with");

    // A draft that names a publisher is not a draft; one lying beside the signed package of the same plugin is not offered twice.
    const draft = JSON.parse(await readFile(file, "utf8")) as { manifest: Record<string, unknown>; files: unknown[] };
    await writeFile(file, JSON.stringify({ ...draft, manifest: { ...draft.manifest, publisher: { publisher_id: "molis-work", signature: preview.publisher.key_id } } }));
    assert.deepEqual([(await list()).plugins, (await list()).refused.map(item => item.file)], [[], [`${PLUGIN_ID}.draft.json`]]);
    await assert.rejects(client.invoke(person, ref(pluginInstallActions.preview), { bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }), /发布者由签名方填写/u);
    await writeFile(file, JSON.stringify(draft));
    await packBundledContent(PACK, folder, newPublisher().signer);
    const signedFile = join(folder, PLUGIN_ID + ".json");
    const signedBytes = await readFile(signedFile);
    await writeFile(signedFile, "{");
    await assert.rejects(client.invoke(person, ref(pluginInstallActions.preview), { bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }),
      { code: "plugin.package_invalid" }, "P-13: a damaged signed release cannot authorize the draft under the Home signer");
    await writeFile(signedFile, signedBytes);
    const both = await list();
    assert.deepEqual([both.plugins.map(item => item.signed_here), both.refused.map(item => item.file)], [[undefined], [`${PLUGIN_ID}.draft.json`]], "the signed one is offered; its draft is refused");
  } finally { await host.close(); await rm(base, { recursive: true, force: true }); }

  // A Host that cannot sign for this Home neither lists a draft nor installs one by reference.
  const b = await mkdtemp(join(tmpdir(), "molis-work-bundled-draft-")), plain = join(b, "bundled-plugins");
  try {
    await mkdir(join(b, "home")); await packBundledDraft(PACK, plain);
    const s = service(plain, join(b, "home"));
    assert.deepEqual((await s.install.bundled()).plugins, []);
    await assert.rejects(s.install.preview({ bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }, who), refused("plugin.definition_missing"));
    s.nothingWritten();
  } finally { await rm(b, { recursive: true, force: true }); }
});

test("S-reserved-host-prefix custom bundled directory IDs are recognized and a corrupt signed file fails closed without falling back to localKey", async () => {
  const base = await mkdtemp(join(tmpdir(), "molis-work-release-binding-"));
  const folder = join(base, "bundled-plugins");
  const home = join(base, "home");
  await mkdir(folder, { recursive: true });
  await mkdir(home, { recursive: true });
  const person = { ...caller, permissions: PLUGIN_INSTALL_PERMISSIONS, user_action: { source: "management" as const, conversation_ref: "ap01:install", message_ref: "ap01:confirm" } };
  const ref = (action: { capability_id: string; version: number }) => ({ capability_id: action.capability_id, version: action.version });
  const customSignedId = "35c236fb-70b3-4b2c-9e62-a41869f523fd";
  const publisher = newPublisher();
  const otherPublisher = newPublisher();
  try {
    // AP-02: a custom bundled directory carries an ID not in the default release folder, and installs under its verified signer only.
    await writeFile(join(folder, `${customSignedId}.json`), JSON.stringify(signedContentPackage(publisher, { pluginId: customSignedId })));
    await packBundledDraft(PACK, folder);
    // The project is a board with no Home catalog: every installation is a member of it, so what fails to start is the signer binding alone.
    const host1 = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, bundledPluginsDirectory: folder, membersWithoutCatalog: "every shipped plugin" });
    const databasePath = join(home, "project.sqlite");
    seedDemoBoard(databasePath);
    const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
    try {
      const client = host1.actionClient(reference);
      const pSigned = await client.invoke(person, ref(pluginInstallActions.preview), { bundled: { plugin_id: customSignedId, version: "1.0.0" } }) as { preview_id: string };
      await client.invoke(person, ref(pluginInstallActions.confirm), { preview_id: pSigned.preview_id, consent: true, pin_label: "Custom Publisher" });
      await assert.rejects(
        client.invoke(person, ref(pluginInstallActions.preview), { bundle: signedContentPackage(otherPublisher, { pluginId: customSignedId }) }),
        refused("plugin.id_namespace_conflict"),
        "a UUID the custom bundled directory carries is taken only from that folder",
      );
      // Install the draft pack under this Home's own localKey, then corrupt <id>.json beside the draft before reopening the Host.
      const pDraft = await client.invoke(person, ref(pluginInstallActions.preview), { bundled: { plugin_id: PLUGIN_ID, version: "1.0.0" } }) as { preview_id: string };
      await client.invoke(person, ref(pluginInstallActions.confirm), { preview_id: pDraft.preview_id, consent: true, pin_label: "Local Home" });
    } finally {
      await host1.close();
    }

    // AP-01: with a corrupt <id>.json lying beside <id>.draft.json, the reopened Host MUST fail closed instead of falling back to localKey().
    await writeFile(join(folder, `${PLUGIN_ID}.json`), "{corrupt-json");
    const host2 = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, bundledPluginsDirectory: folder, membersWithoutCatalog: "every shipped plugin" });
    try {
      // Both packs were installed in the project (batch 109-3); what its installed list says of each is the person's view of the refusal.
      const client = host2.actionClient(molisWorkHostProjectReference({ databasePath: join(home, "project.sqlite"), projectId: DEMO_PROJECT_ID }));
      await client.discover(person);
      const rows = (await client.invoke(person, ref(pluginInstallActions.installed), {}) as { plugins: Array<{ plugin_id: string; state: string; recovery_error: string | null }> }).plugins;
      const row = (pluginId: string) => rows.find(item => item.plugin_id === pluginId);
      assert.notEqual(row(PLUGIN_ID)?.state, "running", "corrupt signed release file fails closed on signer binding instead of falling back to localKey");
      assert.equal(row(PLUGIN_ID)?.recovery_error, "actions.plugin_unavailable");
      assert.deepEqual(homeAgentDefinitions(home).methods().filter(item => item.owner_id === PLUGIN_ID), [], "refused corrupt release package exposes no active methods");
      assert.equal(row(customSignedId)?.recovery_error, null, "valid custom-directory signed pack starts without error");
      assert.equal(row(customSignedId)?.state, "running", "valid custom-directory signed pack still starts cleanly");
    } finally {
      await host2.close();
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
