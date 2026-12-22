import { emptyFixedVersions } from "./fixtures/published-object.js";
import { noWorkflowModel } from "./fixtures/workflows-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { createWorkflowsActionHandlers, workflowsActions as w, type WorkflowsActionPorts } from "@molis-ai/molis-work-plugin-workflows";
import { openWorkflowsStore } from "./fixtures/plugin-home-stores.js";

// Workflows cuts two texts that are not a person's words kept as theirs: an action field's label and an action's error. Each can come in as a whole document; a cut spreads only the first 2N UTF-16
// units (N characters never take more). A "step" is one character the engine hands out while a string is spread, looped over or turned
// into an array: `stepsOver` counts them.

const PROJECT = "project-bounded-cut";
const STATIONS = [{ plugin: "feed" }, { plugin: "pages" }];
const RULE = { capability_id: "functions.rule.worth-handling", provider_id: "prov-functions", title: "要不要处理" };
const TICKET = { capability_id: "fixture.tickets.create", provider_id: "prov-tickets" };
const PASS = { kind: "function", title_template: "", body_template: "{body}", instructions: "" };
const JUDGED = { kind: "judgment", title_template: "", body_template: "", instructions: "", judgment: RULE, pass: ["handle"] };

const MILLION = 1_000_000;
// What a whole call may take: its cuts are small; spreading a million characters takes a million.
const CEILING = 100_000;

interface Flow { workflow_id: string }
interface Handoff { output: { title: string; body: string } }
interface Run {
  instance_id: string; title: string;
  steps: Array<{ pending?: Handoff & { attempt_error?: string } }>;
}
interface Choice { fields: Array<{ name: string; title?: string }> }

/** Runs `run` and counts the characters the engine steps through in strings while it runs: in `[...text]`, `for…of` and `Array.from` over a string. */
async function stepsOver<T>(run: () => T | Promise<T>): Promise<{ value: T; steps: number }> {
  const original = String.prototype[Symbol.iterator];
  let steps = 0;
  String.prototype[Symbol.iterator] = function (this: string) {
    const inner = original.call(this);
    return { next: () => { const step = inner.next(); if (!step.done) steps += 1; return step; }, [Symbol.iterator]() { return this; } };
  } as never;
  try { return { value: await run(), steps }; }
  finally { String.prototype[Symbol.iterator] = original; }
}

/** A run of the real handlers and store against fake content stations, a fake judgment rule, a fake ticket action (whose input fields can be given) and a receiver. */
async function setup(options: { properties?: Record<string, unknown>; rule?: boolean } = {}) {
  const home = await mkdtemp(join(tmpdir(), "workflows-bounded-cut-"));
  const store = openWorkflowsStore(home, PROJECT);
  // `title` and `body` are what the first station holds (empty: made from the item id); `judged` is every text the judgment rule was given.
  const state = { title: "", body: "", failTicket: "", judged: [] as string[] };
  const content = {
    stations: async () => ["feed", "pages"].map(plugin => ({ plugin, label: plugin, icon: "x", supported: true, can_start_blank: false, receives: true })),
    resolveStation: async (station: { plugin: string }) => ({ ...station, content: { provider_id: `prov-${station.plugin}`, actions: {
      list: { capability_id: `${station.plugin}.l` }, read: { capability_id: `${station.plugin}.r` }, receive: { capability_id: `${station.plugin}.v` } } } }),
    listStartItems: async () => [],
    createBlank: async () => { throw new Error("no blank starts here"); },
    read: async (item: { item_id: string }) => ({ title: state.title || `T ${item.item_id}`, body: state.body || `body of ${item.item_id}`, source: null, url: null }),
    receive: async (plugin: string, payload: { title: string }) => ({ plugin, item_id: `${plugin}-1`, title: payload.title }),
  };
  const judgment = { capability_id: RULE.capability_id, provider: { provider_id: RULE.provider_id }, operation: "command", availability: { available: true }, action: {} };
  const ticket = { capability_id: TICKET.capability_id, provider: { provider_id: TICKET.provider_id, title: "工单" }, operation: "command", availability: { available: true },
    action: { title: "新建工单", description: "建一张工单", kind: "operation", effect: "local_write", audiences: ["workflow"],
      input_schema: { type: "object", properties: options.properties ?? { title: { type: "string" }, note: { type: "string" } }, required: options.properties ? [] : ["title"] } } };
  const ports: WorkflowsActionPorts = {
    ...ownPartitionStores(run => run(store)), fixedVersions: emptyFixedVersions, content: () => content, textModel: () => noWorkflowModel,
    actions: () => ({
      discover: async () => options.rule === false ? [ticket] : [judgment, ticket],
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

test("RAC-2152 a judgment rule gets the title and the whole body, a million characters of it (decision 91)", async () => {
  const { state, call, close } = await setup();
  try {
    const { workflow } = await call<{ workflow: Flow }>(w.create, { title: "只交要处理的", chain: { stations: STATIONS, links: [JUDGED] } });
    state.title = "标题";
    state.body = "尾".repeat(MILLION);
    const { instance } = await call<{ instance: Run }>(w.start, { id: workflow.workflow_id, item_id: "long" });
    await call(w.continue, { id: instance.instance_id });
    assert.equal(state.judged.length, 1);
    assert.ok(state.judged[0] === "标题\n\n" + "尾".repeat(MILLION), "the rule reads the whole body");
  } finally { await close(); }
});

test("RAC-2154 the label of an action's input field is cut to 120 characters in steps in proportion to 120, from its title and from its description", async () => {
  const { call, close } = await setup({ rule: false, properties: {
    named: { type: "string", title: "尾".repeat(MILLION), description: "不用这一条" },
    described: { type: "string", description: "尾".repeat(MILLION) },
  } });
  try {
    const { value, steps } = await stepsOver(() => call<{ items: Choice[] }>(w.actionSteps, {}));
    const titles = Object.fromEntries(value.items[0]!.fields.map(field => [field.name, field.title]));
    assert.ok(titles.named === "尾".repeat(120), "from the title");
    assert.ok(titles.described === "尾".repeat(120), "from the description");
    assert.ok(steps <= CEILING, `${steps} steps`);
  } finally { await close(); }
});

test("RAC-2154 the error an action step records is cut to 400 characters in steps in proportion to 400, whatever the action said", async () => {
  const { state, call, close } = await setup();
  try {
    const step = { plugin: "action", action: { ref: TICKET, title: "新建工单", group: "工单", mapping: { title: { from: "title" } } } };
    const { workflow } = await call<{ workflow: Flow }>(w.create, { title: "建单", chain: { stations: [STATIONS[0], step], links: [PASS] } });
    const { instance } = await call<{ instance: Run }>(w.start, { id: workflow.workflow_id, item_id: "ticket" });
    state.failTicket = "错".repeat(MILLION);
    const failed = await stepsOver(() => call(w.continue, { id: instance.instance_id }).then(() => "went on", () => "refused"));
    assert.equal(failed.value, "refused");
    assert.ok(failed.steps <= CEILING, `${failed.steps} steps`);
    const seen = (await call<{ instance: Run }>(w.instance, { id: instance.instance_id })).instance;
    assert.ok(seen.steps[0]!.pending!.attempt_error === "错".repeat(400), "the step keeps 400 characters of it");
  } finally { await close(); }
});
