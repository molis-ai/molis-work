import { pageText } from "./fixtures/page-text.js";
import { createMcpClientProof } from "@molis-ai/molis-work-app-local-host/testing";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { ActionError, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindSearchEntriesHandler, defineFragmentOffersAction, defineObjectMoveAction, defineSearchEntriesAction, defineSubjectContextAction, subjectContext } from "@molis-ai/molis-work-plugin-sdk";
import { searchActions } from "@molis-ai/molis-work-contracts/services/search";
import { recordedCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { openTestHome } from "./fixtures/test-home.js";
import { chinesePagePacks, pageTextForPacks } from "./fixtures/page-text-packs.js";

const command: ActionDefinition<Record<string, never>, null> = {
  capability_id: "example.platform.save", operation: "command", action: {
    title: "Save", description: "A rejected write", kind: "operation", effect: "local_write", scope: "project", audiences: ["mcp"],
    permissions: [], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "null" },
  },
};

test("W3-02-G1-01 real gateway preserves owner kind and details and marks only the matching recorded failure", { timeout: 60_000 }, async t => {
  const { host, home, origin, controlToken, createProject, grant, mcp } = await openTestHome(t);
  const project = await createProject("Gateway errors");
  const details = { current_version: 3, call_id: "owner-data-only", code: "owner-data-only" };
  let failure: unknown = new ActionError("example.stale", "The source record changed", { kind: "conflict", details, text_key: "common.error.conflict" });
  const writes: string[] = [];
  await host.withProject(project.reference, () => host.actionRegistry(project.reference).registerProvider({
    provider: { provider_id: "example-platform", title: "Example", kind: "plugin", plugin_id: "0716fa0f-6cdb-4a83-8045-e6001e3abcd9" },
    definitions: [command], handlers: [{ ...command, handle: () => { if (failure) throw failure; writes.push("saved"); return null; } }],
  }));
  const clientId = "runtime:platform-errors";
  await grant(clientId, project.project_id, [command]);
  const { client, caller } = await mcp(clientId, project.project_id);
  const homeId = createHash("sha256").update(home).digest("hex");
  const send = (body: Record<string, unknown>) => fetch(origin + "/api/internal/action-service", { method: "POST", headers: {
    origin, "content-type": "application/json", "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID(),
    "x-molis-work-client-proof": createMcpClientProof(home, clientId, home, typeof body.instance_id === "string" ? body.instance_id : null),
    "x-molis-work-operation": String(body.operation),
  }, body: JSON.stringify({ home_id: homeId, project_id: project.project_id, ...body }) });
  const directory = await send({ operation: "discover" });
  const { instance_id } = await directory.json();
  const rawId = randomUUID();
  const denied = await send({ operation: "invoke", instance_id, call_id: rawId, capability: { capability_id: command.capability_id }, input: {} });
  assert.equal(denied.status, 409);
  assert.deepEqual(await denied.json(), { error: pageText("zh")("common.error.conflict"), code: "example.stale", text_key: "common.error.conflict", details, call_id: rawId });
  assert.equal(denied.headers.get("x-molis-work-call-id"), rawId);
  assert.equal(host.callLog!.find(rawId).length, 1);
  const forwardedId = randomUUID();
  await withCallId(forwardedId, async () => {
    await assert.rejects(client.invoke(caller, command, {}), (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.deepEqual([error.code, error.message, error.kind, error.details, error.text_key], ["example.stale", pageText("zh")("common.error.conflict"), "conflict", details, "common.error.conflict"]);
      return true;
    });
    assert.equal(recordedCallId(), forwardedId, "the matching Host row is marked before the client throws");
  });
  assert.equal(host.callLog!.find(forwardedId).length, 1);
  const doorId = randomUUID();
  const malformed = await send({ operation: "invoke", instance_id, call_id: doorId, capability: "not a reference", input: {} });
  assert.equal(malformed.status, 400);
  assert.equal(Object.hasOwn(await malformed.json(), "call_id"), false);
  assert.equal(malformed.headers.get("x-molis-work-call-id"), null);
  assert.deepEqual(host.callLog!.find(doorId), []);
  failure = Object.assign(new Error("存储读取失败"), { code: "EIO", details: { private_driver: "not owner data" } });
  const internal = await send({ operation: "invoke", instance_id, call_id: randomUUID(), capability: { capability_id: command.capability_id }, input: {} });
  assert.equal(internal.status, 500);
  const internalBody = await internal.json();
  assert.deepEqual([internalBody.error, internalBody.code], ["暂时无法完成这项操作，请稍后重试。", "actions.execution_failed"]);
  assert.ok(!JSON.stringify(internalBody).includes("存储读取失败"), "Ruling A6 / C-02: raw EIO error message is not exposed");
  assert.equal(Object.hasOwn(internalBody, "details"), false);
  assert.deepEqual(writes, [], "no refused gateway call writes business data");
});

test("W3-02-G1-03/04 real platform routes reject JSON and UTF-8 byte overflow before any action or diagnostic row", { timeout: 60_000 }, async t => {
  const { host, origin, controlToken, createProject } = await openTestHome(t);
  const project = await createProject("Platform body limits");
  await host.withProject(project.reference, () => undefined);
  const prefix = `/projects/${project.project_id}`;
  const post = (path: string, body: string) => fetch(origin + prefix + path, { method: "POST", headers: {
    origin, "content-type": "application/json", "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID(),
  }, body });
  const text = JSON.stringify({ pane_id: "body-limit", padding: "中".repeat(85_320) });
  const limitBytes = 256 * 1024;
  const atLimit = text + " ".repeat(limitBytes - Buffer.byteLength(text, "utf8"));
  const aboveLimit = atLimit + "中";
  assert.ok(aboveLimit.length < limitBytes, "the rejected input is below the limit in JavaScript characters");
  const rows = host.callLog!.recent(1000);
  for (const path of ["/api/home/actions/prepare", "/api/search/query", "/api/placement/move", "/api/contextual/cancel"]) {
    const malformed = await post(path, "{");
    assert.equal(malformed.status, 400, path);
    assert.deepEqual(await malformed.json(), { error: pageText("zh")("common.error.invalid"), code: "actions.input_invalid", text_key: "common.error.invalid" });
    const large = await post(path, aboveLimit);
    assert.equal(large.status, 413, path);
    const refused = await large.json() as { code: string; details: { max_bytes: number } };
    assert.deepEqual([refused.code, refused.details], ["actions.input_too_large", { max_bytes: limitBytes }]);
    assert.equal(malformed.headers.get("x-molis-work-call-id"), null);
    assert.equal(large.headers.get("x-molis-work-call-id"), null);
  }
  assert.deepEqual(host.callLog!.recent(1000), rows, "reader refusals cannot execute an action, write its facts or manufacture a recorded number");
  const accepted = await post("/api/contextual/cancel", atLimit);
  assert.equal(accepted.status, 200, "exactly 256 KiB of UTF-8 still reaches the original cancel operation");
  assert.deepEqual(await accepted.json(), { ok: true });
  const empty = await post("/api/home/actions/prepare", "");
  assert.equal(empty.status, 400);
  const emptyBody = await empty.json() as { code: string; text_key: string; error: string };
  assert.deepEqual([emptyBody.code, emptyBody.text_key, emptyBody.error], ["actions.input_invalid", "common.input-mismatch.required", pageText("zh")("common.input-mismatch.required", { field: "subject" })], "empty input still decodes to an object before owner validation");
  for (const path of ["/api/search/query", "/api/placement/move", "/api/contextual/cancel"]) {
    const method = await fetch(origin + prefix + path);
    assert.equal(method.status, 405);
    assert.deepEqual(await method.json(), { error: pageText("zh")("common.error.method-not-allowed") });
  }
});

test("W3-02-G1-03 real Home, Placement and Contextual routes preserve owner details, trusted recorded numbers and unknown failure messages", { timeout: 60_000 }, async t => {
  const { host, origin, controlToken, createProject } = await openTestHome(t);
  const project = await createProject("Platform owner failures"), target = await createProject("Move target");
  const reader = defineSubjectContextAction("example.platform.subject", "example_note", "Example note", []);
  const mover = defineObjectMoveAction("example.platform.move", ["example_note"], "Example note", []);
  const write = { ...command, capability_id: "example.platform.write", action: {
    ...command.action, audiences: ["user" as const], subject_kinds: ["example_note"], input_schema: {
      type: "object", properties: { id: { type: "string" } }, required: ["id"],
    },
  } } as ActionDefinition<{ id: string }, null>;
  const offers = defineFragmentOffersAction("example.platform.fragment", ["example_note"], "Example note", [], [{
    offer_id: "check", title: "检查", intent: "understand", apply: "result", hint: "检查这段内容", granularities: ["range"],
    action: { capability_id: write.capability_id },
  }]);
  const note = { id: "note-1", project_id: project.project_id, body: "原有正文" };
  const details = { current_version: 4, call_id: "owner-data-only", code: "owner-data-only" };
  let failure: unknown = new ActionError("example.stale", "The source record changed", { kind: "conflict", details, text_key: "common.error.conflict" });
  const writes: string[] = [];
  await host.withProject(project.reference, () => host.actionRegistry(project.reference).registerProvider({
    provider: { provider_id: "example-platform", title: "Example", kind: "plugin", plugin_id: "0716fa0f-6cdb-4a83-8045-e6001e3abcd9", project_id: project.project_id },
    definitions: [reader, mover, offers, write], handlers: [
      { ...reader, handle: () => { return subjectContext({ subject: { kind: "example_note", id: note.id },
        revision: "1", title: "Example note", content: note.body, project_id: note.project_id }); } },
      { ...mover, handle: () => { if (failure) throw failure; writes.push("moved"); return { subject: { kind: "example_note", id: note.id }, project_id: target.project_id, revision: "2" }; } },
      { ...offers, handle: () => { throw failure; } },
      { ...write, handle: () => { writes.push("written"); return null; } },
    ],
  }));
  const post = (path: string, body: unknown) => fetch(`${origin}/projects/${project.project_id}${path}`, { method: "POST", headers: {
    origin, "content-type": "application/json", "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID(),
  }, body: JSON.stringify(body) });
  const focus = { context_id: "g1-note", plugin_id: "0716fa0f-6cdb-4a83-8045-e6001e3abcd9", activity: "selecting", granularity: "range",
    object: { kind: "example_note", id: note.id }, targets: [{ kind: "text_range", text: note.body }] };
  const candidates = await post("/api/contextual/candidates", { pane_id: "g1-note", focus });
  assert.equal(candidates.status, 200);
  const { plan } = await candidates.json();
  const offered = plan.candidates.find((item: { offer_id: string }) => item.offer_id === "check");
  assert.ok(offered, "the actual directory offers the declared fragment choice");
  const paths = [
    ["/api/placement/move", { object: { kind: "example_note", id: note.id, project_id: project.project_id }, to_project_id: target.project_id }],
    ["/api/contextual/prepare", { pane_id: "g1-note", focus, key: offered.key, request_id: "g1-prepare" }],
  ] as const;
  for (const [path, body] of paths) {
    const refused = await post(path, body), answer = await refused.json();
    assert.equal(refused.status, 409, `${path}: ${JSON.stringify(answer)}`);
    assert.deepEqual({ error: answer.error, code: answer.code, details: answer.details }, { error: pageText("zh")("common.error.conflict"), code: "example.stale", details });
    assert.equal(answer.call_id, refused.headers.get("x-molis-work-call-id"));
    assert.notEqual(answer.call_id, details.call_id);
    assert.ok(host.callLog!.find(answer.call_id).some(row => row.code === "example.stale"), "only the Host's recorded number appears at the top");
  }
  failure = Object.assign(new Error("存储暂时读不到"), { code: "EIO", details: { driver: "private" } });
  for (const [path, body] of paths) {
    const refused = await post(path, body), answer = await refused.json();
    assert.equal(refused.status, 500, `${path}: ${JSON.stringify(answer)}`);
    assert.deepEqual([answer.error, answer.code], ["暂时无法完成这项操作，请稍后重试。", "actions.execution_failed"]);
    assert.ok(!JSON.stringify(answer).includes("存储暂时读不到"), "Ruling A6 / C-02: raw EIO error message is not exposed");
    assert.equal(Object.hasOwn(answer, "details"), false);
  }
  const same = await post("/api/placement/move", { object: { kind: "example_note", id: note.id, project_id: project.project_id }, to_project_id: project.project_id });
  assert.equal(same.status, 400, "the existing same_location classification is invalid, including through HTTP");
  const sameBody = await same.json();
  assert.equal(sameBody.code, "placement.same_location");
  assert.equal(sameBody.text_key, "workbench.index.s-already-here");
  assert.equal(sameBody.error, pageTextForPacks("zh", chinesePagePacks())(sameBody.text_key));
  assert.deepEqual(writes, [], "a failed prepare or move never executes a write or a prepared action");
  assert.equal(note.body, "原有正文");
  const described = await post("/api/placement/describe", { object: { kind: "example_note", id: note.id, project_id: project.project_id } });
  assert.equal(described.status, 200, "a readable object's normal business result remains successful");
  assert.equal((await described.json()).location.project_id, project.project_id, "a failed mover has not changed the object's placement");
});

test("W3-02-G1-03 Search and Contextual HTTP preserve real Host refusals and unknown directory failures", { timeout: 60_000 }, async t => {
  const entries = defineSearchEntriesAction("example.platform.search.entries", 
    [{ kind: "example_note", title: "Example note", surface: "example-notes" }], "Example notes", [], "project", ["user"]);
  let directoryFailure: Error | undefined;
  const { host, origin, controlToken, createProject } = await openTestHome(t, { host: {
    actionAvailability: (_caller, view) => {
      if (view.capability_id === entries.capability_id && directoryFailure) throw directoryFailure;
      if (view.capability_id !== searchActions.query.capability_id) return { available: true };
      if (directoryFailure) throw directoryFailure;
      return { available: false, code: "actions.scope_mismatch", reason: "搜索缺少当前项目运行环境", kind: "forbidden" };
    },
  } });
  const project = await createProject("Search refused scope");
  await host.withProject(project.reference, () => host.actionRegistry(project.reference).registerProvider({
    provider: { provider_id: "example-notes", title: "Example notes", kind: "system" },
    definitions: [entries], handlers: [bindSearchEntriesHandler(entries, () => [])],
  }));
  const search = () => fetch(`${origin}/projects/${project.project_id}/api/search/query`, { method: "POST", headers: {
    origin, "content-type": "application/json", "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID(),
  }, body: JSON.stringify({ query: "正文" }) });
  const response = await search();
  assert.equal(response.status, 403);
  const answer = await response.json();
  assert.deepEqual([answer.error, answer.code], [pageText("zh")("common.error.forbidden"), "actions.scope_mismatch"]);
  assert.equal(answer.call_id, response.headers.get("x-molis-work-call-id"));
  assert.ok(host.callLog!.find(answer.call_id).some(row => row.code === "actions.scope_mismatch"));
  directoryFailure = new Error("目录读取失败");
  const failedSearch = await search(), failedBody = await failedSearch.json();
  assert.equal(failedSearch.status, 500);
  assert.deepEqual([failedBody.code, failedBody.error], ["actions.execution_failed", "暂时无法完成这项操作，请稍后重试。"]);
  assert.ok(!JSON.stringify(failedBody).includes("目录读取失败"), "Ruling A6 / C-02: raw directory error message is not exposed");
  // Surfaces only ask search sources, so inject the discovery failure on an actual source.
  const rows = host.callLog!.recent(1000);
  const surfaces = await fetch(`${origin}/projects/${project.project_id}/api/contextual/surfaces`);
  assert.equal(surfaces.status, 500);
  const surfacesBody = await surfaces.json() as Record<string, unknown>;
  assert.deepEqual([surfacesBody.code, surfacesBody.error], ["actions.execution_failed", "暂时无法完成这项操作，请稍后重试。"]);
  assert.ok(!JSON.stringify(surfacesBody).includes("目录读取失败"), "Ruling A6 / C-02: raw directory error message is not exposed");
  assert.equal(surfaces.headers.get("x-molis-work-call-id"), null);
  assert.deepEqual(host.callLog!.recent(1000), rows, "directory discovery does not claim an action row");
});
