import { pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL } from "@molis-ai/molis-work-plugin-runtime";
import { LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard, releaseProjectPlugins, handleProjectPluginHttp, openProjectVersionStores, pluginInstallRecords } from "@molis-ai/molis-work-app-local-host/testing";
import { agentHostCapabilities as agent, type AgentRunView, type AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";

import { codingLibrary, codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { draftModel } from "./fixtures/draft-model.js";

const run = (index: number, task: string, over: Record<string, unknown> = {}) => ({
  ref: { session_id: "sdk", run_id: `r${index}` }, phase: "completed", started_at: "2026-09-26T00:00:00.000Z", ended_at: "2026-09-26T00:01:00.000Z",
  frozen: { role_id: "builder", model_id: "m", text_materials: [], model_context: { window_tokens: 100_000, prompt_includes_cache: false } },
  original_input: { written_by: "person", text: task },
  turns: [{ turn_id: "u", kind: "user", text: task, at: null }, { turn_id: "a", kind: "assistant", text: `第 ${index} 轮的结论`, at: null }],
  activity: [{ call_id: `edit-${index}`, name: "edit", activity_kind: "file-change", target: `src/f${index}.ts`, state: "completed", summary: "", at: null, output: "工具原文不带入" }],
  command_outputs: [], usage: { tokens: { input: 1000, output: 100 }, context: { tokens: 85_000, coverage: "reported" } }, awaiting_input: [],
  ...over,
}) as unknown as AgentRunView;

// Batch 109 (install means grant, user decision 2026-11-28): Coding's install holds model:invoke from the one consent at install, and a
// start of the Host's build holds every permission it declares again (install means grant), so there is no product path that switches it
// off. The case that switched it off in the install record and expected the draft refused has no such path any more; what stays is
// that Coding, as installed, drafts the commit message.
test("PG035-07 Coding holds model:invoke as installed, so its commit draft runs and the rest of Coding works", { timeout: 30_000 }, async t => {
  const value = { title: "补上归档", bullets: ["保留原记录", "周报跳过归档项"] };
  const json = JSON.stringify(value);
  let modelText = json;
  const root = mkdtempSync(join(tmpdir(), "coding-draft-grant-")), dbPath = join(root, "board.db");
  // The Home's own Host opens it first, while it is still empty.
  const drafts = await draftModel(t, root, () => ({ text: modelText }));
  seedDemoBoard(dbPath); const store = new LocalProjectDatabase(dbPath);
  const sessions = codingSessions(root, DEMO_PROJECT_ID);
  await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "long", title: "长会话", runtime_id: "prologue", at: new Date().toISOString() });
  await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, "long", "sdk", new Date().toISOString());
  const inDirectory = (index: number, task: string, path: string): AgentRunView => {
    const view = run(index, task);
    return { ...view, frozen: { ...view.frozen, directory: { canonical_path: path, realpath_verified: true } } };
  };
  const earlier = [inDirectory(1, "给习惯加归档", root), inDirectory(2, "周报跳过已归档的习惯", root)];
  const starts: AgentStartRequest[] = [];
  const actions = pluginActions(store, DEMO_PROJECT_ID);
  // Each round wrote one file and the write was applied: what a commit message is drafted from.
  const applied = (view: AgentRunView) => [{ request: { reference: { owner: { kind: "agent-review" as const, project_id: DEMO_PROJECT_ID, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install" }, id: `review-${view.ref.run_id}`, version: "proposal-1" }, review_id: `review-${view.ref.run_id}`, project_id: DEMO_PROJECT_ID, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", run: view.ref, kind: "text-edit",
    document: { kind: "text-edit", target_path: `src/f-${view.ref.run_id}.ts`, exists: true, before_text: "a\n", after_text: "b\n" }, requested_at: "2026-09-26T00:00:00.000Z" },
    receipt: { review_id: `review-${view.ref.run_id}`, status: "approved", decided_by: "web-user", decided_at: "2026-09-26T00:00:30.000Z", note: null, effect_settled: true, effect_error: null } }];
  const host = () => ({ store, ...openProjectVersionStores(store), homeDirectory: root, projectId: DEMO_PROJECT_ID, actions: actions as unknown as ReturnType<typeof pluginActions>, actorId: "web-user",
    escapeHtml: (value: unknown) => String(value), translate: (value: string) => value,
    agentHost: { async invoke<Input, Output>(definition: { capability_id: string }, args: Input): Promise<Output> {
      if (definition.capability_id === projectDirectoryActions.get.capability_id) return [{ workspace_id: "work", canonical_path: root }] as Output;
      if (definition.capability_id === agent.availableRoles.capability_id) return [{ role_id: "builder", available: true }] as Output;
      if (definition.capability_id === agent.listActions.capability_id) return [] as Output;
      if (definition.capability_id === agent.readSession.capability_id) return { runs: earlier.map(item => item.ref) } as Output;
      if (definition.capability_id === agent.readRun.capability_id) return earlier.find(item => item.ref.run_id === (args as [unknown, { run_id: string }])[1].run_id) as Output;
      if (definition.capability_id === agent.readRunReviews.capability_id) return applied(earlier.find(item => item.ref.run_id === (args as [unknown, { run_id: string }])[1].run_id)!) as Output;
      if (definition.capability_id === agent.startRun.capability_id) {
        const request = structuredClone((args as [unknown, AgentStartRequest])[1]); starts.push(request);
        return { ref: { session_id: "sdk", run_id: `r${earlier.length + 1}` }, frozen: {} } as Output;
      }
      throw new Error(`Unexpected capability ${definition.capability_id}`);
    } },
  });
  const server = createServer((request, response) => { void handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), withFakeAgentHost(host())).catch(error => { response.writeHead(500); response.end(String(error)); }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/long`;
  const post = async (path: string, body: unknown) => {
    const result = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: result.status, body: await result.json() };
  };
  const commitDraft = () => post("/runs/r2/commit-draft", {});
  const round = (task: string) => post("/runs", { task, intent: "execute", workspace_id: "work", provider_id: "p", model_id: "m" });
  try {
    // Granted (a fresh bundled install holds every permission it declares): the commit message is drafted.
    const granted = await commitDraft();
    assert.equal(granted.status, 200, JSON.stringify(granted.body));
    assert.equal(drafts.length, 1);

    assert.equal(granted.body.message, "补上归档\n\n- 保留原记录\n- 周报跳过归档项");
    assert.deepEqual(drafts[0]!.fields.sort(), ["bullets", "title"]);
    assert.deepEqual(granted.body.rounds, [1, 2]);
    assert.ok(drafts[0]!.material.includes("f-r1.ts"));
    earlier[0] = inDirectory(1, "另一个仓库的修改", join(root, "other"));
    modelText = "提交建议：\n" + json + "\n请审阅。";

    // Restarted, the Host's build still holds model:invoke: no start leaves it off.
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    const again = await commitDraft();
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(drafts.length, 2);
    assert.deepEqual(again.body.rounds, [2]);
    assert.ok(drafts[1]!.material.includes("f-r2.ts"));
    assert.ok(!drafts[1]!.material.includes("另一个仓库") && !drafts[1]!.material.includes("f-r1.ts"));
    assert.equal(again.body.message, modelText);
    assert.equal(again.body.json_invalid, true);
    assert.equal(again.body.truncated, false);
    modelText = JSON.stringify({ title: "草稿", bullets: "要点" });
    const sibling = inDirectory(1, "独立工作树的修改", root);
    earlier[0] = { ...sibling, frozen: { ...sibling.frozen, directories: { directories_revision: "one", default: "work",
      read_write: ["work"], read: [], execution: { kind: "worktree", worktree_id: "sibling" } } } };
    const worktree = await commitDraft();
    assert.equal(worktree.body.message, modelText, "a wrong field type also keeps the paid reply");
    assert.deepEqual(worktree.body.rounds, [2]);
    modelText = JSON.stringify({ title: "只有标题", bullets: [] });
    earlier[0] = inDirectory(1, "给习惯加归档", root);
    const original = earlier[1]!;
    earlier[1] = inDirectory(2, "详细说明".repeat(14_525), root);
    const large = await commitDraft();
    assert.equal(large.body.message, "只有标题");
    assert.equal(drafts.at(-1)!.paged, true, "a long material goes whole, for the model to read on demand"); assert.equal(drafts.at(-1)!.material, "");
    assert.deepEqual(large.body.rounds, [1, 2], "report only the rounds that reached the model");
    earlier[1] = original;
    // The second round started from another commit: what the first changed was committed before it, and is not told or handed over again.
    const install = pluginInstallRecords(store.db).list().find(record => record.plugin_id === "4195638c-0ef3-4d89-9f95-e97baad5e8c8" && record.state !== "uninstalled")!;
    const stood = (run: string, commit: string) => {
      const kept = new DatabaseSync(codingLibrary(root, DEMO_PROJECT_ID).path);
      try {
        kept.exec(PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL);
        kept.prepare("INSERT OR REPLACE INTO plugin_private_values (install_id, item_key, item_value) VALUES (?, ?, ?)").run(install.install_id, `code-revision:sdk:${run}`, JSON.stringify({ commit }));
      } finally { kept.close(); }
    };
    stood("r1", "a".repeat(40)); stood("r2", "b".repeat(40));
    const since = await commitDraft();
    assert.deepEqual([since.body.rounds, since.body.paths], [[2], ["src/f-r2.ts"]]);
    stood("r2", "a".repeat(40));
    assert.deepEqual((await commitDraft()).body.paths, ["src/f-r1.ts", "src/f-r2.ts"]);
    assert.ok(install.grants.includes("model:invoke"), "a start of the Host's build holds every permission it declares");
    // A round needs no draft to start, however full the latest one left its window.
    const drafted = drafts.length, started = await round("把 unarchiveHabit 也补上");
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.deepEqual([starts.length, drafts.length], [1, drafted]);
    assert.equal(starts[0]!.task, "把 unarchiveHabit 也补上");
    // The rest of Coding works as before.
    const read = await fetch(`${base}?window=20`);
    assert.equal(read.status, 200);
    assert.equal((await read.json()).usage_total.rounds, 2);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); t.after(() => rmSync(root, { recursive: true, force: true })); }
});
