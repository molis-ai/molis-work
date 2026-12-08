import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { packPluginProject, validatePluginManifestFile } from "@molis-ai/molis-work-plugin-cli";
import { parsePluginManifest, type ManifestAdvisory } from "@molis-ai/molis-work-plugin-sdk";
import { createTextReader } from "@molis-ai/molis-work-plugin-sdk/ui";

function manifest() {
  return {
    plugin_uuid: "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", version: "1.0.0", name: "Notes", kind: "integration",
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

test("RAC-2637 S-105 validating and packing an unknown Agent field succeeds and reports one author warning", async t => {
  const directory = mkdtempSync(join(tmpdir(), "molis-agent-author-warning-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "manifest.json");
  const role = { role_id: "reviewer", name: "Reviewer" };
  const agent = { roles: [role], prompts: [{ prompt_id: role.role_id, version: 1 }] };
  const authored = { ...manifest(), kind: "app", entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }], agent };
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
      const refusal = JSON.parse(run.stderr) as { code: string; message: string };
      assert.equal(refusal.code, "plugin.host_required");
      assert.match(refusal.message, /molis-work plugin dev/);
      assert.equal(run.stdout, "");
    }
    assert.equal(existsSync(state), false, "the refusal comes before any state directory is made");
    const install = invoke("install", join(directory, "manifest.json"), "project-1");
    assert.equal(install.status, 1);
    assert.equal(JSON.parse(install.stderr).code, "plugin.host_required");
    const help = invoke("--help");
    assert.equal(help.status, 0);
    assert.match(help.stdout, /^  molis-work-plugin pack /m);
    assert.match(help.stdout, /^  molis-work plugin dev /m);
    assert.doesNotMatch(help.stdout, /molis-work-plugin (dev|install) /);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
