import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { ActionDefinition, ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginHostServices } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPluginBackgroundClient } from "@molis-ai/molis-work-plugin-runtime";
import { code, codePackageServices, serviceAction, servicesCode } from "./fixtures/code-package-services.js";

// S-67 for `services.background` (PG-017 P3): an installed code package's own code, in its ExtensionHost worker, starts a run of one of its
// own commands in the background. The Host's real client is the only gate (`createPluginBackgroundClient`): the run must be accepted inside
// this installation's own concurrent command that declares `background_job`, with the original caller's authority, and it ends when the
// instance stops. RAC-236 is this slice's.

const STATUS = { capability_id: "example.bg.status", version: 1 };
const declared = (definition: ActionDefinition): ActionDefinition =>
  ({ ...definition, action: { ...definition.action, background_job: { status: STATUS, id: "id", input: "id", state: "state", done: ["done"], failed: ["failed"] } } }) as ActionDefinition;
const START = declared(serviceAction("example.bg.start"));

// The run waits on the Host (`probe.hold`) so the test decides when it reaches its write; what it would write is recorded by the Host.
const CODE = servicesCode({
  "example.bg.start": `
    const handle = await services.background.start(async control => {
      await services.probe.entered(input.id);
      await services.probe.hold(input.id);
      await control.beforeEffect();
      services.probe.wrote(input.id);
      return input.id;
    });
    if (input.cancel) handle.cancel();
    services.probe.handle(input.id, handle);
    return { id: input.id, state: "running" };`,
});

function probe() {
  const entered = new Map<string, PromiseWithResolvers<void>>(), holds = new Map<string, PromiseWithResolvers<void>>();
  const of = (map: Map<string, PromiseWithResolvers<void>>, id: string) => { let item = map.get(id); if (!item) map.set(id, item = Promise.withResolvers<void>()); return item; };
  const wrote: string[] = [], handles = new Map<string, { result: Promise<unknown> }>();
  return {
    wrote, handles,
    entered: (id: string) => of(entered, id).promise,
    release: (id: string) => of(holds, id).resolve(),
    service: {
      async entered(id: string) { of(entered, id).resolve(); },
      async hold(id: string) { await of(holds, id).promise; },
      wrote(id: string) { wrote.push(id); },
      handle(id: string, handle: { result: Promise<unknown> }) { handles.set(id, handle); },
    },
  };
}

async function rig(t: TestContext) {
  const { start } = await codePackageServices(t);
  let active = true;
  const background = createPluginBackgroundClient({ install_id: "install-sbx", installation_generation: "g1", installationPermissions: [],
    assertActive: () => { if (!active) throw Object.assign(new Error("stopped"), { code: "actions.plugin_unavailable" }); }, requireGrant: () => {} });
  const p = probe();
  const started = await start(CODE, { background: background.client, probe: p.service } as unknown as Partial<PluginHostServices>);
  t.after(() => { background.close(); for (const id of ["a", "b", "late", "after", "run", "cancelled"]) p.release(id); });
  const authority = () => Object.assign(async () => {}, { assertCurrent: () => {} });
  const caller = (extra: Partial<ActionExecutionContext> = {}): Partial<ActionExecutionContext> => ({ retainBackgroundAuthority: authority, ...extra });
  return { started, background, probe: p, caller, stop: () => { active = false; background.close(); } };
}

test("S-67 RAC-236 plugin code reaches the real Host client, which refuses outside, undeclared and non-concurrent actions before accepting a legal command", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  await assert.rejects(f.started.call("example.bg.start", { id: "a" }, { definition: START, caller: f.caller(), outside: true }), code("plugin.background_action_required"));
  await assert.rejects(f.started.call("example.bg.start", { id: "a" }, { definition: START, caller: {} }), code("plugin.background_action_required"),
    "a call that cannot keep its caller's authority accepts no run");
  const undeclared = serviceAction("example.bg.start");
  const serial = declared(serviceAction("example.bg.start", { scheduling: "serial" }));
  const query = declared(serviceAction("example.bg.start", { operation: "query" }));
  for (const definition of [undeclared, serial, query]) {
    await assert.rejects(f.started.call("example.bg.start", { id: "a" }, { definition, caller: f.caller() }), code("plugin.background_undeclared"));
  }
  assert.equal(f.probe.handles.size, 0, "the Host refused before any work was accepted");
  assert.deepEqual(await f.started.call("example.bg.start", { id: "b" }, { definition: START, caller: f.caller() }), { id: "b", state: "running" });
  await f.probe.entered("b");
  f.probe.release("b");
  assert.equal(await f.probe.handles.get("b")!.result, "b");
  assert.deepEqual(f.probe.wrote, ["b"], "the legal action's run happened exactly once");
});

test("S-67 RAC-236 stopping during acceptance cancels the late handle and refuses it and subsequent requests", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  const accepting = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const late = f.started.call("example.bg.start", { id: "late" }, { definition: START,
    caller: f.caller({ beforeEffect: async () => { accepting.resolve(); await release.promise; } }) });
  await accepting.promise;
  f.stop();
  release.resolve();
  await assert.rejects(late, code("actions.plugin_unavailable"));
  assert.equal(f.background.activeWorkCount(), 0, "nothing accepted outlives the stop");
  await assert.rejects(f.started.call("example.bg.start", { id: "after" }, { definition: START, caller: f.caller() }), code("actions.plugin_unavailable"));
  assert.equal(f.probe.handles.size, 0, "no handle was given");
  assert.deepEqual(f.probe.wrote, [], "no run happened");
});

test("S-67 RAC-236 stopping the instance ends a run under way, and what it would write after is refused", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  await f.started.call("example.bg.start", { id: "run" }, { definition: START, caller: f.caller() });
  await f.probe.entered("run");
  f.stop();
  f.probe.release("run");
  await assert.rejects(f.probe.handles.get("run")!.result, code("actions.plugin_unavailable"));
  assert.deepEqual(f.probe.wrote, [], "the run wrote nothing after the stop");
  assert.equal(f.background.activeWorkCount(), 0);
});

test("S-67 RAC-236 cancelling a run that is executing ends it, and what it would write after is refused", { timeout: 60_000 }, async t => {
  const f = await rig(t);
  await f.started.call("example.bg.start", { id: "cancelled", cancel: true }, { definition: START, caller: f.caller() });
  f.probe.release("cancelled");
  await assert.rejects(f.probe.handles.get("cancelled")!.result, code("actions.cancelled"));
  assert.deepEqual(f.probe.wrote, [], "the cancelled run wrote nothing");
});
