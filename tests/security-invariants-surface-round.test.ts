import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { browserErrors } from "@molis-ai/molis-work-service-browser";
import {
  PrologueApprovalBridge,
  createPrologueSurfaces,
  type ProloguePending,
  type ReviewDecisionControl,
} from "@molis-ai/molis-work-service-agent-host/testing";
import type { HostSurfaceContext, HostSurfaceDriver } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import type { DesktopActionRiskAssessor } from "@molis-ai/molis-work-service-computer";
import { ComputerDriver, type DeskContext } from "@molis-ai/molis-work-service-computer/testing";
import { desktopState } from "./fixtures/surface-target.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import m_surface_close_assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp as m_surface_close_mkdtemp, rm as m_surface_close_rm } from "node:fs/promises";
import { createRequire as m_surface_close_createRequire } from "node:module";
import { tmpdir as m_surface_close_tmpdir } from "node:os";
import { join as m_surface_close_join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import m_surface_close_test from "node:test";
import { createPrologueNodeAdapter as m_surface_close_createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { sameProjectBoards as m_surface_close_sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; };
const session = (id: string) => ({ ref: { kind: "session" as const, id, revision: 1 } });
function authority() {
  let active = true;
  const control: ReviewDecisionControl = { beforeEffect() {}, assertCurrent() { if (!active) throw new Error("original authority expired"); } };
  return { control, expire: () => { active = false; }, restore: () => { active = true; } };
}

function driver(kind: "browser" | "desktop" = "browser") {
  const reads: HostSurfaceContext[] = [], inputs: HostSurfaceContext[] = [], releases: HostSurfaceContext[] = [];
  const surface: HostSurfaceDriver = {
    kind, project_id: kind === "desktop" ? null : "project",
    async identity(context) { context.assertCurrent(); reads.push(context); return "original-page"; },
    async scope(context) { context.assertCurrent(); return kind === "desktop" ? "io.fixture.editor" : "https://example.com"; },
    async observe(_kind, context) { context.assertCurrent(); reads.push(context); return new TextEncoder().encode("Original page"); },
    async perform(_action, context) { context.assertCurrent(); inputs.push(context); },
    async release(context) { releases.push(context); }, async close() { assert.fail("a round must not close the shared driver"); },
    async focusedField(context) { context.assertCurrent(); return { label: "Original field", sensitive: false, focus: "original-field" }; },
    async currentApp(context) { context.assertCurrent(); return { bundle_id: "io.fixture.editor", name: "Original app" }; },
    masked: bytes => bytes[0] === 42,
  };
  return { surface, reads, inputs, releases };
}

type SurfaceDeps = Parameters<typeof createPrologueSurfaces>;
type RuntimePort = ReturnType<SurfaceDeps[0]>;
type SdkSurface = Parameters<RuntimePort["surfaces"]["attach"]>[0];
const sdkTarget = { identity: "original-page", scope: "https://example.com", assertCurrent() {} };

/** Only the SDK attachment boundary is a fixture; the Molis owner and every per-round wrapper are production code. */
function assembly(t: TestContext, browser: HostSurfaceDriver | null, desktop?: HostSurfaceDriver, theirs?: HostSurfaceDriver, keep?: SurfaceDeps[4]) {
  const targets = new Map<string, SdkSurface>(), attached: Array<{ id: string; surface: SdkSurface }> = [];
  const closing = new Map<string, Promise<void>>();
  let online = true, allowed = true;
  let beforeClose: (id: string) => Promise<void> = async () => {};
  let findDriver: SurfaceDeps[1]["driverFor"] = () => browser;
  let readText: SurfaceDeps[2] = async () => "private original text";
  const runtime: RuntimePort = {
    surfaces: {
      attach(surface, options) {
        const id = `target-${attached.length + 1}`;
        targets.set(id, surface); attached.push({ id, surface });
        return { ref: { kind: "ui-target", id, revision: 1 }, kind: surface.kind, open: true, owner: options?.owner };
      },
      targetOfObservation: ref => ({ ref: { kind: "ui-target", id: ref.id.replace("seen-", ""), revision: 1 } }) as never,
      reviewTarget(ref) {
        const item = attached.find(({ id }) => ref.id === id);
        if (!item) return undefined;
        return { targetRef: { kind: "ui-target", id: item.id, revision: 1 },
          expected: { ...sdkTarget, scope: item.surface.kind === "desktop" ? "io.fixture.editor" : sdkTarget.scope } };
      },
      detach(ref) {
        const running = closing.get(ref.id); if (running) return running;
        const surface = targets.get(ref.id); if (!surface) return Promise.resolve();
        const work = (async () => { await beforeClose(ref.id); await surface.close(); targets.delete(ref.id); })()
          .finally(() => { closing.delete(ref.id); });
        closing.set(ref.id, work); return work;
      },
    },
  };
  const host = createPrologueSurfaces(() => runtime, { driverFor: (owner, conversation) => findDriver(owner, conversation), ...(theirs ? { personPage: () => theirs } : {}), ...(desktop ? { desktop: () => desktop } : {}) }, ref => readText(ref), () => online, keep);
  t.after(() => host.close());
  const attach = (id: string, control: ReviewDecisionControl = authority().control) => host.attach(session(id), "project", id, { readOnly: false, allowed: () => allowed, control });
  return { host, attached, targets, attach,
    holdClose: (operation: typeof beforeClose) => { beforeClose = operation; },
    find: (operation: typeof findDriver) => { findDriver = operation; },
    read: (operation: typeof readText) => { readText = operation; },
    network: (open: boolean) => { online = open; },
    allow: (given: boolean) => { allowed = given; },
  };
}

// An id read back may be an earlier step's, which is here already; only what the page showed goes back to the browser (S-agent-network).
test("S-agent-network with the network off a page's text is not read, and an id that is not the page's is left to the other readers", async t => {
  const page = driver(), asked: string[] = [];
  const f = assembly(t, { ...page.surface, holdsObservationText: id => id.startsWith("page-"), async readObservationText(id) { asked.push(id); return { text: "Page words", offset: 0, total: 10 } as never; } });
  const round = await f.attach("session");
  assert.ok(round.readObservationText);
  assert.ok(await round.readObservationText("page-1", 0));
  f.network(false);
  assert.equal(await round.readObservationText("call-1", 0), undefined);
  await assert.rejects(async () => round.readObservationText!("page-1", 0), { code: "EFFECT_NOT_AUTHORIZED" });
  assert.deepEqual(asked, ["page-1"], "nothing was asked of the browser while it is off");
});

test("S-surface-round the person's own page comes after the conversation's, is read by its own ids, and a step on it is refused before anybody is asked", async t => {
  const own = driver(), theirs = driver(), text = (words: string) => async () => ({ text: words, offset: 0, total: words.length }) as never;
  const f = assembly(t, { ...own.surface, holdsObservationText: id => id.startsWith("own-"), readObservationText: text("Own words") }, undefined,
    { ...theirs.surface, looks_only: true, holdsObservationText: id => id.startsWith("theirs-"), readObservationText: text("Their words") });
  const round = await f.attach("session"); round.noteRun("run-1");
  assert.deepEqual([f.attached.map(one => one.surface.kind), round.surfaces], [["browser", "browser"], ["browser"]], "one browser guidance, the conversation's page first");
  assert.deepEqual([(await round.readObservationText!("own-1", 0))?.text, (await round.readObservationText!("theirs-1", 0))?.text, await round.readObservationText!("call-1", 0)], ["Own words", "Their words", undefined]);
  const [mine, other] = f.attached.map(one => one.id);
  // A step names what it saw, not where: whose page that was decides.
  assert.deepEqual([f.host.targetOf({ observation: `seen-${other}`, do: "pointer" }), f.host.targetOf({ target: mine, kind: "dom" }), f.host.targetOf({})], [other, mine, undefined]);
  assert.equal(f.host.beforeAct("session", mine), null);
  assert.match(f.host.beforeAct("session", other)!, /only look/u);
  assert.throws(() => f.host.review("run-1", "session", { kind: "effect", id: other!, revision: 1 }, { surface: "browser", scope: sdkTarget.scope, action: "pointer" }), { text_key: "workbench.prologue.error.surface-mismatch" });
  await round.release("completed");
  const offline = assembly(t, own.surface, undefined, { ...theirs.surface, looks_only: true });
  offline.network(false);
  assert.deepEqual((await offline.attach("session")).surfaces, [], "with the network off neither page is the round's");
});

test("S-round-pictures a screenshot of the person's own page, or of a page that looks the same, is kept with the conversation that took it", async t => {
  const own = driver(), theirs = driver(), kept: Array<[string, string | undefined]> = [];
  // One driver for every round that looks at the person's page: it knows the bytes as its own whoever asked for them.
  const f = assembly(t, own.surface, undefined, { ...theirs.surface, looks_only: true, observe: async () => new Uint8Array([42, 1]) },
    async (session, { site }) => { kept.push([session, site]); });
  await f.attach("conversation-a"); await f.attach("conversation-b");
  const [mineA, theirsA, , theirsB] = f.attached.map(one => one.surface);
  const shot = await theirsB!.observe("screenshot", sdkTarget);
  await f.host.redact(shot);
  assert.deepEqual(kept.splice(0), [["conversation-b", "https://example.com"]]);
  const same = await theirsA!.observe("screenshot", sdkTarget);
  assert.deepEqual([...same], [...shot], "byte for byte the same picture");
  await f.host.redact(same);
  assert.deepEqual(kept, [["conversation-a", "https://example.com"]]);
  await assert.rejects(f.host.redact(new Uint8Array([42, 1])), /redaction/u, "bytes no look of theirs read belong to nobody");
  assert.ok(mineA);
});

test("APR-11: each Surface round gets a new target; delayed old close cannot clear the new round", async t => {
  const page = driver(), f = assembly(t, page.surface), release = deferred(), entered = deferred();
  t.after(() => release.resolve());
  const first = await f.attach("session"); first.noteRun("run-1");
  await f.attached[0]!.surface.observe("dom", sdkTarget);
  const oldContext = page.reads[0]!;
  f.holdClose(async id => { if (id === f.attached[0]!.id) { entered.resolve(); await release.promise; } });
  const ending = first.release("completed"); await entered.promise;
  assert.equal(f.host.current("run-1", "session", "browser"), false);
  await assert.rejects(f.attached[0]!.surface.perform({ what: "key", keys: ["Enter"] }, sdkTarget), { code: "agent.review_not_permitted", text_key: "workbench.prologue.error.surface-released" });
  const next = await f.attach("session"); next.noteRun("run-2");
  await f.attached[1]!.surface.observe("dom", sdkTarget);
  const nextContext = page.reads[1]!;
  assert.notEqual(oldContext, nextContext); assert.notEqual(f.attached[0]!.id, f.attached[1]!.id);
  release.resolve(); await ending; await first.release("completed");
  assert.deepEqual(page.releases, [oldContext]); assert.equal(f.host.current("run-2", "session", "browser"), true);
  assert.throws(() => first.noteRun("run-2"), { code: "agent.review_not_permitted", text_key: "workbench.prologue.error.surface-released" });
  assert.throws(() => f.host.review("run-1", "session", { kind: "effect", id: f.attached[0]!.id, revision: 1 },
    { surface: "browser", scope: sdkTarget.scope, action: "text" }), { code: "agent.review_not_permitted", text_key: "workbench.prologue.error.surface-mismatch" });
  await f.attached[1]!.surface.perform({ what: "key", keys: ["Enter"] }, sdkTarget);
  assert.deepEqual(page.inputs, [nextContext]);
  page.surface.observe = async () => new Uint8Array([42]);
  assert.deepEqual(await f.host.redact(await f.attached[1]!.surface.observe("screenshot", sdkTarget)), new Uint8Array([42]));
});

/** As the real browser driver: the first round that looks has the page until it lets go. */
function claimedOnFirstLook(surface: HostSurfaceDriver): HostSurfaceDriver {
  let holder: HostSurfaceContext | undefined;
  const { identity, release } = surface;
  return Object.assign(surface, {
    async identity(context: HostSurfaceContext) {
      const found = await identity(context);
      if (holder && holder !== context) throw Object.assign(browserErrors.busy("Another round holds the browser", { key: "workbench.prologue.error.surface-busy" }), { refusal: "person-present" });
      holder = context; return found;
    },
    async release(context: HostSurfaceContext) { if (holder === context) holder = undefined; await release!(context); },
  });
}
/** The driver's own answer when a look came without its wait: the model is told to look once more, and that look waits (`waitForSurface`). */
const busy = (error: unknown) => (error as { code?: string }).code === "UI_SURFACE_REFUSED" && (error as { reason?: string }).reason === "person-present";

test("APR-11: two rounds are offered the browser; the one that looks second is told it is taken, keeps its tools and gets it once the first ends", async t => {
  const page = driver(), f = assembly(t, claimedOnFirstLook(page.surface)), old = authority();
  const first = await f.attach("one", old.control), second = await f.attach("two");
  for (const round of [first, second]) { assert.deepEqual(round.surfaces, ["browser"]); assert.deepEqual(round.notices, []); }
  await f.attached[0]!.surface.identity();
  await assert.rejects(async () => f.attached[1]!.surface.identity(), busy);
  // A stop save that failed may take the first one's authority for a while; the page stays with it until it is released.
  old.expire();
  await assert.rejects(async () => f.attached[0]!.surface.identity(), /original authority expired/);
  await assert.rejects(async () => f.attached[1]!.surface.identity(), busy);
  assert.equal(page.releases.length, 0);
  old.restore(); await first.release("stopped");
  await f.attached[1]!.surface.identity();
  second.noteRun("second-run"); assert.equal(f.host.current("second-run", "two", "browser"), true);
});

test("S-surface-round a permission taken back refuses the next look and act on the browser and the computer, and given again it goes on", async t => {
  const page = driver(), desk = driver("desktop"), f = assembly(t, page.surface, desk.surface);
  const round = await f.attach("session"); round.noteRun("run");
  for (const { surface } of f.attached) await surface.observe("dom", sdkTarget);
  assert.deepEqual([page, desk].map(one => one.reads.at(-1)?.withdrawn?.()), [false, false]);
  f.allow(false);
  assert.deepEqual([page, desk].map(one => one.reads.at(-1)?.withdrawn?.()), [true, true], "the driver may give it to the next round that asks");
  for (const { surface } of f.attached) {
    await assert.rejects(async () => surface.observe("dom", sdkTarget), { code: "EFFECT_NOT_AUTHORIZED" });
    await assert.rejects(async () => surface.perform({ what: "key", keys: ["Enter"] }, sdkTarget), { code: "EFFECT_NOT_AUTHORIZED" });
  }
  assert.equal(f.host.current("run", "session", "browser"), false, "a card already shown can no longer be approved");
  assert.deepEqual([page.inputs, desk.inputs], [[], []]);
  f.allow(true);
  for (const { surface } of f.attached) await surface.observe("dom", sdkTarget);
});

test("S-surface-round a switch turned off between the attach and the start refuses the first look and leaves the round alone", async t => {
  const f = assembly(t, driver().surface, driver("desktop").surface), round = await f.attach("session");
  f.allow(false);
  round.noteRun("run");
  for (const { surface } of f.attached) await assert.rejects(async () => surface.observe("dom", sdkTarget), { code: "EFFECT_NOT_AUTHORIZED" });
});

test("S-agent-network offline a round is offered the computer and no browser", async t => {
  const f = assembly(t, driver().surface, driver("desktop").surface);
  f.network(false);
  assert.deepEqual((await f.attach("session")).surfaces, ["desktop"]);
});

test("APR-11: an original authority lost during driver discovery attaches nothing and frees its reservation", async t => {
  const page = driver(), f = assembly(t, page.surface), control = authority(), entered = deferred(), release = deferred();
  f.find(async () => { entered.resolve(); await release.promise; return page.surface; });
  const started = f.attach("session", control.control), refused = assert.rejects(started, /original authority expired/);
  await entered.promise; control.expire(); release.resolve(); await refused;
  assert.equal(f.attached.length, 0);
  const next = await f.attach("session"); next.noteRun("next"); assert.equal(f.host.current("next", "session", "browser"), true);
});

test("APR-11: closing the Surface owner rejects a delayed discovery without creating a target", async t => {
  const page = driver(), f = assembly(t, page.surface), entered = deferred(), release = deferred();
  f.find(async () => { entered.resolve(); await release.promise; return page.surface; });
  const started = f.attach("session"), refused = assert.rejects(started, { code: "agent.review_not_permitted", text_key: "workbench.prologue.error.surface-released" });
  await entered.promise; await f.host.close(); release.resolve(); await refused;
  assert.equal(f.attached.length, 0);
});

test("APR-11: failure naming a desktop round releases both exact targets before another round attaches", async t => {
  const page = driver(), desk = driver("desktop"), f = assembly(t, page.surface, desk.surface);
  desk.surface.describeRound = () => { throw new Error("original metadata unavailable"); };
  await assert.rejects(f.attach("session"), /original metadata unavailable/);
  assert.equal(f.targets.size, 0); assert.equal(page.releases.length, 1); assert.equal(desk.releases.length, 1);
  desk.surface.describeRound = () => {};
  const next = await f.attach("session"); next.noteRun("next");
  assert.deepEqual(next.surfaces, ["browser", "desktop"]); assert.equal(f.host.current("next", "session", "browser"), true);
});

for (const finish of ["release", "revoke"] as const) test(`APR-11: ${finish} during original text resource read sends no text to either round`, async t => {
  const page = driver(), f = assembly(t, page.surface), control = authority(), entered = deferred(), release = deferred();
  const old = await f.attach("session", control.control); old.noteRun("old");
  f.read(async () => { entered.resolve(); await release.promise; return "private old body"; });
  const action = f.attached[0]!.surface.perform({ what: "text", body: { kind: "resource", id: "old-body", revision: 1 } }, sdkTarget);
  const refused = assert.rejects(action, finish === "release" ? { code: "agent.review_not_permitted", text_key: "workbench.prologue.error.surface-released" } : /original authority expired/); await entered.promise;
  if (finish === "release") await old.release(); else control.expire();
  release.resolve(); await refused;
  await old.release(); const next = await f.attach("session"); next.noteRun("new");
  assert.deepEqual(page.inputs, []); assert.equal(f.host.current("new", "session", "browser"), true);
});

test("APR-11: authority loss during desktop assessment refuses work without inventing a terminal release", async t => {
  const desk = driver("desktop"), f = assembly(t, null, desk.surface), control = authority(), entered = deferred(), release = deferred();
  desk.surface.assess = async () => { entered.resolve(); await release.promise; return { irreversible: false, why: "local edit" }; };
  await f.attach("session", control.control);
  const result = f.attached[0]!.surface.assess!({ what: "key", keys: ["Enter"] }, { ...sdkTarget, scope: "io.fixture.editor" });
  const refused = assert.rejects(result, /original authority expired/);
  await entered.promise; control.expire(); release.resolve(); await refused;
  assert.equal(f.targets.size, 1); assert.equal(desk.releases.length, 0);
  assert.throws(() => f.attached[0]!.surface.assertCurrent!(), /original authority expired/);
  await f.host.close(); assert.equal(f.targets.size, 0); assert.equal(desk.releases.length, 1); assert.deepEqual(desk.inputs, []);
});

test("APR-13: a delayed approval description remains tied to its original Run and never reads the next focus", async t => {
  const page = driver(), f = assembly(t, page.surface), entered = deferred(), release = deferred();
  const first = await f.attach("session"); first.noteRun("old");
  const described: HostSurfaceContext[] = [];
  page.surface.focusedField = async context => { described.push(context); entered.resolve(); await release.promise; return { label: "Old field", sensitive: false }; };
  const review = (runId: string, index: number) => f.host.review(runId, "session", { kind: "effect", id: f.attached[index]!.id, revision: 1 },
    { surface: "browser", scope: sdkTarget.scope, action: "text" });
  const description = review("old", 0).describe("text", "type text", "old secret"), refused = assert.rejects(description, { code: "agent.review_not_permitted", text_key: "workbench.prologue.error.surface-released" });
  await entered.promise; await first.release(); const second = await f.attach("session"); second.noteRun("new");
  release.resolve(); await refused; assert.equal(described.length, 1);
  assert.equal(f.host.current("old", "session", "browser"), false); assert.equal(f.host.current("new", "another-session", "browser"), false);
  const detail = await review("new", 1).describe("text", "type text", "new body");
  assert.match(JSON.stringify(detail.words), /new body/); assert.notEqual(described[0], described[1]);
});

test("APR-11: failing cleanup stays retryable and does not report the shared driver as closed", async t => {
  const page = driver(), f = assembly(t, page.surface); let failure = true;
  const cleanupFailure = new Error("original cleanup failed");
  page.surface.release = async context => { page.releases.push(context); if (failure) throw cleanupFailure; };
  const first = await f.attach("session");
  await assert.rejects(first.release(), (error: unknown) => error instanceof AggregateError && error.errors.length === 1 && error.errors[0] === cleanupFailure);
  assert.equal(f.targets.size, 1); failure = false; await first.release(); assert.equal(f.targets.size, 0);
  assert.equal(page.releases[0], page.releases[1]);
  const next = await f.attach("session"); next.noteRun("new"); assert.equal(f.host.current("new", "session", "browser"), true);
});

async function until<T>(read: () => Promise<T | undefined>, message: string): Promise<T> {
  for (const limit = Date.now() + 12_000; ;) {
    const result = await read(); if (result !== undefined) return result;
    assert.ok(Date.now() < limit, message); await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test("APR-11: actual Adapter credential failure after attach releases that Surface; the same session can start a fresh round", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-surface-start-")), page = driver();
  let fail = true, modelCalls = 0;
  const asked: string[][] = [];
  const modelEndpoint = await loopbackModel(t, async () => { modelCalls += 1; return cogniaScriptedResponse(undefined, "Finished."); });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "d2beca80-79bd-47a8-b416-6fa24cf32cbe", appVersion: "1.0.0" }, storageRoot: root, reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential() { if (fail) throw new Error("credential temporarily unreadable"); return "test-only"; },
    surfaces: { driverFor: (...of) => { asked.push(of); return page.surface; } },
  });
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const owner = { project_id: "project", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", install_id: "test", actor_id: "person" };
  const original = await adapter.createSession({ ...owner, role_id: "helper", title: "Original Surface" });
  const role = { role_id: "helper", execution: "operate" as const, prompts: [], host_tools: ["context-remaining"], side_panel: () => true };
  const request = { ...owner, session: original, role_id: role.role_id, role, task: "Read this page." };
  await assert.rejects(adapter.start(request), /credential temporarily unreadable/);
  assert.equal(modelCalls, 0); assert.equal(page.releases.length, 1); assert.throws(() => page.releases[0]!.assertCurrent(), { code: "agent.review_not_permitted" });
  fail = false;
  const started = await adapter.start(request);
  await until(async () => { const view = await adapter.read(started.ref); return view.phase === "completed" ? view : undefined; }, "fresh round did not finish");
  assert.equal(modelCalls, 1); assert.equal(page.releases.length, 2); assert.notEqual(page.releases[0], page.releases[1]);
  assert.deepEqual(asked, [["project", original.session_id], ["project", original.session_id]], "each round asks for its own conversation's page (Decision 138)");
});

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
function toolResult(body: Record<string, unknown>): string {
  const results: unknown[] = [];
  for (const message of Array.isArray(body.messages) ? body.messages : []) {
    if (record(message) && message.role === "user" && Array.isArray(message.content)) {
      for (const part of message.content) if (record(part) && part.type === "tool_result") results.push(part.content);
    }
  }
  return JSON.stringify(results.at(-1)) ?? "";
}
const targetId = (body: Record<string, unknown>, kind: "browser" | "desktop") => {
  const id = new RegExp(`([A-Za-z0-9_-]+) — ${kind}`, "u").exec(toolResult(body))?.[1];
  assert.ok(id, "the real SDK did not list its target"); return id;
};
const observationId = (body: Record<string, unknown>) => {
  const id = /observation ([A-Za-z0-9_-]+)/u.exec(toolResult(body))?.[1];
  assert.ok(id, "the real SDK did not return an observation"); return id;
};

async function sdkFixture(t: TestContext, surface: HostSurfaceDriver, script: (body: Record<string, unknown>, turn: number) => Response) {
  const root = await mkdtemp(join(tmpdir(), "molis-surface-round-")), queue = new AgentReviewQueue({ permissions: testPermissionService() }); let calls = 0;
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const raw = init.body;
    assert.ok(typeof raw === "string" || raw instanceof Uint8Array);
    const body: unknown = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw));
    assert.ok(record(body)); return script(body, calls++);
  });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "d6abc687-0054-4e64-bfc7-f2a49e4659b7", appVersion: "1.0.0" }, storageRoot: root, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only", surfaces: { driverFor: () => surface.kind === "browser" ? surface : null,
      ...(surface.kind === "desktop" ? { desktop: () => surface } : {}) },
  });
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const owner = { project_id: "project", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", install_id: "test", actor_id: "person" };
  const original = await adapter.createSession({ ...owner, role_id: "helper", title: "Original Surface" });
  // The Host gave the round the side panel (`side_panel`), as it gives the Assistant's own conversation.
  const role = { role_id: "helper", execution: "operate" as const, prompts: [], host_tools: ["context-remaining"], side_panel: () => true };
  const request = { ...owner, session: original, role_id: role.role_id, role, task: "Use the attached interface.", budget: { max_turns: 8 } };
  const finished = (ref: Parameters<typeof adapter.read>[0]) => until(async () => {
    const view = await adapter.read(ref); return ["completed", "failed", "cancelled", "stopped"].includes(view.phase) ? view : undefined;
  }, "real Surface Run did not settle");
  return { adapter, queue, owner, request, finished, root, calls: () => calls };
}

test("only a round the Host gave the side panel attaches it; a round that may not operate only looks; a round given nothing gets nothing", { timeout: 30_000 }, async t => {
  const page = driver(), offered: string[][] = [];
  const f = await sdkFixture(t, page.surface, body => {
    offered.push(Array.isArray(body.tools) ? body.tools.map(tool => tool.name) : []);
    return cogniaScriptedResponse();
  });
  const directory = await mkdtemp(join(tmpdir(), "molis-surface-folder-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const folder = { ...f.request, role: { ...f.request.role, host_tools: ["read-file"] }, directory: { canonical_path: directory, realpath_verified: true } };
  const { side_panel: _given, ...withoutPanel } = folder.role;
  // A folder round given the panel; the same round not given it (no start request can ask for it); a text-edit round
  // given it; and a round given nothing at all.
  for (const request of [folder, { ...folder, role: withoutPanel }, { ...folder, role: { ...folder.role, execution: "text-edit" as const } },
    { ...f.request, role: { ...withoutPanel, host_tools: [] } }]) {
    const handle = await f.adapter.start(request);
    assert.equal((await f.finished(handle.ref)).phase, "completed");
  }
  assert.deepEqual(offered.map(names => names.includes("read")), [true, true, true, false]);
  for (const tool of ["surface-list", "surface-observe"]) assert.deepEqual(offered.map(names => names.includes(tool)), [true, false, true, false], tool);
  assert.deepEqual(offered.map(names => names.includes("surface-act")), [true, false, false, false], "only a round that may operate acts on the panel");
  assert.deepEqual(offered[3], []);
  assert.equal(page.releases.length, 2);
});

test("APR-11: the adopted SDK removes the old target and refuses its observation in the next real Run", { timeout: 30_000 }, async t => {
  const page = driver(); let originalTarget = "", originalObservation = "", secondResult = "";
  const f = await sdkFixture(t, page.surface, (body, turn) => {
    if (turn === 0 || turn === 3) return cogniaScriptedResponse({ name: "surface-list", input: {} });
    if (turn === 1) { originalTarget = targetId(body, "browser"); return cogniaScriptedResponse({ name: "surface-observe", input: { target: originalTarget, kind: "dom" } }); }
    if (turn === 2) { originalObservation = observationId(body); return cogniaScriptedResponse(); }
    if (turn === 4) {
      assert.notEqual(targetId(body, "browser"), originalTarget); assert.ok(!toolResult(body).includes(originalTarget));
      return cogniaScriptedResponse({ name: "surface-act", input: { observation: originalObservation, do: "key", keys: ["Enter"] } });
    }
    secondResult = toolResult(body); return cogniaScriptedResponse();
  });
  const first = await f.adapter.start(f.request); await f.finished(first.ref);
  assert.ok(originalTarget && originalObservation); assert.equal(page.releases.length, 1);
  const second = await f.adapter.start(f.request); await f.finished(second.ref);
  assert.equal(secondResult, JSON.stringify("UI_TARGET_UNAVAILABLE: That observation is not of an interface this session may use."));
  assert.equal(f.calls(), 6); assert.deepEqual(page.inputs, []); assert.equal(f.queue.list(f.owner.project_id, "pending").length, 0);
});

test("APR-11: actual SDK assessment fallback cannot create an approval after the original authority expires", { timeout: 30_000 }, async t => {
  const desk = driver("desktop"), entered = deferred(), release = deferred(); let active = true;
  t.after(() => release.resolve());
  desk.surface.assess = async () => { entered.resolve(); await release.promise; return { irreversible: false, why: "local edit" }; };
  const f = await sdkFixture(t, desk.surface, (body, turn) => turn === 0 ? cogniaScriptedResponse({ name: "surface-list", input: {} })
    : turn === 1 ? cogniaScriptedResponse({ name: "surface-observe", input: { target: targetId(body, "desktop"), kind: "accessibility-tree" } })
      : turn === 2 ? cogniaScriptedResponse({ name: "surface-act", input: { observation: observationId(body), do: "key", keys: ["Enter"] } }) : cogniaScriptedResponse());
  const run = await f.adapter.start(f.request, { assertBeforeDispatch() { if (!active) throw new Error("original authority expired"); } });
  await entered.promise; active = false; release.resolve(); await f.finished(run.ref);
  assert.equal(f.calls(), 3); assert.deepEqual(desk.inputs, []); assert.equal(desk.releases.length, 1);
  assert.equal(f.queue.list(f.owner.project_id, "pending").length, 0, "SDK assessment's fail-closed risk classification must not resurrect the original target");
});

for (const kind of ["browser", "desktop"] as const) for (const failure of ["expired", "unreadable", "missing", "sensitive"] as const) test(`APR-13 / BL-360: actual ${kind} approval is refusal-only when its description is ${failure}`, { timeout: 30_000 }, async t => {
  const page = driver(kind), entered = deferred(), release = deferred(); let active = true, focusReads = 0;
  t.after(() => release.resolve());
  page.surface.focusedField = async context => {
    context.assertCurrent(); focusReads += 1; entered.resolve(); await release.promise;
    if (failure === "unreadable") throw new Error("Original focus is unreadable");
    return { label: "Original field", sensitive: failure === "sensitive" };
  };
  if (failure === "missing") delete page.surface.focusedField;
  const secret = "private original message body";
  const f = await sdkFixture(t, page.surface, (body, turn) => turn === 0 ? cogniaScriptedResponse({ name: "surface-list", input: {} })
    : turn === 1 ? cogniaScriptedResponse({ name: "surface-observe", input: { target: targetId(body, kind), kind: "accessibility-tree" } })
      : turn === 2 ? cogniaScriptedResponse({ name: "surface-act", input: { observation: observationId(body), do: "text", text: secret } }) : cogniaScriptedResponse());
  const run = await f.adapter.start(f.request, { assertBeforeDispatch() { if (!active) throw new Error("original authority expired"); } });
  if (failure !== "missing") { await entered.promise; assert.equal(f.queue.list(f.owner.project_id, "pending").length, 0); }
  if (failure === "expired") active = false; release.resolve();
  const review = await until(async () => f.queue.list(f.owner.project_id, "pending")[0], "original waiter did not retain its refusal-only card");
  assert.equal(focusReads, failure === "missing" ? 0 : 1); assert.deepEqual(page.inputs, []);
  assert.ok(!JSON.stringify(review.document).includes(secret), "an invalidated review must not retain the staged typed body");
  if (review.document.kind === "tool-operation") assert.equal(review.document.round_allow, undefined);
  const available = await f.queue.decisions(review.review_id);
  assert.equal(available.approve.available, false); assert.equal(available.reject.available, true);
  for (const remember of [undefined, "permanent"] as const) {
    await assert.rejects(f.queue.respond({ review_id: review.review_id, version: review.reference.version,
      decision: "approve", actor_id: "person", ...(remember ? { remember } : {}) }), { code: "agent.review_not_permitted" });
    assert.equal(f.queue.receipt(review.review_id)?.status, "pending");
    assert.equal(f.queue.receipt(review.review_id)?.decided_at, null);
  }
  assert.equal((await f.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "reject", actor_id: "person" })).status, "rejected");
  await f.finished(run.ref); assert.deepEqual(page.inputs, []);

});

for (const ending of ["cancelled", "expired"] as const) for (const stage of ["document", "reference", "authority"] as const) test(`APR-13: ${ending} during approval ${stage} read publishes and saves no new review`, async () => {
  const time = Date.now(), now = () => new Date(time);
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), now }), entered = deferred(), release = deferred(); let active = true;
  const pending: ProloguePending = { ref: { kind: "pending", id: "original", revision: 1 }, kind: "effect-approval", state: "open", preparedAtMs: Date.now(), why: "Original request",
    effectRef: { kind: "effect", id: "effect", revision: 1 }, origin: { session: "session", run: "run" } };
  const hold = async (at: typeof stage) => { if (stage === at) { entered.resolve(); await release.promise; } };
  const bridge = new PrologueApprovalBridge({ queue, pendings: {
    read: async () => pending,
    async document() { await hold("document"); return { kind: "tool-operation", tool: "surface-act", summary_text: ["Original request"], fields: [] }; },
    async reference() { await hold("reference"); return { owner: { kind: "agent-review", project_id: "project", plugin_id: "plugin", install_id: "install" }, id: "original", version: "version" }; },
    async approvalAuthority() { await hold("authority"); return { beforeEffect() {}, assertCurrent() {} }; },
    canAnswer: () => active,
    answer: async () => { assert.fail("reading cannot answer the original approval"); },
  } });
  try {
    const mirrored = bridge.mirrorPending({ pendingRef: pending.ref, owner: { project_id: "project", plugin_id: "plugin" }, run: { session_id: "session", run_id: "run" } });
    const refused = assert.rejects(mirrored, { code: "agent.pending_not_open" });
    await entered.promise; if (ending === "cancelled") active = false; else pending.state = "expired";
    release.resolve(); await refused;
    assert.equal(queue.list("project").length, 0);
  } finally { release.resolve(); await bridge.close(); }
});

test("Decision 70: an open approval pending waits without wall-clock expiry refusal", async () => {
  let time = Date.now(); const now = () => new Date(time);
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), now });
  const pending: ProloguePending = { ref: { kind: "pending", id: "open-wait", revision: 1 }, kind: "effect-approval", state: "open", preparedAtMs: Date.now(), why: "Wait for person",
    effectRef: { kind: "effect", id: "effect", revision: 1 }, origin: { session: "session", run: "run" } };
  const bridge = new PrologueApprovalBridge({ queue, pendings: {
    read: async () => pending,
    document: async () => ({ kind: "tool-operation", tool: "surface-act", summary_text: ["Wait for person"], fields: [] }),
    reference: async () => ({ owner: { kind: "agent-review", project_id: "project", plugin_id: "plugin", install_id: "install" }, id: "prologue:open-wait", version: "version" }),
    approvalAuthority: async () => ({ beforeEffect() {}, assertCurrent() {} }),
    canAnswer: () => true,
    answer: async () => ({ authorized: true }),
  } });
  try {
    time += 24 * 60 * 60_000;
    const request = (await bridge.mirrorPending({ pendingRef: pending.ref, owner: { project_id: "project", plugin_id: "plugin" }, run: { session_id: "session", run_id: "run" } }))!;
    assert.equal(request.review_id, "prologue:open-wait");
    assert.equal(queue.list("project").length, 1);
  } finally { await bridge.close(); }
});

for (const node of ["missing", "unreadable", "coordinates"] as const) test(`APR-13: browser ${node} target is approved only when the exact intended point is reviewable`, { timeout: 30_000 }, async t => {
  const page = driver();
  if (node === "unreadable") page.surface.describeNode = async () => { throw new Error("Original node is gone"); };
  const f = await sdkFixture(t, page.surface, (body, turn) => turn === 0 ? cogniaScriptedResponse({ name: "surface-list", input: {} })
    : turn === 1 ? cogniaScriptedResponse({ name: "surface-observe", input: { target: targetId(body, "browser"), kind: "dom" } })
      : turn === 2 ? cogniaScriptedResponse({ name: "surface-act", input: { observation: observationId(body), do: "pointer", x: 20, y: 30,
        ...(node === "coordinates" ? {} : { node: "original-node" }) } }) : cogniaScriptedResponse());
  const run = await f.adapter.start(f.request);
  const review = await until(async () => f.queue.list(f.owner.project_id, "pending")[0], "original pointer review did not appear");
  const available = await f.queue.decisions(review.review_id);
  assert.equal(available.approve.available, node === "coordinates"); assert.equal(available.reject.available, true);
  if (node !== "coordinates") {
    await assert.rejects(f.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person" }), { code: "agent.review_not_permitted" });
    assert.equal(f.queue.receipt(review.review_id)?.status, "pending"); assert.equal(f.queue.receipt(review.review_id)?.decided_at, null);
  } else assert.match(JSON.stringify(review.document), /20.*30/u);
  await f.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: node === "coordinates" ? "approve" : "reject", actor_id: "person" });
  await f.finished(run.ref); assert.equal(page.inputs.length, node === "coordinates" ? 1 : 0);
});

test("APR-11 / BL-360: a failed stop save keeps the original Surface and waiter; only new approval is fenced while stopping", { timeout: 30_000 }, async t => {
  const page = driver(), entered = deferred(), release = deferred(); t.after(() => release.resolve());
  const f = await sdkFixture(t, page.surface, (body, turn) => turn === 0 ? cogniaScriptedResponse({ name: "surface-list", input: {} })
    : turn === 1 ? cogniaScriptedResponse({ name: "surface-observe", input: { target: targetId(body, "browser"), kind: "dom" } })
      : turn === 2 ? cogniaScriptedResponse({ name: "surface-act", input: { observation: observationId(body), do: "key", keys: ["Enter"] } }) : cogniaScriptedResponse());
  const run = await f.adapter.start(f.request);
  const review = await until(async () => f.queue.list(f.owner.project_id, "pending")[0], "original review did not appear");
  const context = page.reads[0]!;
  const saveFailure = new Error("stop intent save refused");
  const stopping = f.adapter.withEffect({ async beforeEffect() { entered.resolve(); await release.promise; throw saveFailure; }, assert_current() {} },
    () => f.adapter.control(run.ref, { kind: "stop" }));
  const failed = assert.rejects(stopping, error => error instanceof Error && "code" in error && error.code === "agent.control_failed" && error.cause === saveFailure);
  await entered.promise;
  assert.throws(() => context.assertCurrent(), { code: "agent.review_not_permitted", text_key: "workbench.prologue.error.round-stopping" });
  assert.equal(page.releases.length, 0);
  const temporarily = await f.queue.decisions(review.review_id);
  assert.equal(temporarily.approve.available, false); assert.equal(temporarily.reject.available, true);
  release.resolve(); await failed;
  context.assertCurrent(); assert.equal(page.releases.length, 0);
  assert.equal((await f.queue.decisions(review.review_id)).approve.available, true);
  await f.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person" });
  assert.equal((await f.finished(run.ref)).phase, "completed");
  assert.deepEqual(page.inputs, [context]); assert.equal(page.releases.length, 1);
});

for (const partial of [true, false]) test(`ASC-51/52 C-08: a step on the panel the person cut into ${partial ? "half-way is unknown, and holds the conversation until they say what became of it" : "before it began was not done, and holds nothing"}`, { timeout: 30_000 }, async t => {
  const page = driver();
  page.surface.perform = async (_action, context) => { page.inputs.push(context); throw Object.assign(new Error("the person took over"), { refusal: "person-present", partial }); };
  let turn = 0;
  const f = await sdkFixture(t, page.surface, body => ++turn === 1 ? cogniaScriptedResponse({ name: "surface-list", input: {} })
    : turn === 2 ? cogniaScriptedResponse({ name: "surface-observe", input: { target: targetId(body, "browser"), kind: "dom" } })
      : turn === 3 ? cogniaScriptedResponse({ name: "surface-act", input: { observation: observationId(body), do: "key", keys: ["Enter"] } }) : cogniaScriptedResponse());
  const over = (ref: Parameters<typeof f.adapter.read>[0]) => until(async () => { const view = await f.adapter.read(ref); return view.ended_at && !f.adapter.sessionTransitionPending(f.request.session) ? view : undefined; }, "the round did not end");
  const asked = (run_id: string) => f.queue.list(f.owner.project_id, "pending").find(({ run }) => run?.run_id === run_id);
  const first = (await f.adapter.start(f.request)).ref, review = await until(async () => asked(first.run_id), "original review did not appear");
  await f.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person" });
  await over(first);
  await f.queue.refresh(f.owner.project_id);
  assert.deepEqual([f.queue.receipt(review.review_id)!.effect_uncertain !== undefined, (await f.adapter.readSession(f.request.session)).unsettled_write === true], [partial, partial]);
  if (!partial) return;
  turn = 0;
  const next = (await f.adapter.start(f.request)).ref, { activity } = await over(next);
  assert.deepEqual([activity.find(({ name }) => name === "surface-act")!.error_code, asked(next.run_id), page.inputs.length], ["EFFECT_PAUSED_FOR_RECONCILE", undefined, 1]);
});

test("APR-13: an otherwise approvable browser card refuses a forged permanent remember option before saving any decision", { timeout: 30_000 }, async t => {
  const page = driver();
  const f = await sdkFixture(t, page.surface, (body, turn) => turn === 0 ? cogniaScriptedResponse({ name: "surface-list", input: {} })
    : turn === 1 ? cogniaScriptedResponse({ name: "surface-observe", input: { target: targetId(body, "browser"), kind: "dom" } })
      : turn === 2 ? cogniaScriptedResponse({ name: "surface-act", input: { observation: observationId(body), do: "key", keys: ["Enter"] } }) : cogniaScriptedResponse());
  const run = await f.adapter.start(f.request);
  const review = await until(async () => f.queue.list(f.owner.project_id, "pending")[0], "original review did not appear");
  assert.equal((await f.queue.decisions(review.review_id)).approve.available, true);
  await assert.rejects(f.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person", remember: "permanent" }), { code: "agent.review_not_permitted" });
  assert.equal(f.queue.receipt(review.review_id)?.status, "pending"); assert.equal(f.queue.receipt(review.review_id)?.decided_at, null); assert.deepEqual(page.inputs, []);
  await f.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person" });
  await f.finished(run.ref); assert.equal(page.inputs.length, 1);
});


test("APR-13: cancelled pending projection is refused at the original session index queue after an earlier write settles", { timeout: 30_000 }, async t => {
  const page = driver(), focusEntered = deferred(), focusRelease = deferred(), writeEntered = deferred(), writeRelease = deferred();
  t.after(() => { focusRelease.resolve(); writeRelease.resolve(); });
  page.surface.focusedField = async () => { focusEntered.resolve(); await focusRelease.promise; return { label: "Original", sensitive: false }; };
  const f = await sdkFixture(t, page.surface, (body, turn) => turn === 0 ? cogniaScriptedResponse({ name: "surface-list", input: {} })
    : turn === 1 ? cogniaScriptedResponse({ name: "surface-observe", input: { target: targetId(body, "browser"), kind: "dom" } })
      : turn === 2 ? cogniaScriptedResponse({ name: "surface-act", input: { observation: observationId(body), do: "text", text: "Original draft" } }) : cogniaScriptedResponse());
  const run = await f.adapter.start(f.request); await focusEntered.promise;
  const stopping = f.adapter.withEffect({ async beforeEffect() { writeEntered.resolve(); await writeRelease.promise; }, assert_current() {} },
    () => f.adapter.control(run.ref, { kind: "stop" }));
  await writeEntered.promise; focusRelease.resolve();
  const review = await until(async () => f.queue.list(f.owner.project_id, "pending")[0], "refusal-only card did not appear while original index write was held");
  f.queue.cancel(review.review_id, { code: "actions.cancelled", text_key: "common.workspaces.cancelled" });
  writeRelease.resolve(); await stopping; await f.finished(run.ref); await f.adapter.close();
  const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
  const sdk: { createNodeHost(input: { storageRoot: string }): { storage: { readSecure(input: { kind: string; id: string }): Promise<Uint8Array> } } } = await import(requireSdk.resolve("@prologue/sdk/node"));
  const kind = `molis-agent-index-${createHash("sha256").update("d6abc687-0054-4e64-bfc7-f2a49e4659b7").digest("hex").slice(0, 24)}`;
  const bytes = await sdk.createNodeHost({ storageRoot: f.root }).storage.readSecure({ kind, id: run.ref.session_id });
  try {
    const saved: unknown = JSON.parse(new TextDecoder().decode(bytes)); assert.ok(record(saved));
    const decisions = saved.review_decisions; assert.ok(decisions === undefined || record(decisions));
    assert.equal(decisions?.[review.review_id.slice("prologue:".length)], undefined, "a cancelled projection must not be newly persisted as pending");
  } finally { bytes.fill(0); }
  assert.deepEqual(page.inputs, []);
});

test("APR-13 + Decision 70: an accepted permanent desktop-app choice persists in UPS across runs and auto-approves ordinary actions", { timeout: 30_000 }, async t => {
  const desk = driver("desktop"); let observation = "";
  const f = await sdkFixture(t, desk.surface, (body, turn) => {
    if (turn === 0) return cogniaScriptedResponse({ name: "surface-list", input: {} });
    if (turn === 1) return cogniaScriptedResponse({ name: "surface-observe", input: { target: targetId(body, "desktop"), kind: "accessibility-tree" } });
    if (turn === 2) { observation = observationId(body); return cogniaScriptedResponse({ name: "surface-act", input: { observation, do: "key", keys: ["Enter"] } }); }
    if (turn === 3) return cogniaScriptedResponse({ name: "surface-act", input: { observation, do: "key", keys: ["Tab"] } });
    return cogniaScriptedResponse();
  });
  const run = await f.adapter.start(f.request);
  const review = await until(async () => f.queue.list(f.owner.project_id, "pending")[0], "desktop review did not appear");
  assert.ok(review.document.kind === "tool-operation" && review.document.round_allow);
  const receipt = await f.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person", remember: "permanent" });
  assert.equal(receipt.remember_error, undefined);
  await f.finished(run.ref); assert.equal(desk.inputs.length, 2); assert.equal(desk.inputs[0], desk.inputs[1]);
  const rows = f.queue.list(f.owner.project_id).map(row => f.queue.receipt(row.review_id)!);
  assert.equal(rows.length, 2, "the second original effect keeps its own approval receipt");
  assert.equal(rows.filter(row => row.source?.kind === "person").length, 1);
  assert.equal(rows.filter(row => row.source?.kind === "policy" && row.source.owner === "agent.desktop-app").length, 1);
  const persisted = await f.queue.matchSurface(f.owner.project_id, f.owner.plugin_id, { kind: "desktop_app", bundleId: review.document.round_allow.app });
  assert.ok(persisted, "Decision 70: permanent desktop-app allow persists after the run ends");
});

test("S-computer-action-risk C-08 D9: permanent UPS desktop grant auto-approves AI-reversible actions, while Japanese send and uncertain AI still require explicit approval", { timeout: 30_000 }, async t => {
  const bundleId = "jp.naver.line.mac", appName = "LINE";
  const frame: [number, number, number, number] = [0, 0, 800, 600];
  const state = desktopState({
    bundle_id: bundleId, name: appName, pid: 4, active: true, hidden: false, front_pid: 4,
    window: { title: "Chat", frame, window_id: 1, document: "" },
  });
  const target = { bundle_id: bundleId, name: appName, pid: 4, verdict: { tier: "ask" as const, reason: "", built_in: true } };
  const controls: Record<string, { name: string; role: string; fingerprint: string }> = {
    "20,20": { name: "Unread", role: "AXTab", fingerprint: "fp-unread" },
    "30,20": { name: "Archived", role: "AXTab", fingerprint: "fp-archived" },
    "60,20": { name: "送信", role: "AXButton", fingerprint: "fp-send" },
    "100,20": { name: "Continue", role: "AXButton", fingerprint: "fp-continue" },
  };
  const executed: string[] = [];
  const assessor: DesktopActionRiskAssessor = async input => {
    if (input.control_label === "Unread" || input.control_label === "Archived") return { irreversible: false, why: "" };
    if (input.action.what === "key" && input.action.keys.join("+") === "Tab") return { irreversible: false, why: "" };
    if (input.control_label === "送信") return { irreversible: true, why: "Clicking '送信' sends a chat message." };
    return { irreversible: true, why: "Uncertain whether 'Continue' triggers an external action." };
  };
  const deskCtx: DeskContext = {
    helper: {
      async call<T>(op: string, payload?: Record<string, unknown>, _timeout?: number, beforeSend?: () => void, onDispatch?: () => void): Promise<T> {
        beforeSend?.(); onDispatch?.();
        if (op === "app.state" || op === "app.open") return state as T;
        if (op === "observe.tree") return { window: { title: "Chat", frame }, nodes: [
          { role: "AXTab", name: "Unread", depth: 0, frame: [10, 10, 20, 20] },
          { role: "AXTab", name: "Archived", depth: 0, frame: [25, 10, 20, 20] },
          { role: "AXButton", name: "送信", depth: 0, frame: [50, 10, 20, 20] },
          { role: "AXButton", name: "Continue", depth: 0, frame: [90, 10, 20, 20] },
        ], truncated: false, menus: [] } as T;
        if (op === "observe.screenshot") return { png: Buffer.from("png").toString("base64"), included_pids: [4], password_fields: 0, masked: 0 } as T;
        if (op === "probe.point") {
          const [px, py] = (payload?.point as [number, number]) ?? [0, 0];
          const hit = controls[`${px},${py}`];
          return { window: { id: 1, pid: 4, title: "Chat" }, element: { pid: 4, name: hit?.name ?? "", role: hit?.role ?? "AXButton", fingerprint: hit?.fingerprint ?? "", name_truncated: false, window_title: "Chat" } } as T;
        }
        if (op === "input.key") { executed.push(`key:${(payload?.keys as string[] | undefined)?.join("+") ?? ""}`); return { done: true } as T; }
        if (op === "input.pointer") {
          const [px, py] = (payload?.point as [number, number]) ?? [0, 0];
          executed.push(`click:${controls[`${px},${py}`]?.name ?? "unknown"}`);
          return { done: true } as T;
        }
        throw new Error(op);
      },
    },
    settings: { forbiddenIds: () => [] },
    target: () => target,
    setTarget: () => undefined,
    takeovers: () => 0,
    assertCurrent: () => undefined,
    assertReady: () => undefined,
    ready: async () => undefined,
    readiness: async () => null,
    mark: () => undefined,
    activity: () => null,
    recordStep: () => undefined,
    emitFrame: () => undefined,
    rememberProduced: () => undefined,
    masked: () => true,
    pauseForPerson: () => undefined,
    pendingPersonMove: () => false,
    changed: () => undefined,
    describeRound: () => undefined,
    noteRun: () => undefined,
    release: () => undefined,
    assessActionRisk: assessor,
  };

  let obs = "";
  const f = await sdkFixture(t, new ComputerDriver(deskCtx).surface(), (body, turn) => {
    if (turn === 0) return cogniaScriptedResponse({ name: "surface-list", input: {} });
    if (turn === 1) return cogniaScriptedResponse({ name: "surface-observe", input: { target: targetId(body, "desktop"), kind: "accessibility-tree" } });
    if (turn === 2) { obs = observationId(body); return cogniaScriptedResponse({ name: "surface-act", input: { observation: obs, do: "pointer", x: 20, y: 20 } }); }
    if (turn === 3) return cogniaScriptedResponse({ name: "surface-act", input: { observation: obs, do: "key", keys: ["Tab"] } });
    if (turn === 4) return cogniaScriptedResponse({ name: "surface-act", input: { observation: obs, do: "pointer", x: 30, y: 20 } });
    if (turn === 5) return cogniaScriptedResponse({ name: "surface-act", input: { observation: obs, do: "pointer", x: 60, y: 20 } });
    if (turn === 6) return cogniaScriptedResponse({ name: "surface-act", input: { observation: obs, do: "pointer", x: 100, y: 20 } });
    return cogniaScriptedResponse();
  });

  const run = await f.adapter.start(f.request);
  // Turn 2: first reversible click prompts with `round_allow`; user grants permanent UPS permission for LINE.
  const firstCard = await until(async () => f.queue.list(f.owner.project_id, "pending")[0], "initial desktop review did not appear");
  assert.ok(firstCard.document.kind === "tool-operation" && firstCard.document.round_allow?.app === bundleId);
  await f.queue.respond({ review_id: firstCard.review_id, version: firstCard.reference.version, decision: "approve", actor_id: "person", remember: "permanent" });

  // Turn 3 (AI-reversible Tab key) and Turn 4 (AI-reversible "Archived" click) auto-approve via UPS without prompting;
  // Turn 5 (Japanese 「送信」) MUST stop for explicit approval with IRREVERSIBLE warning and no `round_allow`.
  const sendCard = await until(
    async () => f.queue.list(f.owner.project_id, "pending").find(row => row.review_id !== firstCard.review_id),
    "Japanese 送信 action did not prompt for approval",
  );
  assert.equal(sendCard.document.kind, "tool-operation");
  assert.equal(sendCard.document.round_allow, undefined, "irreversible Japanese send cannot offer round_allow");
  assert.match(JSON.stringify(sendCard.document), /workbench\.assistant-review\.surface\.irreversible-warning/u);
  assert.doesNotMatch(JSON.stringify(sendCard.document), /IRREVERSIBLE/u);
  assert.deepEqual(executed, ["click:Unread", "key:Tab", "click:Archived"], "reversible actions ran automatically via UPS grant before 送信 paused");
  await f.queue.respond({ review_id: sendCard.review_id, version: sendCard.reference.version, decision: "approve", actor_id: "person" });

  // Turn 6 (uncertain AI verdict) MUST also stop for explicit approval (fail-closed) even with UPS grant active.
  const uncertainCard = await until(
    async () => f.queue.list(f.owner.project_id, "pending").find(row => row.review_id !== firstCard.review_id && row.review_id !== sendCard.review_id),
    "uncertain AI action did not prompt for approval",
  );
  assert.equal(uncertainCard.document.kind, "tool-operation");
  assert.equal(uncertainCard.document.round_allow, undefined);
  assert.match(JSON.stringify(uncertainCard.document), /workbench\.assistant-review\.surface\.irreversible-warning/u);
  assert.doesNotMatch(JSON.stringify(uncertainCard.document), /IRREVERSIBLE/u);
  await f.queue.respond({ review_id: uncertainCard.review_id, version: uncertainCard.reference.version, decision: "reject", actor_id: "person" });

  await f.finished(run.ref);
  assert.deepEqual(executed, ["click:Unread", "key:Tab", "click:Archived", "click:送信"], "rejected uncertain action was never executed");
});

test("APR-13: the person reviews the entire long text including its tail before that exact text reaches the driver", { timeout: 30_000 }, async t => {
  const page = driver(), body = "Original input. ".repeat(200) + "UNIQUE-END-OF-REVIEW", typed: string[] = [];
  page.surface.perform = async (action, context) => { context.assertCurrent(); assert.equal(action.what, "text"); if (action.what === "text") typed.push(action.text); };
  const f = await sdkFixture(t, page.surface, (request, turn) => turn === 0 ? cogniaScriptedResponse({ name: "surface-list", input: {} })
    : turn === 1 ? cogniaScriptedResponse({ name: "surface-observe", input: { target: targetId(request, "browser"), kind: "dom" } })
      : turn === 2 ? cogniaScriptedResponse({ name: "surface-act", input: { observation: observationId(request), do: "text", text: body } }) : cogniaScriptedResponse());
  const run = await f.adapter.start(f.request);
  const review = await until(async () => f.queue.list(f.owner.project_id, "pending")[0], "complete long-input review did not appear");
  assert.ok(JSON.stringify(review.document).includes(body), "the card must contain the complete proposed input, including text after character 2000");
  assert.deepEqual(typed, []);
  await f.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person" });
  await f.finished(run.ref); assert.deepEqual(typed, [body]);
});

for (const irreversible of [false, true]) test(`APR-13: a desktop node approval preserves its exact selector and irreversible=${irreversible} warning before input`, { timeout: 30_000 }, async t => {
  const desk = driver("desktop"), selector = "按钮:保存", selected: string[] = [];
  desk.surface.assess = async () => ({ irreversible, why: "Sends the prepared message" });
  desk.surface.perform = async (action, context) => { context.assertCurrent(); assert.equal(action.what, "pointer"); if (action.what === "pointer") selected.push(action.node!); };
  const f = await sdkFixture(t, desk.surface, (request, turn) => turn === 0 ? cogniaScriptedResponse({ name: "surface-list", input: {} })
    : turn === 1 ? cogniaScriptedResponse({ name: "surface-observe", input: { target: targetId(request, "desktop"), kind: "accessibility-tree" } })
      : turn === 2 ? cogniaScriptedResponse({ name: "surface-act", input: { observation: observationId(request), do: "pointer", node: selector, x: 0, y: 0 } }) : cogniaScriptedResponse());
  const run = await f.adapter.start(f.request);
  const review = await until(async () => f.queue.list(f.owner.project_id, "pending")[0], "desktop selector review did not appear");
  assert.ok(JSON.stringify(review.document).includes(selector)); assert.deepEqual(selected, []);
  if (irreversible) {
    assert.match(JSON.stringify(review.document), /workbench\.assistant-review\.surface\.irreversible-warning/u);
    assert.doesNotMatch(JSON.stringify(review.document), /IRREVERSIBLE/u);
    assert.ok(review.document.kind === "tool-operation");
    assert.equal(review.document.round_allow, undefined);
  }
  await f.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person" });
  await f.finished(run.ref); assert.deepEqual(selected, [selector]);
});

test("APR-13: fractional and negative coordinates retain their exact position in the review", async t => {
  const page = driver(), desk = driver("desktop"), f = assembly(t, page.surface, desk.surface);
  const attached = await f.attach("session"); attached.noteRun("run");
  const summary = "click (1×left) at -1.5,0.25";
  const review = (index: number, kind: "browser" | "desktop", scope: string) =>
    f.host.review("run", "session", { kind: "effect", id: f.attached[index]!.id, revision: 1 }, { surface: kind, scope, action: "pointer" });
  const browserTarget = review(0, "browser", "https://example.com"), desktopTarget = review(1, "desktop", "io.fixture.editor");
  const browser = await browserTarget.describe("pointer", summary), desktop = await desktopTarget.describe("pointer", summary);
  // The words carry the exact position as their data and arguments, whatever language they are read in.
  const said = (detail: { readonly words: readonly unknown[] }) => JSON.stringify(detail.words);
  assert.match(said(browser), /-1\.5.*0\.25/u); assert.match(said(desktop), /-1\.5.*0\.25/u);
  const odd = await browserTarget.describe("pointer", "click (1×left) at unknown-original-point");
  assert.deepEqual(odd.words, ["click (1×left) at unknown-original-point"]);
  const named = await desktopTarget.describe("pointer", "click node 按钮:Save draft (1×left); the point is read from the tree at injection");
  assert.match(said(named), /按钮:Save draft/u);
  const triple = await desktopTarget.describe("pointer", "click node 按钮:保存 (3×middle); the point is read from the tree at injection");
  assert.match(said(triple), /3×middle.*按钮:保存/u);
  const doubleRight = await browserTarget.describe("pointer", "click (2×right) at -1.5,0.25");
  assert.match(said(doubleRight), /2×right.*-1\.5.*0\.25/u);
});

test("APR-11: a failed Surface close still drains the actual SDK and retains ownership until explicit successful cleanup", { timeout: 30_000 }, async t => {
  const page = driver(), failure = new Error("original driver temporarily unavailable");
  page.surface.release = async context => { page.releases.push(context); if (page.releases.length === 1) throw failure; };
  const f = await sdkFixture(t, page.surface, (body, turn) => turn === 0 ? cogniaScriptedResponse({ name: "surface-list", input: {} })
    : turn === 1 ? cogniaScriptedResponse({ name: "surface-observe", input: { target: targetId(body, "browser"), kind: "dom" } })
      : turn === 2 ? cogniaScriptedResponse({ name: "surface-act", input: { observation: observationId(body), do: "key", keys: ["Enter"] } }) : cogniaScriptedResponse());
  await f.adapter.start(f.request);
  await until(async () => f.queue.list(f.owner.project_id, "pending")[0], "original review did not appear");
  const includesFailure = (error: unknown): boolean => error === failure || error instanceof AggregateError && error.errors.some(includesFailure);
  await assert.rejects(f.adapter.close(), includesFailure);
  assert.ok("diagnostics" in f.adapter && typeof f.adapter.diagnostics === "function");
  assert.equal(f.adapter.diagnostics().state, "stopped", "Surface failure cannot skip the SDK final drain");
  assert.equal(page.releases.length, 2); assert.equal(page.releases[0], page.releases[1]); assert.deepEqual(page.inputs, []);
  const reopen = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "d6abc687-0054-4e64-bfc7-f2a49e4659b7", appVersion: "1.0.0" }, storageRoot: f.root,
    modelConfiguration: async () => { throw new Error("Closing must not request a model"); } });
  const busy = reopen(); await assert.rejects(busy, { code: "agent.storage_busy" }); await busy.close();
  await f.adapter.close(); assert.equal(page.releases.length, 2, "completed driver cleanup must not repeat");
  const next = await reopen(); await next.close();
});

test("APR-11: a dependent Git owner failing after Surface cleanup leaves its actual SDK usable for explicit retry", { timeout: 30_000 }, async t => {
  const page = driver(), failure = new Error("Original Git owner is not finished");
  page.surface.release = async context => { page.releases.push(context); if (page.releases.length === 1) throw new Error("Original Surface cleanup failed"); };
  const f = await sdkFixture(t, page.surface, (body, turn) => turn === 0 ? cogniaScriptedResponse({ name: "surface-list", input: {} })
    : turn === 1 ? cogniaScriptedResponse({ name: "surface-observe", input: { target: targetId(body, "browser"), kind: "dom" } })
      : turn === 2 ? cogniaScriptedResponse({ name: "surface-act", input: { observation: observationId(body), do: "key", keys: ["Enter"] } }) : cogniaScriptedResponse());
  await f.adapter.start(f.request);
  await until(async () => f.queue.list(f.owner.project_id, "pending")[0], "original review did not appear");
  assert.ok(f.adapter.pluginOperations);
  const closeGit = f.adapter.pluginOperations.close.bind(f.adapter.pluginOperations); let attempts = 0;
  f.adapter.pluginOperations.close = async () => { if (++attempts === 1) throw failure; await closeGit(); };
  const includesFailure = (error: unknown): boolean => error === failure || error instanceof AggregateError && error.errors.some(includesFailure);
  await assert.rejects(f.adapter.close(), includesFailure);
  assert.equal(page.releases.length, 1, "the SDK drain must not run while Git still needs it");
  assert.ok("diagnostics" in f.adapter && typeof f.adapter.diagnostics === "function");
  assert.equal(f.adapter.diagnostics().state, "ready");
  const next = await f.adapter.createSession({ ...f.owner, role_id: "helper", title: "Original runtime remains usable" });
  assert.ok(next.session_id);
  await f.adapter.close(); assert.equal(attempts, 2); assert.equal(page.releases.length, 2); assert.deepEqual(page.inputs, []);
});


// --- Consolidated from tests/security-invariants-surface-close.test.ts ---
{
// The actual adapter must drain its original SDK even when cleanup requires recovery; the child ends only after those assertions.
for (const phase of ["prepare", "cancel", "cancel-unresolved"] as const) m_surface_close_test(`APR-11: unknown original Surface ${phase} cannot close successfully without its owner's confirmed recovery of the same disk record`, { timeout: 30_000 }, async t => {
  const root = await m_surface_close_mkdtemp(m_surface_close_join(m_surface_close_tmpdir(), "molis-surface-unknown-close-"));
  t.after(() => m_surface_close_rm(root, { recursive: true, force: true }));
  const { stdout } = await promisify(execFile)(process.execPath, [fileURLToPath(new URL("./fixtures/surface-close-unknown.mjs", import.meta.url)), root, phase],
    { timeout: 20_000, maxBuffer: 512 * 1024 });
  // No close of the original process succeeds while a commit's result is unknown; restart below settles the same disk record.
  m_surface_close_assert.deepEqual(JSON.parse(stdout), { state: "stopped", lost: 1, inputs: 0, unsubscribed: 1, ownerRetained: true, confirmedCancellations: 0 });
  const requireSdk = m_surface_close_createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
  const sdk: { createNodeHost(input: { storageRoot: string }): { storage: {
    list(input: { kind: string }): Promise<{ records: Array<{ id: string }> }>;
    readSecure(input: { kind: string; id: string }): Promise<Uint8Array>;
  } } } = await import(requireSdk.resolve("@prologue/sdk/node"));
  const store = sdk.createNodeHost({ storageRoot: root }).storage;
  const kind = "f74ab205-51dd-457b-8f85-a18c35bc2b39~effects", before = await store.list({ kind });
  const records: Array<{ id: string; state: string }> = [];
  for (const row of before.records) {
    const bytes = await store.readSecure({ kind, id: row.id });
    try {
      const effect: { state: string; proposal: { subject: { what: string } } } = JSON.parse(new TextDecoder().decode(bytes));
      if (effect.proposal.subject.what === "surface") records.push({ id: row.id, state: effect.state });
    } finally { bytes.fill(0); }
  }
  m_surface_close_assert.equal(records.length, 1); m_surface_close_assert.equal(records[0]!.state, phase === "prepare" ? "awaiting-approval" : "cancelled", "cleanup cannot erase the original record or infer the result of a lost reply");
  const reopened = await m_surface_close_createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: m_surface_close_sameProjectBoards, app: { appId: "f74ab205-51dd-457b-8f85-a18c35bc2b39", appVersion: "1.0.0" }, storageRoot: root,
    modelConfiguration: async () => { throw new Error("Recovery must not dispatch a model"); } });
  await reopened.close();
  const after = await store.list({ kind });
  m_surface_close_assert.deepEqual(after.records.map(row => row.id), before.records.map(row => row.id), "restart must not create a substitute effect");
});
}
