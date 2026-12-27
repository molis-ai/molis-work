import assert from "node:assert/strict";
import test from "node:test";

import { grepLines, nameMatches, outlineOf, pathPattern, PLAIN_SECTION_CHARS } from "@molis-ai/molis-work-service-knowledge";

test("headings preserve names ending in # and remove only separated closing marks", () => {
  const doc = ["# C#", "## C## ###", "## Escaped \\#", "~~~", "# Code", "~~~", "# 次の節", "正文"].join("\r\n");
  const sections = outlineOf(doc);
  assert.deepEqual(sections.map(section => section.title), ["C#", "C##", "Escaped \\#", "次の節"]);
  assert.deepEqual(sections.map(({ line, parent }) => [line, parent]), [[1, null], [2, "h1"], [3, "h1"], [7, null]]);
  assert.equal(sections[0]!.length, doc.indexOf("# 次の節"));
  assert.equal(sections[2]!.length, doc.indexOf("# 次の節") - doc.indexOf("## Escaped"));
  assert.equal(sections.at(-1)!.start + sections.at(-1)!.length, doc.length);
});

test("a plain-text section starts and ends on a complete character or paragraph", () => {
  const prefix = "a".repeat(PLAIN_SECTION_CHARS - 1);
  const text = prefix + "📖" + "附录";
  const parts = outlineOf(text).map(({ start, length }) => text.slice(start, start + length));
  assert.deepEqual(parts, [prefix, "📖附录"]);
  const paragraph = "此段".repeat(780) + "\r\n\r\n";
  assert.equal(outlineOf(paragraph + "b".repeat(900))[0]!.length, paragraph.length);
});

test("the matched word remains visible even when lowercasing expands earlier characters", () => {
  const line = "İ".repeat(320) + "NEEDLE" + "正文".repeat(600);
  const { hits } = grepLines(line, ["needle"], 0, 10);
  assert.ok(hits[0]?.text.includes("NEEDLE"));
});

test("workspace wildcards consume Unicode characters, including names containing literal stars", () => {
  assert.equal(nameMatches("?.md", "📖.md"), true);
  assert.equal(nameMatches("??.md", "📖.md"), false);
  assert.equal(nameMatches("*.md", "* draft.md"), true);
  assert.equal(pathPattern("docs/?.md")?.matches(["docs", "𠮷.md"]), true);
});

test("each path in an expanded workspace pattern must be relative", () => {
  assert.equal(pathPattern("{docs,/other}/**"), null);
  assert.equal(pathPattern("{docs,../other}/**"), null);
  assert.equal(pathPattern("{docs,more}/**")?.matches(["more", "readme"]), true);
});
