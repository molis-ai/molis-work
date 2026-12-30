import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, lstat, mkdtemp, mkdir, readFile, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { exists } from "@molis-ai/molis-work-host-base";
import { hostInstaller, releaseProfile } from "@molis-ai/molis-work-app-local-host";
import { parsePluginPackage } from "@molis-ai/molis-work-plugin-runtime";
import { checkNativePtyPrereqs, checkNodeVersion, runPreflight } from "../scripts/preflight-env.mjs";
import { workSettings } from "../scripts/account-environments.mjs";
import { bundleDesktopWeb } from "../apps/desktop/tooling/bundle-web.mjs";

const exec = promisify(execFile);
const devDistribution = { profile: "dev", ...workSettings("dev", undefined, { publicOnly: true, installed: true }) };

// CSL-03: both the Desktop payload and the installed release must be self-contained.
async function assertLicenseMaterials(directory: string): Promise<void> {
  const license = await readFile(join(process.cwd(), "LICENSE"), "utf8");
  const scope = join(directory, "node_modules", "@molis-ai");
  const packages = (await readdir(scope)).filter(name => name.startsWith("molis-work-"));
  assert.ok(packages.includes("molis-work-plugin-sdk"));
  for (const target of [directory, ...packages.map(name => join(scope, name))]) {
    const metadata = JSON.parse(await readFile(join(target, "package.json"), "utf8"));
    assert.equal(metadata.license, "SEE LICENSE IN LICENSE", target);
    assert.equal(await readFile(join(target, "LICENSE"), "utf8"), license, target);
    assert.ok((await lstat(join(target, "LICENSE"))).isFile(), target);
  }
}

test("ARCV-03 payload creation preserves a dangling destination link and propagates invalid paths", async t => {
  const root = await mkdtemp(join(tmpdir(), "payload-links-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = join(root, "target");
  const link = join(root, "destination");
  await symlink(target, link);
  const prepare = (destinationDirectory: string) => hostInstaller.runtimePayload({
    sourceDirectory: root, destinationDirectory, nodeExecutablePath: process.execPath, desktopDistribution: devDistribution,
  });
  assert.equal(await exists(link), false);
  await assert.rejects(prepare(link), { code: "installer.source.invalid", text_key: "workbench.installer.error.output-exists", text_args: { path: link } });
  assert.ok((await lstat(link)).isSymbolicLink());
  assert.equal(await exists(target), false);

  await writeFile(target, "keep");
  assert.equal(await exists(link), true);
  assert.equal(await readFile(link, "utf8"), "keep");
  const invalid = join(target, "child");
  await assert.rejects(prepare(invalid), { code: "ENOTDIR" });
  await assert.rejects(exists(invalid), { code: "ENOTDIR" });
});

test("desktop packaging through a temporary directory link keeps resource URLs valid after relocation", async t => {
  const root = await mkdtemp(join(tmpdir(), "desktop-bundle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const stage = join(root, "volume", "temporary", "payload");
  const link = join(root, "alias");
  const installed = join(root, "installed app");
  await mkdir(join(stage, "dist", "web"), { recursive: true });
  await symlink(join(root, "volume", "temporary"), link, "dir");
  await writeFile(join(stage, "package.json"), JSON.stringify({ type: "module" }));
  await writeFile(join(stage, "dist", "web", "server.js"), `
    import { readFileSync } from "node:fs";
    export const local = readFileSync(new URL("./entry.txt", import.meta.url), "utf8");
    export const load = () => import("../reader.js");
  `);
  await writeFile(join(stage, "dist", "reader.js"), `
    import { readFileSync } from "node:fs";
    export const asset = readFileSync(new URL("./asset.txt", import.meta.url), "utf8");
  `);
  await writeFile(join(stage, "dist", "web", "entry.txt"), "entry");
  await writeFile(join(stage, "dist", "asset.txt"), "module");
  await bundleDesktopWeb(join(link, "payload"));
  await rename(stage, installed);
  const server = await import(pathToFileURL(join(installed, "dist", "web", "server.js")).href);
  assert.equal(server.local, "entry");
  assert.equal((await server.load()).asset, "module");
});

// The bundler drops an import that is only there for what it does, unless the package says it does something (`sideEffects`). The Host hands
// itself over to the service connections and to the models in such imports; without them the app starts, and fails at the first connection or model.
test("62-4B-2f the desktop bundle keeps what the Host hands over when it loads", async t => {
  const runtime = await mkdtemp(join(tmpdir(), "molis-bundle-handover-"));
  t.after(() => rm(runtime, { recursive: true, force: true }));
  await mkdir(join(runtime, "dist", "web"), { recursive: true });
  await symlink(join(process.cwd(), "node_modules"), join(runtime, "node_modules"), "dir");
  // The bundle leaves the icons out and the app installs them beside it; in the workspace only the design system has them.
  await mkdir(join(runtime, "dist", "node_modules"));
  await symlink(join(process.cwd(), "packages", "design-system", "node_modules", "lucide"), join(runtime, "dist", "node_modules", "lucide"), "dir");
  await writeFile(join(runtime, "package.json"), JSON.stringify({ type: "module" }));
  const entry = join(runtime, "dist", "web", "server.js");
  await writeFile(entry, `
    export { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
    export { declaredRequestService } from "@molis-ai/molis-work-service-connectors";
    export { observeHostTextUsage } from "@molis-ai/molis-work-service-models";
  `);
  await bundleDesktopWeb(runtime);
  const { stdout } = await exec(process.execPath, ["--input-type=module", "-e",
    `const { declaredRequestService, observeHostTextUsage } = await import(${JSON.stringify(pathToFileURL(entry).href)}); process.stdout.write(typeof declaredRequestService("github") + " " + typeof observeHostTextUsage(process.env.MOLIS_WORK_HOME, {}, "probe"));`],
  { env: { ...process.env, MOLIS_WORK_HOME: join(runtime, "home") } });
  assert.equal(stdout, "object undefined", "no observation runs for this Home, which only the Host can say");
});

test("real release payload installs offline, preserves vendor sources and ignores developer model credentials", async () => {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-runtime-payload-"));
  try {
    const payload = join(directory, "payload");
    await exec(process.execPath, [
      join(process.cwd(), "apps", "desktop", "tooling", "prepare-runtime-payload.mjs"),
      process.cwd(), payload, process.execPath,
    ], { env: { ...process.env, MOLIS_WORK_RELEASE_PROFILE: "release" } });
    const provenance = "vendor/search-evidence-layer/adeptify-search-evidence-layer-0.4.1.tgz.provenance.json";
    const sbom = "vendor/search-evidence-layer/sbom.cdx.json";
    for (const relative of [provenance, sbom, "LICENSE"]) {
      assert.deepEqual(await readFile(join(payload, relative)), await readFile(join(process.cwd(), relative)));
    }
    const folder = "search-evidence-layer", archive = "adeptify-search-evidence-layer-0.4.1.tgz";
    const vendor = join(payload, "vendor", folder);
    const origin = JSON.parse(await readFile(join(vendor, `${archive}.provenance.json`), "utf8"));
    const bill = JSON.parse(await readFile(join(vendor, "sbom.cdx.json"), "utf8"));
    // P2-09: ship provenance and SBOM without copying the source archives.
    await assert.rejects(stat(join(vendor, archive)), { code: "ENOENT" });
    const sourceArchive = await readFile(join(process.cwd(), "vendor", folder, archive));
    assert.equal(createHash("sha256").update(sourceArchive).digest("hex"), origin.artifact.sha256);
    assert.equal(bill.metadata.component.name, origin.package.name);
    assert.equal(bill.metadata.component.version, origin.package.version);
    const packageDirectory = join(payload, "node_modules", ...origin.package.name.split("/"));
    const extractedPackage = JSON.parse(await readFile(join(packageDirectory, "package.json"), "utf8"));
    assert.equal(extractedPackage.name, origin.package.name);
    assert.equal(extractedPackage.version, origin.package.version);
    const marker = await readFile(join(payload, "release.json"));
    await assertLicenseMaterials(payload);
    await assert.rejects(hostInstaller.runtimePayload({ sourceDirectory: process.cwd(), destinationDirectory: payload, nodeExecutablePath: process.execPath, desktopDistribution: devDistribution }), { code: "installer.source.invalid", text_key: "workbench.installer.error.output-exists", text_args: { path: payload } });
    assert.deepEqual(await readFile(join(payload, "release.json")), marker);
    const home = join(directory, "home");
    const node = join(payload, "runtime", "node");
    const output = await exec(node, [join(payload, "dist", "cli", "main.js"), "install", "--source", payload, "--home", home, "--json"], {
      cwd: directory, env: { ...process.env, PATH: "/usr/bin:/bin", NODE_PATH: "" },
    });
    const installed = JSON.parse(output.stdout);
    assert.equal(installed.status, "installed");
    assert.deepEqual(await readFile(join(installed.release_directory, provenance)), await readFile(join(payload, provenance)));
    const bundledPlugin = "ab5074d0-0b24-4126-88f0-451866f53709";
    const installedPack = await readFile(join(installed.release_directory,
      "node_modules", "@molis-ai", "molis-work-app-local-host", "dist", "bundled-plugins", bundledPlugin + ".json"), "utf8");
    const bundle = parsePluginPackage(JSON.parse(installedPack));
    assert.equal(bundle.payload.manifest.plugin_uuid, bundledPlugin);
    // The actual installed launcher must no longer need its source payload.
    await rm(payload, { recursive: true, force: true });
    await assertLicenseMaterials(installed.release_directory);
    const help = await exec(installed.launchers.cli, ["--help"], { cwd: directory, env: { ...process.env, PATH: "/usr/bin:/bin", NODE_PATH: "" } });
    assert.match(help.stdout, /molis-work plugin/);
    const moduleResult = await exec(join(installed.release_directory, "runtime", "node"), ["--input-type=module", "-e", `
      const { openSqliteConnection } = await import('@molis-ai/molis-work-storage');
      const db = openSqliteConnection(':memory:'); db.exec('CREATE TABLE probe(value TEXT)'); db.close();
      await import('node-pty');
      const { ProjectsModule } = await import('@molis-ai/molis-work-module-projects');
      await import('@molis-ai/molis-work-app-local-host');
      const { hostCompleteText } = await import('@molis-ai/molis-work-service-models/testing');
      const { functionsModelAvailable } = await import('./node_modules/@molis-ai/molis-work-app-local-host/dist/judgment-rules-host.js');
      const home = process.env.MOLIS_WORK_HOME;
      console.log(JSON.stringify({ projectType: typeof ProjectsModule, text: Boolean(hostCompleteText({ homeDirectory: home })),
        judgment: functionsModelAvailable(home) }));
    `], { cwd: installed.release_directory, env: { ...process.env, NODE_PATH: "", MOLIS_WORK_HOME: home,
      MOLIS_WORK_RELEASE_PROFILE: "dev", MINIMAX_API_KEY: "fixture-minimax", TYPESAFE_API_KEY: "fixture-typesafe" } });
    assert.deepEqual(JSON.parse(moduleResult.stdout), { projectType: "function", text: false, judgment: false });
    // Start the relocated server after its source has gone. This exercises the same
    // import.meta URLs, login page and prebuilt assets as the packaged desktop.
    await exec(join(installed.release_directory, "runtime", "node"), ["--input-type=module", "-e", `
      import assert from "node:assert/strict";
      import { readFileSync } from "node:fs";
      import { once } from "node:events";
      import { createMolisWorkWebServer } from "./dist/web/server.js";
      const server = createMolisWorkWebServer({ homeDirectory: process.env.MOLIS_WORK_HOME });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      try {
        const url = "http://127.0.0.1:" + server.address().port;
        assert.equal((await (await fetch(url + "/health")).json()).status, "ok");
        const page = await fetch(url + "/");
        assert.equal(page.status, 200);
        assert.ok((await page.text()).includes("data-account-entry"));
        const css = await fetch(url + "/assets/molis-work-arrival.css");
        assert.equal(css.status, 200);
        const sheet = readFileSync("./node_modules/@molis-ai/molis-work-app-local-host/dist/arrival.css", "utf8");
        assert.ok(sheet.length > 0);
        assert.equal(await css.text(), sheet);
      } finally {
        server.close();
        await once(server, "close");
      }
    `], { cwd: installed.release_directory, env: { ...process.env, NODE_PATH: "", MOLIS_WORK_HOME: home } });
    assert.ok((await stat(join(installed.skill_directory, "molis-plugin-dev", "SKILL.md"))).isFile());
  } finally { await rm(directory, { recursive: true, force: true }); }
});

async function fixtureScopedRuntimeSource(root: string, version: string): Promise<{
  source: string;
  workspacePackage: string;
}> {
  const source = join(root, `source-${version}`);
  const dependencyDirectory = join(
    source,
    "node_modules",
    ".pnpm",
    "fixture-dependency@1.0.0",
    "node_modules",
    "fixture-dependency",
  );
  const workspacePackage = join(source, "apps", "desktop");
  const nativeDirectory = join(
    source,
    "node_modules",
    ".pnpm",
    "fixture-native@1.0.0",
    "node_modules",
    "fixture-native",
  );
  await Promise.all([
    mkdir(join(source, "dist", "cli"), { recursive: true }),
    mkdir(join(source, "dist", "mcp"), { recursive: true }),
    mkdir(join(source, "dist", "web"), { recursive: true }),
    mkdir(join(source, "skills", "molis-plugin-dev"), { recursive: true }),
    mkdir(dependencyDirectory, { recursive: true }),
    mkdir(join(workspacePackage, "dist"), { recursive: true }),
    mkdir(join(workspacePackage, "methods"), { recursive: true }),
    mkdir(join(workspacePackage, "src-tauri", "target"), { recursive: true }),
    mkdir(join(workspacePackage, "resources", "molis-work-runtime"), { recursive: true }),
    mkdir(join(nativeDirectory, "lib"), { recursive: true }),
    mkdir(join(nativeDirectory, "build", "Release"), { recursive: true }),
    mkdir(join(nativeDirectory, "src"), { recursive: true }),
  ]);
  const fixtureEntry = (name: string) =>
    `import { marker } from "fixture-dependency";\nimport { shipped } from "fixture-desktop";\nimport { nativeMarker } from "fixture-native";\nconsole.log("${name}:" + marker + ":" + shipped + ":" + nativeMarker);\n`;
  await Promise.all([
    writeFile(
      join(source, "package.json"),
      JSON.stringify({
        name: "fixture-molis-work",
        version,
        type: "module",
        dependencies: {
          "fixture-dependency": "1.0.0",
          "fixture-desktop": "workspace:*",
          "fixture-native": "1.0.0",
        },
      }),
    ),
    writeFile(join(source, "dist", "cli", "main.js"), fixtureEntry("cli")),
    writeFile(join(source, "dist", "mcp", "server.js"), fixtureEntry("mcp")),
    writeFile(join(source, "dist", "web", "server.js"), fixtureEntry("web")),
    writeFile(join(source, "skills", "molis-plugin-dev", "SKILL.md"), "# Fixture Plugin Dev Skill\n"),
    writeFile(
      join(dependencyDirectory, "package.json"),
      JSON.stringify({ name: "fixture-dependency", version: "1.0.0", type: "module", exports: "./index.js" }),
    ),
    writeFile(join(dependencyDirectory, "index.js"), "export const marker = 'embedded';\n"),
    writeFile(
      join(workspacePackage, "package.json"),
      JSON.stringify({
        name: "fixture-desktop",
        version: "1.0.0",
        type: "module",
        exports: "./dist/index.js",
        files: ["dist", "methods", "README.md"],
      }),
    ),
    writeFile(join(workspacePackage, "dist", "index.js"), "export const shipped = 'workspace-dist';\n"),
    writeFile(join(workspacePackage, "methods", "industry-developer-tools.md"), "# shipped method\n"),
    writeFile(join(workspacePackage, "README.md"), "# desktop\n"),
    writeFile(join(workspacePackage, "src-tauri", "target", "cache.sentinel"), "build-cache\n"),
    writeFile(join(workspacePackage, "resources", "molis-work-runtime", "old-payload.sentinel"), "nested-old-payload\n"),
    writeFile(
      join(nativeDirectory, "package.json"),
      JSON.stringify({
        name: "fixture-native",
        version: "1.0.0",
        type: "module",
        exports: "./lib/index.js",
        files: ["src/**/*.[ch]pp", "lib/**"],
      }),
    ),
    writeFile(join(nativeDirectory, "lib", "index.js"), "export const nativeMarker = 'native';\n"),
    writeFile(join(nativeDirectory, "build", "Release", "addon.node"), "native-binary"),
    writeFile(join(nativeDirectory, "src", "addon.cpp"), "// source\n"),
  ]);
  await symlink(".pnpm/fixture-dependency@1.0.0/node_modules/fixture-dependency", join(source, "node_modules", "fixture-dependency"), "dir");
  await symlink("../apps/desktop", join(source, "node_modules", "fixture-desktop"), "dir");
  await symlink(".pnpm/fixture-native@1.0.0/node_modules/fixture-native", join(source, "node_modules", "fixture-native"), "dir");
  return { source, workspacePackage };
}

test("the dev desktop requires local sign-in and rejects a different environment before staging", async t => {
  const directory = await mkdtemp(join(tmpdir(), "payload-dev-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const create = (account?: unknown, syncOrigin?: string) => hostInstaller.runtimePayload({
    sourceDirectory: join(directory, "unread-source"), destinationDirectory: join(directory, "payload"),
    nodeExecutablePath: process.execPath, desktopDistribution: { profile: "dev", account, syncOrigin },
  });
  await assert.rejects(create(), /Invalid account configuration/u);
  await assert.rejects(create(workSettings("dev", undefined, { publicOnly: true, installed: false }).account), /account configuration does not match/u);
  await assert.rejects(create(workSettings("test", undefined, { publicOnly: true, installed: true }).account), /account configuration does not match/u);
  for (const sync of ["https://sync.molis.example", devDistribution.account.authOrigin])
    await assert.rejects(create(devDistribution.account, sync), /sync origin does not match/u);
  for (const [env, profile] of [["prod", "release"], ["test", "test"]] as const) {
    const account = workSettings(env, undefined, { publicOnly: true, installed: true }).account;
    for (const sync of [
      "https://10.0.0.1",
      "https://192.168.1.1",
      "https://172.16.0.1",
      "https://169.254.169.254",
      "https://0.0.0.0",
      "https://127.0.0.2",
      "https://100.64.0.1",
      "https://[fd00::1]",
      "https://[fe80::1]",
      "https://[::ffff:169.254.169.254]",
    ]) {
      await assert.rejects(hostInstaller.runtimePayload({
        sourceDirectory: join(directory, "unread-source"), destinationDirectory: join(directory, "payload"),
        nodeExecutablePath: process.execPath, desktopDistribution: { profile, account, syncOrigin: sync },
      }), /sync origin does not match/u, `${profile} must refuse non-public IP syncOrigin ${sync}`);
    }
  }
  assert.equal(await exists(join(directory, "payload")), false);
});

test("runtime payload keeps declared workspace assets and native files, not desktop caches or nested payloads", async () => {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-runtime-payload-scope-"));
  try {
    const fixture = await fixtureScopedRuntimeSource(directory, "1.0.0");
    const payload = join(directory, "payload");
    const created = await hostInstaller.runtimePayload({
      sourceDirectory: fixture.source,
      destinationDirectory: payload,
      nodeExecutablePath: process.execPath,
      desktopDistribution: devDistribution,
    });
    assert.equal(created.directory, payload);
    // R7: the packaged Host reads the profile it was built for, never a default.
    assert.equal(await readFile(join(payload, "node_modules", "@molis-ai", "molis-work-app-local-host", "dist", "selected-release-profile"), "utf8"), "dev\n");
    const { account } = JSON.parse(await readFile(join(payload, "node_modules", "@molis-ai", "molis-work-app-local-host", "dist", "selected-account-config.json"), "utf8"));
    assert.equal(account.environmentKind, "LOCAL");
    assert.equal(account.authOrigin, "http://127.0.0.1:8787");
    assert.deepEqual(account.redirectAllowlist, ["http://127.0.0.1:4173/account/callback"]);
    // CSL-03: a fixture without a declared license must not gain an invented grant.
    assert.equal(JSON.parse(await readFile(join(payload, "package.json"), "utf8")).license, undefined);
    const desktop = join(payload, "node_modules", "fixture-desktop");
    const native = join(payload, "node_modules", "fixture-native");
    assert.equal(await readFile(join(desktop, "dist", "index.js"), "utf8"), "export const shipped = 'workspace-dist';\n");
    assert.equal(await readFile(join(desktop, "methods", "industry-developer-tools.md"), "utf8"), "# shipped method\n");
    assert.equal(await readFile(join(native, "build", "Release", "addon.node"), "utf8"), "native-binary");
    await assert.rejects(stat(join(desktop, "src-tauri", "target", "cache.sentinel")), { code: "ENOENT" });
    await assert.rejects(stat(join(desktop, "resources", "molis-work-runtime", "old-payload.sentinel")), { code: "ENOENT" });
    const output = await exec(process.execPath, [join(payload, "dist", "cli", "main.js")], { cwd: payload });
    assert.equal(output.stdout.trim(), "cli:embedded:workspace-dist:native");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("R7 a payload without a release profile is refused before anything is written; only a source checkout defaults to dev", async () => {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-runtime-profile-"));
  try {
    const fixture = await fixtureScopedRuntimeSource(directory, "1.0.0");
    const payload = join(directory, "payload");
    for (const desktopDistribution of [undefined, { profile: "" }]) {
      await assert.rejects(hostInstaller.runtimePayload({
        sourceDirectory: fixture.source, destinationDirectory: payload, nodeExecutablePath: process.execPath,
        desktopDistribution: desktopDistribution as unknown as { profile: string; account: unknown },
      }), { code: "installer.source.invalid", text_key: "common.error.invalid", message: /desktopDistribution\.profile/u });
      assert.equal(await exists(payload), false);
    }
    // A source checkout carries no packaged profile: the environment variable or the developer default applies there.
    const active = pathToFileURL(join(process.cwd(), "apps", "local-host", "dist", "active-release-profile.js")).href;
    const probe = (environment: NodeJS.ProcessEnv) => exec(process.execPath, ["--input-type=module", "-e",
      `const { activeReleaseProfile } = await import(${JSON.stringify(active)}); console.log(JSON.stringify(activeReleaseProfile()));`,
    ], { env: environment }).then(output => JSON.parse(output.stdout));
    const { MOLIS_WORK_RELEASE_PROFILE: _unset, ...unset } = process.env;
    assert.deepEqual(await probe(unset), releaseProfile("dev"));
    assert.deepEqual(await probe({ ...unset, MOLIS_WORK_RELEASE_PROFILE: "test" }), releaseProfile("test"));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("failed payload preparation leaves an existing Desktop resource untouched", async () => {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-runtime-resource-"));
  try {
    const resources = join(directory, "resources");
    await mkdir(resources);
    await writeFile(join(resources, "existing"), "old working payload");
    await assert.rejects(exec(process.execPath, [
      join(process.cwd(), "apps", "desktop", "tooling", "prepare-runtime-payload.mjs"),
      join(directory, "missing-source"), resources, process.execPath,
    ]), { code: 1, message: /^Command failed: .*prepare-runtime-payload\.mjs/ });
    assert.equal(await readFile(join(resources, "existing"), "utf8"), "old working payload");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("AC-T1-01 rejects Node outside the pinned minor version", async () => {
  const { engines } = JSON.parse(await readFile("package.json", "utf8"));
  const wrong = checkNodeVersion("24.22.0", engines.node);
  assert.equal(wrong.ok, false);
  assert.equal(wrong.code, "node_version_mismatch");
  assert.match(wrong.message, /24\.22\.0.*24\.15\.x/);
  assert.deepEqual(checkNodeVersion("24.15.0", engines.node), { ok: true });
  assert.deepEqual(checkNodeVersion("24.15.11", engines.node), { ok: true });
  assert.equal(checkNodeVersion("24.16.0", engines.node).ok, false);
});

test("AC-T1-02 startup can warn on missing terminal tools or refuse strict mode", async () => {
  const repoRoot = await mkdtemp(join(tmpdir(), "molis-work-preflight-"));
  try {
    const missingTools = {
      platform: "linux",
      arch: "x64",
      repoRoot,
      hasCommand: (name: string) => name === "python3",
    };
    const missing = checkNativePtyPrereqs(missingTools);
    assert.equal(missing.ok, false);
    assert.deepEqual(missing.missing, ["make", "g++"]);
    await copyFile("package.json", join(repoRoot, "package.json"));
    const messages: string[] = [];
    const report = (message: string) => messages.push(message);
    assert.equal(runPreflight({ ...missingTools, report }), 0);
    assert.equal(runPreflight({ ...missingTools, strictNative: true, report }), 1);
    assert.deepEqual(messages.map(message => message.match(/^\[(.*?)\]/)?.[1]), [
      "native_toolchain_missing",
      "native_toolchain_missing",
    ]);

    await mkdir(join(repoRoot, "scripts"));
    for (const name of ["start.mjs", "start-account-environment.mjs", "environment-properties.mjs", "environment-session.mjs", "preflight-env.mjs", "script-paths.mjs"]) {
      await copyFile(join("scripts", name), join(repoRoot, "scripts", name));
    }
    await assert.rejects(exec(process.execPath, [join(repoRoot, "scripts/start.mjs"), "--env", "dev", "--strict-native"], {
      cwd: repoRoot,
      env: { ...process.env, PATH: "" },
    }), { code: 1, stderr: /\[native_toolchain_missing\]/ });

    const prebuilt = join(repoRoot, "node_modules", "node-pty", "prebuilds", "linux-x64");
    await mkdir(prebuilt, { recursive: true });
    await writeFile(join(prebuilt, "pty.node"), "");
    assert.deepEqual(checkNativePtyPrereqs({
      ...missingTools,
      hasCommand: () => assert.fail("A prebuilt native module must bypass tool probes"),
    }), { ok: true, mode: "prebuilt" });
  } finally {
    await rm(repoRoot, { recursive: true, force: true });
  }
});

test("AC-T1-03 and AC-T1-04 load without node-pty and report its absence at terminal and CLI login use", async () => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-without-node-pty-"));
  try {
    // Only resolve this executable; no CLI login process should be spawned.
    await writeFile(join(home, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await exec(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import assert from "node:assert/strict";
      import { registerHooks } from "node:module";
      const missing = Object.assign(new Error("Fixture has no node-pty"), { code: "MODULE_NOT_FOUND" });
      let loaded = 0;
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === "node-pty" || specifier === "node-pty/package.json") {
            loaded++;
            throw missing;
          }
          return nextResolve(specifier, context);
        },
      });
      await import("@molis-ai/molis-work-app-local-host");
      const { ActionError } = await import("@molis-ai/molis-work-contracts/platform/actions");
      const { MolisWorkPtyHost } = await import("@molis-ai/molis-work-service-runtime-host");
      const terminal = new MolisWorkPtyHost({ onData() {}, onExit() {} });
      assert.equal(terminal.alive("demo"), false);
      assert.throws(() => terminal.spawn({ panelId: "demo" }), { code: "actions.input_invalid", text_key: "workbench.runtime-host.error.command-required" });
      assert.equal(loaded, 0);
      const spawn = () => terminal.spawn({ panelId: "demo", command: process.execPath, cwd: process.env.MOLIS_WORK_HOME });
      let failure;
      assert.throws(spawn, error => {
        failure = error;
        return error instanceof ActionError && error.cause === missing
          && error.code === "actions.unavailable" && error.text_key === "workbench.runtime-host.error.terminal-unavailable"
          && error.message === "Failed to load node-pty";
      });
      assert.equal(loaded, 1);
      assert.throws(spawn, error => error === failure);
      assert.equal(terminal.alive("demo"), false);
      assert.equal(loaded, 1);

      const { ConnectorCliError, startCliLogin } = await import("@molis-ai/molis-work-service-connectors");
      const { startService } = await import("./tests/fixtures/integration-plugins.ts");
      await startService(process.env.MOLIS_WORK_HOME, "github");
      await assert.rejects(startCliLogin(process.env.MOLIS_WORK_HOME, "github"), error => {
        assert.ok(error instanceof ConnectorCliError);
        assert.equal(error.cause, failure);
        assert.equal(error.code, "connector.connection.invalid");
        assert.equal(error.text_key, "workbench.connectors.error.cli-terminal");
        return true;
      });
      // CLI login goes through the Home's one node-pty loader, so it reuses that loader's result instead of resolving again;
      // the same loader is what makes the macOS spawn-helper executable before any PTY starts.
      assert.equal(loaded, 1);
    `], { env: { ...process.env, MOLIS_WORK_HOME: home, PATH: home, NODE_PATH: "" } });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("AC-T1-05 pins the native terminal module as optional in all three manifests", async () => {
  for (const file of ["package.json", "apps/local-host/package.json", "horizontal/runtime-host/package.json"]) {
    const manifest = JSON.parse(await readFile(file, "utf8"));
    if (file === "package.json") {
      assert.deepEqual(manifest.devEngines.runtime, {
        name: "node",
        version: ">=24.15.0 <24.16.0",
        onFail: "error",
      });
    }
    assert.equal(manifest.optionalDependencies["node-pty"], "1.1.0", file);
    assert.equal(manifest.dependencies["node-pty"], undefined, file);
  }
});
