import "./fixtures/own-home.js";
import { frozenCompactionOf } from "./fixtures/compaction.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionService, compileActionSchema } from "@molis-ai/molis-work-kernel";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host/testing";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { LocalProjectDatabase, composeAgentHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import type { ActionCallContext, ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentHostCapabilities, type AgentRunView, type AgentSessionView, type AgentRuntimeAdapter, type AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { callerPlugin, startPlugin, withReaderRole } from "./fixtures/plugin-callers.js";

// BL-470, RAC-667: the nested objects of a run and a session view list the fields callers read, with their types. The action
// service checks every result against the view's schema, so a nested field of the wrong shape is refused, while a field the
// schema does not list (the runtime's own record) still passes.

const provider = { provider_id: "fe35184e-25e4-431f-b521-881725439ead", title: "Fixture", kind: "system" as const };
const caller: ActionCallContext = { actor_id: "alice", project_id: "project-one", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
/** The view's own contract, offered to the test's user caller instead of a plugin. */
const forUser = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, audiences: ["user"] } });
const readRun = forUser(agentHostCapabilities.readRun), readSession = forUser(agentHostCapabilities.readSession);

const run = (): AgentRunView => ({
  ref: { run_id: "run-1", session_id: "session-1" }, phase: "awaiting-input", started_at: "2026-10-25T10:00:00.000Z", ended_at: null,
  frozen: { role_id: "coder", execution: "operate", model_id: "model-a", budget: null, directory: { canonical_path: "/work", realpath_verified: true },
    prompts: [{ prompt_id: "base", hash: "h", layer: "base" }], skills: [], mcp_tools: [], host_tools: ["suggest-action"],
    text_materials: [{ material_id: "m1", source_version_uuid: "6ed74395-c4c5-4d26-97fa-3d0859780c39" }], model_context: { window_tokens: 200_000, prompt_includes_cache: true } },
  turns: [{ turn_id: "t1", kind: "user", text: "Fix it", at: null, sequence: 0, steer: { id: "i1", state: "read", key: "k1" } }],
  activity: [{ call_id: "c1", name: "read_file", target: "a.ts", state: "completed", summary: "Read a.ts", at: "2026-10-25T10:00:01.000Z", output: "…", output_truncated: false }],
  usage: { tokens: { input: 1200, output: 300, cached_input: 800 }, coverage: { input: "reported", output: "reported", cached_input: "reported", cache_creation: "unknown", cost_usd: "unknown" },
    context: { tokens: 1200, coverage: "reported" } },
  awaiting_input: [{ pending_id: "p1", pending_revision: 0, kind: "clarification", prompt: "Which file?", options: [{ value: "a", label: "a.ts" }], allows_free_text: true }],
  step_board: { taskboard_id: "board-one", plan: 1, version: 3, terminal: false, nodes: [{ id: "n1", state: "running", title: "Read",
    reports: [{ note: "Started", at_ms: 1, by: { kind: "handover", label: "改派" } }], owner: { kind: "subtask", label: "子任务「Read」", title: "Read", subagent_id: "s1" } }] },
  memory_recalled: { method: "pinned", injected: [{ memory_id: "mem-1", version: 1 }], omitted: [], unavailable: [], selected: [], retrievals: [], contexts: [] },
  turn_changes: [{ turn: 0, sequence: 1, at: null, files: [{ path: "a.ts", byte_length: 10, digest: "d", checkpoint_id: "cp1" }] }],
  retry_wait: { until: "2026-10-25T10:01:00.000Z", reason: "rate-limited", attempt: 2 }, surface_wait: { surface: "browser", for: "person" }, model_switch: { requested: "model-b" },
  offers: [{ offer_id: "o1", title: "加入计划", summary: "Adds one step", offered_at: "2026-10-25T10:00:02.000Z", action_digest: "x",
    reference: { capability_id: "todo.add", provider_id: "e09bb1cc-e709-492a-a1f8-b27ed89514c8" }, input: { title: "Read" }, missing: [{ field: "due", question: "When?" }] }],
});
const session = (latest: AgentRunView | null): AgentSessionView => ({
  owner: { project_id: "project-one", plugin_id: builtinPluginUuid("coding"), install_id: "coding", actor_id: "alice" }, session: { session_id: "session-1", runtime_id: "prologue" },
  title: "Fix it", runs: [{ run_id: "run-1", session_id: "session-1" }], latest_run: latest,
  queued_inputs: [{ input_id: "q1", text: "Also b.ts", source: "peer", left_by: { run_id: "run-0", applied: false } }],
});

function serviceAnswering(answer: () => unknown): { service: ActionService; settled: Array<{ ok: boolean; output_mismatch?: readonly string[] }> } {
  const settled: Array<{ ok: boolean; output_mismatch?: readonly string[] }> = [];
  const service = new ActionService(undefined, { settled: (_call, _described, outcome) => { settled.push(outcome); } });
  service.registerProvider({ provider, definitions: [readRun, readSession], handlers: [
    { ...readRun, handle: () => answer() as AgentRunView },
    { ...readSession, handle: () => answer() as AgentSessionView },
  ] });
  return { service, settled };
}
async function assertOutputMismatch(answer: () => unknown, definition: ActionDefinition, input: unknown, message: string): Promise<void> {
  const { service, settled } = serviceAnswering(answer);
  const value = await service.invoke(caller, definition, input);
  assert.deepEqual(value, answer(), `${message}: query answer handed over`);
  assert.ok((settled.at(-1)?.output_mismatch?.length ?? 0) > 0, `${message}: output_mismatch recorded`);
}
const ref = [{ session_id: "session-1", runtime_id: "prologue" }, { run_id: "run-1", session_id: "session-1" }] as const;

test("RAC-667 BL-470 a full run view and its session pass, fields the schema does not list included", async () => {
  const view = run();
  // The runtime's own record carries more than callers read; an open nested object lets it through.
  Object.assign(view.activity[0]!, { runtime_extra: { nested: true } });
  Object.assign(view.usage, { provider_receipt: "r-1" });
  assert.deepEqual(await serviceAnswering(() => view).service.invoke(caller, readRun, [...ref]), view);
  const whole = session(view);
  assert.deepEqual(await serviceAnswering(() => whole).service.invoke(caller, readSession, [ref[0]]), whole);
  assert.deepEqual(await serviceAnswering(() => session(null)).service.invoke(caller, readSession, [ref[0]]), session(null));
});

test("a step report keeps both the original note and its display facts on a run and on its session", async () => {
  const view = run();
  const node = view.step_board!.nodes[0]!;
  node.reports.push(
    { at_ms: 2, note: "taken on by subagent two", change: { kind: "handover", from: { kind: "session" }, to: { kind: "subtask", title: "two" }, cause: "delegated" } },
    { at_ms: 3, note: "Back to me", change: { kind: "handover", from: { kind: "subtask", title: "two" }, to: { kind: "person" }, cause: "other", note: "Back to me" } },
    { at_ms: 4, note: "Estimate cleared", change: { kind: "estimate", points: null } },
    { at_ms: 5, note: "Nearly done", change: { kind: "progress", percent: 99, note: "Nearly done" } },
  );
  const whole = session(view), runRead = serviceAnswering(() => view), sessionRead = serviceAnswering(() => whole);
  assert.deepEqual(await runRead.service.invoke(caller, readRun, [...ref]), view);
  assert.deepEqual(await sessionRead.service.invoke(caller, readSession, [ref[0]]), whole);
  for (const { settled } of [runRead, sessionRead]) {
    assert.equal(settled.length, 1);
    assert.deepEqual(settled[0]!.output_mismatch ?? [], []);
  }
});

test("RAC-667 BL-470 a nested field of the wrong shape is refused, in the run view and in the session's latest run", async () => {
  const broken: Array<[string, (view: AgentRunView) => void]> = [
    ["usage tokens are numbers", view => { (view.usage.tokens as { input: unknown }).input = "1200"; }],
    ["a turn's kind is one of four", view => { (view.turns[0] as { kind: string }).kind = "robot"; }],
    ["an activity's time is a string or null", view => { delete (view.activity[0] as { at?: unknown }).at; }],
    ["a question lists its options", view => { delete (view.awaiting_input[0] as { options?: unknown }).options; }],
    ["a step's holder has a label", view => { delete (view.step_board!.nodes[0]!.owner as { label?: string }).label; }],
    ["a report's author kind is one of five", view => { (view.step_board!.nodes[0]!.reports[0]!.by as { kind: string }).kind = "robot"; }],
    ["a handover has a recipient", view => { Object.assign(view.step_board!.nodes[0]!.reports[0]!, { change: { kind: "handover", from: { kind: "session" }, cause: "delegated" } }); }],
    ["a handover with a custom reason has the original note", view => { Object.assign(view.step_board!.nodes[0]!.reports[0]!, { change: { kind: "handover", from: { kind: "session" }, to: { kind: "person" }, cause: "other" } }); }],
    ["an estimate is positive or absent", view => { Object.assign(view.step_board!.nodes[0]!.reports[0]!, { change: { kind: "estimate", points: 0 } }); }],
    ["a progress report cannot claim completion", view => { Object.assign(view.step_board!.nodes[0]!.reports[0]!, { change: { kind: "progress", percent: 100 } }); }],
    ["a frozen prompt names its layer", view => { (view.frozen.prompts[0] as { layer: string }).layer = "elsewhere"; }],
    ["a frozen budget is an object or null", view => { (view.frozen as { budget: unknown }).budget = 5; }],
    ["a frozen execution is one of four", view => { (view.frozen as { execution: unknown }).execution = { mode: "runtime" }; }],
    ["an offer names its provider", view => { delete (view.offers![0]!.reference as { provider_id?: string }).provider_id; }],
    ["a written file has its digest", view => { delete (view.turn_changes![0]!.files[0] as { digest?: string }).digest; }],
    ["a wait for the page says for whom", view => { (view.surface_wait as unknown as { for: string }).for = "nobody"; }],
    ["a retry wait gives its reason", view => { (view.retry_wait as { reason: string }).reason = "bored"; }],
  ];
  for (const [rule, change] of broken) {
    const view = run(); change(view);
    await assertOutputMismatch(() => view, readRun, [...ref], rule);
    await assertOutputMismatch(() => session(view), readSession, [ref[0]], `${rule} (session)`);
  }
  const waiting = session(run());
  (waiting.queued_inputs![0] as { source: string }).source = "stranger";
  await assertOutputMismatch(() => waiting, readSession, [ref[0]], "a waiting input's source is one of three");
});

test("RAC-2922 real AgentHost registration accepts ordinary/fixed starts and refuses malformed sources before adapter.start; read/session/wait validate mixed frozen materials", async t => {
  const root = await mkdtemp(join(tmpdir(), "agent-material-schema-"));
  const localHost = new MolisWorkLocalHost({ completeText: null });
  const directory = { canonical_path: root, realpath_verified: true };
  const reference = molisWorkHostProjectReference({ databasePath: join(root, "project.db"), projectId: "project-one" });
  const composition = composeAgentHost({ prompts: declaredPrompts, localHost, workspaceFor: () => ({ ...directory, workspace_id: "work", display_name: "work" }) });
  const store = new LocalProjectDatabase(join(root, "plugins.sqlite"));
  t.after(async () => { composition.dispose(); await localHost.close(); store.close(); await rm(root, { recursive: true, force: true }); });
  const consumer = withReaderRole(callerPlugin("material-schema", {}));
  const starts: AgentStartRequest[] = [];
  const capabilities = emptyCapabilityMatrix();
  for (const name of Object.keys(capabilities) as Array<keyof typeof capabilities>) capabilities[name] = "supported";
  let whole = session(null), view = run();
  const runtime: AgentRuntimeAdapter = {
    descriptor: { runtime_id: "material-fixture", display_name: "Materials", provider_version: "1", capabilities },
    async health() { return { ok: true, status: "ready", message: "ready" }; },
    async createSession(request) {
      whole = { ...session(null), owner: { project_id: request.project_id, plugin_id: request.plugin_id, install_id: request.install_id, actor_id: request.actor_id },
        session: { runtime_id: "material-fixture", session_id: "session-1" }, runs: [] };
      return whole.session;
    },
    async start(request) {
      starts.push(structuredClone(request));
      view = run(); view.phase = "completed"; view.ended_at = view.started_at;
      view.frozen = { ...view.frozen, directory: request.directory, role_id: request.role_id, execution: request.role!.execution,
        host_tools: [...request.role!.host_tools],
        text_materials: (request.text_materials ?? []).map(({ text: _text, stands: _stands, ...metadata }) => metadata), ...(request.role!.reply_locale ? { reply_locale: request.role!.reply_locale } : {}), ...frozenCompactionOf(request.role) };
      whole.runs = [view.ref]; whole.latest_run = view;
      return { ref: view.ref, frozen: view.frozen };
    },
    async readSession() { return whole; }, async read() { return view; },
    observe(_ref, listener) { listener(view); return () => {}; }, async control() {},
    async readCommandOutput() { throw new Error("unused"); },
  };
  composition.agentHost.register(runtime);
  await startPlugin(localHost, reference, store, consumer, { actorId: "alice" });
  const actions = consumer.actions("project-one"), agent = agentHostCapabilities;
  const runtimeId = runtime.descriptor.runtime_id;
  const own = await actions.invoke(agent.createSession, [runtimeId, { title: "Materials" }]);
  const input = { session: own, directory, role_id: "reader", task: "Read the attached material" };
  const plain = { material_id: "ordinary", title: "Ordinary", text: "An ordinary note" };
  const fixed = { material_id: "fixed", title: "Fixed", text: "An immutable version", source_version_uuid: "6ed74395-c4c5-4d26-97fa-3d0859780c39" };
  assert.deepEqual([agent.startRun.capability_id, agent.readRun.capability_id, agent.readSession.capability_id, agent.waitRun.capability_id], ["agent.run.start", "agent.run.read", "agent.session.read", "agent.run.wait"]);
  for (const materials of [[plain], [fixed], [plain, fixed]]) {
    await actions.invoke(agent.startRun, [runtimeId, { ...input, text_materials: materials }]);
    assert.deepEqual(starts.at(-1)!.text_materials, materials.map(item => ({ ...item, stands: true })), "each legal shape actually reached adapter.start, marked as given by whoever started it");
  }
  const entered = starts.length;
  const invalid: object[] = [
    ...[null, 4, "", "7", "not-a-uuid", "00000000-0000-0000-0000-000000000000", "x".repeat(201), 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity]
      .map(source_version_uuid => ({ source_version_uuid })),
  ];
  for (const fields of invalid) {
    await assert.rejects(actions.invoke(agent.startRun, [runtimeId, { ...input, text_materials: [{ ...plain, ...fields }] }] as never), { code: "actions.input_invalid" });
    assert.equal(starts.length, entered, "the input boundary rejected the source before adapter.start");
  }
  const expected = [{ material_id: plain.material_id, title: plain.title }, { material_id: fixed.material_id, title: fixed.title, source_version_uuid: fixed.source_version_uuid }];
  const readAll = async () => [
    (await actions.invoke(agent.readRun, [own, view.ref])).frozen.text_materials,
    (await actions.invoke(agent.readSession, [own])).latest_run!.frozen.text_materials,
    (await actions.invoke(agent.waitRun, [own, view.ref, null, 0])).view.frozen.text_materials,
  ];
  for (const materials of await readAll()) assert.deepEqual(materials, expected);
  const readRunSchema = compileActionSchema(agent.readRun.action.output_schema!);
  const readSessionSchema = compileActionSchema(agent.readSession.action.output_schema!);
  const waitRunSchema = compileActionSchema(agent.waitRun.action.output_schema!);
  for (const fields of invalid) {
    view.frozen.text_materials = [{ material_id: "bad", ...fields }] as AgentRunView["frozen"]["text_materials"];
    const runResult = await actions.invoke(agent.readRun, [own, view.ref]);
    assert.equal(readRunSchema(runResult), false, "readRun output_schema still flags malformed frozen materials");
    const sessionResult = await actions.invoke(agent.readSession, [own]);
    assert.equal(readSessionSchema(sessionResult), false, "readSession output_schema still flags malformed frozen materials");
    const waitResult = await actions.invoke(agent.waitRun, [own, view.ref, null, 0]);
    assert.equal(waitRunSchema(waitResult), false, "waitRun output_schema still flags malformed frozen materials");
  }
});

test("F-cf-09 F-TEST-11 frozenOutput.reply_locale accepts ja and BCP-47 locale tags and rejects malformed tags", async () => {
  for (const locale of ["zh", "en", "ja", "ja-JP", "zh-Hans-CN", "en-US"]) {
    const view = run();
    view.frozen = { ...view.frozen, reply_locale: locale };
    const runRead = serviceAnswering(() => view);
    assert.deepEqual(await runRead.service.invoke(caller, readRun, [...ref]), view, locale);
    const whole = session(view), sessionRead = serviceAnswering(() => whole);
    assert.deepEqual(await sessionRead.service.invoke(caller, readSession, [ref[0]]), whole, `${locale} (session)`);
    for (const { settled } of [runRead, sessionRead]) {
      assert.equal(settled.length, 1);
      assert.equal(settled[0]!.ok, true);
      assert.deepEqual(settled[0]!.output_mismatch ?? [], [], locale);
    }
  }
  for (const badLocale of ["", "123", "ja_JP", "japanese", "zh-hans"]) {
    const view = run();
    (view.frozen as { reply_locale?: unknown }).reply_locale = badLocale;
    await assertOutputMismatch(() => view, readRun, [...ref], badLocale);
    await assertOutputMismatch(() => session(view), readSession, [ref[0]], badLocale);
  }
});

test("F-cf-08 prepareRewind output schema accepts reference and install_id; an answer missing reference is handed over as it is (decision 70)", async () => {
  const prepareRewind = forUser(agentHostCapabilities.prepareRewind);
  const validReview = {
    review_id: "rev-1",
    reference: {
      owner: { kind: "agent-review", project_id: "project-one", plugin_id: builtinPluginUuid("coding"), install_id: "coding" },
      id: "rev-1",
      version: "1",
    },
    run: null,
    operation: { kind: "rewind", checkpoint_id: "cp-1" },
    project_id: "project-one",
    plugin_id: builtinPluginUuid("coding"),
    install_id: "coding",
    kind: "rewind",
    document: { summary: "Rewind to checkpoint cp-1" },
    requested_at: "2026-10-25T10:00:00.000Z",
  };
  const service = new ActionService();
  let response: unknown = validReview;
  service.registerProvider({
    provider,
    definitions: [prepareRewind],
    handlers: [{ ...prepareRewind, handle: () => response as never }],
  });
  assert.deepEqual(await service.invoke(caller, prepareRewind, [ref[0], "cp-1", "role-1"]), validReview);
  const withoutInstallId = { ...validReview };
  delete (withoutInstallId as { install_id?: string }).install_id;
  response = withoutInstallId;
  assert.deepEqual(await service.invoke(caller, prepareRewind, [ref[0], "cp-1", "role-1"]), withoutInstallId);
  const missingReference = { ...validReview };
  delete (missingReference as { reference?: unknown }).reference;
  response = missingReference;
  // A command's result outside its declared shape is still its result (decision 70, D-34): handed over, noted in the call log.
  assert.deepEqual(await service.invoke(caller, prepareRewind, [ref[0], "cp-1", "role-1"]), missingReference);
});
