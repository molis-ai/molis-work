import { hostInstaller } from "@molis-ai/molis-work-app-local-host";
// Explicit release check: node tests/npm-distribution-smoke.mjs /absolute/npm-consumer
// The consumer must have installed the real tgz with normal npm install scripts.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { installedAccountAuth } from "./fixtures/installed-account.ts";
import { isolatedMcpResident, waitUntil } from "./fixtures/isolated-mcp-resident.ts";

const exec = promisify(execFile);
const consumer = path.resolve(process.argv[2]);
const product = path.join(consumer, "node_modules", "@molis-ai", "molis-work");
const temporary = await mkdtemp(path.join(tmpdir(), "molis-work-npm-smoke-"));
const home = path.join(temporary, "home");
const environment = { ...process.env, HOME: temporary, MOLIS_WORK_HOME: home, NODE_PATH: "" };
const cli = path.join(consumer, "node_modules", ".bin", "molis-work");
// Installing the actual npm dependency tree scans and copies about 28,000 files.
// Observed local install/upgrade times for both 0.3.0 and 0.1.0: 38-61 seconds.
// Keep fast commands at 30 seconds; give only installation operations two minutes.
const run = (command, args, cwd = temporary, timeout = 30_000) => exec(command, args, { cwd, env: environment, timeout, maxBuffer: 4 * 1024 * 1024 });
const install = args => run(cli, ["install", "--home", home, ...args, "--json"], temporary, 120_000);
try {
  assert.match((await run(cli, ["--help"])).stdout, /molis-work plugin/);
  const manifest = JSON.parse(await readFile(path.join(product, "package.json"), "utf8"));
  assert.ok(!manifest.bundledDependencies.includes("better-sqlite3"));
  assert.ok(!manifest.bundledDependencies.includes("node-pty"));
  for (const directory of [product, ...manifest.bundledDependencies.map(name => path.join(product, "node_modules", name))]) {
    const metadata = JSON.parse(await readFile(path.join(directory, "package.json"), "utf8"));
    for (const spec of Object.values({ ...metadata.dependencies, ...metadata.optionalDependencies })) {
      assert.doesNotMatch(spec, /^(workspace|file):/);
    }
  }
  const probe = `
    import assert from 'node:assert/strict';
    import { openSqliteConnection } from '@molis-ai/molis-work-storage';
    import { MolisWorkPtyHost } from '@molis-ai/molis-work-service-runtime-host';
    const file = process.env.MOLIS_WORK_HOME + '-native.db';
    let db = openSqliteConnection(file);
    db.exec('CREATE TABLE probe(value TEXT)');
    db.prepare('INSERT INTO probe VALUES (?)').run('persisted'); db.close();
    db = openSqliteConnection(file); assert.equal(db.prepare('SELECT value FROM probe').get().value, 'persisted'); db.close();
    const output = await new Promise((resolve, reject) => {
      let text = '';
      const host = new MolisWorkPtyHost({ onData: (_id, value) => { text += value; },
        onExit: () => { clearTimeout(timer); resolve(text); } });
      const timer = setTimeout(() => { host.killAll(); reject(new Error('PTY timed out')); }, 5000);
      try { host.spawn({ panelId: 'release-smoke', command: '/bin/sh', args: ['-c', 'printf molis-work-pty-ok'], cwd: process.cwd() }); }
      catch (error) { clearTimeout(timer); reject(error); }
    });
    assert.match(output, /molis-work-pty-ok/);
    console.log('native persistence and real PTY passed');
  `;
  await run(process.execPath, ["--input-type=module", "-e", probe], product);
  const installed = JSON.parse((await install([])).stdout);
  assert.equal(installed.status, "installed");
  const repeat = JSON.parse((await install([])).stdout);
  assert.equal(repeat.status, "unchanged");
  const createdProject = JSON.parse((await run(process.execPath, ["--input-type=module", "-e", `
    import { openMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: ${JSON.stringify(home)} });
    try {
      const project = await catalog.createProject({ display_name: 'NPM Smoke Project', actor_id: 'npm-smoke' });
      console.log(JSON.stringify({ project }));
    } finally { catalog.close(); }
  `], product)).stdout);
  const databaseBefore = await readFile(createdProject.project.database_path);
  const upgraded = JSON.parse((await install(["--version", `${manifest.version}-npm-smoke`])).stdout);
  assert.equal(upgraded.status, "upgraded");
  assert.deepEqual(await readFile(createdProject.project.database_path), databaseBefore);
  await run(process.execPath, ["--input-type=module", "-e", `
    import assert from 'node:assert/strict';
    import { readFile } from 'node:fs/promises';
    import { hostInstaller } from '@molis-ai/molis-work-app-local-host';
    const launcher = ${JSON.stringify(installed.launchers.cli)};
    const before = await readFile(launcher);
    await assert.rejects(hostInstaller.installHome({ sourceDirectory: process.cwd(), homeDirectory: ${JSON.stringify(home)},
      version: 'npm-smoke-failure', beforeStep(step) { if (step === 'before_write_install_manifest') throw new Error('release-test-failure'); }
    }), /release-test-failure/);
    assert.deepEqual(await readFile(launcher), before);
  `], product, 120_000);
  assert.deepEqual(await readFile(createdProject.project.database_path), databaseBefore);
  const restored = JSON.parse((await install(["--version", manifest.version])).stdout);
  assert.equal(restored.version, manifest.version);
  assert.deepEqual(await readFile(createdProject.project.database_path), databaseBefore);
  const moved = `${product}-temporarily-unavailable`;
  await rename(product, moved);
  try {
    assert.match((await run(installed.launchers.cli, ["--help"])).stdout, /molis-work plugin/);
    const resident = await isolatedMcpResident(home);
    const auth = await installedAccountAuth(temporary, resident.origin);
    Object.assign(environment, auth.environment, { MOLIS_WORK_WEB_URL: resident.origin });
    const probeMcp = expected => run(process.execPath, ["--input-type=module", "-e", `
      import assert from 'node:assert/strict';
      import { validateMolisWorkMcpLauncher } from '@molis-ai/molis-work-app-mcp';
      const errors = [];
      const valid = await validateMolisWorkMcpLauncher({
        runtime_id: 'codex', launcher_path: ${JSON.stringify(installed.launchers.mcp)},
        home_directory: ${JSON.stringify(home)}, plan_id: 'npm-release-smoke',
        onProtocolError: (step, code) => errors.push({step, code}),
      });
      assert.equal(valid, ${expected});
      assert.deepEqual(errors.map(e => e.step), ${expected ? "[]" : "['tools/list']"});
    `], installed.release_directory, 40_000);
    try {
      await run(process.execPath, ["--input-type=module", "-e", `
        import { changeMcpClientCredential } from '@molis-ai/molis-work-app-local-host';
        changeMcpClientCredential(${JSON.stringify(home)}, "runtime:codex", "connect");
      `], installed.release_directory);
      await probeMcp(false);
      await resident.health();
      assert.equal((await fetch(resident.origin + "/api/settings/projects")).status, 401);
      await resident.stopHost();
      // A cold MCP deliberately starts Web with a minimal environment. Configure the test Auth server on Web itself.
      const web = spawn(process.execPath, [installed.launchers.web, "--home", home, "--port", new URL(resident.origin).port], {
        cwd: installed.release_directory, env: environment, stdio: "ignore",
      });
      const closed = new Promise((resolve, reject) => { web.once("close", resolve); web.once("error", reject); });
      try {
        await waitUntil(async () => {
          if (web.exitCode !== null) throw new Error("Installed Web exited before login");
          return fetch(resident.origin + "/health").then(response => response.ok, () => false);
        }, 20_000);
        await resident.health();
        const control = (await readFile(path.join(home, "config/web-control-token"), "utf8")).trim();
        await auth.login(home, control);
        await probeMcp(true);
      } finally {
        web.kill("SIGTERM");
        await closed;
      }
    } finally {
      try { await resident.stopHost(); } finally { await auth.close(); }
    }
    assert.deepEqual(await readFile(path.join(installed.release_directory, "vendor/search-evidence-layer/sbom.cdx.json")),
      await readFile(path.join(moved, "vendor/search-evidence-layer/sbom.cdx.json")));
  } finally { await rename(moved, product); }
  const preview = JSON.parse((await run(cli, ["uninstall", "--home", home, "--json"])).stdout);
  assert.equal(preview.status, 'ready');
  assert.equal(preview.user_project_count, 1);
  assert.deepEqual(await readFile(createdProject.project.database_path), databaseBefore);
  const removed = JSON.parse((await run(cli, ["uninstall", "--home", home, "--confirm", "--json"])).stdout);
  assert.equal(removed.status, 'uninstalled');
  await assert.rejects(readFile(installed.launchers.cli), { code: 'ENOENT' });
  assert.deepEqual(await readFile(createdProject.project.database_path), databaseBefore);
  console.log('PASS: npm CLI, dependency declarations, SQLite reopen and PTY output, Home install/repeat/upgrade/failure rollback/version restore, source-independent MCP, uninstall preview and confirmation');
} finally { await rm(temporary, { recursive: true, force: true }); }
