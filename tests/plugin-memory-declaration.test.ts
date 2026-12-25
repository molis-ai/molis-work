// 116-3: a Manifest's `memory`, the categories and cards a plugin brings for the person's memory and the categories of others its AI asks
// to read. Every rule has a Manifest that passes and one that breaks only that rule, with what the author is told written out.
import assert from "node:assert/strict";
import test from "node:test";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { DECLARATION_PLUGIN_ID, DECLARATION_UI, declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";

const OTHER = "0d5d0f0e-6a6c-4a55-9d0c-5f7f0b9a1c11";
const guide = { name: "Reports", keeps: "How this person wants reports written.", open_when: "Before drafting a report." };
const card = (over: Record<string, unknown> = {}) => ({ card_id: "tone", ...guide, ...over });
const category = (over: Record<string, unknown> = {}) => ({ category_id: "reports", ...guide, ...over });
const read = (over: Record<string, unknown> = {}) => ({ provider_id: "system.assistant", category_id: "conversation", reason: "So a report reads the way you asked before", ...over });
const problems = (memory: unknown, parts: Record<string, unknown> = {}) => manifestProblems(declarationManifest({ memory, ...parts }));
const categories = (...list: unknown[]) => problems({ categories: list });
const cards = (...list: unknown[]) => categories(category({ cards: list }));
const reads = (...list: unknown[]) => problems({ reads: list });
const ID_RULE = "must start with a lowercase letter and use only lowercase letters, digits, and '-' (at most 64 chars)";

test("declared categories, cards and reads are kept as written, and a plugin without them is unchanged", () => {
  const memory = { categories: [category({ suggested_scope: "everywhere", cards: [card(), card({ card_id: "layout" })] }), category({ category_id: "sources" })], reads: [read(), read({ provider_id: OTHER })] };
  assert.deepEqual(parsePluginManifest(declarationManifest({ memory })).memory, memory);
  assert.equal(parsePluginManifest(declarationManifest()).memory, undefined);
  assert.equal(reads(read()), "");
  assert.equal(cards(), "");
});

test("memory holds categories or reads and nothing else", () => {
  assert.equal(problems([category()]), "memory must be an object");
  for (const empty of [{}, { categories: [] }, { categories: [], reads: [] }]) assert.equal(problems(empty), "memory must declare a category or a read; omit memory otherwise");
  assert.equal(problems({ categories: [category()], recall: "always" }), "Unknown fields in memory: recall");
  assert.equal(problems({ categories: { reports: category() } }), "memory.categories must be a list");
  assert.equal(problems({ reads: "conversation" }), "memory.reads must be a list");
  assert.equal(categories("reports"), "Each entry in memory.categories must be an object");
  assert.equal(categories(category({ recall: "always" })), "Unknown fields in memory.categories: recall");
  assert.equal(categories(category({ cards: { tone: card() } })), "Memory category reports cards must be a list");
  assert.equal(cards("tone"), "Each entry in reports.cards must be an object");
  assert.equal(cards(card({ text: "Keep it short" })), "Unknown fields in reports.cards: text");
});

test("a category and a card have an id of their own, a name, what belongs there and when to open it", () => {
  assert.equal(categories(category({ category_id: "Reports" })), `memory.categories category_id ${ID_RULE}`);
  assert.equal(cards(card({ card_id: "a_b" })), `reports.cards card_id ${ID_RULE}`);
  assert.equal(categories(category(), category()), "Duplicate memory.categories category_id: reports");
  assert.equal(cards(card(), card()), "Duplicate reports.cards card_id: tone");
  // The same card id under two categories is two cards.
  assert.equal(categories(category({ cards: [card()] }), category({ category_id: "sources", cards: [card()] })), "");
  for (const [field, max, said] of [["name", 80, "a name on one line (at most 80 chars)"], ["keeps", 200, "keeps, what belongs there, on one line (at most 200 chars)"], ["open_when", 200, "open_when, when to open it, on one line (at most 200 chars)"]] as const) {
    for (const wrong of [undefined, " ", "a\nb", "x".repeat(max + 1)]) {
      assert.equal(categories(category({ [field]: wrong })), `Memory category reports requires ${said}`);
      assert.equal(cards(card({ [field]: wrong })), `Memory card reports/tone requires ${said}`);
    }
    assert.equal(categories(category({ [field]: "x".repeat(max) })), "");
  }
});

test("a wider scope can only be suggested, and only as everywhere", () => {
  for (const wrong of ["personal", "project", true, null]) {
    assert.equal(cards(card({ suggested_scope: wrong })), 'Memory card reports/tone suggested_scope may only be "everywhere"; leave it out otherwise');
  }
});

test("a read names someone else's category once, with the reason the person will see", () => {
  const unnamed = "memory.reads #1 must name a plugin UUID or system.<name> as provider_id, and one of its categories as category_id";
  for (const wrong of [{ provider_id: "coding" }, { provider_id: undefined }, { category_id: "Conversation" }, { category_id: "*" }]) assert.equal(reads(read(wrong)), unnamed);
  assert.equal(reads("system.assistant/conversation"), "Each entry in memory.reads must be an object");
  assert.equal(reads(read({ cards: ["tone"] })), "Unknown fields in memory.reads: cards");
  assert.equal(reads(read({ provider_id: DECLARATION_PLUGIN_ID })), `memory.reads ${DECLARATION_PLUGIN_ID}/conversation is the plugin's own category, which it reads without asking`);
  assert.equal(reads(read(), read()), "Duplicate memory.reads entry: system.assistant/conversation");
  for (const wrong of [undefined, "", "a\nb", "x".repeat(201)]) assert.equal(reads(read({ reason: wrong })), "memory.reads system.assistant/conversation requires a reason on one line (at most 200 chars)");
});

test("localized words are checked like the Manifest's other declarations, down to each card and read", () => {
  const key = { key: "declaration-rules.memory.word" }, wrong = { key: "other.memory.word" };
  const memory = (at: "category" | "card" | "read", field: string, value: unknown) => ({
    categories: [category({ ...(at === "category" ? { [field]: value } : {}), cards: [card(at === "card" ? { [field]: value } : {})] })],
    reads: [read(at === "read" ? { [field]: value } : {})],
  });
  for (const [at, field] of [...["name_text", "keeps_text", "open_when_text"].flatMap(name => [["category", name], ["card", name]] as const), ["read", "reason_text"]] as const) {
    assert.equal(problems(memory(at, field, key), { ui: DECLARATION_UI }), "");
    const said = problems(memory(at, field, wrong), { ui: DECLARATION_UI });
    assert.ok(said.includes(field) && said.includes(at === "read" ? "system.assistant/conversation" : at === "card" ? "reports/tone" : "reports"), said);
    assert.match(problems(memory(at, field, key)), /ui\.locales/u);
  }
});

test("a plugin without code may bring categories, and has no AI to read others' with", () => {
  const pack = { entrypoints: [], methods: [{ skill_id: "write-report", name: "Write a report", summary: "How to write one", description: "When a report is asked for", applies_to: "both", tools: [], body: "skills/write-report/SKILL.md" }] };
  assert.equal(problems({ categories: [category({ cards: [card()] })] }, pack), "");
  assert.equal(problems({ reads: [read()] }, pack), "A plugin without code has no AI of its own, so it cannot declare memory.reads");
});
