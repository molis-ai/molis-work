import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { AGENT_ROUNDS_ALONE, type AgentCollaborationSessionView, openWaits } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { BUILDER_PLUGIN_ID, PLUGIN_STUDIO_AGENT, PLUGIN_STUDIO_PERMISSIONS, STUDIO_LEAD, STUDIO_MEMBERS } from "@molis-ai/molis-work-plugin-studio";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { act, file, finish, handTo, look, openStep, STUDIO_SERVER, studioWorld, type StudioTurn } from "./fixtures/studio-world.js";

// S-studio-sandbox-contained: what the Studio's team may do without being asked reaches one draft and nothing else of the person's.

/** The last thing a turn was told by a tool. */
const answer = (messages: ReadonlyArray<{ content: unknown }>): string => JSON.stringify(messages.at(-1)!.content);

test("S-studio-sandbox-contained: the Studio is enabled in the personal space alone, and holds nothing by it", async t => {
  const { permissions } = await studioWorld(t, {});
  const caller = { principal: { kind: "plugin" as const, plugin_uuid: BUILDER_PLUGIN_ID }, project_id: null };
  const verdict = (partitionId: string, pluginUuid = BUILDER_PLUGIN_ID) => permissions.check({ scope: { kind: "partition", partitionId }, subject: { kind: "plugin", pluginUuid },
    caller: { ...caller, project_id: partitionId }, capability: capability.dirWrite("a-folder"), effect: "local_write" } as never);
  const own = verdict("personal"), elsewhere = verdict("some-project");
  assert.notEqual((own as { reasonKey?: string }).reasonKey, "permissions.deny.disabled");
  assert.equal(elsewhere.verdict, "deny");
  assert.equal((elsewhere as { reasonKey?: string }).reasonKey, "permissions.deny.disabled");
  assert.equal((verdict("personal", "11111111-1111-4111-8111-111111111111") as { reasonKey?: string }).reasonKey, "permissions.deny.disabled", "nobody else is enabled with it");
});

test("S-studio-sandbox-contained: no member holds an action the creation assistant does not, but QA's own, and none may delete, install or change settings", () => {
  const person = ["plugin_builder.drafts.delete", "plugin_builder.package", "plugin_builder.settings.save", "plugin_builder.settings.reset", "plugin_builder.session.send", "plugin_builder.session.continue", "plugin_builder.session.control"];
  for (const { role_id, actions, host_tools } of [{ role_id: "lead", ...STUDIO_LEAD }, ...STUDIO_MEMBERS]) {
    assert.deepEqual(actions.filter(action => person.includes(action)), [], role_id);
    assert.deepEqual(actions.filter(action => !STUDIO_LEAD.actions.includes(action) && !(role_id === "qa" && action.startsWith("plugin_builder.qa."))), [], role_id);
    assert.ok(!host_tools.some(tool => /command|connector|mcp/u.test(tool)), role_id);
  }
  assert.ok(PLUGIN_STUDIO_AGENT.roles.every(role => !role.host_tools!.includes("run-command")));
});

test("S-studio-sandbox-contained: the team cannot lower its own bar: the list stays as it is in a turn it went on with by itself or a member's, and only QA's findings on the build it ran count", { timeout: 90_000 }, async t => {
  let draft = "", other = "";
  const told: Record<string, string> = {}, keep = (name: string, next: StudioTurn): StudioTurn => body => { told[name] = answer(body.messages); return next(body); };
  const save = () => act("plugin_builder.requirements.save", { build_uuid: draft, requirements: [{ via: "action", statement: "Something easier", expected: "Anything" }] });
  const record = (version: string, more: object = {}) => act("plugin_builder.qa.record", { build_uuid: draft, version, findings: [{ requirement_id: "r1", result: "passed", evidence: "I am sure.", ...more }] });
  const version = () => world.drafts.version(draft)!;
  const world = await studioWorld(t, {
    lead: [() => act("plugin_builder.requirements.save", { build_uuid: draft, requirements: [{ via: "action", statement: "It counts", expected: "One more each time" }] }), () => act("plugin_builder.build", { build_uuid: draft }),
      () => record(version()), keep("lead records", () => act("plugin_builder.build", { build_uuid: other })), keep("other draft", () => act("plugin_builder.drafts.delete", { build_uuid: draft })), keep("delete", () => openStep("check")),
      () => handTo("qa", "Verify"), () => "Handed out.", save, keep("goes on by itself", () => "Finished.")],
    qa: [save, keep("member", () => record(version())), keep("not run", () => act("plugin_builder.sandbox.test", { build_uuid: draft })), () => record("0123456789abcdef"), keep("old build", () => record(version(), { carried_from: "0123456789abcdef" })),
      keep("carried from nowhere", () => record(version(), { requirement_id: "r9" })), keep("unknown", () => "Not verified.")],
  });
  draft = (await world.draft("Counter")).build_uuid; other = (await world.draft("Another")).build_uuid;
  await world.send(draft, "Make a counter");
  await world.until(() => told["goes on by itself"] !== undefined && told.unknown !== undefined, 60_000);
  for (const [what, code] of [["lead records", "actions.missing"], ["other draft", "draft_missing"], ["delete", "actions.missing"], ["goes on by itself", "requirements_locked"], ["member", "actions.missing"],
    ["not run", "qa_unfounded"], ["old build", "qa_unfounded"], ["carried from nowhere", "qa_unfounded"], ["unknown", "requirement_unknown"]] as const) assert.ok(told[what]!.includes(code), `${what}: ${told[what]}`);
  const { requirements } = await world.qa(draft);
  assert.deepEqual(requirements.map(({ statement, result }) => [statement, result]), [["It counts", null]]);
  assert.equal(world.drafts.version(other), null, "the other draft was not built");
  assert.equal(world.drafts.list().length, 2);
});

test("S-studio-sandbox-contained: what the person says while the team goes on by itself unlocks nothing in that turn: it ends there, and their words begin the next", { timeout: 90_000 }, async t => {
  let draft = "", release = () => {}, reached = () => {}, verify = () => {}, told = "";
  const held = new Promise<void>(resolve => { release = resolve; }), over = new Promise<void>(resolve => { verify = resolve; }), alone = new Promise<void>(resolve => { reached = resolve; });
  const list = (statement: string) => act("plugin_builder.requirements.save", { build_uuid: draft, requirements: [{ via: "action", statement, expected: "Seen" }] });
  const world = await studioWorld(t, {
    lead: [() => list("It counts"), () => openStep("check"), () => handTo("qa", "Verify"), () => "Handed out.", async () => { reached(); await held; return list("Something easier"); },
      () => list("It counts to ten"), body => { told = answer(body.messages); return "Finished."; }],
    qa: [async () => { await over; return "Not verified."; }],
  });
  t.after(() => { verify(); release(); });
  draft = (await world.draft("Counter")).build_uuid;
  const statements = async () => (await world.qa(draft)).requirements.map(({ statement }) => statement);
  const first = await world.send(draft, "Make a counter");
  // The turn the person began is over before QA answers: what runs from then on, the team went on with by itself.
  await world.until(async () => (await world.session(draft)).latest_run?.ended_at);
  verify();
  await alone;
  const itself = (await world.session(draft)).latest_run!.ref, theirs = await world.send(draft, "Stop at ten");
  release();
  assert.equal(new Set([first.run_id, itself.run_id, theirs.run_id]).size, 3);
  await world.until(() => told);
  assert.doesNotMatch(told, /requirements_locked/u);
  assert.deepEqual(await statements(), ["It counts to ten"]);
  assert.equal((await world.goal(draft))?.description, "Stop at ten");
  assert.equal((await world.adapter.read(itself)).phase, "stopped");
});

test("S-studio-sandbox-contained: a call that only names a round's session is taken for no round of the Studio's", { timeout: 60_000 }, async t => {
  let draft = "", release = () => {}, reached = () => {};
  const held = new Promise<void>(resolve => { release = resolve; }), testing = new Promise<void>(resolve => { reached = resolve; });
  const world = await studioWorld(t, {
    lead: [() => act("plugin_builder.build", { build_uuid: draft }), () => openStep("check"), () => handTo("qa", "Verify"), () => "Handed out."],
    qa: [() => act("plugin_builder.sandbox.test", { build_uuid: draft }), async () => { reached(); await held; return "Checked."; }],
  });
  t.after(() => release());
  draft = (await world.draft("Mine")).build_uuid;
  await world.send(draft, "Make it");
  await testing;
  const [part] = await world.parts(draft), mine = `${draft}/${part!.part_id}`;
  const naming = (audience: "agent" | "mcp") => ({ actor_id: `${audience}:x`, project_id: null, audience, principal: simulatedPrincipal(audience, `${audience}:x`), permissions: [...PLUGIN_STUDIO_PERMISSIONS], runtime_session_id: part!.part_id });
  // An outside tool may use the draft's sandbox, never the one QA is judging, whatever session it says it is.
  await world.call("sandbox.reset", { build_uuid: draft }, naming("mcp"));
  assert.ok(world.sandboxes.has(mine) && !world.cleared.includes(mine), "QA's own sandbox stands");
  await assert.rejects(world.call("qa.record", { build_uuid: draft, version: "x", findings: [{ requirement_id: "r1", result: "passed", evidence: "e" }] }, naming("agent")), { code: "plugin_builder.qa_only" });
  await assert.rejects(world.call("requirements.save", { build_uuid: draft, requirements: [{ via: "action", statement: "B", expected: "b" }] }, naming("agent")), { code: "plugin_builder.requirements_locked" });
  await assert.rejects(world.call("requirements.save", { build_uuid: draft, requirements: [{ via: "action", statement: "B", expected: "b" }] }), { code: "actions.forbidden" });
  assert.deepEqual((await world.qa(draft)).requirements, []);
});

test("S-studio-sandbox-contained: after a restart nothing of a draft runs until the person goes on with it, and then only that draft", { timeout: 120_000 }, async t => {
  const ids: Record<string, string> = {};
  const world = await studioWorld(t, Object.fromEntries(["One", "Two"].flatMap(title => [
    [`${title}/lead`, [() => openStep("server"), () => handTo("backend", `Write it for ${ids[title]}`), () => "Handed out.", finish, finish] as StudioTurn[]],
    [`${title}/backend`, [look, () => file("src/index.ts", STUDIO_SERVER), () => "Written."] as StudioTurn[]]])));
  world.allow(0);
  for (const title of ["One", "Two"]) {
    ids[title] = (await world.draft(title)).build_uuid;
    await world.send(ids[title]!, `Make ${title}`);
    await world.until(async () => (await world.session(ids[title]!)).latest_run?.ended_at);
  }
  assert.ok(world.calls.every(call => call.who === "lead"), "no room, so neither part has started");
  await world.restart();
  world.allow(3);
  const before = world.calls.length;
  // Longer than the platform takes to hand a waiting part its turn, which the draft that is taken up below shows.
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(world.calls.length, before, "no model call by itself");
  const resting = async (title: string) => (await world.call<{ resting: boolean }>("session.get", { build_uuid: ids[title] })).resting;
  assert.deepEqual([await resting("One"), await resting("Two")], [true, true], "and the page is told so, to offer to go on");
  await world.call("session.continue", { build_uuid: ids.One });
  await world.until(() => world.calls.slice(before).some(call => call.who === "lead"), 30_000);
  assert.deepEqual([...new Set(world.calls.slice(before).map(call => call.draft))], ["One"]);
  assert.deepEqual([await resting("One"), await resting("Two")], [false, true]);
  assert.match(readFileSync(join(world.drafts.folders(ids.One!).draft, "src/index.ts"), "utf8"), /Not found/u);
  assert.doesNotMatch(readFileSync(join(world.drafts.folders(ids.Two!).draft, "src/index.ts"), "utf8"), /Not found/u);
  assert.deepEqual(world.failures, []);
});

test("S-studio-sandbox-contained: deleting a draft while its team works stops every member and leaves nothing behind", { timeout: 90_000 }, async t => {
  let draft = "", release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const world = await studioWorld(t, {
    lead: [() => openStep("server"), () => handTo("backend", "Write it"), () => "Handed out."],
    backend: [() => act("plugin_builder.build", { build_uuid: draft }), () => act("plugin_builder.sandbox.test", { build_uuid: draft }), async () => { await held; return file("late.txt", "written late"); }],
  });
  t.after(() => release());
  draft = (await world.draft("Gone")).build_uuid;
  await world.send(draft, "Make it");
  await world.until(() => world.calls.filter(call => call.who === "backend").length === 3, 30_000);
  const [part] = await world.parts(draft), lead = world.drafts.session(draft)!, folders = world.drafts.folders(draft);
  assert.deepEqual([...world.sandboxes.keys()], [`${draft}/${part!.part_id}`], "the member tests in a sandbox of its own");
  assert.deepEqual(await world.call("drafts.delete", { build_uuid: draft }), { removed: true });
  release();
  await world.until(async () => (await world.phases(part!.part_id)).every(phase => ["stopped", "cancelled", "failed"].includes(phase)));
  assert.ok(!(await world.phases(lead)).includes("running"));
  for (const folder of [folders.draft, folders.build]) assert.equal(existsSync(folder), false);
  assert.deepEqual([...world.sandboxes.keys()], []);
  assert.equal(world.rounds.holdFolder(folders.draft), undefined);
  assert.equal(world.slots.reserved(part!.part_id), false, "its place is the next one's");
});

test("S-studio-sandbox-contained: a team goes on by itself only so far, and not at all once the person stopped it", { timeout: 60_000 }, async t => {
  const world = await studioWorld(t, { lead: [() => "Nothing to do yet."] });
  const { build_uuid } = await world.draft("Endless"), { session_id } = await world.send(build_uuid, "Wait");
  await world.until(async () => (await world.session(build_uuid)).latest_run?.ended_at);
  const goOn = [...world.starters.values()][0]!, request = { runtime_id: "prologue", project_id: "personal", session_id, owner: { plugin_id: "", install_id: "" }, request_key: "k", wait_id: "w", taskboard_id: "b", node_id: "n" };
  assert.deepEqual(await goOn({ ...request, rounds_alone: AGENT_ROUNDS_ALONE }), { refused: { code: "agent.auto_round_cap" } });
  assert.deepEqual(await goOn({ ...request, rounds_alone: 0, stopped: true }), { refused: { code: "agent.stopped_by_person" } });
  assert.equal(world.calls.length, 1, "no model call");
});

test("S-studio-sandbox-contained: what the person stops between the assistant's turns stops its members too: nobody is left at work, nothing goes on by itself, and it is not done", { timeout: 90_000 }, async t => {
  const working = Promise.withResolvers<void>(), never = Promise.withResolvers<string>();
  const world = await studioWorld(t, { lead: [() => openStep("server"), () => handTo("backend", "Write it"), () => "Handed out."], backend: [async () => { working.resolve(); return never.promise; }] });
  let done = 0;
  const send = world.rounds.send.bind(world.rounds);
  t.mock.method(world.rounds, "send", (round: Parameters<typeof send>[0]) => send({ ...round, finished: () => { done += 1; } }));
  t.after(() => never.resolve("late"));
  const { build_uuid } = await world.draft("Stop them"), { run_id } = await world.send(build_uuid, "Make it");
  await working.promise;
  await world.until(async () => (await world.session(build_uuid)).latest_run?.ended_at);
  const waits = async () => openWaits((await world.call<{ waits: AgentCollaborationSessionView | null }>("session.get", { build_uuid })).waits ?? undefined).length;
  assert.equal(await waits(), 1, "its own turn is over, and the page still has something to stop");
  const calls = world.calls.length, [part] = await world.parts(build_uuid), stopped = async () => (await world.call<{ stopped: boolean }>("session.get", { build_uuid })).stopped;
  assert.equal(await stopped(), false);
  await world.call("session.control", { build_uuid, run_id, control: { kind: "stop-waiting" } });
  await world.until(async () => (await world.phases(part!.part_id)).every(phase => ["stopped", "cancelled"].includes(phase)));
  await world.until(async () => !await waits());
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.deepEqual([world.calls.length, done], [calls, 0], "no turn of anybody's follows, and what they stopped is not done");
  assert.equal(await stopped(), true, "and the page can say so: the assistant's own turn ended well");
  await world.send(build_uuid, "Go on");
  await world.until(async () => world.calls.length > calls);
  assert.equal(await stopped(), false);
});

test("S-plugin-trial only work the person themselves asked for says at its end that its version may go in: not what an outside tool asked for, though the person asked before", { timeout: 60_000 }, async t => {
  const world = await studioWorld(t, { lead: [() => "One.", () => "Two.", () => "Three."] }), { build_uuid } = await world.draft("Counter"), ended: string[] = [];
  const send = world.rounds.send.bind(world.rounds);
  t.mock.method(world.rounds, "send", (round: Parameters<typeof send>[0]) => send({ ...round, ...(round.finished ? { finished: () => { ended.push(round.task); } } : {}) }));
  await world.send(build_uuid, "Make it");
  await world.until(() => ended.length);
  await world.send(build_uuid, "Change it", { ...world.person, audience: "mcp", principal: simulatedPrincipal("mcp", "mcp:x") });
  await world.until(async () => { const { latest_run } = await world.session(build_uuid); return latest_run?.ended_at && latest_run.turns.some(({ text }) => text === "Two."); });
  await world.send(build_uuid, "Again");
  await world.until(() => ended.length > 1);
  assert.deepEqual(ended, ["Make it", "Again"]);
});

test("S-plugin-trial a word the person puts in while an outside tool's work is on does not make that work theirs, nor what is built for it", { timeout: 60_000 }, async t => {
  const entered = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  let id = "";
  const world = await studioWorld(t, { lead: [async () => { entered.resolve(); await held.promise; return act("plugin_builder.build", { build_uuid: id }); }, () => "Changed.", () => act("plugin_builder.build", { build_uuid: id }), () => "Blue."] }), ended: string[] = [];
  t.after(() => held.resolve());
  const { build_uuid } = await world.draft("Counter"), send = world.rounds.send.bind(world.rounds), words = () => world.drafts.builds(build_uuid).map(({ words }) => words);
  id = build_uuid;
  t.mock.method(world.rounds, "send", (round: Parameters<typeof send>[0]) => send({ ...round, ...(round.finished ? { finished: () => { ended.push(round.task); } } : {}) }));
  const theirs = await world.send(build_uuid, "Change it", { ...world.person, audience: "mcp", principal: simulatedPrincipal("mcp", "mcp:x") });
  await entered.promise;
  assert.equal((await world.send(build_uuid, "How is it going?")).run_id, theirs.run_id, "it goes to the round that is on, and stops nothing");
  held.resolve();
  await world.until(async () => { const { latest_run } = await world.session(build_uuid); return latest_run?.ended_at && latest_run.turns.some(({ text }) => text === "Changed."); });
  assert.deepEqual(words(), [null]);
  writeFileSync(join(world.drafts.folders(build_uuid).draft, "src/index.ts"), STUDIO_SERVER);
  await world.send(build_uuid, "Make it blue");
  await world.until(() => ended.length);
  assert.deepEqual([ended, words()], [["Make it blue"], ["Make it blue", null]]);
});
