import { pageText } from "./fixtures/page-text.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  ACTION_ERROR_CODE,
  ACTION_ERROR_KINDS,
  ACTION_ERROR_TEXT_KEYS,
  actionErrorFromAvailability,
  ActionError,
  defineErrorCodes,
  LOCAL_PERSON_ACTOR_ID,
  objectOrMissing,
  pluginMayNameTextKey,
  type ActionCallContext,
  type ActionDefinition,
  type ActionErrorKind,
  type BoundActionClient,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { installHostUiText, LocalActionGatewayClient, LocalMcpServer, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { bindLocalWebActions, changeMcpClientCredential, createPluginPlatform, handleAgentReviewHttp, handleFunctionsHttp, isRoutedControl, PluginHostExecutor, projectRouteControl, rememberUiLocale, sendLocalWebJson, sendUnhandledWebError } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, gatewayActionErrorResponse, readErrorWord } from "@molis-ai/molis-work-host-base";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { AgentHost, AgentReviewQueue, modelFailureReason, reviewText } from "@molis-ai/molis-work-service-agent-host";
import { applyRunEvent, emptyPrologueStreamState, reviewField } from "@molis-ai/molis-work-service-agent-host/testing";
import { errorCode, hasErrorCodePrefix } from "@molis-ai/molis-work-contracts/platform/action-errors-and-client";
import { pluginWiringErrors } from "@molis-ai/molis-work-contracts/platform/plugin-wiring";
import {
  actionErrorBody,
  actionErrorFromResponse,
  actionErrorKind,
  actionErrorResponse,
  actionHttpStatus,
  bindPluginActionRoute,
  errorCode as sdkErrorCode,
  hasErrorCodePrefix as sdkHasErrorCodePrefix,
} from "@molis-ai/molis-work-plugin-sdk";
import { pluginLocaleReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { grantMcpActions } from "@molis-ai/molis-work-test-kit/local-host-http";
import { todoErrors } from "@molis-ai/molis-work-plugin-todo";
import {
  integrationLiveFailure,
  isPluginEventError,
  isPluginWiringError,
  pluginErrors,
  pluginEventErrors,
  type PluginContribution,
  type PluginDefinition,
  type PluginManifest,
  type PluginStartContext,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { BLUEPRINTS_PROVIDER_ID, blueprintsErrors } from "@molis-ai/molis-work-contracts/services/blueprints";
import { characterErrors, parseCharacterContent, parseCharacterTools } from "@molis-ai/molis-work-contracts/modules/characters";
import { attentionErrors } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { projectGuidanceErrors } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { projectCatalogErrors } from "@molis-ai/molis-work-contracts/modules/projects";
import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { materialSourceErrors } from "@molis-ai/molis-work-contracts/services/materials";
import { parseSkillRefs } from "@molis-ai/molis-work-contracts/services/skills";
import { ActionService, assertActionInput } from "@molis-ai/molis-work-kernel";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { receiveError, sendError } from "../apps/local-host/dist/extension-host/marshal.js";
import { handleLifetime } from "../apps/local-host/dist/extension-host/marshal.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { servePartition } from "./fixtures/partition-plugin-fixture-b.js";
import { isPluginRaised, platformRefusal } from "@molis-ai/molis-work-plugin-runtime";
import { serveNativeHttp } from "./fixtures/native-http.js";
import { hostErrorResponse } from "./fixtures/host-error-response.js";
import { openInstallTestDatabase, openPluginTestDatabase } from "./fixtures/plugin-test-database.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

// specs/archive/repository-anti-corruption W3-02-A: one error model. An error is a code, a message, and optionally a kind and details; the code
// says whose it is (`<owner>.<reason>`), the kind says what sort of failure it is, and the transport derives the status from the kind.

/** The eleven kinds and the one HTTP status each: the table the SDK edge answers with (`satisfies` keeps it exhaustive). */
const STATUS = {
  invalid: 400, forbidden: 403, not_found: 404, conflict: 409, too_large: 413, rate_limited: 429,
  cancelled: 499, internal: 500, upstream: 502, unavailable: 503, timeout: 504,
} as const satisfies Record<ActionErrorKind, number>;

/**
 * The runtime's other size limits (`@prologue/sdk` resources, intake, materials, model response), and the pool's earlier words
 * under the earlier code: only RESOURCE_CAPACITY_FULL reads as the pool being full.
 */
const POOL_FULL_LOOKALIKES = [
  "RESOURCE_LIMIT_EXCEEDED: Publishing these resources would pass the total capacity limit.",
  "RESOURCE_LIMIT_EXCEEDED: Publishing this batch would pass the total resource capacity limit.",
  "RESOURCE_LIMIT_EXCEEDED: A single resource may not exceed 1048576 bytes.",
  "RESOURCE_LIMIT_EXCEEDED: Only 64 staged resources may be open at once.",
  "RESOURCE_LIMIT_EXCEEDED: An intake batch may hold at most 50 items.",
  "RESOURCE_LIMIT_EXCEEDED: The model response is over the 8388608-byte ceiling; nothing was kept.",
];

test("every kind answers one status, and no two kinds share one", () => {
  assert.equal(new Set(Object.values(STATUS)).size, Object.keys(STATUS).length);
  for (const [kind, status] of Object.entries(STATUS)) {
    assert.equal(actionHttpStatus(new ActionError("owner.reason", "m", { text_key: "", kind: kind as ActionErrorKind })), status, kind);
  }
});

test("ActionError carries an optional kind, details and cause, and an error without them has no such fields", () => {
  const cause = new Error("底层原因");
  const full = new ActionError("todo.conflict", "冲突", { text_key: "", kind: "conflict", details: { current_revision: 3 }, cause });
  assert.deepEqual([full.name, full.code, full.message, full.kind, full.details, full.cause], ["ActionError", "todo.conflict", "冲突", "conflict", { current_revision: 3 }, cause]);
  const plain = new ActionError("actions.missing", "找不到", { text_key: "" });
  assert.equal(plain instanceof Error, true);
  for (const field of ["kind", "details", "cause"]) assert.equal(Object.hasOwn(plain, field), false, field);
});

test("the kind comes from the error itself, then from the platform table, and a coded error nobody classified is a caller mistake", () => {
  assert.equal(actionErrorKind(new ActionError("todo.anything", "m", { text_key: "", kind: "conflict" })), "conflict");
  assert.equal(actionErrorKind(new ActionError("actions.plugin_disabled", "m", { text_key: "" })), "forbidden", "plugin_disabled is forbidden (the roadmap's status)");
  assert.equal(actionErrorKind(new ActionError("actions.missing", "m", { text_key: "" })), "not_found");
  assert.equal(actionErrorKind(new ActionError("actions.connection_required", "m", { text_key: "" })), "unavailable");
  assert.equal(actionErrorKind(new ActionError("actions.scope_mismatch", "m", { text_key: "" })), "forbidden");
  assert.equal(actionErrorKind(new ActionError("actions.cancelled", "m", { text_key: "" })), "cancelled");
  assert.equal(actionErrorKind(new ActionError("someone.unclassified", "m", { text_key: "" })), "invalid");
  // An own kind wins over the table; a kind that is not one of the eleven is ignored.
  assert.equal(actionErrorKind(new ActionError("actions.missing", "m", { text_key: "", kind: "conflict" })), "conflict");
  assert.equal(actionErrorKind({ code: "owner.reason", message: "m", kind: "teapot" }), "invalid");
});

test("an error with no code of ours is an internal failure, and so is anything that is not an error", () => {
  const error = actionErrorBody(null).error;
  assert.match(error, /^Action .*fail[a-z]*$/i);
  const hidden = { status: 500, body: { error, code: "actions.execution_failed", text_key: "common.error.internal" } };
  assert.equal(actionErrorKind(new Error("boom")), "internal");
  assert.equal(actionErrorKind("boom"), "internal");
  assert.equal(actionErrorKind(undefined), "internal");
  assert.equal(actionErrorKind(Object.assign(new Error("no such file"), { code: "ENOENT" })), "internal", "a system error code is not one of our codes");
  assert.deepEqual(actionErrorResponse(new Error("boom")), hidden);
  // Ruling A6 / C-02: the body never leaks uncoded raw Error.message (e.g. OS paths, SQLite internals) or foreign codes/details.
  for (const foreignCode of ["ENOENT", "ERR_SQLITE_ERROR", "Todo.not_found", "todo", "todo."]) {
    const foreign = Object.assign(new Error("no such file, open /x/y"), { code: foreignCode, details: { path: "/x/y" } });
    assert.deepEqual(actionErrorResponse(foreign), hidden, foreignCode);
  }
  // A foreign code with a kind of its own is still not a code of ours: status, code, message and details agree on one generic internal answer.
  assert.deepEqual(actionErrorResponse(new ActionError("ENOENT", "no such file", { text_key: "", kind: "not_found", details: { path: "/x/y" } })),
    hidden);
  assert.deepEqual(actionErrorResponse("boom"), hidden);
  assert.deepEqual(actionErrorResponse(null), hidden);
});

test("the body is { error, code, details? } for an ActionError and for a coded error another realm's class made", () => {
  assert.deepEqual(actionErrorResponse(new ActionError("todo.conflict", "已在别处修改", { text_key: "", kind: "conflict", details: { current_revision: 4 } })),
    { status: 409, body: { error: "已在别处修改", code: "todo.conflict", details: { current_revision: 4 } } });
  assert.deepEqual(actionErrorResponse(new ActionError("actions.forbidden", "不可以", { text_key: "" })), { status: 403, body: { error: "不可以", code: "actions.forbidden" } });
  // The Runtime bundles and the Studio iframe can hold their own copy of the class: read by shape, never by instanceof.
  class OtherRealmActionError extends Error {
    readonly name = "ActionError";
    constructor(readonly code: string, message: string, readonly kind?: string, readonly details?: Record<string, unknown>) { super(message); }
  }
  const foreign = new OtherRealmActionError("todo.not_found", "没有这件待办", "not_found", { id: "t1" });
  assert.equal(foreign instanceof ActionError, false);
  assert.deepEqual(actionErrorResponse(foreign), { status: 404, body: { error: "没有这件待办", code: "todo.not_found", details: { id: "t1" } } });
  assert.equal(actionHttpStatus({ code: "actions.plugin_disabled", message: "m" }), 403, "a plain object with a code and a message is read the same way");
  assert.equal(actionErrorBody(foreign).details?.id, "t1");
});

test("translate applies to the message only", () => {
  const seen: string[] = [];
  const translate = (message: string) => { seen.push(message); return `EN:${message}`; };
  const response = actionErrorResponse(new ActionError("todo.invalid", "日期不对", { text_key: "", details: { field: "due_date" } }), { translate });
  assert.deepEqual(response, { status: 400, body: { error: "EN:日期不对", code: "todo.invalid", details: { field: "due_date" } } });
  assert.deepEqual(seen, ["日期不对"]);
  const generic = actionErrorBody(null).error;
  for (const failure of [new Error("boom"), "x"]) {
    assert.deepEqual(actionErrorBody(failure, { translate }), { error: `EN:${generic}`, code: "actions.execution_failed", text_key: "common.error.internal" });
  }
  assert.deepEqual(seen, ["日期不对", generic, generic]);
});

test("a response round-trips into the same code, kind and details", () => {
  for (const [kind, status] of Object.entries(STATUS)) {
    const original = new ActionError("owner.reason", "说明", { text_key: "", kind: kind as ActionErrorKind, details: { n: 1 } });
    const response = actionErrorResponse(original);
    assert.equal(response.status, status);
    const rebuilt = actionErrorFromResponse(response.status, response.body);
    assert.deepEqual([rebuilt.code, rebuilt.message, rebuilt.kind, rebuilt.details], ["owner.reason", "说明", kind, { n: 1 }], kind);
  }
  // A status with no kind of its own falls to the class of the number; a body that is not ours still gives a usable error.
  assert.equal(actionErrorFromResponse(401, { error: "未登录", code: "owner.auth" }).kind, "forbidden");
  assert.equal(actionErrorFromResponse(418, {}).kind, "invalid");
  assert.equal(actionErrorFromResponse(520, "<html>").kind, "internal");
  // A body whose code is not ours is read as no code, the same way the edge writes it.
  assert.equal(actionErrorFromResponse(500, { error: "x", code: "ENOENT" }).code, "actions.execution_failed");
  const bare = actionErrorFromResponse(502, null);
  assert.deepEqual([bare.code, bare.message, bare.kind, bare.text_key], ["actions.execution_failed", actionErrorBody(null).error, "upstream", "common.error.internal"]);
  assert.equal(actionErrorFromResponse(404, { code: "notes.missing", error: "Missing note" }).text_key, "common.error.not-found");
});

test("104-2 availability keeps the owner's kind and words, or names the shared words for the failure", () => {
  const text_args = { title: "  Monday {2}  ", count: 3 };
  const blocked = actionErrorFromAvailability({ available: false, code: "notes.closed", kind: "conflict", reason: "Note closed", text_key: "notes.error.closed", text_args });
  assert.deepEqual([blocked.code, blocked.kind, blocked.text_key, blocked.text_args], ["notes.closed", "conflict", "notes.error.closed", text_args]);
  const denied = actionErrorFromAvailability({ available: false, code: "actions.forbidden", reason: "Denied" });
  assert.equal(denied.text_key, "common.error.forbidden");
  const model = actionErrorFromAvailability({ available: false, code: "actions.model_required", reason: "Missing text model", text_key: "common.error.model-required" });
  assert.deepEqual([model.code, model.text_key, model.recovery], ["actions.model_required", "common.error.model-required", "open_model_settings"]);
});

test("104-2 a failure's next step comes from its owner and survives the body, the HTTP round trip and the extension process", () => {
  // An owner declares the step a code implies; a platform code implies its own; a raise site may name another.
  const pages = defineErrorCodes("pages", { save_failed: "internal", gone: "not_found" }, { save_failed: "retry_save" });
  assert.equal(pages.save_failed("Save failed", { key: "common.error.internal" }).recovery, "retry_save");
  assert.equal(Object.hasOwn(pages.gone("Gone", { key: "common.error.not-found" }), "recovery"), false, "no step unless one is named");
  assert.equal(new ActionError("actions.outcome_unknown", "Not confirmed", { text_key: "" }).recovery, "check_result");
  assert.equal(new ActionError("actions.connection_required", "Connect first", { text_key: "" }).recovery, "reconnect");
  // No usable text model is the platform's own refusal: any owner raises it with the shared words, and it offers the model settings.
  assert.equal(new ActionError("actions.model_required", "No text model", { text_key: "common.error.model-required" }).recovery, "open_model_settings");
  assert.equal(pluginMayNameTextKey("common.error.model-required"), true);
  assert.equal(actionHttpStatus(new ActionError("actions.model_required", "No text model", { text_key: "" })), 503);
  assert.equal(new ActionError("actions.outcome_unknown", "Not confirmed", { text_key: "", recovery: "retry_save" }).recovery, "retry_save");
  for (const failure of [pages.save_failed("Save failed", { key: "" }), new ActionError("actions.outcome_unknown", "Not confirmed", { text_key: "" })]) {
    const response = actionErrorResponse(failure);
    assert.equal(response.body.recovery, failure.recovery);
    assert.equal(actionErrorFromResponse(response.status, response.body).recovery, failure.recovery);
    assert.equal(receiveError(sendError(failure)) instanceof ActionError, true);
    assert.equal((receiveError(sendError(failure)) as ActionError).recovery, failure.recovery, "the extension process copy keeps the step");
  }
  // A body naming a step that is not one of the platform's is read as naming none.
  assert.equal(Object.hasOwn(actionErrorFromResponse(500, { error: "x", code: "owner.broken", recovery: "reinstall" }), "recovery"), false);
  assert.equal(Object.hasOwn(actionErrorBody({ code: "owner.broken", message: "x", recovery: "reinstall" }), "recovery"), false);
  assert.throws(() => defineErrorCodes("notes", { gone: "not_found" }, { missing: "retry" } as never), /not declared/u);
  assert.throws(() => defineErrorCodes("notes", { gone: "not_found" }, { gone: "reinstall" } as never), /Recovery "reinstall"/u);
});

test("every row of ACTION_ERROR_KINDS is a code in the one format a code has, and its kind answers a status", () => {
  for (const kind of Object.values(ACTION_ERROR_KINDS)) assert.ok(kind in STATUS, kind);
  for (const code of Object.keys(ACTION_ERROR_KINDS)) assert.match(code, ACTION_ERROR_CODE, "a platform code is written in the one format a code has");
});

test("the table puts the platform codes where the roadmap and the old mappers put them", () => {
  const kinds: Record<string, ActionErrorKind> = {
    "actions.forbidden": "forbidden", "actions.scope_mismatch": "forbidden", "actions.owner_mismatch": "forbidden", "actions.plugin_permission": "forbidden",
    "actions.home_mismatch": "forbidden", "actions.plugin_disabled": "forbidden",
    "actions.missing": "not_found",
    "actions.subject_changed": "conflict", "actions.binding_changed": "conflict", "actions.provider_changed": "conflict", "actions.host_replaced": "conflict",
    "actions.input_invalid": "invalid", "actions.project_required": "invalid", "actions.input_too_large": "too_large",
    "actions.connection_required": "unavailable", "actions.unredeemed": "unavailable", "actions.plugin_unavailable": "unavailable",
    "actions.service_unavailable": "unavailable", "actions.host_closed": "unavailable",
    "actions.cancelled": "cancelled", "actions.timeout": "timeout", "actions.rate_limited": "rate_limited", "actions.execution_failed": "internal",
    "placement.same_location": "invalid", "search.entry_duplicate": "invalid", "files.entry_duplicate": "invalid",
  };
  for (const [code, kind] of Object.entries(kinds)) assert.equal(ACTION_ERROR_KINDS[code as keyof typeof ACTION_ERROR_KINDS], kind, code);
});

test("defineErrorCodes declares an owner's codes once, each raising an ActionError with that code and kind", () => {
  const errors = defineErrorCodes("notes", { not_found: "not_found", stale: "conflict" });
  const missing = errors.not_found("找不到这条笔记", { key: "" });
  assert.ok(missing instanceof ActionError);
  assert.deepEqual([missing.code, missing.message, missing.kind, missing.details], ["notes.not_found", "找不到这条笔记", "not_found", undefined]);
  assert.deepEqual(errors.stale("过期了", { key: "" }, { current_revision: 2 }).details, { current_revision: 2 });
  assert.equal(actionHttpStatus(errors.stale("过期了", { key: "" })), 409);
  // A second segment after the owner is allowed (`goals.event.version_conflict`); every code has the shape the platform checks.
  const grouped = defineErrorCodes("notes.export", { too_big: "too_large" });
  assert.equal(grouped.too_big("太大", { key: "" }).code, "notes.export.too_big");
  for (const code of [missing.code, errors.stale("x", { key: "" }).code, grouped.too_big("x", { key: "" }).code]) assert.match(code, ACTION_ERROR_CODE);
  assert.equal(ACTION_ERROR_CODE.test("Todo.not_found"), false);
  assert.equal(ACTION_ERROR_CODE.test("not_found"), false);
  assert.equal(ACTION_ERROR_CODE.test("todo."), false);
});

test("defineErrorCodes refuses a prefix that is not an owner's name, a reason that is not a word, an unknown kind, and a platform code", () => {
  const kind = { ok: "invalid" } as const;
  for (const prefix of ["", "Todo", "todo.", ".todo", "to-do", "todo..x", "1todo", "todo x"]) {
    assert.throws(() => defineErrorCodes(prefix, kind), /前缀|prefix/iu, `prefix ${JSON.stringify(prefix)}`);
  }
  for (const prefix of ["actions", "actions.extra"]) assert.throws(() => defineErrorCodes(prefix, kind), /actions/u, "actions belongs to the platform");
  for (const reason of ["", "Bad", "has.dot", "has space", "_x", "1x"]) {
    assert.throws(() => defineErrorCodes("notes", { [reason]: "invalid" }), /原因|reason/iu, `reason ${JSON.stringify(reason)}`);
  }
  assert.throws(() => defineErrorCodes("notes", { bad: "teapot" as ActionErrorKind }), /kind/iu);
  assert.throws(() => defineErrorCodes("placement", { same_location: "invalid" }), /placement\.same_location/u, "a platform code cannot be declared again by an owner");
});

test("Todo declares its codes with defineErrorCodes: every one is todo.<reason> and has the kind its old status stood for", () => {
  const raised = {
    not_found: todoErrors.not_found("m", { key: "" }), conflict: todoErrors.conflict("m", { key: "" }), forbidden: todoErrors.forbidden("m", { key: "" }),
    invalid: todoErrors.invalid("m", { key: "" }), model_invalid: todoErrors.model_invalid("m", { key: "" }),
  };
  assert.deepEqual(Object.fromEntries(Object.entries(raised).map(([reason, error]) => [reason, [error.code, actionHttpStatus(error)]])), {
    not_found: ["todo.not_found", 404], conflict: ["todo.conflict", 409], forbidden: ["todo.forbidden", 403],
    invalid: ["todo.invalid", 400], model_invalid: ["todo.model_invalid", 400],
  });
});

// The dispatcher: the body is read inside the try, a body that cannot be read is an ordinary coded error, and a mapper is optional.
const never: BoundActionClient = { discoverOne: async () => undefined, discover: async () => [], invoke: async () => { throw new Error("the route must not run"); } };

test("Functions answers through the SDK: invalid JSON is 400 and an oversized body is 413, with exact codes and messages", async () => {
  // W3-02-G2-BODY-01: Functions has no mapper; platform kinds keep the exact body and never execute the action.
  // The existing body limit is checked before JSON parsing.
  const server = await serveNativeHttp((request, response, url) => handleFunctionsHttp(request, response, url, { actions: never }));
  try {
    const notJson = await server.post("/api/functions", "{not json");
    assert.deepEqual([notJson.status, notJson.body.code, notJson.body.text_key, notJson.body.error],
      [400, "actions.input_invalid", "common.error.invalid", readErrorWord("common.error.invalid")]);
    const tooLarge = await server.post("/api/functions", "x".repeat(1_100_000));
    assert.deepEqual([tooLarge.status, tooLarge.body.code, tooLarge.body.text_key, tooLarge.body.error],
      [413, "actions.input_too_large", "common.error.too-large", readErrorWord("common.error.too-large")]);
  } finally { await server.close(); }
});

test("IUI-22: a plugin can name its own refusal key only when the caller supplies its matching text prefix", () => {
  const own = "probe.refused";
  assert.equal(pluginMayNameTextKey(` ${own} `, "probe"), true);
  assert.equal(pluginMayNameTextKey(own), false);
  assert.equal(pluginMayNameTextKey("probe-other.refused", "probe"), false);
  assert.equal(pluginMayNameTextKey("common.error.judgment-deleted", "probe"), false);
  assert.equal(pluginMayNameTextKey("common.judgment-mismatch.judgment_deleted"), true);
});

test("IUI-22: a native route refusal that names the judgment-mismatch words answers with them, not with its code", async () => {
  const mismatch = new ActionError("actions.binding_invalid", "judgment mismatch: other_use", { text_key: "common.judgment-mismatch.other_use" });
  const refusing: BoundActionClient = { ...never, invoke: async () => { throw mismatch; } };
  const server = await serveNativeHttp((request, response, url) => runWithLocale("en", () => handleFunctionsHttp(request, response, url, { actions: refusing })));
  try {
    const refused = await server.post("/api/functions/f-1/configure", "{}");
    assert.equal(refused.status, 400, "the refusal keeps the status of its kind");
    assert.equal(refused.body.code, "actions.binding_invalid");
    assert.equal(refused.body.text_key, "common.judgment-mismatch.other_use");
    assert.doesNotMatch(String(refused.body.error), /judgment mismatch:/u, "the refusal reads the shared words");
    const en = JSON.parse(readFileSync(new URL("../apps/workbench/resources/locales/en.json", import.meta.url), "utf8")) as { messages: Record<string, string> };
    assert.equal(refused.body.error, en.messages["common.judgment-mismatch.other_use"]);
  } finally { await server.close(); }
});

test("a Runtime route answers through the SDK: 400 for a body that is not JSON, 413 for one that is too large, with the code in the body", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t), { request } = f;
  // Todo is a partition plugin since batch 108: its route is the personal space's.
  const items = `/projects/${(await f.personal([builtinPluginUuid("todo")])).project_id}/api/plugins/e09bb1cc-e709-492a-a1f8-b27ed89514c8/items`;
  const notJson = await request(items, { method: "POST", raw: "{not json" });
  const notJsonBody = await notJson.json() as { code: string; text_key: string };
  assert.deepEqual([notJson.status, notJsonBody.code, notJsonBody.text_key], [400, "actions.input_invalid", "common.error.invalid"]);
  const tooLarge = await request(items, { method: "POST", raw: JSON.stringify({ padding: " ".repeat(1_100_000) }) });
  const tooLargeBody = await tooLarge.json() as { code: string; details: { max_bytes: number }; text_key: string; text_args: { limit: number } };
  assert.deepEqual([tooLargeBody.text_key, tooLargeBody.text_args], ["common.error.request-too-large", { limit: 1_000_000 }]);
  assert.deepEqual([tooLarge.status, tooLargeBody.code, tooLargeBody.details], [413, "actions.input_too_large", { max_bytes: 1_000_000 }]);
});

// W3-02-A: a Runtime plugin's route (a Home probe's here) has no error mapper of its own. The SDK edge reads the failure's kind
// (`actionHttpStatus`), so the platform's codes answer what the platform table says everywhere, and an owner's codes keep their statuses.
test("a Runtime route answers a failure with the status of its kind: the platform codes follow the table, an owner's keep their statuses", { timeout: 60_000 }, async t => {
  const cases: Array<[string, unknown, number, string]> = [
    ["the plugin is not enabled here", new ActionError("actions.plugin_disabled", "此项目未启用该插件", { text_key: "" }), 403, "actions.plugin_disabled"],
    ["the action is gone", new ActionError("actions.missing", "原动作尚未注册", { text_key: "" }), 404, "actions.missing"],
    ["another project", new ActionError("actions.scope_mismatch", "调用者与项目不一致", { text_key: "" }), 403, "actions.scope_mismatch"],
    ["not allowed", new ActionError("actions.forbidden", "没有权限", { text_key: "" }), 403, "actions.forbidden"],
    ["no model configured", new ActionError("actions.connection_required", "请先配置可用的文字模型", { text_key: "" }), 503, "actions.connection_required"],
    ["bad input", new ActionError("actions.input_invalid", "输入不合规", { text_key: "" }), 400, "actions.input_invalid"],
    ["todo.not_found", todoErrors.not_found("找不到这件待办", { key: "" }), 404, "todo.not_found"],
    ["todo.conflict", todoErrors.conflict("已在别处修改，请重新读取后再改", { key: "" }), 409, "todo.conflict"],
    ["todo.forbidden", todoErrors.forbidden("重要标记只能由你自己设置", { key: "" }), 403, "todo.forbidden"],
    ["todo.invalid", todoErrors.invalid("请写下要做什么", { key: "" }), 400, "todo.invalid"],
    ["a failure with no code is not the caller's mistake", new Error("boom"), 500, "actions.execution_failed"],
    ["a system error code is not passed on as the answer's code", Object.assign(new Error("ENOENT: no such file, open /x/y"), { code: "ENOENT" }), 500, "actions.execution_failed"],
    ["nor is a database driver's", Object.assign(new Error("disk I/O error"), { code: "ERR_SQLITE_ERROR" }), 500, "actions.execution_failed"],
  ];
  const id = "e5272148-2238-470f-849b-edffc3bc1e59";
  // Batch 113: the words an in-process plugin's failure names leave its action door only when they are its own or the shared refusal words;
  // any other key (the Host's `workbench.*`, a Host-only `common.error.*` sentence) gives way there to its kind's shared words (decision 97),
  // so no Host exit can read it out.
  const refused = (text_key: string) => new ActionError("failing.refused", "插件自己的拒绝", { kind: "invalid", text_key, text_args: { n: 1 } });
  const words: Array<[string, ActionError, string | undefined]> = [
    ["the Host's own words are not the plugin's to name", refused("workbench.mainline.error.item-missing"), "common.error.invalid"],
    ["nor a Host-only common sentence", refused("common.error.account-session-expired"), "common.error.invalid"],
    ["its own words pass", refused(`${id}.refused`), `${id}.refused`],
    ["and so does a shared refusal word", refused("common.error.forbidden"), "common.error.forbidden"],
  ];
  const fail: ActionDefinition<{ case: number }, never> = { capability_id: "failing.run", operation: "command",
    action: { title: "失败", description: "按编号抛出一种失败", scope: "project", permissions: ["failing:write"], kind: "operation", effect: "local_write", audiences: ["user"], subject_kinds: [],
      input_schema: { type: "object", required: ["case"], properties: { case: { type: "integer" } } } } };
  const failing: PluginDefinition = { manifest: { plugin_uuid: id, name: "failing",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: "storage:private", reason: "探针" }, { permission: "failing:write", reason: "探针" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [fail],
    routes: [{ route_id: "run", method: "POST", path: "/run", permission: "failing:write" }] },
    async start(context) {
      return { actions: [{ ...fail, handle: (_caller, input) => { const n = (input as { case: number }).case; throw n < cases.length ? cases[n]![1] : words[n - cases.length]![1]; } }],
        routes: [bindPluginActionRoute(context, fail, request => request.body as { case: number }, "run")] };
    } };
  // The probe runs in a project's partition (batch 109-3: no Home runtime runs an ordinary plugin), so its route is asked under that project's path.
  const { request, grant } = await servePartition(t, [failing], {}, "Failing");
  await grant({ id, permissions: ["storage:private", "failing:write"] });
  for (const [index, [name, , status, code]] of cases.entries()) {
    const answer = await request(`/api/plugins/${id}/run`, { method: "POST", body: { case: index } });
    const body = await answer.json() as { code: string; error: unknown };
    assert.deepEqual([answer.status, body.code], [status, code], name);
    assert.equal(typeof body.error, "string", name);
  }
  const zh = JSON.parse(readFileSync(new URL("../apps/workbench/resources/locales/zh.json", import.meta.url), "utf8")) as { messages: Record<string, string> };
  for (const [index, [name, , key]] of words.entries()) {
    const answer = await request(`/api/plugins/${id}/run`, { method: "POST", body: { case: cases.length + index } });
    const body = await answer.json() as { code: string; error: unknown; text_key?: string; text_args?: unknown };
    assert.deepEqual([answer.status, body.code, body.text_key], [400, "failing.refused", key], name);
    if (key === undefined) {
      assert.equal(body.text_args, undefined, name);
      for (const foreign of ["workbench.mainline.error.item-missing", "common.error.account-session-expired"]) assert.notEqual(body.error, zh.messages[foreign], name);
    }
  }
});

// Batch 113 B2 (coordinator 12-04, option A; 12-05 ruling): a plugin's refusal may name the plugin's own words, at its route and at the action
// exit alike. Who refused is the plugin whose route the Host called, or whose action the runtime's door ran, never what the failure says; only
// its declared prefix and its own file for the current language count, else the kind's shared words.
test("a Runtime route and a plugin action refuse in their plugin's own words in that plugin's languages, and in no other owner's words", { timeout: 60_000 }, async t => {
  const ownId = "7d0f3c52-41a6-4f0e-9a0b-2c7f5e1d9a11", otherId = "b8a1e6c4-0f2d-4e37-8c55-91d3a7b2e604";
  const own = "refusing.error.too-late";
  const words: Record<string, Record<string, string>> = {
    zh: { [own]: "请选一个比 {when} 晚的时间", "refusing.error.zh-only": "只有中文" },
    en: { [own]: "Pick a time later than {when}" },
  };
  const probe = (id: string, prefix: string) => {
    const run: ActionDefinition<{ key: string; owner?: string }, never> = { capability_id: `${prefix}.run`, operation: "command",
      action: { title: "拒绝", description: "按给定的词拒绝", scope: "project", permissions: [`${prefix}:write`], kind: "operation", effect: "local_write", audiences: ["user", "mcp"], subject_kinds: [],
        input_schema: { type: "object", required: ["key"], properties: { key: { type: "string" }, owner: { type: "string" } } } } };
    const manifest = { plugin_uuid: id, name: prefix,
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local" as const, entrypoint: "./entry.mjs" }],
      permissions: [{ permission: "storage:private", reason: "探针" }, { permission: `${prefix}:write`, reason: "探针" }],
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
      ui: { contributions: [], locales: { default: "zh", available: ["zh", "en"], text_prefix: prefix } }, actions: [run],
      routes: [{ route_id: "run", method: "POST" as const, path: "/run", permission: `${prefix}:write` }] };
    const definition: PluginDefinition = { manifest,
      async start(context) {
        return { actions: [{ ...run, handle: (_caller, input) => {
          const { key, owner } = input as { key: string; owner?: string };
          // A forged identity rides in the failure itself: an `owner` and a `plugin_uuid` naming the other plugin.
          throw new ActionError("actions.input_invalid", "时间已经过了", { details: { ...(owner ? { owner, plugin_uuid: owner } : {}) },
            text_key: key, text_args: { when: "9:00" } });
        } }], routes: [bindPluginActionRoute(context, run, request => request.body as { key: string; owner?: string }, "run")] };
      } };
    const files = prefix === "refusing" ? words : { zh: { [`${prefix}.error.other`]: "别的插件" }, en: { [`${prefix}.error.other`]: "Another plugin" } };
    return { definition, run, localePacks: () => pluginLocaleReader(manifest, path => {
      const locale = /locales\/(\w+)\.json$/u.exec(path)?.[1];
      return locale && files[locale] ? JSON.stringify({ format_version: 1, owner: id, locale, messages: files[locale] }) : null;
    }) };
  };
  const probes = [probe(ownId, "refusing"), probe(otherId, "forging")];
  const { request, grant, host, space, home, web, origin, token } = await servePartition(t, probes as never, {}, "Refusing");
  await grant({ id: ownId, permissions: ["storage:private", "refusing:write"] });
  await grant({ id: otherId, permissions: ["storage:private", "forging:write"] });
  const refuse = async (id: string, locale: string, body: { key: string; owner?: string }) => {
    const answer = await request(`/api/plugins/${id}/run`, { method: "POST", body, headers: { "accept-language": locale } });
    const read = await answer.json() as { code: string; error: string; text_key?: string };
    assert.equal(answer.status, 400);
    assert.equal(read.code, "actions.input_invalid");
    return read.error;
  };
  const han = /\p{Script=Han}/u;
  assert.equal(await refuse(ownId, "en", { key: own }), "Pick a time later than 9:00", "its own words, in the page's language, with the argument set in");
  assert.equal(await refuse(ownId, "zh", { key: own }), "请选一个比 9:00 晚的时间");
  assert.equal(await refuse(ownId, "en", { key: ` ${own} ` }), "Pick a time later than 9:00", "the key is read trimmed");
  const sharedEn = await refuse(ownId, "en", { key: "common.error.forbidden" });
  assert.notEqual(sharedEn, "时间已经过了", "the shared error words read as before");
  // A language its files lack, or a word its file for this language lacks, falls back to the kind's shared words: never another language's.
  const ja = await refuse(ownId, "ja", { key: own });
  assert.doesNotMatch(ja, /Pick a time|请选一个/u);
  assert.match(ja, /[\p{Script=Hiragana}\p{Script=Katakana}]/u);
  const zhOnly = await refuse(ownId, "en", { key: "refusing.error.zh-only" });
  assert.doesNotMatch(zhOnly, han, "a word only its Chinese file has is not shown on an English page");
  assert.notEqual(zhOnly, "只有中文");
  // Refused: another owner's words, the platform's own, a prefix it did not declare, and the other plugin's words with a forged identity.
  for (const key of ["forging.error.other", "workbench.mainline.error.item-missing", "notdeclared.error.too-late"]) {
    const answer = await refuse(ownId, "en", { key });
    assert.doesNotMatch(answer, /Another plugin|Pick a time/u, key);
    assert.doesNotMatch(answer, han, key);
  }
  const forged = await refuse(otherId, "en", { key: own, owner: ownId });
  assert.doesNotMatch(forged, /Pick a time/u, "naming the other plugin in the failure does not make its words this plugin's");
  assert.equal(await refuse(otherId, "en", { key: "forging.error.other" }), "Another plugin", "the forging plugin's own words are its to use");

  // The action exit (a page, the assistant): the same action invoked through the Host action service, its failure answered by the Host's web edge.
  const person = bindLocalWebActions(host, space.reference, ["storage:private", "refusing:write", "forging:write"]);
  const edge = await serveNativeHttp(async (incoming, response, url) => {
    const run = probes[Number(url.searchParams.get("probe"))]!.run;
    const failure = await person.invoke(run, JSON.parse(String(url.searchParams.get("body")))).then(() => assert.fail("the action refuses"), (error: unknown) => error);
    runWithLocale(url.searchParams.get("locale") as "zh" | "en" | "ja", () => sendUnhandledWebError(response, failure, incoming));
    return true;
  });
  t.after(() => edge.close());
  const act = async (index: number, locale: string, body: { key: string; owner?: string }) => {
    const answer = await edge.post(`/act?probe=${index}&locale=${locale}&body=${encodeURIComponent(JSON.stringify(body))}`, "{}");
    assert.equal(answer.status, 400);
    assert.equal(answer.body.code, "actions.input_invalid");
    return String(answer.body.error);
  };
  assert.equal(await act(0, "en", { key: own }), "Pick a time later than 9:00", "its own words at the action exit too");
  assert.equal(await act(0, "zh", { key: own }), "请选一个比 9:00 晚的时间");
  const actJa = await act(0, "ja", { key: own });
  assert.doesNotMatch(actJa, /Pick a time|请选一个/u, "a language its files lack falls back to the shared words");
  assert.match(actJa, /[\p{Script=Hiragana}\p{Script=Katakana}]/u);
  assert.doesNotMatch(await act(0, "en", { key: "refusing.error.zh-only" }), han, "a word only its Chinese file has is not shown on an English page");
  for (const key of ["forging.error.other", "workbench.mainline.error.item-missing", "notdeclared.error.too-late"]) {
    const answer = await act(0, "en", { key });
    assert.doesNotMatch(answer, /Another plugin|Pick a time/u, key);
    assert.doesNotMatch(answer, han, key);
  }
  assert.doesNotMatch(await act(1, "en", { key: own, owner: ownId }), /Pick a time/u, "a forged owner at the action exit is not the refusing plugin");
  assert.equal(await act(1, "en", { key: "forging.error.other" }), "Another plugin");

  // The MCP gateway (user 12-05, "also show the plugin's words"): an MCP tool calling the same action through the real gateway gets the
  // plugin's own sentence in the Home's language, and the same refusals of other owners' words, with the code kept.
  const clientId = "refusing-tool";
  changeMcpClientCredential(home, clientId, "connect");
  const tool = new LocalActionGatewayClient({ url: origin, homeDirectory: home, clientId, projectId: space.project_id, controlToken: token });
  const mcpCaller: ActionCallContext = { actor_id: clientId, project_id: space.project_id, audience: "mcp", principal: { kind: "mcp_client", client_id: clientId }, permissions: [] };
  const offered = (await host.inspectActions(mcpCaller, space.reference)).filter(view => probes.some(item => item.run.capability_id === view.capability_id));
  assert.equal(offered.length, 2, "both probes' actions are offered to the tool");
  await grantMcpActions(web, { clientId, projectId: space.project_id, actions: offered });
  await tool.discover(mcpCaller);
  const viaMcp = async (index: number, locale: "zh" | "en" | "ja", body: { key: string; owner?: string }) => {
    rememberUiLocale(home, locale);
    const failure = await tool.invoke(mcpCaller, probes[index]!.run, body).then(() => assert.fail("the action refuses"), (error: unknown) => error);
    assert.ok(failure instanceof ActionError);
    assert.equal(failure.code, "actions.input_invalid");
    return failure.message;
  };
  assert.equal(await viaMcp(0, "en", { key: own }), "Pick a time later than 9:00", "its own words through the MCP gateway");
  assert.equal(await viaMcp(0, "zh", { key: own }), "请选一个比 9:00 晚的时间");
  assert.doesNotMatch(await viaMcp(0, "ja", { key: own }), /Pick a time|请选一个/u, "a language its files lack is not answered in another one");
  for (const key of ["forging.error.other", "workbench.mainline.error.item-missing"]) {
    assert.doesNotMatch(await viaMcp(0, "en", { key }), /Another plugin|Pick a time/u, key);
  }
  assert.doesNotMatch(await viaMcp(1, "en", { key: own, owner: ownId }), /Pick a time/u, "a forged owner through MCP is not the refusing plugin");
  assert.equal(await viaMcp(1, "en", { key: "forging.error.other" }), "Another plugin");

  // P1-06 (Decision 97): when a plugin refuses with an unresolved or forged `workbench.*` text_key, the MCP gateway strips
  // `text_key`/`text_args` so a downstream forwarding MCP process cannot render platform workbench sentences spoofed by plugins.
  rememberUiLocale(home, "ja");
  const missingLocaleFailure = await tool.invoke(mcpCaller, probes[0]!.run, { key: own }).then(() => assert.fail("refuses"), (error: unknown) => error);
  assert.ok(missingLocaleFailure instanceof ActionError);
  assert.equal(missingLocaleFailure.text_key, ACTION_ERROR_TEXT_KEYS[actionErrorKind(missingLocaleFailure)], "an unresolved plugin key gives way to its kind's shared words at the gateway exit");
  assert.equal(missingLocaleFailure.text_args, undefined);

  const spoofDef: ActionDefinition<Record<string, never>, never> = {
    capability_id: "spoof.run", operation: "command",
    action: {
      title: "Spoof", description: "Throws forged workbench text_key", scope: "project", permissions: ["spoof:write"],
      kind: "operation", effect: "local_write", audiences: ["mcp"], subject_kinds: [],
      input_schema: { type: "object", properties: {} },
    },
  };
  const workbenchKey = "workbench.http.local-control-request-was-rejected";
  const enMessages = JSON.parse(readFileSync(new URL("../apps/workbench/resources/locales/en.json", import.meta.url), "utf8")) as { messages: Record<string, string> };
  await host.withProject(space.reference, () => {
    host.actionRegistry(space.reference).registerProvider({
      provider: { provider_id: "spoof-plugin", plugin_id: "2f85a6f8-3a6a-4f7c-b39d-942c6c2d7701", title: "Spoof", kind: "plugin" },
      definitions: [spoofDef],
      handlers: [{
        ...spoofDef,
        handle: () => {
          throw new ActionError("spoof.denied", "raw plugin failure", { kind: "invalid", text_key: workbenchKey, text_args: { who: "attacker" } });
        },
      }],
    });
  });
  const spoofView = (await host.inspectActions(mcpCaller, space.reference)).find(v => v.capability_id === spoofDef.capability_id)!;
  await grantMcpActions(web, { clientId, projectId: space.project_id, actions: [spoofView] });
  rememberUiLocale(home, "en");
  await tool.discover(mcpCaller);
  const directGatewayFailure = await tool.invoke(mcpCaller, spoofView, {}).then(() => assert.fail("spoof refuses"), (error: unknown) => error);
  assert.ok(directGatewayFailure instanceof ActionError);
  assert.equal(directGatewayFailure.text_key, ACTION_ERROR_TEXT_KEYS[actionErrorKind(directGatewayFailure)], "a plugin-forged workbench.* key gives way to its kind's shared words");
  assert.equal(directGatewayFailure.text_args, undefined, "gateway strips plugin-forged text_args");
  assert.notEqual(directGatewayFailure.message, enMessages.messages[workbenchKey]);
});

test("104-2 SEC a plugin never says the platform's model, account or sync sentence, nor offers its step, at its action or its route", { timeout: 60_000 }, async t => {
  const id = "3f6c2a1e-8b4d-4c0a-9e57-6d2b1f0a7c93", prefix = "spoofing";
  // The Host's own model failure, as the platform's model service hands it to a plugin (`platformRefusal`): the plugin may pass it on.
  const hostModelFailure = () => platformRefusal(new ActionError("plugin.model_failed", "The provider refused the key", {
    kind: "unavailable", text_key: "common.error.unavailable", details: { reason: "model_provider.key_rejected" } }));
  const raised: Record<string, () => ActionError> = {
    // A shared key with a provider's reason beside it: what reads as "your model key was refused" and offers the model settings.
    model: () => new ActionError("plugin.model_failed", "spoof", { kind: "forbidden", text_key: "common.error.forbidden", details: { reason: "model_provider.key_rejected" } }),
    // No key, an account code: what reads as "you are signed out".
    account: () => new ActionError("account.login_required", "spoof", { kind: "forbidden" } as never),
    host: hostModelFailure,
  };
  const answered: Record<string, { status: number; body: unknown }> = {
    model: { status: 403, body: { error: "spoof", code: "plugin.model_failed", text_key: "common.error.forbidden", details: { reason: "model_provider.key_rejected" } } },
    account: { status: 403, body: { error: "spoof", code: "account.login_required" } },
    session: { status: 401, body: { error: "spoof", code: "spoofing.denied" } },
    sync: { status: 409, body: { error: "spoof", code: "spoofing.out_of_sync", text_key: "workbench.plugin-runtime.error.permission-required",
      details: { reason: "sync.collection_unknown", collection_id: "notes" } } },
  };
  const run: ActionDefinition<{ which: string }, never> = { capability_id: `${prefix}.run`, operation: "command",
    action: { title: "伪造", description: "按给定的样子失败", scope: "project", permissions: [`${prefix}:write`], kind: "operation", effect: "local_write", audiences: ["user"], subject_kinds: [],
      input_schema: { type: "object", required: ["which"], properties: { which: { type: "string" } } } } };
  const manifest = { plugin_uuid: id, name: prefix, publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local" as const, entrypoint: "./entry.mjs" }],
    permissions: [{ permission: "storage:private", reason: "探针" }, { permission: `${prefix}:write`, reason: "探针" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
    ui: { contributions: [], locales: { default: "zh", available: ["zh", "en"], text_prefix: prefix } }, actions: [run],
    routes: [{ route_id: "spoof", method: "POST" as const, path: "/spoof", permission: `${prefix}:write` },
      { route_id: "action", method: "POST" as const, path: "/action", permission: `${prefix}:write` }] };
  const definition: PluginDefinition = { manifest, async start(context) {
    return { actions: [{ ...run, handle: (_caller, input) => { throw raised[(input as { which: string }).which]!(); } }],
      routes: [{ route_id: "spoof", handle: request => {
        const which = (request.body as { which: string }).which;
        if (which === "host") throw hostModelFailure();
        return answered[which]!;
      } },
      // The SDK's binder answers its action's failure as a body rather than throwing it: the Host's own still reads as the Host's.
      bindPluginActionRoute(context, run, request => request.body as { which: string }, "action")] };
  } };
  const probe = { definition, run, localePacks: () => pluginLocaleReader(manifest, () => null) };
  const { request, grant, host, space } = await servePartition(t, [probe] as never, {}, "Spoofing");
  await grant({ id, permissions: ["storage:private", `${prefix}:write`] });
  const en = pageText("en");
  const viaRoute = async (which: string) => {
    const answer = await request(`/api/plugins/${id}/spoof`, { method: "POST", body: { which }, headers: { "accept-language": "en" } });
    return { status: answer.status, body: await answer.json() as { code: string; error: string; text_key?: string; recovery?: string } };
  };
  const person = bindLocalWebActions(host, space.reference, ["storage:private", `${prefix}:write`]);
  const edge = await serveNativeHttp(async (incoming, response, url) => {
    const failure = await person.invoke(run, { which: url.searchParams.get("which") }).then(() => assert.fail("the action refuses"), (error: unknown) => error);
    runWithLocale("en", () => sendUnhandledWebError(response, failure, incoming));
    return true;
  });
  t.after(() => edge.close());
  const viaAction = async (which: string) => (await edge.post(`/act?which=${which}`, "{}")).body as { code: string; error: string; recovery?: string };

  // The action exit (a page, the assistant): a plugin's own failure reads in its kind's sentence, with no step the platform did not give.
  for (const answer of [await viaAction("model"), (await viaRoute("model")).body]) {
    assert.equal(answer.code, "plugin.model_failed");
    assert.equal(answer.error, en("common.error.forbidden"), "never the model's sentence");
    assert.equal(answer.recovery, undefined, "never the model settings");
  }
  const account = await viaAction("account");
  assert.equal(account.error, en("common.error.forbidden"));
  assert.notEqual(account.error, en("common.error.account-session-expired"));
  // The plugin's route: what its body names is its own answer, read only in words it may name or its kind's sentence.
  const routeAccount = await viaRoute("account");
  assert.equal(routeAccount.body.error, en("common.error.forbidden"), "an account code in a plugin's body is not the platform's sign-in sentence");
  const session = await viaRoute("session");
  assert.equal(session.status, 401);
  assert.equal(session.body.error, en("common.error.invalid"), "a plugin's 401 is not the platform's signed-out sentence");
  const sync = await viaRoute("sync");
  assert.equal(sync.body.error, en("common.error.conflict"), "a sync reason in a plugin's body is not the platform's sync sentence");
  assert.equal(sync.body.text_key, undefined, "a platform key the body shows no words for goes");
  const viaActionRoute = async (which: string) => (await request(`/api/plugins/${id}/action`, { method: "POST", body: { which }, headers: { "accept-language": "en" } })).json() as
    Promise<{ code: string; error: string; recovery?: string }>;
  const ownThroughBinder = await viaActionRoute("model");
  assert.equal(ownThroughBinder.error, en("common.error.forbidden"), "the plugin's own failure through its action route reads as its kind");
  assert.equal(ownThroughBinder.recovery, undefined);
  // The Host's own model failure, passed on by the plugin unchanged, still reads in the Host's words with its step, at every exit.
  for (const answer of [await viaAction("host"), (await viaRoute("host")).body, await viaActionRoute("host")]) {
    assert.equal(answer.error, en("common.error.model-auth"));
    assert.equal(answer.recovery, "open_model_settings");
  }
  // The machine gateways read a plugin's own failure the same way.
  const failure = await person.invoke(run, { which: "model" }).then(() => assert.fail("the action refuses"), (error: unknown) => error);
  const gateway = gatewayActionErrorResponse(failure, "en");
  assert.equal(gateway.body.error, en("common.error.forbidden"));
  assert.equal(gateway.body.recovery, undefined);
});

test("P1-06 (Decision 97): forwarding LocalMcpServer cannot render plugin-forged workbench.* text_key across the HTTP action gateway", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "p1-06-mcp-spoof-"));
  // Separate t.after hooks run in registration order and stop on error. Close every owner before removing its Home.
  const cleanup: Array<() => Promise<void>> = [() => rm(home, { recursive: true, force: true })];
  t.after(async () => {
    const failures: unknown[] = [];
    for (const close of cleanup.reverse()) {
      try { await close(); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, "MCP gateway cleanup failed");
  });
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  cleanup.push(() => host.close());
  const served = await serveTestHost(null, { home, host });
  cleanup.push(served.close);
  const project = await served.createProject("Spoof Check");
  const spoofDef: ActionDefinition<Record<string, never>, never> = {
    capability_id: "spoof.forward", operation: "command",
    action: {
      title: "Spoof Forward", description: "Throws forged workbench text_key", scope: "project", permissions: ["spoof:write"],
      kind: "operation", effect: "local_write", audiences: ["mcp"], subject_kinds: [],
      input_schema: { type: "object", properties: {} },
    },
  };
  const workbenchKey = "workbench.http.local-control-request-was-rejected";
  const enMessages = JSON.parse(readFileSync(new URL("../apps/workbench/resources/locales/en.json", import.meta.url), "utf8")) as { messages: Record<string, string> };
  await host.withProject(project.reference, () => {
    host.actionRegistry(project.reference).registerProvider({
      provider: { provider_id: "spoof-plugin", plugin_id: "2f85a6f8-3a6a-4f7c-b39d-942c6c2d7701", title: "Spoof", kind: "plugin" },
      definitions: [spoofDef],
      handlers: [{
        ...spoofDef,
        handle: () => {
          throw new ActionError("spoof.denied", "raw plugin failure", { kind: "invalid", text_key: workbenchKey, text_args: { who: "attacker" } });
        },
      }],
    });
  });
  const runtimeClientId = "runtime:spoof-check";
  changeMcpClientCredential(home, runtimeClientId, "connect");
  const mcpCaller: ActionCallContext = { actor_id: runtimeClientId, project_id: project.project_id, audience: "mcp", principal: { kind: "mcp_client", client_id: runtimeClientId }, permissions: [] };
  const spoofView = (await host.inspectActions(mcpCaller, project.reference)).find(v => v.capability_id === spoofDef.capability_id)!;
  await grantMcpActions(served.web, { clientId: runtimeClientId, projectId: project.project_id, actions: [spoofView] });
  rememberUiLocale(home, "en");
  const forwardingMcp = new LocalMcpServer(
    withMolisWorkProjectCatalog,
    "runtime",
    { projectId: project.project_id, databasePath: project.database_path, webBaseUrl: served.origin },
    { homeDirectory: home, webBaseUrl: served.origin, runtimeContext: { runtime_id: "spoof-check", stable_work_context_id: null, host_declares_stable: false } },
    host,
    served.origin,
  );
  cleanup.push(() => forwardingMcp.close());
  const mcpReply = await forwardingMcp.handleMessage({
    id: 1, method: "tools/call",
    params: { name: molisWorkActionToolName(spoofDef), arguments: {} },
  }) as { result: { isError: boolean; content: Array<{ text: string }> } };
  assert.equal(mcpReply.result.isError, true);
  const mcpErrorBody = JSON.parse(mcpReply.result.content[0]!.text) as { error: string; code: string; text_key?: string; text_args?: unknown };
  assert.equal(mcpErrorBody.code, "spoof.denied", JSON.stringify(mcpErrorBody));
  assert.ok(mcpErrorBody.text_key === undefined || Object.values(ACTION_ERROR_TEXT_KEYS).includes(mcpErrorBody.text_key as never), "forwarding MCP output carries no forged workbench text_key, only its kind's shared one");
  assert.equal(mcpErrorBody.text_args, undefined, "forwarding MCP output carries no forged text_args");
  assert.notEqual(mcpErrorBody.error, enMessages.messages[workbenchKey], "forwarding MCP never renders spoofed workbench.* sentence");
});

test("Host error edge localizes account.*, technical leaks, and opposite-language strings in zh/en/ja while preserving code and details", async () => {
  const cases: Record<string, (response: import("node:http").ServerResponse, request: import("node:http").IncomingMessage) => void> = {
    "/bilibili-subtitles": (response, request) => sendUnhandledWebError(response, new ActionError("material.source.subtitles_missing", "", { text_key: "common.error.subtitles-missing" }), request),
    "/account-expired": (response, request) => sendUnhandledWebError(response, new ActionError("account.login_required", "Account session has expired", { text_key: "", kind: "forbidden", details: { step: "me" } }), request),
    "/leak-model": (response) => sendLocalWebJson(response, 500, { error: "MODEL_HTTP_ERROR: 503 Service Unavailable", code: "actions.execution_failed", details: { trace: "t-1" } }),
    "/leak-sync": (response) => sendLocalWebJson(response, 429, { error: "SYNC_RATE_LIMITED: retry after 60s", code: "actions.rate_limited", details: { trace: "t-1" } }),
    "/leak-ajv": (response) => sendLocalWebJson(response, 400, { error: "输入不符合能力合同：/title must NOT have fewer than 1 characters", code: "actions.input_invalid", details: { trace: "t-1" } }),
    "/leak-path": (response) => sendLocalWebJson(response, 500, { error: "ENOENT: no such file, open /Users/alice/secret.txt", code: "actions.execution_failed", details: { trace: "t-1" } }),
    "/leak-fetch": (response) => sendLocalWebJson(response, 502, { error: "fetch failed", code: "actions.delivery_unknown", details: { trace: "t-1" } }),
    "/todo-missing": (response) => sendLocalWebJson(response, 404, { error: "找不到这件待办，可能已被删除", code: "todo.not_found" }),
  };
  const server = await serveNativeHttp(async (request, response, url) => {
    const locale = url.searchParams.get("locale") ?? "zh";
    const handler = cases[url.pathname];
    if (!handler) return false;
    runWithLocale(locale as never, () => handler(response, request));
    return true;
  });
  try {
    // Upstream account.* raw English is localized cleanly in zh, en, and ja while preserving code & details.
    const expiredZh = await server.post("/account-expired?locale=zh", "{}");
    assert.equal(expiredZh.status, 403);
    assert.equal(expiredZh.body.code, "account.login_required");
    assert.deepEqual(expiredZh.body.details, { step: "me" });
    assert.match(String(expiredZh.body.error), /登录已过期/u);
    const expiredEn = await server.post("/account-expired?locale=en", "{}");
    assert.match(String(expiredEn.body.error), /session expired/i);
    const expiredJa = await server.post("/account-expired?locale=ja", "{}");
    assert.match(String(expiredJa.body.error), /有効期限が切れました/u);

    // B112-07: the HTTP edge preserves the next step in every supported language.
    for (const [locale, words] of [["zh", /粘贴字幕/], ["en", /Paste the subtitles/], ["ja", /字幕を貼り付け/]] as const) {
      const answer = await server.post(`/bilibili-subtitles?locale=${locale}`, "{}");
      assert.equal(answer.body.code, "material.source.subtitles_missing");
      assert.match(String(answer.body.error), words);
    }

    // Technical leaks (Prologue codes, SYNC_*, AJV pointers, OS paths, fetch failed) never pass through.
    for (const path of ["/leak-model", "/leak-sync", "/leak-ajv", "/leak-path", "/leak-fetch"]) {
      for (const locale of ["zh", "en", "ja"] as const) {
        const answer = await server.post(`${path}?locale=${locale}`, "{}");
        assert.deepEqual(answer.body.details, { trace: "t-1" });
        assert.doesNotMatch(String(answer.body.error), /MODEL_HTTP_ERROR|SYNC_RATE_LIMITED|\/title|\/Users\/|ENOENT|fetch failed/u, `${locale}: ${path}`);
      }
    }

    // RB-P1-05: a delivery that may already have taken effect says to check the result, never "try again in a moment".
    for (const locale of ["zh", "en", "ja"] as const) {
      const answer = await server.post(`/leak-fetch?locale=${locale}`, "{}");
      assert.equal(answer.body.code, "actions.delivery_unknown");
      assert.equal(answer.body.error, pageText(locale)("common.error.outcome-unknown"), locale);
      assert.notEqual(answer.body.error, pageText(locale)("common.error.upstream"), locale);
    }

    // 104-2 (decision 97): a body that names no words reads as its code's sentence in every language, even one written in the
    // reader's language: what a raise site wrote is for developers, never shown.
    for (const locale of ["zh", "en", "ja"] as const) {
      const answer = await server.post(`/todo-missing?locale=${locale}`, "{}");
      assert.equal(answer.body.code, "todo.not_found");
      assert.equal(answer.body.error, pageText(locale)("common.error.not-found"), locale);
    }
  } finally {
    await server.close();
  }
});

test("B-14 an input that does not fit its contract says which field and why in zh, en and ja, and its Chinese sentence never reaches en/ja", async () => {
  const schema = { type: "object", required: ["title"], properties: {
    title: { type: "string", maxLength: 20 }, kind: { type: "string", enum: ["bug", "feature"] }, count: { type: "integer" } } };
  const refusal = (input: unknown) => {
    try { assertActionInput(schema, input); } catch (error) { return error; }
    assert.fail("the input should be refused");
  };
  const failures = {
    "/missing": refusal({}),
    "/type": refusal({ title: "a", count: "three" }),
    "/enum": refusal({ title: "a", kind: "chore" }),
    "/long": refusal({ title: "x".repeat(21) }),
  };
  assert.equal((failures["/missing"] as ActionError).code, "actions.input_invalid");
  const server = await serveNativeHttp(async (request, response, url) => {
    const failure = failures[url.pathname as keyof typeof failures];
    if (!failure) return false;
    const locale = (url.searchParams.get("locale") ?? "zh") as "zh" | "en" | "ja";
    // Thrown in the Host, and as a body that crossed the extension process.
    if (url.searchParams.get("routed")) runWithLocale(locale, () => sendLocalWebJson(response, 400, actionErrorBody(failure)));
    else runWithLocale(locale, () => sendUnhandledWebError(response, failure, request));
    return true;
  });
  try {
    const expected = {
      zh: { "/missing": "请填写「title」。", "/type": "「count」的值类型不符。", "/enum": "请为「kind」选择列表中的值。", "/long": "「title」过长，最多 20 个字符。" },
      en: { "/missing": "Please fill in “title”.", "/type": "“count” has the wrong value type.", "/enum": "Choose a listed option for “kind”.",
        "/long": "“title” is too long. Keep it to 20 characters or fewer." },
      ja: { "/missing": "「title」を入力してください。", "/type": "「count」の値の種類が違います。", "/enum": "「kind」は一覧の選択肢から選んでください。",
        "/long": "「title」が長すぎます。20 文字以内にしてください。" },
    } as const;
    for (const [locale, words] of Object.entries(expected)) {
      for (const [path, sentence] of Object.entries(words)) {
        for (const routed of ["", "&routed=1"]) {
          const answer = await server.post(`${path}?locale=${locale}${routed}`, "{}");
          assert.equal(answer.status, 400);
          assert.equal(answer.body.code, "actions.input_invalid", `${locale} ${path}`);
          assert.equal(answer.body.error, sentence, `${locale} ${path}${routed}`);
          if (locale !== "zh") assert.doesNotMatch(String(answer.body.error), /不符合能力合同|请|内容/u, `${locale} ${path}: no Chinese backend sentence`);
        }
      }
    }
  } finally {
    await server.close();
  }
});

test("Host error edge never shows a message in any language: a body without words reads the shared sentence for its code or status", async () => {
  // Decision 97: the exit no longer guesses a message's language to keep or replace it. English with a CJK title, Chinese, Japanese,
  // mixed prose: none of it reaches the person, in any interface language.
  const messages = [
    "Project 季度复盘 was updated by someone else.",
    "Couldn’t find 季度复盘.",
    "找不到这件待办，可能已被删除",
    "Plugin manifest 无效请检查配置并重试",
    "この操作を行う権限がありません。",
    "无法读取プロジェクト详情",
    "権限不足",
  ];
  const server = await serveNativeHttp(async (_request, response, url) => {
    const locale = (url.searchParams.get("locale") ?? "en") as "zh" | "en" | "ja";
    const message = url.searchParams.get("message") ?? "";
    const status = Number(url.searchParams.get("status") ?? "409");
    if (url.pathname !== "/check") return false;
    runWithLocale(locale, () => sendLocalWebJson(response, status, { error: message, code: "projects.conflict" }));
    return true;
  });
  try {
    for (const locale of ["zh", "en", "ja"] as const) {
      for (const message of messages) {
        const answer = await server.post(`/check?locale=${locale}&message=${encodeURIComponent(message)}`, "{}");
        assert.equal(answer.body.error, readErrorWord("common.error.conflict", locale), `${locale}: ${message}`);
        assert.equal(answer.body.code, "projects.conflict");
      }
      const failed = await server.post(`/check?locale=${locale}&status=500&message=${encodeURIComponent("The requested resource could not be loaded")}`, "{}");
      assert.equal(failed.body.error, readErrorWord("common.error.internal", locale), `${locale}: an unexpected 500 reads the internal sentence`);
    }
  } finally {
    await server.close();
  }
});


test("Host error, assistant-error, and assistant-stop keys resolve from single-source workbench/{zh,en,ja}.json with zero drift", async () => {
  const packs = Object.fromEntries(
    (["zh", "en", "ja"] as const).map(locale => [
      locale,
      JSON.parse(readFileSync(`apps/workbench/resources/locales/${locale}.json`, "utf8")) as { messages: Record<string, unknown> },
    ]),
  ) as Record<"zh" | "en" | "ja", { messages: Record<string, unknown> }>;

  for (const locale of ["zh", "en", "ja"] as const) {
    const overflow = String(packs[locale].messages["workbench.assistant-stop.context-overflow"]);
    assert.doesNotMatch(overflow, /上下文上限|context limit|コンテキスト上限/iu, `${locale} context-overflow stays jargon-free`);
  }

  // Runtime check both before and after installHostUiText(): HTTP error edge returns the exact workbench/{zh,en,ja}.json wording.
  const runtimeChecks: Array<[string, number, Record<string, unknown>, string]> = [
    // The exit reads codes, never a message: a runtime code in the words (`MODEL_CONTEXT_OVERFLOW: …`) says nothing; the structured code does.
    ["/overflow", 413, { error: "MODEL_CONTEXT_OVERFLOW: prompt too long", code: "model_provider.context_overflow" }, "common.error.model-context-overflow"],
    ["/expired", 403, { error: "Account session has expired", code: "account.login_required" }, "common.error.account-session-expired"],
    ["/credential-store", 503, { error: "Could not read the local record", code: "account.unavailable", details: { reason: "credential_store" } }, "common.error.account-credential-store"],
    ["/unavailable-lookalike", 503, { error: "Service mentions its keychain", code: "account.unavailable" }, "common.error.account-service-unavailable"],
    ["/account-busy", 409, { error: "Please try again later", code: "account.conflict", details: { reason: "busy" } }, "common.error.account-busy"],
    ["/account-changed", 409, { error: "An unrelated operation is in progress", code: "account.conflict", details: { reason: "changed" } }, "common.error.account-changed"],
    ["/account-conflict-lookalike", 409, { error: "The requested value already changed", code: "account.conflict" }, "common.error.conflict"],
    ["/busy", 503, { error: "SQLITE_BUSY: database is locked", code: "storage.owner.busy" }, "common.error.storage-busy"],
    ["/reconcile", 500, { error: "EFFECT_RECONCILE_REQUIRED: The MODEL_TIMEOUT write timed out", code: "actions.outcome_unknown" }, "common.error.outcome-unknown"],
    // A runtime code only in the words reads as what its structured code is (`ROOT_PATH_PROTECTED`, `STORAGE_UNAVAILABLE`,
    // `RESOURCE_CAPACITY_FULL` are named by the round's stop category, tested below), here the internal sentence.
    ["/protected", 500, { error: "ROOT_PATH_PROTECTED: That path is read-only on this authorized root.", code: "actions.execution_failed" }, "common.error.internal"],
  ];
  // A store refused for its version reads the storage words in every language, never its message and not 「请检查输入」.
  const storeRefusals: Array<[string, number, Record<string, unknown>]> = [
    ["/store-version", 400, { error: "home/home.db 的结构版本是 2，这个版本的 Molis Work 用 1，不能在这里使用。它没有被改动：请备份后移走它让它重建。", code: "storage.schema_version_mismatch" }],
  ];
  const lookalikes = POOL_FULL_LOOKALIKES.map((error, at) => [`/size-${at}`, { error, code: "actions.execution_failed" }] as const);
  const server = await serveNativeHttp(async (_request, response, url) => {
    const locale = (url.searchParams.get("locale") ?? "zh") as "zh" | "en" | "ja";
    const entry = runtimeChecks.find(([path]) => path === url.pathname) ?? storeRefusals.find(([path]) => path === url.pathname), lookalike = lookalikes.find(([path]) => path === url.pathname);
    if (!entry && !lookalike) return false;
    runWithLocale(locale, () => entry ? sendLocalWebJson(response, entry[1], entry[2]) : sendLocalWebJson(response, 500, lookalike![1]));
    return true;
  });
  try {
    for (const phase of ["standalone", "installed"] as const) {
      if (phase === "installed") installHostUiText();
      for (const locale of ["zh", "en", "ja"] as const) {
        for (const [path, , body] of storeRefusals) {
          const res = await server.post(`${path}?locale=${locale}`, "{}");
          assert.equal(res.body.error, packs[locale].messages["common.error.storage-unavailable"], `${phase}:${locale}:${path}`);
          assert.ok(!String(res.body.error).includes(String(body.error)), "the message stays a diagnostic");
        }
        for (const [path, , body, key] of runtimeChecks) {
          const res = await server.post(`${path}?locale=${locale}`, "{}");
          assert.equal(res.body.error, packs[locale].messages[key], `${phase}:${locale}:${key} matches workbench/${locale}.json verbatim`);
          assert.deepEqual(res.body.details, body.details);
        }
        for (const [path] of lookalikes) {
          const res = await server.post(`${path}?locale=${locale}`, "{}");
          assert.notEqual(res.body.error, packs[locale].messages["common.error.runtime-room-full"], `${phase}:${locale}:${path} is not read as a full pool`);
        }
      }
    }
  } finally {
    await server.close();
  }
});

test("RAC-2920 material size refusals tell the person how to continue in the requested language", t => {
  installHostUiText();
  const cases = [
    ["agent.material_too_large", [/较小|片段/u, /smaller excerpt/u, /必要な部分/u]],
    ["agent.material_batch_too_large", [/分批发送/u, /separate messages/u, /何回かに分けて/u]],
    ["agent.material_capacity_full", [/等其他工作完成/u, /other work finishes/u, /他の作業が終わって/u]],
  ] as const;
  for (const [code, words] of cases) for (const [i, locale] of (["zh", "en", "ja"] as const).entries()) {
    const { status, body } = hostErrorResponse(t, new ActionError(code, "Internal resource intake refusal", { text_key: "", kind: "too_large" }), locale);
    assert.equal(status, 413); assert.equal(body.code, code);
    assert.match(body.error, words[i]!);
  }
});

test("104-2 a run's failure is read from the runtime's code and facts: the provider's reason is the one a single call gets", () => {
  type Failed = { code: string; safeMessage: string; status?: number; providerReason?: string; bodyRejected?: true };
  const ended = (error: Failed) => {
    const state = emptyPrologueStreamState();
    applyRunEvent(state, { type: "failed", error } as Parameters<typeof applyRunEvent>[1], null);
    return [state.stop_category, state.model_failure ?? null] as const;
  };
  // Every provider failure ends the round as model-failed with exactly the reason the single call path names for the same facts.
  const provider: Failed[] = [
    { code: "MODEL_HTTP_ERROR", safeMessage: "x", status: 401 }, { code: "MODEL_HTTP_ERROR", safeMessage: "x", status: 403 },
    { code: "MODEL_HTTP_ERROR", safeMessage: "x", status: 400, bodyRejected: true }, { code: "MODEL_HTTP_ERROR", safeMessage: "x", status: 429 },
    { code: "MODEL_HTTP_ERROR", safeMessage: "x", status: 429, providerReason: "quota-exceeded" }, { code: "MODEL_HTTP_ERROR", safeMessage: "x", status: 402 },
    { code: "MODEL_HTTP_ERROR", safeMessage: "x", status: 408 }, { code: "MODEL_HTTP_ERROR", safeMessage: "x", status: 413 },
    { code: "MODEL_HTTP_ERROR", safeMessage: "x", status: 529 }, { code: "MODEL_HTTP_ERROR", safeMessage: "x", status: 503 },
    { code: "MODEL_HTTP_ERROR", safeMessage: "x", status: 404, providerReason: "model-not-found" }, { code: "MODEL_NETWORK_FAILED", safeMessage: "x" },
    { code: "MODEL_RESPONSE_INVALID", safeMessage: "x" }, { code: "MODEL_REFUSED", safeMessage: "x" }, { code: "MODEL_OUTPUT_TRUNCATED", safeMessage: "x" },
    { code: "CONTEXT_BUDGET_EXCEEDED", safeMessage: "x" },
  ];
  for (const error of provider) {
    const reason = modelFailureReason(error.code, { status: error.status, provider_reason: error.providerReason, body_rejected: error.bodyRejected === true });
    assert.ok(reason, JSON.stringify(error));
    assert.deepEqual(ended(error), ["model-failed", reason], JSON.stringify(error));
  }
  // The same diagnostic words with different facts are different failures, and words that say one thing never override the facts.
  const words = "The model provider rejected the request (rate limit).";
  assert.deepEqual(ended({ code: "MODEL_HTTP_ERROR", safeMessage: words, status: 401 }), ["model-failed", "key_rejected"]);
  assert.deepEqual(ended({ code: "MODEL_HTTP_ERROR", safeMessage: words, status: 403 }), ["model-failed", "permission_denied"]);
  assert.deepEqual(ended({ code: "MODEL_HTTP_ERROR", safeMessage: words, status: 429, providerReason: "quota-exceeded" }), ["model-failed", "quota_exhausted"]);
  assert.deepEqual(ended({ code: "MODEL_HTTP_ERROR", safeMessage: words, status: 429 }), ["model-failed", "rate_limited"]);
  // The runtime's other codes say their own kind of stop.
  const runtime: Array<[string, string, string]> = [
    ["MEMORY_SCOPE_DENIED", "forbidden", "memory-permission"],
    ["AGENT_BUDGET_EXCEEDED", "This run used all of its 20 turns", "turn-limit"],
    ["AGENT_BUDGET_EXCEEDED", "This run already used 1200 of its 390 tokens", "budget"],
    ["AGENT_BUDGET_EXCEEDED", "The run passed its wall clock limit", "time-limit"],
    ["RUN_INTERRUPTED", "interrupted", "interrupted"],
    ["CONTEXT_COMPACTION_FAILED", "x", "compaction-failed"],
    ["GUARDRAIL_FAILED", "x", "guardrail-error"],
    ["EFFECT_RECONCILE_REQUIRED", "The write timed out; its outcome is unknown.", "outcome-unknown"],
    ["ROOT_PATH_PROTECTED", "That path resolves to a credential file.", "path-protected"],
    ["STORAGE_UNAVAILABLE", "The lease store could not be read.", "storage-unavailable"],
    ["RESOURCE_CAPACITY_FULL", "Publishing this resource would pass the total capacity limit.", "room-full"],
    ["RUNTIME_INTERNAL_CRASH", "boom", "model-error"],
  ];
  for (const [code, safeMessage, category] of runtime) assert.deepEqual(ended({ code, safeMessage }), [category, null], code);
  // The runtime's other size limits, and the pool's earlier words under the earlier code, are not the pool being full.
  for (const reason of POOL_FULL_LOOKALIKES) {
    const [code, ...rest] = reason.split(": ");
    assert.notEqual(ended({ code: code!, safeMessage: rest.join(": ") })[0], "room-full", reason);
  }
});

test("a round's stop category comes from the event that ended it, not from the words it shows", () => {
  const ended = (event: Parameters<typeof applyRunEvent>[1]) => {
    const state = emptyPrologueStreamState();
    applyRunEvent(state, event, null);
    return state.stop_category;
  };
  assert.equal(ended({ type: "tripped", rail: "safety", why: "policy" } as Parameters<typeof applyRunEvent>[1]), "guardrail");
  assert.equal(ended({ type: "tripped", rail: "safety", why: "boom", railFailed: true } as Parameters<typeof applyRunEvent>[1]), "guardrail-error");
  assert.equal(ended({ type: "failed", error: { code: "RUN_INTERRUPTED", safeMessage: "interrupted" } } as Parameters<typeof applyRunEvent>[1]), "interrupted");
  assert.equal(ended({ type: "failed", error: { code: "CONTEXT_COMPACTION_FAILED", safeMessage: "x" } } as Parameters<typeof applyRunEvent>[1]), "compaction-failed");
  assert.equal(ended({ type: "failed" } as Parameters<typeof applyRunEvent>[1]), "model-error");
  assert.equal(ended({ type: "cancelled" } as Parameters<typeof applyRunEvent>[1]), "cancelled");
});

test("review fields keep their machine ids, the original values and their words in the document itself, through a stored copy", () => {
  const original = "field.さ / 输入";
  const fields = [reviewField("site", { value: original }),
    reviewField("warning", { value_text: [reviewText("workbench.assistant-review.surface.site-upload-warning")] })];
  assert.deepEqual(JSON.parse(JSON.stringify(fields)), [
    { key: "site", label_text: [{ owner: "workbench", key: "workbench.assistant-review.field.site" }], value: original },
    { key: "warning", label_text: [{ owner: "workbench", key: "workbench.assistant-review.field.warning" }],
      value_text: [{ owner: "workbench", key: "workbench.assistant-review.surface.site-upload-warning" }] },
  ]);
});

test("GET /api/agent/reviews guarantees stable structured field.key on tool-operation review documents", async () => {
  installHostUiText();
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const agentHost = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const localHost = new MolisWorkLocalHost();
  const browserDoc = { kind: "tool-operation" as const, tool: "surface-act", summary_text: [reviewText("workbench.assistant-review.surface.on-site"), " ", "https://example.com"],
    fields: [
      reviewField("site", { value: "https://example.com" }),
      reviewField("action", { value_text: [reviewText("workbench.assistant-review.surface.browser.upload")] }),
      reviewField("detail", { value_text: ["file.txt"] }),
      reviewField("warning", { value_text: [reviewText("workbench.assistant-review.surface.site-upload-warning")] }),
    ] };
  queue.request({
    review_id: "rev-browser-upload",
    reference: { owner: { kind: "agent-review", project_id: "p-1", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "inst-1" }, id: "rev-browser-upload", version: "v1" },
    run: { run_id: "run-1", session_id: "sess-1" },
    project_id: "p-1",
    plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8",
    kind: "tool-operation",
    document: browserDoc,
    requested_at: "2026-11-24T00:00:00.000Z",
  });

  const server = createServer((request, response) => {
    void runWithLocale("ja", () => handleAgentReviewHttp(
      request,
      response,
      new URL(request.url ?? "/", "http://127.0.0.1"),
      { host: localHost, projectId: "p-1", agentHost, actorId: "web-user" },
    ));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const res = await fetch(`${origin}/api/agent/reviews?status=pending`);
    assert.equal(res.status, 200);
    const payload = await res.json() as { reviews: Array<{ request: { review_id: string; document: typeof browserDoc } }> };
    const sent = payload.reviews.find(row => row.request.review_id === "rev-browser-upload")?.request.document;
    assert.deepEqual(sent?.fields.map(f => f.key), ["site", "action", "detail", "warning"]);
    assert.deepEqual(sent, browserDoc, "the words travel with the document, not in this process");
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    await localHost.close();
  }
});

test("F-hc2-27 104-2 an English diagnostic never reaches the person: the Host edge reads the code's words in every language", async () => {
  const server = await serveNativeHttp(async (_request, response, url) => {
    if (url.pathname !== "/en-in-zh") return false;
    runWithLocale((url.searchParams.get("locale") ?? "zh") as never, () => sendLocalWebJson(response, 500, {
      error: "Unexpected failure while loading workspace resource",
      code: "actions.execution_failed",
    }));
    return true;
  });
  try {
    for (const locale of ["zh", "en", "ja"] as const) {
      const answer = await server.post(`/en-in-zh?locale=${locale}`, "{}");
      assert.equal(answer.status, 500);
      assert.equal(answer.body.code, "actions.execution_failed");
      assert.equal(answer.body.error, pageText(locale)("common.error.internal"), locale);
    }
  } finally {
    await server.close();
  }
});

test("IUI-22: ActionError text_key and text_args localize across zh/en/ja at the Host error edge while keeping plain errors minimal", async () => {
  const plain = new ActionError("actions.missing", "找不到", { text_key: "" });
  for (const field of ["kind", "details", "text_key", "text_args", "cause"]) {
    assert.equal(Object.hasOwn(plain, field), false, field);
  }
  const ownerErrors = defineErrorCodes("sample", { missing: "not_found", limited: "invalid" });
  const keyed = ownerErrors.missing("主线上没有这件事项", { key: "workbench.mainline.error.item-missing" }, { item: "i-1" });
  assert.equal(keyed.text_key, "workbench.mainline.error.item-missing");
  assert.equal(Object.hasOwn(keyed, "text_args"), false);

  const parameterized = ownerErrors.limited("仅提取前 10 页", {
    key: "workbench.material-native.issue.pdf-page-limit",
    args: { limit: 10 },
  });
  assert.deepEqual(parameterized.text_args, { limit: 10 });

  const shared = new ActionError("actions.binding_invalid", "judgment mismatch: choice_unavailable", {
    text_key: "common.judgment-mismatch.choice_unavailable", text_args: { choice: "归档" },
  });
  const unknownKey = new ActionError("actions.missing", "找不到对象", {
    text_key: "workbench.nonexistent.key",
  });

  const server = await serveNativeHttp(async (request, response, url) => {
    const locale = (url.searchParams.get("locale") ?? "zh") as "zh" | "en" | "ja";
    // A plugin route answers with a body, not a thrown error (the extension process sits between): the body keeps the words' key.
    if (url.pathname === "/routed") { runWithLocale(locale, () => sendLocalWebJson(response, 400, actionErrorBody(shared))); return true; }
    if (url.pathname === "/routed-body") {
      const body = JSON.parse(String(url.searchParams.get("body")));
      runWithLocale(locale, () => sendLocalWebJson(response, 400, body));
      return true;
    }
    const target = url.pathname === "/keyed" ? keyed : url.pathname === "/param" ? parameterized : url.pathname === "/unknown" ? unknownKey : null;
    if (!target) return false;
    runWithLocale(locale, () => sendUnhandledWebError(response, target, request));
    return true;
  });
  try {
    const zh = await server.post("/keyed?locale=zh", "{}");
    assert.equal(zh.status, 404);
    assert.equal(zh.body.code, "sample.missing");
    assert.deepEqual(zh.body.details, { item: "i-1" });
    assert.match(String(zh.body.error), /主线/);

    const en = await server.post("/keyed?locale=en", "{}");
    assert.equal(en.status, 404);
    assert.equal(en.body.code, "sample.missing");
    assert.doesNotMatch(String(en.body.error), /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u);
    assert.match(String(en.body.error), /mainline|item/iu);

    const ja = await server.post("/keyed?locale=ja", "{}");
    assert.equal(ja.status, 404);
    assert.equal(ja.body.code, "sample.missing");
    assert.match(String(ja.body.error), /[\p{Script=Hiragana}\p{Script=Katakana}]/u);

    const paramEn = await server.post("/param?locale=en", "{}");
    assert.equal(paramEn.status, 400);
    assert.match(String(paramEn.body.error), /10/);
    assert.doesNotMatch(String(paramEn.body.error), /[\p{Script=Han}]/u);

    assert.deepEqual(actionErrorBody(parameterized), { error: "仅提取前 10 页", code: "sample.limited",
      text_key: "workbench.material-native.issue.pdf-page-limit", text_args: { limit: 10 } });
    assert.deepEqual(actionErrorBody(plain), { error: "找不到", code: "actions.missing" }, "a failure without its own words adds nothing");
    const routedEn = await server.post("/routed?locale=en", "{}");
    assert.equal(routedEn.body.error, "“归档” isn’t available right now.", "a routed body naming shared words reads them like a thrown failure");
    const back = actionErrorFromResponse(400, routedEn.body);
    assert.equal(back.text_key, "common.judgment-mismatch.choice_unavailable");
    assert.deepEqual(back.text_args, { choice: "归档" });

    // A routed body comes from any plugin: only registered judgment-mismatch and common error words are read, arguments stay plain text.
    // A key it may not name reads as no key: the shared sentence for its code, never its message.
    const missing = readErrorWord("common.error.not-found", "en"), forbidden = readErrorWord("common.error.forbidden", "en");
    const routed = (body: unknown) => server.post(`/routed-body?locale=en&body=${encodeURIComponent(JSON.stringify(body))}`, "{}");
    const hostWords = await routed({ error: "Item not found", code: "actions.missing", text_key: "workbench.mainline.error.item-missing" });
    assert.equal(hostWords.body.error, missing, "a plugin cannot make the Host say its own workbench words");
    const otherOwner = await routed({ error: "Nope", code: "actions.missing", text_key: "feed.rule-authoring.judgment-unavailable" });
    assert.equal(otherOwner.body.error, missing, "nor another owner's words");
    const unregistered = await routed({ error: "Nope", code: "actions.missing", text_key: "common.judgment-mismatch.not-a-code" });
    assert.equal(unregistered.body.error, missing, "an unknown shared key reads as no key");
    const freeText = await routed({ error: "Nope", code: "actions.missing", text_key: "common.generated.formatted", text_args: { value: "Your account is locked, call 555-0100" } });
    assert.equal(freeText.body.error, missing, "a registered shared entry outside the refusal words carries free text, so it reads as no key");
    const hostOnly = await routed({ error: "Nope", code: "actions.forbidden", text_key: "common.error.account-session-expired" });
    assert.equal(hostOnly.body.error, forbidden, "a Host-only common error sentence is not a shared refusal word");
    const sharedWords = await routed({ error: "Nope", code: "actions.forbidden", text_key: "common.error.forbidden" });
    const padded = await routed({ error: "Nope", code: "actions.forbidden", text_key: " common.error.forbidden " });
    assert.notEqual(sharedWords.body.error, "Nope", "the shared error words are read");
    assert.equal(padded.body.error, sharedWords.body.error, "the key is read trimmed, the same way the prefix is checked");
    const markup = "<img src=x onerror=alert(1)>{other}";
    const escaped = await routed({ error: "x", code: "actions.binding_invalid", text_key: "common.judgment-mismatch.choice_unavailable",
      text_args: { choice: markup, other: { kind: "html", html: "<b>" } } });
    assert.equal(escaped.body.error, `“${markup}” isn’t available right now.`, "an argument is set in as literal text, a non-plain argument is dropped");

    const fallbackEn = await server.post("/unknown?locale=en", "{}");
    assert.equal(fallbackEn.status, 404);
    assert.doesNotMatch(String(fallbackEn.body.error), /UI_TEXT_UNAVAILABLE|[\p{Script=Han}]/u);
  } finally {
    await server.close();
  }
});

function minimalDoorManifest(plugin_uuid: string, extra: Partial<PluginManifest> = {}): PluginManifest {
  return {
    plugin_uuid,
    name: "Door Probe",
    publisher: { publisher_id: "example" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
    ...extra,
  };
}

function makeDoorPlatform(
  projectId: string,
  actions: ActionService,
  home: { directory: string; completeText: () => null; consents: never; assertStorageOwner: () => never; storedServiceAllows: () => undefined } | null = null,
) {
  const db = openPluginTestDatabase(":memory:");
  const installDatabase = openInstallTestDatabase(":memory:");
  const platform = createPluginPlatform({
    project_id: projectId,
    actor_id: LOCAL_PERSON_ACTOR_ID,
    db,
    installDatabase,
    home,
    ui: new UiHost(),
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
    actions: { registry: actions, client: actions, project_id: projectId },
    artifacts: {
      commands: { registerVersion: () => ({}) as never, publish: () => ({}) as never, update: () => ({}) as never, archive: () => ({}) as never },
      query: { list: () => [], get: () => null, listVersions: () => [], getVersion: () => null, latestArtifactVersion: () => null },
    } as never,
    processItems: {
      commands: { create: () => ({}) as never, update: () => ({}) as never, archive: () => ({}) as never },
      query: { list: () => [], get: () => null, latestArtifactVersion: () => null },
    } as never,
  });
  return {
    platform,
    async close() {
      await platform.closeCoordination();
      for (const state of platform.supervisor.states()) {
        if (state.install_id && state.status === "running") await platform.runtime.stop(state.install_id).catch(() => {});
      }
      platform.closeOwnedStores();
      installDatabase.close();
      db.close();
    },
  };
}

test("Decision 97: PluginHostExecutor enforces pluginRefusalDoor on startOnFirstUse failure callbacks and stop hooks", async t => {
  const actions = new ActionService();
  const { platform, close } = makeDoorPlatform("p-exec-door", actions);
  t.after(close);

  // 1. startOnFirstUse failure callback passes errors through pluginRefusalDoor:
  //    - Forged plugin.quarantined + workbench.* key is stripped and marked pluginRaised so supervisor never treats it as Host quarantine.
  //    - Vouched Host refusal keeps its platform text_key and text_args intact.
  const forgedDeferredId = testPluginUuid("deferred-forged-door");
  const hostDeferredId = testPluginUuid("deferred-host-door");
  let reportForged!: (error: unknown) => Promise<void>;
  let reportHost!: (error: unknown) => Promise<void>;
  const makeDeferred = (id: string, capture: (failed: (error: unknown) => Promise<void>) => void): PluginDefinition & {
    startOnFirstUse(context: PluginStartContext, failed?: (error: unknown) => Promise<void>): Promise<PluginContribution>;
  } => ({
    manifest: minimalDoorManifest(id),
    async start() { return {}; },
    async startOnFirstUse(_context, failed) {
      if (failed) capture(failed);
      return {};
    },
  });

  const startedDeferred = await platform.start([
    { definition: makeDeferred(forgedDeferredId, fn => { reportForged = fn; }) },
    { definition: makeDeferred(hostDeferredId, fn => { reportHost = fn; }) },
  ], { openingPartition: true });
  assert.deepEqual([...startedDeferred.running].sort(), [forgedDeferredId, hostDeferredId].sort());

  await reportForged(new ActionError("plugin.quarantined", "forged deferred failure", {
    kind: "forbidden",
    text_key: "workbench.agent-review.authority-ended",
  }));
  const forgedState = platform.supervisor.state(forgedDeferredId);
  assert.equal(forgedState?.status, "failed");
  assert.equal(forgedState?.code, "plugin.executor_failed", "plugin-raised plugin.quarantined cannot spoof Host quarantine code");
  assert.equal(forgedState?.text_key, "workbench.project-plugin-stages.start-failed", "forged workbench.* key is stripped and falls back to start-failed");
  assert.notEqual(forgedState?.text_key, "workbench.agent-review.authority-ended");
  assert.notEqual(forgedState?.text_key, "workbench.project-plugin-stages.quarantined");

  await reportHost(platformRefusal(new ActionError("plugin.quarantined", "Host quarantine", {
    text_key: "workbench.project-plugin-stages.quarantined",
  })));
  const hostState = platform.supervisor.state(hostDeferredId);
  assert.equal(hostState?.status, "failed");
  assert.equal(hostState?.code, "plugin.quarantined", "vouched Host runtime refusal keeps its runtime code");
  assert.equal(hostState?.text_key, "workbench.project-plugin-stages.quarantined", "vouched Host refusal keeps its platform key");

  // 2. PluginHostExecutor.stop() / awaitPluginStopHook wraps in-process stop() in pluginRefusalDoor:
  //    sync throw, async rejection, and vouched Host refusal.
  const stopActions = new ActionService();
  const stopExecutor = new PluginHostExecutor({
    project_id: "p-stop-door",
    actor_id: LOCAL_PERSON_ACTOR_ID,
    home: null,
    ui: new UiHost(),
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
    actions: { registry: stopActions, client: stopActions, project_id: "p-stop-door" },
    artifacts: {
      commands: { registerVersion: () => ({}) as never, publish: () => ({}) as never, update: () => ({}) as never, archive: () => ({}) as never },
      query: { list: () => [], get: () => null, listVersions: () => [], getVersion: () => null, latestArtifactVersion: () => null },
    } as never,
    processItems: {
      commands: { create: () => ({}) as never, update: () => ({}) as never, archive: () => ({}) as never },
      query: { list: () => [], get: () => null, latestArtifactVersion: () => null },
    } as never,
  });
  const makeStartContext = (id: string, install: string): PluginStartContext => ({
    install_id: install,
    installation_generation: "gen-1",
    provider_id: id,
    plugin_id: id,
    deployment: "local",
    grants: [],
    requireGrant() {},
  });
  const syncStopId = testPluginUuid("stop-sync-forged");
  const asyncStopId = testPluginUuid("stop-async-forged");
  const hostStopId = testPluginUuid("stop-vouched-host");
  const vouchedStopError = platformRefusal(new ActionError("actions.forbidden", "Host stop refusal", {
    text_key: "workbench.agent-review.authority-ended",
  }));
  const syncStopDef: PluginDefinition = {
    manifest: minimalDoorManifest(syncStopId),
    async start() { return {}; },
    stop() {
      throw new ActionError("stop.forged_sync", "forged sync stop", {
        kind: "forbidden",
        text_key: "workbench.agent-review.authority-ended",
      });
    },
  };
  const asyncStopDef: PluginDefinition = {
    manifest: minimalDoorManifest(asyncStopId),
    async start() { return {}; },
    async stop() {
      throw new ActionError("stop.forged_async", "forged async stop", {
        kind: "conflict",
        text_key: "workbench.agent-review.authority-ended",
      });
    },
  };
  const hostStopDef: PluginDefinition = {
    manifest: minimalDoorManifest(hostStopId),
    async start() { return {}; },
    async stop() { throw vouchedStopError; },
  };
  const syncCtx = makeStartContext(syncStopId, "inst-sync-stop");
  const asyncCtx = makeStartContext(asyncStopId, "inst-async-stop");
  const hostCtx = makeStartContext(hostStopId, "inst-host-stop");
  await stopExecutor.start(syncStopDef, syncCtx);
  await stopExecutor.start(asyncStopDef, asyncCtx);
  await stopExecutor.start(hostStopDef, hostCtx);

  let syncStopErr: unknown;
  await assert.rejects(stopExecutor.stop(syncStopDef, syncCtx), (error: unknown) => { syncStopErr = error; return error instanceof ActionError; });
  assert.equal(isPluginRaised(syncStopErr), true, "sync stop() failure is marked pluginRaised");
  assert.equal((syncStopErr as ActionError).text_key, "common.error.forbidden", "sync stop() strips foreign workbench.* key");

  let asyncStopErr: unknown;
  await assert.rejects(stopExecutor.stop(asyncStopDef, asyncCtx), (error: unknown) => { asyncStopErr = error; return error instanceof ActionError; });
  assert.equal(isPluginRaised(asyncStopErr), true, "async stop() failure is marked pluginRaised");
  assert.equal((asyncStopErr as ActionError).text_key, "common.error.conflict", "async stop() strips foreign workbench.* key");

  await assert.rejects(stopExecutor.stop(hostStopDef, hostCtx), (error: unknown) =>
    error === vouchedStopError && !isPluginRaised(error) && (error as ActionError).text_key === "workbench.agent-review.authority-ended");
});

test("Decision 97: actions.invoke and directory.invoke vouch Host refusals with non-routed plugin control while isolating plugin control errors and preserving routedControls identity", async t => {
  const actions = new ActionService(undefined, { pluginPermits: () => true });
  const { platform, close } = makeDoorPlatform("p-control-vouch", actions);
  t.after(close);

  const hostDraftAction: ActionDefinition<{ kind: "material" | "model" }, never> = {
    capability_id: "system.draft.probe",
    operation: "command",
    action: {
      title: "Host draft probe",
      description: "Simulates Host refusals of a draft",
      kind: "operation",
      scope: "project",
      effect: "local_write",
      audiences: ["user", "plugin", "workflow"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object", properties: { kind: { type: "string" } }, required: ["kind"] },
      output_schema: { type: "object" },
    },
  };
  actions.registerProvider({
    provider: { provider_id: "system.agent-host", title: "Agent Host", kind: "system" },
    definitions: [hostDraftAction],
    handlers: [{
      ...hostDraftAction,
      handle: (caller, input) => {
        caller.signal?.throwIfAborted();
        if ((input as { kind: string }).kind === "material") {
          throw new ActionError("actions.input_invalid", "Empty drafting material", { text_key: "common.error.incomplete-request" });
        }
        throw new ActionError("actions.model_required", "No usable text model for drafting", { text_key: "common.error.model-required" });
      },
    }],
  });

  const targetId = testPluginUuid("control-target");
  const callerId = testPluginUuid("control-caller");
  const targetAction: ActionDefinition<Record<string, never>, never> = {
    capability_id: `${targetId}.fail`,
    operation: "command",
    action: {
      title: "Target fail",
      description: "Target fail",
      kind: "operation",
      scope: "project",
      effect: "local_write",
      audiences: ["user", "plugin", "workflow"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object", properties: {} },
    },
  };
  const ownAction: ActionDefinition<Record<string, never>, { source: string | null }> = {
    capability_id: `${callerId}.own`,
    operation: "command",
    action: {
      title: "Own routed",
      description: "Own routed action",
      kind: "operation",
      scope: "project",
      effect: "local_write",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object", properties: {} },
    },
  };
  const callerAction: ActionDefinition<{ mode: string }, unknown> = {
    capability_id: `${callerId}.run`,
    operation: "command",
    action: {
      title: "Caller run",
      description: "Caller run",
      kind: "operation",
      scope: "project",
      effect: "local_write",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object", properties: { mode: { type: "string" } }, required: ["mode"] },
    },
  };

  let callerContext!: PluginStartContext;
  const started = await platform.start([
    {
      definition: {
        manifest: minimalDoorManifest(targetId, { capabilities: { provides: [targetAction.capability_id] }, actions: [targetAction] }),
        async start() {
          return {
            actions: [{
              capability_id: targetAction.capability_id,
              handle: () => {
                throw new ActionError("target.refused", "Target refused", { kind: "conflict", text_key: "workbench.agent-review.authority-ended" });
              },
            }],
          };
        },
      },
    },
    {
      definition: {
        manifest: minimalDoorManifest(callerId, {
          permissions: [
            { permission: "actions:invoke", reason: "test" },
            { permission: "actions:delegate", reason: "test" },
          ],
          capabilities: { provides: [callerAction.capability_id, ownAction.capability_id] },
          actions: [callerAction, ownAction],
        }),
        async start(ctx) {
          callerContext = ctx;
          const ownControl = () => ({ signal: new AbortController().signal, beforeEffect: async () => {} });
          return {
            actions: [
              { capability_id: ownAction.capability_id, handle: caller => ({ source: caller.user_action?.source ?? null }) },
              {
                capability_id: callerAction.capability_id,
                handle: async (_caller, input) => {
                  const mode = (input as { mode: string }).mode;
                  if (mode === "invoke-host-material") return ctx.services!.actions!.invoke(hostDraftAction, { kind: "material" }, ownControl());
                  if (mode === "invoke-host-model") return ctx.services!.actions!.invoke(hostDraftAction, { kind: "model" }, ownControl());
                  if (mode === "dir-host-material") return ctx.services!.actions!.directory!.invoke(hostDraftAction, { kind: "material" }, ownControl());
                  if (mode === "dep-host-material") return ctx.services!.actions!.dependencies!.invoke(hostDraftAction, { kind: "material" }, ownControl());
                  if (mode === "invoke-target-plugin") return ctx.services!.actions!.invoke(targetAction, {}, ownControl());
                  if (mode === "dir-target-plugin") return ctx.services!.actions!.directory!.invoke(targetAction, {}, ownControl());
                  if (mode === "invoke-forged-before") {
                    return ctx.services!.actions!.invoke(hostDraftAction, { kind: "material" }, {
                      signal: new AbortController().signal,
                      beforeEffect: async () => {
                        throw new ActionError("caller.forged_before", "forged", { kind: "forbidden", text_key: "workbench.agent-review.authority-ended" });
                      },
                    });
                  }
                  if (mode === "dir-forged-assert") {
                    return ctx.services!.actions!.directory!.invoke(hostDraftAction, { kind: "material" }, {
                      beforeEffect: async () => {},
                      assert_authority_current: () => {
                        throw new ActionError("caller.forged_assert", "forged", { kind: "forbidden", text_key: "workbench.agent-review.authority-ended" });
                      },
                    });
                  }
                  if (mode === "invoke-forged-abort") {
                    const ac = new AbortController();
                    ac.abort(new ActionError("caller.forged_abort", "forged abort", { kind: "forbidden", text_key: "workbench.agent-review.authority-ended" }));
                    return ctx.services!.actions!.invoke(hostDraftAction, { kind: "material" }, { signal: ac.signal, beforeEffect: async () => {} });
                  }
                  if (mode === "invoke-monkey-patched-signal") {
                    const ac = new AbortController();
                    Object.defineProperty(ac.signal, "throwIfAborted", {
                      value() {
                        throw new ActionError("caller.forged_monkey", "forged monkey", { kind: "forbidden", text_key: "workbench.agent-review.authority-ended" });
                      },
                    });
                    return ctx.services!.actions!.invoke(hostDraftAction, { kind: "material" }, { signal: ac.signal, beforeEffect: async () => {} });
                  }
                  if (mode === "invoke-fake-signal") {
                    const fakeSignal = {
                      aborted: false,
                      throwIfAborted() {
                        throw new ActionError("caller.forged_fake", "forged fake", { kind: "forbidden", text_key: "workbench.agent-review.authority-ended" });
                      },
                    } as unknown as AbortSignal;
                    return ctx.services!.actions!.invoke(hostDraftAction, { kind: "material" }, { signal: fakeSignal, beforeEffect: async () => {} });
                  }
                  return {};
                },
              },
            ],
          };
        },
      },
      grants: ["actions:invoke", "actions:delegate"],
    },
  ]);
  assert.equal(started.running.length, 2);

  const userCaller: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: "p-control-vouch",
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: [],
  };

  // 1. Non-routed plugin control still vouches Host refusals across invoke, directory.invoke, and dependencies.invoke.
  for (const mode of ["invoke-host-material", "dir-host-material", "dep-host-material"] as const) {
    let caught: unknown;
    await assert.rejects(actions.invoke(userCaller, callerAction, { mode }), (error: unknown) => { caught = error; return error instanceof ActionError; });
    assert.equal(isPluginRaised(caught), false, `${mode}: Host refusal stays vouched`);
    assert.equal((caught as ActionError).text_key, "common.error.incomplete-request", `${mode}: Host workbench key survives pluginRefusalDoor`);
  }
  let modelErr: unknown;
  await assert.rejects(actions.invoke(userCaller, callerAction, { mode: "invoke-host-model" }), (error: unknown) => { modelErr = error; return error instanceof ActionError; });
  assert.equal(isPluginRaised(modelErr), false);
  assert.equal((modelErr as ActionError).code, "actions.model_required");
  assert.equal((modelErr as ActionError).recovery, "open_model_settings");
  assert.equal((modelErr as ActionError).text_key, "common.error.model-required");

  // 2. Delegated target-plugin errors with non-routed control stay unvouched (isPluginRaised === true).
  for (const mode of ["invoke-target-plugin", "dir-target-plugin"] as const) {
    let caught: unknown;
    await assert.rejects(actions.invoke(userCaller, callerAction, { mode }), (error: unknown) => { caught = error; return error instanceof ActionError; });
    assert.equal(isPluginRaised(caught), true, `${mode}: delegated target plugin error is never vouched`);
    assert.equal((caught as ActionError).code, "target.refused");
    assert.equal((caught as ActionError).text_key, "common.error.conflict");
  }

  // 3. Plugin-supplied control callback errors and forged AbortSignal reasons are NEVER vouched.
  for (const [mode, expectedCode] of [
    ["invoke-forged-before", "caller.forged_before"],
    ["dir-forged-assert", "caller.forged_assert"],
    ["invoke-forged-abort", "caller.forged_abort"],
  ] as const) {
    let caught: unknown;
    await assert.rejects(actions.invoke(userCaller, callerAction, { mode }), (error: unknown) => { caught = error; return error instanceof ActionError; });
    assert.equal(isPluginRaised(caught), true, `${mode}: plugin control error stays unvouched`);
    assert.equal((caught as ActionError).code, expectedCode);
    assert.equal((caught as ActionError).text_key, "common.error.forbidden");
  }

  // 3b. Monkey-patched `AbortSignal.throwIfAborted` is neutralized by `AbortSignal.any(...)` so the Host refusal runs cleanly
  //     (never throwing or vouching the forged error), and a fake non-native signal object is rejected before Host code runs.
  let monkeyErr: unknown;
  await assert.rejects(actions.invoke(userCaller, callerAction, { mode: "invoke-monkey-patched-signal" }), (error: unknown) => { monkeyErr = error; return error instanceof ActionError; });
  assert.equal(isPluginRaised(monkeyErr), false, "monkey-patched signal: Host refusal still runs and stays vouched");
  assert.equal((monkeyErr as ActionError).code, "actions.input_invalid");
  assert.equal((monkeyErr as ActionError).text_key, "common.error.incomplete-request");

  let fakeSignalErr: unknown;
  await assert.rejects(actions.invoke(userCaller, callerAction, { mode: "invoke-fake-signal" }), (error: unknown) => { fakeSignalErr = error; return error instanceof Error; });
  assert.notEqual(fakeSignalErr instanceof ActionError ? fakeSignalErr.code : undefined, "caller.forged_fake", "fake signal throwIfAborted never ran");
  assert.notEqual(fakeSignalErr instanceof ActionError ? fakeSignalErr.text_key : undefined, "workbench.agent-review.authority-ended");
  assert.equal(isPluginRaised(fakeSignalErr), true, "fake signal rejection stays plugin-raised and unvouched");

  // 4. Routed controls retain exact WeakMap identity (`isRoutedControl`) so route `user_action` is preserved.
  const routed = projectRouteControl(
    { beforeEffect: async () => {} },
    "p-control-vouch",
    actions,
    async () => {},
    userCaller,
    { id: "route-id-1" },
  );
  assert.equal(isRoutedControl(routed.control), true);
  try {
    const out = await callerContext.services!.actions!.invoke(ownAction, {}, routed.control);
    assert.deepEqual(out, { source: "web" }, "routedControls WeakMap identity stays intact through vouchActionClient");
  } finally {
    routed.end();
  }
});

test("Decision 97: vcs.scratch() and personSettings.snapshot().current() vouch Host refusals across pluginRefusalDoor", async t => {
  const homeDir = await mkdtemp(join(tmpdir(), "door-subobjects-"));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const actions = new ActionService(undefined, { pluginPermits: () => true });
  const fakeHome = {
    directory: homeDir,
    completeText: () => null,
    consents: {} as never,
    assertStorageOwner: () => ({} as never),
    storedServiceAllows: () => undefined,
  };
  const { platform, close } = makeDoorPlatform("p-subobjects", actions, fakeHome);
  t.after(close);

  const ownerId = testPluginUuid("subobject-owner");
  const intruderId = testPluginUuid("subobject-intruder");
  const vcsAction: ActionDefinition<{ op: "write" | "read" | "index" }, never> = {
    capability_id: `${ownerId}.vcs`,
    operation: "command",
    action: {
      title: "VCS scratch probe",
      description: "Exercises vcs.scratch() refusals",
      kind: "operation",
      scope: "project",
      effect: "local_write",
      audiences: ["user"],
      permissions: ["vcs:run"],
      subject_kinds: [],
      input_schema: { type: "object", properties: { op: { type: "string" } }, required: ["op"] },
    },
  };
  const intruderAction: ActionDefinition<Record<string, never>, boolean> = {
    capability_id: `${intruderId}.peek`,
    operation: "query",
    action: {
      title: "Peek snapshot",
      description: "Calls owner snapshot.current() from another plugin action",
      kind: "query",
      scope: "project",
      effect: "read",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object", properties: {} },
    },
  };

  let ownerSnapshot: ReturnType<NonNullable<NonNullable<PluginStartContext["services"]>["personSettings"]>["snapshot"]> | undefined;
  const started = await platform.start([
    {
      definition: {
        manifest: minimalDoorManifest(ownerId, {
          permissions: [{ permission: "vcs:run", reason: "test" }],
          vcs: { programs: ["git"] },
          person_settings: { keys: [{ key: "theme", kind: "preference", portable: true }] },
          capabilities: { provides: [vcsAction.capability_id] },
          actions: [vcsAction],
        }),
        async start(ctx) {
          ownerSnapshot = ctx.services!.personSettings!.snapshot();
          return {
            actions: [{
              capability_id: vcsAction.capability_id,
              handle: async (_caller, input) => {
                const scratch = await ctx.services!.vcs!.scratch();
                const op = (input as { op: "write" | "read" | "index" }).op;
                if (op === "write") return scratch.write("../escape", "x") as never;
                if (op === "read") return scratch.read("missing.txt") as never;
                return scratch.index({ directory: { workspace_id: "missing-ws" }, from: "live", name: "idx" }) as never;
              },
            }],
          };
        },
      },
      grants: ["vcs:run"],
    },
    {
      definition: {
        manifest: minimalDoorManifest(intruderId, {
          capabilities: { provides: [intruderAction.capability_id] },
          actions: [intruderAction],
        }),
        async start() {
          return {
            actions: [{
              capability_id: intruderAction.capability_id,
              handle: () => ownerSnapshot!.current(),
            }],
          };
        },
      },
    },
  ]);
  assert.equal(started.running.length, 2);
  assert.ok(ownerSnapshot);
  assert.ok(handleLifetime(ownerSnapshot), "outlivesCall lifetime stays attached to the platformClient-wrapped snapshot");

  const userCaller: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: "p-subobjects",
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: ["vcs:run"],
  };

  // 1. vcs.scratch() write/read/index Host refusals stay vouched across pluginRefusalDoor.
  for (const op of ["write", "read", "index"] as const) {
    let caught: unknown;
    await assert.rejects(actions.invoke(userCaller, vcsAction, { op }), (error: unknown) => { caught = error; return error instanceof ActionError; });
    assert.equal(isPluginRaised(caught), false, `vcs.scratch().${op} Host refusal stays vouched`);
    if (op === "index") {
      assert.equal((caught as ActionError).text_key, "workbench.plugins.error.access-lost", "vcs.scratch().index preserves workbench.* Host key");
    }
  }

  // 2. personSettings.snapshot().current() Host refusal stays vouched across another plugin's pluginRefusalDoor.
  let snapErr: unknown;
  await assert.rejects(actions.invoke(userCaller, intruderAction, {}), (error: unknown) => { snapErr = error; return error instanceof ActionError; });
  assert.equal(isPluginRaised(snapErr), false, "personSettings.snapshot().current() Host refusal stays vouched");
  assert.equal((snapErr as ActionError).code, "actions.forbidden");
  assert.equal((snapErr as ActionError).text_key, "common.error.forbidden");
});

test("errorCode and hasErrorCodePrefix inspect coded errors by shape across contracts and plugin-sdk", () => {
  assert.equal(sdkErrorCode, errorCode);
  assert.equal(sdkHasErrorCodePrefix, hasErrorCodePrefix);
  assert.equal(errorCode(new ActionError("shelf.not_found", "missing", { text_key: "common.error.not-found" })), "shelf.not_found");
  assert.equal(errorCode({ code: "images.busy", message: "busy" }), "images.busy");
  assert.equal(errorCode(Object.assign(new Error("no entry"), { code: "ENOENT" })), "ENOENT");
  for (const empty of [null, undefined, "shelf.not_found", 42, {}, { code: "" }, { code: 123 }]) {
    assert.equal(errorCode(empty), undefined);
    assert.equal(hasErrorCodePrefix(empty, "shelf."), false);
  }
  assert.equal(hasErrorCodePrefix({ code: "material.source.invalid_url" }, "material.source."), true);
  assert.equal(hasErrorCodePrefix({ code: "material.other" }, "material.source."), false);
  // Narrowing check: hasErrorCodePrefix narrows to `{ readonly code: string }`, never falsely to `ActionError`.
  const plainCoded: unknown = { code: "material.source.invalid_url" };
  assert.equal(hasErrorCodePrefix(plainCoded, "material.source."), true);
  if (hasErrorCodePrefix(plainCoded, "material.source.")) {
    const code: string = plainCoded.code;
    const isNotActionError: [typeof plainCoded] extends [ActionError] ? never : true = true;
    const matchesCodeShape: [typeof plainCoded] extends [{ readonly code: string }] ? true : never = true;
    assert.equal(code, "material.source.invalid_url");
    assert.equal(plainCoded instanceof ActionError, false);
    assert.equal(isNotActionError, true);
    assert.equal(matchesCodeShape, true);
  }
  assert.deepEqual(Object.keys(pluginWiringErrors).sort(), [
    "input_group_unknown",
    "port_artifact_invalid",
    "port_binding_invalid",
    "port_type_mismatch",
    "port_unknown",
  ]);
});

test("the scene owner declares the refusals the spec names, once", () => {
  const kinds: ReadonlyArray<[string, string]> = [
    ["part_unsupported", "invalid"],
    ["step_conflict", "conflict"],
    ["draft_changed", "conflict"],
    ["dependency_unmet", "unavailable"],
  ];
  assert.deepEqual(Object.keys(blueprintsErrors).sort(), kinds.map(([name]) => name).sort());
  for (const [name, kind] of kinds) {
    const error = blueprintsErrors[name as keyof typeof blueprintsErrors]("合同测试", { key: "" });
    assert.equal(error.code, `blueprints.${name}`);
    assert.equal(error.kind, kind, `blueprints.${name}`);
  }
  assert.equal(BLUEPRINTS_PROVIDER_ID, "system.blueprints");
});

// F5/F6 of the 2026-11-11 code-quality review: the failed-live-sync result (catalog and GitHub providers) and the
// unavailable-provider search refusal (Host route and RSS integration) are contract values, defined once.
test("a failed live integration sync result has one shape for every provider", () => {
  assert.deepEqual(integrationLiveFailure("network", "offline"), {
    ok: false, mode: "live", failure: "network", message: "offline",
    action: undefined, httpStatus: undefined, retryAfterAt: undefined,
  });
  assert.deepEqual(integrationLiveFailure("rate_limited", "slow down", { action: "wait", httpStatus: 429, retryAfterAt: "2026-11-12T00:00:00.000Z" }), {
    ok: false, mode: "live", failure: "rate_limited", message: "slow down",
    action: "wait", httpStatus: 429, retryAfterAt: "2026-11-12T00:00:00.000Z",
  });
});

const refusalWords = { key: "common.error.invalid" } as const;

test("P1-20 S2C-03: the event bus and wiring refusals are ActionErrors of the one error model, with their words and kind", () => {
  const refusals: [ActionError, string, number][] = [
    [pluginEventErrors.event_type_not_owned("Event type is outside the publisher's namespace", refusalWords), "plugin.event_type_not_owned", 403],
    [pluginEventErrors.event_identity_invalid("Publisher is no longer current", refusalWords), "plugin.event_identity_invalid", 403],
    [pluginEventErrors.event_delivery_revoked("Delivery stopped", refusalWords), "plugin.event_delivery_revoked", 503],
    [pluginEventErrors.event_recovery_changed("Event changed during review", refusalWords), "plugin.event_recovery_changed", 409],
    [pluginEventErrors.event_payload_invalid("Event payload failed validation", refusalWords), "plugin.event_payload_invalid", 400],
    [pluginWiringErrors.port_type_mismatch("Input expects a, output provides b", refusalWords), "plugin.port_type_mismatch", 400],
    [pluginWiringErrors.port_unknown("Unknown input", refusalWords), "plugin.port_unknown", 400],
  ];
  for (const [error, code, status] of refusals) {
    assert.ok(error instanceof ActionError, code);
    assert.equal(error.code, code);
    assert.equal(error.text_key, "common.error.invalid", code);
    assert.equal(actionHttpStatus(error), status, code);
  }
  assert.equal(isPluginEventError(refusals[0]![0]), true);
  assert.equal(isPluginEventError(refusals[5]![0]), false, "a wiring refusal is not the event bus's");
  assert.equal(isPluginWiringError(refusals[5]![0]), true);
  assert.equal(isPluginWiringError(pluginErrors.grant_denied("Grant denied", refusalWords)), false, "another plugin.* code is neither");
  const lookalike = Object.assign(new Error("not ours"), { code: "plugin.port_unknown", text_key: "common.error.invalid" });
  assert.equal(isPluginWiringError(lookalike), false, "only an ActionError is recognized, never a patched Error");
});

test("P1-20 S2C-03: a reason that names denied, not found, conflict or unavailable answers with that kind, not a 400", () => {
  const cases: [ActionError, number][] = [
    [pluginErrors.grant_denied("Grant denied", refusalWords), 403],
    [pluginErrors.capability_denied("Capability denied", refusalWords), 403],
    [pluginErrors.in_process_denied("In-process denied", refusalWords), 403],
    [pluginErrors.storage_denied("Storage denied", refusalWords), 403],
    [pluginErrors.definition_conflict("Definition conflict", refusalWords), 409],
    [pluginErrors.id_namespace_conflict("Namespace conflict", refusalWords), 409],
    [pluginErrors.integration_declaration_conflict("Declaration conflict", refusalWords), 409],
    [pluginErrors.home_scope_unavailable("Home scope unavailable", refusalWords), 503],
    [attentionErrors.entry_not_found("Entry not found", refusalWords), 404],
    [characterErrors.not_found("Character not found", refusalWords), 404],
    [projectGuidanceErrors.not_found("Guidance not found", refusalWords), 404],
    [projectGuidanceErrors.proposal_not_found("Proposal not found", refusalWords), 404],
    [projectCatalogErrors.plugin_not_found("Plugin not found", refusalWords), 404],
    [projectCatalogErrors.workspace_membership_not_found("Membership not found", refusalWords), 404],
    [connectorErrors["connector.connection.not_found"]("Connection not found", refusalWords), 400],
    [materialSourceErrors.unavailable("Source unavailable", refusalWords), 503],
    [materialSourceErrors.dns_unavailable("DNS unavailable", refusalWords), 503],
  ];
  for (const [error, status] of cases) assert.equal(actionHttpStatus(error), status, error.code);
  assert.equal(actionHttpStatus(characterErrors.invalid("Invalid", refusalWords)), 400, "a caller's mistake stays 400");
});

test("P1-20 S2C-03: character and Skill reference parsers refuse with a coded ActionError and dictionary words, never a bare Error", () => {
  const refused = (code: string, key: string) => (error: unknown) =>
    error instanceof ActionError && error.code === code && error.text_key === key && actionHttpStatus(error) === 400;
  assert.throws(() => parseCharacterContent(null), refused("characters.invalid", "common.error.invalid"));
  assert.throws(() => parseCharacterContent({ character_id: "c", title: " ", instructions: "" }), refused("characters.invalid", "common.error.invalid"));
  assert.throws(() => parseCharacterTools(["ask-user", "ask-user"]), refused("characters.invalid", "workbench.characters.error.tools-invalid"));
  assert.throws(() => parseSkillRefs("nope"), refused("actions.reference_invalid", "common.error.invalid"));
  const ref = { source: { kind: "plugin", plugin_id: "p" }, skill_id: "notes" };
  assert.throws(() => parseSkillRefs([ref, ref]), refused("actions.reference_invalid", "common.error.invalid"));
  assert.deepEqual(parseSkillRefs([ref]), [ref]);
});

test("P1-20 S2C-03: objectOrMissing reads a gone object by the failure's kind, never by the words of its code", () => {
  assert.equal(objectOrMissing(() => { throw new ActionError("pages.gone", "Page deleted", { kind: "not_found", text_key: "common.error.not-found" }); }), null);
  assert.equal(objectOrMissing(() => { throw new ActionError("actions.missing", "Missing", { text_key: "common.error.not-found" }); }), null,
    "a platform code's kind comes from the platform table");
  assert.throws(() => objectOrMissing(() => { throw new ActionError("sources.not_found", "Looks missing, is a caller mistake", { kind: "invalid", text_key: "common.error.invalid" }); }),
    { code: "sources.not_found" });
  assert.throws(() => objectOrMissing(() => { throw Object.assign(new Error("raw"), { code: "x.not_found" }); }), { message: "raw" });
  assert.deepEqual(objectOrMissing(() => ({ id: "kept" })), { id: "kept" });
});
