import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, bindActionHandler, bindWorkflowContentHandlers, defineWorkflowContentActions, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginAgentStartInput, PluginAgentWork } from "@molis-ai/molis-work-contracts/platform/plugin";
import { withTrustedDecision } from "@molis-ai/molis-work-kernel";
import { createActionDefinition, objectSchema as object, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import { parseSteps, workflowsActions as w, WORKFLOWS_PLUGIN_ID, type RunView, type WorkflowsActionPorts } from "@molis-ai/molis-work-plugin-workflows";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { agentsOf, memoryWorkflowsStore, workflowsTestService } from "./fixtures/workflows-actions.js";

test.after(installTextForTest({ locale: "zh", packs: [shippedPagePack("workflows", "zh"), shippedPagePack("workbench", "zh")] }));

const PROJECT = "project-1", FORM = "9b1c2f0e-6a55-4a0e-9e53-2a7f7d0a5b11", POST = "0d3f8a52-1f0b-4c1c-8a51-7f7c9e1d2b33";
const person: ActionCallContext = { actor_id: "person", principal: { kind: "human", entry: "workbench" }, audience: "user", project_id: PROJECT, permissions: ["workflows:read", "workflows:write", "model:invoke", "agent:run"], source: { entry: "workbench", person_present: true } } as never;
const text = { type: "string" } as const;
const define = <I, O>(id: string, effect: "query" | "local_write" | "external_send", input: object, output: object) => createActionDefinition<I, O>(id, effect,
  { title: id, description: id, scope: "project", audiences: ["user", "agent", "workflow"], permissions: [], subject_kinds: ["row"], scheduling: "concurrent", input_schema: input as never, output_schema: output as never });

interface Signup { readonly id: string; readonly name: string; readonly note: string }
/** A form whose answers come two at a time, a list that rows are added to, and a letter box that sends. */
function world(options: { complete?: WorkflowsActionPorts["complete"]; send?: (name: string) => void | Promise<void>; add?: (name: string) => void | Promise<void>; knownById?: boolean; /** The input that asks for the next page; null when there is none. */ next?: string | null; /** What tells an answer apart. */ id?: string | string[]; /** It says it was cut short. */ more?: boolean; /** Its last page names itself as the next one. */ stuck?: boolean; heard?: () => Promise<void>; store?: ReturnType<typeof memoryWorkflowsStore> } = {}) {
  const store = options.store ?? memoryWorkflowsStore(), sent: string[] = [], added: string[] = [], reads: unknown[] = [];
  let people: Signup[] = [], failing = Infinity;
  const { service, settled } = workflowsTestService(store, PROJECT, () => person, { textModel: { available: true }, ...(options.heard ? { heard: options.heard } : {}), complete: options.complete
    ?? (async prompt => ({ text: "", validateResult() {}, value: { title: "回信", text: `写给${(prompt.materials as { content: string }[])[0]!.content}` } })) });
  const next = options.next === undefined ? "cursor" : options.next, turns = next === null ? {} : { [next]: { type: ["string", "null"] } };
  const plain = define<Record<string, string | null>, { items: Signup[]; next_cursor: string | null }>("form.answers", "query", object({ ...turns, group: text, account: text }, []),
    object({ items: { type: "array", items: object({ id: text, name: text, note: text }) }, next_cursor: { type: ["string", "null"] }, ...(options.more === undefined ? {} : { more: { type: "boolean" } }) }));
  const answers = options.knownById === false ? plain : withResultItems(plain, { list: "items", id: options.id ?? "id", title: "name", ...(next && next !== "cursor" ? { next } : {}) });
  const add = define<{ name: string }, { row: { id: string } }>("list.add", "local_write", object({ name: text }), object({ row: object({ id: text }) }));
  service.registerProvider({ provider: { provider_id: FORM, plugin_id: FORM, title: "报名表", kind: "plugin", project_id: PROJECT }, definitions: [answers, add], handlers: [
    bindActionHandler(answers, async input => { const cursor = next === null ? null : input[next]; if (reads.length >= failing) throw new Error("line went dead"); reads.push(cursor ?? null); const at = Number(cursor ?? 0); return { items: people.slice(at, at + 2), next_cursor: at + 2 < people.length ? String(at + 2) : options.stuck ? String(at) : null, ...(options.more ? { more: true } : {}) }; }),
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
  const sendTo = async (view: RunView, id: string, each = EACH) => {
    const send = view.items[each]!.find(one => one.id === id)!.steps.find(step => step.send)!.send!;
    await press({ id: view.run.run_id, step: view.items[each]!.find(one => one.id === id)!.steps.find(step => step.send)!.step_id, item: id, version: send.version, action: send.action, input: send.input }); await settled(); return now(view.run.run_id);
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

test("a result the reader has is not sent again: only that very one, and everything else as it is", async () => {
  const s = world(); s.people(who("1"), who("2"));
  const { workflow } = await s.call(w.create, { title: "", steps: flow({ all: true }) as never }), { run } = await s.start(workflow.workflow_id), whole = await s.now(run.run_id);
  const [list, , after] = whole.run.steps, named = (step: typeof list) => `${step!.step_id}@${step!.ended_at}`, read = (...have: string[]) => s.call(w.run, { id: run.run_id, have });
  assert.deepEqual([(list!.output as { items: unknown[] }).items.length, whole.same], [2, undefined]);
  const less = await read(named(list));
  assert.deepEqual([less.same, "output" in less.run.steps[0]!, less.run.steps[2]!.output], [[READ], false, after!.output]);
  assert.deepEqual({ ...less, same: undefined, run: { ...less.run, steps: less.run.steps.map((step, at) => at ? step : { ...step, output: list!.output }) } }, { ...whole, same: undefined }, "nothing else is left out");
  assert.deepEqual(await read(`${READ}@2020-01-01T00:00:00.000Z`, "step-gone@"), whole, "another result than the reader has is sent whole");
  // What says how many went which way changes when one of them is done again, and is always sent.
  assert.deepEqual((await read(named(whole.run.steps[1]))).same, undefined);
});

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
  const s = world({ add: name => { if (broken && name === "人3") throw new ActionError("form.closed", "closed", { kind: "conflict", text_key: "" }); } });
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
  // The step it stood at is over with it: nothing asks for its letter any more, and what was written stays to be read.
  const line = (id: string) => left.items[EACH]!.find(one => one.id === id)!, { item: whole } = await s.call(w.item, { id, step: EACH, item: "5" });
  assert.deepEqual([line("5").letter, line("2").letter, line("1").letter], ["left", "sent", undefined]);
  assert.deepEqual(whole.steps.filter(step => step.send).map(step => [step.state, step.send!.input.text]), [["skipped", "写给人5"]]);
});

test("a thing left out after its letter went out is still said to have been written to", async () => {
  const s = world({ add: () => { throw new ActionError("form.closed", "closed", { kind: "conflict", text_key: "" }); } }), [read, each] = flow() as unknown as [object, { steps: [{ paths: [{ steps: object[] }] }] }];
  const both = { ...each, steps: [{ ...each.steps[0], paths: [{ ...each.steps[0].paths[0], steps: [...each.steps[0].paths[0].steps, { step_id: "step-later", type: "ability", title: "加一行", group: "报名表", action: { capability_id: "list.add", provider_id: FORM }, input: { name: item("name") } }] }] }] };
  s.people(who("1", true));
  const { workflow } = await s.call(w.create, { title: "", steps: [read, both] as never }), asked = await s.start(workflow.workflow_id), id = asked.run.run_id;
  const went = await s.sendTo(await s.answer(id, { step: EACH, answer: "all" }), "1");
  assert.deepEqual([s.sent, states(went)[1]], [["人1"], "held"]);
  const [left] = (await s.answer(id, { step: EACH, item: "1", answer: "skip" })).items[EACH]!;
  assert.deepEqual([left!.state, left!.letter], ["skipped", "sent"]);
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

test("An old confirmation cannot send a redone item, even if the earlier delivery was confirmed by hand", async () => {
  for (const manual of [false, true]) {
    let uncertain = manual;
    const s = world({ send: () => { if (uncertain) throw new Error("no receipt"); } });
    s.people(who("1", true));
    const { run, id } = await begin(s, flow({ all: true }));
    const first = await s.sendTo(run, "1");
    assert.equal(states(first)[1], manual ? "checking" : "done");
    if (manual) await s.answer(id, { step: LETTER, item: "1", answer: "done" });
    uncertain = false;
    const redone = await s.answer(id, { step: EACH, item: "1", answer: "redo" });
    assert.equal(states(redone)[1], "waiting");
    await assert.rejects(s.sendTo(run, "1"), { code: "workflows.conflict" });
    assert.deepEqual(s.sent, manual ? [] : ["人1"]);
    assert.equal((await s.sendTo(redone, "1")).run.state, "done");
    assert.deepEqual(s.sent, manual ? ["人1"] : ["人1", "人1"]);
  }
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
  assert.deepEqual(await gaps([flow()[0]!, { step_id: EACH, type: "each", uses: [{ step: READ, path: "items" }], steps: [] }]), { [EACH]: "请添加要对每条内容执行的步骤。" });
  const outside = flow() as { input?: object }[]; outside[2]!.input = { name: item("name") };
  assert.deepEqual(Object.keys(await gaps(outside)), [AFTER], "the thing at hand is only there inside");
});

const add = (step_id: string, name: object) => ({ step_id, type: "ability", title: "加一行", group: "报名表", action: { capability_id: "list.add", provider_id: FORM }, input: { name } });
const letter = (step_id: string, to: object) => ({ step_id, type: "ability", title: "发信", group: "信箱", action: { capability_id: "letters.send", provider_id: POST }, input: { to, text: { text: ["你好"] } } });
/** Conversations handed to the Assistant: the first, or the first few, wait for the person, any other is done at once. */
function assistant(s: ReturnType<typeof world>, waiting = 1) {
  const works: { id: string; input: PluginAgentStartInput; state: PluginAgentWork["state"]; reply: string | null }[] = [], stopped: string[] = [];
  agentsOf(s.service, { start: async input => { const first = works.length < waiting; works.push({ id: `work-${works.length + 1}`, input, state: first ? "waiting" : "succeeded", reply: first ? null : "办好了" }); return { id: works.at(-1)!.id }; },
    read: async id => { const { state, reply } = works.find(one => one.id === id)!; return { state, reply }; }, stop: async id => { stopped.push(id); } });
  return { works, stopped };
}
/** A plugin that takes things in, by the platform's own definition: the same request is the same delivery, and other words under it are refused. */
function notebook(s: ReturnType<typeof world>) {
  const NOTES = "5d1a7c3e-2b64-4f0d-9a18-6e0f3b7c8d21", kept: { request_id: string; body: string }[] = [];
  const actions = defineWorkflowContentActions({ id: "notes", title: "本子", icon: "note", subject_kind: "note", read_permissions: [], write_permissions: [] });
  s.service.registerProvider({ provider: { provider_id: NOTES, plugin_id: NOTES, title: "本子", kind: "plugin", project_id: PROJECT }, definitions: Object.values(actions), handlers: bindWorkflowContentHandlers(actions, {
    list: async () => ({ items: [], next_cursor: null }), read: async () => ({ title: "", body: "" }),
    receive: async ({ request_id, title, body }) => {
      const had = kept.find(one => one.request_id === request_id);
      if (had && had.body !== body) throw new ActionError("notes.conflict", "Other words under the same request", { kind: "conflict", text_key: "" });
      if (!had) kept.push({ request_id, body });
      return { subject: { kind: "note", id: `note-${kept.findIndex(one => one.request_id === request_id) + 1}` }, title };
    } }) });
  return { kept, take: (body: object) => ({ step_id: "step-take-1", type: "ability", title: "记下来", group: "本子", action: { capability_id: actions.receive.capability_id, provider_id: NOTES }, input: { title: item("name"), body } }) };
}
const until = async (ready: () => Promise<boolean>) => { while (!await ready()) await new Promise(resolve => setTimeout(resolve, 20)); };
const begin = async (s: ReturnType<typeof world>, steps: object[]) => { const { workflow } = await s.call(w.create, { title: "", steps: steps as never }), run = await s.start(workflow.workflow_id); return { flow: workflow.workflow_id, run, id: run.run.run_id }; };

test("with two such steps each goes on at its own: answering in the second never goes back to the first, stopped in between or not", async () => {
  const second = "step-each2", of = (path: string) => ({ step: second, path: `item.${path}` });
  const steps = [flow()[0]!, { step_id: EACH, type: "each", all: true, uses: [{ step: READ, path: "items" }], steps: [letter("step-first-letter", item("name"))] },
    { step_id: second, type: "each", all: true, uses: [{ step: READ, path: "items" }], steps: [letter("step-next-letter", of("id"))] }, add(AFTER, { text: ["完"] })];
  const s = world(); s.people(who("1"), who("2"));
  const { run, id } = await begin(s, steps);
  const past = await s.sendTo(await s.sendTo(run, "1"), "2");
  assert.deepEqual([main(past), s.sent], [["waiting", ["done", "done", "waiting", "queued"]], ["人1", "人2"]]);
  await s.sendTo(past, "1", second);
  await s.call(w.stop, { id });
  assert.deepEqual((await s.now(id)).items[second]!.map(one => one.state), ["done", "stopped"]);
  const redone = await s.answer(id, { step: second, item: "1", answer: "redo" });
  assert.deepEqual([main(redone), redone.items[EACH]!.map(one => one.state)], [["waiting", ["done", "done", "waiting", "queued"]], ["done", "done"]]);
  assert.deepEqual([main(await s.sendTo(redone, "1", second)), s.sent, s.added], [["stopped", ["done", "done", "skipped", "skipped"]], ["人1", "人2", "1", "1"], []], "what was not picked is for the next run, and so is what comes after");
});

test("one thing done again leaves everything after it as it was: the path not taken, and a letter that waits for the person", async () => {
  const steps = [...flow({ all: true }).slice(0, 2), { step_id: "step-which", type: "judge", uses: [{ step: EACH, path: "done" }], test: { operator: "at_least", than: 9 }, paths: [
    { path_id: "path-many1", when: ["yes"], steps: [add("step-many1", { text: ["很多"] })] }, { path_id: "path-few-1", when: ["no"], steps: [letter("step-tell-1", { text: ["组长"] })] }] }];
  const s = world(); s.people(who("1"), who("2"));
  const { run, id } = await begin(s, steps), told = run.run.steps.find(step => step.send)!;
  assert.deepEqual([main(run), s.added], [["waiting", ["done", "done", "done", "skipped", "waiting"]], ["人1", "人2"]]);
  const redone = await s.answer(id, { step: EACH, item: "2", answer: "redo" });
  assert.deepEqual([main(redone), s.added, redone.run.steps.find(step => step.send)], [main(run), ["人1", "人2", "人2"], told], "the letter is the one that waited, and still goes out once");
  await s.press({ id, step: told.step_id, version: told.send!.version, action: told.send!.action, input: told.send!.input }); await s.settled();
  const over = await s.answer(id, { step: EACH, item: "1", answer: "redo" });
  assert.deepEqual([main(over), s.sent, s.added], [["done", ["done", "done", "done", "skipped", "done"]], ["组长"], ["人1", "人2", "人2", "人1"]]);
});

test("two runs of one workflow at once do not both do the same thing; what the first leaves, a later one takes up", async () => {
  const s = world(); s.people(who("1", true));
  const { flow: workflow, id } = await begin(s, flow());
  await s.answer(id, { step: EACH, answer: "all" });
  s.people(who("1", true), who("2"));
  const other = await s.start(workflow);
  assert.deepEqual([main(other), states(other), s.added], [["done", ["done", "done", "done"]], { 2: "done" }, ["人2", "做完 1，跳过 0"]]);
  await s.call(w.stop, { id });
  assert.deepEqual(states(await s.start(workflow)), { 1: "waiting" });
});

test("a run stopped while one thing's letter is on its way stays stopped when the answer comes", async () => {
  let go: (() => void) | undefined;
  const s = world({ send: () => new Promise<void>(done => { go = done; }) }); s.people(who("1", true), who("2", true));
  const { run, id } = await begin(s, flow({ all: true })), send = run.items[EACH]![0]!.steps.find(step => step.send)!.send!;
  const sending = s.press({ id, step: LETTER, item: "1", version: send.version, action: send.action, input: send.input }).catch(() => undefined);
  while (!go) await new Promise(resolve => setImmediate(resolve));
  await s.call(w.stop, { id }); go(); await sending; await s.settled();
  const over = await s.now(id);
  assert.deepEqual([over.run.state, states(over)[2], s.added], ["stopped", "stopped", []]);
});

test("one thing's conversation that waits for the person lets the others go on, and is gone on with once they answered there", async () => {
  const s = world(), { works } = assistant(s);
  s.people(who("1"), who("2"));
  const { workflow } = await s.call(w.create, { title: "", steps: [flow()[0]!, { step_id: EACH, type: "each", all: true, uses: [{ step: READ, path: "items" }], steps: [
    { step_id: WRITE, type: "ai", how: "work", instructions: "去问问", uses: [item("name")] }, add(ADD, { step: WRITE, path: "text" })] }] as never });
  const { run } = await s.call(w.start, { id: workflow.workflow_id });
  while (s.added.length < 1 || (await s.now(run.run_id)).run.state !== "waiting") await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(states(await s.now(run.run_id)), { 1: "waiting", 2: "done" });
  Object.assign(works[0]!, { state: "succeeded", reply: "第一条也好了" });
  await s.settled();
  assert.deepEqual([(await s.now(run.run_id)).run.state, s.added, works.length], ["done", ["办好了", "第一条也好了"], 2]);
});

test("what was refused outright was not done: the next run does it", async () => {
  let closed = true;
  const s = world({ add: name => { if (closed && name === "人2") throw new ActionError("form.closed", "closed", { kind: "conflict", text_key: "" }); } }); s.people(who("1"), who("2"));
  const { flow: workflow, id } = await begin(s, flow());
  assert.deepEqual(states(await s.answer(id, { step: EACH, answer: "all" })), { 1: "done", 2: "held" });
  assert.deepEqual(states(await s.call(w.stop, { id })), { 1: "done", 2: "stopped" });
  closed = false;
  assert.deepEqual([states(await s.start(workflow)), s.added], [{ 2: "done" }, ["人1", "人2", "做完 1，跳过 0"]]);
});

test("a list that names the input for its next page is read to its end; one that cannot be read further is not taken for a whole one", async () => {
  const s = world({ next: "after" }); s.people(who("1"), who("2"), who("3"));
  assert.deepEqual([main((await begin(s, flow({ all: true }))).run), s.reads], [["done", ["done", "done", "done"]], [null, "2"]]);
  const short = world({ next: null }); short.people(who("1"), who("2"), who("3"));
  const { run } = await begin(short, flow({ all: true }));
  assert.deepEqual([main(run), run.run.steps[0]!.problem, short.added], [["held", ["failed", "queued", "queued"]], { owner: WORKFLOWS_PLUGIN_ID, key: "workflows.each.unread" }, []]);
});

test("what has no number of its own, or one that another has, is counted and left; a list with none at all is not gone through", async () => {
  const s = world(); s.people(who("1"), who(""), who("1"), who("2"));
  const { run } = await begin(s, flow({ all: true }));
  assert.deepEqual([run.run.steps[1]!.found, s.added], [{ total: 4, todo: 2, unknown: 2 }, ["人1", "人2", "做完 2，跳过 0"]]);
  const none = world(); none.people(who(""), who(""));
  const held = (await begin(none, flow({ all: true }))).run;
  assert.deepEqual([main(held), held.run.steps[1]!.problem], [["held", ["done", "failed", "queued"]], { owner: WORKFLOWS_PLUGIN_ID, key: "workflows.each.no-ids" }]);
});

test("one thing done again in the first of two such steps waits on its own: the second goes on when answered, and so does what comes after", async () => {
  const second = "step-each2", look = (step_id: string, of: string) => ({ step_id, type: "review", uses: [{ step: of, path: "item.name" }] });
  const steps = [flow()[0]!, { step_id: EACH, type: "each", all: true, uses: [{ step: READ, path: "items" }], steps: [look("step-look-1", EACH)] },
    { step_id: second, type: "each", all: true, uses: [{ step: READ, path: "items" }], steps: [look("step-look-2", second), add("step-note-2", { step: second, path: "item.name" })] }, add(AFTER, { text: ["完"] })];
  const read = (s: ReturnType<typeof world>, id: string, step: string, item: string) => s.answer(id, { step, item, answer: "read" });
  for (const leaves of [false, true]) {
    const s = world(); s.people(who("1"), who("2"));
    const { id } = await begin(s, steps);
    await read(s, id, "step-look-1", "1"); await read(s, id, "step-look-1", "2");
    const again = await s.answer(id, { step: EACH, item: "1", answer: "redo" });
    assert.deepEqual([again.run.state, states(again)], ["waiting", { 1: "waiting", 2: "done" }]);
    const one = await read(s, id, "step-look-2", "1");
    assert.deepEqual([one.items[second]!.map(item => item.state), s.added], [["done", "waiting"], ["人1"]]);
    const two = leaves ? await s.answer(id, { step: second, item: "2", answer: "skip" }) : await read(s, id, "step-look-2", "2");
    assert.deepEqual([two.run.state, s.added.at(-1), states(two)[1]], ["waiting", "完", "waiting"], "all is done but the one the person asked for once more");
    const over = await read(s, id, "step-look-1", "1");
    assert.deepEqual([main(over), s.added.filter(name => name === "完").length], [["done", ["done", "done", "done", "done"]], 1]);
  }
});

test("a run stopped while one thing is done again is over with what it stood at, and picking that thing up later changes nothing else", async () => {
  const steps = [flow()[0]!, { step_id: EACH, type: "each", all: true, uses: [{ step: READ, path: "items" }], steps: [{ step_id: "step-look-1", type: "review", uses: [item("name")] }] }];
  const s = world(); s.people(who("1"));
  const waits = await begin(s, [...steps, letter("step-tell-1", { text: ["组长"] })]);
  await s.answer(waits.id, { step: "step-look-1", item: "1", answer: "read" });
  await s.answer(waits.id, { step: EACH, item: "1", answer: "redo" });
  assert.deepEqual(main(await s.call(w.stop, { id: waits.id })), ["stopped", ["done", "done", "skipped"]]);
  await s.answer(waits.id, { step: EACH, item: "1", answer: "redo" }).catch(() => undefined);
  assert.equal((await s.now(waits.id)).run.steps[2]!.state, "skipped");
  const { id } = await begin(s, steps);
  await s.answer(id, { step: "step-look-1", item: "1", answer: "read" });
  await s.answer(id, { step: EACH, item: "1", answer: "redo" });
  assert.deepEqual(main(await s.call(w.stop, { id })), ["done", ["done", "done"]], "it was over before");
});

test("one thing the person asked for once more, and that was not come to, is still to be done", async () => {
  const s = world(); s.people(who("1", true));
  const { flow: workflow, id } = await begin(s, flow());
  await s.sendTo(await s.answer(id, { step: EACH, answer: "all" }), "1");
  assert.equal((await s.start(workflow)).run.state, "ended");
  await s.answer(id, { step: EACH, item: "1", answer: "redo" });
  assert.deepEqual(states(await s.call(w.stop, { id })), { 1: "stopped" });
  assert.deepEqual(states(await s.start(workflow)), { 1: "waiting" });
});

test("a run that was over stays over when it is stopped with a letter of one done again on its way", async () => {
  let hold = false, go: (() => void) | undefined;
  const s = world({ send: () => hold ? new Promise<void>(done => { go = done; }) : undefined }); s.people(who("1", true));
  const { run, id } = await begin(s, flow({ all: true }));
  await s.sendTo(run, "1");
  const again = await s.answer(id, { step: EACH, item: "1", answer: "redo" }), send = again.items[EACH]![0]!.steps.find(step => step.send)!.send!;
  hold = true;
  const sending = s.press({ id, step: LETTER, item: "1", version: send.version, action: send.action, input: send.input }).catch(() => undefined);
  await until(async () => !!go);
  await s.call(w.stop, { id }); const before = (await s.now(id)).run; go!(); await sending; await s.settled();
  assert.deepEqual([before.state, (await s.now(id)).run], ["done", before]);
});

test("a change that may have been made is not made again by the next run: only a plain refusal says that nothing happened", async () => {
  let broken = true; const written: string[] = [];
  const s = world({ add: name => { written.push(name); if (broken && name === "人2") throw new Error("line went dead"); } }); s.people(who("1"), who("2"));
  const { flow: workflow, id } = await begin(s, flow());
  await s.answer(id, { step: EACH, answer: "all" });
  assert.deepEqual(states(await s.call(w.stop, { id }))[2], "held");
  broken = false;
  assert.deepEqual([main(await s.start(workflow))[0], written], ["ended", ["人1", "人2"]]);
});

test("a conversation the run itself waits on does not keep one thing from being done again; leaving a thing out ends its conversation", async () => {
  const s = world(), { works, stopped } = assistant(s); s.people(who("1"));
  const { workflow } = await s.call(w.create, { title: "", steps: [flow()[0]!, { step_id: EACH, type: "each", all: true, uses: [{ step: READ, path: "items" }], steps: [add(ADD, item("name"))] },
    { step_id: WRITE, type: "ai", how: "work", instructions: "收个尾", uses: [] }] as never }), { run } = await s.call(w.start, { id: workflow.workflow_id }), id = run.run_id;
  await until(async () => (await s.now(id)).run.state === "waiting");
  await s.call(w.answer, { id, step: EACH, item: "1", answer: "redo" } as never);
  await until(async () => s.added.length === 2);
  Object.assign(works[0]!, { state: "succeeded", reply: "好了" });
  await s.settled();
  assert.deepEqual([main(await s.now(id)), works.length], [["done", ["done", "done", "done"]], 1]);
  works.length = 0;
  const each = await s.call(w.create, { title: "", steps: [flow()[0]!, { step_id: EACH, type: "each", all: true, uses: [{ step: READ, path: "items" }], steps: [{ step_id: WRITE, type: "ai", how: "work", instructions: "去问问", uses: [item("name")] }] }] as never });
  const other = (await s.call(w.start, { id: each.workflow.workflow_id })).run.run_id;
  await until(async () => (await s.now(other)).run.state === "waiting");
  await s.call(w.answer, { id: other, step: EACH, item: "1", answer: "skip" } as never); await s.settled();
  assert.deepEqual([(await s.now(other)).run.state, stopped], ["done", ["work-1"]]);
});

test("what a run cut off below had called is not called again because one thing above is done again", async () => {
  const store = memoryWorkflowsStore(), cut = world({ store, add: name => name.startsWith("做完") ? new Promise<void>(() => {}) : undefined }); cut.people(who("1"));
  const { workflow } = await cut.call(w.create, { title: "", steps: flow({ all: true }) as never }), id = (await cut.call(w.start, { id: workflow.workflow_id })).run.run_id;
  await until(async () => !!store.run(id).steps[2]!.attempted_at);
  const s = world({ store }); s.people(who("1"));
  const redone = await s.answer(id, { step: EACH, item: "1", answer: "redo" });
  assert.deepEqual([main(redone), s.added], [["checking", ["done", "done", "checking"]], ["人1"]]);
});

test("a list whose page names itself as the next one was not read to its end", async () => {
  const s = world({ stuck: true }); s.people(who("1"), who("2"), who("3"));
  assert.deepEqual([main((await begin(s, flow({ all: true }))).run), s.added], [["held", ["failed", "queued", "queued"]], []]);
});

/** One thing after another put on the list, then what `after` says; `slow` holds back what is put there until it is let go. */
const lines = (...after: object[]) => [flow()[0]!, { step_id: EACH, type: "each", all: true, uses: [{ step: READ, path: "items" }], steps: [add(ADD, item("name"))] }, ...after];

test("a letter of the run and one thing done again do not wait for each other, whichever answers first", async () => {
  let go: (() => void) | undefined;
  const s = world({ send: () => new Promise<void>(done => { go = done; }) }); s.people(who("1"), who("2"));
  const { run, id } = await begin(s, lines(letter("step-tell-1", { text: ["组长"] }), add(AFTER, { text: ["完"] }))), told = run.run.steps[2]!;
  const sending = s.press({ id, step: told.step_id, version: told.send!.version, action: told.send!.action, input: told.send!.input });
  await until(async () => !!go);
  const redone = await s.answer(id, { step: EACH, item: "1", answer: "redo" });
  assert.deepEqual([main(redone)[1], states(redone), s.added], [["done", "done", "running", "queued"], { 1: "done", 2: "done" }, ["人1", "人2", "人1"]], "the letter is still on its way, not cut off");
  go!(); await sending; await s.settled();
  assert.deepEqual([main(await s.now(id)), s.sent, s.added.slice(3)], [["done", ["done", "done", "done", "done"]], ["组长"], ["完"]]);
});

test("what is picked out right after a stop is done, though what was called before has not answered yet", async () => {
  let go: (() => void) | undefined;
  const s = world({ add: name => name === "人2" && !go ? new Promise<void>(done => { go = done; }) : undefined }); s.people(who("1"), who("2"));
  const { workflow } = await s.call(w.create, { title: "", steps: lines() as never }), id = (await s.call(w.start, { id: workflow.workflow_id })).run.run_id;
  await until(async () => !!go);
  await s.call(w.stop, { id }); await s.call(w.answer, { id, step: EACH, item: "1", answer: "redo" } as never);
  await until(async () => states(await s.now(id))[1] === "done");
  go!(); await s.settled();
  assert.deepEqual(states(await s.now(id)), { 1: "done", 2: "checking" });
});

test("the run's own letter goes out while one thing done again waits for the person in a conversation", async () => {
  const s = world(), { works } = assistant(s, 2); s.people(who("1"));
  const steps = [flow()[0]!, { step_id: EACH, type: "each", all: true, uses: [{ step: READ, path: "items" }], steps: [{ step_id: WRITE, type: "ai", how: "work", instructions: "去问问", uses: [item("name")] }] }, letter("step-tell-1", { text: ["组长"] })];
  const { workflow } = await s.call(w.create, { title: "", steps: steps as never }), id = (await s.call(w.start, { id: workflow.workflow_id })).run.run_id;
  await until(async () => works.length === 1); works[0]!.state = "succeeded"; await s.settled();
  const told = (await s.now(id)).run.steps[2]!;
  await s.call(w.answer, { id, step: EACH, item: "1", answer: "redo" } as never);
  await until(async () => states(await s.now(id))[1] === "waiting");
  await s.press({ id, step: told.step_id, version: told.send!.version, action: told.send!.action, input: told.send!.input });
  assert.deepEqual([s.sent, main(await s.now(id))], [["组长"], ["waiting", ["done", "waiting", "done"]]]);
  works[1]!.state = "succeeded"; await s.settled();
  assert.deepEqual(main(await s.now(id)), ["done", ["done", "done", "done"]]);
});

test("the person ends the run while one thing is done again: that one is done, and then the run is over as they said", async () => {
  let hold = false, go: (() => void) | undefined;
  const s = world({ add: () => hold ? new Promise<void>(done => { go = done; }) : undefined }); s.people(who("1"));
  const shown = { step_id: "step-which", type: "judge", uses: [{ step: EACH, path: "done" }], test: { operator: "at_least", than: 9 }, otherwise: "show", paths: [{ path_id: "path-many1", when: ["yes"], steps: [add("step-many1", { text: ["很多"] })] }] };
  const { run, id } = await begin(s, lines(shown, add(AFTER, { text: ["完"] })));
  assert.deepEqual(main(run), ["waiting", ["done", "done", "waiting", "queued", "queued"]]);
  hold = true; await s.call(w.answer, { id, step: EACH, item: "1", answer: "redo" } as never); await until(async () => !!go);
  await s.call(w.answer, { id, step: "step-which", answer: "read" } as never);
  go!(); await s.settled();
  const over = await s.now(id);
  assert.deepEqual([main(over), states(over), s.added], [["ended", ["done", "done", "done", "skipped", "skipped"]], { 1: "done" }, ["人1", "人1"]]);
});

test("stopped with only one thing left that is done again, the run is done all the same", async () => {
  const s = world(); s.people(who("1"));
  const steps = [flow()[0]!, { step_id: EACH, type: "each", all: true, uses: [{ step: READ, path: "items" }], steps: [{ step_id: "step-look-1", type: "review", uses: [item("name")] }] }, letter("step-tell-1", { text: ["组长"] })];
  const { id } = await begin(s, steps), told = (await s.answer(id, { step: "step-look-1", item: "1", answer: "read" })).run.steps[2]!;
  await s.answer(id, { step: EACH, item: "1", answer: "redo" });
  await s.press({ id, step: told.step_id, version: told.send!.version, action: told.send!.action, input: told.send!.input }); await s.settled();
  assert.deepEqual([main(await s.now(id))[0], main(await s.call(w.stop, { id }))], ["waiting", ["done", ["done", "done", "done"]]]);
});

test("C-09 whenever the person stops it, nothing that was going on changes the run any more", async () => {
  const steps = [flow()[0]!, { step_id: EACH, type: "each", all: true, uses: [{ step: READ, path: "items" }], steps: [add(ADD, item("name")), add("step-note-1", { text: ["第二"] })] }, add(AFTER, { text: ["完"] })];
  const pass = async (ticks: number) => { for (let n = 0; n < ticks; n++) await Promise.resolve(); };
  for (let ticks = 0; ticks < 240; ticks++) {
    let stopping = false;
    const s = world({ heard: () => pass(stopping ? 12 : 1) }); s.people(who("1"), who("2"));
    const { workflow } = await s.call(w.create, { title: "", steps: steps as never }), id = (await s.call(w.start, { id: workflow.workflow_id })).run.run_id;
    await pass(ticks);
    const stands = () => JSON.stringify([s.store.run(id), s.store.items(id, EACH)]), stopRun = s.store.stopRun.bind(s.store);
    let stopped = "";
    s.store.stopRun = run => { stopping = true; const over = stopRun(run); stopped = stands(); return over; };
    await s.call(w.stop, { id }); await s.settled();
    assert.equal(stands(), stopped, `stopped after ${ticks}`);
  }
});

test("fields that only together tell a thing apart are taken together; a list that says it was cut is not taken for a whole one", async () => {
  const s = world({ id: ["name", "id"] }), one = who("1"), same = { ...who("1"), name: "另一位" }; s.people(one, same, { ...one, name: "" });
  const { flow: workflow, run } = await begin(s, flow({ all: true }));
  assert.deepEqual([run.run.steps[1]!.found, s.added], [{ total: 3, todo: 2, unknown: 1 }, ["人1", "另一位", "做完 2，跳过 0"]]);
  await s.call(w.update, { id: workflow, steps: flow() as never }); s.people(one, same, { ...who("2"), name: "人1" });
  await s.answer((await s.start(workflow)).run.run_id, { step: EACH, answer: "all" }).catch(() => undefined);
  assert.deepEqual(s.added.filter(name => name === "人1").length, 2, "only the one with another number is new");
  for (const next of [null, undefined]) {
    const cut = world({ ...(next === null ? { next } : {}), more: true }); cut.people(who("1"));
    assert.deepEqual([main((await begin(cut, flow({ all: true }))).run), cut.added], [["held", ["failed", "queued", "queued"]], []]);
  }
});

test("a thing with a long id is taken in by another plugin and handed to the Assistant like any other", async () => {
  const s = world(), { works } = assistant(s, 0), { kept, take } = notebook(s);
  s.people(who("1"), who("AAMkAGI2/" + "长编号=".repeat(60)));
  const { run } = await begin(s, [flow()[0]!, { step_id: EACH, type: "each", all: true, uses: [{ step: READ, path: "items" }], steps: [take(item("name")), { step_id: WRITE, type: "ai", how: "work", instructions: "去问问", uses: [item("name")] }] }]);
  assert.deepEqual([run.run.state, kept.length, new Set(kept.map(one => one.request_id)).size, new Set(works.map(one => one.input.request_id)).size], ["done", 2, 2, 2]);
});

test("one thing done again is a new delivery to whoever takes it in, also when it says something else now; tried again after a cut-off it is the same", async () => {
  let words = 0;
  const s = world({ complete: async () => ({ text: "", validateResult() {}, value: { title: "", text: `第 ${++words} 稿` } }) }), { kept, take } = notebook(s); s.people(who("1"));
  const { id } = await begin(s, [flow()[0]!, { step_id: EACH, type: "each", all: true, uses: [{ step: READ, path: "items" }], steps: [{ step_id: WRITE, type: "ai", how: "write", instructions: "写一句", uses: [item("name")] }, take({ step: WRITE, path: "text" })] }]);
  const again = await s.answer(id, { step: EACH, item: "1", answer: "redo" });
  assert.deepEqual([states(again), kept.map(one => one.body), again.items[EACH]![0]!.steps[1]!.state], [{ 1: "done" }, ["第 1 稿", "第 2 稿"], "done"]);

  const lost = world({ knownById: true }), book = notebook(lost); lost.people(who("1"));
  const flowing = await begin(lost, [flow()[0]!, { step_id: EACH, type: "each", all: true, uses: [{ step: READ, path: "items" }], steps: [book.take(item("name"))] }]);
  const run = lost.store.run(flowing.id), step = run.definition[1] as never, stored = lost.store.item(flowing.id, EACH, "1");
  // Taken in, and this computer stopped before that was written down.
  lost.store.saveRun(run, { ...run, state: "running", steps: run.steps.map(one => one.step_id === EACH ? { ...one, state: "running" } : one) });
  lost.store.saveItem(lost.store.run(flowing.id), step, stored, { ...stored, state: "running", steps: stored.steps.map(({ step_id }) => ({ step_id, state: "running" as const, attempted_at: new Date().toISOString(), changed: true as const })) });
  assert.deepEqual(states(await lost.now(flowing.id)), { 1: "checking" });
  await lost.answer(flowing.id, { step: "step-take-1", item: "1", answer: "again" });
  assert.deepEqual([states(await lost.now(flowing.id)), book.kept.length], [{ 1: "done" }, 1]);
});

test("one answer with two lists: each is read to its end, and only the one whose things can be told apart is remembered", async () => {
  const s = world(), pages = [{ drafts: ["甲", "乙"], items: [who("1")] }, { drafts: ["丙"], items: [who("2")] }], SHELF = "3a9c5e17-0b2d-4c68-8f43-1d7e6a5b9c02";
  const both = withResultItems(define<{ cursor?: string | null }, { drafts: string[]; items: Signup[]; next_cursor: string | null }>("shelf.both", "query", object({ cursor: { type: ["string", "null"] } }, []),
    object({ drafts: { type: "array", items: text }, items: { type: "array", items: object({ id: text, name: text, note: text }) }, next_cursor: { type: ["string", "null"] } })), { list: "items", id: "id", title: "name" });
  s.service.registerProvider({ provider: { provider_id: SHELF, plugin_id: SHELF, title: "架子", kind: "plugin", project_id: PROJECT }, definitions: [both], handlers: [
    bindActionHandler(both, async ({ cursor }) => { const at = Number(cursor ?? 0); return { ...pages[at]!, next_cursor: at + 1 < pages.length ? String(at + 1) : null }; })] });
  const drafts = "step-drafts", steps = [{ step_id: READ, type: "ability", title: "都查出来", group: "架子", action: { capability_id: "shelf.both", provider_id: SHELF }, input: {} },
    { step_id: drafts, type: "each", uses: [{ step: READ, path: "drafts" }], steps: [add("step-add-d1", { step: drafts, path: "item" })] },
    { step_id: EACH, type: "each", uses: [{ step: READ, path: "items" }], steps: [add(ADD, item("name"))] }];
  const { flow: workflow, run, id } = await begin(s, steps);
  assert.deepEqual([run.run.steps[2]!.asks, s.added], [2, ["甲", "乙", "丙"]], "those that cannot be told apart are all done, those that can are asked about first");
  await s.answer(id, { step: EACH, answer: "none" });
  await s.start(workflow);
  assert.deepEqual(s.added.slice(3), ["甲", "乙", "丙"], "the next time nothing of what the person left out is done");
});
