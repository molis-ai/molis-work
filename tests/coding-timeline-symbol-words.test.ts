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

test("L7: failure explanations read structured error_code and stop_category fields, never prose regexes", () => {
  const words = codingTimelineWords(key => key);
  assert.equal(words.explainFailure({ error_code: "RESOURCE_CAPACITY_FULL" })?.titleKey, "coding.failure.room");
  assert.equal(words.explainFailure({ stop_category: "room-full" })?.titleKey, "coding.failure.room");
  assert.equal(words.explainFailure({ error_code: "RESOURCE_LIMIT_EXCEEDED", stop_category: "model-error" })?.titleKey, "coding.failure.too-large");
  assert.equal(words.explainFailure({ error_code: "AGENT_BUDGET_EXCEEDED", stop_category: "budget" })?.titleKey, "coding.failure.budget");
  assert.equal(words.explainFailure({ error_code: "AGENT_BUDGET_EXCEEDED", stop_category: "turn-limit" })?.titleKey, "coding.failure.turns");
  assert.equal(words.explainFailure({ error_code: "MODEL_NETWORK_FAILED", stop_category: "model-idle" })?.titleKey, "coding.failure.quiet");
  assert.equal(words.explainFailure({ error_code: "MODEL_NETWORK_FAILED", stop_category: "network" })?.titleKey, "coding.failure.network");
  assert.equal(words.explainFailure({ error_code: "MODEL_HTTP_ERROR", stop_category: "rate-limit" })?.titleKey, "coding.failure.rate-limit");
  assert.equal(words.explainFailure({ error_code: "MODEL_HTTP_ERROR", stop_category: "service-unavailable" })?.titleKey, "coding.failure.server");
  assert.equal(words.explainFailure({ error_code: "MODEL_HTTP_ERROR", stop_category: "auth" })?.titleKey, "coding.failure.denied");
  assert.equal(words.explainFailure({ error_code: "MODEL_HTTP_ERROR", stop_category: "model-error" })?.titleKey, "coding.failure.provider");
  assert.equal(words.explainFailure({ error_code: "CREDENTIAL_EXPIRED", stop_category: "auth" })?.titleKey, "coding.failure.credential");
  assert.equal(words.explainFailure({ error_code: "EFFECT_NOT_AUTHORIZED" })?.titleKey, "coding.failure.not-authorized");
  assert.equal(words.explainFailure({ stop_category: "time-limit" })?.titleKey, "coding.failure.timeout");
  assert.equal(words.explainFailure({ stop_category: "context-overflow" })?.titleKey, "coding.failure.context");
  assert.equal(words.explainFailure({ stop_category: "compaction-failed" })?.titleKey, "coding.failure.compaction");
  assert.equal(words.explainFailure({ error_code: "MODEL_RESPONSE_INVALID" })?.titleKey, "coding.failure.response");
  assert.equal(words.explainFailure({ stop_category: "refused" })?.titleKey, "coding.failure.refused");
  assert.equal(words.explainFailure({ stop_category: "output-truncated" })?.titleKey, "coding.failure.truncated");
  assert.equal(words.explainFailure({ stop_category: "request-refused" })?.titleKey, "coding.failure.provider");
  assert.equal(words.explainFailure({ stop_category: "request-refused" })?.hintKey, "coding.failure.provider.hint");
  assert.equal(words.explainFailure({}), null, "absent structured fields produce no guessed explanation");
  for (const locale of ["zh", "en", "ja"] as const) {
    const read = pageText(locale, "coding");
    assert.deepEqual(codingTimelineWords(read).explainFailure({ stop_category: "request-refused" }), {
      titleKey: "coding.failure.provider",
      hintKey: "coding.failure.provider.hint",
      title: read("coding.failure.provider"),
      hint: read("coding.failure.provider.hint"),
    });
  }

  const full = "RESOURCE_CAPACITY_FULL: Publishing this resource would pass the total capacity limit.";
  const restore = installTextForTest({ locale: "en", packs: [pagePack("coding", "en")] });
  try {
    assert.match(words.toolHint("RESOURCE_CAPACITY_FULL"), /handling too much at once/, "the tool call says why in words");
    assert.equal(words.toolHint(full), "", "ordinary output beginning with the same code is left as written");
  } finally { restore(); }
  for (const other of ["RESOURCE_LIMIT_EXCEEDED: Publishing this resource would pass the total capacity limit.", "RESOURCE_LIMIT_EXCEEDED: A single resource may not exceed 1048576 bytes.", "RESOURCE_LIMIT_EXCEEDED: Only 64 staged resources may be open at once."]) {
    assert.equal(words.toolHint(other), "", other);
  }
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
