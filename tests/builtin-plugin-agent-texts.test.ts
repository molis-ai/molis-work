import assert from "node:assert/strict";
import test from "node:test";
import { BUILTIN_PLUGIN_CATALOG } from "@molis-ai/molis-work-app-workbench";
import { projectRuntimeDeclarations } from "../apps/local-host/dist/plugin-registry.js";
import { BUILTIN_DEFINITIONS, SHIPPED_PARTS } from "./fixtures/builtin-definitions.js";

/**
 * A Manifest names its prompts and methods; the plugin's definition ships their bodies beside it (`prompt_bodies`, `agent_skills`,
 * PG-051). A declared prompt without a body starts an Agent with an empty role, and nothing fails until someone reads the transcript.
 * The other way round is as quiet: a prompt file no Manifest declares is never registered, so it never reaches the person's settings.
 */

test("RAC-192 the built-in definitions are the whole catalog", () => {
  for (const { definition, manifest } of SHIPPED_PARTS) {
    assert.equal(definition.manifest.plugin_uuid, manifest.plugin_uuid);
    assert.deepEqual(definition.manifest.prompts, manifest.prompts, manifest.plugin_uuid);
    assert.deepEqual(definition.manifest.agent, manifest.agent, manifest.plugin_uuid);
    assert.deepEqual(definition.manifest.methods, manifest.methods, manifest.plugin_uuid);
  }
  // A platform part the runtime hosts (`system.*`, Shelf since 44B) ships a definition too, but is no catalog entry.
  const listed = BUILTIN_DEFINITIONS.map(definition => definition.manifest.plugin_uuid)
    .filter(id => !id.startsWith("system.")).sort();
  const catalog = projectRuntimeDeclarations();
  assert.deepEqual(listed, catalog.map(entry => entry.manifest.plugin_uuid).sort(), "include plugins without a workbench surface");
  assert.deepEqual(catalog.filter(entry => entry.workbench).map(entry => entry.manifest.plugin_uuid).sort(),
    BUILTIN_PLUGIN_CATALOG.map(entry => entry.manifest.plugin_uuid).sort(), "the workbench and Host agree on every surface");
});

test("RAC-192 every built-in Agent declaration's definition ships a body for each prompt and method it names", () => {
  const roles = projectRuntimeDeclarations().filter(row => row.manifest.agent).map(row => row.manifest.plugin_uuid).sort();
  assert.deepEqual(BUILTIN_DEFINITIONS.filter(row => row.manifest.agent && !row.manifest.plugin_uuid.startsWith("system."))
    .map(row => row.manifest.plugin_uuid).sort(), roles);
  const declaring = BUILTIN_DEFINITIONS.filter(definition => definition.manifest.prompts?.length || definition.manifest.agent);
  for (const definition of declaring) {
    const declared = definition.manifest.agent, id = definition.manifest.plugin_uuid;
    const body = (prompt: string) => definition.prompt_bodies?.[prompt]?.trim();
    const prompts = (definition.manifest.prompts ?? []).map(prompt => prompt.prompt_id);
    for (const prompt of prompts) assert.ok(body(prompt), `${id} declares prompt ${prompt} without a body`);
    assert.deepEqual(Object.keys(definition.prompt_bodies ?? {}).sort(), [...prompts].sort(), `${id} ships a prompt file nothing declares`);
    if (!declared) continue;
    if (declared.compaction) assert.ok(body(declared.compaction.prompt_id), `${id} declares compaction prompt ${declared.compaction.prompt_id} without a body`);
    if (declared.ending_review) assert.ok(body(declared.ending_review.prompt_id), `${id} declares ending review prompt ${declared.ending_review.prompt_id} without a body`);
    for (const skill of declared.skills ?? []) {
      const method = definition.agent_skills?.find(s => s.skill_id === skill.skill_id);
      assert.ok(method?.body.trim(), `${id} declares method ${skill.skill_id} without a body`);
    }
  }
});

test("RAC-192 a built-in definition whose Manifest declares no Agent ships no Agent texts", () => {
  for (const definition of BUILTIN_DEFINITIONS.filter(item => item.manifest.agent === undefined)) {
    const id = definition.manifest.plugin_uuid;
    assert.deepEqual((definition.manifest.prompts ?? []).filter(prompt => prompt.kind === "agent"), [], `${id} declares role prompts without declaring an Agent`);
    assert.deepEqual(definition.agent_skills ?? [], [], `${id} ships Agent methods without declaring an Agent`);
  }
});
