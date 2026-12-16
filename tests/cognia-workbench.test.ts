import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

test("RAC-43: the Cognia library follows project membership", async t => {
  // Cognia is a partition plugin (batch 108): it shows in a project that has it and goes when the project takes it out.
  const f = await serveHomeRuntime(t), project = await f.project("One knowledge stage", [builtinPluginUuid("cognia")]);
  const membership = async (method: "POST" | "DELETE") => {
    const { projects } = await (await f.request("/api/settings/project-plugins")).json() as { projects: Array<{ project_id: string; revision: string }> };
    const expected_revision = projects.find(row => row.project_id === project.project_id)!.revision;
    return f.request(`/api/settings/projects/${project.project_id}/plugins`, { method, body: { plugin_id: builtinPluginUuid("cognia"), expected_revision } });
  };
  const library = () => f.request(`/projects/${project.project_id}/api/plugins/${builtinPluginUuid("cognia")}/library`);
  const first = await library();
  assert.equal(first.status, 200);
  assert.deepEqual((await first.json()).items, []);
  assert.equal((await membership("DELETE")).status, 200);
  const removed = await library();
  assert.equal(removed.status, 403);
  assert.equal((await membership("POST")).status, 200);
  const again = await library();
  assert.equal(again.status, 200);
  assert.deepEqual((await again.json()).items, []);
});
