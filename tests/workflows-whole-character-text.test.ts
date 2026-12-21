import { emptyFixedVersions } from "./fixtures/published-object.js";
import { noWorkflowModel } from "./fixtures/workflows-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { createWorkflowsActionHandlers, parseChain, workflowsActions as w, type WorkflowsActionPorts } from "@molis-ai/molis-work-plugin-workflows";
import { openWorkflowsStore } from "./fixtures/plugin-home-stores.js";

// The texts of a hand-over are the person's own and kept whole (decision 91); an action field's label comes from the action and is cut to 120
// characters. 😀 (U+1F600) is two UTF-16 units and one character; 尾 is one of each.
// over("a", 120) is 130 characters whose 120th is 😀; kept("a", 120) is what a cut at 120 characters leaves.
const over = (letter: string, limit: number) => letter.repeat(limit - 1) + "😀" + "尾".repeat(10);
const kept = (letter: string, limit: number) => letter.repeat(limit - 1) + "😀";
// Far over the old limits (400 / 8000 / 4000), with emoji and more than one line.
const long = (letter: string) => letter.repeat(30_000) + "😀".repeat(40) + "\n  第二行\n" + "尾".repeat(20);

const PROJECT = "project-whole-character-text";
const STATIONS = [{ plugin: "feed" }, { plugin: "pages" }];
const TICKET = { capability_id: "fixture.tickets.create", provider_id: "prov-tickets" };

interface Texts { title_template: string; body_template: string; instructions: string }
interface Flow { workflow_id: string; links: Texts[] }
interface Choice { fields: Array<{ name: string; title?: string }> }

/** The real handlers and store against two fake content stations and one fake action whose input fields are `properties`. */
async function setup(properties: Record<string, unknown> = {}) {
  const home = await mkdtemp(join(tmpdir(), "workflows-whole-character-text-"));
  const store = openWorkflowsStore(home, PROJECT);
  const content = {
    stations: async () => ["feed", "pages"].map(plugin => ({ plugin, label: plugin, icon: "x", supported: true, can_start_blank: false, receives: true })),
    resolveStation: async (station: { plugin: string }) => ({ ...station, content: { provider_id: `prov-${station.plugin}`, actions: {
      list: { capability_id: `${station.plugin}.l` }, read: { capability_id: `${station.plugin}.r` }, receive: { capability_id: `${station.plugin}.v` } } } }),
  };
  const ticket = { capability_id: TICKET.capability_id, provider: { provider_id: TICKET.provider_id, title: "工单" }, operation: "command", availability: { available: true },
    action: { title: "新建工单", description: "建一张工单", kind: "operation", effect: "local_write", audiences: ["workflow"], input_schema: { type: "object", properties } } };
  const ports: WorkflowsActionPorts = {
    ...ownPartitionStores(run => run(store)), fixedVersions: emptyFixedVersions, content: () => content, textModel: () => noWorkflowModel,
    actions: () => ({ discover: async () => [ticket], check: async () => {}, invoke: async () => { throw new Error("no action runs here"); } }),
  } as never;
  const handlers = createWorkflowsActionHandlers(PROJECT, ports);
  const call = <T = unknown>(definition: { capability_id: string }, input: unknown): Promise<T> => {
    const handler = handlers.find(item => item.capability_id === definition.capability_id)!;
    return handler.handle({ actor_id: "agent-1", project_id: PROJECT, audience: "agent", principal: { kind: "assistant" }, permissions: ["workflows:read", "workflows:write", "model:invoke"], beforeEffect: async () => {} } as never, input) as Promise<T>;
  };
  return { call, close: async () => { store.close(); await rm(home, { recursive: true, force: true }); } };
}

test("RAC-1964 the texts of a hand-over in a saved flow are kept whole: the title template, the body template and the instructions", async () => {
  const { call, close } = await setup();
  try {
    const link = { kind: "function", title_template: long("t"), body_template: long("b"), instructions: long("i") };
    const { workflow } = await call<{ workflow: Flow }>(w.create, { title: "模板", chain: { stations: STATIONS, links: [link] } });
    const saved = workflow.links[0]!;
    assert.ok(saved.title_template === long("t") && saved.body_template === long("b") && saved.instructions === long("i"));

    // That is what is stored, not only what the call answered.
    const read = (await call<{ workflow: Flow }>(w.get, { id: workflow.workflow_id })).workflow.links[0]!;
    assert.ok(read.title_template === long("t") && read.body_template === long("b") && read.instructions === long("i"));
  } finally { await close(); }
});

test("RAC-1965 a template is kept exactly as written, blanks included; what is not a string is an empty text", () => {
  const parse = (link: Record<string, unknown>) => parseChain({ stations: STATIONS, links: [link] }).links[0]!;
  const texts = (link: Texts) => [link.title_template, link.body_template, link.instructions];
  const full = ["😀".repeat(401), "😀".repeat(8001), " 把这条 整理一下 \n"];
  assert.deepEqual(texts(parse({ kind: "function", title_template: full[0], body_template: full[1], instructions: full[2] })), full);
  assert.deepEqual(texts(parse({ kind: "ai", title_template: 5, body_template: null, instructions: " 把这条 整理一下 " })), ["", "", " 把这条 整理一下 "]);
});

test("RAC-1966 the label of an action's input field is cut to 120 whole characters, whether it comes from the field's title or from its description", async () => {
  const { call, close } = await setup({
    named: { type: "string", title: over("t", 120), description: "不用这一条" },
    described: { type: "string", description: over("d", 120) },
  });
  try {
    const { items: actions } = await call<{ items: Choice[] }>(w.actionSteps, {});
    const titles = Object.fromEntries(actions[0]!.fields.map(field => [field.name, field.title]));
    assert.equal(titles.named, kept("t", 120));
    assert.equal(titles.described, kept("d", 120));
  } finally { await close(); }
});

test("RAC-1967 a field label that fits is kept as it was, one character over is cut, and a field without a title or a description has no label", async () => {
  const { call, close } = await setup({
    exact: { type: "string", title: "😀".repeat(120) },
    longer: { type: "string", title: "😀".repeat(121) },
    described: { type: "string", description: "😀".repeat(121) },
    short: { type: "string", title: "标题", description: "不用这一条" },
    bare: { type: "string" },
  });
  try {
    const { items: actions } = await call<{ items: Choice[] }>(w.actionSteps, {});
    const titles = Object.fromEntries(actions[0]!.fields.map(field => [field.name, field.title]));
    // 120 emoji is 240 UTF-16 units: it fits.
    assert.equal(titles.exact, "😀".repeat(120));
    assert.equal(titles.longer, "😀".repeat(120));
    assert.equal(titles.described, "😀".repeat(120));
    assert.equal(titles.short, "标题");
    assert.equal(titles.bare, undefined);
  } finally { await close(); }
});
