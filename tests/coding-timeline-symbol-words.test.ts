// A4-1 的界面一面：代码理解的工具名带回合作用域（`coding.find-symbol-<scope>`），时间线只显示人话，不露内部名。

import assert from "node:assert/strict";
import test from "node:test";
import { buildRoundMaterialsHtml, codingTimelineWords, createCodingPlugin } from "@molis-ai/molis-work-plugin-coding";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pagePack, pageText, withPageText } from "./fixtures/page-text.js";

test("A4-1: the scoped symbol tool reads as its own kind, never as the internal name", () => {
  const seen: string[] = [];
  const words = codingTimelineWords((key) => { seen.push(key); return key; });
  const scoped = words.named("coding.find-symbol-0123456789abcdef");
  assert.equal(scoped.key, "find-symbol");
  assert.equal(scoped.verb, "coding.call.find-symbol");
  assert.equal(scoped.doing, "coding.call.find-symbol.doing");
  assert.ok(seen.includes("coding.call.find-symbol"), "the words come from the language files");
});

test("a full pool reads as the Home handling too much at once; the runtime's other size limits read as too much for one step, not as the turn's budget", () => {
  const words = codingTimelineWords(key => key);
  const failureOf = (message: string) => words.FAILURES.find(([pattern]) => pattern.test(message))?.[1];
  const full = "RESOURCE_CAPACITY_FULL: Publishing this resource would pass the total capacity limit.";
  assert.equal(failureOf(full), "coding.failure.room");
  const restore = installTextForTest({ locale: "en", packs: [pagePack("coding", "en")] });
  try {
    assert.match(words.toolHint("RESOURCE_CAPACITY_FULL"), /handling too much at once/, "the tool call says why in words");
    assert.equal(words.toolHint(full), "", "ordinary output beginning with the same code is left as written");
  } finally { restore(); }
  // The pool's earlier words under the earlier code no longer read as the pool being full.
  for (const other of ["RESOURCE_LIMIT_EXCEEDED: Publishing this resource would pass the total capacity limit.", "RESOURCE_LIMIT_EXCEEDED: A single resource may not exceed 1048576 bytes.", "RESOURCE_LIMIT_EXCEEDED: Only 64 staged resources may be open at once."]) {
    assert.equal(failureOf(other), "coding.failure.too-large", other);
    assert.equal(words.toolHint(other), "", other);
  }
  assert.equal(failureOf("AGENT_BUDGET_EXCEEDED: this turn used its allowance"), "coding.failure.budget", "the turn's own budget keeps its words");
});


test("a frozen catalog keeps its registered display title on language changes, including a Host-split part", () => {
  const prompt = createCodingPlugin().manifest.prompts!.find(item => item.prompt_id === "coding.auto-skill-catalog");
  assert.ok(prompt && "key" in prompt.title);
  const run = { frozen: { text_materials: [
    { material_id: "coding-auto-skills", title: "An edited first line" },
    { material_id: "coding-auto-skills.2", title: "An edited first line (2)" },
    { material_id: "knowledge-catalog", title: "Only a model-facing label" },
    { material_id: "page:actual@2", title: "Person’s own title" },
  ] }, activity: [] };
  for (const locale of ["zh", "en", "ja"] as const) {
    const words = pageText(locale, "coding");
    const card = withPageText(locale, ["coding"], () => buildRoundMaterialsHtml(run));
    assert.equal(card.split(words(prompt.title.key!)).length, 3);
    assert.ok(card.includes(words("coding.material.knowledge-catalog")));
    assert.ok(card.includes("Person’s own title"));
    assert.ok(!card.includes("An edited first line") && !card.includes("Only a model-facing label"));
  }
});
