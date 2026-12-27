import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { actionSchemaForModel, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { readReviewWords, type AgentReviewDecisions, type AgentReviewRequest, type AgentToolReviewField } from "@molis-ai/molis-work-contracts/services/agent-host";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { drawAssistantReply } from "@molis-ai/molis-work-app-local-host/testing";
import { readText, runWithLocale } from "@molis-ai/molis-work-host-base";
import type { AssistantPendingReview } from "@molis-ai/molis-work-contracts/services/assistant";
import type { UiLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import { createTodoPlugin, TODO_ACTIONS, TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo";
import { installTextForTest, pluginTextOwner, say } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { StoredCard } from "../apps/local-host/dist/assistant/assistant-store.js";
import { cardView } from "../apps/local-host/dist/assistant/assistant-view-html.js";
import { projectReviewForTask } from "../apps/local-host/dist/agent-review-http.js";
import { projectAssistantReview } from "../apps/local-host/dist/assistant/assistant-present.js";
import { actionToolReview, inputFields } from "../horizontal/agent-host/dist/adapters/prologue-gateway-review.js";

type Locale = "zh" | "en" | "ja";
const LOCALES: readonly Locale[] = ["zh", "en", "ja"];
const manifest = createTodoPlugin().manifest, owner = pluginTextOwner(manifest);
const pack = (file: string) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8")) as UiLocalePack;
const todoWords = Object.fromEntries(LOCALES.map(locale => [locale, pack(`../plugins/native/todo/locales/${locale}.json`)])) as Record<Locale, UiLocalePack>;

/** What a person reads in `locale`; only that language is installed, so a missing word cannot borrow another's. */
function reading<T>(locale: Locale, read: (label: (field: AgentToolReviewField) => string) => T): T {
  const restore = installTextForTest({ locale, owners: [owner], packs: [todoWords[locale], pack(`../apps/workbench/resources/locales/${locale}.json`)] });
  try { return read(field => readReviewWords(field.label_text, ref => say.text(ref))); } finally { restore(); }
}

const view = (capability_id: string): ActionView => {
  // The Manifest carries each action with its display words, as the directory offers it.
  const definition = manifest.actions!.find(item => item.capability_id === capability_id)!;
  return { ...definition, provider: { provider_id: TODO_PLUGIN_ID, plugin_id: TODO_PLUGIN_ID, kind: "plugin", title: manifest.name, text_prefix: owner.prefix,
    title_text: { owner: TODO_PLUGIN_ID, key: "todo.directory.name" } }, availability: { available: true } } as ActionView;
};

const written = { status: "waiting", title: "Title: 明天 9:00 交表", notes: "  原样 <b>保留</b>  ", remind_at: "2026-12-24T09:00:00+08:00",
  waiting: { who: "李雷", what: "回信", follow_up_on: "2026-12-25" } };

test("creating and changing a to-do asks for approval with field names in the person's language, and shows what was written unchanged", () => {
  const names: Record<Locale, readonly string[]> = {
    zh: ["标题", "备注", "提醒时间", "等待对象", "等待事项", "跟进日期"],
    en: ["Title", "Notes", "Reminder time", "Waiting on", "Waiting for", "Follow-up date"],
    ja: ["タイトル", "メモ", "リマインダー日時", "待っている相手", "待っている内容", "フォローアップ日"],
  };
  for (const [capability, input] of [["todo.items.create", written], ["todo.items.update", { id: "todo-1", ...written }]] as const) {
    const review = actionToolReview(view(capability), "change-capability", input);
    const keys = ["title", "notes", "remind_at", "who", "what", "follow_up_on"];
    const fields = keys.map(key => review.fields.find(field => field.key === key)!);
    for (const locale of LOCALES) assert.deepEqual(reading(locale, label => fields.map(label)), names[locale], `${capability} ${locale}`);
    assert.equal(fields[0]!.value, written.title);
    assert.equal(fields[1]!.value, written.notes);
    assert.equal(fields[3]!.value, written.waiting.who);
    assert.deepEqual(JSON.parse(review.fields.find(field => field.key === "exact-arguments")!.value!), input);
  }
});

test("the Host words the card from Todo's own package, outside any running plugin, and the page keeps those words", () => {
  installHostUiText();
  const document = actionToolReview(view("todo.items.create"), "change-capability", written);
  const request = { review_id: "r", reference: { version: "1" }, requested_at: "2026-12-23T00:00:00Z", document } as unknown as AgentReviewRequest;
  const decisions = { approve: { available: true }, reject: { available: true } } as AgentReviewDecisions;
  for (const [locale, word, title, waiting] of [["zh", "提醒时间", "待办 · 新建待办", "等待他人"], ["en", "Reminder time", "Todo · Create to-do", "Waiting on others"], ["ja", "リマインダー日時", "ToDo · ToDo を作成", "相手待ち"]] as const) {
    const review = runWithLocale(locale, () => {
      const pending = projectAssistantReview(request, () => null, decisions);
      drawAssistantReply({ work: { work_id: "w", state: "waiting-review", executor: { kind: "assistant" } }, rounds: [], cards: [], objects: [], reviews: [pending], steps: [] }, { say: readText, drafts: () => ({}), card: () => "" });
      return pending as AssistantPendingReview & { html: string };
    });
    assert.ok(review.fields.some(field => field.label === word), locale);
    assert.ok(review.html.includes(`<dt><span translate="no">${word}</span></dt>`), locale);
    assert.equal(review.summary, title);
    const drawn = review.html.replace(/<[^>]*>/gu, "");
    assert.ok(drawn.includes(title), `${locale} card title`);
    assert.ok(drawn.includes(waiting), `${locale} status value`);
    // The page has no Todo dictionary: a word it was asked to read again would fall back to English.
    assert.match(review.html, /data-assistant-review-copy="[^"]*workbench\.assistant-review\./u, "the platform's own words can still be read again");
    assert.doesNotMatch(review.html, /data-assistant-review-copy="[^"]*todo\./u);
  }
});

test("a background task's review and the Assistant's suggestion card read the same dictionary", () => {
  installHostUiText();
  const document = actionToolReview(view("todo.items.create"), "change-capability", written);
  const row = { request: { review_id: "r", reference: { owner: { kind: "agent-review" }, version: "1" }, document }, receipt: null,
    decisions: { approve: { available: true }, reject: { available: true } } } as unknown as Parameters<typeof projectReviewForTask>[0];
  const at = "2026-12-23T00:00:00Z";
  const suggest = (capability: string, input: unknown) => cardView({ card_id: "c", work_id: "w", revision: 1, run_id: null, title: "", summary: "", provider: "", capability_title: "", effect: "local_write",
    reference: { capability_id: capability, provider_id: TODO_PLUGIN_ID }, input, input_schema: view(capability).action.input_schema, text_owner: owner, editable: [], missing: [], status: "ready", created_at: at, updated_at: at } as StoredCard).fields;
  const labels = (capability: string, input: unknown) => suggest(capability, input).map(field => field.label);
  for (const [locale, reminder, title, linked, who, day, kind] of [["zh", "提醒时间", "标题", "关联对象", "等待对象", "跟进日期", "目标"], ["en", "Reminder time", "Title", "Linked item", "Waiting on", "Follow-up date", "Goal"],
    ["ja", "リマインダー日時", "タイトル", "関連付ける対象", "待っている相手", "フォローアップ日", "目標"]] as const) runWithLocale(locale, () => {
    assert.ok(projectReviewForTask(row)?.review_html?.includes(reminder), locale);
    assert.deepEqual(labels("todo.items.create", { title: "x", remind_at: written.remind_at }), [title, reminder]);
    assert.deepEqual(labels("todo.items.link", { add: { subject: { kind: "goal", id: "g" }, title: "x" } }), [linked, title]);
    // A nullable object is shown field by field, each under its own name; a declared choice by its word, the value that runs unchanged.
    assert.deepEqual(labels("todo.items.create", { waiting: { who: "李雷", follow_up_on: "2026-12-25" } }), [who, day]);
    const [chosen] = suggest("todo.items.link", { add: { kind: "goal" } });
    assert.equal(chosen!.value, kind); assert.equal(chosen!.raw, "goal");
    assert.ok(chosen!.options?.every(option => option.label !== option.value), "every choice is named");
  });
});

interface Declared { readonly properties?: Record<string, Declared>; readonly anyOf?: readonly Declared[]; readonly oneOf?: readonly Declared[] }
const children = (declared: Declared): string[] => [...Object.keys(declared.properties ?? {}), ...[...declared.anyOf ?? [], ...declared.oneOf ?? []].flatMap(children)];

test("every field an Agent can send to change to-dos is named by a dictionary in all three languages", () => {
  // The placement and publication actions' inputs are declared by the platform, not by Todo.
  const changes = TODO_ACTIONS.filter(({ capability_id, operation, action }) => operation !== "query" && action.audiences.includes("agent") && !/^todo\.(placement|item)\./u.test(capability_id));
  assert.ok(changes.length >= 10, "the sweep reaches Todo's own actions");
  for (const { capability_id, action } of changes) {
    const schema = action.input_schema as Declared & Record<string, unknown>;
    const sent = Object.entries(schema.properties ?? {}).map(([key, declared]) => {
      // A recurrence rule reads as one sentence, never field by field.
      const nested = key === "repeat" ? [] : children(declared);
      return [key, nested.length ? Object.fromEntries(nested.map(child => [child, "x"])) : "x"];
    });
    for (const field of inputFields(schema, Object.fromEntries(sent), owner)) {
      const [word] = field.label_text;
      assert.ok(typeof word === "object" && "key" in word, `${capability_id} ${field.key} has no dictionary word`);
      if (word.owner === TODO_PLUGIN_ID) for (const locale of LOCALES) assert.ok(todoWords[locale].messages[word.key], `${locale} has no ${word.key}`);
    }
  }
});

test("the names people read never reach the model", () => {
  assert.doesNotMatch(JSON.stringify(actionSchemaForModel(view("todo.items.create").action.input_schema)), /title_text|todo\.field\./u);
});
