import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { changeMcpClientCredential } from "@molis-ai/molis-work-app-local-host/testing";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, LocalMcpServer } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { revokeMcpAction } from "@molis-ai/molis-work-test-kit/local-host-http";
import { grantGoalsMcp } from "./fixtures/goals-mcp-grants.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { goalApplicationOf } from "./fixtures/goal-application.js";

// Same launch cost as goals-actions.test.ts: tsx compiles the TS entry per spawn (~5 s cold; 8.55 s test, 11.54 s
// file alone). 60 s left no margin on a loaded machine, so the ceiling is measured at 120 s instead of guessing.
const LAUNCHER_TIMEOUT = 120_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

test("Goals MCP action tools use client grants and the shared Host, and record the Session as author with replayable receipts", { timeout: LAUNCHER_TIMEOUT }, async t => {
  const home = await mkdtemp(join(tmpdir(), "goals-mcp-aliases-"));
  const project = await withCatalog({ homeDirectory: home }, async c => { const created = await c.createProject({ display_name: "Legacy Goals", actor_id: "user" }); c.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" }); return created; });
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  let gate: Promise<void> | undefined, entered: (() => void) | undefined, release: (() => void) | undefined;
  const policies: string[] = [];
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, actionAvailability: async (caller, view) => {
    if (view.capability_id === "goals.note") {
      policies.push(caller.actor_id);
      if (gate) { entered!(); await gate; }
    }
    return { available: true };
  } });
  // The access settings and the MCP gateway of this Host: the grants below go through the former, the MCP process reaches the latter.
  const served = await serveTestHost(t, { home, host });
  const origin = served.origin;
  const clientId = "runtime:legacy-goals", session = "legacy-thread", auditActor = `${clientId}:${session}`;
  const context = { runtime_id: "legacy-goals", stable_work_context_id: session, host_declares_stable: true };
  const aliases = { create: "molis_work_v1_action_goals.create", list: "molis_work_v1_action_goals.list", note: "molis_work_v1_action_goals.note", state: "molis_work_v1_action_goals.state.read", events: "molis_work_v1_action_goals.events.list", event: "molis_work_v1_action_goals.events.read" };
  const sdk = new Client({ name: "not-the-authorized-client", version: "1" });
  let pending: Promise<Awaited<ReturnType<typeof sdk.callTool>>> | undefined;
  try {
    const withHostCatalog = host.configurePersonalPlanning(home, withCatalog);
    await withHostCatalog({ homeDirectory: home }, c => c.bindRuntimeContext({ context, project_id: project.project_id, actor_id: "user" }));
    // Use the same MCP session to write the original receipt through the action client.
    const input = { goal_id: "HISTORICAL-GOAL", title: "迁移前目标", outcome: "保留回执", idempotency_key: "historical-create" };
    const sessionCaller = { actor_id: clientId, audit_actor_id: auditActor, runtime_session_id: session,
      audience: "mcp" as const, principal: { kind: "mcp_client" as const, client_id: clientId }, project_id: project.project_id, permissions: ["goals:read", "goals:write"] };
    const prior = bindActionClient(host.actionClient(ref), () => sessionCaller);
    const createdBefore = await prior.invoke(goalsActions.create, input);
    const noteInput = { goal_id: input.goal_id, body: "迁移前便笺", idempotency_key: "historical-note" };
    const noteBefore = await prior.invoke(goalsActions.note, noteInput);
    policies.length = 0;
    const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx",
      fileURLToPath(new URL("../apps/desktop/launchers/mcp/server.ts", import.meta.url))], env: {
      ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
      MOLIS_WORK_HOME: home, MOLIS_WORK_WEB_URL: origin, MOLIS_WORK_RUNTIME_ID: context.runtime_id,
      MOLIS_WORK_WORK_CONTEXT_ID: session, MOLIS_WORK_WORK_CONTEXT_STABLE: "true",
    }, stderr: "pipe" });
    let errors = ""; transport.stderr?.on("data", chunk => { errors += String(chunk); });
    await sdk.connect(transport).catch(error => { throw new Error(String(error) + errors); });
    changeMcpClientCredential(home, clientId, "connect");
    const names = async () => (await sdk.listTools()).tools.map(tool => tool.name);
    for (const alias of Object.values(aliases)) assert.equal((await names()).includes(alias), false);
    assert.equal((await sdk.callTool({ name: aliases.create, arguments: input })).isError, true, "a project binding grants no writes");
    const savedGrants = await grantGoalsMcp(served, project, clientId);
    const noteGrant = savedGrants.find(grant => grant.capability_id === goalsActions.note.capability_id && grant.project_id === project.project_id);
    assert.ok(noteGrant?.enabled);
    // Saving the grants asked the policy about the client too; what the assertions below read is what the MCP calls asked.
    policies.length = 0;
    const tools = (await sdk.listTools()).tools;
    for (const alias of Object.values(aliases)) assert.ok(tools.some(tool => tool.name === alias));
    for (const alias of tools.filter(tool => Object.values(aliases).includes(tool.name))) {
      for (const key of ["database_path", "project_id", "actor_id", "audit_actor_id", "runtime_session_id"])
        assert.equal(Object.hasOwn(alias.inputSchema.properties ?? {}, key), false);
    }
    async function call<T>(name: string, input: Record<string, unknown>): Promise<T> {
      const result = await sdk.callTool({ name, arguments: input });
      assert.notEqual(result.isError, true, JSON.stringify(result));
      const content = result.content as Array<{ type: string; text?: string }>;
      assert.equal(content[0]?.type, "text");
      return JSON.parse(content[0]!.text!) as T;
    }
    const replay = await call<typeof createdBefore>(aliases.create, input);
    assert.deepEqual(replay, { ...createdBefore, replayed: true });
    assert.deepEqual(await call(aliases.note, noteInput), { ...noteBefore, replayed: true });
    const newInput = { ...noteInput, body: "迁移后原文", idempotency_key: "after-migration" };
    const note = await call<typeof noteBefore>(aliases.note, newInput);
    assert.equal(note.replayed, false);
    assert.deepEqual(await call(aliases.note, newInput), { ...note, replayed: true });
    // W3-01 D: a tool call is one operation. A command that left a row in the resident Host's log hands its number back in the result's `_meta`
    // (the process the Runtime talks to learns it from the Host's reply); a read that worked leaves no row and hands back none; a refused
    // write names its number in the error text; and the Runtime cannot choose the number: what it puts in `_meta` is not taken.
    const callIdOf = (result: { _meta?: Record<string, unknown> }) => result._meta?.["molis-work/callId"];
    const forgedNumber = "11111111-2222-4333-8444-555555555555";
    const replayedNote = await sdk.callTool({ name: aliases.note, arguments: noteInput, _meta: { "molis-work/callId": forgedNumber, call_id: forgedNumber } });
    const noteCallId = String(callIdOf(replayedNote));
    assert.match(noteCallId, UUID);
    assert.notEqual(noteCallId, forgedNumber);
    const noteRow = host.callLog!.find(noteCallId)[0];
    assert.deepEqual([noteRow?.capability_id, noteRow?.ok, noteRow?.actor_id, noteRow?.audience], [goalsActions.note.capability_id, true, clientId, "mcp"]);
    assert.deepEqual(host.callLog!.find(forgedNumber), [], "the number the Runtime sent was not used");
    assert.equal(callIdOf(await sdk.callTool({ name: aliases.list, arguments: {} })), undefined, "a read that worked leaves no row and shows no number");
    const forgedCall = await sdk.callTool({ name: aliases.note, arguments: { ...newInput, body: "" } });
    assert.equal(forgedCall.isError, true);
    const refusedText = (forgedCall.content as Array<{ text: string }>)[0]!.text;
    const { call_id: refusedCallId, code } = JSON.parse(refusedText) as { call_id?: string; code: string };
    assert.equal(code, "actions.input_invalid");
    assert.match(String(refusedCallId), UUID, refusedText);
    assert.notEqual(refusedCallId, noteCallId, "every tool call is an operation of its own");
    const refusedRow = host.callLog!.find(refusedCallId!)[0];
    assert.deepEqual([refusedRow?.refused, refusedRow?.ok, refusedRow?.actor_id, refusedRow?.code], [true, false, clientId, "actions.input_invalid"]);
    const stored = await host.withProject(ref, runtime => goalApplicationOf(runtime).goalEvents.readEvent(project.project_id, input.goal_id, note.event_id));
    assert.equal(stored.actor_id, auditActor); assert.equal(stored.actor_kind, "runtime");
    assert.equal((stored.payload as { body: string }).body, newInput.body);
    assert.ok(policies.includes(clientId), "policy receives the grant principal, never the historical author");
    assert.equal(policies.includes(auditActor), false);
    const listed = await call<{ goals: Array<{ goal_id: string }> }>(aliases.list, {});
    assert.ok(listed.goals.some(goal => goal.goal_id === input.goal_id));
    const state = await call<{ goal_id: string; intent: { title: string } }>(aliases.state, { goal_id: input.goal_id });
    assert.equal(state.goal_id, input.goal_id); assert.equal(state.intent.title, input.title);
    const eventPage = await call<{ events: Array<{ event_id: string }>; next_cursor: number | null }>(aliases.events, { goal_id: input.goal_id, limit: 1 });
    assert.equal(eventPage.events.length, 1); assert.ok(eventPage.next_cursor);
    const read = await call<typeof stored>(aliases.event, { goal_id: input.goal_id, event_id: note.event_id });
    assert.deepEqual(read, stored);
    const configuredInput = { goal_id: input.goal_id, idempotency_key: "mcp-config", types: [{ type_id: "work", version: 1,
      name: "工作", purpose: "保留原文", fields: [{ field_id: "body", name: "正文", purpose: "历史", format: "text", required: true }] }] };
    const configured = await call<{ event_id: string; replayed: boolean }>("molis_work_v1_action_goals.events.configure", configuredInput);
    assert.deepEqual(await call("molis_work_v1_action_goals.events.configure", configuredInput), { ...configured, replayed: true });
    const reportInput = { goal_id: input.goal_id, idempotency_key: "legacy-report", events: [{ type_id: "work", type_version: 1, title: "旧名称报告", fields: { body: "Session 作者保持" } }] };
    const reported = await call<{ events: Array<{ actor_id: string; payload: { body: string } }>; replayed: boolean }>("molis_work_v1_action_goals.events.report", reportInput);
    assert.equal(reported.events[0]?.actor_id, auditActor); assert.equal(reported.events[0]?.payload.body, "Session 作者保持");
    assert.deepEqual(await call("molis_work_v1_action_goals.events.report", reportInput), { ...reported, replayed: true });
    // An identity, session, database or project named in the arguments is dropped before Goals sees the call: it is the same note, replayed.
    for (const field of ["actor_id", "audit_actor_id", "runtime_session_id", "database_path", "project_id"]) {
      assert.deepEqual(await call(aliases.note, { ...newInput, [field]: "forged" }), { ...note, replayed: true }, field);
    }
    const caller = { actor_id: clientId, project_id: project.project_id, audience: "mcp" as const, principal: { kind: "mcp_client" as const, client_id: clientId }, permissions: [] };
    const started = new Promise<void>(resolve => { entered = resolve; });
    gate = new Promise<void>(resolve => { release = resolve; });
    pending = sdk.callTool({ name: aliases.note, arguments: { ...newInput, idempotency_key: "revoked-in-flight" } });
    await Promise.race([started, pending.then(() => { throw new Error("Expected an asynchronous policy checkpoint"); })]);
    await revokeMcpAction(served.web, { clientId, projectId: project.project_id, action: noteGrant });
    release!(); assert.equal((await pending).isError, true); pending = undefined; gate = undefined;
    const afterRevoke = await names();
    assert.equal(afterRevoke.includes(aliases.note), false); assert.equal(afterRevoke.includes(molisWorkActionToolName(goalsActions.note)), false);
    const events = await host.withProject(ref, runtime => goalApplicationOf(runtime).goalEvents.listEvents(project.project_id, input.goal_id));
    assert.equal(events.events.filter(event => event.kind === "system" && event.payload.operation === "observation_note").length, 2);
    const stateView = (await host.inspectActions(caller, ref)).find(view => view.capability_id === goalsActions.state.capability_id)!;
    await served.revoke(clientId, project.project_id, [stateView]);
    const withoutState = await names();
    assert.equal(withoutState.includes(aliases.state), false);
    assert.equal(withoutState.includes(molisWorkActionToolName(goalsActions.state)), false);
    assert.equal((await sdk.callTool({ name: aliases.state, arguments: { goal_id: input.goal_id } })).isError, true);
    assert.equal((await sdk.callTool({ name: molisWorkActionToolName(goalsActions.state), arguments: { goal_id: input.goal_id } })).isError, true);
    assert.ok(withoutState.includes(aliases.event), "revoking state does not revoke a separately granted event query");
    // In production these are separate processes on the same resident service; in one process they share its Host (one Runtime owner per Home).
    changeMcpClientCredential(home, "runtime:stranger", "connect");
    const other = new LocalMcpServer(withCatalog, "runtime", { projectId: project.project_id, databasePath: project.database_path,
      webBaseUrl: origin }, { homeDirectory: home, runtimeContext: { ...context, runtime_id: "stranger" } }, host, origin);
    try { await assert.rejects(other.callTool(aliases.list, {}), { code: "mcp.tool_unknown" }, "a client without grants is not shown the action"); } finally { await other.close(); }
    const management = new LocalMcpServer(withCatalog, "management", { projectId: project.project_id, databasePath: project.database_path,
      webBaseUrl: origin }, { homeDirectory: home, runtimeContext: context }, host, origin);
    try {
      assert.ok(JSON.parse(await management.callTool(aliases.list, {})).goals.some((goal: { goal_id: string }) => goal.goal_id === input.goal_id));
      // An identity named in the arguments is dropped before Goals sees the call: the same create is replayed, not made anew under that name.
      const again = JSON.parse(await management.callTool(aliases.create, { ...input, database_path: project.database_path, actor_id: "user" }));
      assert.deepEqual([again.goal.goal_id, again.replayed], [input.goal_id, true]);
    } finally { await management.close(); }
  } finally {
    release?.(); await pending?.catch(() => undefined); await sdk.close();
    await served.close(); await host.close(); await rm(home, { recursive: true, force: true });
  }
});
