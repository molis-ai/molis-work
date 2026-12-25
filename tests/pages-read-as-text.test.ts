import assert from "node:assert/strict";
import test from "node:test";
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
const BODY = { type: "doc", content: [
  { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "采购" }] },
  { type: "bullet_list", content: ["买牛奶", "寄快递"].map(text => ({ type: "list_item", content: [words(text)] })) },
  { type: "table", content: [row("table_header", "姓名", "分数"), row("table_cell", "张三", "90")] },
] };

test("an AI, a workflow and the project's knowledge read a document with its headings, lists and tables", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("文档", [builtinPluginUuid("pages")]);
  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference), agent: ActionCallContext = { ...person, actor_id: "agent:assistant", audience: "agent", principal: { kind: "assistant" } };
  const as = (caller: ActionCallContext) => async <I, O>(definition: ActionDefinition<I, O>, input: I) => await client.invoke(caller, definition, input) as O;
  const { document } = await as(person)(pagesActions.create, { title: "清单", body: BODY as never });
  const text = (await as(agent)(pagesActions.subject, { subject_id: document.id })).content;
  assert.match(text, /^## 采购$/mu);
  assert.match(text, /^- 买牛奶\n- 寄快递$/mu);
  assert.match(text, /^\| 姓名 \| 分数 \|$/mu);
  assert.equal(((await client.invoke({ ...person, audience: "workflow" }, pagesContentActions.read!, { item_id: document.id } as never)) as { body: string }).body, text);
  await untilSetup(async () => (await as(person)(searchActions.query, { query: "寄快递", scope: "project" })).hits.length || undefined, "the document is found by a word of its list");
  const read = await as(agent)(knowledgeActions.read, { subject: { kind: "pages_document", id: document.id } });
  assert.match(JSON.stringify(read), /- 买牛奶/u);
});

test("a rich text shown as a value keeps each item and each cell on a line of its own", () => {
  assert.equal(actionFieldValue("body", BODY), "采购\n买牛奶\n寄快递\n姓名\n分数\n张三\n90");
  assert.equal(actionFieldValue("body", { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "一" }, { type: "hard_break" }, { type: "text", text: "二", marks: [{ type: "strong" }] }] }] }), "一\n二");
});
