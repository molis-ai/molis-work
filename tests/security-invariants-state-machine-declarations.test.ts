import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { STATE_VOCABULARIES } from "@molis-ai/molis-work-contracts/platform/state-vocabulary";
import { STATE_RING_FAMILIES } from "@molis-ai/molis-work-contracts/platform/ui";
import { KNOWLEDGE_CARD_STATES } from "@molis-ai/molis-work-contracts/services/knowledge";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { defineStateMachine } from "@molis-ai/molis-work-plugin-sdk/state-machine";
import { createPluginProject, runPluginCli } from "@molis-ai/molis-work-plugin-cli";

const pluginId = "d548d403-af8d-4d35-94f1-9d1c167eac35";
const data = {
  machine_id: pluginId + ".item", version: 1,
  states: { idle: "idle", active: "running", closed: "done" },
  initial: "idle", terminal: ["closed"],
} as const;
const transitions = {
  begin: { from: ["idle"], to: "active" },
  finish: { from: ["active"], to: "closed", trigger: { capability_id: "state-probe.finish" } },
} as const;
const manifest: PluginManifest = {
  plugin_uuid: pluginId, name: "State probe", kind: "app",
  publisher: { publisher_id: "state-probe" },
  entrypoints: [{ deployment: "local", entrypoint: "./must-not-run.mjs" }],
  permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
  ui: { contributions: [] },
};

test("SMP-01 SMP-09 SMP-19 public vocabulary uses only the shared 21 families and platform owners", () => {
  assert.equal(STATE_RING_FAMILIES.length, 21);
  const families = new Set(STATE_RING_FAMILIES.map(({ key }) => key));
  assert.deepEqual(Object.values(STATE_VOCABULARIES).map(({ owner }) => owner), ["plugin-runtime", "local-host", "agent-host", "knowledge", "placement"]);
  for (const { states } of Object.values(STATE_VOCABULARIES)) {
    for (const family of Object.values(states)) assert.ok(families.has(family));
  }
});

test("SMP-03 SMP-07 untrusted declarations reject wrong identity, bounds, shapes and initial or terminal states", () => {
  const invalid = [
    { ...data, machine_id: "platform.plugin-runtime.item" },
    { ...data, machine_id: "io.molis.work.another.item" },
    { ...data, version: 0 }, { ...data, initial: "unknown" }, { ...data, terminal: ["closed", "closed"] },
    { ...data, terminal: ["unknown"] }, { ...data, states: { idle: "made-up" } },
    { ...data, states: Object.fromEntries(Array.from({ length: 65 }, (_, i) => ["s" + i, "idle"])) },
    null,
  ];
  for (const machine of invalid) assert.throws(() => parsePluginManifest({ ...manifest, state_machines: [machine] }), { code: "state_machines.declaration_invalid" });
  // P1-15: extra evolution fields on a state_machines entry are tolerated instead of blocking plugin startup.
  const evolved = parsePluginManifest({ ...manifest, state_machines: [{ ...data, transitions, value: "extra" }] }).state_machines?.[0];
  assert.equal(evolved?.machine_id, data.machine_id);
  assert.equal(evolved?.initial, data.initial);
  assert.deepEqual(evolved?.states, data.states);
  assert.deepEqual(evolved?.terminal, data.terminal);
  for (const machines of [[data, data], Array.from({ length: 33 }, () => data), {}]) {
    assert.throws(() => parsePluginManifest({ ...manifest, state_machines: machines }), { code: "state_machines.declaration_invalid" });
  }
  assert.deepEqual(parsePluginManifest({ ...manifest, state_machines: [data] }).state_machines, [data]);
  assert.equal(parsePluginManifest(manifest).state_machines, undefined);
  const states = { ...data.states, ...Object.fromEntries(Array.from({ length: 65 }, (_, i) => ["s" + i, "idle"])) };
  const many = Array.from({ length: 33 }, (_, index) => ({ ...data, machine_id: pluginId + ".machine" + index, states }));
  assert.deepEqual(parsePluginManifest({ ...manifest, state_machines: many }).state_machines, many);
});

test("SMP-03 SMP-05 SMP-15 definitions check edges and permit a trigger reference before actions are registered", () => {
  const machine = defineStateMachine({ ...data, transitions });
  assert.deepEqual(machine.describe(), data);
  assert.deepEqual(machine.definition.transitions.finish.trigger, transitions.finish.trigger);
  assert.notEqual(machine.definition.transitions.finish.trigger, transitions.finish.trigger);
  assert.ok(Object.isFrozen(machine.definition.transitions.finish.trigger));
  assert.ok(Object.isFrozen(machine.definition.transitions.finish.from));
  const trigger = { capability_id: "7Connector:Probe" };
  assert.deepEqual(defineStateMachine({ ...data, transitions: { ...transitions, finish: { ...transitions.finish, trigger } } }).definition.transitions.finish.trigger, trigger);
  assert.deepEqual(KNOWLEDGE_CARD_STATES, Object.keys(STATE_VOCABULARIES.knowledgeCard.states));
  assert.equal(machine.family("active"), "running");
  assert.equal(machine.next("active", "finish"), "closed");
  assert.equal(machine.can("closed", "begin"), false);
  assert.throws(() => machine.assert("closed", "begin"), { code: "state_machines.transition_invalid" });
  assert.throws(() => defineStateMachine({ ...data, transitions: { ...transitions, reopen: { from: ["closed"], to: "idle" } } }), { code: "state_machines.declaration_invalid" });
  assert.throws(() => defineStateMachine({ ...data, transitions: { begin: transitions.begin } }), { code: "state_machines.declaration_invalid" });
  assert.throws(() => defineStateMachine({ ...data, transitions: { ...transitions, broken: { from: ["idle"], to: "unknown" as never } } }), { code: "state_machines.declaration_invalid" });
  assert.throws(() => defineStateMachine({ ...data, machine_id: "no-dots", transitions }), { code: "state_machines.declaration_invalid" });
});

test("SMP-04 makes and packs the template for a plugin UUID whose first segment starts with a digit", async t => {
  const dir = await mkdtemp(join(tmpdir(), "molis-state-template-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "plugin");
  const id = "2f7c4e19-8d3a-4b6e-9c21-5a0d7e3b8f64";
  const messages: string[] = [];
  const output = { stdout: (line: string) => messages.push(line), stderr: (line: string) => messages.push(line) };
  await createPluginProject({ directory: path, plugin_id: id, publisher_id: "example" });
  assert.equal(await runPluginCli(["pack", path, join(dir, "out.json")], output), 0, messages.join("\n"));
  const created = JSON.parse(await readFile(join(path, "manifest.json"), "utf8")) as PluginManifest;
  assert.equal(created.state_machines?.[0]?.machine_id, id + ".result");
});

test("SMP-05 state changes keep CAS and the caller's authority in the write port", async () => {
  const machine = defineStateMachine({ ...data, transitions });
  const trace: string[] = [];
  const port = {
    beforeEffect: () => { trace.push("authority"); },
    compareAndSet: (expected: string, next: string) => { trace.push(expected + " → " + next); return false; },
  };
  await assert.rejects(machine.apply(port, { expectedFrom: "closed", event: "begin" }), { code: "state_machines.transition_invalid" });
  assert.deepEqual(trace, []);
  await assert.rejects(machine.apply(port, { expectedFrom: "idle", event: "begin" }), { code: "state_machines.state_changed" });
  assert.deepEqual(trace, ["authority", "idle → active"]);
  await assert.rejects(machine.apply({ ...port, beforeEffect() { throw new Error("revoked"); } }, { expectedFrom: "idle", event: "begin" }), /revoked/u);
  assert.deepEqual(trace, ["authority", "idle → active"]);
});

test("SMP-07 SMP-12 pack reads and reports metadata without executing the entrypoint", async t => {
  const dir = await mkdtemp(join(tmpdir(), "molis-state-declarations-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "manifest.json");
  await writeFile(join(dir, "index.mjs"), "throw Error('entrypoint executed')");
  const packManifest = { ...manifest, entrypoints: [{ deployment: "local" as const, entrypoint: "./index.mjs" }] };
  const messages: string[] = [];
  const output = { stdout: (text: string) => messages.push(text), stderr: (text: string) => messages.push(text) };
  await writeFile(path, JSON.stringify({ ...packManifest, state_machines: [data] }));
  assert.equal(await runPluginCli(["pack", dir, join(dir, "out-ok.json")], output), 0, messages.join("\n"));
  assert.deepEqual(JSON.parse(messages.pop()!).state_machines, [data]);
  await writeFile(path, JSON.stringify({ ...packManifest, state_machines: [{ ...data, initial: "missing" }] }));
  assert.equal(await runPluginCli(["pack", dir, join(dir, "out-bad.json")], output), 1);
  assert.equal(JSON.parse(messages.pop()!).code, "state_machines.declaration_invalid");
});
