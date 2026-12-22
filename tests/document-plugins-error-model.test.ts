import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { actionMcpToolName, createActionMcpPorts, handleMcpMessage } from "@molis-ai/molis-work-app-mcp";
import { ActionError, bindActionClient, platformErrorRecovery, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { datasetActions } from "@molis-ai/molis-work-plugin-dataset";
import { openDatasetStore, openPagesStore } from "./fixtures/plugin-home-stores.js";
import { formActions } from "@molis-ai/molis-work-plugin-form";
import { openFormStore } from "./fixtures/plugin-home-stores.js";
import { actionErrorResponse, ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { serveLingguang } from "./fixtures/lingguang-runtime.js";
import { pageText } from "./fixtures/page-text.js";
import { PAGES_ACTION_PERMISSIONS, createPagesActionHandlers, createPagesContentHandlers, pagesActions, pagesManifest } from "@molis-ai/molis-work-plugin-pages";
import { pptActions } from "@molis-ai/molis-work-plugin-ppt";
import { openPptStore } from "./fixtures/plugin-home-stores.js";
import { datasetTestPorts } from "./fixtures/dataset-actions.js";
import { formTestPorts } from "./fixtures/form-actions.js";
import type { NativeHttpAnswer } from "./fixtures/native-http.js";
import { pagesTestPorts } from "./fixtures/pages-actions.js";
import { pptTestPorts } from "./fixtures/ppt-actions.js";
import { openTestHome } from "./fixtures/test-home.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";

// specs/archive/repository-anti-corruption W3-02-D: the document plugins (Pages, PPT, Dataset, Form, Lingguang, Workflows) lose their route-error mappers and
// their error classes. Their failures are ActionErrors whose codes the plugins declare (`defineErrorCodes`); the Host's edge answers every one through the
// SDK, so the status comes from the failure's kind and the same platform code gets the same status at all six plugins.
//
// What each part proves, and what it did on the merge-base (origin/main with W3-02-A):
//   1. the declarations exist and every owner code answers the status its deleted mapper gave it (PARITY: the table below was made by running the six
//      mappers over every owner code at the merge-base; it fails there only because the declarations do not exist yet);
//   2. a platform code answers the same status at all six edges (FAILS on the merge-base: the mappers disagreed, most gave 400);
//   3. a request body that is too large answers 413 (FAILS there: 400), a broken body 400, a failure with no code of ours 500 (FAILS there: 400);
//   4. Lingguang's streamed error event is written by the same function (code and details stay, status is the kind's);
//   5. real routes through real stores keep the status and the code of not found, conflict (PARITY: passes before and after);
//   6. the old error classes and route-error mappers are no longer exported.

type Owner = "pages" | "ppt" | "dataset" | "form" | "lingguang" | "workflows";
const OWNERS: readonly Owner[] = ["pages", "ppt", "dataset", "form", "lingguang", "workflows"];

interface OwnerSpec {
  readonly pkg: string;
  readonly declarations: string;
  /** The status each owner code answered through its own mapper on the merge-base (`<owner>.<reason>`), by reason. */
  readonly status: Readonly<Record<string, number>>;
  readonly removed: readonly string[];
}

// Batch 06 (N12): pinning commits in one transaction with the Home artifact row, so no interrupted publication waits for its owner to
// resume it and `publication_owner` is gone from the four document plugins; each answers `unavailable` where no Home can pin.
const SPECS: Readonly<Record<Owner, OwnerSpec>> = {
  pages: { pkg: "@molis-ai/molis-work-plugin-pages", declarations: "pagesErrors", removed: ["PagesError", "pagesRouteErrorResponse"],
    status: { invalid: 400, body_too_large: 400, not_found: 404, conflict: 409, unavailable: 409, unsupported: 400 } },
  ppt: { pkg: "@molis-ai/molis-work-plugin-ppt", declarations: "pptErrors", removed: ["PptError", "pptRouteErrorResponse"],
    status: { invalid: 400, not_found: 404, conflict: 409, unavailable: 409, seen_changed: 409, chart_source_missing: 409, chart_source_stopped: 409 } },
  dataset: { pkg: "@molis-ai/molis-work-plugin-dataset", declarations: "datasetErrors", removed: ["DatasetError", "datasetRouteErrorResponse"],
    status: { invalid: 400, not_found: 404, conflict: 409, unavailable: 409 } },
  form: { pkg: "@molis-ai/molis-work-plugin-form", declarations: "formErrors", removed: ["FormError", "formRouteErrorResponse"],
    status: { invalid: 400, not_found: 404, conflict: 409, unavailable: 409, closed: 409, request_conflict: 409, answer_invalid: 400, table_unavailable: 409 } },
  lingguang: { pkg: "@molis-ai/molis-work-plugin-lingguang", declarations: "lingguangErrors", removed: ["LingguangError", "lingguangRouteErrorResponse"],
    status: { invalid: 400, not_found: 404, conflict: 409, request_conflict: 409, empty_reply: 400 } },
  workflows: { pkg: "@molis-ai/molis-work-plugin-workflows", declarations: "workflowsErrors", removed: ["WorkflowError", "workflowsRouteErrorResponse"],
    status: { invalid: 400, not_found: 404, conflict: 409, unavailable: 400, not_ready: 400, missing: 400, uncertain: 400, ambiguous: 400, invalid_result: 400 } },
};

// 104-2: the codes whose owners declare the next step they imply (an empty reply asks again; an unconfirmed handoff is checked).
const DECLARED_STEPS: Readonly<Record<string, string>> = { "lingguang.empty_reply": "retry", "workflows.uncertain": "check_result" };

test("each document plugin declares its codes, and every code answers the status its deleted mapper gave it", async () => {
  for (const owner of OWNERS) {
    const spec = SPECS[owner];
    const module = await import(spec.pkg) as Record<string, unknown>;
    const declared = module[spec.declarations] as Record<string, (message: string, text?: { key: string }, details?: Record<string, unknown>) => ActionError> | undefined;
    assert.ok(declared, `${spec.pkg} exports ${spec.declarations}`);
    assert.deepEqual(Object.keys(declared).sort(), Object.keys(spec.status).sort(), `${spec.declarations} declares exactly the codes ${owner} raises`);
    for (const [reason, status] of Object.entries(spec.status)) {
      const error = declared[reason]!(`${owner} ${reason}`);
      assert.ok(error instanceof ActionError && error.code === `${owner}.${reason}`, `${spec.declarations}.${reason} raises ${owner}.${reason}`);
      const answer = actionErrorResponse(error);
      const step = DECLARED_STEPS[`${owner}.${reason}`], recovery = step ? { recovery: step } : {};
      assert.deepEqual([answer.status, answer.body], [status, { error: `${owner} ${reason}`, code: `${owner}.${reason}`, ...recovery }], `${owner}.${reason}`);
    }
  }
});

// The platform's own codes: one status for one kind of failure, whichever plugin the person was in.
const PLATFORM_STATUS: Readonly<Record<string, number>> = {
  "actions.input_invalid": 400, "actions.forbidden": 403, "actions.scope_mismatch": 403, "actions.owner_mismatch": 403, "actions.plugin_disabled": 403,
  "actions.missing": 404, "actions.subject_changed": 409, "actions.input_too_large": 413, "actions.cancelled": 499, "actions.execution_failed": 500,
  "actions.connection_required": 503, "actions.model_required": 503, "actions.unredeemed": 503,
};

test("a platform code answers the same status, error and recovery at all six document plugins", () => {
  for (const owner of OWNERS) {
    for (const [code, status] of Object.entries(PLATFORM_STATUS)) {
      const answer = actionErrorResponse(new ActionError(code, "测试消息", { text_key: "" }));
      // A code whose meaning implies the person's next step carries it in the body (`platformErrorRecovery`).
      const recovery = platformErrorRecovery(code);
      assert.deepEqual([owner, code, answer.status, answer.body], [owner, code, status, { error: "测试消息", code, ...(recovery ? { recovery } : {}) }]);
    }
  }
});

test("a failure with no code of ours is a bug or an outage: 500 actions.execution_failed with common.error.internal and never leaks raw Error.message (Ruling A6 / C-02)", () => {
  const error = actionErrorResponse(null).body.error;
  assert.match(error, /^Action .*fail[a-z]*$/i);
  const hidden = { status: 500, body: { error, code: "actions.execution_failed", text_key: "common.error.internal" } };
  for (const owner of OWNERS) {
    assert.deepEqual(actionErrorResponse(new Error("boom")), hidden, `${owner}: a plain Error`);
    assert.deepEqual(actionErrorResponse(Object.assign(new Error("磁盘上没有这个文件"), { code: "ENOENT" })), hidden, `${owner}: a system error code`);
    assert.deepEqual(actionErrorResponse("a thrown string"), hidden, `${owner}: not an Error`);
  }
});

// The declared body limit of each Runtime edge's create route; Lingguang accepts files up to 36 MB, a Dataset table route a whole table of 8 MB.
const BODY_LIMIT: Readonly<Record<Owner, number>> = { pages: 15_000_000, ppt: 1_000_000, dataset: 8_000_000, form: 1_000_000, lingguang: 36_000_000, workflows: 400_000 };

test("a request body that is too large answers 413 and one that is not JSON answers 400, each with its platform code", async t => {
  const factories = { pages: pagesRoutes, ppt: pptRoutes, dataset: datasetRoutes, form: formRoutes, workflows: workflowsRoutes };
  for (const owner of OWNERS) {
    const raw = owner === "lingguang" ? await (async () => {
      const edge = await serveLingguang(t);
      return async (body: string): Promise<NativeHttpAnswer> => {
        const response = await edge.rawRequest(edge.path, { method: "POST", raw: body });
        return { status: response.status, body: await response.json() as Record<string, unknown> };
      };
    })() : await (async () => { const edge = await factories[owner](t); return (body: string) => edge.raw("", body); })();
    const large = await raw(JSON.stringify({ padding: " ".repeat(BODY_LIMIT[owner] + 100_000) }));
    assert.deepEqual([owner, large.status, large.body.code, large.body.details], [owner, 413, "actions.input_too_large", { max_bytes: BODY_LIMIT[owner] }]);
    const broken = await raw("{not json");
    assert.deepEqual([owner, broken.status, broken.body], [owner, 400, { error: pageText("zh")("common.error.invalid"), code: "actions.input_invalid", text_key: "common.error.invalid" }]);
  }
});

test("owner details travel in details and nowhere else", () => {
  const answer = actionErrorResponse(new ActionError("actions.forbidden", "不可以", { text_key: "", details: { reason: "stale", version: 3 } }));
  assert.deepEqual(answer, { status: 403, body: { error: "不可以", code: "actions.forbidden", details: { reason: "stale", version: 3 } } });
});

test("RAC-31 RAC-33 Lingguang Runtime stream keeps failure code/details; rejected bodies never open a stream", async t => {
  let failure: unknown;
  const f = await serveLingguang(t, { completeText: async () => { throw failure; } });
  const { spark } = await f.http<{ spark: { id: string } }>("", { title: "Error test" });
  const { conversation } = await f.http<{ conversation: { id: string } }>("/conversations", { spark_ids: [spark.id] });
  const reply = `/conversations/${conversation.id}/messages`;
  // The raise's message is for developers; the stream line carries the dictionary words for the code (its own sentence, else its kind's).
  for (const [error, words] of [
    [new ActionError("material.output_too_large", "Extracted text is over the size limit", { text_key: "", kind: "invalid", details: { max_characters: 2_000_000, unit: "characters" } }), pageText("zh")("common.error.invalid")],
    [new ActionError("actions.connection_required", "No text model is configured", { text_key: "" }), pageText("zh")("common.error.connection-required")],
  ] as const) {
    failure = error;
    const response = await f.request(reply, { body: "继续" });
    const last = lines(await response.text()).at(-1)!;
    const expected = actionErrorResponse(error);
    assert.notEqual(words, expected.body.error, "the words are not the raise's message");
    assert.deepEqual([last.type, last.status, last.error, last.code, last.details], ["error", expected.status, words, expected.body.code, expected.body.details]);
    assert.equal(typeof last.call_id, "string", "a dispatched failure carries its diagnostic id");
  }
  for (const suffix of ["", "/material", "/source", reply]) {
    const oversized = await f.request(suffix, { padding: " ".repeat(36_100_000) });
    assert.equal(oversized.status, 413, suffix);
    assert.doesNotMatch(oversized.headers.get("content-type") ?? "", /ndjson/);
    assert.equal((await oversized.json() as { code: string }).code, "actions.input_too_large");
    const raw = await f.rawRequest(f.path + suffix, { method: "POST", raw: "{not json" });
    assert.deepEqual([raw.status, (await raw.json() as { code: string }).code], [400, "actions.input_invalid"]);
  }
});

function lines(text: string): Array<Record<string, unknown>> {
  return text.trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
}

// Real routes, real stores: every document plugin now uses the Host Runtime edge.

const MISSING = "00000000-0000-4000-8000-000000000000";

/** Forms on the Plugin Runtime (W4-04): a project in a test Home, reached under its `/api/plugins/320281a5-951e-4d88-8059-982a0578e75e/forms`, as the page reaches it. */
async function formRoutes(t: test.TestContext) {
  const home = await openTestHome(t);
  const project = await home.createProject("Form error model", [builtinPluginUuid("form")]);
  const forms = `/projects/${project.project_id}/api/plugins/320281a5-951e-4d88-8059-982a0578e75e/forms`;
  /** One request as the page sends it, with its raw body; the answer as it comes back. */
  const raw = async (path: string, body: string): Promise<NativeHttpAnswer> => {
    const response = await fetch(home.origin + forms + path, { method: "POST", body, headers: { "content-type": "application/json", origin: home.origin,
      "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": randomUUID() } });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  return { raw, post: (path: string, body: unknown) => raw(path, JSON.stringify(body)) };
}

/** Dataset on the Plugin Runtime (W5-01): a project in a test Home, under `/api/plugins/2c190cf4-acdf-4090-b805-ddfbc6327da3/datasets`. */
async function datasetRoutes(t: test.TestContext) {
  const home = await openTestHome(t);
  const project = await home.createProject("Dataset error model", [builtinPluginUuid("dataset")]);
  const base = `/projects/${project.project_id}/api/plugins/2c190cf4-acdf-4090-b805-ddfbc6327da3/datasets`;
  const raw = async (path: string, body: string): Promise<NativeHttpAnswer> => {
    const response = await fetch(home.origin + base + path, { method: "POST", body, headers: { "content-type": "application/json", origin: home.origin,
      "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": randomUUID() } });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  return { raw, post: (path: string, body: unknown) => raw(path, JSON.stringify(body)) };
}

/** Workflows on the Plugin Runtime (W5-01): a project in a test Home, under `/api/plugins/738c293f-f4f6-4752-9526-2580d65c2ae4/workflows`. */
async function workflowsRoutes(t: test.TestContext) {
  const home = await openTestHome(t);
  const project = await home.createProject("Workflows error model", [builtinPluginUuid("workflows")]);
  const base = `/projects/${project.project_id}/api/plugins/738c293f-f4f6-4752-9526-2580d65c2ae4/workflows`;
  const raw = async (path: string, body: string): Promise<NativeHttpAnswer> => {
    const response = await fetch(home.origin + base + path, { method: "POST", body, headers: { "content-type": "application/json", origin: home.origin,
      "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": randomUUID() } });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  return { raw, post: (path: string, body: unknown) => raw(path, JSON.stringify(body)) };
}

/** PPT on the Plugin Runtime (W5-01): a project in a test Home, under `/api/plugins/a1be8c16-c50b-45ea-9235-3bc9a4df9e89/ppt`. */
async function pptRoutes(t: test.TestContext) {
  const home = await openTestHome(t);
  const project = await home.createProject("PPT error model", [builtinPluginUuid("ppt")]);
  const base = `/projects/${project.project_id}/api/plugins/a1be8c16-c50b-45ea-9235-3bc9a4df9e89/ppt`;
  const raw = async (path: string, body: string): Promise<NativeHttpAnswer> => {
    const response = await fetch(home.origin + base + path, { method: "POST", body, headers: { "content-type": "application/json", origin: home.origin,
      "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": randomUUID() } });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  return { raw, post: (path: string, body: unknown) => raw(path, JSON.stringify(body)) };
}

/** Pages on the Plugin Runtime (W5-01): a project in a test Home, under `/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages`. */
async function pagesRoutes(t: test.TestContext) {
  const home = await openTestHome(t);
  const project = await home.createProject("Pages error model", [builtinPluginUuid("pages")]);
  const base = `/projects/${project.project_id}/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages`;
  const raw = async (path: string, body: string): Promise<NativeHttpAnswer> => {
    const response = await fetch(home.origin + base + path, { method: "POST", body, headers: { "content-type": "application/json", origin: home.origin,
      "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": randomUUID() } });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  return { raw, post: (path: string, body: unknown) => raw(path, JSON.stringify(body)) };
}

test("real routes: a record that is not there is 404 <owner>.not_found at Pages, PPT, Dataset, Form and Workflows", async t => {
  const workflows = await (await workflowsRoutes(t)).post(`/${MISSING}/delete`, {});
  assert.deepEqual([workflows.status, workflows.body.code, workflows.body.text_key], [404, "workflows.not_found", "workflows.error.not-found"], JSON.stringify(workflows.body));
  const page = await (await pagesRoutes(t)).post(`/${MISSING}/delete`, {});
  assert.deepEqual([page.status, page.body.code], [404, "pages.not_found"], JSON.stringify(page.body));
  const ppt = await (await pptRoutes(t)).post(`/${MISSING}/delete`, {});
  assert.deepEqual([ppt.status, ppt.body.code], [404, "ppt.not_found"], JSON.stringify(ppt.body));
  const table = await (await datasetRoutes(t)).post(`/${MISSING}/delete`, {});
  assert.deepEqual([table.status, table.body.code], [404, "dataset.not_found"], JSON.stringify(table.body));
  const form = await (await formRoutes(t)).post(`/${MISSING}/delete`, {});
  assert.deepEqual([form.status, form.body.code], [404, "form.not_found"], JSON.stringify(form.body));
  const sparks = await serveLingguang(t);
  const missingSpark = await sparks.request(`/${MISSING}`, { title: "x" });
  assert.deepEqual([missingSpark.status, (await missingSpark.json() as { code: string }).code], [404, "lingguang.not_found"]);
});

test("BSH-09 Runtime document routes reject mismatching query or body project fields without writing", async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Document request project", ["pages", "ppt", "dataset", "form", "workflows", "lingguang"].map(builtinPluginUuid));
  const other = await home.createProject("Other document project", ["pages", "ppt", "dataset", "form", "workflows", "lingguang"].map(builtinPluginUuid));
  const owners = [["dataset", "datasets"], ["form", "forms"], ["pages", "pages"], ["ppt", "ppt"], ["lingguang", "sparks"]];
  // Every plugin's route refuses another project with the SDK's one shared sentence, in the page's language.
  const refusal = { status: 403, code: "actions.scope_mismatch", message: pageText("zh")("common.error.project-mismatch") };
  for (const [owner, route] of owners) {
    const path = `/projects/${project.project_id}/api/plugins/${builtinPluginUuid(owner)}/${route}`;
    const otherPath = `/projects/${other.project_id}/api/plugins/${builtinPluginUuid(owner)}/${route}`;
    const before = await home.web.get(path);
    const beforeOther = await home.web.get(otherPath);
    await assert.rejects(home.web.post(`${path}?project_id=${encodeURIComponent(other.project_id)}`, { title: "Forbidden query", project_id: project.project_id }), refusal);
    await assert.rejects(home.web.post(`${path}?project_id=${encodeURIComponent(project.project_id)}`, { title: "Forbidden body", project_id: other.project_id }), refusal);
    assert.deepEqual(await home.web.get(path), before, owner);
    assert.deepEqual(await home.web.get(otherPath), beforeOther, owner);
  }
});

test("real routes: a save made on a version another writer has since changed merges at PPT, Dataset and Form (决定 70); at Workflows the last save stands (D6)", async t => {
  const recordOf = (body: Record<string, unknown>) => Object.values(body).find((value): value is { id: string; version: number; title: string; description: string } =>
    typeof value === "object" && value !== null && "id" in value && "version" in value);
  for (const [owner, routes] of [["form", await formRoutes(t)], ["dataset", await datasetRoutes(t)], ["ppt", await pptRoutes(t)]] as const) {
    const created = await routes.post("", { title: "原稿" });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const read = recordOf(created.body);
    assert.ok(read, `${owner} answers the record it created`);
    const other = await routes.post(`/${read.id}`, { description: "别处改的说明", read_version: read.version });
    assert.equal(other.status, 200, JSON.stringify(other.body));
    const late = await routes.post(`/${read.id}`, { title: "改过", read_version: read.version });
    assert.equal(late.status, 200, `${owner}: ${JSON.stringify(late.body)}`);
    const merged = recordOf(late.body);
    assert.deepEqual([merged?.title, merged?.description], ["改过", "别处改的说明"], owner);
  }
  const flows = await workflowsRoutes(t);
  const workflow = await flows.post("", { title: "流程" });
  assert.equal(workflow.status, 200, JSON.stringify(workflow.body));
  const saved = workflow.body.workflow as { workflow_id: string };
  for (const title of ["改过", "别处又改过"]) {
    const answer = await flows.post(`/${saved.workflow_id}`, { title });
    assert.deepEqual([answer.status, (answer.body.workflow as { title: string }).title], [200, title], JSON.stringify(answer.body));
  }
});

test("real routes: a publish in an environment with no publisher is refused by the plugin's availability object: 409 <owner>.unavailable at Pages, PPT, Dataset and Form", async t => {
  // W3-02-G1-02: the owner classifies its availability refusal as conflict; Kernel and HTTP preserve it without publishing or changing the draft.
  const home = await mkdtemp(join(tmpdir(), "document-error-model-publish-"));
  const pages = openPagesStore(home, "a"), ppt = openPptStore(home, "a"), dataset = openDatasetStore(home, "a"), form = openFormStore(home, "a");
  // Forms' routes are its Runtime ones now, and that Runtime always gives it the 成果 service: with no publisher its action is refused by the
  // same availability object, and its route answers that with the SDK's `actionErrorResponse`.
  const formPorts = formTestPorts(form, "a");
  t.after(async () => { pages.close(); ppt.close(); dataset.close(); form.close(); await rm(home, { recursive: true, force: true }); });
  const pagesPorts = pagesTestPorts(pages, "a");
  const { document: draftPage } = await pagesPorts.actions.invoke(pagesActions.create, { title: "原稿" });
  const pageAnswer = await pagesPorts.actions.invoke(pagesActions.artifactPin, { subject_id: draftPage.id }).then(() => null, (error: unknown) => actionErrorResponse(error));
  assert.deepEqual([pageAnswer?.status, pageAnswer?.body.code], [409, "pages.unavailable"], JSON.stringify(pageAnswer?.body));
  assert.deepEqual(pages.get(draftPage.id), draftPage, "pages: the refusal keeps the persisted draft unchanged");
  const datasetPorts = datasetTestPorts(dataset, "a");
  const { dataset: draftTable } = await datasetPorts.actions.invoke(datasetActions.create, { title: "原稿" });
  const tableAnswer = await datasetPorts.actions.invoke(datasetActions.artifactPin, { subject_id: draftTable.id }).then(() => null, (error: unknown) => actionErrorResponse(error));
  assert.deepEqual([tableAnswer?.status, tableAnswer?.body.code], [409, "dataset.unavailable"], JSON.stringify(tableAnswer?.body));
  assert.deepEqual(dataset.get(draftTable.id), draftTable, "dataset: the refusal keeps the persisted draft unchanged");
  const pptPorts = pptTestPorts(ppt, "a");
  const { presentation: draftDeck } = await pptPorts.actions.invoke(pptActions.create, { title: "原稿" });
  const deckAnswer = await pptPorts.actions.invoke(pptActions.artifactPin, { subject_id: draftDeck.id }).then(() => null, (error: unknown) => actionErrorResponse(error));
  assert.deepEqual([deckAnswer?.status, deckAnswer?.body.code], [409, "ppt.unavailable"], JSON.stringify(deckAnswer?.body));
  assert.deepEqual(ppt.get(draftDeck.id), draftDeck, "ppt: the refusal keeps the persisted draft unchanged");
  const { form: draft } = await formPorts.actions.invoke(formActions.create, { title: "原稿" });
  const answer = await formPorts.actions.invoke(formActions.artifactPin, { subject_id: draft.id }).then(() => null, (error: unknown) => actionErrorResponse(error));
  assert.deepEqual([answer?.status, answer?.body.code, answer?.body.text_key], [409, "form.unavailable", "form.error.fixed-unavailable"], JSON.stringify(answer?.body));
  assert.deepEqual(form.get(draft.id), draft, "form: the refusal keeps the persisted draft unchanged");
});

test("W5-01-PPT-02: real routes: PPT's Runtime edge reads up to the 1 MB its routes declare, answers more with 413 and a broken body with 400", async t => {
  const decks = await pptRoutes(t);
  const large = await decks.raw("", JSON.stringify({ title: "大", padding: " ".repeat(1_000_000) }));
  assert.deepEqual([large.status, large.body.code, large.body.details], [413, "actions.input_too_large", { max_bytes: 1_000_000 }]);
  const broken = await decks.raw("", "{not json");
  assert.deepEqual([broken.status, broken.body.code], [400, "actions.input_invalid"], JSON.stringify(broken.body));
  const created = await decks.post("", { title: "边界" });
  assert.equal(created.status, 200, JSON.stringify(created.body));
});

test("W5-01-WORKFLOWS-02: real routes: Workflows' Runtime edge reads up to the 400,000 bytes its routes declare, answers more with 413 and a broken body with 400", async t => {
  const flows = await workflowsRoutes(t);
  const large = await flows.raw("", JSON.stringify({ title: "大", padding: " ".repeat(400_000) }));
  assert.deepEqual([large.status, large.body.code, large.body.details], [413, "actions.input_too_large", { max_bytes: 400_000 }]);
  const broken = await flows.raw("", "{not json");
  assert.deepEqual([broken.status, broken.body.code], [400, "actions.input_invalid"], JSON.stringify(broken.body));
  // Below the route's 400,000 (smaller than the 12 MiB plugin route default) a request still comes in, and the route passes on only the fields it names.
  const created = await flows.post("", { title: "边界", padding: " ".repeat(300_000) });
  assert.equal(created.status, 200, JSON.stringify(created.body));
});

test("W5-01-PAGES-02: document creation accepts exactly 15 MB, folders retain 1 MB, broken JSON returns 400", async t => {
  const documents = await pagesRoutes(t);
  const payload = JSON.stringify({ title: "大" });
  const atLimit = payload + " ".repeat(15_000_000 - Buffer.byteLength(payload));
  const accepted = await documents.raw("", atLimit);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  const large = await documents.raw("", atLimit + " ");
  assert.deepEqual([large.status, large.body.code, large.body.details], [413, "actions.input_too_large", { max_bytes: 15_000_000 }]);
  const folder = await documents.raw("/folders", payload + " ".repeat(1_000_001 - Buffer.byteLength(payload)));
  assert.deepEqual([folder.status, folder.body.code, folder.body.details], [413, "actions.input_too_large", { max_bytes: 1_000_000 }]);
  const broken = await documents.raw("", "{not json");
  assert.deepEqual([broken.status, broken.body.code], [400, "actions.input_invalid"], JSON.stringify(broken.body));
  const created = await documents.post("", { title: "边界" });
  assert.equal(created.status, 200, JSON.stringify(created.body));
});

test("real routes: Form's Runtime edge reads up to the 1 MB its routes declare, answers more with 413 and a broken body with 400", async t => {
  // The Host's Form edge read 1,000,000 bytes; on the Runtime each route declares it (`max_body_bytes`), below the 12 MiB plugin route default.
  const forms = await formRoutes(t);
  const large = await forms.raw("", JSON.stringify({ title: "大", padding: " ".repeat(1_000_000) }));
  assert.deepEqual([large.status, large.body.code, large.body.details], [413, "actions.input_too_large", { max_bytes: 1_000_000 }]);
  const broken = await forms.raw("", "{not json");
  assert.deepEqual([broken.status, broken.body.code], [400, "actions.input_invalid"], JSON.stringify(broken.body));
  // Between the two limits a request still comes in: an answer file of 300,000 characters, which the action takes up to 400,000.
  const created = await forms.post("", { title: "导入" });
  const form = (created.body as { form: { id: string; version: number } }).form;
  const imported = await forms.raw(`/${form.id}/answers`, JSON.stringify({ files: [{ name: "big.molis-answer.json", content: " ".repeat(300_000) }] }));
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  assert.equal((imported.body as { rejected: unknown[] }).rejected.length, 1, "read and judged by Form, not refused at the edge");
});

test("real routes: Dataset's Runtime edge reads up to the 8 MB its table routes declare, answers more with 413 and a broken body with 400", async t => {
  const datasets = await datasetRoutes(t);
  // Create, update and import carry a whole table, so they take up to 8,000,000 bytes; the other routes keep 1,000,000.
  const large = await datasets.raw("", JSON.stringify({ title: "大", padding: " ".repeat(8_000_000) }));
  assert.deepEqual([large.status, large.body.code, large.body.details], [413, "actions.input_too_large", { max_bytes: 8_000_000 }]);
  const broken = await datasets.raw("", "{not json");
  assert.deepEqual([broken.status, broken.body.code], [400, "actions.input_invalid"], JSON.stringify(broken.body));
  // Below the route's 8,000,000, a CSV of 300,000 characters still comes in.
  const created = await datasets.post("", { title: "导入" });
  const table = (created.body as { dataset: { id: string; version: number } }).dataset;
  const imported = await datasets.raw(`/${table.id}/import-csv`, JSON.stringify({ csv: "名称\n" + "a".repeat(300_000)}));
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
});

test("MCP action port preserves the Pages refusal code and the key for the missing document", async t => {
  const home = await mkdtemp(join(tmpdir(), "document-error-model-mcp-"));
  const store = openPagesStore(home, "a");
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const service = new ActionService();
  service.registerProvider({ provider: { provider_id: pagesManifest.plugin_uuid, title: "Pages", kind: "plugin", project_id: "a" }, definitions: pagesManifest.actions!,
    handlers: [...createPagesActionHandlers({ ...ownPartitionStores(run => run(store)), prepareImport: async () => { throw new Error("Import is not used by this fixture"); },
      modelAvailability: () => ({ available: false, code: "actions.model_required", reason: "No text model", text_key: "common.error.model-required" }) }),
      ...createPagesContentHandlers(bindActionClient(service, () => ({ actor_id: "mcp-client", project_id: "a", audience: "mcp", principal: { kind: "mcp_client", client_id: "mcp-client" }, permissions: PAGES_ACTION_PERMISSIONS })))] });
  const caller = (): ActionCallContext => ({ actor_id: "mcp-client", project_id: "a", audience: "mcp", principal: { kind: "mcp_client", client_id: "mcp-client" }, permissions: PAGES_ACTION_PERMISSIONS });
  const ports = createActionMcpPorts({ service, context: caller, serverInfo: { name: "pages-edge", version: "1" } });
  const call = async (action: Parameters<typeof actionMcpToolName>[0], args: Record<string, unknown>) => {
    const reply = await handleMcpMessage({ id: 1, method: "tools/call", params: { name: actionMcpToolName(action), arguments: args } }, ports);
    const result = reply!.result as { isError: boolean; content: Array<{ text: string }> };
    return { isError: result.isError, ...(result.isError ? JSON.parse(result.content[0]!.text) as { code: string; error: string; text_key: string } : {}) };
  };
  const { error, ...refusal } = await call(pagesActions.get, { id: "no-such-document" });
  assert.deepEqual(refusal, { isError: true, code: "pages.not_found", text_key: "pages.error.not-found" });
  assert.ok(error?.trim());
});

test("no document plugin exports its old error class or route-error mapper", async () => {
  for (const owner of OWNERS) {
    const spec = SPECS[owner];
    const module = await import(spec.pkg) as Record<string, unknown>;
    for (const name of spec.removed) assert.equal(name in module, false, `${spec.pkg} no longer exports ${name}`);
  }
});
