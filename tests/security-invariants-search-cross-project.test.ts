import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { ActionService } from "@molis-ai/molis-work-kernel";
import {
  ActionError,
  PERSONAL_SPACE_PROJECT_ID,
  defineSearchEntriesAction,
  defineSubjectContextAction,
  subjectContext,
  type ActionCallContext,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { bindSearchEntriesHandler } from "@molis-ai/molis-work-plugin-sdk";
import { SearchService, openTextSearchIndex } from "@molis-ai/molis-work-service-search";

/*
 * S-search-cross-project (BLIND-21, C-11): the workbench's ⌘K reaches every open project of this Home for the local person acting
 * directly, each project read with the person's own access to it. Nobody else gets that reach: an agent, an MCP client, a plugin page
 * (even on the person's audience) or a background task is refused the `everywhere` scope and cannot open another project's hit. A
 * project that is not open is named as not searched and never opened for the query.
 */

const NOTES_PLUGIN_ID = testPluginUuid("notes");
const kinds = [{ kind: "note", title: "笔记", surface: NOTES_PLUGIN_ID }];
const entries = defineSearchEntriesAction("notes.search.entries", kinds, "笔记", ["notes:read"]);
const reader = defineSubjectContextAction("notes.subject.read", "note", "笔记", ["notes:read"]);
const permissions = ["notes:read", "search:read"];

const person = (project_id: string | null): ActionCallContext => ({ actor_id: "web-user", project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions });
const others: Record<string, (project_id: string | null) => ActionCallContext> = {
  agent: project_id => ({ actor_id: "assistant", project_id, audience: "agent", principal: { kind: "assistant" }, permissions }),
  mcp: project_id => ({ actor_id: "mcp-client", project_id, audience: "mcp", principal: { kind: "mcp_client", client_id: "mcp-client" }, permissions }),
  workflow: project_id => ({ actor_id: "workflow", project_id, audience: "workflow", principal: { kind: "workflow", workflow_id: "wf" }, permissions }),
  // A plugin page calling on the person's audience is still the plugin, never the person (113 W1-e).
  "plugin page": project_id => ({ actor_id: "web-user", project_id, audience: "user", principal: { kind: "plugin", plugin_uuid: "00000000-0000-4000-8000-000000000001" as never }, permissions }),
  "scheduled task": project_id => ({ actor_id: "web-user", project_id, audience: "user", principal: { kind: "scheduled_task", task_id: "due" }, permissions }),
};

function notes(service: ActionService, project_id: string, title: string) {
  service.registerProvider({
    provider: { provider_id: NOTES_PLUGIN_ID, plugin_id: NOTES_PLUGIN_ID, title: "笔记插件", kind: "plugin", project_id },
    definitions: [{ ...entries, action: { ...entries.action, search_source: { ...entries.action.search_source!, refresh: {} } } }, reader],
    handlers: [
      bindSearchEntriesHandler(entries, () => [{ subject: { kind: "note", id: project_id + "-1" }, revision: "1", title, summary: "", updated_at: null,
        content: "context" as const, open: { surface: NOTES_PLUGIN_ID, id: project_id + "-1" } }]),
      { ...reader, handle: (_caller, input) => subjectContext({ subject: { kind: "note", id: (input as { subject_id: string }).subject_id }, revision: "1", title, content: title + " 正文" }) },
    ],
  });
}

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "search-cross-project-"));
  const actions = new ActionService();
  const index = openTextSearchIndex({ homeDirectory: home });
  const opened: (string | null)[] = [];
  const open = new Set(["a", "b"]);
  const search = new SearchService({ index, budgetMs: 5_000, refreshDelayMs: 5,
    // Only an open project has an owner to read it with: a closed one refuses, as the Host's does.
    indexer: async project_id => {
      opened.push(project_id);
      if (project_id && !open.has(project_id)) throw new ActionError("search.project_closed", "项目未打开", { text_key: "" });
      return { client: actions, caller: person(project_id) };
    },
    projects: async () => [{ project_id: "a", title: "甲项目", open: true }, { project_id: "b", title: "乙项目", open: true }, { project_id: "c", title: "丙项目", open: false }] });
  t.after(async () => { await search.close(); index.close(); await rm(home, { recursive: true, force: true }); });
  for (const [project, title] of [["a", "预算 甲"], ["b", "预算 乙"], ["c", "预算 丙"]] as const) notes(actions, project, title);
  return { actions, search, opened, open };
}

const titles = (response: { hits: Array<{ title: string }> }) => response.hits.map(hit => hit.title).sort();

test("S-search-cross-project BLIND-21 the person's ⌘K finds every open project, read as that project's owner; a closed one is named, not opened", async t => {
  const f = await fixture(t);
  const answer = await f.search.query({ client: f.actions, caller: person("a") }, { query: "预算", scope: "everywhere" });
  assert.deepEqual(titles(answer), ["预算 乙", "预算 甲"]);
  assert.deepEqual(answer.projects, [{ project_id: "b", title: "乙项目", searched: true }, { project_id: "c", title: "丙项目", searched: false }]);
  assert.ok(!f.opened.includes("c"), "a project that is not open is never opened for a keystroke");
  // From the project list (no project open) the person reaches every open project the same way.
  assert.deepEqual(titles(await f.search.query({ client: f.actions, caller: person(null) }, { query: "预算", scope: "everywhere" })), ["预算 乙", "预算 甲"]);
  // `all` is unchanged: this project and personal content only.
  assert.deepEqual(titles(await f.search.query({ client: f.actions, caller: person("a") }, { query: "预算", scope: "all" })), ["预算 甲"]);
  // The person opens another project's hit, checked by that project's own reader.
  const other = answer.hits.find(hit => hit.project_id === "b")!;
  const opened = await f.search.open({ client: f.actions, caller: person("a") }, { hit_id: other.hit_id });
  assert.equal(opened.state, "ok");
  assert.deepEqual(opened.state === "ok" && opened.open, { surface: NOTES_PLUGIN_ID, id: "b-1" });
  // A project closed since the query is not opened to answer it either.
  f.open.delete("b");
  const closed = await f.search.open({ client: f.actions, caller: person("a") }, { hit_id: other.hit_id });
  assert.equal(closed.state, "unavailable");
});

test("S-search-cross-project C-11 an agent, MCP client, workflow, plugin page or scheduled task is refused the everywhere scope and reads no other project", async t => {
  const f = await fixture(t);
  for (const [who, caller] of Object.entries(others)) {
    f.opened.length = 0;
    await assert.rejects(f.search.query({ client: f.actions, caller: caller("a") }, { query: "预算", scope: "everywhere" }),
      (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden", who);
    await assert.rejects(f.search.status({ client: f.actions, caller: caller("a") }, { scope: "everywhere" }),
      (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden", who);
    await assert.rejects(f.search.rebuild({ client: f.actions, caller: caller("a") }, { scope: "everywhere" }),
      (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden", who);
    assert.deepEqual(f.opened, [], `${who}: no other project was read for it`);
    // Its own scopes are as before: whatever it may read of its project, never another one.
    const own = await f.search.query({ client: f.actions, caller: caller("a") }, { query: "预算" });
    assert.deepEqual(own.hits.filter(hit => hit.project_id !== "a"), [], who);
    assert.equal(own.projects, undefined, who);
  }
});

test("S-search-cross-project C-11 only the person directly opens another project's hit", async t => {
  const pack = shippedPagePack("workbench", "en");
  t.after(installTextForTest({ locale: "en", packs: [pack] }));
  const f = await fixture(t);
  const hit = (await f.search.query({ client: f.actions, caller: person("a") }, { query: "预算", scope: "everywhere" })).hits.find(candidate => candidate.project_id === "b")!;
  for (const [who, caller] of Object.entries(others)) {
    f.opened.length = 0;
    const refused = await f.search.open({ client: f.actions, caller: caller("a") }, { hit_id: hit.hit_id });
    assert.equal(refused.state, "unavailable", who);
    assert.equal(refused.state === "unavailable" && refused.reason, pack.messages["workbench.search.error.other-project"], who);
    assert.deepEqual(f.opened, [], `${who}: the other project was not read`);
  }
});

test("S-search-cross-project P0-03 personalSpace reachedFrom and openSearchHit require isDirectHuman", async t => {
  const pack = shippedPagePack("workbench", "en");
  t.after(installTextForTest({ locale: "en", packs: [pack] }));
  const home = await mkdtemp(join(tmpdir(), "search-personal-direct-human-"));
  const actions = new ActionService();
  const index = openTextSearchIndex({ homeDirectory: home });
  const opened: (string | null)[] = [];
  const search = new SearchService({
    index,
    budgetMs: 5_000,
    refreshDelayMs: 5,
    personalSpace: PERSONAL_SPACE_PROJECT_ID,
    indexer: async project_id => {
      opened.push(project_id);
      return { client: actions, caller: person(project_id) };
    },
  });
  t.after(async () => { await search.close(); index.close(); await rm(home, { recursive: true, force: true }); });
  notes(actions, "a", "项目 甲 笔记");
  notes(actions, PERSONAL_SPACE_PROJECT_ID, "私人 空间 机密");

  // Direct human from project "a" reaches personalSpace and opens its hit.
  const humanAnswer = await search.query({ client: actions, caller: person("a") }, { query: "机密", scope: "all" });
  const personalHit = humanAnswer.hits.find(hit => hit.project_id === PERSONAL_SPACE_PROJECT_ID);
  assert.ok(personalHit, "direct human reaches personalSpace from another project");
  const humanOpen = await search.open({ client: actions, caller: person("a") }, { hit_id: personalHit.hit_id });
  assert.equal(humanOpen.state, "ok");

  // Indirect callers carrying audience: "user" (scene_binding, delegated_by, plugin page) MUST NOT reach or open personalSpace.
  const indirectCallers: Record<string, ActionCallContext> = {
    "scene_binding": { ...person("a"), scene_binding: { scene_id: "s1", binding_id: "b1" } },
    "delegated_by": { ...person("a"), delegated_by: "00000000-0000-4000-8000-000000000001" },
    "plugin page": others["plugin page"]!("a"),
    "scheduled task": others["scheduled task"]!("a"),
  };
  for (const [label, caller] of Object.entries(indirectCallers)) {
    opened.length = 0;
    const queryResult = await search.query({ client: actions, caller }, { query: "机密", scope: "all" });
    assert.deepEqual(queryResult.hits.filter(hit => hit.project_id === PERSONAL_SPACE_PROJECT_ID), [], `${label}: reachedFrom must not read personalSpace`);
    assert.equal(opened.includes(PERSONAL_SPACE_PROJECT_ID), false, `${label}: personalSpace indexer must not be opened`);
    const openResult = await search.open({ client: actions, caller }, { hit_id: personalHit.hit_id });
    assert.equal(openResult.state, "unavailable", `${label}: openSearchHit must refuse personalSpace`);
    assert.equal(openResult.state === "unavailable" && openResult.reason, pack.messages["workbench.search.error.other-project"], label);
    assert.equal(opened.includes(PERSONAL_SPACE_PROJECT_ID), false, `${label}: openSearchHit must not invoke personalSpace owner`);
  }
});

test("W2-08-F05 SearchService.rebuild enforces C-09 cancel/authority before removing sources and catchUp responds immediately to AbortSignal", async t => {
  const home = await mkdtemp(join(tmpdir(), "search-rebuild-cancel-"));
  const actions = new ActionService();
  const index = openTextSearchIndex({ homeDirectory: home });
  const slowStarted = Promise.withResolvers<void>();
  const slowRelease = Promise.withResolvers<void>();
  let holdEntries = false;
  actions.registerProvider({
    provider: { provider_id: NOTES_PLUGIN_ID, plugin_id: NOTES_PLUGIN_ID, title: "慢笔记", kind: "plugin", project_id: "a" },
    definitions: [{ ...entries, action: { ...entries.action, search_source: { ...entries.action.search_source!, refresh: {} } } }, reader],
    handlers: [
      bindSearchEntriesHandler(entries, async () => {
        if (holdEntries) {
          slowStarted.resolve();
          await slowRelease.promise;
        }
        return [{ subject: { kind: "note", id: "a-1" }, revision: "1", title: "可检索条目", summary: "s", updated_at: null, content: "context" as const, open: { surface: NOTES_PLUGIN_ID, id: "a-1" } }];
      }),
      { ...reader, handle: () => subjectContext({ subject: { kind: "note", id: "a-1" }, revision: "1", title: "可检索条目", content: "正文" }) },
    ],
  });
  const search = new SearchService({
    index,
    budgetMs: 5_000,
    refreshDelayMs: 5,
    indexer: async project_id => ({ client: actions, caller: person(project_id) }),
  });
  t.after(async () => { slowRelease.resolve(); await search.close(); index.close(); await rm(home, { recursive: true, force: true }); });

  // Populate initial index so we can assert rebuild does zero removals when cancelled/revoked.
  const seeded = await search.query({ client: actions, caller: person("a") }, { query: "可检索条目", scope: "project" });
  assert.equal(seeded.hits.length, 1);
  assert.equal(index.sources().length, 1);

  // Trigger an in-flight sync so catchUp and rebuild block on it.
  holdEntries = true;
  search.markChanged(NOTES_PLUGIN_ID, "a");

  // 1. catchUp responds immediately when caller.signal aborts (does not wait for 5_000ms budgetMs) and cleans up listeners.
  const catchUpAbort = new AbortController();
  const pendingQuery = search.query({ client: actions, caller: { ...person("a"), signal: catchUpAbort.signal } }, { query: "可检索条目", scope: "project" });
  await slowStarted.promise;
  const abortStart = Date.now();
  catchUpAbort.abort();
  await assert.rejects(pendingQuery, { name: "AbortError" });
  assert.ok(Date.now() - abortStart < 1_000, "catchUp must abort immediately rather than waiting for 5_000ms budget");
  assert.equal(getEventListeners(catchUpAbort.signal, "abort").length, 0, "catchUp must not leak abort listeners");

  // 2. rebuild cancelled while waiting on inflight sync aborts immediately and deletes ZERO indexed sources.
  const rebuildAbort = new AbortController();
  const pendingRebuild = search.rebuild({ client: actions, caller: { ...person("a"), signal: rebuildAbort.signal } }, { scope: "project" });
  rebuildAbort.abort();
  await assert.rejects(pendingRebuild, { name: "AbortError" });
  assert.equal(getEventListeners(rebuildAbort.signal, "abort").length, 0, "rebuild must not leak abort listeners");
  assert.equal(index.sources().length, 1, "cancelled rebuild must remove zero indexed sources");

  // 3. rebuild whose authority is revoked while waiting on inflight sync throws actions.forbidden and deletes ZERO indexed sources.
  let authorized = true;
  const revokedRebuild = search.rebuild({
    client: actions,
    caller: {
      ...person("a"),
      assert_authority_current: () => { if (!authorized) throw new ActionError("actions.forbidden", "revoked", { text_key: "" }); },
    },
  }, { scope: "project" });
  authorized = false;
  slowRelease.resolve();
  await assert.rejects(revokedRebuild, (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden");
  assert.equal(index.sources().length, 1, "revoked rebuild must remove zero indexed sources");
});

test("PR-10 / P0-11: search cursor continuation re-checks content_policy and readable_kinds after pending->context upgrade", async t => {
  const home = await mkdtemp(join(tmpdir(), "search-cursor-policy-"));
  const index = openTextSearchIndex({ homeDirectory: home });
  t.after(async () => { index.close(); await rm(home, { recursive: true, force: true }); });
  index.saveSource({
    source_key: "s1", project_id: "p1", provider_id: "notes", capability_id: "notes.search.entries",
    plugin_id: NOTES_PLUGIN_ID, title: "Notes", collection_revision: "1", state: "ok", error: null,
    synced_at: "2026-12-01T00:00:00.000Z", checked_at: "2026-12-01T00:00:00.000Z",
  });
  index.upsert([
    {
      source_key: "s1", kind: "note", object_id: "n1", project_id: "p1", revision: "r1",
      title: "季度报告 甲", summary: "公开摘要", content: "", updated_at: "2026-12-02T00:00:00.000Z",
      open: null, content_policy: "summary", context_pending: false, content_truncated: false,
    },
    {
      source_key: "s1", kind: "note", object_id: "n2", project_id: "p1", revision: "r1",
      title: "季度报告 乙", summary: "待补正文", content: "", updated_at: "2026-12-01T00:00:00.000Z",
      open: null, content_policy: "pending", context_pending: true, content_truncated: false,
    },
    {
      source_key: "s1", kind: "note", object_id: "n3", project_id: "p1", revision: "r1",
      title: "日常笔记 丙", summary: "无关内容", content: "", updated_at: "2026-11-30T00:00:00.000Z",
      open: null, content_policy: "summary", context_pending: false, content_truncated: false,
    },
    {
      source_key: "s1", kind: "note", object_id: "n4", project_id: "p1", revision: "r1",
      title: "日常笔记 丁", summary: "无关内容", content: "", updated_at: "2026-11-29T00:00:00.000Z",
      open: null, content_policy: "summary", context_pending: false, content_truncated: false,
    },
  ]);
  const sources = [{ source_key: "s1", readable_kinds: [] as string[] }];
  const page1 = index.search({ query: "季度报告", sources, limit: 1, cursor: null, reader: "restricted" });
  assert.equal(page1.matches.length, 1);
  assert.equal(page1.matches[0]!.object_id, "n1");
  assert.ok(page1.next_cursor);

  // Upgrade n2 from pending -> context with the SAME revision (simulating syncSearchSource body backfill).
  index.upsert([
    {
      source_key: "s1", kind: "note", object_id: "n2", project_id: "p1", revision: "r1",
      title: "季度报告 乙", summary: "", content: "TOP_SECRET_SALARY_999999 季度报告",
      updated_at: "2026-12-01T00:00:00.000Z", open: null, content_policy: "context",
      context_pending: false, content_truncated: false,
    },
  ]);
  const page2 = index.search({ query: "季度报告", sources, limit: 1, cursor: page1.next_cursor, reader: "restricted" });
  assert.deepEqual(page2.matches, [], "upgraded context doc must not leak on cursor continuation to caller without readable_kinds");
  assert.ok(!JSON.stringify(page2).includes("TOP_SECRET_SALARY_999999"));
});
