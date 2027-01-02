import { requestsOver } from "./fixtures/plugin-requests.js";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ActionError, bindActionHandler, defineSearchEntriesAction, type ActionCallContext, type ActionDefinition, type ActionReference, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionDirectory, PluginAgentStartInput, PluginAgentWork, PluginDatabase, PluginExecutionControl, PluginInvalidateTarget, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { characterRoleActions } from "@molis-ai/molis-work-contracts/modules/characters";
import { ActionService, assertActionInput, withTrustedDecision } from "@molis-ai/molis-work-kernel";
import { createActionDefinition, objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import { brokenValue, createWorkflowsPlugin, flatSteps, numberOf, parseSteps, passesTest, stepsBefore, withFreshIds, WORKFLOWS_DATABASE, WORKFLOWS_PLUGIN_ID, workflowsActions as w, workflowsManifest, type RunView, type WorkflowsActionPorts } from "@molis-ai/molis-work-plugin-workflows";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { agentsOf, memoryWorkflowsStore, workflowChoices, workflowsTestService } from "./fixtures/workflows-actions.js";

test.after(installTextForTest({ locale: "zh", packs: [shippedPagePack("workflows", "zh"), shippedPagePack("workbench", "zh")] }));

const PROJECT = "project-1", TABLE = "9b1c2f0e-6a55-4a0e-9e53-2a7f7d0a5b11", POST = "0d3f8a52-1f0b-4c1c-8a51-7f7c9e1d2b33";
const person: ActionCallContext = { actor_id: "person", principal: { kind: "human", entry: "workbench" }, audience: "user", project_id: PROJECT, permissions: ["workflows:read", "workflows:write", "model:invoke", "agent:run", ...characterRoleActions.content.action.permissions] };
const text = { type: "string" } as const;
const define = <I, O>(id: string, effect: "query" | "local_write" | "external_send", title: string, input_schema: object, output_schema: object) => createActionDefinition<I, O>(id, effect,
  { title, description: title, scope: "project", audiences: ["user", "agent", "workflow"], permissions: [], subject_kinds: ["row"], scheduling: "concurrent", input_schema: input_schema as never, output_schema: output_schema as never }) as ActionDefinition<I, O>;

/** Two plugins Workflows has never heard of: a table that can be read, and a letter box that sends. */
function world(options: { complete?: WorkflowsActionPorts["complete"]; send?: (letter: { to: string; subject: string; text: string }) => void | Promise<void> } = {}) {
  const store = memoryWorkflowsStore(), sent: { to: string; subject: string; text: string }[] = [], filed: string[] = [];
  let rows = [{ name: "安", email: "an@example.com", seats: 2 }, { name: "Bo", email: "bo@example.com", seats: 1 }];
  const { service, settled } = workflowsTestService(store, PROJECT, () => person, { textModel: { available: true }, complete: options.complete
    ?? (async prompt => ({ text: "", validateResult() {}, value: { title: "周六提醒", text: `写好了：${JSON.stringify(prompt.materials).length > 10 ? "有材料" : "没材料"}` } })) });
  const query = define<{ session?: string }, { rows: typeof rows; left: number }>("table.rows.query", "query", "查场次", object({ session: text }, []),
    object({ rows: { type: "array", items: { ...object({ name: text, email: text, seats: { type: "integer" }, state: { enum: ["held", "paid"] } }), required: ["name", "email", "seats"] } }, left: { type: "integer" } }));
  const file = define<{ title: string; note?: string }, { row: { id: string } }>("table.rows.add", "local_write", "加一行", object({ title: text, note: text }, ["title"]), object({ row: object({ id: text }) }));
  service.registerProvider({ provider: { provider_id: TABLE, plugin_id: TABLE, title: "报名表", kind: "plugin", project_id: PROJECT }, definitions: [query, file], handlers: [
    bindActionHandler(query, async () => ({ rows, left: 12 })), bindActionHandler(file, async input => { filed.push(input.title); return { row: { id: `row-${filed.length}` } }; })] });
  const send = define<{ to: string; subject: string; text: string }, { id: string }>("letters.send", "external_send", "发一封信", object({ to: text, subject: text, text }), object({ id: text }));
  const post = (definition: typeof send) => service.registerProvider({ provider: { provider_id: POST, plugin_id: POST, title: "信箱", kind: "plugin", project_id: PROJECT }, definitions: [definition], handlers: [
    bindActionHandler(definition, async input => { await options.send?.(input); sent.push(input); return { id: `letter-${sent.length}` }; })] });
  let withdraw = post(send);
  const call = <I, O>(action: ActionDefinition<I, O>, input: I, caller = person) => service.invoke(caller, action, input) as Promise<O>;
  /** What the platform does once the person has pressed Send on what they read (`decideProjectReview`): the one input they saw, once. */
  const press = (input: InferActionInput<(typeof w.send)["action"]["input_schema"] & never> | Record<string, unknown>) => {
    const entry = { source: "web" as const, message_ref: "press" }, caller = { ...person, user_action: entry };
    return withTrustedDecision({ actor_id: "person", project_id: PROJECT, entry, action: { capability_id: w.send.capability_id, provider_id: "738c293f-f4f6-4752-9526-2580d65c2ae4" }, input,
      attachExecution: () => undefined, assertCurrent: () => undefined, beforeEffect: async () => undefined } as never, () => service.invoke(caller as never, w.send, input)) as Promise<RunView>;
  };
  return { store, service, settled, call, press, sent, filed, turnSendInto: (effect: "destructive") => { withdraw(); withdraw = post({ ...send, action: { ...send.action, effect } }); }, setRows: (next: typeof rows) => { rows = next; } };
}

const QUERY = "step-query", WRITE = "step-write", SEND = "step-send1", JUDGE = "step-judge";
const steps = [
  { step_id: QUERY, type: "ability", title: "查场次", group: "报名表", action: { capability_id: "table.rows.query", provider_id: TABLE }, input: {} },
  { step_id: JUDGE, type: "judge", uses: [{ step: QUERY, path: "rows" }], test: { operator: "not_empty" } },
  { step_id: WRITE, type: "ai", instructions: "写一段提醒", uses: [{ step: QUERY, path: "left" }] },
  { step_id: SEND, type: "ability", title: "发一封信", group: "信箱", action: { capability_id: "letters.send", provider_id: POST },
    input: { to: { step: QUERY, path: "rows[].email" }, subject: { step: WRITE, path: "title" }, text: { text: [{ step: WRITE, path: "text" }, "（余位 ", { step: QUERY, path: "left" }, "）"] } } },
];
const stands = (view: RunView) => view.steps.map(step => step.state);

test("one press carries a run through every step to the send, where it waits with exactly what would go out", async () => {
  const s = world();
  const { workflow } = await s.call(w.create, { title: "快满时写提醒", steps });
  const { run } = await s.call(w.start, { id: workflow.workflow_id });
  await s.settled();
  const now = await s.call(w.run, { id: run.run_id });
  assert.deepEqual([now.run.state, stands(now)], ["waiting", ["done", "done", "done", "waiting"]]);
  assert.deepEqual(now.run.steps[3]!.send?.input, { to: "an@example.com, bo@example.com", subject: "周六提醒", text: "写好了：有材料（余位 12）" });
  assert.deepEqual(s.sent, [], "nothing left this computer");
});

test("S-irreversible-callers a workflow sends only what the person has just agreed to, once; nothing that runs by itself, and no other caller, sends", async () => {
  const s = world();
  const { workflow } = await s.call(w.create, { title: "", steps });
  const { run } = await s.call(w.start, { id: workflow.workflow_id });
  await s.settled();
  const send = (await s.call(w.run, { id: run.run_id })).run.steps[3]!.send!, agreed = { id: run.run_id, step: SEND, version: send.version, action: send.action, input: { ...send.input, text: "我改过的话" } };
  await assert.rejects(s.call(w.send, agreed as never), { code: "actions.forbidden" }, "a call without the platform's proof of the person's decision is refused");
  await assert.rejects(s.service.invoke({ ...person, audience: "agent", principal: { kind: "assistant" } }, w.send, agreed), { code: "actions.forbidden" }, "an Agent cannot send it");
  await assert.rejects(s.service.invoke({ ...person, audience: "workflow" }, { capability_id: "letters.send", provider_id: POST }, send.input), { code: "actions.person_required" });
  assert.deepEqual(s.sent, []);
  await s.press(agreed);
  await s.settled();
  assert.deepEqual(s.sent, [{ to: "an@example.com, bo@example.com", subject: "周六提醒", text: "我改过的话" }], "their own edits are what goes out");
  assert.equal((await s.call(w.run, { id: run.run_id })).run.state, "done");
  await assert.rejects(s.press(agreed), { code: "workflows.invalid" });
  assert.equal(s.sent.length, 1);
});

test("C-08 a send nobody confirmed is checked, never sent again by itself; trying again asks the person once more", async () => {
  let lost = true;
  const s = world({ send: () => { if (lost) throw new Error("connection reset"); } });
  const { workflow } = await s.call(w.create, { title: "", steps });
  const { run } = await s.call(w.start, { id: workflow.workflow_id });
  await s.settled();
  const send = (await s.call(w.run, { id: run.run_id })).run.steps[3]!.send!, letter = (version: number) => ({ id: run.run_id, step: SEND, version, action: send.action, input: send.input });
  assert.equal((await s.press(letter(send.version))).run.state, "checking");
  await assert.rejects(s.press(letter(send.version)), { code: "workflows.conflict" });
  lost = false;
  const again = await s.call(w.answer, { id: run.run_id, step: SEND, answer: "again" });
  assert.deepEqual([again.run.state, s.sent.length], ["waiting", 0], "again means asking again, not sending");
  await s.press(letter(again.run.steps[3]!.send!.version));
  assert.equal(s.sent.length, 1);
});

test("Starting a workflow checks the saved revision after discovering its steps", async t => {
  const s = world(), { workflow } = await s.call(w.create, { title: "Before", steps });
  const discover = s.service.discover.bind(s.service), seen = Promise.withResolvers<void>(), proceed = Promise.withResolvers<void>();
  t.mock.method(s.service, "discover", async (caller: ActionCallContext) => {
    seen.resolve();
    await proceed.promise;
    return discover(caller);
  });
  const id = workflow.workflow_id, request = s.call(w.start, { id });
  await seen.promise;
  s.store.update(id, { steps: [] });
  proceed.resolve();
  await assert.rejects(request, { code: "workflows.conflict", text_key: "workflows.error.definition-changed" });
  assert.equal((await s.call(w.runs, { id })).total, 0);
});

test("An incomplete comparison stays in the draft and never chooses a branch", async () => {
  const s = world();
  for (const compare of [{ operator: "at_least", than: " " }, { operator: "contains" }, { operator: "at_most", than: "NaN" }]) {
    const { workflow } = await s.call(w.create, { steps: [steps[0]!, { ...steps[1]!, test: compare }] });
    await assert.rejects(s.call(w.start, { id: workflow.workflow_id }), { code: "workflows.not_ready" });
    assert.equal((await s.call(w.runs, { id: workflow.workflow_id })).total, 0);
  }
  const atLeast = { operator: "at_least", than: "1" } as const;
  for (const value of [true, false, "Infinity", " ", null, {}, undefined]) assert.equal(passesTest(atLeast, value), false);
  for (const value of [1, "1", ["anything"]]) assert.equal(passesTest(atLeast, value), true);
  assert.equal(passesTest({ operator: "at_most", than: 0 }, []), true);
});

test("An invalid AI role or execution mode cannot default to an assistant writing step", async () => {
  const s = world();
  for (const bad of [{ how: "other" }, { role: "editor" }]) {
    await assert.rejects(s.call(w.create, { steps: [AI(bad)] }), { code: "workflows.invalid" });
  }
});

test("a judge step that finds nothing ends the run there: a result, not a failure", async () => {
  const s = world();
  s.setRows([]);
  const { workflow } = await s.call(w.create, { title: "", steps });
  const { run } = await s.call(w.start, { id: workflow.workflow_id });
  await s.settled();
  const now = await s.call(w.run, { id: run.run_id });
  assert.deepEqual([now.run.state, stands(now)], ["ended", ["done", "done", "skipped", "skipped"]]);
});

test("a run cut off while a step was changing something is to be checked, and one cut off before that is only tried again", async () => {
  const s = world();
  const add = { step_id: "step-file1", type: "ability", title: "加一行", group: "报名表", action: { capability_id: "table.rows.add", provider_id: TABLE }, input: { title: { value: "记一笔" } } };
  const { workflow } = await s.call(w.create, { title: "", steps: [steps[0]!, add] });
  const cut = (attempted: boolean) => { const run = s.store.beginRun(s.store.get(workflow.workflow_id));
    return s.store.saveRun(run, { ...run, steps: [{ ...run.steps[0]!, state: "done", output: {} }, { ...run.steps[1]!, state: "running", ...(attempted ? { attempted_at: "2026-12-22T00:00:00.000Z" } : {}) }] }).run_id; };
  const unsure = cut(true), early = cut(false);
  assert.equal((await s.call(w.run, { id: unsure })).run.state, "checking");
  assert.equal((await s.call(w.run, { id: early })).run.state, "held");
  await s.call(w.answer, { id: unsure, step: "step-file1", answer: "done" });
  await s.call(w.answer, { id: early, step: "step-file1", answer: "again" });
  await s.settled();
  assert.deepEqual(s.filed, ["记一笔"], "the unsure one was not done a second time");
  assert.deepEqual([(await s.call(w.run, { id: unsure })).run.state, (await s.call(w.run, { id: early })).run.state], ["done", "done"]);
});

test("a stopped run stays stopped, and what waited to be sent is not sent", async () => {
  const s = world();
  const { workflow } = await s.call(w.create, { title: "", steps });
  const { run } = await s.call(w.start, { id: workflow.workflow_id });
  await s.settled();
  const send = (await s.call(w.run, { id: run.run_id })).run.steps[3]!.send!;
  assert.equal((await s.call(w.stop, { id: run.run_id })).run.state, "stopped");
  await assert.rejects(s.press({ id: run.run_id, step: SEND, version: send.version, action: send.action, input: send.input }), { code: "workflows.invalid" });
  assert.deepEqual(s.sent, []);
});

test("any plugin's open action is an ability, with its blanks and what it hands on; a deletion and Workflows' own actions are not", async () => {
  const s = world();
  const abilities = await workflowChoices(cursor => s.call(w.abilities, { cursor }));
  assert.deepEqual(abilities.map(one => one.action.capability_id).sort(), ["letters.send", "table.rows.add", "table.rows.query"]);
  const query = abilities.find(one => one.action.capability_id === "table.rows.query")!;
  assert.deepEqual(query.gives.map(value => [value.path, value.type]), [["rows", "list"], ["rows[].name", "list"], ["rows[].email", "list"], ["rows[].seats", "list"], ["rows[].state", "list"], ["left", "number"]]);
  assert.deepEqual(query.lists[0]!.gives.filter(value => value.coded).map(value => value.path), ["item.state"], "a word only the plugin's code knows is told apart from what a person reads");
  assert.ok(abilities.every(one => one.available), "a send is offered: it asks at its own step");
});

const AI = (overrides = {}) => ({ step_id: WRITE, type: "ai", how: "write", instructions: "写一段提醒", uses: [{ step: QUERY, path: "left" }], ...overrides });

test("the things of the project are listed from each plugin's own search source, a page at a time, and one that lists none is refused", async () => {
  const s = world(), source = defineSearchEntriesAction("table.search.entries", [{ kind: "row", title: "报名", surface: TABLE, glyph: "database" }], "报名", []);
  const entry = (id: string) => ({ subject: { kind: "row", id }, revision: "1", title: `第 ${id} 条`, summary: "", updated_at: null, content: "context" as const, open: null });
  s.service.registerProvider({ provider: { provider_id: "table.search", plugin_id: TABLE, title: "报名表", kind: "plugin", project_id: PROJECT }, definitions: [source], handlers: [
    bindActionHandler(source, async ({ cursor }) => cursor ? { entries: [entry("2")], next_cursor: null } : { entries: [entry("1")], next_cursor: "next" })] });
  const { objects } = await s.call(w.abilities, {}), [table] = objects.filter(one => one.owner === TABLE);
  assert.deepEqual(table!.kinds, [{ kind: "row", title: "报名", glyph: "database" }]);
  const first = await s.call(w.objects, { source: table!.action });
  assert.deepEqual([first.items.map(one => one.subject.id), (await s.call(w.objects, { source: table!.action, cursor: first.next_cursor })).items.map(one => one.title)], [["1"], ["第 2 条"]]);
  await assert.rejects(s.call(w.objects, { source: { capability_id: "table.rows.query", provider_id: TABLE } }), { code: "workflows.unavailable" });
});

test("decision 91: what the person wrote and what a step hands on reach the model and the next step whole, however long", async () => {
  const long = "很长的要求。".repeat(60_000), asked: string[] = [];
  const s = world({ complete: async prompt => { asked.push(prompt.data); return { text: "", validateResult() {}, value: { title: "t", text: long } }; } });
  const { workflow } = await s.call(w.create, { title: "", steps: [steps[0]!, AI({ instructions: long }), { step_id: "step-file1", type: "ability", title: "加一行", group: "报名表",
    action: { capability_id: "table.rows.add", provider_id: TABLE }, input: { title: { text: ["前", { step: WRITE, path: "text" }, "后"] } } }] });
  await s.call(w.start, { id: workflow.workflow_id });
  await s.settled();
  assert.equal(JSON.parse(asked[0]!).instructions, long);
  assert.equal(s.filed[0], `前${long}后`);
});

test("a step that could not be done holds the run where it stands, keeps what came before, and goes on from there", async () => {
  let down = true;
  const s = world({ complete: async () => { if (down) throw Object.assign(new Error("no answer"), { code: "plugin.model_failed", kind: "upstream" }); return { text: "", validateResult() {}, value: { title: "t", text: "写好了" } }; } });
  const { workflow } = await s.call(w.create, { title: "", steps: [steps[0]!, AI()] }), { run } = await s.call(w.start, { id: workflow.workflow_id });
  await s.settled();
  const held = await s.call(w.run, { id: run.run_id });
  assert.deepEqual([held.run.state, stands(held), !!held.run.steps[1]!.problem], ["held", ["done", "failed"], true]);
  down = false;
  await s.call(w.answer, { id: run.run_id, step: WRITE, answer: "again" });
  await s.settled();
  const done = await s.call(w.run, { id: run.run_id });
  assert.deepEqual([done.run.state, done.run.steps[0]!.ended_at], ["done", held.run.steps[0]!.ended_at], "the first step was not done again");
});

test("a paid answer that did not keep the asked shape is kept whole and marked", async () => {
  const s = world({ complete: async () => ({ text: "模型说的原话", json_invalid: true, truncated: true, validateResult() {} }) });
  const { workflow } = await s.call(w.create, { title: "", steps: [steps[0]!, AI()] }), { run } = await s.call(w.start, { id: workflow.workflow_id });
  await s.settled();
  const step = (await s.call(w.run, { id: run.run_id })).run.steps[1]!;
  assert.deepEqual([step.output, step.flags], [{ title: "", text: "模型说的原话" }, { json_invalid: true, truncated: true }]);
});

/** The platform's own actions a step can reach: the person's roles, and conversations handed to them. */
function platform(s: ReturnType<typeof world>) {
  const works: { id: string; input: PluginAgentStartInput; state: PluginAgentWork["state"]; reply: string | null }[] = [], stopped: string[] = [];
  const role = { ...characterRoleActions.content };
  agentsOf(s.service, {
    start: async input => { const had = works.find(one => one.input.request_id === input.request_id); if (had) return { id: had.id };
      works.push({ id: `work-${works.length + 1}`, input, state: "running", reply: null }); return { id: works.at(-1)!.id }; },
    read: async id => { const { state, reply } = works.find(one => one.id === id)!; return { state, reply, open: { surface: "assistant", id: `conversation-${id}` } }; },
    stop: async id => { stopped.push(id); } });
  s.service.registerProvider({ provider: { provider_id: "system.characters", title: "角色", kind: "system" }, definitions: [role], handlers: [
    bindActionHandler(role, async () => ({ instructions: "说话短，不催人。", host_tools: null, action_tools: null, skills: [], mcp: [] }) as never)] });
  return { works, stopped };
}
const until = async (ready: () => Promise<boolean>) => { while (!await ready()) await new Promise(resolve => setTimeout(resolve, 20)); };

test("a step written as a role takes that role's way of working, and hands on each piece asked for by name", async () => {
  const asked: Record<string, unknown>[] = [], place = { id: "part_place", title: "地点" };
  const s = world({ complete: async (prompt, { output }) => { asked.push(JSON.parse(prompt.data), output.schema as Record<string, unknown>); return { text: "", validateResult() {}, value: { title: "提醒", text: "正文", part_place: "东门" } }; } });
  platform(s);
  const { workflow } = await s.call(w.create, { title: "", steps: [steps[0]!, AI({ role: { ref: { kind: "personal", character_id: "editor" }, title: "编辑" }, parts: [place] }),
    { step_id: "step-file1", type: "ability", title: "加一行", group: "报名表", action: { capability_id: "table.rows.add", provider_id: TABLE }, input: { title: { step: WRITE, path: "part_place" } } }] });
  await s.call(w.start, { id: workflow.workflow_id });
  await s.settled();
  assert.deepEqual(asked[0], { instructions: "写一段提醒", role: { name: "编辑", way_of_working: "说话短，不催人。" } });
  assert.deepEqual((asked[1] as { required: string[] }).required, ["title", "text", "part_place"]);
  assert.deepEqual(s.filed, ["东门"]);
});

test("G-10 a step can work as a role a plugin brings, named by its plugin and its own id", async () => {
  const asked: Record<string, unknown>[] = [], ref = { kind: "plugin", plugin_id: "2a4f6f0e-6f5e-4c22-9d7e-0f3f5a1f9b10", role_id: "reviewer" } as const;
  const s = world({ complete: async prompt => { asked.push(JSON.parse(prompt.data)); return { text: "", validateResult() {}, value: { title: "提醒", text: "正文" } }; } });
  platform(s);
  const { workflow } = await s.call(w.create, { title: "", steps: [steps[0]!, AI({ role: { ref, title: "审稿人" } })] });
  assert.deepEqual((workflow.steps[1] as { role?: unknown }).role, { ref, title: "审稿人" });
  await s.call(w.start, { id: workflow.workflow_id });
  await s.settled();
  assert.deepEqual(asked[0]!.role, { name: "审稿人", way_of_working: "说话短，不催人。" });
});

test("a step done with tools is one conversation of that role: the run waits when it waits, and goes on with what it answers", async () => {
  const s = world(), { works } = platform(s);
  const { workflow } = await s.call(w.create, { title: "", steps: [steps[0]!, AI({ how: "work", role: { ref: { kind: "personal", character_id: "editor" }, title: "编辑" } }),
    { step_id: "step-file1", type: "ability", title: "加一行", group: "报名表", action: { capability_id: "table.rows.add", provider_id: TABLE }, input: { title: { step: WRITE, path: "text" } } }] });
  const { run } = await s.call(w.start, { id: workflow.workflow_id }), state = async () => (await s.call(w.run, { id: run.run_id })).run.state;
  await until(async () => works.length === 1);
  assert.deepEqual([works[0]!.input.task, works[0]!.input.role, works[0]!.input.materials], ["写一段提醒", { kind: "personal", character_id: "editor" }, [{ title: "报名表 · 查场次", text: "12" }]]);
  works[0]!.state = "waiting";
  await until(async () => await state() === "waiting");
  Object.assign(works[0]!, { state: "succeeded", reply: "办好了" });
  await s.settled();
  assert.deepEqual([await state(), s.filed, works.length], ["done", ["办好了"], 1]);
  assert.deepEqual((await s.call(w.run, { id: run.run_id })).run.steps[1]!.open, { surface: "assistant", id: "conversation-work-1" }, "and where the person opens it stays with the step");
});

test("stopping a run stops the conversation doing its step; work lost from sight is followed on, not handed over twice", async () => {
  const s = world(), { works, stopped } = platform(s);
  const { workflow } = await s.call(w.create, { title: "", steps: [AI({ how: "work", uses: [] })] });
  const { run } = await s.call(w.start, { id: workflow.workflow_id });
  await until(async () => !!(await s.call(w.run, { id: run.run_id })).run.steps[0]!.conversation);
  await s.call(w.stop, { id: run.run_id });
  await s.settled();
  assert.deepEqual([stopped, (await s.call(w.run, { id: run.run_id })).run.state], [["work-1"], "stopped"]);
  // The Home closed while a conversation waited on the person: nothing follows it until they say so.
  const lost = s.store.beginRun(s.store.get(workflow.workflow_id));
  s.store.saveRun(lost, { ...lost, state: "waiting", steps: [{ ...lost.steps[0]!, state: "waiting", conversation: "work-1" }] });
  assert.equal((await s.call(w.run, { id: lost.run_id })).run.state, "held");
  Object.assign(works[0]!, { state: "succeeded", reply: "接上了" });
  await s.call(w.answer, { id: lost.run_id, step: WRITE, answer: "again" });
  await s.settled();
  assert.deepEqual([(await s.call(w.run, { id: lost.run_id })).run.steps[0]!.output, works.length], [{ text: "接上了" }, 1]);
});

test("undoing a step takes back once what it did; two presses send one, and an answer nobody heard asks before sending again", async () => {
  const s = world(), taken: string[] = [];
  let hold: Promise<void> | undefined, fail = false;
  const back = define<{ id: string }, { ok: boolean }>("ledger.rows.remove", "local_write", "拿掉", object({ id: text }), object({ ok: { type: "boolean" } }));
  const put = define<{ title: string }, { id: string }>("ledger.rows.put", "local_write", "记一行", object({ title: text }), object({ id: text }));
  const reversible = { ...put, action: { ...put.action, undo: { capability_id: back.capability_id, input: { id: "id" } } } } as unknown as typeof put;
  s.service.registerProvider({ provider: { provider_id: "ledger", title: "账本", kind: "system" }, definitions: [reversible, back], handlers: [
    bindActionHandler(reversible, async () => ({ id: "row-1" })),
    bindActionHandler(back, async ({ id }) => { await hold; if (fail) throw new Error("no answer"); taken.push(id); return { ok: true }; })] });
  const { workflow } = await s.call(w.create, { title: "", steps: [{ step_id: "step-put1", type: "ability", title: "记一行", group: "账本", action: { capability_id: put.capability_id, provider_id: "ledger" }, input: { title: { value: "一笔" } } }] });
  const ran = async () => { const { run } = await s.call(w.start, { id: workflow.workflow_id }); await s.settled(); return run.run_id; };
  const first = await ran(), go = Promise.withResolvers<void>();
  hold = go.promise;
  const presses = [s.call(w.undoStep, { id: first, step: "step-put1" }), s.call(w.undoStep, { id: first, step: "step-put1" })];
  await Promise.race(presses.map(press => press.catch(() => undefined)));
  go.resolve();
  const settled = await Promise.allSettled(presses);
  assert.deepEqual([settled.map(one => one.status).sort(), taken], [["fulfilled", "rejected"], ["row-1"]]);
  assert.ok((await s.call(w.run, { id: first })).run.steps[0]!.undone_at);

  const second = await ran();
  fail = true;
  await assert.rejects(s.call(w.undoStep, { id: second, step: "step-put1" }), /no answer/u);
  fail = false;
  await assert.rejects(s.call(w.undoStep, { id: second, step: "step-put1" }), { code: "workflows.uncertain" });
  assert.equal(taken.length, 1, "it is not sent again by itself");
  assert.ok((await s.call(w.undoStep, { id: second, step: "step-put1", again: true })).run.steps[0]!.undone_at);
});

test("a review waits for the person, and what they changed is what goes on", async () => {
  const s = world(), look = "step-look1";
  const { workflow } = await s.call(w.create, { title: "", steps: [steps[0]!, AI(), { step_id: look, type: "review", uses: [{ step: WRITE, path: "text" }] },
    { step_id: "step-file1", type: "ability", title: "加一行", group: "报名表", action: { capability_id: "table.rows.add", provider_id: TABLE }, input: { title: { step: look, path: "text" } } }] });
  const { run } = await s.call(w.start, { id: workflow.workflow_id });
  await s.settled();
  assert.deepEqual([(await s.call(w.run, { id: run.run_id })).run.state, s.filed], ["waiting", []]);
  await assert.rejects(s.service.invoke({ ...person, audience: "agent", principal: { kind: "assistant" } }, w.answer, { id: run.run_id, step: look, answer: "read" }), { code: "actions.forbidden" }, "an Agent does not answer for the person");
  await s.call(w.answer, { id: run.run_id, step: look, answer: "read", text: "我改好的" });
  await s.settled();
  assert.deepEqual(s.filed, ["我改好的"]);
});

test("stopping while the model writes keeps the answer from going anywhere", async () => {
  let answer!: () => void;
  const writing = new Promise<void>(resolve => { answer = resolve; });
  const s = world({ complete: async () => { await writing; return { text: "", validateResult() {}, value: { title: "t", text: "晚到的" } }; } });
  const { workflow } = await s.call(w.create, { title: "", steps: [steps[0]!, AI(), { step_id: "step-file1", type: "ability", title: "加一行", group: "报名表",
    action: { capability_id: "table.rows.add", provider_id: TABLE }, input: { title: { step: WRITE, path: "text" } } }] });
  const { run } = await s.call(w.start, { id: workflow.workflow_id });
  await new Promise(resolve => setImmediate(resolve));
  await s.call(w.stop, { id: run.run_id });
  answer();
  await s.settled();
  const now = await s.call(w.run, { id: run.run_id });
  assert.deepEqual([now.run.state, stands(now), s.filed], ["stopped", ["done", "skipped", "skipped"], []]);
});

test("a workflow opened again from a fixed version has steps of its own that still read each other", () => {
  const copy = withFreshIds(parseSteps(steps)), ids = copy.map(step => step.step_id);
  assert.ok(ids.every(id => !steps.some(step => step.step_id === id)));
  assert.deepEqual(copy.map(step => brokenValue(copy, step)), [undefined, undefined, undefined, undefined]);
});

test("a draft saves unfinished; starting it says which step lacks what", async () => {
  const s = world();
  const moved = [steps[3]!, steps[0]!, steps[2]!];
  const { workflow } = await s.call(w.create, { title: "", steps: moved });
  const { gaps } = await s.call(w.get, { id: workflow.workflow_id });
  assert.deepEqual(Object.keys(gaps), [SEND], "the send reads results that now come after it");
  await assert.rejects(s.call(w.start, { id: workflow.workflow_id }), { code: "workflows.not_ready" });
  assert.equal((await s.call(w.runs, { id: workflow.workflow_id })).total, 0);
});

test("a step says in this plugin's own words why it stands still, and trying work with tools again after it failed opens a new conversation", async () => {
  const s = world(), works: string[] = [], problem = { owner: "workbench", key: "common.error.model-auth" };
  agentsOf(s.service, { start: async () => { works.push("work"); return { id: `work-${works.length}` }; }, read: async () => works.length === 1 ? { state: "failed", reply: null, problem } : { state: "succeeded", reply: "办好了" } });
  const { workflow } = await s.call(w.create, { title: "", steps: [{ step_id: "step-work1", type: "ai", how: "work", instructions: "核对名单", uses: [] }] }), { run } = await s.call(w.start, { id: workflow.workflow_id });
  await s.settled();
  const failed = (await s.call(w.run, { id: run.run_id })).run.steps[0]!;
  assert.deepEqual([failed.state, failed.problem, failed.because], ["failed", { owner: "738c293f-f4f6-4752-9526-2580d65c2ae4", key: "workflows.work.failed" }, problem]);
  await s.call(w.answer, { id: run.run_id, step: "step-work1", answer: "again" });
  await s.settled();
  assert.deepEqual([(await s.call(w.run, { id: run.run_id })).run.steps[0]!.output, (await s.call(w.run, { id: run.run_id })).run.steps[0]!.because, works.length], [{ text: "办好了" }, undefined, 2]);
});

test("while a send is on its way another window is not asked about it and cannot send it again; an action that became a deletion does not run from the card", async () => {
  const leave = Promise.withResolvers<void>(), s = world({ send: () => leave.promise });
  const only = [{ ...steps[3]!, input: { to: { value: "an@example.com" }, subject: { value: "提醒" }, text: { value: "周六见" } } }], { workflow } = await s.call(w.create, { title: "", steps: only });
  const waits = async () => { const { run } = await s.call(w.start, { id: workflow.workflow_id }); await s.settled(); const send = (await s.call(w.run, { id: run.run_id })).run.steps[0]!.send!; return { id: run.run_id, step: SEND, version: send.version, action: send.action, input: send.input }; };
  const agreed = await waits(), going = s.press(agreed);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await s.call(w.run, { id: agreed.id })).run.state, "running");
  await assert.rejects(s.call(w.answer, { id: agreed.id, step: SEND, answer: "again" }), { code: "workflows.conflict" });
  await assert.rejects(s.press(agreed), { code: "workflows.conflict" });
  leave.resolve();
  assert.equal((await going).run.state, "done");
  assert.equal(s.sent.length, 1);

  const next = await waits();
  s.turnSendInto("destructive");
  await assert.rejects(s.press(next), { code: "workflows.unavailable" });
  assert.equal(s.sent.length, 1, "nothing was deleted");
});

test("what was accepted, or may have been done, is looked at by the person and not started again; what was done to an earlier step meanwhile is kept", async () => {
  const s = world(), started: string[] = [];
  let state: () => string = () => "running", late = false, undone = 0;
  const release = Promise.withResolvers<void>();
  const job = createActionDefinition<{ title: string }, { id: string }>("export.start", "local_write", { title: "导出", description: "导出", scope: "project", audiences: ["user", "agent", "workflow"], permissions: [], subject_kinds: ["row"], scheduling: "concurrent",
    input_schema: object({ title: text }), output_schema: object({ id: text }), background_job: { status: { capability_id: "export.status" }, id: "id", input: "id", state: "state", done: ["done"], failed: ["failed"] } } as never) as ActionDefinition<{ title: string }, { id: string }>;
  const status = define<{ id: string }, { state: string }>("export.status", "query", "看导出", object({ id: text }), object({ state: text }));
  const back = define<{ id: string }, { ok: boolean }>("export.row.remove", "local_write", "拿掉", object({ id: text }), object({ ok: { type: "boolean" } }));
  const put = define<{ title: string }, { id: string }>("export.row.put", "local_write", "记一行", object({ title: text }), object({ id: text })), slow = define<{ title: string }, { id: string }>("export.slow", "local_write", "慢慢做", object({ title: text }), object({ id: text }));
  const reversible = { ...put, action: { ...put.action, undo: { capability_id: back.capability_id, input: { id: "id" } } } } as unknown as typeof put;
  s.service.registerProvider({ provider: { provider_id: "export", title: "导出", kind: "system" }, definitions: [job, status, reversible, back, slow], handlers: [
    bindActionHandler(job, async input => { started.push(input.title); return { id: "job-1" }; }), bindActionHandler(status, async () => ({ state: state() })),
    bindActionHandler(reversible, async () => ({ id: "row-1" })), bindActionHandler(back, async () => { undone++; return { ok: true }; }),
    bindActionHandler(slow, async () => { await release.promise; if (late) throw new ActionError("actions.outcome_unknown", "no answer", { text_key: "common.error.conflict" }); return { id: "slow-1" }; })] });
  const on = (step_id: string, action: { capability_id: string }) => ({ step_id, type: "ability", title: "一步", group: "导出", action: { capability_id: action.capability_id, provider_id: "export" }, input: { title: { value: "一份" } } });
  const start = async (...list: object[]) => (await s.call(w.start, { id: (await s.call(w.create, { title: "", steps: list as never })).workflow.workflow_id })).run.run_id;
  const at = async (id: string, index: number) => (await s.call(w.run, { id })).run.steps[index]!;

  state = () => { throw new Error("offline"); };
  const accepted = await start(on("step-job1", job));
  await s.settled();
  assert.deepEqual([(await at(accepted, 0)).state, started.length], ["checking", 1], "the export was accepted; asking about it failed");
  state = () => "failed";
  const refused = await start(on("step-job1", job));
  await s.settled();
  assert.equal((await at(refused, 0)).state, "failed", "its owner says it failed, so it can be tried again");

  const run = await start(on("step-put1", put), on("step-slow", slow));
  while ((await at(run, 1)).state !== "running") await new Promise(resolve => setImmediate(resolve));
  await s.call(w.undoStep, { id: run, step: "step-put1" });
  release.resolve();
  await s.settled();
  assert.deepEqual([undone, !!(await at(run, 0)).undone_at, (await at(run, 1)).state, (await at(run, 1)).output], [1, true, "done", { id: "slow-1" }]);
  late = true;
  const unknown = await start(on("step-slow", slow));
  await s.settled();
  assert.equal((await at(unknown, 0)).state, "checking");
});


const FILE = (step_id: string, title: string, input: object = { title: { value: title } }) => ({ step_id, type: "ability", title: "加一行", group: "报名表", action: { capability_id: "table.rows.add", provider_id: TABLE }, input });
/** Few seats left: write and file it. Otherwise: only file a note. Then, whichever it was, file that it is done. */
const forked = (extra: object = {}) => [steps[0]!, { step_id: JUDGE, type: "judge", uses: [{ step: QUERY, path: "left" }], test: { operator: "at_most", than: 20 }, paths: [
  { path_id: "path-few-1", when: ["yes"], steps: [steps[2]!, FILE("step-few-1", "", { title: { step: WRITE, path: "title" } })] }, { path_id: "path-many1", when: ["no"], steps: [FILE("step-many1", "还很空")] }], ...extra }, FILE("step-last1", "理完了")];

test("a judge step sends the run down the path its answer is on; the other path is left out and the steps below go on", async () => {
  const s = world(), { workflow } = await s.call(w.create, { title: "", steps: forked() });
  const run = async (id = workflow.workflow_id) => { const { run } = await s.call(w.start, { id }); await s.settled(); return s.call(w.run, { id: run.run_id }); };
  const few = await run();
  assert.deepEqual([few.run.state, stands(few), s.filed], ["done", ["done", "done", "done", "done", "skipped", "done"], ["周六提醒", "理完了"]]);
  assert.deepEqual(few.run.steps[1]!.verdict, { passed: true, choice: "yes", path: "path-few-1" });
  s.filed.length = 0;
  const other = forked(), judge = other[1] as { test: { than: number } };
  judge.test.than = 3;
  const many = await run((await s.call(w.create, { title: "", steps: other })).workflow.workflow_id);
  assert.deepEqual([many.run.state, stands(many), s.filed], ["done", ["done", "done", "skipped", "skipped", "done", "done"], ["还很空", "理完了"]]);
});

test("an answer on no path ends the run; asked to show it first, the run waits for the person and then ends without doing the rest", async () => {
  const s = world(), alone = (extra: object) => { const all = forked(extra), judge = all[1] as { paths: object[] }; judge.paths = [judge.paths[1]!]; return all; };
  const start = async (list: object[]) => { const { workflow } = await s.call(w.create, { title: "", steps: list as never }), { run } = await s.call(w.start, { id: workflow.workflow_id }); await s.settled(); return s.call(w.run, { id: run.run_id }); };
  const ended = await start(alone({}));
  assert.deepEqual([ended.run.state, stands(ended)], ["ended", ["done", "done", "skipped", "skipped"]]);
  const shown = await start(alone({ otherwise: "show" }));
  assert.deepEqual([shown.run.state, stands(shown), shown.run.steps[1]!.verdict], ["waiting", ["done", "waiting", "queued", "queued"], { passed: false, choice: "yes" }]);
  await assert.rejects(s.service.invoke({ ...person, audience: "agent", principal: { kind: "assistant" } }, w.answer, { id: shown.run.run_id, step: JUDGE, answer: "read" }), { code: "actions.forbidden" });
  const seen = await s.call(w.answer, { id: shown.run.run_id, step: JUDGE, answer: "read" });
  await s.settled();
  assert.deepEqual([seen.run.state, stands(seen), s.filed], ["ended", ["done", "done", "skipped", "skipped"], []]);
});

test("a send on a path waits for the person like any other, and stopping there leaves the rest undone", async () => {
  const s = world(), list = forked(), judge = list[1] as { paths: { steps: object[] }[] };
  judge.paths[0]!.steps = [steps[2]!, steps[3]!];
  const { workflow } = await s.call(w.create, { title: "", steps: list as never }), { run } = await s.call(w.start, { id: workflow.workflow_id });
  await s.settled();
  const waits = await s.call(w.run, { id: run.run_id });
  assert.deepEqual([waits.run.state, stands(waits), s.sent], ["waiting", ["done", "done", "done", "waiting", "skipped", "queued"], []]);
  const { send } = waits.run.steps[3]!;
  await s.press({ id: run.run_id, step: SEND, version: send!.version, action: send!.action, input: send!.input });
  await s.settled();
  assert.deepEqual([s.sent.length, s.filed, (await s.call(w.run, { id: run.run_id })).run.state], [1, ["理完了"], "done"], "the run goes on below the path");
  const again = await s.call(w.start, { id: workflow.workflow_id });
  await s.settled();
  assert.deepEqual(stands(await s.call(w.stop, { id: again.run.run_id })), ["done", "done", "done", "skipped", "skipped", "skipped"]);
});

test("a step reads what surely ran before it: never what is inside a path, unless it is on that path too", async () => {
  const tree = parseSteps(forked()), at = (id: string) => stepsBefore(tree, id)!.map(step => step.step_id);
  assert.deepEqual([at("step-few-1"), at("step-many1"), at("step-last1")], [[QUERY, JUDGE, WRITE], [QUERY, JUDGE], [QUERY, JUDGE]]);
  assert.deepEqual(flatSteps(tree).map(step => numberOf(tree, step.step_id)), ["1", "2", "2.1", "2.2", "2.3", "3"]);
  const s = world(), reads = (title: object) => { const list = forked(); list[2] = FILE("step-last1", "", { title }); return list; };
  const { workflow } = await s.call(w.create, { title: "", steps: reads({ step: WRITE, path: "title" }) as never });
  const gaps = (await s.call(w.get, { id: workflow.workflow_id })).gaps;
  assert.deepEqual(gaps, { "step-last1": "引用的结果位于某个分支内部，执行时不一定会经过该分支，请改选其他结果。" });
  const across = parseSteps(forked({ paths: [{ path_id: "path-few-1", when: ["yes"], steps: [FILE("step-few-1", "", { title: { step: WRITE, path: "title" } })] }, { path_id: "path-many1", when: ["no"], steps: [steps[2]!] }] }));
  assert.equal(brokenValue(across, flatSteps(across)[2]!)?.why, "apart", "moving it up would not bring it onto this path");
  await assert.rejects(s.call(w.start, { id: workflow.workflow_id }), { code: "workflows.not_ready" });
  const copy = withFreshIds(tree), ids = flatSteps(copy);
  assert.deepEqual([ids.map(step => brokenValue(copy, step)), ids.some(one => flatSteps(tree).some(old => old.step_id === one.step_id))], [ids.map(() => undefined), false]);
});

const RULE = { capability_id: "rules.worth", provider_id: "rules" }, RULED = { test: undefined, rule: { ...RULE, title: "值不值得" } };
/** A judgment rule that answers what the test says; `gives` publishes it with these choices, in place of what it gave before. */
function ruled(s: ReturnType<typeof world>) {
  let answer: { status: string; data: { choice: string | null } } = { status: "ok", data: { choice: "值得" } }, withdraw = () => {};
  const gives = (...choices: string[]) => {
    withdraw();
    const made = define<{ content: string }, typeof answer>(RULE.capability_id, "local_write", "值不值得", object({ content: text }), { type: "object", properties: { status: text, data: { type: "object", properties: { choice: { enum: [...choices, null] } } } } });
    const definition = { ...made, action: { ...made.action, kind: "judgment" as const } };
    withdraw = s.service.registerProvider({ provider: { provider_id: RULE.provider_id, title: "规则", kind: "system" }, definitions: [definition], handlers: [bindActionHandler(definition, async () => answer)] });
  };
  gives("值得", "不值得");
  return { gives, says: (choice: string | null, status = "ok") => { answer = { status, data: { choice } }; } };
}
const byRule = (extra: object = {}) => { const list = forked({ ...RULED, ...extra }), judge = list[1] as { paths: { when: string[] }[] }; judge.paths[0]!.when = ["值得"]; judge.paths[1]!.when = ["不值得"]; return list; };

test("a rule sends the run down the path of its answer, and takes none when it is not sure of it", async () => {
  const s = world(), rule = ruled(s), start = async (list: object[]) => { const { workflow } = await s.call(w.create, { title: "", steps: list as never }), { run } = await s.call(w.start, { id: workflow.workflow_id }); await s.settled(); return s.call(w.run, { id: run.run_id }); };
  assert.deepEqual([(await start(byRule())).run.state, s.filed.splice(0)], ["done", ["周六提醒", "理完了"]]);
  rule.says("不值得");
  assert.deepEqual([(await start(byRule())).run.state, s.filed.splice(0)], ["done", ["还很空", "理完了"]]);
  rule.says("值得", "needs_review");
  const unsure = await start(byRule()), shown = await start(byRule({ otherwise: "show" }));
  assert.deepEqual([unsure.run.state, unsure.run.steps[1]!.verdict], ["ended", { passed: false, choice: "值得", needs_review: true }]);
  assert.deepEqual([shown.run.state, stands(shown), s.filed], ["waiting", ["done", "waiting", "queued", "queued", "queued", "queued"], []], "nothing on a path is done on a guess");
});

test("an answer its rule no longer gives is named under the step, and the run does not start until it is chosen again", async () => {
  const s = world(), rule = ruled(s), { workflow } = await s.call(w.create, { title: "", steps: byRule() as never }), gaps = async () => (await s.call(w.get, { id: workflow.workflow_id })).gaps;
  assert.deepEqual(await gaps(), {});
  rule.gives("很值得", "不值得");
  assert.deepEqual(await gaps(), { [JUDGE]: "规则中已不再包含「值得」，请重新选择。" });
  await assert.rejects(s.call(w.start, { id: workflow.workflow_id }), { code: "workflows.not_ready" });
  const { workflow: plain } = await s.call(w.create, { title: "", steps: [steps[0]!, { step_id: JUDGE, type: "judge", uses: [{ step: QUERY, path: "left" }], rule: RULED.rule, pass: ["值得"] }] as never });
  assert.deepEqual(Object.keys((await s.call(w.get, { id: plain.workflow_id })).gaps), [JUDGE], "the same where it only goes on or ends");
});

test("a judge step inside a path that has no way on ends the whole run, and a step that failed on a path is tried again and the run goes on below", async () => {
  let fails = true;
  const s = world({ complete: async () => { if (fails) throw new Error("no answer"); return { text: "", validateResult() {}, value: { title: "周六提醒", text: "写好了" } }; } });
  const list = forked(), judge = list[1] as { paths: { steps: object[] }[] };
  judge.paths[0]!.steps.push({ step_id: "step-inner", type: "judge", uses: [{ step: WRITE, path: "text" }], test: { operator: "contains", than: "周日" }, paths: [{ path_id: "path-inner", when: ["yes"], steps: [FILE("step-deep1", "周日")] }] });
  const { workflow } = await s.call(w.create, { title: "", steps: list as never }), { run } = await s.call(w.start, { id: workflow.workflow_id });
  await s.settled();
  const failed = await s.call(w.run, { id: run.run_id });
  assert.deepEqual(stands(failed), ["done", "done", failed.run.steps[2]!.state, "queued", "queued", "queued", "skipped", "queued"]);
  assert.ok(["held", "failed"].includes(failed.run.steps[2]!.state));
  fails = false;
  await s.call(w.answer, { id: run.run_id, step: WRITE, answer: "again" });
  await s.settled();
  const now = await s.call(w.run, { id: run.run_id });
  assert.deepEqual([now.run.state, stands(now), s.filed], ["ended", ["done", "done", "done", "done", "done", "skipped", "skipped", "skipped"], ["周六提醒"]], "what the path did before stays done");
});

test("the steps on a path are found by where an action is used and by search, like any other", async () => {
  const s = world(), { workflow } = await s.call(w.create, { title: "理报名", steps: forked() as never });
  const { usages } = await s.call(w.usages, { action: { capability_id: "table.rows.add", provider_id: TABLE } });
  assert.deepEqual(usages.map(one => one.usage_id), ["step-few-1", "step-many1", "step-last1"].map(id => `${workflow.workflow_id}:${id}`));
  assert.ok(JSON.stringify(await s.call(w.subject, { subject_id: workflow.workflow_id } as never)).includes("写一段提醒"), "what AI is asked on a path is part of what search reads");
});

test("a saved path is refused when it cannot mean anything, and kept when it is only unfinished", async () => {
  const s = world(), create = (paths: object[], extra: object = {}) => s.call(w.create, { title: "", steps: forked({ paths, ...extra }) as never }), path = (when: string[], steps: object[] = []) => ({ when, steps });
  for (const paths of [[path(["yes"]), path(["yes"])], [path(["maybe"])], [{ when: ["yes"], steps: "none" }], [path(["yes"], [FILE("step-last1", "同一个编号")])], []]) await assert.rejects(create(paths), { code: "workflows.invalid" });
  const rule = { capability_id: "rules.worth", provider_id: "rules", title: "值不值得" };
  await assert.rejects(create([path(["值得"])], { test: undefined, rule, pass: ["值得"] }), { code: "workflows.invalid" }, "answers go on, or each has its path, not both");
  await assert.rejects(create(undefined as never, { otherwise: "show" }), { code: "workflows.invalid" }, "without paths it only goes on or ends, as its sentence says");
  const { workflow } = await create([path([]), path(["no"])]);
  assert.deepEqual(Object.keys((await s.call(w.get, { id: workflow.workflow_id })).gaps), [JUDGE], "a path nobody chose an answer for keeps the run from starting");
});

/** Runs the real `createWorkflowsPlugin()` start wiring against an in-memory partition database and captures `services.ui.invalidate` calls. */
async function pluginWorld(options: { send?: () => void | Promise<void>; undo?: (onEnter: () => void) => void | Promise<void>; writeFail?: () => boolean } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec(WORKFLOWS_DATABASE.schema);
  const invalidated: (PluginInvalidateTarget | undefined)[] = [];
  const running = new Set<Promise<unknown>>();
  let revoked = false;
  const service = new ActionService(undefined, { pluginPermits: () => true });
  const nested = (control: PluginExecutionControl): ActionCallContext => ({ ...person, ...(control.signal ? { signal: control.signal } : {}), audience: "workflow",
    delegated_by: WORKFLOWS_PLUGIN_ID, delegated_audience: person.audience, delegated_from_person: true });
  const database: PluginDatabase = {
    requests: requestsOver(db),
    get: (sql, params = []) => (db.prepare(sql).get(...params) as Record<string, string | number | null> | undefined) ?? null,
    all: (sql, params = []) => db.prepare(sql).all(...params) as Record<string, string | number | null>[],
    async transaction(run, writeOptions) {
      if (revoked) throw new ActionError("actions.forbidden", "Caller revoked", { text_key: "common.error.forbidden" });
      await writeOptions?.before?.();
      db.exec("BEGIN");
      try {
        const result = run({
          get: (sql, params = []) => (db.prepare(sql).get(...params) as Record<string, string | number | null> | undefined) ?? null,
          all: (sql, params = []) => db.prepare(sql).all(...params) as Record<string, string | number | null>[],
          run: (sql, params = []) => db.prepare(sql).run(...params),
          savepoint() { throw new Error("unused"); },
          requests: requestsOver(db),
        });
        db.exec("COMMIT");
        return result;
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    },
  };
  const directory: PluginActionDirectory = {
    discover: async () => service.discover(nested({ beforeEffect: async () => undefined } as PluginExecutionControl)),
    discoverOne: async (reference: ActionReference) => (await service.discover(nested({ beforeEffect: async () => undefined } as PluginExecutionControl)))
      .find(row => row.capability_id === reference.capability_id && (!reference.provider_id || row.provider.provider_id === reference.provider_id)),
    invoke: <O = unknown>(reference: ActionReference, input: unknown, control?: PluginExecutionControl) =>
      service.invoke(nested(control ?? ({ beforeEffect: async () => undefined } as PluginExecutionControl)), reference, input) as Promise<O>,
    check: async (reference: ActionReference, input: unknown) => {
      const view = (await service.discover(nested({ beforeEffect: async () => undefined } as PluginExecutionControl))).find(row => row.capability_id === reference.capability_id && (!reference.provider_id || row.provider.provider_id === reference.provider_id));
      if (!view) throw new ActionError("actions.dependency_missing", "Action unavailable", { text_key: "common.error.unavailable" });
      assertActionInput(view.action.input_schema, input);
    },
  };
  const services: NonNullable<PluginStartContext["services"]> = {
    database,
    actions: { directory, availability: () => ({ available: false, code: "actions.unavailable", reason: "unused" }), discoverOne: async () => undefined, discover: async () => [],
      invoke: async () => { throw new Error("unused"); }, invokeQuery: async () => { throw new Error("unused"); } },
    ui: { register() {}, unregister() {}, invalidate(target) { invalidated.push(target); } },
    background: {
      keep() {},
      async start(work: (control: PluginExecutionControl) => Promise<unknown>, { signal }: { signal?: AbortSignal } = {}) {
        const control: PluginExecutionControl = { ...(signal ? { signal } : {}), beforeEffect: async () => { signal?.throwIfAborted(); }, assert_authority_current: () => signal?.throwIfAborted() };
        const result = Promise.resolve().then(() => work(control));
        running.add(result); void result.finally(() => running.delete(result)).catch(() => undefined);
        return { result, cancel: () => undefined };
      },
    } as never,
    fixedVersions: {} as never, agents: {} as never,
    model: {
      availability: () => ({ available: true }),
      complete: async () => {
        if (options.writeFail?.()) throw Object.assign(new Error("model failed"), { code: "plugin.model_failed", kind: "upstream" });
        return { text: "", validateResult() {}, value: { title: "周六提醒", text: "正文" } };
      },
    } as never,
  };
  const started = await createWorkflowsPlugin().start({
    install_id: "wf-inv-test", installation_generation: "1", plugin_id: WORKFLOWS_PLUGIN_ID, provider_id: WORKFLOWS_PLUGIN_ID,
    deployment: "local", grants: workflowsManifest.permissions.map(p => p.permission), project_id: PROJECT, services, requireGrant() {},
  });
  service.registerProvider({ provider: { provider_id: WORKFLOWS_PLUGIN_ID, plugin_id: WORKFLOWS_PLUGIN_ID, title: workflowsManifest.name, kind: "plugin", project_id: PROJECT },
    definitions: workflowsManifest.actions!, handlers: started.actions! });

  const back = define<{ id: string }, { ok: boolean }>("ledger.rows.remove", "local_write", "拿掉", object({ id: text }), object({ ok: { type: "boolean" } }));
  const put = define<{ title: string }, { id: string }>("ledger.rows.put", "local_write", "记一行", object({ title: text }), object({ id: text }));
  const reversible = { ...put, action: { ...put.action, undo: { capability_id: back.capability_id, input: { id: "id" } } } } as unknown as typeof put;
  const send = define<{ to: string; text: string }, { id: string }>("letters.send", "external_send", "发一封信", object({ to: text, text }), object({ id: text }));
  const read = define<Record<string, never>, { left: number }>("table.rows.query", "query", "查场次", object({}, []), object({ left: { type: "integer" } }));
  let undoInFlightCount = -1;
  service.registerProvider({ provider: { provider_id: "ledger", title: "账本", kind: "system" }, definitions: [reversible, back, send, read], handlers: [
    bindActionHandler(reversible, async () => ({ id: "row-1" })),
    bindActionHandler(back, async () => { await options.undo?.(() => { undoInFlightCount = invalidated.length; }); return { ok: true }; }),
    bindActionHandler(send, async () => { await options.send?.(); return { id: "letter-1" }; }),
    bindActionHandler(read, async () => ({ left: 12 })),
  ] });

  const call = <I, O>(action: ActionDefinition<I, O>, input: I, caller = person) => service.invoke(caller, action, input) as Promise<O>;
  const press = (input: Record<string, unknown>) => {
    const entry = { source: "web" as const, message_ref: "press" }, caller = { ...person, user_action: entry };
    return withTrustedDecision({ actor_id: "person", project_id: PROJECT, entry, action: { capability_id: w.send.capability_id, provider_id: WORKFLOWS_PLUGIN_ID }, input,
      attachExecution: () => undefined, assertCurrent: () => undefined, beforeEffect: async () => undefined } as never, () => service.invoke(caller as never, w.send, input)) as Promise<RunView>;
  };
  const settled = async () => { while (running.size) await Promise.allSettled([...running]); };
  return { call, press, settled, invalidated, close: () => db.close(), setRevoked: (next: boolean) => { revoked = next; }, undoInFlightCount: () => undoInFlightCount };
}

test("P1-9 undoStep, stop and terminal/non-running answer declare invalidates:['self'] and fire ui.invalidate for the run's workflow", async t => {
  for (const action of [w.start, w.answer, w.stop, w.undoStep]) {
    assert.deepEqual(action.action.invalidates, ["self"], `${action.capability_id} declares invalidates: ["self"]`);
  }

  let sendFails = false, undoFails = false, modelFails = false;
  const s = await pluginWorld({
    send: () => { if (sendFails) throw new Error("connection lost"); },
    undo: onEnter => { onEnter(); if (undoFails) throw new Error("owner stopped answering"); },
    writeFail: () => modelFails,
  });
  t.after(() => s.close());
  const targetOf = (id: string) => ({ topics: ["self"], subjects: [{ kind: "workflow", id }] });

  // 1. undoStep: fires ui.invalidate right after persisting undo_sent_at (even when invoke fails) AND again after persisting undone_at.
  const putStep = { step_id: "step-put1", type: "ability", title: "记一行", group: "账本", action: { capability_id: "ledger.rows.put", provider_id: "ledger" }, input: { title: { value: "一笔" } } };
  const { workflow: undoFlow } = await s.call(w.create, { title: "可撤销", steps: [putStep] });
  const { run: undoRun1 } = await s.call(w.start, { id: undoFlow.workflow_id });
  await s.settled();

  // Refused before writing (caller revoked): nothing is written or invalidated.
  s.invalidated.length = 0;
  s.setRevoked(true);
  await assert.rejects(s.call(w.undoStep, { id: undoRun1.run_id, step: "step-put1" }), { code: "actions.forbidden" });
  s.setRevoked(false);
  assert.deepEqual(s.invalidated, [], "revoked undoStep announces nothing");

  // Sent and failed: undo_sent_at persisted and ui.invalidate fired for the workflow.
  undoFails = true;
  await assert.rejects(s.call(w.undoStep, { id: undoRun1.run_id, step: "step-put1" }), /owner stopped answering/u);
  assert.ok((await s.call(w.run, { id: undoRun1.run_id })).run.steps[0]!.undo_sent_at, "failed undo keeps undo_sent_at mark");
  assert.deepEqual(s.invalidated, [targetOf(undoFlow.workflow_id)], "failed undo notifies open pages of undo_sent_at");

  // Retry succeeds with again:true: ui.invalidate fires once before reach.invoke (after undo_sent_at) and once after undone_at.
  undoFails = false;
  s.invalidated.length = 0;
  const undone = await s.call(w.undoStep, { id: undoRun1.run_id, step: "step-put1", again: true });
  assert.ok(undone.run.steps[0]!.undone_at);
  assert.equal(s.undoInFlightCount(), 1, "ui.invalidate already fired right after persisting undo_sent_at before invoke completed");
  assert.deepEqual(s.invalidated, [targetOf(undoFlow.workflow_id), targetOf(undoFlow.workflow_id)], "succeeded undo notifies after undo_sent_at and again after undone_at");

  // 2. stop (halt): fires ui.invalidate even for waiting, checking and held runs (not running carryOn).
  const sendStep = { step_id: "step-send1", type: "ability", title: "发一封信", group: "账本", action: { capability_id: "letters.send", provider_id: "ledger" }, input: { to: { value: "a@b.c" }, text: { value: "hi" } } };
  const { workflow: sendFlow } = await s.call(w.create, { title: "停下通知", steps: [sendStep] });

  // 2a. waiting run -> stop
  const { run: waitingRun } = await s.call(w.start, { id: sendFlow.workflow_id });
  await s.settled();
  assert.equal((await s.call(w.run, { id: waitingRun.run_id })).run.state, "waiting");
  s.invalidated.length = 0;
  assert.equal((await s.call(w.stop, { id: waitingRun.run_id })).run.state, "stopped");
  assert.deepEqual(s.invalidated, [targetOf(sendFlow.workflow_id)], "stop on waiting run notifies open pages");

  // 2b. checking run -> stop
  const { run: checkingRun } = await s.call(w.start, { id: sendFlow.workflow_id });
  await s.settled();
  const pendingSend = (await s.call(w.run, { id: checkingRun.run_id })).run.steps[0]!.send!;
  sendFails = true;
  assert.equal((await s.press({ id: checkingRun.run_id, step: "step-send1", version: pendingSend.version, action: pendingSend.action, input: pendingSend.input })).run.state, "checking");
  sendFails = false;
  s.invalidated.length = 0;
  assert.equal((await s.call(w.stop, { id: checkingRun.run_id })).run.state, "stopped");
  assert.deepEqual(s.invalidated, [targetOf(sendFlow.workflow_id)], "stop on checking run notifies open pages");

  // 2c. held run -> stop
  const { workflow: heldFlow } = await s.call(w.create, { title: "失败停下", steps: [{ step_id: "step-write", type: "ai", how: "write", instructions: "写一段", uses: [] }] });
  modelFails = true;
  const { run: heldRun } = await s.call(w.start, { id: heldFlow.workflow_id });
  await s.settled();
  modelFails = false;
  assert.equal((await s.call(w.run, { id: heldRun.run_id })).run.state, "held");
  s.invalidated.length = 0;
  assert.equal((await s.call(w.stop, { id: heldRun.run_id })).run.state, "stopped");
  assert.deepEqual(s.invalidated, [targetOf(heldFlow.workflow_id)], "stop on held run notifies open pages");

  // 3. answer ending in a non-running state (skipping carryOn): fires ui.invalidate for all three shapes.
  // 3a. Terminal review -> done
  const readStep = { step_id: "step-read1", type: "ability", title: "查场次", group: "账本", action: { capability_id: "table.rows.query", provider_id: "ledger" }, input: {} };
  const { workflow: reviewFlow } = await s.call(w.create, { title: "终态审阅", steps: [readStep, { step_id: "step-rev-1", type: "review", uses: [{ step: "step-read1", path: "left" }] }] });
  const { run: reviewRun } = await s.call(w.start, { id: reviewFlow.workflow_id });
  await s.settled();
  assert.equal((await s.call(w.run, { id: reviewRun.run_id })).run.state, "waiting");
  s.invalidated.length = 0;
  const reviewDone = await s.call(w.answer, { id: reviewRun.run_id, step: "step-rev-1", answer: "read", text: "确认无误" });
  await s.settled();
  assert.equal(reviewDone.run.state, "done");
  assert.deepEqual(s.invalidated, [targetOf(reviewFlow.workflow_id)], "terminal review answer notifies open pages");

  // 3b. Terminal judge (otherwise: "show") -> ended
  const { workflow: judgeFlow } = await s.call(w.create, { title: "终态判断", steps: [readStep, {
    step_id: "step-jud-1", type: "judge", uses: [{ step: "step-read1", path: "left" }], test: { operator: "at_most", than: 20 }, otherwise: "show",
    paths: [{ path_id: "path-no-01", when: ["no"], steps: [putStep] }],
  }] as never });
  const { run: judgeRun } = await s.call(w.start, { id: judgeFlow.workflow_id });
  await s.settled();
  assert.equal((await s.call(w.run, { id: judgeRun.run_id })).run.state, "waiting");
  s.invalidated.length = 0;
  const judgeEnded = await s.call(w.answer, { id: judgeRun.run_id, step: "step-jud-1", answer: "read" });
  await s.settled();
  assert.equal(judgeEnded.run.state, "ended");
  assert.deepEqual(s.invalidated, [targetOf(judgeFlow.workflow_id)], "terminal judge answer notifies open pages");

  // 3c. Failed-send (checking) -> waiting via answer: "again"
  const { run: retrySendRun } = await s.call(w.start, { id: sendFlow.workflow_id });
  await s.settled();
  const toSend = (await s.call(w.run, { id: retrySendRun.run_id })).run.steps[0]!.send!;
  sendFails = true;
  assert.equal((await s.press({ id: retrySendRun.run_id, step: "step-send1", version: toSend.version, action: toSend.action, input: toSend.input })).run.state, "checking");
  sendFails = false;
  s.invalidated.length = 0;
  const backToWaiting = await s.call(w.answer, { id: retrySendRun.run_id, step: "step-send1", answer: "again" });
  await s.settled();
  assert.equal(backToWaiting.run.state, "waiting");
  assert.deepEqual(s.invalidated, [targetOf(sendFlow.workflow_id)], "failed-send retry back to waiting notifies open pages");
});
