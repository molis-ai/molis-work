import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, type ActionAvailability, type ActionExecutionContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import type { PluginJudgmentInput, PluginJudgmentsClient } from "@molis-ai/molis-work-contracts/platform/plugin-judgments";
import { createFeedJudgments, FEED_CAPTURE_USE_ID, feedCaptureContent, feedCaptureSubjectRevision, feedInformationPlanContext, feedInformationPlanPrompt, type FeedApplication, type FeedItemRecord, type FeedOutRuleRecord } from "@molis-ai/molis-work-plugin-feed";
import { createInboxJudgments, INBOX_NEXT_USE_ID, inboxManifest, type InboxJudgmentSlot } from "@molis-ai/molis-work-plugin-inbox";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";

// FI-1, 124-3a: which rule a place uses, which judgments still hold and what an answer does belong to the plugin that judges. These run
// Feed's and Inbox's own judging over a stand-in for `services.judgments`, with no database and no Host.

const PROJECT = "project-1";
installHostUiText();
const inboxOwner = pluginPackageText(inboxManifest);
assert.ok(inboxOwner);
const inInbox = <T>(locale: "zh" | "en", run: () => T): T => runWithLocale(locale, () => runWithRegisteredText(inboxOwner, run));
const caller = { actor_id: "tester", project_id: PROJECT, audience: "user", principal: { kind: "human", entry: "workbench" }, beforeEffect: async () => {},
  permissions: ["feed:read", "feed:write", "inbox:read", "inbox:write", "judgments:write"] } as ActionExecutionContext;
const RULE = { capability_id: "functions.rule.rule-a", provider_id: "system.functions" } as const;
const OTHER = { ...RULE, capability_id: "functions.rule.rule-b" } as const;
const NO_MODEL: ActionAvailability = { available: false, code: "actions.model_required", reason: "no model" };

interface Service { availability?: ActionAvailability; fits?: boolean; latest?: JudgmentRecord[]; answer?: (content: string) => Promise<string[]> | string[] }
function judgmentService(use: string, over: Service) {
  const asked: string[] = [], recorded: PluginJudgmentInput[] = [], availability = over.availability ?? { available: true };
  const shown = { reference: RULE, function_key: "rule-a", title: "规则 A", provider_title: "判断规则", fits: over.fits ?? true, availability };
  const client: PluginJudgmentsClient = {
    availability: () => over.availability?.available === false && over.availability.code === "actions.model_required" ? over.availability : { available: true },
    rules: async () => [shown], describe: async () => shown,
    check: async (_use, rule: ActionReference) => { if (over.fits === false || availability.available === false && availability.code !== "actions.model_required" || rule.capability_id !== RULE.capability_id) throw new ActionError("actions.judgment_incompatible", "does not fit", { text_key: "" }); },
    judge: async ({ use_id, content }) => { assert.equal(use_id, use); asked.push(content); return { status: "ok", suggested_behavior_ids: await over.answer?.(content) ?? ["inbox.admit"] }; },
    latest: () => over.latest ?? [], record: input => { recorded.push(input); return { ...input, judgment_id: `j-${recorded.length}` } as never; },
  };
  return { client, asked, recorded };
}

const itemOf = (revision: number, title = "标题"): FeedItemRecord => ({ item_id: "item-1", revision, title, summary: "摘要", body: null, tags: [], attachments: [], materials: [] }) as never;
const captureRule = (over: Partial<FeedOutRuleRecord> = {}): FeedOutRuleRecord => ({ project_id: PROJECT, rule_id: "rule-1", name: "R", enabled: true, match: { contains: "标题" }, judgment: RULE,
  revision: "r1", admission: "suggest", created_at: "", updated_at: "", ...over });

function feedJudgments(over: Service & { rules?: () => FeedOutRuleRecord[]; item?: () => FeedItemRecord } = {}) {
  const service = judgmentService(FEED_CAPTURE_USE_ID, over), kept: Array<{ judgment: JudgmentRecord; current: boolean }> = [];
  const feed = { getItem: over.item ?? (() => itemOf(1)), outRules: { list: over.rules ?? (() => [captureRule()]) },
    capture: { recordJudgment: (_item: unknown, _rule: unknown, judgment: JudgmentRecord, current: boolean) => { kept.push({ judgment, current }); } } } as unknown as FeedApplication;
  return { ...createFeedJudgments({ projectId: PROJECT, feed: () => feed, judgments: service.client, hydrate: async item => item, commit: async (_caller, body) => body() }), ...service, kept };
}

const entry = (over: object = {}) => ({ entry_key: "entry-1", status: "open", reason: "manual", detail: { k: 1 }, subject_type: "manual", subject_id: "entry-1", ...over });
function inboxJudgments(over: Service & { slot?: InboxJudgmentSlot | null; entry?: (key: string) => ReturnType<typeof entry>; content?: () => Promise<never> } = {}) {
  const service = judgmentService(INBOX_NEXT_USE_ID, over), events: JudgmentRecord[] = [], saved: Array<Pick<InboxJudgmentSlot, "rule" | "enabled">> = [];
  let slot = over.slot === undefined ? { rule: RULE, enabled: true, revision: "r1" } : over.slot;
  const ports = createInboxJudgments({ projectId: PROJECT, judgments: service.client,
    slot: { get: () => slot, save: async (from, next) => { await from.beforeEffect(); const before = slot; saved.push(next); slot = { ...next, revision: `r${saved.length + 1}` }; return { before, revision: slot.revision }; },
      restore: async (_from, change) => { slot = change.before; } },
    entry: over.entry ?? (() => entry()), entries: () => [], content: over.content ?? (async () => { throw new Error("these entries point at no Feed item"); }),
    recordEvent: async (_caller, judgment) => { events.push(judgment); } });
  return { ...ports, ...service, events, saved, use: (next: InboxJudgmentSlot | null) => { slot = next; } };
}

test("FI-1 RAC-481 Feed recommends only judgments that still hold: the rule, its revision and the item's content all unchanged; a missing model takes none away", async () => {
  const item = itemOf(1);
  const holds = { outcome: "ok", suggested_behavior_ids: ["feed.open"], subject: { kind: "feed_item", id: "item-1", project_id: PROJECT },
    provenance: { slot_id: "rule-1", slot_revision: "r1", function: RULE, subject_revision: feedCaptureSubjectRevision(item) } } as unknown as JudgmentRecord;
  const from = (over: Partial<NonNullable<JudgmentRecord["provenance"]>>) => ({ ...holds, provenance: { ...holds.provenance!, ...over } });
  const run = (over: Parameters<typeof feedJudgments>[0]) => feedJudgments({ item: () => item, latest: [holds], ...over }).selection.recommendations();
  const kept = { recommendations: [{ item_id: "item-1", suggested_behavior_ids: ["feed.open"] }] };
  assert.deepEqual(await run({}), kept);
  assert.deepEqual(await run({ availability: NO_MODEL }), kept, "what was judged before the model went away still stands");
  const none: Record<string, Parameters<typeof feedJudgments>[0]> = {
    "a changed item": { latest: [from({ subject_revision: "changed" })] }, "a changed rule": { latest: [from({ slot_revision: "r0" })] },
    "a judgment that needed review": { latest: [{ ...holds, outcome: "needs_review" }] }, "another subject kind": { latest: [{ ...holds, subject: { ...holds.subject, kind: "inbox_entry" } }] },
    "a paused rule": { rules: () => [captureRule({ enabled: false })] }, "another judgment": { rules: () => [captureRule({ judgment: OTHER })] }, "a deleted rule": { rules: () => [] },
    "a judgment that cannot answer any more": { availability: { available: false, code: "actions.binding_invalid", reason: "x" } } };
  for (const [what, over] of Object.entries(none)) assert.deepEqual(await run(over), { recommendations: [] }, what);
  assert.deepEqual(await run({ item: () => { throw Object.assign(new Error("gone"), { code: "feed.item_not_found" }); } }), { recommendations: [] }, "an item that no longer exists is skipped");
  await assert.rejects(run({ item: () => { throw new Error("storage broke"); } }), /storage broke/u, "any other failure is not hidden");
});

test("FI-1 RAC-481 Feed keeps an answer about what it read, admits only by a current one, and drops one whose rule was turned off or given another judgment meanwhile", async () => {
  const run = async (change: (state: { rule: FeedOutRuleRecord | null; item: FeedItemRecord }) => void, from = caller) => {
    const state = { rule: captureRule() as FeedOutRuleRecord | null, item: itemOf(1) };
    const f = feedJudgments({ rules: () => state.rule ? [state.rule] : [], item: () => state.item, answer: () => { change(state); return ["inbox.admit"]; } });
    return { f, done: await f.judge("item-1", "rule-1", from).then(() => null, (error: { code?: string }) => error) };
  };
  for (const [change, current] of [[() => {}, true], [state => { state.rule = captureRule({ name: "renamed", revision: "r2" }); }, false], [state => { state.item = itemOf(2, "标题 改过"); }, false]] as Array<[Parameters<typeof run>[0], boolean]>) {
    const { f, done } = await run(change);
    assert.equal(done, null);
    assert.deepEqual(f.kept.map(row => row.current), [current]);
    assert.partialDeepStrictEqual(f.recorded[0], { use_id: FEED_CAPTURE_USE_ID, subject: { id: "item-1" }, provenance: { slot_id: "rule-1", slot_revision: "r1", subject_revision: feedCaptureSubjectRevision(itemOf(1)) } });
  }
  for (const change of [state => { state.rule = captureRule({ enabled: false }); }, state => { state.rule = captureRule({ judgment: OTHER }); }, state => { state.rule = null; }] as Array<Parameters<typeof run>[0]>) {
    const { f, done } = await run(change);
    assert.equal(done?.code, "actions.binding_changed");
    assert.deepEqual([f.recorded, f.kept], [[], []], "C-09: the answer is nobody's");
  }
  const refused = await run(() => {}, { ...caller, beforeEffect: async () => { throw new ActionError("actions.forbidden", "revoked", { text_key: "" }); } });
  assert.equal(refused.done?.code, "actions.forbidden");
  assert.deepEqual([refused.f.recorded, refused.f.kept], [[], []], "a caller revoked while the model answered leaves nothing");
});

test("FI-1 RAC-482 Inbox uses only a rule that fits, and turning it off keeps which one it was", async () => {
  const runtime = inboxJudgments({ slot: null });
  await assert.rejects(async () => await runtime.writeJudgment("unknown-rule", caller), { code: "actions.binding_invalid", text_key: "inbox.error.rule-required" });
  await assert.rejects(async () => await inboxJudgments({ slot: null, fits: false }).writeJudgment("rule-a", caller), { code: "actions.judgment_incompatible" });
  assert.deepEqual(runtime.saved, []);
  assert.deepEqual(await runtime.writeJudgment("rule-a", caller), { function_key: "rule-a", change: { before: null, revision: "r2" } }, "and what it was before, to go back to");
  await runtime.writeJudgment(null, caller);
  assert.deepEqual(runtime.saved, [{ rule: RULE, enabled: true }, { rule: RULE, enabled: false }]);
  const none = inboxJudgments({ slot: null });
  await none.writeJudgment(null, caller);
  assert.deepEqual(none.saved, [], "nothing to pause, nothing saved");
});

test("FI-1 RAC-482 Inbox lists only rules that fit, and says why the one it uses is not usable in the reader's language", async () => {
  const read = async (over: Parameters<typeof inboxJudgments>[0], locale: "zh" | "en") => await inInbox(locale, () => inboxJudgments(over).readJudgment(caller));
  const unbound = await read({ slot: null }, "zh");
  assert.deepEqual([unbound.functions, unbound.function_key, unbound.summary?.reason], [[{ function_key: "rule-a", name: "规则 A" }], null, "未设置判断规则"]);
  assert.equal((await read({ slot: null }, "en")).summary?.reason, "No judgment rule set");
  assert.deepEqual((await read({ slot: null, fits: false }, "zh")).functions, []);
  assert.partialDeepStrictEqual((await read({}, "zh")).summary!, { name: "规则 A", enabled: true, available: true, reason: null });
  // Another owner's reason is original text, shown as written in either language; one with a key follows the reader.
  const written: ActionAvailability = { available: false, code: "x", reason: "此能力需要已配置的个人服务" };
  for (const locale of ["zh", "en"] as const) assert.equal((await read({ availability: written }, locale)).summary?.reason, "此能力需要已配置的个人服务");
  const mismatch: ActionAvailability = { available: false, code: "actions.judgment_incompatible", reason: "choice_unavailable", text_key: "common.judgment-mismatch.choice_unavailable", text_args: { choice: "归档" } };
  assert.equal((await read({ availability: mismatch }, "zh")).summary?.reason, "「归档」当前不可用。");
  assert.equal((await read({ availability: mismatch }, "en")).summary?.reason, "“归档” isn’t available right now.");
});

test("FI-1 RAC-483 BP inbox judgment kept: Inbox keeps a judgment while its entry is open, marks one whose content changed since, and judges only open entries", async () => {
  const holds = { outcome: "ok", suggested_behavior_ids: ["inbox.done"], subject: { kind: "inbox_entry", id: "entry-1", project_id: PROJECT },
    provenance: { slot_id: INBOX_NEXT_USE_ID, slot_revision: "r1", function: RULE, subject_revision: sha256Json(["manual", JSON.stringify({ k: 1 })].join("\n")) } } as unknown as JudgmentRecord;
  const run = async (over: Parameters<typeof inboxJudgments>[0]) => (await inboxJudgments({ latest: [holds], ...over }).recommendations(caller)).judgments;
  assert.deepEqual(await run({}), [holds], "unchanged entry keeps its judgment");
  assert.deepEqual(await run({ availability: NO_MODEL }), [holds], "and so it does while there is no model");
  assert.deepEqual(await run({ entry: () => entry({ status: "in_progress" }) }), [holds], "a new status alone keeps it as it is");
  assert.deepEqual(await run({ entry: () => entry({ reason: "edited" }) }), [{ ...holds, based_on_earlier_version: true }], "content changed since: kept, marked as based on an earlier version");
  assert.deepEqual(await run({ entry: () => entry({ status: "done" }) }), [], "a finished entry drops it");
  assert.deepEqual(await run({ entry: () => { throw Object.assign(new Error("gone"), { code: "inbox.entry_not_found" }); } }), [], "a missing entry drops it");
  // A Feed item the caller's directory cannot read is said to the caller, not taken for an item that is gone.
  const feedEntry = () => entry({ subject_type: "feed_item", subject_id: "item-1" });
  await assert.rejects(run({ entry: feedEntry, content: async () => { throw Object.assign(new Error("not granted"), { code: "actions.dependency_missing" }); } }), { code: "actions.dependency_missing" });
  assert.deepEqual(await run({ entry: feedEntry, content: async () => { throw Object.assign(new Error("gone"), { code: "feed.item_not_found" }); } }), [], "an item that is gone drops it");
  await assert.rejects(run({ entry: () => { throw new Error("storage broke"); } }), /storage broke/u);
  for (const [what, slot] of [["a paused rule", { rule: RULE, enabled: false, revision: "r1" }], ["another rule", { rule: OTHER, enabled: true, revision: "r1" }], ["a later save", { rule: RULE, enabled: true, revision: "r2" }], ["no rule", null]] as const) {
    assert.deepEqual(await run({ slot }), [], what);
  }
  assert.deepEqual(await run({ availability: { available: false, code: "actions.binding_invalid", reason: "x" } }), [], "a rule that cannot answer any more gives none");
  await assert.rejects(async () => await inboxJudgments({ entry: () => entry({ status: "dismissed" }) }).evaluateJudgment(["entry-1"], caller), { code: "actions.subject_unavailable", text_key: "inbox.error.reopen-required" });
  const once = inboxJudgments();
  await once.evaluateJudgment(["entry-1", "entry-1"], caller);
  assert.equal(once.asked.length, 1, "an entry given twice is judged once");
});

test("FI-1 RAC-483 BP inbox judgment kept: a judgment is recorded with the rule it came from and the content it read, and becomes an event; one revoked or replaced meanwhile records nothing", async () => {
  let reason = "manual", change = () => {};
  const f = inboxJudgments({ entry: () => entry({ reason }), answer: () => { change(); return ["inbox.done"]; } });
  await f.evaluateJudgment(["entry-1"], caller);
  const read = (text: string) => sha256Json([text, JSON.stringify({ k: 1 })].join("\n"));
  assert.deepEqual(f.recorded, [{ function: RULE, subject: { kind: "inbox_entry", id: "entry-1", project_id: PROJECT }, use_id: INBOX_NEXT_USE_ID,
    provenance: { slot_id: INBOX_NEXT_USE_ID, slot_revision: "r1", function: RULE, subject_revision: read("manual") }, outcome: "ok", suggested_behavior_ids: ["inbox.done"], error_code: null }]);
  assert.equal(f.events.length, 1);
  change = () => { reason = "edited"; };
  await f.evaluateJudgment(["entry-1"], caller);
  assert.equal(f.recorded[1]!.provenance.subject_revision, read("manual"), "the paid answer about a changed entry names the content it read");
  change = () => {};
  await assert.rejects(async () => await f.evaluateJudgment(["entry-1"], { ...caller, beforeEffect: async () => { throw new Error("revoked"); } }), /revoked/u);
  change = () => f.use({ rule: RULE, enabled: false, revision: "r9" });
  await assert.rejects(async () => await f.evaluateJudgment(["entry-1"], caller), { code: "actions.binding_changed" });
  assert.deepEqual([f.recorded.length, f.events.length], [2, 2]);
});

test("C-09 two callers judging one entry at once each write under their own authority: one revoked meanwhile never borrows the other's", async () => {
  const first = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>();
  let runs = 0, revoked = false;
  const f = inboxJudgments({ answer: async () => { if (++runs === 1) { entered.resolve(); await first.promise; return ["inbox.dismiss"]; } return ["inbox.done"]; } });
  const a = f.evaluateJudgment(["entry-1"], { ...caller, actor_id: "a", validate_authority: async () => { if (revoked) throw new ActionError("mcp.action_revoked", "revoked", { text_key: "" }); } });
  await entered.promise;
  const abort = new AbortController(); abort.abort(Object.assign(new Error("cancelled"), { code: "actions.cancelled" }));
  await assert.rejects(async () => await f.evaluateJudgment(["entry-1"], { ...caller, signal: abort.signal }), { code: "actions.cancelled" });
  await f.evaluateJudgment(["entry-1"], { ...caller, actor_id: "b" });
  revoked = true; first.resolve();
  await assert.rejects(async () => await a, { code: "mcp.action_revoked" });
  assert.deepEqual(f.recorded.map(row => row.suggested_behavior_ids), [["inbox.done"]], "only the caller still allowed recorded a judgment");
  assert.equal(f.events.length, 1);
});

test("F-pm3-04 Feed capture content, preview and information plan redact secrets and pass the rest whole (decision 91)", async () => {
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
  assert.ok(captured.includes(`${"a".repeat(7960)}🟢${"b".repeat(5000)}`), "the whole body reaches the rule, past the former 8000 cap");
  assert.ok(captured.includes("[REDACTED TOKEN]"));
  for (const secret of [secretTitle, secretSummary, secretTail]) {
    assert.equal(captured.includes(secret), false, `capture content must not retain ${secret}`);
  }

  const boundaryItem: FeedItemRecord = {
    ...itemOf(1, "T"),
    source_id: "src-1",
    tags: [],
    summary: "",
    body: `${"x".repeat(7989)} ${secretBoundary} ${"y".repeat(200)}`,
    materials: [],
  };
  const boundaryCaptured = feedCaptureContent(boundaryItem);
  assert.ok(boundaryCaptured.endsWith("y".repeat(200)), "nothing after the secret is lost");
  assert.equal(boundaryCaptured.includes("sk-proj-"), false, "the secret is redacted");
  assert.equal(boundaryCaptured.includes("boundary123456"), false);

  const f = feedJudgments({ item: () => longItem });
  await f.judge("item-1", "rule-1", caller);
  assert.equal(f.asked[0], captured, "the rule is asked about exactly that text");
  assert.notEqual(
    feedCaptureSubjectRevision(longItem),
    feedCaptureSubjectRevision({ ...longItem, body: `${"a".repeat(7960)}🟢${"c".repeat(5000)}` }),
    "subject revision hashes the whole redacted capture content: a change past the former cap counts",
  );

  await f.selection.preview(RULE, `检查 ${secretBoundary} ${"z".repeat(9000)}`);
  assert.ok(f.asked[1]!.endsWith("z".repeat(9000)), "the whole preview text reaches the rule");
  assert.ok(f.asked[1]!.includes("[REDACTED TOKEN]"));
  assert.equal(f.asked[1]!.includes(secretBoundary), false);

  const planContext = feedInformationPlanContext({
    sources: [{ source_id: "src-1", name: `源 ${secretSummary}`, enabled: true }],
    items: [{ item_id: "item-1", source_id: "src-1", title: `标题 ${secretTitle}`, summary: `摘要 ${secretSummary}` }],
    attention_entries: [{ entry_id: "entry-1", subject_type: "feed_item", subject_id: "item-1", status: "open" }],
  }, PROJECT, { prompt: `整理 ${secretPrompt}`, selected_item_id: "item-1" });
  const planData = feedInformationPlanPrompt(planContext, `整理 ${secretPrompt}`);
  const serializedPlan = JSON.stringify(planContext) + "\n" + JSON.stringify(planData);
  assert.ok(serializedPlan.includes("[REDACTED TOKEN]"));
  for (const secret of [secretTitle, secretSummary, secretPrompt]) {
    assert.equal(serializedPlan.includes(secret), false, `information plan must not retain ${secret}`);
  }
});
