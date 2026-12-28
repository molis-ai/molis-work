#!/usr/bin/env node
// One FIFO for heavy local work across checkouts (docs/system/PARALLEL-DEVELOPMENT.md §5).
// The kind describes the holder; builds, health checks and test batches contend for the same slots. The default capacity is sized
// from the machine (`defaultSlotCapacity()`: one slot per 2 cores and per 4 GB of memory, 2..6) and drops back to 2 while the
// operating system reports memory pressure, so extra slots never push a full machine into swap. `MOLIS_WORK_SLOTS` or the capacity
// file in the slot directory set an exact number instead (no pressure check). Capacity counts holders, so a lowered capacity starts
// nobody until enough holders finish. One checkout never holds two slots at once, because a build and a test in the same tree
// read each other's half-rebuilt dist.
//
//   node scripts/machine-slot.mjs status                    who holds each slot and who waits
//   node scripts/machine-slot.mjs capacity [<n>]            show or set how many slots this machine has
//   node scripts/machine-slot.mjs run <build|test|browser|health> [--label <text>] -- <command…>
//                                                           run a command while holding a slot
// Light T0 runs (run-tests.mjs on 1..3 unit files) skip the queue through acquireLight(), at most LIGHT_PER_CHECKOUT at once per
// checkout and lightCapacity() per machine; beyond that they queue as heavy.
// No slot is taken in CI (CI=true), inside a test (NODE_ENV=test), in a child of a holder or with MOLIS_WORK_SLOT=off;
// MOLIS_WORK_SLOT=on takes it anyway (the tests of this file). The slots live in MOLIS_WORK_SLOT_DIR, else <tmpdir>/molis-work-slots.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { availableParallelism, constants, tmpdir, totalmem } from "node:os";
import path from "node:path";
import { isMainScript } from "./script-paths.mjs";

const KINDS = ["build", "test", "browser", "health"];
const POLL_MS = 1000;
const ORPHAN_MS = 10_000;

export const slotDirectory = () => process.env.MOLIS_WORK_SLOT_DIR || path.join(tmpdir(), "molis-work-slots");

const wholeNumber = (text) => /^\s*[1-9]\d*\s*$/.test(text ?? "") ? Number(text) : undefined;

// Measured 2026-12-09 on a 10-core, 16 GB Mac: a test batch peaks near 0.8 GB and 1.6 cores, a workspace build (two packages at
// once) near 1.2 GB and, briefly, 4 cores. A slot per 2 cores and per 4 GB leaves about three quarters of the memory to everything
// else; a busy CPU only slows the jobs down, while memory pressure (checked below) is what makes the whole machine stall.
const CORES_PER_SLOT = 2;
const MEMORY_PER_SLOT = 4 * 1024 ** 3;
const FEWEST_SLOTS = 2;
const MOST_SLOTS = 6;

/** Default heavy slot capacity: one per 2 cores and per 4 GB of memory, whichever is fewer, kept within 2..6. */
export const defaultSlotCapacity = ({ cores = availableParallelism(), memory = totalmem() } = {}) =>
  Math.min(MOST_SLOTS, Math.max(FEWEST_SLOTS, Math.min(Math.floor(cores / CORES_PER_SLOT), Math.floor(memory / MEMORY_PER_SLOT))));

/**
 * Whether the operating system says memory is short: macOS's own pressure level (warn or critical), or on Linux less than 15% of
 * memory available. `undefined` when it cannot tell (then no slot is held back). MOLIS_WORK_SLOT_PRESSURE=high|normal decides instead.
 */
export function memoryUnderPressure() {
  const forced = process.env.MOLIS_WORK_SLOT_PRESSURE;
  if (forced === "high" || forced === "normal") return forced === "high";
  try {
    if (process.platform === "darwin") {
      const level = Number(execFileSync("sysctl", ["-n", "kern.memorystatus_vm_pressure_level"], { encoding: "utf8", timeout: 2000 }));
      return Number.isInteger(level) && level > 0 ? level > 1 : undefined; // 1 normal, 2 warn, 4 critical
    }
    if (process.platform === "linux") {
      const info = readFileSync("/proc/meminfo", "utf8");
      const field = (name) => Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(info)?.[1]);
      const available = field("MemAvailable"), total = field("MemTotal");
      return available > 0 && total > 0 ? available / total < 0.15 : undefined;
    }
  } catch { /* no sysctl or /proc: unknown */ }
  return undefined;
}

/**
 * How many heavy jobs may run at once, and why: MOLIS_WORK_SLOTS, else the capacity file, else defaultSlotCapacity() held to 2
 * while memoryUnderPressure().
 */
export function slotLimit(directory = slotDirectory()) {
  const fromEnvironment = wholeNumber(process.env.MOLIS_WORK_SLOTS);
  if (fromEnvironment) return { capacity: fromEnvironment, source: "MOLIS_WORK_SLOTS" };
  let saved;
  try { saved = readFileSync(path.join(directory, "capacity"), "utf8"); } catch { saved = undefined; }
  if (wholeNumber(saved)) return { capacity: wholeNumber(saved), source: "capacity file" };
  const sized = defaultSlotCapacity();
  if (sized > FEWEST_SLOTS && memoryUnderPressure()) return { capacity: FEWEST_SLOTS, source: `memory pressure (${sized} when memory is free)` };
  return { capacity: sized, source: `${availableParallelism()} cores, ${Math.round(totalmem() / 1024 ** 3)} GB` };
}

/** How many heavy jobs this machine runs at once (slotLimit().capacity). */
export const slotCapacity = (directory = slotDirectory()) => slotLimit(directory).capacity;

// Slot 0 keeps the original name, so a checkout still on the one-slot script shares slot 0 with everyone.
const slotPath = (directory, index) => path.join(directory, index === 0 ? "heavy.held" : `heavy.held.${index}`);

/** The checkout a holder or waiter works in: the nearest directory with pnpm-workspace.yaml, else its own directory. */
export function checkoutOf(cwd) {
  for (let at = path.resolve(cwd); ; at = path.dirname(at)) {
    if (existsSync(path.join(at, "pnpm-workspace.yaml"))) return at;
    if (path.dirname(at) === at) return path.resolve(cwd);
  }
}

/** A nested command shares its parent's slot, even when its kind differs. */
export function slotWanted() {
  if (process.env.MOLIS_WORK_SLOT_HELD) return false;
  const mode = process.env.MOLIS_WORK_SLOT;
  return mode === "on" || (mode !== "off" && process.env.CI !== "true" && process.env.NODE_ENV !== "test");
}

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
};

// A ticket is named <arrival>-<pid>.json; NaN (a name that is not a ticket) counts as gone.
const ownerOf = (name) => Number(/-(\d+)\.json$/.exec(name)?.[1]);

const readJson = (file) => {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } // gone or half-written: treated as absent
};

const lasted = (since) => {
  const minutes = Math.max(0, Math.round((Date.now() - since) / 60_000));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};
const describe = (info) => info ? `${info.label} (pid ${info.pid}, ${info.cwd}, since ${new Date(info.since).toLocaleTimeString()}, ${lasted(info.since)})` : "a process that is gone";

function ownerMarker(held) {
  try {
    return readdirSync(held)[0];
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  }
}

function readSlot(held, index) {
  const marker = ownerMarker(held);
  const info = marker && readJson(path.join(held, marker));
  const holder = info && alive(info.pid) ? info : null;
  const expired = !holder && (Boolean(info) || Date.now() - (statSync(held, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > ORPHAN_MS);
  return { index, held, holder, abandoned: expired ? { marker } : null };
}

/**
 * Every slot up to the capacity (and any beyond it still held), the waiting tickets in arrival order, and for slot 0 the
 * same holder/abandoned view as before. Only the waiter a free slot is given to reclaims an abandoned lock.
 */
export function slotState(directory = slotDirectory()) {
  const { capacity, source } = slotLimit(directory);
  const queue = path.join(directory, "heavy.queue");
  mkdirSync(queue, { recursive: true });
  const slots = [];
  for (let index = 0; index < capacity; index++) slots.push(readSlot(slotPath(directory, index), index));
  // Jobs can finish out of order after capacity drops. A gap does not mean the higher slots are free.
  const higher = readdirSync(directory).flatMap(name => {
    const match = /^heavy\.held\.([1-9]\d*)$/.exec(name);
    const index = Number(match?.[1]);
    return Number.isSafeInteger(index) && index >= capacity ? [index] : [];
  });
  for (const index of higher.sort((a, b) => a - b)) slots.push(readSlot(slotPath(directory, index), index));
  const waiting = [];
  for (const name of readdirSync(queue).sort()) {
    // Whose ticket it is comes from its name, not its contents, so a ticket another waiter cannot read is still a live place.
    if (!alive(ownerOf(name))) { rmSync(path.join(queue, name), { force: true }); continue; }
    const ticket = readJson(path.join(queue, name));
    if (ticket) waiting.push({ ...ticket, name });
  }
  const writing = `${queue}.writing`;
  for (const name of existsSync(writing) ? readdirSync(writing) : []) if (!alive(ownerOf(name))) rmSync(path.join(writing, name), { recursive: true, force: true });
  const holders = slots.filter((slot) => slot.holder).map((slot) => slot.holder);
  return { capacity, source, slots, holders, holder: holders[0] ?? null, waiting, abandoned: slots[0].abandoned };
}

/**
 * Hands free slots to waiters in arrival order, while fewer than `capacity` hold one (a lowered capacity starts nobody until
 * enough holders finish). A waiter whose checkout already holds a slot (or was just given one) is passed over without holding up
 * those behind it. A ticket from the one-slot script only ever takes slot 0, and only from the head.
 */
export function assignSlots({ capacity, slots, waiting }) {
  const busy = new Set(slots.filter((slot) => slot.holder).map((slot) => slot.holder.checkout ?? checkoutOf(slot.holder.cwd)));
  const free = slots.filter((slot) => !slot.holder && slot.index < capacity).sort((a, b) => b.index - a.index);
  let room = capacity - slots.filter((slot) => slot.holder).length;
  const given = new Map();
  for (const [position, entry] of waiting.entries()) {
    if (!free.length || room <= 0) break;
    const checkout = entry.checkout ?? checkoutOf(entry.cwd);
    if (busy.has(checkout)) continue;
    const pick = entry.slots ? 0 : free.findIndex((slot) => slot.index === 0 && position === 0);
    if (pick < 0) continue;
    given.set(entry.pid, free.splice(pick, 1)[0]);
    busy.add(checkout);
    room -= 1;
  }
  return given;
}

// Written whole beside the queue and renamed into it, so no reader sees it half-written (and none reads the half-written copy).
const writeTicket = (ticket, info) => {
  const writing = path.join(`${path.dirname(ticket)}.writing`, path.basename(ticket));
  mkdirSync(path.dirname(writing), { recursive: true });
  writeFileSync(writing, JSON.stringify(info));
  renameSync(writing, ticket);
};

// Publish a nonempty directory atomically. Its unique marker lets a delayed cleanup remove only the owner it observed.
function tryTake(held, ticket, info) {
  const marker = path.basename(ticket);
  const staging = path.join(`${path.dirname(ticket)}.writing`, marker);
  mkdirSync(staging);
  try {
    writeFileSync(path.join(staging, marker), JSON.stringify(info));
    renameSync(staging, held);
    return true;
  } catch (error) {
    if (error.code === "EEXIST" || error.code === "ENOTEMPTY") return false;
    throw error;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export function releaseHolder(held, marker) {
  try {
    if (marker) unlinkSync(path.join(held, marker));
    rmdirSync(held);
  } catch (error) {
    // Another waiter finished cleanup, or an occupied directory has already replaced the empty one.
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
  }
}

/**
 * Waits for `kind` in order of arrival and takes a free slot. Resolves to a release function (also run on exit). Resolves at once, holding
 * nothing, when slotWanted() is false. `say` gets one line whenever the holder changes while waiting.
 */
export async function acquireSlot(kind, { label = path.basename(process.cwd()), say = (line) => console.log(line), directory = slotDirectory() } = {}) {
  if (!KINDS.includes(kind)) throw new Error(`machine-slot: unknown slot ${kind} (${KINDS.join(", ")})`);
  if (!slotWanted()) return () => {};
  const info = { kind, label, pid: process.pid, cwd: process.cwd(), checkout: checkoutOf(process.cwd()), slots: true, since: Date.now() };
  const queue = path.join(directory, "heavy.queue");
  mkdirSync(queue, { recursive: true });
  const ticket = path.join(queue, `${String(info.since).padStart(15, "0")}-${process.pid}.json`);
  writeTicket(ticket, info);
  let held;
  let shown = "";
  for (;;) {
    const state = slotState(directory);
    const { holders, waiting } = state;
    // A place that went missing (removed from outside) is taken again with its first arrival time, so the run cannot wait forever.
    if (!waiting.some((entry) => entry.pid === process.pid)) { writeTicket(ticket, info); continue; }
    const slot = assignSlots(state).get(process.pid);
    if (slot) {
      if (slot.abandoned) releaseHolder(slot.held, slot.abandoned.marker);
      if (tryTake(slot.held, ticket, { ...info, since: Date.now() })) { held = slot.held; break; }
    }
    const now = holders.length ? holders.map(describe).join(" | ") : `nobody, ${waiting.findIndex((entry) => entry.pid === process.pid)} ahead in the queue`;
    if (now !== shown) say(`machine-slot: waiting for a heavy slot (${holders.length}/${state.capacity} held, ${state.source}), held by ${now}; ${waiting.length - 1} other(s) queued; \`node scripts/machine-slot.mjs status\` shows everyone`);
    shown = now;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  rmSync(ticket, { force: true });
  process.env.MOLIS_WORK_SLOT_HELD = kind;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    delete process.env.MOLIS_WORK_SLOT_HELD;
    process.removeListener("exit", release);
    releaseHolder(held, path.basename(ticket));
  };
  process.once("exit", release);
  return release;
}

// Light runs (T0: 1..3 unit test files) skip the heavy queue. A few at once per checkout keeps an inner loop instant; a loop that
// starts many single files in parallel would be a heavy batch with no queue at all, so the ones beyond the limit queue as heavy.
export const LIGHT_PER_CHECKOUT = 2;
export const lightCapacity = () => Math.max(4, availableParallelism());
const lightPath = (directory, index) => path.join(directory, `light.held.${index}`);

/** The live light runs: index, holder info. Dead holders' locks are left for the next acquireLight to reclaim. */
export function lightState(directory = slotDirectory()) {
  const runs = [];
  for (const name of existsSync(directory) ? readdirSync(directory) : []) {
    const match = /^light\.held\.(\d+)$/.exec(name);
    if (!match) continue;
    const slot = readSlot(path.join(directory, name), Number(match[1]));
    if (slot.holder) runs.push({ index: slot.index, ...slot.holder });
  }
  return runs.sort((a, b) => a.since - b.since);
}

/**
 * Takes a light pass for a T0 run when its checkout has fewer than LIGHT_PER_CHECKOUT and the machine fewer than lightCapacity()
 * light runs going; otherwise waits for a heavy slot like any batch (acquireSlot). Resolves to a release function (also run on exit).
 */
export async function acquireLight(kind, { label = path.basename(process.cwd()), say = (line) => console.log(line), directory = slotDirectory() } = {}) {
  if (!KINDS.includes(kind)) throw new Error(`machine-slot: unknown slot ${kind} (${KINDS.join(", ")})`);
  if (!slotWanted()) return () => {};
  const checkout = checkoutOf(process.cwd());
  const info = { kind, label, pid: process.pid, cwd: process.cwd(), checkout, light: true, since: Date.now() };
  const queue = path.join(directory, "heavy.queue");
  mkdirSync(`${queue}.writing`, { recursive: true });
  const ticket = path.join(queue, `${String(info.since).padStart(15, "0")}-${process.pid}.json`);
  const running = lightState(directory);
  if (running.filter((run) => (run.checkout ?? checkoutOf(run.cwd)) === checkout).length < LIGHT_PER_CHECKOUT) {
    for (let index = 0; index < lightCapacity(); index += 1) {
      const held = lightPath(directory, index);
      const slot = readSlot(held, index);
      if (slot.holder) continue;
      if (slot.abandoned) releaseHolder(held, slot.abandoned.marker);
      if (!tryTake(held, ticket, info)) continue;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        process.removeListener("exit", release);
        releaseHolder(held, path.basename(ticket));
      };
      process.once("exit", release);
      return release;
    }
  }
  say(`machine-slot: ${running.length} light run(s) already going (at most ${LIGHT_PER_CHECKOUT} per checkout, ${lightCapacity()} per machine); this one waits for a heavy slot`);
  return acquireSlot(kind, { label, say, directory });
}

async function main(args) {
  if (args[0] === "status") {
    const { capacity, source, holders, waiting } = slotState();
    const held = holders.length ? holders.map((holder) => `${holder.kind} ${describe(holder)}`).join(" | ") : "free";
    console.log(`heavy: ${holders.length}/${capacity} occupied; ${held}${waiting.length ? `; waiting: ${waiting.map(describe).join(" | ")}` : ""}; capacity from ${source}`);
    const light = lightState();
    if (light.length) console.log(`light: ${light.length} run(s); ${light.map(describe).join(" | ")}`);
    return 0;
  }
  if (args[0] === "capacity" && args.length <= 2) {
    if (args[1] !== undefined) {
      const count = wholeNumber(args[1]);
      if (!count) { console.error("machine-slot: capacity is a whole number of at least 1"); return 2; }
      mkdirSync(slotDirectory(), { recursive: true });
      writeFileSync(path.join(slotDirectory(), "capacity"), `${count}\n`);
    }
    const { capacity, source } = slotLimit();
    console.log(`heavy: ${capacity} slot(s) (${source})`);
    return 0;
  }
  const split = args.indexOf("--");
  const [verb, kind, ...rest] = split < 0 ? args : args.slice(0, split);
  const command = split < 0 ? [] : args.slice(split + 1);
  const labelAt = rest.indexOf("--label");
  if (verb !== "run" || !KINDS.includes(kind) || !command.length || (labelAt >= 0 && !rest[labelAt + 1])) {
    console.error(`usage: machine-slot.mjs status | capacity [<n>] | run <${KINDS.join("|")}> [--label <text>] -- <command…>`);
    return 2;
  }
  const release = await acquireSlot(kind, { label: labelAt >= 0 ? rest[labelAt + 1] : command.join(" ").slice(0, 60) });
  const child = spawn(command[0], command.slice(1), { stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => child.kill(signal));
  const code = await new Promise((resolve) => child.once("exit", (exitCode, signal) => resolve(exitCode ?? 128 + (constants.signals[signal] ?? 15))));
  release();
  return code;
}

if (isMainScript(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
