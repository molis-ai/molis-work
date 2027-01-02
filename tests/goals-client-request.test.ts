import { GOALS_DECISION_ACTIONS } from "@molis-ai/molis-work-plugin-goals/page";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { goalEntryActions } from "@molis-ai/molis-work-plugin-goals/contract";
import { pageRequest } from "./fixtures/page-request.js";
import { chinesePagePacks, installPageClientText, pageTextForPacks } from "./fixtures/page-text-packs.js";

// PG094-09: the Goals clients send every request through the page's one request helper (`molisWorkRequest`), and what a
// person sees stays as it was: a refusal shows the same copy, a Host that never answered says so in the platform's words.

const ORIGIN = "http://127.0.0.1:4999";
const packs = chinesePagePacks("goals");
const readText = pageTextForPacks("zh", packs);
interface Sent { url: string; method: string; headers: Record<string, string>; cache: string; body?: string | Blob; signal?: AbortSignal }
type Answer = (sent: Sent) => Promise<Response>;

const helper = (answer: Answer) => {
  const sent: Sent[] = [];
  const request = pageRequest({
    fetch: (url, init) => { const call = { url, ...init }; sent.push(call); return answer(call); },
    origin: ORIGIN, token: () => "control-token", newKey: () => "one-time-key", readText,
  });
  return { request, sent };
};
const json = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
const unreachable = async (): Promise<Response> => { throw new TypeError("Failed to fetch"); };
// The parts tests mount alone, bundled from src/browser by the Goals build (scripts/build-test-pieces.mjs), and the framed client itself.
const goalsBundle = (name: string) => readFileSync(new URL(`../plugins/native/goals/dist/${name}-bundle.js`, import.meta.url), "utf8");
const FRAMED_CLIENT = pageClientScript("goals");
const GOALS_LIFECYCLE_CLIENT_FACTORY_SCRIPT = goalsBundle("lifecycle"), GOALS_DOCUMENT_CLIENT_FACTORY_SCRIPT = goalsBundle("document");
// The scripts are page text: run them with the helper standing where the page publishes it.
const factory = <T>(source: string, request: unknown, document: unknown = undefined): (host: object) => T =>
  new Function("molisWorkRequest", "document", `return (${source});`)(request, document);

test("PG094-09: every Goals client script parses and sends no request of its own", () => {
  const factories: Record<string, string> = Object.fromEntries([...["dialogs", "document", "event-document", "lifecycle", "momentum", "proposal", "relation"]
    .map((name): [string, string] => [name, goalsBundle(name)]), ["client", FRAMED_CLIENT]]);
  for (const [name, source] of Object.entries(factories)) {
    assert.doesNotThrow(() => new Function(`return (${source});`), name + " does not parse");
    assert.ok(!/(^|[^.\w])fetch\(/.test(source), name + " calls fetch itself");
    assert.ok(!/molisWorkControlHeaders|controlHeaders/.test(source), name + " builds its own control headers");
  }
});

test("PG094-09: archiving a Goal is one write with the control token, and the shared view shows its failures", async t => {
  t.after(installPageClientText("zh", packs));
  const run = async (answer: Answer, refreshBoard?: () => Promise<void>) => {
    const { request, sent } = helper(answer);
    const toasts: Array<[string, boolean | undefined]> = [], visited: string[] = [];
    const client = factory<{ handleGoalLifecycleClick(target: object): Promise<void> | null }>(GOALS_LIFECYCLE_CLIENT_FACTORY_SCRIPT, request)({
      route: (path: string) => "/projects/p1" + path, showError: (fallback: string, error: unknown) => toasts.push([request.text(error, fallback), true]),
      navigate: (path: string) => visited.push(path), refreshBoard,
    });
    const button = { disabled: false, dataset: { goalArchive: "true", goalId: "G 1" } };
    await client.handleGoalLifecycleClick({ closest: (selector: string) => selector === "[data-goal-archive]" ? button : null });
    return { sent, toasts, visited, button };
  };

  const done = await run(json(200, { status: "archived" }));
  assert.deepEqual(done.visited, ["/projects/p1/archive/goals/G%201"]);
  assert.equal(done.sent.length, 1);
  const [write] = done.sent;
  assert.equal(write!.url, ORIGIN + "/projects/p1/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/G%201/archive");
  assert.equal(write!.method, "POST");
  assert.equal(write!.cache, "no-store");
  assert.equal(write!.headers["x-molis-work-page-session"], "control-token");
  assert.equal(write!.headers["x-molis-work-idempotency-key"], "one-time-key");
  assert.deepEqual(JSON.parse(write!.body as string), { archived: true });

  // The Host's own reason, then the script's fallback when it gives none; the button comes back either way.
  const blocked = readText("goals.error.goal.trashed");
  const refused = await run(json(409, { error: blocked, code: "goals.goal.trashed" }));
  assert.deepEqual(refused.toasts, [[blocked, true]]);
  assert.equal(refused.button.disabled, false);
  assert.deepEqual(refused.visited, []);
  const unconfirmed = readText("common.request-client.we-can-t-tell-whether-finished-refresh-page");
  assert.deepEqual((await run(json(500, {}))).toasts, [[unconfirmed, true]]);
  // No answer: the write may or may not have happened, and the toast says so instead of the browser's "Failed to fetch".
  const lost = await run(unreachable);
  assert.deepEqual(lost.toasts, [[unconfirmed, true]]);
  assert.equal(lost.button.disabled, false);

  const stale = await run(json(200, { status: "archived" }), async () => { throw new Error("read failed"); });
  assert.deepEqual(stale.toasts, [[readText("goals.dialogs-client.saved-reload"), true]]);
  assert.equal(stale.sent.length, 1);
  assert.deepEqual(stale.visited, []);
});

test("PG094-09: a Goal document read shows the Host’s refusal, and an unreachable Host says so", async t => {
  t.after(installPageClientText("zh", packs));
  // 07-1 S3: a read the Host answers 404 also tells the workbench the record is gone (molis-work:record-gone), so its tab is struck through.
  const gone: unknown[] = [];
  const fakeDocument = {
    createElement: () => ({ dataset: {}, className: "", textContent: "", setAttribute() {}, remove() {} }),
    dispatchEvent: (event: CustomEvent) => { gone.push({ type: event.type, detail: event.detail }); return true; },
  };
  const run = async (answer: Answer, goals: string[]) => {
    const { request, sent } = helper(answer);
    const errors: string[] = [], busy: boolean[] = [];
    const pane = {
      setAttribute: (name: string) => { if (name === "aria-busy") busy.push(true); },
      removeAttribute: (name: string) => { if (name === "aria-busy") busy.push(false); },
      querySelector: () => null, prepend() {}, replaceChildren() {},
    };
    const client = factory<{ loadGoalDocument(id: string): Promise<boolean | null> }>(GOALS_DOCUMENT_CLIENT_FACTORY_SCRIPT, request, fakeDocument)({
      documentPane: pane, documentCollection: "current",
      readGoalView(input: Record<string, string>, signal: AbortSignal) {
        return request("/api/stage/" + builtinPluginUuid("goals") + "?" + new URLSearchParams(input), { signal });
      },
      beforeReplace() {}, afterReplace() {}, isAbortError: (error: { name?: string }) => error?.name === "AbortError",
      showError: (fallback: string, error: unknown) => errors.push(request.text(error, fallback)),
    });
    const results = await Promise.all(goals.map((goal) => client.loadGoalDocument(goal)));
    return { sent, errors, busy, results };
  };

  // The Host names the missing Goal; the pane shows the reason for this read.
  const missing = await run(json(404, { error: "找不到这个 Goal: GONE", code: "goals.not_found" }), ["GONE"]);
  assert.deepEqual(missing.results, [false]);
  assert.deepEqual(missing.errors, ["找不到这个 Goal: GONE"]);
  assert.deepEqual(missing.busy, [true, false]);
  assert.deepEqual(gone.splice(0), [{ type: "molis-work:record-gone", detail: { plugin: builtinPluginUuid("goals"), itemId: "GONE" } }], "07-1 S3: the missing Goal's tab is told it is gone");
  const [read] = missing.sent;
  assert.equal(read!.url, ORIGIN + "/api/stage/" + builtinPluginUuid("goals") + "?route_kind=document&view=current&goal_id=GONE");
  assert.equal(read!.method, "GET");
  assert.equal(read!.cache, "no-store");
  assert.equal(read!.headers["x-molis-work-page-session"], undefined);
  assert.ok(read!.signal instanceof AbortSignal);

  const lost = await run(unreachable, ["CORE"]);
  assert.deepEqual(lost.results, [false]);
  assert.deepEqual(lost.errors, [readText("common.request-client.can-t-reach-molis-work-service-try-again")]);
  assert.deepEqual(gone.splice(0), [], "an unreachable Host does not say the Goal is gone");
  // A 404 that is not Goals' own "no such Goal" (a route the Host does not know, say) does not say the Goal is gone.
  const route = await run(json(404, { error: "Goal 内容不存在" }), ["CORE"]);
  assert.deepEqual(route.errors, ["Goal 内容不存在"]);
  assert.deepEqual(gone.splice(0), [], "a 404 without Goals' not-found code does not say the Goal is gone");

  // A newer read cancels the older one, which ends quietly.
  const held: Answer = (sent) => new URL(sent.url).searchParams.get("goal_id") === "OLD"
    ? new Promise((_resolve, reject) => sent.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))
    : json(404, { error: "找不到这个 Goal: NEW" })();
  const superseded = await run(held, ["OLD", "NEW"]);
  assert.deepEqual(superseded.results, [null, false]);
  assert.deepEqual(superseded.errors, ["找不到这个 Goal: NEW"]);
  assert.equal(superseded.sent[0]!.signal!.aborted, true);
});

test("PCL-10: the framed client asks the platform to record the two protected Goals decisions by their contract descriptors", () => {
  for (const key of ["decide", "treeDecide"] as const) {
    assert.deepEqual(GOALS_DECISION_ACTIONS[key], { capability_id: goalEntryActions[key].capability_id, provider_id: builtinPluginUuid("goals") });
  }
});
