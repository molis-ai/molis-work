import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";

function fixtureCleanup(t: TestContext) {
  const callbacks: Array<() => void | Promise<void>> = [];
  const context = new Proxy(t, { get(target, key) {
    if (key === "after") return (hook: () => void | Promise<void>) => { callbacks.push(hook); };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  return {
    context,
    /** As Node runs them: in the order they were registered, and none after one that fails; those are run when it is called again. */
    async closeAsNode() { while (callbacks.length) await callbacks.shift()!(); },
    async close() {
      assert.ok(callbacks.length > 0);
      const errors: unknown[] = [];
      for (const hook of callbacks.splice(0).reverse()) {
        try { await hook(); } catch (error) { errors.push(error); }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length) throw new AggregateError(errors, "Captured fixture cleanup failed");
    },
  };
}

// PR1775-CLEANUP-01: a failed Chrome start still releases the initialized Host owned by an unlistening server.
test("browser startup failure closes the initialized Host before removing its temporary Home", { timeout: 60_000 }, async t => {
  const cleanup = fixtureCleanup(t);
  const originalChrome = process.env.MOLIS_WORK_TEST_CHROME;
  // start() is replaced below; no browser executable is launched by this failure-path test.
  process.env.MOLIS_WORK_TEST_CHROME = process.execPath;
  let configuredHost: MolisWorkLocalHost | undefined;
  let servingHost: MolisWorkLocalHost | undefined;
  let homeDirectory: string | undefined;
  let homeExistedAtClose: boolean | undefined;
  let cleaned = false;
  const closeFixture = async () => { if (!cleaned) { cleaned = true; await cleanup.close(); } };
  t.after(async () => {
    try { await closeFixture(); }
    finally {
      try { await servingHost?.close(); }
      finally {
        if (originalChrome === undefined) delete process.env.MOLIS_WORK_TEST_CHROME;
        else process.env.MOLIS_WORK_TEST_CHROME = originalChrome;
      }
    }
  });
  const configure = MolisWorkLocalHost.prototype.configurePersonalPlanning;
  t.mock.method(MolisWorkLocalHost.prototype, "configurePersonalPlanning", function (this: MolisWorkLocalHost, ...args: Parameters<typeof configure>) {
    configuredHost = this;
    return configure.apply(this, args);
  });
  const failure = new Error("forced Chrome startup failure");
  t.mock.method(ChromeHarness, "start", async (directory: string) => {
    assert.ok(configuredHost);
    servingHost = configuredHost;
    homeDirectory = directory;
    const close = servingHost.close.bind(servingHost);
    t.mock.method(servingHost, "close", () => {
      homeExistedAtClose ??= existsSync(directory);
      return close();
    });
    const catalog = servingHost.ensureWebCatalog(directory, () => { throw new Error("the serving Host must already own its catalog"); });
    const projects = await catalog.withCatalog({ homeDirectory: directory }, current => current.listProjects());
    assert.equal(projects.length, 1);
    const [project] = projects;
    assert.ok(project);
    // Exercise the same initialization that the first scheduler tick can finish while Chrome is starting.
    await servingHost.inspectActions({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] },
      molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }));
    throw failure;
  });
  await assert.rejects(openGoalBrowser(cleanup.context, "seeded"), error => error === failure);
  assert.ok(servingHost);
  await closeFixture();
  assert.equal(servingHost.lifecycle(), "closed", "the fixture must close its owning Host even before server.listen()");
  assert.equal(homeExistedAtClose, true, "Host resources must stop before the fixture removes their Home");
  assert.ok(homeDirectory);
  assert.equal(existsSync(homeDirectory), false, "the failed startup must still remove its own Home");
});

// BROWSER-CLEAN-01: retries never swallow a persistent permission refusal or replace its original filesystem cause.
test("browser fixture cleanup preserves a real permission failure in its final AggregateError", {
  timeout: 60_000,
  skip: process.platform === "win32" ? "requires Unix directory permissions" : process.getuid?.() === 0 ? "root bypasses directory permissions" : false,
}, async t => {
  const cleanup = fixtureCleanup(t);
  const originalChrome = process.env.MOLIS_WORK_TEST_CHROME;
  // start() is replaced below; no browser executable is launched by this cleanup-path test.
  process.env.MOLIS_WORK_TEST_CHROME = process.execPath;
  let homeDirectory: string | undefined;
  let locked: string | undefined;
  let closeStarted = false;
  const failure = new Error("forced Chrome startup failure for cleanup permission check");
  const failures: unknown[] = [];
  t.mock.method(ChromeHarness, "start", async (directory: string) => {
    homeDirectory = directory;
    locked = join(directory, "permission-refusal");
    await mkdir(locked);
    await writeFile(join(locked, "kept.txt"), "a real file that cannot be unlinked without write permission");
    await chmod(locked, 0o500);
    throw failure;
  });
  try {
    await assert.rejects(openGoalBrowser(cleanup.context), error => error === failure);
    assert.ok(homeDirectory);
    assert.ok(locked);
    const deniedPath = locked;
    closeStarted = true;
    await assert.rejects(cleanup.close(), (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.message, "Browser fixture cleanup failed");
      assert.equal(error.errors.length, 1, "no Chrome, server, Host or database cleanup failure may be ignored");
      const cause: unknown = error.errors[0];
      assert.ok(cause instanceof Error && "code" in cause && (cause.code === "EACCES" || cause.code === "EPERM"));
      assert.ok("path" in cause && (cause.path === deniedPath || cause.path === join(deniedPath, "kept.txt")),
        "the sole filesystem cause must belong to the directory this test intentionally protected");
      return true;
    });
    assert.equal(existsSync(homeDirectory), true, "a refused deletion must leave its directory observable");
    assert.equal(existsSync(join(locked, "kept.txt")), true);
  } catch (error) { failures.push(error); }
  finally {
    try { if (locked && existsSync(locked)) await chmod(locked, 0o700); }
    catch (error) { failures.push(error); }
    finally {
      try { if (!closeStarted) await cleanup.close(); }
      catch (error) { failures.push(error); }
      finally {
        try { if (homeDirectory) await rm(homeDirectory, { recursive: true, force: true }); }
        catch (error) { failures.push(error); }
        finally {
          if (originalChrome === undefined) delete process.env.MOLIS_WORK_TEST_CHROME;
          else process.env.MOLIS_WORK_TEST_CHROME = originalChrome;
        }
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Browser cleanup regression could not restore its temporary Home");
  }
});

test("SKC-05 the explicit dedicated browser accepts a CI wrapper and refuses personal Chrome or fallback", async () => {
  const directory = await mkdtemp(join(tmpdir(), "molis08-browser-selection-")), previous = process.env.MOLIS_WORK_TEST_CHROME;
  try {
    const wrapper = join(directory, "chrome-ci");
    await writeFile(wrapper, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    process.env.MOLIS_WORK_TEST_CHROME = wrapper;
    assert.equal(requiredHeadlessTestBrowser(), wrapper, "CI's executable wrapper is a valid explicit test browser");
    const application = join(directory, "Applications", "Google Chrome.app", "Contents", "MacOS");
    await mkdir(application, { recursive: true });
    const daily = join(application, "Google Chrome"); await writeFile(daily, "", { mode: 0o755 });
    const alias = join(directory, "chrome-headless-shell"); await symlink(daily, alias);
    for (const forbidden of [daily, alias]) {
      process.env.MOLIS_WORK_TEST_CHROME = forbidden;
      assert.throws(requiredHeadlessTestBrowser, /daily Chrome is forbidden/);
    }
    process.env.MOLIS_WORK_TEST_CHROME = join(directory, "missing");
    assert.throws(requiredHeadlessTestBrowser, /no system-browser fallback/);
    delete process.env.MOLIS_WORK_TEST_CHROME;
    assert.throws(requiredHeadlessTestBrowser, /absolute dedicated test browser/);
  } finally {
    if (previous === undefined) delete process.env.MOLIS_WORK_TEST_CHROME; else process.env.MOLIS_WORK_TEST_CHROME = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

test("a Coding host whose Home cannot be removed still closes its servers, so the test ends with that error", { timeout: 60_000 }, async t => {
  const cleanup = fixtureCleanup(t);
  const home = await codingProductHost(cleanup.context, () => cogniaModelResponse("Done.")), held = join(home.home, "held");
  await mkdir(held);
  await writeFile(join(held, "file"), "");
  await chmod(held, 0o500);
  t.after(async () => { await chmod(held, 0o700); await cleanup.closeAsNode(); await rm(home.home, { recursive: true, force: true }); });
  await assert.rejects(cleanup.closeAsNode(), { code: "EACCES" });
  for (const address of [home.origin, home.providerEndpoint]) await assert.rejects(fetch(address), TypeError, address);
});

// P2-15: ChromeHarness.start registers exit/SIGINT/SIGTERM cleanup so orphan Chrome processes and /tmp/*-chrome-* profiles never leak.
test("P2-15: ChromeHarness cleans up orphan Chrome process and /tmp/*-chrome-* profile on SIGTERM, SIGINT, and abrupt exit, and detaches listeners on close", {
  timeout: 60_000,
  skip: process.platform === "win32" ? "POSIX signals required" : false,
}, async t => {
  const workDir = await mkdtemp(join(tmpdir(), "molis-cdp-cleanup-"));
  t.after(() => rm(workDir, { recursive: true, force: true }));

  const fakeChrome = join(workDir, "fake-chrome.mjs");
  await writeFile(fakeChrome, `#!/usr/bin/env node
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const profileArg = process.argv.find(a => a.startsWith("--user-data-dir="));
const profileDir = profileArg ? profileArg.slice("--user-data-dir=".length) : "";
if (profileDir) writeFileSync(join(profileDir, "marker.txt"), String(process.pid));
const server = createServer();
server.on("upgrade", (req, socket) => {
  const key = req.headers["sec-websocket-key"] ?? "";
  const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " + accept + "\\r\\n\\r\\n");
});
server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  process.stderr.write("DevTools listening on ws://127.0.0.1:" + port + "/devtools/browser/stub\\n");
  process.stderr.write("FAKE_CHROME_INFO " + JSON.stringify({ chromePid: process.pid, profileDir }) + "\\n");
});
`, { mode: 0o755 });

  const cdpUrl = pathToFileURL(fileURLToPath(new URL("../packages/test-kit/dist/browser/cdp.js", import.meta.url))).href;
  const driver = join(workDir, "driver.mjs");
  await writeFile(driver, `import { readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { ChromeHarness } from ${JSON.stringify(cdpUrl)};
const mode = process.argv[2];
const tagDir = process.argv[3];
const beforeTerm = process.listenerCount("SIGTERM");
const beforeInt = process.listenerCount("SIGINT");
const harness = await ChromeHarness.start(tagDir, { executable: ${JSON.stringify(fakeChrome)} });
const prefix = basename(tagDir) + "-chrome-";
const profileDir = join(tmpdir(), readdirSync(tmpdir()).find(name => name.startsWith(prefix)));
const chromePid = Number(readFileSync(join(profileDir, "marker.txt"), "utf8").trim());
if (mode === "close") {
  await harness.close();
  console.log(JSON.stringify({ chromePid, profileDir, afterTerm: process.listenerCount("SIGTERM"), beforeTerm, afterInt: process.listenerCount("SIGINT"), beforeInt }));
  process.exit(0);
}
console.log(JSON.stringify({ chromePid, profileDir }));
if (mode === "exit") {
  process.stdin.resume();
  process.stdin.once("data", () => process.exit(1));
} else {
  setInterval(() => {}, 60_000);
}
`);

  const pidAlive = (pid: number): boolean => {
    try { process.kill(pid, 0); return true; }
    catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
  };
  const waitDead = async (pid: number) => {
    for (const end = Date.now() + 5_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 25))) {
      if (!pidAlive(pid)) return;
    }
    assert.fail(`Orphan Chrome pid ${pid} stayed alive`);
  };

  for (const mode of ["SIGTERM", "SIGINT", "exit"] as const) {
    const tagDir = join(workDir, `case-${mode.toLowerCase()}`);
    const child = spawn(process.execPath, [driver, mode, tagDir], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stderr.on("data", chunk => { stderr += String(chunk); });
    const info = await new Promise<{ chromePid: number; profileDir: string }>((resolve, reject) => {
      child.stdout.on("data", chunk => {
        stdout += String(chunk);
        const line = stdout.split("\n").find(l => l.startsWith("{"));
        if (line) resolve(JSON.parse(line));
      });
      child.once("exit", (code, sig) => reject(new Error(`driver exited early (${code}/${sig}): ${stderr}`)));
    });
    assert.equal(existsSync(info.profileDir), true, `${mode}: temp profile exists while running`);
    assert.equal(pidAlive(info.chromePid), true, `${mode}: fake Chrome is alive while running`);
    if (mode === "SIGTERM" || mode === "SIGINT") child.kill(mode);
    else child.stdin.end("go\n");
    const [code, signal] = await once(child, "exit") as [number | null, NodeJS.Signals | null];
    if (mode === "exit") assert.equal(code, 1);
    else assert.equal(signal, mode, `re-raised ${mode} preserves signal exit`);
    await waitDead(info.chromePid);
    assert.equal(existsSync(info.profileDir), false, `${mode}: /tmp/*-chrome-* profile removed`);
  }

  // Normal close detaches all signal listeners cleanly and removes profile directory.
  const closeChild = spawn(process.execPath, [driver, "close", join(workDir, "case-close")], { stdio: ["ignore", "pipe", "pipe"] });
  let closeOut = "", closeErr = "";
  closeChild.stdout.on("data", chunk => { closeOut += String(chunk); });
  closeChild.stderr.on("data", chunk => { closeErr += String(chunk); });
  const [closeCode] = await once(closeChild, "exit") as [number | null, NodeJS.Signals | null];
  assert.equal(closeCode, 0, closeErr);
  const closed = JSON.parse(closeOut.trim()) as { chromePid: number; profileDir: string; beforeTerm: number; afterTerm: number; beforeInt: number; afterInt: number };
  assert.deepEqual([closed.afterTerm, closed.afterInt], [closed.beforeTerm, closed.beforeInt], "normal close detaches SIGTERM/SIGINT listeners");
  await waitDead(closed.chromePid);
  assert.equal(existsSync(closed.profileDir), false, "normal close removes profile directory");
});
