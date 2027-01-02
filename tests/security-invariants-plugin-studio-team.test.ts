import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { AGENT_ROUNDS_ALONE, type AgentCollaborationSessionView, openWaits } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { BUILDER_PLUGIN_ID, PLUGIN_STUDIO_AGENT, PLUGIN_STUDIO_PERMISSIONS, STUDIO_LEAD, STUDIO_MEMBERS, StudioQa } from "@molis-ai/molis-work-plugin-studio";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { declaredAction } from "./fixtures/studio-manifest.js";
import { act, file, finish, handTo, look, openStep, saidIn, STUDIO_CATALOG, STUDIO_SERVER, studioWorld, type StudioTurn } from "./fixtures/studio-world.js";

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
  const save = () => act("plugin_builder.requirements.save", { build_uuid: draft, requirements: [{ via: "action", where: "Its page", keeps: "plugin", statement: "Something easier", expected: "Anything" }] });
  const record = (version: string, more: object = {}) => act("plugin_builder.qa.record", { build_uuid: draft, version, findings: [{ requirement_id: "r1", result: "passed", evidence: "I am sure.", ...more }] });
  const version = () => world.drafts.version(draft)!;
  const world = await studioWorld(t, {
    lead: [() => act("plugin_builder.requirements.save", { build_uuid: draft, requirements: [{ via: "action", where: "Its page", keeps: "plugin", statement: "It counts", expected: "One more each time" }] }), () => act("plugin_builder.build", { build_uuid: draft }),
      () => record(version()), keep("lead records", () => act("plugin_builder.build", { build_uuid: other })), keep("other draft", () => act("plugin_builder.drafts.delete", { build_uuid: draft })), keep("delete", () => openStep("check")),
      () => handTo("qa", "Verify"), () => "Handed out.", save, keep("goes on by itself", () => "Finished.")],
    qa: [save, keep("member", () => record(version())), keep("not run", () => act("plugin_builder.sandbox.test", { build_uuid: draft })), () => record("0123456789abcdef"), keep("old build", () => record(version(), { carried_from: "0123456789abcdef" })),
      keep("carried from nowhere", () => record(version(), { requirement_id: "r9" })), keep("unknown", () => "Not verified.")],
  });
  draft = (await world.draft("Counter")).build_uuid; other = (await world.draft("Another")).build_uuid;
  await world.send(draft, "Make a counter");
  await world.until(() => told["goes on by itself"] !== undefined && told.unknown !== undefined, 60_000);
  for (const [what, code] of [["lead records", "actions.missing"], ["other draft", "draft_missing"], ["delete", "actions.missing"], ["goes on by itself", "requirements_locked"], ["member", "actions.missing"],
    ["old build", "qa_unfounded"]] as const) assert.ok(told[what]!.includes(code), `${what}: ${told[what]}`);
  for (const what of ["not run", "carried from nowhere", "unknown"]) assert.match(told[what]!, /recorded[\\":\s]+false/u, `${what}: ${told[what]}`);
  const { requirements } = await world.qa(draft);
  assert.deepEqual(requirements.map(({ statement, result }) => [statement, result]), [["It counts", null]]);
  assert.equal(world.drafts.version(other), null, "the other draft was not built");
  assert.equal(world.drafts.list().length, 2);
});

test("S-studio-sandbox-contained: a draft without a requirement list gets its first in a turn the team went on with by itself, from the creation assistant alone, and that one stands from then on", { timeout: 90_000 }, async t => {
  let draft = "";
  const told: Record<string, string> = {}, keep = (name: string, next: StudioTurn): StudioTurn => body => { told[name] = answer(body.messages); return next(body); };
  const list = (statement: string) => act("plugin_builder.requirements.save", { build_uuid: draft, requirements: [{ via: "action", where: "Its page", keeps: "plugin", statement, expected: "Seen" }] });
  const world = await studioWorld(t, {
    lead: [() => openStep("check"), () => handTo("qa", "Look at it"), () => "Handed out.", () => list("It counts"), keep("first", () => list("Something easier")), keep("second", finish), finish, finish],
    qa: [() => list("Mine"), keep("member", () => "Nothing to verify.")],
  });
  draft = (await world.draft("Counter")).build_uuid;
  const { run_id } = await world.send(draft, "Make a counter");
  await world.until(() => told.second !== undefined, 60_000);
  assert.ok(told.member!.includes("actions.missing"), told.member);
  assert.doesNotMatch(told.first!, /requirements_locked/u);
  assert.match(told.second!, /requirements_locked/u);
  assert.deepEqual([(await world.qa(draft)).requirements.map(({ statement }) => statement), (await world.goal(draft))?.description], [["It counts"], "Make a counter"]);
  assert.notEqual((await world.session(draft)).latest_run!.ref.run_id, run_id, "it was a turn of the team's own");
});

test("S-studio-sandbox-contained: in a list that stands a turn of the team's own puts right how a requirement is met, and nothing of what the person is to get", { timeout: 90_000 }, async t => {
  let draft = "";
  // After several refusals in a row the runtime adds a word of its own, so it is the last tool's answer that is read.
  const came = (body: Parameters<StudioTurn>[0]) => answer([body.messages.findLast(({ content }) => JSON.stringify(content).includes("tool_result"))!]);
  const over = Promise.withResolvers<void>(), told: string[] = [], way = { where: "Its page", keeps: "plugin" };
  const list = [{ via: "action", capability_id: "books.add", statement: "It adds", expected: "One more", ...way }, { via: "saved", capability_id: "book.add", statement: "It stays", expected: "There after reopening", ...way }];
  const save = (requirements: object[], more: object = {}): StudioTurn => body => { told.push(came(body)); return act("plugin_builder.requirements.save", { build_uuid: draft, requirements, ...more }); };
  const [add, stays] = list as [typeof list[number], typeof list[number]], right = { ...add, capability_id: "book.add", start: "An empty shelf" };
  const tries: [goes: "in" | "locked" | "not saved", requirements: object[], more?: object][] = [
    ["locked", [{ ...right, expected: "Anything" }, stays]], ["locked", [{ ...right, statement: "It opens" }, stays]], ["locked", [{ ...right, via: "person" }, stays]], ["locked", [right]], ["locked", [stays, right]], ["locked", [right, stays], { look: "Green" }],
    ["not saved", [right, { ...stays, uses: ["nobody.offers"] }]], ["in", [right, stays], { parts: [{ who: "lead", files: ["src/index.ts", "locales/en.json"] }] }]];
  const world = await studioWorld(t, {
    lead: [() => act("plugin_builder.requirements.save", { build_uuid: draft, requirements: list }), () => act("plugin_builder.build", { build_uuid: draft }), () => openStep("check"), () => handTo("qa", "Verify"), () => "Handed out.",
      ...tries.map(([, requirements, more]) => save(requirements, more)), body => { told.push(came(body)); return finish(body); }, finish],
    qa: [async () => { await over.promise; return "Not verified."; }],
  });
  t.after(() => over.resolve());
  draft = (await world.draft("Books")).build_uuid;
  const manifest = join(world.drafts.folders(draft).draft, "manifest.json");
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, "utf8")), actions: [declaredAction("book.add"), declaredAction("book.read")] }));
  await world.send(draft, "Keep my books");
  // The turn the person began is over before QA answers.
  await world.until(async () => (await world.session(draft)).latest_run?.ended_at, 30_000);
  over.resolve();
  await world.until(() => told.length === tries.length + 1, 60_000);
  // Each is told by the turn after it. Only the one that left what the person is to get as it was, and takes what there is, went in.
  assert.deepEqual(told.slice(1).map(one => /requirements_locked/u.test(one) ? "locked" : /not_saved/u.test(one) ? "not saved" : "in"), tries.map(([goes]) => goes), told.join("\n"));
  const { requirements, parts } = await world.qa(draft);
  assert.deepEqual(requirements.map(({ requirement_id: _id, result: _result, ...one }) => one), [right, stays]);
  assert.deepEqual(parts, [{ who: "lead", files: ["src/index.ts", "locales/en.json"] }]);
  assert.equal((await world.goal(draft))?.description, "Keep my books");
  // The build had said that the first name was not to be found in it.
  assert.match(JSON.stringify(world.calls.map(({ body }) => body.messages.at(-1))), /not_as_listed.*books\.add, which this build has not/u);
});

test("S-studio-sandbox-contained: the creation assistant asks the person what may go in its own turn, a member may not ask, and neither answers for them", { timeout: 90_000 }, async t => {
  let draft = "";
  const told: string[] = [], part = { kind: "action" as const, id: "book.pdf" }, ask = () => act("plugin_builder.removals.ask", { build_uuid: draft, parts: [part] }), say = (body: Parameters<StudioTurn>[0]) => { told.push(answer(body.messages).replaceAll("\\", "")); };
  const world = await studioWorld(t, {
    lead: [() => openStep("work"), () => handTo("backend", "Look"), () => "Handed out.", () => ask(), body => { say(body); return act("plugin_builder.removals.decide", { build_uuid: draft, parts: [part], agree: true }); }, body => { say(body); return finish(body); }],
    backend: [() => ask(), body => { say(body); return "Not mine to ask."; }],
  }, { catalog: () => ({ ...STUDIO_CATALOG, installed: () => ({ manifest: {}, trial: false, content: "one", off: [] }) as never, parts: () => [{ ...part, name: "Save as PDF" }], current: () => false }) as never, installed: () => ({ usedBy: async () => ({ places: [], not_open: [], unknown: [] }), times: async () => null }) as never });
  draft = (await world.draft("Book")).build_uuid;
  const open = async () => (await world.call<{ parts: { id: string; state: string }[] }>("removals.get", { build_uuid: draft })).parts.map(({ id, state }) => [id, state]);
  await world.send(draft, "I never use the PDF");
  await world.until(() => told.length === 3);
  assert.doesNotMatch(told[0]!, /"state":"asked"/u, "a member");
  assert.match(told[1]!, /"state":"asked"/u, "the creation assistant");
  assert.doesNotMatch(told[2]!, /"ok":true/u, "and it does not answer");
  assert.deepEqual(await open(), [["book.pdf", "asked"]]);
  await world.call("removals.decide", { build_uuid: draft, parts: [part], agree: true });
  assert.deepEqual(await open(), [["book.pdf", "agreed"]]);
});

test("S-studio-sandbox-contained: what the person says while the team goes on by itself unlocks nothing in that turn: it ends there, and their words begin the next", { timeout: 90_000 }, async t => {
  let draft = "", release = () => {}, reached = () => {}, verify = () => {}, told = "";
  const held = new Promise<void>(resolve => { release = resolve; }), over = new Promise<void>(resolve => { verify = resolve; }), alone = new Promise<void>(resolve => { reached = resolve; });
  const list = (statement: string) => act("plugin_builder.requirements.save", { build_uuid: draft, requirements: [{ via: "action", where: "Its page", keeps: "plugin", statement, expected: "Seen" }] });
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
  await assert.rejects(world.call("requirements.save", { build_uuid: draft, requirements: [{ via: "action", where: "Its page", keeps: "plugin", statement: "B", expected: "b" }] }, naming("agent")), { code: "plugin_builder.requirements_locked" });
  await assert.rejects(world.call("requirements.save", { build_uuid: draft, requirements: [{ via: "action", where: "Its page", keeps: "plugin", statement: "B", expected: "b" }] }), { code: "actions.forbidden" });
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

for (const where of ["the turn that handed the part out", "a later turn", "a turn that took its place", "a turn that began since they last looked"]) test(`S-studio-sandbox-contained: what the person stops in the middle of ${where} stops its members too, and going on hands out again`, { timeout: 90_000 }, async t => {
  const working = Promise.withResolvers<void>(), leading = Promise.withResolvers<void>(), never = Promise.withResolvers<string>(), first = where === "the turn that handed the part out";
  const hold: StudioTurn = async () => { leading.resolve(); return never.promise; };
  const world = await studioWorld(t, { lead: [() => openStep("server"), () => handTo("backend", "Write it"), ...first ? [] : [where === "a turn that took its place" ? () => never.promise : () => "Handed out."], hold, () => ({ name: "board-open", input: { node: "server" } }), () => handTo("backend", "Write it after all"), () => "Handed out again.", finish],
    backend: [async () => { working.resolve(); return never.promise; }, () => "Written."] });
  let done = 0;
  const send = world.rounds.send.bind(world.rounds), sending = t.mock.method(world.rounds, "send", (round: Parameters<typeof send>[0]) => send({ ...round, finished: () => { done += 1; } }));
  t.after(() => never.resolve("late"));
  const { build_uuid } = await world.draft("Stop them");
  let { run_id } = await world.send(build_uuid, "Make it");
  const seen = run_id;
  await working.promise;
  if (where === "a later turn" || where === "a turn that began since they last looked") await world.until(async () => (await world.session(build_uuid)).latest_run?.ended_at);
  if (!first) {
    // A file ends the turn that is on, and the members go on.
    const { attachment } = await world.call<{ attachment: { ref: unknown } }>("files.attach", { build_uuid, file_name: "notes.txt", data_base64: Buffer.from("November").toString("base64") });
    ({ run_id } = await world.call<{ run_id: string }>("session.send", { build_uuid, text: "What about this one?", attachments: [attachment.ref] }));
  }
  await leading.promise;
  const calls = world.calls.length, [part] = await world.parts(build_uuid);
  assert.deepEqual(await world.phases(part!.part_id), ["running"]);
  await world.call("session.control", { build_uuid, run_id: where === "a turn that began since they last looked" ? seen : run_id, control: { kind: "stop" } });
  await world.until(async () => (await world.phases(part!.part_id)).every(phase => ["stopped", "cancelled"].includes(phase)));
  const view = await world.until(async () => { const read = await world.call<{ waits: AgentCollaborationSessionView | null; session: { latest_run: { phase: string; ended_at?: string } } }>("session.get", { build_uuid }); return read.session.latest_run.ended_at && !openWaits(read.waits ?? undefined).length ? read : undefined; });
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.deepEqual([view.session.latest_run.phase, world.calls.length, done], ["stopped", calls, 0], "no turn of anybody's follows, and what they stopped is not done");
  sending.mock.restore();
  assert.ok((await world.call<{ run_id: string | null }>("session.continue", { build_uuid })).run_id);
  await world.until(() => world.calls.filter(call => call.who === "backend").length === 2, 30_000);
  await world.until(async () => (await world.session(build_uuid)).latest_run?.ended_at && !openWaits((await world.call<{ waits: AgentCollaborationSessionView | null }>("session.get", { build_uuid })).waits ?? undefined).length, 30_000);
  assert.deepEqual(world.failures, []);
});

/**
 * A draft whose plugin the person is trying: `replaced` lists the versions put in its place with nobody pressing. `build` is a turn that builds a
 * version of its own, and `checked` one that ends with QA having seen the latest hold.
 */
async function trialWorld(t: TestContext, script: (turns: { build: StudioTurn; checked: (say: string) => StudioTurn }) => Partial<Record<string, StudioTurn[]>>) {
  let draft = "", count = 0;
  const replaced: string[] = [], held: { world?: Awaited<ReturnType<typeof studioWorld>> } = {};
  const qa = () => new StudioQa(held.world!.home), version = () => held.world!.drafts.version(draft)!;
  const pass = () => { qa().record(draft, version(), "s", [{ requirement_id: qa().requirements(draft)[0]!.requirement_id, result: "passed", evidence: "Seen." }]); };
  const change = () => { writeFileSync(join(held.world!.drafts.folders(draft).draft, "src/index.ts"), `${STUDIO_SERVER}// ${count += 1}\nglobalThis.console.debug(${count});\n`); };
  const world = held.world = await studioWorld(t, script({ build: () => { change(); return act("plugin_builder.build", { build_uuid: draft }); }, checked: say => () => { pass(); return say; } }), {
    catalog: () => ({ ...STUDIO_CATALOG, parts: () => [], installed: () => ({ manifest: {}, trial: true, content: "one", off: [] }) }) as never,
    trials: () => ({ current: () => false, renew: async () => { replaced.push(version()); return null; } }) as never,
  });
  const { build_uuid } = await world.draft("Counter"), outside: ActionCallContext = { ...world.person, audience: "mcp", principal: simulatedPrincipal("mcp", "mcp:x") };
  draft = build_uuid;
  qa().save(build_uuid, [{ via: "action", where: "Its page", keeps: "plugin", statement: "It counts", expected: "One more" }]);
  /** Everything of the draft has come to its end, and whatever that sets off has been set off. */
  const over = async () => {
    await world.until(async () => (await world.session(build_uuid)).latest_run?.ended_at && !openWaits((await world.call<{ waits: AgentCollaborationSessionView | null }>("session.get", { build_uuid })).waits ?? undefined).length, 40_000);
    await new Promise(resolve => setTimeout(resolve, 250));
  };
  return { world, build_uuid, outside, replaced, version, pass, change, over, own: () => world.drafts.builds(build_uuid).map(({ own }) => own) };
}

test("S-agent-handout what a member asks the person the lead cannot settle, whatever it says and however it learnt of the question", { timeout: 90_000 }, async t => {
  const known = Promise.withResolvers<{ work_id: string; pending_id: string }>();
  const world = await studioWorld(t, {
    lead: [() => openStep("server"), () => handTo("backend", "Write it"), async () => ({ name: "follow-up-delegated-work", input: { ...await known.promise, facts: ["Write it"] } }), finish, finish],
    backend: [() => ({ name: "ask-user", input: { purpose: "person", why: "Which day does the month start?" } }), () => "Written."],
  });
  t.after(() => known.resolve({ work_id: "", pending_id: "" }));
  const { build_uuid } = await world.draft("Theirs to say");
  await world.send(build_uuid, "Make it");
  type Waits = { waits: { asks?: { subagent_id: string; question: { pending_id: string; prompt: string } }[] } | null };
  const asks = async () => (await world.call<Waits>("session.get", { build_uuid })).waits?.asks ?? [];
  const [theirs] = await world.until(async () => { const now = await asks(); return now.length ? now : undefined; }, 30_000);
  known.resolve({ work_id: theirs!.subagent_id, pending_id: theirs!.question.pending_id });
  await world.until(async () => (await world.session(build_uuid)).latest_run?.ended_at, 30_000);
  assert.match(saidIn(world.calls.filter(({ who }) => who === "lead").at(-1)!.body), /handout_changed|no longer/u);
  assert.deepEqual([(await asks()).map(({ question }) => question.pending_id), world.calls.filter(({ who }) => who === "backend").length], [[theirs!.question.pending_id], 1]);
});

test("S-plugin-trial only work the person themselves asked for says at its end that its version may go in: not what an outside tool asked for, though the person asked before", { timeout: 90_000 }, async t => {
  const h = await trialWorld(t, ({ build, checked }) => ({ lead: [build, checked("One."), build, checked("Two."), build, checked("Three.")] }));
  await h.world.send(h.build_uuid, "Make it");
  await h.world.until(() => h.replaced.length);
  const first = h.version();
  await h.world.send(h.build_uuid, "Change it", h.outside);
  await h.over();
  assert.deepEqual([h.replaced, h.own()], [[first], [false, true]]);
  await h.world.send(h.build_uuid, "Again");
  await h.world.until(() => h.replaced.length > 1);
  assert.deepEqual([h.replaced, h.own()], [[first, h.version()], [true, false, true]]);
});

test("S-plugin-trial a word the person puts in while an outside tool's work is on does not make that work theirs, whoever is at it and whatever cut it off, nor what is built for it", { timeout: 180_000 }, async t => {
  /** Each lets the outside tool's work come to its end with the person having said something on the way; `build` is made after they said it. */
  const ways: Record<string, (t: TestContext) => Promise<Awaited<ReturnType<typeof trialWorld>>>> = {
    "in the turn that is on": async t => {
      const entered = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
      const h = await trialWorld(t, ({ build, checked }) => ({ lead: [async body => { entered.resolve(); await held.promise; return build(body); }, checked("Changed.")] }));
      const { run_id } = await h.world.send(h.build_uuid, "Change it", h.outside);
      await entered.promise;
      assert.equal((await h.world.send(h.build_uuid, "How is it going?")).run_id, run_id, "it goes to that turn, and stops nothing");
      held.resolve();
      return h;
    },
    "while a member is at work between the assistant's turns": async t => {
      const entered = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
      const h = await trialWorld(t, ({ build, checked }) => ({ lead: [() => openStep("server"), () => handTo("backend", "Write it"), () => "Handed out.", () => "It is going well.", finish, finish, finish],
        backend: [async body => { entered.resolve(); await held.promise; return build(body); }, checked("Written.")] }));
      await h.world.send(h.build_uuid, "Change it", h.outside);
      await entered.promise;
      const ended = async (count: number) => { await h.world.until(async () => { const { runs, latest_run } = await h.world.session(h.build_uuid); return runs.length >= count && latest_run?.ended_at; }); };
      await ended(1);
      await h.world.send(h.build_uuid, "How is it going?");
      await ended(2);
      held.resolve();
      return h;
    },
    "while the team goes on with it by itself": async t => {
      const entered = Promise.withResolvers<void>(), never = Promise.withResolvers<string>();
      t.after(() => never.resolve("late"));
      const h = await trialWorld(t, ({ build, checked }) => ({ lead: [() => openStep("server"), () => handTo("backend", "Write it"), () => "Handed out.", async () => { entered.resolve(); return never.promise; }, build, checked("Going well."), finish, finish, finish], backend: [() => "Written."] }));
      await h.world.send(h.build_uuid, "Change it", h.outside);
      await entered.promise;
      await h.world.send(h.build_uuid, "How is it going?");
      return h;
    },
    "with a file, which ends the turn that is on": async t => {
      const entered = Promise.withResolvers<void>(), never = Promise.withResolvers<string>();
      t.after(() => never.resolve("late"));
      const h = await trialWorld(t, ({ build, checked }) => ({ lead: [async () => { entered.resolve(); return never.promise; }, build, checked("Read.")] }));
      await h.world.send(h.build_uuid, "Change it", h.outside);
      await entered.promise;
      const { attachment } = await h.world.call<{ attachment: { ref: unknown } }>("files.attach", { build_uuid: h.build_uuid, file_name: "notes.txt", data_base64: Buffer.from("November").toString("base64") });
      await h.world.call("session.send", { build_uuid: h.build_uuid, text: "What is this one about?", attachments: [attachment.ref] });
      return h;
    },
    ...Object.fromEntries(([["stopped", null], ["closed", null], ["closed", "How far did it get?"]] as const).map(([how, words]) => [`once it was ${how} and they ${words ? "ask about it" : "press to go on"}`, async (t: TestContext) => {
      const entered = Promise.withResolvers<void>(), never = Promise.withResolvers<string>();
      t.after(() => never.resolve("late"));
      const h = await trialWorld(t, ({ build, checked }) => ({ lead: [() => "Made.", async () => { entered.resolve(); return never.promise; }, build, checked("Changed.")] }));
      await h.world.send(h.build_uuid, "Make it");
      await h.over();
      const { run_id } = await h.world.send(h.build_uuid, "Change it", h.outside);
      await entered.promise;
      if (how === "closed") await h.world.restart();
      else { await h.world.call("session.control", { build_uuid: h.build_uuid, run_id, control: { kind: "stop" } }); await h.world.until(async () => (await h.world.session(h.build_uuid)).latest_run?.ended_at); }
      if (words) await h.world.send(h.build_uuid, words);
      else assert.ok((await h.world.call<{ run_id: string | null }>("session.continue", { build_uuid: h.build_uuid })).run_id);
      return h;
    }])),
  };
  for (const [when, way] of Object.entries(ways)) await t.test(when, async t => {
    const h = await way(t);
    await h.world.until(() => h.own().length);
    await h.over();
    assert.deepEqual([h.replaced, h.own(), h.world.drafts.elsewhere(h.build_uuid)], [[], [false], null], "what is asked next is new work");
    // It is over, and a question afterwards builds nothing and puts nothing in.
    await h.world.send(h.build_uuid, "Is it done?");
    await h.over();
    assert.deepEqual(h.replaced, []);
  });
});

test("S-plugin-trial an outside tool's work that begins as other work ends, or goes on with what the person stopped, is none of the person's", { timeout: 180_000 }, async t => {
  // The end of a round is told a moment after it: a message sent in between begins other work all the same.
  for (const first of ["the person's", "an outside tool's"]) for (const time of [1, 2, 3]) await t.test(`at once after ${first} work, ${time}`, async t => {
    const h = await trialWorld(t, ({ build, checked }) => ({ lead: [build, checked("One."), build, checked("Two.")] }));
    const run = await h.world.send(h.build_uuid, "Make it", ...first === "the person's" ? [] : [h.outside]);
    await new Promise<void>(resolve => { const stop = h.world.adapter.observe(run, view => { if (view.ended_at) { queueMicrotask(() => stop()); resolve(); } }); });
    for (;;) {
      try { await h.world.send(h.build_uuid, "Change it", h.outside); break; }
      catch (error) { if ((error as { code?: string }).code !== "agent.session_busy") throw error; await new Promise(resolve => setTimeout(resolve, 1)); }
    }
    await h.world.until(() => h.own().length > 1);
    await h.over();
    const before = [...h.replaced];
    await h.world.send(h.build_uuid, "Is it done?");
    await h.over();
    assert.deepEqual([h.replaced, h.own()], [before, [false, first === "the person's"]]);
    assert.ok(!before.includes(h.version()));
  });
  await t.test("going on with what the person stopped", async t => {
    const entered = Promise.withResolvers<void>(), never = Promise.withResolvers<string>();
    t.after(() => never.resolve("late"));
    const h = await trialWorld(t, ({ build, checked }) => ({ lead: [async () => { entered.resolve(); return never.promise; }, build, checked("Made.")] }));
    const { run_id } = await h.world.send(h.build_uuid, "Make it");
    await entered.promise;
    await h.world.call("session.control", { build_uuid: h.build_uuid, run_id, control: { kind: "stop" } });
    await h.world.until(async () => (await h.world.session(h.build_uuid)).latest_run?.ended_at);
    assert.ok((await h.world.call<{ run_id: string | null }>("session.continue", { build_uuid: h.build_uuid }, h.outside)).run_id);
    await h.world.until(() => h.own().length);
    await h.over();
    await h.world.send(h.build_uuid, "Is it done?");
    await h.over();
    assert.deepEqual([h.replaced, h.own()], [[], [false]]);
  });
});

test("S-plugin-trial a build an outside tool makes itself is not the person's, and a message that started nothing leaves the work theirs", { timeout: 90_000 }, async t => {
  const h = await trialWorld(t, ({ build, checked }) => ({ lead: [build, checked("One."), () => "Fine.", build, checked("Two.")] }));
  await h.world.send(h.build_uuid, "Make it");
  await h.world.until(() => h.replaced.length);
  h.change();
  await h.world.call("build", { build_uuid: h.build_uuid }, h.outside);
  h.pass();
  await h.world.send(h.build_uuid, "How is it going?");
  await h.over();
  assert.deepEqual([h.replaced.length, h.own()], [1, [false, true]]);
  const refused = new Error("no room"), start = t.mock.method(h.world.rounds, "send", async () => { throw refused; });
  await assert.rejects(h.world.send(h.build_uuid, "Change it", h.outside), refused);
  start.mock.restore();
  await h.world.send(h.build_uuid, "Make it blue");
  await h.world.until(() => h.replaced.length > 1);
  assert.deepEqual(h.own(), [true, false, true]);
});

test("S-plugin-trial what an outside tool asked for is done once a build has all of it, not at a turn that ends with a question: the person's answer makes none of it theirs, and what they ask next is", { timeout: 180_000 }, async t => {
  const currency = "Which currency is it in?";
  const ways: Record<string, (t: TestContext) => Promise<Awaited<ReturnType<typeof trialWorld>>>> = {
    "asked before anything was built": async t => {
      const h = await trialWorld(t, ({ build, checked }) => ({ lead: [() => currency, build, checked("Done."), build, checked("Blue.")] }));
      await h.world.send(h.build_uuid, "Count money", h.outside);
      return h;
    },
    "asked with the change written and not built, over a build that held": async t => {
      const h = await trialWorld(t, ({ build, checked }) => ({ lead: [build, checked("One."), () => { h.change(); return currency; }, build, checked("Done."), build, checked("Blue.")] }));
      await h.world.send(h.build_uuid, "Make it");
      await h.world.until(() => h.replaced.length);
      await h.over();
      await h.world.send(h.build_uuid, "Count money", h.outside);
      return h;
    },
  };
  for (const [when, way] of Object.entries(ways)) await t.test(when, async t => {
    const h = await way(t);
    await h.over();
    const before = [...h.replaced], built = h.own();
    assert.ok(h.world.drafts.elsewhere(h.build_uuid), "it waits for an answer");
    await h.world.send(h.build_uuid, "Yuan");
    await h.world.until(() => h.own().length > built.length);
    await h.over();
    assert.deepEqual([h.replaced, h.own(), h.world.drafts.elsewhere(h.build_uuid)], [before, [false, ...built], null]);
    await h.world.send(h.build_uuid, "Make it blue");
    await h.world.until(() => h.replaced.length > before.length);
    assert.deepEqual([h.replaced, h.own()], [[...before, h.version()], [true, false, ...built]]);
  });
});

test("S-plugin-trial an answer taken up after Molis Work was closed ends the work it was asked in like any other: the person's version goes in, an outside tool's does not", { timeout: 120_000 }, async t => {
  for (const asker of ["the person", "an outside tool"]) await t.test(asker, async t => {
    const mine = asker === "the person";
    const h = await trialWorld(t, ({ build, checked }) => ({ lead: [() => ({ name: "ask-user", input: { purpose: "person", why: "Which day does the month start?" } }), build, checked("Done.")] }));
    await h.world.send(h.build_uuid, "Make it", ...mine ? [] : [h.outside]);
    await h.world.until(async () => (await h.world.session(h.build_uuid)).latest_run?.awaiting_input.length);
    await h.world.restart();
    type Asked = { ref: { run_id: string }; awaiting_input: ReadonlyArray<{ pending_id: string; pending_revision: number; parked?: unknown }> };
    const asked = await h.world.until(async () => { const { latest_run } = (await h.world.call<{ session: { latest_run: Asked } }>("session.get", { build_uuid: h.build_uuid })).session; return latest_run.awaiting_input[0]?.parked ? latest_run : undefined; }, 30_000);
    const { pending_id, pending_revision } = asked.awaiting_input[0]!, control = (given: object) => h.world.call("session.control", { build_uuid: h.build_uuid, run_id: asked.ref.run_id, control: given });
    await control({ kind: "answer", pending_id, pending_revision, text: "The first" });
    await control({ kind: "take-up", pending_id });
    await h.world.until(() => h.own().length, 30_000);
    await h.over();
    assert.deepEqual([h.replaced, h.own()], mine ? [[h.version()], [true]] : [[], [false]]);
  });
});
