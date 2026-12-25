import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { inAssistantPage } from "./fixtures/assistant-saved-text.js";
import { personalPartition } from "./fixtures/assistant-partition.js";
import { fakeBoundActionClient } from "@molis-ai/molis-work-test-kit";
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import type { ActionDefinition, ActionView, BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentMcpServerView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AssistantStore, assistantSurroundings } from "@molis-ai/molis-work-app-local-host";
import { EXECUTOR_MODES, roleViews } from "./fixtures/work-executor-fake.js";

// specs/visual-ui-experience VUX-08/09, the user's 2026-10-20 decision ②: the Assistant's 工作环境 and 连接与工具 are read
// from each owner's own public read, as the person, when the panel asks; nothing is kept. These are those owners' reads,
// answering in their contracts' shapes.
const view = (capability_id: string, provider: string, available = true, reason = ""): ActionView => ({ capability_id, 
  provider: { provider_id: provider, title: provider === "system.connectors" ? "连接" : provider },
  action: { title: capability_id, audiences: ["user", "agent"] }, availability: available ? { available: true } : { available: false, code: "actions.connection_required", reason, text_key: "common.error.connection-required" } }) as unknown as ActionView;

/** An owner's answers, carried by the person's bound client as an executor plugin's reads are. */
const bound = (owner: { discover(): Promise<readonly ActionView[]>; invoke(reference: { capability_id: string }, input: unknown): Promise<unknown> }): BoundActionClient =>
  (fakeBoundActionClient({ discover: owner.discover, invoke: async <Input, Output>(definition: ActionDefinition<Input, Output>, input: Input) => await owner.invoke(definition, input) as Output }));

const mcp = (id: string, label: string, health: AgentMcpServerView["health"], tools: string[]): AgentMcpServerView => ({ id, connection_identity: id, version: 1, label, enabled: true, transport: "stdio",
  connect_timeout_ms: 1000, idle_timeout_ms: 1000, credential: "none", health, tools: tools.map(tool => ({ server: id, tool, version: "1", configuration_version: 1, description: "" })), resources: [] });

const EXECUTOR = "6cf4632e-98e7-4733-8503-c8effcdc63f2";

function owners() {
  const calls: string[] = [];
  const executor = {
    discover: async () => [...roleViews(EXECUTOR, "样例 Agent", "fixture_session")],
    invoke: async (reference: { capability_id: string }, input: unknown) => {
      calls.push(reference.capability_id);
      if (reference.capability_id === `${EXECUTOR}.session.read`) return { session_id: (input as { session_id: string }).session_id, title: "会话", state: "idle", mode: null, runs: [], runtime_session_id: null, recovery: null, for_caller: null, workspace_id: "w-1",
        mcp_tools: [{ server: "gh", tool: "list_issues", version: "1", configuration_version: 1 }, { server: "gh", tool: "close_issue", version: "1", configuration_version: 1 }, { server: "lin", tool: "create_issue", version: "1", configuration_version: 1, server_label: "Linear" }] };
      if (reference.capability_id === `${EXECUTOR}.state`) return { modes: EXECUTOR_MODES, default_mode: "execute", images: false, workspace_id: "w-0",
        workspaces: [{ workspace_id: "w-0", name: "other", path: "/work/other" }, { workspace_id: "w-1", name: "molis", path: "/work/molis" }],
        mcp: [mcp("gh", "GitHub MCP", "connected", ["list_issues"]), mcp("lin", "Linear MCP", "disconnected", ["create_issue"])] };
      throw new Error(`unexpected read ${reference.capability_id}`);
    },
  };
  const status = (connectivity: string, authorization: string, capabilities: string) => ({ configuration: { state: "complete", enabled: true, revision: "1", source: "s" },
    connectivity: { state: connectivity, source: "s" }, authorization: { service: { state: authorization, scopes: null, scope_state: "unknown" }, work: { state: "allowed", missing_permissions: [], source: "s", note: "" } },
    capabilities: { state: capabilities, entries: [], coverage: "", note: "" } });
  let homeFails = false;
  const home = {
    discover: async () => [view("connectors.connections.read", "system.connectors")],
    invoke: async () => { calls.push("connectors.connections.read"); if (homeFails) throw new Error("Connection catalog did not respond"); return { connections: [
      { connection_id: "c1", display_name: "GitHub", account_label: "octo", enabled: true, status: status("connected", "verified", "callable") },
      { connection_id: "c2", display_name: "Notion", enabled: true, status: status("unchecked", "required", "none-discovered") },
      { connection_id: "c3", display_name: "Linear", enabled: false, status: status("connected", "verified", "callable") }] }; },
  };
  const assistant = [view("todo.items.create", "Todo"), view("todo.items.read", "Todo"), view("pages.read", "Pages"), view("mail.send", "Mail", false, "Mail connection expired")];
  const ports: Parameters<typeof assistantSurroundings>[1] = { personActions: async () => bound(executor), homeActions: async () => home, projectTitle: async () => "发布计划",
    authority: async () => ({ actions: async () => ({ discover: async () => assistant }) }) };
  return { calls, ports, fail: () => { homeFails = true; } };
}

test("VUX-08 VUX-09 a plugin-carried work's 工作环境 is its session's directory, never a credential, and its tools are the session's MCP tools", async () => {
  const store = new AssistantStore(new DatabaseSync(":memory:")), { ports, calls } = owners();
  const work = store.create({ actor_id: "web-user", title: "改发布脚本", scope: "p1", scope_title: "发布计划", project_ref: { project_id: "p1", storage_key: ":memory:" }, origin: null,
    executor: { kind: "plugin", plugin_id: EXECUTOR, title: "样例 Agent", session_id: "s-1" } });
  const surroundings = assistantSurroundings(store, ports, "web-user");
  const read = await surroundings(work.work_id);
  const english = await inAssistantPage("en", () => surroundings(work.work_id));
  assert.equal(english.read_at, read.read_at);
  assert.equal(english.tools.unavailable.items[0]?.reason, readWorkbenchText("workbench.assistant.error.tool-removed", "en"));
  const first = (await surroundings(work.work_id, { page_size: 1 })).tools.unavailable;
  assert.ok(first.next_cursor);
  const second = (await surroundings(work.work_id, { page_size: 1, cursor: first.next_cursor })).tools.unavailable;
  assert.equal(second.next_cursor, null);
  assert.deepEqual([...first.items, ...second.items], read.tools.unavailable.items);
  // Since batch 109-2 the 工作环境 carries no repository summary: the Git facts are the Git plugin's, not the Assistant's to read.
  assert.deepEqual(read.environment, { scope: { kind: "project", project_id: "p1", title: "发布计划" }, executor: { workspace: { name: "molis", path: "/work/molis" } } },
    "the session's own directory, not the executor's current one");
  assert.doesNotMatch(JSON.stringify(read), /ghp_secret123|someone/, "a credential in a remote's address never reaches the page");
  assert.deepEqual(read.tools, { executor: "plugin", callable: [{ provider: "GitHub MCP", count: 1 }], unavailable: { total: 2, next_cursor: null, items: [
    { title: "close_issue", provider: "GitHub MCP", reason: readWorkbenchText("workbench.assistant.error.tool-removed") }, { title: "create_issue", provider: "Linear MCP", reason: readWorkbenchText("workbench.assistant.error.service-disconnected") }] } },
    "the MCP tools chosen for the session, live only while their server is connected and still offers them");
  assert.deepEqual(calls.filter(call => call.startsWith(`${EXECUTOR}.`)), [`${EXECUTOR}.session.read`, `${EXECUTOR}.state`], "one read of the executor serves both groups");
  assert.ok(!calls.some(call => call.startsWith("projects.workspace.git.") || call.startsWith("git.")), "no repository read for the 工作环境");
});

test("VUX-08 VUX-09 连接与工具: each connection by its own status, what the Assistant can call by provider, what it cannot with the owner's reason", async () => {
  const store = new AssistantStore(new DatabaseSync(":memory:")), { ports } = owners();
  const work = store.create({ actor_id: "web-user", title: "整理周报", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const read = await assistantSurroundings(store, ports, "web-user")(work.work_id);
  assert.deepEqual(read.environment, { scope: { kind: "project", project_id: personalPartition.project_id, title: "发布计划" } });
  assert.deepEqual(read.connections.map(one => [one.title, one.state, one.tools, one.account]), [["GitHub", "connected", "callable", "octo"], ["Notion", "needs-authorization", "none-discovered", null], ["Linear", "off", "callable", null]]);
  assert.deepEqual(read.tools, { executor: "assistant", callable: [{ provider: "Todo", count: 2 }, { provider: "Pages", count: 1 }], unavailable: { items: [{ title: "mail.send", provider: "Mail", reason: readWorkbenchText("common.error.connection-required") }], total: 1, next_cursor: null } });
});

test("VUX-08 VUX-09 a part its owner cannot answer says why and the rest still answer; one answer serves redraws until the work changes", async () => {
  const store = new AssistantStore(new DatabaseSync(":memory:")), { ports, calls, fail } = owners();
  const work = store.create({ actor_id: "web-user", title: "整理周报", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const surroundings = assistantSurroundings(store, ports, "web-user");
  fail();
  const read = await surroundings(work.work_id);
  assert.deepEqual(read.connections, []);
  assert.equal(read.connections_problem, readWorkbenchText("common.error.internal"));
  assert.equal(read.tools.callable.length, 2, "the tools still answer");
  const asked = calls.length;
  assert.deepEqual(await surroundings(work.work_id), read, "asked again at the same revision, the held answer");
  assert.equal(calls.length, asked);
  store.update("web-user", work.work_id, null, { title: "整理周报（改）" });
  await surroundings(work.work_id);
  assert.ok(calls.length > asked, "a new revision is read again");
});

