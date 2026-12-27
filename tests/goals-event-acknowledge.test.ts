import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MolisWorkServer, withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { LocalMcpServer, MolisWorkLocalHost, createMolisWorkLocalHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { renderGoalHistory, renderWorkEventBody } from "@molis-ai/molis-work-plugin-goals/page";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { withGoalLocale } from "./goals-page-mount.js";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionAvailability, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { GoalWorkEventRecord } from "@molis-ai/molis-work-plugin-goals/contract";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { managementGoals, mcpRuntimeCaller } from "./goal-management-caller.js";
import { grantGoalsMcp } from "./fixtures/goals-mcp-grants.js";
import { mcpGoalReviews } from "./fixtures/project-review-entry.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { closeAfter, closeInOrder } from "./fixtures/ordered-cleanup.js";

/**
 * `goals.events.acknowledge` is how an external AI session says it read a note, a requirement or the person's decision on a Goal and how
 * it will treat it (specs/ai-input-receipts §8.4, stage 4). It lands as one `input_acknowledged` system record on the Goal's timeline,
 * under the session's own identity, and changes nothing else. Everything here goes through the public action, the real MCP server, or the
 * timeline's history route; each refusal checks that nothing was written.
 */
const TOOL = (id: string) => {
  const definition = Object.values(goalsActions).find(action => action.capability_id === id);
  assert.ok(definition, `Goals declares ${id}`);
  return `molis_work_v1_action_${id}`;
};
const NOTE = "先别动登录页，接口先做完";
const SAID = "先做接口，登录页放到下一步";
const ack = goalsActions.acknowledge.capability_id;
const operationOf = (event: GoalWorkEventRecord) => (event.payload as { operation?: string }).operation;

/** A probe offered to plugins only: it keeps the caller each plugin's call reached it with, which only the Host issues. */
const PROBE: ActionDefinition<Record<string, never>, null> = { capability_id: "goals-ack.probe.peek", operation: "query",
  action: { title: "读取探针", description: "记下调用它的插件", kind: "query", effect: "read", scope: "project", audiences: ["plugin"], permissions: [], subject_kinds: [],
    input_schema: { type: "object" } } };

/** A plugin that holds Goals' read and write permissions and declares the acknowledge action, started by the Host like any other. */
function goalsPlugin() {
  const contexts: PluginStartContext[] = [];
  const definition: PluginDefinition = { manifest: { plugin_uuid: "aa5b6bc8-9e04-4d5d-8b08-c0a5fffabbc2", 
    name: "Goals ack", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: ["goals:read", "goals:write"].map(permission => ({ permission, reason: "读写目标" })),
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } },
    async start(context) { contexts.push(context); return {}; } };
  return { definition, contexts };
}

async function hostRig(label: string, plugin?: ReturnType<typeof goalsPlugin>) {
  const home = await mkdtemp(join(tmpdir(), `goals-ack-${label}-`));
  const project = await withCatalog({ homeDirectory: home }, async c => { const created = await c.createProject({ display_name: "Ack", actor_id: "user" }); c.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" }); return created; });
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const gate: { availability: ActionAvailability } = { availability: { available: true } };
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, actionAvailability: (_caller, view) =>
    view.capability_id === ack ? gate.availability : { available: true }, ...(plugin ? { pluginFixtures: { project: [plugin.definition] } } : {}) });
  const project_id = project.project_id, actions = host.actionClient(ref), person = managementGoals(actions, project_id);
  const events = async (goal_id: string) => (await person.invoke(goalsActions.events, { goal_id })).events as GoalWorkEventRecord[];
  const acknowledged = async (goal_id: string) => (await events(goal_id)).filter(event => operationOf(event) === "input_acknowledged");
  const cursor = async (goal_id: string) => (await person.invoke(goalsActions.state, { goal_id })).goal_event_cursor;
  const newGoal = async (goal_id: string) => {
    await person.invoke(goalsActions.create, { goal_id, title: `目标 ${goal_id}`, outcome: "一段结果", idempotency_key: `create-${goal_id}` });
    return person.invoke(goalsActions.note, { goal_id, body: NOTE, idempotency_key: `note-${goal_id}` });
  };
  const input = (goal_id: string, event_id: string, read_cursor: number, idempotency_key: string) =>
    ({ goal_id, event_id, treatment: "later-step" as const, note: SAID, read_cursor, idempotency_key });
  /**
   * What `plugin` presents on a call here, claiming `permissions`: the project's plugins start, as when the person opens the project, and
   * the plugin reads the probe through its own SDK; its call carries the caller the Host issued its session (S-15).
   */
  const pluginCaller = async (plugin: ReturnType<typeof goalsPlugin>, permissions: readonly string[]): Promise<ActionCallContext> => {
    const seen: HostPluginCaller[] = [];
    host.actionRegistry(ref).registerProvider({ provider: { provider_id: "goals-ack-probe", title: "探针", kind: "system" }, definitions: [PROBE],
      handlers: [{ ...PROBE, handle(context) { seen.push(context.host_plugin!); return null; } }] });
    await host.inspectActions({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id, permissions: [] }, ref);
    const started = plugin.contexts.at(-1);
    assert.ok(started?.services?.actions, "the plugin has started and reaches actions through its own SDK");
    await started.services.actions.invoke(PROBE, {});
    const issued = seen.at(-1);
    assert.ok(issued, "the probe saw the plugin's call");
    assert.equal(issued.plugin_id, plugin.definition.manifest.plugin_uuid, "the caller is the one the Host issued that plugin");
    return { actor_id: issued.actor_id, project_id, audience: "plugin", principal: { kind: "plugin", plugin_uuid: issued.plugin_id }, permissions, plugin_install_id: issued.install_id, host_plugin: issued };
  };
  const withHostCatalog = host.configurePersonalPlanning(home, withCatalog);
  return { home, project_id, database_path: project.database_path, ref, host, actions, person, gate, events, acknowledged, cursor, newGoal, input, pluginCaller, withCatalog: withHostCatalog,
    close: (first?: { error: unknown }) => closeInOrder("Goals ack Host rig", [["Local Host", () => host.close()], ["temporary Home", () => rm(home, { recursive: true, force: true })]], first) };
}

async function mcpRig(runtimeId: string, stable: string | null) {
  const directory = await mkdtemp(join(tmpdir(), "goals-ack-mcp-"));
  const homeDirectory = join(directory, "home");
  let host: ReturnType<typeof createMolisWorkLocalHost> | undefined;
  // T405-OWNER-CI-02: failed setup must close every transport already started; BL-1017: each later step still runs when one throws.
  let served: Awaited<ReturnType<typeof serveTestHost>> | undefined, mcp: MolisWorkServer | undefined;
  const close = (first?: { error: unknown }) => closeInOrder("Goals ack MCP rig", [["MCP server", () => mcp?.close()], ["web server", () => served?.close()],
    ["Local Host", () => host?.close()], ["temporary directory", () => rm(directory, { recursive: true, force: true })]], first);
  try {
    // T405-OWNER-CI-01: finish the offline seed before the real Host takes the Home owner.
    const project = await withCatalog({ homeDirectory }, async catalog => { const created = await catalog.createProject({ display_name: "Ack MCP", actor_id: "user" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" }); return created; });
    host = createMolisWorkLocalHost({ homeDirectory });
    // The rig's Host is the Home's: the grants go through the access settings it serves.
    served = await serveTestHost(null, { home: homeDirectory, host });
    await grantGoalsMcp(served, project, `runtime:${runtimeId}`);
    const ref = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
    const actions = host.actionClient(ref), project_id = project.project_id, person = managementGoals(actions, project_id);
    const running = new MolisWorkServer("runtime", { databasePath: project.database_path, projectId: project_id, webBaseUrl: "http://127.0.0.1:4173" },
      { homeDirectory, runtimeContext: { runtime_id: runtimeId, stable_work_context_id: stable, host_declares_stable: stable !== null } }, host);
    mcp = running;
    const call = async (id: string, input: Record<string, unknown>) => JSON.parse(await running.callTool(TOOL(id), input));
    return { mcp: running, call, host, served, directory, actions, person, project_id, close };
  } catch (error) { await close({ error }); throw error; }
}

test("RCPT-376: a stable-session MCP caller says how it will treat the person's note: one system record under the session, the note it answers, replayed by key", { timeout: 120_000 }, async () => {
  const r = await mcpRig("claude-code", "ack-sess-01234567");
  await closeAfter(r.close, async () => {
    const goal_id = "ACK-MCP";
    const note = await r.person.invoke(goalsActions.create, { goal_id, title: "接口先行", outcome: "先交付接口", idempotency_key: "create" })
      .then(() => r.person.invoke(goalsActions.note, { goal_id, body: NOTE, idempotency_key: "note" }));
    // RCPT-383: the strict output union is offered only at @1; the old pinned tools cannot silently receive it.
    const catalog = await r.mcp.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) as { result: { tools: Array<{ name: string }> } };
    const names = catalog.result.tools.map(tool => tool.name);
    for (const id of ["goals.events.list", "goals.events.latest", "goals.events.read"]) {
      assert.ok(names.includes(`molis_work_v1_action_${id}`));
      assert.ok(!names.includes(`molis_work_v1_action_${id}__v2`));
      await assert.rejects(r.mcp.callTool(`molis_work_v1_action_${id}__v2`, { goal_id, event_id: note.event_id }), { code: "mcp.tool_unknown" });
    }
    const noted = await r.call("goals.events.read", { goal_id, event_id: note.event_id }) as GoalWorkEventRecord;
    const input = { goal_id, event_id: note.event_id, treatment: "later-step", note: SAID, read_cursor: note.observed_event_cursor, idempotency_key: "ack-1" };

    const said = await r.call("goals.events.acknowledge", input);
    assert.deepEqual([said.recorded, said.replayed], [true, false]);
    assert.ok(said.observed_event_cursor > note.observed_event_cursor);
    const read = await r.call("goals.events.read", { goal_id, event_id: said.event_id }) as GoalWorkEventRecord;
    assert.deepEqual([read.kind, read.actor_kind], ["system", "runtime"]);
    const session = /^runtime:claude-code:(.+)$/.exec(read.actor_id)?.[1];
    assert.ok(session, `the author is the session's audit identity: ${read.actor_id}`);
    assert.deepEqual(read.payload, {
      operation: "input_acknowledged",
      reference: { event_id: note.event_id, category: "note", operation: "observation_note", title: noted.title, journal_seq: noted.journal_seq },
      treatment: "later-step", note: SAID, read_cursor: note.observed_event_cursor,
      by: { channel: "mcp", runtime_id: "claude-code", session_id: session },
    }, "who said it comes from the call, and the note it answers is copied from that note");

    // The same key says the same thing again and writes nothing; a different statement under the same key is not the same call.
    assert.deepEqual(await r.call("goals.events.acknowledge", input), { ...said, replayed: true });
    await assert.rejects(r.call("goals.events.acknowledge", { ...input, treatment: "noted" }), { code: "goals.request.idempotency_key_reused" });

    // All three @1 reads accept the new strict system payload: the lists, the latest page and one record.
    const listed = await r.call("goals.events.list", { goal_id }), latest = await r.call("goals.events.latest", { goal_id });
    for (const page of [listed, latest]) {
      assert.equal((page.events as GoalWorkEventRecord[]).filter(event => operationOf(event) === "input_acknowledged").length, 1);
      assert.ok((page.events as GoalWorkEventRecord[]).every(event => ["system", "report", "configuration"].includes(event.kind)));
    }
    assert.deepEqual((listed.events as GoalWorkEventRecord[]).map(event => event.event_id).at(-1), said.event_id);
    assert.equal((latest.events as GoalWorkEventRecord[])[0]!.event_id, said.event_id);
    const timeline = await r.person.invoke(goalsActions.timeline, { goal_id });
    assert.equal(timeline.items.find(item => item.event_id === said.event_id)?.system_operation, "input_acknowledged");

    // It says nothing about the Goal: the state is what it was before, and the person's note is still the person's.
    assert.equal((await r.person.invoke(goalsActions.state, { goal_id })).work_status, "open");
    assert.equal((await r.call("goals.events.read", { goal_id, event_id: note.event_id })).actor_kind, "user");
  });
});

test("RCPT-377/378: only a note, a requirement or the person's decision is answered; an unknown or foreign record, and a cursor that does not fit, are refused and write nothing", { timeout: 120_000 }, async () => {
  const r = await hostRig("kinds");
  const mcp = mcpRuntimeCaller(r.project_id, "runtime:claude-code", "kinds-session-1");
  const say = (goal_id: string, event_id: string, read_cursor: number, key: string, over: object = {}) =>
    r.actions.invoke(mcp, goalsActions.acknowledge, { ...r.input(goal_id, event_id, read_cursor, key), ...over });
  await closeAfter(r.close, async () => {
    const goal_id = "ACK-KINDS", other = "ACK-OTHER";
    const note = await r.newGoal(goal_id), foreign = await r.newGoal(other);
    const management = new LocalMcpServer(withCatalog, "management", null, { homeDirectory: r.home,
      runtimeContext: { runtime_id: "ack-kinds", stable_work_context_id: "ack-kinds", host_declares_stable: true } }, r.host);
    const reviews = mcpGoalReviews(management, r.project_id, r.database_path);
    await reviews.submit(await reviews.prepare(goalsActions.decide, { goal_id, idempotency_key: "decide-1", conclusion: "接口可以先上线", effects: [{ kind: "authorize_action" as const, action: "publish" }], scope: { action: "publish" } }));
    await r.person.invoke(goalsActions.progress, { goal_id, based_on_cursor: await r.cursor(goal_id), summary: "接口做了一半", idempotency_key: "progress" });
    await r.person.invoke(goalsActions.requestDecision, { goal_id, question: "是否先上线接口？", purpose: "action", scope: { action: "publish" }, idempotency_key: "ask",
      options: [{ option_id: "yes", label: "先上线", impact: "用户先用上" }, { option_id: "no", label: "等登录页", impact: "晚一点上线" }] });
    await r.person.invoke(goalsActions.configure, { goal_id, idempotency_key: "cfg", types: [{ type_id: "story", version: 1, name: "交付", purpose: "说明可体验的片段",
      fields: [{ field_id: "piece", name: "片段", purpose: "可体验内容", format: "text", required: true }] }] });
    await r.person.invoke(goalsActions.report, { goal_id, idempotency_key: "report", events: [{ type_id: "story", type_version: 1, title: "做出了开场", fields: { piece: "开场洞穴" } }] });
    const state = await r.person.invoke(goalsActions.state, { goal_id });
    await r.person.invoke(goalsActions.agree, { goal_id, idempotency_key: "agree", expected_config_version: state.config.version, expected_agreement_version: state.agreement.version,
      outcome: "接口先于页面上线" });
    const records = await r.events(goal_id);
    const idOf = (match: (event: GoalWorkEventRecord) => boolean) => records.find(match)!.event_id;
    const answered = [
      ["note", note.event_id], ["decision", idOf(event => operationOf(event) === "user_decision")],
      ["requirement", idOf(event => operationOf(event) === "agreement_set")], ["requirement", idOf(event => event.kind === "configuration")],
    ] as const;
    let cursor = await r.cursor(goal_id);
    for (const [category, event_id] of answered) {
      const said = await say(goal_id, event_id, cursor, `ack-${event_id}`) as { event_id: string };
      cursor = await r.cursor(goal_id);
      const written = (await r.events(goal_id)).find(event => event.event_id === said.event_id)!;
      assert.equal((written.payload as { reference: { category: string } }).reference.category, category, `${category} is answered`);
    }
    const wrongKind = [
      idOf(event => operationOf(event) === "progress_summary"), idOf(event => operationOf(event) === "decision_requested"),
      idOf(event => event.kind === "report"), idOf(event => operationOf(event) === "intent_created"), (await r.acknowledged(goal_id))[0]!.event_id,
    ];
    const refusal = async (code: string, run: () => Promise<unknown>, label: string) => {
      const before = (await r.events(goal_id)).length, atCursor = await r.cursor(goal_id);
      await assert.rejects(run(), { code }, label);
      assert.equal((await r.events(goal_id)).length, before, `${label}: the timeline has no extra record`);
      assert.equal(await r.cursor(goal_id), atCursor, `${label}: the cursor did not move`);
    };
    for (const [index, event_id] of wrongKind.entries()) await refusal("goals.event_acknowledgement.reference_kind", () => say(goal_id, event_id, cursor, `kind-${index}`), `kind ${index}`);
    await refusal("goals.event_acknowledgement.reference_missing", () => say(goal_id, "gevt-no-such-record", cursor, "missing"), "an unknown record");
    await refusal("goals.event_acknowledgement.reference_missing", () => say(goal_id, foreign.event_id, cursor, "foreign-goal"), "a record of another Goal");
    const project2 = await r.withCatalog({ homeDirectory: r.home }, async c => { const created = await c.createProject({ display_name: "Other", actor_id: "user" }); c.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" }); return created; });
    const ref2 = molisWorkHostProjectReference({ projectId: project2.project_id, databasePath: project2.database_path });
    const otherPerson = managementGoals(r.host.actionClient(ref2), project2.project_id);
    await otherPerson.invoke(goalsActions.create, { goal_id, title: "另一个项目里同名的目标", outcome: "x", idempotency_key: "create-2" });
    const elsewhere = await otherPerson.invoke(goalsActions.note, { goal_id, body: NOTE, idempotency_key: "note-2" });
    await refusal("goals.event_acknowledgement.reference_missing", () => say(goal_id, elsewhere.event_id, cursor, "foreign-project"), "a record of another project");

    // The cursor is the session's word for how far it read: whole, not negative, no later than the project, not before the note it answers.
    const noted = (await r.events(goal_id)).find(event => event.event_id === note.event_id)!;
    for (const read_cursor of [1.5, -1]) await refusal("actions.input_invalid", () => say(goal_id, note.event_id, read_cursor, `cursor-${read_cursor}`), `cursor ${read_cursor}`);
    await refusal("goals.event_acknowledgement.cursor_invalid", () => say(goal_id, note.event_id, cursor + 1000, "cursor-ahead"), "a cursor the project has not reached");
    await refusal("goals.event_acknowledgement.cursor_before_reference", () => say(goal_id, note.event_id, noted.journal_seq - 1, "cursor-before"), "a cursor before the note");
    await refusal("actions.input_invalid", () => say(goal_id, note.event_id, "9" as never, "cursor-text"), "a cursor that is not a number");
    await refusal("goals.event_note.body_required", () => say(goal_id, note.event_id, cursor, "empty", { note: "   " }), "a note of spaces only");
    await refusal("actions.input_invalid", () => say(goal_id, note.event_id, cursor, "long", { note: "字".repeat(301) }), "a note over 300 characters");
    await refusal("actions.input_invalid", () => say(goal_id, note.event_id, cursor, "treatment", { treatment: "done" }), "a treatment that is not one of the eight");
    // The edges are accepted: the note's own cursor, and the project's current one.
    await say(goal_id, note.event_id, noted.journal_seq, "edge-low");
    await say(goal_id, note.event_id, await r.cursor(goal_id), "edge-high");
  });
});

test("RCPT-379: who is speaking comes from the call alone; a Runtime with no stable session writes nothing", { timeout: 120_000 }, async () => {
  const r = await hostRig("identity");
  await closeAfter(r.close, async () => {
    const goal_id = "ACK-WHO", note = await r.newGoal(goal_id), read_cursor = await r.cursor(goal_id);
    const mcp = mcpRuntimeCaller(r.project_id, "runtime:claude-code", "identity-session-9");
    await assert.rejects(r.actions.invoke({ ...mcp, runtime_session_missing: true }, goalsActions.acknowledge, r.input(goal_id, note.event_id, read_cursor, "no-session")), { code: "kernel.runtime_identity_missing" });
    assert.deepEqual(await r.acknowledged(goal_id), []);
    // W1-b: who is speaking written into the input is dropped before the handler, so each of these is written as the MCP client itself.
    const own = { channel: "mcp", runtime_id: "claude-code", session_id: "identity-session-9" };
    for (const forged of [{ actor_id: "someone-else" }, { project_id: "foreign" }, { session_id: "borrowed" }, { actor_kind: "user" }, { by: { channel: "mcp", runtime_id: "codex", session_id: "x" } }]) {
      const said = await r.actions.invoke(mcp, goalsActions.acknowledge, { ...r.input(goal_id, note.event_id, read_cursor, `forged-${Object.keys(forged)[0]}`), ...forged } as never) as { event_id: string };
      const written = (await r.events(goal_id)).find(event => event.event_id === said.event_id)!;
      assert.deepEqual([written.actor_id, (written.payload as { by: object }).by], [mcp.audit_actor_id ?? mcp.actor_id, own], Object.keys(forged)[0]);
    }

    // The channel and the session are read from the context: the assistant's session, a Coding Agent with none, an MCP client by its Runtime.
    const assistant: ActionCallContext = { actor_id: "assistant", audit_actor_id: "assistant:work-7", runtime_session_id: "asst-session-0001", audience: "agent", principal: { kind: "assistant" },
      project_id: r.project_id, permissions: ["goals:read", "goals:write"] };
    const coding: ActionCallContext = { actor_id: "agent:codex", audience: "agent", principal: { kind: "assistant" }, project_id: r.project_id, permissions: ["goals:read", "goals:write"] };
    const unnamed = { ...mcp, actor_id: "client-without-runtime", audit_actor_id: "client-without-runtime:s1" };
    const writers: Array<[string, ActionCallContext, object]> = [
      ["assistant", assistant, { channel: "assistant", runtime_id: null, session_id: "asst-session-0001" }],
      ["agent", coding, { channel: "agent", runtime_id: null, session_id: null }],
      ["mcp", mcp, { channel: "mcp", runtime_id: "claude-code", session_id: "identity-session-9" }],
      ["unnamed", unnamed, { channel: "mcp", runtime_id: null, session_id: "identity-session-9" }],
    ];
    for (const [name, caller, by] of writers) {
      const said = await r.actions.invoke(caller, goalsActions.acknowledge, r.input(goal_id, note.event_id, read_cursor, `by-${name}`)) as { event_id: string };
      const written = (await r.events(goal_id)).find(event => event.event_id === said.event_id)!;
      assert.deepEqual((written.payload as { by: object }).by, by, name);
      assert.equal(written.actor_id, caller.audit_actor_id ?? caller.actor_id, `${name}: the author is the caller's audit identity`);
    }
    // The real MCP server marks a Runtime without a stable session, and the action refuses it at dispatch.
  });
  const sessionless = await mcpRig("claude-code", null);
  await closeAfter(sessionless.close, async () => {
    const goal_id = "ACK-NOSESSION", note = await sessionless.person.invoke(goalsActions.create, { goal_id, title: "无会话", outcome: "x", idempotency_key: "create" })
      .then(() => sessionless.person.invoke(goalsActions.note, { goal_id, body: NOTE, idempotency_key: "note" }));
    await assert.rejects(sessionless.call("goals.events.acknowledge", { goal_id, event_id: note.event_id, treatment: "noted", note: SAID, read_cursor: note.observed_event_cursor, idempotency_key: "k" }),
      (error: unknown) => error instanceof ActionError && error.code === "kernel.runtime_identity_missing" && error.text_key === "workbench.kernel.error.session-required");
    assert.equal((await sessionless.person.invoke(goalsActions.events, { goal_id })).events.filter(event => operationOf(event as GoalWorkEventRecord) === "input_acknowledged").length, 0);
  });
});

test("RCPT-380: only an Agent or an MCP session may answer; a page, a workflow or a plugin may not, and another project's context is a scope mismatch", async () => {
  const plugin = goalsPlugin(), r = await hostRig("audience", plugin);
  await closeAfter(r.close, async () => {
    const goal_id = "ACK-AUDIENCE", note = await r.newGoal(goal_id), read_cursor = await r.cursor(goal_id);
    const mcp = mcpRuntimeCaller(r.project_id, "runtime:claude-code", "audience-session");
    const input = r.input(goal_id, note.event_id, read_cursor, "audience");
    const offered = async (caller: ActionCallContext) => (await r.actions.discover(caller)).some(view => view.capability_id === ack);
    for (const audience of ["agent", "mcp"] as const) assert.equal(await offered({ ...mcp, audience }), true, `${audience} is offered it`);
    // A plugin's call is the one its SDK makes, with the caller the Host issued it; the person and a workflow are told apart by audience alone.
    const fromPlugin = await r.pluginCaller(plugin, ["goals:read", "goals:write"]);
    for (const audience of ["plugin", "user", "workflow"] as const) {
      const caller = audience === "plugin" ? fromPlugin : { ...mcp, audience, permissions: ["goals:read", "goals:write"] };
      assert.equal(await offered(caller), false, `${audience} is not offered it`);
      await assert.rejects(r.actions.invoke(caller, goalsActions.acknowledge, input), { code: "actions.forbidden" }, `${audience} holding goals:write is still refused`);
    }
    await assert.rejects(r.actions.invoke({ ...mcp, permissions: ["goals:read"] }, goalsActions.acknowledge, input), { code: "actions.forbidden" });
    await assert.rejects(r.actions.invoke({ ...mcp, project_id: "foreign" }, goalsActions.acknowledge, input), { code: "actions.scope_mismatch" });
    assert.deepEqual(await r.acknowledged(goal_id), [], "nothing was written by any refusal");
    assert.deepEqual([goalsActions.acknowledge.action.audiences, goalsActions.acknowledge.action.plugin], [["agent", "mcp"], false]);
  });
});

test("RCPT-381: a call cancelled, revoked or disabled before its handler writes no record and no idempotency entry, and leaves a 「未执行」 row without the content", { timeout: 60_000 }, async () => {
  const r = await hostRig("refused");
  await closeAfter(r.close, async () => {
    const goal_id = "ACK-REFUSED", note = await r.newGoal(goal_id), read_cursor = await r.cursor(goal_id);
    const mcp = mcpRuntimeCaller(r.project_id, "runtime:claude-code", "refused-session");
    const input = r.input(goal_id, note.event_id, read_cursor, "refused-key");
    const stopped = new Error("cancelled by the person");
    const count = async () => (await r.events(goal_id)).length;
    const before = await count();
    await assert.rejects(r.actions.invoke({ ...mcp, signal: AbortSignal.abort(stopped) }, goalsActions.acknowledge, input), error => error === stopped);
    await assert.rejects(r.actions.invoke({ ...mcp, validate_authority: () => { throw new ActionError("actions.revoked", "授权已撤销", { text_key: "" }); } }, goalsActions.acknowledge, input), { code: "actions.revoked" });
    r.gate.availability = { available: false, code: "actions.plugin_disabled", reason: "Goals 已停用" };
    await assert.rejects(r.actions.invoke(mcp, goalsActions.acknowledge, input), { code: "actions.plugin_disabled" });
    r.gate.availability = { available: true };
    assert.equal(await count(), before, "no handler began: the timeline is as it was");

    const rows = r.host.callLog!.list(r.project_id).filter(row => row.capability_id === ack);
    assert.equal(rows.length, 3);
    assert.ok(rows.every(row => row.ok === false && row.refused === true && row.message === undefined), "each is a row marked 「未执行」 with no message");
    assert.deepEqual(rows.map(row => row.code).filter(Boolean), ["actions.plugin_disabled", "actions.revoked"]);
    const log = await readFile(join(r.home, "logs/action-calls.jsonl"), "utf8");
    assert.ok(!log.includes(SAID) && !log.includes(NOTE) && !log.includes("refused-key"), "the log has who, what and how it ended, not what was said");

    // Nothing was remembered under the key: the same call, now allowed, is a first call, not a replay.
    const first = await r.actions.invoke(mcp, goalsActions.acknowledge, input) as { replayed: boolean };
    assert.equal(first.replayed, false);
    assert.equal(await count(), before + 1);
  });
});

test("RCPT-382: the timeline says which session read what, how it will be handled and what it said; 「你的」 only for the person's own record; English on an English page", { timeout: 120_000 }, async () => {
  const r = await mcpRig("claude-code", "ack-sess-01234567");
  await closeAfter(r.close, async () => {
    const goal_id = "ACK-TIMELINE", note = await r.person.invoke(goalsActions.create, { goal_id, title: "时间线", outcome: "x", idempotency_key: "create" })
      .then(() => r.person.invoke(goalsActions.note, { goal_id, body: NOTE, idempotency_key: "note" }));
    const said = await r.call("goals.events.acknowledge", { goal_id, event_id: note.event_id, treatment: "later-step", note: SAID, read_cursor: note.observed_event_cursor, idempotency_key: "ack" });
    const record = await r.call("goals.events.read", { goal_id, event_id: said.event_id }) as GoalWorkEventRecord;
    const reference = (record.payload as { reference: { title: string } }).reference;

    const page = await r.person.invoke(goalsActions.historyItem, { goal_id, item_id: said.event_id });
    assert.ok(page, "the timeline opens the record");
    assert.equal(page.acknowledged_actor_kind, "user");
    assert.equal(page.acknowledgement_runtime_name, "Claude Code");
    const userResponse = withGoalLocale("zh", () => renderGoalHistory(page));
    const zh = (key: string) => withGoalLocale("zh", () => t.text(key));
    const acknowledgement = withGoalLocale("zh", () => t.text("goals.event-acknowledgement-body.who-read-what-title-cursor-cursor", {
      who: "Claude Code 会话 ack-sess", what: "你的笔记", cursor: note.observed_event_cursor, title: reference.title,
    }));
    assert.ok(userResponse.includes(acknowledgement), userResponse);
    for (const part of ["处理方式：留待后续步骤处理", SAID, zh("goals.event-acknowledgement-body.what-ai-says-itself-molis-has-not-checked"), `data-locate-event="${note.event_id}"`, zh("goals.event-acknowledgement-body.locate-record-answers")]) {
      assert.ok(userResponse.includes(part), `the card shows ${part}`);
    }

    // A note the person did not write is "this note", never "your note".
    const writer = mcpRuntimeCaller(r.project_id, "runtime:codex", "writer-session");
    const theirs = await r.actions.invoke(writer, goalsActions.note, { goal_id, body: "Codex 记下的一条", idempotency_key: "their-note" }) as { event_id: string; observed_event_cursor: number };
    const answered = await r.call("goals.events.acknowledge", { goal_id, event_id: theirs.event_id, treatment: "noted", note: SAID, read_cursor: theirs.observed_event_cursor, idempotency_key: "ack-theirs" });
    const second = await r.person.invoke(goalsActions.historyItem, { goal_id, item_id: answered.event_id });
    assert.ok(second);
    assert.equal(second.acknowledged_actor_kind, "runtime");
    const runtimeResponse = withGoalLocale("zh", () => renderGoalHistory(second));
    assert.ok(runtimeResponse.includes("已读这条笔记「"), runtimeResponse);
    assert.ok(!runtimeResponse.includes("你的"), "the person did not write it");

    // English: every phrase the card adds has an English form; only the person's and the session's own words stay as written.
    // The card reads from the exact registered Goals package.
    const english = (key: string) => withGoalLocale("en", () => t.text(key));
    const html = withGoalLocale("en", () => renderGoalHistory(page));
    assert.ok(html.includes(`read your note “${reference.title}” at record position ${note.observed_event_cursor}`), html);
    assert.ok(/Claude Code session ack-sess read/.test(html), html);
    assert.ok(html.includes("How it will be handled:") && html.includes(english("goals.event-acknowledgement-body.locate-record-answers")) && html.includes(english("goals.event-acknowledgement-body.what-ai-says-itself-molis-has-not-checked")), html);
    assert.notEqual(english("goals.event-acknowledgement-body.what-ai-says-itself-molis-has-not-checked"), zh("goals.event-acknowledgement-body.what-ai-says-itself-molis-has-not-checked"));
    // The meta line's type word is in the reader's language too (plugins-10), so the whole card is checked.
    const body = html.replaceAll(reference.title, "").replaceAll(SAID, "");
    assert.doesNotMatch(body, /\p{Script=Han}/u, "no Chinese is left around the person's words");
  });
});

// RCPT-383: the new action is a command that only an Agent or an MCP session may call (not a page, a workflow or an installed plugin), and
// it writes under goals:write; the three event reads stay open to the user, Agents, workflows and MCP.
test("RCPT-383: goals.events.acknowledge is a goals:write command for agent and mcp only, and the event reads keep their audiences", () => {
  const definition = goalsActions.acknowledge;
  assert.equal(definition.capability_id, "goals.events.acknowledge");
  assert.equal(definition.operation, "command");
  assert.deepEqual(definition.action.audiences, ["agent", "mcp"], "no user, workflow or plugin audience");
  assert.equal(definition.action.plugin, false);
  assert.deepEqual(definition.action.permissions, ["goals:write"]);
  for (const id of ["goals.events.list", "goals.events.latest", "goals.events.read"]) {
    const read = Object.values(goalsActions).filter(action => action.capability_id === id);
    assert.equal(read.length, 1, `${id} is declared once`);
    assert.deepEqual([...read[0]!.action.audiences].sort(), ["agent", "mcp", "user", "workflow"], id);
  }
});

test("BL-1017: when the rig's first close step throws, the web server and Host still close, the directory goes and that error is reported", { timeout: 120_000 }, async () => {
  const r = await mcpRig("claude-code", null);
  const closed: string[] = [], injected = new Error("BL-1017 injected MCP close failure");
  const closeMcp = r.mcp.close.bind(r.mcp), closeServed = r.served.close.bind(r.served), closeHost = r.host.close.bind(r.host);
  r.mcp.close = async () => { closed.push("MCP server"); await closeMcp(); throw injected; };
  r.served.close = async () => { closed.push("web server"); return closeServed(); };
  r.host.close = async () => { closed.push("Local Host"); return closeHost(); };
  await assert.rejects(r.close(), error => error === injected, "the first failure is reported as it is");
  assert.deepEqual(closed, ["MCP server", "web server", "Local Host"]);
  await assert.rejects(stat(r.directory), { code: "ENOENT" }, "the rig's directory is gone");
});

test("BL-1017: the test's own error stays first when cleanup also fails, and every later step still runs", async () => {
  const directory = await mkdtemp(join(tmpdir(), "goals-ack-cleanup-"));
  const ran: string[] = [], body = new Error("BL-1017 test failure"), shut = new Error("BL-1017 close failure");
  const close = (first?: { error: unknown }) => closeInOrder("probe", [["first", () => { ran.push("first"); throw shut; }], ["second", () => { ran.push("second"); }],
    ["temporary directory", () => rm(directory, { recursive: true, force: true })]], first);
  await assert.rejects(closeAfter(close, async () => { throw body; }), error =>
    error instanceof AggregateError && error.cause === body && error.errors[0] === body && error.errors[1] === shut && /test, first failed/.test(error.message));
  assert.deepEqual(ran, ["first", "second"]);
  await assert.rejects(stat(directory), { code: "ENOENT" });
  assert.equal(await closeAfter(async () => {}, async () => "kept"), "kept", "a passing body keeps its result");
});

// Decision 91: the heading of a record is the whole of what was said, never a cut of it (an acknowledgement's note stays within its schema).
const HEADINGS = [
  { name: "the 80th character is a two-unit one", said: "a".repeat(79) + "😀" + "尾".repeat(10), note: true, ack: true },
  { name: "300 two-unit characters", said: "😀".repeat(300), note: true, ack: true },
  { name: "short", said: "接口先做完", note: true, ack: true },
  { name: "multi-line, far beyond the old 80", said: `第一行 😀\n第二行\n${"长".repeat(5000)}`, note: true, ack: false },
];

test("RAC-1889 the heading of a note and of an acknowledgement is the whole of what was said", { timeout: 120_000 }, async t => {
  const r = await hostRig("heading");
  const mcp = mcpRuntimeCaller(r.project_id, "runtime:claude-code", "heading-session-1");
  await closeAfter(r.close, async () => {
    const goal_id = "ACK-HEADING", first = await r.newGoal(goal_id);
    const headingOf = async (event_id: string) => (await r.events(goal_id)).find(event => event.event_id === event_id)?.title;
    for (const [index, c] of HEADINGS.entries()) {
      if (c.note) await t.test(`note: ${c.name}`, async () => {
        const noted = await r.person.invoke(goalsActions.note, { goal_id, body: c.said, idempotency_key: `note-${index}` });
        assert.equal(await headingOf(noted.event_id), c.said);
      });
      if (c.ack) await t.test(`acknowledgement: ${c.name}`, async () => {
        const said = await r.actions.invoke(mcp, goalsActions.acknowledge, { ...r.input(goal_id, first.event_id, await r.cursor(goal_id), `ack-${index}`), note: c.said }) as { event_id: string };
        assert.equal(await headingOf(said.event_id), c.said);
      });
    }
  });
});

test("F-goals-09: agent-channel acknowledgement renders localized actor without leaking raw locale keys across zh/en/ja", () => {
  const escape = (value: unknown) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const record: GoalWorkEventRecord = {
    event_id: "gevt-agent-ack",
    project_id: "p1",
    goal_id: "G1",
    kind: "system",
    type: null,
    title: "Agent note ack",
    heading: null,
    actor_id: "agent:codex",
    actor_kind: "runtime",
    received_at: "2026-11-26T00:00:00.000Z",
    journal_seq: 5,
    config_version: 0,
    payload: {
      operation: "input_acknowledged",
      reference: { event_id: "gevt-note-1", category: "note", operation: "observation_note", title: "API first", journal_seq: 3 },
      treatment: "noted",
      note: "Handled in next step",
      read_cursor: 3,
      by: { channel: "agent", runtime_id: null, session_id: null },
    },
  };
  for (const locale of ["zh", "en", "ja"] as const) {
    const html = withGoalLocale(locale, () => renderWorkEventBody(record, t.text, escape, {}, { acknowledgedActorKind: "user", runtimeName: null }));
    assert.ok(!html.includes("goals.event-acknowledgement-body."), `${locale} must not leak raw locale key: ${html}`);
    assert.ok(html.includes("agent:codex"), `${locale} must include actor identity: ${html}`);
    if (locale === "en") {
      assert.doesNotMatch(html, /\p{Script=Han}/u, `en acknowledgement body must not leak Chinese: ${html}`);
    }
  }
});
