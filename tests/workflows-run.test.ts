import assert from "node:assert/strict";
import test from "node:test";
import { bindActionHandler, type ActionCallContext, type ActionDefinition, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { withTrustedDecision } from "@molis-ai/molis-work-kernel";
import { createActionDefinition, objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import { brokenValue, parseSteps, withFreshIds, workflowsActions as w, type RunView, type WorkflowsActionPorts } from "@molis-ai/molis-work-plugin-workflows";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { memoryWorkflowsStore, workflowChoices, workflowsTestService } from "./fixtures/workflows-actions.js";

test.after(installTextForTest({ locale: "zh", packs: [shippedPagePack("workflows", "zh"), shippedPagePack("workbench", "zh")] }));

const PROJECT = "project-1", TABLE = "9b1c2f0e-6a55-4a0e-9e53-2a7f7d0a5b11", POST = "0d3f8a52-1f0b-4c1c-8a51-7f7c9e1d2b33";
const person: ActionCallContext = { actor_id: "person", principal: { kind: "human", entry: "workbench" }, audience: "user", project_id: PROJECT, permissions: ["workflows:read", "workflows:write", "model:invoke"] };
const text = { type: "string" } as const;
const define = <I, O>(id: string, effect: "query" | "local_write" | "external_send", title: string, input_schema: object, output_schema: object) => createActionDefinition<I, O>(id, effect,
  { title, description: title, scope: "project", audiences: ["user", "agent", "workflow"], permissions: [], subject_kinds: ["row"], scheduling: "concurrent", input_schema: input_schema as never, output_schema: output_schema as never }) as ActionDefinition<I, O>;

/** Two plugins Workflows has never heard of: a table that can be read, and a letter box that sends. */
function world(options: { complete?: WorkflowsActionPorts["complete"]; send?: (letter: { to: string; subject: string; text: string }) => void } = {}) {
  const store = memoryWorkflowsStore(), sent: { to: string; subject: string; text: string }[] = [], filed: string[] = [];
  let rows = [{ name: "安", email: "an@example.com", seats: 2 }, { name: "Bo", email: "bo@example.com", seats: 1 }];
  const { service, settled } = workflowsTestService(store, PROJECT, () => person, { textModel: { available: true }, complete: options.complete
    ?? (async prompt => ({ text: "", validateResult() {}, value: { title: "周六提醒", text: `写好了：${JSON.stringify(prompt.materials).length > 10 ? "有材料" : "没材料"}` } })) });
  const query = define<{ session?: string }, { rows: typeof rows; left: number }>("table.rows.query", "query", "查场次", object({ session: text }, []),
    object({ rows: { type: "array", items: object({ name: text, email: text, seats: { type: "integer" } }) }, left: { type: "integer" } }));
  const file = define<{ title: string; note?: string }, { row: { id: string } }>("table.rows.add", "local_write", "加一行", object({ title: text, note: text }, ["title"]), object({ row: object({ id: text }) }));
  service.registerProvider({ provider: { provider_id: TABLE, plugin_id: TABLE, title: "报名表", kind: "plugin", project_id: PROJECT }, definitions: [query, file], handlers: [
    bindActionHandler(query, async () => ({ rows, left: 12 })), bindActionHandler(file, async input => { filed.push(input.title); return { row: { id: `row-${filed.length}` } }; })] });
  const send = define<{ to: string; subject: string; text: string }, { id: string }>("letters.send", "external_send", "发一封信", object({ to: text, subject: text, text }), object({ id: text }));
  service.registerProvider({ provider: { provider_id: POST, plugin_id: POST, title: "信箱", kind: "plugin", project_id: PROJECT }, definitions: [send], handlers: [
    bindActionHandler(send, async input => { options.send?.(input); sent.push(input); return { id: `letter-${sent.length}` }; })] });
  const call = <I, O>(action: ActionDefinition<I, O>, input: I, caller = person) => service.invoke(caller, action, input) as Promise<O>;
  /** What the platform does once the person has pressed Send on what they read (`decideProjectReview`): the one input they saw, once. */
  const press = (input: InferActionInput<(typeof w.send)["action"]["input_schema"] & never> | Record<string, unknown>) => {
    const entry = { source: "web" as const, message_ref: "press" }, caller = { ...person, user_action: entry };
    return withTrustedDecision({ actor_id: "person", project_id: PROJECT, entry, action: { capability_id: w.send.capability_id, provider_id: "738c293f-f4f6-4752-9526-2580d65c2ae4" }, input,
      attachExecution: () => undefined, assertCurrent: () => undefined, beforeEffect: async () => undefined } as never, () => service.invoke(caller, w.send, input)) as Promise<RunView>;
  };
  return { store, service, settled, call, press, sent, filed, setRows: (next: typeof rows) => { rows = next; } };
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
  await assert.rejects(s.call(w.send, agreed as never), "a call without the platform's proof of the person's decision is refused");
  await assert.rejects(s.service.invoke({ ...person, audience: "agent", principal: { kind: "assistant" } }, w.send, agreed), "an Agent cannot send it");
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
  const cut = (attempted: boolean) => { const run = s.store.startRun(s.store.get(workflow.workflow_id));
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
  assert.deepEqual(query.gives.map(value => [value.path, value.type]), [["rows", "list"], ["rows[].name", "list"], ["rows[].email", "list"], ["rows[].seats", "list"], ["left", "number"]]);
  assert.ok(abilities.every(one => one.available), "a send is offered: it asks at its own step");
});

const AI = (overrides = {}) => ({ step_id: WRITE, type: "ai", instructions: "写一段提醒", uses: [{ step: QUERY, path: "left" }], ...overrides });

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

test("a review waits for the person, and what they changed is what goes on", async () => {
  const s = world(), look = "step-look1";
  const { workflow } = await s.call(w.create, { title: "", steps: [steps[0]!, AI(), { step_id: look, type: "review", uses: [{ step: WRITE, path: "text" }] },
    { step_id: "step-file1", type: "ability", title: "加一行", group: "报名表", action: { capability_id: "table.rows.add", provider_id: TABLE }, input: { title: { step: look, path: "text" } } }] });
  const { run } = await s.call(w.start, { id: workflow.workflow_id });
  await s.settled();
  assert.deepEqual([(await s.call(w.run, { id: run.run_id })).run.state, s.filed], ["waiting", []]);
  await assert.rejects(s.service.invoke({ ...person, audience: "agent", principal: { kind: "assistant" } }, w.answer, { id: run.run_id, step: look, answer: "read" }), "an Agent does not answer for the person");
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
  assert.deepEqual(copy.map((_, index) => brokenValue(copy, index)), [undefined, undefined, undefined, undefined]);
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
