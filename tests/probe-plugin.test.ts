// RAC-579 / RAC-792. Run one notes plugin through both distribution paths and compare what the Host exposes.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, writeFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROBE = "plugins/native/probe";
const GENERATED = ["apps/local-host/src/plugin-registry.generated.ts", "apps/workbench/src/builtin-plugins.ts"];
const MANIFESTS = ["apps/local-host/package.json", "apps/workbench/package.json", "package.json"];

/** A copy of the checkout without its Git data; on macOS a clone of each file (APFS), elsewhere a copy-on-write copy where the disk can. */
function copyRepository(target: string) {
  mkdirSync(target);
  for (const entry of readdirSync(root).filter(name => name !== ".git")) {
    if (process.platform === "darwin") execFileSync("cp", ["-cR", path.join(root, entry), path.join(target, entry)]);
    else execFileSync("cp", ["-a", "--reflink=auto", path.join(root, entry), path.join(target, entry)]);
  }
}
/** Each tracked path's content (a symbolic link by where it points; a submodule is a directory and is not read). */
function digestOf(file: string) {
  if (!existsSync(file)) return null;
  const stat = lstatSync(file);
  if (stat.isSymbolicLink()) return `link:${readlinkSync(file)}`;
  return stat.isFile() ? createHash("sha256").update(readFileSync(file)).digest("hex") : "directory";
}
const digests = (repository: string, files: readonly string[]) => new Map(files.map(file => [file, digestOf(path.join(repository, file))]));
function hostEsbuildBinary(): string | undefined {
  if (process.env.ESBUILD_BINARY_PATH) return process.env.ESBUILD_BINARY_PATH;
  const req = createRequire(import.meta.url);
  const pkg = `@esbuild/${process.platform}-${process.arch}`;
  const bin = process.platform === "win32" ? "esbuild.exe" : "bin/esbuild";
  try {
    return createRequire(req.resolve("esbuild")).resolve(`${pkg}/${bin}`);
  } catch { return undefined; }
}
const ESBUILD_BINARY_PATH = hostEsbuildBinary();
function run(repository: string, command: string, args: readonly string[], home?: string) {
  const result = spawnSync(command, args, { cwd: repository, encoding: "utf8", timeout: 240_000,
    env: { ...process.env, ...(home ? { MOLIS_WORK_HOME: home } : {}), CI: process.env.CI ?? "", ...(ESBUILD_BINARY_PATH ? { ESBUILD_BINARY_PATH } : {}) } });
  assert.equal(result.status, 0, `${command} ${args.join(" ")}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}
const build = (repository: string, project: string) => run(repository, process.execPath, [path.join(repository, "node_modules/typescript/bin/tsc"), "-p", `${project}/tsconfig.json`]);

function buildProbe(repository: string, file: string) {
  run(repository, process.execPath, ["scripts/build-builtin-plugins.mjs"]);
  run(repository, process.execPath, [PROBE + "/prepare-package.mjs"]);
  run(repository, process.execPath, ["tooling/plugin-cli/bin/molis-work-plugin.mjs", "pack", PROBE, file]);
}

type Walk = Record<string, unknown>;
function phase(repository: string, mode: "shipped" | "installed" | "personal", scratch: string, restart?: Walk): Walk {
  const home = path.join(scratch, mode);
  if (!restart) mkdirSync(home);
  const stdout = run(repository, process.execPath, ["--disable-warning=ExperimentalWarning", "tests/fixtures/probe-lifecycle.mjs",
    mode, scratch, ...(restart ? [JSON.stringify(restart)] : [])], home);
  return JSON.parse(stdout.trim().split("\n").at(-1)!);
}

const id = "5e20f0a3-18e4-472d-bdea-d804c0e6c437";
const service = { owner: id, cursor: { source: "notebook", account: true, connection: null, credential: null }, title: "notes",
  document: "/document", mail: "/mail?days=7", page: "Note/more" };
const kept = ["kept probe note"];
const assets = "/assets/molis-work-plugins/";
const page = "/projects/:project/plugins/" + id;
const unavailable = (reason: string) => ({ code: "plugin.export_unavailable", reason });

// Each entry names the step that removes it. A changed, new or resolved difference fails the same comparison.
const KNOWN_DIFFERENCES = {
  // 4.x — a shipped registration already owns the route before the project enables it.
  before: { shipped: { route: 403, code: "actions.plugin_disabled", actions: [], methods: [] },
    installed: { route: 404, code: null, actions: [], methods: [] } },
  official: { shipped: true, installed: null }, // 4.x
  chosen: { shipped: true, installed: false }, // 4.x
  package_digest: { shipped: false, installed: true }, // 4.x
  // The workbench supplies one document directly and loads the other from a pinned installation.
  frame: { shipped: null, installed: [page + "?frame=workbench&installation=project", 200, 200] }, // 3.x
  client: { shipped: null, installed: [page + "/client.mjs?v=digest&k=key", 200] }, // 3.x
  marker: { shipped: { document: true, script: true, module: false }, installed: { document: false, script: false, module: true } }, // 3.x
  // Re-enabling a shipped registration after uninstall leaves it uninstalled. Only content packages can be exported.
  export_enabled: { shipped: unavailable("host_build"), installed: unavailable("not_content_package") }, // 4.x
  reinstalled: { shipped: { status: 404, code: "actions.missing", state: "uninstalled" },
    installed: { status: 200, notes: kept, state: "running" } }, // 4.x
  export: { shipped: unavailable("package_missing"), installed: unavailable("not_content_package") }, // 4.x
};

function differences(shipped: Walk, installed: Walk) {
  const steps = new Set([...Object.keys(shipped), ...Object.keys(installed)]);
  return Object.fromEntries([...steps].filter(step => !isDeepStrictEqual(shipped[step], installed[step]))
    .map(step => [step, { shipped: shipped[step], installed: installed[step] }]));
}

// Equality alone cannot tell us if both paths lost the same behaviour.
function checkLifecycle(walk: Walk, manifest: PluginManifest) {
  const installation = { state: "running", stored: ["installed"], listed: ["running"], execution: "sandbox", error: null, digest: true };
  const methods = ["probe-notes"];
  const discovered = manifest.actions!.map(({ capability_id, action }) => [capability_id, action.audiences]).sort();
  const actions = ["probe.account.read", "probe.files.entries", "probe.notes.create", "probe.notes.list", "probe.notes.preview", "probe.notes.remove",
    "probe.notes.share", "probe.search.entries", "probe.settings.read", "probe.settings.write"];
  const expected = {
    enabled: 200, accountRead: { first: { title: "/first" }, second: { title: "/second" } }, service, serviceAgain: service, installation, discovered, stage: "/projects/:project/?openSurface=" + id, views: ["navigator", "stage", "side"],
    side: ["/projects/:project/side/" + id + "/aside", 200], label: "探针笔记",
    style: [assets + id + ".css", 200], script: [assets + id + ".js", 200],
    locales: { zh: "探针笔记", en: "Probe notes", ja: "テスト用ノート" },
    settings_listed: { personal: false, project: true, page: 200 },
    settings: [{ source: "provider_default", value: "Notes" }, { source: "personal", value: "Mine" },
      { source: "project", value: "Team" }, { source: "personal", value: "Mine" }],
    create_route: { status: 200, title: "first probe note" }, list_route: ["first probe note"],
    undo: { result: { ok: true }, left: [] }, kept: 200, action: kept, search: { title: kept[0], surface: id },
    deep_link: "/projects/:project/?openPlugin=" + id + "&openItem=:note",
    files: { plugin_id: id, titles: ["kept probe note.txt"] }, event: true, received: true,
    type: "探针笔记", preview: kept[0], notification: true, due: true, methods, prompts: [["read-notes", "enabled"]],
    restart: { notes: kept, same_note: true, methods, actions }, upgrade: { same: true, changed: true, installation },
    disable: 200, disabled: { route: 403, code: "actions.plugin_disabled", actions: [], methods: [], state: "installed", type: null },
    reenable: 200, reenabled: { notes: kept, state: "running" },
    readOnly: { route: 200, notes: kept, write: 400, code: "plugin.grant_denied" },
    writable: { route: 200, notes: [...kept, "allowed again"] },
    revoked: { start: "plugin.grant_denied", route: 503, actions: [] }, restored: 200,
    uninstalled: { state: "uninstalled", route: 404, code: "actions.missing", actions: [], methods: [] },
  };
  for (const [step, value] of Object.entries(expected)) assert.deepEqual(walk[step], value, step);
  assert.partialDeepStrictEqual(walk.provider, { kind: "plugin", provider_id: id, plugin_id: id, plugin_install_id: id });
  assert.partialDeepStrictEqual(walk.wiring, [{ port: "received", state: "selected", source: { source_plugin_id: id, source_port: "shared" } }]);
  assert.partialDeepStrictEqual(walk.sync, [["notes", true]]);
}

test("RAC-579 RAC-792 the same notes plugin shipped and installed through the resident Host", { timeout: 600_000 }, () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "probe-plugin-")), repository = path.join(scratch, "repo");
  try {
    copyRepository(repository);
    const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
    const before = digests(repository, tracked);
    cpSync(path.join(root, "examples/probe-plugin"), path.join(repository, PROBE), { recursive: true });
    run(repository, process.execPath, ["scripts/generate-plugin-registry.mjs"]);
    run(repository, "pnpm", ["install", "--offline", "--frozen-lockfile=false", "--config.confirmModulesPurge=false"]);
    const changed = [...digests(repository, tracked)].filter(([file, digest]) => before.get(file) !== digest).map(([file]) => file).sort();
    assert.deepEqual(changed, [...GENERATED, ...MANIFESTS, "pnpm-lock.yaml"].sort(),
      "outside the probe's package only the generator's two files, the three manifests and the lockfile change");
    run(repository, process.execPath, ["scripts/generate-plugin-registry.mjs", "--check"]);
    const initial = path.join(scratch, "initial.json");
    build(repository, PROBE);
    for (const project of ["apps/workbench", "apps/local-host"]) build(repository, project);
    buildProbe(repository, initial);
    const first = phase(repository, "shipped", scratch);

    appendFileSync(path.join(repository, PROBE, "src/manifest.ts"), '\nprobeManifest.name += " (rebuilt)";\n');
    build(repository, PROBE);
    buildProbe(repository, path.join(scratch, "updated.json"));
    const shipped = phase(repository, "shipped", scratch, first);
    const packaged = phase(root, "installed", scratch);
    const installed = phase(root, "installed", scratch, packaged);
    assert.deepEqual(differences(shipped, installed), KNOWN_DIFFERENCES);
    checkLifecycle(shipped, JSON.parse(readFileSync(initial, "utf8")).payload.manifest);

    // A personal-scope probe has no project-only notebook, views or ports. Build the same service with just one action.
    cpSync(path.join(root, "examples/probe-plugin/src/personal.ts"), path.join(repository, PROBE, "src/plugin.ts"));
    writeFileSync(path.join(repository, PROBE, "src/registration.ts"), `
      import { createProbePlugin } from "./plugin.js";
      export const registration = { manifest: createProbePlugin().manifest, create: createProbePlugin,
        package_name: "@molis-ai/molis-work-plugin-probe", factory_export: "createProbePlugin" };
      export const workbench = { contributions: [] };
    `);
    build(repository, PROBE);
    run(repository, process.execPath, ["scripts/build-builtin-plugins.mjs"]);
    const ready = { ready: true };
    assert.deepEqual(phase(repository, "personal", scratch), {
      global: service, personal: ready, project: ready, source: service, off: null, still: ready, sync: service,
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
