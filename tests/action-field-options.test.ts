import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import test from "node:test";
import {
  actionFieldChoiceKey, actionFieldChoiceTextRef, actionFieldInput, actionFieldItemsSchema, actionFieldLabel, actionFieldLabelKey, actionFieldLabelSource, actionFieldOptions, actionFieldValue, actionSchemaForModel, COMMON_ACTION_FIELD_KEYS,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { actionCardView, type ActionCard } from "@molis-ai/molis-work-plugin-sdk";
import { recurrenceTimingSchema } from "@molis-ai/molis-work-plugin-sdk";
import { formatMessage, installTextForTest, listArg, pluginTextOwner, recurrenceValueText, textArgs, WORKBENCH_TEXT_OWNER } from "@molis-ai/molis-work-plugin-sdk/ui";

test("a field's declared choices read by their labels: oneOf titles keep punctuation, descriptions never define labels", () => {
  const titled = { oneOf: [{ const: "personal", title: "个人空间" }, { const: "project", title: "当前项目" }] };
  assert.deepEqual(actionFieldOptions(titled), [{ value: "personal", label: "个人空间" }, { value: "project", label: "当前项目" }]);
  assert.equal(actionFieldValue("placement", "project", titled), "当前项目");
  const described = { enum: ["pages", "coding", "home"], description: "pages=Pages，coding=Coding，home=项目主页" };
  assert.equal(actionFieldValue("surface", "home", described), "home");
  const plan = { oneOf: [{ const: "review", title: "Review, then sign" }] };
  assert.equal(actionFieldValue("action", "review", plan), "Review, then sign");
  assert.equal(actionFieldValue("steps", ["review"], { items: plan }), "Review, then sign");
  // An enum without labels keeps its values; a value outside the choices and a field without them read as they are.
  assert.deepEqual(actionFieldOptions({ enum: ["a", "b"] }), [{ value: "a", label: "a" }, { value: "b", label: "b" }]);
  assert.equal(actionFieldValue("placement", "elsewhere", titled), "elsewhere");
  assert.equal(actionFieldOptions({ type: "string" }), null);
  assert.equal(actionFieldValue("title", "周报", undefined), "周报");
  // A nullable field: choices wrapped with a null branch (as Todo declares its optional relation).
  const nullable = { anyOf: [{ oneOf: [{ const: "blocks", title: "要等它先完成" }, { const: "related", title: "相关" }] }, { type: "null" }] };
  assert.equal(actionFieldValue("relation", "related", nullable), "相关");
  assert.deepEqual(actionFieldOptions({ anyOf: [{ const: "a", title: "甲" }, { type: "null" }] }), [{ value: "a", label: "甲" }]);
});

test("a day or a moment is picked: the standard formats, through a nullable wrapper; a moment reads in local time", () => {
  const moment = { anyOf: [{ type: "string", format: "date-time" }, { type: "null" }] };
  assert.equal(actionFieldInput(moment), "datetime");
  assert.equal(actionFieldInput({ type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", format: "date" }), "date");
  assert.equal(actionFieldInput({ type: "string", minLength: 10 }), null);
  assert.equal(actionFieldInput({ oneOf: [{ const: "a" }, { const: "b" }] }), null);
  const at = new Date(2026, 9, 1, 9, 5);
  assert.equal(actionFieldValue("remind_at", at.toISOString(), moment), "2026-10-01 09:05");
  assert.equal(actionFieldValue("remind_at", "不是时间", moment), "不是时间");
});

test("action field labels, booleans and lists localize via readText while preserving defaultKey and fallback", () => {
  assert.equal(Object.keys(COMMON_ACTION_FIELD_KEYS).length, 70);
  assert.equal(new Set(Object.values(COMMON_ACTION_FIELD_KEYS)).size, 58);
  assert.equal(actionFieldLabelKey("goal_id"), undefined);
  assert.equal(actionFieldLabelKey("due_date"), "common.action-field.due-date");
  assert.equal(actionFieldLabelKey("expected_revision"), "common.action-field.expected-version");
  assert.equal(actionFieldLabelKey("expected_version"), "common.action-field.expected-version");
  assert.equal(actionFieldLabelKey("unknown_custom_field"), undefined);

  const enWords: Record<string, string> = {
    "common.action-field.title": "Title",
    "common.action-field.due-date": "Due date",
    "common.action-field.tags": "Tags",
    "common.action-field.content": "Content",
    "common.generated.formatted": "{value}",
    "common.generated.yes": "Yes",
    "common.generated.no": "No",
  };
  const jaWords: Record<string, string> = {
    "common.action-field.title": "タイトル",
    "common.action-field.tags": "タグ",
    "common.generated.formatted": "{value}",
    "common.generated.yes": "はい",
    "common.generated.no": "いいえ",
  };
  const reader = (locale: string, words: Record<string, string>) => (key: string, args?: Parameters<typeof textArgs>[0]) =>
    words[key] === undefined ? undefined : formatMessage(words[key], textArgs(args ?? {}), locale);
  const readEn = reader("en", enWords);
  const readJa = reader("ja", jaWords);

  // Exact { label, defaultKey } shape preserved; declared.title takes priority over default labels.
  assert.deepEqual(actionFieldLabelSource("due_date", undefined, readEn), { label: "Due date", defaultKey: "due_date" });
  assert.deepEqual(actionFieldLabelSource("due_date", { title: "Custom title" }, readEn), { label: "Custom title" });
  assert.equal(actionFieldLabel("title", undefined, readJa), "タイトル");
  assert.equal(actionFieldLabel("status", undefined, readJa), "Status");
  assert.equal(actionFieldLabel("title"), "Title");

  assert.equal(actionFieldValue("starred", true, undefined, readEn), "Yes");
  assert.equal(actionFieldValue("starred", false, undefined, readEn), "No");
  assert.equal(actionFieldValue("starred", true, undefined, readJa), "はい");
  assert.equal(actionFieldValue("starred", false, undefined, readJa), "いいえ");
  const tags = ["alpha", "beta"], values = { value: listArg(tags) };
  for (const read of [readEn, readJa]) {
    assert.equal(actionFieldValue("tags", tags, undefined, read), read("common.generated.formatted", values));
  }
  assert.equal(actionFieldValue("tags", tags), formatMessage("{value}", textArgs(values)));

  // actionCardView localizes via explicit reader AND via active UI text context, and never throws without one.
  const baseCard: ActionCard = {
    card_id: "c1",
    revision: 1,
    status: "ready",
    title: "Create item",
    summary: "Creates one item",
    reference: { capability_id: "todo.items.create", provider_id: "e09bb1cc-e709-492a-a1f8-b27ed89514c8" },
    provider: "Todo",
    capability_title: "Create",
    effect: "local_write",
    input: { title: "Ship release", tags: ["a", "b"], starred: true },
    editable: [],
    missing: [],
    input_schema: { type: "object", properties: { title: { type: "string" }, tags: { type: "array" }, starred: { type: "boolean" } } },
    created_at: "2026-10-01T00:00:00.000Z",
    updated_at: "2026-10-01T00:00:00.000Z",
  };
  const explicit = actionCardView(baseCard, readEn);
  assert.deepEqual(explicit.fields.map(field => [field.key, field.label, field.value]), [
    ["title", "Title", "Ship release"],
    ["tags", "Tags", "a, b"],
    ["starred", "Starred", "Yes"],
  ]);
  const primitive = actionCardView({ ...baseCard, input: "Raw payload" }, readEn);
  assert.deepEqual(primitive.fields.map(field => [field.label, field.value]), [["Content", "Raw payload"]]);

  const restore = installTextForTest({
    locale: "en",
    packs: [{ format_version: 1, owner: "workbench", locale: "en", messages: enWords }],
  });
  try {
    const fromContext = actionCardView(baseCard);
    assert.deepEqual(fromContext.fields.map(field => [field.key, field.label, field.value]), [
      ["title", "Title", "Ship release"],
      ["tags", "Tags", "a, b"],
      ["starred", "Starred", "Yes"],
    ]);
  } finally {
    restore();
  }
  // Outside any UI text context, actionCardView falls back cleanly to English defaults.
  assert.equal(actionCardView(baseCard).fields[0]?.label, "Title");
});

test("Quiet time and repeat choices compile under strict validation and show localized labels without changing values", async () => {
  const { ASSISTANT_FOLLOW_UP_ACTIONS } = await import("../apps/local-host/dist/assistant/assistant-line-actions.js");
  const { QUIET_ACTIONS } = await import("../apps/local-host/dist/notifications/quiet.js");
  const { compileActionSchema } = await import("@molis-ai/molis-work-kernel");
  const { pageTextForPacks, shippedPagePack } = await import("./fixtures/page-text-packs.js");
  const rule = QUIET_ACTIONS.add.action.input_schema;
  const follow = ASSISTANT_FOLLOW_UP_ACTIONS.add.action.input_schema;
  const checkRule = compileActionSchema(rule);
  const checkFollow = compileActionSchema(follow);
  const quiet = { kind: "places", surfaces: ["system.shelf"], except: ["stuck"], label: "later" };
  const reminder = { text: "review", at: "2026-10-01T09:05:00Z", repeat: { unit: "week", every: 1, weekdays: [4] }, label: "review" };
  assert.ok(checkRule(quiet));
  assert.equal(checkRule({ ...quiet, except: ["unknown"] }), false);
  assert.ok(checkFollow(reminder));
  const delay = { text: "review", label: "later", after_seconds: 120 };
  assert.ok(checkFollow(delay));
  assert.equal(checkFollow({ text: delay.text, label: delay.label }), false);
  assert.equal(checkFollow({ ...delay, after_seconds: 0 }), false);
  assert.equal(checkFollow({ ...delay, after_seconds: 1.5 }), false);
  assert.equal(checkFollow({ ...delay, at: reminder.at }), false);
  assert.equal(checkFollow({ ...delay, repeat: reminder.repeat }), false);
  assert.equal(checkFollow({ ...reminder, repeat: { unit: "sometimes", every: 1 } }), false);
  const { kind, except } = rule.properties as Record<string, unknown>;
  const { repeat } = follow.properties as Record<string, unknown>;
  for (const [locale, weekly, pause, failed] of [
    ["zh", "每周四", "暂停一会儿", "没办成"],
    ["en", "Every Thursday", "Pause for a while", "Did not succeed"],
    ["ja", "毎週木曜日", "しばらく止める", "うまくいかなかった"],
  ] as const) {
    const read = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
    const restore = installTextForTest({ locale, packs: [shippedPagePack("workbench", locale)] });
    try {
      assert.equal(recurrenceValueText(repeat, reminder.repeat), weekly, "a repeat rule is said in words, not field by field");
      const timing = { rule: { unit: "day", every: 1 }, start: "2026-01-01", time: "09:00", time_zone: null }, plain = recurrenceValueText(recurrenceTimingSchema, timing)!;
      const elsewhere = recurrenceValueText(recurrenceTimingSchema, { ...timing, time_zone: "America/Los_Angeles" })!, later = recurrenceValueText(recurrenceTimingSchema, { ...timing, start: "2999-06-01" })!;
      assert.ok(elsewhere.startsWith(plain) && elsewhere.length > plain.length, `a fixed zone is confirmed as one: ${elsewhere}`);
      assert.ok(later.startsWith(plain) && later.includes("2999") && !plain.includes("2026"), `a start still ahead is confirmed: ${later}`);
      const card: ActionCard = { card_id: "c", revision: 1, title: "t", summary: "s", provider: "Assistant", capability_title: "Schedule", effect: "local_write", reference: { capability_id: "assistant.followups.add", provider_id: ASSISTANT_FOLLOW_UP_ACTIONS.add.provider_id },
        input: reminder, input_schema: follow, text_owner: WORKBENCH_TEXT_OWNER, editable: ["repeat"], missing: [], status: "ready", created_at: "", updated_at: "" };
      const shown = actionCardView(card).fields.filter(field => field.key.startsWith("repeat"));
      assert.deepEqual(shown.map(field => [field.key, field.value, field.editable]), [["repeat", weekly, false]]);
      const duration = actionCardView({ ...card, input: delay, editable: [] }).fields.find(field => field.key === "after_seconds");
      assert.equal(duration?.label, read("workbench.assistant-followup.field-delay"));
      assert.equal(duration?.value, "120");
    } finally { restore(); }
    assert.equal(recurrenceValueText(repeat, { unit: "week", every: 1, weekdays: [9] }), null, "one that cannot be used is shown as it came");
    assert.equal(actionFieldValue("kind", "pause", kind, read), pause);
    assert.equal(actionFieldValue("except", ["stuck"], except, read), failed);
  }
  const other = { oneOf: [{ const: "one", title: "First", $comment: "implementation note" }] };
  assert.deepEqual(actionFieldOptions(other, () => assert.fail("ordinary comments are not translation keys")), [{ value: "one", label: "First" }]);
});

test("P2-2d: actionFieldChoiceKey and actionFieldChoiceTextRef resolve allowlisted oneOf/anyOf/nullable i18n choices only", () => {
  const oneOf = {
    type: "string",
    oneOf: [
      { const: "weekly", title: "每周", $comment: "i18n:workbench.assistant-choice.weekly" },
      { const: "daily", title: "每天", $comment: "i18n:workbench.assistant-choice.daily" },
    ],
  };
  const anyOf = {
    type: "string",
    anyOf: [
      { const: "places", title: "静音", $comment: "i18n:workbench.notification.quiet-places" },
      { const: "pause", title: "暂停", $comment: "i18n:workbench.notification.quiet-pause" },
    ],
  };
  const nullableNested = { anyOf: [oneOf, { type: "null" }] };
  const nullableDirect = { anyOf: [{ const: "none", title: "一次", $comment: "i18n:workbench.assistant-choice.once" }, { type: "null" }] };
  const nullableArray = { anyOf: [{ type: "array", items: { type: "string", oneOf: [{ const: "stuck", title: "没办成", $comment: "i18n:workbench.notification.kind-stuck" }] } }, { type: "null" }] };

  assert.equal(actionFieldChoiceKey("weekly", oneOf), "workbench.assistant-choice.weekly");
  assert.deepEqual(actionFieldChoiceTextRef("weekly", oneOf), { owner: "workbench", key: "workbench.assistant-choice.weekly" });
  assert.equal(actionFieldChoiceKey("pause", anyOf), "workbench.notification.quiet-pause");
  assert.deepEqual(actionFieldChoiceTextRef("daily", nullableNested), { owner: "workbench", key: "workbench.assistant-choice.daily" });
  assert.deepEqual(actionFieldChoiceTextRef("none", nullableDirect), { owner: "workbench", key: "workbench.assistant-choice.once" });
  assert.equal(actionFieldChoiceKey("stuck", actionFieldItemsSchema(nullableArray)), "workbench.notification.kind-stuck");
  assert.equal(actionFieldValue("except", ["stuck"], nullableArray, key => key === "workbench.notification.kind-stuck" ? "A turn failed" : undefined), "A turn failed");

  // Unknown values, unannotated choices, plain enums, prototype names, and non-allowlisted $comment keys are refused.
  assert.equal(actionFieldChoiceKey("monthly", oneOf), undefined);
  assert.equal(actionFieldChoiceKey("__proto__", oneOf), undefined);
  assert.equal(actionFieldChoiceKey("project", { oneOf: [{ const: "project", title: "当前项目" }] }), undefined);
  assert.equal(actionFieldChoiceKey("weekly", { enum: ["weekly", "daily"] }), undefined);
  const arbitrary = {
    oneOf: [
      { const: "bad", title: "Bad", $comment: "i18n:workbench.agent-review.unreadable" },
      { const: "plugin", title: "Plugin", $comment: "i18n:todo.item.title" },
      { const: "note", title: "Note", $comment: "implementation note" },
    ],
  };
  assert.equal(actionFieldChoiceKey("bad", arbitrary), undefined);
  assert.equal(actionFieldChoiceTextRef("plugin", arbitrary), undefined);
  assert.equal(actionFieldChoiceKey("note", arbitrary), undefined);
});

test("G-11: a field reads by its plugin's own word in the person's language; the English title stands in, and a model sees neither", () => {
  const SHOP = "e09bb1cc-e709-492a-a1f8-b27ed89514c8", SHOP_WORDS = pluginTextOwner({ plugin_uuid: SHOP, ui: { locales: { text_prefix: "shop" } } });
  const input_schema = { type: "object", properties: { coupon: { type: "string", title: "Coupon", title_text: { key: "shop.field.coupon" } }, to: { type: "string" } } };
  const card: ActionCard = { card_id: "c1", revision: 1, status: "ready", title: "Send", summary: "", reference: { capability_id: "shop.coupon.send", provider_id: SHOP }, provider: "Shop", capability_title: "Send",
    effect: "external_send", input: { coupon: "SAVE10", to: "ada@example.com" }, editable: [], missing: [], input_schema, created_at: "2026-12-22T00:00:00.000Z", updated_at: "2026-12-22T00:00:00.000Z" };
  const labels = (given: ActionCard) => actionCardView(given).fields.map(field => field.label);
  assert.deepEqual(labels({ ...card, text_owner: SHOP_WORDS }), ["Coupon", "To"], "no words in hand: the English title");
  const restore = installTextForTest({ locale: "zh", packs: [
    { format_version: 1, owner: "workbench", locale: "zh", messages: { "common.action-field.to": "收件人", "workbench.secret": "平台的话" } },
    { format_version: 1, owner: SHOP, prefix: "shop", locale: "zh", messages: { "shop.field.coupon": "优惠码" } }] });
  try {
    assert.deepEqual(labels({ ...card, text_owner: SHOP_WORDS }), ["优惠码", "收件人"]);
    assert.deepEqual(labels(card), ["Coupon", "收件人"], "with no known owner a card reads no plugin's words");
    const borrowed = { type: "object", properties: { coupon: { type: "string", title: "Coupon", title_text: { key: "workbench.secret" } } } };
    assert.deepEqual(labels({ ...card, input: { coupon: "x" }, input_schema: borrowed, text_owner: SHOP_WORDS }), ["Coupon"], "nor another owner's");
  } finally { restore(); }
  assert.deepEqual(actionSchemaForModel(input_schema), { type: "object", properties: { coupon: { type: "string" }, to: { type: "string" } } });
});
