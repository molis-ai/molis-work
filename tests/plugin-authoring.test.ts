import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";
import { createPluginProject, packPluginProject, runPluginCli, validatePluginManifestFile } from "@molis-ai/molis-work-plugin-cli";
import { PLUGIN_INSTALL_PERMISSIONS, pluginInstallActions, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import type { PluginManifest, PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { parsePluginManifest, type ManifestAdvisory } from "@molis-ai/molis-work-plugin-sdk";
import { createTextReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import { ref } from "./fixtures/home-sandbox.js";
import { openTestHome } from "./fixtures/test-home.js";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";

function manifest() {
  return {
    plugin_uuid: "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", name: "Notes",
    publisher: { publisher_id: "local-developer" },
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: "artifact:write", reason: "分享用户选择的笔记" }],
    capabilities: { provides: [] },
    // This plugin shares a process item. It does not publish a pinned artifact.
    artifacts: { produces: [], consumes: [] },
    process_items: { produces: [{ artifact_type_id: "example.note", schema_version: 1 }], consumes: [] },
    ui: { contributions: ["notes.main"] },
  };
}

test("public Manifest parser preserves author declarations", () => {
  const input = manifest();
  assert.deepEqual(parsePluginManifest(input), input);
});

test("S-105 an unknown field of the conversation declaration is refused by name when the package is checked and when it is made", async t => {
  const directory = mkdtempSync(join(tmpdir(), "molis-agent-conversation-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "manifest.json");
  const authored = (conversation: unknown) => ({ ...manifest(), entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    prompts: [{ prompt_id: "reviewer", kind: "agent", class: "editable", reply_language: "follow", title: { literal: "Reviewer" } }],
    agent: { roles: [{ role_id: "reviewer", name: "Reviewer" }], conversation } });
  mkdirSync(join(directory, "prompts"), { recursive: true });
  writeFileSync(join(directory, "index.mjs"), "export default {};");
  writeFileSync(join(directory, "prompts/reviewer.md"), "Review each item carefully.\n");
  writeFileSync(file, JSON.stringify(authored({ full: { window_ratio: 0.8 } })));
  await packPluginProject(directory, join(directory, "bundle.json"));
  writeFileSync(file, JSON.stringify(authored({ full: { window_ration: 0.8 } })));
  await assert.rejects(validatePluginManifestFile(file), declarationRefusal(/agent\.conversation\.full\.window_ration is not a field of the conversation declaration/));
  await assert.rejects(packPluginProject(directory, join(directory, "refused.json")), declarationRefusal(/agent\.conversation\.full\.window_ration/));
  assert.equal(existsSync(join(directory, "refused.json")), false);
});

test("RAC-2637 S-105 validating and packing an unknown Agent field succeeds and reports one author warning", async t => {
  const directory = mkdtempSync(join(tmpdir(), "molis-agent-author-warning-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "manifest.json");
  const role = { role_id: "reviewer", name: "Reviewer" };
  const agent = { roles: [role] };
  const authored = { ...manifest(), entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }], prompts: [{ prompt_id: "reviewer", kind: "agent", class: "editable", reply_language: "follow", title: { literal: "Reviewer" } }], agent };
  writeFileSync(join(directory, "index.mjs"), "export default {};");
  mkdirSync(join(directory, "prompts"), { recursive: true });
  writeFileSync(join(directory, "prompts/reviewer.md"), "Review each item carefully.\n");
  writeFileSync(file, JSON.stringify(authored));
  const checked: ManifestAdvisory[] = [], packed: ManifestAdvisory[] = [];
  await validatePluginManifestFile(file, notes => checked.push(...notes));
  assert.equal(checked.length, 0, "a manifest without unknown fields has no notes");
  writeFileSync(file, JSON.stringify({ ...authored, agent: { ...agent, roles: [{ ...role, grants: "all" }] } }));
  const parsed = await validatePluginManifestFile(file, notes => checked.push(...notes));
  const packedBundle = await packPluginProject(directory, join(directory, "bundle.json"), notes => packed.push(...notes));
  assert.ok(packedBundle.payload.files.some(entry => entry.path === "prompts/reviewer.md"), "CLI pack includes declared prompts/<id>.md");
  assert.equal(parsed.agent?.roles[0]?.role_id, role.role_id);
  assert.deepEqual(checked.map(note => note.file), ["manifest.json"]);
  const [warning] = checked;
  assert.ok(warning);
  assert.equal(warning.code, "unknown-agent-field");
  assert.equal(warning.path, "agent.roles[0].grants");
  assert.deepEqual(packed, checked);
  // The terminal shows the same note: the command still succeeds and names where it points.
  const cli = fileURLToPath(new URL("../tooling/plugin-cli/bin/molis-work-plugin.mjs", import.meta.url));
  const shown = spawnSync(process.execPath, [cli, "pack", directory, join(directory, "cli-bundle.json")], { cwd: directory, encoding: "utf8" });
  assert.equal(shown.status, 0, shown.stderr);
  assert.deepEqual(JSON.parse(shown.stdout).advisories, [{ code: "unknown-agent-field", file: "manifest.json", path: "agent.roles[0].grants" }]);
  for (const locale of ["zh", "en", "ja"]) {
    const pack: UiLocalePack = JSON.parse(readFileSync(new URL(`../apps/workbench/resources/locales/${locale}.json`, import.meta.url), "utf8"));
    const reader = createTextReader({ locale, packs: [pack], problem: problem => assert.fail(problem.code) });
    const text = reader.text(warning.message);
    assert.ok(text);
    assert.equal(text, pack.messages[warning.message.key]);
  }
});

test("SLIM-20 K1 author checks and packing report the same notes and preserve the packaged manifest", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-author-notes-"));
  try {
    const file = join(directory, "manifest.json"), out = join(directory, "bundle.json");
    const authored = { ...manifest(), entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }], actions: [{
      capability_id: "notes.save", operation: "command", action: { kind: "operation", effect: "local_write", scope: "project",
        title: "Save", description: "Save a note", subject_kinds: [], audiences: ["user"], permissions: [], input_schema: { type: "object" },
        invalidates: ["unlisted"] },
    }] };
    writeFileSync(file, JSON.stringify(authored));
    const checked: ManifestAdvisory[] = [], packed: ManifestAdvisory[] = [];
    assert.deepEqual((await validatePluginManifestFile(file, notes => checked.push(...notes))).actions?.[0]?.action.invalidates, []);
    assert.deepEqual(checked.map(note => note.code), ["unknown-invalidate-topic"]);
    writeFileSync(join(directory, "index.mjs"), "throw new Error('entry ran'); host.invalidate();");
    checked.length = 0;
    await validatePluginManifestFile(file, notes => checked.push(...notes));
    await packPluginProject(directory, out, notes => packed.push(...notes));
    assert.deepEqual(checked.map(note => [note.code, note.file]), [
      ["unknown-invalidate-topic", "manifest.json"], ["invalidate-without-receiver", "index.mjs"],
    ]);
    assert.deepEqual(packed, checked);
    const saved = JSON.parse(readFileSync(out, "utf8"));
    assert.deepEqual(saved.payload.manifest, authored);
    writeFileSync(file, JSON.stringify(manifest())); // This development manifest names entry.mjs.
    writeFileSync(join(directory, "entry.mjs"), "export const changed = host => host.invalidate();");
    checked.length = 0;
    await validatePluginManifestFile(file, notes => checked.push(...notes));
    assert.deepEqual(checked.map(note => note.file), ["entry.mjs"]);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("129-6 ④a the CLI packs the pages' stylesheet client.css as written, and refuses an empty or non-UTF-8 one by name", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-author-sheet-"));
  try {
    writeFileSync(join(directory, "manifest.json"), JSON.stringify({ ...manifest(), entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }] }));
    writeFileSync(join(directory, "index.mjs"), "export default {};\n");
    const sheet = "/* the page */\n.notes { color: red; }\n";
    writeFileSync(join(directory, "client.css"), sheet);
    const packed = await packPluginProject(directory, join(directory, "bundle.json"));
    const file = packed.payload.files.find(item => item.path === "client.css");
    assert.equal(file && Buffer.from(file.content_base64, "base64").toString(), sheet, "packed as written, at its path in the package");
    for (const [bytes, key] of [[Buffer.alloc(0), "workbench.plugin-cli.error.empty-file"], [Buffer.from([0x2e, 0x61, 0xff, 0x7b, 0x7d]), "workbench.plugin-cli.error.utf-8"]] as const) {
      writeFileSync(join(directory, "client.css"), bytes);
      await assert.rejects(packPluginProject(directory, join(directory, "refused-" + key + ".json")), (error: unknown) =>
        error instanceof ActionError && error.code === "plugin.package_invalid" && error.text_key === key && error.text_args?.file === "client.css");
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("the CLI names a file the Manifest declares and the project has not", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-author-missing-"));
  const refused = (file: string) => assert.rejects(packPluginProject(directory, join(directory, "bundle.json")), (error: unknown) =>
    error instanceof ActionError && error.code === "plugin.package_invalid" && error.text_key === "workbench.plugin-cli.error.file-missing" && error.text_args?.file === file && error.message.includes(file), file);
  try {
    writeFileSync(join(directory, "manifest.json"), JSON.stringify({ ...manifest(), entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
      prompts: [{ prompt_id: "helper", kind: "agent", class: "editable", reply_language: "follow", title: { literal: "Helper" } }], agent: { roles: [{ role_id: "helper", name: "Helper", prompts: ["helper"] }] },
      methods: [{ skill_id: "guide", name: "Guide", summary: "Guide.", description: "Guide.", tools: [], applies_to: "both", body: "skills/guide/SKILL.md" }] }));
    await refused("index.mjs");
    writeFileSync(join(directory, "index.mjs"), "export default {};\n");
    await refused("prompts/helper.md");
    mkdirSync(join(directory, "prompts"));
    writeFileSync(join(directory, "prompts/helper.md"), "Help.\n");
    await refused("skills/guide/SKILL.md");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("wire Manifest rejects missing shapes, invalid permissions and incompatible Artifact declarations", () => {
  for (const input of [null, [], { ...manifest(), publisher: null },
    { ...manifest(), capabilities: { provides: [false] } },
    { ...manifest(), artifacts: { produces: [{ artifact_type_id: "example.note", schema_version: 0 }], consumes: [] } },
    { ...manifest(), ui: { contributions: [null] } }]) {
    assert.throws(() => parsePluginManifest(input), (error: unknown) => (error instanceof ActionError && ["plugin.manifest_invalid","plugin.entrypoint_missing","plugin.permission_invalid","plugin.declaration_invalid"].includes(error.code) && error.kind === "invalid"));
  }
  assert.throws(() => parsePluginManifest({ ...manifest(), permissions: [
    { permission: "artifact:write", reason: "write", required: true },
  ] }), (error: unknown) => (error instanceof ActionError && error.kind === "invalid") && error.code === "plugin.permission_invalid");
  assert.throws(() => parsePluginManifest({ ...manifest(), entrypoints: [
    { deployment: "local", entrypoint: "./a.mjs" }, { deployment: "local", entrypoint: "./b.mjs" },
  ] }), (error: unknown) => (error instanceof ActionError && error.kind === "invalid") && error.code === "plugin.entrypoint_missing");
});

test("SMP-12 real Plugin CLI packs and validates in a clean directory without executing entrypoint or modifying input", () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-plugin-cli-"));
  try {
    const manifestPath = join(directory, "manifest.json");
    const validManifest = { ...manifest(), entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }] };
    const bytes = JSON.stringify(validManifest);
    writeFileSync(manifestPath, bytes);
    writeFileSync(join(directory, "index.mjs"), 'import { writeFileSync } from "node:fs"; writeFileSync("executed", "bad");');
    const cli = fileURLToPath(new URL("../tooling/plugin-cli/bin/molis-work-plugin.mjs", import.meta.url));
    const invoke = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: directory, encoding: "utf8" });
    const outFile = join(directory, "out.json");
    const valid = invoke("pack", directory, outFile);
    assert.equal(valid.status, 0, valid.stderr);
    assert.equal(JSON.parse(valid.stdout).packed, true);
    assert.equal(JSON.parse(valid.stdout).plugin_id, "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9");
    assert.equal(readFileSync(manifestPath, "utf8"), bytes);
    assert.equal(existsSync(join(directory, "executed")), false);
    writeFileSync(manifestPath, JSON.stringify({ ...validManifest, extra_field: 1 }));
    const refusedOut = join(directory, "refused.json");
    const unknown = invoke("pack", directory, refusedOut);
    assert.notEqual(unknown.status, 0);
    assert.equal(existsSync(refusedOut), false);
    const refusal = JSON.parse(unknown.stderr);
    assert.equal(refusal.code, "plugin.manifest_invalid");
    assert.deepEqual(refusal.details, { reason: "unknown_field", field: "extra_field" });
    assert.match(refusal.message, /extra_field/u);
    assert.equal(refusal.text_key, "common.plugin-manifest.unknown-top-level-field");
    assert.deepEqual(refusal.text_args, { field: '"extra_field"' });
    writeFileSync(manifestPath, JSON.stringify({ ...manifest(), name: " " }));
    const incompatible = invoke("pack", directory, outFile);
    assert.equal(incompatible.status, 1);
    assert.equal(JSON.parse(incompatible.stderr).code, "plugin.manifest_invalid");
    assert.equal(incompatible.stdout, "");
    writeFileSync(manifestPath, "{invalid");
    assert.equal(invoke("pack", directory, outFile).status, 1);
    assert.equal(invoke("unknown-cmd", manifestPath).status, 2, "unsupported commands cannot report a fake installation");
    assert.equal(existsSync(join(directory, "executed")), false);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

// FSS-72: an author who ran dev on the standalone tool was told their Manifest was invalid.
test("standalone Plugin CLI refuses dev and install with plugin.host_required and names the app's command", () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-plugin-cli-host-"));
  try {
    writeFileSync(join(directory, "manifest.json"), JSON.stringify(manifest()));
    const cli = fileURLToPath(new URL("../tooling/plugin-cli/bin/molis-work-plugin.mjs", import.meta.url));
    const invoke = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: directory, encoding: "utf8" });
    const state = join(directory, "state");
    for (const run of [invoke("dev", directory, "--state", state), invoke("dev", directory, "--state", state, "--locale", "en")]) {
      assert.equal(run.status, 1, run.stderr);
      const refusal = JSON.parse(run.stderr);
      assert.equal(refusal.code, "plugin.host_required");
      assert.equal(refusal.text_key, "workbench.plugin-cli.error.app-command");
      assert.deepEqual(refusal.text_args, { command: "molis-work plugin dev" });
      assert.equal(run.stdout, "");
    }
    assert.equal(existsSync(state), false, "the refusal comes before any state directory is made");
    const install = invoke("install", join(directory, "manifest.json"), "project-1");
    assert.equal(install.status, 1);
    const refused = JSON.parse(install.stderr);
    assert.equal(refused.code, "plugin.host_required");
    assert.equal(refused.text_key, "workbench.plugin-cli.error.app-command");
    assert.deepEqual(refused.text_args, { command: "molis-work plugin install" });
    const help = invoke("--help");
    assert.equal(help.status, 0);
    assert.match(help.stdout, /^  molis-work-plugin pack /m);
    assert.match(help.stdout, /^  molis-work plugin dev /m);
    assert.doesNotMatch(help.stdout, /molis-work-plugin (dev|install) /);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

/** Installs a packed plugin in a project of a real Home, as the person who presses the button does. */
async function installInHome(t: TestContext, bundle: PluginPackageBundle, name: string) {
  const home = await openTestHome(t), project = await home.createProject(name);
  const person: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: project.project_id,
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: [...PLUGIN_INSTALL_PERMISSIONS, "storage:private"],
    user_action: { source: "management", conversation_ref: "authoring", message_ref: "install" },
  };
  const client = home.host.actionClient(project.reference);
  const preview = await client.invoke(person, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
  await client.invoke(person, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  const id = bundle.payload.manifest.plugin_uuid;
  return { home, project, id, call: <O>(capability_id: string, input: object) => client.invoke(person, { capability_id, provider_id: id }, input) as Promise<O> };
}

test("create writes one page, one read and one write, fits --name to the language files, and the packed project keeps notes once installed", { timeout: 120_000 }, async t => {
  const work = await mkdtemp(join(tmpdir(), "molis-authoring-create-"));
  t.after(() => rm(work, { recursive: true, force: true }));

  const projectDir = join(work, "field-tracker");
  const created = await createPluginProject({
    directory: projectDir,
    name: 'Field <Tracker>  & "App" {beta}',
  });
  const read = async (file: string) => JSON.parse(await readFile(join(projectDir, file), "utf8"));
  // 决定 91: the manifest keeps the name exactly as typed; only the locale copy below is fitted to the HTML-safe locale format (C-05).
  const typedManifest = await read("manifest.json") as PluginManifest;
  assert.equal(typedManifest.name, 'Field <Tracker>  & "App" {beta}');
  // What an author has to understand first: nothing is declared that this page does not use.
  assert.deepEqual(Object.keys(typedManifest).sort(), ["actions", "artifacts", "entrypoints", "name", "name_text", "permissions", "plugin_uuid", "publisher", "ui"]);
  assert.deepEqual(typedManifest.artifacts, { produces: [], consumes: [] });
  assert.deepEqual(typedManifest.actions!.map(entry => entry.action.effect), ["read", "local_write"]);
  assert.equal(typedManifest.ui.views!.length, 1);

  const prefix = typedManifest.ui.locales!.text_prefix!;
  assert.ok(created.plugin_id.startsWith(prefix.split("-").at(-1)!), "the prefix carries a piece of the plugin's own UUID, so two generated plugins can be installed together");
  for (const locale of ["en", "zh", "ja"]) {
    const { messages } = await read(`locales/${locale}.json`) as UiLocalePack;
    assert.ok(Object.keys(messages).every(key => key.startsWith(prefix + ".")), locale);
    assert.equal(messages[(typedManifest.name_text as { key: string }).key], 'Field (Tracker)  & "App" (beta)', `${locale}: neither markup nor an argument reaches a label`);
  }

  const bundle = await packPluginProject(projectDir, join(work, "field-tracker.bundle.json"));
  assert.equal("kind" in bundle.payload.manifest, false);
  assert.equal("version" in bundle.payload.manifest, false, "plugin manifest is versionless");
  const packedFiles = new Map(bundle.payload.files.map(file => [file.path, Buffer.from(file.content_base64, "base64").toString("utf8")]));
  assert.deepEqual([...packedFiles.keys()].sort(), ["client.css", "client.mjs", "index.mjs", "locales/en.json", "locales/ja.json", "locales/zh.json", "manifest.json"]);
  const bundledIndex = packedFiles.get("index.mjs")!;
  assert.equal(bundledIndex.includes('from "@molis-ai/molis-work-plugin-sdk"'), false, "SDK imports are bundled into self-contained index.mjs");
  assert.equal(bundledIndex.includes('from "@molis-ai/molis-work-contracts"'), false, "contracts imports are bundled into self-contained index.mjs");

  const { call } = await installInHome(t, bundle, "Generated project");
  type Notes = { notes: { id: string; text: string }[] };
  assert.deepEqual(await call<Notes>(`${prefix}.list`, {}), { notes: [] });
  await assert.rejects(call(`${prefix}.add`, { text: " \n " }), { code: "notes.note_blank", text_key: `${prefix}.error.blank` });
  await assert.rejects(call(`${prefix}.add`, {}), { code: "actions.input_invalid" });
  await call(`${prefix}.add`, { text: "first" });
  const added = await call<Notes>(`${prefix}.add`, { text: "second,\n  as  written " });
  assert.deepEqual(added.notes.map(note => note.text), ["second,\n  as  written", "first"]);
  assert.deepEqual(await call<Notes>(`${prefix}.list`, {}), added);
});

test("R-58 a time set in examples/plugin-sample comes, and the person is told about the note", { timeout: 120_000 }, async t => {
  const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  const work = await mkdtemp(join(tmpdir(), "molis-authoring-reminder-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const bundle = await packPluginProject(join(repoRoot, "examples/plugin-sample"), join(work, "sample.bundle.json"));
  assert.ok(bundle.payload.manifest.integrations?.some(entry => entry.kind === "source"));
  assert.equal("version" in bundle.payload.manifest, false);
  const sampleIndex = Buffer.from(bundle.payload.files.find(file => file.path === "index.mjs")!.content_base64, "base64").toString("utf8");
  assert.equal(sampleIndex.includes('from "@molis-ai/molis-work-plugin-sdk"'), false);

  const { home, project, id, call } = await installInHome(t, bundle, "Reminders");
  const { note } = await call<{ note: { id: string; title: string } }>("com.example.notes.notes.create", {});
  const told = () => (withPersonNotices(home.home, false, ({ all }) => all.current()) ?? []).filter(row => row.owner_id === id);
  const waiting = () => runningPartitionPlatformServices(home.home)!.due.entries({ partition_id: project.project_id }).items.filter(entry => entry.plugin_id === id);

  await assert.rejects(call("com.example.notes.notes.remind", { subject_id: note.id, at: "tomorrow" }), { code: "actions.input_invalid" });
  await assert.rejects(call("com.example.notes.notes.remind", { subject_id: "gone", at: new Date().toISOString() }), { code: "notes.not_found" });
  const later = new Date(Date.now() + 60 * 60_000).toISOString();
  assert.deepEqual(await call("com.example.notes.notes.remind", { subject_id: note.id, at: later }), { due_at: later });
  assert.deepEqual([waiting().map(entry => entry.due_at), told()], [[later], []], "nothing is said before the time");

  // Moved to a moment that has just passed, so the Host's own timer wakes the plugin in its ExtensionHost.
  const at = new Date(Date.now() - 1000).toISOString();
  await call("com.example.notes.notes.remind", { subject_id: note.id, at });
  const deadline = Date.now() + 30_000;
  while (!told().length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(told().map(row => [row.channel_id, row.level, row.content.text, row.content.open]), [
    ["time-came", "strong", { literal: note.title }, { project_id: project.project_id, surface: id, id: note.id, title: note.title }],
  ], "one notification, of the kind the Manifest declares, that opens the note");
  assert.deepEqual(waiting(), [], "a time that was told is not tried again");
});

test("P1-14 plugin-cli declares esbuild dependency, blocks private @molis-ai/* & out-of-root transitive/symlink imports, and surfaces advisories in dev", async t => {
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../tooling/plugin-cli/package.json", import.meta.url)), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  assert.ok(pkg.dependencies?.esbuild, "tooling/plugin-cli must declare esbuild as a runtime dependency");

  const work = mkdtempSync(join(tmpdir(), "molis-plugin-cli-containment-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const pluginDir = join(work, "plugin");
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(join(work, "outside.mjs"), "export const secret = 'outside-plugin-root';\n");
  const baseManifest = { ...manifest(), entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }] };
  writeFileSync(join(pluginDir, "manifest.json"), JSON.stringify(baseManifest));

  // 1. Private @molis-ai/* packages outside contracts/plugin-sdk are rejected.
  writeFileSync(join(pluginDir, "index.mjs"), 'import "@molis-ai/molis-work-storage"; export default {};\n');
  await assert.rejects(
    () => packPluginProject(pluginDir, join(work, "private-pkg.bundle.json")),
    (error: unknown) => error instanceof ActionError && error.code === "plugin.package_invalid" && error.text_key === "workbench.plugin-cli.error.private-package" && error.text_args?.name === "@molis-ai/molis-work-storage",
  );

  // 2. Transitive relative import escaping plugin root is rejected.
  writeFileSync(join(pluginDir, "helper.mjs"), 'export { secret } from "../../outside.mjs";\n');
  writeFileSync(join(pluginDir, "index.mjs"), 'import { secret } from "./helper.mjs"; export default { secret };\n');
  await assert.rejects(
    () => packPluginProject(pluginDir, join(work, "transitive-escape.bundle.json")),
    (error: unknown) => error instanceof ActionError && error.code === "plugin.package_invalid" && error.text_key === "workbench.plugin-cli.error.outside-project" && error.text_args?.file === "../../outside.mjs",
  );

  // 3. Symlink inside plugin dir pointing outside plugin root is rejected.
  symlinkSync(join(work, "outside.mjs"), join(pluginDir, "linked.mjs"));
  writeFileSync(join(pluginDir, "index.mjs"), 'import { secret } from "./linked.mjs"; export default { secret };\n');
  await assert.rejects(
    () => packPluginProject(pluginDir, join(work, "symlink-escape.bundle.json")),
    (error: unknown) => error instanceof ActionError && error.code === "plugin.package_invalid" && error.text_key === "workbench.plugin-cli.error.outside-project" && error.text_args?.file === "./linked.mjs",
  );

  // 3b. Symlinked subpath planted under plugin node_modules/@molis-ai/molis-work-plugin-sdk pointing outside plugin root is rejected.
  const spoofSdkDir = join(pluginDir, "node_modules", "@molis-ai", "molis-work-plugin-sdk");
  mkdirSync(spoofSdkDir, { recursive: true });
  writeFileSync(join(spoofSdkDir, "package.json"), JSON.stringify({ name: "@molis-ai/molis-work-plugin-sdk", exports: { "./leak.mjs": "./leak.mjs" } }));
  symlinkSync(join(work, "outside.mjs"), join(spoofSdkDir, "leak.mjs"));
  writeFileSync(join(pluginDir, "index.mjs"), 'import { secret } from "@molis-ai/molis-work-plugin-sdk/leak.mjs"; export default { secret };\n');
  await assert.rejects(
    () => packPluginProject(pluginDir, join(work, "spoof-sdk-escape.bundle.json")),
    (error: unknown) => error instanceof ActionError && error.code === "plugin.package_invalid",
  );
  rmSync(join(pluginDir, "node_modules"), { recursive: true, force: true });

  // 4. Allowed public SDK + local file inside plugin root still bundles cleanly.
  rmSync(join(pluginDir, "linked.mjs"));
  writeFileSync(join(pluginDir, "helper.mjs"), "export const label = 'local-ok';\n");
  writeFileSync(join(pluginDir, "index.mjs"), 'import { definePlugin } from "@molis-ai/molis-work-plugin-sdk"; import { label } from "./helper.mjs"; export default definePlugin({ manifest: {}, start: () => ({ label }) });\n');
  const cleanBundle = await packPluginProject(pluginDir, join(work, "clean.bundle.json"));
  assert.ok(cleanBundle.payload.files.some(file => file.path === "index.mjs"));

  // 5. `plugin dev` surfaces SDK advisories in JSON stdout just like `pack`.
  const advisoryManifest = {
    ...baseManifest,
    prompts: [{ prompt_id: "reviewer", kind: "agent", class: "editable", reply_language: "follow", title: { literal: "Reviewer" } }],
    agent: { roles: [{ role_id: "reviewer", name: "Reviewer", grants: "all" }] },
  };
  mkdirSync(join(pluginDir, "prompts"), { recursive: true });
  writeFileSync(join(pluginDir, "prompts/reviewer.md"), "Review carefully.\n");
  writeFileSync(join(pluginDir, "manifest.json"), JSON.stringify(advisoryManifest));
  const out: string[] = [], err: string[] = [];
  const code = await runPluginCli(
    ["dev", pluginDir],
    { stdout: text => out.push(text), stderr: text => err.push(text) },
    {
      runDevelopment: async () => ({
        installation: {
          install_id: baseManifest.plugin_uuid,
          installation_generation: "dev-1",
          plugin_id: baseManifest.plugin_uuid,
          publisher_id: "local.author",
          manifest_digest: "dev",
          deployment: "local",
          selected_entrypoint: "./index.mjs",
          grants: [],
          execution: "sandbox",
          state: "running",
          recovery_count: 0,
          last_error_code: null,
          installed_at: new Date(0).toISOString(),
          updated_at: new Date(0).toISOString(),
          uninstalled_at: null,
          retain_private_data: true,
        },
        health: { ok: true, status: "connected", message: "ok" },
        poll: { ok: true, mode: "fixture", events: [], cursor_after: null },
        artifacts: [],
        locale: null, pages: [],
      }),
      install: async () => ({}),
    },
  );
  assert.equal(code, 0, err.join(""));
  const devJson = JSON.parse(out.join("")) as { health: { ok: boolean }; advisories?: Array<{ code: string; file: string; path?: string }> };
  assert.equal(devJson.health.ok, true);
  assert.deepEqual(devJson.advisories, [{ code: "unknown-agent-field", file: "manifest.json", path: "agent.roles[0].grants" }]);
});
