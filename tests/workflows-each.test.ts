import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, bindActionHandler, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { withTrustedDecision } from "@molis-ai/molis-work-kernel";
import { createActionDefinition, objectSchema as object, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import { parseSteps, workflowsActions as w, WORKFLOWS_PLUGIN_ID, type RunView, type WorkflowsActionPorts } from "@molis-ai/molis-work-plugin-workflows";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { memoryWorkflowsStore, workflowsTestService } from "./fixtures/workflows-actions.js";

test.after(installTextForTest({ locale: "zh", packs: [shippedPagePack("workflows", "zh"), shippedPagePack("workbench", "zh")] }));

const PROJECT = "project-1", FORM = "9b1c2f0e-6a55-4a0e-9e53-2a7f7d0a5b11", POST = "0d3f8a52-1f0b-4c1c-8a51-7f7c9e1d2b33";
const person: ActionCallContext = { actor_id: "person", principal: { kind: "human", entry: "workbench" }, audience: "user", project_id: PROJECT, permissions: ["workflows:read", "workflows:write", "model:invoke"], source: { entry: "workbench", person_present: true } } as never;
const text = { type: "string" } as const;
const define = <I, O>(id: string, effect: "query" | "local_write" | "external_send", input: object, output: object) => createActionDefinition<I, O>(id, effect,
  { title: id, description: id, scope: "project", audiences: ["user", "agent", "workflow"], permissions: [], subject_kinds: ["row"], scheduling: "concurrent", input_schema: input as never, output_schema: output as never });

interface Signup { readonly id: string; readonly name: string; readonly note: string }
/** A form whose answers come two at a time, a list that rows are added to, and a letter box that sends. */
function world(options: { complete?: WorkflowsActionPorts["complete"]; send?: (name: string) => void | Promise<void>; add?: (name: string) => void | Promise<void>; knownById?: boolean; store?: ReturnType<typeof memoryWorkflowsStore> } = {}) {
  const store = options.store ?? memoryWorkflowsStore(), sent: string[] = [], added: string[] = [], reads: unknown[] = [];
  let people: Signup[] = [], failing = Infinity;
  const { service, settled } = workflowsTestService(store, PROJECT, () => person, { textModel: { available: true }, complete: options.complete
    ?? (async prompt => ({ text: "", validateResult() {}, value: { title: "回信", text: `写给${(prompt.materials as { content: string }[])[0]!.content}` } })) });
  const plain = define<{ cursor?: string | null }, { items: Signup[]; next_cursor: string | null }>("form.answers", "query", object({ cursor: { type: ["string", "null"] }, group: text, account: text }, []),
    object({ items: { type: "array", items: object({ id: text, name: text, note: text }) }, next_cursor: { type: ["string", "null"] } }));
  const answers = options.knownById === false ? plain : withResultItems(plain, { list: "items", id: "id", title: "name" });
  const add = define<{ name: string }, { row: { id: string } }>("list.add", "local_write", object({ name: text }), object({ row: object({ id: text }) }));
  service.registerProvider({ provider: { provider_id: FORM, plugin_id: FORM, title: "报名表", kind: "plugin", project_id: PROJECT }, definitions: [answers, add], handlers: [
    bindActionHandler(answers, async ({ cursor }) => { if (reads.length >= failing) throw new Error("line went dead"); reads.push(cursor ?? null); const at = Number(cursor ?? 0); return { items: people.slice(at, at + 2), next_cursor: at + 2 < people.length ? String(at + 2) : null }; }),
    bindActionHandler(add, async ({ name }) => { await options.add?.(name); added.push(name); return { row: { id: `row-${added.length}` } }; })] });
  const letter = define<{ to: string; text: string }, { id: string }>("letters.send", "external_send", object({ to: text, text }), object({ id: text }));
  service.registerProvider({ provider: { provider_id: POST, plugin_id: POST, title: "信箱", kind: "plugin", project_id: PROJECT }, definitions: [letter], handlers: [
    bindActionHandler(letter, async ({ to }) => { await options.send?.(to); sent.push(to); return { id: `letter-${sent.length}` }; })] });
  const call = <I, O>(action: ActionDefinition<I, O>, input: I, caller = person) => service.invoke(caller, action, input) as Promise<O>;
  const press = (input: Record<string, unknown>) => {
    const entry = { source: "web" as const, message_ref: "press" }, caller = { ...person, user_action: entry };
    return withTrustedDecision({ actor_id: "person", project_id: PROJECT, entry, action: { capability_id: w.send.capability_id, provider_id: WORKFLOWS_PLUGIN_ID }, input,
      attachExecution: () => undefined, assertCurrent: () => undefined, beforeEffect: async () => undefined } as never, () => service.invoke(caller as never, w.send, input)) as Promise<RunView>;
  };
  const start = async (id: string) => { const { run } = await call(w.start, { id }); await settled(); return now(run.run_id); };
  const now = (id: string) => call(w.run, { id });
  const answer = async (id: string, input: Record<string, unknown>) => { await call(w.answer, { id, ...input } as never); await settled(); return now(id); };
  /** Presses Send on what one person's letter shows. */
  const sendTo = async (view: RunView, id: string) => {
    const send = view.items[EACH]!.find(one => one.id === id)!.steps.find(step => step.send)!.send!;
    await press({ id: view.run.run_id, step: LETTER, item: id, version: send.version, action: send.action, input: send.input }); await settled(); return now(view.run.run_id);
  };
  return { store, service, settled, call, press, start, now, answer, sendTo, sent, added, reads, people: (...next: Signup[]) => { people = next; }, failFrom: (reading: number) => { failing = reading; } };
}

const READ = "step-read1", EACH = "step-each1", JUDGE = "step-judge", WRITE = "step-write", LETTER = "step-letter", ADD = "step-add-1", AFTER = "step-after";
const item = (path: string) => ({ step: EACH, path: path ? `item.${path}` : "item" });
/** For every answer nobody dealt with: one that asks something is written to, any other only goes on the list. Then one line that it is done. */
const flow = (each: object = {}) => [
  { step_id: READ, type: "ability", title: "查报名", group: "报名表", action: { capability_id: "form.answers", provider_id: FORM }, input: {} },
  { step_id: EACH, type: "each", uses: [{ step: READ, path: "items" }], steps: [
    { step_id: JUDGE, type: "judge", uses: [item("note")], test: { operator: "contains", than: "吗" }, paths: [
      { path_id: "path-asks1", when: ["yes"], steps: [{ step_id: WRITE, type: "ai", how: "write", instructions: "回一封信", uses: [item("name")] },
        { step_id: LETTER, type: "ability", title: "发信", group: "信箱", action: { capability_id: "letters.send", provider_id: POST }, input: { to: item("name"), text: { step: WRITE, path: "text" } } }] },
      { path_id: "path-other", when: ["no"], steps: [{ step_id: ADD, type: "ability", title: "加一行", group: "报名表", action: { capability_id: "list.add", provider_id: FORM }, input: { name: item("name") } }] }] }], ...each },
  { step_id: AFTER, type: "ability", title: "加一行", group: "报名表", action: { capability_id: "list.add", provider_id: FORM }, input: { name: { text: ["做完 ", { step: EACH, path: "done" }, "，跳过 ", { step: EACH, path: "skipped" }] } } }];
const who = (id: string, asks = false): Signup => ({ id, name: `人${id}`, note: asks ? "能带孩子吗" : "好的" });
const states = (view: RunView) => Object.fromEntries(view.items[EACH]!.map(one => [one.id, one.state]));
const main = (view: RunView) => [view.run.state, view.run.steps.map(step => step.state)];

test("the first run by hand asks what becomes of what was there before; counted as done, later runs do only what is new", async () => {
  const s = world(); s.people(who("1"), who("2", true), who("3"));
  const { workflow } = await s.call(w.create, { title: "", steps: flow() as never }), asked = await s.start(workflow.workflow_id);
  assert.deepEqual([main(asked), asked.run.steps[1]!.asks, s.added], [["waiting", ["done", "waiting", "queued"]], 3, []], "nothing is done before the person said so");
  assert.deepEqual(s.reads, [null, "2"], "the list is read to its end");
  const none = await s.answer(asked.run.run_id, { step: EACH, answer: "none" });
  assert.deepEqual([main(none), none.items[EACH], s.added, s.sent], [["ended", ["done", "done", "skipped"]], [], [], []]);
  s.people(who("1"), who("2", true), who("3"), who("4"));
  const next = await s.start(workflow.workflow_id);
  assert.deepEqual([main(next), states(next), s.added], [["done", ["done", "done", "done"]], { 4: "done" }, ["人4", "做完 1，跳过 0"]]);
  assert.deepEqual([main(await s.start(workflow.workflow_id)), s.added.length], [["ended", ["done", "done", "skipped"]], 2], "nothing new, so nothing is done and nothing after it either");
});

test("things take their own paths; one that fails or waits keeps none back, and what comes after waits until each has come to its end", async () => {
  let broken = true;
  const s = world({ add: name => { if (broken && name === "人3") throw new ActionError("form.closed", "closed", { kind: "conflict" }); } });
  s.people(who("1"), who("2", true), who("3"), who("4"), who("5", true));
  const { workflow } = await s.call(w.create, { title: "", steps: flow() as never }), asked = await s.start(workflow.workflow_id), id = asked.run.run_id;
  const stands = await s.answer(id, { step: EACH, answer: "all" });
  assert.deepEqual([main(stands), states(stands), s.added, s.sent], [["waiting", ["done", "waiting", "queued"]], { 1: "done", 2: "waiting", 3: "held", 4: "done", 5: "waiting" }, ["人1", "人4"], []]);
  assert.equal(stands.items[EACH]!.find(one => one.id === "2")!.steps.find(step => step.send)!.send!.input.text, "写给人2", "each is written from its own thing");
  const first = await s.sendTo(stands, "2");
  assert.deepEqual([s.sent, states(first)[2], first.run.state], [["人2"], "done", "waiting"]);
  broken = false;
  const again = await s.answer(id, { step: ADD, item: "3", answer: "again" });
  assert.deepEqual([states(again)[3], again.run.state], ["done", "waiting"]);
  const left = await s.answer(id, { step: EACH, item: "5", answer: "skip" });
  assert.deepEqual([main(left), states(left)[5], s.sent, s.added], [["done", ["done", "done", "done"]], "skipped", ["人2"], ["人1", "人4", "人3", "做完 4，跳过 1"]]);
});

test("S-irreversible-callers one thing's send goes out only on the person's own press, once, and one whose outcome is not known is looked into, never sent again by itself", async () => {
  let cut = true;
  const s = world({ send: () => { if (cut) throw new Error("line went dead"); } });
  s.people(who("1", true), who("2", true));
  const { workflow } = await s.call(w.create, { title: "", steps: flow() as never }), id = (await s.start(workflow.workflow_id)).run.run_id, stands = await s.answer(id, { step: EACH, answer: "all" });
  const send = stands.items[EACH]![0]!.steps.find(step => step.send)!.send!, input = { id, step: LETTER, item: "1", version: send.version, action: send.action, input: send.input };
  await assert.rejects(s.call(w.send, input as never), { code: "actions.forbidden" });
  await assert.rejects(s.service.invoke({ ...person, audience: "agent", principal: { kind: "assistant" } }, w.send, input), { code: "actions.forbidden" });
  await assert.rejects(s.service.invoke({ ...person, audience: "agent", principal: { kind: "assistant" } }, w.answer, { id, step: EACH, item: "1", answer: "skip" }), { code: "actions.forbidden" });
  await assert.rejects(s.press({ ...input, item: "2", version: send.version + 1 }), { code: "workflows.conflict" });
  const unsure = await s.sendTo(stands, "1");
  assert.deepEqual([states(unsure), s.sent], [{ 1: "checking", 2: "waiting" }, []]);
  await assert.rejects(s.call(w.answer, { id, step: EACH, item: "1", answer: "skip" } as never), { code: "workflows.conflict" }, "what may have gone out is looked into first");
  cut = false;
  const shown = await s.answer(id, { step: LETTER, item: "1", answer: "again" });
  assert.deepEqual([states(shown)[1], s.sent], ["waiting", []], "it is shown again, not sent");
  await assert.rejects(s.press(input), { code: "workflows.conflict" }, "an older press does not send it");
  assert.deepEqual([(await s.sendTo(shown, "1"), await s.sendTo(shown, "2")).run.state, s.sent], ["done", ["人1", "人2"]]);
});

test("stopped, what changed something says where it stood and goes on from there when picked; what changed nothing is done from the start by the next run", async () => {
  let hold: (() => void) | undefined;
  const s = world({ add: name => name === "人2" ? new Promise<void>(done => { hold = done; }) : undefined });
  s.people(who("1", true), who("2"), who("3"), who("4", true));
  // The first is put on the list and then written to; it waits at its letter when the run is stopped.
  const steps = flow() as { steps?: { paths: { steps: object[] }[] }[] }[];
  steps[1]!.steps![0]!.paths[0]!.steps.unshift({ step_id: "step-note-1", type: "ability", title: "加一行", group: "报名表", action: { capability_id: "list.add", provider_id: FORM }, input: { name: item("id") } });
  const { workflow } = await s.call(w.create, { title: "", steps: steps as never }), id = (await s.start(workflow.workflow_id)).run.run_id;
  await s.call(w.answer, { id, step: EACH, answer: "all" } as never);
  while (!hold) await new Promise(resolve => setImmediate(resolve));
  const stopped = await s.call(w.stop, { id });
  hold(); await s.settled();
  assert.deepEqual([stopped.run.state, states(stopped)], ["stopped", { 1: "held", 2: "checking", 3: "stopped", 4: "stopped" }]);
  const letter = await s.answer(id, { step: LETTER, item: "1", answer: "again" });
  assert.deepEqual([letter.run.state, states(letter), s.added.filter(name => name === "1").length], ["waiting", { 1: "waiting", 2: "checking", 3: "stopped", 4: "stopped" }, 1], "it goes on from its letter; nothing before it is done twice, and nothing else starts");
  await s.sendTo(letter, "1");
  const settled = await s.answer(id, { step: ADD, item: "2", answer: "done" });
  assert.deepEqual([main(settled), s.sent], [["stopped", ["done", "skipped", "skipped"]], ["人1"]], "the rest is for the next run, and so is what comes after");
  const next = await s.start(workflow.workflow_id);
  assert.deepEqual([states(next), next.run.steps[1]!.asks], [{ 3: "done", 4: "waiting" }, undefined], "what was left is gone on with, without asking again");
});

test("a run cut off half way is seen as cut off: what had called something is checked, and trying again goes on with the rest", async () => {
  const store = memoryWorkflowsStore(), cut = world({ store, add: name => name === "人2" ? new Promise<void>(() => {}) : undefined });
  cut.people(who("1"), who("2"), who("3"));
  const { workflow } = await cut.call(w.create, { title: "", steps: flow() as never }), id = (await cut.start(workflow.workflow_id)).run.run_id;
  await cut.call(w.answer, { id, step: EACH, answer: "all" } as never);
  while (cut.store.items(id, EACH)[1]?.state !== "running" || !cut.store.items(id, EACH)[1]!.steps.some(step => step.attempted_at)) await new Promise(resolve => setImmediate(resolve));
  const s = world({ store }); s.people(who("1"), who("2"), who("3"));
  const seen = await s.now(id);
  assert.deepEqual([seen.run.state, states(seen)], ["held", { 1: "done", 2: "checking", 3: "queued" }]);
  const on = await s.answer(id, { step: EACH, answer: "again" });
  assert.deepEqual([on.run.state, states(on), s.added], ["waiting", { 1: "done", 2: "checking", 3: "done" }, ["人3"]]);
  assert.deepEqual([(await s.answer(id, { step: ADD, item: "2", answer: "done" })).run.state, s.added], ["done", ["人3", "做完 3，跳过 0"]]);
});

test("something to read in one thing goes on with the person's own words, to a send that waits in its turn", async () => {
  const s = world(); s.people(who("1", true), who("2", true));
  const steps = flow() as { steps?: { paths: { steps: object[] }[] }[] }[], asks = steps[1]!.steps![0]!.paths[0]!;
  asks.steps = [asks.steps[0]!, { step_id: "step-look-1", type: "review", uses: [{ step: WRITE, path: "text" }] }, { ...asks.steps[1]!, input: { to: item("name"), text: { step: "step-look-1", path: "text" } } }];
  const { workflow } = await s.call(w.create, { title: "", steps: steps as never }), id = (await s.start(workflow.workflow_id)).run.run_id;
  await s.answer(id, { step: EACH, answer: "all" });
  const read = await s.answer(id, { step: "step-look-1", item: "1", answer: "read", text: "我改过的" });
  assert.deepEqual([states(read), read.items[EACH]![0]!.steps.find(step => step.send)?.send?.input.text], [{ 1: "waiting", 2: "waiting" }, "我改过的"]);
});

test("one answered while the run is at the last of the others is still taken up by it", async () => {
  let hold: (() => void) | undefined;
  const s = world({ add: name => name === "人2" ? new Promise<void>(done => { hold = done; }) : undefined }); s.people(who("1", true), who("2"));
  const { workflow } = await s.call(w.create, { title: "", steps: flow() as never }), id = (await s.start(workflow.workflow_id)).run.run_id;
  await s.call(w.answer, { id, step: EACH, answer: "all" } as never);
  while (!hold) await new Promise(resolve => setImmediate(resolve));
  // The letter goes out while the other is still being put on the list.
  const on = await s.now(id), send = on.items[EACH]![0]!.steps.find(step => step.send)!.send!, sent = s.press({ id, step: LETTER, item: "1", version: send.version, action: send.action, input: send.input });
  hold(); await sent; await s.settled();
  assert.deepEqual([main(await s.now(id)), s.sent, s.added], [["done", ["done", "done", "done"]], ["人1"], ["人2", "做完 2，跳过 0"]]);
});

test("one thing can be done again by itself; a list that tells nothing apart is done whole every time", async () => {
  const s = world(); s.people(who("1"), who("2"));
  const { workflow } = await s.call(w.create, { title: "", steps: flow() as never }), id = (await s.start(workflow.workflow_id)).run.run_id;
  await s.answer(id, { step: EACH, answer: "all" });
  const redone = await s.answer(id, { step: EACH, item: "2", answer: "redo" });
  assert.deepEqual([main(redone), s.added], [["done", ["done", "done", "done"]], ["人1", "人2", "做完 2，跳过 0", "人2"]], "only that one, and what came after is not done twice");
  const blind = world({ knownById: false }); blind.people(who("1"), who("2"), who("3"));
  const other = (await blind.call(w.create, { title: "", steps: flow() as never })).workflow.workflow_id;
  await blind.start(other); assert.deepEqual(main(await blind.start(other)), ["done", ["done", "done", "done"]]);
  assert.deepEqual(blind.added.filter(name => name.startsWith("人")), ["人1", "人2", "人3", "人1", "人2", "人3"], "to the end of the list too");
});

test("another list asks again, and all of it can be done every time without asking", async () => {
  const s = world(); s.people(who("1"));
  const { workflow } = await s.call(w.create, { title: "", steps: flow() as never }), id = workflow.workflow_id;
  await s.answer((await s.start(id)).run.run_id, { step: EACH, answer: "none" });
  const steps = flow() as { input?: object }[]; steps[0]!.input = { group: { value: "周末" } };
  s.people(who("1"), who("9"));
  await s.call(w.update, { id, steps: steps as never });
  assert.equal((await s.start(id)).run.steps[1]!.asks, 1);
  await s.call(w.update, { id, steps: flow({ all: true }) as never });
  assert.deepEqual([(await s.start(id)).run.state, s.added], ["done", ["人1", "人9", "做完 2，跳过 0"]]);
});

test("a list that cannot be read to its end is not taken for a whole one", async () => {
  const s = world(); s.people(who("1"), who("2"), who("3"));
  const { workflow } = await s.call(w.create, { title: "", steps: flow({ all: true }) as never });
  s.failFrom(1);
  const held = await s.start(workflow.workflow_id);
  assert.deepEqual([main(held), s.added], [["held", ["failed", "queued", "queued"]], []]);
  s.failFrom(Infinity);
  assert.deepEqual([(await s.answer(held.run.run_id, { step: READ, answer: "again" })).run.state, s.added.length], ["done", 4]);
});

test("what was done is remembered within the account it was read with", async () => {
  const s = world(); s.people(who("1"));
  const steps = (account: string) => { const list = flow() as { input?: object }[]; list[0]!.input = { account: { value: account } }; return list as never; };
  const { workflow } = await s.call(w.create, { title: "", steps: steps("a") }), id = workflow.workflow_id;
  await s.answer((await s.start(id)).run.run_id, { step: EACH, answer: "all" });
  await s.call(w.update, { id, steps: steps("b") });
  assert.equal((await s.start(id)).run.steps[1]!.asks, 1, "the same number in another account is another person");
  await s.call(w.update, { id, steps: steps("a") });
  assert.equal((await s.start(id)).run.state, "ended", "and the first is still done in its own");
});

test("a step done for each thing is refused where it cannot stand, and says what it lacks", async () => {
  const each = flow()[1] as object, s = world();
  for (const wrong of [[{ ...each, steps: [{ ...each, step_id: "step-other" }] }], [{ ...each, uses: [{ step: READ, path: "a" }, { step: READ, path: "b" }] }], [{ ...each, steps: "none" }],
    [{ step_id: "step-outer", type: "judge", uses: [], test: { operator: "empty" }, paths: [{ path_id: "path-1111", when: ["yes"], steps: [each] }] }]]) assert.throws(() => parseSteps(wrong), { code: "workflows.invalid" });
  const gaps = async (steps: object[]) => (await s.call(w.get, { id: (await s.call(w.create, { title: "", steps: steps as never })).workflow.workflow_id })).gaps;
  assert.deepEqual(await gaps([flow()[0]!, { step_id: EACH, type: "each", uses: [{ step: READ, path: "items" }], steps: [] }]), { [EACH]: "还没写每一条要做什么" });
  const outside = flow() as { input?: object }[]; outside[2]!.input = { name: item("name") };
  assert.deepEqual(Object.keys(await gaps(outside)), [AFTER], "the thing at hand is only there inside");
});
