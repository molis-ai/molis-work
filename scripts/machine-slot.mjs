#!/usr/bin/env node
// One FIFO for heavy local work across checkouts (docs/system/PARALLEL-DEVELOPMENT.md §5).
// The kind describes the holder; builds, health checks and test batches contend for the same slots. Under Decision 85, the
// default capacity scales to 2..3 slots by CPU cores (`defaultSlotCapacity()`), overridden by `MOLIS_WORK_SLOTS` or the
// capacity file in the slot directory; one checkout never holds two slots at once, because a build and a test in the same tree
// read each other's half-rebuilt dist.
//
//   node scripts/machine-slot.mjs status                    who holds each slot and who waits
//   node scripts/machine-slot.mjs capacity [<n>]            show or set how many slots this machine has
//   node scripts/machine-slot.mjs run <build|test|browser|health> [--label <text>] -- <command…>
//                                                           run a command while holding a slot
// No slot is taken in CI (CI=true), inside a test (NODE_ENV=test), in a child of a holder or with MOLIS_WORK_SLOT=off;
// MOLIS_WORK_SLOT=on takes it anyway (the tests of this file). The slots live in MOLIS_WORK_SLOT_DIR, else <tmpdir>/molis-work-slots.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { availableParallelism, constants, tmpdir } from "node:os";
import path from "node:path";
import { isMainScript } from "./script-paths.mjs";

const KINDS = ["build", "test", "browser", "health"];
const POLL_MS = 1000;
const ORPHAN_MS = 10_000;

export const slotDirectory = () => process.env.MOLIS_WORK_SLOT_DIR || path.join(tmpdir(), "molis-work-slots");

const wholeNumber = (text) => /^\s*[1-9]\d*\s*$/.test(text ?? "") ? Number(text) : undefined;

/** Default heavy slot capacity (Decision 85): scale with CPU cores (2..3) instead of serializing all worktrees on 1 slot. */
export const defaultSlotCapacity = () => Math.min(3, Math.max(2, Math.floor(availableParallelism() / 4)));

/** How many heavy jobs this machine runs at once: MOLIS_WORK_SLOTS, else the capacity file, else defaultSlotCapacity(). */
export function slotCapacity(directory = slotDirectory()) {
  let saved;
  try { saved = readFileSync(path.join(directory, "capacity"), "utf8"); } catch { saved = undefined; }
  return wholeNumber(process.env.MOLIS_WORK_SLOTS) ?? wholeNumber(saved) ?? defaultSlotCapacity();
}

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

const describe = (info) => info ? `${info.label} (pid ${info.pid}, ${info.cwd}, since ${new Date(info.since).toLocaleTimeString()})` : "a process that is gone";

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
  const capacity = slotCapacity(directory);
  const slots = [];
  for (let index = 0; ; index += 1) {
    const held = slotPath(directory, index);
    if (index >= capacity && !existsSync(held)) break;
    slots.push(readSlot(held, index));
  }
  const queue = path.join(directory, "heavy.queue");
  mkdirSync(queue, { recursive: true });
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
  return { capacity, slots, holders, holder: holders[0] ?? null, waiting, abandoned: slots[0].abandoned };
}

/**
 * Hands free slots to waiters in arrival order. A waiter whose checkout already holds a slot (or was just given one) is passed
 * over without holding up those behind it. A ticket from the one-slot script only ever takes slot 0, and only from the head.
 */
export function assignSlots({ capacity, slots, waiting }) {
  const busy = new Set(slots.filter((slot) => slot.holder).map((slot) => slot.holder.checkout ?? checkoutOf(slot.holder.cwd)));
  const free = slots.filter((slot) => !slot.holder && slot.index < capacity).sort((a, b) => b.index - a.index);
  const given = new Map();
  for (const [position, entry] of waiting.entries()) {
    if (!free.length) break;
    const checkout = entry.checkout ?? checkoutOf(entry.cwd);
    if (busy.has(checkout)) continue;
    const pick = entry.slots ? 0 : free.findIndex((slot) => slot.index === 0 && position === 0);
    if (pick < 0) continue;
    given.set(entry.pid, free.splice(pick, 1)[0]);
    busy.add(checkout);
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
    if (now !== shown) say(`machine-slot: waiting for a heavy slot (${holders.length}/${state.capacity} held), held by ${now}; ${waiting.length - 1} other(s) queued`);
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

async function main(args) {
  if (args[0] === "status") {
    const { capacity, holders, waiting } = slotState();
    const held = holders.length ? holders.map((holder) => `${holder.kind} ${describe(holder)}`).join(" | ") : "free";
    console.log(`heavy: ${holders.length}/${capacity} occupied; ${held}${waiting.length ? `; waiting: ${waiting.map(describe).join(" | ")}` : ""}`);
    return 0;
  }
  if (args[0] === "capacity" && args.length <= 2) {
    if (args[1] !== undefined) {
      const count = wholeNumber(args[1]);
      if (!count) { console.error("machine-slot: capacity is a whole number of at least 1"); return 2; }
      mkdirSync(slotDirectory(), { recursive: true });
      writeFileSync(path.join(slotDirectory(), "capacity"), `${count}\n`);
    }
    console.log(`heavy: ${slotCapacity()} slot(s)${process.env.MOLIS_WORK_SLOTS ? " (from MOLIS_WORK_SLOTS)" : ""}`);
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
