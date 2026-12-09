import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BUILTIN_PLUGIN_IDS } from "@molis-ai/molis-work-app-local-host";
import { BUILTIN_PLUGIN_CATALOG } from "@molis-ai/molis-work-app-workbench";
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

test("113 W1-d every listed action declares one of the five effects, and the reviewed ask-first and program-running lists are exact", { timeout: 180_000 }, async t => {
  const home = await openTestHome(t, { host: { evaluation: true } }), project = await home.createProject("Action effects", BUILTIN_PLUGIN_IDS);
  const effects = new Map<string, unknown>();
  const note = (id: string, effect: unknown) => {
    const prior = effects.get(id);
    assert.ok(prior === undefined || prior === effect, `${id} is listed with two effects: ${String(prior)} and ${String(effect)}`);
    effects.set(id, effect);
  };
  for (const entry of BUILTIN_PLUGIN_CATALOG) for (const definition of entry.manifest.actions ?? []) note(definition.capability_id, definition.action.effect);
  for (const audience of AUDIENCES) for (const [scope, projectId] of [[project.reference, project.project_id], [undefined, null]] as const) {
    for (const view of await home.host.inspectActions({ actor_id: "owner", project_id: projectId, audience, principal: simulatedPrincipal(audience, "owner"), permissions: [] }, scope)) note(view.capability_id, view.action.effect);
  }
  assert.ok(effects.size > 1000, `a Host with every built-in plugin lists its actions (${effects.size})`);
  const unmarked = [...effects].filter(([, effect]) => !(EFFECT_CLASSES as readonly unknown[]).includes(effect)).map(([id]) => id);
  assert.deepEqual(unmarked, [], "every action declares one of the five effects");
  const listed = (effect: EffectClass) => [...effects].filter(([, value]) => value === effect).map(([id]) => id).sort();
  for (const effect of ["exec", "external_send", "destructive"] as const) assert.deepEqual(listed(effect), [...expected[effect]].sort(), effect);
  for (const id of expected.decided_local_write) assert.equal(effects.get(id), "local_write", id);
});
