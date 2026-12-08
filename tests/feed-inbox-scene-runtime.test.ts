import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import type { ActionCallContext, ActionClient, ActionExecutionContext, ActionSceneBinding, ActionSceneUsage, ActionSceneView, ActionView, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { type JudgmentRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { INBOX_NEXT_SCENE_ID } from "@molis-ai/molis-work-plugin-inbox";
import { createFeedSceneRuntime, feedCaptureContent, feedCaptureScene, feedCaptureSubjectRevision, feedInformationPlanContext, feedInformationPlanData, type FeedApplication, type FeedItemRecord } from "@molis-ai/molis-work-plugin-feed";
import { inboxManifest, createInboxSceneRuntime, inboxNextScene, inboxSceneBindingId, withStagedFeedContent } from "@molis-ai/molis-work-plugin-inbox";
import { installHostUiText, registeredBuiltinText, runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-app-local-host";

// FI-1 (specs/archive/repository-anti-corruption/slices/feed-inbox-runtime.md, PG-034): the judgment side of Feed's capture scene and of Inbox's
// next-step scene belongs to the plugins. The Host supplies the owners' data (the judgment ledger, the readable item) to Feed and decides
// nothing about which judgments hold; Inbox is a Plugin Runtime plugin (FI-6) and runs its scene over the platform's scene and judgment
// services. These tests run the plugins' runtimes over fake ports, with no database and no Host.

const PROJECT = "project-1";
// The Inbox scene runtime now words its own fixed sentences with the plugin's words, in the language of the read
// (scene-runtime.ts, `inbox.judgment.*`): a test that calls its ports needs the text context and its owner installed.
installHostUiText();
const inboxOwner = registeredBuiltinText(inboxManifest);
assert.ok(inboxOwner);
const inInbox = <T>(locale: "zh" | "en", run: () => T): T => runWithLocale(locale, () => runWithRegisteredText(inboxOwner, run));
const caller = { actor_id: "tester", project_id: PROJECT, permissions: ["feed:read", "feed:write", "inbox:read", "inbox:write"] } as unknown as ActionExecutionContext;
const FUNCTION = { capability_id: "functions.rule.rule-a", provider_id: "system.functions" } as const;

const itemOf = (revision: number, title = "标题"): FeedItemRecord => ({ item_id: "item-1", revision, title, summary: "摘要", body: null, materials: [] }) as never;
const judgment = (over: Partial<JudgmentRecord> & { subject: JudgmentRecord["subject"]; provenance: NonNullable<JudgmentRecord["scene_provenance"]> }): JudgmentRecord =>
  ({ outcome: "ok", suggested_behavior_ids: ["feed.open"], scene_provenance: over.provenance, ...over }) as never;
const usage = (over: Partial<ActionSceneUsage> = {}): ActionSceneUsage => ({ scene_id: feedCaptureScene.scene_id, binding_id: "feed.capture:rule-1", revision: "r1", enabled: true,
  availability: { available: true }, function: FUNCTION, ...over }) as never;
const sceneView = (sceneId: string, version: number, compatible: boolean, availability: unknown = { available: true }, reason?: string): ActionSceneView =>
  ({ definition: { scene_id: sceneId, version }, compatible, availability, ...(reason ? { reason } : {}) }) as never;

function feedRuntime(over: { usages?: ActionSceneUsage[]; judgments?: JudgmentRecord[]; item?: (id: string) => FeedItemRecord; views?: ActionSceneView[]; actions?: Partial<ActionClient>; feed?: Partial<FeedApplication> } = {}) {
  const recorded: unknown[] = [];
  const scenes = { usages: async () => over.usages ?? [], discoverScenes: async () => over.views ?? [],
    discoverScenesFor: (_caller: ActionCallContext, refs: readonly ExactActionReference[]) => refs.map(() => over.views ?? []) } as never;
  const actions = { discover: async () => [], invoke: async () => ({ status: "ok", suggested_behavior_ids: [] }), ...over.actions } as never;
  const runtime = createFeedSceneRuntime({ projectId: PROJECT, feed: (over.feed ?? {}) as FeedApplication, actions, scenes, host: {
    latestJudgments: () => over.judgments ?? [],
    recordJudgment: input => { recorded.push(input); return {} as never; },
    item: over.item ?? (() => itemOf(1)),
  } });
  return { ...runtime, recorded };
}

test("FI-1 RAC-480 the Host has no scene file for Feed or Inbox: both scenes run in their plugins, over services.scenes and services.judgments", () => {
  // FI-6 deleted the Host's Feed scene file, which by FI-1 had kept no judgment logic; Inbox never had one after FI-1.
  for (const file of ["apps/local-host/src/feed-scene.ts", "apps/local-host/src/inbox-scene.ts"]) {
    assert.equal(existsSync(new URL(`../${file}`, import.meta.url)), false, `${file}: the scene runs in the plugin`);
  }
});

test("FI-1 RAC-481 Feed recommends only judgments that still hold: the binding, its revision and the item's content all unchanged", async () => {
  const item = itemOf(1);
  const holds = judgment({ subject: { kind: "feed_item", id: "item-1", project_id: PROJECT },
    provenance: { binding_id: "feed.capture:rule-1", binding_revision: "r1", function: FUNCTION, subject_revision: feedCaptureSubjectRevision(item) } });
  const staleRevision = judgment({ subject: { kind: "feed_item", id: "item-1", project_id: PROJECT },
    provenance: { binding_id: "feed.capture:rule-1", binding_revision: "r1", function: FUNCTION, subject_revision: "changed" } });
  const staleBinding = judgment({ subject: { kind: "feed_item", id: "item-1", project_id: PROJECT },
    provenance: { binding_id: "feed.capture:rule-1", binding_revision: "r0", function: FUNCTION, subject_revision: feedCaptureSubjectRevision(item) } });
  const failed = judgment({ outcome: "needs_review", subject: { kind: "feed_item", id: "item-1", project_id: PROJECT },
    provenance: { binding_id: "feed.capture:rule-1", binding_revision: "r1", function: FUNCTION, subject_revision: feedCaptureSubjectRevision(item) } });
  const other = judgment({ subject: { kind: "inbox_entry", id: "entry-1", project_id: PROJECT },
    provenance: { binding_id: "feed.capture:rule-1", binding_revision: "r1", function: FUNCTION, subject_revision: feedCaptureSubjectRevision(item) } });
  const run = (over: Parameters<typeof feedRuntime>[0]) => feedRuntime({ item: () => item, usages: [usage()], ...over }).selection.recommendations(caller);
  assert.deepEqual(await run({ judgments: [holds] }), { recommendations: [{ item_id: "item-1", suggested_behavior_ids: ["feed.open"] }] });
  for (const [what, judgments, usages] of [["a changed item", [staleRevision], [usage()]], ["a changed binding", [staleBinding], [usage()]], ["a judgment that needed review", [failed], [usage()]],
    ["another subject kind", [other], [usage()]], ["a paused binding", [holds], [usage({ enabled: false })]], ["an unavailable binding", [holds], [usage({ availability: { available: false, reason: "x" } as never })]],
    ["another function", [holds], [usage({ function: { ...FUNCTION, capability_id: "functions.rule.rule-b" } })]]] as const) {
    assert.deepEqual(await run({ judgments: [...judgments], usages: [...usages] }), { recommendations: [] }, what);
  }
  const gone = Object.assign(new Error("gone"), { code: "feed.item_not_found" });
  assert.deepEqual(await run({ judgments: [holds], item: () => { throw gone; } }), { recommendations: [] }, "an item that no longer exists is skipped");
  await assert.rejects(run({ judgments: [holds], item: () => { throw new Error("storage broke"); } }), /storage broke/u, "any other failure is not hidden");
});

test("FI-1 RAC-481 Feed validates a rule's judgment against the capture scene and previews only a validated one", async () => {
  const ok = feedRuntime({ views: [sceneView(feedCaptureScene.scene_id, feedCaptureScene.version, true)] });
  assert.deepEqual(await ok.selection.validate(FUNCTION, caller), FUNCTION);
  const invoked: unknown[] = [];
  const preview = feedRuntime({ views: [sceneView(feedCaptureScene.scene_id, feedCaptureScene.version, true)],
    actions: { invoke: (async (_caller: unknown, reference: unknown, input: unknown) => { invoked.push([reference, input]); return { status: "ok", suggested_behavior_ids: ["feed.open"] }; }) as never } });
  assert.deepEqual(await preview.selection.preview(FUNCTION, "正文", caller), { status: "ok", suggested_behavior_ids: ["feed.open"] });
  assert.deepEqual(invoked, [[FUNCTION, { content: "正文" }]]);
  for (const [what, views] of [["no scene at all", []], ["another scene", [sceneView("other.scene", 1, true)]], ["another version", [sceneView(feedCaptureScene.scene_id, feedCaptureScene.version + 1, true)]],
    ["an incompatible scene", [sceneView(feedCaptureScene.scene_id, feedCaptureScene.version, false, { available: true }, "不兼容")]],
    ["an unavailable scene", [sceneView(feedCaptureScene.scene_id, feedCaptureScene.version, true, { available: false, reason: "没权限" }, "没权限")]]] as const) {
    const runtime = feedRuntime({ views: [...views], actions: { invoke: (async () => { assert.fail("a preview must not run an unvalidated judgment"); }) as never } });
    await assert.rejects(runtime.selection.validate(FUNCTION, caller), { code: "actions.binding_invalid" }, what);
    await assert.rejects(runtime.selection.preview(FUNCTION, "正文", caller), { code: "actions.binding_invalid" }, what);
  }
});

const action = (reference: typeof FUNCTION, title = "规则 A"): ActionView => ({ capability_id: reference.capability_id, provider: { provider_id: reference.provider_id, title: "Functions" },
  action: { kind: "judgment", title } }) as never;
const entry = (over: Partial<{ revision: number; status: string; reason: string }> = {}) =>
  ({ entry_key: "entry-1", revision: 1, status: "open", reason: "manual", detail: { k: 1 }, subject_type: "manual", subject_id: "entry-1", ...over });

function inboxRuntime(over: { entry?: (id: string) => ReturnType<typeof entry>; bound?: ActionSceneBinding | null; judgments?: JudgmentRecord[]; usages?: ActionSceneUsage[];
  views?: ActionSceneView[]; capabilities?: ActionView[]; content?: (id: string) => Promise<never> } = {}) {
  const bound: ActionSceneBinding[] = [], saved: ActionSceneBinding[] = [], events: JudgmentRecord[] = [], recorded: unknown[] = [];
  const scenes = { usages: async () => over.usages ?? [], discoverScenes: async () => over.views ?? [sceneView(INBOX_NEXT_SCENE_ID, 1, true)],
    discoverScenesFor: async (refs: readonly ExactActionReference[]) => refs.map(() => over.views ?? [sceneView(INBOX_NEXT_SCENE_ID, 1, true)]),
    bind: async (binding: ActionSceneBinding) => { bound.push(binding); }, runScene: async () => ({ ran: true }) } as never;
  const judgments = { latest: () => over.judgments ?? [], record: (input: unknown) => { recorded.push(input); return { judgment_id: "j1" } as never; } } as never;
  const runtime = createInboxSceneRuntime({ projectId: PROJECT, scenes, judgments,
    bindings: { get: () => over.bound ?? null, save: (_context, binding) => { saved.push(binding); } },
    judgmentActions: async () => over.capabilities ?? [], entry: id => (over.entry ?? (() => entry()))(id),
    content: over.content ?? (async () => { throw new Error("these entries point at no Feed item"); }), recordEvent: (_context, judgment) => { events.push(judgment); } });
  return { ...runtime, bound, saved, events, recorded };
}

test("FI-1 RAC-482 Inbox binds only a published rule, and unbinding pauses the binding it has", async () => {
  const runtime = inboxRuntime({ capabilities: [action(FUNCTION)] });
  await assert.rejects(async () => await runtime.ports.writeJudgment!("unknown-rule", caller), { code: "actions.binding_invalid" });
  assert.deepEqual(runtime.bound, [] as ActionSceneBinding[]);
  assert.deepEqual(await runtime.ports.writeJudgment!("rule-a", caller), { function_key: "rule-a" });
  assert.equal(runtime.bound.length, 1);
  assert.deepEqual({ id: runtime.bound[0]!.binding_id, scene: runtime.bound[0]!.scene_id, version: runtime.bound[0]!.scene_version, fn: runtime.bound[0]!.function, enabled: runtime.bound[0]!.enabled },
    { id: inboxSceneBindingId(PROJECT), scene: inboxNextScene.scene_id, version: inboxNextScene.version, fn: FUNCTION, enabled: true });
  const current: ActionSceneBinding = { ...runtime.bound[0]!, revision: "r1" };
  const paused = inboxRuntime({ bound: current, capabilities: [action(FUNCTION)] });
  await paused.ports.writeJudgment!(null, caller);
  assert.deepEqual(paused.bound.map(binding => binding.enabled), [false]);
  const none = inboxRuntime();
  await none.ports.writeJudgment!(null, caller);
  assert.deepEqual(none.bound, [], "nothing to pause, nothing bound");
});

test("FI-1 RAC-482 Inbox lists a rule only when its capability can run the scene, and says why a binding is not usable", async () => {
  type ReadState = { functions: unknown[]; function_key: string | null; summary: { reason: string | null; name: string | null } };
  const read = async (runtime: ReturnType<typeof inboxRuntime>, locale: "zh" | "en"): Promise<ReadState> =>
    await inInbox(locale, () => runtime.ports.readJudgment!(caller)) as unknown as ReadState;
  const compatible = inboxRuntime({ capabilities: [action(FUNCTION)] });
  const zhUnbound = await read(compatible, "zh"), enUnbound = await read(compatible, "en");
  assert.deepEqual(zhUnbound.functions, [{ function_key: "rule-a", name: "规则 A" }]);
  assert.deepEqual({ key: zhUnbound.function_key, reason: zhUnbound.summary.reason }, { key: null, reason: "还没绑定规则" });
  assert.deepEqual({ key: enUnbound.function_key, reason: enUnbound.summary.reason }, { key: null, reason: "No rule connected yet" },
    "the fixed sentence comes from Inbox's own words in the language of the read");
  const incompatible = inboxRuntime({ capabilities: [action(FUNCTION)], views: [sceneView(INBOX_NEXT_SCENE_ID, 1, false)] });
  assert.deepEqual((await read(incompatible, "zh")).functions, []);
  const binding: ActionSceneBinding = { binding_id: inboxSceneBindingId(PROJECT), scene_id: INBOX_NEXT_SCENE_ID, scene_version: 1, project_id: PROJECT, function: FUNCTION, enabled: true, revision: "r1", title: "t", href: "/" } as never;
  const unauthorised = inboxRuntime({ bound: binding, capabilities: [action(FUNCTION)] });
  const zhNoScene = await read(unauthorised, "zh"), enNoScene = await read(unauthorised, "en");
  assert.deepEqual({ key: zhNoScene.function_key, reason: zhNoScene.summary.reason }, { key: "rule-a", reason: "你暂时没有使用这项功能的权限" });
  assert.equal(enNoScene.summary.reason, "You don’t have access to this feature");
  // Another owner's reason (the scene's own availability words) is original text, shown as written in either language.
  const usage = { scene_id: INBOX_NEXT_SCENE_ID, binding_id: inboxSceneBindingId(PROJECT), revision: "r1", enabled: true, function: FUNCTION,
    availability: { available: false, reason: "此能力需要已配置的个人服务" } } as never;
  const unavailable = inboxRuntime({ bound: binding, capabilities: [action(FUNCTION)], usages: [usage] });
  const zhUnavailable = await read(unavailable, "zh"), enUnavailable = await read(unavailable, "en");
  assert.equal(zhUnavailable.summary.reason, "此能力需要已配置的个人服务");
  assert.equal(enUnavailable.summary.reason, "此能力需要已配置的个人服务", "another owner's reason is not looked up as a key");
  for (const [locale, state] of [["zh", zhUnavailable], ["en", enUnavailable]] as const) {
    const reason = state.summary.reason!;
    assert.doesNotMatch(reason, /…|这句话暂时显示不了|This text cannot be shown right now/u, `${locale}: the summary reason is never the unavailable placeholder`);
    assert.doesNotMatch(reason, /^inbox\./u, `${locale}: the summary reason is never a bare key`);
  }
  // A scene mismatch names the shared words by key, so the reason follows the language of the read.
  const mismatched = inboxRuntime({ bound: binding, capabilities: [action(FUNCTION)], usages: [{ ...(usage as object),
    availability: { available: false, code: "actions.binding_invalid", reason: "scene mismatch: choice_unavailable", text_key: "common.scene-mismatch.choice_unavailable", text_args: { choice: "归档" } } } as never] });
  assert.equal((await read(mismatched, "zh")).summary.reason, "「归档」现在用不了");
  assert.equal((await read(mismatched, "en")).summary.reason, "“归档” isn’t available right now");
});

test("FI-1 RAC-483 BP inbox judgment kept: Inbox keeps a judgment while its entry is open, marks one whose content changed since, and judges only open entries", async () => {
  const bindingUsage = (over: Partial<ActionSceneUsage> = {}) => usage({ scene_id: INBOX_NEXT_SCENE_ID, binding_id: inboxSceneBindingId(PROJECT), ...over });
  const first = inboxRuntime();
  const subject = { entry_key: "entry-1", revision: 1, status: "open", content: ["manual", JSON.stringify({ k: 1 })].join("\n") };
  const { createHash } = await import("node:crypto");
  const revision = createHash("sha256").update(subject.content).digest("hex");
  const holds = judgment({ subject: { kind: "inbox_entry", id: "entry-1", project_id: PROJECT },
    provenance: { binding_id: inboxSceneBindingId(PROJECT), binding_revision: "r1", function: FUNCTION, subject_revision: revision } });
  const bound = { binding_id: inboxSceneBindingId(PROJECT), scene_id: INBOX_NEXT_SCENE_ID, enabled: true, revision: "r1", function: FUNCTION } as never;
  const run = (over: Parameters<typeof inboxRuntime>[0]) => inboxRuntime({ bound, usages: [bindingUsage()], judgments: [holds], ...over }).ports.recommendations!(caller);
  assert.deepEqual((await run({})).judgments, [holds], "unchanged entry keeps its judgment");
  assert.deepEqual((await run({ entry: () => entry({ revision: 2, status: "in_progress" }) })).judgments, [holds], "a new revision or status alone keeps it as it is");
  assert.deepEqual((await run({ entry: () => entry({ reason: "edited" }) })).judgments, [{ ...holds, based_on_earlier_version: true }],
    "content changed since: kept, marked as based on an earlier version");
  assert.equal((await run({ entry: () => entry({ status: "done" }) })).judgments.length, 0, "a finished entry drops it");
  assert.equal((await run({ entry: () => { throw Object.assign(new Error("gone"), { code: "inbox.entry_not_found" }); } })).judgments.length, 0, "a missing entry drops it");
  // A Feed item the caller's directory cannot read (a client not granted Feed's content read) is said to the caller, not taken for an item
  // that is gone: without Feed in the project its entries are not Inbox's to show at all (`inbox.entry_not_found` above).
  const feedEntry = () => ({ ...entry(), subject_type: "feed_item", subject_id: "item-1" });
  const unreachable = async () => { throw Object.assign(new Error("要调用的动作或版本未在当前项目登记"), { code: "actions.dependency_missing" }); };
  await assert.rejects(run({ entry: feedEntry, content: unreachable }), { code: "actions.dependency_missing" });
  assert.equal((await run({ entry: feedEntry, content: async () => { throw Object.assign(new Error("gone"), { code: "feed.item_not_found" }); } })).judgments.length, 0, "an item that is gone drops it");
  await assert.rejects(run({ entry: () => { throw new Error("storage broke"); } }), /storage broke/u);
  assert.equal((await run({ usages: [bindingUsage({ enabled: false })] })).judgments.length, 0, "a paused binding gives none");
  assert.equal((await run({ usages: [] })).judgments.length, 0, "no right to the scene gives none");
  assert.equal(first.recorded.length, 0);
  const finished = inboxRuntime({ entry: () => entry({ status: "dismissed" }) });
  await assert.rejects(finished.ports.evaluateJudgment!(["entry-1"], caller), { code: "actions.subject_unavailable" });
  assert.deepEqual(await inboxRuntime().ports.evaluateJudgment!(["entry-1", "entry-1"], caller), { judgments: [{ ran: true }] }, "an id given twice is judged once");
});

test("FI-1 RAC-483 BP inbox judgment kept: a judgment is recorded with the binding it came from, the content it read, and becomes an event of the entry", async () => {
  const runtime = inboxRuntime();
  const binding = { binding_id: inboxSceneBindingId(PROJECT), revision: "r7", function: FUNCTION } as never;
  const effects: string[] = [];
  const context = { ...caller, beforeEffect: async () => { effects.push("checked"); } };
  const handler = runtime.handler as { consume(caller: unknown, input: unknown, result: unknown, execution: { binding: ActionSceneBinding; state: unknown }): unknown };
  const state = { entry_key: "entry-1", revision: 1, status: "open", content: ["manual", JSON.stringify({ k: 1 })].join("\n") };
  await handler.consume(context, {}, { status: "ok", suggested_behavior_ids: ["inbox.done"] }, { binding, state });
  assert.deepEqual(effects, ["checked"], "the ledger is written only after the call's own check before an effect");
  assert.equal(runtime.recorded.length, 1);
  assert.deepEqual(runtime.recorded[0], { function: FUNCTION, subject: { kind: "inbox_entry", id: "entry-1", project_id: PROJECT }, scene_id: INBOX_NEXT_SCENE_ID,
    scene_provenance: { binding_id: inboxSceneBindingId(PROJECT), binding_revision: "r7", function: FUNCTION, subject_revision: (runtime.recorded[0] as { scene_provenance: { subject_revision: string } }).scene_provenance.subject_revision },
    outcome: "ok", suggested_behavior_ids: ["inbox.done"], error_code: null });
  assert.equal(runtime.events.length, 1);
  // The entry changed while the judgment ran: the paid answer is recorded as of the content the model read.
  await handler.consume(context, {}, { status: "ok", suggested_behavior_ids: ["inbox.verify"] }, { binding, state: { ...state, content: "older content" } });
  assert.equal(runtime.recorded.length, 2, "a judgment of a changed entry is recorded");
  const { createHash } = await import("node:crypto");
  assert.equal((runtime.recorded[1] as { scene_provenance: { subject_revision: string } }).scene_provenance.subject_revision, createHash("sha256").update("older content").digest("hex"),
    "its provenance names the content it read");
  // Revoked before the effect (C-09): nothing is written.
  await assert.rejects(Promise.resolve().then(() => handler.consume({ ...context, beforeEffect: async () => { throw new Error("revoked"); } }, {}, { status: "ok", suggested_behavior_ids: [] }, { binding, state })), /revoked/);
  assert.equal(runtime.recorded.length, 2, "a revoked call records nothing");
});

test("FI-6 a callback of the scene that no Inbox action started judges nothing for an entry that points at a Feed item", async () => {
  const feedEntry = { ...entry(), subject_type: "feed_item", subject_id: "item-1" };
  const runtime = inboxRuntime({ entry: () => feedEntry });
  const handler = runtime.handler as { prepare(caller: unknown, event: unknown): unknown };
  assert.throws(() => handler.prepare(caller, { entry_key: "entry-1" }), { code: "actions.subject_unavailable" }, "the item's text arrives only with Inbox's own evaluate action");
  const staged = withStagedFeedContent(new Map([["item-1", { item_id: "item-1", revision: 1, title: "标题", summary: null, body: "正文", materials: [] }]]),
    () => handler.prepare(caller, { entry_key: "entry-1" })) as { input: { content: string } };
  assert.match(staged.input.content, /正文/u);
});

test("F-pm3-04 Feed capture content, scene preview and information plan redact secrets and cap capture text safely to 8000 characters", async () => {
  const fakeOpenAiKey = (tag: string) => ["sk", "proj", tag].join("-");
  const secretTitle = fakeOpenAiKey("secret1234567890abcdef");
  const secretSummary = ["ghp", "1234567890abcdefghij123456789012"].join("_");
  const secretTail = fakeOpenAiKey("tail9876543210fedcba");
  const secretBoundary = fakeOpenAiKey("boundary1234567890abcdef");
  const secretPrompt = fakeOpenAiKey("prompt1234567890abcdef");

  const longItem: FeedItemRecord = {
    ...itemOf(1, `标题 ${secretTitle}`),
    source_id: "src-1",
    tags: [],
    summary: `摘要 ${secretSummary}`,
    body: `${"a".repeat(7960)}🟢${"b".repeat(5000)} ${secretTail}`,
    materials: [],
  };
  const captured = feedCaptureContent(longItem);
  assert.ok(captured.length <= 8000, `capture content exceeded 8000 UTF-16 units: ${captured.length}`);
  assert.ok([...captured].length <= 8000, `capture content exceeded 8000 code points: ${[...captured].length}`);
  assert.equal(captured.isWellFormed(), true, "truncation must not split surrogate pairs");
  assert.ok(captured.includes("[REDACTED TOKEN]"));
  for (const secret of [secretTitle, secretSummary, secretTail]) {
    assert.equal(captured.includes(secret), false, `capture content must not retain ${secret}`);
  }

  const boundaryItem: FeedItemRecord = {
    ...itemOf(1, "T"),
    source_id: "src-1",
    tags: [],
    summary: "",
    body: `${"x".repeat(7989)} ${secretBoundary}${"y".repeat(200)}`,
    materials: [],
  };
  const boundaryCaptured = feedCaptureContent(boundaryItem);
  assert.ok(boundaryCaptured.length <= 8000 && boundaryCaptured.isWellFormed());
  assert.equal(boundaryCaptured.includes("sk-proj-"), false, "secret straddling the 8000-unit boundary must be redacted before truncation");
  assert.equal(boundaryCaptured.includes("boundary123456"), false);

  const invoked: Array<{ content: string }> = [];
  const runtime = feedRuntime({
    item: () => longItem,
    views: [sceneView(feedCaptureScene.scene_id, feedCaptureScene.version, true)],
    feed: {
      outRules: {
        list: () => [{
          project_id: PROJECT,
          rule_id: "rule-1",
          name: "R",
          enabled: true,
          match: { contains: "标题" },
          judgment: FUNCTION,
          revision: "r1",
          admission: "suggest",
          created_at: "",
          updated_at: "",
        }],
      } as never,
    },
    actions: {
      invoke: (async (_caller: unknown, _ref: unknown, input: unknown) => {
        invoked.push(input as { content: string });
        return { status: "ok", suggested_behavior_ids: [] };
      }) as never,
    },
  });
  const prepared = await runtime.handler.prepare!(caller, { item_id: longItem.item_id, rule_id: "rule-1" }) as {
    input: { content: string };
    state: { content: string };
  };
  assert.equal(prepared.input.content, captured);
  assert.equal(prepared.state.content, captured);
  assert.equal(
    feedCaptureSubjectRevision(longItem),
    feedCaptureSubjectRevision({ ...longItem, body: `${"a".repeat(7960)}🟢${"c".repeat(5000)}` }),
    "subject revision hashes the same bounded redacted capture content",
  );

  await runtime.selection.preview(FUNCTION, `检查 ${secretBoundary} ${"z".repeat(9000)}`, caller);
  assert.equal(invoked.length, 1);
  assert.ok(invoked[0]!.content.length <= 8000 && invoked[0]!.content.isWellFormed());
  assert.ok(invoked[0]!.content.includes("[REDACTED TOKEN]"));
  assert.equal(invoked[0]!.content.includes(secretBoundary), false);

  const planContext = feedInformationPlanContext({
    sources: [{ source_id: "src-1", name: `源 ${secretSummary}`, enabled: true }],
    items: [{ item_id: "item-1", source_id: "src-1", title: `标题 ${secretTitle}`, summary: `摘要 ${secretSummary}` }],
    attention_entries: [{ entry_id: "entry-1", subject_type: "feed_item", subject_id: "item-1", status: "open" }],
    titleOf: () => `标题 ${secretTitle}`,
  }, PROJECT, { prompt: `整理 ${secretPrompt}`, selected_item_id: "item-1" });
  const planData = feedInformationPlanData(planContext, `整理 ${secretPrompt}`);
  const serializedPlan = JSON.stringify(planContext) + "\n" + planData;
  assert.ok(serializedPlan.includes("[REDACTED TOKEN]"));
  for (const secret of [secretTitle, secretSummary, secretPrompt]) {
    assert.equal(serializedPlan.includes(secret), false, `information plan must not retain ${secret}`);
  }
});

test("C-09 ExtensionHost MessagePort callbacks correlate 1:1 per entry so a revoked caller never borrows a concurrent caller's effect", async () => {
  const { MessageChannel } = await import("node:worker_threads");
  // Deliver callbacks over a real MessagePort so AsyncLocalStorage is broken identically to ExtensionHost IPC.
  const acrossPort = <T>(fn: () => T | Promise<T>): Promise<T> => new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    port2.once("message", () => {
      port1.close(); port2.close();
      Promise.resolve().then(fn).then(resolve, reject);
    });
    port1.postMessage(null);
  });

  const feedEntry = { ...entry(), subject_type: "feed_item", subject_id: "item-1" };
  const feedText = { item_id: "item-1", revision: 1, title: "原文", summary: null, body: "真实内容", materials: [] };
  const binding = { binding_id: inboxSceneBindingId(PROJECT), revision: "r1", function: FUNCTION } as never;
  const recorded: Array<{ tag: string; input: unknown }> = [];
  const events: JudgmentRecord[] = [];
  let releaseFirstModel!: () => void;
  const firstModelPaused = new Promise<void>(resolve => { releaseFirstModel = resolve; });
  let firstPrepared!: () => void;
  const waitFirstPrepared = new Promise<void>(resolve => { firstPrepared = resolve; });
  let sceneRuns = 0;
  let capturedStateA: unknown;

  let runtime!: ReturnType<typeof createInboxSceneRuntime>;
  const scenes = {
    usages: async () => [],
    discoverScenes: async () => [sceneView(INBOX_NEXT_SCENE_ID, 1, true)],
    discoverScenesFor: async (refs: readonly ExactActionReference[]) => refs.map(() => [sceneView(INBOX_NEXT_SCENE_ID, 1, true)]),
    bind: async () => {},
    runScene: async (_scene: unknown, _bindingId: string, event: unknown) => {
      const runIndex = ++sceneRuns;
      const prepared = await acrossPort(() => runtime.handler.prepare!(caller, event)) as { state: unknown };
      if (runIndex === 1) {
        capturedStateA = prepared.state;
        firstPrepared();
        await firstModelPaused;
      }
      return await acrossPort(() => runtime.handler.consume!(
        { ...caller, beforeEffect: async () => {} } as never,
        {},
        { status: "ok", suggested_behavior_ids: [runIndex === 1 ? "inbox.dismiss" : "inbox.done"] },
        { binding, state: prepared.state } as never,
      ));
    },
  } as never;
  const judgments = {
    latest: () => [],
    record: (input: unknown) => {
      const tag = (input as { suggested_behavior_ids: string[] }).suggested_behavior_ids[0] ?? "none";
      recorded.push({ tag, input });
      return { judgment_id: `j-${recorded.length}` } as never;
    },
  } as never;
  runtime = createInboxSceneRuntime({
    projectId: PROJECT, scenes, judgments,
    bindings: { get: () => binding, save: () => {} },
    judgmentActions: async () => [],
    entry: () => feedEntry,
    content: async () => feedText,
    recordEvent: (_context, record) => { events.push(record); },
  });

  let revokedA = false;
  let effectAChecks = 0;
  let effectBChecks = 0;
  const callerA: ActionExecutionContext = {
    ...(caller as object),
    actor_id: "runtime:mcp-a",
    validate_authority: async () => {
      effectAChecks++;
      if (revokedA) throw Object.assign(new Error("revoked"), { code: "mcp.action_revoked" });
    },
  } as never;
  const callerB: ActionExecutionContext = {
    ...(caller as object),
    actor_id: "web-user",
    validate_authority: async () => { effectBChecks++; },
  } as never;
  const abortC = new AbortController();
  const callerC: ActionExecutionContext = {
    ...(caller as object),
    actor_id: "web-user",
    signal: abortC.signal,
    validate_authority: async () => {},
  } as never;

  // Caller A enters runScene and pauses on the model.
  const runA = runtime.ports.evaluateJudgment!(["entry-1"], callerA);
  await waitFirstPrepared;

  // Caller B and Caller C concurrently target the same entry_key while Caller A is paused.
  const runB = runtime.ports.evaluateJudgment!(["entry-1"], callerB);
  const runC = runtime.ports.evaluateJudgment!(["entry-1"], callerC);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(sceneRuns, 1, "concurrent callers on the same entry_key wait for the active staged run");

  // Caller C aborts while queued: rejects immediately without waiting for Caller A.
  abortC.abort(Object.assign(new Error("cancelled"), { code: "actions.cancelled" }));
  await assert.rejects(runC, { code: "actions.cancelled" });

  // Caller A is revoked mid-flight before its model returns; Caller A must NOT borrow Caller B's effect.
  revokedA = true;
  releaseFirstModel();
  await assert.rejects(runA, { code: "mcp.action_revoked" });
  const resultB = await runB as unknown as { judgments: Array<{ judgment_id: string }> };

  assert.equal(recorded.length, 1, "revoked Caller A wrote nothing; only authorized Caller B recorded a judgment");
  assert.equal(recorded[0]!.tag, "inbox.done", "only Caller B's recommendation was persisted");
  assert.equal(events.length, 1);
  assert.equal(resultB.judgments.length, 1);
  assert.ok(effectAChecks >= 2 && effectBChecks >= 2);

  // Replaying Caller A's settled staging_id or a forged staging_id fails closed with zero writes.
  for (const badState of [capturedStateA, { ...(capturedStateA as object), staging_id: "forged-staging-id" }]) {
    await assert.rejects(
      Promise.resolve().then(() => runtime.handler.consume!(
        { ...caller, beforeEffect: async () => {} } as never,
        {},
        { status: "ok", suggested_behavior_ids: ["inbox.dismiss"] },
        { binding, state: badState } as never,
      )),
      { code: "actions.subject_unavailable" },
    );
  }
  assert.equal(recorded.length, 1);
});
