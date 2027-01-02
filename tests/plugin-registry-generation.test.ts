import { builtinPluginUuid, BUILDER_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { HOST_FRAMED_SURFACES } from "@molis-ai/molis-work-app-workbench";
import { HOST_SURFACE_REGISTRATIONS, PREINSTALLED_LIST, catalogProblems } from "@molis-ai/molis-work-app-local-host/testing";
import { SHIPPED_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { formatHeader, INVENTORY_DOC } from "../scripts/gates/package-inventory.mjs";
import { REGISTRATION_CONTRACT, contractKeys, pluginPackageProblems } from "../scripts/gates/home-runtime-entries.mjs";
import { WORKSPACE_PACKAGES, pluginPackageEntries } from "../scripts/workspace-packages.mjs";

// Exercise the inputs to the package build separately from the Host's actual preinstall list.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(file => file && existsSync(path.join(root, file)));
const FEED = "plugins/native/feed/src/registration.ts", FEED_PACKAGE = "plugins/native/feed/package.json";
const readReal = (file: string): string | null => { try { return readFileSync(path.join(root, file), "utf8"); } catch { return null; } };

type Entry = { path: string; name: string };
/** The repository as it is, with some files replaced (a string) or removed (null). */
function tree(changes: Record<string, string | null> = {}) {
  const files = [...new Set([...tracked, ...Object.keys(changes)])].filter(file => changes[file] !== null);
  return { files, read: (file: string) => (file in changes ? changes[file] : readReal(file)) ?? null };
}
const feed = (from: string, to: string) => {
  const text = readReal(FEED)!;
  assert.ok(text.includes(from), `${FEED} still has ${from}`);
  return { [FEED]: text.replace(from, to) };
};
type PackageJson = { "molis-work": Record<string, unknown>; exports: Record<string, unknown> };
const feedPackage = (edit: (json: PackageJson) => void) => {
  const json = JSON.parse(readReal(FEED_PACKAGE)!) as PackageJson;
  edit(json);
  return { [FEED_PACKAGE]: `${JSON.stringify(json, null, 2)}\n` };
};
const problems = (changes: Record<string, string | null>, packages: readonly Entry[] = WORKSPACE_PACKAGES) =>
  pluginPackageProblems(tree(changes), packages).join("\n");
test("W5-02-REG-02: every workspace declaration builds the same Manifest the Host loads, exactly once", () => {
  assert.deepEqual(pluginPackageProblems(tree(), WORKSPACE_PACKAGES), []);
  const inputs = new Map(SHIPPED_REGISTRATIONS.map(entry => [entry.manifest.plugin_uuid, entry.manifest]));
  assert.equal(inputs.size, SHIPPED_REGISTRATIONS.length);
  assert.deepEqual(PREINSTALLED_LIST.map(entry => entry.plugin_uuid).sort(), [...inputs.keys()].sort());
  for (const { plugin_uuid, manifest, package_digest } of PREINSTALLED_LIST) {
    assert.deepEqual(manifest, JSON.parse(JSON.stringify(inputs.get(plugin_uuid))), plugin_uuid);
    const folder = path.join(root, "apps/local-host/dist/preinstalled-plugins", plugin_uuid, package_digest);
    assert.deepEqual(JSON.parse(readFileSync(path.join(folder, "manifest.json"), "utf8")), manifest);
    assert.ok(readFileSync(path.join(folder, "index.mjs")).length > 0);
  }
});

test("host-08 / 2c-5: a registration keeps only its Manifest and factory; everything else is the plugin's workbench entry", () => {
  const keys = contractKeys(tree());
  assert.deepEqual(keys.problems, []);
  assert.deepEqual([...keys.top!].sort(), ["create", "factory_export", "manifest", "package_name"]);
  for (const key of ["project_runtime", "workbench", "sync", "stylesheet", "clientFactory"]) {
    const snippet = `  ${key}: {},`;
    assert.match(problems(feed("  manifest: feedManifest,", `${snippet}\n  manifest: feedManifest,`)), new RegExp(`has key "${key}", which PluginRegistration does not declare`), key);
  }
  assert.match(problems(feed('  package_name: "@molis-ai/molis-work-plugin-feed",', '  package_name: "@molis-ai/molis-work-plugin-inbox",')), /must give "package_name" as its own package name, "@molis-ai\/molis-work-plugin-feed"/);
  assert.match(problems(feed("  order: 5,", '  order: 5, manifest: feedManifest,')), /has workbench key "manifest"/);
});

test("W5-02-REG-02 RAC-566: the Host and shell cannot regain a second registry", () => {
  for (const file of ["apps/workbench/src/builtin-plugins.ts", "apps/local-host/src/plugin-registry.generated.ts"]) {
    assert.equal(readReal(file), null);
    for (const text of ["", "export const entries = [];", "export { registration } from './foreign.js';"]) {
      assert.ok(problems({ [file]: text }).includes(file + " is a retired plugin registry"));
    }
  }
});

test("W5-02-REG-02: the package check names the package whose declaration and file disagree", () => {
  assert.match(problems({ [FEED]: null }), /molis-work-plugin-feed: package\.json declares a registration but plugins\/native\/feed\/src\/registration\.ts does not exist/);
  assert.match(problems(feedPackage(json => { delete json["molis-work"].registration; })), /molis-work-plugin-feed: has src\/registration\.ts but its package\.json does not declare it/);
  assert.match(problems(feedPackage(json => { json["molis-work"].registration = "./entry"; })), /"molis-work"\.registration must be "\.\/registration"/);
  assert.match(problems(feedPackage(json => { json.exports["./registration"] = "./dist/registration.js"; })), /exports "\.\/registration" must be \{ "types"/);
  assert.match(problems({ "plugins/native/stray/src/registration.ts": "export const registration = {};\n" }), /plugins\/native\/stray\/src\/registration\.ts belongs to no package in scripts\/workspace-packages\.mjs/);
});

test("W5-02-REG-02 W5-02-REG-03: the package check refuses keys the contract does not have, in the registration and in the workbench entry", () => {
  assert.match(problems(feed("  manifest: feedManifest,", "  extra: true,\n  manifest: feedManifest,")), /has key "extra", which PluginRegistration does not declare/);
  assert.match(problems(feed("  order: 5,", "  order: 5,\n  placement: \"stage\",")), /has workbench key "placement", which PluginWorkbenchRegistration does not declare/);
  assert.match(problems(feed("  manifest: feedManifest,", "  ...{},\n  manifest: feedManifest,")), /has a member that is not a plain property \(\.\.\.\{\}\)/);
  assert.match(problems(feed("  manifest: feedManifest,", "  manifest: feedManifest,\n  manifest: feedManifest,")), /repeats key "manifest"/);
  assert.match(problems(feed("export const workbench", "const workbench")), /must export one `workbench`/);
  assert.match(problems(feed("export const workbench: PluginWorkbenchRegistration = {", "export const workbench: PluginWorkbenchRegistration = WORKBENCH;\nconst WORKBENCH: PluginWorkbenchRegistration = {")), /must give `workbench` an object literal/);
  assert.match(problems(feed("export const registration: PluginRegistration =", "export let registration: PluginRegistration =")), /must declare `registration` with const/);
  assert.match(problems(feed("export const registration: PluginRegistration = {", "export const registration: PluginRegistration = REGISTRATION;\nconst REGISTRATION: PluginRegistration = {")), /must give `registration` an object literal/);
});

test("W5-02-REG-02: deleting a plugin's declaration and source together still fails", () => {
  const dropped = {
    ...feedPackage(json => { delete json["molis-work"].registration; delete json.exports["./registration"]; }),
    [FEED]: null,
  };
  assert.match(problems(dropped), /molis-work-plugin-feed: has no registration; every plugin package writes plugins\/native\/feed\/src\/registration\.ts and declares it in package\.json/);
  // A new plugin that forgot its registration is the same case.
  const dir = "plugins/native/forgetful", name = "@molis-ai/molis-work-plugin-forgetful";
  const forgetful = { [`${dir}/package.json`]: `${JSON.stringify({ name, exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } } }, null, 2)}\n` };
  assert.match(problems(forgetful, [...WORKSPACE_PACKAGES, { path: dir, name }]), /molis-work-plugin-forgetful: has no registration/);
  // Only a layout that has adopted registrations is asked: the scratch layouts of the gates' own tests list plugin packages and nothing else.
  const lone = { files: [], read: (file: string) => (file === `${dir}/package.json` ? forgetful[file] : null) };
  assert.deepEqual(pluginPackageProblems(lone, [{ path: dir, name }]), []);
});

test("W5-02-REG-02 / 113-B3: the package check refuses retired registration keys (catalog_order, companions, default_enabled, observation, clientUses, surfaceAliases, searchRow, recordRow, frameStyleFeatures, stylesheet*, clientServed, clientAssets, settingsStylesheet, specimens)", () => {
  // What a plugin turns on with it is its Manifest's `dependencies` with `enable_with` since batch 109-1; catalog_order retired in 113-B3; observation moved to Manifest in 113.3 (ai-03).
  assert.match(problems(feed("  manifest: feedManifest,", "  catalog_order: 10,\n  manifest: feedManifest,")), /has key "catalog_order", which PluginRegistration does not declare/);
  assert.match(problems(feed("  manifest: feedManifest,", '  companions: ["inbox"],\n  manifest: feedManifest,')), /has key "companions", which PluginRegistration does not declare/);
  assert.match(problems(feed("  manifest: feedManifest,", "  default_enabled: true,\n  manifest: feedManifest,")), /has key "default_enabled", which PluginRegistration does not declare/);
  assert.match(problems(feed("  manifest: feedManifest,", "  observation: { coverage: [] },\n  manifest: feedManifest,")), /has key "observation", which PluginRegistration does not declare/);
  for (const [key, snippet] of [
    ["clientUses", 'clientUses: ["inbox"],'],
    ["surfaceAliases", 'surfaceAliases: ["sources"],'],
    ["searchRow", 'searchRow: { selector: "[data-x]", idDataset: "x" },'],
    ["recordRow", 'recordRow: { selector: "[data-x]", idDataset: "x" },'],
    ["frameStyleFeatures", 'frameStyleFeatures: ["detail-reading"],'],
    ["stylesheetPrefixes", 'stylesheetPrefixes: ["source-"],'],
    ["stylesheetShared", 'stylesheetShared: ["feed-x"],'],
    ["stylesheetUses", 'stylesheetUses: ["git"],'],
    ["stylesheetLayer", 'stylesheetLayer: "beneath-shell",'],
    ["settingsStylesheet", 'settingsStylesheet: "",'],
    ["clientServed", 'clientServed: true,'],
    ["clientAssets", 'clientAssets: [],'],
    ["specimens", 'specimens: () => [],'],
  ] as const) {
    assert.match(problems(feed("  order: 5,", `  order: 5,\n  ${snippet}`)), new RegExp(`has workbench key "${key}", which PluginWorkbenchRegistration does not declare`), key);
  }
});

test("W5-02-REG-02: the built catalog has no repeated Manifest id, and every id it names is in it", () => {
  assert.deepEqual(catalogProblems(PREINSTALLED_LIST), []);
  const feedEntry = PREINSTALLED_LIST.find(entry => entry.manifest.plugin_uuid === builtinPluginUuid("feed"))!;
  const without = (id: string) => PREINSTALLED_LIST.filter(entry => entry.manifest.plugin_uuid !== id);
  const cases: Array<[string, typeof PREINSTALLED_LIST, RegExp]> = [
    ["repeated Manifest id", [...PREINSTALLED_LIST, feedEntry], new RegExp(`two plugins have the Manifest id ${feedEntry.manifest.plugin_uuid.replaceAll(".", "\\.")}`)],
    ["dangling enable_with", without(builtinPluginUuid("inbox")), new RegExp(`${feedEntry.manifest.plugin_uuid} enables ${builtinPluginUuid("inbox")} with it, which is not in the catalog`)],
  ];
  for (const [label, catalog, expected] of cases) assert.match(catalogProblems(catalog).join("\n"), expected, label);
});

test("113-B1 platform framed surfaces stay outside the plugin catalog and match between Host and Workbench", () => {
  assert.equal(PREINSTALLED_LIST.some(entry => entry.manifest.plugin_uuid === BUILDER_PLUGIN_ID), false, "the studio is not a catalog plugin");
  assert.deepEqual(catalogProblems(PREINSTALLED_LIST, HOST_FRAMED_SURFACES), [], "the platform surfaces' declarations stay valid");
  assert.match(catalogProblems(PREINSTALLED_LIST, [{ ...HOST_FRAMED_SURFACES[0]!, manifest: PREINSTALLED_LIST[0]!.manifest }]).join("\n"), /two plugins have the Manifest id /);
  // The Host's list and the shell's are the same declarations, so the shell never frames a surface the Host gives no requests or words.
  assert.deepEqual(HOST_SURFACE_REGISTRATIONS.map(entry => [entry.manifest, entry.workbench]),
    HOST_FRAMED_SURFACES.map(entry => [entry.manifest, entry.workbench]), "the two platform surface lists agree");
  assert.deepEqual(HOST_SURFACE_REGISTRATIONS.map(entry => entry.package_name), ["@molis-ai/molis-work-plugin-studio", "@molis-ai/molis-work-module-shelf"]);
});

test("W5-02-REG-02: loading the Host rejects an invalid catalog before the module becomes available", () => {
  const runner = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { fileURLToPath } from "node:url";
    const target = fileURLToPath(new URL("./preinstalled-plugins/preinstalled.json", import.meta.resolve("@molis-ai/molis-work-app-local-host")));
    const read = fs.readFileSync;
    fs.readFileSync = (path, ...args) => {
      const data = read(path, ...args);
      if ((path instanceof URL ? fileURLToPath(path) : String(path)) !== target || process.argv[1] === "valid") return data;
      const list = JSON.parse(data), entries = list.plugins;
      if (process.argv[1] === "duplicate") entries.push(entries[0]);
      else entries[0].manifest.dependencies = [{ plugin_uuid: "da96ce9f-a57e-4c3d-b1e1-bcc99a9d7181", enable_with: true, reason: "test" }];
      return JSON.stringify(list);
    };
    syncBuiltinESMExports();
    await import("@molis-ai/molis-work-app-local-host");
    process.stdout.write("host loaded");
  `;
  const load = (mode: string) => spawnSync(process.execPath, ["--input-type=module", "--eval", runner, mode], {
    cwd: root, encoding: "utf8", timeout: 30_000,
  });
  const valid = load("valid");
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(valid.stdout, "host loaded");
  for (const [mode, expected] of [
    ["duplicate", /Built-in plugin catalog: two plugins have the Manifest id /],
    ["dangling", /Built-in plugin catalog: .* enables da96ce9f-a57e-4c3d-b1e1-bcc99a9d7181 with it, which is not in the catalog/],
  ] as const) {
    const invalid = load(mode);
    assert.equal(invalid.status, 1, invalid.stderr);
    assert.match(invalid.stderr, expected);
    assert.equal(invalid.stdout, "", "the public module must not finish loading");
  }
});

test("RAC-572: application and root manifests must not bring plugin source into the release", () => {
  assert.equal(problems({}), "");
  for (const file of ["package.json", "apps/local-host/package.json", "apps/workbench/package.json"]) {
    for (const name of ["@molis-ai/molis-work-plugin-feed", "@molis-ai/molis-work-integration-catalog"]) {
      for (const group of ["dependencies", "optionalDependencies", "peerDependencies"]) {
        const json = JSON.parse(readReal(file)!);
        json[group] = { ...json[group], [name]: "workspace:*" };
        assert.ok(problems({ [file]: JSON.stringify(json) }).includes(`${file}: ${group} must not include plugin package ${name}`));
      }
    }
  }
});

test("W5-02-REG-03 / RAC-574 RAC-575: the workspace discovers a new plugin from its own directory alone", t => {
  const checkout = mkdtempSync(path.join(tmpdir(), "new-plugin-"));
  t.after(() => rmSync(checkout, { recursive: true, force: true }));
  const dir = "plugins/native/probe-future", name = ["@molis-ai/molis-work-plugin", "probe-future"].join("-");
  const manifest = JSON.parse(readReal(FEED_PACKAGE)!);
  manifest.name = name;
  const own = {
    [`${dir}/package.json`]: JSON.stringify(manifest),
    [`${dir}/src/registration.ts`]: readReal(FEED)!.replace("@molis-ai/molis-work-plugin-feed", name),
  };
  mkdirSync(path.join(checkout, dir, "src"), { recursive: true });
  for (const [file, text] of Object.entries(own)) writeFileSync(path.join(checkout, file), text);
  const discovered = pluginPackageEntries(checkout);
  assert.deepEqual(discovered.map(item => [item.path, item.name, item.kind, item.registration]), [[dir, name, "plugin", "./registration"]]);
  assert.match(problems(own), /belongs to no package/);
  assert.equal(problems(own, [...WORKSPACE_PACKAGES, ...discovered]), "");
  const files = tree(own).files.filter(file => !file.startsWith(dir + "/") && /\.(?:ts|mts|mjs|cjs|js|json|md|ya?ml)$/.test(file));
  const mentions = (changes: Record<string, string>) => {
    const snapshot = tree(changes);
    return files.filter(file => snapshot.read(file)?.includes(name));
  };
  assert.deepEqual(mentions(own), []);
  const added = "apps/local-host/src/project-plugins.ts";
  assert.deepEqual(mentions({ ...own, [added]: `import "${name}/registration";` }), [added]);
});

test("a multi-plugin build checks the package owner, shape and factory of the returned entries", () => {
  const file = "plugins/official-integrations/catalog/src/registration.ts";
  const original = readReal(file)!;
  const changed = (from: string, to: string) => {
    const text = original.replace(from, to);
    assert.notEqual(text, original);
    return problems({ [file]: text });
  };
  assert.match(changed('package_name: "@molis-ai/molis-work-integration-catalog"', 'package_name: "other"'), /must give "package_name" as its own/);
  assert.match(changed("factory_export: name,", ""), /must declare "factory_export"/);
  assert.match(changed("factory_export: name,", "factory_export: name, ...extra,"), /not a plain property/);
});

test("W5-15-10 W5-02-REG-04 a built-in plugin’s capabilities live only in its own package.json block", () => {
  for (const packagePath of ["plugins/native/schedule", "plugins/native/ppt", "plugins/official-integrations/catalog"]) {
    const manifest = JSON.parse(readReal(`${packagePath}/package.json`)!) as { "molis-work": Record<string, unknown> };
    const entry = WORKSPACE_PACKAGES.find((item) => item.path === packagePath);
    assert.ok(entry, packagePath);
    assert.deepEqual(entry.capabilities, manifest["molis-work"].capabilities, packagePath);
  }
});

// The review of #1299: a plugin's package.json carries its "molis-work" block, but not its layer. The boundary rules and the
// CODEOWNERS role follow `kind`, so the path decides it (and the maturity); a package that writes another value fails the real check.
test("RAC-576 W5-02-REG-05 a clean tracked fixture passes, then rejects another plugin kind or maturity", { timeout: 120_000 }, t => {
  const scratch = mkdtempSync(path.join(tmpdir(), "plugin-kind-")), repository = path.join(scratch, "repo");
  const untracked = mkdtempSync(path.join(root, "rac576-untracked-"));
  try {
    const sentinel = path.join(path.relative(root, untracked), ".claude/worktrees/nested/untracked.txt");
    mkdirSync(path.dirname(path.join(root, sentinel)), { recursive: true });
    writeFileSync(path.join(root, sentinel), "untracked fixture sentinel\n");
    // The checker reads tracked sources/manifests/docs, not dist. Keep tracked symlinks as links; never follow a checkout's
    // ignored output or nested worktrees. Its only runtime imports are TypeScript and test-kit's public built entry.
    for (const file of tracked) {
      const source = path.join(root, file), destination = path.join(repository, file);
      mkdirSync(path.dirname(destination), { recursive: true });
      if (lstatSync(source).isSymbolicLink()) symlinkSync(readlinkSync(source), destination);
      else copyFileSync(source, destination);
    }
    symlinkSync(path.join(root, "node_modules"), path.join(repository, "node_modules"));
    assert.equal(existsSync(path.join(repository, sentinel)), false, "untracked nested worktrees are not copied");
    const sample = "plugins/native/diff/package.json", original = readReal(sample)!;
    const check = (block: Record<string, unknown>) => {
      const json = JSON.parse(original) as { "molis-work": Record<string, unknown> };
      writeFileSync(path.join(repository, sample), `${JSON.stringify({ ...json, "molis-work": { ...json["molis-work"], ...block } }, null, 2)}\n`);
      return spawnSync(process.execPath, ["scripts/check-package-boundaries.mjs"], { cwd: repository, encoding: "utf8" });
    };
    const unchanged = check({});
    assert.equal(unchanged.status, 0, unchanged.stdout + unchanged.stderr);
    assert.deepEqual(JSON.parse(unchanged.stdout).errors, [], "the complete unmodified fixture passes the real checker");
    t.diagnostic(`unchanged fixture: exit ${unchanged.status}, ${tracked.length} tracked files, untracked nested sentinel excluded`);
    const foundation = check({ kind: "foundation" });
    assert.equal(foundation.status, 1, foundation.stdout + foundation.stderr);
    assert.deepEqual(JSON.parse(foundation.stdout).errors, [
      "[workspace-inventory] plugins/native/diff: molis-work block may only declare maturity/capabilities/registration/extraWorkspaceDependencies/extraDependencies; it declares kind",
    ]);
    t.diagnostic(`kind mutation: exit ${foundation.status}, ${JSON.stringify(JSON.parse(foundation.stdout).errors)}`);
    const contractOnly = check({ maturity: "contract-only" });
    assert.equal(contractOnly.status, 1, contractOnly.stdout + contractOnly.stderr);
    // W5-15: the old migration word is no longer a package maturity; a block may only name one of the three live words.
    // The later checks read the same block, so each consequence is expected too — every one of them names the plugin.
    const maturityProblems = JSON.parse(contractOnly.stdout).errors as string[];
    assert.deepEqual(
      maturityProblems.filter((message) => message.includes("package maturity must be one of")),
      ['[workspace-inventory] plugins/native/diff: package maturity must be one of production/experimental/slice, got "contract-only"'],
    );
    assert.ok(maturityProblems.length > 1, "the package.json, source, README and SSOT checks all read the same block");
    assert.ok(
      maturityProblems.every((message) => message.includes("plugins/native/diff")),
      `every consequence names the plugin: ${JSON.stringify(maturityProblems)}`,
    );
    t.diagnostic(`maturity mutation: exit ${contractOnly.status}, ${JSON.stringify(maturityProblems)}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    rmSync(untracked, { recursive: true, force: true });
  }
});

test("repository tools decode a non-ASCII checkout and health checks the target's own registrations", { timeout: 60_000 }, t => {
  const repo = mkdtempSync(path.join(tmpdir(), "项目 A-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const put = (file: string, text: string) => {
    mkdirSync(path.join(repo, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(repo, file), text);
  };
  execFileSync("git", ["init", "-q"], { cwd: repo });
  // The health command bundles the translation checker from source before reading the target's tracked files.
  for (const directory of ["scripts", "tooling/translation-check/src", "packages/plugin-sdk/src", "packages/contracts/src"]) {
    cpSync(path.join(root, directory), path.join(repo, directory), { recursive: true });
  }
  symlinkSync(path.join(root, "node_modules"), path.join(repo, "node_modules"));
  put("scripts/workspace-packages.mjs", "export const WORKSPACE_PACKAGES = [], pluginPackageEntries = () => [];\n");
  put(INVENTORY_DOC, formatHeader() + "\n");
  execFileSync("git", ["add", "--", INVENTORY_DOC], { cwd: repo });
  const run = (tool: string, ...args: string[]) => spawnSync(process.execPath, [tool, ...args], { cwd: repo, encoding: "utf8" });
  for (const [file, ...args] of [["check-health-gates.mjs"], ["test-imports.mjs", "--check"], ["gates/package-inventory.mjs", "--check"]]) {
    const result = run("scripts/" + file, ...args);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }
  const external = () => run(path.join(root, "scripts/check-health-gates.mjs"), "--root", repo);
  assert.match(external().stdout, /plugin packages \(not applicable/u);
  for (const file of [FEED, FEED_PACKAGE]) put(file, readReal(file)!);
  execFileSync("git", ["add", "--", FEED, FEED_PACKAGE, REGISTRATION_CONTRACT], { cwd: repo });
  const fresh = external();
  assert.equal(fresh.status, 0, fresh.stdout + fresh.stderr);
  put(FEED, readReal(FEED)!.replace("@molis-ai/molis-work-plugin-feed", "different-owner"));
  const stale = external();
  assert.equal(stale.status, 1, stale.stderr);
  assert.match(stale.stderr, /must give "package_name" as its own/u);
});
