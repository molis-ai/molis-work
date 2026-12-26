import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { KNOWLEDGE_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/knowledge";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { codingManifest, codingRouteActions } from "@molis-ai/molis-work-plugin-coding";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, recordProjectEnabledConsentAtHome } from "@molis-ai/molis-work-app-local-host/testing";

test("Coding's business surface is redeemed by the project Runtime, owner-bound, and the same code answers its routes", { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "coding-actions-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const project = await catalog.createProject({ display_name: "编码动作", actor_id: "web-user" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("coding"), actor_id: "web-user" });
  catalog.close();
  // The person turned Coding on: its agreement to drive Git (vcs:run, batch 113 #2627) is recorded as their enable records it.
  await recordProjectEnabledConsentAtHome(home, project.project_id, [builtinPluginUuid("coding")]);
  const workspace = { workspace_id: "fixture", canonical_path: await realpath(home), realpath_verified: true as const, display_name: "fixture" };
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, workspaceFor: async () => workspace, workspacesFor: async () => [workspace] });
  // Coding reads the project's folders through `projects.directories.get`, which the Home catalog answers.
  host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  const ref = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const owner: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:read", "artifact:write", "storage:private", "materials:read", "model:invoke", KNOWLEDGE_READ_PERMISSION, "workspace:read", "vcs:run"] };
  const client = host.actionClient(ref);
  const find = (id: string) => codingRouteActions[id]!.definition;
  try {
    const directory = (await client.discover(owner)).filter(row => row.provider.plugin_id === "4195638c-0ef3-4d89-9f95-e97baad5e8c8");
    // Its route actions plus the preview of its run reports (artifact-positioning A4): exactly what the Manifest declares for a person.
    // The text of a fixed result (`coding.results.document`) is declared too, but only a plugin can ask for it (W5-01-CODING-01), so a person's directory does not list it.
    // So is `memory.learning.run` (MEM-FORM): Coding's own durable learning task re-enters it, and its audience is plugins only.
    // And `coding.round.materials`: the platform asks it as a round starts, under that round's own grant.
    const nonPerson = new Set(["coding.results.document", "coding.round.materials", "memory.learning.run"]);
    const forPerson = codingManifest.actions!.filter(row => row.action.audiences.includes("user"));
    assert.deepEqual(forPerson.map(row => row.capability_id).sort(), codingManifest.actions!.map(row => row.capability_id).filter(id => !nonPerson.has(id)).sort());
    assert.deepEqual(directory.map(row => row.capability_id).sort(), forPerson.map(row => row.capability_id).sort());

    const noKnowledge = await client.discover({ ...owner, permissions: owner.permissions.filter(id => id !== KNOWLEDGE_READ_PERMISSION) });
    assert.ok(!noKnowledge.some(row => row.capability_id === "coding.sources.read"), "no cited original without knowledge access");
    const remove = find("coding.remove-worktree");
    assert.deepEqual(remove.action.audiences, ["user"]);
    for (const missing of ["workspace:read", "vcs:run"]) {
      const limited = { ...owner, permissions: owner.permissions.filter(permission => permission !== missing) };
      assert.ok(!(await client.discover(limited)).some(row => row.capability_id === remove.capability_id), `removal hidden without ${missing}`);
    }

    const created = await client.invoke(owner, find("coding.create-session"), { title: "修复登录" }) as { session: { session_id: string; title: string } };
    assert.equal(created.session.title, "修复登录");
    const action = codingManifest.ui.views!.find(view => view.slot === "stage")!.stage_data!.action;
    const stage = codingManifest.actions!.find(row => row.capability_id === action)!;
    const readOnly = { ...owner, permissions: ["artifact:read"] };
    const initial = await client.invoke(readOnly, stage, {}) as { sessions: Array<{ session_id: string; title: string }> };
    assert.deepEqual(Object.keys(initial), ["sessions"]);
    assert.deepEqual(initial.sessions.map(({ session_id, title }) => [session_id, title]), [[created.session.session_id, "修复登录"]]);
    await assert.rejects(client.invoke({ ...owner, actor_id: "somebody-else" }, stage, {}), { code: "actions.owner_mismatch" });
    await assert.rejects(client.invoke({ ...owner, permissions: [] }, stage, {}), { code: "actions.forbidden" });
    await assert.rejects(client.invoke(owner, stage, { project_id: "somewhere-else" }), { code: "actions.input_invalid" });
    const state = await client.invoke(owner, find("coding.state"), {}) as { sessions: Array<{ session_id: string }> };
    assert.ok(state.sessions.some(row => row.session_id === created.session.session_id));
    const read = await client.invoke(owner, find("coding.read-session"), { session_id: created.session.session_id }) as { session: { session_id: string }; runs: unknown[]; input_revision:number };
    assert.equal(read.session.session_id, created.session.session_id);
    assert.deepEqual(read.runs, []);
    const renamed = await client.invoke(owner, find("coding.update-session"), { session_id: created.session.session_id, title: "修复登录超时" }) as { session: { title: string } };
    assert.equal(renamed.session.title, "修复登录超时");
    const update=find("coding.update-session");assert.equal(update.capability_id,"coding.sessions.update");
    const firstDraft=await client.invoke(owner,update,{session_id:created.session.session_id,draft:'首次草稿'}) as {input_revision:number;previous_inputs?:{draft:string;revision:number}};
    assert.equal(firstDraft.input_revision,1);assert.equal(firstDraft.previous_inputs?.revision,0);
    const saved=await client.invoke(owner,update,{session_id:created.session.session_id,draft:'留存当前输入',expected_input_revision:read.input_revision}) as {input_revision:number;previous_inputs?:{draft:string;revision:number}};
    assert.equal(saved.input_revision,2);assert.equal(saved.previous_inputs?.draft,'首次草稿');assert.equal(saved.previous_inputs?.revision,1);
    const revised = await client.invoke(readOnly, stage, {}) as typeof initial;
    assert.equal(revised.sessions[0]!.title, "修复登录超时");
    assert.deepEqual(Object.keys(revised.sessions[0]!).sort(), ["session_id", "state", "title", "updated_at"], "the first paint receives no draft or runtime binding");
    await assert.rejects(client.invoke(owner, find("coding.read-session"), { session_id: "missing" }), { code: "coding.session_unknown", text_key: "coding.error.session-missing" });

    // W2-18-CODING-CONTROL-VERSION-01, RC-01, AC-27-4, AC-28-5, RCPT-321: the expanded control schema has one current versionless capability.
    const control = find("coding.control-run"); assert.equal(control.capability_id, "coding.runs.control");

    // Other identities see the directory rows unavailable; starting rounds never reaches an Agent or MCP client at all.
    const external = (await client.discover({ ...owner, actor_id: "runtime:client", audience: "mcp" })).filter(row => row.provider.plugin_id === "4195638c-0ef3-4d89-9f95-e97baad5e8c8");
    assert.ok(external.length > 0 && external.every(row => !row.availability.available));
    assert.ok(!external.some(row => ["coding.runs.start", "coding.runs.control", "coding.sessions.update", remove.capability_id].includes(row.capability_id)));
    await assert.rejects(client.invoke({ ...owner, actor_id: "runtime:client", audience: "mcp" }, find("coding.state"), {}),
      (error: { code?: string }) => ["actions.owner_mismatch", "actions.forbidden"].includes(error.code ?? ""));
  } finally {
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});
