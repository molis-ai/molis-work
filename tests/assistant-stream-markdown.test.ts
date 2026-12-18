import assert from "node:assert/strict";
import test from "node:test";
import { assistantTextHtml, assistantTextStream } from "@molis-ai/molis-work-app-workbench";
import { pageText } from "./fixtures/page-text.js";

test("CUI-01 CUI-03: every streamed Markdown prefix equals a fresh render including ambiguous list, table, quote and fence tails", () => {
  const say = pageText("zh");
  const fence = String.fromCharCode(96).repeat(3);
  const source = [
    "## 测试", "", "**正在加粗**，链接 [a](https://example.org/)。", "",
    "-少一个空格", "- 条目", "", "- 同一组", "  - 子项", "  同一项的下一行", "",
    "A | B", ":--|--:", "12|34", "", "> 说明", "> " + fence + "js", "> let a;", "> " + fence,
    "正文 <img>", fence, '{"a":"</div>"}', fence, "", "~~~ts", "let a: number;", "", "~~~",
    "---", "🪴 结尾", "",
  ];
  for (const eol of ["\n", "\r\n", "\r"]) {
    const draw = assistantTextStream([], say);
    let html = "", text = "", sealed = 0;
    for (const char of source.join(eol)) {
      const part = draw(char);
      assert.ok(part.from >= sealed && part.from <= html.length);
      sealed = part.from;
      text += char;
      html = html.slice(0, sealed) + part.html;
      assert.equal(html, assistantTextHtml(text, [], say), JSON.stringify(text));
    }
    assert.ok(sealed > html.length / 2, "closed blocks really left the suffix");
  }
});

test("CUI-01: closed paragraphs and fences leave the wire and are never tokenized again", () => {
  const say = pageText("en");
  let read = 0;
  const draw = assistantTextStream([], (key, args) => { read++; return say(key, args); });
  const prelude = "Text\n\n".repeat(1000) + "~~~ts\n" + "let n = 12;\n".repeat(24) + "~~~\n";
  const first = draw(prelude);
  assert.ok(read > 0);
  read = 0;
  const next = draw("first word");
  assert.equal(first.html.slice(0, next.from) + next.html, assistantTextHtml(prelude + "first word", [], say));
  assert.equal(next.keep, 1001, "the browser can leave all closed blocks untouched");
  assert.equal(read, 0);
  assert.ok(next.html.length < first.html.length / 100);
});
