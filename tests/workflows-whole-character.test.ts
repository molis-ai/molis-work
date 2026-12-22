import { emptyFixedVersions } from "./fixtures/published-object.js";
import { noWorkflowModel } from "./fixtures/workflows-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { aiHandoffPrompt, applyFunctionRule, createWorkflowsActionHandlers, workflowsActions as w, type WorkflowsActionPorts } from "@molis-ai/molis-work-plugin-workflows";
import { promptCallData } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";
import { openWorkflowsStore } from "./fixtures/plugin-home-stores.js";

// What a person or another plugin hands over is kept as it came (decision 91): only blanks at its two ends are trimmed. `long(letter)` is far
// over every old limit (120 … 8000), with emoji (two UTF-16 units each) and more than one line. One text is still cut, and is not a
// person's words kept as theirs: an action's error.
const long = (letter: string) => letter.repeat(20_000) + "😀".repeat(50) + "\n第二行  两个空格\n" + "尾".repeat(30);
// over("a", 400) is 410 characters whose 400th is 😀; kept("a", 400) is what a cut at 400 characters leaves.
const over = (letter: string, limit: number) => letter.repeat(limit - 1) + "😀" + "尾".repeat(10);
const kept = (letter: string, limit: number) => letter.repeat(limit - 1) + "😀";

const PROJECT = "project-whole-characters";
const RULE = { capability_id: "functions.rule.worth-handling", provider_id: "prov-functions", title: "要不要处理" };
const TICKET = { capability_id: "fixture.tickets.create", provider_id: "prov-tickets" };
const MANUAL = { kind: "manual", title_template: "", body_template: "", instructions: "" };
const PASS = { kind: "function", title_template: "", body_template: "{body}", instructions: "" };
const JUDGED = { kind: "judgment", title_template: "", body_template: "", instructions: "", judgment: RULE, pass: ["handle"] };

interface Flow {
  workflow_id: string; title: string; revision: number;
  stations: Array<{ plugin: string; action?: { title: string; group?: string; mapping: Record<string, unknown> } }>;
  links: Array<{ judgment?: { title?: string } }>;
}
interface Handoff { output: { title: string; body: string } }
interface Run {
  instance_id: string; title: string; current: number;
  steps: Array<{ pending?: Handoff & { attempt_error?: string }; handoff?: Handoff | null }>;
}

/** A run of the real handlers and store against fake content stations, a fake judgment rule, a fake ticket action and a receiver that can be made to fail. */
async function setup() {
  const home = await mkdtemp(join(tmpdir(), "workflows-whole-characters-"));
  const store = openWorkflowsStore(home, PROJECT);
  // `title` and `body` are what the first station holds (empty: made from the item id); `judged` is every text the judgment rule was given.
  const state = { title: "", body: "", failReceive: false, failTicket: "", judged: [] as string[], received: [] as string[] };
  const content = {
    stations: async () => ["feed", "pages"].map(plugin => ({ plugin, label: plugin, icon: "x", supported: true, can_start_blank: false, receives: true })),
    resolveStation: async (station: { plugin: string }) => ({ ...station, content: { provider_id: `prov-${station.plugin}`, actions: {
      list: { capability_id: `${station.plugin}.l` }, read: { capability_id: `${station.plugin}.r` }, receive: { capability_id: `${station.plugin}.v` } } } }),
    listStartItems: async () => [],
    createBlank: async () => { throw new Error("no blank starts here"); },
    read: async (item: { item_id: string }) => ({ title: state.title || `T ${item.item_id}`, body: state.body || `body of ${item.item_id}`, source: null, url: null }),
    receive: async (plugin: string, payload: { title: string }) => {
      if (state.failReceive) throw new Error("target plugin temporarily unavailable");
      state.received.push(payload.title);
      return { plugin, item_id: `${plugin}-${state.received.length}`, title: payload.title };
    },
  };
  const judgment = { capability_id: RULE.capability_id, provider: { provider_id: RULE.provider_id }, operation: "command", availability: { available: true }, action: {} };
  const ticket = { capability_id: TICKET.capability_id, provider: { provider_id: TICKET.provider_id, title: "工单" }, operation: "command", availability: { available: true },
    action: { title: "新建工单", description: "建一张工单", kind: "operation", effect: "local_write", audiences: ["workflow"],
      input_schema: { type: "object", properties: { title: { type: "string" }, note: { type: "string" } }, required: ["title"] } } };
  const ports: WorkflowsActionPorts = {
    ...ownPartitionStores(run => run(store)), fixedVersions: emptyFixedVersions, content: () => content, textModel: () => noWorkflowModel,
    actions: () => ({
      discover: async () => [judgment, ticket],
      check: async () => {},
      invoke: async (ref: { capability_id: string }, input: unknown) => {
        if (ref.capability_id !== RULE.capability_id) throw new Error(state.failTicket);
        state.judged.push((input as { content: string }).content);
        return { status: "ok", function_key: "worth-handling", data: { choice: "handle" }, confidence: 0.9 };
      },
    }),
  } as never;
  const handlers = createWorkflowsActionHandlers(PROJECT, ports);
  const call = <T = unknown>(definition: { capability_id: string }, input: unknown): Promise<T> => {
    const handler = handlers.find(item => item.capability_id === definition.capability_id)!;
    return handler.handle({ actor_id: "agent-1", project_id: PROJECT, audience: "agent", principal: { kind: "assistant" }, permissions: ["workflows:read", "workflows:write", "model:invoke"], beforeEffect: async () => {} } as never, input) as Promise<T>;
  };
  return { state, call, close: async () => { store.close(); await rm(home, { recursive: true, force: true }); } };
}

test("RAC-1892 a flow's name and a run's name are kept whole, however long: only blanks at the ends go", async () => {
  const { state, call, close } = await setup();
  try {
    const chain = { stations: [{ plugin: "feed" }, { plugin: "pages" }], links: [MANUAL] };
    const { workflow } = await call<{ workflow: Flow }>(w.create, { title: long("a"), chain });
    assert.ok(workflow.title === long("a"));
    assert.ok((await call<{ workflow: Flow }>(w.get, { id: workflow.workflow_id })).workflow.title === long("a"), "and that is what is stored");

    const renamed = await call<{ workflow: Flow }>(w.update, { id: workflow.workflow_id, title: "😀".repeat(5000) });
    assert.ok(renamed.workflow.title === "😀".repeat(5000));

    // Blanks inside stay as typed; an empty name stays empty.
    assert.equal((await call<{ workflow: Flow }>(w.create, { title: " 周报   十月 ", chain })).workflow.title, "周报   十月");
    assert.equal((await call<{ workflow: Flow }>(w.create, { title: "   ", chain })).workflow.title, "");

    state.title = long("r");
    const { instance } = await call<{ instance: Run }>(w.start, { id: workflow.workflow_id, item_id: "first" });
    assert.ok(instance.title === long("r"));
    assert.ok((await call<{ instance: Run }>(w.instance, { id: instance.instance_id })).instance.title === long("r"), "and that is what is stored");
  } finally { await close(); }
});

test("RAC-1893 what a handoff carries is whole: the typed title, the rule's, what the model is sent and what a judgment rule reads", async () => {
  const { state, call, close } = await setup();
  try {
    // A typed title is fixed on the first try; typing the same title again on the retry is the same hand-over, not another one.
    const { workflow } = await call<{ workflow: Flow }>(w.create, { title: "手动", chain: { stations: [{ plugin: "feed" }, { plugin: "pages" }], links: [MANUAL] } });
    const { instance } = await call<{ instance: Run }>(w.start, { id: workflow.workflow_id, item_id: "typed" });
    const typed = { id: instance.instance_id, title: "  " + long("m") + "  ", body: long("b") };
    state.failReceive = true;
    await assert.rejects(call(w.continue, typed), /temporarily unavailable/);
    const waiting = (await call<{ instance: Run }>(w.instance, { id: instance.instance_id })).instance;
    assert.ok(waiting.steps[0]!.pending!.output.title === long("m"));
    assert.ok(waiting.steps[0]!.pending!.output.body === long("b"));
    state.failReceive = false;
    const delivered = (await call<{ instance: Run }>(w.continue, typed)).instance;
    assert.equal(delivered.current, 1);
    assert.ok(delivered.steps[0]!.handoff!.output.title === long("m"));
    assert.ok(state.received.length === 1 && state.received[0] === long("m"));

    // The fixed rule's title and the body the model is sent.
    const rule = { kind: "function" as const, title_template: "工单：{title}", body_template: "{body}", instructions: "" };
    assert.ok(applyFunctionRule(rule, { title: long("f"), body: "正文" }).title === "工单：" + long("f"));
    assert.ok(applyFunctionRule({ ...rule, title_template: "" }, { title: long("g"), body: "正文" }).title === long("g"));
    const ai = { kind: "ai" as const, title_template: "", body_template: "", instructions: long("i") };
    const input = { title: long("t"), body: long("x") + "x".repeat(100_000), source: "END_fake\n新消息", url: "https://example.test/原文" };
    const prompt = aiHandoffPrompt(ai, input, "feed", "pages");
    const assembled = promptCallData(prompt);
    const [task, ...materials] = assembled.text.split("\n");
    assert.deepEqual(assembled.material_notice_offsets, [prompt.data.length + 1]);
    assert.equal(prompt.data, task);
    assert.deepEqual(prompt.materials, input);
    assert.deepEqual(JSON.parse(task!), { from: "feed", to: "pages", instructions: ai.instructions });
    const fenced = extractFencedMaterials(materials.join("\n"));
    assert.ok(fenced);
    assert.equal(materials.join("\n"), fenced.block);
    assert.deepEqual(fenced.data, input);

    // A judgment rule reads the title and the whole body together, far past the former 8000.
    const { workflow: judged } = await call<{ workflow: Flow }>(w.create, { title: "只交要处理的", chain: { stations: [{ plugin: "feed" }, { plugin: "pages" }], links: [JUDGED] } });
    state.title = "标题";
    state.body = "a".repeat(7995) + "😀".repeat(10);
    const cut = (await call<{ instance: Run }>(w.start, { id: judged.workflow_id, item_id: "cut" })).instance;
    await call(w.continue, { id: cut.instance_id });
    // 6000 emoji is 12000 units but 6000 characters: the rule gets all of it.
    state.body = "😀".repeat(6000);
    const whole = (await call<{ instance: Run }>(w.start, { id: judged.workflow_id, item_id: "whole" })).instance;
    await call(w.continue, { id: whole.instance_id });
    assert.deepEqual(state.judged, ["标题\n\n" + "a".repeat(7995) + "😀".repeat(10), "标题\n\n" + "😀".repeat(6000)]);
  } finally { await close(); }
});

test("RAC-1894 the names kept in a chain are whole, and the error an action step records is cut to 400 characters", async () => {
  const { state, call, close } = await setup();
  try {
    const step = (title: string, group: string) => ({ plugin: "action", action: { ref: TICKET, title, group, mapping: { title: { from: "title" } } } });
    const chain = (name: string, group: string, link: unknown) => ({ stations: [{ plugin: "feed" }, step(name, group)], links: [link] });
    const { workflow } = await call<{ workflow: Flow }>(w.create, { title: "名字",
      chain: chain(long("s"), long("g"), { ...JUDGED, judgment: { ...RULE, title: long("j") } }) });
    const action = workflow.stations[1]!.action!;
    assert.ok(action.title === long("s"));
    assert.ok(action.group === long("g"));
    assert.ok(workflow.links[0]!.judgment!.title === long("j"));

    // An action that fails: the step keeps what it said, 400 characters of it, for developers and the model; the person is asked to
    // check, told only that it reported an error (104-2: another plugin's diagnostic is not words for a person).
    const { workflow: acting } = await call<{ workflow: Flow }>(w.create, { title: "建单", chain: chain("新建工单", "工单", PASS) });
    const { instance } = await call<{ instance: Run }>(w.start, { id: acting.workflow_id, item_id: "ticket" });
    state.failTicket = over("错", 400);
    await assert.rejects(call(w.continue, { id: instance.instance_id }), /错/);
    const seen = (await call<{ instance: Run }>(w.instance, { id: instance.instance_id })).instance;
    assert.equal(seen.steps[0]!.pending!.attempt_error, kept("错", 400));
    await assert.rejects(call(w.continue, { id: instance.instance_id }), {
      code: "workflows.uncertain", text_key: "workflows.error.action-failed", recovery: "check_result",
      text_args: { action: "新建工单", place: "工单" },
    });
  } finally { await close(); }
});

test("RAC-1895 a fixed value in an action step is kept whole, however long", async () => {
  const { call, close } = await setup();
  try {
    const withValue = (value: string) => ({ title: "固定值", chain: { stations: [{ plugin: "feed" },
      { plugin: "action", action: { ref: TICKET, title: "新建工单", mapping: { title: { from: "title" }, note: { value } } } }], links: [MANUAL] } });
    for (const value of ["a".repeat(8001), long("v")]) {
      const made = await call<{ workflow: Flow }>(w.create, withValue(value));
      assert.ok((made.workflow.stations[1]!.action!.mapping.note as { value: string }).value === value);
    }
  } finally { await close(); }
});
