// 08-3 (specs/archive/skill-packs/spec.md §10, contract-design §4.2): the methods the built-in Todo, Issues and Pages plugins declare in their
// Manifests say when to use them (`description`) and who may pick them (`applies_to`), before C-3 makes both required. Pinned here so a
// new built-in method cannot be added without them, and so none claims Coding while its tools are the business ones Coding does not have.
import assert from "node:assert/strict";
import test from "node:test";
import { isSkillAppliesTo, SKILL_TOOLS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { RESULT_READERS, ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import { AGENT_TOOLS, SURFACE_TOOLS } from "@molis-ai/molis-work-service-agent-host";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { todoManifest } from "@molis-ai/molis-work-plugin-todo";
import { issuesManifest } from "@molis-ai/molis-work-plugin-issues";
import { pptManifest } from "@molis-ai/molis-work-plugin-ppt";
import { pagesManifest } from "@molis-ai/molis-work-plugin-pages";
import { HOST_GOVERNED_TOOLS } from "../horizontal/agent-host/dist/adapters/prologue-action-gateway.js";
import { READ_ROLE_PROMPT } from "../horizontal/agent-host/dist/adapters/prologue-model-switch.js";
import { assertPageWords } from "./fixtures/page-text.js";
import { SHIPPED_REGISTRATIONS } from "./fixtures/shipped-registrations.js";

const PLUGINS = [todoManifest, issuesManifest, pagesManifest, pptManifest];
const methods = PLUGINS.flatMap(manifest => (manifest.methods ?? []).map(method => ({ plugin_id: manifest.plugin_uuid, method })));

test("builtin-methods: built-in plugins declare their methods, each with its own id", () => {
  assert.deepEqual(methods.map(item => item.method.skill_id).sort(), ["issues-capture", "issues-naming", "meeting-notes", "pages-writing", "ppt-compose", "todo-advance", "todo-find-work", "todo-organize"]);
});

// Ordinary English compounds can contain hyphens. Compare identifiers against the actual catalog.
const machineNames = new Set<string>([
  ...AGENT_TOOLS.map(tool => tool.name), ...SURFACE_TOOLS, ...SKILL_TOOLS, ...RESULT_READERS, ROUND_TEXT_READER,
  ...HOST_GOVERNED_TOOLS, READ_ROLE_PROMPT,
  ...SHIPPED_REGISTRATIONS.flatMap(({ manifest }) => (manifest.methods ?? []).map(method => method.skill_id)),
]);
function hasMachineName(text: string): boolean {
  return /[a-z]+\.[a-z]+\.[a-z]+/u.test(text) || (text.match(/[a-z0-9]+(?:-[a-z0-9]+)+/giu) ?? []).some(word => machineNames.has(word.toLowerCase()));
}

test("builtin-methods: ordinary compounds and registered identifiers are distinct", () => {
  assert.equal(hasMachineName("Review background-only items in the to-do list."), false);
  for (const id of ["todo.items.get", "todo-organize", "risk-review", "coding-review-change", "read-capability", "board-wait", "read-file", "change-reversible", "delegate-work", "list-memories", "surface-act"]) {
    assert.equal(hasMachineName("Use " + id + "."), true, id);
  }
});

test("builtin-methods: tool names added when a result or message is too long stay out of descriptions", () => {
  const text = (id: string) => hasMachineName(`Continue with ${id}.`);
  assert.deepEqual(["read-resource", "grep-resource", "read-round-text"].map(text), [true, true, true]);
});

test("builtin-methods: optional role and report tools stay out of descriptions", () => {
  assert.deepEqual(["read-role-prompt", "report-round"].map(id => hasMachineName(`Use ${id}.`)), [true, true]);
});

test("builtin-methods: every method says when to use it and who may pick it, within the limits", () => {
  for (const { plugin_id, method } of methods) {
    const where = `${plugin_id} / ${method.skill_id}`;
    assert.ok(method.description && method.description.trim().length > 0, `${where}: description`);
    assert.ok(isSkillAppliesTo(method.applies_to), `${where}: applies_to`);
    for (const key of ["when_to_use", "when_not_to_use"] as const) {
      const text = method[key];
      assert.ok(text === undefined || text.trim().length > 0, `${where}: ${key}`);
    }
    // A person's words: no skill id, capability id (`todo.items.get`) or tool name (`read-capability`).
    for (const text of [method.description, method.when_to_use, method.when_not_to_use]) {
      assert.ok(!text || !hasMachineName(text), `${where}: system words in "${text}"`);
    }
  }
});

test("builtin-methods: a method with business tools is the Assistant's, never Coding's", () => {
  // The business tools are exactly SKILL_TOOLS; Coding's roles have none of them, and a method's tools never widen a role's host_tools.
  for (const { plugin_id, method } of methods) {
    const usesBusinessTools = method.tools.some(tool => (SKILL_TOOLS as readonly string[]).includes(tool));
    if (usesBusinessTools) assert.equal(method.applies_to, "assistant", `${plugin_id} / ${method.skill_id}: its tools are the business ones, so it is the Assistant's`);
  }
});

test("builtin-methods: every method's words the catalog shows have an English entry", () => {
  for (const manifest of PLUGINS) {
    // Its words are keyed by the prefix its Manifest declares, which is also the folder its language files are in.
    const owner = manifest.ui.locales!.text_prefix!;
    assertPageWords(owner, (manifest.methods ?? []).flatMap(method =>
      (["name", "description", "when_to_use", "when_not_to_use"] as const).filter(field => method[field])
        .map(field => `${owner}.skill.${method.skill_id}.${field.replaceAll("_", "-")}`)));
  }
});

test("builtin-methods: the Manifests still parse with the new fields", () => {
  for (const manifest of PLUGINS) {
    const parsed = parsePluginManifest(JSON.parse(JSON.stringify(manifest)));
    assert.deepEqual(parsed.methods?.map(method => method.applies_to), manifest.methods?.map(method => method.applies_to));
  }
});

// BL-b44-coding-scene-enum: a Manifest's `memory_scene` is the plugin's own scene name, or "common"; the platform's words are refused.
test("BL-b44-coding-scene-enum a Manifest declares its memory scene by name", () => {
  const withScene = (memory_scene: unknown) => () => parsePluginManifest({ ...JSON.parse(JSON.stringify(todoManifest)), memory_scene });
  for (const scene of ["common", "notes", "coding", "a-1"]) assert.equal(withScene(scene)().memory_scene, scene);
  for (const scene of ["assistant", "agent", "both", "Notes", "1notes", "", "x".repeat(41), 7]) assert.throws(withScene(scene), /memory_scene/, String(scene));
});
