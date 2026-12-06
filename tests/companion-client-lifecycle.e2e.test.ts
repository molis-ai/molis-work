import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createServer, type ServerResponse } from "node:http";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { renderGitBrowserDirectory, renderGitBrowserResult } from "@molis-ai/molis-work-plugin-git";
import { pluginSurfaceClients, renderAgentReviewSurface } from "@molis-ai/molis-work-app-workbench";
import type { AgentReviewRow } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AGENT_REVIEW_CLIENT_FACTORY_SCRIPT } from "../apps/workbench/dist/scripts/client/agent-review.js";
import { openStudioChrome } from "./fixtures/plugin-builder-browser.js";
import { DEMO_PROJECT_ID, LocalProjectDatabase, createPluginPlatform, openHomePluginStore, partitionPluginScope, seedDemoBoard, registerHostCode } from "@molis-ai/molis-work-app-local-host";
import { MemoryPluginConsentLedger, installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { codingManifest, createCodingPlugin } from "@molis-ai/molis-work-plugin-coding";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { createDiffPlugin, DIFF_LABELS, type DiffView } from "@molis-ai/molis-work-plugin-diff";
import { renderDiff } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { icon, installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { UiHost, UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
import { pagePack, pageText, pageTextScript, withPageText } from "./fixtures/page-text.js";
const readText = pageText("zh", "diff");
async function until(predicate: () => boolean) {
  for (let n = 0; n < 150; n++) { if (predicate()) return; await pause(20); }
  assert.ok(predicate(), "expected server-side request or cancellation");
}
async function fixture(t: TestContext, markup: string, script: string, reply: (path: string, url: URL) => unknown | Promise<unknown>) {
  const directory = await mkdtemp(join(tmpdir(), "companion-lifecycle-"));
  let browser: Awaited<ReturnType<typeof openStudioChrome>> = null;
  let server: ReturnType<typeof createServer> | undefined;
  t.after(async () => {
    server?.closeAllConnections();server?.close();
    try { await browser?.close(); }
    finally { await rm(directory, { recursive: true, force: true }); }
  });
  browser = await openStudioChrome(directory);
  if (!browser) { t.skip("Chrome is unavailable"); return null; }
  const bodies = new Map<string, Record<string, unknown>[]>();
  const requests: string[] = [], aborted: string[] = [], blocked = new Set<string>(), pending = new Map<string, ServerResponse[]>();
  server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://fixture"), path = url.pathname, key = request.method + " " + path;
    if (path === "/") {
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(`<!doctype html><section id="parent" hidden>${markup}</section><script>
        window.errors=[];addEventListener('error',event=>errors.push(event.message));addEventListener('unhandledrejection',event=>errors.push(String(event.reason)));
        ${pageTextScript("zh", "coding", "git", "diff")}
        ${UI_REQUEST_CLIENT_SCRIPT}
        const actualMount=(${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT})();window.mountedScopes=new WeakMap();
        window.mount=root=>{const scope=actualMount(root);if(scope)mountedScopes.set(root,scope);return scope;};window.parentView=document.querySelector('#parent');
        const refreshHandlers=new Set();window.fireRefresh=target=>{for(const handler of refreshHandlers)void handler({trigger:"invalidated",...(target?{target}:{})});};
        ${script}
      </script>`);return;
    }
    if(path === "/favicon.ico"){response.writeHead(204);response.end();return;}
    if (request.method === "POST") {
      let raw = "";
      for await (const chunk of request.setEncoding("utf8")) raw += chunk;
      if (raw) bodies.set(key, [...bodies.get(key) ?? [], JSON.parse(raw)]);
    }
    requests.push(key);response.setHeader("content-type", "application/json");
    if (blocked.has(key)) {
      pending.set(key, [...pending.get(key) ?? [], response]);
      response.on("close", () => { if (!response.writableEnded) aborted.push(key); });
    } else void Promise.resolve(reply(path, url)).then(value => response.end(JSON.stringify(value))).catch(error => {
      // A refusal the Host would send carries its status and code; anything else is a server failure.
      const refusal = error as { status?: number; code?: string; message?: string };
      response.writeHead(refusal.status ?? 500); response.end(JSON.stringify(refusal.code ? { error: refusal.message, code: refusal.code } : { error: String(error) }));
    });
  });
  await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const page = await browser.page();
  await page.command("Page.navigate", { url: `http://127.0.0.1:${address.port}/` });
  await page.wait("window.parentView && window.boot");
  const count = (key: string) => requests.filter(request => request === key).length;
  return { page, requests, bodies, aborted, blocked, pending, count };
}
/** A plugin's client as the page mounts it on its own surface: each companion is a bundle of its own. */
const pageFactory = (id: string) => pluginSurfaceClients().find(client => client.id === id)!.factory;
// A companion's reads go to its own plugin's routes (`host.pluginRoute`); the fixture serves them at `/<plugin>/…`.
const companionHost = (name: string) => `onRefresh:handler=>{refreshHandlers.add(handler);return ()=>refreshHandlers.delete(handler);},root:document.querySelector('[data-companion]'),drafts:{read:async key=>(window.fixtureDrafts??=new Map()).get(key)??null,write:async(key,value)=>{const drafts=window.fixtureDrafts??=new Map();if(value===null)drafts.delete(key);else drafts.set(key,value);},compareAndSwap:async(key,expected,value)=>{const drafts=window.fixtureDrafts??=new Map();if((drafts.get(key)??null)!==expected)return false;if(value===null)drafts.delete(key);else drafts.set(key,value);return true;}},mountPluginClient:mount,translate:globalThis.t.text,route:path=>path,pluginId:'${testPluginUuid('io.molis.work.' + name)}',pluginRoute:path=>'/${name}'+path,headers:()=>({}),openPlugin:()=>{} ,reviews:{show:(element,query,options)=>{
  window.fixtureReviewShow ??= (${AGENT_REVIEW_CLIENT_FACTORY_SCRIPT})({mountPluginClient:mount,route:path=>path,headers:()=>({})});
  return fixtureReviewShow(element,query.runIds.map(run_id=>({run_id})),query.sessionId,query.workspaceId,query,
    {lifetime:mountedScopes.get(element.closest('[data-companion]')),signal:options?.signal});
}}`;
const gitMarkup = () => withPageText("zh", ["git"], () => renderGitBrowserDirectory() + renderGitBrowserResult());
const fixedMarkup = '<button data-companion-refresh><span class="mw-spinner" hidden></span>刷新</button><p data-companion-status></p><div data-companion-content></div>';
const gitState = (workspace: string, changes: string[] = [], staged: string[] = [], head = "current") => ({
  workspace: { workspace_id: workspace }, selected: null, next_cursor: null,
  items: [...staged.map(path => ({ kind: "staged", path: [path], label: path })), ...changes.map(path => ({ kind: "changes", path: [path], label: path }))],
  view: { phase: "ready", head, counts: { conflicts: 0, changes: changes.length, staged: staged.length } },
});
const state = (name: string) => name === "git" ? gitState("ws") : { html: '<p data-current>current fixed content</p>' };

test("GITREF-01 GITREF-03 Git refresh keeps current row identity and focus, updates order and clears invalid scopes", { timeout: 30_000 }, async t => {
  const view = gitState;
  let current = view("ws", ["note.md"]);
  const gates: Array<{ entered(): void; response: Promise<ReturnType<typeof view>> }> = [];
  const f = await fixture(t, `<section data-work-surface="git" data-companion="git">${gitMarkup()}</section>`, `
    const host={${companionHost("git")}};window.boot=()=>(${pageFactory("git")})(host);boot();
  `, path => {
    if (path.endsWith("/summary")) return { summary: null, workspace: current.workspace };
    if (path.endsWith("/reviews")) return { reviews: [], html: "", omitted: 0 };
    if (path === "/git/state") { const gate = gates.shift(); gate?.entered(); return gate?.response ?? current; }
    return state("git");
  }); if (!f) return;
  const { page } = f, ready = "!document.querySelector('[data-git-refresh]').disabled";
  const refresh = () => {
    const entered = Promise.withResolvers<void>(), response = Promise.withResolvers<ReturnType<typeof view>>();
    gates.push({ entered: entered.resolve, response: response.promise });
    t.after(() => response.resolve(current)); void page.evaluate("fireRefresh()").catch(entered.reject);
    return { entered: entered.promise, respond(value: ReturnType<typeof view>) { current = value; response.resolve(value); }, fail() { response.reject(new Error("controlled state read failure")); } };
  };
  await page.evaluate("parentView.hidden=false");
  await page.wait("document.querySelector('[data-git-path]') && " + ready);
  await page.evaluate("window.savedRow=document.querySelector('[data-git-path]');savedRow.focus()");
  const same = refresh(); await same.entered;
  assert.equal(await page.evaluate("savedRow.isConnected"), true, "a pending state read keeps the real interaction target");
  assert.equal(await page.evaluate("document.activeElement===savedRow"), true, "a background refresh keeps keyboard intent too");
  same.respond(view("ws", ["note.md"], ["staged.md"])); await page.wait(ready);
  assert.equal(await page.evaluate("savedRow.isConnected && [...document.querySelectorAll('[data-git-path]')].includes(savedRow)"), true, "the same key commits through the existing node");
  assert.equal(await page.evaluate("document.activeElement===savedRow"), true);
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-git-path]')].map(row=>JSON.parse(row.dataset.gitPath))"), [[["staged.md"], "index"], [["note.md"], "worktree"]]);
  const removed = refresh(); await removed.entered; removed.respond(view("ws", ["next.md"])); await page.wait(ready);
  assert.equal(await page.evaluate("savedRow.isConnected"), false, "a genuinely removed path is not kept as an action target");
  await page.evaluate("window.previousScopeRow=document.querySelector('[data-git-path]')");
  const changed = refresh(); await changed.entered; changed.respond(view("ws-two", ["next.md"])); await page.wait(ready);
  assert.equal(await page.evaluate("previousScopeRow.isConnected"), false, "an equal path in another workspace gets its own node");
  assert.equal(await page.evaluate("document.querySelectorAll('[data-git-path]').length"), 1);
  const failed = refresh(); await failed.entered; failed.fail(); await page.wait(ready);
  assert.equal(await page.evaluate("document.querySelectorAll('[data-git-path]').length"), 0, "a refused state read cannot leave an old scope interactive");
  assert.equal(await page.evaluate("document.querySelector('[data-git-history]').disabled"), true);
  assert.deepEqual(await page.evaluate("errors"), []);
});

test("Git follows the cursors for files, operations and results, and a refresh rereads every row on show", { timeout: 30_000 }, async t => {
  const workspace = { workspace_id: "ws" };
  // The fixture pages like Git does: after the cursor (the last key shown), at most `page_size` rows.
  const paged = <T>(rows: T[], url: URL, key: (row: T) => string) => {
    const cursor = url.searchParams.get("cursor"), size = Number(url.searchParams.get("page_size"));
    const after = cursor === null ? rows : rows.slice(rows.findIndex(row => key(row) === cursor) + 1), items = after.slice(0, size);
    return { items, next_cursor: items.length < after.length ? key(items.at(-1)!) : null };
  };
  const files = Array.from({ length: 31 }, (_, n) => `file-${String(n).padStart(2, "0")}.md`);
  const operations = Array.from({ length: 7 }, (_, n) => ({ review_id: "review-" + n, operation_id: "op-" + n, tool: "git-push", outcome: n === 6 ? "denied" : "succeeded" }));
  const results = Array.from({ length: 31 }, (_, n) => ({ saved: null,
    result: { outcome: "succeeded", review: { review_id: "result-" + n, requested_at: "2026-12-01T00:00:00Z", action: "stage", paths: [n + ".md"] } } }));
  const asked: string[] = [];
  const f = await fixture(t, `<section data-companion="git">${gitMarkup()}</section>`, `
    const host={${companionHost("git")},reviews:{show:async()=>{}}};
    window.boot=()=>(${pageFactory("git")})(host);boot();
  `, (path, url) => {
    asked.push(path + url.search);
    if (path === "/git/state") {
      const state = gitState("ws", files);
      return { ...state, ...paged(state.items, url, row => row.label) };
    }
    if (path === "/git/summary") return { workspace, summary: {
      branch: "main", remotes: [], branches: ["main"], staged: [], conflicted: [], merging: false, revision: "one",
    } };
    if (path === "/git/operations") return { workspace, ...paged(operations, url, row => row.review_id) };
    assert.equal(path, "/git/results");
    return { workspace, ...paged(results, url, row => row.result.review.review_id) };
  }); if (!f) return;
  const { page } = f, ready = "!document.querySelector('[data-git-refresh]').disabled";
  const shown = {
    files: "document.querySelectorAll('[data-git-path]').length", operations: "document.querySelectorAll('[data-git-operations] li').length",
    results: "document.querySelector('[data-git-result-choice]').options.length",
  };
  await page.evaluate("parentView.hidden=false");
  await page.wait("document.querySelector('[data-git-path]') && " + ready);
  assert.deepEqual([await page.evaluate(shown.files), await page.evaluate(shown.operations)], [30, 6]);
  assert.equal(await page.evaluate("document.querySelector('[data-git-group=unstaged] h4').textContent.endsWith('31')"), true, "the group counts every file, not the page");
  await page.click("[data-git-changes-more]"); await page.wait("document.querySelector('[data-git-changes-more]').hidden");
  await page.click("[data-git-operations-more]"); await page.wait("document.querySelector('[data-git-operations-more]').hidden");
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-git-operations] li')].map(e=>e.dataset.outcome).at(-1)"), "denied");
  await page.click("[data-git-history]");
  await page.wait("!document.querySelector('[data-git-results-more]').hidden");
  await page.click("[data-git-results-more]"); await page.wait("document.querySelector('[data-git-results-more]').hidden");
  await page.evaluate("{const choice=document.querySelector('[data-git-result-choice]');choice.value='result-30';choice.dispatchEvent(new Event('change'));}");
  const before = asked.length;
  // The open history is read last, inside the same refresh: once it is asked for, a released Refresh button means the reread is done.
  await page.evaluate("fireRefresh()"); await until(() => asked.slice(before).some(query => query.startsWith("/git/results"))); await page.wait(ready);
  assert.deepEqual(asked.slice(before).filter(query => !query.startsWith("/git/summary")).map(query => query.replace(/workspace_id=ws&?/u, "")),
    ["/git/state?page_size=31", "/git/operations?page_size=7", "/git/results?page_size=31"], "each list rereads from its start, as many rows as are on show");
  assert.deepEqual([await page.evaluate(shown.files), await page.evaluate(shown.operations), await page.evaluate(shown.results)], [31, 7, 31],
    "a refresh does not fold any list back to its first page");
  assert.equal(await page.evaluate("document.querySelector('[data-git-result-choice]').value"), "result-30", "the chosen result stays chosen");
  assert.deepEqual(await page.evaluate("errors"), []);
});

test("W2-18-DIFF-FILE-01: a real Coding frozen output selects distinct files and repeated paths; refresh, reopen and late responses keep the chosen index", { timeout: 60_000 }, async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "coding-fixed-diff-"))), path = join(directory, "project.db");
  seedDemoBoard(path);
  const store = new LocalProjectDatabase(path), sessions = codingSessions(directory, DEMO_PROJECT_ID);
  // Coding keeps its sessions in its own library in the partition, so it starts as the per-partition assembly starts it.
  const installs = openHomePluginStore(directory), partitionScope = partitionPluginScope(directory, DEMO_PROJECT_ID, codingManifest.plugin_uuid, installIdentity(codingManifest));
  const at = "2026-09-28T10:00:00.000Z", ref = { session_id: "runtime-session", run_id: "run-one" };
  await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "coding-one", title: "Fixed changes", runtime_id: "prologue", at });
  await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, "coding-one", ref.session_id, at);
  let readable = true, reads = 0;
  const rows = [["empty.txt", "", ""], ["cart.mjs", "old\n", "new\n"], ["cart.mjs", "new\n", "latest <script>\n"]].map(([target, before, after], index) => ({
    request: { reference: { owner: { kind: "agent-review" as const, project_id: DEMO_PROJECT_ID, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install" }, id: "review-" + index, version: "proposal-1" }, review_id: "review-" + index, project_id: DEMO_PROJECT_ID, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", run: ref, kind: "text-edit",
      document: { kind: "text-edit", target_path: target, exists: true, before_text: before, after_text: after } },
    receipt: { review_id: "review-" + index, status: "approved", effect_settled: true, effect_error: null },
  }));
  const privateValues = new Map<string, string>();
  // The fake Agent Host answers its actions (R8 batch 3) from one table.
  const agentHost = withFakeAgentHost({ actions: pluginActions(store, DEMO_PROJECT_ID), agentHost: { async invoke<I, O>(definition: { capability_id: string }, _input: I): Promise<O> {
    reads++; if (!readable) throw new Error("runtime unavailable after capture");
    // Coding's wake loop reads the waits through `agent.collaboration.read`, which this table does not serve: its reads never land here.
    if (definition.capability_id === agent.readSession.capability_id) return { runs: [ref] } as O;
    if (definition.capability_id === agent.readRun.capability_id) return { ref, phase: "completed" } as O;
    if (definition.capability_id === agent.readRunReviews.capability_id) return structuredClone(rows) as O;
    throw new Error("Unexpected capability " + definition.capability_id);
  } } });
  const platform = createPluginPlatform({ project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db, actions: agentHost.actions,
    artifacts: new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: id => store.eventCursor(id) }),
    processItems: new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: id => store.eventCursor(id) }), ui: new UiHost(),
    home: { directory, completeText: () => undefined, consents: new MemoryPluginConsentLedger(),
      assertStorageOwner: () => { throw new Error("this platform holds no Home storage owner"); } }, installDatabase: installs.db, partitionScope,
    privateStorageFor: () => ({ get: key => privateValues.get(key) ?? null, set: (key, value) => { privateValues.set(key, value); }, delete: key => privateValues.delete(key) }),
  });
  const started = await platform.start([{ definition: registerHostCode(createCodingPlugin()) }, { definition: registerHostCode(createDiffPlugin()) }]);
  t.after(async () => { await platform.closeCoordination(); store.close(); installs.db.close(); await rm(directory, { recursive: true, force: true }); });
  assert.deepEqual(started.failed, []); assert.deepEqual(started.blocked, []);
  const dispatch = async (pathname: string, method: "GET" | "POST" = "GET", body?: unknown, query: Record<string, string> = {}) => {
    const restore = installTextForTest({ locale: "zh", packs: [pagePack("coding", "zh"), pagePack("diff", "zh")] });
    try {
      const result = await platform.router().dispatch({ actor_id: "tester", method, pathname, body, query });
      assert.equal(result?.status, 200, JSON.stringify(result?.body)); return result!.body;
    } finally { restore(); }
  };
  const producer = "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/coding-one/runs/run-one/changeset";
  const saved = await dispatch(producer, "POST") as { reference: { artifact_id: string; version: number } };
  assert.ok(saved.reference);
  await dispatch(producer + "/output", "POST", { expected_reference: null });
  platform.wiring.bind({ project_id: DEMO_PROJECT_ID, actor_id: "tester", target_plugin_id: "b146d5da-fb05-4e3a-9e7a-1b1038f79ceb", target_port: "changeset",
    source_plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", source_port: "changeset", origin: "user" });
  platform.wiring.selectInputGroup("b146d5da-fb05-4e3a-9e7a-1b1038f79ceb", "change-set"); await platform.wiring.drain();
  // The assertion below measures fixed-output reads, after the producer's startup/wake jobs have settled and stopped.
  await platform.stopProjectJobs(DEMO_PROJECT_ID);
  readable = false; const capturedReads = reads, indices: number[] = [];
  const fixedState = async (index: number) => {
    const state = await dispatch("/api/plugins/b146d5da-fb05-4e3a-9e7a-1b1038f79ceb/state", "GET", undefined, { change_index: String(index) }) as { view: DiffView };
    // The Host's presentation seam: the owner's genuine view is rendered by the public Diff renderer.
    return { ...state, html: withPageText("zh", ["diff"], () => renderDiff({ labels: DIFF_LABELS, view: state.view, primitives: {
      escape: value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;"),
      icon: name => icon(name as Parameters<typeof icon>[0]),
      text: readText,
    } })) };
  };
  const previous = await fixedState(1);
  const f = await fixture(t, `<section data-work-surface="diff" data-companion="diff">${fixedMarkup}</section>`, `
    const host={${companionHost("diff")}};
    window.root=host.root;window.boot=()=>(${pageFactory("diff")})(host);boot();
  `, (_path, url) => { const index = Number(url.searchParams.get("change_index") ?? 0); indices.push(index); return fixedState(index); });
  if (!f) return;
  const { page, blocked, pending } = f;
  await page.evaluate("parentView.hidden=false");
  await page.wait("document.querySelectorAll('[data-action=\"diff.show-file\"]').length === 3 && !document.querySelector('[data-companion-refresh]').disabled");
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-action=\"diff.show-file\"]')].map(button=>button.textContent.trim())"), ["1. empty.txt", "2. cart.mjs", "3. cart.mjs"]);
  await page.click('[data-change-index="1"]');
  await page.wait("document.querySelector('[data-companion-content]').textContent.includes('old') && !document.querySelector('[data-companion-refresh]').disabled");
  blocked.add("GET /diff/state"); await page.click("[data-companion-refresh]"); await until(() => pending.has("GET /diff/state"));
  blocked.delete("GET /diff/state"); await page.click('[data-change-index="2"]');
  const ready = "document.querySelector('[data-change-index=\"2\"]')?.getAttribute('aria-pressed') === 'true' && document.querySelector('[data-companion-content]').textContent.includes('latest <script>') && !document.querySelector('[data-companion-refresh]').disabled";
  await page.wait(ready);
  pending.get("GET /diff/state")![0]!.end(JSON.stringify(previous)); await pause(80); await page.wait(ready);
  await page.click("[data-companion-refresh]"); await page.wait(ready);
  await page.evaluate("parentView.hidden=true"); await pause(80); await page.evaluate("parentView.hidden=false"); await page.wait(ready);
  assert.equal(indices.at(-1), 2); assert.equal(reads, capturedReads, "all file selection reads the fixed Coding output without the unavailable Agent runtime");
  assert.deepEqual(await page.evaluate("errors"), []);
});

for (const name of ["git", "diff"]) {
  test(`${name} owns visible queries and listeners across hide, detach and remount`, { timeout: 30_000 }, async t => {
    const body = name === "git" ? gitMarkup() : fixedMarkup;
    const f = await fixture(t, `<section data-work-surface="${name}" data-companion="${name}">${body}</section>`, `
      const host={${companionHost(name)}};
      window.root=host.root;window.boot=()=>(${pageFactory(name)})(host);boot();
    `, path => {
      if (path.endsWith("/directory")) return { result: { outcome: "directory", entries: [{ name: "note.txt", kind: "file", path: ["note.txt"] }] } };
      if (path.endsWith("/summary")) return { summary: null, workspace: { workspace_id: "ws" } };
      if (path.endsWith("/reviews")) return { reviews: [], html: "", omitted: 0 };
      return state(path.split("/")[1]!);
    }); if (!f) return;
    const { page, blocked, pending, aborted, count } = f;
    assert.equal(f.requests.length, 0, "initial hidden ancestor starts no queries");
    const key = `GET /${name}/state`, refresh = name === "git" ? "[data-git-refresh]" : "[data-companion-refresh]";
    const ready = name === "git" ? "document.querySelector('[data-git-status]').textContent==='current' && !document.querySelector('[data-git-refresh]').disabled"
      : "document.querySelector('[data-current]') && !document.querySelector('[data-companion-refresh]').disabled";
    if(name === "git")blocked.add("GET /git/summary");
    await page.evaluate("parentView.hidden=false");
    if(name === "git"){
      await until(() => pending.has("GET /git/summary"));
      assert.equal(await page.evaluate("document.querySelector('[data-git-refresh]').disabled"),true,"refresh includes its source-control summary");
      assert.equal(await page.evaluate("document.querySelector('[data-git-status]').textContent.includes('正在读取')"),true);
      blocked.delete("GET /git/summary");pending.get("GET /git/summary")![0]!.end(JSON.stringify({summary:null,workspace:{workspace_id:"ws"}}));
    }
    await page.wait(ready);
    blocked.add(key);await page.click(refresh);await until(() => pending.has(key));
    await page.evaluate("parentView.hidden=true");await until(() => aborted.includes(key));
    const hidden = f.requests.length;await pause(120);assert.equal(f.requests.length, hidden);
    blocked.delete(key);await page.evaluate("parentView.hidden=false");await page.wait(ready);
    pending.get(key)![0]!.end(JSON.stringify({ html: "stale response", workspace: null }));await pause(80);await page.wait(ready);
    assert.equal(await page.evaluate("root.textContent.includes('stale response')"), false);
    if (name === "git") {
      // An old history click must not start its next query using the newly visible scope.
      const reviews = "GET /api/agent/reviews";blocked.add(reviews);
      await page.click("[data-git-history]");await until(() => pending.has(reviews));
      await page.evaluate("parentView.hidden=true");await until(() => aborted.includes(reviews));
      blocked.delete(reviews);await page.evaluate("parentView.hidden=false");await page.wait(ready);
      pending.get(reviews)![0]!.end(JSON.stringify({ reviews: [], html: "", omitted: 0 }));await pause(80);
      assert.equal(count("GET /git/results"), 0, "no continuation of the old history action after hide");
    }
    // Detach while a real HTTP read waits, then attach the same DOM and initialize twice.
    blocked.add(key);await page.click(refresh);await until(() => pending.get(key)!.length === 2);
    await page.evaluate("root.remove()");await until(() => aborted.filter(item => item === key).length === 2);
    blocked.delete(key);await page.evaluate("parentView.append(root);boot();boot()");await page.wait(ready);
    const before = count(key);await page.click(refresh);await page.wait(ready);await pause(100);
    assert.equal(count(key) - before, 1, "one click has one current refresh chain");
    await page.evaluate("root.remove()");await pause(100);const detached = f.requests.length;
    await page.evaluate(`root.querySelector(${JSON.stringify(refresh)}).click()`);await pause(100);
    assert.equal(f.requests.length, detached, "disposed DOM no longer handles refresh");
    assert.deepEqual(await page.evaluate("errors"), []);
  });
}

test("BL-360: the Host review surface keeps drafts, details and focus when current choices disappear", { timeout: 30_000 }, async t => {
  let available = true;
  const row: AgentReviewRow = { request: { reference: { owner: { kind: "agent-review" as const, project_id: "p", plugin_id: "plugin", install_id: "install" }, id: "current", version: "proposal-1" }, review_id: "current", project_id: "p", plugin_id: "plugin", run: { session_id: "s", run_id: "r" }, kind: "text-edit",
    document: { kind: "text-edit", target_path: "note.md", exists: true, before_text: "before", after_text: "after" }, requested_at: new Date().toISOString() },
    decisions: { approve: { available: true }, reject: { available: true } } };
  const f = await fixture(t, '<section id="owner"><section id="reviews"></section></section>', `
    window.owner=document.querySelector('#owner');window.container=document.querySelector('#reviews');
    const show=(${AGENT_REVIEW_CLIENT_FACTORY_SCRIPT})({mountPluginClient:mount,route:path=>path,headers:()=>({})});
    window.boot=()=>{const lifetime=mount(owner);lifetime.whenVisible(signal=>{window.readReviews=()=>show(container,[],null,'ws',undefined,{lifetime,signal});void readReviews();});};boot();
  `, () => {
    const decision = available ? { available: true as const } : { available: false as const, code: "agent.pending_not_open", reason: { owner: "workbench", key: "workbench.agent-review.no-waiter" } };
    row.decisions = { approve: decision, reject: decision };
    return { reviews: [row], html: withPageText("zh", [], () => renderAgentReviewSurface({ rows: [row], primitives: { escape: value => value, icon, formatDate: value => value } })), omitted: 0 };
  });
  if (!f) return;
  await f.page.evaluate("parentView.hidden=false");
  await f.page.wait("container.querySelector('[data-agent-review-approve]')");
  await f.page.evaluate("const draft=container.querySelector('[data-agent-review-feedback]');draft.value='保留这条修改意见';draft.dispatchEvent(new Event('input',{bubbles:true}));container.querySelector('details[data-review-detail]').open=true;container.querySelector('[data-agent-review-reject]').focus()");
  assert.equal(await f.page.evaluate("document.activeElement.hasAttribute('data-agent-review-reject')"), true);
  available = false; await f.page.evaluate("readReviews()");
  assert.deepEqual(await f.page.evaluate("[!container.querySelector('[data-agent-review-approve]'),!container.querySelector('[data-agent-review-reject]'),document.activeElement.dataset.agentReviewItem,container.querySelector('[data-agent-review-feedback]')===null,container.querySelector('details[data-review-detail]').open]"), [true, true, "current", true, true]);
  available = true; await f.page.evaluate("readReviews()");
  assert.equal(await f.page.evaluate("container.querySelector('[data-agent-review-feedback]').value"), "保留这条修改意见");
  assert.deepEqual(await f.page.evaluate("errors"), []);
});

test("Host reviews retain decisions across hiding without rendering stale results or accumulating listeners", { timeout: 30_000 }, async t => {
  let empty = true;
  const review = '<article data-agent-review-item="r1"><button data-agent-review-approve="r1">批准</button><button data-agent-review-reject="r1">拒绝</button><div data-review-recovery></div></article>';
  const f = await fixture(t, '<section id="owner"><section id="reviews" hidden></section></section>', `
    window.owner=document.querySelector('#owner');window.container=document.querySelector('#reviews');window.decisions=0;
    const show=(${AGENT_REVIEW_CLIENT_FACTORY_SCRIPT})({mountPluginClient:mount,route:path=>path,headers:()=>({}),onDecision:()=>{decisions++;}});
    window.boot=()=>{const lifetime=mount(owner);if(!lifetime)return;lifetime.whenVisible(signal=>{window.readReviews=()=>show(container,[],null,'ws',undefined,{lifetime,signal});void readReviews();});};boot();
  `, path => path.endsWith("/decide") ? { receipt: { effect_settled: true } } : { reviews: empty ? [] : [{}], html: empty ? "" : review, omitted: 0 });
  if (!f) return;
  const { page, blocked, pending, aborted, count } = f;
  await page.evaluate("parentView.hidden=false");await until(() => count("GET /api/agent/reviews") === 1);
  await page.wait("container.hidden");
  empty = false;await page.evaluate("readReviews()");await page.wait("!container.hidden && container.querySelector('[data-agent-review-approve]')");
  blocked.add("GET /api/agent/reviews");await page.evaluate("void readReviews()");await until(() => pending.has("GET /api/agent/reviews"));
  await page.evaluate("parentView.hidden=true");await until(() => aborted.includes("GET /api/agent/reviews"));
  blocked.delete("GET /api/agent/reviews");await page.evaluate("parentView.hidden=false");await page.wait("container.querySelector('[data-agent-review-approve]')?.disabled===false");
  blocked.add("POST /api/agent/reviews/decide");await page.click("[data-agent-review-approve]");await until(() => pending.has("POST /api/agent/reviews/decide"));
  // Ordinary review polling in the same visible scope must not suppress the decision callback.
  await page.evaluate("readReviews()");pending.get("POST /api/agent/reviews/decide")![0]!.end(JSON.stringify({ receipt: { effect_settled: true } }));
  await page.wait("decisions===1 && container.querySelector('[data-agent-review-approve]')?.disabled===false");
  await page.click("[data-agent-review-reject]");await until(() => pending.get("POST /api/agent/reviews/decide")!.length === 2);
  await page.evaluate("parentView.hidden=true");await pause(80);
  assert.equal(aborted.includes("POST /api/agent/reviews/decide"), false, "hiding does not cancel or replay an already dispatched decision");
  await page.evaluate("parentView.hidden=false");await page.wait("container.querySelector('[data-agent-review-approve]')?.disabled===true");
  pending.get("POST /api/agent/reviews/decide")![1]!.end(JSON.stringify({ receipt: { effect_settled: true } }));await pause(100);
  assert.equal(await page.evaluate("decisions"), 1, "late decision cannot act in a new visible scope");
  await page.evaluate("readReviews()");await page.wait("container.querySelector('[data-agent-review-approve]')?.disabled===false");
  await page.evaluate("owner.remove()");await pause(100);await page.evaluate("parentView.append(owner);boot();boot()");
  await page.wait("container.querySelector('[data-agent-review-approve]')?.disabled===false");
  blocked.delete("POST /api/agent/reviews/decide");const before=count("POST /api/agent/reviews/decide");
  await page.click("[data-agent-review-approve]");await page.wait("decisions===2");await pause(100);
  assert.equal(count("POST /api/agent/reviews/decide")-before,1);
  assert.deepEqual(await page.evaluate("errors"), []);
});

for (const name of ["git"]) test(`${name} refreshes changed revisions, resumes after disconnect and stops while hidden`, { timeout: 30_000 }, async t => {
  let revision = 1;
  const markup = gitMarkup();
  const f = await fixture(t, `<section data-work-surface="${name}" data-companion="${name}">${markup}</section>`, `
    const host={${companionHost(name)}};
    window.boot=()=>(${pageFactory(name)})(host);boot();
  `, path => {
    if(path.endsWith('/directory'))return {result:{outcome:'directory',entries:[{name:'version-'+revision,kind:'file',path:['version-'+revision]}]}};
    if(path.endsWith('/summary'))return {summary:null,workspace:{workspace_id:'ws'}};
    if(path.endsWith('/reviews'))return {reviews:[],html:'',omitted:0};
    if(name==='git' && path==='/git/state'){const value=gitState('ws');return {...value,view:{...value.view,head:'version-'+revision}};}
    return state(path.split('/')[1]!);
  });if(!f)return;
  const {page,count,blocked,pending,aborted}=f, key=`GET /${name}/state`;
  const visible=(n:number)=>`document.querySelector('[data-git-status]').textContent==='version-${n}'`;
  await page.evaluate('parentView.hidden=false');await page.wait(visible(1));
  const before=count(key);await pause(2200);
  assert.equal(count(key),before,'an idle page makes no state reads');
  // A notice for another view reads nothing; one for the changes view reads the folder on show once.
  await page.evaluate("fireRefresh({topics:['view:another']})");
  revision=2;await page.evaluate("fireRefresh({topics:['view:changes']})");await page.wait(visible(2));
  assert.equal(count(key),before+1,'only the notice for the changes view reads it');
  blocked.add(key);await page.evaluate('fireRefresh()');await until(()=>pending.has(key));
  pending.get(key)![0]!.writeHead(503);pending.get(key)![0]!.end('{}');blocked.delete(key);
  await page.wait("!document.querySelector('[data-git-refresh]').disabled");
  revision=3;await page.evaluate('fireRefresh()');await page.wait(visible(3));
  blocked.add(key);await page.evaluate('fireRefresh()');await until(()=>(pending.get(key)?.length??0)===2);
  await page.evaluate('parentView.hidden=true');await until(()=>aborted.includes(key));
  const hidden=f.requests.length;await page.evaluate('fireRefresh()');await pause(2200);assert.equal(f.requests.length,hidden,'a hidden notice does not initiate requests');
  blocked.delete(key);revision=4;await page.evaluate('parentView.hidden=false');await page.wait(visible(4));
  assert.deepEqual(await page.evaluate('errors'),[]);
});

test("SYS-50: a Git refresh waits for the open difference, then refreshes without stranding its action", { timeout: 30_000 }, async t => {
  let revision = 1;
  const f = await fixture(t, `<section data-work-surface="git" data-companion="git">${gitMarkup()}</section>`, `
    const host={${companionHost("git")}};
    window.boot=()=>(${pageFactory("git")})(host);boot();
  `, path => {
    if (path.endsWith("/summary")) return { summary: null, workspace: { workspace_id: "ws" } };
    if (path.endsWith("/reviews")) return { reviews: [], html: "", omitted: 0 };
    if (path === "/api/host/plugin-page-actions") return { html: '<p class=current-diff>fixed difference</p>' };
    if (path === "/git/prepare-index") return {};
    return gitState("ws", ["note.md"], [], "version-" + revision);
  }); if (!f) return;
  const { page, count, blocked, pending } = f, diff = "POST /git/diff";
  await page.evaluate("parentView.hidden=false");
  await page.wait("document.querySelector('[data-git-path]') && !document.querySelector('[data-git-refresh]').disabled");
  blocked.add(diff); await page.click("[data-git-path]"); await until(() => pending.has(diff));
  const reads = count("GET /git/state");
  revision++; await page.evaluate("fireRefresh()");
  assert.equal(count("GET /git/state"), reads, "the requested refresh does not invalidate the unfinished difference");
  pending.get(diff)![0]!.end(JSON.stringify({ result: { outcome: "diff" }, selected: {
    workspace_id: "ws", path: ["note.md"], side: "worktree", revision: "one", reference: { artifact_id: "fixed", version: 1 },
  } }));
  await page.wait("document.querySelector('.current-diff')?.textContent==='fixed difference' && !document.querySelector('[data-git-index-action]').hidden");
  await page.wait("document.querySelector('[data-git-status]').textContent==='version-2' && !document.querySelector('[data-git-refresh]').disabled");
  assert.equal(count("POST /api/host/plugin-page-actions"), 1, "the fixed difference remains on its captured version");
  await page.click("[data-git-index-action]"); await until(() => count("POST /git/prepare-index") === 1);
  assert.deepEqual(await page.evaluate("errors"), []);
});

test("SSC-15 Git offers 「设为输出」 beside a refusal that the folder is only an input, and asks again once the Host made it the output", { timeout: 30_000 }, async t => {
  let prepared = 0;
  const refusal = (code: string, message: string) => Object.assign(new Error(message), { status: 403, code });
  const f = await fixture(t, `<section data-work-surface="git" data-companion="git">${gitMarkup()}</section>`, `
    window.setOutputCalls=[];
    const host={${companionHost("git")},workspaces:{setOutput:id=>{setOutputCalls.push(id);return Promise.resolve();}}};
    window.boot=()=>(${pageFactory("git")})(host);boot();
  `, async path => {
    if (path.endsWith("/summary")) return { summary: null, workspace: { workspace_id: "ws" } };
    if (path.endsWith("/reviews")) return { reviews: [], html: "", omitted: 0 };
    if (path === "/api/host/plugin-page-actions") return { html: "<p class=current-diff>fixed difference</p>" };
    if (path === "/git/diff") return { result: { outcome: "diff" }, selected: {
      workspace_id: "ws", path: ["note.md"], side: "worktree", revision: "one", reference: { artifact_id: "fixed", version: 1 } } };
    if (path === "/git/prepare-index") {
      prepared++;
      if (prepared === 1) throw refusal("actions.forbidden", "没有权限");
      if (prepared === 2) throw refusal("projects.directory_input_only", "这个目录只作输入，设为输出目录后才能写入或在里面运行");
      return {};
    }
    return gitState("ws", ["note.md"]);
  }); if (!f) return;
  const { page, count } = f;
  await page.evaluate("parentView.hidden=false");
  await page.wait("document.querySelector('[data-git-path]') && !document.querySelector('[data-git-refresh]').disabled");
  await page.click("[data-git-path]");
  await page.wait("document.querySelector('.current-diff')?.textContent==='fixed difference' && !document.querySelector('[data-git-index-action]').hidden");
  await page.click("[data-git-index-action]");
  await page.wait("document.querySelector('[data-git-notice]').textContent.includes('没有权限') && !document.querySelector('[data-git-index-action]').disabled");
  assert.equal(await page.evaluate("!!document.querySelector('[data-git-notice] .git-set-output')"), false, "another refusal offers nothing to do");
  await page.click("[data-git-index-action]");
  await page.wait("!!document.querySelector('[data-git-notice] .git-set-output')");
  assert.match(String(await page.evaluate("document.querySelector('[data-git-notice]').textContent")), /只作输入/u, "the refusal is said, and the button stands beside it");
  assert.equal(count("POST /git/prepare-index"), 2);
  await page.click("[data-git-notice] .git-set-output");
  await until(() => count("POST /git/prepare-index") === 3);
  assert.deepEqual(await page.evaluate("setOutputCalls"), ["ws"], "the Host is asked to make this folder the output; the page does not do it itself");
  await page.wait("!document.querySelector('[data-git-notice]').textContent.includes('只作输入') && document.querySelector('[data-git-index-action]').hidden");
  assert.equal(await page.evaluate("!!document.querySelector('[data-git-notice] .git-set-output')"), false, "the review is prepared: the refusal and its button are gone");
  assert.deepEqual(await page.evaluate("errors"), []);
});

test("T405-GIT-01 a late index decision cannot consume a preparing or pending commit review", { timeout: 30_000 }, async t => {
  let outcome = "pending", operationId = "";
  const f = await fixture(t, `<section data-work-surface="git" data-companion="git">${gitMarkup()}</section>`, `
    window.shows=0;
    const host={${companionHost("git")},reviews:{show:async(element,query,options)=>{window.decide=options.onDecision;window.shows++;}}};
    window.boot=()=>(${pageFactory("git")})(host);boot();
  `, path => {
    if (path.endsWith("/summary")) return { workspace: { workspace_id: "ws" }, summary: {
      branch: "main", head_commit: "head", remotes: [], branches: ["main"], staged: ["note.md"], conflicted: [], merging: false, revision: "one",
    } };
    if (path.endsWith("/operations")) return { workspace: { workspace_id: "ws" }, next_cursor: null, items: [{ operation_id: operationId, review_id: "commit-current", tool: "git-commit", outcome }] };
    return state("git");
  }); if (!f) return;
  const { page, count, blocked, pending } = f, post = "POST /git/operations";
  await page.evaluate("parentView.hidden=false");
  await page.wait("document.querySelector('[data-git-branch]').textContent==='main' && !document.querySelector('[data-git-refresh]').disabled && !document.querySelector('[data-git-commit]').disabled");
  blocked.add(post);
  await page.evaluate("{ const editor=document.querySelector('[data-git-commit-message]');editor.value='current draft';editor.dispatchEvent(new Event('input')); }");
  await page.click("[data-git-commit]"); await until(() => pending.has(post));
  operationId = String(f.bodies.get(post)![0]!.operation_id);
  const reads = count("GET /git/state"), shows = await page.evaluate<number>("shows");
  await page.evaluate("fireRefresh()");
  await page.evaluate("decide('rejected')");
  assert.equal(count("GET /git/state"), reads, "the old receipt and a refresh notice preserve an operation being prepared");
  pending.get(post)![0]!.end(JSON.stringify({ review_id: "commit-current" }));
  await page.wait(`shows>${shows} && document.querySelector('[data-git-sc-status]').textContent.includes('操作审查')`);
  await page.evaluate("decide('settled')");
  assert.equal(await page.evaluate("document.querySelector('[data-git-commit-message]').value"), "current draft", "an older success cannot clear the current pending commit draft");
  assert.equal(count("GET /git/state"), reads, "a pending current operation keeps its review visible");
  outcome = "running"; await page.evaluate("decide('rejected')");
  assert.equal(await page.evaluate("document.querySelector('[data-git-commit-message]').value"), "current draft", "running execution is not a rejected current operation");
  outcome = "unknown"; await page.evaluate("decide('settled')");
  assert.equal(await page.evaluate("document.querySelector('[data-git-commit-message]').value"), "current draft", "unknown execution is not success");
  await page.wait("!document.querySelector('[data-git-refresh]').disabled");
  outcome = "succeeded"; await page.evaluate("decide('rejected')");
  await page.wait("document.querySelector('[data-git-commit-message]').value===''");
  assert.match(await page.evaluate<string>("document.querySelector('[data-git-sc-status]').textContent"), /完成|成功/);
  assert.equal(count(post), 1, "receipt handling never resends the write");
  assert.deepEqual(await page.evaluate("errors"), []);
});

test("T405-GIT-02 a failed or hidden commit-result read preserves its identity and draft until its own success", { timeout: 30_000 }, async t => {
  let outcome = "pending", fail = false, operationId = "";
  const f = await fixture(t, `<section data-work-surface="git" data-companion="git">${gitMarkup()}</section>`, `
    const host={${companionHost("git")},reviews:{show:async(element,query,options)=>{window.decide=options.onDecision;}}};
    window.boot=()=>(${pageFactory("git")})(host);boot();
  `, path => {
    if (path.endsWith("/summary")) return { workspace: { workspace_id: "ws" }, summary: {
      branch: "main", head_commit: "head", remotes: [], branches: ["main"], staged: ["note.md"], conflicted: [], merging: false, revision: "one",
    } };
    if (path.endsWith("/operations")) {
      if (fail) return Promise.reject(new Error("controlled result read failure"));
      return { review_id: "commit-current", workspace: { workspace_id: "ws" }, next_cursor: null, items: [{ operation_id: operationId, review_id: "commit-current", tool: "git-commit", outcome }] };
    }
    return state("git");
  }); if (!f) return;
  const { page, count, blocked, pending, aborted } = f, read = "GET /git/operations";
  await page.evaluate("parentView.hidden=false");
  await page.wait("document.querySelector('[data-git-branch]').textContent==='main' && !document.querySelector('[data-git-refresh]').disabled && !document.querySelector('[data-git-commit]').disabled");
  await page.evaluate("{ const editor=document.querySelector('[data-git-commit-message]');editor.value='retained draft';editor.dispatchEvent(new Event('input')); }");
  await page.click("[data-git-commit]");
  await page.wait("document.querySelector('[data-git-sc-status]').textContent.includes('操作审查')");
  await until(() => count(read) >= 2);
  operationId = String(f.bodies.get("POST /git/operations")![0]!.operation_id);
  fail = true; await page.evaluate("decide('settled')"); fail = false;
  assert.equal(await page.evaluate("document.querySelector('[data-git-commit-message]').value"), "retained draft");
  blocked.add(read); await page.evaluate("void decide('settled');true");
  await until(() => pending.has(read));
  await page.evaluate("parentView.hidden=true"); await until(() => aborted.includes(read));
  pending.get(read)![0]!.end(JSON.stringify({ workspace: { workspace_id: "ws" }, next_cursor: null, items: [{ operation_id: operationId, review_id: "commit-current", tool: "git-commit", outcome: "succeeded" }] }));
  assert.equal(await page.evaluate("document.querySelector('[data-git-commit-message]').value"), "retained draft", "a hidden late read cannot clear a draft");
  blocked.delete(read); await page.evaluate("parentView.hidden=false");
  await page.wait("!document.querySelector('[data-git-refresh]').disabled");
  outcome = "succeeded"; await page.evaluate("decide('settled')");
  await page.wait("document.querySelector('[data-git-commit-message]').value===''");
  assert.equal(count("POST /git/operations"), 1, "hide and result-read failure do not repeat the operation");
  assert.deepEqual(await page.evaluate("errors"), []);
});

test("T405-GIT-03 a commit settled before its prepare response arrives is reconciled from its own record", { timeout: 30_000 }, async t => {
  let outcome = "pending", operationId = "";
  const f = await fixture(t, `<section data-work-surface="git" data-companion="git">${gitMarkup()}</section>`, `
    const host={${companionHost("git")},reviews:{show:async(element,query,options)=>{
      window.decide=options.onDecision;
      if(window.holdNextShow){window.holdNextShow=false;window.showBlocked=true;await new Promise(resolve=>window.releaseShow=resolve);}
    }}};
    window.boot=()=>(${pageFactory("git")})(host);boot();
  `, path => {
    if (path.endsWith("/summary")) return { workspace: { workspace_id: "ws" }, summary: {
      branch: "main", head_commit: "head", remotes: [], branches: ["main"], staged: ["note.md"], conflicted: [], merging: false, revision: "one",
    } };
    if (path.endsWith("/operations")) return { workspace: { workspace_id: "ws" }, next_cursor: null, items: [{ operation_id: operationId, review_id: "commit-current", tool: "git-commit", outcome }] };
    return state("git");
  }); if (!f) return;
  const { page, count, blocked, pending } = f, post = "POST /git/operations";
  await page.evaluate("parentView.hidden=false");
  await page.wait("document.querySelector('[data-git-branch]').textContent==='main' && !document.querySelector('[data-git-refresh]').disabled");
  blocked.add(post);
  await page.evaluate("{ const editor=document.querySelector('[data-git-commit-message]');editor.value='already settled draft';editor.dispatchEvent(new Event('input')); }");
  await page.click("[data-git-commit]"); await until(() => pending.has(post));
  operationId = String(f.bodies.get(post)![0]!.operation_id);
  outcome = "succeeded";
  await page.evaluate("decide('settled')");
  assert.equal(await page.evaluate("document.querySelector('[data-git-commit-message]').value"), "already settled draft", "no response identity has arrived yet");
  await page.evaluate("window.holdNextShow=true");
  pending.get(post)![0]!.end(JSON.stringify({ review_id: "commit-current" }));
  await page.wait("window.showBlocked===true");
  const reads = count("GET /git/state"); await page.evaluate("fireRefresh()");
  await until(() => count("GET /git/state") > reads);
  await page.wait("!document.querySelector('[data-git-refresh]').disabled");
  await page.wait("document.querySelector('[data-git-commit-message]').value===''");
  await page.evaluate("releaseShow()");
  assert.equal(count(post), 1, "the original authoritative record settles the UI without replay or a second notification");
  assert.deepEqual(await page.evaluate("errors"), []);
});

for (const phase of ["reading", "shown"]) test(`SYS-51: a late Git decision preserves a new difference while ${phase}`, { timeout: 30_000 }, async t => {
  let reads = 0;
  const selected = (version: number) => ({ workspace_id: "ws", path: ["note.md"], side: version === 1 ? "worktree" : "index", revision: "r" + version,
    reference: { artifact_id: "fixed", version } });
  const f = await fixture(t, `<section data-work-surface="git" data-companion="git">${gitMarkup()}</section>`, `
    const host={${companionHost("git")},reviews:{show:async(element,query,options)=>{window.decide=options.onDecision;}}};
    window.boot=()=>(${pageFactory("git")})(host);boot();
  `, path => {
    if (path.endsWith("/summary")) return { summary: null, workspace: { workspace_id: "ws" } };
    if (path === "/api/host/plugin-page-actions") return { html: '<p class=current-diff>fixed difference</p>' };
    if (path === "/git/prepare-index") return {};
    if (path === "/git/diff") return { result: { outcome: "diff" }, selected: selected(++reads) };
    return gitState("ws", ["note.md"]);
  }); if (!f) return;
  const { page, count, blocked, pending } = f, diff = "POST /git/diff";
  await page.evaluate("parentView.hidden=false");
  await page.wait("document.querySelector('[data-git-path]') && !document.querySelector('[data-git-refresh]').disabled");
  await page.click("[data-git-path]"); await page.wait("!document.querySelector('[data-git-index-action]').hidden");
  await page.click("[data-git-index-action]"); await until(() => count("POST /git/prepare-index") === 1);
  await page.wait("!document.querySelector('[data-git-index-action]').disabled");
  const submittedHidden = await page.evaluate("document.querySelector('[data-git-index-action]').hidden");
  if (phase === "reading") blocked.add(diff);
  await page.click("[data-git-path]");
  if (phase === "reading") await until(() => pending.has(diff));
  else await page.wait("!document.querySelector('[data-git-index-action]').hidden && document.querySelector('[data-git-scope]').textContent.includes('暂存区')");
  await page.evaluate("decide('settled')");
  if (phase === "reading") pending.get(diff)![0]!.end(JSON.stringify({ result: { outcome: "diff" }, selected: selected(2) }));
  await page.wait("!document.querySelector('[data-git-index-action]').hidden && !document.querySelector('[data-git-refresh]').disabled");
  assert.equal(submittedHidden, true, "the submitted difference cannot create another review while it waits");
  assert.match(await page.evaluate<string>("document.querySelector('[data-git-scope]').textContent"), /暂存区/);
  await page.click("[data-git-index-action]"); await until(() => count("POST /git/prepare-index") === 2);
  assert.deepEqual(await page.evaluate("errors"), []);
});

test("QEA-78 a known Git review retries its failed presentation without preparing another operation", { timeout: 30_000 }, async t => {
  const selected = { workspace_id: "ws", path: ["note.md"], side: "worktree", revision: "v1", reference: { artifact_id: "fixed", version: 1 } };
  const f = await fixture(t, `<section data-work-surface="git" data-companion="git">${gitMarkup()}</section>`, `
    const host={${companionHost("git")}}, show = host.reviews.show;
    host.reviews.show = async (...args) => { await show(...args); if (window.failReviewPresentation) { window.failReviewPresentation = false; throw Error('review presentation unavailable'); } };
    window.boot=()=>(${pageFactory("git")})(host);boot();
  `, path => {
    if (path.endsWith("/summary")) return { summary: null, workspace: { workspace_id: "ws" } };
    if (path.endsWith("/reviews")) return { reviews: [], html: "", omitted: 0 };
    if (path === "/git/diff") return { result: { outcome: "diff" }, selected };
    if (path === "/api/host/plugin-page-actions") return { html: '<p class=current-diff>fixed difference</p>' };
    if (path === "/git/prepare-index") return { review_id: "existing-review" };
    return gitState("ws", ["note.md"]);
  }); if (!f) return;
  const { page, count } = f;
  await page.evaluate("parentView.hidden=false");
  await page.wait("document.querySelector('[data-git-path]') && !document.querySelector('[data-git-refresh]').disabled");
  await page.click("[data-git-path]");
  await page.wait("!document.querySelector('[data-git-index-action]').hidden && document.querySelector('[data-git-results]').getAttribute('aria-busy')==='false'");
  await page.evaluate("failReviewPresentation = true");
  await page.click("[data-git-index-action]");
  await page.wait("document.querySelector('[data-git-notice]').textContent.includes('review presentation unavailable') && !document.querySelector('[data-git-index-action]').disabled");
  assert.equal(count("POST /git/prepare-index"), 1);
  const reads = count("GET /api/agent/reviews");
  await page.click("[data-git-index-action]");
  await page.wait("document.querySelector('[data-git-index-action]').hidden");
  assert.equal(count("POST /git/prepare-index"), 1, "the retry only reads the known review");
  assert.ok(count("GET /api/agent/reviews") > reads);
  assert.deepEqual(await page.evaluate("errors"), []);
});
