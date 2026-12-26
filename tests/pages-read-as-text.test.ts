import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { actionFieldValue, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { knowledgeActions } from "@molis-ai/molis-work-contracts/services/knowledge";
import { searchActions } from "@molis-ai/molis-work-contracts/services/search";
import { pagesActions, pagesContentActions } from "@molis-ai/molis-work-plugin-pages";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { untilSetup } from "./fixtures/connector-assistant-model.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

// A document says the same whoever reads it as text (E-2): an AI at the object, a workflow, the project's knowledge, the file somebody opens.

const words = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const row = (type: string, ...cells: string[]) => ({ type: "table_row", content: cells.map(text => ({ type, content: [words(text)] })) });
const mark = (text: string, type: string, attrs?: object) => ({ type: "text", text, marks: [{ type, ...(attrs ? { attrs } : {}) }] });
const SENTENCE = { type: "paragraph", content: [{ type: "text", text: "第三季度" }, mark("收入", "strong"), { type: "text", text: "增长了两成，见" }, mark("华东报表", "link", { href: "https://example.com/zebra" }), { type: "text", text: "第二页。" }] };
const BODY = { type: "doc", content: [
  { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "采购" }] },
  { type: "bullet_list", content: ["买牛奶", "寄快递"].map(text => ({ type: "list_item", content: [words(text)] })) },
  { type: "table", content: [row("table_header", "姓名", "分数"), row("table_cell", "张三", "90")] },
] };

async function pages(t: TestContext) {
  const f = await serveHomeRuntime(t), project = await f.project("文档", [builtinPluginUuid("pages")]);
  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference);
  const agent: ActionCallContext = { ...person, actor_id: "agent:assistant", audience: "agent", principal: { kind: "assistant" } };
  const as = (caller: ActionCallContext) => async <I, O>(definition: ActionDefinition<I, O>, input: I) => await client.invoke(caller, definition, input) as O;
  return { client, person, agent, as };
}

test("an AI, a workflow and the project's knowledge read a document with its headings, lists and tables", { timeout: 60_000 }, async t => {
  const { client, person, agent, as } = await pages(t);
  const { document } = await as(person)(pagesActions.create, { title: "清单", body: BODY as never });
  const text = (await as(agent)(pagesActions.subject, { subject_id: document.id })).content;
  assert.match(text, /^## 采购$/mu);
  assert.match(text, /^- 买牛奶\n- 寄快递$/mu);
  assert.match(text, /^\| 姓名 \| 分数 \|$/mu);
  assert.equal(((await client.invoke({ ...person, audience: "workflow" }, pagesContentActions.read!, { item_id: document.id } as never)) as { body: string }).body, text, "nothing in it is marked, so the file says the same");
  await untilSetup(async () => (await as(person)(searchActions.query, { query: "寄快递", scope: "project" })).hits.length || undefined, "the document is found by a word of its list");
  const read = await as(agent)(knowledgeActions.read, { subject: { kind: "pages_document", id: document.id } });
  assert.match(JSON.stringify(read), /- 买牛奶/u);
});

test("a sentence with a bold word or a link in it is found by the words a person sees, in search and in the project's knowledge; the file keeps the marks and the address", { timeout: 60_000 }, async t => {
  const { client, person, agent, as } = await pages(t);
  const { document } = await as(person)(pagesActions.create, { title: "季报", body: { type: "doc", content: [SENTENCE] } as never });
  const found = async (query: string) => (await as(person)(searchActions.query, { query, scope: "project" })).hits;
  for (const query of ["第三季度收入增长", "见华东报表第二页"]) {
    const [hit] = await untilSetup(async () => { const hits = await found(query); return hits.length ? hits : undefined; }, `the document is found by “${query}”`);
    assert.equal(hit!.snippet, "第三季度收入增长了两成，见华东报表第二页。");
    const { matches } = await as(agent)(knowledgeActions.grep, { pattern: query });
    assert.deepEqual(matches.map(match => match.text), ["第三季度收入增长了两成，见华东报表第二页。"]);
  }
  assert.equal((await client.invoke({ ...person, audience: "workflow" }, pagesContentActions.read!, { item_id: document.id } as never) as { body: string }).body, "第三季度**收入**增长了两成，见[华东报表](https://example.com/zebra)第二页。");
});

test("a rich text shown as a value keeps each item and each cell on a line of its own", () => {
  assert.equal(actionFieldValue("body", BODY), "采购\n买牛奶\n寄快递\n姓名\n分数\n张三\n90");
  assert.equal(actionFieldValue("body", { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "一" }, { type: "hard_break" }, { type: "text", text: "二", marks: [{ type: "strong" }] }] }] }), "一\n二");
});
