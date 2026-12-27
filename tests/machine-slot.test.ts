// scripts/machine-slot.mjs: machine-wide slots (sized from the host unless configured), with real child processes controlling when it is released.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assignSlots, defaultSlotCapacity, LIGHT_PER_CHECKOUT, lightState, memoryUnderPressure, releaseHolder, slotCapacity, slotLimit, slotState, slotWanted } from "../scripts/machine-slot.mjs";

const tool = fileURLToPath(new URL("../scripts/machine-slot.mjs", import.meta.url));
const scratch: string[] = [];
const directory = () => { const made = mkdtempSync(path.join(tmpdir(), "molis-machine-slot-")); scratch.push(made); return made; };
after(() => { for (const made of scratch) rmSync(made, { recursive: true, force: true }); });
// Pin MOLIS_WORK_SLOTS=1 for single-slot FIFO tests; defaultSlotCapacity() is sized from the host (2..6).
const environment = (slots: string, capacity = "1") => ({ ...process.env, MOLIS_WORK_SLOT: "on", MOLIS_WORK_SLOT_DIR: slots, MOLIS_WORK_SLOT_HELD: "", MOLIS_WORK_SLOTS: capacity });

const waitFor = async (ready: () => boolean) => {
  const deadline = Date.now() + 15_000;
  while (!ready()) {
    assert.ok(Date.now() < deadline, "timed out waiting for child process state");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

// The command stays alive until its stdin closes, so assertions never race a fixed holding duration.
const hold = (slots: string, kind: string, name: string, cwd = directory(), capacity = "1") => {
  const log = path.join(slots, "log");
  const script = `const fs=require("node:fs");const log=${JSON.stringify(log)};const name=${JSON.stringify(name)};
    fs.appendFileSync(log,name+" start\\n");process.stdin.resume();
    process.stdin.once("end",()=>fs.appendFileSync(log,name+" end\\n"));`;
  const child = spawn(process.execPath, [tool, "run", kind, "--label", name, "--", process.execPath, "-e", script], { cwd, env: environment(slots, capacity) });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const done = new Promise<number | null>((resolve, reject) => { child.once("exit", resolve); child.once("error", reject); });
  return {
    done,
    release: () => child.stdin.end(),
    stop: () => child.kill("SIGTERM"),
    output: () => output,
    started: () => existsSync(log) && readFileSync(log, "utf8").split("\n").includes(`${name} start`),
  };
};
const status = (slots: string, capacity = "1") => spawnSync(process.execPath, [tool, "status"], { env: environment(slots, capacity), encoding: "utf8", timeout: 5000 });

test("CIP-11 SLOT-01/SLOT-02: builds, non-browser tests, health and browser batches share FIFO across checkouts", async () => {
  const slots = directory();
  const runs: ReturnType<typeof hold>[] = [];
  const kinds = ["build", "test", "health", "browser"];
  try {
    for (const [index, kind] of kinds.entries()) {
      const run = hold(slots, kind, kind);
      runs.push(run);
      if (index === 0) await waitFor(run.started);
      else await waitFor(() => slotState(slots).waiting.length === index);
    }
    const snapshot = status(slots);
    assert.equal(snapshot.status, 0);
    assert.match(snapshot.stdout, /heavy: 1\/1 occupied; build build .*waiting: test .*health .*browser /);
    for (const [index, run] of runs.entries()) {
      await waitFor(run.started);
      assert.equal(slotState(slots).holder?.kind, kinds[index]);
      for (const later of runs.slice(index + 1)) assert.equal(later.started(), false);
      run.release();
      assert.equal(await run.done, 0);
    }
    const events = readFileSync(path.join(slots, "log"), "utf8").trim().split("\n");
    assert.deepEqual(events, kinds.flatMap(kind => [`${kind} start`, `${kind} end`]));
    assert.match(status(slots).stdout, /heavy: 0\/1 occupied; free/);
  } finally {
    for (const run of runs) run.stop();
    await Promise.allSettled(runs.map(run => run.done));
  }
});

test("CIP-11 SLOT-04: nested kinds reuse their parent's slot, including forced-on validation", () => {
  const slots = directory();
  const result = spawnSync(process.execPath, [tool, "run", "build", "--", process.execPath, tool, "run", "health", "--",
    process.execPath, "-e", "process.stdout.write(process.env.MOLIS_WORK_SLOT_HELD)"], { env: environment(slots), encoding: "utf8", timeout: 10_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "build");
  assert.equal(slotState(slots).holder, null);
});

test("CIP-11: direct heavy test and health entry points wait for a build before touching their inputs", async () => {
  const slots = directory();
  const fixture = directory();
  const marker = path.join(fixture, "ran");
  // Browser (.e2e.test.*) or >3 test files are heavy runs and must queue for the machine slot.
  const file = path.join(fixture, "probe.e2e.test.mjs");
  writeFileSync(file, `import { writeFileSync } from "node:fs"; import test from "node:test"; test("probe", () => writeFileSync(${JSON.stringify(marker)}, "ran"));`);
  const holder = hold(slots, "build", "building");
  const start = (name: string, args: string[]) => {
    const child = spawn(process.execPath, [path.join(path.dirname(tool), name), ...args], { env: environment(slots), stdio: "ignore" });
    const done = new Promise<number | null>((resolve, reject) => {
      child.once("exit", resolve);
      child.once("error", reject);
    });
    return { child, done };
  };
  const commands: ReturnType<typeof start>[] = [];
  try {
    await waitFor(holder.started);
    commands.push(start("run-tests.mjs", [file]));
    await waitFor(() => slotState(slots).waiting.some((ticket: { kind: string }) => ticket.kind === "test"));
    commands.push(start("check-health-gates.mjs", ["--root", fixture]));
    await waitFor(() => slotState(slots).waiting.some((ticket: { kind: string }) => ticket.kind === "health"));
    assert.equal(existsSync(marker), false);
    holder.release();
    assert.equal(await commands[0]!.done, 0);
    assert.equal(readFileSync(marker, "utf8"), "ran");
    assert.notEqual(await commands[1]!.done, 0, "the empty fixture has no health limits or baseline");
    assert.equal(slotState(slots).holder, null);
  } finally {
    holder.stop();
    for (const { child } of commands) child.kill("SIGTERM");
    await Promise.allSettled([holder.done, ...commands.map(command => command.done)]);
  }
});

test("D85: T0 lightweight run-tests (1..3 non-browser unit files) bypasses the global build slot, while 4+ unit files queue", async () => {
  const slots = directory();
  const fixture = directory();
  const fastMarker = path.join(fixture, "fast-ran");
  const fastFile = path.join(fixture, "fast.test.mjs");
  writeFileSync(fastFile, `import { writeFileSync } from "node:fs"; import test from "node:test"; test("probe", () => writeFileSync(${JSON.stringify(fastMarker)}, "fast"));`);
  const batchMarker = path.join(fixture, "batch-ran");
  const batchFiles = [1, 2, 3, 4].map((index) => {
    const file = path.join(fixture, `unit-${index}.test.mjs`);
    writeFileSync(file, `import { appendFileSync } from "node:fs"; import test from "node:test"; test("probe", () => appendFileSync(${JSON.stringify(batchMarker)}, "${index}"));`);
    return file;
  });
  const holder = hold(slots, "build", "building");
  let batchChild: ReturnType<typeof spawn> | null = null;
  let batchDone: Promise<number | null> | null = null;
  try {
    await waitFor(holder.started);
    // 1..3 non-browser unit files finish immediately without queueing on the occupied build slot.
    const fast = spawnSync(process.execPath, [path.join(path.dirname(tool), "run-tests.mjs"), fastFile], { env: environment(slots), encoding: "utf8", timeout: 15_000 });
    assert.equal(fast.status, 0, fast.stderr);
    assert.equal(readFileSync(fastMarker, "utf8"), "fast");
    // 4 unit files exceed the T0 threshold and must wait behind the build slot.
    batchChild = spawn(process.execPath, [path.join(path.dirname(tool), "run-tests.mjs"), ...batchFiles], { env: environment(slots), stdio: "ignore" });
    batchDone = new Promise<number | null>((resolve, reject) => {
      batchChild!.once("exit", resolve);
      batchChild!.once("error", reject);
    });
    await waitFor(() => slotState(slots).waiting.some((ticket: { kind: string }) => ticket.kind === "test"));
    assert.equal(existsSync(batchMarker), false);
    holder.release();
    assert.equal(await batchDone, 0);
    assert.equal(readFileSync(batchMarker, "utf8").length, 4);
  } finally {
    holder.stop();
    if (batchChild) batchChild.kill("SIGTERM");
    await Promise.allSettled([holder.done, ...(batchDone ? [batchDone] : [])]);
  }
});

// A T0 run holding a light pass (acquireLight) until its stdin closes; it logs "<name> start" once it runs, light or heavy.
const holdLight = (slots: string, name: string, cwd: string) => {
  const log = path.join(slots, "log");
  const script = `const fs=require("node:fs");import(${JSON.stringify(pathToFileURL(tool).href)}).then(async(m)=>{await m.acquireLight("test",{label:${JSON.stringify(name)}});
    fs.appendFileSync(${JSON.stringify(log)},${JSON.stringify(name)}+" start\\n");process.stdin.resume();process.stdin.once("end",()=>process.exit(0));});`;
  const child = spawn(process.execPath, ["-e", script], { cwd, env: environment(slots) });
  const done = new Promise<number | null>((resolve, reject) => { child.once("exit", resolve); child.once("error", reject); });
  return {
    done,
    release: () => child.stdin.end(),
    stop: () => child.kill("SIGTERM"),
    started: () => existsSync(log) && readFileSync(log, "utf8").split("\n").includes(`${name} start`),
  };
};

test("light T0 runs: a checkout runs LIGHT_PER_CHECKOUT at once without queuing; one more waits for a heavy slot; another checkout is not held up", async () => {
  const slots = directory(), checkout = directory(), other = directory();
  writeFileSync(path.join(checkout, "pnpm-workspace.yaml"), "packages: []\n");
  const runs: { stop: () => void; release: () => void; done: Promise<number | null>; started: () => boolean }[] = [];
  try {
    const heavy = hold(slots, "build", "elsewhere-build"); runs.push(heavy);
    await waitFor(heavy.started);
    const light = Array.from({ length: LIGHT_PER_CHECKOUT }, (_, index) => holdLight(slots, `light-${index}`, checkout));
    runs.push(...light);
    for (const run of light) await waitFor(run.started);
    assert.equal(lightState(slots).length, LIGHT_PER_CHECKOUT);
    const extra = holdLight(slots, "light-extra", checkout); runs.push(extra);
    await waitFor(() => slotState(slots).waiting.some((ticket: { label: string }) => ticket.label === "light-extra"));
    assert.equal(extra.started(), false, "the only heavy slot is held, so the extra run waits");
    const elsewhere = holdLight(slots, "light-other-checkout", other); runs.push(elsewhere);
    await waitFor(elsewhere.started);
    assert.match(status(slots).stdout, /light: 3 run\(s\); .*light-0 /);
    heavy.release();
    await waitFor(extra.started);
    for (const run of runs) run.release();
    assert.deepEqual(await Promise.all(runs.map((run) => run.done)), runs.map(() => 0));
    assert.equal(lightState(slots).length, 0, "every light pass is released on exit");
  } finally {
    for (const run of runs) run.stop();
    await Promise.allSettled(runs.map((run) => run.done));
  }
});

test("light T0 runs: a killed run's pass is reclaimed by the next one", async () => {
  const slots = directory(), checkout = directory();
  const first = holdLight(slots, "killed-0", checkout), second = holdLight(slots, "killed-1", checkout);
  try {
    await waitFor(first.started); await waitFor(second.started);
    first.stop(); second.stop();
    await Promise.allSettled([first.done, second.done]);
    const next = spawnSync(process.execPath, ["-e", `import(${JSON.stringify(pathToFileURL(tool).href)}).then(async(m)=>{await m.acquireLight("test");console.log("ran");})`], { cwd: checkout, env: environment(slots), encoding: "utf8", timeout: 15_000 });
    assert.equal(next.status, 0, next.stderr);
    assert.match(next.stdout, /^ran$/m);
    assert.doesNotMatch(next.stdout, /waits for a heavy slot/);
  } finally {
    first.stop(); second.stop();
  }
});

test("CIP-11: workspace typecheck and clean hold the shared slot while pnpm runs a package script", () => {
  const slots = directory(), fixture = directory();
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const scripts = { "workspace:typecheck": manifest.scripts["workspace:typecheck"], "workspace:clean": manifest.scripts["workspace:clean"] };
  writeFileSync(path.join(fixture, "package.json"), JSON.stringify({ name: "workspace-probe", private: true, packageManager: manifest.packageManager, scripts }));
  writeFileSync(path.join(fixture, "pnpm-workspace.yaml"), "packages:\n  - 'packages/*'\n");
  mkdirSync(path.join(fixture, "scripts"));
  for (const file of ["machine-slot.mjs", "script-paths.mjs"]) copyFileSync(path.join(path.dirname(tool), file), path.join(fixture, "scripts", file));
  const pkg = path.join(fixture, "packages", "probe");
  mkdirSync(pkg, { recursive: true });
  const observe = "node ../../scripts/machine-slot.mjs status";
  writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "probe", scripts: { typecheck: observe, clean: observe } }));
  for (const [command, expected] of [["workspace:typecheck", "health workspace-types"], ["workspace:clean", "build workspace-clean"]] as const) {
    const result = spawnSync("pnpm", ["run", command], { cwd: fixture, env: environment(slots), encoding: "utf8", timeout: 15_000 });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    assert.ok(result.stdout.includes(`heavy: 1/1 occupied; ${expected} (`), result.stdout);
    assert.equal(slotState(slots).holder, null);
  }
});

test("SLOT-03: the next kind reclaims a dead holder and preserves the command exit code", () => {
  const slots = directory();
  const gone = spawnSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" });
  const held = path.join(slots, "heavy.held");
  mkdirSync(held);
  writeFileSync(path.join(held, "info.json"), JSON.stringify({ kind: "build", label: "crashed", pid: Number(gone.stdout.trim()), cwd: "/", since: Date.now() }));
  const run = spawnSync(process.execPath, [tool, "run", "test", "--", process.execPath, "-e", "process.exit(3)"], { env: environment(slots), encoding: "utf8", timeout: 20_000 });
  assert.equal(run.status, 3);
  assert.doesNotMatch(run.stdout, /waiting/);
  assert.equal(slotState(slots).holder, null);
  assert.equal(existsSync(held), false);
});

test("SLOT-03: a live waiter's ticket that another reader cannot parse yet is kept; a dead one's is removed", () => {
  const slots = directory(), queue = path.join(slots, "heavy.queue");
  const gone = Number(spawnSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" }).stdout.trim());
  mkdirSync(queue, { recursive: true });
  const live = path.join(queue, `000000000000001-${process.pid}.json`), dead = path.join(queue, `000000000000002-${gone}.json`);
  writeFileSync(live, ""); // the moment between creating the file and writing it
  writeFileSync(dead, JSON.stringify({ kind: "build", label: "crashed", pid: gone, cwd: "/", since: 2 }));
  mkdirSync(`${queue}.writing`);
  writeFileSync(path.join(`${queue}.writing`, path.basename(dead)), "");
  slotState(slots);
  assert.ok(existsSync(live), "a reader must not take a half-written ticket for a dead one and remove it");
  assert.deepEqual(readdirSync(queue), [path.basename(live)]);
  assert.deepEqual(readdirSync(`${queue}.writing`), [], "a dead writer's unfinished copy is removed");
});

test("CIP-11: two waiters reclaiming the same dead owner cannot remove its live successor", async () => {
  const slots = directory();
  const held = path.join(slots, "heavy.held");
  const gone = Number(spawnSync(process.execPath, ["-p", "process.pid"], { encoding: "utf8" }).stdout);
  mkdirSync(held);
  writeFileSync(path.join(held, `1-${gone}.json`), JSON.stringify({ pid: gone, kind: "build", label: "dead", since: 1 }));
  const observed = slotState(slots).abandoned;
  assert.ok(observed?.marker);
  const live = hold(slots, "test", "successor");
  const runs = [live];
  try {
    await waitFor(live.started);
    releaseHolder(held, observed.marker); // a second cleaner resumes with the earlier observation
    assert.equal(slotState(slots).holder?.label, "successor");
    const waiting = hold(slots, "build", "queued");
    runs.push(waiting);
    await waitFor(() => slotState(slots).waiting.length === 1);
    assert.equal(waiting.started(), false);
    live.release();
    await waitFor(waiting.started);
    waiting.release();
    assert.deepEqual(await Promise.all(runs.map(run => run.done)), [0, 0]);
  } finally {
    for (const run of runs) run.stop();
    await Promise.allSettled(runs.map(run => run.done));
  }
});

test("SLOT-03: a waiter whose ticket is removed restores its place and acquires a released slot", async () => {
  const slots = directory(), queue = path.join(slots, "heavy.queue"), runs: ReturnType<typeof hold>[] = [];
  try {
    const first = hold(slots, "build", "first");
    runs.push(first);
    await waitFor(first.started);
    const waiter = hold(slots, "build", "waiter"); runs.push(waiter);
    await waitFor(() => slotState(slots).waiting.length === 1);
    for (const name of readdirSync(queue)) rmSync(path.join(queue, name), { force: true });
    await waitFor(() => slotState(slots).waiting.length === 1);
    assert.equal(waiter.started(), false);
    runs[0].release(); await waitFor(waiter.started);
  } finally {
    for (const run of runs) run.stop();
    await Promise.allSettled(runs.map((run) => run.done));
  }
});

test("SLOT-04 slotWanted: not in CI, not inside a test, not when a parent holds it; MOLIS_WORK_SLOT=off and =on decide first", () => {
  const saved = { ...process.env };
  const set = (values: Record<string, string | undefined>) => {
    for (const name of ["MOLIS_WORK_SLOT", "CI", "NODE_ENV", "MOLIS_WORK_SLOT_HELD"]) delete process.env[name];
    Object.assign(process.env, values);
  };
  try {
    set({}); assert.equal(slotWanted(), true);
    set({ CI: "true" }); assert.equal(slotWanted(), false);
    set({ NODE_ENV: "test" }); assert.equal(slotWanted(), false);
    set({ MOLIS_WORK_SLOT_HELD: "browser,build" }); assert.equal(slotWanted(), false);
    set({ MOLIS_WORK_SLOT: "off" }); assert.equal(slotWanted(), false);
    set({ MOLIS_WORK_SLOT: "on", NODE_ENV: "test" }); assert.equal(slotWanted(), true);
    set({ MOLIS_WORK_SLOT: "on", MOLIS_WORK_SLOT_HELD: "browser" }); assert.equal(slotWanted(), false, "a parent's slot is never taken twice");
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  }
});

test("machine slot rule 05: a machine set to two slots runs two checkouts at once and starts the next when one ends", async () => {
  const slots = directory(), runs: ReturnType<typeof hold>[] = [];
  try {
    const set = spawnSync(process.execPath, [tool, "capacity", "2"], { env: environment(slots, ""), encoding: "utf8", timeout: 5000 });
    assert.equal(set.status, 0, set.stderr);
    assert.equal(slotCapacity(slots), 2);
    const first = hold(slots, "build", "first", directory(), ""); runs.push(first);
    await waitFor(first.started);
    const second = hold(slots, "test", "second", directory(), ""); runs.push(second);
    await waitFor(second.started);
    const third = hold(slots, "browser", "third", directory(), ""); runs.push(third);
    await waitFor(() => slotState(slots).waiting.length === 1);
    assert.equal(third.started(), false);
    const [held, queued] = status(slots, "").stdout.split("; waiting: ");
    assert.match(held, /^heavy: 2\/2 occupied; /);
    for (const name of ["first", "second"]) assert.match(held, new RegExp(`(build|test) ${name} `));
    assert.match(queued, /^third /);
    second.release();
    await waitFor(third.started);
    assert.equal(slotState(slots).holders.some((holder: { label: string }) => holder.label === "first"), true, "the first run keeps its slot");
    first.release(); third.release();
    assert.deepEqual(await Promise.all(runs.map((run) => run.done)), [0, 0, 0]);
    assert.match(status(slots, "").stdout, /heavy: 0\/2 occupied; free/);
  } finally {
    for (const run of runs) run.stop();
    await Promise.allSettled(runs.map((run) => run.done));
  }
});

test("machine slot rule 05: one checkout never holds two slots; its next job waits without holding up another checkout", async () => {
  const slots = directory(), runs: ReturnType<typeof hold>[] = [];
  const checkout = directory();
  writeFileSync(path.join(checkout, "pnpm-workspace.yaml"), "packages: []\n");
  mkdirSync(path.join(checkout, "apps"));
  writeFileSync(path.join(slots, "capacity"), "3\n");
  try {
    const build = hold(slots, "build", "build", checkout, ""); runs.push(build);
    await waitFor(build.started);
    const test = hold(slots, "test", "same-tree-test", path.join(checkout, "apps"), ""); runs.push(test);
    await waitFor(() => slotState(slots).waiting.length === 1);
    const other = hold(slots, "test", "other-tree", directory(), ""); runs.push(other);
    await waitFor(other.started);
    assert.equal(test.started(), false, "a test must not read the dist its own checkout is rebuilding");
    build.release();
    await waitFor(test.started);
    test.release(); other.release();
    assert.deepEqual(await Promise.all(runs.map((run) => run.done)), [0, 0, 0]);
  } finally {
    for (const run of runs) run.stop();
    await Promise.allSettled(runs.map((run) => run.done));
  }
});

test("defaultSlotCapacity: one slot per 2 cores and per 4 GB, whichever is fewer, within 2..6", () => {
  const GB = 1024 ** 3;
  assert.equal(defaultSlotCapacity({ cores: 10, memory: 16 * GB }), 4);
  assert.equal(defaultSlotCapacity({ cores: 4, memory: 8 * GB }), 2);
  assert.equal(defaultSlotCapacity({ cores: 16, memory: 16 * GB }), 4, "memory limits a many-core machine");
  assert.equal(defaultSlotCapacity({ cores: 6, memory: 64 * GB }), 3, "cores limit a large-memory machine");
  assert.equal(defaultSlotCapacity({ cores: 2, memory: 4 * GB }), 2);
  assert.equal(defaultSlotCapacity({ cores: 64, memory: 256 * GB }), 6);
});

test("slotLimit: the sized default drops to 2 under memory pressure; MOLIS_WORK_SLOTS and the capacity file are taken as they are", () => {
  const fresh = directory();
  const saved = { slots: process.env.MOLIS_WORK_SLOTS, pressure: process.env.MOLIS_WORK_SLOT_PRESSURE };
  const restore = (name: string, value: string | undefined) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
  delete process.env.MOLIS_WORK_SLOTS;
  try {
    process.env.MOLIS_WORK_SLOT_PRESSURE = "normal";
    assert.equal(memoryUnderPressure(), false);
    assert.equal(slotCapacity(fresh), defaultSlotCapacity());
    process.env.MOLIS_WORK_SLOT_PRESSURE = "high";
    assert.equal(memoryUnderPressure(), true);
    assert.equal(slotCapacity(fresh), Math.min(2, defaultSlotCapacity()));
    if (defaultSlotCapacity() > 2) assert.match(slotLimit(fresh).source, /memory pressure/);
    writeFileSync(path.join(fresh, "capacity"), "5\n");
    assert.deepEqual(slotLimit(fresh), { capacity: 5, source: "capacity file" });
    process.env.MOLIS_WORK_SLOTS = "3";
    assert.deepEqual(slotLimit(fresh), { capacity: 3, source: "MOLIS_WORK_SLOTS" });
  } finally {
    restore("MOLIS_WORK_SLOTS", saved.slots);
    restore("MOLIS_WORK_SLOT_PRESSURE", saved.pressure);
  }
});

test("a lower capacity still counts busy slots above gaps and preserves checkout isolation", () => {
  const slots = directory();
  writeFileSync(path.join(slots, "capacity"), "2\n");
  const holdSlot = (index: number, checkout: string) => {
    const held = path.join(slots, "heavy.held." + index);
    mkdirSync(held);
    writeFileSync(path.join(held, "owner.json"), JSON.stringify({ checkout, pid: process.pid }));
  };
  holdSlot(4, "/building");
  const waiting = [
    { pid: 1, checkout: "/building", slots: true },
    { pid: 2, checkout: "/other", slots: true },
  ];
  const saved = process.env.MOLIS_WORK_SLOTS;
  delete process.env.MOLIS_WORK_SLOTS;
  try {
    const state = slotState(slots);
    assert.deepEqual(state.holders.map((holder: { checkout: string }) => holder.checkout), ["/building"]);
    assert.deepEqual([...assignSlots({ ...state, waiting }).keys()], [2]);
    holdSlot(1, "/running");
    const busy = slotState(slots);
    assert.equal(busy.holders.length, 2);
    assert.equal(assignSlots({ ...busy, waiting }).size, 0);
  } finally {
    if (saved !== undefined) process.env.MOLIS_WORK_SLOTS = saved;
  }
});

test("machine slot rule 05: a ticket from the one-slot script takes only slot 0, and only from the head of the queue", () => {
  const slot = (index: number, holder: object | null = null) => ({ index, holder });
  const waiter = (pid: number, cwd: string, slots?: boolean) => ({ pid, cwd, checkout: cwd, ...(slots ? { slots } : {}) });
  const picked = (given: Map<number, { index: number }>) => Object.fromEntries([...given].map(([pid, chosen]) => [pid, chosen.index]));
  assert.deepEqual(picked(assignSlots({ capacity: 3, slots: [slot(0, { cwd: "/a", checkout: "/a" }), slot(1), slot(2)], waiting: [waiter(1, "/b"), waiter(2, "/c", true)] })), { 2: 2 });
  assert.deepEqual(picked(assignSlots({ capacity: 3, slots: [slot(0), slot(1), slot(2)], waiting: [waiter(1, "/b"), waiter(2, "/c", true), waiter(3, "/d", true)] })), { 1: 0, 2: 2, 3: 1 });
  assert.deepEqual(picked(assignSlots({ capacity: 1, slots: [slot(0), slot(1, { cwd: "/a", checkout: "/a" })], waiting: [waiter(1, "/a", true), waiter(2, "/b", true)] })), {}, "a lowered capacity counts the holder of a slot beyond it, so nobody starts");
  assert.deepEqual(picked(assignSlots({ capacity: 2, slots: [slot(0), slot(1), slot(2, { cwd: "/a", checkout: "/a" }), slot(3)], waiting: [waiter(1, "/b", true), waiter(2, "/c", true)] })), { 1: 1 }, "capacity 2 with one holder starts one more, on a slot below the capacity");
});

test("SLOT-04 usage: an unknown slot or a missing command is exit 2", () => {
  for (const args of [["run", "gpu", "--", "true"], ["run", "build"], ["nothing"], ["capacity", "0"], ["capacity", "two"]]) {
    assert.equal(spawnSync(process.execPath, [tool, ...args], { encoding: "utf8" }).status, 2, args.join(" "));
  }
});

test("a single browser test without an e2e suffix waits for the occupied heavy slot", async () => {
  const slots = directory(), fixture = directory(), file = path.join(fixture, "single.test.mjs");
  const marker = path.join(fixture, "ran");
  writeFileSync(file, `void process.env.MOLIS_WORK_TEST_CHROME; import { writeFileSync } from "node:fs"; import test from "node:test"; test("probe", () => writeFileSync(${JSON.stringify(marker)}, "ran"));`);
  const holder = hold(slots, "build", "building");
  await waitFor(holder.started);
  const child = spawn(process.execPath, [path.join(path.dirname(tool), "run-tests.mjs"), file], { env: environment(slots), stdio: "ignore" });
  const done = new Promise<number | null>((resolve, reject) => { child.once("exit", resolve); child.once("error", reject); });
  try {
    await waitFor(() => slotState(slots).waiting.some((ticket: { kind: string }) => ticket.kind === "test"));
    assert.equal(existsSync(marker), false);
    holder.release();
    assert.equal(await done, 0);
    assert.equal(readFileSync(marker, "utf8"), "ran");
  } finally {
    holder.stop();
    child.kill("SIGTERM");
    await Promise.allSettled([holder.done, done]);
  }
});
