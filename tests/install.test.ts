import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_PERMISSIONS } from "@molis-ai/molis-work-contracts/services/memory";
import { acquireStorageOwner, homeSqlitePath } from "@molis-ai/molis-work-storage";
import { defaultPrefs, MEMORY_LEDGER_STORE, openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { promisify } from "node:util";
import { chmod, copyFile, link, lstat, mkdtemp, mkdir, readFile, readdir, readlink, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { writeMolisWorkBuildManifest } from "@molis-ai/molis-work-service-installer";
import { hostInstaller, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { readHostEndpoint, ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { pageText } from "./fixtures/page-text.js";
import { readMemoryPrefs } from "./fixtures/memory-prefs.js";

const execFileAsync = promisify(execFile);
const zh = pageText("zh");

async function fixtureSource(root: string, version: string): Promise<string> {
  const source = join(root, `source-${version}`);
  const dependencyDirectory = join(
    source,
    "node_modules",
    ".pnpm",
    "fixture-dependency@1.0.0",
    "node_modules",
    "fixture-dependency",
  );
  await Promise.all([
    mkdir(join(source, "dist", "cli"), { recursive: true }),
    mkdir(join(source, "dist", "mcp"), { recursive: true }),
    mkdir(join(source, "dist", "web"), { recursive: true }),
    mkdir(join(source, "skills", "molis-plugin-dev"), { recursive: true }),
    mkdir(dependencyDirectory, { recursive: true }),
  ]);
  const fixtureEntry = (name: string) =>
    `import { marker } from "fixture-dependency";\nconsole.log("${name}:" + marker);\n`;
  await Promise.all([
    writeFile(
      join(source, "package.json"),
      JSON.stringify({
        name: "fixture-molis-work",
        version,
        type: "module",
        dependencies: { "fixture-dependency": "1.0.0" },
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
  ]);
  await symlink(
    ".pnpm/fixture-dependency@1.0.0/node_modules/fixture-dependency",
    join(source, "node_modules", "fixture-dependency"),
    "dir",
  );
  return source;
}

async function fixtureScopedRuntimeSource(root: string, version: string): Promise<{
  source: string;
  workspacePackage: string;
  cacheSentinel: string;
  payloadSentinel: string;
  shippedModule: string;
  shippedAsset: string;
  nativeBinary: string;
}> {
  const source = await fixtureSource(root, version);
  const workspacePackage = join(source, "apps", "desktop");
  const nativeDirectory = join(
    source,
    "node_modules",
    ".pnpm",
    "fixture-native@1.0.0",
    "node_modules",
    "fixture-native",
  );
  const cacheSentinel = join(workspacePackage, "src-tauri", "target", "cache.sentinel");
  const payloadSentinel = join(workspacePackage, "resources", "molis-work-runtime", "old-payload.sentinel");
  const shippedModule = join(workspacePackage, "dist", "index.js");
  const shippedAsset = join(workspacePackage, "methods", "industry-developer-tools.md");
  const nativeBinary = join(nativeDirectory, "build", "Release", "addon.node");
  await Promise.all([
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
    writeFile(shippedModule, "export const shipped = 'workspace-dist';\n"),
    writeFile(shippedAsset, "# shipped method\n"),
    writeFile(join(workspacePackage, "README.md"), "# desktop\n"),
    writeFile(cacheSentinel, "build-cache\n"),
    writeFile(payloadSentinel, "nested-old-payload\n"),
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
    writeFile(nativeBinary, "native-binary"),
    writeFile(join(nativeDirectory, "src", "addon.cpp"), "// source\n"),
  ]);
  await symlink("../apps/desktop", join(source, "node_modules", "fixture-desktop"), "dir");
  await symlink(
    ".pnpm/fixture-native@1.0.0/node_modules/fixture-native",
    join(source, "node_modules", "fixture-native"),
    "dir",
  );
  return { source, workspacePackage, cacheSentinel, payloadSentinel, shippedModule, shippedAsset, nativeBinary };
}

async function withTemporaryDirectory<T>(run: (directory: string) => Promise<T>): Promise<T> {
  // The product reports canonical Home paths, including when macOS TMPDIR starts with /var.
  const directory = await mkdtemp(join(await realpath(tmpdir()), "molis-work-install-"));
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// INSERR-01 / INSERR-02: installer refusal and recovery assertions keep the current owner codes and persisted state.
test("source and built CLI without --source use the product root even from another directory", async () => {
  await withTemporaryDirectory(async (directory) => {
    const productRoot = process.cwd();
    const home = join(directory, ".molis-work");
    const output = await execFileAsync(process.execPath, [
      join(productRoot, "dist", "cli", "main.js"), "install", "--home", home, "--json",
    ], { cwd: directory });
    const installed = JSON.parse(output.stdout);
    assert.equal(installed.status, "installed");
    const sourcePackage = JSON.parse(await readFile(join(productRoot, "package.json"), "utf8"));
    const installedPackage = JSON.parse(await readFile(join(installed.release_directory, "package.json"), "utf8"));
    assert.equal(installedPackage.name, "@molis-ai/molis-work-home-runtime");
    assert.equal(installedPackage.version, sourcePackage.version);
    assert.equal(await readFile(join(installed.release_directory, "dist", "cli", "main.js"), "utf8"),
      await readFile(join(productRoot, "dist", "cli", "main.js"), "utf8"));
    const help = await execFileAsync(installed.launchers.cli, ["--help"], { cwd: directory, env: { ...process.env, MOLIS_WORK_LOCALE: "en" } });
    assert.match(help.stdout, /Molis Work commands/);
    assert.match(help.stdout, /molis-work plugin/);
    const again = await execFileAsync(process.execPath, [
      "--import", import.meta.resolve("tsx"),
      join(productRoot, "apps", "desktop", "launchers", "cli", "main.ts"), "install", "--home", home, "--json",
    ], { cwd: directory });
    assert.equal(JSON.parse(again.stdout).status, "unchanged");
  });
});

test("IMETA-01 home install is scoped, idempotent, and produces the complete current release layout", async () => {
  await withTemporaryDirectory(async (directory) => {
    const source = await fixtureSource(directory, "1.0.0");
    const home = join(directory, "home", ".molis-work");
    const projectFile = join(directory, "project", "important.txt");
    const runtimeConfig = join(directory, "runtime", "config.json");
    await mkdir(join(directory, "project"), { recursive: true });
    await mkdir(join(directory, "runtime"), { recursive: true });
    await writeFile(projectFile, "do-not-touch");
    await writeFile(runtimeConfig, "{\"runtime\":\"unchanged\"}");
    await mkdir(home, { recursive: true });
    await writeFile(join(home, "notes.txt"), "user-owned");

    const first = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source });
    assert.equal(first.status, "installed");
    assert.equal(first.runtime_layout, "self_contained");
    assert.match(first.next_steps.message, /未创建项目，未改动外部工具配置和项目文件/);
    assert.deepEqual(await readdir(first.project_directory), []);
    assert.ok(!first.next_steps.message.includes(zh("workbench.cli.install-next-memory")));
    assert.deepEqual(first.next_steps.web_command, [first.launchers.web, "--home", home]);
    assert.equal((await lstat(join(first.release_directory, "node_modules"))).isSymbolicLink(), false);
    assert.deepEqual(first.removed_paths, []);
    assert.equal(await readFile(projectFile, "utf8"), "do-not-touch");
    assert.equal(await readFile(runtimeConfig, "utf8"), "{\"runtime\":\"unchanged\"}");
    assert.equal(await readFile(join(home, "notes.txt"), "utf8"), "user-owned");
    await assert.rejects(stat(homeSqlitePath(home, MEMORY_LEDGER_STORE)), { code: "ENOENT" });
    assert.throws(() => new MolisWorkLocalHost({ homeDirectory: home, completeText: null }), { code: "memory.unavailable" });
    assert.ok((await stat(join(first.release_directory, "dist", "mcp", "server.js"))).isFile());
    assert.ok((await stat(join(first.skill_directory, "molis-plugin-dev", "SKILL.md"))).isFile());
    assert.ok((await stat(first.launchers.mcp)).isFile());
    const manifestPaths = [join(home, "config", "installation.json"), join(first.release_directory, "release.json")];
    const manifests = await Promise.all(manifestPaths.map(file => readFile(file, "utf8")));
    const [installation, release] = manifests.map(text => JSON.parse(text));
    assert.equal(installation.schema_version, 1); assert.equal(release.schema_version, 1);
    assert.equal(release.dependencies, "embedded"); assert.equal(release.source_directory, undefined);
    assert.match(release.content_digest, /^[0-9a-f]{64}$/);
    assert.equal(installation.content_digest, release.content_digest);
    assert.equal(installation.version, release.version);
    assert.equal(installation.release_path, "releases/molis-work-1.0.0");
    assert.ok(Number.isFinite(Date.parse(installation.updated_at))); assert.ok(Number.isFinite(Date.parse(release.created_at)));
    await assert.rejects(stat(join(home, "bin", "goalboard")), { code: "ENOENT" });
    await assert.rejects(stat(join(home, "bin", "goalboard-mcp")), { code: "ENOENT" });
    await assert.rejects(stat(join(home, "bin", "goalboard-web")), { code: "ENOENT" });

    const second = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source });
    assert.equal(second.status, "unchanged");
    assert.deepEqual(second.written_paths, []);
    assert.deepEqual(await Promise.all(manifestPaths.map(file => readFile(file, "utf8"))), manifests);
  });
});

async function withDesktopLock(home: string, run: () => Promise<void>): Promise<void> {
  const directory = join(home, "run");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(join(directory, "desktop.lock"), "", { mode: 0o600 });
  const server = createServer();
  server.listen(join(directory, "desktop.sock"));
  await once(server, "listening");
  try { await run(); }
  finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}

async function verifyInstalledHome(homeDirectory: string) {
  const ledger = openMemoryLedger({ homeDirectory });
  try {
    for (const scope of ["personal", "project-default"] as const) {
      assert.equal(ledger.prefs(LOCAL_PERSON_ACTOR_ID, scope)?.auto, true);
    }
  } finally { ledger.close(); }
  const host = new MolisWorkLocalHost({ homeDirectory, completeText: null });
  await host.close();
}

test("a desktop owns its lock and activation socket before the first install, including a retry", async () => {
  await withTemporaryDirectory(async directory => {
    const sourceDirectory = await fixtureSource(directory, "1.0.0");
    const homeDirectory = join(directory, "a"); // Keep the activation socket below macOS sun_path.
    await withDesktopLock(homeDirectory, async () => {
      const install = () => hostInstaller.installHome({ homeDirectory, sourceDirectory });
      const ledger = homeSqlitePath(homeDirectory, MEMORY_LEDGER_STORE);
      assert.throws(() => new MolisWorkLocalHost({ homeDirectory, completeText: null }), { code: "memory.unavailable" });
      const first = await install();
      assert.ok(first.written_paths.includes(ledger));
      await verifyInstalledHome(homeDirectory);
      const prefs = await readFile(ledger);
      const retry = await install();
      assert.equal(retry.written_paths.includes(ledger), false);
      assert.deepEqual(await readFile(ledger), prefs);
      await verifyInstalledHome(homeDirectory);
      assert.ok((await lstat(join(homeDirectory, "run", "desktop.sock"))).isSocket());
    });
  });
});

test("the activation socket is optional when only the empty single-instance lock exists", async () => {
  await withTemporaryDirectory(async directory => {
    const sourceDirectory = await fixtureSource(directory, "1.0.0");
    const homeDirectory = join(directory, "lock-only");
    await mkdir(join(homeDirectory, "run"), { recursive: true });
    await writeFile(join(homeDirectory, "run", "desktop.lock"), "");
    await hostInstaller.installHome({ homeDirectory, sourceDirectory });
    await verifyInstalledHome(homeDirectory);
  });
});

test("a desktop installer that held its launch lock can still finish the first Home", async () => {
  await withTemporaryDirectory(async directory => {
    for (const kind of ["empty", "linked", "hardlinked", "occupied", "unknown"]) {
      const home = join(directory, kind);
      const run = join(home, "run");
      await mkdir(run, { recursive: true });
      await writeFile(join(run, "desktop.lock"), "");
      const lock = join(run, "desktop-install.lock");
      if (kind === "linked") await symlink(join(run, "desktop.lock"), lock);
      else if (kind === "hardlinked") await link(join(run, "desktop.lock"), lock);
      else await writeFile(lock, kind === "occupied" ? "keep" : "");
      if (kind === "unknown") {
        await mkdir(join(run, "installer"));
        await writeFile(join(run, "installer", "note"), "keep");
      }
      for (let restart = 0; restart < 2; restart++) {
        await hostInstaller.prepareDesktopHome(home);
        if (kind === "empty") {
          assert.ok((await stat(homeSqlitePath(home, MEMORY_LEDGER_STORE))).isFile());
          await verifyInstalledHome(home);
        }
        else {
          await assert.rejects(stat(homeSqlitePath(home, MEMORY_LEDGER_STORE)), { code: "ENOENT" });
          assert.throws(() => new MolisWorkLocalHost({ homeDirectory: home, completeText: null }), { code: "memory.unavailable" });
        }
      }
    }
  });
});

test("moving the first window before installation preserves desktop settings and still initializes memory", async () => {
  await withTemporaryDirectory(async directory => {
    const sourceDirectory = await fixtureSource(directory, "1.0.0");
    const homeDirectory = join(directory, "c");
    await withDesktopLock(homeDirectory, async () => {
      await mkdir(join(homeDirectory, "config"));
      const settings = join(homeDirectory, "config", "desktop.json");
      const placement = JSON.stringify({ window: { x: 16, y: 26, width: 1140, height: 900, maximized: false } });
      await writeFile(settings, placement);
      await hostInstaller.installHome({ homeDirectory, sourceDirectory });
      assert.equal(await readFile(settings, "utf8"), placement);
      await verifyInstalledHome(homeDirectory);
    });
  });
});

test("desktop retries a first start after ownership was released during a window save", async () => {
  await withTemporaryDirectory(async directory => {
    const home = join(directory, "r");
    await withDesktopLock(home, async () => {
      const runtime = join(home, "agent-runtime");
      const config = join(home, "config");
      await mkdir(config);
      const partial = join(config, `desktop.json.${process.pid}.tmp`);
      const settings = join(config, "desktop.json");
      const placement = JSON.stringify({ window: { x: 24, y: 12, width: 900, height: 768 } });
      const owner = acquireStorageOwner(runtime);
      try { await writeFile(partial, placement); } finally { owner.release(); }
      // A temporary file is not an installation artifact, even if its name looks familiar.
      await hostInstaller.prepareDesktopHome(home);
      const ledger = homeSqlitePath(home, MEMORY_LEDGER_STORE);
      await assert.rejects(stat(ledger), { code: "ENOENT" });
      await rename(partial, settings);
      const unknown = join(runtime, "user.data");
      await writeFile(unknown, "keep");
      await hostInstaller.prepareDesktopHome(home);
      await assert.rejects(stat(ledger), { code: "ENOENT" });
      await rename(unknown, join(directory, "saved"));
      await hostInstaller.prepareDesktopHome(home);
      assert.ok((await stat(ledger)).isFile());
      for (let restart = 0; restart < 2; restart++) {
        const before = await readFile(ledger);
        await hostInstaller.prepareDesktopHome(home);
        assert.deepEqual(await readFile(ledger), before);
        await verifyInstalledHome(home);
        assert.equal(await readFile(settings, "utf8"), placement);
      }
    });
  });
});

test("embedded Web can serve the first window while the standalone program is still absent", async () => {
  await withTemporaryDirectory(async directory => {
    const home = join(directory, "d");
    await withDesktopLock(home, async () => {
      await mkdir(join(home, "logs"));
      const log = join(home, "logs", "desktop-host.log");
      await writeFile(log, "");
      await hostInstaller.prepareDesktopHome(home);
      await assert.rejects(stat(join(home, "bin")), { code: "ENOENT" });
      await verifyInstalledHome(home);
      const ledger = homeSqlitePath(home, MEMORY_LEDGER_STORE);
      const before = await readFile(ledger);
      const sourceDirectory = await fixtureSource(directory, "1.0.0");
      const installed = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory });
      assert.equal(installed.status, "installed");
      assert.equal(installed.written_paths.includes(ledger), false);
      assert.deepEqual(await readFile(ledger), before);
      assert.ok((await stat(installed.launchers.web)).isFile());
    });
  });
});

test("desktop install refuses to seed memory over unknown files, links, or a used Home", async () => {
  await withTemporaryDirectory(async directory => {
    const sourceDirectory = await fixtureSource(directory, "1.0.0");
    for (const name of ["unknown", "linked", "occupied", "not-socket", "project", "unknown-log", "unknown-config", "linked-config", "home", "security"]) {
      const homeDirectory = join(directory, name);
      const run = join(homeDirectory, "run");
      await mkdir(run, { recursive: true });
      const lock = join(run, "desktop.lock");
      await writeFile(lock, name === "occupied" ? "user bytes" : "");
      if (name === "unknown") await writeFile(join(run, "note"), "keep");
      if (name === "linked") {
        await rename(lock, join(directory, "outside-lock"));
        await symlink(join(directory, "outside-lock"), lock);
      }
      if (name === "not-socket") await writeFile(join(run, "desktop.sock"), "");
      if (name === "unknown-log") {
        await mkdir(join(homeDirectory, "logs"));
        await writeFile(join(homeDirectory, "logs", "notes.txt"), "keep");
      }
      if (name === "unknown-config" || name === "linked-config") {
        await mkdir(join(homeDirectory, "config"));
        if (name === "unknown-config") await writeFile(join(homeDirectory, "config", "notes"), "keep");
        else await symlink(lock, join(homeDirectory, "config", "desktop.json"));
      }
      if (name === "home" || name === "security") await mkdir(join(homeDirectory, name));
      if (name === "project") {
        await mkdir(join(homeDirectory, "projects"));
        await writeFile(join(homeDirectory, "projects", "notes.txt"), "keep");
      }
      await hostInstaller.prepareDesktopHome(homeDirectory);
      await assert.rejects(stat(homeSqlitePath(homeDirectory, MEMORY_LEDGER_STORE)), { code: "ENOENT" });
      await hostInstaller.installHome({ homeDirectory, sourceDirectory });
      await hostInstaller.installHome({ homeDirectory, sourceDirectory });
      await assert.rejects(stat(homeSqlitePath(homeDirectory, MEMORY_LEDGER_STORE)), { code: "ENOENT" });
      assert.throws(() => new MolisWorkLocalHost({ homeDirectory, completeText: null }), { code: "memory.unavailable" });
    }
  });
});

test("the embedded Web launcher finishes a program-only install without reinstalling it", async () => {
  await withTemporaryDirectory(async directory => {
    const sourceDirectory = await fixtureSource(directory, "1.0.0");
    await mkdir(join(sourceDirectory, "runtime"));
    await copyFile(process.execPath, join(sourceDirectory, "runtime/node"));
    const home = join(directory, "e");
    await withDesktopLock(home, async () => {
      // Leave just this build's program and launchers, with no user storage.
      const note = join(home, "note");
      await writeFile(note, "keep");
      const installed = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory });
      await rename(note, join(directory, "note"));
      const ledger = homeSqlitePath(home, MEMORY_LEDGER_STORE);
      await assert.rejects(stat(ledger), { code: "ENOENT" });
      const program = [join(home, "config/installation.json"), ...Object.values(installed.launchers)];
      const snapshot = () => Promise.all(program.map(async file => [await readFile(file), (await stat(file)).ino]));
      const before = await snapshot();
      const child = spawn(process.execPath, [join(process.cwd(), "dist/web/server.js"), "--desktop-bootstrap", "--home", home, "--port", "0"], {
        env: { ...process.env, MOLIS_WORK_DESKTOP_PID: String(process.pid), MOLIS_WORK_HOME: home, MOLIS_WORK_SECRET_BACKEND: "file" },
        stdio: ["ignore", "ignore", "inherit"],
      });
      const closed = once(child, "close");
      try {
        const deadline = Date.now() + 60_000;
        while (!readHostEndpoint(home) && child.exitCode === null && child.signalCode === null && Date.now() < deadline) await delay(50);
        const endpoint = readHostEndpoint(home);
        assert.ok(endpoint && endpoint.process_id === child.pid);
        const health = await fetch(`http://127.0.0.1:${endpoint.port}/health`);
        assert.equal(health.status, 200);
        assert.equal((await health.json()).process_id, child.pid);
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
        await closed;
      }
      const edited = { ...defaultPrefs(), auto: true, form: false };
      const saved = openMemoryLedger({ homeDirectory: home });
      try {
        assert.equal(saved.prefs(LOCAL_PERSON_ACTOR_ID, "personal")?.form, true);
        saved.transaction(() => saved.savePrefs(LOCAL_PERSON_ACTOR_ID, "personal", edited));
      } finally { saved.close(); }
      for (let restart = 0; restart < 2; restart++) {
        const raw = await readFile(ledger);
        await hostInstaller.prepareDesktopHome(home);
        assert.ok(raw.equals(await readFile(ledger)), "preparation left the existing database untouched");
        // The Host shares home.db with other services. Check the actual preference across opens.
        await verifyInstalledHome(home);
        const reopened = openMemoryLedger({ homeDirectory: home });
        try { assert.deepEqual(reopened.prefs(LOCAL_PERSON_ACTOR_ID, "personal"), edited); }
        finally { reopened.close(); }
        assert.deepEqual(await snapshot(), before);
      }
      assert.equal(await readFile(join(directory, "note"), "utf8"), "keep");
    });
  });
});

test("embedded install can finish its own uninitialized first start, but never replaces user state", async () => {
  await withTemporaryDirectory(async directory => {
    const sourceDirectory = await fixtureSource(directory, "1.0.0");
    await mkdir(join(sourceDirectory, "runtime"));
    await copyFile(process.execPath, join(sourceDirectory, "runtime", "node"));
    const homeDirectory = join(directory, "b");
    await withDesktopLock(homeDirectory, async () => {
      const install = () => hostInstaller.installHome({ homeDirectory, sourceDirectory });
      const ledgerPath = homeSqlitePath(homeDirectory, MEMORY_LEDGER_STORE);
      // Reproduce an install that wrote only launchers, runtime and its manifest before the first Host ever started.
      const note = join(homeDirectory, "notes.txt");
      await writeFile(note, "keep");
      await install();
      await assert.rejects(stat(ledgerPath), { code: "ENOENT" });
      await writeFile(join(homeDirectory, "logs", "desktop-host.log"), "failed to start");
      const settings = join(homeDirectory, "config", "desktop.json");
      await writeFile(settings, JSON.stringify({ zoom: 1.2 }));
      await rename(note, join(homeDirectory, "projects", "notes.txt"));
      await install();
      await assert.rejects(stat(ledgerPath), { code: "ENOENT" });
      assert.equal(await readFile(join(homeDirectory, "projects", "notes.txt"), "utf8"), "keep");
      await rename(join(homeDirectory, "projects", "notes.txt"), join(directory, "notes.txt"));
      const recovered = await install();
      assert.equal(recovered.status, "repaired");
      assert.deepEqual(JSON.parse(await readFile(settings, "utf8")), { zoom: 1.2 });
      assert.ok(recovered.written_paths.includes(ledgerPath));
      await verifyInstalledHome(homeDirectory);
    });
  });
});

test("a new Home notes by itself from the start, and an interrupted install preserves them for retry", async () => {
  await withTemporaryDirectory(async directory => {
    const source = await fixtureSource(directory, "1.0.0");
    for (const interrupted of [false, true]) {
      const home = join(directory, interrupted ? "empty-home" : "missing-home");
      if (interrupted) {
        await mkdir(home);
        await assert.rejects(hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source,
          beforeStep(step) { if (step === "before_write_install_manifest") throw new Error("new install interrupted"); },
        }), /new install interrupted/);
        await assert.rejects(stat(join(home, "releases", "molis-work-1.0.0")), { code: "ENOENT" });
        await assert.rejects(stat(join(home, "config", "installation.json")), { code: "ENOENT" });
      }
      const memoryPath = homeSqlitePath(home, MEMORY_LEDGER_STORE);
      const beforeRetry = interrupted ? await readFile(memoryPath) : null;
      const installed = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source });
      assert.equal(installed.written_paths.includes(memoryPath), !interrupted);
      if (beforeRetry) assert.deepEqual(await readFile(memoryPath), beforeRetry, "retry leaves initialized prefs untouched");
      assert.equal(installed.next_steps.message.split("\n").includes(zh("workbench.cli.install-next-memory")), !interrupted);
      const ledger = openMemoryLedger({ homeDirectory: home });
      try {
        assert.equal(ledger.prefs(LOCAL_PERSON_ACTOR_ID, "project-default")?.auto, true);
      } finally { ledger.close(); }
      const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
      try {
        await ensureSystemAgentService(host, home).ready;
        const actions = bindActionClient(host.homeActionClient(), () => ({ actor_id: LOCAL_PERSON_ACTOR_ID,
          project_id: null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...MEMORY_PERMISSIONS] }));
        assert.equal((await readMemoryPrefs(actions, { scope: "personal" })).prefs.auto, true);
      } finally { await host.close(); }
    }
  });
});

test("IMETA-03 install refuses a directory in place of a required source file", async () => {
  await withTemporaryDirectory(async directory => {
    const sourceDirectory = await fixtureSource(directory, "1.0.0");
    const homeDirectory = join(directory, "home");
    const asset = join(sourceDirectory, "dist", "cli", "main.js");
    await rm(asset);
    await mkdir(asset);
    await assert.rejects(
      hostInstaller.installHome({ homeDirectory, sourceDirectory }),
      (error: unknown) => error instanceof ActionError && error.code === "installer.source.asset_missing"
        && error.text_key === "workbench.installer.error.source-incomplete",
    );
    await assert.rejects(lstat(join(homeDirectory, "config", "installation.json")), { code: "ENOENT" });
  });
});

test("IMETA-03 repair restores required files replaced by directories or links", async () => {
  await withTemporaryDirectory(async directory => {
    const sourceDirectory = await fixtureSource(directory, "1.0.0");
    const homeDirectory = join(directory, "home");
    const install = () => hostInstaller.installHome({ homeDirectory, sourceDirectory });
    const first = await install();
    const skill = join(first.release_directory, "skills", "molis-plugin-dev", "SKILL.md");
    const server = join(first.release_directory, "dist", "mcp", "server.js");
    const original = await readFile(server);
    const outside = join(directory, "separate-skill");
    await writeFile(outside, "personal notes");
    await rm(server);
    await mkdir(server);
    await rm(skill);
    await symlink(outside, skill);
    const repair = await install();
    assert.equal(repair.status, "repaired");
    assert.deepEqual(await readFile(server), original);
    assert.ok((await lstat(skill)).isFile());
    assert.deepEqual(await readFile(skill), await readFile(join(sourceDirectory, "skills", "molis-plugin-dev", "SKILL.md")));
    assert.equal(await readFile(outside, "utf8"), "personal notes");
    assert.equal((await install()).status, "unchanged");
  });
});

test("home install rejects a source missing the plugin-dev skill", async () => {
  await withTemporaryDirectory(async (directory) => {
    const source = await fixtureSource(directory, "1.0.0");
    await rm(join(source, "skills", "molis-plugin-dev"), { recursive: true, force: true });
    await assert.rejects(
      () => hostInstaller.installHome({ homeDirectory: join(directory, "home", ".molis-work"), sourceDirectory: source }),
      (error: unknown) =>
        (error instanceof ActionError && ["installer.home.not_directory","installer.source.invalid","installer.source.asset_missing","installer.source.build_stale","installer.version.invalid","installer.home.unknown_file","installer.release.conflict"].includes(error.code)) &&
        error.code === "installer.source.asset_missing" &&
        error.text_key === "workbench.installer.error.source-incomplete" &&
        /skills\/molis-plugin-dev\/SKILL\.md/.test(error.message),
    );
  });
});

test("plugin-dev skill is published under skills and linked from Cursor", async () => {
  const canonical = join(process.cwd(), "skills", "molis-plugin-dev");
  const cursor = join(process.cwd(), ".cursor", "skills", "molis-plugin-dev");
  for (const file of ["SKILL.md", "elements.md", "ui.md", "examples.md", "host.md", "authoring.md", "integrations.md"]) {
    assert.ok((await stat(join(canonical, file))).isFile(), file);
  }
  assert.ok((await lstat(cursor)).isSymbolicLink());
  assert.equal(await readlink(cursor), "../../skills/molis-plugin-dev");
});

test("a terminal's first start does not make the same installation look changed", { skip: process.platform === "win32" && "no execute bits" }, async () => {
  await withTemporaryDirectory(async (directory) => {
    const source = await fixtureSource(directory, "1.0.0");
    const home = join(directory, ".molis-work");
    const helper = join("node_modules", "node-pty", "prebuilds", "darwin-arm64", "spawn-helper");
    const metadata = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
    metadata.dependencies["node-pty"] = "1.1.0";
    await writeFile(join(source, "package.json"), JSON.stringify(metadata));
    await mkdir(dirname(join(source, helper)), { recursive: true });
    await writeFile(join(source, "node_modules", "node-pty", "package.json"), JSON.stringify({ name: "node-pty", version: "1.1.0" }));
    await writeFile(join(source, helper), "helper", { mode: 0o644 });

    const install = () => hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source });
    const first = await install();
    assert.equal(first.status, "installed");
    assert.equal((await stat(join(first.release_directory, helper))).mode & 0o777, 0o755, "the release carries an executable helper");
    // What the terminal does on first use when it runs from this source.
    await chmod(join(source, helper), 0o755);
    assert.equal((await install()).status, "unchanged");
    await writeFile(join(source, helper), "another helper");
    assert.equal((await install()).status, "refreshed", "its content still counts");
    await chmod(join(source, "dist", "cli", "main.js"), 0o755);
    assert.equal((await install()).status, "refreshed", "any other file's execute bit still counts");
  });
});

test("IMETA-03 same-version content changes refresh atomically and identical content stays unchanged", async () => {
  await withTemporaryDirectory(async (directory) => {
    const source = await fixtureSource(directory, "1.0.0");
    const home = join(directory, "home", ".molis-work");
    const projectData = join(home, "projects", "user-project.db");
    const first = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source });
    await writeFile(projectData, "user-data");
    const oldCli = await readFile(join(first.release_directory, "dist", "cli", "main.js"), "utf8");
    const oldInstall = await readFile(join(home, "config", "installation.json"), "utf8");

    await writeFile(join(source, "dist", "cli", "main.js"), "#!/usr/bin/env node\nconsole.log(\"refreshed\");\n");
    await assert.rejects(
      hostInstaller.installHome({
        homeDirectory: home,
        sourceDirectory: source,
        beforeStep(step) {
          if (step === "before_write_install_manifest") throw new Error("refresh manifest failure");
        },
      }),
      /refresh manifest failure/,
    );
    assert.equal(await readFile(join(first.release_directory, "dist", "cli", "main.js"), "utf8"), oldCli);
    assert.equal(await readFile(join(home, "config", "installation.json"), "utf8"), oldInstall);
    assert.equal(await readFile(projectData, "utf8"), "user-data");

    const refreshed = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source });
    assert.equal(refreshed.status, "refreshed");
    assert.match(await readFile(join(refreshed.release_directory, "dist", "cli", "main.js"), "utf8"), /refreshed/);
    const releaseManifest = JSON.parse(
      await readFile(join(refreshed.release_directory, "release.json"), "utf8"),
    ) as { content_digest?: string };
    const installManifest = JSON.parse(await readFile(join(home, "config", "installation.json"), "utf8")) as {
      content_digest?: string;
    };
    assert.match(releaseManifest.content_digest ?? "", /^[0-9a-f]{64}$/);
    assert.equal(installManifest.content_digest, releaseManifest.content_digest);
    assert.equal((await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source })).status, "unchanged");
    assert.equal(await readFile(projectData, "utf8"), "user-data");
  });
});

test("a live refresh cannot be recovered by a competing CLI or another in-process installer", async () => {
  await withTemporaryDirectory(async directory => {
    const homeDirectory = join(directory, "home");
    const sourceDirectory = await fixtureSource(directory, "1.0.0");
    const options = { sourceDirectory, homeDirectory };
    const initial = await hostInstaller.installHome(options);
    const other = await fixtureSource(join(directory, "other"), "1.0.0");
    const later = { homeDirectory, sourceDirectory: other };
    const receipt = join(homeDirectory, "config", "installation.json");
    const active = join(initial.release_directory, "release.json");
    const pending = join(homeDirectory, "config", "installation.pending.json");
    const files = [receipt, active, pending, join(initial.release_directory + ".previous", "release.json"), ...Object.values(initial.launchers)];
    const snapshot = () => Promise.all(files.map(file => readFile(file)));
    const cli = () => execFileAsync(process.execPath, [join(process.cwd(), "dist/cli/main.js"), "install",
      "--home", homeDirectory, "--source", other, "--json"], { env: { ...process.env, MOLIS_WORK_HOME: homeDirectory } });
    await writeFile(join(sourceDirectory, "dist/mcp/server.js"), "console.log('first writer')");
    await writeFile(join(other, "dist/mcp/server.js"), "console.log('second writer')");
    let overlapped = false;
    const first = await hostInstaller.installHome({ ...options, async beforeStep(step) {
      if (step !== "before_write_install_manifest") return;
      overlapped = true;
      const before = await snapshot();
      await assert.rejects(cli(), { code: 1 });
      assert.deepEqual(await snapshot(), before);
      await assert.rejects(hostInstaller.installHome(later), { code: "installer.home.busy" });
      assert.deepEqual(await snapshot(), before);
      assert.equal((await hostInstaller.installHome({ ...later, homeDirectory: join(directory, "independent") })).status, "installed");
    }});
    assert.ok(overlapped);
    assert.equal(first.status, "refreshed");
    for (const expected of ["first writer", "second writer"]) {
      if (expected === "second writer") assert.equal(JSON.parse((await cli()).stdout).status, "refreshed");
      assert.equal(JSON.parse(await readFile(receipt, "utf8")).content_digest, JSON.parse(await readFile(active, "utf8")).content_digest);
      assert.equal((await execFileAsync(first.launchers.cli, [])).stdout.trim(), "cli:embedded");
      assert.equal((await execFileAsync(first.launchers.mcp, [])).stdout.trim(), expected);
      assert.equal((await execFileAsync(first.launchers.web, [])).stdout.trim(), "web:embedded");
      await assert.rejects(stat(pending), { code: "ENOENT" });
    }
    for (let restart = 0; restart < 2; restart++) {
      const retry = await hostInstaller.installHome(later);
      assert.equal(retry.status, "unchanged");
      assert.deepEqual(retry.written_paths, []);
    }
  });
});

test("a delayed desktop installation cannot overwrite a build installed since selection", async () => {
  await withTemporaryDirectory(async directory => {
    const homeDirectory = join(directory, "home");
    const sourceDirectory = await fixtureSource(directory, "1.0.0");
    const options = { homeDirectory, sourceDirectory };
    const receipt = join(homeDirectory, "config", "installation.json");
    const automatic = (selection: string) => execFileAsync(process.execPath, [join(process.cwd(), "dist/cli/main.js"),
      "install", "--home", homeDirectory, "--source", sourceDirectory, "--if-installed", selection, "--json"],
      { env: { ...process.env, MOLIS_WORK_HOME: homeDirectory } });
    assert.equal(JSON.parse((await automatic("absent")).stdout).status, "installed");
    const selected = JSON.parse(await readFile(receipt, "utf8"));
    await assert.rejects(hostInstaller.installHome({ ...options, ifInstalled: "absent" }), { code: "installer.release.conflict" });
    await assert.rejects(hostInstaller.installHome({ ...options, ifInstalled: `0.9.0@${selected.content_digest}` }), { code: "installer.release.conflict" });
    const selection = `${selected.version}@${selected.content_digest}`;
    assert.equal((await hostInstaller.installHome({ ...options, ifInstalled: selection })).status, "unchanged");
    const newer = await fixtureSource(join(directory, "newer"), "1.0.0");
    await writeFile(join(newer, "dist/mcp/server.js"), "console.log('newer')");
    const installed = await hostInstaller.installHome({ homeDirectory, sourceDirectory: newer });
    const current = await readFile(receipt, "utf8");
    await assert.rejects(automatic(selection), { code: 1 });
    assert.equal(await readFile(receipt, "utf8"), current);
    assert.equal((await execFileAsync(installed.launchers.mcp, [])).stdout.trim(), "newer");
    assert.equal((await hostInstaller.installHome(options)).status, "refreshed");
  });
});

test("an abrupt same-version replacement is recoverable on both sides of the receipt commit", async () => {
  await withTemporaryDirectory(async directory => {
    const sourceDirectory = await fixtureSource(directory, "1.0.0");
    const homeDirectory = join(directory, "home");
    const options = { sourceDirectory, homeDirectory };
    const first = await hostInstaller.installHome(options);
    const receipt = join(homeDirectory, "config", "installation.json");
    const moduleUrl = import.meta.resolve("@molis-ai/molis-work-app-local-host");
    for (const phase of ["after_backup_release", "before_write_install_manifest", "after_write_install_manifest"]) {
      await writeFile(join(sourceDirectory, "dist", "mcp", "server.js"), `console.log(${JSON.stringify(phase)})\n`);
      const child = `import { hostInstaller } from ${JSON.stringify(moduleUrl)};
        await hostInstaller.installHome({ ...${JSON.stringify(options)}, beforeStep(step) {
          if (step === ${JSON.stringify(phase)}) process.exit(71);
        }});`;
      await assert.rejects(execFileAsync(process.execPath, ["--input-type=module", "-e", child]), { code: 71 });
      if (phase === "before_write_install_manifest") {
        const prior = join(first.release_directory + ".previous", "release.json");
        const original = await readFile(prior, "utf8");
        const stillInstalled = await readFile(receipt);
        await writeFile(prior, JSON.stringify({ ...JSON.parse(original), content_digest: "f".repeat(64) }));
        await assert.rejects(hostInstaller.installHome(options), { code: "installer.release.conflict" });
        assert.deepEqual(await readFile(receipt), stillInstalled);
        await writeFile(prior, original);
      }
      await hostInstaller.installHome(options);
      const installed = JSON.parse(await readFile(receipt, "utf8"));
      const active = JSON.parse(await readFile(join(first.release_directory, "release.json"), "utf8"));
      assert.equal(installed.content_digest, active.content_digest);
      assert.deepEqual(await readdir(join(homeDirectory, "releases")), ["molis-work-1.0.0"]);
      assert.equal((await execFileAsync(first.launchers.mcp, [])).stdout.trim(), phase);
      for (let restart = 0; restart < 2; restart++) {
        await hostInstaller.prepareDesktopHome(homeDirectory);
        const again = await hostInstaller.installHome(options);
        assert.equal(again.status, "unchanged");
        assert.deepEqual(again.written_paths, []);
      }
    }
  });
});

test("the program copies of an installation killed midway go with the next installation; anything not named exactly so stays", async () => {
  await withTemporaryDirectory(async directory => {
    const sourceDirectory = await fixtureSource(directory, "1.0.0"), homeDirectory = join(directory, "home"), releases = join(homeDirectory, "releases");
    const options = { sourceDirectory, homeDirectory };
    const child = `import { hostInstaller } from ${JSON.stringify(import.meta.resolve("@molis-ai/molis-work-app-local-host"))};
      await hostInstaller.installHome({ ...${JSON.stringify(options)}, beforeStep(step) { if (step === "before_activate_release") process.kill(process.pid, "SIGKILL"); }});`;
    await assert.rejects(execFileAsync(process.execPath, ["--input-type=module", "-e", child]), { signal: "SIGKILL" });
    const [staged] = await readdir(releases);
    assert.match(staged!, /^\.staging-molis-work-1\.0\.0-[0-9a-f-]{36}$/u);
    const id = "0a1b2c3d-0000-4000-8000-0123456789ab", outside = join(directory, "outside");
    await mkdir(join(releases, `molis-work-0.9.0.backup-${id}`)); // a repair cut short leaves the release it had put aside
    await mkdir(outside);
    await writeFile(join(outside, "kept.txt"), "not ours");
    await symlink(outside, join(releases, staged!, "link"));
    const foreign = [`.staging-molis-work-1.0.0-${id}x`, `.staging-other-1.0.0-${id}`, `molis-work-1.0.0.backup-${id.toUpperCase()}`, "molis-work-1.0.0.backup"].sort();
    for (const name of foreign) await mkdir(join(releases, name));
    await symlink(outside, join(releases, `.staging-molis-work-2.0.0-${id}`));

    const installed = await hostInstaller.installHome(options);
    assert.deepEqual(installed.removed_paths.sort(), [join(releases, staged!), join(releases, `molis-work-0.9.0.backup-${id}`)].sort());
    assert.deepEqual((await readdir(releases)).sort(), [...foreign, `.staging-molis-work-2.0.0-${id}`, "molis-work-1.0.0"].sort());
    assert.equal(await readFile(join(outside, "kept.txt"), "utf8"), "not ours", "nothing is deleted through a link");
    assert.deepEqual((await hostInstaller.installHome(options)).removed_paths, []);
  });
});

test("restoring each independent launcher leaves the matching release untouched", async () => {
  await withTemporaryDirectory(async directory => {
    const sourceDirectory = await fixtureSource(directory, "1.0.0");
    const options = { sourceDirectory, homeDirectory: join(directory, "home") };
    const first = await hostInstaller.installHome(options);
    for (const [kind, launcher] of Object.entries(first.launchers)) {
      const before = await execFileAsync(launcher, []);
      await rename(launcher, join(directory, kind));
      await symlink(join(directory, kind), launcher);
      await assert.rejects(hostInstaller.installHome(options), { code: "installer.home.unknown_file" });
      assert.equal(await readlink(launcher), join(directory, kind));
      await rm(launcher);
      const repaired = await hostInstaller.installHome(options);
      assert.equal(repaired.status, "repaired");
      assert.deepEqual(repaired.written_paths, [launcher]);
      assert.equal((await execFileAsync(launcher, [])).stdout, before.stdout);
      assert.deepEqual((await hostInstaller.installHome(options)).written_paths, []);
    }
  });
});

test("repository sources require a current build fingerprint and local install always builds first", async () => {
  await withTemporaryDirectory(async (directory) => {
    const source = await fixtureSource(directory, "1.0.0");
    await mkdir(join(source, "src"), { recursive: true });
    await writeFile(join(source, "src", "entry.ts"), "export const value = 1;\n");
    await writeFile(join(source, "tsconfig.json"), "{}\n");
    await writeMolisWorkBuildManifest(source);
    const home = join(directory, "home", ".molis-work");
    const installed = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source });
    assert.equal(installed.status, "installed");

    await writeFile(join(source, "src", "entry.ts"), "export const value = 2;\n");
    await assert.rejects(
      () => hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source }),
      (error: unknown) =>
        (error instanceof ActionError && ["installer.home.not_directory","installer.source.invalid","installer.source.asset_missing","installer.source.build_stale","installer.version.invalid","installer.home.unknown_file","installer.release.conflict"].includes(error.code))
        && error.code === "installer.source.build_stale"
        && error.text_key === "workbench.installer.error.build-stale"
        && error.text_args?.command === "pnpm install:local",
    );
    assert.ok((await stat(join(installed.release_directory, "dist", "cli", "main.js"))).isFile());

    const packageMetadata = JSON.parse(await readFile(join(process.cwd(), "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    assert.match(packageMetadata.scripts?.["install:local"] ?? "", /^pnpm build && /);
  });
});

test("workspace source changes reject an old build before touching the installed release, while generated files are not source inputs", async () => {
  await withTemporaryDirectory(async directory => {
    const source = await fixtureSource(directory, "1.0.0");
    const workspace = join(source, "apps", "local-host");
    const launchers = join(source, "apps", "desktop", "launchers");
    await mkdir(launchers, { recursive: true });
    await mkdir(join(workspace, "src"), { recursive: true });
    await mkdir(join(workspace, "dist"), { recursive: true });
    await mkdir(join(workspace, "node_modules"), { recursive: true });
    const launcherSource = join(launchers, "entry.ts");
    await writeFile(launcherSource, "export const root = 1;\n");
    await writeFile(join(source, "tsconfig.json"), "{}\n");
    await writeFile(join(source, "pnpm-workspace.yaml"), "packages:\n  - 'apps/*'\n");
    await writeFile(join(workspace, "package.json"), '{"name":"fixture-workspace","version":"1.0.0"}\n');
    await writeFile(join(workspace, "tsconfig.json"), "{}\n");
    const workspaceSource = join(workspace, "src", "entry.ts");
    await writeFile(workspaceSource, "export const implementation = 1;\n");
    await writeMolisWorkBuildManifest(source);
    const home = join(directory, "home");
    const installed = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source });
    const installationPath = join(home, "config", "installation.json");
    const before = await readFile(installationPath, "utf8");
    const launcherBefore = await readFile(installed.launchers.cli, "utf8");
    await writeFile(join(workspace, "dist", "entry.js"), "generated output\n");
    await writeFile(join(workspace, "node_modules", "generated.txt"), "package manager output\n");
    assert.equal((await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source })).status, "unchanged");

    for (const changedInput of [workspaceSource, launcherSource]) {
      const original = await readFile(changedInput, "utf8");
      await writeFile(changedInput, original + "\n// changed source input\n");
      await assert.rejects(hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source }),
        (error: unknown) => (error instanceof ActionError && ["installer.home.not_directory","installer.source.invalid","installer.source.asset_missing","installer.source.build_stale","installer.version.invalid","installer.home.unknown_file","installer.release.conflict"].includes(error.code)) && error.code === "installer.source.build_stale");
      assert.equal(await readFile(installationPath, "utf8"), before);
      assert.equal(await readFile(installed.launchers.cli, "utf8"), launcherBefore);
      await writeFile(changedInput, original);
    }
    await writeFile(workspaceSource, "export const implementation = 2;\n");
    const execution = await execFileAsync(installed.launchers.cli, []);
    assert.match(execution.stdout, /cli:embedded/, "the old installation remains runnable after rejection");
    await writeMolisWorkBuildManifest(source);
    assert.equal((await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source })).status, "refreshed");
  });
});

test("IMETA-02 IMETA-03 product-version upgrade and rollback preserve the existing current installation and project", async () => {
  await withTemporaryDirectory(async (directory) => {
    const sourceOne = await fixtureSource(directory, "1.0.0");
    const sourceTwo = await fixtureSource(directory, "2.0.0");
    const home = join(directory, "home", ".molis-work");
    await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: sourceOne });
    const database = join(home, "projects", "existing.db");
    await writeFile(database, "existing-project-data");

    await assert.rejects(
      () =>
        hostInstaller.installHome({
          homeDirectory: home,
          sourceDirectory: sourceTwo,
          beforeStep(step) {
            if (step === "before_write_install_manifest") throw new Error("injected failure");
          },
        }),
      /injected failure/,
    );

    const current = JSON.parse(await readFile(join(home, "config", "installation.json"), "utf8")) as { version: string };
    assert.equal(current.version, "1.0.0");
    assert.equal(await readFile(database, "utf8"), "existing-project-data");
    await assert.rejects(stat(join(home, "releases", "molis-work-2.0.0")), { code: "ENOENT" });

    const upgraded = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: sourceTwo });
    assert.equal(upgraded.status, "upgraded");
    assert.match(upgraded.next_steps.message, /needs_repair 时，用安装结果中的服务安装命令修复/);
    assert.match(upgraded.next_steps.message, /仅当状态为 running 或 unhealthy 且只需载入新内容时，才使用服务重启命令/);
    assert.deepEqual(upgraded.next_steps.service_install_command, [upgraded.launchers.cli, "service", "install", "--home", home, "--confirm"]);
    assert.deepEqual(upgraded.next_steps.service_restart_command, [upgraded.launchers.cli, "service", "restart", "--home", home]);
    assert.equal(
      (JSON.parse(await readFile(join(home, "config", "installation.json"), "utf8")) as { version: string }).version,
      "2.0.0",
    );
  });
});

test("IMETA-03 repair replaces a broken current release without changing its current version", async () => {
  await withTemporaryDirectory(async (directory) => {
    const source = await fixtureSource(directory, "1.0.0");
    const home = join(directory, "home", ".molis-work");
    const first = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source });
    await rm(join(first.release_directory, "dist", "cli", "main.js"));

    const repaired = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source });
    assert.equal(repaired.status, "repaired");
    assert.ok((await stat(join(repaired.release_directory, "dist", "cli", "main.js"))).isFile());
    assert.equal(
      (JSON.parse(await readFile(join(home, "config", "installation.json"), "utf8")) as { version: string }).version,
      "1.0.0",
    );
    const missing = join(repaired.release_directory, "node_modules", "fixture-dependency", "index.js");
    await rm(missing);
    await chmod(repaired.launchers.cli, 0o644);
    assert.equal((await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source })).status, "repaired");
    assert.ok((await stat(missing)).isFile());
    if (process.platform !== "win32") assert.ok((await stat(repaired.launchers.cli)).mode & 0o100);
    await rm(join(repaired.release_directory, "node_modules"), { recursive: true });
    await symlink(join(source, "node_modules"), join(repaired.release_directory, "node_modules"), "dir");
    assert.equal((await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source })).status, "repaired");
    assert.equal((await lstat(join(repaired.release_directory, "node_modules"))).isSymbolicLink(), false);
  });
});

// N33: both installation.json and release.json reject other schema versions without changing owned or user files.
test("IMETA-02 rejects same-number linked metadata, wrong schemas and incomplete metadata before any Home mutation", async () => {
  await withTemporaryDirectory(async (directory) => {
    const source = await fixtureSource(directory, "1.0.0");
    const home = join(directory, "home", ".molis-work");
    const first = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source });
    const installationPath = join(home, "config", "installation.json"), releasePath = join(first.release_directory, "release.json");
    const installation = { ...JSON.parse(await readFile(installationPath, "utf8")), schema_version: 1 };
    const release = { ...JSON.parse(await readFile(releasePath, "utf8")), schema_version: 1 };
    const project = join(home, "projects", "kept.db"); await writeFile(project, "user project");
    const files = [installationPath, releasePath, ...Object.values(first.launchers), project,
      homeSqlitePath(home, MEMORY_LEDGER_STORE), join(first.program_directory, "cli", "main.js")];
    const oldRelease = { schema_version: 1, installer: "molis-work-home-install-v1", version: "1.0.0",
      source_directory: source, created_at: "2026-08-16T00:00:00.000Z" };
    const noDigest = { ...installation }; delete noDigest.content_digest;
    const noEmbedded = { ...release }; delete noEmbedded.dependencies;
    const cases = [
      ["linked1", installation, oldRelease], ["installation4", { ...installation, schema_version: 4 }, release],
      ["release4", installation, { ...release, schema_version: 4 }], ["missing digest", noDigest, release],
      ["missing embedded", installation, noEmbedded], ["extra old field", installation, { ...release, source_directory: source }],
      ["digest mismatch", installation, { ...release, content_digest: "f".repeat(64) }], ["null", null, release],
    ] as const;
    for (const [name, badInstall, badRelease] of cases) {
      await writeFile(installationPath, JSON.stringify(badInstall)); await writeFile(releasePath, JSON.stringify(badRelease));
      const modules = join(first.release_directory, "node_modules"), saved = join(directory, "saved-modules");
      if (name === "linked1") { await rename(modules, saved); await symlink(join(source, "node_modules"), modules, "dir"); }
      try {
        const before = await Promise.all(files.map(file => readFile(file)));
        const entries = await readdir(join(home, "releases")), steps: string[] = [];
        await assert.rejects(hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source, beforeStep(step) { steps.push(step); } }),
          (error: unknown) => error instanceof ActionError && ["installer.home.unknown_file", "installer.release.conflict"].includes(error.code), name);
        assert.deepEqual(steps, [], `${name}: rejection precedes stage/promote/write`);
        assert.deepEqual(await Promise.all(files.map(file => readFile(file))), before, `${name}: all existing files stay unchanged`);
        assert.deepEqual(await readdir(join(home, "releases")), entries);
        if (name === "linked1") assert.equal(await readlink(modules), join(source, "node_modules"));
      } finally {
        if (name === "linked1") { await rm(modules, { recursive: true, force: true }); await rename(saved, modules); }
      }
    }
    await writeFile(installationPath, JSON.stringify(installation)); await writeFile(releasePath, JSON.stringify(release));
    const sourceTwo = await fixtureSource(directory, "2.0.0"), target = join(home, "releases", "molis-work-2.0.0");
    await mkdir(target); await writeFile(join(target, "release.json"), JSON.stringify({ ...release, version: "2.0.0", schema_version: 4 }));
    const beforeTarget = await Promise.all(files.map(file => readFile(file))), steps: string[] = [];
    const targetEntries = await readdir(join(home, "releases"));
    await assert.rejects(hostInstaller.installHome({ homeDirectory: home, sourceDirectory: sourceTwo, beforeStep(step) { steps.push(step); } }),
      (error: unknown) => error instanceof ActionError && error.code === "installer.release.conflict");
    assert.deepEqual(steps, []); assert.deepEqual(await Promise.all(files.map(file => readFile(file))), beforeTarget);
    assert.deepEqual(await readdir(join(home, "releases")), targetEntries, "target metadata is checked independently before creating a new version");
    const bare = join(directory, "unsupported-home"); await mkdir(join(bare, "config"), { recursive: true });
    await writeFile(join(bare, "config", "installation.json"), JSON.stringify({ ...installation, schema_version: 4 }));
    const entries = await readdir(bare);
    await assert.rejects(hostInstaller.installHome({ homeDirectory: bare, sourceDirectory: source }), { code: "installer.home.unknown_file" });
    assert.deepEqual(await readdir(bare), entries, "unsupported metadata does not initialize Home directories");
    await assert.rejects(stat(homeSqlitePath(bare, MEMORY_LEDGER_STORE)), { code: "ENOENT" });
  });
});

test("home install refuses to overwrite unknown launcher files", async () => {
  await withTemporaryDirectory(async (directory) => {
    const source = await fixtureSource(directory, "1.0.0");
    const home = join(directory, "home", ".molis-work");
    const unknownLauncher = join(home, "bin", "molis-work-mcp");
    await mkdir(join(home, "bin"), { recursive: true });
    await writeFile(unknownLauncher, "user launcher");

    await assert.rejects(
      () => hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source }),
      (error: unknown) => (error instanceof ActionError && ["installer.home.not_directory","installer.source.invalid","installer.source.asset_missing","installer.source.build_stale","installer.version.invalid","installer.home.unknown_file","installer.release.conflict"].includes(error.code)) && error.code === "installer.home.unknown_file",
    );
    assert.equal(await readFile(unknownLauncher, "utf8"), "user launcher");
    await assert.rejects(stat(homeSqlitePath(home, MEMORY_LEDGER_STORE)), { code: "ENOENT" });
  });
});

test("home install rejects dependency links that would escape the installed release", async () => {
  await withTemporaryDirectory(async (directory) => {
    const source = await fixtureSource(directory, "1.0.0");
    const externalDependency = join(directory, "external-dependency");
    await mkdir(externalDependency, { recursive: true });
    await symlink(
      externalDependency,
      join(
        source,
        "node_modules",
        ".pnpm",
        "fixture-dependency@1.0.0",
        "node_modules",
        "fixture-dependency",
        "external-dependency",
      ),
      "dir",
    );

    await assert.rejects(
      () => hostInstaller.installHome({ homeDirectory: join(directory, "home", ".molis-work"), sourceDirectory: source }),
      (error: unknown) =>
        (error instanceof ActionError && ["installer.home.not_directory","installer.source.invalid","installer.source.asset_missing","installer.source.build_stale","installer.version.invalid","installer.home.unknown_file","installer.release.conflict"].includes(error.code)) &&
        error.code === "installer.source.invalid" &&
        error.text_key === "workbench.installer.error.external-link" &&
        String(error.text_args?.path).endsWith("/external-dependency"),
    );
  });
});

test("home install flattens transitive workspace dependencies without copying package-manager links", async () => {
  await withTemporaryDirectory(async (directory) => {
    const source = await fixtureSource(directory, "1.0.0");
    const dependencyDirectory = await realpath(join(source, "node_modules", "fixture-dependency"));
    const transitiveDirectory = join(
      source,
      "node_modules",
      ".pnpm",
      "fixture-transitive@1.0.0",
      "node_modules",
      "fixture-transitive",
    );
    await Promise.all([
      mkdir(join(dependencyDirectory, "node_modules"), { recursive: true }),
      mkdir(transitiveDirectory, { recursive: true }),
    ]);
    await Promise.all([
      writeFile(
        join(dependencyDirectory, "package.json"),
        JSON.stringify({
          name: "fixture-dependency",
          version: "1.0.0",
          type: "module",
          exports: "./index.js",
          dependencies: { "fixture-transitive": "1.0.0" },
        }),
      ),
      writeFile(
        join(dependencyDirectory, "index.js"),
        "import { suffix } from 'fixture-transitive';\nexport const marker = 'embedded-' + suffix;\n",
      ),
      writeFile(
        join(transitiveDirectory, "package.json"),
        JSON.stringify({ name: "fixture-transitive", version: "1.0.0", type: "module", exports: "./index.js" }),
      ),
      writeFile(join(transitiveDirectory, "index.js"), "export const suffix = 'transitive';\n"),
    ]);
    await symlink(
      transitiveDirectory,
      join(dependencyDirectory, "node_modules", "fixture-transitive"),
      "dir",
    );

    const installed = await hostInstaller.installHome({
      homeDirectory: join(directory, "home", ".molis-work"),
      sourceDirectory: source,
    });
    await assert.rejects(stat(join(installed.release_directory, "node_modules", "fixture-dependency", "node_modules")), { code: "ENOENT" });
    assert.ok((await stat(join(installed.release_directory, "node_modules", "fixture-transitive", "index.js"))).isFile());
    const output = await execFileAsync(process.execPath, [installed.launchers.cli], { cwd: directory });
    assert.equal(output.stdout.trim(), "cli:embedded-transitive");
  });
});

test("home install resolves production dependencies from a standard ancestor node_modules", async () => {
  await withTemporaryDirectory(async (directory) => {
    const packageDirectory = join(directory, "runtime", "node_modules", "fixture-molis-work");
    const dependencyDirectory = join(directory, "runtime", "node_modules", "fixture-dependency");
    await Promise.all([
      mkdir(join(packageDirectory, "dist", "cli"), { recursive: true }),
      mkdir(join(packageDirectory, "dist", "mcp"), { recursive: true }),
      mkdir(join(packageDirectory, "dist", "web"), { recursive: true }),
      mkdir(join(packageDirectory, "skills", "molis-plugin-dev"), { recursive: true }),
      mkdir(dependencyDirectory, { recursive: true }),
    ]);
    const fixtureEntry = (name: string) =>
      `import { marker } from "fixture-dependency";\nconsole.log("${name}:" + marker);\n`;
    await Promise.all([
      writeFile(
        join(packageDirectory, "package.json"),
        JSON.stringify({
          name: "fixture-molis-work",
          version: "1.0.0",
          type: "module",
          dependencies: { "fixture-dependency": "1.0.0" },
        }),
      ),
      writeFile(join(packageDirectory, "dist", "cli", "main.js"), fixtureEntry("cli")),
      writeFile(join(packageDirectory, "dist", "mcp", "server.js"), fixtureEntry("mcp")),
      writeFile(join(packageDirectory, "dist", "web", "server.js"), fixtureEntry("web")),
      writeFile(join(packageDirectory, "skills", "molis-plugin-dev", "SKILL.md"), "# Fixture Plugin Dev Skill\n"),
      writeFile(
        join(dependencyDirectory, "package.json"),
        JSON.stringify({ name: "fixture-dependency", version: "1.0.0", type: "module", exports: "./index.js" }),
      ),
      writeFile(join(dependencyDirectory, "index.js"), "export const marker = 'ancestor';\n"),
    ]);

    const home = join(directory, "home", ".molis-work");
    const installed = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: packageDirectory });
    await rm(join(directory, "runtime"), { recursive: true, force: true });

    for (const [name, launcher] of Object.entries(installed.launchers)) {
      const output = await execFileAsync(process.execPath, [launcher], { cwd: directory });
      assert.equal(output.stdout.trim(), `${name}:ancestor`);
    }
  });
});

test("home install rejects a declared production dependency that cannot be resolved", async () => {
  await withTemporaryDirectory(async (directory) => {
    const source = await fixtureSource(directory, "1.0.0");
    await writeFile(
      join(source, "package.json"),
      JSON.stringify({
        name: "fixture-molis-work",
        version: "1.0.0",
        type: "module",
        dependencies: { "missing-fixture-dependency": "1.0.0" },
      }),
    );

    await assert.rejects(
      () => hostInstaller.installHome({ homeDirectory: join(directory, "home", ".molis-work"), sourceDirectory: source }),
      (error: unknown) =>
        (error instanceof ActionError && ["installer.home.not_directory","installer.source.invalid","installer.source.asset_missing","installer.source.build_stale","installer.version.invalid","installer.home.unknown_file","installer.release.conflict"].includes(error.code)) &&
        error.code === "installer.source.asset_missing" &&
        error.text_key === "workbench.installer.error.source-incomplete" &&
        /missing-fixture-dependency/.test(error.message),
    );
  });
});

test("IMETA-01 all installed launchers keep running after the installation source is deleted", async () => {
  await withTemporaryDirectory(async (directory) => {
    const source = await fixtureSource(directory, "1.0.0");
    const home = join(directory, "home", ".molis-work");
    const result = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source });
    await rm(source, { recursive: true, force: true });

    for (const [name, launcher] of Object.entries(result.launchers)) {
      const output = await execFileAsync(process.execPath, [launcher], { cwd: directory });
      assert.equal(output.stdout.trim(), `${name}:embedded`);
    }
  });
});

test("N33 IMETA-04 real generated Node launchers reject unsupported metadata before executing their existing payload", async () => {
  await withTemporaryDirectory(async directory => {
    const source = await fixtureSource(directory, "test"), home = join(directory, "home");
    const installed = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source });
    const installPath = join(home, "config", "installation.json"), releasePath = join(installed.release_directory, "release.json");
    const installation = { ...JSON.parse(await readFile(installPath, "utf8")), schema_version: 1 };
    const release = { ...JSON.parse(await readFile(releasePath, "utf8")), schema_version: 1 };
    const cases = [
      [{ ...installation, schema_version: 4 }, release],
      [installation, { ...release, schema_version: 4 }],
      [installation, { schema_version: 1, installer: "molis-work-home-install-v1", version: "test", source_directory: source, created_at: release.created_at }],
      [installation, { ...release, version: "different" }],
      [installation, { ...release, content_digest: "f".repeat(64) }],
    ];
    for (const [badInstallation, badRelease] of cases) {
      await writeFile(installPath, JSON.stringify(badInstallation)); await writeFile(releasePath, JSON.stringify(badRelease));
      for (const launcher of Object.values(installed.launchers)) {
        await assert.rejects(execFileAsync(process.execPath, [launcher], { cwd: directory }), (error: unknown) => {
          assert.ok(error instanceof Error && "code" in error && "stdout" in error && "stderr" in error);
          assert.equal(error.code, 1); assert.equal(error.stdout, "");
          assert.match(String(error.stderr), /installer\.release\.conflict/);
          assert.match(String(error.stderr), /common\.error\.invalid/);
          assert.doesNotMatch(String(error.stderr), /ReferenceError|SyntaxError/);
          return true;
        });
      }
    }
    const outside = join(directory, "outside"); await mkdir(join(outside, "dist", "mcp"), { recursive: true });
    await writeFile(join(outside, "release.json"), JSON.stringify(release));
    await writeFile(join(outside, "dist", "mcp", "server.js"), 'console.log("ESCAPED_PAYLOAD");\n');
    await writeFile(installPath, JSON.stringify({ ...installation, release_path: "../outside" }));
    await assert.rejects(execFileAsync(process.execPath, [installed.launchers.mcp]), (error: unknown) => {
      assert.ok(error instanceof Error && "stdout" in error && "stderr" in error);
      assert.equal(error.stdout, ""); assert.match(String(error.stderr), /installer\.release\.conflict/);
      assert.match(String(error.stderr), /common\.error\.invalid/); return true;
    });
    await writeFile(installPath, JSON.stringify(installation)); await writeFile(releasePath, JSON.stringify(release));
    for (const [name, launcher] of Object.entries(installed.launchers)) {
      assert.equal((await execFileAsync(process.execPath, [launcher], { cwd: directory })).stdout.trim(), `${name}:embedded`);
    }
  });
});

test("installed MCP launcher preserves the Runtime caller workspace", async () => {
  await withTemporaryDirectory(async (directory) => {
    const source = await fixtureSource(directory, "1.0.0");
    const home = join(directory, "home", ".molis-work");
    const runtimeWorkspace = join(directory, "runtime-workspace");
    await mkdir(runtimeWorkspace, { recursive: true });
    await writeFile(
      join(source, "dist", "mcp", "server.js"),
      "console.log(JSON.stringify({ cwd: process.cwd(), pwd: process.env.PWD }));\n",
    );

    const installed = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source });
    const output = await execFileAsync(process.execPath, [installed.launchers.mcp], { cwd: runtimeWorkspace });

    assert.deepEqual(JSON.parse(output.stdout.trim()), {
      cwd: await realpath(runtimeWorkspace),
      pwd: await realpath(runtimeWorkspace),
    });
  });
});

test("IMETA-01 only the bundled Web launcher exports its LaunchAgent process identity", async () => {
  await withTemporaryDirectory(async (directory) => {
    const source = await fixtureSource(directory, "1.0.0");
    const bundledNode = join(source, "runtime", "node");
    await mkdir(join(source, "runtime"), { recursive: true });
    await copyFile(process.execPath, bundledNode);
    await chmod(bundledNode, 0o755);
    const result = await hostInstaller.installHome({
      homeDirectory: join(directory, "home", ".molis-work"),
      sourceDirectory: source,
    });

    const webLauncher = await readFile(result.launchers.web, "utf8");
    assert.match(webLauncher, /exec \/usr\/bin\/env MOLIS_WORK_WEB_SERVICE_PROCESS_ID=\$\$/);
    assert.doesNotMatch(await readFile(result.launchers.cli, "utf8"), /MOLIS_WORK_WEB_SERVICE_PROCESS_ID/);
    assert.doesNotMatch(await readFile(result.launchers.mcp, "utf8"), /MOLIS_WORK_WEB_SERVICE_PROCESS_ID/);
  });
});

test("IMETA-01 IMETA-03 bundled Node launchers preserve current packaging, metadata refusal and missing-file repair", async () => {
  await withTemporaryDirectory(async (directory) => {
    const source = await fixtureSource(directory, "1.0.0");
    const bundledNode = join(source, "runtime", "node");
    await mkdir(join(source, "runtime"), { recursive: true });
    const hostNode = `'${process.execPath.replaceAll("'", `'\"'\"'`)}'`;
    await writeFile(bundledNode, `#!/bin/sh\nexec ${hostNode} \"$@\"\n`);
    await chmod(bundledNode, 0o755);
    const home = join(directory, "home", ".molis-work");
    const result = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source });
    const installationPath = join(home, "config", "installation.json"), releasePath = join(result.release_directory, "release.json");
    const installation = await readFile(installationPath, "utf8"), release = await readFile(releasePath, "utf8");
    const brokenMetadata = JSON.parse(release); delete brokenMetadata.node_runtime;
    await writeFile(releasePath, JSON.stringify(brokenMetadata));
    await assert.rejects(hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source }),
      (error: unknown) => error instanceof ActionError && error.code === "installer.release.conflict");
    assert.equal(await readFile(installationPath, "utf8"), installation);
    await writeFile(releasePath, release);
    await rm(join(result.release_directory, "runtime", "node"));
    assert.equal((await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source })).status, "repaired");
    assert.ok((await stat(join(result.release_directory, "runtime", "node"))).isFile());
    assert.match(await readFile(result.launchers.cli, "utf8"), /^#!\/bin\/sh\n# molis-work-home-launcher-v2/);
    const releaseManifest = JSON.parse(
      await readFile(join(result.release_directory, "release.json"), "utf8"),
    ) as { node_runtime?: string };
    assert.equal(releaseManifest.node_runtime, "embedded");

    await rm(source, { recursive: true, force: true });
    for (const [name, launcher] of Object.entries(result.launchers)) {
      const output = await execFileAsync(launcher, [], {
        cwd: directory,
        env: { ...process.env, PATH: "/usr/bin:/bin" },
      });
      assert.equal(output.stdout.trim(), `${name}:embedded`);
    }
  });
});

test("IMETA-03 a current same-version release can refresh between both supported Node packaging choices", async () => {
  await withTemporaryDirectory(async directory => {
    const source = await fixtureSource(directory, "test"), home = join(directory, "home");
    const first = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source });
    const nodePath = join(source, "runtime", "node"); await mkdir(join(source, "runtime"));
    await writeFile(nodePath, `#!/bin/sh\nexec '${process.execPath.replaceAll("'", `'"'"'`)}' "$@"\n`, { mode: 0o755 });
    assert.equal((await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source })).status, "refreshed");
    assert.equal(JSON.parse(await readFile(join(first.release_directory, "release.json"), "utf8")).node_runtime, "embedded");
    await rm(nodePath);
    assert.equal((await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source })).status, "refreshed");
    assert.equal(JSON.parse(await readFile(join(first.release_directory, "release.json"), "utf8")).node_runtime, undefined);
    assert.equal((await execFileAsync(process.execPath, [first.launchers.cli])).stdout.trim(), "cli:embedded");
  });
});

test("a first installation names the active memory switch in the CLI language and leaves it out on a repeat install", async () => {
  await withTemporaryDirectory(async directory => {
    const source = await fixtureSource(directory, "1.0.0");
    for (const locale of ["zh", "en", "ja"] as const) {
      const home = join(directory, locale);
      const text = pageText(locale);
      const install = async () => {
        const { stdout } = await execFileAsync(process.execPath, [
          join(process.cwd(), "dist", "cli", "main.js"), "install", "--home", home, "--source", source, "--json",
        ], { cwd: directory, env: { ...process.env, MOLIS_WORK_HOME: home, MOLIS_WORK_LOCALE: locale } });
        return JSON.parse(stdout) as { status: string; next_steps: { message: string } };
      };
      const first = await install();
      assert.equal(first.status, "installed");
      const ledger = openMemoryLedger({ homeDirectory: home });
      try {
        for (const scope of ["personal", "project-default"] as const) {
          const prefs = ledger.prefs(LOCAL_PERSON_ACTOR_ID, scope);
          assert.ok(prefs?.form && prefs.auto && prefs.learn_from_work, scope);
        }
      } finally { ledger.close(); }
      const control = text("workbench.settings-memory.by-itself");
      assert.ok(first.next_steps.message.includes(control), locale);
      const repeat = await install();
      assert.equal(repeat.status, "unchanged");
      assert.equal(repeat.next_steps.message, text("workbench.cli.install-next"));
      assert.ok(!repeat.next_steps.message.includes(control));
    }
  });
});

test("public install command is human-readable by default and JSON when requested", async () => {
  await withTemporaryDirectory(async (directory) => {
    const source = await fixtureSource(directory, "1.0.0");
    const home = join(directory, "custom-home", ".molis-work");
    const projectFile = join(directory, "project", "unchanged.txt");
    await mkdir(join(directory, "project"), { recursive: true });
    await writeFile(projectFile, "unchanged");

    const output = await execFileAsync(
      process.execPath,
      [join(process.cwd(), "dist", "cli", "main.js"), "install", "--home", home, "--source", source],
      { cwd: directory, env: { ...process.env, MOLIS_WORK_LOCALE: "zh" } },
    );
    const lines = output.stdout.split("\n");
    assert.equal(lines[0], zh("workbench.cli.install-summary", { status: zh("workbench.cli.install-installed"), version: "1.0.0" }));
    assert.ok(lines.includes(zh("workbench.cli.install-next-memory")));
    assert.ok(lines.includes(zh("workbench.cli.install-next")));
    assert.doesNotMatch(output.stdout, /^\s*\{/);

    const jsonOutput = await execFileAsync(
      process.execPath,
      [join(process.cwd(), "dist", "cli", "main.js"), "install", "--home", home, "--source", source, "--json"],
      { cwd: directory },
    );
    const result = JSON.parse(jsonOutput.stdout) as {
      home_directory: string;
      status: string;
      runtime_layout: string;
      next_steps: { web_command: string[] };
    };
    assert.equal(result.home_directory, home);
    assert.equal(result.status, "unchanged");
    assert.equal(result.runtime_layout, "self_contained");
    assert.deepEqual(result.next_steps.web_command, [join(home, "bin", "molis-work-web"), "--home", home]);
    assert.equal(await readFile(projectFile, "utf8"), "unchanged");
  });
});

test("home install copies declared workspace assets and native files, not excluded caches or nested payloads", async () => {
  await withTemporaryDirectory(async (directory) => {
    const fixture = await fixtureScopedRuntimeSource(directory, "1.0.0");
    const sdkSources = join(fixture.source, "vendor", "prologue-sdk");
    await mkdir(sdkSources, { recursive: true });
    await writeFile(join(sdkSources, "README.md"), "SDK provenance");
    await writeFile(join(sdkSources, "historical.tgz"), "historical source archive");
    const external = join(directory, "outside-cache");
    await mkdir(external, { recursive: true });
    await writeFile(join(external, "secret.txt"), "not-in-release");
    await symlink(external, join(fixture.workspacePackage, "src-tauri", "target", "escape"), "dir");
    const home = join(directory, "home", ".molis-work");
    const first = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: fixture.source });
    assert.equal(first.status, "installed");
    assert.equal(await readFile(join(first.release_directory, "vendor", "prologue-sdk", "README.md"), "utf8"), "SDK provenance");
    await assert.rejects(stat(join(first.release_directory, "vendor", "prologue-sdk", "historical.tgz")), { code: "ENOENT" });
    assert.equal(await readFile(join(sdkSources, "historical.tgz"), "utf8"), "historical source archive");
    const installedDesktop = join(first.release_directory, "node_modules", "fixture-desktop");
    const installedNative = join(first.release_directory, "node_modules", "fixture-native");
    assert.equal(await readFile(join(installedDesktop, "dist", "index.js"), "utf8"), "export const shipped = 'workspace-dist';\n");
    assert.equal(await readFile(join(installedDesktop, "methods", "industry-developer-tools.md"), "utf8"), "# shipped method\n");
    assert.equal(await readFile(join(installedNative, "build", "Release", "addon.node"), "utf8"), "native-binary");
    assert.equal(await readFile(join(installedNative, "lib", "index.js"), "utf8"), "export const nativeMarker = 'native';\n");
    await assert.rejects(stat(join(installedDesktop, "src-tauri", "target", "cache.sentinel")), { code: "ENOENT" });
    await assert.rejects(stat(join(installedDesktop, "resources", "molis-work-runtime", "old-payload.sentinel")), { code: "ENOENT" });
    const output = await execFileAsync(process.execPath, [first.launchers.cli], { cwd: directory });
    assert.equal(output.stdout.trim(), "cli:embedded:workspace-dist:native");

    await rm(join(installedDesktop, "dist", "index.js"));
    const repaired = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: fixture.source });
    assert.equal(repaired.status, "repaired");
    assert.equal((await execFileAsync(process.execPath, [repaired.launchers.cli], { cwd: directory })).stdout.trim(), "cli:embedded:workspace-dist:native");
    await writeFile(fixture.cacheSentinel, "changed-build-cache\n");
    await writeFile(fixture.payloadSentinel, "changed-nested-payload\n");
    await writeFile(join(sdkSources, "historical.tgz"), "updated source archive");
    assert.equal((await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: fixture.source })).status, "unchanged");
    assert.equal(await readFile(join(installedDesktop, "dist", "index.js"), "utf8"), "export const shipped = 'workspace-dist';\n");

    await writeFile(fixture.shippedModule, "export const shipped = 'workspace-refreshed';\n");
    const refreshed = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: fixture.source });
    assert.equal(refreshed.status, "refreshed");
    assert.equal(
      await readFile(join(refreshed.release_directory, "node_modules", "fixture-desktop", "dist", "index.js"), "utf8"),
      "export const shipped = 'workspace-refreshed';\n",
    );
    const refreshedOutput = await execFileAsync(process.execPath, [refreshed.launchers.cli], { cwd: directory });
    assert.equal(refreshedOutput.stdout.trim(), "cli:embedded:workspace-refreshed:native");
  });
});

test("home install fails when a workspace package is missing declared files or uses unsupported globs", async () => {
  await withTemporaryDirectory(async (directory) => {
    const missing = await fixtureScopedRuntimeSource(directory, "1.0.0");
    await rm(join(missing.workspacePackage, "methods"), { recursive: true, force: true });
    await assert.rejects(
      () => hostInstaller.installHome({ homeDirectory: join(directory, "home-missing"), sourceDirectory: missing.source }),
      (error: unknown) =>
        (error instanceof ActionError && ["installer.home.not_directory","installer.source.invalid","installer.source.asset_missing","installer.source.build_stale","installer.version.invalid","installer.home.unknown_file","installer.release.conflict"].includes(error.code))
        && error.code === "installer.source.asset_missing"
        && /Missing release asset in fixture-desktop: methods/.test(error.message),
    );

    const globs = await fixtureScopedRuntimeSource(directory, "1.0.1");
    await writeFile(
      join(globs.workspacePackage, "package.json"),
      JSON.stringify({
        name: "fixture-desktop",
        version: "1.0.0",
        type: "module",
        exports: "./dist/index.js",
        files: ["dist/**", "methods", "README.md"],
      }),
    );
    await assert.rejects(
      () => hostInstaller.installHome({ homeDirectory: join(directory, "home-globs"), sourceDirectory: globs.source }),
      (error: unknown) =>
        (error instanceof ActionError && ["installer.home.not_directory","installer.source.invalid","installer.source.asset_missing","installer.source.build_stale","installer.version.invalid","installer.home.unknown_file","installer.release.conflict"].includes(error.code))
        && error.code === "installer.source.invalid"
        && /Unsupported release files entry in fixture-desktop: dist\/\*\*/.test(error.message),
    );
  });
});

test("F-host-subsystems-w2-01 build fingerprint covers local collaboration, bundled skill/content packs, and package runtime assets", async () => {
  await withTemporaryDirectory(async directory => {
    const source = await fixtureSource(directory, "1.0.0");
    await mkdir(join(source, "src"), { recursive: true });
    await writeFile(join(source, "src", "entry.ts"), "export const ok = true;\n");
    await writeFile(join(source, "tsconfig.json"), "{}\n");
    await writeFile(join(source, "pnpm-workspace.yaml"), "packages:\n  - 'apps/*'\n  - 'modules/*'\n");
    const trackedFiles = [
      join(source, "modules", "local-collab", "package.json"),
      join(source, "modules", "local-collab", "public", "client.js"),
      join(source, "plugins", "content", "system-demo", "pack-content.json"),
      join(source, "plugins", "content", "demo", "pack-content.json"),
      join(source, "apps", "workbench", "resources", "languages.json"),
      join(source, "apps", "local-host", "prompts", "base.md"),
      join(source, "plugins", "native", "pages", "locales", "zh.json"),
      join(source, "plugins", "official-integrations", "catalog", "manifest.json"),
      join(source, "plugins", "official-integrations", "catalog", "locales", "en.json"),
      join(source, "plugins", "official-integrations", "catalog", "providers", "github", "locales", "en.json"),
    ];
    for (const dir of [
      join(source, "modules", "local-collab", "public"),
      join(source, "plugins", "content", "system-demo"),
      join(source, "plugins", "content", "demo"),
      join(source, "apps", "workbench", "resources"),
      join(source, "apps", "local-host", "prompts"),
      join(source, "plugins", "native", "pages", "locales"),
      join(source, "plugins", "official-integrations", "catalog", "locales"),
      join(source, "plugins", "official-integrations", "catalog", "providers", "github", "locales"),
    ]) {
      await mkdir(dir, { recursive: true });
    }
    await writeFile(join(source, "apps", "workbench", "package.json"), '{"name":"wb","version":"1.0.0"}\n');
    await writeFile(join(source, "apps", "local-host", "package.json"), '{"name":"lh","version":"1.0.0"}\n');
    await writeFile(join(source, "plugins", "native", "pages", "package.json"), '{"name":"pg","version":"1.0.0"}\n');
    await writeFile(join(source, "plugins", "official-integrations", "catalog", "package.json"), '{"name":"catalog","version":"1.0.0"}\n');
    await writeFile(trackedFiles[0]!, '{"name":"srv","version":"1.0.0"}\n');
    await writeFile(trackedFiles[1]!, "console.log('v1');\n");
    await writeFile(trackedFiles[2]!, '{"name":"sys"}\n');
    await writeFile(trackedFiles[3]!, '{"name":"cnt"}\n');
    await writeFile(trackedFiles[4]!, '{"default":"zh"}\n');
    await writeFile(trackedFiles[5]!, "# prompt v1\n");
    await writeFile(trackedFiles[6]!, '{"a":"1"}\n');
    await writeFile(trackedFiles[7]!, '{"id":"catalog"}\n');
    await writeFile(trackedFiles[8]!, '{"a":"one"}\n');
    await writeFile(trackedFiles[9]!, '{"b":"one"}\n');
    await writeMolisWorkBuildManifest(source);
    const home = join(directory, "home");
    assert.equal((await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source })).status, "installed");
    for (const file of trackedFiles) {
      const original = await readFile(file, "utf8");
      await writeFile(file, `${original}\n`);
      await assert.rejects(
        hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source }),
        (error: unknown) => error instanceof ActionError && error.code === "installer.source.build_stale",
        `stale build must be detected when ${file} changes`,
      );
      await writeFile(file, original);
    }
    assert.equal((await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source })).status, "unchanged");
  });
});

test("F-host-subsystems-w2-02 rolling back launcher mutations preserves 0o755 executable mode", async () => {
  await withTemporaryDirectory(async directory => {
    const sourceOne = await fixtureSource(directory, "1.0.0");
    const sourceTwo = await fixtureSource(directory, "2.0.0");
    const home = join(directory, "home", ".molis-work");
    const installed = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: sourceOne });
    for (const launcher of Object.values(installed.launchers)) {
      assert.equal((await stat(launcher)).mode & 0o777, 0o755);
    }
    await assert.rejects(
      hostInstaller.installHome({
        homeDirectory: home,
        sourceDirectory: sourceTwo,
        beforeStep(step) {
          if (step === "before_write_install_manifest") throw new Error("rollback mode check");
        },
      }),
      /rollback mode check/,
    );
    for (const launcher of Object.values(installed.launchers)) {
      assert.equal((await stat(launcher)).mode & 0o777, 0o755, `rolled-back launcher keeps +x: ${launcher}`);
    }
    const output = await execFileAsync(installed.launchers.cli, [], { cwd: directory });
    assert.equal(output.stdout.trim(), "cli:embedded");
  });
});

test("P1-9 installer detects intermediate directory symlinks in installed releases and rejects them in source", async () => {
  await withTemporaryDirectory(async directory => {
    const source = await fixtureSource(directory, "1.0.0");
    const home = join(directory, "home", ".molis-work");
    const first = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source });
    assert.equal(first.status, "installed");

    // 1) Replacing an intermediate directory (`dist`) in an installed release with a symlink to regular files triggers repair.
    const externalDist = join(directory, "external-dist");
    await rename(join(first.release_directory, "dist"), externalDist);
    await symlink(externalDist, join(first.release_directory, "dist"), "dir");
    assert.equal((await lstat(join(first.release_directory, "dist"))).isSymbolicLink(), true);

    const repaired = await hostInstaller.installHome({ homeDirectory: home, sourceDirectory: source });
    assert.equal(repaired.status, "repaired");
    assert.equal((await lstat(join(repaired.release_directory, "dist"))).isSymbolicLink(), false);
    assert.equal((await execFileAsync(process.execPath, [repaired.launchers.cli], { cwd: directory })).stdout.trim(), "cli:embedded");

    // 2) Replacing an intermediate directory (`runtime` or `dist`) in a source tree with a symlink is refused.
    const externalRuntime = join(directory, "external-source-runtime");
    await mkdir(externalRuntime, { recursive: true });
    await writeFile(join(externalRuntime, "node"), "#!/bin/sh\n", { mode: 0o755 });
    await symlink(externalRuntime, join(source, "runtime"), "dir");
    await assert.rejects(
      hostInstaller.installHome({ homeDirectory: join(directory, "home-symlink-runtime"), sourceDirectory: source }),
      (error: unknown) => error instanceof ActionError && error.code === "installer.source.invalid",
    );
    await rm(join(source, "runtime"));

    const externalSourceDist = join(directory, "external-source-dist");
    await rename(join(source, "dist"), externalSourceDist);
    await symlink(externalSourceDist, join(source, "dist"), "dir");
    await assert.rejects(
      hostInstaller.installHome({ homeDirectory: join(directory, "home-symlink-source"), sourceDirectory: source }),
      (error: unknown) => error instanceof ActionError && error.code === "installer.source.asset_missing",
    );
  });
});
