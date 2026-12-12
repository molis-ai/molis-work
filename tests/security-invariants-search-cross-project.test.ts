import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { ActionService } from "@molis-ai/molis-work-kernel";
import {
  ActionError,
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
      if (project_id && !open.has(project_id)) throw new ActionError("search.project_closed", "项目未打开");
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
  const f = await fixture(t);
  const hit = (await f.search.query({ client: f.actions, caller: person("a") }, { query: "预算", scope: "everywhere" })).hits.find(candidate => candidate.project_id === "b")!;
  for (const [who, caller] of Object.entries(others)) {
    f.opened.length = 0;
    const refused = await f.search.open({ client: f.actions, caller: caller("a") }, { hit_id: hit.hit_id });
    assert.equal(refused.state, "unavailable", who);
    assert.equal(refused.state === "unavailable" && refused.reason, "这条结果属于其他项目", who);
    assert.deepEqual(f.opened, [], `${who}: the other project was not read`);
  }
});
