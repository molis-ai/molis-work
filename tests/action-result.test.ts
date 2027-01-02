import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, actionDotPathValue, actionErrorFromAvailability, actionResultOwnerScope, declaredUndo, presentActionResult, validActionResultLinkRef, validActionResultSummaryRef, type ActionAvailability, type ActionDefinition, type ActionResultView, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { inspectActionDeclarations, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { installTextForTest, pluginTextOwner, say } from "@molis-ai/molis-work-plugin-sdk/ui";

const view: ActionResultView = { summary: "已保存材料", title_pointer: "/item/name", text_pointer: "/item/body",
  link: { label: "打开材料", href_template: "/projects/{project_id}/?openItem={/item/id}&openTitle={/item/name}" } };
const definition = (resultView: unknown): ActionDefinition => ({ capability_id: "sample.create", operation: "command",
  action: { title: "新建", description: "新建一份材料", kind: "operation", effect: "local_write", scope: "project", audiences: ["workflow"], permissions: [], subject_kinds: [],
    input_schema: { type: "object" }, result_view: resultView as ActionResultView } });

test("SLIM-20-L1p result presentation keeps complete provider-selected fields and the safe internal link", () => {
  assert.deepEqual(inspectActionDeclarations([definition(view)], undefined), []);
  const result = presentActionResult(view, { item: { id: "a/b?x=1", name: "研究 & 复盘", body: "真实正文", internal_path: "/private/secret" } }, "project-one");
  assert.deepEqual(result, { summary: "已保存材料", title: "研究 & 复盘", text: "真实正文",
    link: { label: "打开材料", href: "/projects/project-one/?openItem=a%2Fb%3Fx%3D1&openTitle=%E7%A0%94%E7%A9%B6%20%26%20%E5%A4%8D%E7%9B%98" } });
  const name = "名".repeat(301), body = "正文".repeat(3000);
  const long = presentActionResult(view, { item: { id: "目标", name, body } }, "p");
  assert.equal(long?.title, name); assert.equal(long?.text, body);
  assert.equal(long?.link?.href, `/projects/p/?openItem=${encodeURIComponent("目标")}&openTitle=${encodeURIComponent(name)}`);
  const missing = presentActionResult(view, { item: { body } }, "p");
  assert.equal(missing?.link, undefined); assert.equal(missing?.title, undefined);
  assert.equal(presentActionResult(undefined, { ok: true }), undefined);
  assert.equal(presentActionResult(view, { item: { id: "i", name: "t" } })?.link, undefined, "no project means no invented destination");
});

test("104-1b a declared truncated pointer marks the presentation only when the model's flag is true", () => {
  const cut: ActionResultView = { summary: "拆分结果", text_pointer: "/text", truncated_pointer: "/truncated" };
  assert.deepEqual(inspectActionDeclarations([definition(cut)], undefined), []);
  assert.deepEqual(presentActionResult(cut, { json_invalid: true, text: "{\"steps\":[", truncated: true }),
    { summary: "拆分结果", text: "{\"steps\":[", truncated: true });
  for (const truncated of [undefined, false, "true", 1]) assert.equal(presentActionResult(cut, { text: "完整", truncated })?.truncated, undefined, String(truncated));
  assert.equal(presentActionResult({ summary: "结果", text_pointer: "/text" }, { text: "半句", truncated: true })?.truncated, undefined, "undeclared, the flag stays in the output only");
  assert.ok(inspectActionDeclarations([definition({ ...cut, truncated_pointer: "truncated" })], undefined).length);
});

test("result declarations reject unsafe destinations and invalid pointers before registration", () => {
  for (const href_template of ["https://elsewhere.test/", "//elsewhere.test/", "javascript:alert(1)", "/\\elsewhere.test/", "/\nelsewhere.test/", "/{unknown}", "/{unfinished"]) {
    assert.ok(inspectActionDeclarations([definition({ ...view, link: { label: "打开", href_template } })], undefined).length, href_template);
  }
  assert.ok(inspectActionDeclarations([definition({ summary: "", title_pointer: "item.name" })], undefined).length);
  assert.ok(inspectActionDeclarations([definition({ summary: "结果", text_pointer: "/bad~escape" })], undefined).length);
  assert.equal(presentActionResult(view, { item: { id: "i", name: "\ud800" } }, "p")?.link, undefined, "bad provider text cannot fail a completed write");
  assert.equal(presentActionResult(view, { item: { id: "..", name: "t" } }, "p")?.link, undefined);
  assert.deepEqual(presentActionResult({ summary: "结果", title_pointer: "/a~1b/~0name", text_pointer: "/constructor/name" }, { "a/b": { "~name": false } }),
    { summary: "结果", title: "false" }, "JSON Pointer escapes work; prototype fields are never read");
});

test("QEA-125 a declared Home destination uses the same result pointer and cannot borrow a project", () => {
  const link = { ...view.link!, home_href_template: "/settings/kit?draft={/item/id}" };
  const scoped = { ...view, link };
  assert.deepEqual(inspectActionDeclarations([definition(scoped)], undefined), []);
  const output = { item: { id: "saved/body", name: "Draft" }, project_id: "output-is-not-the-caller" };
  assert.equal(presentActionResult(scoped, output)?.link?.href, "/settings/kit?draft=saved%2Fbody");
  assert.equal(presentActionResult(scoped, output, "caller-project")?.link?.href, "/projects/caller-project/?openItem=saved%2Fbody&openTitle=Draft");
  assert.equal(presentActionResult(scoped, { item: { id: "." } })?.link, undefined);
  assert.equal(presentActionResult(scoped, { item: { id: "d" } }, "caller-project")?.link, undefined, "a project with a missing result value cannot choose the Home destination");
  for (const home_href_template of ["//elsewhere.test/a", "/projects/{project_id}/drafts", "/{unrecognized}", "/{unterminated", "/{/invalid~pointer}", null]) {
    assert.ok(inspectActionDeclarations([definition({ ...scoped, link: { ...link, home_href_template } })], undefined).length, String(home_href_template));
  }
});

test("ASC-69: a pending connection is declared by pointer and presented only as a bounded authorization id", () => {
  const pending: ActionResultView = { summary: "接入方案已准备", pending_connection: { authorization_pointer: "/authorization_id" } };
  assert.deepEqual(inspectActionDeclarations([definition(pending)], undefined), []);
  const id = "4f2c1a9e-7b3d-4c55-9a10-2e6f0b8d1c47";
  assert.deepEqual(presentActionResult(pending, { authorization_id: id, setup: { secret: "x" } }),
    { summary: "接入方案已准备", pending_connection: { authorization_id: id } }, "only the id at the pointer is kept");
  for (const value of ["a/b", "", "x".repeat(101), "id with space", { id }, null, true, 42]) {
    assert.equal(presentActionResult(pending, { authorization_id: value })?.pending_connection, undefined, JSON.stringify(value));
  }
  assert.equal(presentActionResult(pending, {})?.pending_connection, undefined);
  for (const pending_connection of [{ authorization_pointer: "" }, { authorization_pointer: "authorization_id" }, { authorization_pointer: "/bad~escape" }, {}, "/authorization_id"]) {
    assert.ok(inspectActionDeclarations([definition({ summary: "结果", pending_connection })], undefined).length, JSON.stringify(pending_connection));
  }
});

test("a declared undo reads its input from the output by dot path, and offers nothing it cannot fill", () => {
  assert.equal(actionDotPathValue({ spark: { id: "s1" } }, "spark.id"), "s1");
  assert.equal(actionDotPathValue({ spark: null }, "spark.id"), undefined);
  assert.equal(actionDotPathValue("text", "length"), undefined);
  type Undo = ActionView["action"]["undo"];
  const undoing = (undo: Undo, operation: "command" | "query" = "command"): ActionView => ({ capability_id: "sample.create", operation,
    provider: { provider_id: "sample-provider", title: "Sample", kind: "plugin" }, availability: { available: true }, action: { ...definition(undefined).action, undo } });
  const undo: Undo = { capability_id: "sample.discard", input: { id: "item.id", ids: ["item.id"], expected_revision: "item.revision" } };
  assert.deepEqual(declaredUndo(undoing(undo), { item: { id: "a1", revision: 3 } }),
    { reference: { capability_id: "sample.discard", provider_id: "sample-provider" }, input: { id: "a1", ids: ["a1"], expected_revision: 3 } });
  for (const missing of [{ item: { id: "a1" } }, { item: { id: "", revision: 3 } }, { item: { id: null, revision: 3 } }, null])
    assert.equal(declaredUndo(undoing(undo), missing), null, "an output that does not say what to undo offers no undo");
  assert.equal(declaredUndo(undoing(undefined), { item: { id: "a1" } }), null);
  assert.equal(declaredUndo(undoing(undo, "query"), { item: { id: "a1", revision: 3 } }), null);
});

test("actionErrorFromAvailability preserves text_key and text_args", () => {
  const unavailable: ActionAvailability = {
    available: false,
    code: "demo.not_ready",
    reason: "Demo not ready",
    text_key: "demo.error.not-ready",
    text_args: { count: 3 },
  };
  const err = actionErrorFromAvailability(unavailable);
  assert.equal(err.code, "demo.not_ready");
  assert.equal(err.text_key, "demo.error.not-ready");
  assert.deepEqual(err.text_args, { count: 3 });
});

test("Decision 97: result_view.summary_text and link.label_text accept only allowlisted workbench keys and carry them into ActionResultPresentation", () => {
  const localized: ActionResultView = {
    summary: "Completed",
    summary_text: { owner: "workbench", key: "common.presentation.done" },
    text_pointer: "/text",
    link: {
      label: "View in AI kits",
      label_text: { owner: "workbench", key: "workbench.automation-adoption.open-kit" },
      href_template: "/settings/kit?project={project_id}",
    },
  };
  assert.deepEqual(inspectActionDeclarations([definition(localized)], undefined), []);
  assert.deepEqual(presentActionResult(localized, { text: "pong" }, "proj-1"), {
    summary: "Completed",
    summary_text: { owner: "workbench", key: "common.presentation.done" },
    text: "pong",
    link: {
      label: "View in AI kits",
      label_text: { owner: "workbench", key: "workbench.automation-adoption.open-kit" },
      href: "/settings/kit?project=proj-1",
    },
  });
  const forged = [
    { owner: "workbench", key: "workbench.settings.title" },
    { owner: "workbench", key: "common.error.internal" },
    { owner: "other-plugin", key: "common.presentation.done" },
    { owner: "workbench", key: "common.presentation.done", extra: true },
    { key: "common.presentation.done" },
    { literal: "Completed" },
    "common.presentation.done",
  ];
  for (const summary_text of forged) {
    assert.ok(inspectActionDeclarations([definition({ summary: "Completed", summary_text })], undefined).length, JSON.stringify(summary_text));
    assert.deepEqual(presentActionResult({ summary: "Completed", summary_text } as unknown as ActionResultView, { text: "pong" }), { summary: "Completed" });
  }
  const forgedLinks = [
    { owner: "workbench", key: "workbench.settings.title" },
    { owner: "workbench", key: "common.presentation.done" },
    { owner: "other-plugin", key: "workbench.automation-adoption.open-kit" },
    { owner: "workbench", key: "workbench.automation-adoption.open-kit", extra: true },
    { key: "workbench.automation-adoption.open-kit" },
    { literal: "Open" },
    "workbench.automation-adoption.open-kit",
  ];
  for (const label_text of forgedLinks) {
    assert.ok(inspectActionDeclarations([definition({ summary: "Completed", link: { label: "Open", label_text, href_template: "/settings/kit" } })], undefined).length, JSON.stringify(label_text));
    assert.deepEqual(presentActionResult({ summary: "Completed", link: { label: "Open", label_text, href_template: "/settings/kit" } } as unknown as ActionResultView, {}), {
      summary: "Completed",
      link: { label: "Open", href: "/settings/kit" },
    });
  }
});

test("Decision 97: result_view accepts plugin/system-owned TextRefs, localizes in ZH/EN/JA, and blocks cross-plugin owner spoofing", () => {
  const PLUGIN_A = "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891";
  const PLUGIN_B = "e09bb1cc-e709-492a-a1f8-b27ed89514c8";
  const scopeA = { owner: PLUGIN_A, prefix: "goals" };
  const pluginView: ActionResultView = {
    summary: "Goal proposal submitted",
    summary_text: { owner: PLUGIN_A, key: "goals.action-result.proposal-submitted" },
    link: {
      label: "Confirm in Goals",
      label_text: { owner: PLUGIN_A, key: "goals.action-result.confirm-in-goals" },
      href_template: "/projects/{project_id}/goals",
    },
  };
  assert.deepEqual(inspectActionDeclarations([definition(pluginView)], undefined, scopeA), []);
  const presented = presentActionResult(pluginView, {}, "proj-1", scopeA);
  assert.deepEqual(presented, {
    summary: "Goal proposal submitted",
    summary_text: { owner: PLUGIN_A, key: "goals.action-result.proposal-submitted" },
    link: {
      label: "Confirm in Goals",
      label_text: { owner: PLUGIN_A, key: "goals.action-result.confirm-in-goals" },
      href: "/projects/proj-1/goals",
    },
  });

  // System non-workbench owner (`system.shelf`) works with its own prefix and rejects mismatched prefixes.
  const shelfScope = actionResultOwnerScope({ kind: "plugin", plugin_id: "system.shelf" });
  const shelfView: ActionResultView = {
    summary: "Material received",
    summary_text: { owner: "system.shelf", key: "shelf.action-result.material-received" },
    link: { label: "Open material", label_text: { owner: "system.shelf", key: "shelf.action-result.open-material" }, href_template: "/shelf" },
  };
  assert.deepEqual(inspectActionDeclarations([definition(shelfView)], undefined, shelfScope), []);
  assert.equal(validActionResultSummaryRef({ owner: "system.shelf", key: "goals.action-result.proposal-submitted" }, shelfScope), false);

  // Valid TextArgs are allowed; malformed or duplicate TextArgs are rejected.
  assert.equal(validActionResultSummaryRef({ owner: PLUGIN_A, key: "goals.action-result.count", args: [{ name: "count", kind: "number", number: 2 }] }, scopeA), true);
  assert.equal(validActionResultSummaryRef({ owner: PLUGIN_A, key: "goals.action-result.count", args: [{ name: "count", kind: "number", number: Number.NaN }] }, scopeA), false);
  assert.equal(validActionResultSummaryRef({ owner: PLUGIN_A, key: "goals.action-result.count", args: [{ name: "a", kind: "text", text: "1" }, { name: "a", kind: "text", text: "2" }] }, scopeA), false);

  // Cross-plugin owner spoofing, prefix spoofing, and common.*/workbench.* hijacking are rejected at every layer.
  const spoofedRefs = [
    { owner: PLUGIN_B, key: "todo.action-result.created" },
    { owner: "system.shelf", key: "shelf.action-result.material-received" },
    { owner: PLUGIN_A, key: "todo.action-result.created" },
    { owner: PLUGIN_A, key: "common.presentation.done" },
    { owner: PLUGIN_A, key: "workbench.action-result.guidance-saved" },
    { owner: "not-a-uuid", key: "goals.action-result.proposal-submitted" },
  ];
  for (const ref of spoofedRefs) {
    assert.equal(validActionResultSummaryRef(ref, scopeA), false, `summary_text must reject ${JSON.stringify(ref)}`);
    assert.equal(validActionResultLinkRef(ref, scopeA), false, `link.label_text must reject ${JSON.stringify(ref)}`);
    assert.ok(inspectActionDeclarations([definition({ summary: "Done", summary_text: ref })], undefined, scopeA).length, JSON.stringify(ref));
    assert.deepEqual(presentActionResult({ summary: "Done", summary_text: ref }, {}, "proj-1", scopeA), { summary: "Done" });
  }

  // `parsePluginManifest` enforces the manifest's own `plugin_uuid` + `ui.locales.text_prefix` scope automatically.
  const baseManifest = {
    plugin_uuid: PLUGIN_A,
    name: "Goals",
    permissions: [],
    artifacts: { produces: [], consumes: [] },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    ui: { contributions: [], locales: { default: "en", available: ["en", "zh", "ja"], text_prefix: "goals" } },
    actions: [definition(pluginView)],
  };
  assert.doesNotThrow(() => parsePluginManifest(baseManifest));
  const isInvalidResultView = (error: unknown) =>
    error instanceof ActionError &&
    error.code === "plugin.declaration_invalid" &&
    JSON.stringify(error.details).includes("result_view definition is invalid");
  assert.throws(() => parsePluginManifest({
    ...baseManifest,
    actions: [definition({ summary: "Spoof", summary_text: { owner: PLUGIN_B, key: "todo.action-result.created" } })],
  }), isInvalidResultView, "parsePluginManifest must block cross-plugin summary_text owner");
  assert.throws(() => parsePluginManifest({
    ...baseManifest,
    actions: [definition({ summary: "Spoof", link: { label: "Open", label_text: { owner: PLUGIN_A, key: "other.action-result.open" }, href_template: "/x" } })],
  }), isInvalidResultView, "parsePluginManifest must block mismatched text_prefix");

  // End-to-end ZH/EN/JA resolution in the producing plugin's own dictionary.
  const owner = pluginTextOwner({ plugin_uuid: PLUGIN_A, ui: { locales: { text_prefix: "goals" } } });
  const packs = [
    { owner: PLUGIN_A, locale: "en", messages: { "goals.action-result.proposal-submitted": "Goal proposal submitted: confirm in Goals to take effect", "goals.action-result.confirm-in-goals": "Confirm in Goals" } },
    { owner: PLUGIN_A, locale: "zh", messages: { "goals.action-result.proposal-submitted": "已提交目标提案，请在目标页确认生效", "goals.action-result.confirm-in-goals": "前往目标页确认" } },
    { owner: PLUGIN_A, locale: "ja", messages: { "goals.action-result.proposal-submitted": "目標の提案を送信しました。Goals で確認すると反映されます", "goals.action-result.confirm-in-goals": "Goals で確認" } },
  ];
  for (const [locale, expectedSummary, expectedLink] of [
    ["en", "Goal proposal submitted: confirm in Goals to take effect", "Confirm in Goals"],
    ["zh", "已提交目标提案，请在目标页确认生效", "前往目标页确认"],
    ["ja", "目標の提案を送信しました。Goals で確認すると反映されます", "Goals で確認"],
  ] as const) {
    const restore = installTextForTest({ packs, owners: [owner], locale });
    try {
      assert.equal(say.text({ ...presented!.summary_text!, fallback: presented!.summary }), expectedSummary);
      assert.equal(say.text({ ...presented!.link!.label_text!, fallback: presented!.link!.label }), expectedLink);
    } finally {
      restore();
    }
  }
});
