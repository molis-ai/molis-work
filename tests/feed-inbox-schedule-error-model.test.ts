import { pageText } from "./fixtures/page-text.js";
import { FEED_API, handleFeedTestHttp } from "./fixtures/feed-http.js";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { handleInboxTestHttp } from "./fixtures/inbox-http.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import * as attentionContracts from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import * as feedContracts from "@molis-ai/molis-work-plugin-feed/contract";
import { ACTION_ERROR_TEXT_KEYS, ActionError, platformErrorRecovery, type ActionErrorText, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorKind, actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import * as feedPlugin from "@molis-ai/molis-work-plugin-feed";
import * as inboxPlugin from "@molis-ai/molis-work-plugin-inbox";
import * as schedulePlugin from "@molis-ai/molis-work-plugin-schedule";

// specs/archive/repository-anti-corruption W3-02-E: Feed, Inbox and Schedule lose their route-error mappers and their error classes. Their failures are
// ActionErrors whose codes the owners declare (`defineErrorCodes`); the Host's edge answers every one through the SDK, so the status comes from the
// failure's kind and the same platform code gets the same status at each. Schedule has no HTTP of its own any more (batch 125): its page calls its actions.
//
// What each part proves, and what it did on the merge-base (origin/main with W3-02-A):
//   1. the declarations exist and every owner code answers the status the deleted mapper gave its old name (PARITY: the tables below were made by running the
//      three mappers over every owner code on the merge-base; this fails there only because the declarations do not exist yet);
//   2. a platform code answers the same status at all three edges (FAILS on the merge-base: Feed and Schedule gave most of them 400, Inbox gave `missing` 400);
//   3. a request body that is too large answers 413, one that is not JSON 400, a failure with no code of ours 500 (FAILS there: the body escaped the edge, and
//      an uncoded failure answered 400);
//   4. the Feed connector failure keeps the provider's own code in details, and the codes the Feed classifies a failure by are the new ones;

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
  // 124-5: the files a message came with. New codes, so nothing on the merge-base answered them.
  attachment_not_found: 404, attachment_gone: 404, attachment_no_space: 503, attachment_account: 409, attachment_failed: 502,
  attachment_not_here: 409, attachment_not_shown: 400, attachment_no_text: 400,
} };
const INBOX: OwnerCodes = { prefix: "inbox", status: { conflict: 409, entry_not_found: 404, invalid: 400 } };
const SCHEDULE: OwnerCodes = { prefix: "schedule", status: { conflict: 409, invalid: 400, not_found: 404 } };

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

async function failingEdge(owner: "feed" | "inbox") {
  installHostUiText();
  const failure: { current: unknown } = { current: undefined };
  const actions: BoundActionClient = { discoverOne: async () => undefined, discover: async () => [], invoke: async () => { throw failure.current; } };
  const handle = (request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> => owner === "feed" ? handleFeedTestHttp(request, response, url, actions)
    : handleInboxTestHttp(request, response, url, actions);
  // A route of the plugin whose handler calls one action, so the failure comes out of the action and goes through the edge.
  const route = { feed: ["POST", `${FEED_API}/items/item-1/read`], inbox: ["POST", "/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries/entry-1/status"] }[owner] as [string, string];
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
  const requestBody = owner === "inbox" ? { status: "done" } : {};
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
  const cases: Array<["feed" | "inbox", OwnerCodes]> = [["feed", FEED], ["inbox", INBOX]];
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
test("a platform code answers one status at Feed and Inbox, with the one body { error, code }", async () => {
  for (const owner of ["feed", "inbox"] as const) {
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
  for (const owner of ["feed", "inbox"] as const) {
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
  for (const owner of ["feed", "inbox"] as const) {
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
