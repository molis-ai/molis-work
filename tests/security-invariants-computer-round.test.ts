import assert from "node:assert/strict";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { ComputerSettings, handleComputerHttp } from "@molis-ai/molis-work-app-local-host/testing";
import { ComputerDesk, ComputerRecords } from "@molis-ai/molis-work-service-computer";
import { ALL_PLUGINS_SUBJECT_KEY, capability, subjectKeyOf, type PermissionRevokedEvent } from "@molis-ai/molis-work-contracts/platform/permissions";
import { isHostSurfaceRefusal, type HostSurfaceContext } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { helperTransport } from "./fixtures/surface-transport.js";
import { desktopState, observeSurface, performSurface, surfaceTarget } from "./fixtures/surface-target.js";

const latch = () => { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; };
function context(pluginId?: string) {
  let live = true;
  const denial = new Error("original desktop round revoked");
  const control: HostSurfaceContext = { session_id: "same-session", ...(pluginId ? { plugin_id: pluginId } : {}), beforeEffect() { control.assertCurrent(); }, assertCurrent() { if (!live) throw denial; } };
  return { control, denial, revoke() { live = false; } };
}

async function fixture(t: TestContext, document?: (home: string) => string) {
  const f = await helperTransport(t), started = f.helper.ensure(); await f.connected; f.hello(); await started;
  const settings = new ComputerSettings(f.home); settings.setEnabled(true);
  const records = new ComputerRecords(f.home), revocations = new Set<(event: PermissionRevokedEvent) => void>();
  const desk = new ComputerDesk({ helper: f.helper, settings, records, onRevoked: listener => { revocations.add(listener); return () => { revocations.delete(listener); }; } });
  const surface = desk.driver(); t.after(async () => { await surface.close(); desk.close(); });
  const app = desktopState({ bundle_id: "com.apple.TextEdit", name: "TextEdit", pid: 42, front_pid: 42, active: true, hidden: false,
    window: { title: "Original document", frame: [100, 100, 500, 400], window_id: 7, document: document?.(f.home) ?? "/private/Original.txt" }, windows: [] });
  f.respondWith((op, params) => {
    if (op === "monitor") return { watching: params.on === true };
    if (op === "app.open" || op === "app.state") return app;
    if (op === "apps.running" || op === "apps.installed") return { apps: [app] };
    if (op === "focused.field") return { name: "Original field", secure: false };
    if (op === "document") return { path: app.window.document };
    if (op === "observe.tree") return { window: app.window, nodes: [{ role: "AXButton", name: "Save", depth: 0, frame: [110, 110, 50, 30] }], truncated: false, menus: [] };
    if (op === "observe.screenshot") return { png: Buffer.from("redacted original window").toString("base64"), included_pids: [42], password_fields: 0, masked: 0 };
    if (op === "observe.ocr") return { lines: [] };
    if (op.startsWith("input.")) return { done: true };
    return {};
  });
  const open = async (original: ReturnType<typeof context>) => {
    surface.describeRound!(original.control, { run_id: "run-original", project_id: "project", goal: "Edit original document" });
    await performSurface(surface, { what: "app", app: app.bundle_id }, original.control);
    const id = desk.state().record_id; assert.ok(id); return id;
  };
  return { ...f, desk, revocations, records, surface, settings, app, open,
    inputs: () => f.frames.filter(frame => frame.op.startsWith("input.") || frame.op === "app.open" || frame.op === "file.give") };
}

test("APR-11: desktop readiness losing its original authority starts no record and sends no monitor", { timeout: 15_000 }, async t => {
  const f = await fixture(t), original = context(), barrier = latch(), ensure = f.helper.ensure.bind(f.helper);
  t.mock.method(f.helper, "ensure", async () => { await barrier.promise; return ensure(); });
  const rejected = assert.rejects(observeSurface(f.surface, "accessibility-tree", original.control), error => error === original.denial);
  await setImmediate(); original.revoke(); barrier.release(); await rejected;
  assert.equal(f.desk.state().record_id, null); assert.equal(f.frames.length, 0);
});

test("APR-11: the native helper final socket fence rejects a revocation caused during serialization", { timeout: 15_000 }, async t => {
  const f = await fixture(t), original = context(); let dispatches = 0;
  await assert.rejects(f.helper.call("input.text", { toJSON() { original.revoke(); return { text: "never sent" }; } }, undefined,
    original.control.assertCurrent, () => { dispatches++; }), error => error === original.denial);
  assert.deepEqual(f.frames, []); assert.equal(dispatches, 0);
});

test("APR-11: desktop drivers are stable but records and targets belong to the exact same-session context", { timeout: 15_000 }, async t => {
  const f = await fixture(t), old = context(), next = context(); assert.equal(f.desk.driver(), f.surface);
  const oldId = await f.open(old); await assert.rejects(f.surface.identity(next.control), error => isHostSurfaceRefusal(error) && error.refusal === "driver-unavailable");
  await f.surface.release!(old.control, "completed");
  const newId = await f.open(next); assert.notEqual(newId, oldId);
  await f.surface.release!(old.control, "failed");
  assert.equal(f.desk.state().record_id, newId); assert.equal(f.desk.state().target?.bundle_id, f.app.bundle_id);
  await assert.rejects(observeSurface(f.surface, "screenshot", old.control), { code: "computer.driver_unavailable", text_key: "workbench.computer.error.release" });
  assert.equal(f.records.get(newId)?.outcome, null); assert.equal(f.records.get(newId)?.ended_at, null);
  assert.ok(f.records.get(oldId)?.ended_at);
});

test("S-surface-computer-round a holder no longer allowed gives the computer to the next round that asks, unless the person has it", { timeout: 15_000 }, async t => {
  const f = await fixture(t), holder = context(), other = context(); let allowed = true;
  const { assertCurrent } = holder.control;
  Object.assign(holder.control, { withdrawn: () => !allowed, assertCurrent() { assertCurrent(); if (!allowed) throw new Error("switched off"); } });
  const held = await f.open(holder), seen = await surfaceTarget(f.surface, holder.control);
  assert.equal((await f.surface.readiness!(other.control).catch(error => error))?.refusal, "driver-unavailable", "in use while it is allowed");
  allowed = false; f.desk.takeOver();
  await assert.rejects(f.open(other), error => isHostSurfaceRefusal(error), "the person has it: nobody else gets it");
  assert.equal(f.desk.state().record_id, held);
  f.desk.handBack();
  assert.equal(await f.surface.readiness!(other.control), null);
  const next = await f.open(other);
  assert.notEqual(next, held); assert.equal(f.records.get(held)?.outcome, "stopped"); assert.equal(f.records.get(next)?.outcome, null);
  allowed = true;
  await assert.rejects(f.open(holder), error => isHostSurfaceRefusal(error), "allowed again, it waits like any other");
  await f.surface.release!(other.control, "completed");
  const before = f.inputs().length;
  await assert.rejects(performSurface(f.surface, { what: "key", keys: ["Enter"] }, holder.control, seen), error => isHostSurfaceRefusal(error), "what it saw before is void");
  assert.equal(f.inputs().length, before);
  const again = await f.open(holder);
  assert.equal(f.records.get(again)?.goal, "Edit original document", "its new record still names what it is for");
});

test("APR-11: an old desktop observation cannot record or deliver into the replacement round", { timeout: 15_000 }, async t => {
  const f = await fixture(t), old = context(), next = context(), oldId = await f.open(old);
  const barrier = f.holdNext("observe.screenshot");
  const rejected = assert.rejects(observeSurface(f.surface, "screenshot", old.control), { code: "computer.driver_unavailable", text_key: "workbench.computer.error.release" });
  await barrier.reached; await f.surface.release!(old.control, "stopped");
  const oldSaved = f.records.get(oldId), newId = await f.open(next), newSaved = f.records.get(newId);
  let delivered = 0; const off = f.desk.onFrame(() => { delivered++; });
  barrier.release({ png: Buffer.from("late old frame").toString("base64"), included_pids: [42], password_fields: 0, masked: 0 }); await rejected; off();
  assert.equal(delivered, 0); assert.deepEqual(f.records.get(oldId), oldSaved); assert.deepEqual(f.records.get(newId), newSaved);
  assert.equal(f.surface.masked(new TextEncoder().encode("late old frame")), false);
});

test("APR-11: a delayed old monitor-off cannot disable monitoring for a later lease", { timeout: 15_000 }, async t => {
  const f = await fixture(t), old = context(), next = context(); await f.open(old);
  const barrier = latch(), reached = latch(), ensure = f.helper.ensure.bind(f.helper); let first = true;
  t.mock.method(f.helper, "ensure", async () => {
    if (first) { first = false; reached.release(); await barrier.promise; } return ensure();
  });
  await f.surface.release!(old.control); await reached.promise;
  await f.open(next); barrier.release(); await setImmediate(); await setImmediate();
  assert.equal(f.frames.filter(frame => frame.op === "monitor" && frame.params.on === false).length, 0);
  assert.equal(f.frames.filter(frame => frame.op === "monitor" && frame.params.on === true).length, 2);
});

test("APR-11: an exited app never silently retargets the approved action to a new process", { timeout: 15_000 }, async t => {
  const f = await fixture(t), original = context(); await f.open(original);
  const expected = await surfaceTarget(f.surface, original.control);
  const before = f.frames.length, barrier = f.holdNext("app.state");
  const rejected = assert.rejects(performSurface(f.surface, { what: "key", keys: ["Enter"] }, original.control, expected), { code: "computer.outside_target", text_key: "workbench.computer.error.app-gone" });
  await barrier.reached; barrier.reject("app.gone", "original app exited"); await rejected;
  assert.equal(f.frames.slice(before).some(frame => frame.op === "apps.running" || frame.op.startsWith("input.")), false);
  assert.equal(f.desk.target()?.pid, 42);
});

test("APR-13: desktop focus failures and malformed replies refuse instead of approving a blank field", { timeout: 15_000 }, async t => {
  const f = await fixture(t), original = context(); await f.open(original);
  const fail = f.holdNext("focused.field"), rejected = assert.rejects(surfaceTarget(f.surface, original.control).then(expected => f.surface.focusedField!(original.control, expected)), { code: "computer.outside_target", text_key: "workbench.computer.error.field" });
  await fail.reached; fail.reject("field.none", "original field unreadable"); await rejected;
  const invalid = f.holdNext("focused.field"), malformed = assert.rejects(surfaceTarget(f.surface, original.control).then(expected => f.surface.focusedField!(original.control, expected)), { code: "computer.driver_unavailable", text_key: "workbench.computer.error.field" });
  await invalid.reached; invalid.release({}); await malformed;
  assert.equal(f.inputs().filter(frame => frame.op.startsWith("input.")).length, 0);
});

test("APR-11: a dispatched desktop key stays partial after revoke and adds no failed business record", { timeout: 15_000 }, async t => {
  const f = await fixture(t), original = context(), id = await f.open(original);
  const saved = f.records.get(id), barrier = f.holdNext("input.key");
  const rejected = assert.rejects(performSurface(f.surface, { what: "key", keys: ["Enter"] }, original.control), error => isHostSurfaceRefusal(error) && error.partial === true);
  await barrier.reached; original.revoke(); barrier.reject("helper.failed", "completion unknown"); await rejected;
  assert.deepEqual(f.records.get(id), saved);
  assert.equal(f.inputs().filter(frame => frame.op === "input.key").length, 1);
});

test("APR-11: a paused person's preview is bound to its original lease while a late input event cannot pause the next", { timeout: 15_000 }, async t => {
  const f = await fixture(t), old = context(), next = context(); await f.open(old); f.desk.pause();
  let frames = 0; const off = f.desk.onFrame(() => { frames++; });
  await f.desk.refreshFrame(); assert.equal(frames, 1); f.desk.handBack();
  const probe = f.holdNext("app.state");
  f.event({ event: "input", kind: "key", at: Date.now(), point: [0, 0], front_pid: 42 }); await probe.reached;
  await f.surface.release!(old.control); const id = await f.open(next), saved = f.records.get(id);
  probe.release(f.app); await setImmediate(); await setImmediate(); off();
  assert.equal(f.desk.state().control.mode, "assistant"); assert.deepEqual(f.records.get(id), saved);
});

test("APR-11: naming another desktop round never takes the lease or prevents the current browser-capable round from attaching", { timeout: 15_000 }, async t => {
  const f = await fixture(t), named = context(), used = context();
  f.surface.describeRound!(named.control, { run_id: "named-only", project_id: "one", goal: "Not using the computer" });
  assert.equal(f.desk.holding(), null);
  const id = await f.open(used);
  f.surface.noteRun!(named.control, "still-named-only");
  assert.equal(f.desk.state().record_id, id);
  await f.surface.release!(named.control); assert.equal(f.desk.state().record_id, id);
});

test("APR-11: concurrent same-round use waits for actual monitor confirmation and retries a refused installation", { timeout: 15_000 }, async t => {
  const f = await fixture(t), original = context(), monitor = f.holdNext("monitor");
  const one = assert.rejects(performSurface(f.surface, { what: "app", app: f.app.bundle_id }, original.control), { code: "computer.driver_unavailable", text_key: "workbench.computer.error.monitor" });
  await monitor.reached;
  const two = assert.rejects(observeSurface(f.surface, "accessibility-tree", original.control), { code: "computer.driver_unavailable", text_key: "workbench.computer.error.monitor" });
  await new Promise(resolve => setTimeout(resolve, 20)); assert.deepEqual(f.inputs(), []);
  assert.equal(f.frames.filter(frame => frame.op === "monitor").length, 1);
  monitor.release({ watching: false }); await one; await two; assert.deepEqual(f.inputs(), []);
  await f.open(original);
  assert.equal(f.frames.filter(frame => frame.op === "monitor").length, 2); assert.equal(f.inputs().length, 1);
});

test("APR-11: a pause and hand-back during a focused-field read cannot revive the original text operation", { timeout: 15_000 }, async t => {
  const f = await fixture(t), original = context(), id = await f.open(original), saved = f.records.get(id), field = f.holdNext("focused.field");
  const rejected = assert.rejects(performSurface(f.surface, { what: "text", text: "old text" }, original.control), { code: "computer.outside_target", text_key: "workbench.computer.error.observation-expired" });
  await field.reached; f.desk.pause(); f.desk.handBack(); field.release(); await rejected;
  assert.equal(f.inputs().filter(frame => frame.op === "input.text").length, 0); assert.deepEqual(f.records.get(id), saved);
});

test("APR-11: forbidding the original app during a focused-field read rejects the final input frame", { timeout: 15_000 }, async t => {
  const f = await fixture(t), original = context(); await f.open(original);
  const field = f.holdNext("focused.field"), rejected = assert.rejects(performSurface(f.surface, { what: "text", text: "old text" }, original.control), { code: "computer.outside_target", text_key: "workbench.computer.error.blocked" });
  await field.reached; f.settings.forbid(f.app); field.release(); await rejected;
  assert.equal(f.inputs().filter(frame => frame.op === "input.text").length, 0);
});


test("APR-11: switching the same app during a focused-field read invalidates only the original operation", { timeout: 15_000 }, async t => {
  const f = await fixture(t), original = context(); await f.open(original);
  const field = f.holdNext("focused.field"), rejected = assert.rejects(performSurface(f.surface, { what: "text", text: "old text" }, original.control), { code: "computer.outside_target", text_key: "workbench.computer.error.observation-expired" });
  await field.reached;
  await performSurface(f.surface, { what: "app", app: f.app.bundle_id }, original.control);
  const saved = f.records.get(f.desk.state().record_id!);
  field.release(); await rejected;
  assert.equal(f.inputs().filter(frame => frame.op === "input.text").length, 0);
  assert.deepEqual(f.records.get(saved!.id), saved);
});

test("APR-11: a reconnected helper requires a new confirmed monitor before another input", { timeout: 15_000 }, async t => {
  const f = await fixture(t), original = context(); await f.open(original);
  const generation = f.helper.generation, before = f.inputs().length, beforeFrames = f.frames.length;
  await f.disconnect();
  const next = f.nextConnection(), monitor = f.holdNext("monitor");
  const rejected = assert.rejects(performSurface(f.surface, { what: "key", keys: ["Enter"] }, original.control), { code: "computer.driver_unavailable", text_key: "workbench.computer.error.monitor" });
  await next; f.hello(); await monitor.reached;
  assert.equal(f.helper.generation, generation + 1); assert.equal(f.inputs().length, before);
  assert.deepEqual(f.frames.slice(beforeFrames).map(frame => frame.op), ["monitor"]);
  monitor.release({ watching: false }); await rejected;
  assert.equal(f.inputs().length, before);
  await performSurface(f.surface, { what: "key", keys: ["Enter"] }, original.control);
  assert.equal(f.frames.filter(frame => frame.op === "monitor" && frame.params.on === true).length, 3);
  assert.equal(f.inputs().length, before + 1);
});

test("APR-11: a helper's explicit zero-effect refusal differs from an unknown dispatched input", { timeout: 15_000 }, async t => {
  const f = await fixture(t), original = context(); await f.open(original);
  const known = f.holdNext("input.key");
  const refused = assert.rejects(performSurface(f.surface, { what: "key", keys: ["Enter"] }, original.control), error => isHostSurfaceRefusal(error) && error.partial === false);
  await known.reached; known.reject("field.password", "protected field before input", false); await refused;
  const unknown = f.holdNext("input.key");
  const uncertain = assert.rejects(performSurface(f.surface, { what: "key", keys: ["Escape"] }, original.control), error => isHostSurfaceRefusal(error) && error.partial === true);
  await unknown.reached; unknown.reject("computer.crashed", "lost original response"); await uncertain;
  assert.equal(f.inputs().filter(frame => frame.op === "input.key").length, 2);
});


test("APR-11: revoking input-monitoring permission during a field read refuses the final frame even with watching true", { timeout: 15_000 }, async t => {
  const f = await fixture(t), original = context(), id = await f.open(original), saved = f.records.get(id);
  const field = f.holdNext("focused.field"), rejected = assert.rejects(performSurface(f.surface, { what: "text", text: "revoked text" }, original.control), { code: "computer.driver_unavailable", text_key: "workbench.computer.error.permissions" });
  await field.reached;
  const status = f.helper.status()!;
  f.event({ ...status, event: "status", watching: true, permissions: { ...status.permissions, input_monitoring: false } });
  await setImmediate(); await setImmediate(); field.release(); await rejected;
  assert.equal(f.inputs().filter(frame => frame.op === "input.text").length, 0); assert.deepEqual(f.records.get(id), saved);
});

test("APR-11: a destination created while reading the source refuses the copy with no partial write or injection timestamp", { timeout: 15_000 }, async t => {
  const f = await fixture(t, home => join(home, "original.txt")), original = context(); await f.open(original);
  t.mock.method(os, "homedir", () => f.home);
  const downloads = join(f.home, "Downloads"), source = join(f.home, "original.txt"), destination = join(downloads, "result.txt");
  await mkdir(downloads); await writeFile(source, "source content");
  const document = f.holdNext("document");
  const rejected = assert.rejects(performSurface(f.surface, { what: "download", to: ["result.txt"] }, original.control), error =>
    error instanceof Error && /EEXIST/u.test(error.message) && !isHostSurfaceRefusal(error));
  await document.reached; await writeFile(destination, "existing file stays"); document.release({ path: source }); await rejected;
  assert.equal(await readFile(destination, "utf8"), "existing file stays");
});


test("APR-11: a synchronous activity listener revoking the round refuses before the actual file copy", { timeout: 15_000 }, async t => {
  const f = await fixture(t, home => join(home, "source.txt")), original = context(); await f.open(original);
  t.mock.method(os, "homedir", () => f.home);
  const downloads = join(f.home, "Downloads"), source = join(f.home, "source.txt"), destination = join(downloads, "result.txt");
  await mkdir(downloads); await writeFile(source, "never copied");
  const off = f.desk.onState(state => { if (state.control.activity?.summary.includes("获取")) original.revoke(); });
  const document = f.holdNext("document"), rejected = assert.rejects(performSurface(f.surface, { what: "download", to: ["result.txt"] }, original.control), error => error === original.denial);
  await document.reached; document.release({ path: source }); await rejected; off();
  await assert.rejects(readFile(destination), { code: "ENOENT" });
});


test("APR-11: watch_failed on the same helper connection requires successful monitoring before the next input", { timeout: 15_000 }, async t => {
  const f = await fixture(t), original = context(); await f.open(original);
  const generation = f.helper.generation, before = f.inputs().length, beforeFrames = f.frames.length;
  f.event({ event: "watch_failed" }); await setImmediate(); await setImmediate();
  const monitor = f.holdNext("monitor");
  const next = performSurface(f.surface, { what: "key", keys: ["Enter"] }, original.control);
  await monitor.reached;
  assert.equal(f.helper.generation, generation); assert.equal(f.inputs().length, before);
  assert.deepEqual(f.frames.slice(beforeFrames).map(frame => frame.op), ["monitor"]);
  monitor.release({ watching: true }); await next;
  assert.equal(f.frames.filter(frame => frame.op === "monitor" && frame.params.on === true).length, 2);
  assert.equal(f.inputs().length, before + 1);
});

test("the native partial flag takes precedence over a generic presence refusal", { timeout: 15_000 }, async t => {
  const f = await fixture(t), original = context(); await f.open(original);
  for (const partial of [false, true]) {
    const held = f.holdNext("input.key");
    const refused = assert.rejects(performSurface(f.surface, { what: "key", keys: ["Enter"] }, original.control),
      error => isHostSurfaceRefusal(error) && error.partial === partial && error.refusal === "screen-locked");
    await held.reached;
    held.reject("presence.unavailable", "availability changed", partial);
    await refused;
  }
});

test("a round the Host was closed on, or a process that went away under, ends its record as stopped, so its pictures go after the usual time", { timeout: 15_000 }, async t => {
  const f = await fixture(t), closing = context(), id = await f.open(closing);
  await observeSurface(f.surface, "screenshot", closing.control);
  const shot = f.records.get(id)!.steps.find(step => step.shot)!.shot!;
  f.desk.close();
  const closed = f.records.get(id)!;
  assert.equal(closed.outcome, "stopped"); assert.ok(closed.ended_at);
  await f.surface.release!(closing.control, "completed");
  assert.deepEqual(f.records.get(id), closed, "the round letting go afterwards changes nothing");

  // A crash leaves the record open; the Host that starts next ends it at its last step, not at the time it noticed.
  const crashed = f.records.start({ session_id: "crashed", run_id: null, project_id: null, goal: "Edit" });
  const file = join(f.home, "computer", "records", crashed.id, "record.json"), at = "2026-01-02T03:04:05.000Z";
  f.records.step(crashed.id, { kind: "look", app: null, summary: "Looked" }, new Uint8Array([1]));
  f.records.step(crashed.id, { kind: "refused", app: null, summary: "Refused" });
  const open = JSON.parse(await readFile(file, "utf8")) as { steps: Array<Record<string, unknown>> };
  await writeFile(file, JSON.stringify({ ...open, steps: open.steps.map(step => ({ ...step, at })) }));
  assert.equal(f.records.sweep(Date.parse(at) + 365 * 86_400_000), 0, "a round that may still run keeps its pictures");
  f.records.endInterrupted();
  const ended = f.records.get(crashed.id)!;
  assert.deepEqual([ended.outcome, ended.ended_at, ended.unfinished], ["stopped", at, [1]]);
  assert.deepEqual(f.records.get(id), closed, "a record that had ended stays as it was");
  assert.equal(f.records.sweep(Date.parse(at) + 31 * 86_400_000), 1);
  assert.equal(f.records.shot(crashed.id, "001.png"), null);
  assert.ok(f.records.shot(id, shot), "the round closed today keeps its own for its own time");
});

for (const withdrawal of ["switch", "grant"] as const) test(`turning computer use off by its ${withdrawal} while no round holds the computer leaves nothing to hand back`, { timeout: 15_000 }, async t => {
  const f = await fixture(t), first = context(), second = context();
  const server = createServer((request, response) => { void handleComputerHttp(request, response, new URL(request.url!, "http://127.0.0.1"),
    { settings: f.settings, helper: f.helper, desk: f.desk, records: f.records, shelf: () => { throw new Error("not used"); }, endRound: async () => {} }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); t.after(() => { server.close(); });
  const off = async () => {
    if (withdrawal === "grant") {
      f.settings.setEnabled(false);
      for (const listener of f.revocations) listener({ capability: capability.operateComputer, subjectKey: "assistant", scopeKey: "home", grantId: "grant" });
      return;
    }
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/computer/settings`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: false }) });
    assert.deepEqual([response.status, await response.json()], [200, { enabled: false }]);
  };
  await off();
  assert.equal(f.desk.state().control.mode, "idle");
  await assert.rejects(f.open(first), error => isHostSurfaceRefusal(error) && error.refusal === "driver-unavailable", "off is still refused");
  f.settings.setEnabled(true);
  await f.open(first);
  assert.equal(f.desk.state().control.mode, "assistant", "the next round simply starts");

  // With a round on the computer it stops at once and waits for the person (C-07, C-09).
  await off();
  assert.notEqual(f.desk.state().control.mode, "assistant");
  f.settings.setEnabled(true);
  await assert.rejects(performSurface(f.surface, { what: "key", keys: ["Enter"] }, first.control), error => isHostSurfaceRefusal(error) && error.refusal === "person-present");
  await f.surface.release!(first.control, "stopped");
  await assert.rejects(f.open(second), error => isHostSurfaceRefusal(error) && error.refusal === "person-present");
  f.desk.handBack();
  await f.open(second);

  // The person's own emergency stop waits for them even when nothing runs (C-07).
  await f.surface.release!(second.control, "completed");
  f.desk.panicStop();
  await assert.rejects(f.open(context()), error => isHostSurfaceRefusal(error) && error.refusal === "person-present");
});

test("S-surface-computer-round those who wait have the computer in the order they came, and one that failed to begin does not hold up the rest", { timeout: 15_000 }, async t => {
  const f = await fixture(t), [first, second, third, late] = [context(), context(), context(), context()], ends: string[] = [];
  await f.open(first);
  const wait = (name: string, who: ReturnType<typeof context>) => { const off = f.surface.onWaitChanged!(() => undefined, who.control); return () => { ends.push(name); off(); }; };
  const over2 = wait("second", second), over3 = wait("third", third);
  assert.deepEqual([f.surface.waitsFor!(second.control), f.surface.waitsFor!(third.control), f.surface.waitsFor!(first.control)], ["turn", "turn", null]);
  assert.equal(f.desk.state().queue.length, 2);
  await f.surface.release!(first.control, "completed");
  assert.deepEqual([f.surface.waitsFor!(second.control), f.surface.waitsFor!(third.control), f.surface.waitsFor!(late.control)], [null, "turn", "turn"], "free, it is still the next one's");
  over2();
  assert.deepEqual([f.surface.waitsFor!(second.control), f.surface.waitsFor!(third.control)], [null, "turn"], "its look is on the way");
  await assert.rejects(observeSurface(f.surface, "screenshot", late.control), { code: "computer.person_present", text_key: "workbench.computer.error.busy" });
  const now = Date.now; t.mock.method(Date, "now", () => now() + 15_000);
  assert.equal(f.surface.waitsFor!(third.control), null, "the one before never began");
  over3(); await f.open(third);
  assert.deepEqual([f.desk.state().queue, f.surface.waitsFor!(late.control)], [[], "turn"]);
});

test("S-surface-computer-round two that come to a free computer at once: the second waits for the first, whose look has not begun", { timeout: 15_000 }, async t => {
  const f = await fixture(t), [first, second] = [context(), context()];
  f.surface.turned!(first.control, false); f.surface.turned!(second.control, false);
  assert.deepEqual([f.surface.waitsFor!(first.control), f.surface.waitsFor!(second.control)], [null, "turn"]);
  await f.open(first);
  assert.equal(f.surface.waitsFor!(second.control), "turn");
  await f.surface.release!(first.control, "completed");
  assert.equal(f.surface.waitsFor!(second.control), null);
});

test("S-surface-computer-round a round at something else for a minute gives the computer to the next that waits; thinking and waiting for an answer do not count, and nobody waiting takes nothing", { timeout: 15_000 }, async t => {
  const f = await fixture(t), holder = context(), next = context(), now = Date.now; let ahead = 0;
  t.mock.method(Date, "now", () => now() + ahead);
  const record = await f.open(holder), seen = await surfaceTarget(f.surface, holder.control);
  const over = f.surface.onWaitChanged!(() => undefined, next.control);
  ahead += 300_000;
  assert.equal(f.surface.waitsFor!(next.control), "turn", "its last step was on the computer, however long ago");
  f.surface.turned!(holder.control, true); ahead += 59_000; f.surface.turned!(holder.control, true);
  assert.equal(f.surface.waitsFor!(next.control), "turn");
  f.surface.turned!(holder.control, false); ahead += 59_000;
  assert.equal(f.surface.waitsFor!(next.control), "turn", "it came back");
  f.surface.turned!(holder.control, true); ahead += 60_000;
  assert.equal(f.surface.waitsFor!(next.control), null);
  assert.equal(f.desk.state().record_id, record, "it keeps the computer until the next one really looks");
  over(); await f.open(next);
  assert.equal(f.records.get(record)!.outcome, "yielded", "nobody stopped it");
  await assert.rejects(performSurface(f.surface, { what: "key", keys: ["Enter"] }, holder.control, seen), (error: unknown) => isHostSurfaceRefusal(error), "what it saw is void");
  assert.equal(f.surface.waitsFor!(holder.control), "turn");
  // With nobody waiting it may be away as long as it likes.
  f.surface.turned!(next.control, true); ahead += 600_000;
  await observeSurface(f.surface, "screenshot", next.control);
});

test("S-surface-computer-round only the time its other steps take counts as being at something else: not the model thinking, nor a step that waits for an answer", { timeout: 15_000 }, async t => {
  const f = await fixture(t), holder = context(), next = context(), now = Date.now; let ahead = 0;
  t.mock.method(Date, "now", () => now() + ahead);
  await f.open(holder); f.surface.onWaitChanged!(() => undefined, next.control);
  const another = (state: "doing" | "asking" | "thinking", ms: number) => { f.surface.step!(holder.control, state); ahead += ms; return f.surface.waitsFor!(next.control); };
  f.surface.turned!(holder.control, true);
  assert.equal(another("doing", 1_000), "turn");
  assert.equal(another("thinking", 300_000), "turn", "one short step, and then a long thought");
  f.surface.turned!(holder.control, true);
  assert.equal(another("asking", 300_000), "turn", "its next one waits for the person");
  f.surface.turned!(holder.control, true); ahead += 300_000;
  assert.equal(f.surface.waitsFor!(next.control), "turn", "and so it does while one beside it begins");
  assert.equal(another("doing", 50_000), "turn");
  assert.equal(another("thinking", 300_000), "turn");
  assert.equal(another("doing", 10_000), null, "a minute of other steps, however it was spread");
  f.surface.turned!(holder.control, false);
  assert.equal(another("doing", 300_000), "turn", "at the computer again, nothing of it counts");
});

test("S-surface-computer-round what the person took is waited for as theirs only by the round that goes on once they hand it back", { timeout: 15_000 }, async t => {
  const f = await fixture(t), holder = context(), next = context(), last = context();
  const wait = (who: ReturnType<typeof context>) => f.surface.onWaitChanged!(() => undefined, who.control), says = () => [holder, next, last].map(who => f.surface.waitsFor!(who.control));
  await f.open(holder); wait(next); wait(last);
  f.desk.takeOver();
  assert.deepEqual([says(), f.desk.state().control.awaited], [["person", "turn", "turn"], undefined], "nobody goes on: the round that has it is at something else");
  const over = wait(holder);
  assert.equal(f.desk.state().control.awaited, true);
  over();
  assert.equal(f.desk.state().control.awaited, undefined);
  await f.surface.release!(holder.control, "completed");
  assert.deepEqual([says().slice(1), f.desk.state().control.mode, f.desk.state().control.awaited], [["person", "turn"], "taken-over", true], "it is still theirs, and the next in the queue goes on after them");
});

test("S-surface-computer-round the person lets one that waits go first or do without, and what they hold themselves stays theirs until they hand it back", { timeout: 15_000 }, async t => {
  const f = await fixture(t), holder = context(), early = context(), later = context();
  await f.open(holder);
  f.surface.onWaitChanged!(() => undefined, early.control);
  const off = f.surface.onWaitChanged!(() => undefined, later.control), idOf = (at: number) => f.desk.state().queue[at]!.id;
  f.desk.takeOver();
  const held = f.surface.onWaitChanged!(() => undefined, holder.control);
  f.desk.first(idOf(1));
  assert.deepEqual([holder, early, later].map(who => f.surface.waitsFor!(who.control)), ["turn", "turn", "person"], "nobody goes on before they hand it back, and then the one they let go first");
  assert.equal(f.desk.state().control.mode, "taken-over");
  f.desk.handBack();
  assert.deepEqual([holder, early, later].map(who => f.surface.waitsFor!(who.control)), ["turn", "turn", null]);
  assert.equal(f.desk.state().queue.length, 3, "the one that had it waits like the others");
  off(); await f.open(later);
  f.desk.skip(idOf(0));
  assert.deepEqual([f.surface.declined!(early.control), f.surface.declined!(holder.control), f.desk.state().queue.length], [true, false, 1]);
  assert.throws(() => f.desk.skip("gone"), { text_key: "workbench.computer.error.not-waiting" });
  // Now, not once the round is through: the person asked for it.
  f.desk.first(idOf(0));
  assert.equal(f.surface.waitsFor!(holder.control), null); held();
});

test("P2-3② ComputerDesk clears taking on release/panicStop/close and responds to sidePanel revocation", { timeout: 15_000 }, async t => {
  const f = await fixture(t);

  // 1. release() clears a pending `taking` reservation immediately (no 15s TURN_MS stall) and wakes waiters.
  const a1 = context(), a2 = context();
  f.surface.turned!(a1.control, false);
  assert.equal(f.surface.waitsFor!(a2.control), "turn");
  let notified = 0;
  const off = f.surface.onWaitChanged!(() => { notified++; }, a2.control);
  await f.surface.release!(a1.control, "stopped");
  assert.equal(f.surface.waitsFor!(a2.control), null, "release must clear taking immediately");
  assert.ok(notified >= 1, "release clearing taking must notify waiting rounds");
  off();
  await f.surface.release!(a2.control, "stopped");

  // 2. panicStop() clears `taking` so handing back does not stall the next round behind a stopped reservation.
  const b1 = context(), b2 = context();
  f.surface.turned!(b1.control, false);
  assert.equal(f.surface.waitsFor!(b2.control), "turn");
  f.desk.panicStop();
  assert.equal(f.desk.state().control.mode, "taken-over");
  f.desk.handBack();
  assert.equal(f.surface.waitsFor!(b2.control), null, "panicStop must clear taking");

  // 3. capability.sidePanel revocation is scoped by subjectKey:
  //    (a) revoking plugin-a does NOT interrupt an active Assistant or plugin-b lease or taking;
  //    (b) revoking plugin-a (or ALL_PLUGINS_SUBJECT_KEY) stops plugin-a's active lease and clears plugin-a's pending taking.
  const emitSidePanelRevoke = (subjectKey: string, grantId: string) => {
    for (const listener of f.revocations) listener({ capability: capability.sidePanel, subjectKey, scopeKey: "home", grantId });
  };
  const pluginASubject = subjectKeyOf({ kind: "plugin", pluginUuid: "plugin-a" });
  const assistant = context(), pluginB = context("plugin-b"), waiter = context();

  await f.open(assistant);
  emitSidePanelRevoke(pluginASubject, "side-panel-unrelated-assistant");
  assert.equal(f.desk.state().control.mode, "assistant", "plugin-a sidePanel revoke must not stop Assistant lease");
  await performSurface(f.surface, { what: "key", keys: ["Enter"] }, assistant.control);
  await f.surface.release!(assistant.control, "completed");

  await f.open(pluginB);
  emitSidePanelRevoke(pluginASubject, "side-panel-unrelated-plugin");
  assert.equal(f.desk.state().control.mode, "assistant", "plugin-a sidePanel revoke must not stop plugin-b lease");
  await performSurface(f.surface, { what: "key", keys: ["Enter"] }, pluginB.control);
  await f.surface.release!(pluginB.control, "completed");

  const assistantTaking = context(), pluginBTaking = context("plugin-b");
  f.surface.turned!(assistantTaking.control, false);
  emitSidePanelRevoke(pluginASubject, "side-panel-unrelated-assistant-taking");
  assert.equal(f.surface.waitsFor!(waiter.control), "turn", "plugin-a sidePanel revoke must not clear Assistant taking");
  await f.surface.release!(assistantTaking.control, "stopped");

  f.surface.turned!(pluginBTaking.control, false);
  emitSidePanelRevoke(pluginASubject, "side-panel-unrelated-plugin-taking");
  assert.equal(f.surface.waitsFor!(waiter.control), "turn", "plugin-a sidePanel revoke must not clear plugin-b taking");
  await f.surface.release!(pluginBTaking.control, "stopped");

  // Matching plugin-a revocation interrupts plugin-a's active lease via panicStop.
  const pluginA1 = context("plugin-a");
  await f.open(pluginA1);
  assert.equal(f.desk.state().control.mode, "assistant");
  emitSidePanelRevoke(pluginASubject, "side-panel-plugin-a-lease");
  assert.equal(f.desk.state().control.mode, "taken-over");
  await assert.rejects(performSurface(f.surface, { what: "key", keys: ["Enter"] }, pluginA1.control), error => isHostSurfaceRefusal(error) && error.refusal === "person-present");
  await f.surface.release!(pluginA1.control, "stopped");
  f.desk.handBack();
  assert.equal(f.desk.state().control.mode, "idle");

  // ALL_PLUGINS_SUBJECT_KEY revocation also stops plugin-a's active lease.
  const pluginA2 = context("plugin-a");
  await f.open(pluginA2);
  emitSidePanelRevoke(ALL_PLUGINS_SUBJECT_KEY, "side-panel-all-plugins-lease");
  assert.equal(f.desk.state().control.mode, "taken-over");
  await f.surface.release!(pluginA2.control, "stopped");
  f.desk.handBack();
  assert.equal(f.desk.state().control.mode, "idle");

  // Idle sidePanel revocation for plugin-a and ALL_PLUGINS_SUBJECT_KEY clears plugin-a's pending taking without entering taken-over.
  const pluginATaking1 = context("plugin-a");
  f.surface.turned!(pluginATaking1.control, false);
  assert.equal(f.surface.waitsFor!(waiter.control), "turn");
  emitSidePanelRevoke(pluginASubject, "side-panel-plugin-a-taking");
  assert.equal(f.desk.state().control.mode, "idle");
  assert.equal(f.surface.waitsFor!(waiter.control), null, "plugin-a sidePanel revocation must clear plugin-a taking");

  const pluginATaking2 = context("plugin-a");
  f.surface.turned!(pluginATaking2.control, false);
  assert.equal(f.surface.waitsFor!(waiter.control), "turn");
  emitSidePanelRevoke(ALL_PLUGINS_SUBJECT_KEY, "side-panel-all-plugins-taking");
  assert.equal(f.desk.state().control.mode, "idle");
  assert.equal(f.surface.waitsFor!(waiter.control), null, "ALL_PLUGINS sidePanel revocation must clear plugin-a taking");

  // 4. close() clears taking as well.
  const closingTaking = context();
  f.surface.turned!(closingTaking.control, false);
  assert.equal(f.surface.waitsFor!(waiter.control), "turn");
  f.desk.close();
  assert.equal(f.surface.waitsFor!(waiter.control), null);
});
