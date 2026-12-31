import { pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import { changeView } from "./fixtures/coding-change.js";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard, releaseProjectPlugins, handleProjectPluginHttp, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host/testing";
import { agentHostCapabilities as agent, type AgentReviewReceipt } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";

// specs/ai-interaction-experience AC-09 (Coding's Diff): the edits reviewed are the ones frozen, feedback lands on their lines.
test("AC-09: Coding freezes original multi-edit reviews and restores the same output without runtime reads", async () => {
  const root = mkdtempSync(join(tmpdir(), "coding-changeset-http-")), path = join(root, "board.db"); seedDemoBoard(path);
  const store = new LocalProjectDatabase(path), sessions = codingSessions(root, DEMO_PROJECT_ID);
  for (const id of ["app", "foreign"]) { await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: id, title: id, runtime_id: "prologue", at: new Date().toISOString() }); await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, id, id === "app" ? "sdk" : "other-sdk", new Date().toISOString()); }
  const ref = { session_id: "sdk", run_id: "r" };
  let readable = true, reads = 0;
  const rows = [false, true].map((applied, n) => ({ request: { reference: { owner: { kind: "agent-review" as const, project_id: DEMO_PROJECT_ID, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install" }, id: `review-${n}`, version: "proposal-1" }, review_id: `review-${n}`, project_id: DEMO_PROJECT_ID, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", run: ref, kind: "text-edit",
    document: { kind: "text-edit", target_path: "cart.mjs", exists: true, before_text: n ? "new\r\n" : "old\r\n", after_text: n ? "latest <script>\n" : "new\r\n" } },
    receipt: { review_id: `review-${n}`, status: "approved", effect_settled: applied, effect_error: null } }));
  const host = () => ({ store, ...openProjectVersionStores(store), homeDirectory: root, projectId: DEMO_PROJECT_ID, actions: pluginActions(store, DEMO_PROJECT_ID), actorId: "web-user", escapeHtml: String, translate: (s: string) => s,
    agentHost: { async invoke<I, O>(definition: { capability_id: string }, args: I): Promise<O> {
      // Files also refreshes project browsing settings before dispatch; count only Agent reads.
      if ([agent.readSession.capability_id, agent.readRun.capability_id, agent.readRunReviews.capability_id].includes(definition.capability_id)) reads++;
      if (!readable) throw new Error("runtime unavailable");
      if (definition.capability_id === agent.readSession.capability_id) return { runs: (args as any[])[0].session_id === "sdk" ? [ref] : [] } as O;
      if (definition.capability_id === agent.readRun.capability_id) return { ref, phase: "completed" } as O;
      if (definition.capability_id === agent.readRunReviews.capability_id) return structuredClone(rows) as O;
      throw new Error(`Unexpected capability ${definition.capability_id}`);
    } } });
  const server = createServer((req, res) => { void handleProjectPluginHttp(req, res, new URL(req.url!, "http://localhost"), withFakeAgentHost(host())).catch(error => { res.writeHead(500); res.end(String(error)); }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const prefix = '/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/app/runs/r/changeset';
  const request = async (url = prefix, method = "GET", body?: unknown) => { const result = await fetch(`http://127.0.0.1:${address.port}${url}`, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) }); return { status: result.status, body: await result.json() }; };
  try {
    const preview = await request(); assert.equal(preview.status, 200, JSON.stringify(preview.body)); assert.equal(preview.body.reference, null);
    assert.equal(preview.body.change.files.length, 2); assert.equal(preview.body.change.files[0].review.execution, "unknown"); assert.equal(preview.body.change.files[1].review.execution, "applied");
    const assess = prefix.replace("/changeset", "/file-review");
    const payload = { revision: 0, reviews: ["review-0", "review-1"], action: "accepted" };
    assert.equal((await request(assess, "POST", payload)).status, 400, "a write with unknown outcome cannot be accepted");
    assert.equal((await request(assess.replace("/app/", "/foreign/"), "POST", payload)).status, 400);
    const firstView = changeView(preview.body, 0);
    assert.match(firstView.html, /data-phase="ready"/u);
    assert.match(firstView.html, /data-line-side=/u, "a line takes a remark before anything is fixed");
    // 只回统计 (screen-polish 方案乙, `stats`): a write whose outcome is unknown cannot be counted exactly, so the answer is no count; the answer is the count alone, and asking fixes no version.
    assert.deepEqual((await request(prefix+'?stats=1')).body, { stats: null });
    // Every write turned down: nothing reached the disk, which is a known zero (no lines, no files), not "cannot say".
    const receipts = rows.map(row => ({ ...row.receipt }));
    for (const row of rows) Object.assign(row.receipt, { status: "rejected", effect_settled: false });
    assert.deepEqual((await request(prefix+'?stats=1')).body, { stats: { added_lines: 0, removed_lines: 0, files: [] } }, "POLISH-24 没有写入落盘时行数是 0，不是说不准");
    rows.forEach((row, n) => Object.assign(row.receipt, receipts[n]));
    const priorMissing = reads;
    assert.equal((await request(prefix+'?fixed=1')).status, 400);
    assert.equal(reads, priorMissing, "missing fixed artifacts must not read runtime to rebuild");
    const saved = await request(prefix, "POST"); assert.equal(saved.status, 200); assert.equal(saved.body.output, null);
    const pinned = "?version_uuid=" + saved.body.reference.version_uuid;
    assert.deepEqual((await request(prefix + pinned)).body.reference, saved.body.reference);
    assert.equal((await request(prefix + "?version_uuid=" + randomUUID())).status, 400, "an unknown UUID cannot read the saved head");
    assert.equal((await request(prefix.replace('/app/', '/foreign/') + pinned)).status, 400, "a known UUID still belongs to its original session");
    assert.equal((await request(prefix.replace('/app/', '/foreign/'))).status, 400);
    const reading = changeView(saved.body, 1); assert.match(reading.html, /latest &lt;script&gt;/); assert.doesNotMatch(reading.html, /latest <script>/);
    const auto = changeView(saved.body, 1, true);
    assert.equal(auto.view_mode, "write", "第一次写入结果未知时不拼净变更");
    assert.deepEqual(auto.net_groups, [{ path: "cart.mjs", indices: [0, 1], available: false, reason: "有修改未获批准、未生效或结果未知，请逐条查看。" }]);
    assert.match(reading.html, /评论修改后第 1 行/);
    // VUX-33: the reader asks for side by side; the same write, the same escaping and line feedback, in two columns.
    assert.match(reading.html, /data-mode="unified"/); assert.doesNotMatch(reading.html, /mw-diff-split/);
    const split = changeView(saved.body, 1, false, "split"); assert.match(split.html, /data-mode="split"/); assert.match(split.html, /<ol class="mw-diff-rows mw-diff-split"/);
    assert.match(split.html, /latest &lt;script&gt;/); assert.doesNotMatch(split.html, /latest <script>/); assert.match(split.html, /评论修改后第 1 行/);
    assert.match(changeView(saved.body, 1, false, "columns").html, /data-mode="unified"/, "an unknown layout reads as unified");
    // VUX-33 复制补丁: the write on show as a patch git takes, each line with its own ending (the CRLF stays), the same in either layout.
    assert.equal(reading.patch, "--- a/cart.mjs\n+++ b/cart.mjs\n@@ -1 +1 @@\n-new\r\n+latest <script>\n");
    assert.equal(split.patch, reading.patch);
    assert.equal((await request(prefix+'/output', 'POST')).status, 200);
    const catalogPath = '/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/artifacts';
    const catalog = await request(catalogPath);
    assert.equal(catalog.status, 200); assert.equal(catalog.body.artifacts.length, 1);
    const entry = catalog.body.artifacts[0];
    assert.equal(entry.kind, "changeset"); assert.equal(entry.file_count, 2);
    assert.deepEqual(entry.reference, saved.body.reference); assert.equal(entry.change, undefined);
    // Shelf, a Home-hosted platform part since 44B, is not served by this project-plugin harness: its reading of a real Coding result is in
    // shelf-project-results-http, and the change set's text in coding-results-document.
    readable = false; const priorReads = reads;
    assert.deepEqual((await request(prefix, 'POST')).body.reference, saved.body.reference);
    const before = await request();
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    assert.deepEqual((await request()).body, before.body); assert.equal(reads, priorReads);
    assert.deepEqual((await request(catalogPath)).body, catalog.body);
    const diff = await request(`/api/plugins/b146d5da-fb05-4e3a-9e7a-1b1038f79ceb/state?version_uuid=${encodeURIComponent(saved.body.reference.version_uuid)}&change_index=1`);
    assert.equal(diff.status, 200); assert.equal(diff.body.view.rows.at(-1).text, 'latest <script>');
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); rmSync(root, { recursive: true, force: true }); }
});

const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const ref = { session_id: "sdk", run_id: "r" };
const owner = { kind: "agent-review" as const, project_id: DEMO_PROJECT_ID, plugin_id: CODING, install_id: "install" };
const settled = (id: string): AgentReviewReceipt => ({ review_id: id, status: "approved", decided_by: "web-user", decided_at: null, note: null, effect_settled: true, effect_error: null });

// specs/post-anticorruption-roadmap/reference/batches/99.md#acceptance DEL-03, DEL-05.
test("DEL-03 DEL-05: the fixed change set lists the round's own writes and nothing a delete command may have done, and stays as it was saved", async () => {
  const root = mkdtempSync(join(tmpdir(), "coding-changeset-fixed-")), path = join(root, "board.db"); seedDemoBoard(path);
  const store = new LocalProjectDatabase(path), sessions = codingSessions(root, DEMO_PROJECT_ID);
  await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "app", title: "app", runtime_id: "prologue", at: new Date().toISOString() });
  await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, "app", "sdk", new Date().toISOString());
  const edit = (id: string, target_path: string, before_text: string | null, after_text: string) => ({ request: { reference: { owner, id, version: "proposal-1" }, review_id: id, project_id: DEMO_PROJECT_ID, plugin_id: CODING, run: ref, kind: "text-edit",
    document: { kind: "text-edit", target_path, exists: before_text !== null, before_text, after_text } }, receipt: settled(id) });
  // DEL-03: a delete command that ran and exited 0 is only its text; it proves no path.
  const command = { request: { reference: { owner, id: "rm", version: "proposal-1" }, review_id: "rm", project_id: DEMO_PROJECT_ID, plugin_id: CODING, run: ref, kind: "command",
    document: { kind: "command", command: "rm", args: ["cmd.ts"], cwd: ".", timeout_ms: 1000 } }, receipt: settled("rm") };
  // The same review read twice counts once.
  const rows: unknown[] = [edit("edit", "cart.mjs", "old\n", "new\n"), command, edit("add", "src/new.ts", null, "n\n"), edit("add", "src/new.ts", null, "n\n")];
  let readable = true, reads = 0;
  const host = () => ({ store, ...openProjectVersionStores(store), homeDirectory: root, projectId: DEMO_PROJECT_ID, actions: pluginActions(store, DEMO_PROJECT_ID), actorId: "web-user", escapeHtml: String, translate: (s: string) => s,
    agentHost: { async invoke<I, O>(definition: { capability_id: string }, _args: I): Promise<O> {
      if ([agent.readSession.capability_id, agent.readRun.capability_id, agent.readRunReviews.capability_id].includes(definition.capability_id)) reads++;
      if (!readable) throw new Error("runtime unavailable");
      if (definition.capability_id === agent.readSession.capability_id) return { runs: [ref] } as O;
      if (definition.capability_id === agent.readRun.capability_id) return { ref, phase: "completed" } as O;
      if (definition.capability_id === agent.readRunReviews.capability_id) return structuredClone(rows) as O;
      throw new Error(`Unexpected capability ${definition.capability_id}`);
    } } });
  const server = createServer((req, res) => { void handleProjectPluginHttp(req, res, new URL(req.url!, "http://localhost"), withFakeAgentHost(host())).catch(error => { res.writeHead(500); res.end(String(error)); }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const prefix = `/api/plugins/${CODING}/sessions/app/runs/r/changeset`;
  const request = async (url = prefix, method = "GET") => { const result = await fetch(`http://127.0.0.1:${address.port}${url}`, { method }); return { status: result.status, body: await result.json() }; };
  const listed = (body: { change: { files: Array<{ path: string; kind: string; added_lines: number; removed_lines: number; review: { review_id: string; execution: string } }> } }) =>
    body.change.files.map(file => [file.path, file.kind, file.review.review_id, file.review.execution, file.added_lines, file.removed_lines].join(" "));
  try {
    const expected = ["cart.mjs modified edit applied 1 1", "src/new.ts added add applied 1 0"];
    const review = async (revision: number, action: string, reviews = ["edit", "add"]) => {
      const result = await fetch(`http://127.0.0.1:${address.port}${prefix.replace("/changeset", "/file-review")}`, { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ revision, action, reviews }) });
      return { status: result.status, body: await result.json() };
    };
    assert.equal((await review(0, "accepted", ["edit"])).status, 400, "all reviewed writes must match");
    assert.equal((await review(0, "unknown")).status, 400);
    const competing = await Promise.all([review(0, "accepted"), review(0, "needs-work")]);
    assert.deepEqual(competing.map(one => one.status).sort(), [200, 400], JSON.stringify(competing));
    const first = competing.find(one => one.status === 200)!.body.review;
    assert.equal(first.revision, 1);
    assert.deepEqual((await review(1, first.status)).body.review, first, "a repeated choice does not bump the revision");
    const next = first.status === "accepted" ? "needs-work" : "accepted";
    const updated = await review(1, next);
    assert.equal(updated.body.review.revision, 2);
    assert.equal(updated.body.review.status, next, "a new decision supersedes the one the reader saw");
    assert.equal((await review(1, first.status)).status, 400, "a stale reader cannot overwrite a newer verdict");
    const preview = await request(); assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.deepEqual(listed(preview.body), expected, "DEL-03: the round's writes, each once, and nothing for the command");
    assert.equal(preview.body.change.applied, true);
    // 只回统计 (screen-polish 方案乙, `coding.changesets.read` with `stats`): the same round in lines alone, per file as it stands on disk; no text of any file, no reader markup, no reference.
    const counted = { stats: { added_lines: 2, removed_lines: 1, files: [{ path: "cart.mjs", added_lines: 1, removed_lines: 1 }, { path: "src/new.ts", added_lines: 1, removed_lines: 0 }] } };
    assert.deepEqual((await request(prefix + "?stats=1")).body, counted, "the counts-only read of a round not fixed yet");
    assert.equal((await request(prefix + "?fixed=1")).status, 400, "asking for the counts fixes no version");
    // DEL-05: the fixed version, reopened, shows what it held without reading the runtime again.
    const saved = await request(prefix, "POST"); assert.equal(saved.status, 200); assert.deepEqual(listed(saved.body), expected);
    assert.deepEqual((await request(prefix, "POST")).body.reference, saved.body.reference, "saving again keeps the same fixed version");
    rows.push(edit("later", "later.ts", null, "z\n"));
    readable = false; const before = reads;
    const reopened = await request(prefix + "?fixed=1"); assert.equal(reopened.status, 200);
    assert.deepEqual(listed(reopened.body), expected, "DEL-05: the fixed list stays as it was saved"); assert.deepEqual(reopened.body.reference, saved.body.reference);
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    assert.deepEqual(listed((await request(prefix + "?fixed=1")).body), expected, "DEL-05: reopened after a restart"); assert.equal(reads, before);
    assert.deepEqual((await request(prefix + "?stats=1")).body, counted, "the counts of a fixed round come from the fixed version"); assert.equal(reads, before, "and read the runtime no more than the full read does");
    // A file the round added reads as created from nothing.
    assert.match(changeView(reopened.body, 1).patch, /^--- \/dev\/null\n\+\+\+ b\/src\/new\.ts\n/);
    { const output = await fetch(`http://127.0.0.1:${address.port}${prefix}/output`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }); assert.equal(output.status, 200, await output.text()); }
    const catalog = await request(`/api/plugins/${CODING}/artifacts`); assert.equal(catalog.body.artifacts[0].file_count, 2);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); rmSync(root, { recursive: true, force: true }); }
});
