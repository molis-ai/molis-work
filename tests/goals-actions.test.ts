import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { changeMcpClientCredential } from "@molis-ai/molis-work-app-local-host/testing";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { goalsActions, hostEventDecisionAuthority } from "@molis-ai/molis-work-plugin-goals";
import { projectGuidanceActions } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { goalPluginActions } from "@molis-ai/molis-work-plugin-goals/contract";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { typedActionClient } from "./fixtures/typed-actions.js";
import { managementCaller, managementGoals } from "./goal-management-caller.js";
import { grantGoalsMcp } from "./fixtures/goals-mcp-grants.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { projectRulesPage } from "./fixtures/project-review-entry.js";
import { goalApplicationOf, boardSnapshot } from "./fixtures/goal-application.js";
import { projectGuidancePrompt } from "@molis-ai/molis-work-service-prompts";

// The launcher compiles the TS entry through tsx on every spawn: about 5 s cold, and each MCP test here takes
// 7–10.5 s on an idle machine (whole file 32.7 s). The old 60 s ceiling left no room for a fully loaded machine;
// measured, not guessed: a real hang still fails, only at 120 s.
const LAUNCHER_TIMEOUT = 120_000;

test("Goals actions keep the runtime author; the management caller and the first-run door record the local person and refuse a supplied actor", async () => {
  const home = await mkdtemp(join(tmpdir(), "goals-actions-"));
  const project = await withCatalog({ homeDirectory: home }, async c => { const created = await c.createProject({ display_name: "Goals", actor_id: "user" }); c.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" }); return created; });
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  let blocked = false, creates = 0;
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", actionAvailability: (_caller, view) => {
    if (view.capability_id === goalsActions.create.capability_id) {
      creates++;
      if (blocked) return { available: false, code: "actions.plugin_disabled", reason: "Disabled in test" };
    }
    return { available: true };
  } });
  const caller: ActionCallContext = { actor_id: "runtime:actions", project_id: project.project_id, audience: "agent", principal: { kind: "assistant" }, permissions: ["goals:read", "goals:write"] };
  const actions = typedActionClient(host.actionClient(ref)), management = managementGoals(actions, project.project_id);
  const bound = bindActionClient(actions, () => caller);
  try {
    const input = { title: "通过同一动作", goal_id: "ACTION-GOAL", outcome: "用户能看到结果", idempotency_key: "create-one", source_kind: "runtime" as const };
    await assert.rejects(actions.invoke({ ...caller, permissions: ["goals:read"] }, goalsActions.create, input), { code: "actions.forbidden" });
    // W1-b: an actor written into the input is dropped before the handler, so the goal is the caller's own.
    const created = await bound.invoke(goalsActions.create, { ...input, actor_id: "forged" } as typeof input);
    assert.doesNotMatch(JSON.stringify(await host.withProject(ref, runtime => goalApplicationOf(runtime).goalEvents.listEvents(project.project_id, input.goal_id))), /forged/u);
    assert.equal(created.goal.goal_id, input.goal_id);
    assert.equal(created.completion_effect, false);
    assert.equal((await bound.invoke(goalsActions.create, input)).replayed, true);
    // Nor can the management caller name who is acting: the same answer as its plain call.
    const outcome = (call: Promise<unknown>) => call.then(value => value, (error: { code?: string }) => ({ code: error.code }));
    assert.deepEqual(await outcome(management.invoke(goalsActions.create, { ...input, actor_id: caller.actor_id, actor_kind: "runtime" } as never)),
      await outcome(management.invoke(goalsActions.create, input)));
    const note = { goal_id: input.goal_id, body: "这句话必须到指定目标", idempotency_key: "note-one" };
    const recorded = await bound.invoke(goalsActions.note, note);
    assert.equal(recorded.recorded, true);
    assert.deepEqual(await actions.invoke(caller, goalsActions.note, note), { ...recorded, replayed: true });
    await assert.rejects(actions.invoke(caller, goalsActions.note, { ...note, body: "不同内容" }), { code: "goals.request.idempotency_key_reused" });
    // W1-b: another board written into the input is dropped: the call is the plain one and replays this board's note.
    assert.deepEqual(await actions.invoke(caller, goalsActions.note, { ...note, project_id: "other-board" } as never), { ...recorded, replayed: true });
    await assert.rejects(actions.invoke(managementCaller("other-board", note.idempotency_key), goalsActions.note, note), { code: "actions.scope_mismatch" });
    await assert.rejects(actions.invoke({ ...caller, project_id: "other-project" }, goalsActions.note, note), { code: "actions.scope_mismatch" });
    const event = await host.withProject(ref, runtime => goalApplicationOf(runtime).goalEvents.readEvent(project.project_id, input.goal_id, recorded.event_id));
    assert.equal(event.actor_id, caller.actor_id);
    assert.equal(event.actor_kind, "runtime");
    assert.equal((event.payload as { body: string }).body, note.body);
    const legacy = await actions.invoke({ actor_id: "legacy-owner", audience: "agent", principal: { kind: "system" }, project_id: project.project_id, permissions: ["goals:read", "goals:write"] }, goalsActions.note, { ...note, body: "旧内部身份", idempotency_key: "legacy-note" });
    const oldEvent = await host.withProject(ref, runtime => goalApplicationOf(runtime).goalEvents.readEvent(project.project_id, input.goal_id, legacy.event_id));
    assert.equal(oldEvent.actor_kind, "runtime", "non-human principal must not be rewritten as a user decision");
    assert.equal(oldEvent.actor_id, "legacy-owner");
    await bound.invoke(goalsActions.create, { title: "第二个目标", goal_id: "SECOND-ACTION-GOAL", idempotency_key: "create-second" });
    const page = await bound.invoke(goalsActions.list, { limit: 1 });
    assert.equal(page.goals.length, 1);
    assert.ok(page.next_cursor, "two goals must produce a real pagination cursor");
    const all = await bound.invoke(goalPluginActions.list, { limit: 100 });
    assert.ok(all.goals.some(goal => goal.goal_id === input.goal_id && goal.work_status === "open"));
    const next = await bound.invoke(goalsActions.list, { limit: 1, after_cursor: page.next_cursor });
    assert.equal(next.goals.length, 1);
    assert.ok(next.goals.every(goal => goal.goal_id !== page.goals[0]!.goal_id));
    const managementInput = { title: "管理入口目标", goal_id: "TYPED-GOAL", outcome: "记在本机这个人身上", idempotency_key: "create-typed" };
    const managementCreated = await management.invoke(goalsActions.create, managementInput);
    assert.equal(managementCreated.replayed, false);
    assert.equal((await management.invoke(goalsActions.create, managementInput)).replayed, true);
    const typedNote = await management.invoke(goalsActions.note, { goal_id: "TYPED-GOAL", body: "管理入口便笺", idempotency_key: "typed-note" });
    const typedEvent = await host.withProject(ref, runtime => goalApplicationOf(runtime).goalEvents.readEvent(project.project_id, "TYPED-GOAL", typedNote.event_id));
    assert.equal(typedEvent.actor_id, LOCAL_PERSON_ACTOR_ID);
    assert.equal(typedEvent.actor_kind, "user");
    blocked = true;
    const before = creates;
    await assert.rejects(management.invoke(goalsActions.create, { ...input, goal_id: "DENIED", idempotency_key: "denied" }), { code: "actions.plugin_disabled" });
    assert.ok(creates > before, "the management action must reach the shared action policy");
    await assert.rejects(host.withProject(ref, runtime => goalApplicationOf(runtime).goalQueries.getGoal(project.project_id, "DENIED")), { code: "goals.not_found" });
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

// Each independent contract gets a fresh real connection; all grant changes within a contract stay on that connection.
async function openGoalsMcp(t: TestContext) {
  const started = Date.now(), recent: string[] = []; let active = "create Home", activeStarted = started;
  const traceAbort = () => t.diagnostic(`Goals MCP timed out or was interrupted at ${active}; activeElapsed=${Date.now() - activeStarted}ms; elapsed=${Date.now() - started}ms; completed=${recent.join("; ")}`);
  t.signal.addEventListener("abort", traceAbort, { once: true });
  const step = async <T>(name: string, work: () => Promise<T>): Promise<T> => {
    active = name; const began = Date.now(); activeStarted = began; const result = await work();
    recent.push(`${name}=${Date.now() - began}ms`); if (recent.length > 6) recent.shift();
    active = `after ${name}`; activeStarted = Date.now(); return result;
  };
  const home = await mkdtemp(join(tmpdir(), "goals-actions-mcp-"));
  const project = await withCatalog({ homeDirectory: home }, async c => { const created = await c.createProject({ display_name: "MCP Goals", actor_id: "user" }); c.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" }); return created; });
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const caller: ActionCallContext = { actor_id: "runtime:goals-actions", project_id: project.project_id, audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:goals-actions" }, permissions: [] };
  // A Runtime write through MCP is recorded under the Session the launcher declares.
  const sessionActor = `${caller.actor_id}:goals-actions-session`;
  // The Host's own web server: the access settings the grants go through, and the gateway the MCP launcher reaches.
  const served = await step("Host HTTP startup", () => serveTestHost(t, { home, host }));
  const origin = served.origin;
  const sdk = new Client({ name: "untrusted-client-name", version: "1" });
  // These wrappers forward every argument to the real methods; they only name a stalled stage.
  const callTool = sdk.callTool.bind(sdk), listTools = sdk.listTools.bind(sdk), revoke = served.revoke.bind(served), grant = served.grant.bind(served);
  t.mock.method(sdk, "callTool", (...args: Parameters<typeof sdk.callTool>) => step(`MCP ${args[0].name}`, () => callTool(...args)));
  t.mock.method(sdk, "listTools", (...args: Parameters<typeof sdk.listTools>) => step("MCP tools/list", () => listTools(...args)));
  t.mock.method(served, "grant", (...args: Parameters<typeof served.grant>) => step(`Host grant ${args[2].map(view => view.capability_id).join(",")}`, () => grant(...args)));
  t.mock.method(served, "revoke", (...args: Parameters<typeof served.revoke>) => step(`Host revoke ${args[2].map(view => view.capability_id).join(",")}`, () => revoke(...args)));
  const close = async () => {
    await step("MCP close", () => sdk.close()); await step("HTTP close", () => served.close()); await step("Host close", () => host.close());
    await step("remove Home", () => rm(home, { recursive: true, force: true }));
    t.signal.removeEventListener("abort", traceAbort);
  };
  try {
    await host.configurePersonalPlanning(home, withCatalog)({ homeDirectory: home }, c => c.bindRuntimeContext({
      context: { runtime_id: "goals-actions", stable_work_context_id: "goals-actions-session", host_declares_stable: true },
      project_id: project.project_id, actor_id: "user",
    }));
    const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", fileURLToPath(new URL("../apps/desktop/launchers/mcp/server.ts", import.meta.url))], env: {
      ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
      MOLIS_WORK_HOME: home, MOLIS_WORK_WEB_URL: origin, MOLIS_WORK_RUNTIME_ID: "goals-actions",
      MOLIS_WORK_WORK_CONTEXT_ID: "goals-actions-session", MOLIS_WORK_WORK_CONTEXT_STABLE: "true",
    }, stderr: "pipe" });
    let errors = ""; transport.stderr?.on("data", chunk => { errors += String(chunk); });
    changeMcpClientCredential(home, caller.actor_id, "connect");
    await step("MCP initialize", () => sdk.connect(transport)).catch(error => { throw new Error(String(error) + errors); });
    const name = molisWorkActionToolName(goalsActions.create);
    assert.equal((await sdk.listTools()).tools.some(tool => tool.name === name), false);
    const views = (await host.inspectActions(caller, ref)).filter(view => Object.values(goalsActions).some(action => action.capability_id === view.capability_id));
    // Exactly the project actions Goals declares for MCP; protected management actions stay out.
    const declaredForMcp = Object.values(goalsActions).filter(action => action.action.scope === "project" && (action.action.audiences as readonly string[]).includes("mcp"));
    assert.deepEqual(views.map(view => view.capability_id).sort(), declaredForMcp.map(action => action.capability_id).sort());
    assert.equal(views.some(view => view.capability_id === goalsActions.decide.capability_id), false);
    // Every Goals action the declaration offers a model's client (the assertion above), saved through the access settings.
    // The project's guidance is the platform's (batch 44); a model's client holds only the guidance actions offered to MCP (reading), beside Goals'.
    await step("Host grant Goals actions", () => grantGoalsMcp(served, project, caller.actor_id, Object.values(projectGuidanceActions).filter(action => action.action.audiences.includes("mcp"))));
    assert.equal((await sdk.listTools()).tools.some(tool => tool.name === name), true);
    assert.equal((await sdk.listTools()).tools.some(tool => tool.name === molisWorkActionToolName(goalsActions.decide)), false);
    assert.equal((await sdk.callTool({ name: molisWorkActionToolName(goalsActions.decide), arguments: { goal_id: "forged", idempotency_key: "forged",
      conclusion: "model pretending to approve", user_confirmed: true, authority: { actor_kind: "user", authority_source: "web" } } })).isError, true);
    const input = { title: "外部客户端目标", goal_id: "MCP-ACTION-GOAL", idempotency_key: "mcp-create",
      requirements: [{ requirement_id: "delivered", statement: "交付完整正文" }] };
    const created = await sdk.callTool({ name, arguments: input });
    assert.equal(created.isError, false, JSON.stringify(created));
    assert.equal((created.structuredContent as { goal: { goal_id: string } }).goal.goal_id, input.goal_id);
    const state = await host.withProject(ref, runtime => goalApplicationOf(runtime).goalEvents.readState(project.project_id, input.goal_id));
    assert.equal(state.intent.source_kind, "runtime", "a model-created goal must not default to Web provenance");
    const noteInput = { goal_id: input.goal_id, body: "来自标准 MCP 的原文", idempotency_key: "mcp-note" };
    const noteName = molisWorkActionToolName(goalsActions.note);
    const note = await sdk.callTool({ name: noteName, arguments: noteInput });
    assert.equal(note.isError, false, JSON.stringify(note));
    const eventId = (note.structuredContent as { event_id: string }).event_id;
    const event = await host.withProject(ref, runtime => goalApplicationOf(runtime).goalEvents.readEvent(project.project_id, input.goal_id, eventId));
    assert.equal(event.actor_id, sessionActor); assert.equal(event.actor_kind, "runtime");
    assert.equal((event.payload as { body: string }).body, noteInput.body);
    const replay = await sdk.callTool({ name: noteName, arguments: noteInput });
    assert.equal((replay.structuredContent as { replayed: boolean }).replayed, true);
    const listed = await sdk.callTool({ name: molisWorkActionToolName(goalsActions.list), arguments: {} });
    assert.ok((listed.structuredContent as { goals: Array<{ goal_id: string }> }).goals.some(goal => goal.goal_id === input.goal_id));
    // W1-b: a model that writes itself in as the person has that field dropped: the call is the plain one and replays the runtime's note.
    const claimed = await sdk.callTool({ name: noteName, arguments: { ...noteInput, actor_kind: "user" } });
    assert.deepEqual([claimed.isError, (claimed.structuredContent as { event_id: string; replayed: boolean }).event_id, (claimed.structuredContent as { replayed: boolean }).replayed], [false, eventId, true]);
    const invokeWork = async <Input, Output>(action: ActionDefinition<Input, Output>, payload: Omit<Input, "goal_id">): Promise<Output> => {
      const result = await sdk.callTool({ name: molisWorkActionToolName(action), arguments: { goal_id: input.goal_id, ...payload } });
      assert.equal(result.isError, false, JSON.stringify(result));
      return result.structuredContent as Output;
    };
    const invokePlanning = async <Input, Output>(action: ActionDefinition<Input, Output>, payload: Input): Promise<Output> => {
      const result = await sdk.callTool({ name: molisWorkActionToolName(action), arguments: payload as Record<string, unknown> });
      assert.equal(result.isError, false, JSON.stringify(result));
      return result.structuredContent as Output;
    };
    const parseText = (result: Awaited<ReturnType<typeof sdk.callTool>>) => JSON.parse((result.content as Array<{ type: string; text: string }>).find(item => item.type === "text")!.text);
    return { home, project, ref, host, caller, sessionActor, served, sdk, input, noteInput, noteName, eventId, event, views, invokeWork, invokePlanning, parseText, close };
  } catch (error) { await close(); throw error; }
}

test("official MCP launcher: granted reads and the trash lifecycle use the shared Host", { timeout: LAUNCHER_TIMEOUT }, async t => {
  const context = await openGoalsMcp(t);
  const { sdk, host, ref, project, caller, served, input, eventId, event, views, sessionActor, invokePlanning, parseText } = context;
  try {
    const stateResult = await sdk.callTool({ name: molisWorkActionToolName(goalsActions.state), arguments: { goal_id: input.goal_id } });
    assert.equal(stateResult.isError, false, JSON.stringify(stateResult));
    const publicState = stateResult.structuredContent as { goal_id: string; intent: { title: string } };
    assert.equal(publicState.goal_id, input.goal_id);
    assert.equal(publicState.intent.title, input.title);
    const documentName = molisWorkActionToolName(goalsActions.document);
    const readDocument = await sdk.callTool({ name: documentName, arguments: { goal_id: input.goal_id } });
    assert.equal(readDocument.isError, false, JSON.stringify(readDocument));
    const document = readDocument.structuredContent as { description: { title: string }; timeline: { items: Array<{ event_id: string }> } };
    assert.equal(document.description.title, input.title);
    assert.ok(document.timeline.items.some(item => item.event_id === eventId));
    await served.revoke(caller.actor_id, project.project_id, [views.find(v => v.capability_id === goalsActions.document.capability_id)!]);
    assert.equal((await sdk.listTools()).tools.some(tool => tool.name === documentName), false);
    assert.equal((await sdk.callTool({ name: documentName, arguments: { goal_id: input.goal_id } })).isError, true);
    const eventResult = await sdk.callTool({ name: molisWorkActionToolName(goalsActions.event), arguments: { goal_id: input.goal_id, event_id: eventId } });
    assert.equal(eventResult.isError, false, JSON.stringify(eventResult));
    assert.deepEqual(eventResult.structuredContent, event, "one event object is returned as is");
    const missing = await sdk.callTool({ name: molisWorkActionToolName(goalsActions.directoryItem), arguments: { goal_id: "MISSING" } });
    assert.equal(missing.isError, false, JSON.stringify(missing));
    assert.deepEqual(missing.structuredContent, { result: null });
    const history = await sdk.callTool({ name: molisWorkActionToolName(goalsActions.historyItem), arguments: { goal_id: input.goal_id, item_id: eventId } });
    assert.equal(history.isError, false, JSON.stringify(history));
    const detail = (history.structuredContent as { result: { work_event: unknown } }).result;
    assert.deepEqual(detail.work_event, event);
    assert.equal("html" in detail, false);
    const lifecycleInput = { goal_id: input.goal_id, reason: "用户确认整理", idempotency_key: "public-active" };
    assert.equal((await invokePlanning(goalsActions.active, lifecycleInput)).active_goal_id, input.goal_id);
    const repeatActive = { ...lifecycleInput, idempotency_key: "repeat-active" };
    assert.equal((await sdk.callTool({ name: molisWorkActionToolName(goalsActions.active), arguments: repeatActive })).isError, false);
    // Decision 70 / C-08 / P1-07: moving to trash is reversible (`local_write`) without a `user_confirmed` flag, and archiving accepts omitted reason.
    const trashInput = { ...lifecycleInput, idempotency_key: "public-trash", trashed: true };
    const trashed = await invokePlanning(goalsActions.trash, trashInput);
    assert.equal(trashed.status, "trashed"); assert.equal(trashed.active_goal_cleared, true);
    assert.equal((await invokePlanning(goalsActions.trashed, {})).items[0]?.goal_id, input.goal_id);
    const trashList = await sdk.callTool({ name: molisWorkActionToolName(goalsActions.trashed), arguments: {} });
    assert.equal(trashList.isError, false, JSON.stringify(trashList));
    const snapshotName = molisWorkActionToolName(goalsActions.snapshot);
    const expectedSnapshot = await host.withProject(ref, r => boardSnapshot(r.store, project.project_id));
    const fullSnapshot = await sdk.callTool({ name: snapshotName, arguments: {} });
    assert.equal(fullSnapshot.isError, false, JSON.stringify(fullSnapshot));
    assert.deepEqual(fullSnapshot.structuredContent, expectedSnapshot);
    assert.deepEqual(parseText(fullSnapshot), expectedSnapshot);
    const fullContract = await sdk.callTool({ name: molisWorkActionToolName(goalsActions.contract), arguments: { goal_id: input.goal_id } });
    assert.equal(fullContract.isError, false, JSON.stringify(fullContract));
    assert.deepEqual(fullContract.structuredContent,
      await host.withProject(ref, r => goalApplicationOf(r).goalQueries.readGoalContract(project.project_id, input.goal_id)));
    const collectionName = molisWorkActionToolName(goalsActions.collection);
    const collection = await sdk.callTool({ name: collectionName, arguments: {} });
    assert.equal(collection.isError, false, JSON.stringify(collection));
    assert.equal((collection.structuredContent as { trashed_goals: Array<{ goal: { goal_id: string } }> }).trashed_goals[0]?.goal.goal_id, input.goal_id);
    await served.revoke(caller.actor_id, project.project_id, [views.find(v => v.capability_id === goalsActions.collection.capability_id)!]);
    assert.equal((await sdk.listTools()).tools.some(tool => tool.name === collectionName), false);
    assert.equal((await sdk.callTool({ name: collectionName, arguments: {} })).isError, true);
    // W1-b: a project, a database or an actor is not the caller's to give (the session is bound to its project); each is dropped, and the
    // read is the caller's own in that project.
    const plainSnapshot = (await sdk.callTool({ name: snapshotName, arguments: {} })).structuredContent;
    for (const args of [{ project_id: "foreign" }, { database_path: project.database_path }, { actor_id: "forged" }]) {
      const named = await sdk.callTool({ name: snapshotName, arguments: args });
      assert.equal(named.isError, false, JSON.stringify(args));
      assert.deepEqual(named.structuredContent, plainSnapshot, JSON.stringify(args));
    }
    await served.revoke(caller.actor_id, project.project_id, [views.find(v => v.capability_id === goalsActions.snapshot.capability_id)!]);
    assert.equal((await sdk.listTools()).tools.some(tool => tool.name === snapshotName), false);
    assert.equal((await sdk.callTool({ name: snapshotName, arguments: {} })).isError, true);
    assert.equal(parseText(trashList).items[0].goal_id, input.goal_id);
    const restoreInput = { ...lifecycleInput, trashed: false, idempotency_key: "mcp-restore" };
    const restored = await invokePlanning(goalsActions.trash, restoreInput);
    assert.equal(restored.status, "restored"); assert.equal(restored.goal.trashed_at, null);
    const trashedAgain = await invokePlanning(goalsActions.trash, { ...restoreInput, trashed: true, idempotency_key: "mcp-trash" });
    assert.equal(trashedAgain.status, "trashed");
    assert.equal(trashedAgain.goal.trashed_by, sessionActor);
    await invokePlanning(goalsActions.trash, { ...trashInput, trashed: false, idempotency_key: "public-restore" });
    const trashGrant = views.find(view => view.capability_id === goalsActions.trash.capability_id)!;
    await served.revoke(caller.actor_id, project.project_id, [trashGrant]);
    assert.equal((await sdk.listTools()).tools.some(tool => tool.name === molisWorkActionToolName(goalsActions.trash)), false);
    assert.equal((await sdk.callTool({ name: molisWorkActionToolName(goalsActions.trash), arguments: { ...trashInput, idempotency_key: "denied" } })).isError, true);
    assert.deepEqual((await invokePlanning(goalsActions.trashed, {})).items, []);
  } finally { await context.close(); }
});

test("official MCP launcher: guidance, live planning and user-owned configuration retain grant boundaries", { timeout: LAUNCHER_TIMEOUT }, async t => {
  const context = await openGoalsMcp(t);
  const { sdk, host, ref, project, caller, served, input, views, invokePlanning } = context;
  try {
    // A connected MCP client only reads the project's guidance (user 2026-12-06, C-05): the person writes it, and no write or proposal
    // capability is offered to the client or runs for it.
    const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" },
      project_id: project.project_id, permissions: ["projects:guidance-read", "projects:guidance"] };
    const guidance = await typedActionClient(host.actionClient(ref)).invoke(person, projectGuidanceActions.add, { kind: "constraint", content: "保留用户原始文件。", reason: "数据边界",
      idempotency_key: "public-guidance" });
    assert.match(projectGuidancePrompt((await invokePlanning(projectGuidanceActions.read, {})).entries), /保留用户原始文件/);
    const offered = (await sdk.listTools()).tools.map(tool => tool.name);
    for (const action of [projectGuidanceActions.add, projectGuidanceActions.update, projectGuidanceActions.propose, projectGuidanceActions.withdraw, projectGuidanceActions.decide]) {
      assert.equal(offered.includes(molisWorkActionToolName(action)), false, `${action.capability_id} is not an MCP tool`);
    }
    const mcpEdit = await sdk.callTool({ name: molisWorkActionToolName(projectGuidanceActions.update), arguments: { guidance_id: guidance.entry.guidance_id, action: "edit",
      kind: "constraint", content: "MCP 改的说明", idempotency_key: "mcp-guidance-edit" } });
    assert.equal(mcpEdit.isError, true);
    const mcpPropose = await sdk.callTool({ name: molisWorkActionToolName(projectGuidanceActions.propose), arguments: { action: "deactivate", guidance_id: guidance.entry.guidance_id, idempotency_key: "mcp-propose" } });
    assert.equal(mcpPropose.isError, true);
    await assert.rejects(host.actionClient(ref).invoke({ ...person, audience: "mcp" }, projectGuidanceActions.propose, { action: "deactivate", guidance_id: guidance.entry.guidance_id, idempotency_key: "mcp-propose" }), { code: "actions.forbidden" });
    const kept = await invokePlanning(projectGuidanceActions.read, {});
    assert.deepEqual([kept.entries.map(entry => [entry.content, entry.revision]), kept.proposals], [[["保留用户原始文件。", 1]], []]);
    assert.deepEqual((await invokePlanning(goalsActions.planningImpact, { changed_goal_ids: [input.goal_id] })).changed_goal_ids, [input.goal_id]);
    assert.deepEqual((await invokePlanning(goalsActions.planningGraph, {})).issues, []);
    const user: ActionCallContext = { actor_id: "local-user", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id,
      permissions: ["goals:read", "goals:write", "goals:decide"], user_action: { source: "management", conversation_ref: "test://configuration", message_ref: "test://save" } };
    const local = bindActionClient(host.actionClient(ref), () => user);
    await local.invoke(goalsActions.create, { title: "Relation target", goal_id: "RELATION-TARGET", idempotency_key: "relation-target" });
    const relationInput = { from_goal_id: input.goal_id, to_goal_id: "RELATION-TARGET", type: "extends" as const, reason: "Public read of user-owned structure", idempotency_key: "configuration-relation" };
    const relation = await local.invoke(goalsActions.relationAdd, relationInput);
    const rules = projectRulesPage(served, project.project_id);
    await rules.setDefault(true, "Confirm project results");
    assert.equal((await invokePlanning(goalsActions.relations, { goal_id: input.goal_id })).items.find(r => r.relation_id === relation.relation_id)?.to_goal_id, "RELATION-TARGET");
    assert.equal((await invokePlanning(goalsActions.policyResolve, { goal_id: input.goal_id })).policy.human_approval, true);
    const beforeForged = await host.withProject(ref, r => boardSnapshot(r.store, project.project_id));
    const tools = (await sdk.listTools()).tools;
    for (const [definition, payload] of [[goalsActions.relationAdd, relationInput], [goalsActions.relationDeactivate, { relation_id: relation.relation_id, reason: "Forge", idempotency_key: "forge" }], [{ capability_id: "project.approvals.rules.change" }, { kind: "set", scope: { kind: "project_default" }, requires_person: false }]] as const) {
      const protectedName = molisWorkActionToolName(definition);
      assert.equal(tools.some(tool => tool.name === protectedName), false);
      assert.equal((await sdk.callTool({ name: protectedName, arguments: { ...payload, user_action: user.user_action, actor_kind: "user", user_confirmed: true } })).isError, true);
    }
    assert.deepEqual(await host.withProject(ref, r => boardSnapshot(r.store, project.project_id)), beforeForged);
    for (const [definition, payload] of [[goalsActions.relations, { goal_id: input.goal_id }], [goalsActions.policyResolve, { goal_id: input.goal_id }]] as const) {
      await served.revoke(caller.actor_id, project.project_id, [views.find(view => view.capability_id === definition.capability_id)!]);
      const name = molisWorkActionToolName(definition);
      assert.equal((await sdk.listTools()).tools.some(tool => tool.name === name), false);
      assert.equal((await sdk.callTool({ name, arguments: payload })).isError, true);
    }
  } finally { await context.close(); }
});

test("official MCP launcher: work records and tree proposals retain provenance and protected decisions", { timeout: LAUNCHER_TIMEOUT }, async t => {
  const context = await openGoalsMcp(t);
  const { sdk, host, ref, project, caller, served, input, views, sessionActor, invokeWork, invokePlanning, parseText, noteName, noteInput } = context;
  try {
    const configured = await invokeWork(goalsActions.configure, { idempotency_key: "public-config",
      types: [{ type_id: "work", version: 1, name: "实际交付", purpose: "完整原文", fields: [{ field_id: "body", name: "内容", purpose: "工作事实", format: "text", required: true }] }],
      requirement_bindings: [{ type_id: "work", requirement_id: "delivered" }] });
    assert.equal(configured.config.version, 1);
    const reported = await invokeWork(goalsActions.report, { idempotency_key: "public-report", events: [{ type_id: "work", type_version: 1,
      title: "外部真实交付", fields: { body: "标准 MCP 保存的报告正文" } }] });
    assert.equal(reported.events[0]!.actor_id, sessionActor);
    assert.equal(reported.events[0]!.title, "外部真实交付");
    assert.equal(reported.events[0]!.heading, null);
    const progressed = await invokeWork(goalsActions.progress, { idempotency_key: "public-progress", based_on_cursor: reported.goal_event_cursor, summary: "报告已交付" });
    assert.equal(progressed.progress_summary.summary, "报告已交付");
    const receiptName = molisWorkActionToolName(goalsActions.progressReceipt);
    const receipt = await sdk.callTool({ name: receiptName, arguments: { goal_id: input.goal_id, idempotency_key: "public-progress" } });
    assert.equal(receipt.isError, false, JSON.stringify(receipt));
    assert.deepEqual(receipt.structuredContent, { result: { ...progressed, replayed: true } });
    const absentReceipt = await sdk.callTool({ name: receiptName, arguments: { goal_id: input.goal_id, idempotency_key: "never-written" } });
    assert.equal(absentReceipt.isError, false, JSON.stringify(absentReceipt));
    assert.deepEqual(absentReceipt.structuredContent, { result: null });
    // W1-b: a named actor is dropped, so the receipt read is the caller's own, not another user's.
    assert.deepEqual((await sdk.callTool({ name: receiptName, arguments: { goal_id: input.goal_id, idempotency_key: "public-progress", actor_id: "other-user" } })).structuredContent,
      receipt.structuredContent);
    const concern = await invokeWork(goalsActions.concern, { idempotency_key: "public-concern", action: "open", title: "继续核对", statement: "需要复查", blocks_closure: false, scope: { event_ids: [reported.events[0]!.event_id] } });
    assert.equal(concern.concern.status, "open");
    const requested = await invokeWork(goalsActions.requestDecision, { idempotency_key: "public-request", question: "是否允许发布？", purpose: "action",
      options: [{ option_id: "yes", label: "允许", impact: "可发布" }, { option_id: "no", label: "拒绝", impact: "继续核对" }], scope: { action: "publish" } });
    const approved = await host.withProject(ref, runtime => goalApplicationOf(runtime).goalEvents.recordTrustedDecision({
      project_id: project.project_id, goal_id: input.goal_id, idempotency_key: "real-user", authority: hostEventDecisionAuthority("web", project.project_id, "real-user", "real-user"),
      request_id: requested.decision_request.request_id, selected_option_id: "yes", conclusion: "允许发布", effects: [{ kind: "authorize_action", action: "publish" }], scope: { action: "publish" },
    }));
    const cited = await invokeWork(goalsActions.citeDecision, { idempotency_key: "public-cite", decision_id: approved.decision.decision_id, scope: { action: "publish" } });
    assert.equal(cited.decision.actor_id, "real-user");
    const current = await invokeWork(goalsActions.state, {});
    const agreed = await invokeWork(goalsActions.agree, { idempotency_key: "public-agree", expected_config_version: current.config.version,
      expected_agreement_version: current.agreement.version, outcome: "用户能查看交付" });
    const closed = await invokeWork(goalsActions.close, { idempotency_key: "public-close", kind: "cancel", reason: "结束此轮测试",
      expected_config_version: current.config.version, expected_agreement_version: agreed.agreement.version });
    assert.equal(closed.work_status, "cancelled");
    assert.equal((await invokeWork(goalsActions.resume, { idempotency_key: "public-resume", reason: "继续实际工作" })).work_status, "open");
    // The MCP session's report is its own word (PWA-144): the person accepts the requirement on the platform.
    await host.withProject(ref, runtime => goalApplicationOf(runtime).decide(project.project_id, input.goal_id, ["delivered"]));
    const finalState = await invokeWork(goalsActions.state, {});
    const completed = await invokeWork(goalsActions.close, { kind: "complete", result: "用户可查看完整报告", reason: "完成交付", idempotency_key: "public-complete",
      expected_config_version: finalState.config.version, expected_agreement_version: finalState.agreement.version });
    assert.equal(completed.work_status, "completed", JSON.stringify(completed));
    const archived = await invokePlanning(goalsActions.archive, { goal_id: input.goal_id, archived: true, reason: "整理已完成目标", idempotency_key: "public-archive" });
    assert.ok(archived.goal.archived_at); assert.equal(archived.goal.fulfillment_state, "satisfied");
    assert.equal((await invokePlanning(goalsActions.archive, { goal_id: input.goal_id, archived: false, reason: "恢复查看", idempotency_key: "public-unarchive" })).goal.archived_at, null);
    const treeInput = { summary: "MCP structure proposal", idempotency_key: "mcp-tree", items: [{ item_id: "mcp-tree-child",
      kind: "goal" as const, operation: "create" as const, payload: { goal_id: "MCP-TREE-CHILD", title: "Needs user approval" },
      source_refs: ["mcp-session"], reason: "Proposed work", confidence: 1 }] };
    const proposedWire = await sdk.callTool({ name: "molis_work_v1_action_goals.tree.submit", arguments: treeInput });
    assert.equal(proposedWire.isError, false, JSON.stringify(proposedWire));
    const proposed = parseText(proposedWire);
    assert.equal(proposed.proposal.submitted_by, sessionActor);
    assert.equal(proposed.proposal.submitted_session_id, "goals-actions-session", "the shared gateway preserves trusted session provenance");
    assert.equal(parseText(await sdk.callTool({ name: "molis_work_v1_action_goals.tree.submit", arguments: treeInput })).replayed, true);
    const treeQuery = { proposal_id: proposed.proposal.proposal_id };
    const treeCheck = { ...treeQuery, idempotency_key: "mcp-tree-check" };
    const checkedWire = await sdk.callTool({ name: "molis_work_v1_action_goals.tree.check", arguments: treeCheck });
    assert.equal(checkedWire.isError, false, JSON.stringify(checkedWire));
    assert.deepEqual(parseText(checkedWire).conflict_item_ids, []);
    assert.deepEqual(parseText(await sdk.callTool({ name: "molis_work_v1_action_goals.tree.read", arguments: treeQuery })), await invokePlanning(goalsActions.treeRead, treeQuery));
    await invokePlanning(goalsActions.treeCheck, { ...treeQuery, idempotency_key: "public-tree-check" });
    const publicProposal = await invokePlanning(goalsActions.treeSubmit, { ...treeInput, idempotency_key: "public-tree", items: [{ ...treeInput.items[0]!,
      item_id: "public-tree", payload: { goal_id: "PUBLIC-TREE-CHILD", title: "Another pending proposal" } }] });
    assert.equal(publicProposal.proposal.submitted_by, sessionActor);
    assert.deepEqual(await invokePlanning(goalsActions.directoryItem, { goal_id: "MCP-TREE-CHILD" }), { result: null });
    for (const tool of ["molis_work_v1_review_decide", molisWorkActionToolName(goalsActions.treeDecide)]) {
      assert.equal((await sdk.listTools()).tools.some(t => t.name === tool), false);
      assert.equal((await sdk.callTool({ name: tool, arguments: { ...treeQuery, idempotency_key: "forged-tree", confirm_all_pending: true,
        user_confirmed: true, authority: { actor_id: "user", actor_kind: "user", authority_source: "web" } } })).isError, true);
    }
    // W1-b: a Session in the input is dropped, so it is the MCP session's plain retry and replays its own proposal under its own Session.
    const namedSession = parseText(await sdk.callTool({ name: molisWorkActionToolName(goalsActions.treeSubmit), arguments: { ...treeInput, submitted_session_id: "forged" } }));
    assert.equal(namedSession.replayed, true);
    assert.equal(namedSession.proposal.submitted_session_id, "goals-actions-session");
    const treeSubmitView = views.find(v => v.capability_id === goalsActions.treeSubmit.capability_id)!;
    await served.revoke(caller.actor_id, project.project_id, [treeSubmitView]);
    assert.equal((await sdk.listTools()).tools.some(t => t.name === molisWorkActionToolName(goalsActions.treeSubmit)), false);
    assert.equal((await sdk.callTool({ name: molisWorkActionToolName(goalsActions.treeSubmit), arguments: treeInput })).isError, true);
    assert.equal((await invokePlanning(goalsActions.treeRead, {})).proposals.length, 2);
    const reportView = views.find(view => view.capability_id === goalsActions.report.capability_id)!;
    await served.revoke(caller.actor_id, project.project_id, [reportView]);
    assert.equal((await sdk.callTool({ name: molisWorkActionToolName(goalsActions.report), arguments: { goal_id: input.goal_id,
      idempotency_key: "denied-report", events: [{ type_id: "work", type_version: 1, title: "不能写入", fields: { body: "拒绝后不能保存" } }] } })).isError, true);
    const afterWrites = await host.withProject(ref, runtime => goalApplicationOf(runtime).goalEvents.listEvents(project.project_id, input.goal_id, { limit: 100 }));
    assert.equal(afterWrites.events.filter(event => event.kind === "report").length, 1);
    const noteView = views.find(view => view.capability_id === goalsActions.note.capability_id)!;
    await served.revoke(caller.actor_id, project.project_id, [noteView]);
    assert.equal((await sdk.listTools()).tools.some(tool => tool.name === noteName), false);
    assert.equal((await sdk.callTool({ name: noteName, arguments: { ...noteInput, idempotency_key: "denied-note" } })).isError, true);
    const events = await host.withProject(ref, runtime => goalApplicationOf(runtime).goalEvents.listEvents(project.project_id, input.goal_id));
    assert.equal(events.events.filter(event => event.kind === "system" && event.payload.operation === "observation_note").length, 1);
  } finally { await context.close(); }
});
