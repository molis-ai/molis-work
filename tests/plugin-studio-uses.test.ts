import assert from "node:assert/strict";
import test from "node:test";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { studioUses, type StudioCapability, type StudioPlan } from "@molis-ai/molis-work-plugin-studio";
import { packageManifest } from "./fixtures/code-package.js";

// The list of what a draft uses (batch 114-2) is read from the facts: the plan before there is a build, the package after one, the installed copy
// once there is one. Where the plan and the package say different things, each difference is on the list.

const action = (capability_id: string, available = true): StudioCapability => ({ capability_id, provider_id: "p", provider: "Todos", title: `Title of ${capability_id}`, description: "", effect: "local_write", available, input_schema: {} });
const catalog = { actions: [action("todo.create"), action("mail.search", false)], permission: (name: string) => ({ "model:invoke": { asked: true }, "storage:private": { asked: false } } as Record<string, { asked: boolean }>)[name] };
const plan = { steps: [], options: [], pages: [], rules: [], uses: [
  { permission: "model:invoke", reason: "Read the amount" }, { capability_id: "todo.create", reason: "Remind you" }, { capability_id: "mail.search", reason: "Find the missing one", without: "You look for it yourself" },
] } satisfies StudioPlan;
const manifest = (change: Partial<PluginManifest>): PluginManifest => ({ ...packageManifest("Me"), ...change });

test("before a build the list is the plan's, with what is asked for and what is not offered now", () => {
  assert.deepEqual(studioUses(plan, null, undefined, catalog), { from: "plan", uses: [
    { kind: "permission", id: "model:invoke", reason: "Read the amount", asked: true, state: "planned", available: true },
    { kind: "action", id: "todo.create", title: "Title of todo.create", provider: "Todos", reason: "Remind you", asked: false, state: "planned", available: true },
    { kind: "action", id: "mail.search", title: "Title of mail.search", provider: "Todos", reason: "Find the missing one", without: "You look for it yourself", asked: false, state: "planned", available: false },
  ] });
  assert.deepEqual(studioUses(null, null, undefined, catalog), { from: "plan", uses: [] });
});

test("after a build it is the package's, and says what was planned and is not there and what is there and was not planned", () => {
  const built = manifest({ permissions: [{ permission: "storage:private", reason: "Keep them" }, { permission: "model:invoke", reason: "The package's words" }],
    requires: [{ capability_id: "todo.create", optional: true, reason: "Remind" }], local_access: { files: true, reason_text: { key: "x" } } } as Partial<PluginManifest>);
  const { from, uses } = studioUses(plan, built, undefined, catalog);
  assert.equal(from, "package");
  assert.deepEqual(uses.map(({ id, state, asked, reason }) => [id, state, asked, reason]), [
    ["storage:private", "added", false, "Keep them"], ["model:invoke", "written", true, "Read the amount"], ["local:files", "added", true, undefined],
    ["todo.create", "written", false, "Remind you"], ["mail.search", "planned", false, "Find the missing one"],
  ]);
});

test("another plugin's action that is not in the person's space goes by its name, and counts as there when the package brings that plugin along", () => {
  const todo = "e09bb1cc-e709-492a-a1f8-b27ed89514c8", away = { ...catalog, actions: [{ ...action("todo.items.list", false), provider_id: todo, elsewhere: true as const }] };
  const of = (enable_with: boolean, installed = false) => {
    const built = manifest({ requires: [{ capability_id: "todo.items.list", optional: true, reason: "Reads them" }], dependencies: [{ plugin_uuid: todo, enable_with, optional: true, reason: "Reads them" }] } as Partial<PluginManifest>);
    const use = studioUses(null, built, installed ? { manifest: built, trial: true, content: "", off: [] } : undefined, away).uses.find(({ kind }) => kind === "action");
    return [use!.title, use!.provider, use!.available, use!.joins];
  };
  assert.deepEqual(of(true), ["Title of todo.items.list", "Todos", true, true]);
  assert.deepEqual(of(false), ["Title of todo.items.list", "Todos", false, undefined]);
  assert.deepEqual(of(true, true), ["Title of todo.items.list", "Todos", false, undefined], "installed without it, it is missing");
});

test("what the plugin does not start without is told from what it can do without", () => {
  const built = manifest({ requires: [{ capability_id: "todo.create", reason: "Remind" }, { capability_id: "mail.search", optional: true, reason: "Find" }] } as Partial<PluginManifest>);
  for (const installed of [undefined, { manifest: built, trial: true, content: "", off: [] }]) {
    assert.deepEqual(studioUses(null, built, installed, catalog).uses.filter(({ kind }) => kind === "action").map(({ id, needed }) => [id, needed]), [["todo.create", true], ["mail.search", undefined]]);
  }
});

test("once installed it is the installed copy's, with what the person turned off", () => {
  const installed = { manifest: manifest({ permissions: [{ permission: "model:invoke", reason: "Read" }, { permission: "storage:private", reason: "Keep" }] }), trial: false, content: "", off: ["model:invoke"] };
  const { from, uses } = studioUses(plan, manifest({ permissions: [] }), installed, catalog);
  assert.deepEqual([from, uses.map(({ id, state }) => [id, state])], ["installed", [["model:invoke", "off"], ["storage:private", "on"]]]);
});
