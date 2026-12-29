import assert from "node:assert/strict";
import test from "node:test";
import { assistantTextHtml, assistantTextStream } from "@molis-ai/molis-work-app-workbench";
import type { AssistantWorkObject } from "@molis-ai/molis-work-contracts/services/assistant";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pageText } from "./fixtures/page-text.js";

test("CUI-28: ordinary quotes keep emphasis when the closing quote arrives and when the answer is reopened", () => {
  const say = pageText("zh");
  for (const [source, expected] of [
    ["「核对封条后，**10 点前**向仓库报数。」", "「核对封条后，<strong>10 点前</strong>向仓库报数。」"],
    ["“**午前中**に確認”", "“<strong>午前中</strong>に確認”"],
    ['"by **ten**"', "&quot;by <strong>ten</strong>&quot;"],
  ] as const) {
    const draw = assistantTextStream([], say);
    let html = "";
    for (const char of source) {
      const part = draw(char);
      html = html.slice(0, part.from) + part.html;
    }
    assert.ok(html.includes(expected), html);
    assert.equal(assistantTextHtml(source, [], say), html);
  }
});

test("CUI-27/28: quoted code and object names stay literal and formatting cannot give quoted examples an action", () => {
  const say = pageText("zh"), title = "**Q4**";
  const page: AssistantWorkObject = { title, subject: { kind: "page", id: "a" }, relation: "material", state: "current",
    recorded_revision: null, current_revision: null, recorded_at: "" };
  const open = { surface: builtinPluginUuid("pages"), id: "a" };
  const sample = "「`**item**` [example](https://example.org) **<img>**」";
  const html = assistantTextHtml(sample, [], say);
  assert.ok(html.includes("<code>**item**</code>"));
  assert.ok(html.includes("<strong>&lt;img&gt;</strong>"));
  assert.ok(!html.includes("href="));
  const name = "「" + title + "」";
  const first = { ...page, open };
  const second = { ...page, subject: { kind: "page", id: "b" }, open: { ...open, id: "b" } };
  const one = assistantTextHtml(name, [first], say);
  assert.ok(one.includes('data-assistant-object="0"') && one.includes(">" + title + "</button>"));
  for (const objects of [[first, second], [{ ...page, state: "unavailable" as const }]]) {
    const held = assistantTextHtml(name, objects, say);
    assert.ok(held.includes(name) && !held.includes("<button"));
  }
});

test("CUI-27: a newer namesake never inherits an old reply link when the original is gone or unreadable", () => {
  const say = pageText("zh"), title = "**周报**", name = "「" + title + "」";
  const current: AssistantWorkObject = {
    title, subject: { kind: "page", id: "new" }, relation: "material", state: "current",
    recorded_revision: "2", current_revision: "2", recorded_at: "", open: { surface: builtinPluginUuid("pages"), id: "new" },
  };
  for (const state of ["missing", "moved", "unavailable"] as const) {
    const original: AssistantWorkObject = {
      title, subject: { kind: "page", id: "old" }, relation: "result", state,
      recorded_revision: "1", current_revision: null, recorded_at: "",
    };
    for (const objects of [[current, original], [original, current], [current, { ...original, subject: { kind: "file", id: "new" } }]]) {
      const html = assistantTextHtml(name, objects, say), draw = assistantTextStream(objects, say);
      assert.ok(html.includes(name) && !html.includes("<button"), state);
      const head = draw(name.slice(0, -1)), tail = draw(name.slice(-1));
      assert.equal(head.html.slice(0, tail.from) + tail.html, html);
    }
  }
});

test("CUI-27: a repeated subject keeps its single destination and a new destination refreshes the button", () => {
  const say = pageText("en"), title = "Report", quote = "“Report”";
  const open = { surface: builtinPluginUuid("pages"), id: "document" };
  const source: AssistantWorkObject = { title, subject: { kind: "page", id: "a" }, open, relation: "material", state: "current",
    recorded_revision: "1", current_revision: "1", recorded_at: "" };
  const initial = assistantTextHtml(quote, [source], say);
  assert.ok(initial.includes("<button"));
  assert.equal(assistantTextHtml(quote, [source, { ...source, relation: "result" }], say), initial);
  assert.equal(assistantTextHtml(quote, [{ ...source, recorded_at: "later" }], say), initial);
  const next = { ...source, open: { ...open, id: "replacement" } };
  assert.notEqual(assistantTextHtml(quote, [next], say), initial);
  assert.notEqual(assistantTextHtml(quote, [{ ...source, subject: { ...source.subject, id: "b" } }], say), initial);
  assert.ok(assistantTextHtml(quote, [source, next], say).includes(quote));
});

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
