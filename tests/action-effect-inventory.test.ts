import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BUILTIN_PLUGIN_IDS } from "@molis-ai/molis-work-app-local-host";
import { EFFECT_CLASSES, type ActionAudience, type EffectClass } from "@molis-ai/molis-work-contracts/platform/actions";
import { openTestHome } from "./fixtures/test-home.js";

import { simulatedPrincipal } from "./fixtures/principals.js";
// 113 W1-d & Decision 88 / Ruling 28 D1: what each action does is written on it. Which actions ask before they run (`external_send`,
// `destructive`, C-08) and which start a program on this computer (`exec`) is a decision made per action and reviewed (PR #2477: P line,
// coordinator, T line; Ruling 28 D1 keeps creation-token-guarded `*.discard` actions as one-step `local_write`); this pins that list
// against every action a Host with all built-in plugins lists, so moving an action into or out of these classes is a reviewed change of
// the list, not a side effect. The rest are `read` or `local_write`; the ones whose `local_write` was decided on review are pinned too.
interface Expected { exec: string[]; external_send: string[]; destructive: string[]; decided_local_write: string[] }
const expected = JSON.parse(readFileSync(new URL("./fixtures/action-effects.json", import.meta.url), "utf8")) as Expected;
const AUDIENCES: readonly ActionAudience[] = ["user", "agent", "workflow", "plugin", "mcp"];

/**
 * Serial project or Home operations wait for each other. An action that waits on a model inside its handler must run
 * beside that queue (and commit only against what it read), or one slow reply stalls every other operation.
 * Exceptions are listed with the reason they may stay serial.
 */
const SERIAL_BY_DESIGN: Record<string, string> = {};
const configurationOnly = (id: string) => id.startsWith("scenes.enable:");
const NATIVE_AI_METERED_IDS = [
  "pages.ai",
  "pages.generate",
  "form.questions.draft",
  "dataset.columns.ai",
  "lingguang.conversation.message",
  "cognia.knowledge.query",
  "images.jobs.start",
] as const;

test("113 W1-d every listed action declares one of the five effects, the reviewed ask-first and program-running lists are exact, and every model-waiting action runs concurrently as metered", { timeout: 180_000 }, async t => {
  const home = await openTestHome(t, { host: { evaluation: true } }), project = await home.createProject("Action effects", BUILTIN_PLUGIN_IDS);
  const effects = new Map<string, unknown>();
  const metered = new Map<string, string | undefined>();
  const note = (id: string, effect: unknown) => {
    const prior = effects.get(id);
    assert.ok(prior === undefined || prior === effect, `${id} is listed with two effects: ${String(prior)} and ${String(effect)}`);
    effects.set(id, effect);
  };
  for (const entry of PAGE_REGISTRATIONS) for (const definition of entry.manifest.actions ?? []) note(definition.capability_id, definition.action.effect);
  for (const audience of AUDIENCES) for (const [scope, projectId] of [[project.reference, project.project_id], [undefined, null]] as const) {
    const views = await home.host.inspectActions({ actor_id: "owner", project_id: projectId, audience, principal: simulatedPrincipal(audience, "owner"), permissions: [] }, scope);
    for (const view of views) {
      note(view.capability_id, view.action.effect);
      if ((view.action.execution?.cost === "metered" || view.capability_id === "feed.sources.sync" || view.action.permissions.some(permission => permission === "model:invoke" || permission === "functions:invoke")) && !configurationOnly(view.capability_id)) {
        assert.equal(view.action.execution?.cost, "metered", `${view.capability_id} must disclose its model use`);
        metered.set(`${view.capability_id}`, view.action.scheduling);
      }
    }
    if (scope !== undefined) {
      for (const id of NATIVE_AI_METERED_IDS) {
        const entries = views.filter(item => item.capability_id === id);
        assert.ok(entries.length, `${id} for ${audience}`);
        for (const entry of entries) assert.equal(entry.action.execution?.cost, "metered", `${id} for ${audience}`);
      }
      const history = views.filter(item => item.capability_id === "images.jobs.get");
      assert.ok(history.length, `images.jobs.get for ${audience}`);
      for (const entry of history) assert.notEqual(entry.action.execution?.cost, "metered");
    }
  }
  assert.ok(effects.size > 1000, `a Host with every built-in plugin lists its actions (${effects.size})`);
  const unmarked = [...effects].filter(([, effect]) => !(EFFECT_CLASSES as readonly unknown[]).includes(effect)).map(([id]) => id);
  assert.deepEqual(unmarked, [], "every action declares one of the five effects");
  const listed = (effect: EffectClass) => [...effects].filter(([, value]) => value === effect).map(([id]) => id).sort();
  for (const effect of ["exec", "external_send", "destructive"] as const) assert.deepEqual(listed(effect), [...expected[effect]].sort(), effect);
  for (const id of expected.decided_local_write) assert.equal(effects.get(id), "local_write", id);
  assert.ok(metered.size >= 10, "the directory must actually contain the model actions");
  const serial = [...metered].filter(([, scheduling]) => scheduling !== "concurrent").map(([id]) => id).sort();
  assert.deepEqual(serial, Object.keys(SERIAL_BY_DESIGN).sort());
  assert.equal(metered.get("images.jobs.start"), "concurrent", "Runtime background acceptance uses a concurrent model-authorized action");
});
