import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { personalSpace } from "./fixtures/assistant-partition.js";
// S-16: the side panel's browser surface follows the Home's site policy — every page-changing action asks the person first.
import { desktopState, surfaceContext } from "./fixtures/surface-target.js";
import { helperTransport } from "./fixtures/surface-transport.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, reviewText } from "@molis-ai/molis-work-service-agent-host";
import type { AgentReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";

import type { HostSurfaceAction, HostSurfaceDriver } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { ComputerSettings, computerRoundStop, handleComputerHttp, homePrompts, LocalHost } from "@molis-ai/molis-work-app-local-host/testing";
import { ComputerDesk, ComputerRecords } from "@molis-ai/molis-work-service-computer";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host/testing";
import { AssistantService } from "@molis-ai/molis-work-app-local-host/testing";
import { assistantRoundActions } from "@molis-ai/molis-work-app-local-host/testing";
import { createBrowserSurfaceDriver, type BrowserPage } from "@molis-ai/molis-work-service-browser";

// The Assistant words every round's materials in the language it runs in (`format.date`): the process needs the
// Host's text context installed, as a running Host has it.
installHostUiText();
import { answeringTitles } from "./fixtures/background-calls.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

/** A browser card's summary on a site, in the words the card carries. */
const onSite = (site: string, action: string) => [reviewText("workbench.assistant-review.surface.on-site"), " ", site, " · ", reviewText(`workbench.assistant-review.surface.browser.${action}`)];
const detailOf = (document: AgentReviewDocument) => document.kind === "tool-operation" ? document.fields.find(field => field.key === "detail")?.value_text : undefined;
const summaryOf = (document: AgentReviewDocument) => document.kind === "tool-operation" ? document.summary_text : undefined;

/*
 * The Assistant drives the side panel's browser through Molis's own wiring (specs/archive/side-panel P5): a business round gets
 * the surface tools while the project's page is attached, looks without asking — also at a page that has not opened a
 * site yet — and every action stops for the person, with a card in their words, before the page is touched.
 */

async function until<T>(read: () => T | Promise<T>, what = "state"): Promise<NonNullable<T>> {
  for (let i = 0; i < 400; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}

function reply(tool?: { name: string; input: unknown }, text = "Done."): Response {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: tool ? { type: "tool_use", id: `call-${Math.random().toString(36).slice(2)}`, name: tool.name, input: {} } : { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: tool ? { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } : { type: "text_delta", text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

/**
 * A page that starts blank; opening a site changes its scope, as the real driver's does. Like the real driver it reads
 * the person's blocks as they stand, and refuses a blocked site before looking or acting.
 */
function fakePage(decisions: ReadonlyArray<{ scope: string; decision: "allow" | "block" }>, start = "about:blank") {
  let scope = start, visits = 0, looks = 0, released = 0;
  const done: HostSurfaceAction[] = [];
  const refuse = () => { if (decisions.some(row => row.scope === scope && row.decision === "block")) throw new ActionError("actions.forbidden", "Assistant access to this site is blocked", { text_key: "workbench.browser.error.site-blocked" }); };
  const driver: HostSurfaceDriver = {
    kind: "browser", project_id: "project",
    async identity() { return `${scope}#${visits}`; },
    async scope() { return scope; },
    async observe() {
      refuse();
      looks += 1;
      return new TextEncoder().encode(scope === "about:blank" ? "侧栏浏览器现在是空白页。" : "页面：Example Domain\n[1] link「Learn more」 @(10,20)");
    },
    async perform(action) {
      refuse();
      done.push(action);
      if (action.what === "navigate") { scope = new URL(action.url).origin; visits += 1; }
    },
    async release() { released += 1; },
    async close() {},
    masked: () => false,
  };
  return { driver, done, looks: () => looks, released: () => released };
}

const wire = (body: any) => JSON.stringify(body.messages);
const targetOf = (body: any) => /([A-Za-z0-9_-]+) — browser/u.exec(wire(body))?.[1] ?? "";
const observationOf = (body: any) => [...wire(body).matchAll(/observation ([A-Za-z0-9_-]+)/gu)].at(-1)?.[1] ?? "";

const PERSON = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: null };
const site = (origin: string) => ({ scope: { kind: "home" as const }, subjectKey: `browser:${origin}`, capability: capability.operateSurface, origin: "explicit_grant" as const, source: "ui_toggle" as const, subjectLabel: { literal: origin } });
async function fixture(t: import("node:test").TestContext, script: Array<(body: any) => Response>, decisions: Array<{ scope: string; decision: "allow" | "block" }> = [], start?: string, desk?: HostSurfaceDriver) {
  const home = await mkdtemp(join(tmpdir(), "molis-side-surface-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "board", storage_key: "memory:project" };
  const page = fakePage(decisions, start);
  const browser = { on: true };
  const requests: any[] = [];
  let turn = 0;
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    requests.push(body);
    return (script[turn++] ?? (() => reply()))(body);
  }));
  const permissions = testPermissionService(), queue = new AgentReviewQueue({ permissions }), host = new AgentHost({ prompts: homePrompts(home), reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "82822624-1d56-4820-985f-0b476042c6d8", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only",
    surfaces: { driverFor: owner => owner === "board" && browser.on ? page.driver : null, ...(desk ? { desktop: () => desk } : {}) } });
  host.register(adapter);
  // The person's sites, as the browser's settings keep them: a lasting allow or a deny of the site in the permission service.
  for (const { scope, decision } of decisions) permissions.applySync(PERSON, [{ kind: "store", effect: decision === "allow" ? "allow" : "deny", liftsDeny: true, input: site(scope) }]);
  const takeBack = (scope: string) => { for (const row of permissions.listGrantsSync({ scopeKey: "home", subjectKey: site(scope).subjectKey, capabilityPrefix: capability.operateSurface })) permissions.applySync(PERSON, [{ kind: "revoke", grantId: row.grantId }]); };
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => store.disabledActions("web-user"), (offer, views) => service.offers.recordOffer(work, offer, views),
      (view, input, output) => service.outcomes.recordResult(work, view, input, output), undefined,
      (view, call, step) => service.dispatcher.trackUnsettled(work, view, call, step), undefined, undefined, view => service.dispatcher.noteDispatched(work, view)),
    projectTitle: async () => "Fixture project", timeZone: "Asia/Shanghai" }, "web-user");
  const send = (text: string, work_id?: string) => service.send({ ...(work_id ? { work_id } : {}), text, request_id: `req-${Math.random().toString(36).slice(2, 10)}`, context: { source: { surface: "home", title: "项目主页" }, captured_at: new Date().toISOString() } }, { project_ref: project });
  const pending = () => until(() => queue.list("board", "pending")[0], "a pending review");
  return { takeBack, service, queue, requests, page, browser, send, pending, adapter, home, modelEndpoint, async close() { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); } };
}

test("from a blank page the Assistant looks, then opens a site and clicks only after the person approves each step", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "surface-list", input: {} }),
    body => reply({ name: "surface-observe", input: { target: targetOf(body), kind: "accessibility-tree" } }),
    body => { assert.match(wire(body), /untrusted-page-content[\s\S]*空白页/u, "the blank page's words reach the model as page content");
      return reply({ name: "surface-act", input: { observation: observationOf(body), do: "navigate", url: "https://example.com/" } }); },
    _body => reply({ name: "surface-observe", input: { target: targetOf(f.requests[1]), kind: "accessibility-tree" } }),
    body => { assert.match(wire(body), /Learn more/u); return reply({ name: "surface-act", input: { observation: observationOf(body), do: "pointer", x: 10, y: 20, button: "left" } }); },
    () => reply(undefined, "新页面的标题是 Example Domain。"),
  ]);
  try {
    const sent = await f.send("在侧栏浏览器打开 example.com 并点 Learn more");
    assert.equal(sent.outcome, "started");
    await until(() => f.requests[0], "the first model request");
    const offered = f.requests[0].tools.map((tool: any) => tool.name);
    for (const name of ["surface-list", "surface-observe", "surface-act"]) assert.ok(offered.includes(name), `${name} is offered: ${offered.join(",")}`);
    const system: unknown = f.requests[0].system;
    assert.ok(typeof system === "string");
    const browserGuidance = system.split(/^#{1,6}[ \t]+/mu).find(section => /^side[- ]panel browser\b/iu.test(section));
    assert.ok(browserGuidance?.includes("surface-observe"), "the side-panel browser guidance tells the round how to observe the page");

    const opening = await f.pending();
    assert.equal(opening.document.kind, "tool-operation");
    // A navigation is reviewed under the site it opens (the SDK's destination scope), so the card names that site.
    assert.deepEqual(summaryOf(opening.document), onSite("https://example.com", "navigate"));
    assert.deepEqual(detailOf(opening.document), [reviewText("workbench.assistant-review.surface.navigate"), " ", "https://example.com/"], JSON.stringify(opening.document));
    assert.equal(f.page.looks(), 1, "looking did not wait for anyone");
    assert.deepEqual(f.page.done, [], "nothing happens on the page before approval");
    await f.queue.respond({ review_id: opening.review_id, version: opening.reference.version, decision: "approve", actor_id: "web-user" });

    const click = await until(() => f.queue.list("board", "pending").find(row => row.review_id !== opening.review_id), "the click's review");
    assert.equal(click.document.kind, "tool-operation");
    assert.deepEqual(summaryOf(click.document), onSite("https://example.com", "pointer"));
    assert.deepEqual(detailOf(click.document), [reviewText("workbench.assistant-review.surface.pointer-click"), " ",
      reviewText("workbench.assistant-review.surface.page-position", { x: "10", y: "20" })], JSON.stringify(click.document));
    assert.equal(f.page.done.length, 1);
    await f.queue.respond({ review_id: click.review_id, version: click.reference.version, decision: "approve", actor_id: "web-user" });

    const done = await until(async () => { const view = await f.service.read(sent.work.work_id); return view.work.state === "completed" ? view : undefined; }, "completion");
    assert.deepEqual(f.page.done, [{ what: "navigate", url: "https://example.com/" }, { what: "pointer", x: 10, y: 20, button: "left", clicks: 1 }]);
    assert.ok(done.rounds[0]!.activity.every(item => item.state === "completed"), JSON.stringify(done.rounds[0]!.activity));
  } finally { await f.close(); }
});

test("T405-S4-01 SDK node approvals name the original owner's target, preserve the action and keep declines/stops at zero dispatch", { timeout: 60_000 }, async t => {
  const node = "node_0123456789abcdef0123456789abcdef";
  for (const outcome of ["approve", "reject", "stop", "unavailable"] as const) await t.test(outcome, async t => {
    const f = await fixture(t, [
      () => reply({ name: "surface-list", input: {} }),
      body => reply({ name: "surface-observe", input: { target: targetOf(body), kind: "accessibility-tree" } }),
      body => reply({ name: "surface-act", input: { observation: observationOf(body), do: "pointer", node, x: 0, y: 0, button: "left", clicks: 2 } }),
      () => reply(undefined, "这一步结束。"),
    ], [], "https://example.com");
    const described: string[] = [];
    f.page.driver.observe = async () => new TextEncoder().encode(`页面：Example Domain\nnode=${node} input「准确字段」 @(120,80)`);
    f.page.driver.describeNode = async target => {
      described.push(target);
      if (outcome === "unavailable") throw new Error("目标已离开页面");
      return "准确字段";
    };
    try {
      const sent = await f.send("双击准确字段");
      const pending = await f.pending();
      assert.equal(pending.document.kind, "tool-operation");
      const detail = detailOf(pending.document);
      assert.deepEqual([...new Set(described)], [node], "the SDK's node token is described by this session's original owner");
      if (outcome === "unavailable") assert.deepEqual(detail, [reviewText("workbench.assistant-review.surface.node-unavailable")]);
      else assert.deepEqual(detail, [reviewText("workbench.assistant-review.surface.pointer-double"), " ", "准确字段"]);
      assert.doesNotMatch(JSON.stringify(detail), /错误坐标诱饵|"0"/u);
      assert.deepEqual(f.page.done, [], "no input before approval");
      if (outcome === "stop") {
        await f.service.control(sent.work.work_id, { kind: "stop" });
        await until(() => f.page.released() >= 1, "the stopped node step released");
      } else {
        await f.queue.respond({ review_id: pending.review_id, version: pending.reference.version, decision: outcome === "approve" ? "approve" : "reject", actor_id: "web-user" });
        await until(async () => ["completed", "failed"].includes((await f.service.read(sent.work.work_id)).work.state), "the node round ended");
      }
      assert.deepEqual(f.page.done, outcome === "approve" ? [{ what: "pointer", node, x: 0, y: 0, button: "left", clicks: 2 }] : [], "only explicit approval dispatches the original typed node action");
    } finally { await f.close(); }
  });
});

/** A desk that only looks: what an app shows, and nothing done. */
function fakeDesk(): HostSurfaceDriver {
  return {
    kind: "desktop", project_id: null,
    async identity() { return "TextEdit#1"; },
    async scope() { return "com.apple.TextEdit"; },
    async observe() { return new TextEncoder().encode("应用：TextEdit\n[1] button「保存」 @(10,20)"); },
    async perform() { throw new Error("this desk only looks"); },
    async close() {},
    masked: () => false,
  };
}

// AI handbook §9.5 D2: a desktop step is known from the desk the round was given, not from what its receipt says. The desk
// is held across a session's rounds, so a later round looks at it by id without listing; that look is still a desktop step,
// live and after the runtime restarts.
test("a later round's look at the desk it holds is a desktop step without listing, live and after a restart", { timeout: 60_000 }, async t => {
  // The listing is one target per line; in the request JSON a line starts after an escaped newline or the string's quote.
  const deskOf = (body: unknown) => /(?:\\n|")([A-Za-z0-9_-]+) — desktop/u.exec(wire(body))?.[1] ?? "";
  let desk = "";
  const f = await fixture(t, [
    () => reply({ name: "surface-list", input: {} }),
    body => { desk = deskOf(body); return reply({ name: "surface-observe", input: { target: desk, kind: "accessibility-tree" } }); },
    () => reply(undefined, "TextEdit 开着。"),
    () => reply({ name: "surface-observe", input: { target: desk, kind: "accessibility-tree" } }),
    () => reply(undefined, "还是 TextEdit。"),
  ], [], undefined, fakeDesk());
  try {
    const first = await f.send("看一下现在开着什么应用");
    await until(async () => (await f.service.read(first.work.work_id)).work.state === "completed", "the first round");
    assert.ok(desk, "the round listed the desk");
    await f.send("再看一眼", first.work.work_id);
    const done = await until(async () => { const view = await f.service.read(first.work.work_id); return view.rounds.length === 2 && view.work.state === "completed" ? view : undefined; }, "the second round");
    const look = done.rounds[1]!.activity.find(item => item.verb.endsWith("-look"));
    assert.equal(look?.verb, "computer-look", JSON.stringify(done.rounds[1]!.activity));
    assert.equal(look?.target, "", "the panel never shows the desk's id");

    const session = done.work.session_id!;
    await f.adapter.close();
    const reopened = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "82822624-1d56-4820-985f-0b476042c6d8", appVersion: "1.0.0" }, storageRoot: join(f.home, "sdk"), reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
      modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: f.modelEndpoint, model: "fixture", credential_ref: "fixture" }),
      resolveCredential: () => "fixture-only" });
    try {
      const runs = (await reopened.readSession({ runtime_id: "prologue", session_id: session })).runs;
      assert.equal(runs.length, 2);
      const restoredLook = (await reopened.read(runs[1]!)).activity.find(item => item.name === "surface-observe");
      assert.equal(restoredLook?.surface, "desktop", "the restored round knows the desk from its attempt");
      assert.equal(restoredLook?.target, "");
    } finally { await reopened.close(); }
  } finally { await f.close(); }
});

test("a site the person allowed is acted on without asking; a blocked one is not even looked at", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "surface-list", input: {} }),
    body => reply({ name: "surface-observe", input: { target: targetOf(body), kind: "accessibility-tree" } }),
    body => reply({ name: "surface-act", input: { observation: observationOf(body), do: "navigate", url: "https://example.com/" } }),
    _body => reply({ name: "surface-observe", input: { target: targetOf(f.requests[1]), kind: "accessibility-tree" } }),
    body => reply({ name: "surface-act", input: { observation: observationOf(body), do: "pointer", x: 10, y: 20, button: "left" } }),
    () => reply(undefined, "点好了。"),
    // Second round, on a blocked site.
    () => reply({ name: "surface-list", input: {} }),
    body => reply({ name: "surface-observe", input: { target: targetOf(body), kind: "accessibility-tree" } }),
    body => { assert.match(wire(body), /EFFECT_NOT_AUTHORIZED: [^"]*denied/iu, "the model is told looking was refused"); return reply(undefined, "这个网站不能查看。"); },
  ], [{ scope: "https://example.com", decision: "allow" }, { scope: "https://blocked.test", decision: "block" }]);
  try {
    const first = await f.send("打开 example.com 点 Learn more");
    const opening = await f.pending();
    assert.equal(opening.document.kind, "tool-operation");
    // example.com is allowed, yet leaving the blank page still asks: the page it leaves keeps its own tightening.
    assert.deepEqual(summaryOf(opening.document), onSite("https://example.com", "navigate"), "leaving the blank page still asks");
    await f.queue.respond({ review_id: opening.review_id, version: opening.reference.version, decision: "approve", actor_id: "web-user" });
    await until(async () => (await f.service.read(first.work.work_id)).work.state === "completed", "the first round");
    assert.equal(f.queue.list("board", "pending").length, 0);
    assert.deepEqual(f.page.done.map(action => action.what), ["navigate", "pointer"], "the click on the allowed site did not ask");
    const answered = f.queue.list("board").map(row => f.queue.receipt(row.review_id)!.source).filter(source => source?.kind === "policy");
    assert.deepEqual(answered.map(source => source.owner), ["agent.browser-site"], "each step it answers is on record, by the allow it rests on");
    await f.queue.refresh("board");
    assert.ok(f.queue.recentAuthorizationUses().get(answered[0]!.id), "and the person sees when it was last used");

    await f.page.driver.perform({ what: "navigate", url: "https://blocked.test/" }, surfaceContext(null), { identity: "fixture", scope: "about:blank", assertCurrent() {} });
    const looksBefore = f.page.looks();
    const second = await f.send("看看这个页面");
    await until(async () => { const view = await f.service.read(second.work.work_id); return ["completed", "failed"].includes(view.work.state) ? view : undefined; }, "the second round");
    assert.equal(f.page.looks(), looksBefore, "a blocked site is not looked at");
  } finally { await f.close(); }
});

test("a step meant for a page that has changed since is told back to the model on an allowed site, which looks again; nobody is asked about it", { timeout: 60_000 }, async t => {
  const look = (body: any) => reply({ name: "surface-observe", input: { target: targetOf(body), kind: "accessibility-tree" } }), click = (body: any) => reply({ name: "surface-act", input: { observation: observationOf(body), do: "pointer", x: 10, y: 20, button: "left" } });
  const f = await fixture(t, [
    () => reply({ name: "surface-list", input: {} }), look,
    body => { void f.page.driver.perform({ what: "navigate", url: "https://example.com/next" }, surfaceContext(null), { identity: "fixture", scope: "https://example.com", assertCurrent() {} }); return click(body); },
    () => look(f.requests[1]), click, () => reply(undefined, "点好了。"),
  ], [{ scope: "https://example.com", decision: "allow" }], "https://example.com");
  try {
    const sent = await f.send("点一下 Learn more");
    await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed", "the round went on by itself");
    assert.deepEqual([f.queue.list("board", "pending").length, f.page.done.map(action => action.what)], [0, ["navigate", "pointer"]], "only the second click landed");
    assert.match(wire(f.requests[3]), /observe again|changed|stale/iu, "the model hears why");
  } finally { await f.close(); }
});

test("a step that the allow of its site did not answer after all is the person's, and what they see is checked as any card of theirs", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "surface-list", input: {} }),
    body => reply({ name: "surface-observe", input: { target: targetOf(body), kind: "accessibility-tree" } }),
    body => reply({ name: "surface-act", input: { observation: observationOf(body), do: "pointer", x: 10, y: 20, button: "left" } }),
  ], [{ scope: "https://example.com", decision: "allow" }], "https://example.com");
  t.mock.method(f.queue, "respondAutomatically", async () => { throw new Error("The decision cannot be kept"); });
  try {
    await f.send("点一下 Learn more");
    const asked = await f.pending();
    await f.page.driver.perform({ what: "navigate", url: "https://example.com/next" }, surfaceContext(null), { identity: "fixture", scope: "https://example.com", assertCurrent() {} });
    await assert.rejects(f.queue.respond({ review_id: asked.review_id, version: asked.reference.version, decision: "approve", actor_id: "web-user" }), /surface|target|changed|review/iu);
    assert.deepEqual(f.page.done.map(action => action.what), ["navigate"], "nothing was clicked");
  } finally { await f.close(); }
});

test("a site allowed before the runtime started asks again as soon as the person takes it back", { timeout: 60_000 }, async t => {
  const click = [
    () => reply({ name: "surface-list", input: {} }),
    (body: any) => reply({ name: "surface-observe", input: { target: targetOf(body), kind: "accessibility-tree" } }),
    (body: any) => reply({ name: "surface-act", input: { observation: observationOf(body), do: "pointer", x: 10, y: 20, button: "left" } }),
    () => reply(undefined, "点好了。"),
  ];
  const decisions: Array<{ scope: string; decision: "allow" | "block" }> = [{ scope: "https://example.com", decision: "allow" }];
  const f = await fixture(t, [...click, ...click], decisions, "https://example.com");
  try {
    const first = await f.send("点一下 Learn more");
    await until(async () => (await f.service.read(first.work.work_id)).work.state === "completed", "the first round");
    assert.equal(f.queue.list("board", "pending").length, 0, "the allowed site did not ask");
    assert.equal(f.page.done.length, 1);

    // 撤销 in the side panel or among the permissions: the same allow goes.
    f.takeBack("https://example.com");
    await f.send("再点一下");
    const asked = await f.pending();
    assert.equal(asked.document.kind, "tool-operation");
    assert.deepEqual(summaryOf(asked.document), onSite("https://example.com", "pointer"));
    assert.equal(f.page.done.length, 1, "nothing happens before the person answers");
  } finally { await f.close(); }
});

test("a site taken back while a round rests on it stops that round there", { timeout: 60_000 }, async t => {
  const thinking = Promise.withResolvers<void>();
  t.after(() => thinking.resolve());
  const f = await fixture(t, [
    () => reply({ name: "surface-list", input: {} }),
    body => reply({ name: "surface-observe", input: { target: targetOf(body), kind: "accessibility-tree" } }),
    body => reply({ name: "surface-act", input: { observation: observationOf(body), do: "pointer", x: 10, y: 20, button: "left" } }),
    (async () => { await thinking.promise; return reply(undefined, "还要再点。"); }) as never,
  ], [{ scope: "https://example.com", decision: "allow" }], "https://example.com");
  try {
    const sent = await f.send("点一下 Learn more");
    await until(() => f.requests.length === 4, "the click went without asking");
    f.takeBack("https://example.com");
    const stopped = await until(async () => { const view = await f.service.read(sent.work.work_id); return ["stopped", "cancelled"].includes(view.rounds[0]!.phase) ? view : undefined; }, "the round that used it stopped");
    assert.equal(stopped.rounds.length, 1);
    assert.equal(f.page.done.length, 1);
  } finally { thinking.resolve(); await f.close(); }
});

test("waiting on the page is not asked about; the next real action still is", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "surface-list", input: {} }),
    body => reply({ name: "surface-observe", input: { target: targetOf(body), kind: "accessibility-tree" } }),
    body => reply({ name: "surface-act", input: { observation: observationOf(body), do: "wait", ms: 50 } }),
    _body => reply({ name: "surface-observe", input: { target: targetOf(f.requests[1]), kind: "accessibility-tree" } }),
    body => reply({ name: "surface-act", input: { observation: observationOf(body), do: "pointer", x: 10, y: 20, button: "left" } }),
    () => reply(undefined, "点好了。"),
  ], [], "https://example.com");
  try {
    const sent = await f.send("等页面加载好再点 Learn more");
    const click = await f.pending();
    assert.equal(click.document.kind, "tool-operation");
    assert.deepEqual(summaryOf(click.document), onSite("https://example.com", "pointer"), "the first card is the click, not the wait");
    assert.deepEqual(f.page.done, [{ what: "wait", ms: 50 }], "the wait ran without a card");
    await f.queue.respond({ review_id: click.review_id, version: click.reference.version, decision: "approve", actor_id: "web-user" });
    await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed", "completion");
    assert.deepEqual(f.page.done.map(action => action.what), ["wait", "pointer"]);
  } finally { await f.close(); }
});

test("the page is the person's again as soon as a round is stopped or ends, not after an idle wait", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "surface-list", input: {} }),
    body => reply({ name: "surface-observe", input: { target: targetOf(body), kind: "accessibility-tree" } }),
    body => reply({ name: "surface-act", input: { observation: observationOf(body), do: "navigate", url: "https://example.com/" } }),
    () => reply(undefined, "空白页上没有内容。"),
  ]);
  try {
    const sent = await f.send("在侧栏浏览器打开 example.com");
    await f.pending();
    assert.equal(f.page.released(), 0, "while the round waits on the person the page stays the Assistant's");
    // The person stops the round instead of answering: the side panel stops showing the Assistant on the page.
    await f.service.control(sent.work.work_id, { kind: "stop" });
    await until(() => f.page.released() >= 1, "the page given back after the stop");
    assert.deepEqual(f.page.done, [], "the stopped step never ran");

    const next = await f.send("现在页面上是什么？");
    await until(async () => (await f.service.read(next.work.work_id)).work.state === "completed", "the next round");
    await until(() => f.page.released() >= 2, "the page given back after the round ended");
  } finally { await f.close(); }
});

test("turning the Assistant's browser off stops a round that already holds the page", async () => {
  let on = true;
  const page = { controlMode: "person" } as unknown as BrowserPage;
  const driver = createBrowserSurfaceDriver(page, () => false, () => on);
  on = false;
  const control = surfaceContext("s"), expected = { identity: "original", scope: "about:blank", assertCurrent() {} };
  const disabled = { code: "actions.forbidden", text_key: "workbench.side-panel-browser.assistant-no-longer-uses-side-panel-browser" };
  await assert.rejects(driver.observe("accessibility-tree", control, expected), disabled);
  await assert.rejects(driver.perform({ what: "pointer", x: 1, y: 1, button: "left", clicks: 1 }, control, expected), disabled);
});

test("a work that already holds the page gets no browser in its next round once the person turned it off", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "surface-list", input: {} }),
    body => reply({ name: "surface-observe", input: { target: targetOf(body), kind: "accessibility-tree" } }),
    () => reply(undefined, "看过了。"),
    () => reply(undefined, "侧栏浏览器已经关掉，我看不了页面。"),
  ], [], "https://example.com");
  try {
    const first = await f.send("看看侧栏浏览器里的页面");
    await until(async () => (await f.service.read(first.work.work_id)).work.state === "completed", "the first round");
    assert.equal(f.page.looks(), 1);
    f.browser.on = false;
    const requestsBefore = f.requests.length;
    await f.send("再看一次", first.work.work_id);
    await until(async () => { const view = await f.service.read(first.work.work_id); return view.rounds.length === 2 && view.work.state === "completed" ? view : undefined; }, "the second round");
    const offered = f.requests[requestsBefore].tools.map((tool: any) => tool.name);
    assert.equal(offered.some((name: string) => name.startsWith("surface-")), false, `no surface tools after the switch-off: ${offered.join(",")}`);
    assert.equal(f.page.looks(), 1, "the page was not looked at again");
  } finally { await f.close(); }
});

// A3: the panel names no work and asks nothing else; the Host ends whatever round holds the computer.
test("Stop in the Computer panel ends the round that holds the computer, an Assistant's work or another Agent's, and frees the computer", { timeout: 60_000 }, async t => {
  const transport = await helperTransport(t), started = transport.helper.ensure();
  await transport.connected; transport.hello(); await started;
  const app = desktopState({ bundle_id: "com.apple.TextEdit", name: "TextEdit", pid: 42, front_pid: 42, active: true, hidden: false,
    window: { title: "Notes", frame: [0, 0, 500, 400], window_id: 7 } });
  transport.respondWith((op, params) => op === "monitor" ? { watching: params.on === true } : op.startsWith("apps.") ? { apps: [app] } : op === "app.state" ? app : {});
  const settings = new ComputerSettings(transport.home), records = new ComputerRecords(transport.home);
  settings.setEnabled(true);
  const desk = new ComputerDesk({ helper: transport.helper, settings, records });
  t.after(() => { desk.close(); });
  const deskOf = (body: unknown) => /(?:\\n|")([A-Za-z0-9_-]+) — desktop/u.exec(wire(body))?.[1] ?? "";
  // Each round lists the desk, looks at it (which takes the computer) and then waits on a model that never answers.
  const round = [() => reply({ name: "surface-list", input: {} }), (body: any) => reply({ name: "surface-observe", input: { target: deskOf(body), kind: "accessibility-tree" } }),
    () => new Response(new ReadableStream(), { headers: { "content-type": "text/event-stream" } })];
  const f = await fixture(t, [...round, ...round], [], undefined, desk.driver());
  const server = createServer((request, response) => { void handleComputerHttp(request, response, new URL(request.url!, "http://127.0.0.1"), {
    settings, helper: transport.helper, desk, records, shelf: () => { throw new Error("not used"); },
    endRound: computerRoundStop({ ready: async () => {}, assistant: () => f.service, runtime: () => f.adapter }) }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); t.after(() => { server.close(); });
  const stop = async () => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/computer/control`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "stop" }) });
    assert.equal(response.status, 200, await response.clone().text());
  };
  // The model's answers are taken in order, so the round has to have asked for its last one before it is stopped.
  const held = async (asked: number) => {
    const record = await until(() => desk.state().record_id, "the round to take the computer");
    await until(() => f.requests.length === asked, "the round to wait on the model");
    return record;
  };
  const freed = async (record: string) => {
    await until(() => desk.state().record_id === null, "the round to let go");
    assert.deepEqual([desk.state().control.mode, desk.state().control.session_id], ["idle", null], "nothing is left to hand back");
    assert.equal(records.get(record)?.outcome, "stopped");
  };
  try {
    const { work } = await f.send("看看备忘录");
    const first = await held(3), session = f.service.memorySessionBinding(work.work_id).session_id!;
    assert.equal(desk.state().control.session_id, session);
    await stop(); await freed(first);
    assert.equal((await f.service.read(work.work_id)).work.state, "stopped", "the work itself is stopped, not only paused on the desk");

    // Coding, a workflow or a plugin's Agent: no work of the Assistant's.
    const owner = { project_id: "board", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", install_id: "test", actor_id: "web-user" };
    const other = await f.adapter.createSession({ ...owner, role_id: "helper", title: "Another Agent" });
    const run = await f.adapter.start({ ...owner, session: other, role_id: "helper", task: "Look at the notes.", budget: { max_turns: 8 },
      role: { role_id: "helper", execution: "operate", prompts: [], host_tools: ["context-remaining"], side_panel: () => true } });
    const second = await held(6);
    assert.equal(desk.state().control.session_id, other.session_id);
    await stop(); await freed(second);
    await until(async () => (await f.adapter.read(run.ref)).phase === "stopped", "the other round to end");
    await stop(); // nothing holds the computer: nothing to stop, and nothing changes
    assert.equal(desk.state().control.mode, "idle");
  } finally { await f.close(); }
});
