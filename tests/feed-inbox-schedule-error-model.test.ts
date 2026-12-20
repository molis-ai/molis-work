import { pageText } from "./fixtures/page-text.js";
import { FEED_API, handleFeedTestHttp } from "./fixtures/feed-http.js";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { handleInboxTestHttp } from "./fixtures/inbox-http.js";
import { handleScheduleTestHttp } from "./fixtures/schedule-http.js";
import { wakeupInstallation } from "./fixtures/scheduler-owner.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { SCHEDULE_JOBS_SCHEMA_SQL as SCHEDULER_SCHEMA_SQL } from "@molis-ai/molis-work-plugin-schedule";

import * as attentionContracts from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import * as feedContracts from "@molis-ai/molis-work-plugin-feed/contract";
import { ACTION_ERROR_TEXT_KEYS, ActionError, platformErrorRecovery, type ActionErrorText, type ActionExecutionContext, type ActionHandlerBinding, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { schedulerErrors } from "@molis-ai/molis-work-contracts/services/scheduler";
import { actionErrorKind, actionErrorResponse, actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import * as feedPlugin from "@molis-ai/molis-work-plugin-feed";
import * as inboxPlugin from "@molis-ai/molis-work-plugin-inbox";
import * as schedulePlugin from "@molis-ai/molis-work-plugin-schedule";
import { pluginLocaleReader } from "@molis-ai/molis-work-plugin-sdk/ui";

import { UNNAMED_TEST_PLUGIN } from "./fixtures/principals.js";
// specs/archive/repository-anti-corruption W3-02-E: Feed, Inbox and Schedule lose their route-error mappers and their error classes. Their failures are
// ActionErrors whose codes the owners declare (`defineErrorCodes`); the Host's edge answers every one through the SDK, so the status comes from the
// failure's kind and the same platform code gets the same status at all three plugins.
//
// What each part proves, and what it did on the merge-base (origin/main with W3-02-A):
//   1. the declarations exist and every owner code answers the status the deleted mapper gave its old name (PARITY: the tables below were made by running the
//      three mappers over every owner code on the merge-base; this fails there only because the declarations do not exist yet);
//   2. a platform code answers the same status at all three edges (FAILS on the merge-base: Feed and Schedule gave most of them 400, Inbox gave `missing` 400);
//   3. a request body that is too large answers 413, one that is not JSON 400, a failure with no code of ours 500 (FAILS there: the body escaped the edge, and
//      an uncoded failure answered 400);
//   4. the Feed connector failure keeps the provider's own code in details, and the codes the Feed classifies a failure by are the new ones;
//   5. the scheduler's own declared refusals leave every Schedule action as Schedule's declared failures: the five wrappers of the three action files
//      (actions.ts `bind`, reminder-actions.ts, operation-actions.ts) are driven with the scheduler's public raisers and with the real scheduler, so deleting one of them,
//      which no static scan can see, turns a stale-job toggle into a 500 here.

const REPOSITORY = join(dirname(fileURLToPath(import.meta.url)), "..");

interface OwnerCodes {
  readonly prefix: string;
  /** The status each owner code answered through its own mapper on the merge-base, by reason. */
  readonly status: Readonly<Record<string, number>>;
}
type Raiser = (message: string, text?: ActionErrorText, details?: Record<string, unknown>) => ActionError;
type Declarations = Readonly<Record<string, Raiser>>;

const FEED: OwnerCodes = { prefix: "feed", status: {
  contract_source_history_decision_required: 500,
  entry_not_found: 404,
  item_not_found: 404, source_not_found: 404, out_rule_not_found: 404,
  revision_conflict: 409, source_paused: 409, source_use_catalog: 409,
  invalid_transition: 400, request_invalid: 400, out_rule_invalid: 400,
  source_connection_changed: 400, source_sync_interrupted: 400, source_idempotency_conflict: 400,
  source_not_syncable: 400, source_invalid_state: 400, source_query_invalid: 400, source_invalid_configuration: 400, source_definition_unavailable: 400,
  source_configuration_changed: 400, source_changed: 400, source_wrong_sync_kind: 400,
  connector_wrong_sync_kind: 400, connector_needs_auth: 400, connector_failed: 400,
} };
const INBOX: OwnerCodes = { prefix: "inbox", status: { entry_not_found: 404, invalid: 400, revision_conflict: 409 } };
const SCHEDULE: OwnerCodes = { prefix: "schedule", status: { task_not_found: 404, task_invalid: 400, job_not_found: 404, job_invalid: 400 } };

/** Where each owner's declaration lives: Feed's in its own public contract (PG-111), Inbox's and Schedule's in their own plugin packages (PEQ-03/04). */
function declarationsOf(owner: "feed" | "inbox" | "schedule"): Declarations | undefined {
  const holder = owner === "feed" ? feedContracts : owner === "inbox" ? inboxPlugin : schedulePlugin;
  return (holder as Record<string, unknown>)[`${owner}Errors`] as Declarations | undefined;
}

const platformErrors = (): Array<[string, number]> => [
  ["actions.input_invalid", 400], ["actions.forbidden", 403], ["actions.scope_mismatch", 403], ["actions.owner_mismatch", 403], ["actions.plugin_disabled", 403],
  ["actions.missing", 404], ["actions.subject_changed", 409], ["actions.binding_changed", 409], ["actions.provider_changed", 409], ["actions.input_too_large", 413],
  ["actions.cancelled", 499], ["actions.execution_failed", 500], ["actions.connection_required", 503], ["actions.unredeemed", 503],
];

// ---- a loopback server around one Host edge, failing with whatever the test sets ---------------------------------------------------------------------------
interface Answer { readonly status: number; readonly body: Record<string, unknown> }

async function failingEdge(owner: "feed" | "inbox" | "schedule") {
  installHostUiText();
  const failure: { current: unknown } = { current: undefined };
  const actions: BoundActionClient = { discoverOne: async () => undefined, discover: async () => [], invoke: async () => { throw failure.current; } };
  const handle = (request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> => owner === "feed" ? handleFeedTestHttp(request, response, url, actions)
    : owner === "inbox" ? handleInboxTestHttp(request, response, url, actions)
      : handleScheduleTestHttp(request, response, url, actions);
  // A route of the plugin whose handler calls one action, so the failure comes out of the action and goes through the edge.
  const route = { feed: ["POST", `${FEED_API}/items/item-1/read`], inbox: ["POST", "/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries/entry-1/status"], schedule: ["POST", "/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/tasks"] }[owner] as [string, string];
  const server = createServer((request, response) => {
    handle(request, response, new URL(request.url ?? "/", "http://127.0.0.1")).then(handled => {
      if (!handled) { response.statusCode = 404; response.end("{}"); }
    }, (error: unknown) => {
      // A handler that rejects instead of answering is reported as 599, so "the error escaped the edge" is a wrong status and not a hung request.
      response.statusCode = 599;
      response.end(JSON.stringify({ escaped: error instanceof Error ? error.message : String(error) }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = async (method: string, path: string, body?: string): Promise<Answer> => {
    const response = await fetch(base + path, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body }) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const requestBody = owner === "inbox" ? { status: "done" } : owner === "schedule" ? { title: "晨报", instructions: "读未读", time: "08:30" } : {};
  return {
    /** The route runs and its action fails with `error`. */
    async fail(error: unknown): Promise<Answer> { failure.current = error; return await send(route[0], route[1], JSON.stringify(requestBody)); },
    /** The body itself cannot be read. */
    body: (text: string) => send(route[0], route[1], text),
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

// ---- 1. declarations and parity -----------------------------------------------------------------------------------------------------------------------------
test("each owner declares its codes, every one <owner>.<reason> with the kind its old status stood for", () => {
  const cases: Array<["feed" | "inbox" | "schedule", OwnerCodes]> = [["feed", FEED], ["inbox", INBOX], ["schedule", SCHEDULE]];
  for (const [owner, spec] of cases) {
    const declared = declarationsOf(owner);
    assert.ok(declared, `${owner}Errors is exported (Feed's from the plugin's ./contract, Inbox's from contracts modules/attention-resumption, Schedule's from the plugin)`);
    assert.deepEqual(Object.keys(declared).sort(), Object.keys(spec.status).sort(), `${owner}Errors declares exactly the codes ${owner} raises`);
    for (const [reason, status] of Object.entries(spec.status)) {
      const error = declared[reason]!(`${owner} ${reason}`, undefined, { n: 1 });
      assert.ok(error instanceof ActionError, `${owner}Errors.${reason} raises an ActionError`);
      assert.deepEqual([error.code, error.message, error.details, actionHttpStatus(error)], [`${spec.prefix}.${reason}`, `${owner} ${reason}`, { n: 1 }, status], `${owner}.${reason}`);
    }
  }
});

test("every owner code answers, through the Host's real edge, the status its deleted mapper gave it, with the one body { error, code }", async () => {
  const cases: Array<["feed" | "inbox" | "schedule", OwnerCodes]> = [["feed", FEED], ["inbox", INBOX], ["schedule", SCHEDULE]];
  for (const [owner, spec] of cases) {
    const declared = declarationsOf(owner);
    assert.ok(declared, `${owner}Errors is exported`);
    const edge = await failingEdge(owner);
    try {
      for (const [reason, status] of Object.entries(spec.status)) {
        // The exit shows dictionary words, never the raise's message: the words of the kind this code declares, in the person's language.
        const text_key: string = ACTION_ERROR_TEXT_KEYS[actionErrorKind(declared[reason]!(`${owner} ${reason}`, { key: "common.error.invalid" }))];
        const answer = await edge.fail(declared[reason]!(`${owner} ${reason}`, { key: text_key }));
        const recovery = owner === "feed" && reason === "connector_needs_auth" ? { recovery: "reconnect" } : {};
        assert.deepEqual([answer.status, answer.body], [status, { error: pageText("zh")(text_key), code: `${spec.prefix}.${reason}`, text_key, ...recovery }], `${owner}.${reason}`);
      }
    } finally { await edge.close(); }
  }
});

// ---- 2. one status for one platform code, whichever plugin the person was in ----------------------------------------------------------------------
test("a platform code answers one status at Feed, Inbox and Schedule, with the one body { error, code }", async () => {
  for (const owner of ["feed", "inbox", "schedule"] as const) {
    const edge = await failingEdge(owner);
    try {
      for (const [code, status] of platformErrors()) {
        const text_key = ACTION_ERROR_TEXT_KEYS[actionErrorKind(new ActionError(code, "Test message", { text_key: "common.error.invalid" }))];
        const answer = await edge.fail(new ActionError(code, "Test message", { text_key }));
        const recovery = platformErrorRecovery(code);
        assert.deepEqual([owner, code, answer.status, answer.body], [owner, code, status, { error: pageText("zh")(text_key), code, text_key, ...(recovery ? { recovery } : {}) }]);
      }
    } finally { await edge.close(); }
  }
});

// ---- 3. what is not a failure of ours --------------------------------------------------------------------------------------------------------------------------
test("a failure with no code of ours is a bug or an outage: 500 actions.execution_failed, with its message and nothing of its own code", async () => {
  for (const owner of ["feed", "inbox", "schedule"] as const) {
    const edge = await failingEdge(owner);
    // Feed's routes are the Runtime's like the others' (FI-7), so its uncoded failures are hidden behind the same sentence.
    const hidden = { error: pageText("zh")("common.error.internal"), code: "actions.execution_failed", text_key: "common.error.internal" };
    try {
      assert.deepEqual(await edge.fail(new Error("boom")), { status: 500, body: hidden }, `${owner}: a plain Error`);
      assert.deepEqual(await edge.fail(Object.assign(new Error("没有这个文件"), { code: "ENOENT" })), { status: 500, body: hidden }, `${owner}: a system error code`);
      // The names the three owners used before are not codes of ours any more: a stray one is a bug, not a caller's mistake.
      assert.deepEqual(await edge.fail(Object.assign(new Error("找不到"), { code: "feed_item_not_found" })), { status: 500, body: hidden }, `${owner}: an old snake code`);
      assert.deepEqual(await edge.fail("a thrown string"), { status: 500, body: hidden }, `${owner}: not an Error`);
    } finally { await edge.close(); }
  }
});

// The body limit of each test edge: these read with the shared reader's 256 KiB default. The plugins' real routes read 12 MiB
// (every plugin route's default, tests/native-plugin-body.test.ts); what is checked here is the refusal's status and code.
test("a request body that is too large answers 413 and one that is not JSON answers 400, each with its platform code", async () => {
  for (const owner of ["feed", "inbox", "schedule"] as const) {
    const edge = await failingEdge(owner);
    try {
      const large = await edge.body(JSON.stringify({ padding: " ".repeat(356_000) }));
      assert.deepEqual([owner, large.status, large.body.code, large.body.details], [owner, 413, "actions.input_too_large", { max_bytes: 256 * 1024 }]);
      const broken = await edge.body("{not json");
      assert.deepEqual([owner, broken.status, broken.body], [owner, 400, { error: pageText("zh")("common.error.invalid"), code: "actions.input_invalid", text_key: "common.error.invalid" }]);
    } finally { await edge.close(); }
  }
});

test("owner details travel in details and nowhere else", async () => {
  const edge = await failingEdge("feed");
  try {
    const declared = declarationsOf("feed");
    assert.ok(declared, "feedErrors is exported");
    const { messages } = JSON.parse(readFileSync(join(REPOSITORY, "apps/workbench/resources/locales/zh.json"), "utf8"));
    const answer = await edge.fail(declared.connector_failed!("Source authorization expired", { key: "common.error.connection-required" }, { error_code: "connector.needs_auth" }));
    assert.deepEqual(answer, { status: 400, body: { error: messages["common.error.connection-required"], code: "feed.connector_failed",
      text_key: "common.error.connection-required", details: { error_code: "connector.needs_auth" } } });
  } finally { await edge.close(); }
});

// ---- 4. what the Feed classifies a failure by -----------------------------------------------------------------------------------------------------------------
test("the Feed classifies a thrown failure by its new code, and a connector failure by the provider's own code it carries in details", () => {
  const feed = declarationsOf("feed");
  assert.ok(feed, "feedErrors is exported");
  const publicError = (error: unknown) => { const { code, category, retryable, user_action } = feedPlugin.toFeedPublicError(error); return { code, category, retryable, user_action }; };
  assert.deepEqual(publicError(feed.source_connection_changed!("账号连接已断开或改变")), { code: "feed.source_connection_changed", category: "auth", retryable: false, user_action: "reconnect" });
  assert.deepEqual(publicError(feed.connector_needs_auth!("连接已断开")), { code: "feed.connector_needs_auth", category: "auth", retryable: false, user_action: "reconnect" });
  assert.deepEqual(publicError(feed.source_changed!("拉取期间来源已变化")), { code: "feed.source_changed", category: "conflict", retryable: false, user_action: "refresh" });
  assert.deepEqual(publicError(feed.source_configuration_changed!("来源配置已变化")), { code: "feed.source_configuration_changed", category: "configuration", retryable: false, user_action: "fix_configuration" });
  assert.deepEqual(publicError(feed.source_sync_interrupted!("同步没有终态")), { code: "feed.source_sync_interrupted", category: "interrupted", retryable: true, user_action: "retry" });
  // The failure a provider reported keeps the provider's own code: that code is what a run and a source fault have always stored.
  assert.deepEqual(publicError(feed.connector_failed!("授权失效", undefined, { error_code: "connector.needs_auth" })), { code: "connector.needs_auth", category: "auth", retryable: false, user_action: "reconnect" });
  assert.deepEqual(publicError(feed.connector_failed!("稍后再试", undefined, { error_code: "connector.rate_limited" })), { code: "connector.rate_limited", category: "rate_limit", retryable: true, user_action: "retry" });
  // Stored codes are still read as they were written.
  assert.equal(feedPlugin.toFeedPublicError({ code: "connector.rate_limited", message: "Retry later" }).category, "rate_limit");
});

test("FAS-01: Attention maps only its current declared refusals at the Feed edge", () => {
  const cases = [
    [attentionContracts.attentionErrors.revision_conflict("版本已变化", { key: "" }), "feed.revision_conflict", "common.error.conflict", 409],
    [attentionContracts.attentionErrors.invalid_reference("无效引用", { key: "" }), "feed.invalid_transition", "common.error.invalid", 400],
    [attentionContracts.attentionErrors.invalid_transition("无效状态", { key: "" }), "feed.invalid_transition", "common.error.invalid", 400],
  ] as const;
  for (const [failure, code, key, status] of cases) assert.throws(() => feedPlugin.callAttention(() => { throw failure; }), (error: unknown) =>
    error instanceof ActionError && error.code === code && error.text_key === key && error.message !== failure.message && actionHttpStatus(error) === status);
  for (const failure of [new ActionError("attention.unlisted", "外部原因", { text_key: "" }), new ActionError("actions.forbidden", "外部拒绝", { text_key: "" })]) {
    assert.throws(() => feedPlugin.callAttention(() => { throw failure; }), (error: unknown) => error === failure);
  }
});

test("Schedule's person-facing refusals name words under its own prefix, and each of its languages has them", async () => {
  // Batch 113 B2 (coordinator 12-04 option A): the Host's plugin-route exit reads these keys from Schedule's own packs, so an English or Japanese
  // page no longer gets a Chinese sentence. Driven through Schedule's real route handlers and clock parser, not by scanning its source.
  const actions: BoundActionClient = { discoverOne: async () => undefined, discover: async () => [], invoke: async () => ({}) as never };
  const handlers = schedulePlugin.createScheduleRouteHandlers({ actions });
  const refusal = async (run: () => unknown): Promise<ActionError> => {
    try { await run(); } catch (error) { assert.ok(error instanceof ActionError); return error; }
    assert.fail("expected a refusal");
  };
  const call = (name: string, params: Record<string, string>, body: Record<string, unknown>) =>
    () => handlers[name]!({ params, request: { body } } as never);
  const refusals = [
    await refusal(() => schedulePlugin.parseClockTime("later")),
    await refusal(call("schedule.task.enabled", { task_id: "t1" }, {})),
    await refusal(call("schedule.task.open", {}, {})),
    await refusal(call("schedule.job.enabled", {}, { enabled: true })),
  ];
  const reader = pluginLocaleReader(schedulePlugin.scheduleManifest, path => {
    try { return readFileSync(join(REPOSITORY, "plugins/native/schedule", path), "utf8"); } catch { return null; }
  });
  assert.ok(reader);
  for (const error of refusals) {
    assert.match(error.text_key ?? "", /^schedule\.error\./u, `${error.message}: a key under Schedule's own prefix`);
    for (const locale of reader.available) {
      const words: unknown = reader.pack(locale)?.messages[error.text_key!];
      assert.equal(typeof words, "string", `${error.text_key} in ${locale}`);
      if (locale === "en") assert.doesNotMatch(words as string, /[\u3040-\u30ff\u4e00-\u9fff]/u, `${error.text_key} in en has no CJK`);
      if (locale === "ja") assert.match(words as string, /[\u3040-\u30ff]/u, `${error.text_key} in ja is Japanese`);
    }
  }
});

test("the old error classes, the mappers and the old exports are gone", () => {
  const gone: Array<[string, Record<string, unknown>, string[]]> = [
    ["@molis-ai/molis-work-plugin-feed", feedPlugin as Record<string, unknown>, ["FeedStoreError", "feedRouteErrorResponse"]],
    ["@molis-ai/molis-work-plugin-inbox", inboxPlugin as Record<string, unknown>, ["inboxRouteErrorResponse"]],
    ["@molis-ai/molis-work-plugin-schedule", schedulePlugin as Record<string, unknown>, ["ScheduleTaskError", "scheduleRouteErrorResponse"]],
    ["@molis-ai/molis-work-plugin-feed/contract", feedContracts as Record<string, unknown>, ["FeedDomainError"]],
  ];
  for (const [name, module, removed] of gone) for (const exported of removed) assert.equal(exported in module, false, `${name} no longer exports ${exported}`);
  // FAS-02: callers use the shared model and current owner declarations.
  assert.equal("FeedError" in feedContracts, false);
  assert.equal("AttentionError" in attentionContracts, false);
});

// ---- 5. the scheduler's refusals leave Schedule's actions as Schedule's declared failures ---------------------------------------------------------------------
const SCHEDULE_PROJECT = "schedule-error-project";
const SCHEDULE_PLUGIN = "a";
const CLOCK = Date.parse("2026-10-12T00:00:00Z");
const userContext = (overrides: Partial<ActionExecutionContext> = {}): ActionExecutionContext =>
  ({ actor_id: "owner", project_id: SCHEDULE_PROJECT, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], beforeEffect: async () => {}, ...overrides });
const pluginContext = (overrides: Partial<ActionExecutionContext> = {}): ActionExecutionContext =>
  userContext({ actor_id: `plugin:${SCHEDULE_PLUGIN}`, audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, plugin_install_id: "install-1", ...overrides });
const notUsed = (): never => { throw new Error("this port is not used by the test"); };
const schedulePorts = (overrides: Partial<schedulePlugin.ScheduleActionPorts>): schedulePlugin.ScheduleActionPorts => ({
  listJobs: notUsed, setEnabled: notUsed, listTasks: notUsed, pageTasks: notUsed, getTask: notUsed, createTask: notUsed, updateTask: notUsed, deleteTask: notUsed, setTaskEnabled: notUsed, openTask: notUsed,
  ...overrides,
});
const bindingOf = (handlers: readonly ActionHandlerBinding[], definition: { capability_id: string }): ActionHandlerBinding => {
  const found = handlers.find(row => row.capability_id === definition.capability_id);
  assert.ok(found, `${definition.capability_id} is bound`);
  return found;
};
/** Check the status, code and words separately from the diagnostic passed through the wrapper. */
async function refusalOf(run: () => unknown) {
  try { await run(); } catch (error) {
    const { status, body } = actionErrorResponse(error);
    return { status, code: body.code, text_key: body.text_key, text_args: body.text_args, message: body.error };
  }
  return assert.fail("the action was expected to refuse");
}

const SCHEDULER_REFUSALS: ReadonlyArray<readonly [`scheduler.${keyof typeof schedulerErrors}`, string, string, number, string]> = [
  ["scheduler.job_not_found", "Missing fixture job", "schedule.job_not_found", 404, "schedule.error.task-missing"],
  ["scheduler.job_invalid", "Invalid fixture job", "schedule.job_invalid", 400, "common.error.invalid"],
];

test("the scheduler's refusals leave the Schedule, reminder and timed-operation actions as Schedule's own codes with the scheduler's message, at every wrapper", async () => {
  for (const [schedulerCode, message, code, status, text_key] of SCHEDULER_REFUSALS) {
    const refuse = (): never => { throw schedulerErrors[schedulerCode.slice("scheduler.".length) as keyof typeof schedulerErrors](message, { key: "common.error.invalid" }); };
    const jobs = schedulePlugin.createScheduleActionHandlers(SCHEDULE_PROJECT, schedulePorts({ setEnabled: refuse }));
    const reminders = schedulePlugin.createReminderActionHandlers(SCHEDULE_PROJECT, { pluginId: id => id === "install-1" ? SCHEDULE_PLUGIN : null, add: refuse, cancel: refuse });
    const operations = schedulePlugin.createScheduledOperationActionHandlers(SCHEDULE_PROJECT, { pluginId: id => id === "install-1" ? SCHEDULE_PLUGIN : null, add: refuse, cancel: refuse });
    const sites: ReadonlyArray<readonly [string, ActionHandlerBinding, ActionExecutionContext, unknown]> = [
      ["bind (the Schedule actions)", bindingOf(jobs, schedulePlugin.scheduleActions.setJobEnabled), userContext(), { job_id: "job-1", enabled: false }],
      ["reminders.add", bindingOf(reminders, schedulePlugin.reminderActions.add), pluginContext(), { at: "2026-10-12T08:00:00+08:00", text: "复习" }],
      ["reminders.cancel", bindingOf(reminders, schedulePlugin.reminderActions.cancel), pluginContext(), { reminderId: "reminder-1" }],
      ["schedules.add", bindingOf(operations, schedulePlugin.scheduledOperationActions.add), pluginContext(), { operation: "daily", at: "2026-10-12T08:00:00+08:00" }],
      ["schedules.cancel", bindingOf(operations, schedulePlugin.scheduledOperationActions.cancel), pluginContext(), { scheduleId: "schedule-1" }],
    ];
    for (const [site, binding, context, input] of sites) {
      assert.deepEqual(await refusalOf(() => binding.handle(context, input)), { status, code, message, text_key, text_args: undefined }, `${site}: the scheduler's ${schedulerCode} answers ${code} (${status})`);
    }
  }
});

test("what is not the scheduler's refusal passes the wrapper untouched: another declared failure keeps its code and a bare Error stays an uncoded 500", async () => {
  const jobs = schedulePlugin.createScheduleActionHandlers(SCHEDULE_PROJECT, schedulePorts({ setEnabled: () => { throw new Error("disk exploded"); } }));
  const toggle = bindingOf(jobs, schedulePlugin.scheduleActions.setJobEnabled);
  const failure = await refusalOf(() => toggle.handle(userContext(), { job_id: "job-1", enabled: true }));
  assert.equal(failure.status, 500);
  assert.equal(failure.code, "actions.execution_failed");
  // A failure that is already an ActionError (a platform or an owner code) is not relabelled.
  const refusal = schedulePlugin.scheduleErrors.task_invalid("Fixture task refusal", { key: "schedule.error.conversation-task-switch" });
  const owned = schedulePlugin.createScheduleActionHandlers(SCHEDULE_PROJECT, schedulePorts({ setEnabled: () => { throw refusal; } }));
  assert.deepEqual(await refusalOf(() => bindingOf(owned, schedulePlugin.scheduleActions.setJobEnabled).handle(userContext(), { job_id: "job-1", enabled: true })),
    { status: 400, code: "schedule.task_invalid", message: refusal.message, text_key: "schedule.error.conversation-task-switch", text_args: undefined });
  const other = await refusalOf(() => toggle.handle(userContext({ project_id: "another-project" }), { job_id: "job-1", enabled: true }));
  assert.deepEqual([other.status, other.code, other.text_key], [403, "actions.scope_mismatch", "common.error.forbidden"]);
  // Without the Host's readiness check the action says so as the platform's own code.
  const readiness = bindingOf(jobs, schedulePlugin.scheduleActions.readiness);
  assert.equal((await refusalOf(() => readiness.handle(userContext(), {}))).code, "actions.unredeemed");
});

test("with the real scheduler: a toggle of a job that is gone is schedule.job_not_found, a refusal of the scheduler's own registration is schedule.job_invalid, a live job still toggles", async () => {
  const db = openTestSqlite(":memory:");
  db.exec(SCHEDULER_SCHEMA_SQL);
  const installation = wakeupInstallation(SCHEDULE_PLUGIN);
  installation.action("test.wakeup", async () => {});
  const schedule = installation.scheduler(db, { now: () => new Date(CLOCK) });
  const registration = { plugin_id: SCHEDULE_PLUGIN, capability_id: "test.wakeup", object_ref: "source:alpha", title: "拉一次", due_at: "2026-10-12T03:00:00.000Z" };
  try {
    // The ports stand in for the Host's, which call the scheduler the same way.
    let register = registration as Parameters<typeof schedule.register>[0];
    const handlers = schedulePlugin.createScheduleActionHandlers(SCHEDULE_PROJECT, schedulePorts({
      setEnabled: (jobId, enabled) => schedule.setEnabled(jobId, enabled),
      listJobs: () => { schedule.register(register); return []; },
    }));
    const toggle = bindingOf(handlers, schedulePlugin.scheduleActions.setJobEnabled), list = bindingOf(handlers, schedulePlugin.scheduleActions.list);

    const live = schedule.register(registration);
    const toggled = await toggle.handle(userContext(), { job_id: live.job_id, enabled: false }) as { job: { job_id: string; enabled: boolean } };
    assert.deepEqual([toggled.job.job_id, toggled.job.enabled], [live.job_id, false]);

    schedule.cancel(live.job_id, SCHEDULE_PLUGIN);
    const gone = await refusalOf(() => toggle.handle(userContext(), { job_id: live.job_id, enabled: true }));
    assert.deepEqual([gone.status, gone.code, gone.text_key], [404, "schedule.job_not_found", "schedule.error.task-missing"]);
    assert.equal((await refusalOf(() => toggle.handle(userContext(), { job_id: "never-existed", enabled: true }))).code, "schedule.job_not_found");

    const refused: ReadonlyArray<readonly [string, Parameters<typeof schedule.register>[0], ActionErrorText]> = [
      ["an interval below the minimum", { ...registration, recurrence: { kind: "interval", interval_ms: 1 } }, { key: "schedule.error.interval-too-short", args: { seconds: 5 } }],
      ["an object key that is a path", { ...registration, object_ref: "/etc/passwd" }, { key: "common.error.invalid" }],
      ["a capability nobody serves", { ...registration, capability_id: "absent.wakeup" }, { key: "common.error.invalid" }],
      ["a time that is not one", { ...registration, due_at: "someday" }, { key: "schedule.error.time-invalid" }],
    ];
    const diagnostics = new Set<string>();
    for (const [what, wrong, words] of refused) {
      register = wrong;
      const failure = await refusalOf(() => list.handle(userContext(), {}));
      assert.deepEqual([failure.status, failure.code, failure.text_key, failure.text_args], [400, "schedule.job_invalid", words.key, words.args], what);
      assert.deepEqual(schedule.list(), [], what);
      diagnostics.add(failure.message);
    }
    assert.equal(diagnostics.size, refused.length, "different registration errors stay distinguishable even when the person reads the same words");
  } finally { db.close(); }
});

test("with the real reminder and timed-operation services: the caller's mistakes are schedule.job_invalid, an identity they cannot take is actions.forbidden, a good call still works", async () => {
  const db = openTestSqlite(":memory:");
  db.exec(SCHEDULER_SCHEMA_SQL);
  db.exec(schedulePlugin.SCHEDULE_DATABASE.schema);
  const installation = wakeupInstallation(schedulePlugin.SCHEDULE_PLUGIN_ID);
  installation.action(schedulePlugin.SCHEDULE_REMINDER_WAKEUP, async () => {});
  installation.action(schedulePlugin.SCHEDULE_OPERATION_WAKEUP, async () => {});
  const schedule = installation.scheduler(db, { now: () => new Date(CLOCK) });
  const reminders = schedulePlugin.createScheduleReminders({ db, projectId: SCHEDULE_PROJECT, schedule, now: () => CLOCK,
    describe: identity => ({ title: "论语日课", link: `/plugins/${identity.pluginId}`, generation: "install-1@2026" }) });
  const operations = schedulePlugin.createScheduledOperations({ db, projectId: SCHEDULE_PROJECT, schedule, now: () => CLOCK, link: pluginId => `/plugins/${pluginId}`,
    describe: identity => identity.installationId !== "install-1" ? null
      : { installationId: "install-1", generation: "install-1@2026", title: "论语日课", version: "1.0.0", operations: [{ id: "daily", description: "每日一章" }] } });
  try {
    const reminderHandlers = schedulePlugin.createReminderActionHandlers(SCHEDULE_PROJECT, { pluginId: id => id === "install-1" ? SCHEDULE_PLUGIN : null,
      add: (identity, input) => reminders.add(identity, input), cancel: (identity, input) => reminders.cancel(identity, input) });
    const operationHandlers = schedulePlugin.createScheduledOperationActionHandlers(SCHEDULE_PROJECT, { pluginId: id => id === "install-1" ? SCHEDULE_PLUGIN : null,
      add: (identity, input) => operations.add(identity, input), cancel: (identity, input) => operations.cancel(identity, input) });
    const addReminder = bindingOf(reminderHandlers, schedulePlugin.reminderActions.add), cancelReminder = bindingOf(reminderHandlers, schedulePlugin.reminderActions.cancel);
    const addOperation = bindingOf(operationHandlers, schedulePlugin.scheduledOperationActions.add), cancelOperation = bindingOf(operationHandlers, schedulePlugin.scheduledOperationActions.cancel);
    const invalid = (failure: { status: number; code: string | undefined }) => [failure.status, failure.code];
    const future = "2026-10-12T08:00:00+08:00";

    // Reminders: a time without a zone, a time that has passed, and a repeat nobody knows are the caller's mistakes.
    assert.deepEqual(invalid(await refusalOf(() => addReminder.handle(pluginContext(), { at: "2026-10-12 08:00", text: "复习" }))), [400, "schedule.job_invalid"]);
    assert.deepEqual(invalid(await refusalOf(() => addReminder.handle(pluginContext(), { at: "2026-10-10T00:00:00Z", text: "复习" }))), [400, "schedule.job_invalid"]);
    assert.deepEqual(invalid(await refusalOf(() => addReminder.handle(pluginContext(), { at: future, text: "复习", repeat: "hourly" }))), [400, "schedule.job_invalid"]);
    const reminder = await addReminder.handle(pluginContext(), { at: future, text: "复习《学而》第一章" }) as { reminderId: string };
    assert.equal(typeof reminder.reminderId, "string");
    assert.deepEqual(await cancelReminder.handle(pluginContext(), { reminderId: reminder.reminderId }), { cancelled: true });

    // Timed operations: the same, plus an operation the plugin does not have and a plugin that is not installed.
    assert.deepEqual(invalid(await refusalOf(() => addOperation.handle(pluginContext(), { operation: "daily", at: "2026-10-10T00:00:00Z" }))), [400, "schedule.job_invalid"]);
    const operationName = "No such  operation\n別の操作";
    const missing = await refusalOf(() => addOperation.handle(pluginContext(), { operation: operationName, at: future }));
    assert.deepEqual([missing.status, missing.code, missing.text_key, missing.text_args],
      [400, "schedule.job_invalid", "schedule.error.operation-not-own", { operation: operationName }]);
    assert.ok(!missing.message.includes(operationName));
    assert.deepEqual(invalid(await refusalOf(() => addOperation.handle(pluginContext({ plugin_install_id: "install-gone" }), { operation: "daily", at: future }))), [403, "actions.forbidden"]);
    const operation = await addOperation.handle(pluginContext(), { operation: "daily", at: future }) as { scheduleId: string };
    assert.deepEqual(await cancelOperation.handle(pluginContext(), { scheduleId: operation.scheduleId }), { cancelled: true });

    // Identity is not a mistake in the request: a user, a plugin without an installation, or an empty plugin id is refused as the platform's own code, and another project is a scope mismatch.
    for (const [site, binding, input] of [["reminders.add", addReminder, { at: future, text: "复习" }], ["reminders.cancel", cancelReminder, { reminderId: "x" }],
      ["schedules.add", addOperation, { operation: "daily", at: future }], ["schedules.cancel", cancelOperation, { scheduleId: "x" }]] as const) {
      for (const [who, context] of [["a user", userContext()], ["a plugin without an installation", pluginContext({ plugin_install_id: undefined })]] as const) {
        assert.deepEqual(invalid(await refusalOf(() => binding.handle(context, input))), [403, "actions.forbidden"], `${site} as ${who}`);
      }
      assert.deepEqual(invalid(await refusalOf(() => binding.handle(pluginContext({ project_id: "another-project" }), input))), [403, "actions.scope_mismatch"], `${site} in another project`);
    }
    assert.deepEqual(invalid(await refusalOf(() => addReminder.handle(pluginContext({ plugin_install_id: "missing" }), { at: future, text: "复习" }))), [403, "actions.forbidden"],
      "an installation absent from the trusted directory is refused, and the wrapper leaves it a platform code");
    assert.deepEqual(invalid(await refusalOf(() => addOperation.handle(pluginContext({ plugin_install_id: "missing" }), { operation: "daily", at: future }))), [403, "actions.forbidden"]);
  } finally { db.close(); }
});
