import { integrationView } from "./fixtures/coding-change.js";
import { fakeWriterActions, pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard, releaseProjectPlugins, handleProjectPluginHttp, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host/testing";
import { agentHostCapabilities as agent, type AgentRunRef, type AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { projectDirectoryActions, type ProjectDirectories, type ProjectDirectory } from "@molis-ai/molis-work-contracts/modules/projects";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
import { closeCodingProject, codingLibrary, noEffect } from "./fixtures/coding-sessions.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";

/** The project's folders as `projects.directories.get@1` answers them: the first is the default directory, the others read-only. */
function folders(rows: ReadonlyArray<{ workspace_id: string; canonical_path: string }>): ProjectDirectories {
  const directories = rows.map((row, i): ProjectDirectory => ({ ...row, realpath_verified: true, display_name: row.workspace_id, access: i === 0 ? "read_write" : "read", default: i === 0, state: "ok" }));
  return { project_id: DEMO_PROJECT_ID, directories, source_links: [], instructions: { off: false, trusted: false }, revision: "directories-1" };
}

test("CODING-WORKTREE-01..05 CODING-WORKTREE-07 CODING-WORKTREE-08 a session pointed at one of the Host's worktrees runs its next rounds there and brings them back from it; without it they run in the output; a worktree that is gone is refused, never swapped for the output", async () => {
  const root = mkdtempSync(join(tmpdir(), "coding-worktree-use-")), dbPath = join(root, "board.db");
  await seedConfiguredModels(root); seedDemoBoard(dbPath); let store = new LocalProjectDatabase(dbPath);
  const library = codingLibrary(root, DEMO_PROJECT_ID);
  await library.sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "app", title: "独立工作树", runtime_id: "prologue", at: new Date().toISOString() });
  const output = { workspace_id: "main", canonical_path: join(root, "main") }, notes = { workspace_id: "notes", canonical_path: join(root, "notes") };
  // The Host's worktree of the output, named by its own id; it is not a folder of the project (plan A).
  const tree = { worktree_id: "writer-0123456789abcdef01234567", canonical_path: join(root, ".molis-work-writers", "x", "writer-0123456789abcdef01234567"), branch: "molis-writer/a", base_commit: "abc123" };
  let owned: Array<typeof tree & { problem?: string }> = [tree];
  const starts: AgentStartRequest[] = [], sessions: unknown[] = [], listed: unknown[] = [], integrations: Array<[string, unknown]> = [];
  // The session's rounds as the Host froze them: where each one ran.
  const view = (ref: AgentRunRef, { role_id, directory }: AgentStartRequest) => ({
    ref, phase: "completed", turns: [],
    activity: role_id === "builder" ? [{ name: "write", activity_kind: "file-change", target: "note.txt", state: "completed" }] : [],
    frozen: { role_id, text_materials: [], directory,
      directories: { directories_revision: "directories-1", default: "main", read_write: ["main"], read: ["notes"],
        execution: directory?.canonical_path === tree.canonical_path ? { kind: "worktree", worktree_id: tree.worktree_id } : { kind: "folder", workspace_id: "main" } } },
  });
  const ran: ReturnType<typeof view>[] = [];
  const note = { path: ["note.txt"], target: "added", selectable: true, revision: "1", before_text: null, after_text: "写在独立工作树里\n" };
  const writerActions = fakeWriterActions(pluginActions(store, DEMO_PROJECT_ID), (definition, input) => {
    if (definition.capability_id === gitActions.integrationRead.capability_id || definition.capability_id === gitActions.integrationPrepare.capability_id) {
      integrations.push([definition.capability_id, structuredClone(input)]);
      if (definition.capability_id === gitActions.integrationPrepare.capability_id) return { review_id: "bring-back" };
      return { workspace_id: "main", worktree_id: tree.worktree_id, source_path: tree.canonical_path, target_path: output.canonical_path, branch: tree.branch, base_commit: tree.base_commit, files: [structuredClone(note)] };
    }
    if (definition.capability_id !== gitActions.writersList.capability_id) throw new Error(`Unexpected action ${definition.capability_id}`);
    listed.push(input);
    return structuredClone(owned);
  });
  let busy = output.canonical_path;
  const host = () => ({ store, ...openProjectVersionStores(store), homeDirectory: root, projectId: DEMO_PROJECT_ID, actions: writerActions, actorId: "web-user",
    escapeHtml: (value: unknown) => String(value), translate: (value: string) => value,
    agentHost: { async invoke<Input, Output>(definition: { capability_id: string }, args: Input): Promise<Output> {
      if (definition.capability_id === projectDirectoryActions.get.capability_id) return folders([output, notes]) as Output;
      if (definition.capability_id === agent.readProjectBoard.capability_id) {
        const query = (args as unknown[])[1] as { directory: string };
        const conversation = { session_id: "busy", title: "Editing", state: "running", directory: busy, doing: "修改 note.txt", paths: ["note.txt"], updated_at_ms: Date.now() };
        return { items: [conversation], overlaps: query.directory === busy ? [{ conversation, paths: conversation.paths }] : [] } as Output;
      }
      if (definition.capability_id === agent.availableRoles.capability_id) return ["reader", "builder"].map(role_id => ({ role_id, available: true })) as Output;
      if (definition.capability_id === agent.listActions.capability_id) return [] as Output;
      if (definition.capability_id === agent.createSession.capability_id) { sessions.push(structuredClone((args as unknown[])[1])); return { runtime_id: "prologue", session_id: "sdk" } as Output; }
      if (definition.capability_id === agent.startRun.capability_id) {
        const started = structuredClone((args as unknown[])[1]) as AgentStartRequest, ref = { session_id: "sdk", run_id: `run-${starts.length + 1}` };
        starts.push(started);
        ran.push(view(ref, started));
        return { ref } as Output;
      }
      if (definition.capability_id === agent.readSession.capability_id) return { runs: ran.map(round => round.ref), latest_run: ran.at(-1) ?? null } as Output;
      if (definition.capability_id === agent.readRun.capability_id) {
        const asked = (args as unknown[])[1] as AgentRunRef;
        return ran.find(entry => entry.ref.run_id === asked.run_id) as Output;
      }
      throw new Error(`Unexpected capability ${definition.capability_id}`);
    } },
  });
  const server = createServer((request, response) => { void handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), withFakeAgentHost(host(), [], [projectDirectoryActions.get])).catch(error => { response.writeHead(500); response.end(String(error)); }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const request = async (suffix = "", method = "GET", body?: unknown) => {
    const result = await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/app${suffix}`, {
      method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    }); return { status: result.status, body: await result.json() };
  };
  const start = (extra = {}) => request("/runs", "POST", { task: "看一下这个目录", intent: "discuss", workspace_id: "main", provider_id: "p", model_id: "m", ...extra });
  const integration = (worktreeId: string, body?: unknown) => request(`/worktrees/${worktreeId}/integration`, body === undefined ? "GET" : "POST", body);
  const where = (index: number) => starts[index]?.directory?.canonical_path;
  try {
    // CODING-WORKTREE-02: a round the session was not pointed at a worktree for runs in the output, as before; no worktree is looked up.
    assert.equal((await start()).status, 200);
    assert.equal(where(0), output.canonical_path); assert.deepEqual(listed, []);
    // CODING-WORKTREE-01: the session remembers the worktree by its id (the path only says where), and its next rounds run there.
    const configuration = { intent: "discuss", workspace_id: "main", provider_id: "p", model_id: "m", worktree: { worktree_id: tree.worktree_id, canonical_path: tree.canonical_path } };
    assert.equal((await request("", "PATCH", { configuration, expected_input_revision: 0 })).status, 200);
    await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); store = new LocalProjectDatabase(dbPath);
    assert.deepEqual((await request()).body.configuration, configuration);
    const accepted = await start({ worktree_id: tree.worktree_id });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal(where(1), tree.canonical_path, "the round runs in the Host's worktree");
    assert.deepEqual(listed, [{ workspace_id: "main" }], "found among the Host's worktrees of the session's folder");
    const check = (worktree_id?: string) => request("/scope-check", "POST", { task: "改 note.txt", workspace_id: "main", worktree_id });
    const hits = async (worktree?: string) => {
      const answer = await check(worktree);
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      return answer.body.overlaps.map((hit: { runtime_session_id: string }) => hit.runtime_session_id);
    };
    assert.deepEqual(await hits(tree.worktree_id), [], "work in the original folder is separate");
    busy = tree.canonical_path;
    assert.deepEqual(await hits(tree.worktree_id), ["busy"], "same worktree");
    assert.deepEqual(await hits(), [], "back in the original folder");
    // CODING-WORKTREE-05: what the round wrote there comes back from the worktree's own row (「整合回主工作区」) through the integration
    // dialog: the source is the session's latest round there; whether that round ran there is the Host's to prove
    // from its frozen record (tests/writer-integration-host.test.ts).
    const read = await integration(tree.worktree_id);
    assert.equal(read.status, 200, JSON.stringify(read.body)); assert.match(integrationView(read.body.files[0])!, /data-phase="ready"/);
    const choice = { operation_id: "bring-back-1", files: [{ path: ["note.txt"], revision: "1" }] };
    assert.equal((await integration(tree.worktree_id, choice)).status, 200);
    assert.deepEqual(integrations, [[gitActions.integrationRead.capability_id, { session_id: "sdk", run_id: "run-2" }],
      [gitActions.integrationPrepare.capability_id, { session_id: "sdk", run_id: "run-2", ...choice }]]);
    // CODING-WORKTREE-08: a worktree the session never ran a round in has nothing of the session's to bring back; nothing is asked of the Host.
    const elsewhere = await integration("writer-ffffffffffffffffffffffff");
    assert.equal(elsewhere.status, 400); assert.deepEqual([elsewhere.body.code, elsewhere.body.text_key], ["coding.invalid", "coding.server.worktree-not-run"]); assert.equal(integrations.length, 2);
    // A saved worktree with anything besides its id and path is not read.
    assert.equal((await request("", "PATCH", { configuration: { ...configuration, worktree: { ...configuration.worktree, workspace_id: "main" } } })).status, 400);
    // CODING-WORKTREE-03: once the worktree is gone (integrated and removed), or no longer the Host's as it was made, the round is refused, never run in the output instead.
    for (const now of [[], [{ ...tree, problem: "分支被手动切换" }]]) {
      owned = now;
      const preview = await check(tree.worktree_id);
      assert.deepEqual([preview.status, preview.body.text_key], [400, "coding.server.worktree-gone"]);
      const refused = await start({ worktree_id: tree.worktree_id });
      assert.equal(refused.status, 400); assert.deepEqual([refused.body.code, refused.body.text_key], ["coding.invalid", "coding.server.worktree-gone"]);
    }
    assert.equal(starts.length, 2, "nothing started in its place");
    owned = [tree];
    // CODING-WORKTREE-07 整合后换回，下一轮在原文件夹: switching back is choosing the folder again, which drops the worktree from the
    // session; the round runs in the output. The worktree stays (this batch removes none), and bringing it back still reads the
    // session's latest round there, not its latest round.
    const { worktree: _chosen, ...back } = configuration;
    assert.equal((await request("", "PATCH", { configuration: back })).status, 200);
    assert.equal((await request()).body.configuration.worktree, undefined);
    assert.equal((await start()).status, 200); assert.equal(where(2), output.canonical_path);
    assert.equal((await integration(tree.worktree_id)).status, 200);
    assert.deepEqual(integrations.at(-1), [gitActions.integrationRead.capability_id, { session_id: "sdk", run_id: "run-2" }]);
    // A check uses that turn's folder. The next selection is neither silently used nor changed.
    const chosen = { worktree_id: tree.worktree_id };
    for (const inTree of [false, true]) {
      const original = inTree ? chosen : {};
      assert.equal((await start({ ...original, task: "更新 note.txt", intent: "execute" })).status, 200);
      const before: number = starts.length, inspect = { task: undefined, intent: "execute", read_check: "project", continued_from: ran.at(-1)!.ref };
      assert.equal(starts.at(-1)!.role_id, "builder");
      const wrong = await start(inTree ? inspect : { ...inspect, ...chosen });
      assert.deepEqual([wrong.status, wrong.body.text_key, starts.length], [400, inTree ? "coding.round.card.check-worktree" : "coding.round.card.check-folder", before]);
      assert.equal((await start({ ...inspect, ...original })).status, 200);
      assert.deepEqual([where(before), starts[before]!.role_id], [inTree ? tree.canonical_path : output.canonical_path, "reader"]);
    }
    assert.deepEqual((await request()).body.configuration, back);
    // CODING-WORKTREE-04: a read-only folder stays read-only; the Host refuses the round there (tests/security-invariants-directory-read-only.test.ts).
    assert.deepEqual(sessions, [{ title: "独立工作树", session_item: "app" }]);
  } finally { await closeCodingProject(server, store, root, library, DEMO_PROJECT_ID); }
});
