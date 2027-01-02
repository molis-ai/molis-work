import { pageText } from "./fixtures/page-text.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { ACTION_RECOVERY_SETTINGS } from "@molis-ai/molis-work-contracts/platform/actions";
import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { pluginRequest, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import {
  UI_REQUEST_CLIENT_SCRIPT,
  createUiFailureView,
  createUiRequest,
  readRefusedResponse,
  type UiFailureViewPorts,
  type UiFetchInit,
  type UiRequestPorts,
} from "@molis-ai/molis-work-ui-host";

// The one browser request helper (specs/archive/repository-anti-corruption W3-10): control headers, one-time key, errors as a message
// plus a code plus a diagnostic ID, and the button that shows and copies the ID. Everything here goes through the package's
// public entry with fake ports, the way a page, a plugin client (W5-04) or a bundled client receives them.

const ORIGIN = "http://127.0.0.1:4173";
const CALL_ID = "3f9a2c1d-8b47-4e0a-9c55-0d1f6a7b2e90";

test('PERSAF-04 scoped reads and native transport share UiRequest without replacing global fetch',async()=>{
  const original=globalThis.fetch,seen:UiFetchInit[]=[];let browserCalls=0;
  const request=createUiRequest({origin:ORIGIN,token:()=> 'page-owner',readHeaders:()=>({'x-molis-work-page-session':'page-owner'}),newKey:()=> 'one-key',readText:text=>text,
    fetch:async()=>{browserCalls++;return Response.json({browser:true});},
    intercept:(input,init)=>{if(new URL(input).pathname!=='/api/personal/status')return null;seen.push(init);return Promise.resolve(Response.json({native:true}));},
  }, UI_HOST_CLIENT_CODES);
  assert.deepEqual(await request('/api/personal/status'),{native:true});
  assert.equal(seen[0]?.headers['x-molis-work-page-session'],'page-owner');
  assert.deepEqual(await request('/api/projects'),{browser:true});assert.equal(browserCalls,1);
  await assert.rejects(request('https://other.invalid/api/personal/status'), { code: "ui_host.cross_origin" });
  assert.equal(seen.length,1,'foreign requests never reach the native bridge');
  assert.equal(globalThis.fetch,original);
});

interface Seen { readonly input: string; readonly init: UiFetchInit }
const headersOf = (seen: Seen) => seen.init.headers;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fill = pageText("zh");

function harness(answer: (seen: Seen) => Response | Promise<Response> = () => json(200, {})) {
  const seen: Seen[] = [];
  let keys = 0;
  const ports: UiRequestPorts = {
    fetch: async (input, init) => { const entry = { input, init }; seen.push(entry); return answer(entry); },
    origin: ORIGIN,
    token: () => "page-token",
    newKey: () => `key-${String(++keys).padStart(8, "0")}`,
    readText: fill,
  };
  return { seen, ports, request: createUiRequest(ports, UI_HOST_CLIENT_CODES) };
}

test("quitting waits for the pending write, keeps a refused save visible and does not repeat it", async () => {
  const answer = Promise.withResolvers<Response>();
  const read = Promise.withResolvers<Response>();
  const { request, seen } = harness(({ init }) => init.method === "GET" ? read.promise : answer.promise);
  const reading = request("/status");
  const saving = request("/schedule", { body: { title: "Weekly report" } });
  const closed = request.waitForWrites();
  let ended = false;
  void closed.then(() => { ended = true; }, () => { ended = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(ended, false);
  answer.resolve(json(503, { error: "Not stored" }));
  await Promise.all([assert.rejects(saving, { status: 503 }), assert.rejects(closed, /Write did not complete/)]);
  await request.waitForWrites();
  assert.deepEqual(seen.map(row => row.init.method), ["GET", "POST"]);
  read.resolve(json(200, {}));
  await reading;
});

test("quitting ignores AbortError on tracked writes, including inside the serialized UI_REQUEST_CLIENT_SCRIPT", async () => {
  const controller = new AbortController();
  const { request } = harness(({ init }) => new Promise((_resolve, reject) => {
    init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
  }));
  const aborted = request("/api/draft", { body: { text: "superseded" }, signal: controller.signal });
  const leaving = request.waitForWrites();
  controller.abort();
  await assert.rejects(aborted, { name: "AbortError" });
  await leaving;

  // Verify the `.toString()`-serialized script has zero module-level helper references when an AbortError occurs.
  const scriptController = new AbortController();
  const fakeDoc = {
    documentElement: { lang: "en", dataset: {} as Record<string, string | undefined> },
    querySelector: () => ({ content: "page-token" }),
    createElement: () => ({ setAttribute() {}, getAttribute: () => null, remove() {}, append() {}, textContent: "" }),
    addEventListener() {},
  };
  const sandbox: Record<string, unknown> = {
    fetch: (_input: string, init: { signal?: AbortSignal }) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    }),
    location: { origin: ORIGIN },
    document: fakeDoc,
    crypto: { randomUUID: () => "uuid-abort-test" },
    navigator: { clipboard: { writeText: async () => {} } },
    t: { text: (k: string) => k },
    Element: class {},
    URL,
    TextDecoder,
    DOMException,
    AbortController,
    AbortSignal,
    setTimeout,
    clearTimeout,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(UI_REQUEST_CLIENT_SCRIPT, sandbox);
  const serialized = sandbox.molisWorkRequest as ReturnType<typeof createUiRequest>;
  const req = serialized("/api/draft", { body: { text: "x" }, signal: scriptController.signal });
  const wait = serialized.waitForWrites();
  scriptController.abort();
  await assert.rejects(req, { name: "AbortError" });
  await wait;
});

test("quitting waits through a queued edit and ignores a query carried by POST", async () => {
  const first = Promise.withResolvers<Response>(), second = Promise.withResolvers<Response>();
  const { request, seen } = harness(({ input }) => input.endsWith("read") ? new Promise(() => {}) :
    input.endsWith("one") ? first.promise : second.promise);
  void request("/read", { body: {}, readOnly: true });
  void request.stream("/stream/read");
  void request("/frame/read", { body: {}, as: "response", waitOnQuit: false });
  await request.waitForWrites();
  const change = async (key: string) => { await request("/" + key, { body: {} }); };
  const edits = change("one").then(() => change("two"));
  const leaving = request.waitForWrites();
  first.resolve(json(200, {}));
  await new Promise<void>(resolve => setImmediate(resolve));
  second.resolve(json(409, {}));
  await Promise.all([assert.rejects(edits, { status: 409 }), assert.rejects(leaving, /Write did not complete/)]);
  assert.deepEqual(seen.map(row => new URL(row.input).pathname), ["/read", "/stream/read", "/frame/read", "/one", "/two"]);
});

test("quitting waits for an event form that reads its own conflict response", async () => {
  const answer = Promise.withResolvers<Response>();
  const { request } = harness(() => answer.promise);
  const saving = request<Response>("/events", { body: {}, as: "response" });
  const leaving = request.waitForWrites();
  answer.resolve(json(409, { field: "date" }));
  await assert.rejects(leaving, /Write did not complete/);
  const response = await saving;
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { field: "date" });
});

async function failureOf(run: Promise<unknown>): Promise<UiRequestFailure> {
  try { await run; } catch (error) { return error as UiRequestFailure; }
  throw new assert.AssertionError({ message: "the request was expected to fail" });
}

test("BSH-09 the SDK keeps project request fields, refusal details and individual cancellation through UiRequest", async t => {
  const details = { field: "title" };
  const { seen, request } = harness(({ input, init }) => new URL(input).pathname.startsWith("/api/")
    ? json(403, { code: "actions.forbidden", error: "host refusal" })
    : init.method === "POST" ? json(409, { code: "example.conflict", error: "host conflict", details, call_id: CALL_ID })
      : json(200, { records: [] }));
  const original = Object.getOwnPropertyDescriptor(globalThis, "molisWorkRequest");
  Object.defineProperty(globalThis, "molisWorkRequest", { configurable: true, value: request });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "molisWorkRequest", original);
    else Reflect.deleteProperty(globalThis, "molisWorkRequest");
  });

  let project = "p/一";
  const controller = new AbortController();
  const client = pluginRequest({
    pluginRoute: path => "/plugin" + path,
    route: path => path,
    readRefusal: (status, code) => status === 403 && code === "actions.forbidden" ? "translated refusal" : "",
  }, {
    fallback: () => "fallback",
    codes: { "example.conflict": () => "translated conflict" },
    readRefusal: true,
    project: { id: () => project, missing: () => "missing project", includeInRequest: true },
  });
  const body = { title: "draft", project_id: "untrusted" };
  assert.deepEqual(await client("GET", "/records?q=one", body), { records: [] });
  assert.equal(seen[0]?.input, ORIGIN + "/plugin/records?q=one&project_id=p%2F%E4%B8%80");
  assert.equal(seen[0]?.init.body, undefined);
  const conflict = await failureOf(client("POST", "/records", body, controller.signal));
  assert.deepEqual(JSON.parse(String(seen[1]?.init.body)), { title: "draft", project_id: project });
  assert.equal(body.project_id, "untrusted");
  assert.equal(seen[1]?.init.signal, controller.signal);
  assert.equal(conflict.message, "translated conflict");
  assert.equal(conflict.code, "example.conflict");
  assert.equal(conflict.status, 409);
  assert.equal(conflict.callId, CALL_ID);
  assert.deepEqual((conflict.body as { details: unknown }).details, details);

  await assert.rejects(client("GET", "/api/platform"), { status: 403, code: "actions.forbidden", message: "translated refusal" });
  await assert.rejects(client("POST", "/api/platform", {}), { status: 403, code: "actions.forbidden", message: "host refusal" });
  project = "";
  await assert.rejects(client("GET", "/records"), { message: "missing project" });
  assert.equal(seen.length, 4);
  // 104-2: the same intent sent again carries its one key, so a write the Host already did is refused as done, not done twice.
  project = "p/一";
  await failureOf(client("POST", "/records", body, undefined, "same-intent-key"));
  await failureOf(client("POST", "/records", body, undefined, "same-intent-key"));
  await failureOf(client("POST", "/records", body));
  const keys = seen.slice(4).map(one => new Headers(one.init.headers as HeadersInit).get("x-molis-work-idempotency-key"));
  assert.deepEqual(keys.slice(0, 2), ["same-intent-key", "same-intent-key"]);
  assert.ok(keys[2] && keys[2] !== "same-intent-key", "without one every request gets a new key");
  // The step a failure names is read as a field, never from words; it is any string the failure names (the failure view offers only the
  // steps it knows), and none is null.
  assert.equal(stepOf(Object.assign(new Error("x"), { recovery: "open_model_settings" })), "open_model_settings");
  assert.equal(stepOf(Object.assign(new Error("x"), { recovery: "reinstall" })), "reinstall");
  assert.equal(stepOf(new Error("x")), null);
  assert.equal(stepOf(null), null);
});

test("a read carries no control token and no one-time key, and is never cached", async () => {
  const { seen, request } = harness(() => json(200, { items: [1, 2] }));
  assert.deepEqual(await request("/api/things"), { items: [1, 2] });
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.input, `${ORIGIN}/api/things`, "the address that was checked is the address that is sent");
  assert.equal(seen[0]!.init.method, "GET");
  assert.equal(seen[0]!.init.cache, "no-store");
  assert.equal(seen[0]!.init.body, undefined);
  assert.deepEqual(Object.keys(headersOf(seen[0]!)), [], "a read has no token, no key and no content type to leak");
});

test("decision 97: every request says the page's language, so the Host answers in it where the web view sends none; a caller's own is kept", async () => {
  const { seen, ports } = harness();
  const request = createUiRequest({ ...ports, language: () => "en" }, UI_HOST_CLIENT_CODES);
  await request("/api/things");
  await request("/api/things", { body: { a: 1 } });
  await request("/api/things", { headers: { "Accept-Language": "ja" } });
  assert.deepEqual(seen.map(entry => headersOf(entry)["accept-language"] ?? headersOf(entry)["Accept-Language"]), ["en", "en", "ja"]);
});

test("a write carries the token, a fresh one-time key and the JSON type; a given key is reused for the same intent", async () => {
  const { seen, request } = harness();
  await request("/api/things", { body: { a: 1 } });
  await request("/api/things", { body: { a: 1 } });
  await request("/api/things", { body: { a: 1 }, key: "intent-0001" });
  await request("/api/things", { method: "DELETE" });
  await request("/api/things", { body: { a: 2 }, key: "intent-0001" });
  assert.deepEqual(seen.map(entry => entry.init.method), ["POST", "POST", "POST", "DELETE", "POST"]);
  assert.equal(seen[0]!.init.body, JSON.stringify({ a: 1 }), "the body is always JSON");
  assert.equal(seen[3]!.init.body, undefined, "no body, none sent");
  for (const entry of seen) {
    assert.deepEqual(Object.keys(headersOf(entry)).sort(), ["content-type", "x-molis-work-idempotency-key", "x-molis-work-page-session"]);
    assert.equal(headersOf(entry)["content-type"], "application/json");
    assert.equal(headersOf(entry)["x-molis-work-page-session"], "page-token");
    assert.equal(entry.init.cache, "no-store");
  }
  const keys = seen.map(entry => headersOf(entry)["x-molis-work-idempotency-key"]);
  assert.equal(new Set([keys[0], keys[1], keys[3]]).size, 3, "each request that gave no key gets its own");
  assert.deepEqual([keys[2], keys[4]], ["intent-0001", "intent-0001"], "a key the caller gives is the one that goes out");
});

test("a caller's headers cannot replace or add the control headers, in any letter case, on a read or a write", async () => {
  const { seen, request } = harness();
  const spoof = { "X-Molis-Work-Control-Token": "stolen", "X-Molis-Work-Page-Session": "stolen-proof", "x-molis-work-idempotency-key": "forged-key", "Content-Type": "text/plain", "x-molis-work-fragment": "plugin" };
  await request("/api/things", { body: {}, headers: spoof });
  await request("/api/things", { headers: spoof });
  assert.equal(headersOf(seen[0]!)["x-molis-work-page-session"], "page-token");
  assert.equal(headersOf(seen[0]!)["x-molis-work-idempotency-key"], "key-00000001");
  assert.equal(headersOf(seen[0]!)["content-type"], "application/json");
  assert.equal(headersOf(seen[0]!)["x-molis-work-fragment"], "plugin", "any other header passes");
  assert.deepEqual(Object.keys(headersOf(seen[1]!)), ["x-molis-work-fragment"], "a read gets no control header from the caller either");
});

// The wire name says page session, not control token: the value is the proof the Host binds to the page's session cookie
// (web-sessions.ts), and the retired `x-molis-work-control-token` header is neither sent nor accepted from a caller.
test("the write credential is the page-session proof; the retired control-token header is never sent", async () => {
  const { seen, request } = harness();
  await request("/api/things", { body: {}, headers: { "x-molis-work-control-token": "legacy-token" } });
  const sent = headersOf(seen[0]!);
  assert.equal(sent["x-molis-work-page-session"], "page-token", "the proof comes from the page's own port, not the caller");
  assert.equal("x-molis-work-control-token" in sent, false, "the retired control-token header is not sent");
  assert.deepEqual(Object.keys(sent).sort(), ["content-type", "x-molis-work-idempotency-key", "x-molis-work-page-session"]);
});

test("headers() and token() are the same headers and token the helper sends", async () => {
  const { request } = harness();
  const first = request.headers();
  const second = request.headers();
  assert.deepEqual(Object.keys(first).sort(), ["content-type", "x-molis-work-idempotency-key", "x-molis-work-page-session"]);
  assert.equal(first["x-molis-work-page-session"], "page-token");
  assert.notEqual(first["x-molis-work-idempotency-key"], second["x-molis-work-idempotency-key"]);
  assert.equal(request.headers("fixed-key-1")["x-molis-work-idempotency-key"], "fixed-key-1");
  assert.equal(request.token(), "page-token");
});

test("a failed answer becomes a plain Error with message, code, status, call ID and body, read only from the body", async () => {
  const body = { error: "这个名字已被占用", code: "things.name_taken", call_id: CALL_ID, message: "alias", detail: "alias" };
  const { seen, request } = harness(() => new Response(JSON.stringify(body), { status: 409, headers: { "content-type": "application/json", "x-molis-work-call-id": "from-the-header" } }));
  const failure = await failureOf(request("/api/things", { body: {}, fallback: "never used" }));
  assert.equal(seen.length, 1);
  assert.equal(failure.message, "这个名字已被占用");
  assert.equal(failure.code, "things.name_taken");
  assert.equal(failure.status, 409);
  assert.equal(failure.callId, CALL_ID);
  assert.deepEqual(failure.body, body);
  assert.equal(Object.getPrototypeOf(failure), Error.prototype, "a plain Error carrying fields, never a subclass");
});

test("the call ID is the body's call_id only: the response header alone gives none", async () => {
  const { request } = harness(() => new Response(JSON.stringify({ error: "出错了", code: "things.broken" }), { status: 500, headers: { "x-molis-work-call-id": CALL_ID } }));
  const failure = await failureOf(request("/api/things"));
  assert.equal(failure.callId, null, "the Host writes call_id into the body only when the call can be looked up");
  assert.equal(failure.code, "things.broken");
});

test("an answer without an explanation uses the caller's fallback, then a neutral one; an answer that is not JSON keeps its text", async () => {
  const { request } = harness(() => new Response("<html>Bad gateway</html>", { status: 502 }));
  const given = await failureOf(request("/api/things", { fallback: "保存没有成功" }));
  assert.equal(given.message, "保存没有成功");
  assert.equal(given.code, "ui_host.uncoded");
  assert.equal(given.status, 502);
  assert.equal(given.callId, null);
  assert.equal(given.body, "<html>Bad gateway</html>");
  const neutral = await failureOf(request("/api/things"));
  assert.equal(neutral.message, "暂时无法处理，请稍后重试。");
  const empty = harness(() => new Response(null, { status: 500 }));
  const none = await failureOf(empty.request("/api/things"));
  assert.equal(none.body, null);
  assert.equal(none.code, "ui_host.uncoded");
});

test("an interrupted error envelope cannot decide a write, while a named refusal keeps its own step", async () => {
  for (const fragment of ["", '{"code":"things.pending"', "<html>Bad gateway</html>", "{}", "[]"]) {
    const { request } = harness(() => new Response(fragment, { status: 409 }));
    const broken = await failureOf(request("/api/things", { body: {} }));
    assert.equal(broken.status, 409);
    assert.equal(broken.recovery, "check_result");
    assert.notEqual((await failureOf(request("/api/things", { body: {}, readOnly: true }))).recovery, "check_result");
  }
  const partial = harness(() => new Response(JSON.stringify({ error: "未能读取结果" }), { status: 409 }));
  const answer = await failureOf(partial.request("/api/things", { body: {} }));
  assert.deepEqual([answer.message, answer.code, answer.recovery], ["未能读取结果", "ui_host.uncoded", "check_result"]);
  const { request } = harness(() => new Response(JSON.stringify({ code: "things.stale", error: "已变更" }), { status: 409 }));
  assert.equal((await failureOf(request("/api/things", { body: {} }))).recovery, null);
});

test("accept lets a chosen non-2xx status be read as the answer, as JSON or as text", async () => {
  const { request } = harness(() => new Response(JSON.stringify({ fragment: "<p>gone</p>" }), { status: 404 }));
  assert.deepEqual(await request("/api/things/1", { accept: [404] }), { fragment: "<p>gone</p>" });
  assert.equal(await request("/api/things/1", { accept: [404], as: "text" }), JSON.stringify({ fragment: "<p>gone</p>" }));
  const other = await failureOf(request("/api/things/1", { accept: [409] }));
  assert.equal(other.status, 404, "only the listed statuses count as an answer");
});

test("as: response returns any status untouched and never reads the body", async () => {
  const { seen, request } = harness(() => json(500, { error: "x" }));
  const response = await request<Response>("/api/stream", { as: "response" });
  assert.equal(response.status, 500);
  assert.equal(response.bodyUsed, false);
  assert.equal(seen.length, 1);
});

test("readRefusedResponse preserves structured server JSON envelopes and falls back cleanly on non-JSON or empty error bodies", async () => {
  const forbidden = await readRefusedResponse(
    json(403, { error: "没有权限下载", code: "actions.forbidden", call_id: CALL_ID, recovery: "open_model_settings" }),
    "兜底文案",
  );
  assert.equal(Object.getPrototypeOf(forbidden), Error.prototype);
  assert.equal(forbidden.message, "没有权限下载");
  assert.equal(forbidden.code, "actions.forbidden");
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.callId, CALL_ID);
  assert.equal(forbidden.recovery, "open_model_settings");

  const gateway = await readRefusedResponse(new Response("<html>502 Bad Gateway</html>", { status: 502 }), "兜底文案");
  assert.equal(gateway.message, "兜底文案");
  assert.equal(gateway.code, "ui_host.uncoded");
  assert.equal(gateway.status, 502);
  assert.equal(gateway.callId, null);
  assert.equal(gateway.body, "<html>502 Bad Gateway</html>");
  assert.equal(gateway.recovery, null);

  const empty = await readRefusedResponse(new Response(null, { status: 500 }), "兜底文案");
  assert.equal(empty.message, "兜底文案");
  assert.equal(empty.code, "ui_host.uncoded");
  assert.equal(empty.body, null);

  const aborted = Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
  await assert.rejects(
    readRefusedResponse({ status: 500, text: async () => { throw aborted; } }, "兜底文案"),
    error => error === aborted,
  );
});

test("a successful answer is read as JSON (empty is null), as text, or refused when it is not JSON", async () => {
  const empty = harness(() => new Response(null, { status: 204 }));
  assert.equal(await empty.request("/api/things", { method: "DELETE" }), null);
  const text = harness(() => new Response("plain words", { status: 200 }));
  assert.equal(await text.request("/api/note", { as: "text" }), "plain words");
  const broken = harness(() => new Response("not json", { status: 200 }));
  const failure = await failureOf(broken.request("/api/things", { fallback: "读取失败" }));
  assert.equal(failure.code, "ui_host.invalid_response");
  assert.equal(failure.status, 200);
  assert.equal(failure.message, "读取失败");
  assert.equal(failure.body, "not json");
  const damaged = await failureOf(broken.request("/api/things", { body: {} }));
  assert.equal(damaged.code, "ui_host.invalid_response");
  assert.equal(damaged.recovery, "check_result", "a write may already have been committed before its answer was cut off");
  const pending = await failureOf(broken.request("/api/things", { body: {}, fallback: "请重试" }));
  assert.deepEqual([pending.message, pending.code, pending.status, pending.recovery, pending.body],
    [fill("common.request-client.we-can-t-tell-whether-finished-refresh-page"), "ui_host.invalid_response", 200, "check_result", "not json"]);
  assert.notEqual((await failureOf(broken.request("/api/things", { body: {}, readOnly: true }))).recovery, "check_result");
});

test("no answer: a read says the service cannot be reached, a write says the outcome is unknown; neither is retried", async () => {
  const { request, seen } = harness(() => { throw new TypeError("Failed to fetch"); });
  const read = await failureOf(request("/api/things"));
  assert.equal(read.code, "ui_host.unreachable");
  assert.equal(read.message, "无法连接 Molis Work 服务，请稍后重试。");
  assert.deepEqual([read.status, read.callId, read.body], [0, null, null]);
  const { createContextApi } = browserModule("contextual/api", { molisWorkRequest: request, t: { text: fill } });
  const api = createContextApi((path: string) => "/projects/p1" + path);
  const signal = new AbortController().signal;
  const query = await failureOf(api.references(["goal"], "开会", signal));
  assert.equal(query.code, "ui_host.unreachable");
  assert.equal(seen[1]!.input, ORIGIN + "/projects/p1/api/search/references");
  assert.equal(seen[1]!.init.method, "POST");
  assert.equal(seen[1]!.init.signal, signal);
  assert.deepEqual(JSON.parse(String(seen[1]!.init.body)), { kinds: ["goal"], query: "开会" });
  const write = await failureOf(api.undo("undo-token"));
  assert.equal(write.code, "ui_host.outcome_unknown");
  assert.equal(write.message, "操作结果未确认，系统不会自动重试。请先刷新页面核对结果。");
  assert.deepEqual([write.status, write.callId, write.body], [0, null, null]);
  const removal = await failureOf(request("/api/things/1", { method: "DELETE" }));
  assert.equal(removal.code, "ui_host.outcome_unknown", "a delete is a write");
  assert.equal(seen.length, 4, "one try each, whatever went wrong");
  // The step each names for the person: asking again is safe for a read, a write is checked before anything else.
  assert.deepEqual([read.recovery, query.recovery, write.recovery, removal.recovery], ["retry", "retry", "check_result", "check_result"]);
  for (const message of [read.message, write.message]) assert.doesNotMatch(message, /Failed to fetch/, "no browser English");
});

test("a server error is not retried either", async () => {
  const { seen, request } = harness(() => json(503, { error: "服务暂时不可用", code: "host.unavailable" }));
  await failureOf(request("/api/things", { body: {} }));
  assert.equal(seen.length, 1);
});

test("an abort passes through untouched, from the fetch and from reading the body", async () => {
  const aborted = Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
  const early = harness(() => { throw aborted; });
  assert.equal(await failureOf(early.request("/api/things", { body: {} })), aborted, "the very same error, not a failure object");
  const midBody = harness(() => Object.assign(json(200, {}), { text: async () => { throw aborted; } }));
  assert.equal(await failureOf(midBody.request("/api/things")), aborted);
});

test("a scope owns the request: its fetch is used, and the page is asked again after the body is read", async () => {
  const log: string[] = [];
  const { seen, request } = harness();
  const signal = new AbortController().signal;
  const scope = {
    fetch: async (input: string, init: object) => { log.push(`fetch ${input}`); assert.equal((init as UiFetchInit).cache, "no-store"); return json(200, { ok: 1 }); },
    assertCurrent: (given?: AbortSignal) => { log.push(`current ${given === signal}`); },
  };
  assert.deepEqual(await request("/api/things", { scope, signal }), { ok: 1 });
  assert.equal(seen.length, 0, "the plain fetch is not used when a scope is given");
  assert.deepEqual(log, [`fetch ${ORIGIN}/api/things`, "current true"]);
  const left = Object.assign(new Error("View unmounted"), { name: "AbortError" });
  const gone = { fetch: async () => json(200, {}), assertCurrent: () => { throw left; } };
  assert.equal(await failureOf(request("/api/things", { scope: gone })), left, "a view that has gone away hears an abort, not an answer");
});

test("text() gives a request failure's message, a page's own Error's message, and a fallback for browser errors and aborts", () => {
  const view = createUiFailureView(viewPorts().ports);
  const failure = Object.assign(new Error("服务说的话"), { code: "x.y", status: 400, callId: null, body: null });
  assert.equal(view.text(failure, "兜底"), "服务说的话");
  assert.equal(view.text(new Error("这个文件不是记忆包"), "兜底"), "这个文件不是记忆包");
  assert.equal(view.text(new TypeError("Failed to fetch"), "兜底"), "兜底", "a browser's own words are never shown");
  assert.equal(view.text(Object.assign(new Error("x"), { name: "SyntaxError" })), "暂时无法处理，请稍后重试。");
  assert.equal(view.text("a string", "兜底"), "兜底");
  assert.equal(view.text(undefined), "暂时无法处理，请稍后重试。");
  assert.equal(view.text(Object.assign(new Error("aborted"), { name: "AbortError" }), "兜底"), "", "a request that was cancelled says nothing");
});

// ---- the display half ----------------------------------------------------------------------------------------------

class FakeNode {
  own = ""; children: FakeNode[] = []; parent: FakeNode | null = null;
  readonly attributes = new Map<string, string>();
  readonly classes = new Set<string>();
  readonly style = { pointerEvents: "" };
  readonly listeners = new Map<string, Array<() => void>>();
  readonly classList = { add: (name: string) => { this.classes.add(name); }, remove: (name: string) => { this.classes.delete(name); } };
  get textContent(): string { return this.own + this.children.map(child => child.textContent).join(""); }
  set textContent(value: string | null) { this.own = value ?? ""; for (const child of this.children) child.parent = null; this.children = []; }
  append(node: FakeNode | string) { const child = typeof node === "string" ? Object.assign(new FakeNode(), { own: node }) : node; child.parent = this; this.children.push(child); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); this.parent = null; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  addEventListener(type: string, listener: () => void) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]); }
  fire(type: string) { for (const listener of this.listeners.get(type) ?? []) listener(); }
  closest(selector: string): FakeNode | null {
    const attribute = selector.slice(1, -1);
    return attribute.startsWith("data-molis-") && this.attributes.has(attribute) ? this : null;
  }
  get button(): FakeNode | undefined { return this.children[0]; }
}

function viewPorts(copy: (text: string) => Promise<void> = async () => {}) {
  let now = 0, next = 1;
  const pending = new Map<number, { at: number; run: () => void }>();
  const copied: string[] = [];
  const ports: UiFailureViewPorts = {
    createElement: () => new FakeNode(),
    copy: async (text) => { copied.push(text); await copy(text); },
    readText: fill,
    setTimeout: (run, ms) => { const id = next++; pending.set(id, { at: now + ms, run }); return id; },
    clearTimeout: (id) => { pending.delete(id as number); },
  };
  const clock = {
    get pending() { return pending.size; },
    tick(ms: number) {
      now += ms;
      for (const [id, timer] of [...pending].sort((a, b) => a[1].at - b[1].at)) if (timer.at <= now && pending.delete(id)) timer.run();
    },
  };
  return { ports, clock, copied };
}
const failureWithId = (message = "没有找到这条记忆") => Object.assign(new Error(message), { code: "memory.not_found", status: 404, callId: CALL_ID, body: null });

test("show() writes the message and, when the Host gave a call ID, a diagnostic ID button that carries the whole ID", () => {
  const view = createUiFailureView(viewPorts().ports);
  const box = new FakeNode();
  view.show(box, failureWithId(), "兜底");
  assert.equal(box.own, "没有找到这条记忆 ", "a word space parts the message from the button that follows it (BL-workbench-diagnostic-spacing)");
  assert.equal(box.textContent, `没有找到这条记忆 诊断编号 ${CALL_ID.slice(0, 8)}`, "read as two parts, never `…记忆诊断编号`");
  const button = box.button!;
  assert.equal(box.children.length, 1);
  assert.equal(button.getAttribute("data-molis-call-id"), CALL_ID, "the whole ID is what gets copied");
  assert.equal(button.getAttribute("type"), "button");
  assert.equal(button.getAttribute("class"), "mw-btn mw-btn--link mw-btn--sm", "existing classes only");
  assert.equal(button.textContent, `诊断编号 ${CALL_ID.slice(0, 8)}`, "what is shown is the short ID: its first eight characters");
  assert.equal(button.getAttribute("aria-label"), `复制诊断编号 ${CALL_ID.slice(0, 8)}`);
  view.show(box, new Error("换一条提示"));
  assert.equal(box.children.length, 0, "a new message replaces the old button");
  assert.equal(box.own, "换一条提示");
});

test("104-2 show() offers the one next step the failure names: the platform's settings as a link, the page's own steps only when given", () => {
  const view = createUiFailureView(viewPorts().ports);
  const document = { documentElement: { dataset: {} as Record<string, string | undefined> }, click: (_event: { target: unknown }) => {},
    addEventListener(_type: "click", listener: (event: { target: unknown }) => void) { this.click = listener; } };
  view.install(document);
  const box = new FakeNode();
  const failing = (recovery: string | null, callId: string | null = null) => Object.assign(new Error("没能完成"), { code: "x.y", status: 503, callId, body: null, recovery });
  const actions = () => box.children[0]!.children.filter(child => child.attributes.size > 0);
  view.show(box, failing("open_model_settings", CALL_ID));
  assert.deepEqual(actions().map(child => [child.getAttribute("data-molis-failure-step"), child.getAttribute("href"), child.getAttribute("data-molis-call-id")]),
    [["open_model_settings", ACTION_RECOVERY_SETTINGS.open_model_settings, null], [null, null, CALL_ID]], "the settings link, then the diagnostic ID");
  assert.equal(actions()[0]!.textContent, fill("common.recovery.open-model-settings"));
  assert.equal(box.textContent, `没能完成 ${fill("common.recovery.open-model-settings")} 诊断编号 ${CALL_ID.slice(0, 8)}`, "a word space parts each part from the next");
  view.show(box, failing("reconnect"));
  assert.equal(actions()[0]!.getAttribute("href"), ACTION_RECOVERY_SETTINGS.reconnect);
  assert.equal(actions()[0]!.getAttribute("type"), null, "a link, not a button");
  // A page's own step appears only when the failure names it and the page gives it, and a click runs exactly that.
  const ran: string[] = [];
  const steps = { retry: () => ran.push("retry"), retry_save: () => ran.push("retry_save"), check_result: () => ran.push("check_result") };
  view.show(box, failing("retry_save"), undefined, steps);
  assert.equal(actions()[0]!.getAttribute("data-molis-failure-step"), "retry_save");
  assert.equal(actions()[0]!.getAttribute("type"), "button");
  document.click({ target: actions()[0] });
  assert.deepEqual(ran, ["retry_save"]);
  view.show(box, failing("check_result"), undefined, { retry: () => ran.push("retry") });
  assert.equal(box.children.length, 0, "an unknown outcome never gets the page's retry: only checking the result, which this page did not give");
  view.show(box, failing(null), undefined, steps);
  assert.equal(box.children.length, 0, "no step is offered that the failure did not name");
  assert.equal(box.own, "没能完成", "and nothing follows the message");
  view.show(box, failing("adjust_materials"), undefined, steps);
  assert.equal(box.children.length, 0, "a step the page cannot carry out is not offered");
});

test("show() offers to read again also where the failure names no step, and never beside a step it does name", () => {
  const view = createUiFailureView(viewPorts().ports), box = new FakeNode(), ran: string[] = [];
  const document = { documentElement: { dataset: {} as Record<string, string | undefined> }, click: (_event: { target: unknown }) => {},
    addEventListener(_type: "click", listener: (event: { target: unknown }) => void) { this.click = listener; } };
  view.install(document);
  const named = () => [...box.children].flatMap(child => child.getAttribute("data-molis-failure-step") ? [child] : child.children.filter(one => one.getAttribute("data-molis-failure-step")));
  const failing = (recovery: string | null) => Object.assign(new Error("没能完成"), { recovery }), steps = { read_again: () => ran.push("again") };
  for (const error of [failing(null), failing("retry"), new TypeError("Failed to fetch")]) {
    view.show(box, error, "兜底", steps);
    assert.deepEqual(named().map(one => one.getAttribute("data-molis-failure-step")), ["retry"]);
    document.click({ target: named()[0] });
  }
  assert.deepEqual(ran, ["again", "again", "again"]);
  view.show(box, failing("reconnect"), undefined, steps);
  assert.deepEqual(named().map(one => one.getAttribute("data-molis-failure-step")), ["reconnect"]);
  view.show(box, failing("check_result"), undefined, steps);
  assert.equal(named().length, 0, "what may have been done is not run again");
  view.show(box, Object.assign(new Error("aborted"), { name: "AbortError" }), undefined, steps);
  assert.equal(named().length, 0);
});

test("show() adds no button when there is no call ID: the page's own errors, browser errors and unlookable failures", () => {
  const view = createUiFailureView(viewPorts().ports);
  const box = new FakeNode();
  for (const error of [new TypeError("Failed to fetch"), new Error("页面自己的错误"), Object.assign(new Error("无编号"), { callId: null }), Object.assign(new Error("空编号"), { callId: "" })]) {
    view.show(box, error, "兜底");
    assert.equal(box.children.length, 0);
    assert.doesNotMatch(box.own, /\s$/, "without a button the message ends where it ends (BL-workbench-diagnostic-spacing)");
  }
  view.show(box, Object.assign(new Error("aborted"), { name: "AbortError", callId: CALL_ID }));
  assert.equal(box.own, "", "a message that says nothing gets no space before its button either");
});

test("the short ID shown is the first eight characters of the ID, the rule the Host's shortCallId states", () => {
  const view = createUiFailureView(viewPorts().ports);
  for (const id of [CALL_ID, "00000000-0000-4000-8000-000000000001", "abcdef12", "short"]) {
    const box = new FakeNode();
    view.show(box, Object.assign(new Error("x"), { callId: id }));
    assert.equal(box.button!.textContent, `诊断编号 ${id.slice(0, 8)}`);
  }
});

test("install() copies the whole ID on a click, says so for a moment, and is installed once per document", async () => {
  const { ports, clock, copied } = viewPorts();
  const view = createUiFailureView(ports);
  const clicks: Array<(event: { target: unknown }) => void> = [];
  const captures: boolean[] = [];
  const doc = { documentElement: { dataset: {} as Record<string, string | undefined> }, addEventListener: (_type: string, listener: (event: { target: unknown }) => void, capture: boolean) => { clicks.push(listener); captures.push(capture); } };
  view.install(doc);
  assert.deepEqual(captures, [true], "the handler listens on the way down, so a panel that stops a click on its way up cannot take the button away");
  view.install(doc);
  assert.equal(clicks.length, 1, "a second program on the same document installs nothing more");
  const secondView = createUiFailureView(ports);
  secondView.install(doc);
  assert.equal(clicks.length, 1, "nor does another view on that document");
  const box = new FakeNode();
  view.show(box, failureWithId());
  clicks[0]!({ target: box.button });
  clicks[0]!({ target: box });
  clicks[0]!({ target: null });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(copied, [CALL_ID], "only the diagnostic ID button copies, and once per click");
  assert.equal(box.button!.textContent, "已复制");
  clock.tick(1500);
  assert.equal(box.button!.textContent, `诊断编号 ${CALL_ID.slice(0, 8)}`, "the label comes back");
});

test("when copying is refused the button shows the whole ID so it can be copied by hand", async () => {
  const { ports, clock } = viewPorts(async () => { throw new Error("denied"); });
  const view = createUiFailureView(ports);
  const clicks: Array<(event: { target: unknown }) => void> = [];
  view.install({ documentElement: { dataset: {} }, addEventListener: (_type, listener) => { clicks.push(listener); } });
  const box = new FakeNode();
  view.show(box, failureWithId());
  clicks[0]!({ target: box.button });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(box.button!.textContent, `复制失败 ${CALL_ID}`);
  clock.tick(1500);
  assert.equal(box.button!.textContent, `诊断编号 ${CALL_ID.slice(0, 8)}`);
});

test("toast(): an error toast with a diagnostic ID stays about eight seconds and is not dismissed while pointed at or focused", () => {
  const { ports, clock } = viewPorts();
  const view = createUiFailureView(ports);
  const toast = new FakeNode();
  view.toast(toast, failureWithId(), "兜底", { ms: 2200 });
  assert.ok(toast.classes.has("is-visible") && toast.classes.has("is-error"));
  assert.equal(toast.style.pointerEvents, "auto", "the toast carries a button, so it can be pointed at");
  assert.equal(toast.button!.getAttribute("data-molis-call-id"), CALL_ID);
  clock.tick(7900);
  assert.ok(toast.classes.has("is-visible"), "the page's 2.2 seconds do not apply to a toast with an ID");
  toast.fire("mouseenter");
  clock.tick(60_000);
  assert.ok(toast.classes.has("is-visible"), "a pointer on it holds it");
  toast.fire("mouseleave");
  toast.fire("focusin");
  clock.tick(60_000);
  assert.ok(toast.classes.has("is-visible"), "so does focus inside it");
  toast.fire("focusout");
  clock.tick(7900);
  assert.ok(toast.classes.has("is-visible"));
  clock.tick(200);
  assert.ok(!toast.classes.has("is-visible"));
  assert.equal(toast.style.pointerEvents, "", "gone, it no longer takes the pointer");
  assert.equal(toast.children.length, 0, "and its button can no longer be tabbed to");
});

test("104-2 toast(): a toast with a step and an ID is held like one with an ID, and hiding it takes both away", () => {
  const { ports, clock } = viewPorts();
  const view = createUiFailureView(ports);
  const toast = new FakeNode();
  view.toast(toast, Object.assign(new Error("没能完成"), { code: "x.y", status: 503, callId: CALL_ID, body: null, recovery: "open_model_settings" }), "兜底", { ms: 2200 });
  assert.deepEqual(toast.children.filter(child => child.attributes.size > 0).map(child => child.getAttribute("data-molis-failure-step") ?? child.getAttribute("data-molis-call-id")),
    ["open_model_settings", CALL_ID]);
  assert.equal(toast.style.pointerEvents, "auto");
  clock.tick(8100);
  assert.ok(!toast.classes.has("is-visible"));
  assert.equal(toast.children.filter(child => child.attributes.size > 0).length, 0, "nothing hidden stays reachable by keyboard or read aloud");
  view.toast(toast, Object.assign(new Error("没能完成"), { code: "x.y", status: 503, callId: null, body: null, recovery: "reconnect" }), "兜底", { ms: 2200 });
  clock.tick(2300);
  assert.ok(toast.classes.has("is-visible"), "a step alone holds the toast as an ID does");
  clock.tick(6000);
  assert.equal(toast.children.length, 0);
});

test("toast(): pressing a step the page carries out takes the toast away first, also while pointed at; the next one is timed anew", () => {
  const { ports, clock } = viewPorts();
  const view = createUiFailureView(ports);
  const clicks: Array<(event: { target: unknown }) => void> = [];
  view.install({ documentElement: { dataset: {} }, addEventListener: (_type, listener) => { clicks.push(listener); } });
  const toast = new FakeNode(), failure = () => Object.assign(new Error("没有保存"), { code: "x.y", status: 503, callId: null, body: null, recovery: "retry_save" });
  let tries = 0;
  const retry_save = () => { tries += 1; if (tries === 1) view.toast(toast, failure(), "兜底", { steps: { retry_save } }); };
  view.toast(toast, failure(), "兜底", { steps: { retry_save } });
  toast.fire("mouseenter"); toast.fire("focusin");
  clicks[0]!({ target: toast.button });
  assert.equal(tries, 1);
  assert.ok(toast.classes.has("is-visible"), "a retry that fails at once shows its own failure");
  clock.tick(8100);
  assert.ok(!toast.classes.has("is-visible"), "and is not held by the press on the one before");
  view.toast(toast, failure(), "兜底", { steps: { retry_save } });
  toast.fire("mouseenter");
  clicks[0]!({ target: toast.button });
  assert.equal(tries, 2);
  assert.ok(!toast.classes.has("is-visible") && toast.children.length === 0 && clock.pending === 0);
});

test("toast(): an error without an ID keeps the page's own time and is never held", () => {
  const { ports, clock } = viewPorts();
  const view = createUiFailureView(ports);
  const toast = new FakeNode();
  view.toast(toast, new Error("没有保存"), "兜底", { ms: 2200 });
  assert.equal(toast.own, "没有保存");
  assert.equal(toast.style.pointerEvents, "");
  assert.equal(toast.children.length, 0);
  toast.fire("mouseenter");
  clock.tick(2300);
  assert.ok(!toast.classes.has("is-visible"));
  view.toast(toast, new Error("再来一次"), "兜底");
  clock.tick(2500);
  assert.ok(toast.classes.has("is-visible"), "without a time from the page, the default is a little longer");
  clock.tick(200);
  assert.ok(!toast.classes.has("is-visible"));
});

test("toast(): a focus hold ends with the focused button even when the engine sends no focusout for a removed node", () => {
  // FakeNode, like Firefox and WebKit, sends no focusout when a node that has focus is removed (a new message replaces the
  // toast's button). The next toast with an ID must still go away by itself.
  const { ports, clock } = viewPorts();
  const view = createUiFailureView(ports);
  const toast = new FakeNode();
  view.toast(toast, failureWithId("第一次"), "兜底");
  const first = toast.button!;
  toast.fire("focusin");
  clock.tick(60_000);
  assert.ok(toast.classes.has("is-visible"), "focus on the button holds the toast");
  view.toast(toast, failureWithId("第二次"), "兜底");
  assert.notEqual(toast.button, first, "the old button is gone, and with it the focus");
  assert.equal(first.parent, null);
  clock.tick(7900);
  assert.ok(toast.classes.has("is-visible"), "the new message gets its full eight seconds");
  clock.tick(200);
  assert.ok(!toast.classes.has("is-visible"), "and is then dismissed, not held by a focus that is no longer there");
  assert.equal(toast.children.length, 0);
});

test("toast(): a pointer hold ends when the toast stops taking the pointer, and does not hold the next toast", () => {
  const { ports, clock } = viewPorts();
  const view = createUiFailureView(ports);
  const toast = new FakeNode();
  view.toast(toast, failureWithId("第一次"), "兜底");
  toast.fire("mouseenter");
  clock.tick(60_000);
  assert.ok(toast.classes.has("is-visible"), "a pointer on it holds it");
  // A message without a button turns pointer events off; the engine sends no mouseleave for that.
  view.toast(toast, new Error("没有保存"), "兜底", { ms: 2000 });
  assert.equal(toast.style.pointerEvents, "");
  clock.tick(2100);
  assert.ok(!toast.classes.has("is-visible"));
  view.toast(toast, failureWithId("第二次"), "兜底");
  clock.tick(8100);
  assert.ok(!toast.classes.has("is-visible"), "the pointer that left long ago does not hold the new toast");
});

test("toast(): each target has one timer, so a later message restarts the time instead of being cut short by the earlier one", () => {
  const { ports, clock } = viewPorts();
  const view = createUiFailureView(ports);
  const toast = new FakeNode();
  const other = new FakeNode();
  view.toast(toast, new Error("第一条"), "兜底", { ms: 2000 });
  view.toast(other, new Error("别处"), "兜底", { ms: 2000 });
  clock.tick(1500);
  view.toast(toast, failureWithId("第二条"), "兜底", { ms: 2000 });
  assert.equal(clock.pending, 2, "one timer per target");
  clock.tick(3000);
  assert.ok(toast.classes.has("is-visible"), "the first message's timer did not hide the second");
  assert.ok(!other.classes.has("is-visible"), "the other target runs on its own timer");
  assert.equal(toast.own, "第二条 ", "the later message, with the space before its button");
});

// ---- the pieces must travel as source into a page ------------------------------------------------------------------

test("each factory runs on its own after toString(), with nothing from the module around it", async () => {
  // A new context has only the language's built-ins; the page adds URL, as every browser does. __name is what the test
  // runner's compiler wraps named functions with, and a compiled build has none.
  const context = vm.createContext({ URL, __name: (value: unknown) => value });
  const makeRequest = vm.runInContext(`(${createUiRequest.toString()})`, context) as typeof createUiRequest;
  const makeView = vm.runInContext(`(${createUiFailureView.toString()})`, context) as typeof createUiFailureView;
  const seen: string[] = [];
  const request = makeRequest({
    fetch: async (input, init) => { seen.push(`${init.method} ${input}`); assert.deepEqual(Object.keys(init.headers).sort(), ["content-type", "x-molis-work-fragment", "x-molis-work-idempotency-key", "x-molis-work-page-session"]); assert.equal(init.headers["x-molis-work-page-session"], "t"); return json(200, { ok: true }); },
    origin: ORIGIN, token: () => "t", newKey: () => "k-0000001", readText: fill,
  }, UI_HOST_CLIENT_CODES);
  // The page's context has its own Object, so a parsed answer is compared by value.
  assert.equal(JSON.stringify(await request("/api/x", { body: {}, headers: { "X-Molis-Work-Control-Token": "stolen", "x-molis-work-fragment": "1" } })), JSON.stringify({ ok: true }));
  assert.deepEqual(seen, [`POST ${ORIGIN}/api/x`]);
  const refused = await failureOf(request("//evil.example/x", { body: {} }));
  assert.equal(refused.code, "ui_host.cross_origin");
  const box = new FakeNode();
  makeView(viewPorts().ports).show(box, failureWithId());
  assert.equal(box.button!.getAttribute("data-molis-call-id"), CALL_ID);
});

interface PageContext {
  readonly context: vm.Context;
  readonly fetched: Array<{ input: string; init: UiFetchInit }>;
  readonly clicks: Array<(event: { target: unknown }) => void>;
}
function pageContext(extra: Record<string, unknown> = {}): PageContext {
  const fetched: PageContext["fetched"] = [];
  const clicks: PageContext["clicks"] = [];
  let keys = 0;
  const meta = { content: "meta-token" };
  const sandbox = {
    URL, setTimeout, clearTimeout, t: { text: fill },
    location: { origin: ORIGIN },
    crypto: { randomUUID: () => `uuid-${String(++keys).padStart(8, "0")}` },
    navigator: { clipboard: { writeText: async () => {} } },
    document: {
      documentElement: { dataset: {} },
      querySelector: (selector: string) => selector === 'meta[name="molis-work-page-session"]' ? meta : null,
      createElement: () => new FakeNode(),
      addEventListener: (_type: string, listener: (event: { target: unknown }) => void) => { clicks.push(listener); },
    },
    fetch: async (input: string, init: UiFetchInit) => { fetched.push({ input, init }); return json(200, { echoed: true }); },
    ...extra,
  };
  return { context: vm.createContext(sandbox), fetched, clicks };
}
const run = (page: PageContext, code: string) => vm.runInContext(code, page.context) as unknown;

test("the page program installs molisWorkRequest and molisWorkControlHeaders, reading the token from the page's meta tag", async () => {
  const page = pageContext();
  run(page, UI_REQUEST_CLIENT_SCRIPT);
  assert.equal(run(page, "typeof molisWorkRequest"), "function");
  for (const member of ["headers", "token", "text", "show", "toast"]) assert.equal(run(page, `typeof molisWorkRequest.${member}`), "function", member);
  assert.equal(run(page, "molisWorkRequest.token()"), "meta-token");
  const first = run(page, "molisWorkControlHeaders()") as Record<string, string>;
  const second = run(page, "molisWorkControlHeaders()") as Record<string, string>;
  assert.deepEqual({ ...first, "x-molis-work-idempotency-key": "" }, { "content-type": "application/json", "x-molis-work-page-session": "meta-token", "x-molis-work-idempotency-key": "" });
  assert.notEqual(first["x-molis-work-idempotency-key"], second["x-molis-work-idempotency-key"], "a fresh key each time, as before");
  assert.equal(page.clicks.length, 1, "the copy handler is installed with the program");
  assert.equal(JSON.stringify(await run(page, `molisWorkRequest("/api/things", { body: { a: 1 } })`)), JSON.stringify({ echoed: true }));
  assert.equal(page.fetched[0]!.input, `${ORIGIN}/api/things`);
  assert.equal(page.fetched[0]!.init.headers["x-molis-work-page-session"], "meta-token");
});

test("the page program runs once per page and leaves an existing molisWorkControlHeaders alone", () => {
  const own = () => ({ "x-own": "1" });
  const page = pageContext({ molisWorkControlHeaders: own });
  run(page, UI_REQUEST_CLIENT_SCRIPT);
  const request = run(page, "molisWorkRequest");
  run(page, UI_REQUEST_CLIENT_SCRIPT);
  assert.equal(run(page, "molisWorkRequest"), request, "the second program does nothing");
  assert.equal(run(page, "molisWorkControlHeaders"), own);
  assert.equal(page.clicks.length, 1);
});

test("the request helper reads fixed failures from the mounted page language", async () => {
  const withTranslator = pageContext({ t: { text: pageText("en") }, fetch: async () => { throw new TypeError("Failed to fetch"); } });
  run(withTranslator, UI_REQUEST_CLIENT_SCRIPT);
  const english = await run(withTranslator, `molisWorkRequest("/api/things").catch(error => error.message)`);
  assert.equal(english, "Can’t reach the Molis Work service. Try again in a moment.");
  const plain = pageContext({ fetch: async () => { throw new TypeError("Failed to fetch"); } });
  run(plain, UI_REQUEST_CLIENT_SCRIPT);
  assert.equal(await run(plain, `molisWorkRequest("/api/things").catch(error => error.message)`), "无法连接 Molis Work 服务，请稍后重试。");
});

// The page budget counts the Workbench program byte for byte (W1-07), and the helper goes into it (W3-10-1b): the page program
// takes the factories without the compiler's indentation. That is only a safe thing to do to a function with no string that spans lines.
test("the page program carries each factory as it is less its indentation, and the factories hold no string that spans lines", () => {
  for (const factory of [createUiRequest, createUiFailureView]) {
    const source = factory.toString();
    assert.doesNotMatch(source, /`/, "a template literal could span lines, and its leading blanks would be part of its text");
    const compact = source.replace(/\n[ \t]+/g, "\n");
    assert.ok(compact.length < source.length, "there is indentation to take out");
    assert.ok(UI_REQUEST_CLIENT_SCRIPT.includes(compact), `${factory.name} is in the program, compacted`);
    assert.ok(!UI_REQUEST_CLIENT_SCRIPT.includes(source), `${factory.name} is not in the program with its indentation`);
  }
});


test("SYS-15-L4 a closing request keeps its transport alive while retaining the ordinary control headers", async () => {
  const {seen, request} = harness();
  await request("/api/host/plugin-pages/current", {method:"DELETE",body:{closing:{reference:{capability_id:"pages.discard"},input:{id:"blank",expected_version:1}}},keepalive:true});
  assert.equal(seen[0]!.init.keepalive, true);
  assert.equal(seen[0]!.init.method, "DELETE");
  assert.equal(headersOf(seen[0]!)["x-molis-work-page-session"], "page-token");
  assert.ok(headersOf(seen[0]!)["x-molis-work-idempotency-key"]);
});

// WUA-10 / S-unified-account-credentials: a protected read uses only this page's token, never a supplied credential.
test("protected GET sends the page control token only to its own origin", async () => {
  const seen: {url: string; init: UiFetchInit}[] = [];
  const request = createUiRequest({ origin: ORIGIN, token: () => "page-control", newKey: () => "unused", readText: value => value,
    fetch: async (url, init) => { seen.push({url, init}); return Response.json({}); } }, UI_HOST_CLIENT_CODES);
  await request("/api/account/session", { control: true, headers: { "x-molis-work-page-session": "injected" } });
  assert.deepEqual(seen[0]!.init.headers, { "x-molis-work-page-session": "page-control" });
  await assert.rejects(request("https://outside.invalid/api/account/session", {control: true}), { code: "ui_host.cross_origin" });
  assert.equal(seen.length, 1);
});

test("UXP-12 Home, side and independent pages carry appearance, feedback and keyboard handling", async () => {
  const { installHostUiText, createLocalHostWorkbenchRenderer } = await import("@molis-ai/molis-work-app-local-host");
  const { pagePluginDirectory, htmlLang } = await import("@molis-ai/molis-work-app-local-host/testing");
  const { runWithLocale, readText } = await import("@molis-ai/molis-work-host-base");
  const { desktopWorkbenchRendererPorts } = await import("@molis-ai/molis-work-app-desktop");
  const { renderHomePluginPage, renderPluginDocumentShell, renderPluginFrameClientScript } = await import("@molis-ai/molis-work-app-workbench");
  const { SERVER_SNAPSHOT } = await import("./fixtures/ui-files-samples.js");
  const { PAGE_REGISTRATIONS } = await import("./fixtures/shipped-registrations.js");
  const { builtinPluginUuid } = await import("./fixtures/builtin-plugin-uuids.js");
  const { MICRO_INTERACTION_CLIENT_SCRIPT, CRAFT_FINISH_CLIENT_SCRIPT, REFLOW_CLIENT_SCRIPT, STATE_RING_CLIENT_SCRIPT, COPY_FEEDBACK_CLIENT_SCRIPT, FEEDBACK_CLIENT_SCRIPT,
    FIELD_FIT_CLIENT_SCRIPT, ROVING_FOCUS_CLIENT_SCRIPT, FLOATING_DETAILS_CLIENT_SCRIPT, TIP_CLIENT_SCRIPT } = await import("@molis-ai/molis-work-design-system");
  installHostUiText();
  runWithLocale("zh", () => {
    const TOKEN = "page-control-token-0123456789abcdef";
    const appearance = { snapshot: SERVER_SNAPSHOT, stylesheet: "/assets/ui-skin/soft-workbench-1.css",
      selection: { skin: SERVER_SNAPSHOT.skin, font: { policy: "follow-skin" as const }, mono: null } };
    const renderer = createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts, false, {
      current: () => appearance, choices: () => { throw new Error("no settings picker in a side panel"); },
    });
    const programs = [FIELD_FIT_CLIENT_SCRIPT, ROVING_FOCUS_CLIENT_SCRIPT, FLOATING_DETAILS_CLIENT_SCRIPT, TIP_CLIENT_SCRIPT];
    const frameMarkers = ["textarea[data-fit]", "molisFit", "[role^=menuitem]", "^(absolute|fixed)$", ".mw-capsule__state"];
    const entry = PAGE_REGISTRATIONS.find(candidate => candidate.manifest.plugin_uuid === builtinPluginUuid("todo"));
    assert.ok(entry, "the Todo plugin is a Home plugin with a page of its own");
    const home = renderHomePluginPage(entry, "<section data-work-surface></section>", null, TOKEN, { readText, htmlLang, appearance });
    const side = renderer.renderSideViewDocument({ projectPluginId: builtinPluginUuid("lingguang"), viewId: "side", projectId: "p1", routePrefix: "/projects/p1", enabled: [builtinPluginUuid("lingguang")], directory: pagePluginDirectory(),
        resolve: view => ({ projection: "/projects/p1/plugins/" + view.plugin_id + "?side=side",
          mount: { contribution_id: view.contribution_id, surface: "side", target_slot_id: "workbench.side" } }), controlToken: TOKEN });
    assert.ok(side, "the side view is served");
    const standalone = renderPluginDocumentShell({ plugin_id: entry.manifest.plugin_uuid, title: "Tasks", lang: "zh", project_id: "p1",
      route_prefix: "/projects/p1", page: {}, control_token: TOKEN, authorization: { page_id: "page", storage_scope: "project" }, appearance });
    for (const [name, html] of Object.entries({ home, side, standalone })) {
      const head = html.slice(0, html.indexOf("</head>"));
      const scope = head.indexOf('id="ui-environment"');
      assert.ok(scope > 0 && head.indexOf(appearance.stylesheet, scope) > scope, name);
      assert.ok(head.includes(JSON.stringify(appearance.snapshot)), name);
      assert.ok(head.includes('href="' + appearance.stylesheet + '"'), name);
      if (name === "home") continue; // Installs the cached frame's shared controls below.
      for (const program of [MICRO_INTERACTION_CLIENT_SCRIPT, COPY_FEEDBACK_CLIENT_SCRIPT, FEEDBACK_CLIENT_SCRIPT,
        CRAFT_FINISH_CLIENT_SCRIPT, REFLOW_CLIENT_SCRIPT, STATE_RING_CLIENT_SCRIPT]) assert.ok(html.includes(program), name);
    }
    const frameScript = renderPluginFrameClientScript();
    const framePos = home.indexOf('<script src="/assets/molis-work-plugin-frame.js"></script>');
    assert.ok(framePos >= 0, "the Home plugin page loads the cached plugin frame runtime");
    assert.ok(home.indexOf("globalThis.molisFrameUi()", framePos) > framePos, "the Home plugin page installs shared controls through molisFrameUi()");
    for (const marker of frameMarkers) {
      assert.ok(frameScript.includes(marker), `the cached plugin frame runtime carries ${marker}`);
    }
    for (const program of programs) {
      assert.ok(side!.includes(program), "the side view carries every shared program");
    }
  });
});
