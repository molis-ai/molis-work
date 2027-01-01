import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { AgentReviewQueue, createPrologueNodeAdapter, SURFACE_PROMPTS } from "@molis-ai/molis-work-service-agent-host";
import { createBrowserSurfaceDriver, createPersonPageLook } from "@molis-ai/molis-work-service-browser";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { HostSurfaceDriver } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { observeSurface, surfaceContext } from "./fixtures/surface-target.js";
import { browserTransport } from "./fixtures/surface-transport.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

// Decision 138: a round whose page the person took waits before its next look and goes on by itself once it has the page back. Whatever ends
// its claim to the page ends the wait at once. The real runtime, the real driver and the real page; only Chrome and the model are stand-ins.

type Body = Record<string, unknown> & { messages: Array<{ role: string; content: unknown }> };
const wire = (body: Body) => JSON.stringify(body.messages);
const lastResult = (body: Body) => JSON.stringify(body.messages.at(-1));
const listed = { name: "surface-list", input: {} };
const look = (body: Body) => ({ name: "surface-observe", input: { target: /([A-Za-z0-9_-]+) — browser/u.exec(wire(body))![1]!, kind: "dom" } });

async function until<T>(read: () => T | Promise<T>, what: string, ms = 15_000): Promise<NonNullable<T>> {
  for (const limit = Date.now() + ms; ;) {
    const value = await read(); if (value) return value as NonNullable<T>;
    assert.ok(Date.now() < limit, `${what} did not come`); await new Promise(resolve => setTimeout(resolve, 10));
  }
}

type Asked = { name: string; input: unknown } | undefined;
async function stand(t: TestContext, steps: Array<(body: Body) => Asked | Promise<Asked>>, more: { theirs?: true; desktop?: HostSurfaceDriver; tools?: string[] } = {}) {
  const f = await browserTransport(t), root = await mkdtemp(join(tmpdir(), "molis-surface-wait-"));
  let text = "before";
  f.respondWith(({ method, params }) => {
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "frame" } } };
    if (method === "Page.createIsolatedWorld") return { executionContextId: 12 };
    if (method === "Page.getNavigationHistory") return { currentIndex: -1, entries: [] };
    if (method === "Runtime.evaluate") return { result: { value: String(params.expression).includes("const selected") ? JSON.stringify({ title: "Page", selection: false, text }) : "" } };
    return undefined;
  });
  await f.page.ensure();
  f.page.targetInfo({ targetId: (await f.page.session()).targetId, title: "Page", url: "https://site.example/" });
  const on = { browser: true }, driver = createBrowserSurfaceDriver(f.page, () => false, () => on.browser), queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const theirs = createPersonPageLook(f.page);
  t.after(async () => { await driver.close(); await theirs.close(); });
  const requests: Body[] = [];
  const endpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)) as Body;
    requests.push(body);
    return cogniaScriptedResponse(await steps[requests.length - 1]?.(body), "Finished.");
  });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "3f3f7f0a-6b1e-4b52-9a5e-0c0f6a1f7d11", appVersion: "1.0.0" },
    storageRoot: root, reviewQueue: queue, resolveCredential: () => "test-only", surfaces: { driverFor: () => driver, ...(more.theirs ? { personPage: () => theirs } : {}), ...(more.desktop ? { desktop: () => more.desktop! } : {}) },
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }) });
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const allowed = { panel: true };
  const owner = { project_id: "project", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", install_id: "test", actor_id: "person" };
  const role = { role_id: "helper", execution: "operate" as const, prompts: [], host_tools: ["context-remaining", ...more.tools ?? []], side_panel: () => allowed.panel };
  const opened = () => adapter.createSession({ ...owner, role_id: "helper", title: "Round" });
  const start = async (at?: Awaited<ReturnType<typeof opened>>) => {
    const session = at ?? await opened();
    return (await adapter.start({ ...owner, session, role_id: role.role_id, role, task: "Check the page.", budget: { max_turns: 12 } })).ref;
  };
  const settled = (ref: Parameters<typeof adapter.read>[0]) => until(async () => { const view = await adapter.read(ref); return ["completed", "failed", "cancelled", "stopped"].includes(view.phase) ? view : undefined; }, "the end of the round");
  const waits = (ref: Parameters<typeof adapter.read>[0], what: AgentRunView["surface_wait"]) => until(async () => JSON.stringify((await adapter.read(ref)).surface_wait) === JSON.stringify(what), `waiting for ${JSON.stringify(what)}`);
  const looks = () => f.frames.filter(({ method, params }) => method === "Runtime.evaluate" && String(params.expression).includes("const selected")).length;
  return { page: f.page, adapter, queue, requests, session: opened, start, settled, waits, looks, allowed, on, write(next: string) { text = next; } };
}

const PERSON = { surface: "browser", for: "person" } as const;
/** The round looks, the person takes the page as it thinks, and it looks again. */
const taken = (s: () => Awaited<ReturnType<typeof stand>>) => [() => listed, look, (body: Body) => { s().page.personActs("down"); return look(body); }];

test("a round whose page was taken waits without asking the model anything, and goes on by itself from the page as it is handed back", { timeout: 40_000 }, async t => {
  const s: Awaited<ReturnType<typeof stand>> = await stand(t, taken(() => s)), run = await s.start();
  await s.waits(run, PERSON);
  const asked = s.requests.length, seen = s.looks();
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.deepEqual([s.requests.length, s.looks(), (await s.adapter.read(run)).phase], [asked, seen, "running"]);
  s.write("what the person left"); s.page.handBack();
  const view = await s.settled(run);
  assert.equal(view.phase, "completed");
  assert.equal(view.surface_wait, undefined);
  assert.match(lastResult(s.requests.at(-1)!), /what the person left/u);
});

test("stopping a round that waits for the page ends it at once, and nothing is looked at", { timeout: 40_000 }, async t => {
  const s: Awaited<ReturnType<typeof stand>> = await stand(t, taken(() => s)), run = await s.start();
  await s.waits(run, PERSON);
  const seen = s.looks(), began = Date.now();
  await s.adapter.control(run, { kind: "stop" });
  assert.notEqual((await s.settled(run)).phase, "completed");
  assert.ok(Date.now() - began < 3_000);
  assert.equal(s.looks(), seen);
});

test("the browser withdrawn from a round that waits for it: the round goes on without it", { timeout: 40_000 }, async t => {
  const s: Awaited<ReturnType<typeof stand>> = await stand(t, taken(() => s)), run = await s.start();
  await s.waits(run, PERSON);
  const seen = s.looks(); s.allowed.panel = false;
  assert.equal((await s.settled(run)).phase, "completed");
  assert.equal(s.looks(), seen);
  assert.match(lastResult(s.requests.at(-1)!), /EFFECT_NOT_AUTHORIZED/u);
});

test("AI's use of the browser turned off while a round waits for the page: the wait ends, and the round goes on without it", { timeout: 40_000 }, async t => {
  const s: Awaited<ReturnType<typeof stand>> = await stand(t, taken(() => s)), run = await s.start();
  await s.waits(run, PERSON);
  const seen = s.looks(); s.on.browser = false;
  assert.equal((await s.settled(run)).phase, "completed");
  assert.equal(s.looks(), seen);
});

test("S-surface-browser-round the network turned off while a round waits for the page: the wait ends, and the round goes on without it", { timeout: 40_000 }, async t => {
  const s: Awaited<ReturnType<typeof stand>> = await stand(t, taken(() => s)), run = await s.start();
  await s.waits(run, PERSON);
  const seen = s.looks();
  await s.adapter.conversation!.setNetwork({ runtime_id: "prologue", session_id: run.session_id }, "off");
  assert.equal((await s.settled(run)).phase, "completed");
  assert.equal(s.looks(), seen);
  assert.match(lastResult(s.requests.at(-1)!), /The person turned the network off/u);
});

test("S-surface-computer-round the runtime tells the computer where each step goes and what the round is at, and a round the person has do without it gets no look", { timeout: 40_000 }, async t => {
  const told: string[] = []; let looks = 0, without = false;
  const desktop: HostSurfaceDriver = { kind: "desktop", project_id: null, identity: async () => "desk", scope: async () => "com.example.app", observe: async () => { looks++; return new TextEncoder().encode("A window"); },
    perform: async () => undefined, close: async () => undefined, masked: () => false, waitsFor: () => without ? "turn" : null, declined: () => without,
    turned: (_round, elsewhere) => { told.push(elsewhere ? "elsewhere" : "here"); }, step: (_round, now) => { told.push(now); } };
  const lookThere = (body: Body) => ({ name: "surface-observe", input: { target: /\\n([A-Za-z0-9_-]+) — desktop/u.exec(wire(body))![1]!, kind: "accessibility-tree" } });
  const press = (body: Body) => ({ name: "surface-act", input: { observation: /observation ([A-Za-z0-9_-]+)/u.exec(lastResult(body))![1]!, do: "key", keys: ["Enter"] } });
  const s = await stand(t, [() => listed, lookThere, press, lookThere, press, () => ({ name: "context-remaining", input: {} }), body => { without = true; return lookThere(body); }], { desktop });
  const run = await s.start(), seen = new Set<string>();
  // The person allows the first step and declines the second: from either answer on it is under way again, and then over.
  for (const decision of ["approve", "reject"] as const) {
    const { review_id, reference } = await until(() => s.queue.list("project").find(review => !seen.has(review.review_id) && s.queue.get(review.review_id)), "the question");
    seen.add(review_id);
    await s.queue.respond({ review_id, version: reference.version, decision, actor_id: "person" });
  }
  assert.equal((await s.settled(run)).phase, "completed");
  // Of one step, the event that it was called and the hook before it come in either order.
  const steps = told.join(" ").split("thinking").map(step => step.trim().split(" ").toSorted()), asked = ["asking", "doing", "doing", "here"];
  assert.deepEqual(steps, [["doing", "elsewhere"], ["doing", "here"], asked, ["doing", "here"], asked, ["doing", "elsewhere"], ["doing", "here"], [""]]);
  assert.equal(looks, 2, "not looked at again");
  assert.ok(lastResult(s.requests.at(-1)!).includes(SURFACE_PROMPTS.find(prompt => prompt.prompt_id === "surface.declined")!.body));
});

test("S-surface-computer-round what the Host itself asks the person for a round, before its next step or before work goes elsewhere, is the round's own step waiting for them", { timeout: 40_000 }, async t => {
  const told: string[] = [];
  const desktop: HostSurfaceDriver = { kind: "desktop", project_id: null, identity: async () => "desk", scope: async () => "com.example.app", observe: async () => new TextEncoder().encode("A window"),
    perform: async () => undefined, close: async () => undefined, masked: () => false, step: (_round, now) => { told.push(now); } };
  const opens = (id: string) => () => ({ name: "board-open", input: { id, title: id, onFailure: "block-for-human" } });
  const done = (node: string) => (body: Body) => {
    const [, board, version] = [...wire(body).matchAll(/board ([\w-]+) at version (\d+)/gu)].sort((a, b) => Number(a[2]) - Number(b[2])).at(-1)!;
    return { name: "board-report", input: { board, version: Number(version), node, state: "succeeded", note: "Checked." } };
  };
  const answered = async (kind: string) => {
    const { review_id, reference } = await until(() => s.queue.list("project", "pending").find(review => review.document.kind === kind), `the question (${kind})`);
    const asking = told.at(-1), before = told.length;
    await s.queue.respond({ review_id, version: reference.version, decision: "approve", actor_id: "person" });
    return { asking, then: await until(() => told[before], "what the round is at after it") };
  };
  let handed: Awaited<ReturnType<typeof answered>> | undefined;
  const s: Awaited<ReturnType<typeof stand>> = await stand(t, [opens("first"), done("first"), opens("second"), async body => {
    const put = s.adapter.collaboration!.askHandout!(run, { title: "Part", document: { kind: "tool-operation", tool: "delegate-work", summary_text: [], fields: [] }, hands_to: { tool: "codex", title: "Codex" }, lasting: true });
    handed = await answered("tool-operation"); assert.ok(await put);
    return done("second")(body);
  }], { desktop, tools: ["board-read", "board-open", "board-report"] });
  const session = await s.session();
  await s.adapter.conversation!.setStepPause(session, "ask_before_next_step");
  const run = await s.start(session);
  assert.deepEqual(await answered("step-continuation"), { asking: "asking", then: "doing" }, "the step it asked before is taken up");
  const view = await s.settled(run);
  assert.equal(view.phase, "completed", view.stop_reason);
  assert.deepEqual(handed, { asking: "asking", then: "thinking" });
  assert.equal(told.at(-1), "thinking");
});

// What came with their words makes the Host hand the whole on, with what they wrote kept as theirs: a file, a selection, a Skill, an `@`.
for (const [how, sent] of [["by itself", { text: "先别看页面，直接说结论。", key: "words-1" }],
  ["with something that came along", { text: "先别看页面，直接说结论。\n\n<material>说明</material>", key: "words-2", source: "host", original: { text: "先别看页面，直接说结论。", source: "person" } }]] as const) {
  test(`S-surface-browser-round the person writes to a round that waits for the page, ${how}: it reads that instead of waiting on`, { timeout: 40_000 }, async t => {
    const s: Awaited<ReturnType<typeof stand>> = await stand(t, taken(() => s)), run = await s.start();
    await s.waits(run, PERSON);
    const seen = s.looks();
    await s.adapter.inputs!.send(run, sent);
    assert.equal((await s.settled(run)).phase, "completed");
    assert.equal(s.looks(), seen);
    const told = wire(s.requests.at(-1)!);
    assert.ok(told.includes(JSON.stringify(SURFACE_PROMPTS.find(prompt => prompt.prompt_id === "surface.words")!.body).slice(1, -1)));
    assert.match(told, /先别看页面，直接说结论。/u);
  });
}

test("a note of the Host's own does not end a wait for the page: it is read whenever the round goes on", { timeout: 40_000 }, async t => {
  const polls = new Map<unknown, () => void>(), { setTimeout: later, clearTimeout: never } = globalThis;
  t.mock.method(globalThis, "setTimeout", ((run: () => void, ms?: number, ...given: []) => {
    const timer = later(run, ms, ...given);
    if (ms === 400) polls.set(timer, run);
    return timer;
  }) as typeof setTimeout);
  t.mock.method(globalThis, "clearTimeout", (timer: NodeJS.Timeout) => { polls.delete(timer); never(timer); });
  const s: Awaited<ReturnType<typeof stand>> = await stand(t, taken(() => s)), run = await s.start();
  await s.waits(run, PERSON);
  const asked = s.requests.length, seen = s.looks();
  await s.adapter.inputs!.send(run, { text: "The plan changed.", key: "note-1", source: "host" });
  for (let i = 0; i < 2; i++) {
    await until(() => polls.size > 0, "the surface wait poll timer");
    const due = [...polls.entries()];
    polls.clear();
    for (const [timer, fire] of due) { never(timer as NodeJS.Timeout); fire(); }
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.deepEqual([(await s.adapter.read(run)).phase, (await s.adapter.read(run)).surface_wait, s.requests.length, s.looks()], ["running", PERSON, asked, seen]);
  s.page.handBack();
  assert.equal((await s.settled(run)).phase, "completed");
});

test("S-surface-browser-round while the round is at something else the page is the person's to use: no takeover, and the round comes back once they have left it alone", { timeout: 40_000 }, async t => {
  const during: unknown[] = [];
  const s: Awaited<ReturnType<typeof stand>> = await stand(t, [() => listed, look, () => ({ name: "context-remaining", input: {} }), body => {
    during.push(s.page.controlMode, s.page.worked, s.page.snapshot().control.elsewhere, s.page.personActs("down"), s.page.snapshot().control.mode);
    return look(body);
  }]), run = await s.start();
  await s.waits(run, { surface: "browser", for: "pause" });
  assert.deepEqual(during, ["assistant", false, true, false, "person"], "their click is the page's, and nothing has to be handed back");
  s.write("what the person left");
  const now = Date.now; t.mock.method(Date, "now", () => now() + 10_000);
  assert.equal((await s.settled(run)).phase, "completed");
  assert.match(lastResult(s.requests.at(-1)!), /what the person left/u);
});

test("S-surface-browser-round a step on the page that waits for the person's yes has the round at the page again: what they do there then is a takeover", { timeout: 40_000 }, async t => {
  let observation = "";
  const s: Awaited<ReturnType<typeof stand>> = await stand(t, [() => listed, look,
    body => { observation = /observation ([A-Za-z0-9_-]+)/u.exec(lastResult(body))![1]!; return { name: "context-remaining", input: {} }; },
    () => { assert.equal(s.page.snapshot().control.elsewhere, true); return { name: "surface-act", input: { observation, do: "navigate", url: "https://elsewhere.example/" } }; }]);
  const run = await s.start(), asked = await until(() => s.queue.list("project").find(review => s.queue.get(review.reference.id)), "the question");
  assert.deepEqual([s.page.controlMode, s.page.worked, s.page.snapshot().control.elsewhere], ["assistant", true, undefined], "nothing says any more that the page is free");
  assert.equal(s.page.personActs("down"), true);
  assert.equal(s.page.controlMode, "taken-over");
  assert.ok(asked);
  await s.adapter.control(run, { kind: "stop" });
});

test("S-surface-browser-round a minute without a step leaves the page to the person and still the round's; one that waits for their yes keeps it however long", { timeout: 40_000 }, async t => {
  const { page } = await stand(t, []), driver = createBrowserSurfaceDriver(page), round = surfaceContext("round"), minutes = new Map<unknown, () => void>(), { setTimeout: later, clearTimeout: never } = globalThis;
  t.after(() => driver.close());
  t.mock.method(globalThis, "setTimeout", ((run: () => void, ms?: number, ...given: []) => { const timer = later(run, ms, ...given); if (ms === 60_000) minutes.set(timer, run); return timer; }) as typeof setTimeout);
  t.mock.method(globalThis, "clearTimeout", (timer: NodeJS.Timeout) => { minutes.delete(timer); never(timer); });
  const passes = () => { const due = [...minutes.values()]; minutes.clear(); for (const run of due) run(); const { mode, work_id, elsewhere } = page.snapshot().control; return [mode, work_id, elsewhere]; };
  await observeSurface(driver, "dom", round);
  driver.turned!(round, false);
  driver.step!(round, "asking");
  assert.deepEqual(passes(), ["assistant", "round", undefined], "its step waits for the person");
  driver.step!(round, "thinking");
  assert.deepEqual(passes(), ["assistant", "round", true], "they said no, and nothing has come of it for a minute");
  await observeSurface(driver, "dom", round);
  assert.deepEqual(passes(), ["assistant", "round", true]);
  assert.equal(page.personActs("down"), false, "no takeover");
  assert.deepEqual(passes(), ["person", "round", true]);
  await driver.release!(round);
  assert.deepEqual(passes(), ["person", null, undefined]);
});

test("a page the person is using is theirs until they have left it alone: the round's first look waits and does not take it", { timeout: 40_000 }, async t => {
  const s: Awaited<ReturnType<typeof stand>> = await stand(t, [() => listed, look]);
  s.page.personActs();
  const run = await s.start();
  await s.waits(run, { surface: "browser", for: "pause" });
  assert.equal(s.page.snapshot().control.mode, "person");
  // Letting it in sooner than the pause says is the person's: handing over what they have.
  const now = Date.now; t.mock.method(Date, "now", () => now() + 10_000);
  assert.equal((await s.settled(run)).phase, "completed");
});

test("a step on the page the person has open is refused without anybody being asked, and the look there takes nothing", { timeout: 40_000 }, async t => {
  // Both are the same page here: whose it is, is decided by the interface it was seen through.
  const second = (body: Body) => /\\n([A-Za-z0-9_-]+) — browser/u.exec(wire(body))![1]!;
  const s: Awaited<ReturnType<typeof stand>> = await stand(t, [() => listed, body => ({ name: "surface-observe", input: { target: second(body), kind: "dom" } }),
    body => ({ name: "surface-act", input: { observation: /observation ([A-Za-z0-9_-]+)/u.exec(lastResult(body))![1]!, do: "navigate", url: "https://elsewhere.example/" } })], { theirs: true });
  const run = await s.start();
  assert.equal((await s.settled(run)).phase, "completed");
  assert.match(wire(s.requests.at(-1)!), /the page the person has open themselves/u);
  assert.ok(lastResult(s.requests.at(-1)!).includes(SURFACE_PROMPTS.find(prompt => prompt.prompt_id === "surface.person-page")!.body), lastResult(s.requests.at(-1)!));
  assert.deepEqual(s.queue.list("project"), []);
  assert.deepEqual([s.page.snapshot().control.mode, s.page.takeoverCount], ["person", 0]);
});
