import { directoryPackProblems } from "@molis-ai/molis-work-plugin-sdk/ui";
import assert from "node:assert/strict";
import test from "node:test";

import { actionPermissionDeclarations, defineArtifactPreviewAction, defineFragmentOffersAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { inspectActionDeclarations, localizeManifestActions, localizeManifestPermissions, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { DECLARATION_PLUGIN_ID, declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";

// What a Manifest may say about its languages (FSS-52, specs/font-and-skin-system/spec.md §11). Reading the language files is slice T7's.

const PREFIX = "declaration-rules";
const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** `locales` as a Manifest writes it; an object without `text_prefix` gets this file's prefix, so each test checks only the field it names. */
const withLocales = (locales: unknown, ui: Record<string, unknown> = {}, parts: Record<string, unknown> = {}) =>
  declarationManifest({ ui: { contributions: [], locales: isPlainObject(locales) && !("text_prefix" in locales) ? { ...locales, text_prefix: PREFIX } : locales, ...ui }, ...parts });
const LOCALES = { default: "zh", available: ["zh"], text_prefix: PREFIX };
/** A refusal is read by what it names (the field, the value), never by its sentence (PRM-10 4c). */
const names = (problem: string, ...parts: string[]) => assert.ok(problem !== "" && parts.every(part => problem.includes(part)), `${JSON.stringify(parts)} in ${JSON.stringify(problem)}`);

test("ARCV-02 manifest localization preserves unmapped declarations, order and permission declarations", () => {
  const original = defineArtifactPreviewAction("notes.preview", "Preview", []);
  const other = defineArtifactPreviewAction("notes.read", "Read", []);
  const actions = localizeManifestActions([other, original], {
    "notes.preview": ["notes.catalog.preview-title", "notes.catalog.preview-description"],
  });
  assert.equal(actions[0], other);
  assert.deepEqual(actions[1], { ...original, action: { ...original.action,
    title_text: { key: "notes.catalog.preview-title" }, description_text: { key: "notes.catalog.preview-description" } } });
  assert.equal(original.action.title_text, undefined);

  const read = { permission: "notes:read", reason: "Read a note" };
  const write = { permission: "notes:write", reason: "Write a note" };
  const permissions = localizeManifestPermissions([write, read], {
    "notes:read": { key: "notes.permission.read", reason: "Read your notes" },
  });
  assert.equal(permissions[0], write);
  assert.deepEqual(permissions[1], { permission: "notes:read", reason: "Read your notes", reason_text: { key: "notes.permission.read" } });
  assert.equal(read.reason, "Read a note");
});

test("a fragment choice retains its own purpose and only its owner can supply the button and hint", () => {
  const view = defineArtifactPreviewAction("notes.preview", "Preview", []);
  const option = { offer_id: "read", title: "Open", hint: "Read the passage", intent: "understand", apply: "result",
    action: { capability_id: view.capability_id }, title_text: { key: PREFIX + ".open" }, hint_text: { key: PREFIX + ".why" } } as const;
  const offer = (extra = {}) => defineFragmentOffersAction("notes.fragment.offers", ["note"], "Review", [], [{ ...option, ...extra }]);
  const manifest = (extra = {}) => withLocales(LOCALES, {}, { actions: [view, offer(extra)] });
  const parsed = parsePluginManifest(manifest());
  assert.deepEqual(parsed.actions?.[1]?.action.fragment_offer_choices, [option]);
  const pack = { format_version: 1 as const, owner: DECLARATION_PLUGIN_ID, locale: "zh", messages: { [option.title_text.key]: "打开" } };
  assert.deepEqual(directoryPackProblems(parsed, pack, "zh.json").map(issue => issue.key), [option.hint_text.key]);
  assert.deepEqual(directoryPackProblems(parsed, { ...pack, messages: { ...pack.messages, [option.hint_text.key]: "阅读选中的段落" } }, "zh.json"), []);
  for (const field of ["title_text", "hint_text"]) {
    names(manifestProblems(manifest({ [field]: { key: "elsewhere.label" } })), field);
    names(inspectActionDeclarations([offer({ [field]: { literal: "two\nlines" } })], undefined).join(" "), field);
  }
});

test("The words of a judgment use are checked against the declaring package without rewriting its judgment", () => {
  const rule = { function_key: "notes_review", name: "My rule", instructions: "Use the author's original text.",
    options: [{ key: "keep", description: "Keep" }, { key: "skip", description: "Skip" }], subject_kinds: ["note"],
    name_text: { key: PREFIX + ".rule" }, description_text: { key: PREFIX + ".explain" } };
  const use = { use_id: "notes.check", title: "My use", description: "Review", trigger: "On demand", subject_kinds: ["note"], title_text: { key: PREFIX + ".use" },
    trigger_text: { key: PREFIX + ".when" }, description_text: { key: PREFIX + ".does" },
    options: [{ key: "keep", title: "Keep", title_text: { key: PREFIX + ".keep" } }, { key: "skip", title: "Skip" }], default_rule: rule };
  const manifest = (extra = {}) => withLocales(LOCALES, {}, { judgment_uses: [{ ...use, ...extra }] });
  const parsed = parsePluginManifest(manifest());
  assert.deepEqual(parsed.judgment_uses, [use]);
  const pack = { format_version: 1 as const, owner: DECLARATION_PLUGIN_ID, locale: "zh", messages: { [use.title_text.key]: "审阅" } };
  assert.deepEqual(new Set(directoryPackProblems(parsed, pack, "zh.json").map(issue => issue.key)), new Set([rule.name_text.key, rule.description_text.key, PREFIX + ".keep", PREFIX + ".when", PREFIX + ".does"]));
  assert.deepEqual(directoryPackProblems(parsed, { ...pack, messages: { ...pack.messages,
    [rule.name_text.key]: "审阅规则", [rule.description_text.key]: "保留或跳过", [PREFIX + ".keep"]: "保留", [PREFIX + ".when"]: "需要时", [PREFIX + ".does"]: "审阅笔记" } }, "zh.json"), []);
  for (const field of ["title_text", "trigger_text", "description_text"]) {
    names(manifestProblems(manifest({ [field]: { key: "other.use" } })), field);
    names(manifestProblems(manifest({ [field]: { literal: "two\nlines" } })), field);
  }
  names(manifestProblems(manifest({ options: [{ key: "keep", title: "Keep", title_text: { key: "other.keep" } }, { key: "skip", title: "Skip" }] })), "title_text");
  names(manifestProblems(manifest({ default_rule: { ...rule, name_text: { key: "other.name" } } })), "name_text");
  names(manifestProblems(manifest({ default_rule: { ...rule, description_text: { key: "other.explain" } } })), "description_text");
});

test("FSS-52 a Manifest declares its languages and the parsed Manifest keeps them as written", () => {
  for (const locales of [
    LOCALES,
    { default: "en", available: ["zh", "en"] },
    { default: "zh-Hant", available: ["zh-Hant", "zh-Hans", "pt-BR", "fil", "sr-Latn-RS"] },
  ]) {
    assert.deepEqual(parsePluginManifest(withLocales(locales)).ui.locales, { ...locales, text_prefix: PREFIX });
  }
});

test("FSS-52 a Manifest may omit ui.locales, but neither removed field is accepted, each named on its own", () => {
  assert.equal(parsePluginManifest(declarationManifest()).ui.locales, undefined);
  // Each removed field is refused by its own name: a Manifest that writes one is told exactly which item to delete,
  // not that "messages or translations" is unwelcome (`packages/plugin-sdk/src/manifest.ts`).
  for (const field of ["messages", "translations"] as const) {
    for (const locales of [undefined, LOCALES]) {
      const problem = manifestProblems(declarationManifest({ ui: { contributions: [], ...(locales ? { locales } : {}), [field]: {} } }));
      names(problem, `ui.${field}`);
      assert.ok(!problem.includes(`ui.${field === "messages" ? "translations" : "messages"}`), `${field} is named, not merged with the other removed field`);
    }
  }
});

test("FSS-52 a language tag of the wrong shape is refused, in the list and as the default", () => {
  // `../en` and `en/zh` matter beyond tidiness: a tag becomes the file name `locales/<tag>.json`.
  for (const tag of ["", "e", "english", "ZH", "zh_CN", "zh-cn", "en-us", "zh-hans", "zh-CN-Hans", "../en", "en/zh", "en.json", "en\n", " en", 7, null]) {
    names(manifestProblems(withLocales({ default: "zh", available: ["zh", tag] })), "ui.locales.available[1]");
    names(manifestProblems(withLocales({ default: tag, available: ["zh"] })), "ui.locales.default");
  }
});

test("FSS-52 ui.locales of the wrong shape is refused", () => {
  for (const locales of [null, "zh", ["zh"], 1]) {
    names(manifestProblems(withLocales(locales)), "ui.locales");
  }
  for (const available of [undefined, null, "zh", { zh: true }]) {
    names(manifestProblems(withLocales({ default: "zh", available })), "ui.locales.available");
  }
});

test("FSS-52 a missing default is named as missing", () => {
  names(manifestProblems(withLocales({ available: ["zh"] })), "ui.locales.default");
});

test("FSS-52 P1-15: unknown evolution fields on ui.locales are tolerated rather than blocking plugin startup", () => {
  assert.equal(manifestProblems(withLocales({ ...LOCALES, fallback: "en" })), "");
  const parsed = parsePluginManifest(withLocales({ ...LOCALES, fallback: "en", ["k".repeat(500)]: 1 }));
  assert.equal(parsed.ui.locales?.default, LOCALES.default);
  assert.deepEqual(parsed.ui.locales?.available, LOCALES.available);
  assert.equal(parsed.ui.locales?.text_prefix, LOCALES.text_prefix);
});

test("FSS-52 a default outside available is refused", () => {
  names(manifestProblems(withLocales({ default: "en", available: ["zh"] })), "ui.locales.default en", "ui.locales.available");
  names(manifestProblems(withLocales({ default: "zh", available: [] })), "ui.locales.default zh", "ui.locales.available");
  names(manifestProblems(withLocales({ default: "zh-Hans", available: ["zh"] })), "ui.locales.default zh-Hans", "ui.locales.available");
});

test("FSS-52 a language listed twice is refused by name", () => {
  const once = manifestProblems(withLocales({ default: "zh", available: ["zh", "en", "zh"] }));
  names(once, "ui.locales.available", "zh");
  assert.ok(!once.includes("en", once.indexOf("ui.locales.available") + "ui.locales.available".length), "only the repeated language is named");
  names(manifestProblems(withLocales({ default: "zh", available: ["zh", "en", "zh", "en", "zh"] })), "ui.locales.available", "zh", "en");
});

test("FSS-52 an owner can publish more than 32 valid locale tags", () => {
  const tags = Array.from({ length: 40 }, (_, index) => `a${String.fromCharCode(97 + Math.floor(index / 26))}${String.fromCharCode(97 + index % 26)}`);
  assert.equal(manifestProblems(withLocales({ default: tags[0], available: tags })), "");
});

test("FSS-52 with ui.locales, text_prefix is required and has to be able to start a key; each problem names it", () => {
  const raw = (locales: Record<string, unknown>) => declarationManifest({ ui: { contributions: [], locales } });
  // Condition 4 of the batch 113 H ruling: a Manifest that declares languages names the first segment of its keys.
  names(manifestProblems(raw({ default: "zh", available: ["zh"] })), "ui.locales.text_prefix");
  names(manifestProblems(withLocales({ ...LOCALES, text_prefix: "common" })), "ui.locales.text_prefix", "common");
  for (const text_prefix of ["", "-x", "Notes", "notes.page", "a_b", 7]) {
    names(manifestProblems(withLocales({ ...LOCALES, text_prefix })), "ui.locales.text_prefix");
  }
  for (const text_prefix of ["3d-tool", "7", "tool-3d", "commons", "a", "x".repeat(300), DECLARATION_PLUGIN_ID]) {
    assert.deepEqual(parsePluginManifest(withLocales({ ...LOCALES, text_prefix })).ui.locales, { ...LOCALES, text_prefix });
  }
  // The rule comes with `ui.locales`: a Manifest without languages writes no prefix.
  assert.equal(manifestProblems(declarationManifest()), "");
});

test("FSS-52 long platform text owners share the same text contract", () => {
  const id = "system." + "a".repeat(201);
  assert.equal(parsePluginManifest(declarationManifest({ plugin_uuid: id })).plugin_uuid, id);
});

test("FSS-35 FSS-38 a produced Artifact type may name one short word from its own declared locales", () => {
  const reference = { key: "declaration-rules.artifacts.type-title" };
  const action = defineArtifactPreviewAction("declaration-rules.artifacts.preview", "Preview", []);
  const type = { artifact_type_id: "035522cd-33c9-4d5f-ae3e-8fc03e5baf87", schema_version: 1, title: "Original label",
    preview: { capability_id: action.capability_id } };
  const withTitle = (title_text: unknown, title: unknown = type.title) =>
    ({ actions: [action], artifacts: { produces: [{ ...type, title, title_text }], consumes: [] } });
  assert.deepEqual(parsePluginManifest(withLocales(LOCALES, {}, withTitle(reference))).artifacts.produces,
    [{ ...type, title_text: reference }]);
  assert.deepEqual(parsePluginManifest(declarationManifest({ actions: [action], artifacts: { produces: [type], consumes: [] } })).artifacts.produces, [type]);
  const refusal = (problem: string) => names(problem, "artifacts.produces[0].title_text");
  refusal(manifestProblems(declarationManifest(withTitle(reference))));
  names(manifestProblems(withLocales(LOCALES, {}, withTitle(reference, " "))), "035522cd-33c9-4d5f-ae3e-8fc03e5baf87@1", "title");
  for (const invalid of [
    { key: "notes.artifacts.type-title" }, { key: "common.control.retry" }, { literal: "Original" },
    { ...reference, owner: "b442d637-76e3-4d7f-b123-87f99b193c4b" }, { ...reference, args: [] }, { ...reference, fallback: "Original" }, null,
  ]) refusal(manifestProblems(withLocales(LOCALES, {}, withTitle(invalid))));
  const inheritedKey = Object.assign(Object.create(reference), { args: undefined });
  refusal(manifestProblems(withLocales(LOCALES, {}, withTitle(inheritedKey))));
  const wrongSlot = (problem: string) => names(problem, "title_text", "artifacts.produces");
  const tagged = { ...type, title_text: reference };
  wrongSlot(manifestProblems(withLocales(LOCALES, {}, { artifacts: { produces: [], consumes: [tagged] } })));
  wrongSlot(manifestProblems(withLocales(LOCALES, {}, { process_items: { produces: [tagged], consumes: [] } })));
  wrongSlot(manifestProblems(withLocales(LOCALES, {}, { process_items: { produces: [], consumes: [tagged] } })));
});

test("localized declaration TextRefs on permissions, read_groups and actions parse and refuse malformed shapes", () => {
  const query = {
    capability_id: "declaration-rules.items.list",
    operation: "query" as const,
    action: {
      title: "列出条目",
      title_text: { key: "declaration-rules.action.list.title" },
      description: "读取项目里的条目",
      description_text: { key: "declaration-rules.action.list.description" },
      kind: "query" as const, effect: "read" as const,
      scope: "project" as const,
      permissions: ["items:read"],
      subject_kinds: [],
      audiences: ["user", "agent"] as const,
      input_schema: { type: "object" },
    },
  };
  const permission = { permission: "items:read", reason: "读取条目", reason_text: { key: "declaration-rules.permission.read" } };
  const readGroup = {
    group_id: "items",
    title: "条目",
    title_text: { key: "declaration-rules.read-group.items.title" },
    description: "项目条目列表",
    description_text: { key: "declaration-rules.read-group.items.description" },
    actions: [query.capability_id],
  };
  const parsed = parsePluginManifest(withLocales(LOCALES, {}, { permissions: [permission], actions: [query], read_groups: [readGroup] }));
  assert.deepEqual(parsed.permissions, [permission]);
  assert.deepEqual(parsed.read_groups, [readGroup]);
  assert.deepEqual(parsed.actions?.[0]?.action.title_text, { key: "declaration-rules.action.list.title" });
  assert.deepEqual(parsed.actions?.[0]?.action.description_text, { key: "declaration-rules.action.list.description" });

  // actionPermissionDeclarations attaches optional reason_text cleanly.
  assert.deepEqual(actionPermissionDeclarations([query], "读取条目", undefined, { key: "declaration-rules.permission.read" }), [
    { permission: "items:read", reason: "读取条目", reason_text: { key: "declaration-rules.permission.read" } },
  ]);

  // Own keys require ui.locales; common.* keys and single-line literals are allowed without ui.locales.
  const rawPermission = { permission: "items:read", reason: "读取条目" };
  assert.match(manifestProblems(declarationManifest({ permissions: [permission] })), /ui\.locales/u);
  assert.match(manifestProblems(declarationManifest({ permissions: [rawPermission], actions: [query] })), /ui\.locales/u);
  assert.match(manifestProblems(declarationManifest({ permissions: [rawPermission], actions: [{ ...query, action: { ...query.action, title_text: undefined, description_text: undefined } }], read_groups: [readGroup] })), /ui\.locales/u);
  assert.equal(manifestProblems(declarationManifest({
    permissions: [{ ...permission, reason_text: { literal: "Read items" } }],
    actions: [{ ...query, action: { ...query.action, title_text: { literal: "List items" }, description_text: { key: "common.control.confirm" } } }],
    read_groups: [{ ...readGroup, title_text: { literal: "Items" }, description_text: { literal: "Project items" } }],
  })), "");

  // Reject args, fallback, owner, multiline, and foreign prefix.
  names(manifestProblems(withLocales(LOCALES, {}, { permissions: [{ ...permission, reason_text: { key: "declaration-rules.p", args: [] } }] })), "items:read", "reason_text");
  names(manifestProblems(withLocales(LOCALES, {}, { permissions: [{ ...permission, reason_text: { key: "other.p" } }] })), "items:read", "reason_text");
  assert.equal(manifestProblems(withLocales(LOCALES, {}, { permissions: [{ ...permission, reason_text: { literal: "a".repeat(201) } }] })), "");
  names(manifestProblems(withLocales(LOCALES, {}, { permissions: [{ ...permission, reason_text: { literal: "a\nb" } }] })), "items:read", "reason_text");
  assert.equal(manifestProblems(withLocales(LOCALES, {}, { permissions: [rawPermission], actions: [{ ...query, action: { ...query.action, title_text: { literal: "t".repeat(81) } } }] })), "");
  assert.equal(manifestProblems(withLocales(LOCALES, {}, { permissions: [rawPermission], actions: [{ ...query, action: { ...query.action, description_text: { literal: "d".repeat(401) } } }] })), "");
  assert.equal(manifestProblems(withLocales(LOCALES, {}, { permissions: [rawPermission], actions: [query], read_groups: [{ ...readGroup, title_text: { literal: "g".repeat(81) } }] })), "");
  assert.equal(manifestProblems(withLocales(LOCALES, {}, { permissions: [rawPermission], actions: [query], read_groups: [{ ...readGroup, description_text: { literal: "g".repeat(201) } }] })), "");

  // Standalone inspectActionDeclarations also refuses malformed action title_text / description_text.
  assert.ok(inspectActionDeclarations([{ ...query, action: { ...query.action, title_text: { literal: "a\nb" } } }], undefined).some(line => line.includes("title_text")));
  assert.ok(inspectActionDeclarations([{ ...query, action: { ...query.action, description_text: { key: "x.y", fallback: "nope" } } }], undefined).some(line => line.includes("description_text")));
});
