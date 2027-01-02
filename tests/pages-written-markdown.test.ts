import assert from "node:assert/strict";
import test from "node:test";
import { blocksFromMarkdown, nodesToMarkdown, pagesNodeJSON, pagesSchema } from "@molis-ai/molis-work-plugin-pages";
import { toMarkdown } from "../plugins/native/pages/dist/editor-browser.js";
import { convertImportContent } from "../plugins/native/pages/dist/import-content.js";
import { documentMarkdown } from "../plugins/native/pages/dist/markdown.js";

// Text pasted, drafted by a model or handed over by a workflow goes through the converter a file import uses, with nothing in it dropped.

type Block = { type: string; text?: string; attrs?: Record<string, unknown>; content?: Block[] };
const only = (type: string, content: unknown[], attrs?: Record<string, unknown>) => attrs ? { type, attrs, content } : { type, content };
const p = (...parts: unknown[]) => only("paragraph", parts), item = (...parts: unknown[]) => only("list_item", parts);
/** The block without the attributes every block carries, so an expected document reads as what the person sees. */
const seen = (block: Block): unknown => {
  if (block.type === "text") return block.text;
  const { order, checked, level, href, title } = block.attrs ?? {};
  const attrs = Object.fromEntries(Object.entries({ order: block.type === "ordered_list" ? order : undefined, checked, level, href, title }).filter(([, value]) => value !== undefined && value !== ""));
  return only(block.type, (block.content ?? []).map(seen), Object.keys(attrs).length ? attrs : undefined);
};
const read = (text: string) => blocksFromMarkdown(text)?.map(block => seen(pagesNodeJSON(block) as Block)) ?? null;

test("a numbered line keeps its number, and nested items stay nested", () => {
  assert.deepEqual(read("2026. 第一季度复盘"), [only("ordered_list", [item(p("第一季度复盘"))], { order: 2026 })]);
  assert.deepEqual(read("3. 三\n4. 四"), [only("ordered_list", [item(p("三")), item(p("四"))], { order: 3 })]);
  assert.deepEqual(read("1. 甲\n   - 子\n2. 乙"), [only("ordered_list", [item(p("甲"), only("bullet_list", [item(p("子"))])), item(p("乙"))], { order: 1 })]);
  assert.deepEqual(read("- [x] 甲\n  - [ ] 子"), [only("task_list", [only("task_item", [p("甲"), only("task_list", [only("task_item", [p("子")], { checked: false })])], { checked: true })])]);
});

test("a deliberately blank last line in a fenced block remains in its code", () => {
  const source = ["```ts", "const value = 1;", "", "```"].join("\n");
  assert.equal(blocksFromMarkdown(source)?.[0].textContent, "const value = 1;\n");
});

test("what is not Markdown structure stays as it was written", () => {
  assert.deepEqual(read("# 题\n第一行\n第二行\n\n    缩进"), [only("heading", ["题"], { level: 1 }), p("第一行"), p("第二行"), p("缩进")]);
  assert.deepEqual(read("- List<String> 与 <b>x</b>"), [only("bullet_list", [item(p("List<String> 与 <b>x</b>"))])]);
  assert.deepEqual(read("# 题\n约 3~5 天，6~8 人\nC:\\_build　中间"), [only("heading", ["题"], { level: 1 }), p("约 3~5 天，6~8 人"), p("C:\\_build　中间")]);
  assert.deepEqual(read("前一行\n---\n[坏](javascript:alert(1))"), [p("前一行"), only("horizontal_rule", []), p("[坏](javascript:alert(1))")]);
  assert.equal(read("普通的一句\n又一句 <b>x</b>"), null, "plain text is not converted at all");
});

test("a to-do without a bullet and a link alone on its line are a to-do and a card", () => {
  assert.deepEqual(read("1. 甲\n\n[] 待办\n[x] 完成"), [only("ordered_list", [item(p("甲"))], { order: 1 }),
    only("task_list", [only("task_item", [p("待办")], { checked: false }), only("task_item", [p("完成")], { checked: true })])]);
  assert.deepEqual(read("前\n[文档](https://molis.ai/docs)\n后"), [p("前"), only("bookmark", [], { href: "https://molis.ai/docs", title: "文档" }), p("后")]);
});

test("the Markdown file a person downloads holds the pictures kept in the document; the text a model reads only names them", () => {
  const src = "data:image/png;base64,iVBORw0KGgo=";
  const image = pagesSchema.node("image", { src, alt: "封面" });
  const doc = pagesSchema.node("doc", null, [image, pagesSchema.node("blockquote", null, [image]),
    pagesSchema.node("bullet_list", null, [pagesSchema.node("list_item", null, [pagesSchema.node("paragraph", null, [pagesSchema.text("甲")]), image])])]);
  const picture = `![封面](${src})`;
  assert.equal(toMarkdown({ type: "doc", ...pagesNodeJSON(doc) }), `${picture}\n\n> ${picture}\n\n- 甲\n  ${picture}\n`);
  const text = nodesToMarkdown(doc.content.content);
  assert.equal(text, "![封面]\n\n> ![封面]\n\n- 甲\n  ![封面]");
});

test("table cell breaks survive Markdown download, draft sharing and file import without splitting rows", () => {
  const body = only("doc", [only("table", [
    only("table_row", [only("table_header", [p({ type: "text", text: "记录" })]), only("table_header", [p({ type: "text", text: "日期" })])]),
    only("table_row", [
      only("table_cell", [
        p({ type: "text", text: "甲|乙" }, { type: "hard_break" }, { type: "text", text: "丙\r\n\r丁\n戊" }),
        p({ type: "text", text: "末行" }),
      ]),
      only("table_cell", [p({ type: "text", text: "周一" })]),
    ]),
  ])]);
  const expected = "| 记录 | 日期 |\n| --- | --- |\n| 甲\\|乙<br>丙<br><br>丁<br>戊<br>末行 | 周一 |";
  const file = toMarkdown(body);
  assert.equal(file, expected + "\n");
  assert.equal(documentMarkdown(body, { draft: true }), expected);
  const imported = convertImportContent({ name: "记录.md", format: "markdown", content: file });
  const table = pagesSchema.nodeFromJSON(imported.body).child(0);
  assert.equal(table.childCount, 2);
  const row = table.child(1), cell = row.child(0);
  assert.equal(row.childCount, 2);
  assert.equal(row.child(1).textContent, "周一");
  assert.equal(cell.textBetween(0, cell.content.size, "\n", "\n"), "甲|乙\n丙\n\n丁\n戊\n末行");
});

for (const code of [false, true]) test(`Markdown tables keep literal breaks and backslashes before pipes in ${code ? "inline code" : "text"}`, () => {
  const original = ["a\\|b", "c\\\\|d", "<br>", "e<br/>f", "g<BR />h", "i\\<br>j", "k\\"];
  const text = (value: string) => pagesSchema.text(value, code ? [pagesSchema.mark("code")] : []);
  const row = (value: string, index: number) => {
    const cell = index ? "table_cell" : "table_header";
    return pagesSchema.node("table_row", null, [
      pagesSchema.node(cell, null, [pagesSchema.node("paragraph", null, [text(value), pagesSchema.node("hard_break"), text("末行")])]),
      pagesSchema.node(cell, null, [pagesSchema.node("paragraph", null, [pagesSchema.text("相邻列" + index)])]),
    ]);
  };
  const body = pagesNodeJSON(pagesSchema.node("doc", null, [pagesSchema.node("table", null, original.map(row))]));
  const file = toMarkdown(body);
  assert.equal(documentMarkdown(body, { draft: true }), file.trimEnd());
  const imported = convertImportContent({ name: "表格.md", format: "markdown", content: file });
  const table = pagesSchema.nodeFromJSON(imported.body).child(0);
  assert.equal(table.childCount, original.length);
  table.forEach((tr, _, index) => {
    assert.equal(tr.childCount, 2);
    const cell = tr.child(0);
    assert.equal(tr.child(1).textContent, "相邻列" + index);
    assert.equal(cell.textBetween(0, cell.content.size, "\n", "\n"), original[index] + "\n末行");
    assert.equal(cell.firstChild!.firstChild!.marks.some(mark => mark.type.name === "code"), code);
  });
});

test("toMarkdown strips internal links, comment marks and internal attributes while keeping external links and pictures", () => {
  const src = "data:image/png;base64,iVBORw0KGgo=";
  const body = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { note: "PRIVATE-note", id: "PRIVATE-block", copy_of: "PRIVATE-copy" },
        content: [
          { type: "text", text: "正文", marks: [{ type: "comment", attrs: { id: "PRIVATE-mark", text: "PRIVATE-comment" } }] },
          { type: "text", text: " 内部", marks: [{ type: "link", attrs: { href: "/projects/PRIVATE-project/?openPlugin=x" } }] },
          { type: "text", text: " 锚点", marks: [{ type: "link", attrs: { href: "#PRIVATE-section" } }] },
          { type: "text", text: " " },
          { type: "text", text: "外链", marks: [{ type: "link", attrs: { href: "https://example.com/public" } }] },
          { type: "text", text: " " },
          { type: "page_mention", attrs: { page_id: "PRIVATE-page", title: "Venue" } },
        ],
      },
      { type: "image", attrs: { src, alt: "封面" } },
      { type: "paragraph" },
      { type: "bookmark", attrs: { href: "/projects/PRIVATE-project/?openPlugin=x", title: "项目内资料" } },
      { type: "image", attrs: { src: "picture:" + "0".repeat(64), alt: "图", caption: "北门\n  朝南" } },
    ],
  };
  const exported = toMarkdown(body);
  assert.equal(exported, `正文 内部 锚点 [外链](https://example.com/public) @Venue\n\n![封面](${src})\n\n\n\n项目内资料\n\n![图]\n\n北门\n  朝南\n`);
  assert.doesNotMatch(exported, /PRIVATE|openPlugin/u);
});
