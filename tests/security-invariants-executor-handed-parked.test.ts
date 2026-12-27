import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { executorHandedActions, type ExecutorHandedWork } from "@molis-ai/molis-work-contracts/services/executor-handed";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { executorHandedRegistration, handedWorksOf } from "../apps/local-host/dist/assistant/executor-handed.js";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { finishSteps } from "./fixtures/board-report.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { CODER, coder } from "./fixtures/coder-plugin.js";
import { openCharacters } from "./fixtures/characters-store.js";
import { codingToolResponse } from "./fixtures/coding-sdk-runtime.js";
import { parkedSession } from "./fixtures/parked-session.js";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";

// S-executor-handed, S-continuation-start: Coding itself, handed work by what the person let run with nobody there. It starts a long command, ends its
// round and is started again by the platform once the command is over. The model is a stand-in; the waits, the command and the permission are the product's.
const CODING = codingManifest.plugin_uuid, GIT = builtinPluginUuid("git"), WORK = "git-pull-notes";
const until = async (what: string, holds: () => boolean | Promise<boolean>) => { for (const last = Date.now() + 60_000; !await holds(); await new Promise(resolve => setTimeout(resolve, 20))) assert.ok(Date.now() < last, what); };

/** Git's calls as that work, which hands `note-1` over and hears how it goes. */
const PERSON = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" } };
const calling = (f: { readonly home: string }, project_id: string) => async <O>(definition: { capability_id: string }, input: object, by: object = { kind: "workflow", workflow_id: WORK }): Promise<O> =>
  await executorHandedRegistration(handedWorksOf.get(f.home)!).handlers.find(entry => entry.capability_id === definition.capability_id)!.handle({ ...PERSON, audience: "workflow", principal: by, project_id,
    delegated_by: GIT, permissions: ["agent:run"], beforeEffect: async () => {} } as unknown as ActionExecutionContext, { request_id: "note-1", ...input }) as O;
const reading = (f: { readonly home: string }, project_id: string) => () => calling(f, project_id)<ExecutorHandedWork>(executorHandedActions.read, {});

async function letRun(t: TestContext, parked: Awaited<ReturnType<typeof parkedSession>>, beside?: ReturnType<typeof coder>["definition"]) {
  const f = await parked.open(t, beside ? { pluginFixtures: { project: [beside] } } : {}), project = await f.createProject("Coding", [CODING, ...(beside ? [beside.manifest.plugin_uuid] : [])]), { workspace_id } = await setProjectDefaultFolder(f.web, project.project_id, parked.folder);
  const { service } = f.host.permissions!, person = PERSON, scope = { kind: "partition", partitionId: project.project_id } as const;
  await service.recordActionGrant(person as never, { scope, subjectKey: `workflow:${WORK}`, capability: "run:by-itself", source: "approval_card", coverage: { plugin_uuid: GIT, version: "v1", uses: [], asks: [] } });
  const call = calling(f, project.project_id), read = reading(f, project.project_id);
  const waits = async () => (await f.adapter.collaboration!.read(project.project_id))[0]?.wait, commands = async () => (await f.adapter.background!.read(project.project_id)).map(({ state }) => state);
  const run = (text: string, more?: object, by?: object) => call<{ session_id: string; run_id: string }>(executorHandedActions.run, { plugin_id: CODING, workspace_id, title: "note", text, ...more }, by);
  const back = () => service.revoke(person as never, service.listGrantsSync({ capabilityPrefix: "run:" })[0]!.grantId);
  return { f, project, workspace_id, read, waits, commands, run, back };
}
async function handedOver(t: TestContext, afterwards?: () => Promise<string>) {
  const parked = await parkedSession(t, afterwards), { f, project, read, waits, commands, run, back } = await letRun(t, parked);
  await run("PARK_ON_COMMAND run it, then tell me.");
  await until("it did not wait for its command", async () => {
    for (const review of f.agentHost.reviews.list(project.project_id, "pending")) await f.agentHost.reviews.respond({ review_id: review.review_id, version: review.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" });
    return (await waits())?.state === "waiting" && parked.requests.length === 4;
  });
  const session = (await waits())!.session_id, rounds = async () => { const { runs } = await f.adapter.readSession({ runtime_id: "prologue", session_id: session }); return Promise.all(runs.map(async run => (await f.adapter.read(run)).phase)); };
  await until("its round did not end", async () => (await rounds())[0] === "completed");
  return { ...parked, read, waits, commands, rounds, back };
}

test("C-09 S-executor-handed a round that ended to wait for its command is not done, and taken back, the wait and the command end with it", { timeout: 180_000 }, async t => {
  const s = await handedOver(t);
  assert.deepEqual([(await s.read()).state, await s.commands()], ["running", ["running"]]);
  await s.back();
  await until("it waits still", async () => await s.waits() === undefined && (await s.commands())[0] !== "running");
  assert.deepEqual([(await s.read()).state, await s.rounds(), s.requests.length], ["failed", ["completed"], 4]);
});

test("C-09 S-executor-handed the round it went on in by itself is stopped when it is taken back", { timeout: 180_000 }, async t => {
  const s = await handedOver(t, () => new Promise(() => {}));
  await s.finish();
  await until("it did not go on", async () => s.requests.length === 5 && (await s.rounds())[1] === "running");
  assert.equal((await s.read()).state, "running");
  await s.back();
  await until("that round goes on", async () => (await s.rounds())[1] === "stopped");
  assert.deepEqual([(await s.read()).state, await s.waits(), s.requests.length], ["failed", undefined, 5]);
});

test("S-executor-handed a round the person queued in that conversation is theirs, and goes on when the work before it is taken back", { timeout: 180_000 }, async t => {
  const beside = Promise.withResolvers<string>(), theirs = Promise.withResolvers<string>();
  let asked = false;
  const { f, project, workspace_id, read, run, back } = await letRun(t, await parkedSession(t, undefined, messages => messages.includes("QUEUED_BY_THEM") ? (asked = true, theirs.promise) : messages.includes("BESIDE_IT") ? beside.promise : "Done."));
  const { session_id } = await run("HANDED_OVER change src/label.ts");
  await until("what was handed over did not end", async () => (await read()).state === "succeeded");
  // The person has their next round there wait for another conversation about the same file, as on Coding's page.
  const sessions = `/projects/${project.project_id}/api/plugins/${CODING}/sessions`, send = { intent: "execute", workspace_id, provider_id: "local-only", model_id: "fixture-model" }, { session: other } = await f.web.post<{ session: { session_id: string } }>(sessions, {});
  const { run: { ref } } = await f.web.post<{ run: { ref: AgentRunRef } }>(`${sessions}/${other.session_id}/runs`, { ...send, task: "BESIDE_IT change src/label.ts" });
  await f.web.post(`${sessions}/${session_id}/runs`, { ...send, task: "QUEUED_BY_THEM change src/label.ts too", original_input: { input_id: randomUUID(), text: "QUEUED_BY_THEM change src/label.ts too" }, wait_for: ref.session_id });
  beside.resolve("Done.");
  await until("their round did not begin", () => asked);
  const { runs: [first] } = await f.web.get<{ runs: { ref: AgentRunRef }[] }>(`${sessions}/${session_id}`), at = { runtime_id: "prologue", session_id: first!.ref.session_id }, queued = (await f.adapter.readSession(at)).runs.at(-1)!;
  assert.deepEqual(await f.adapter.collaboration!.lastStarted(at.session_id), { started: queued.run_id, latest: queued.run_id });
  // The platform starts it once its turn has come; the words are the person's all the same, as they typed them.
  assert.deepEqual(f.adapter.collaboration!.boards!.handouts.session(at.session_id)!.rounds.at(-1)!.given, { text: "QUEUED_BY_THEM change src/label.ts too", person: true });
  // Looked at meanwhile, the work is over and held on to no more.
  await read(); await back();
  theirs.resolve("Done as you asked.");
  await until("their round did not end", async () => (await f.adapter.read(queued)).phase !== "running");
  assert.equal((await f.adapter.read(queued)).phase, "completed");
});

test("S-surface-round S-executor-handed work begun with nobody there gets no side panel, and what the person hands over themselves does", { timeout: 180_000 }, async t => {
  // As one is installed; none is started, since nothing here looks at a page.
  const installed = process.env.MOLIS_WORK_BROWSER_PATH; process.env.MOLIS_WORK_BROWSER_PATH = process.execPath;
  t.after(() => { if (installed === undefined) delete process.env.MOLIS_WORK_BROWSER_PATH; else process.env.MOLIS_WORK_BROWSER_PATH = installed; });
  const panel = new Map<string, string[]>();
  const { run } = await letRun(t, await parkedSession(t, undefined, (messages, tools) => { panel.set(messages.includes("BY_A_NOTE") ? "note" : "person", tools.filter(name => name.startsWith("surface-"))); return "Done."; }));
  await run("BY_A_NOTE look at the label");
  await run("BY_THEM look at the label", { request_id: "check-1" }, { kind: "human", entry: "workbench" });
  await until("both did not begin", () => panel.size === 2);
  assert.deepEqual([panel.get("note"), panel.get("person")!.length > 0], [[], true]);
});

test("S-executor-handed a question it stopped on is still waited for after a restart: told once, not as an end, and done once it is answered", { timeout: 240_000 }, async t => {
  let asks = 0;
  const parked = await parkedSession(t, undefined, () => asks++ === 0 ? codingToolResponse("ask-user", { why: "way", questions: [{ id: "way", type: "text", prompt: "Which way?" }] }) as never : "Done.");
  const told = () => (withPersonNotices(parked.home, false, ({ all }) => [...all.current(), ...all.earlier(null, 20).items]) ?? []).filter(row => row.owner_id === CODING).map(row => row.channel_id);
  let page = "";
  await t.test("asked", async step => {
    const { project, read, run } = await letRun(step, parked), { session_id } = await run("HANDED_OVER look at the label");
    page = `/projects/${project.project_id}/api/plugins/${CODING}/sessions/${session_id}`;
    await until("it did not ask", async () => (await read()).state === "waiting" && told().length > 0);
    assert.deepEqual(told(), ["asks"]);
  });
  await t.test("after a restart", async step => {
    const f = await parked.open(step), read = reading(f, page.split("/")[2]!);
    assert.deepEqual([(await read()).state, told()], ["waiting", ["asks"]]);
    const { runs } = await f.web.get<{ runs: AgentRunView[] }>(page), asked = runs.at(-1)!, [question] = asked.awaiting_input;
    await f.web.post(page + "/control", { run_id: asked.ref.run_id, kind: "answer", pending_id: question!.pending_id, pending_revision: question!.pending_revision, answers: [{ question: 0, value: "this one" }] });
    await until("it did not go on", async () => (await read()).state === "succeeded");
    // Nothing else tells of it here, as when the person had a check fixed: its end is told too, in place of the question.
    await until("its end is not told", () => told().join() === "round-done");
  });
});

test("S-executor-handed stopped by the person after a restart, a round that had stopped on a question is closed with its question, and is no news to them", { timeout: 240_000 }, async t => {
  const parked = await parkedSession(t, undefined, () => codingToolResponse("ask-user", { why: "way", questions: [{ id: "way", type: "text", prompt: "Which way?" }] }) as never);
  const told = () => (withPersonNotices(parked.home, false, ({ all }) => all.current()) ?? []).filter(row => row.owner_id === CODING).map(row => row.channel_id);
  let page = "";
  await t.test("asked", async step => {
    const { project, read, run } = await letRun(step, parked), { session_id } = await run("HANDED_OVER look at the label", {}, PERSON.principal);
    page = `/projects/${project.project_id}/api/plugins/${CODING}/sessions/${session_id}`;
    await until("it did not ask", async () => (await read()).state === "waiting" && told().length > 0);
  });
  await t.test("after a restart", async step => {
    const f = await parked.open(step), call = calling(f, page.split("/")[2]!), read = () => call<ExecutorHandedWork>(executorHandedActions.read, {}, PERSON.principal), rounds = async () => (await f.web.get<{ runs: AgentRunView[] }>(page)).runs.map(({ phase, awaiting_input }) => [phase, awaiting_input.filter(({ answerable }) => answerable).length]);
    assert.deepEqual([(await read()).state, await rounds()], ["waiting", [["awaiting-input", 1]]]);
    await call(executorHandedActions.stop, {}, PERSON.principal);
    assert.deepEqual([(await read()).state, (await rounds()).map(([, open]) => open)], ["failed", [0]]);
    await until("its question is still told", () => told().length === 0);
    // Coding looks at its conversations every five seconds: how the round ended is not told then either.
    for (const last = Date.now() + 6_000; Date.now() < last; await new Promise(resolve => setTimeout(resolve, 100))) assert.deepEqual(told(), []);
  });
});

/** Coding, handed the work, has a role of the project do it; `part` answers what the role's round asks the model. */
async function toARole(t: TestContext, part: (messages: string) => string | Promise<string>) {
  let role = "";
  const rounds: string[] = [], parked = await parkedSession(t, undefined, messages => {
    if (!messages.includes("HANDED_OVER")) return part(messages);
    rounds.push(messages);
    if (rounds.length === 1) return codingToolResponse("board-open", { id: "label", title: "Change the label", onFailure: "block-for-human" }) as never;
    if (rounds.length === 2) return codingToolResponse("delegate-work", { title: "Label", brief: "CHANGE_THE_LABEL in src/label.ts", acceptance: "It says so.", role }) as never;
    if (!messages.includes("LABEL_CHANGED")) return "Somebody is at it.";
    const next = finishSteps(JSON.parse(messages));
    return next ? codingToolResponse(next.name, next.input) as never : "The label is changed.";
  });
  const s = await letRun(t, parked), people = openCharacters(parked.home, LOCAL_PERSON_ACTOR_ID), editor = people.service.create({ title: "Editor", instructions: "You edit.", host_tools: ["read-file", "write"] });
  role = `project:${people.service.roles.addMember(s.project.project_id, editor.character_id).current.member_id}`;
  people.close();
  const { session_id } = await s.run("HANDED_OVER change the label"), at = `/projects/${s.project.project_id}/api/plugins/${CODING}/sessions/${session_id}`;
  const phases = async () => (await s.f.web.get<{ runs: AgentRunView[] }>(at)).runs.map(run => run.phase);
  const approve = async () => { for (const review of s.f.agentHost.reviews.list(s.project.project_id, "pending")) await s.f.agentHost.reviews.respond({ review_id: review.review_id, version: review.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" }); };
  return { ...s, rounds, phases, approve };
}

test("S-executor-handed what a round handed to a role is still the work: not done while the role is at it, and what the role wrote is told with it", { timeout: 180_000 }, async t => {
  const goes = Promise.withResolvers<void>(); let turns = 0;
  const s = await toARole(t, async () => { if (++turns > 1) return "LABEL_CHANGED"; await goes.promise; return codingToolResponse("write", { path: "src/label.ts", text: "export const label = 1;\n" }) as never; });
  await until("the role did not begin", () => turns === 1);
  await until("the round that handed it on did not end", async () => (await s.phases())[0] === "completed");
  assert.deepEqual([(await s.read()).state, (await s.read()).files], ["running", []]);
  goes.resolve();
  await until("it was not done", async () => { await s.approve(); return (await s.read()).state === "succeeded"; });
  assert.deepEqual([(await s.read()).files.map(file => file.path), await s.phases()], [["src/label.ts"], ["completed", "completed"]]);
});

test("C-09 S-executor-handed S-continuation-start what a round handed to a role ends when the work is taken back, and begins no round", { timeout: 180_000 }, async t => {
  let working = false;
  const s = await toARole(t, () => { working = true; return new Promise(() => {}); });
  await until("the role did not begin", () => working);
  await until("the round that handed it on did not end", async () => (await s.phases())[0] === "completed");
  const { session_id } = (await s.waits())!, asked = s.rounds.length, { boards } = s.f.adapter.collaboration!;
  await boards!.handouts.load(session_id);
  const { part_id } = boards!.handouts.of(session_id)[0]!, role = async () => (await s.f.adapter.readSession({ runtime_id: "prologue", session_id: part_id })).latest_run?.phase;
  assert.equal(await role(), "running");
  await s.back();
  await until("the role is still at it", async () => await role() === "stopped" && await s.waits() === undefined);
  assert.deepEqual([(await s.read()).state, await s.phases(), s.rounds.length], ["failed", ["completed"], asked]);
});

for (const how of ["they say no", "what let it run is taken back"] as const) test(`C-08 C-09 S-agent-handover S-unattended-work work begun with nobody there gives another plugin nothing before the person said yes themselves: ${how}`, { timeout: 180_000 }, async t => {
  const settle = (messages: string) => { const next = finishSteps(JSON.parse(messages)); return next ? codingToolResponse(next.name, next.input) : "I leave it."; };
  const { world, definition } = coder(), given: string[] = [], replies: Array<(messages: string) => string | Response> = [
    () => codingToolResponse("board-open", { id: "label", title: "Change the label", onFailure: "block-for-human" }),
    () => codingToolResponse("delegate-work", { title: "Label", brief: "Rename the label", acceptance: "It says Send", role: `plugin:${CODER}/builder` }),
    messages => { given.push(messages); return settle(messages); }];
  const { f, project, run, read, back } = await letRun(t, await parkedSession(t, undefined, messages => !messages.includes("HANDED_OVER") ? "I leave it." : replies.length ? replies.shift()!(messages) : settle(messages)), definition);
  await run("HANDED_OVER change the label");
  const pending = () => f.agentHost.reviews.list(project.project_id, "pending");
  await until("the person was not asked", () => pending().length === 1);
  const [card] = pending(), { document } = card!;
  assert.ok(document.kind === "tool-operation" && document.tool === "delegate-work");
  assert.deepEqual([card!.plugin_id, world.given, (await read()).state], [CODING, [], "waiting"], "it waits for them, and the one that handed it over is told so");
  if (how === "they say no") await f.agentHost.reviews.respond({ review_id: card!.review_id, version: card!.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "reject" });
  else await back();
  await until("it did not end", async () => pending().length === 0 && ["succeeded", "failed"].includes((await read()).state));
  assert.deepEqual([world.given, given.length, (await read()).state], [[], how === "they say no" ? 1 : 0, how === "they say no" ? "succeeded" : "failed"]);
});
