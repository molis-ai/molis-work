import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { readWorkbenchText } from "../apps/local-host/dist/ui-error-words.js";
import { runWithLocale } from "../apps/local-host/dist/web-locale.js";
import { createPeriodicTasks } from "@molis-ai/molis-work-app-local-host";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";

// W4-09 (roadmap §4.11): the Host's periodic tasks are registered in one place, shown in 设置 › 诊断, and gone when the server stops.

test("a failed task keeps its arguments and uses the reader’s language until the next successful run", async () => {
  const tasks = createPeriodicTasks();
  const name = "Draft  版";
  let failed = true;
  try {
    tasks.every({ id: "pending", title: { key: "workbench.periodic-tasks.project-schedules" }, owner: "test", intervalMs: 60_000, run() {
      if (failed) throw new ActionError("test.pending", "Private diagnostic", {
        text_key: "workbench.project-settings.unavailable", text_args: { name },
      });
    } });
    tasks.wake();
    for (const locale of ["zh", "en", "ja"] as const) {
      assert.equal(runWithLocale(locale, () => tasks.list()[0]!.last_error),
        readWorkbenchText("workbench.project-settings.unavailable", locale, [{ name: "name", kind: "text", text: name }]));
    }
    assert.equal(tasks.list()[0]!.runs, 1);
    failed = false;
    tasks.wake();
    await Promise.resolve();
    assert.equal(tasks.list()[0]!.runs, 2);
    assert.equal(tasks.list()[0]!.last_error, null);
  } finally { await tasks.stop(); }
});

/** Every interval created while `run` sets things up, and which of them are still running. */
function trackIntervals() {
  const live = new Set<ReturnType<typeof setInterval>>();
  const [create, clear] = [globalThis.setInterval, globalThis.clearInterval];
  globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => { const timer = create(...args); live.add(timer); return timer; }) as typeof setInterval;
  globalThis.clearInterval = ((timer?: Parameters<typeof clearInterval>[0]) => { live.delete(timer as ReturnType<typeof setInterval>); clear(timer); }) as typeof clearInterval;
  return { live, restore: () => { globalThis.setInterval = create; globalThis.clearInterval = clear; } };
}

async function start(home: string) {
  const web = createMolisWorkWebServer({ homeDirectory: home, controlToken: "periodic-tasks-control-token-for-the-test", deletionSweepMs: 50 });
  await new Promise<void>(resolve => web.listen(0, "127.0.0.1", resolve));
  const address = web.address(); assert.ok(address && typeof address === "object");
  return { origin: `http://127.0.0.1:${address.port}`, close: () => new Promise<void>(resolve => web.close(() => resolve())) };
}

test("W4-09-01: 设置 › 诊断 lists the server's periodic tasks from their one registry, with how their last run went", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "periodic-tasks-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const web = await start(home);
  t.after(web.close);
  const section = async (locale = "zh") => {
    const html = await (await fetch(web.origin + "/settings/diagnostics", { headers: { cookie: `molis_work_locale=${locale}` } })).text();
    const found = html.match(/<section[^>]*data-periodic-tasks[^>]*>([\s\S]*?)<\/section><\/section>|<section[^>]*data-periodic-tasks[^>]*>[\s\S]*?(?=<section[^>]*aria-labelledby="launcher-title")/);
    assert.ok(found, "the diagnostics page has a 后台任务 section");
    return found[0];
  };
  const first = await section();
  const titles = ["workbench.periodic-tasks.project-schedules", "workbench.periodic-tasks.project-deletions", "workbench.periodic-tasks.computer-records"] as const;
  for (const key of titles) assert.ok(first.includes(readWorkbenchText(key, "zh")), key);
  // 104-2: each task's name is a key of the workbench's words, read in the page's language; none stays in the language it was written in.
  for (const locale of ["en", "ja"] as const) {
    const shown = await section(locale);
    for (const key of titles) assert.ok(shown.includes(readWorkbenchText(key, locale)), `${locale} ${key}`);
    for (const key of titles) assert.ok(!shown.includes(readWorkbenchText(key, "zh")), `${locale}: no Chinese name is left on the page (${key})`);
  }
  // Hardcoding remediation C2: new material for work in progress is looked for when a project's journal or library changes, not polled.
  assert.ok(!first.includes("为进行中的工作找新资料"), "no five-minute new-material poll");
  // Batch 108: reminders fall due in the due registry and wake only their plugin, so no task asks every plugin each minute.
  assert.ok(!first.includes("到期提醒"), "no minute-by-minute reminder poll");
  assert.match(first, /每 30 秒/);
  assert.match(first, /每小时/);
  // The leftover-deletion sweep runs every 50 ms here: its row turns from waiting to a finished run.
  const deadline = Date.now() + 10_000;
  let row = "";
  while (Date.now() < deadline) {
    row = (await section()).split(readWorkbenchText("workbench.periodic-tasks.project-deletions", "zh"))[1]!.split('data-slot="setting-row"')[0]!;
    if (row.includes("上次 ")) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.match(row, /上次 \d\d:\d\d/);
  assert.match(row, /settings-state--success/);
});

test("W4-09-02: starting and stopping the server again and again leaves no interval running", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "periodic-tasks-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  for (let round = 0; round < 3; round++) {
    const intervals = trackIntervals();
    let web: Awaited<ReturnType<typeof start>>;
    try {
      web = await start(home);
      await fetch(web.origin + "/settings/diagnostics");
      assert.ok(intervals.live.size >= 5, `round ${round}: the server's tasks are running (${intervals.live.size})`);
      await web.close();
      // Closing hands the shutdown to the next turns of the event loop.
      for (let wait = 0; wait < 50 && intervals.live.size; wait++) await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(intervals.live.size, 0, `round ${round}: every interval the server started is cleared when it stops`);
    } finally { intervals.restore(); }
  }
});

test("P1-33 localhost-07 C-09: PeriodicTask.run receives an AbortSignal that aborts on stop() and on individual task removal", async () => {
  const periodic = createPeriodicTasks();
  let startedA!: () => void;
  const runAStarted = new Promise<void>(resolve => { startedA = resolve; });
  let signalA: AbortSignal | undefined;
  let errorCountA = 0;

  let startedB!: () => void;
  const runBStarted = new Promise<void>(resolve => { startedB = resolve; });
  let signalB: AbortSignal | undefined;
  let errorCountB = 0;

  const unsubscribeA = periodic.every({
    id: "task-a",
    title: { key: "workbench.periodic-tasks.project-schedules" },
    owner: "test",
    intervalMs: 60_000,
    run(signal) {
      signalA = signal;
      startedA();
      return new Promise<void>((_resolve, reject) => {
        if (signal.aborted) { reject(signal.reason); return; }
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    },
    onError() { errorCountA += 1; },
  });
  periodic.every({
    id: "task-b",
    title: { key: "workbench.periodic-tasks.project-schedules" },
    owner: "test",
    intervalMs: 60_000,
    run(signal) {
      signalB = signal;
      startedB();
      return new Promise<void>((_resolve, reject) => {
        if (signal.aborted) { reject(signal.reason); return; }
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    },
    onError() { errorCountB += 1; },
  });

  periodic.wake();
  await Promise.all([runAStarted, runBStarted]);
  assert.ok(signalA && !signalA.aborted, "task A starts with an active AbortSignal");
  assert.ok(signalB && !signalB.aborted, "task B starts with an active AbortSignal");

  // Removing task A aborts only task A without affecting task B.
  unsubscribeA();
  assert.equal(signalA.aborted, true, "removing task A aborts its in-flight run");
  assert.equal(signalB.aborted, false, "sibling task B remains active");

  // Stopping the registry aborts task B so stop() resolves promptly instead of hanging.
  await periodic.stop();
  assert.equal(signalB.aborted, true, "stop() aborts in-flight task B");
  assert.equal(errorCountA, 0, "aborting on task removal does not report spurious onError");
  assert.equal(errorCountB, 0, "aborting on stop() does not report spurious onError");
});

test("stop drains removed runs and an old unsubscribe cannot stop a replacement", async () => {
  const periodic = createPeriodicTasks(), cleanup = Promise.withResolvers<void>();
  const task = { id: "index", title: { key: "workbench.periodic-tasks.project-schedules" }, owner: "test", intervalMs: 60_000 };
  const remove = periodic.every({ ...task, run: () => cleanup.promise });
  periodic.wake();
  remove();
  let runs = 0;
  periodic.every({ ...task, run() { runs++; } });
  remove();
  periodic.wake();
  let stopped = false;
  const stopping = periodic.stop().then(() => { stopped = true; });
  await new Promise(resolve => setImmediate(resolve));
  const early = stopped;
  cleanup.resolve();
  await stopping;
  assert.equal(early, false, "the removed run was still cleaning up");
  assert.equal(runs, 1, "the replacement remained registered");
});
