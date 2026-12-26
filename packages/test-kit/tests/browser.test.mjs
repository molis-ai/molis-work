import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { Session } from "node:inspector/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import vm from "node:vm";

import { ChromeHarness, launchHeadlessChrome, locateTestChrome, PRESS_ATTEMPTS } from "@molis-ai/molis-work-test-kit/browser";

// ---- locateTestChrome -------------------------------------------------------------------------------------------

const FIXED = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

test("the Chrome locator tries MOLIS_WORK_TEST_CHROME first, then the fixed places in order, then gives up", () => {
  const present = (...paths) => (path) => paths.includes(path);
  assert.equal(locateTestChrome({ MOLIS_WORK_TEST_CHROME: "/opt/chrome" }, present("/opt/chrome", ...FIXED)), "/opt/chrome");
  assert.equal(locateTestChrome({}, present(...FIXED)), FIXED[0]);
  assert.equal(locateTestChrome({}, present(FIXED[2], FIXED[3])), FIXED[2]);
  assert.equal(locateTestChrome({}, present(FIXED[3])), FIXED[3]);
  // An override that does not exist, or is empty, does not hide the machine's own Chrome.
  assert.equal(locateTestChrome({ MOLIS_WORK_TEST_CHROME: "/opt/missing" }, present(FIXED[1])), FIXED[1]);
  assert.equal(locateTestChrome({ MOLIS_WORK_TEST_CHROME: "" }, present(FIXED[1])), FIXED[1]);
  assert.equal(locateTestChrome({}, present()), null);
});

// ---- launchHeadlessChrome, against a fake executable --------------------------------------------------------------

/** A stand-in for Chrome: reports its flags, then behaves as FAKE_CHROME_MODE says. */
const FAKE_CHROME = `#!/usr/bin/env node
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const report = { args: process.argv.slice(2), pid: process.pid, signals: [] };
const save = () => writeFileSync(process.env.FAKE_CHROME_REPORT, JSON.stringify(report));
save();
const mode = process.env.FAKE_CHROME_MODE;
if (mode === "exit") { process.stderr.write("first line\\nbad flag: --nonsense\\n"); process.exitCode = 1; }
else {
  process.on("SIGTERM", () => { report.signals.push({ signal: "SIGTERM", at: Date.now() }); save(); if (mode !== "ignore-term") process.exit(0); });
  process.on("SIGUSR2", () => { report.signals.push({ signal: "SIGUSR2", at: Date.now() }); save(); process.exit(0); });
  if (mode === "helper-holds-stderr") {
    // Chrome's helper processes can inherit its stderr and outlive it: the pipe stays open for seconds after the main process is gone.
    // It holds the pipe for a minute, far past anything closing may wait, and the test ends it: a slow machine cannot make it let go first.
    const helper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { detached: true, stdio: ["ignore", "ignore", "inherit"] });
    helper.unref();
    report.helperPid = helper.pid; save();
  }
  process.stderr.write("noise before the address\\nDevTools listening on " + (process.env.FAKE_CHROME_DEBUGGER || "ws://127.0.0.1:9/devtools/browser/fake") + "\\n");
  setInterval(() => {}, 1000);
}
`;

async function withFakeChrome(mode, run, debuggerUrl) {
  const directory = await mkdtemp(join(tmpdir(), "test-kit-fake-chrome-"));
  const executable = join(directory, "fake-chrome.mjs");
  const report = join(directory, "report.json");
  await writeFile(executable, FAKE_CHROME);
  await chmod(executable, 0o755);
  const previous = { mode: process.env.FAKE_CHROME_MODE, report: process.env.FAKE_CHROME_REPORT, debugger: process.env.FAKE_CHROME_DEBUGGER };
  process.env.FAKE_CHROME_MODE = mode;
  process.env.FAKE_CHROME_REPORT = report;
  if (debuggerUrl === undefined) delete process.env.FAKE_CHROME_DEBUGGER;
  else process.env.FAKE_CHROME_DEBUGGER = debuggerUrl;
  try { await run({ directory, executable, report: () => readFile(report, "utf8").then(JSON.parse) }); }
  finally {
    try {
      const held = await readFile(report, "utf8").then(JSON.parse, error => { if (error.code !== "ENOENT") throw error; });
      if (held?.pid && alive(held.pid)) process.kill(held.pid, "SIGKILL");
    } finally {
      for (const [key, value] of [["FAKE_CHROME_MODE", previous.mode], ["FAKE_CHROME_REPORT", previous.report], ["FAKE_CHROME_DEBUGGER", previous.debugger]]) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      await rm(directory, { recursive: true, force: true });
    }
  }
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("launching reads the debugger address from stderr and passes the standard flags, the profile and the extra flags", async () => {
  await withFakeChrome("ready", async ({ directory, executable, report }) => {
    const chrome = await launchHeadlessChrome({ executable, profileDirectory: join(directory, "profile"), extraArgs: ["--window-size=800,600"] });
    try {
      assert.equal(chrome.debuggerUrl, "ws://127.0.0.1:9/devtools/browser/fake");
      const { args } = await report();
      for (const flag of ["--headless=new", "--remote-debugging-port=0", "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding", `--user-data-dir=${join(directory, "profile")}`, "--window-size=800,600"]) {
        assert.ok(args.includes(flag), `missing ${flag}`);
      }
      assert.equal(args.at(-1), "about:blank");
      assert.ok(args.indexOf("--window-size=800,600") < args.indexOf("about:blank"));
    } finally { await chrome.close(); }
  });
});

test("the standard flags the README lists are exactly the ones the launcher passes", async () => {
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  const entries = readme.split("\n").filter((entry) =>
    entry.includes("`launchHeadlessChrome`") && entry.includes("`STANDARD_ARGS`"));
  assert.equal(entries.length, 1, "the README states the standard launch flags once");
  const [line] = entries;
  const listed = [...line.matchAll(/`(--[a-z0-9-]+(?:=[^`]*)?)`/g)].map((match) => match[1]);
  await withFakeChrome("ready", async ({ directory, executable, report }) => {
    const chrome = await launchHeadlessChrome({ executable, profileDirectory: join(directory, "profile") });
    try {
      const { args } = await report();
      const passed = args.filter((arg) => !arg.startsWith("--user-data-dir=") && arg !== "about:blank");
      assert.deepEqual([...listed].sort(), [...passed].sort());
    } finally { await chrome.close(); }
  });
});

test("a --disable-features in the extra flags joins the standard one instead of replacing it (Chrome keeps only the last)", async () => {
  await withFakeChrome("ready", async ({ directory, executable, report }) => {
    const chrome = await launchHeadlessChrome({ executable, profileDirectory: join(directory, "profile"),
      extraArgs: ["--disable-features=Translate,OptimizationHints", "--window-size=800,600"] });
    try {
      const { args } = await report();
      assert.deepEqual(args.filter((arg) => arg.startsWith("--disable-features=")), ["--disable-features=OptimizationHints,Translate"]);
      assert.ok(args.includes("--window-size=800,600"));
    } finally { await chrome.close(); }
  });
});

test("a Chrome that exits before announcing the debugger rejects with the tail of its stderr", async () => {
  await withFakeChrome("exit", async ({ directory, executable }) => {
    await assert.rejects(launchHeadlessChrome({ executable, profileDirectory: join(directory, "profile") }),
      /Chrome exited before debugger start: [\s\S]*bad flag: --nonsense/);
  });
});

test("a Chrome that never announces the debugger is stopped when the start timeout passes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "test-kit-silent-chrome-"));
  const executable = join(directory, "silent.mjs");
  await writeFile(executable, "#!/usr/bin/env node\nsetInterval(() => {}, 1000);\n");
  await chmod(executable, 0o755);
  try {
    const started = Date.now();
    await assert.rejects(launchHeadlessChrome({ executable, profileDirectory: join(directory, "profile"), startTimeoutMs: 300 }), /Chrome debugger did not start/);
    assert.ok(Date.now() - started < 3_000);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("closing ends a Chrome that ignores SIGTERM with SIGKILL after about a second, and closing again is harmless", async () => {
  await withFakeChrome("ignore-term", async ({ directory, executable, report }) => {
    const chrome = await launchHeadlessChrome({ executable, profileDirectory: join(directory, "profile") });
    const { pid } = await report();
    assert.ok(alive(pid));
    const started = Date.now();
    await chrome.close();
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 800 && elapsed < 3_000, `the forced stop took ${elapsed} ms`);
    assert.equal(alive(pid), false);
    await chrome.close();
  });
});

test("closing a Chrome that obeys SIGTERM does not wait for the forced stop", async () => {
  await withFakeChrome("ready", async ({ directory, executable }) => {
    const chrome = await launchHeadlessChrome({ executable, profileDirectory: join(directory, "profile") });
    const started = Date.now();
    await chrome.close();
    assert.ok(Date.now() - started < 900);
  });
});

test("closing waits for the main process to exit and only briefly for its stderr to close: it gives a helper that keeps the pipe open its grace, then returns while the helper still holds it", async () => {
  await withFakeChrome("helper-holds-stderr", async ({ directory, executable, report }) => {
    const chrome = await launchHeadlessChrome({ executable, profileDirectory: join(directory, "profile") });
    const { pid, helperPid } = await report();
    assert.ok(Number.isInteger(helperPid) && alive(helperPid), "the helper holds the pipe");
    try {
      const started = Date.now();
      await chrome.close();
      const elapsed = Date.now() - started;
      // Closing gives the helpers their grace (500 ms) before it stops waiting: a timer never fires early, so this floor holds on any machine.
      assert.ok(elapsed >= 450, `close() took ${elapsed} ms`);
      assert.equal(alive(pid), false);
      // The cause, not the clock: the pipe closes only when the helper ends, and it is still running, so close() returned without the
      // pipe closing. A close() that waited for the pipe would return only after the helper ended, and this would fail.
      assert.ok(alive(helperPid), "close() returned while the helper still holds the pipe");
    } finally {
      try { process.kill(helperPid, "SIGKILL"); } catch { /* it has already ended */ }
    }
  });
});

test("an executable that cannot be started is an error, not a skip: only the locator decides that there is no Chrome", async () => {
  const directory = await mkdtemp(join(tmpdir(), "test-kit-no-chrome-"));
  try {
    await assert.rejects(ChromeHarness.start(directory, { executable: join(directory, "missing") }), { code: "ENOENT" });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

// ---- ChromeHarness and ChromePage, against a minimal WebSocket server -----------------------------------------------

/** Server-to-client text frame (never masked). */
function textFrame(text) {
  const payload = Buffer.from(text);
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  assert.ok(payload.length < 65_536);
  return Buffer.concat([Buffer.from([0x81, 126, payload.length >> 8, payload.length & 255]), payload]);
}

/** Reads the (masked) text frames a client sent; keeps an incomplete tail for the next chunk. */
function readFrames(buffer) {
  const messages = [];
  let offset = 0, closed = false;
  while (buffer.length - offset >= 2) {
    const opcode = buffer[offset] & 0x0f;
    let length = buffer[offset + 1] & 0x7f;
    let header = 2;
    if (length === 126) { if (buffer.length - offset < 4) break; length = buffer.readUInt16BE(offset + 2); header = 4; }
    else if (length === 127) { if (buffer.length - offset < 10) break; length = Number(buffer.readBigUInt64BE(offset + 2)); header = 10; }
    const total = header + 4 + length;
    if (buffer.length - offset < total) break;
    const mask = buffer.subarray(offset + header, offset + header + 4);
    const payload = Buffer.from(buffer.subarray(offset + header + 4, offset + total));
    for (let index = 0; index < payload.length; index++) payload[index] ^= mask[index % 4];
    if (opcode === 0x1) messages.push(payload.toString("utf8"));
    if (opcode === 0x8) closed = true;
    offset += total;
  }
  return { messages, rest: buffer.subarray(offset), closed };
}

/** A DevTools stand-in: `handle(message, reply, push)` answers each command; `push` sends an event to the client. */
async function fakeDevTools(handle) {
  const received = [];
  const sockets = new Set();
  const disconnected = Promise.withResolvers();
  const server = createServer();
  let closing;
  server.on("upgrade", (request, socket) => {
    const accept = createHash("sha1").update(request.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sockets.add(socket);
    socket.on("close", () => { sockets.delete(socket); if (!sockets.size) disconnected.resolve(); });
    socket.on("error", () => {});
    const push = (event) => socket.write(textFrame(JSON.stringify(event)));
    let pending = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      const { messages, rest, closed } = readFrames(Buffer.concat([pending, chunk]));
      pending = rest;
      for (const text of messages) {
        const message = JSON.parse(text);
        received.push(message);
        handle(message, (result) => socket.write(textFrame(JSON.stringify({ id: message.id, ...result }))), push);
      }
      if (closed) socket.end(Buffer.from([0x88, 0]));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `ws://127.0.0.1:${server.address().port}/devtools/browser/fake`,
    received,
    disconnected: disconnected.promise,
    dropConnections: () => { for (const socket of sockets) socket.destroy(); },
    close() {
      return closing ??= (async () => {
        for (const socket of sockets) socket.destroy();
        await new Promise((resolve) => server.close(resolve));
      })();
    },
  };
}

async function withHarness(handle, options, run) {
  const devtools = await fakeDevTools(handle);
  const harness = await ChromeHarness.connect(devtools.url, options);
  try { await run(harness, devtools); }
  finally { await harness.close(); await devtools.close(); }
}

test("T405-FULL-11 owned close requests normal shutdown once and waits for the real process exit; closing refuses new commands and event waits", { timeout: 5_000 }, async t => {
  const requested = Promise.withResolvers();
  const devtools = await fakeDevTools((message, reply) => {
    assert.equal(message.method, "Browser.close");
    requested.resolve(reply);
  });
  t.after(() => devtools.close());
  await withFakeChrome("ready", async ({ directory, executable, report }) => {
    const harness = await ChromeHarness.start(directory, { executable });
    try {
      const { pid } = await report();
      let finished = false;
      const first = harness.close(), second = harness.close();
      first.then(() => { finished = true; }, () => { finished = true; });
      assert.equal(first, second);
      await assert.rejects(harness.command("AfterClosing"), /CDP connection closed before AfterClosing/);
      await assert.rejects(harness.event("AfterClosing"), /CDP connection closed before AfterClosing/);
      const reply = await Promise.race([requested.promise, first.then(() => assert.fail("close ended before requesting normal shutdown"))]);
      reply({ result: {} });
      assert.equal(finished, false, "the protocol request is not a process exit");
      assert.equal(alive(pid), true, "the controlled browser has not exited yet");
      // The stand-in exits only when this barrier opens, rather than when it received SIGTERM.
      process.kill(pid, "SIGUSR2");
      await first;
      assert.equal(alive(pid), false);
      assert.deepEqual((await report()).signals.map(item => item.signal), ["SIGUSR2"]);
      await harness.close();
      await devtools.disconnected;
      assert.deepEqual(devtools.received.map(item => item.method), ["Browser.close"]);
    } finally { await harness.close(); }
  }, devtools.url);
});

test("T405-FULL-11 a normal-close reply without process exit still uses the bounded real signal fallback", { timeout: 5_000 }, async t => {
  const devtools = await fakeDevTools((_message, reply) => reply({ result: {} }));
  t.after(() => devtools.close());
  await withFakeChrome("ignore-term", async ({ directory, executable, report }) => {
    const chrome = await launchHeadlessChrome({ executable, profileDirectory: join(directory, "profile") });
    const { pid } = await report(), started = Date.now();
    const first = chrome.close(), second = chrome.close();
    assert.equal(first, second);
    await first;
    assert.equal(alive(pid), false, "a successful protocol reply must not leave the browser alive");
    const signals = (await report()).signals;
    assert.equal(signals[0]?.signal, "SIGTERM");
    assert.ok(signals[0].at - started >= 350, "normal close is given its bounded exit window before SIGTERM");
    assert.ok(Date.now() - started < 3_000, "the original forced-exit budget stays bounded");
    await devtools.disconnected;
    assert.deepEqual(devtools.received.map(item => item.method), ["Browser.close"]);
  }, devtools.url);
});

test("T405-FULL-11 a rejected normal-close command releases its socket and terminates the owned process", { timeout: 5_000 }, async t => {
  const devtools = await fakeDevTools((_message, reply) => reply({ error: { code: -32601, message: "unavailable" } }));
  t.after(() => devtools.close());
  await withFakeChrome("ready", async ({ directory, executable, report }) => {
    const chrome = await launchHeadlessChrome({ executable, profileDirectory: join(directory, "profile") });
    const { pid } = await report();
    await chrome.close();
    assert.equal(alive(pid), false);
    assert.deepEqual((await report()).signals.map(item => item.signal), ["SIGTERM"]);
    await devtools.disconnected;
    await chrome.close();
    assert.deepEqual(devtools.received.map(item => item.method), ["Browser.close"]);
  }, devtools.url);
});

test("T405-FULL-11 a borrowed connection closes only itself and leaves the browser process and endpoint usable", { timeout: 5_000 }, async t => {
  const devtools = await fakeDevTools((_message, reply) => reply({ result: { available: true } }));
  t.after(() => devtools.close());
  await withFakeChrome("ready", async ({ directory, executable, report }) => {
    const chrome = await launchHeadlessChrome({ executable, profileDirectory: join(directory, "profile") });
    try {
      const { pid } = await report();
      const borrowed = await ChromeHarness.connect(chrome.debuggerUrl);
      await borrowed.close();
      assert.equal(alive(pid), true);
      assert.deepEqual((await report()).signals, []);
      const next = await ChromeHarness.connect(chrome.debuggerUrl);
      try { assert.deepEqual(await next.command("StillAvailable"), { available: true }); }
      finally { await next.close(); }
      assert.deepEqual(devtools.received.map(item => item.method), ["StillAvailable"]);
    } finally { await chrome.close(); }
  }, devtools.url);
});

test("a harness keeps Chrome's profile out of the directory under test, and removes it once Chrome is closed", { timeout: 10_000 }, async t => {
  const devtools = await fakeDevTools((_message, reply) => reply({ result: {} }));
  t.after(() => devtools.close());
  await withFakeChrome("ready", async ({ directory, executable }) => {
    const profiles = async () => (await readdir(tmpdir())).filter(name => name.startsWith(basename(directory) + "-chrome-"));
    const harness = await ChromeHarness.start(directory, { executable });
    try {
      assert.deepEqual([(await profiles()).length, (await readdir(directory)).filter(name => name.includes("chrome-profile"))], [1, []]);
    } finally { await harness.close(); }
    assert.deepEqual(await profiles(), []);
  }, devtools.url);
});

test("T405-FULL-11 failure to connect after launch still waits for the owned process to exit", { timeout: 5_000 }, async () => {
  await withFakeChrome("ready", async ({ directory, executable, report }) => {
    await assert.rejects(ChromeHarness.start(directory, { executable }), /CDP connection failed/);
    const { pid, signals } = await report();
    assert.equal(alive(pid), false);
    assert.deepEqual(signals.map(item => item.signal), ["SIGTERM"]);
  });
});

/**
 * Delays handing back the first `Profiler.stop` result, modelling a slow read of the sample. `run` gets `read`: `began`
 * resolves when that read starts, `over` turns true when it hands the sample back, `disconnects` counts the
 * `Session.disconnect()` calls made while `run` is going.
 */
async function withDelayedProfileStop(delayMs, run) {
  const original = Session.prototype.post, originalDisconnect = Session.prototype.disconnect;
  let delayed = false, begin;
  const read = { began: new Promise((resolve) => { begin = resolve; }), over: false, disconnects: 0 };
  Session.prototype.post = async function post(...args) {
    const result = await original.apply(this, args);
    if (args[0] === "Profiler.stop" && !delayed) {
      delayed = true;
      begin();
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      read.over = true;
    }
    return result;
  };
  Session.prototype.disconnect = function disconnect(...args) {
    read.disconnects += 1;
    return originalDisconnect.apply(this, args);
  };
  try { await run(read); } finally { Session.prototype.post = original; Session.prototype.disconnect = originalDisconnect; }
}

/** Holds the first `Profiler.stop` back until the test releases it, modelling a read whose request never answers. */
async function withHungProfileStop(run) {
  const original = Session.prototype.post;
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let hung = false;
  Session.prototype.post = async function post(...args) {
    if (args[0] === "Profiler.stop" && !hung) { hung = true; await held; }
    return original.apply(this, args);
  };
  try { return await run(() => release()); } finally { Session.prototype.post = original; }
}

/** What `promise` settles with, or "hung" when it has not settled after `ms`. */
async function settledOrHung(promise, ms) {
  let timer;
  const hung = new Promise((resolve) => { timer = setTimeout(() => resolve("hung"), ms); });
  try { return await Promise.race([promise, hung]); } finally { clearTimeout(timer); }
}

test("a command resolves with the result and an error reply rejects with the protocol error", async () => {
  await withHarness((message, reply) => {
    if (message.method === "Good") reply({ result: { value: 7 } });
    else reply({ error: { code: -32000, message: "no such thing" } });
  }, {}, async (harness, devtools) => {
    assert.deepEqual(await harness.command("Good", { a: 1 }, "session-1"), { value: 7 });
    assert.deepEqual(devtools.received[0], { id: 1, method: "Good", params: { a: 1 }, sessionId: "session-1" });
    await assert.rejects(harness.command("Bad"), /no such thing/);
  });
});

test("a command that gets no reply times out at the given limit and the error names the expression", async () => {
  await withHarness(() => {}, { commandTimeoutMs: 5_000 }, async (harness) => {
    const started = Date.now();
    await assert.rejects(harness.command("Runtime.evaluate", { expression: "document.title + ' ' + 'x'.repeat(10)" }, undefined, 150),
      /CDP timeout: Runtime\.evaluate · document\.title/);
    assert.ok(Date.now() - started < 2_000);
    // Without an expression, keep the method, measured elapsed time, exact limit and caller; a long expression is cut.
    await assert.rejects(harness.command("Browser.getVersion", {}, undefined, 50), (error) => {
      assert.match(error.message, /^CDP timeout: Browser\.getVersion \(elapsed \d+ms; limit 50ms\)$/);
      assert.deepEqual(Object.keys(error.cause).sort(), ["eventLoopActiveMs", "eventLoopIdleMs", "nodeCpuMs"]);
      assert.ok(Object.values(error.cause).every(value => Number.isFinite(value) && value >= 0));
      assert.match(error.stack, /browser\.test\.mjs:\d+:\d+/);
      return true;
    });
    await assert.rejects(harness.command("Runtime.evaluate", { expression: "y".repeat(1000) }, undefined, 50), (error) => error.message.length < 400);
  });
});

test("a reply that arrived before its timer still wins, even when the timer runs first (RAC-1450)", async () => {
  await withHarness((message, reply) => {
    if (message.method !== "Slow") { reply({ result: {} }); return; }
    // Put the reply on the wire first, then block this thread past the command's limit: by the time the event loop
    // comes back the timer is overdue while the reply is already in the socket, so the timer must not decide the outcome.
    reply({ result: { value: 42 } });
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
  }, {}, async (harness) => {
    assert.deepEqual(await harness.command("Slow", {}, undefined, 50), { value: 42 });
    // The deferred timer decision does not reject anything after the reply settled the command.
    assert.deepEqual(await harness.command("After", {}, undefined, 500), {});
  });
});

test("a timed-out command carries how much Chrome said while it waited (RAC-1451)", async () => {
  await withHarness((message, reply, push) => {
    if (message.method !== "Quiet") { reply({ result: {} }); return; }
    for (let index = 0; index < 200; index++) push({ method: "Page.frameNavigated", params: { frame: { id: String(index) } } });
  }, {}, async (harness) => {
    await assert.rejects(harness.command("Quiet", {}, undefined, 120), (error) => {
      assert.match(error.message, /^CDP timeout: Quiet \(elapsed \d+ms; limit 120ms\)$/);
      assert.deepEqual(Object.keys(error.cause).sort(), ["eventLoopActiveMs", "eventLoopIdleMs", "nodeCpuMs"]);
      const diagnostics = error.diagnostics;
      assert.ok(diagnostics, "a timeout error carries diagnostics");
      assert.ok(diagnostics.chromeMessages >= 200, `saw ${diagnostics.chromeMessages} messages`);
      assert.equal(diagnostics.chromeTopMethods[0].method, "Page.frameNavigated");
      assert.ok(diagnostics.chromeTopMethods[0].count >= 200);
      return true;
    });
  });
});

test("a timed-out command profiles what kept Node busy, without the script URL's query string (RAC-1451)", async () => {
  const sentinel = "SENTINEL-T036";
  // The busy function lives in a script whose sourceURL carries a query string: the profile sees it, the error must not.
  const busy = vm.runInThisContext(`(function cdpSentinelBusyWork() {
    const until = Date.now() + 200;
    let sum = 0;
    while (Date.now() < until) sum += Math.sqrt(sum + 1);
    return sum;
  })
  //# sourceURL=/tmp/t036-sentinel.js?token=${sentinel}`);

  await withHarness(() => {}, { profileTimeouts: true }, async (harness) => {
    const command = harness.command("Busy", {}, undefined, 120);
    const observed = command.then(
      () => { throw new Error("the busy command resolved, but nothing answers it"); },
      (error) => error,
    );
    busy(); // keep the main thread working inside the command's window, past the 120 ms limit
    const error = await observed;
    assert.match(error.message, /^CDP timeout: Busy \(elapsed \d+ms; limit 120ms\)$/);
    const diagnostics = error.diagnostics;
    assert.ok(diagnostics, "a timeout error carries diagnostics");
    assert.ok(Array.isArray(diagnostics.nodeSelfTime), "the profile is in the diagnostics");
    assert.equal(diagnostics.nodeSelfTimeComplete, true);
    assert.ok(
      diagnostics.nodeSelfTime.some(({ functionName }) => functionName === "cdpSentinelBusyWork"),
      `the busy function is listed: ${JSON.stringify(diagnostics.nodeSelfTime)}`,
    );
    const dumped = JSON.stringify({ message: error.message, cause: error.cause, diagnostics });
    assert.ok(!dumped.includes(sentinel), "the script URL's query string is not copied into the error");
  });
});

test("a slow profile read cannot postpone the timeout past its grace, and elapsed says how long it waited (RAC-1452)", async () => {
  await withDelayedProfileStop(400, async () => {
    await withHarness(() => {}, { profileTimeouts: true }, async (harness) => {
      const started = performance.now();
      // RAC-1452: with `profileTimeouts` on the rejection still lands between the limit and limit + 250 ms, even when the
      // bounded profile read is slower than its grace. Same clock as the harness, so `elapsed` can be held to the wait.
      await assert.rejects(harness.command("Never", {}, undefined, 100), (error) => {
        const settledAfter = performance.now() - started;
        assert.ok(settledAfter >= 100 && settledAfter <= 350, `settled after ${settledAfter.toFixed(1)}ms, outside limit..limit + 250`);
        const stated = Number(/\(elapsed (\d+)ms; limit 100ms\)/.exec(error.message)?.[1]);
        assert.ok(stated >= 140, `elapsed ${stated}ms includes the profile wait`);
        assert.ok(stated <= settledAfter, `elapsed ${stated}ms claims more than the ${settledAfter.toFixed(1)}ms the caller waited`);
        assert.ok(error.diagnostics, "Chrome counters still ride along without the profile");
        assert.deepEqual(error.diagnostics.nodeSelfTime, [], "no samples without a profile");
        assert.equal(error.diagnostics.nodeSelfTimeComplete, false, "an unread profile does not claim coverage");
        assert.ok(error.diagnostics.profileReadMs >= 140, `profileReadMs ${error.diagnostics.profileReadMs} says how long the read held the rejection`);
        assert.ok(error.diagnostics.profileReadMs <= settledAfter, "the bounded read cannot outlast the settlement");
        return true;
      });
    });
  });
});

test("a timeout's elapsed is the whole milliseconds the command waited, rounded down, never more (RAC-1674)", async () => {
  // merge_group run 40790882078 (#1415): RAC-1452 read "elapsed 250ms" against the 249 ms its caller had waited, because
  // the harness rounded to the nearest millisecond. Here the command starts on a whole millisecond and every later
  // reading is 0.6 ms past one, so rounding would claim a millisecond the command never waited.
  await withHarness(() => {}, {}, async (harness) => {
    const real = performance.now.bind(performance), readings = [];
    performance.now = () => {
      const reading = Math.floor(real()) + (readings.length === 0 ? 0 : 0.6);
      readings.push(reading);
      return reading;
    };
    try {
      await assert.rejects(harness.command("Never", {}, undefined, 50), (error) => {
        const stated = Number(/\(elapsed (\d+)ms; limit 50ms\)/.exec(error.message)?.[1]);
        const waited = readings.at(-1) - readings[0];
        assert.equal(stated, Math.floor(waited), `elapsed ${stated}ms for ${waited.toFixed(1)}ms measured`);
        return true;
      });
    } finally {
      delete performance.now;
    }
  });
});

test("a close during the bounded profile read ends the profiler's session without waiting for the read, and the timed-out command still rejects (RAC-1829)", async () => {
  await withDelayedProfileStop(400, async (read) => {
    const devtools = await fakeDevTools(() => {});
    const harness = await ChromeHarness.connect(devtools.url, { profileTimeouts: true });
    try {
      const command = harness.command("Never", {}, undefined, 100).then(
        () => { throw new Error("a timed-out command must not resolve"); },
        (rejection) => rejection,
      );
      // The timeout is decided and the read has just started: 400 ms from handing back its sample, 150 ms from its grace.
      // The wait is on the read starting, not on a clock, and only microtasks run between that and the close below, so
      // this is a close during the read however slow the machine is.
      assert.equal(await settledOrHung(read.began.then(() => "began"), 2_000), "began", "the profile read never started");
      assert.equal(read.over, false, "the read was over before the close");
      await harness.close();
      assert.equal(read.over, false, "close() waited for the read to hand back its sample");
      assert.equal(read.disconnects, 1, "close() left the profiler's session connected");
      const error = await settledOrHung(command, 2_000);
      assert.notEqual(error, "hung", "the timed-out command never rejected after the close");
      assert.match(error.message, /^CDP timeout: Never \(elapsed \d+ms; limit 100ms\)$/);
      assert.deepEqual(error.diagnostics.nodeSelfTime, []);
      assert.equal(error.diagnostics.nodeSelfTimeComplete, false);
    } finally {
      await devtools.close();
    }
  });
});

test("a close finishes while a diagnostic read waits for an inspector answer that never comes (RAC-1452)", async () => {
  await withHungProfileStop(async (release) => {
    const devtools = await fakeDevTools(() => {});
    const harness = await ChromeHarness.connect(devtools.url, { profileTimeouts: true });
    try {
      const command = harness.command("Never", {}, undefined, 60);
      const error = await command.then(
        () => { throw new Error("a timed-out command must not resolve"); },
        (rejection) => rejection,
      );
      assert.match(error.message, /^CDP timeout: Never \(elapsed \d+ms; limit 60ms\)$/);
      // The command has already rejected through the bounded read; close() must not wait for the inspector answer
      // that the fake never sends.
      const started = Date.now();
      const outcome = await Promise.race([
        harness.close().then(() => "closed"),
        new Promise((resolve) => setTimeout(() => resolve("hung"), 2_000)),
      ]);
      assert.equal(outcome, "closed", `close() waited ${Date.now() - started}ms behind the hung diagnostic read`);
    } finally {
      release();
      await devtools.close();
    }
  });
});

test("a profile read queued behind another times its window against the segment it was taken from (RAC-1451, RAC-1830)", async () => {
  await withDelayedProfileStop(75, async () => {
    await withHarness(() => {}, { profileTimeouts: true }, async (harness) => {
      // Both timeouts are decided in the same check-phase turn, so the second read is asked for while the first, held
      // 75 ms of its 150 ms grace, has not yet restarted the segment: 75 ms to spare either way, and no sleep between
      // the commands for a slow machine to stretch.
      const first = harness.command("FirstSlow", {}, undefined, 30).catch((error) => error);
      const second = harness.command("SecondSlow", {}, undefined, 30).catch((error) => error);
      const [firstError, secondError] = await Promise.all([first, second]);
      assert.ok(firstError.diagnostics.profileReadMs >= 50, `the first read was held ${firstError.diagnostics.profileReadMs}ms, not the 75 ms the test needs`);
      assert.equal(firstError.diagnostics.nodeSelfTimeComplete, true);
      assert.equal(secondError.diagnostics.nodeSelfTimeComplete, false,
        "the second window started before the segment its profile came from");
    });
  });
});

test("a timeout is still a timeout: the limit, the message and the requests do not change (RAC-1452)", async () => {
  // A reply that arrives after the limit is dropped: the timeout already happened and its error does not change.
  await withHarness((message, reply) => {
    if (message.method === "Never") {
      setTimeout(() => reply({ result: { late: true } }), 250);
      return;
    }
    reply({ result: {} });
  }, {}, async (harness, devtools) => {
    assert.equal(harness.commandTimeoutMs, 20_000);
    await harness.command("Ping");
    // The limit is not a number of milliseconds on `performance.now()`: Node counts a timer on its own whole-millisecond loop
    // clock, and a correct 120 ms timer has settled the command 118.7 ms after this clock said it began (merge_group run
    // 40850221824). What the limit promises is that the command gets the timer the caller asked for, and Node answers that
    // exactly: timers of one duration share a list and fire in the order they were armed. A plain 120 ms timer armed just
    // before the command has therefore fired by the time the command's own 120 ms timer has run and settled it; a shorter
    // command timer lands in an earlier list and can settle first. Arm the reference before the command, never after it.
    const started = performance.now();
    let referenceFired = false;
    const reference = setTimeout(() => { referenceFired = true; }, 120);
    await assert.rejects(harness.command("Never", {}, undefined, 120), (error) => {
      assert.match(error.message, /^CDP timeout: Never \(elapsed \d+ms; limit 120ms\)$/);
      return true;
    });
    const elapsed = performance.now() - started;
    clearTimeout(reference);
    assert.ok(referenceFired, `timed out after ${elapsed.toFixed(1)}ms, before a plain 120 ms timer armed just ahead of it had fired`);
    assert.ok(elapsed <= 370, `failed after ${elapsed.toFixed(1)}ms`);
    // The late reply settles nothing: the command after it still works, and the timeout added no requests.
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(await harness.command("Ping"), {});
    assert.equal(devtools.received.length, 3, "only the three commands were sent to Chrome: the timeout adds no requests");
  });

  // An unexpected disconnect fails the commands in flight the way it does today.
  await withHarness((message, reply) => {
    if (message.method !== "Hang") reply({ result: {} });
  }, {}, async (harness, devtools) => {
    await harness.command("Ping");
    const pending = harness.command("Hang", {}, undefined, 5_000);
    await new Promise((resolve) => setTimeout(resolve, 20));
    devtools.dropConnections();
    await assert.rejects(pending, /CDP connection closed/);
  });

  // Calling close() after the limit passed but before the deferred decision runs drops the command: it is not settled.
  await withHarness(() => {}, {}, async (harness) => {
    let outcome = "pending";
    const command = harness.command("Never", {}, undefined, 50);
    const settled = command.then(() => { outcome = "resolved"; }, () => { outcome = "rejected"; });
    // Hold the loop until both 50 ms timers are due in one timers pass: the command's timer (registered first) yields
    // to the check phase, then close() runs in the same timers pass and clears pending before that phase.
    const hold = new Promise((resolve) => setTimeout(() => {
      const until = Date.now() + 40;
      while (Date.now() < until) { /* hold the timers pass until both timers are due together */ }
      resolve();
    }, 30));
    const closed = new Promise((resolve) => {
      setTimeout(() => { resolve(harness.close().then(() => "closed", () => "closed")); }, 50);
    });
    await hold;
    const raced = await Promise.race([
      settled.then(() => outcome),
      closed,
      new Promise((resolve) => setTimeout(() => resolve("pending"), 500)),
    ]);
    assert.equal(raced, "closed", "close() ran before the command settled");
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(outcome, "pending", "close() drops pending work without settling it");
  });
});

test("the default command limit comes from the options", async () => {
  await withHarness(() => {}, { commandTimeoutMs: 120 }, async (harness) => {
    const started = Date.now();
    await assert.rejects(harness.command("Never"), /CDP timeout: Never/);
    assert.ok(Date.now() - started < 2_000);
  });
});

test("on() keeps seeing events until it is switched off, and event() resolves once for the first match", async () => {
  await withHarness((message, reply, push) => {
    if (message.method === "Burst") {
      push({ method: "Page.tick", params: { n: 1 }, sessionId: "s" });
      push({ method: "Page.tick", params: { n: 2 } });
      push({ method: "Page.tick", params: { n: 3 } });
    }
    reply({ result: {} });
  }, {}, async (harness) => {
    const seen = [];
    const off = harness.on("Page.tick", (params, sessionId) => seen.push([params.n, sessionId]));
    const second = harness.event("Page.tick", (params) => params.n === 2);
    await harness.command("Burst");
    assert.deepEqual(await second, { n: 2 });
    assert.deepEqual(seen, [[1, "s"], [2, undefined], [3, undefined]]);
    off();
    await harness.command("Burst");
    assert.equal(seen.length, 3);
  });
});

test("shared CDP waits for the matching page even when another navigation finishes first", async () => {
  await withHarness((message, reply, push) => {
    if (message.method === "Target.attachToTarget") return reply({ result: { sessionId: "session-" + message.params.targetId } });
    if (message.method === "Page.navigate") {
      push({ method: "Page.loadEventFired", params: { timestamp: message.params.url.endsWith("b") ? 1 : 2 }, sessionId: message.sessionId });
    }
    reply({ result: {} });
  }, {}, async (harness) => {
    const a = await harness.page("a"), b = await harness.page("b");
    const loaded = (page) => harness.event("Page.loadEventFired", (_, session) => session === page.sessionId, 2_000);
    const first = loaded(a), second = loaded(b);
    await b.command("Page.navigate", { url: "about:b" });
    assert.deepEqual(await second, { timestamp: 1 });
    await a.command("Page.navigate", { url: "about:a" });
    assert.deepEqual(await first, { timestamp: 2 });
  });
});

test("event() rejects at its own limit and stops listening", async () => {
  await withHarness((message, reply) => reply({ result: {} }), {}, async (harness) => {
    const started = Date.now();
    await assert.rejects(harness.event("Page.never", () => true, 120), /CDP event timeout: Page\.never/);
    assert.ok(Date.now() - started < 2_000);
  });
});

test("a connection that drops fails what is waiting at once, and closing on purpose settles nothing", async () => {
  const devtools = await fakeDevTools(() => {});
  const harness = await ChromeHarness.connect(devtools.url, { commandTimeoutMs: 30_000 });
  try {
    const command = harness.command("Slow");
    const event = harness.event("Page.never", () => true, 30_000);
    const outcomes = Promise.allSettled([command, event]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    devtools.dropConnections();
    const [first, second] = await outcomes;
    assert.match(String(first.reason), /CDP connection closed/);
    assert.match(String(second.reason), /CDP connection closed/);
    await assert.rejects(harness.command("After"), /CDP connection closed/);
  } finally { await harness.close(); await devtools.close(); }
  // A command left waiting when the test ends is dropped without a late rejection.
  const quiet = await fakeDevTools(() => {});
  const other = await ChromeHarness.connect(quiet.url, { commandTimeoutMs: 100 });
  const left = other.command("Left");
  let settled = false;
  left.then(() => { settled = true; }, () => { settled = true; });
  await other.close();
  await new Promise((resolve) => setTimeout(resolve, 250));
  await quiet.close();
  assert.equal(settled, false);
});

/** Runs the script `ChromePage.wait` sends with `document` as the test describes it, like the page would. */
function pageRuntime(document, globals = {}, { persistent = false } = {}) {
  // A persistent page keeps its globals between evaluations, as a real page does (the click's press recorder lives there).
  const shared = persistent ? vm.createContext({ document, Date, setTimeout, Promise, Error, String, ...globals }) : undefined;
  return async (expression) => {
    const context = shared ?? vm.createContext({ document, Date, setTimeout, Promise, Error, String, ...globals });
    try { return { result: { result: { value: await vm.runInContext(expression, context) } } }; }
    catch (error) {
      return { result: { result: { type: "object" }, exceptionDetails: { text: "Uncaught (in promise)", exception: { description: String(error.stack || error) } } } };
    }
  };
}

test("page.wait polls in the page, and a timeout names the expression and appends the describe text", async () => {
  const document = { state: "loading" };
  const run = pageRuntime(document);
  await withHarness((message, reply) => {
    if (message.method === "Target.createTarget") reply({ result: { targetId: "target-1" } });
    else if (message.method === "Target.attachToTarget") reply({ result: { sessionId: "session-1" } });
    else if (message.method === "Runtime.evaluate") void run(message.params.expression).then(reply);
    else reply({ result: {} });
  }, {}, async (harness, devtools) => {
    const page = await harness.page();
    assert.equal(page.sessionId, "session-1");
    assert.equal(page.targetId, "target-1");
    const sentSession = () => devtools.received.at(-1).sessionId;
    setTimeout(() => { document.state = "ready"; }, 80);
    await page.wait("document.state === 'ready'", { timeoutMs: 2_000, pollMs: 10 });
    assert.equal(sentSession(), "session-1");
    // The describe text of the call wins over the harness default; both are page expressions.
    await assert.rejects(page.wait("document.state === 'never'", { timeoutMs: 100, pollMs: 10, describe: "'state=' + document.state" }),
      /DOM timeout: document\.state === 'never'; state=ready/);
    // Without any describe text the message ends at the expression.
    await assert.rejects(page.wait("document.state === 'never'", { timeoutMs: 100, pollMs: 10 }),
      (error) => /DOM timeout: document\.state === 'never'/.test(error.message) && !/DOM timeout: document\.state === 'never';/.test(error.message));
  });
});

test("the harness-wide describe text is appended unless the call gives its own, and a describe that throws is reported", async () => {
  const document = { status: "building" };
  const run = pageRuntime(document);
  await withHarness((message, reply) => {
    if (message.method === "Target.attachToTarget") reply({ result: { sessionId: "s" } });
    else if (message.method === "Runtime.evaluate") void run(message.params.expression).then(reply);
    else reply({ result: {} });
  }, { describe: "'status=' + document.status" }, async (harness) => {
    const page = await harness.page("existing-target");
    assert.equal(page.targetId, "existing-target");
    await assert.rejects(page.wait("false", { timeoutMs: 60, pollMs: 10 }), /DOM timeout: false; status=building/);
    await assert.rejects(page.wait("false", { timeoutMs: 60, pollMs: 10, describe: "document.missing.deep" }), /DOM timeout: false; describe failed: /);
  });
});

test("a wait longer than the command limit still gets the time it asked for", async () => {
  await withHarness((message, reply) => {
    if (message.method === "Target.attachToTarget") reply({ result: { sessionId: "s" } });
    else if (message.method === "Runtime.evaluate") setTimeout(() => reply({ result: { result: { value: true } } }), 250);
    else reply({ result: {} });
  }, { commandTimeoutMs: 100 }, async (harness) => {
    const page = await harness.page("t");
    // The evaluation takes 250 ms; the 100 ms command limit would reject it, the wait's own limit (plus margin) must not.
    await page.wait("true", { timeoutMs: 1_000 });
  });
});

test("click and fill wait like a person for the element to be there, enabled and on top, then name what still blocks it", async () => {
  // A field that is first missing, then disabled while the page is busy, then usable (the Auth phone editor's 更换号码 does this).
  const field = { disabled: true, value: "old title", scrollIntoView() {}, getBoundingClientRect: () => ({ x: 10, y: 20, width: 100, height: 30 }), contains: (node) => node === field };
  let selected = false;
  let shown = null, onTop = field;
  const document = { querySelector: () => shown, elementFromPoint: () => onTop };
  const run = pageRuntime(document, { window: { addEventListener() {}, removeEventListener() {} }, requestAnimationFrame: (callback) => setTimeout(callback, 1) });
  const mouse = [], typed = [];
  await withHarness((message, reply) => {
    if (message.method === "Target.attachToTarget") reply({ result: { sessionId: "s" } });
    else if (message.method === "Runtime.evaluate") void run(message.params.expression).then(reply);
    else {
      if (message.method === "Input.dispatchMouseEvent") mouse.push([message.params.type, message.params.x, message.params.y]);
      if (message.method === "Input.dispatchKeyEvent" && message.params.commands?.includes("selectAll")) selected = true;
      if (message.method === "Input.insertText") {
        typed.push(message.params.text);
        field.value = (selected ? "" : field.value) + message.params.text;
        selected = false;
      }
      reply({ result: {} });
    }
  }, {}, async (harness) => {
    const page = await harness.page("t");
    setTimeout(() => { shown = field; }, 40);
    setTimeout(() => { field.disabled = false; }, 140);
    await page.fill("#field", "13800000888", { timeoutMs: 2_000 });
    assert.deepEqual(mouse, [["mousePressed", 60, 35], ["mouseReleased", 60, 35]]);
    assert.deepEqual(typed, ["13800000888"]);
    assert.equal(field.value, "13800000888", "fill replaces the previous value");
    // Still blocked when the time is up: the error says why, as before.
    field.disabled = true;
    await assert.rejects(page.click("#field", { timeoutMs: 80 }), /Unavailable #field/);
    field.disabled = false;
    onTop = {};
    await assert.rejects(page.click("#field", { timeoutMs: 80 }), /Covered #field/);
    shown = null;
    await assert.rejects(page.click("#field", { timeoutMs: 80 }), /Missing #field/);
    assert.equal(mouse.length, 2, "a blocked click sends no mouse events");
  });
});

test("click measures again when the target moved before the press, names what is there when it keeps moving, and holds back a press that reached something else and presses again; a scale-in, a re-render and a page change are not misses", async () => {
  // A row that slides down 51px between measuring and pressing (AUT-06 on a loaded runner), then one that never stops moving.
  let rects = [];
  const at = (y) => ({ x: 10, y, width: 100, height: 30 });
  const button = { disabled: false, isConnected: true, scrollIntoView() {}, getBoundingClientRect: () => (rects.length > 1 ? rects.shift() : rects[0]), contains: (node) => node === button };
  const toast = { tagName: "DIV", id: "", className: "toast is-shown", outerHTML: '<div class="toast is-shown">Saved</div>', closest: () => null };
  // What each press reaches, in turn (the last one stays); and for each press, whether the page received it.
  let reaches = [button];
  const presses = [];
  const listeners = new Map();
  const recording = () => [...listeners.values()].reduce((count, set) => count + set.size, 0);
  const fire = (type, target) => {
    const event = { isTrusted: true, target, held: false, preventDefault() { this.held = true; }, stopImmediatePropagation() {} };
    for (const listener of listeners.get(type) ?? []) listener(event);
    return event.held;
  };
  const document = { querySelector: () => button, elementFromPoint: () => button };
  const window = { addEventListener: (type, listener) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(listener); },
    removeEventListener: (type, listener) => listeners.get(type)?.delete(listener) };
  const run = pageRuntime(document, { window, requestAnimationFrame: (callback) => setTimeout(callback, 1) }, { persistent: true });
  const mouse = [];
  let contextLost = false;
  await withHarness((message, reply) => {
    if (message.method === "Target.attachToTarget") reply({ result: { sessionId: "s" } });
    else if (message.method === "Runtime.evaluate" && contextLost && message.params.expression.includes("const press = globalThis.__testKitPress"))
      reply({ error: { code: -32000, message: "Execution context was destroyed." } });
    else if (message.method === "Runtime.evaluate") void run(message.params.expression).then(reply);
    else {
      if (message.method === "Input.dispatchMouseEvent") {
        mouse.push([message.params.type, message.params.x, message.params.y]);
        if (message.params.type === "mousePressed") {
          const to = reaches.length > 1 ? reaches.shift() : reaches[0], held = fire("pointerdown", to);
          // A held pointerdown sends no mousedown, as in the browser.
          presses.push({ to, received: held ? [] : ["pointerdown", ...(fire("mousedown", to) ? [] : ["mousedown"])] });
        } else {
          const press = presses.at(-1);
          for (const type of ["pointerup", "mouseup", "click"]) if (!fire(type, press.to)) press.received.push(type);
        }
      }
      reply({ result: {} });
    }
  }, {}, async (harness) => {
    const page = await harness.page("t");
    // Measured at 20, found at 71 right before pressing: measured again there, and pressed there.
    rects = [at(20), at(71), at(71)];
    await page.click("#save", { timeoutMs: 500 });
    assert.deepEqual(mouse, [["mousePressed", 60, 86], ["mouseReleased", 60, 86]]);
    assert.deepEqual(presses.map((press) => press.received), [["pointerdown", "mousedown", "pointerup", "mouseup", "click"]]);
    assert.equal(recording(), 0, "the press recorder is removed after the press");
    // Moving on every look: no press at all, and the error says where it went.
    let y = 20;
    rects = []; button.getBoundingClientRect = () => at(y += 51);
    await assert.rejects(page.click("#save", { timeoutMs: 500 }), /Click target #save kept moving away from where it was measured: the target moved from 10,(\d+),100,30 to 10,\d+,100,30/);
    assert.equal(mouse.length, 2, "a target that keeps moving gets no mouse events");
    // In place at the check, but the page moved before the press arrived and a toast took the point: that press is held back whole,
    // nothing there receives it, and the target is pressed on the next try.
    button.getBoundingClientRect = () => at(20);
    mouse.length = 0; presses.length = 0;
    reaches = [toast, button];
    await page.click("#save", { timeoutMs: 500 });
    assert.deepEqual(mouse.map(([type]) => type), ["mousePressed", "mouseReleased", "mousePressed", "mouseReleased"]);
    assert.deepEqual(presses.map((press) => [press.to, press.received.length]), [[toast, 0], [button, 5]]);
    assert.equal(recording(), 0);
    // A toast that stays: every press is held back, and the last try names it.
    mouse.length = 0; presses.length = 0;
    reaches = [toast];
    await assert.rejects(page.click("#save", { timeoutMs: 500 }), /Click on #save at \(60, 35\) landed on div\.toast\.is-shown <div class="toast is-shown">Saved<\/div>/);
    assert.equal(presses.length, PRESS_ATTEMPTS);
    assert.ok(presses.every((press) => !press.received.length), "a press that reached something else did nothing there");
    assert.equal(recording(), 0);
    // Another element matching the selector while the target is still there is a miss too.
    const twin = { ...toast, className: "save twin", outerHTML: '<button class="save twin"></button>', closest: () => twin };
    reaches = [twin];
    await assert.rejects(page.click("#save", { timeoutMs: 500 }), /landed on div\.save\.twin/);
    // The target re-rendered between the check and the press: what replaced it counts.
    button.isConnected = false;
    presses.length = 0;
    await page.click("#save", { timeoutMs: 500 });
    assert.equal(presses.length, 1);
    button.isConnected = true;
    // Scaling in about the same centre is not moving: pressed at once.
    mouse.length = 0;
    rects = [at(20), { x: 15, y: 22, width: 90, height: 26 }];
    reaches = [button];
    await page.click("#save", { timeoutMs: 500 });
    assert.deepEqual(mouse, [["mousePressed", 60, 35], ["mouseReleased", 60, 35]]);
    // The press opened another page before the landing was read: nothing was recorded there, as for a press into a frame.
    contextLost = true;
    await page.click("#save", { timeoutMs: 500 });
    contextLost = false;
  });
});

test("an evaluation that throws in the page fails with the exception details", async () => {
  await withHarness((message, reply) => {
    if (message.method === "Target.attachToTarget") reply({ result: { sessionId: "s" } });
    else reply({ result: { result: {}, exceptionDetails: { text: "Uncaught", exception: { description: "ReferenceError: nope" } } } });
  }, {}, async (harness) => {
    const page = await harness.page("t");
    await assert.rejects(page.evaluate("nope"), /ReferenceError: nope/);
  });
});
