import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { act, file, finish, handTo, look, openStep, saidIn, STUDIO_SERVER, studioWorld, type StudioBody, type StudioTurn } from "./fixtures/studio-world.js";

// Batch 114-1: the creation assistant hands parts to the members a task needs, QA's records decide when the team may stop, and a draft
// runs nothing until the person comes back to it. What is refused is in tests/security-invariants-plugin-studio-team.test.ts.

/** The version the last build answered with, as this round was told it. */
const versionIn = (body: StudioBody): string => [...saidIn(body).matchAll(/latest working build: ([0-9a-f]{16})|version\\*":\s*\\*"([0-9a-f]{16})/gu)].map(([, told, built]) => told ?? built!).at(-1)!;

test("114-1 from one message to verified: only the members the task needs, what fails goes back and is checked again, and nobody is asked to approve", { timeout: 120_000 }, async t => {
  let draft = "";
  const requirements = [{ statement: "Books can be added", expected: "A new book is in the list" }, { statement: "Books can be marked read", expected: "The book shows as read" }];
  const record = (second: "passed" | "failed"): StudioTurn => body => act("plugin_builder.qa.record", { build_uuid: draft, version: versionIn(body), findings: [
    { requirement_id: "r1", result: "passed", evidence: "Added a book and listed it." }, { requirement_id: "r2", result: second, evidence: "Marked one read and listed it." }] });
  const world = await studioWorld(t, {
    lead: [() => act("plugin_builder.requirements.save", { build_uuid: draft, requirements }), () => openStep("server"), () => handTo("backend", "Write the actions"), () => "Handed out.",
      finish, finish, () => openStep("check"), () => handTo("qa", "Verify r1 and r2"), () => "QA is on it.",
      look, () => file("src/index.ts", STUDIO_SERVER + "// marks read\n"), () => act("plugin_builder.build", { build_uuid: draft }), finish, finish, () => openStep("again"), () => handTo("qa", "Verify r2 again"), () => "QA checks again.", finish, finish, finish],
    backend: [look, () => file("src/index.ts", STUDIO_SERVER), () => act("plugin_builder.build", { build_uuid: draft }), () => "The actions are written."],
    qa: [() => act("plugin_builder.sandbox.test", { build_uuid: draft }), record("failed"), () => "r2 failed.", () => act("plugin_builder.sandbox.test", { build_uuid: draft }), record("passed"), () => "Both pass."],
  });
  draft = (await world.draft("Reading list")).build_uuid;
  await world.send(draft, "Make me a reading list I can tick off");
  await world.until(async () => (await world.goal(draft))?.state === "met", 60_000);
  assert.deepEqual([...new Set(world.calls.map(call => call.who))].sort(), ["backend", "lead", "qa"], "a plugin with actions alone needs no design and no front end");
  assert.deepEqual(world.asked, [], "writing in the draft, building and testing it are never asked about");
  assert.deepEqual((await world.qa(draft)).requirements.map(({ requirement_id, result }) => [requirement_id, result]), [["r1", "passed"], ["r2", "passed"]]);
  assert.equal((await world.goal(draft))?.description, "Make me a reading list I can tick off");
  assert.equal((await world.call<{ qa: { requirements: Array<{ result: string }> } }>("package", { build_uuid: draft })).qa.requirements.every(item => item.result === "passed"), true);
  assert.deepEqual(world.failures, []);
  const parts = await world.parts(draft);
  assert.equal(parts.length, 3);
  await world.until(() => parts.every(({ part_id }) => world.cleared.includes(`${draft}/${part_id}`)));
  assert.deepEqual([...world.sandboxes.keys()], [], "a member's sandbox goes when its part is over");
  // A member is told what the team shares and what it is, never how the creation assistant leads (the fixture refuses a round given two roles).
  const backend = JSON.stringify(world.calls.find(call => call.who === "backend")!.body);
  assert.match(backend, /You work in the Plugin Studio/u);
  assert.match(backend, /## Development standards/u);
});

test("114-1 what QA did not record is not done, a new build needs a new check, and an earlier pass counts only by QA's own word", { timeout: 90_000 }, async t => {
  let draft = "", first = "";
  const world = await studioWorld(t, {
    lead: [() => act("plugin_builder.requirements.save", { build_uuid: draft, requirements: [{ statement: "A", expected: "a" }, { statement: "B", expected: "b" }] }), () => act("plugin_builder.build", { build_uuid: draft }),
      () => openStep("check"), () => handTo("qa", "Verify"), () => "Handed out.", look, () => file("src/index.ts", STUDIO_SERVER), () => act("plugin_builder.build", { build_uuid: draft }), () => openStep("again"), () => handTo("qa", "Verify what changed"), () => "Handed out."],
    qa: [() => act("plugin_builder.sandbox.test", { build_uuid: draft }), body => act("plugin_builder.qa.record", { build_uuid: draft, version: first = versionIn(body), findings: [{ requirement_id: "r1", result: "passed", evidence: "Saw a." }] }), () => "r1 passes.",
      body => act("plugin_builder.qa.record", { build_uuid: draft, version: versionIn(body), findings: [{ requirement_id: "r1", result: "passed", evidence: "Unchanged since.", carried_from: first }, { requirement_id: "r2", result: "unverifiable", evidence: "Needs a real account." }] }), () => "r2 cannot be checked here."],
  });
  draft = (await world.draft("Two things")).build_uuid;
  await world.send(draft, "Do A and B");
  await world.until(async () => (await world.qa(draft)).requirements[0]?.result === "passed", 30_000);
  assert.equal((await world.qa(draft)).requirements[1]!.result, null, "nobody checked B");
  await world.until(async () => { const { version } = await world.qa(draft); return version !== null && first !== "" && version !== first; }, 30_000);
  const state = await world.until(async () => { const now = await world.qa(draft); return now.requirements[1]?.result ? now : undefined; }, 30_000);
  assert.deepEqual(state.requirements.map(({ result, carried_from }) => [result, carried_from]), [["passed", first], ["unverifiable", undefined]]);
  await world.until(async () => { const { latest_run } = await world.session(draft); return latest_run?.ended_at && !world.slots.reserved((await world.parts(draft)).at(-1)!.part_id); }, 30_000);
  assert.notEqual((await world.goal(draft))?.state, "met", "what cannot be verified is never called done");
});

test("114-1 a turn the restart cut off goes on from where it stopped, on the person's own message", { timeout: 90_000 }, async t => {
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const world = await studioWorld(t, { lead: [() => file("notes.txt", "started"), async () => { await held; return "too late"; }, () => "Went on."] });
  t.after(() => release());
  const { build_uuid } = await world.draft("Cut off");
  await world.send(build_uuid, "Make it please");
  await world.until(() => world.calls.length === 2);
  await world.restart();
  const { run_id } = await world.call<{ run_id: string | null }>("session.continue", { build_uuid });
  assert.ok(run_id, "a round was started");
  await world.until(async () => (await world.session(build_uuid)).latest_run?.ended_at);
  const last = world.calls.at(-1)!;
  assert.match(saidIn(last.body), /Make it please/u);
  assert.equal(world.calls.length, 3);
});

test("114-1 a helper that waited for its turn when the Home closed starts once the person goes on with the draft", { timeout: 90_000 }, async t => {
  const world = await studioWorld(t, {
    lead: [() => openStep("look"), () => ({ name: "delegate-work", input: { subagent: { instruction: "HELPER_LOOKS at the folder", background: true, tools: ["read", "list"], idempotencyKey: "look" } } }), () => "A helper looks."] });
  const { build_uuid } = await world.draft("Helped");
  world.allow(0);
  await world.send(build_uuid, "Look around");
  await world.until(async () => (await world.session(build_uuid)).latest_run?.ended_at);
  assert.equal(world.others.length, 0, "it waits for a place");
  await world.restart();
  world.allow(3);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(world.others.length, 0, "nothing by itself");
  await world.call("session.continue", { build_uuid });
  await world.until(() => world.others.some(body => JSON.stringify(body).includes("HELPER_LOOKS")), 30_000);
  assert.deepEqual(world.failures, []);
});

test("114-1 what a member asked is asked no more once the draft is deleted", { timeout: 60_000 }, async t => {
  const world = await studioWorld(t, {
    lead: [() => openStep("server"), () => handTo("backend", "Write it"), () => "Handed out."],
    backend: [() => ({ name: "ask-user", input: { purpose: "person", why: "Which one?" } })],
  });
  const standing = () => withPersonNotices(world.home, false, ({ all }) => all.standing("system.platform", "part:").length), { build_uuid } = await world.draft("Asks");
  await world.send(build_uuid, "Make it");
  await world.until(() => standing() === 1);
  await world.call("drafts.delete", { build_uuid });
  assert.equal(standing(), 0);
});

test("114-1 each member works with the model and the rules the person chose for it, and the rest as the creation assistant does", { timeout: 90_000 }, async t => {
  const world = await studioWorld(t, {
    lead: [() => openStep("a"), () => handTo("backend", "Write it"), () => openStep("b"), () => handTo("qa", "Check it"), () => "Handed out."], backend: [() => "Written."], qa: [() => "Checked."] });
  const { build_uuid } = await world.draft("Models");
  await world.call("settings.save", { settings: { agent: { model: { provider_id: "p", model_id: "team-model" } }, roles: { qa: { agent: { model: { provider_id: "p", model_id: "qa-model" } }, custom_instructions: ["Check every date twice."] } } } });
  await world.send(build_uuid, "Make it");
  await world.until(() => ["backend", "qa"].every(who => world.calls.some(call => call.who === who)), 30_000);
  const first = (who: string) => world.calls.find(call => call.who === who)!.body;
  assert.deepEqual(["lead", "backend", "qa"].map(who => first(who).model), ["team-model", "team-model", "qa-model"]);
  assert.match(JSON.stringify(first("qa")), /Check every date twice\./u);
  assert.doesNotMatch(JSON.stringify(first("backend")), /Check every date twice\./u);
  assert.ok(!first("qa").tools!.some(tool => ["write", "edit-file", "edit"].includes(tool.name)), "QA changes no files");
});

test("S-continuation-start what a draft waited for is back and its next turn cannot start, with no model: it is refused once, waits for the person, and they are told", { timeout: 60_000 }, async t => {
  const over = Promise.withResolvers<void>(), told: string[] = [];
  t.after(() => over.resolve());
  const world = await studioWorld(t, { lead: [() => openStep("check"), () => handTo("qa", "Verify"), () => "Handed out.", body => { told.push(saidIn(body)); return finish(body); }, finish, finish], qa: [async () => { await over.promise; return "Verified."; }] });
  const { build_uuid } = await world.draft("Counter"), { session_id } = await world.send(build_uuid, "Make a counter");
  await world.until(async () => (await world.session(build_uuid)).latest_run?.ended_at);
  let tried = 0;
  const started = t.mock.method(world.host, "start", async () => { tried++; throw new ActionError("actions.model_required", "No model configured", { text_key: "common.error.model-required" }); });
  const notices = () => withPersonNotices(world.home, false, ({ all }) => all.current().filter(({ content: { open } }) => open?.id === build_uuid).map(({ content: { text } }) => "key" in text ? text.key : ""));
  // Observe retry timers scheduled by `askLater` (e.g. AGAIN_MS.first = 2_000ms) instead of sleeping >500ms.
  const delayedTimers: Array<{ fire: () => void; timer: ReturnType<typeof setTimeout> }> = [];
  const realSetTimeout = globalThis.setTimeout;
  const patchedSetTimeout = ((fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    const timer = realSetTimeout(fn, delay, ...args);
    if (typeof fn === "function" && typeof delay === "number" && delay >= 1_000 && delay <= 30_000 && new Error().stack?.includes("prologue-collaboration")) {
      delayedTimers.push({ timer, fire: () => { clearTimeout(timer); fn(...args); } });
    }
    return timer;
  }) as typeof globalThis.setTimeout;
  globalThis.setTimeout = patchedSetTimeout;
  try {
    over.resolve();
    const view = async () => (await world.adapter.collaboration!.read("personal", session_id))[0]?.continuation?.reason?.code;
    await world.until(async () => await view());
    assert.equal(await view(), "actions.model_required");
    await world.until(() => notices()!.length === 1);
    assert.equal(delayedTimers.length, 0, "a refused continuation must not arm a retry timer");
    await new Promise(resolve => realSetTimeout(resolve, 100));
    assert.deepEqual([tried, notices()!.length], [1, 1], "asked for once, told once");
  } finally {
    if (globalThis.setTimeout === patchedSetTimeout) globalThis.setTimeout = realSetTimeout;
    for (const item of delayedTimers) clearTimeout(item.timer);
  }
  started.mock.restore();
  await world.send(build_uuid, "Go on");
  await world.until(() => told.length);
  assert.match(told[0]!, /Verified/u);
  await world.until(() => notices()!.length === 0);
});

test("114-1 a draft cut off by an ungraceful crash recovers via session.continue instead of deadlocking", { timeout: 90_000 }, async t => {
  const entered = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  const world = await studioWorld(t, {
    lead: [
      () => file("notes.txt", "before crash"),
      async () => { entered.resolve(); await held.promise; return "never reached"; },
      () => "Recovered cleanly.",
      () => "Follow up ok.",
    ],
  });
  t.after(() => held.resolve());
  const { build_uuid } = await world.draft("Crashed");
  await world.send(build_uuid, "Build after crash");
  await entered.promise;
  // Snapshot runtime state while the turn is still live (simulating SIGKILL before adapter.close writes terminal markers).
  const snapshotDir = mkdtempSync(join(tmpdir(), "molis-studio-crash-snap-"));
  t.after(() => rmSync(snapshotDir, { recursive: true, force: true }));
  cpSync(join(world.home, "runtime"), join(snapshotDir, "runtime"), { recursive: true });
  await world.adapter.close();
  rmSync(join(world.home, "runtime"), { recursive: true, force: true });
  cpSync(join(snapshotDir, "runtime"), join(world.home, "runtime"), { recursive: true });
  await world.restart();

  const crashed = await world.session(build_uuid);
  assert.equal(crashed.recovery?.required, true, "crashed session restores with recovery required");
  assert.equal(crashed.latest_run?.phase, "reconcile-required");
  await assert.rejects(world.send(build_uuid, "Blocked before recovery"), { code: "agent.session_busy" });

  const resumed = await world.call<{ session_id: string; run_id: string | null }>("session.continue", { build_uuid });
  assert.ok(resumed.run_id, "session.continue closes the cleanly interrupted turn and resumes");
  await world.until(async () => (await world.session(build_uuid)).latest_run?.phase === "completed", 30_000);
  assert.equal((await world.session(build_uuid)).recovery, undefined);

  await world.send(build_uuid, "Now follow up");
  await world.until(() => world.calls.length === 4, 30_000);
  await world.until(async () => (await world.session(build_uuid)).latest_run?.phase === "completed", 30_000);
});
