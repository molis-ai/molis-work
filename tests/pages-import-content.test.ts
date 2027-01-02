import assert from "node:assert/strict";
import test from "node:test";
import { convertImportContent, MAX_IMPORT_CONTENT_BYTES } from "../plugins/native/pages/dist/import-content.js";
import { pagesSchema } from "@molis-ai/molis-work-plugin-pages";
import type { Node } from "prosemirror-model";

function convert(content: string, format: "markdown" | "html" | "text" | "csv" = "markdown", name = "导入文档.md") {
  const converted = convertImportContent({ content, format, name });
  const doc = pagesSchema.nodeFromJSON(converted.body);
  doc.check();
  return { ...converted, doc };
}

function nodesOfType(doc: Node, type: string): Node[] {
  const nodes: Node[] = [];
  doc.descendants((node) => { if (node.type.name === type) nodes.push(node); });
  return nodes;
}

test("Markdown preserves editable headings, inline marks, blockquote, code and separators", () => {
  const { title, doc, warnings } = convert([
    "# 中文项目计划", "", "正文有 **加粗**、*斜体*、~~删除~~、`内联代码`、<u>下划线</u>和[官网](https://example.com/path)。", "",
    "#### 细节", "", "> 引用正文", "", "```ts", "const message = '你好';", "```", "", "---",
  ].join("\n"));
  assert.equal(title, "中文项目计划");
  assert.deepEqual(nodesOfType(doc, "heading").map((node) => node.attrs.level), [1, 3]);
  for (const type of ["strong", "em", "strike", "code", "underline", "link"]) {
    assert.ok(nodesOfType(doc, "text").some((node) => node.marks.some((mark) => mark.type.name === type)), type);
  }
  assert.equal(nodesOfType(doc, "code_block")[0].attrs.language, "typescript");
  assert.equal(nodesOfType(doc, "code_block")[0].textContent, "const message = '你好';");
  assert.equal(nodesOfType(doc, "blockquote")[0].textContent, "引用正文");
  assert.equal(nodesOfType(doc, "horizontal_rule").length, 1);
  assert.ok(warnings.some((warning) => warning.includes("level 3")));
});

test("Markdown preserves nested lists, checked tasks, mixed list items and ordered starts", () => {
  const { doc } = convert("3. 第三项\n   - 子项\n     - 孙项\n4. 第四项\n\n- [x] 已完成\n  - [ ] 子任务\n- 普通项目\n- [ ] 未完成");
  assert.equal(nodesOfType(doc, "ordered_list")[0].attrs.order, 3);
  assert.equal(nodesOfType(doc, "bullet_list").length, 3);
  assert.deepEqual(nodesOfType(doc, "task_item").map((node) => node.attrs.checked), [true, false, false]);
  assert.equal(nodesOfType(doc, "task_list").length, 3);
  assert.ok(doc.textContent.includes("孙项"));
  assert.ok(doc.textContent.includes("普通项目"));
});

test("Notion HTML preserves title, styled text, checkbox state, tables and readable relative links", () => {
  const { title, doc, warnings } = convert(`<!DOCTYPE html><html><head><title>备用标题</title><style>body {color:red}</style></head><body>
    <article><h1>知识库导出</h1><p><span style="font-weight:700;font-style:italic;text-decoration:underline">重点</span></p>
    <ul class="to-do-list"><li><span class="checkbox checkbox-on"></span>已完成</li><li><span class="checkbox checkbox-off"></span>未完成</li></ul>
    <table><thead><tr><th>名称</th><th>进度</th></tr></thead><tbody><tr><td><p>文档</p></td><td>完成</td></tr></tbody></table>
    <p><a href="子页面%20abcdef1234567890.md">子页面</a></p></article></body></html>`, "html");
  assert.equal(title, "知识库导出");
  assert.equal(nodesOfType(doc, "table_row").length, 2);
  assert.deepEqual(nodesOfType(doc, "task_item").map((node) => node.attrs.checked), [true, false]);
  assert.ok(doc.textContent.includes("子页面 abcdef1234567890.md"));
  assert.equal(nodesOfType(doc, "text").find((node) => node.text === "重点")?.marks.length, 3);
  assert.ok(warnings.some((warning) => warning.includes("relative links")));
});

test("title falls back to HTML title or decoded filename without a Notion UUID", () => {
  assert.equal(convert("<head><title>导出的飞书文档</title></head><p>内容</p>", "html").title, "导出的飞书文档");
  assert.equal(convert("内容", "markdown", "archive/中文%20计划 0123456789abcdef0123456789abcdef.md").title, "中文 计划");
  assert.equal(convert("内容", "text", "文档 12345678-1234-1234-1234-123456789abc.txt").title, "文档");
});

test("a leading H1 used as the adopted title is preserved in the body with its inline marks (Dec 91)", () => {
  const { title, doc } = convert("# **项目计划**\n\n正文\n\n# 项目计划");
  assert.equal(title, "项目计划");
  assert.equal(doc.firstChild?.type.name, "heading");
  assert.equal(doc.firstChild?.attrs.level, 1);
  assert.equal(doc.firstChild?.textContent, "项目计划");
  assert.ok(doc.firstChild?.firstChild?.marks.some((mark) => mark.type.name === "strong"));
  assert.equal(doc.child(1).type.name, "paragraph");
  assert.equal(doc.child(1).textContent, "正文");
  assert.equal(nodesOfType(doc, "heading").length, 2);
  assert.equal(nodesOfType(doc, "heading")[1].textContent, "项目计划");

  const html = convert("<article><h1>HTML 标题</h1><p>HTML 正文</p></article>", "html");
  assert.equal(html.title, "HTML 标题");
  assert.equal(nodesOfType(html.doc, "heading").length, 1);
  assert.equal(html.doc.firstChild?.type.name, "heading");
  assert.equal(html.doc.firstChild?.textContent, "HTML 标题");
  assert.equal(html.doc.child(1).textContent, "HTML 正文");
});

test("title-only imports retain the leading H1 block instead of clearing the body (Dec 91)", () => {
  for (const [content, format] of [["# 只有标题", "markdown"], ["<h1>只有标题</h1>", "html"]] as const) {
    const { title, doc } = convert(content, format);
    assert.equal(title, "只有标题");
    assert.equal(doc.childCount, 1);
    assert.equal(doc.firstChild?.type.name, "heading");
    assert.equal(doc.firstChild?.attrs.level, 1);
    assert.equal(doc.textContent, "只有标题");
  }
});

test("non-leading headings and headings with additional imported content stay in the body", () => {
  const later = convert("引言\n\n# 标题");
  assert.equal(later.title, "标题");
  assert.equal(nodesOfType(later.doc, "heading").length, 1);

  const secondLevel = convert("<h2>标题</h2><h1>标题</h1>", "html");
  assert.deepEqual(nodesOfType(secondLevel.doc, "heading").map((node) => node.attrs.level), [2, 1]);

  const linked = convert('<h1><a href="child.md">入口</a></h1><p>说明</p>', "html");
  assert.equal(linked.title, "入口");
  assert.equal(linked.doc.firstChild?.type.name, "heading");
  assert.equal(linked.doc.firstChild?.textContent, "入口 (child.md)");
});

test("title deduplication retains first headings that carry navigable links", () => {
  for (const [content, format] of [
    ['<h1><a href="https://example.com/spec">外部规范</a></h1><p>正文</p>', "html"],
    ["# [外部规范](https://example.com/spec)\n\n正文", "markdown"],
  ] as const) {
    const { title, doc } = convert(content, format);
    assert.equal(title, "外部规范");
    assert.equal(doc.firstChild?.type.name, "heading");
    assert.equal(doc.firstChild?.firstChild?.marks.find((mark) => mark.type.name === "link")?.attrs.href, "https://example.com/spec");
  }
});

test("block-level anchors retain relative paths and apply the same URL safety rules", () => {
  const { doc, warnings } = convert('<a href="child-page.md"><div>子页面</div></a><a href="资料/%E8%AF%B4%E6%98%8E.md"><section><p>说明文档</p></section></a><a href="https://example.com/spec"><div>外部规范</div></a><a href="javascript:alert(1)"><div>不安全链接</div></a>', "html");
  assert.ok(doc.textContent.includes("子页面 (child-page.md)"));
  assert.ok(doc.textContent.includes("说明文档 (资料/说明.md)"));
  assert.ok(warnings.some((warning) => warning.includes("relative links")));
  assert.ok(warnings.some((warning) => warning.includes("Unsafe")));
  const links = nodesOfType(doc, "text").flatMap((node) => node.marks.filter((mark) => mark.type.name === "link"));
  assert.deepEqual(links.map((mark) => mark.attrs.href), ["https://example.com/spec"]);
  assert.ok(!JSON.stringify(doc.toJSON()).includes("javascript:"));
});

test("HTML scripts and unsafe URLs never survive as executable content", () => {
  const { doc, warnings } = convert(`<p onclick="alert(1)">安全<script>throw new Error('must not run')</script>
    <a href="javascript:alert(1)">恶意链接</a><a href="data:text/html;base64,SGVsbG8=">数据</a>
    <a href="https://example.com/?a=1&amp;b=2">正常链接</a><img src="data:image/png;base64,AAAA" alt="内嵌图片"></p>`, "html");
  const json = JSON.stringify(doc.toJSON());
  assert.ok(!json.includes("javascript:"));
  assert.ok(!json.includes("must not run"));
  assert.ok(!json.includes("onclick"));
  assert.ok(!json.includes("base64"));
  const links = nodesOfType(doc, "text").flatMap((node) => node.marks.filter((mark) => mark.type.name === "link"));
  assert.deepEqual(links.map((mark) => mark.attrs.href), ["https://example.com/?a=1&b=2"]);
  assert.ok(warnings.some((warning) => warning.includes("Unsafe")));
  assert.ok(warnings.some((warning) => warning.includes("Scripts")));
});

test("images and embeds remain visible as safe links or explicit placeholders", () => {
  const { doc, warnings } = convert('![远程图](https://example.com/photo.png)\n\n![本地图](assets/图片.png)\n\n<iframe src="https://example.com/embed" title="演示"></iframe>');
  assert.ok(doc.textContent.includes("Image: 远程图"));
  assert.ok(doc.textContent.includes("assets/图片.png"));
  assert.ok(doc.textContent.includes("Embedded content: 演示"));
  assert.equal(nodesOfType(doc, "text").flatMap((node) => node.marks.filter((mark) => mark.type.name === "link")).length, 2);
  const embedded = 'data:image/png;base64,iVBORw0KGgo=';
  const mixed = convert(`<img src="${embedded}" alt="图一"><img src="https://example.org/also.png" alt="图二">`, "html");
  assert.deepEqual(nodesOfType(mixed.doc, "image").map(node => node.attrs.src), [embedded]);
  assert.ok(mixed.doc.textContent.includes("图二"));
  assert.equal(mixed.warnings.length, 1);
  assert.ok(warnings.includes(mixed.warnings[0]));
  for (const [type, bytes] of [["webp", "RIFF\x10\x00\x00\x00WAVEfmt "], ["gif", "GIF89b\x01\x00\x01\x00"]] as const) {
    const src = "data:image/" + type + ";base64," + Buffer.from(bytes, "latin1").toString("base64");
    const bad = convert('<img src="' + src + '" alt="附件">', "html");
    assert.equal(nodesOfType(bad.doc, "image").length, 0);
    assert.ok(bad.doc.textContent.includes("附件"));
    assert.ok(bad.warnings.length > 0);
  }
});

test("relative path labels decode Chinese and spaces without changing link safety", () => {
  const { doc } = convert("[说明](文档/使用说明.md)\n\n![图片](assets/项目%20截图.png)\n\n<a href=\"bad%E0%A4%A.md\">损坏编码</a>\n\n<a href=\"%6Aavascript%3Aalert(1)\">编码协议</a>\n\n[官网](https://example.com/%E4%B8%AD%E6%96%87)");
  assert.ok(doc.textContent.includes("文档/使用说明.md"));
  assert.ok(doc.textContent.includes("assets/项目 截图.png"));
  assert.ok(doc.textContent.includes("bad%E0%A4%A.md"));
  assert.ok(doc.textContent.includes("javascript:alert(1)"));
  const links = nodesOfType(doc, "text").flatMap((node) => node.marks.filter((mark) => mark.type.name === "link"));
  assert.deepEqual(links.map((mark) => mark.attrs.href), ["https://example.com/%E4%B8%AD%E6%96%87"]);
});

test("Markdown GFM tables remain editable tables and block embeds remain visible", () => {
  const { doc } = convert("| 名称 | 进度 |\n| --- | --- |\n| **文档** | [完成](https://example.com) |\n\n<object data=\"https://example.com/file.pdf\"><p>附件回退内容</p></object>");
  assert.equal(nodesOfType(doc, "table_row").length, 2);
  assert.equal(nodesOfType(doc, "table_header").length, 2);
  assert.ok(doc.textContent.includes("Embedded content: object"));
  assert.ok(nodesOfType(doc, "text").some((node) => node.marks.some((mark) => mark.attrs.href === "https://example.com/file.pdf")));
});

test("merged tables and unsupported cell blocks keep all text with explicit warnings", () => {
  const { doc, warnings } = convert(`<table><caption>销售数据</caption><tr><th colspan="2">总览</th></tr><tr>
    <td rowspan="2"><h2>标题</h2><ul><li>一</li><li><a href="https://example.com">二</a></li></ul></td><td>三</td></tr><tr><td>四</td></tr></table>`, "html");
  assert.ok(doc.textContent.includes("销售数据"));
  for (const text of ["总览", "标题", "一", "二", "三", "四"]) assert.ok(doc.textContent.includes(text));
  assert.ok(warnings.some((warning) => warning.includes("Merged table cells")));
  assert.ok(warnings.some((warning) => warning.includes("converted to paragraphs")));
  assert.deepEqual(nodesOfType(doc, "table_row").map((node) => node.childCount), [2, 2, 2]);
});

test("CSV preserves quoted commas, newlines, quotes, BOM and uneven rows", () => {
  const { doc, warnings } = convert('\uFEFF名称,说明\r\n项目,"第一行,逗号\n第二行"\r\n引号,"他说""你好"""\r\n末行\r\n', "csv", "数据.csv");
  assert.equal(nodesOfType(doc, "table_row").length, 4);
  assert.equal(nodesOfType(doc, "table_header").length, 2);
  assert.ok(doc.textContent.includes("第一行,逗号"));
  assert.ok(doc.textContent.includes('他说"你好"'));
  assert.equal(nodesOfType(doc, "hard_break").length, 1);
  assert.ok(warnings.some((warning) => warning.includes("different column counts")));
  const name = "数据  {name}.csv";
  assert.throws(() => convert('列\n"未闭合', "csv", name), { code: "pages.invalid", text_key: "pages.error.csv-open-quote", text_args: { name } });
  assert.throws(() => convert('列\n"值"非法', "csv"), { code: "pages.invalid", text_key: "pages.error.csv-after-quote" });
});

test("plain text preserves line breaks and literal markup without interpreting HTML", () => {
  const { doc } = convert("第一行\r\n第二行\r\n\r\n<script>这是文字</script>", "text");
  assert.equal(doc.childCount, 2);
  assert.equal(nodesOfType(doc, "hard_break").length, 1);
  assert.ok(doc.textContent.includes("<script>这是文字</script>"));
});

test("plain text preserves blank lines, spaces, indentation and line breaks", () => {
  const original = "正文\n\n\n\n    第二段\n\t \n尾段";
  const { doc } = convert(original, "text");
  assert.equal(doc.content.content.map(block => block.textBetween(0, block.content.size, "", "\n")).join("\n\n"), original);
});

test("only actual image blocks are excluded from an imported document's text size", () => {
  const data = "data:image/png;base64,iVBORw0KGgoA" + "A".repeat(MAX_IMPORT_CONTENT_BYTES);
  for (const format of ["text", "csv", "html"] as const) {
    assert.throws(() => convert(data, format), { code: "pages.invalid", text_key: "pages.error.import-too-large" });
  }
  const image = convert('<img src="' + data + '">', "html").doc.firstChild!;
  assert.equal(image.type.name, "image");
  assert.equal(image.attrs.src.length, data.length);
});

test("empty, oversized, excessively nested and expansion-heavy imports are rejected", () => {
  assert.throws(() => convert(" \n\t"), { code: "pages.invalid", text_key: "pages.error.import-empty" });
  assert.throws(() => convert("<script>1</script><p> </p>", "html"), { code: "pages.invalid", text_key: "pages.error.import-no-content" });
  assert.throws(() => convert("a".repeat(MAX_IMPORT_CONTENT_BYTES + 1), "text"), { code: "pages.invalid", text_key: "pages.error.import-too-large", text_args: { name: "导入文档.md", limit: 1 } });
  assert.throws(() => convert("<div>".repeat(90) + "正文" + "</div>".repeat(90), "html"), { code: "pages.invalid", text_key: "pages.error.import-depth" });
  assert.throws(() => convert("a,".repeat(200) + "a\n" + "a\n".repeat(200), "csv"), { code: "pages.invalid", text_key: "pages.error.import-table-size", text_args: { name: "导入文档.md", limit: 10_000 } });
});

test("RAC-1687: a long imported title is kept whole, and the leading heading remains in the body (Dec 91)", () => {
  const wide = (count: number) => "🟢".repeat(count);
  const { title, doc, warnings } = convert("# 题" + "长标题".repeat(1000) + wide(500) + "\n\n正文");
  assert.equal(title, "题" + "长标题".repeat(1000) + wide(500));
  assert.deepEqual(warnings, []);
  assert.equal(doc.firstChild?.type.name, "heading", "the leading heading is preserved in the body");
  assert.equal(doc.firstChild?.textContent, title);
  assert.equal(doc.child(1).type.name, "paragraph");
  assert.equal(doc.child(1).textContent, "正文");
});

test("one tilde between numbers is a range and stays as written; two strike the text through", () => {
  const { doc } = convert("工期 3~5天，返工 6~8天，~~作废~~");
  assert.equal(doc.textContent, "工期 3~5天，返工 6~8天，作废");
  const struck: string[] = [];
  doc.descendants(node => { if (node.marks.some(mark => mark.type.name === "strike")) struck.push(node.text!); });
  assert.deepEqual(struck, ["作废"]);
});
