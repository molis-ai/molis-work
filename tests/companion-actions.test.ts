import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { changeMcpClientCredential } from "@molis-ai/molis-work-app-local-host/testing";
import assert from "node:assert/strict";
import test from "node:test";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { MolisWorkProjectCatalog } from "@molis-ai/molis-work-app-local-host";
import { gitActions, gitManifest, projectGit } from "@molis-ai/molis-work-plugin-git";
import { diffActions } from "@molis-ai/molis-work-plugin-diff";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { installHostUiText, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, recordInstallConsent, pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { projectActionAvailability } from "@molis-ai/molis-work-app-local-host/testing";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { allowClientActions, clientGrants } from "./fixtures/mcp-client-grants.js";
import { pageText } from "./fixtures/page-text.js";
import { mountGitClientHarness, waitUntil } from "./fixtures/git-client.js";
import { serveTestHost } from "./fixtures/test-home.js";

test("headless runtime companions are discovered and called by the official MCP client with live project and client grants", { timeout: 120_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "companion-actions-"));
  let workspaceReads = 0, completions = 0;
  const host: MolisWorkLocalHost = new MolisWorkLocalHost({ homeDirectory: home,
    actionAvailability: projectActionAvailability((options, operation) => withCatalog(options, operation), home),
    workspaceFor: async () => { workspaceReads++; return null; },
    completeText: async () => { completions++; throw new Error("Discovery must not call a model"); },
  });
  const withCatalog: Parameters<MolisWorkLocalHost["configurePersonalPlanning"]>[1] = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, options =>
    MolisWorkProjectCatalog.open(options)).withCatalog);
  try {
    await withCatalog({ homeDirectory: home }, async catalog => {
      const project = await catalog.createProject({ display_name: "Headless companions", actor_id: "owner" });
      // Enable both Git and Diff explicitly (no ui.embedded_plugins hidden reachability backdoor).
      catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("git"), actor_id: "owner" });
      catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("diff"), actor_id: "owner" });
      // The person turned Git on, as its plugin switch records it (batch 113 P3): Git runs commands, which pass only on the stored allow that
      // switch writes. The catalog was written directly above; this is that press.
      await recordInstallConsent(host.permissions!.service, gitManifest, project.project_id, { principal: { kind: "human", entry: "workbench" }, project_id: project.project_id });
      const served = await serveTestHost(null, { home, host });
      const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
      const caller: ActionCallContext = { actor_id: "runtime:reader", project_id: project.project_id, audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:reader" }, permissions: ["artifact:read"] };
      const client = host.actionClient(reference), clients: Client[] = [];
      const connect = async (identity: string) => {
    changeMcpClientCredential(home, `runtime:${identity}`, "connect");
        const sdk = new Client({ name: "untrusted", version: "1" }); clients.push(sdk);
        const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx",
          fileURLToPath(new URL("./fixtures/production-action-mcp-server.ts", import.meta.url)), home, project.project_id, identity, project.database_path, served.origin], stderr: "pipe" });
        let errors = ""; transport.stderr?.on("data", chunk => { errors += String(chunk); });
        try { await sdk.connect(transport); } catch (error) { throw new Error(`${String(error)}\n${errors}`); }
        return sdk;
      };
      try {
        await assert.rejects(async () => client.discover({ ...caller, project_id: "wrong" }), { code: "actions.scope_mismatch" });
        const definitions = [diffActions.compare, diffActions.state];
        const directories = await Promise.all([client.discover(caller), client.discover(caller)]);
        const rows = directories[0].filter(row => definitions.some(def => def.capability_id === row.capability_id));
        assert.equal(rows.length, 2);
        assert.ok(rows.every(row => row.availability.available));
        assert.deepEqual(directories[0], directories[1], "concurrent discovery shares providers");
        assert.equal(workspaceReads, 0); assert.equal(completions, 0);
        const reader = await connect("reader"), stranger = await connect("stranger");
        const compareName = molisWorkActionToolName(diffActions.compare);
        assert.equal((await reader.listTools()).tools.some(tool => tool.name === compareName), false, "discovery does not grant execution");
        // The person turns the reader on in this space and allows its actions; the stranger's switch stays off.
        await allowClientActions(host, caller.actor_id, project.project_id, rows);
        assert.ok((await reader.listTools()).tools.some(tool => tool.name === compareName));
        const fileAction = (await host.inspectActions(caller, reference)).find(row => row.capability_id === gitActions.selectDiff.capability_id)!;
        assert.equal(fileAction.availability.available, false, "legacy owner-bound actions must disclose their current identity limit");
        await allowClientActions(host, caller.actor_id, project.project_id, [fileAction]);
        const foreignWrite = await reader.callTool({ name: molisWorkActionToolName(gitActions.selectDiff), arguments: { workspace_id: "unknown", path: ["note.txt"], side: "index" } });
        assert.equal(foreignWrite.isError, true, "an explicit action grant cannot impersonate the local Artifact owner");
        const compared = await reader.callTool({ name: compareName, arguments: { before: "a\r\nb\n", after: "a\r\nc" } });
        assert.equal(compared.isError, false, JSON.stringify(compared));
        const ops = (compared.structuredContent as any).ops;
        assert.equal(ops.filter((op: any) => op.kind !== "insert").map((op: any) => op.line.text + op.line.ending).join(""), "a\r\nb\n");
        assert.equal(ops.filter((op: any) => op.kind !== "delete").map((op: any) => op.line.text + op.line.ending).join(""), "a\r\nc");
        const state = await reader.callTool({ name: molisWorkActionToolName(diffActions.state), arguments: {} });
        assert.equal(state.isError, false, JSON.stringify(state));
        assert.equal((state.structuredContent as any).view.phase, "waiting");
        const tiny = { before: "a\n", after: "b\n" };
        assert.equal((await stranger.callTool({ name: compareName, arguments: tiny })).isError, true);
        // An identity named in the arguments is dropped before the handler (W1-b): the reader's own compare, the same as without it.
        const named = await reader.callTool({ name: compareName, arguments: { ...tiny, actor_id: "owner" } });
        assert.equal(named.isError, false, JSON.stringify(named));
        assert.deepEqual(named.structuredContent, (await reader.callTool({ name: compareName, arguments: tiny })).structuredContent);
        const compareRow = rows.find(row => row.capability_id === diffActions.compare.capability_id)!;
        await allowClientActions(host, caller.actor_id, project.project_id, [compareRow], false);
        assert.equal((await reader.callTool({ name: compareName, arguments: tiny })).isError, true, "the person turned this one action off");
        await allowClientActions(host, caller.actor_id, project.project_id, [compareRow]);
        // Taking Diff out of the project disables its actions immediately (BL-088 registerPluginOffHere).
        catalog.removeProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("diff"), actor_id: "owner" });
        assert.equal((await reader.callTool({ name: compareName, arguments: tiny })).isError, true);
        const disabledView = (await client.discover(caller)).find(row => row.capability_id === diffActions.compare.capability_id);
        assert.equal(disabledView, undefined, "the resident Host withdraws disabled actions from discovery");
        await assert.rejects(client.invoke(caller, diffActions.compare, tiny), { code: "actions.plugin_disabled" });
        const kept = (await clientGrants(host, caller.actor_id)).filter(row => row.effect === "allow").map(row => row.capability).sort();
        const actions = [...rows, fileAction].map(row => capability.mcpAction(row.provider.provider_id, row.capability_id));
        assert.deepEqual(kept, [...actions, "client:use"].sort(), "taking the plugin out keeps what the person allowed");
        catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("diff"), actor_id: "owner" });
        await reader.close();
        await host.closeProject(reference);
        const reopened = await client.discover(caller);
        assert.equal(reopened.find(row => row.capability_id === diffActions.compare.capability_id)!.provider.provider_id, compareRow.provider.provider_id);
        const restarted = await connect("reader");
        assert.equal((await restarted.callTool({ name: compareName, arguments: { before: "", after: "" } })).isError, false);
      } finally { await Promise.all(clients.map(client => client.close())); await served.close();  }
    });
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

const flushMicrotasks = async (rounds = 8) => {
  for (let i = 0; i < rounds; i++) await new Promise(resolve => setImmediate(resolve));
};

const gitStateAnswer = (workspace: string, changes: string[] = [], staged: string[] = [], head = "current") => ({
  workspace: { workspace_id: workspace }, selected: null, next_cursor: null,
  items: [...staged.map(path => ({ kind: "staged", path: [path], label: path })), ...changes.map(path => ({ kind: "changes", path: [path], label: path }))],
  view: { phase: "ready", head, counts: { conflicts: 0, changes: changes.length, staged: staged.length } },
});

test("VUX-40: Git localizes status failures and branch counts, and displays file names as plain text", async t => {
  installHostUiText();
  const gitWords = pluginPackageText(gitManifest)!;
  for (const locale of ["zh", "en", "ja"] as const) {
    const refusal = (message: string) => runWithLocale(locale, () => runWithRegisteredText(gitWords, () => projectGit({ phase: "error", status: null, message })));
    const unreadable = pageText(locale, "git")("git.error.status-unreadable");
    let view = refusal("first");
    const f = mountGitClientHarness(t, path => {
      if (path.endsWith("/summary")) return { workspace: { workspace_id: "ws" }, summary: {
        branch: "main", head_commit: "head", upstream: "origin/main", ahead: 2, behind: 1, remotes: [{ name: "origin", url: "https://example.test/repo.git" }],
        branches: ["main"], staged: [], conflicted: [], merging: false, revision: "one",
      } };
      if (path.endsWith("/operations")) return { workspace: { workspace_id: "ws" }, next_cursor: null, items: [] };
      const result = gitStateAnswer("ws", view.phase === "ready" ? ["刷新.md", "<b>local</b>"] : []);
      return { ...result, view: { ...view, counts: result.view.counts } };
    }, { locale });
    f.setVisible(true);
    const status = f.q("[data-git-status]");
    await waitUntil(() => status.textContent === unreadable, "Git mounted in " + locale);
    for (const message of ["! [rejected] main -> main (fetch first)", "冲突路径已变化，原操作未执行", "原操作未完成；具体说明保留在宿主审查记录中。", "刷新.md", "<b>local</b>"]) {
      view = refusal(message);
      assert.equal(view.message, message);
      await f.fireRefresh();
      // The projection keeps the original. The page says the plugin's own failure sentence (decision 97).
      assert.equal(status.textContent, unreadable);
      assert.notEqual(status.textContent, message);
      assert.equal(status.childElementCount, 0);
    }
    view = { ...view, phase: "ready", head: "main", upstream: { name: "origin/main", ahead: 2, behind: 1 }, message: "" };
    await f.fireRefresh();
    const labels = f.root.querySelectorAll("[data-git-path] strong");
    assert.deepEqual(labels.map(label => label.textContent), ["刷新.md", "<b>local</b>"]);
    for (const label of labels) assert.equal(label.childElementCount, 0);
    assert.equal(f.q("[data-git-sync]").textContent, pageText(locale, "git")("git.sync.both", { ahead: 2, behind: 1 }));
    if (locale === "en") assert.equal(f.q("[data-git-sync]").textContent, "2 ahead, 1 behind");
  }
});

test("T405-GIT-01: a late index decision cannot consume a preparing or pending commit review", async t => {
  let outcome = "pending", operationId = "";
  const f = mountGitClientHarness(t, path => {
    if (path.endsWith("/summary")) return { workspace: { workspace_id: "ws" }, summary: {
      branch: "main", head_commit: "head", remotes: [], branches: ["main"], staged: ["note.md"], conflicted: [], merging: false, revision: "one",
    } };
    if (path.endsWith("/operations")) return { workspace: { workspace_id: "ws" }, next_cursor: null, items: operationId ? [{ operation_id: operationId, review_id: "commit-current", tool: "git-commit", outcome, requested_at: "2026-12-20T08:00:00.000Z" }] : [] };
    return gitStateAnswer("ws");
  });
  const post = "POST /git/operations";
  f.setVisible(true);
  await waitUntil(() => f.q("[data-git-branch]").textContent === "main" && !f.q("[data-git-refresh]").disabled && !f.q("[data-git-commit]").disabled, "git ready");

  f.blocked.add(post);
  const editor = f.q("[data-git-commit-message]");
  editor.value = "current draft";
  editor.dispatchEvent({ type: "input" });
  f.q("[data-git-commit]").click();
  await waitUntil(() => (f.pending.get(post)?.length ?? 0) === 1, "commit prepare dispatched");
  operationId = String(f.bodies.get(post)![0]!.operation_id);

  const reads = f.count("GET /git/state"), showsBefore = f.shows;
  // The Host's card is not on the page yet, so another operation's decision reaches it as a change notice.
  await f.fireRefresh();
  await flushMicrotasks();
  assert.equal(f.count("GET /git/state"), reads, "a late decision's notice preserves an operation being prepared");

  f.pending.get(post)![0]!.resolve({ review_id: "commit-current" });
  await waitUntil(() => f.shows > showsBefore && f.q("[data-git-heard]").textContent.includes("等你批准"), "commit review shown");

  await f.decide("settled");
  await flushMicrotasks();
  assert.equal(editor.value, "current draft", "an older success cannot clear the current pending commit draft");
  assert.equal(f.count("GET /git/state"), reads, "a pending current operation keeps its review visible");

  outcome = "running";
  await f.decide("rejected");
  await flushMicrotasks();
  assert.equal(editor.value, "current draft", "running execution is not a rejected current operation");

  outcome = "unknown";
  await f.decide("settled");
  await waitUntil(() => !f.q("[data-git-refresh]").disabled, "unknown outcome settles refresh");
  assert.equal(editor.value, "current draft", "unknown execution is not success");

  outcome = "succeeded";
  await f.decide("rejected");
  await waitUntil(() => editor.value === "", "commit draft cleared on authoritative success");
  assert.match(f.q("[data-git-heard]").textContent, /完成|成功/u);
  assert.equal(f.count(post), 1, "receipt handling never resends the write");
});

test("T405-GIT-02: a failed or hidden commit-result read preserves its identity and draft until its own success", async t => {
  let outcome = "pending", fail = false, operationId = "";
  const f = mountGitClientHarness(t, path => {
    if (path.endsWith("/summary")) return { workspace: { workspace_id: "ws" }, summary: {
      branch: "main", head_commit: "head", remotes: [], branches: ["main"], staged: ["note.md"], conflicted: [], merging: false, revision: "one",
    } };
    if (path.endsWith("/operations")) {
      if (fail) return Promise.reject(new Error("controlled result read failure"));
      return { review_id: "commit-current", workspace: { workspace_id: "ws" }, next_cursor: null, items: operationId ? [{ operation_id: operationId, review_id: "commit-current", tool: "git-commit", outcome, requested_at: "2026-12-20T08:00:00.000Z" }] : [] };
    }
    return gitStateAnswer("ws");
  });
  const read = "GET /git/operations";
  f.setVisible(true);
  await waitUntil(() => f.q("[data-git-branch]").textContent === "main" && !f.q("[data-git-refresh]").disabled && !f.q("[data-git-commit]").disabled, "git ready");

  const editor = f.q("[data-git-commit-message]");
  editor.value = "retained draft";
  editor.dispatchEvent({ type: "input" });
  f.q("[data-git-commit]").click();
  await waitUntil(() => f.q("[data-git-heard]").textContent.includes("等你批准") && f.count(read) >= 2, "commit prepared");
  operationId = String(f.bodies.get("POST /git/operations")![0]!.operation_id);

  fail = true;
  await f.decide("settled");
  await flushMicrotasks();
  fail = false;
  assert.equal(editor.value, "retained draft", "a failed operations read retains the commit draft");

  f.blocked.add(read);
  void f.decide("settled");
  await waitUntil(() => (f.pending.get(read)?.length ?? 0) === 1, "operations read in flight");
  f.setVisible(false);
  await waitUntil(() => f.aborted.includes(read), "hiding aborts the operations read");
  f.pending.get(read)![0]!.resolve({ workspace: { workspace_id: "ws" }, next_cursor: null, items: [{ operation_id: operationId, review_id: "commit-current", tool: "git-commit", outcome: "succeeded" }] });
  await flushMicrotasks();
  assert.equal(editor.value, "retained draft", "a hidden late read cannot clear a draft");

  f.blocked.delete(read);
  f.setVisible(true);
  await waitUntil(() => !f.q("[data-git-refresh]").disabled, "visible again");
  outcome = "succeeded";
  await f.decide("settled");
  await waitUntil(() => editor.value === "", "own success clears retained draft");
  assert.equal(f.count("POST /git/operations"), 1, "hide and result-read failure do not repeat the operation");
});

test("T405-GIT-03: a commit settled before its prepare response arrives is reconciled from its own record", async t => {
  let outcome = "pending", operationId = "", holdNextShow = false, showBlocked = false;
  const releaseShow = Promise.withResolvers<void>();
  t.after(() => releaseShow.resolve());
  const f = mountGitClientHarness(t, path => {
    if (path.endsWith("/summary")) return { workspace: { workspace_id: "ws" }, summary: {
      branch: "main", head_commit: "head", remotes: [], branches: ["main"], staged: ["note.md"], conflicted: [], merging: false, revision: "one",
    } };
    if (path.endsWith("/operations")) return { workspace: { workspace_id: "ws" }, next_cursor: null, items: operationId ? [{ operation_id: operationId, review_id: "commit-current", tool: "git-commit", outcome, requested_at: "2026-12-20T08:00:00.000Z" }] : [] };
    return gitStateAnswer("ws");
  }, {
    holdNextShow: () => { if (!holdNextShow) return false; holdNextShow = false; return true; },
    onShowBlocked: () => { showBlocked = true; return releaseShow.promise; },
  });
  const post = "POST /git/operations";
  f.setVisible(true);
  await waitUntil(() => f.q("[data-git-branch]").textContent === "main" && !f.q("[data-git-refresh]").disabled, "git ready");

  f.blocked.add(post);
  const editor = f.q("[data-git-commit-message]");
  editor.value = "already settled draft";
  editor.dispatchEvent({ type: "input" });
  f.q("[data-git-commit]").click();
  await waitUntil(() => (f.pending.get(post)?.length ?? 0) === 1, "prepare in flight");
  operationId = String(f.bodies.get(post)![0]!.operation_id);

  // Authoritative commit settles before prepare's HTTP response arrives.
  outcome = "succeeded";
  await f.fireRefresh();
  await flushMicrotasks();
  assert.equal(editor.value, "already settled draft", "no prepare response identity has arrived yet");

  holdNextShow = true;
  f.pending.get(post)![0]!.resolve({ review_id: "commit-current" });
  await waitUntil(() => showBlocked, "review presentation paused");

  const reads = f.count("GET /git/state");
  await f.fireRefresh();
  await waitUntil(() => f.count("GET /git/state") > reads && !f.q("[data-git-refresh]").disabled && editor.value === "", "reconciled from stored operation record");
  releaseShow.resolve();
  await flushMicrotasks();
  assert.equal(f.count(post), 1, "the original authoritative record settles the UI without replay");
});
