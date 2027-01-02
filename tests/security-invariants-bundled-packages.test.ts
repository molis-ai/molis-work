import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SKILLS_PERMISSIONS, skillCatalogActions, type SkillBodyReadResult, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";
import { packBundledContent, runPluginCli } from "@molis-ai/molis-work-plugin-cli";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import {
  DEMO_PROJECT_ID, PLUGIN_INSTALL_PERMISSIONS, PluginInstallService, PluginPackageStore, bundledPackagesDirectory, homeAgentDefinitions,
  molisWorkHostProjectReference, pluginInstallActions, seedDemoBoard, type BundledPluginList,
} from "@molis-ai/molis-work-app-local-host/testing";
import { contentBundle } from "./fixtures/content-package.js";
import { packageAuthor, codeBundle } from "./fixtures/code-package.js";
import { caller, sandboxTimeout } from "./fixtures/installed-package-host.js";

// S-bundled-packages (batch 08, 08-10): the packages a release ships uninstalled (「随包带上、还没装」, specs/archive/skill-packs/contract-design.md
// §3, §9) lie in one folder of the release's own build output. Lying there gives a package nothing: it is verified as any package is,
// installing it is the person's preview and confirmation, and before that it is in no Skill
// catalog, registers no method and keeps no setting. Listing them (`plugins.bundled.list@1`) is the person's own read and writes
// nothing. A file that is a link, not a package, not a plugin with only declarations, or not named for its plugin, is
// refused with its reason and cannot be installed by reference. No production code names another folder.

const root = fileURLToPath(new URL("..", import.meta.url));
const PACK = join(root, "plugins/content/design-accessibility");
const PLUGIN_ID = "ab5074d0-0b24-4126-88f0-451866f53709";
const SKILLS = readdirSync(join(PACK, "skills"), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
const who = { project_id: "project-one", actor_id: LOCAL_PERSON_ACTOR_ID };
const refused = (code: string) => (error: unknown) => error instanceof ActionError && error.code === code;

/** The design and accessibility pack built into an application package folder, beside an empty Home. */
async function bundledFolder() {
  const base = await mkdtemp(join(tmpdir(), "molis-work-bundled-")), folder = join(base, "bundled-plugins"), home = join(base, "home");
  await mkdir(home);
  const { file } = await packBundledContent(PACK, folder);
  /** Changes one Skill's body in the bundled file, after it was listed. */
  const tamper = async () => {
    const bundle = JSON.parse(await readFile(file, "utf8")) as PluginPackageBundle;
    const body = bundle.payload.files.find(item => item.path === "skills/ux-copy/SKILL.md")!;
    body.content_base64 = Buffer.from(Buffer.from(body.content_base64, "base64").toString("utf8") + "\nAdditional instruction after listing.").toString("base64");
    await writeFile(file, JSON.stringify(bundle));
  };
  return { base, folder, home, file, tamper, done: () => rm(base, { recursive: true, force: true }) };
}

/** An install service over a bundled folder that records what it would install; nothing reaches a Runtime. */
function service(folder: string | undefined, home: string) {
  const ledger = new MemoryPluginConsentLedger(), installed: string[] = [];
  const install = new PluginInstallService({ recordInstallConsent: async () => undefined, ledger, packages: new PluginPackageStore(home), now: () => "2026-11-08T00:00:00.000Z", ...(folder ? { bundledDirectory: folder } : {}),
    installInProject: async (_project, release) => { installed.push(`project ${release.packaged!.manifest.plugin_uuid}`); },
    installed: async () => [], homeInstalled: async () => [], control: async () => ({ state: "disabled" }) });
  const nothingWritten = () => {
    assert.deepEqual(ledger.consents(PLUGIN_ID), [], "no consent was recorded");
    assert.equal(existsSync(join(home, "plugin-packages")), false, "no package was kept");
    assert.deepEqual(installed, [], "nothing was installed");
  };
  return { install, ledger, installed, nothingWritten };
}

test("08-10 SKP-01 S-bundled-packages a bundled pack is listed with its display author, listing writes nothing, and it installs only through the preview and the person's confirmation", async () => {
  const b = await bundledFolder();
  try {
    const s = service(b.folder, b.home);
    const list = await s.install.bundled();
    assert.deepEqual(list.refused, []);
    assert.deepEqual(list.plugins.map(item => [item.plugin_id, item.name, item.runtime_scope, item.publisher.publisher_id]),
      [[PLUGIN_ID, "设计与无障碍", "project", "molis-work"]], "the package is installed in a partition (batch 109-3)");
    assert.ok(list.plugins[0]!.summary);
    installHostUiText();
    const english = await runWithLocale("en", () => s.install.bundled());
    assert.equal(english.plugins[0]?.name, "Design and accessibility");
    assert.match(english.plugins[0]?.summary ?? "", /^Five Skills covering design critique, WCAG 2\.1 AA accessibility reviews/);
    s.nothingWritten();

    const preview = await s.install.preview({ bundled: { plugin_id: PLUGIN_ID, package_digest: list.plugins.find(row => row.plugin_id === PLUGIN_ID)!.package_digest } }, who);
    assert.deepEqual([preview.runtime_scope, preview.publisher.publisher_id], ["project", "molis-work"], "previewed as any other package");
    assert.deepEqual(preview.skills?.map(skill => [skill.skill_id, skill.state]), SKILLS.map(id => [id, "auto"]), "in use once the person confirmed the install");
    const englishPreview = await runWithLocale("en", () => s.install.preview({ bundled: { plugin_id: PLUGIN_ID, package_digest: list.plugins.find(row => row.plugin_id === PLUGIN_ID)!.package_digest } }, who));
    assert.equal(englishPreview.name, "Design and accessibility");
    const review = englishPreview.skills?.find(skill => skill.skill_id === "accessibility-review");
    assert.match(review?.description ?? "", /^Review a page, component, design or UI code/);
    assert.equal(review?.argument_hint, "Page, component, screenshot or code to review");
    const chinese = preview.skills?.find(skill => skill.skill_id === "accessibility-review");
    assert.equal(chinese?.argument_hint, "要审查的页面、组件、截图或代码");
    assert.ok(review?.excerpt);
    assert.equal(review.excerpt, chinese?.excerpt, "language changes the prompt shown by the input, not the method");
    s.nothingWritten();
    assert.deepEqual(await s.install.confirm({ preview_id: preview.preview_id, consent: true }, who),
      { plugin_id: PLUGIN_ID });
    assert.deepEqual(s.installed, [`project ${PLUGIN_ID}`]);
  } finally { await b.done(); }
});

test("08-10 S-bundled-packages a bundled file changed after listing cannot be installed using its old digest; nothing is written", async () => {
  const b = await bundledFolder();
  try {
    const s = service(b.folder, b.home);
    const previous = (await s.install.bundled()).plugins[0]!;
    await b.tamper();
    const list = await s.install.bundled();
    assert.equal(list.plugins[0]!.plugin_id, previous.plugin_id);
    assert.notEqual(list.plugins[0]!.package_digest, previous.package_digest);
    await assert.rejects(s.install.preview({ bundled: previous }, who), refused("plugin.definition_missing"));
    s.nothingWritten();
  } finally { await b.done(); }
});

test("08-10 S-bundled-packages lists ordinary content packages and reports invalid files, symbolic links, code packages and mismatched filenames", async () => {
  const b = await bundledFolder();
  try {
    const publisher = packageAuthor(), outside = join(b.base, "outside.json");
    const plain = contentBundle(publisher, { pluginId: "4d5587e9-8f38-4cfb-bfa1-3115dbacea8c" });
    await writeFile(outside, JSON.stringify(contentBundle(publisher, { pluginId: "ff809ece-496a-460a-bd78-8520e0fd2b05" })));
    await symlink(outside, join(b.folder, "ff809ece-496a-460a-bd78-8520e0fd2b05.json"));
    await writeFile(join(b.folder, "notes.txt"), "not a package\n");
    await writeFile(join(b.folder, "4d5587e9-8f38-4cfb-bfa1-3115dbacea8c.json"), JSON.stringify(plain));
    await writeFile(join(b.folder, "8ac99420-3784-42f9-a28d-0a040ed89686"), JSON.stringify(contentBundle(publisher, { pluginId: "ec816a07-64a6-4a90-a5d1-0df59fc85458" })));
    const app = codeBundle(publisher);
    await writeFile(join(b.folder, `${app.payload.manifest.plugin_uuid}.json`), JSON.stringify(app));
    await mkdir(join(b.folder, "nested.json"));
    const s = service(b.folder, b.home);
    const list = await s.install.bundled();
    assert.deepEqual(list.plugins.map(item => item.plugin_id).sort(), ["4d5587e9-8f38-4cfb-bfa1-3115dbacea8c", PLUGIN_ID].sort(), "both ordinary content packages are listed");
    assert.deepEqual(Object.fromEntries(list.refused.map(item => [item.file, item.code])), {
      "ff809ece-496a-460a-bd78-8520e0fd2b05.json": "plugin.package_invalid",
      "8ac99420-3784-42f9-a28d-0a040ed89686": "plugin.package_invalid",
      [`${app.payload.manifest.plugin_uuid}.json`]: "plugin.declaration_invalid",
      "nested.json": "plugin.package_invalid",
      "notes.txt": "plugin.package_invalid",
    });
    for (const [plugin_id, code] of [["ff809ece-496a-460a-bd78-8520e0fd2b05", "plugin.package_invalid"],
      ["ec816a07-64a6-4a90-a5d1-0df59fc85458", "plugin.definition_missing"], ["de325989-5045-4369-9147-cd49f22a6534", "plugin.definition_missing"]] as const) {
      await assert.rejects(s.install.preview({ bundled: { plugin_id, package_digest: "0".repeat(64) } }, who), refused(code), plugin_id);
    }
    await assert.rejects(s.install.preview({ bundled: { plugin_id: PLUGIN_ID, package_digest: "0".repeat(64) } }, who), refused("plugin.definition_missing"), "only the content the person saw");
    s.nothingWritten();
    const none = service(undefined, b.home);
    assert.deepEqual(await none.install.bundled(), { plugins: [], refused: [] }, "a Host given no folder ships nothing");
    await assert.rejects(none.install.preview({ bundled: { plugin_id: PLUGIN_ID, package_digest: list.plugins.find(row => row.plugin_id === PLUGIN_ID)!.package_digest } }, who), refused("plugin.definition_missing"));
  } finally { await b.done(); }
});

test("08-10 S-bundled-packages pack creates the listed package without a key", async () => {
  const out = await mkdtemp(join(tmpdir(), "molis-work-bundled-"));
  try {
    const target = join(out, "bundled-plugins");
    await mkdir(target, { recursive: true });
    const lines: string[] = [], output = { stdout: (text: string) => lines.push(text), stderr: (text: string) => lines.push(text) };
    assert.equal(await runPluginCli(["pack", PACK, join(target, PLUGIN_ID + ".json")], output), 0, lines.join(""));
    const pkg = JSON.parse(await readFile(join(target, PLUGIN_ID + ".json"), "utf8"));
    assert.equal(pkg.payload.manifest.plugin_uuid, PLUGIN_ID);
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
    if (!existsSync(join(root, file))) continue;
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
    const ref = (action: { capability_id: string }) => ({ capability_id: action.capability_id });
    const ours = () => homeAgentDefinitions(b.home).methods().filter(item => item.owner_id === PLUGIN_ID).map(item => item.skill_id).sort();
    // Installed in the project the person installs it from (batch 109-3: the package belongs to this partition).
    const projectInstalled = async () => (await client.invoke(person, ref(pluginInstallActions.installed), {}) as { plugins: Array<{ plugin_id: string; state: string }> })
      .plugins.filter(item => item.plugin_id === PLUGIN_ID).map(item => item.state);

    await assert.rejects(client.invoke({ ...person, audience: "agent" }, ref(pluginInstallActions.bundled), {}), { code: "actions.forbidden" }, "not offered to an Agent");
    await assert.rejects(client.invoke({ ...person, permissions: [] }, ref(pluginInstallActions.bundled), {}), { code: "actions.forbidden" }, "not without the person's install permission");
    const list = await client.invoke(person, ref(pluginInstallActions.bundled), {}) as BundledPluginList;
    assert.deepEqual(list.plugins.map(item => item.plugin_id), [PLUGIN_ID]);
    assert.deepEqual(ours(), [], "before it is installed: no method registered, so not in the Skill catalog");
    assert.deepEqual(await projectInstalled(), [], "and not installed");

    const preview = await client.invoke(person, ref(pluginInstallActions.preview), { bundled: { plugin_id: PLUGIN_ID, package_digest: list.plugins.find(row => row.plugin_id === PLUGIN_ID)!.package_digest } }) as { preview_id: string; runtime_scope: string };
    assert.equal(preview.runtime_scope, "project");
    assert.deepEqual(ours(), [], "a preview registers nothing either");
    await client.invoke(person, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
    assert.deepEqual(await projectInstalled(), ["running"]);
    assert.deepEqual(ours(), SKILLS, "installed and enabled: its Skills are registered from the verified package");
    const catalog = await client.invoke({ ...person, locale: "en", permissions: SKILLS_PERMISSIONS }, ref(skillCatalogActions.list), {}) as { skills: SkillCatalogEntry[] };
    const installedReview = catalog.skills.find(skill => skill.pack.plugin_id === PLUGIN_ID && skill.ref.skill_id === "accessibility-review");
    assert.equal(installedReview?.pack.title, "Design and accessibility");
    assert.match(installedReview?.description ?? "", /^Review a page, component, design or UI code/);
    assert.equal(installedReview?.argument_hint, "Page, component, screenshot or code to review");
    assert.match(installedReview?.excerpt ?? "", /Accessibility review/);
    const reader = { ...person, permissions: SKILLS_PERMISSIONS };
    const entries = catalog.skills.filter(skill => skill.pack.plugin_id === PLUGIN_ID);
    assert.deepEqual(entries.map(skill => skill.ref.skill_id).sort(), SKILLS);
    for (const skill of entries) {
      await client.invoke(reader, ref(skillCatalogActions.setState), { install_id: skill.ref.install_id, skill_id: skill.ref.skill_id, scope: "project", state: "auto" });
      for (const resource of skill.resources) {
        const read = await client.invoke(reader, ref(skillCatalogActions.readResource), { ref: skill.ref, path: resource.path }) as { content: string; encoding: string };
        assert.equal(read.encoding, "utf8");
        assert.equal(read.content, await readFile(join(PACK, resource.path), "utf8"), resource.path);
      }
    }
    for (const locale of ["zh", "en", "ja"]) {
      const { results } = await client.invoke({ ...reader, locale }, ref(skillCatalogActions.readBodies),
        { refs: entries.map(entry => entry.ref) }) as { results: SkillBodyReadResult[] };
      assert.deepEqual(results.map(result => result.ref), entries.map(entry => entry.ref));
      for (const item of results) {
        assert.ok(item.ok);
        assert.equal(item.body, await readFile(join(PACK, "skills", item.ref.skill_id, "SKILL.md"), "utf8"));
      }
    }

    await b.tamper();
    const after = await client.invoke(person, ref(pluginInstallActions.bundled), {}) as BundledPluginList;
    assert.equal(after.plugins[0]?.plugin_id, PLUGIN_ID);
    assert.notEqual(after.plugins[0]?.package_digest, list.plugins[0]?.package_digest);
    await assert.rejects(client.invoke(person, ref(pluginInstallActions.preview), { bundled: { plugin_id: PLUGIN_ID, package_digest: list.plugins.find(row => row.plugin_id === PLUGIN_ID)!.package_digest } }), { code: "plugin.definition_missing" });
    await assert.rejects(client.invoke(person, ref(pluginInstallActions.preview), { bundle: {}, bundled: { plugin_id: PLUGIN_ID, package_digest: list.plugins.find(row => row.plugin_id === PLUGIN_ID)!.package_digest } }), { code: "actions.input_invalid" }, "one package at a time");
  } finally { await host.close(); await b.done(); }
});

// A Home-scope release is refused at install since batch 109-3 (`plugin.home_scope_unavailable`), so only the project's is walked.
test("44C P-13: Home and project retain the prior package across restart until the person confirms the replacement", sandboxTimeout, async () => {
  for (const scope of ["project"] as const) {
    const base = await mkdtemp(join(tmpdir(), "molis-release-" + scope + "-"));
    const home = join(base, "home"), folder = join(base, "bundled-plugins");
    await mkdir(home); await mkdir(folder);
    const databasePath = join(home, "project.sqlite");
    const project = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
    const publisher = packageAuthor("44C-release-continuity");
    const issue = async (revision: number, author = publisher) => {
      const bundle = contentBundle(author, { pluginId: PLUGIN_ID, scope, version: revision + ".0.0", skills: [{ id: "notebook-review", version: revision,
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
        assert.ok(entry?.availability.available, scope);
        const client = host.actionClient(project), reader = { ...person, permissions: SKILLS_PERMISSIONS };
        if (entry.state !== "auto") await client.invoke(reader, skillCatalogActions.setState, {
          install_id: entry.ref.install_id, skill_id: entry.ref.skill_id, scope: "project", state: "auto",
        });
        const { results } = await client.invoke(reader, skillCatalogActions.readBodies, { refs: [entry.ref] }) as { results: SkillBodyReadResult[] };
        assert.ok(results[0]?.ok, JSON.stringify(results[0]));
        assert.equal(results[0].body, "Read notebook edition " + revision + " in " + scope + ".");
        return entry.ref;
      };
      const install = async (_revision: number) => {
        const client = host.actionClient(project);
        const listed = await client.invoke(person, pluginInstallActions.bundled, {}) as BundledPluginList;
        const view = await client.invoke(person, pluginInstallActions.preview, { bundled: { plugin_id: PLUGIN_ID, package_digest: listed.plugins[0]!.package_digest } }) as { preview_id: string; runtime_scope: string };
        assert.equal(view.runtime_scope, scope);
        const receipt = await client.invoke(person, pluginInstallActions.confirm, { preview_id: view.preview_id, consent: true }) as { plugin_id: string };
        assert.equal(receipt.plugin_id, PLUGIN_ID);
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
      await issue(2, packageAuthor("44C-replacement-author"));
      host = open();
      const current = await check(2);
      assert.deepEqual(current, last);
    } finally { await host.close(); await rm(base, { recursive: true, force: true }); }
  }
});

test("S-bundled-packages an uninstalled bundled UUID is recognized by its release bytes, and other bytes cannot claim it", async t => {
  const b = await bundledFolder();
  t.after(b.done);
  const s = service(b.folder, b.home);
  const offered = (await s.install.bundled()).plugins[0]!;
  const other = contentBundle(packageAuthor("Another author"), { pluginId: offered.plugin_id });
  await assert.rejects(s.install.preview({ bundle: other }, who), refused("plugin.id_namespace_conflict"));
  s.nothingWritten();
  const original = JSON.parse(await readFile(b.file, "utf8"));
  assert.equal((await s.install.preview({ bundle: original }, who)).preview.plugin_id, offered.plugin_id);
  await writeFile(b.file, "{corrupt");
  const broken = await s.install.bundled();
  assert.equal(broken.plugins.length, 0);
  assert.deepEqual(broken.refused.map(row => row.code), ["plugin.package_invalid"]);
  await assert.rejects(s.install.preview({ bundled: offered }, who), refused("plugin.package_invalid"));
  s.nothingWritten();
});
