import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import type { AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { pickedSince } from "@molis-ai/molis-work-service-agent-host/testing";
import { board, conversation, look, type Step } from "./fixtures/ai-conversation.js";
import { openCharacters } from "./fixtures/characters-store.js";
import { untilPasses } from "./fixtures/until-passes.js";

const waitFor = (path: string): Step => () => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path } }], reason: path } });
const opens: Step[] = [look, said => ({ name: "board-plan", input: { ...board(said), nodes: [{ id: "one", title: "Read them", dependsOn: [] }] } }), () => ({ name: "board-open", input: { node: "one" } })];

/** A Coding conversation whose first round has ended, and a role of the project's to pick for it (decided 2026-12-25: what goes on by itself works as that one). */
async function begun(t: TestContext, text: string, steps: Step[]) {
  const { f, project, coding, script, say, open } = await conversation(t, "Coding", steps);
  const people = openCharacters(f.home, LOCAL_PERSON_ACTOR_ID); t.after(() => people.close());
  const { character_id } = people.service.create({ title: "Reviewer", instructions: "Look for what is missing.", host_tools: null });
  const reviewer = { kind: "project" as const, member_id: people.service.roles.addMember(project, character_id).current.member_id };
  await say(text);
  const page = `${coding}/${await open()}`, read = async () => (await f.call<{ session: { runtime_id: string; runtime_session_id: string; queued: { wait_id: string } | null }; character_title: string | null; runs: AgentRunView[] }>(project, page)).body;
  return { f, project, coding, script, reviewer, people, page, read,
    pick: async () => (await f.call(project, page, { character: reviewer }, "en", "PATCH")).status,
    roles: async () => (await read()).runs.slice(1).map(run => run.frozen.character?.title ?? null),
    arrive: async (name: string) => { const left = script.length - 2; await writeFile(join(f.directory, name), name); await untilPasses(() => assert.ok(script.length <= Math.max(left, 0)), { timeout: 60_000 }); } };
}
/** `waits`: the files its rounds wait for, one after the other. */
const waiting = (t: TestContext, waits: string[]) => begun(t, "Report on all of them.", [...opens, ...waits.flatMap(name => [waitFor(name), () => "Waiting."] as Step[]), () => "All are there."]);

test("a role picked as the next round is being started is for the one after it, and is not lost", { timeout: 120_000 }, async t => {
  const w = await waiting(t, ["a", "b"]), system = ensureSystemAgentService(w.f.host, w.f.home); await system.ready;
  const adapter = system.agentHost.adapter("prologue"), start = adapter.start.bind(adapter);
  let picking: Promise<number> | undefined;
  t.mock.method(adapter, "start", async (...given: Parameters<typeof start>) => { picking ??= w.pick(); return start(...given); });
  await w.arrive("a");
  assert.equal(await picking, 200);
  await w.arrive("b");
  await untilPasses(async () => assert.deepEqual([await w.roles(), (await w.read()).character_title], [[null, "Reviewer"], "Reviewer"]), { timeout: 30_000 });
});

/** What has not come within half a minute waits for something that waits for it. */
const soon = async <T>(work: Promise<T>, what: string): Promise<T> => {
  const late = Promise.withResolvers<never>(), timer = setTimeout(() => late.reject(new Error(`${what} is still waited for`)), 30_000);
  try { return await Promise.race([work, late.promise]); } finally { clearTimeout(timer); }
};

/** A round the person queued behind another conversation, which is at the same file and works on until `free`. It is sent as Coding's page sends it, with the role shown there: none, or (`as`) the reviewer. */
async function queuedBehind(t: TestContext, as?: "picked" | "sent") {
  const beside = Promise.withResolvers<string>(), task = "Change src/label.ts too";
  const w = await begun(t, "Read them.", [() => "Read.", () => beside.promise, ...opens, waitFor("a"), () => "Waiting.", () => "It is there."]), { f, project, coding } = w;
  if (as === "picked") assert.equal(await w.pick(), 200);
  const send = { intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" }, { body: { session: other } } = await f.call<{ session: { session_id: string } }>(project, coding, {});
  const { body: { run: { ref } } } = await f.call<{ run: { ref: AgentRunRef } }>(project, `${coding}/${other.session_id}/runs`, { ...send, task: "Change src/label.ts" });
  const queued = await f.call(project, `${w.page}/runs`, { ...send, task, character: as ? w.reviewer : null, character_skill_ids: [], original_input: { input_id: randomUUID(), text: task }, wait_for: ref.session_id });
  assert.equal(queued.status, 200, JSON.stringify(queued.body));
  return { ...w, free: () => { beside.resolve("Done."); },
    /** The queued round, and the one it goes on with by itself once what it waits for is there. */
    both: async () => {
      await soon(untilPasses(() => assert.equal(w.script.length, 1), { timeout: 60_000 }), "the round they queued");
      await w.arrive("a");
      return untilPasses(async () => { const roles = await w.roles(); assert.ok(roles.length === 2); return roles; }, { timeout: 30_000 });
    } };
}

for (const [what, as, then, ran] of [["picked while it waits", undefined, "Reviewer", "Reviewer"], ["taken back while it waits", "picked", null, null], ["it was sent with, and none picked since,", "sent", undefined, "Reviewer"]] as const) test(`a round the person queued begins as the role ${what} and so does the one after it`, { timeout: 180_000 }, async t => {
  const w = await queuedBehind(t, as);
  if (then !== undefined) assert.equal((await w.f.call(w.project, w.page, { character: then && w.reviewer }, "en", "PATCH")).status, 200);
  w.free();
  assert.deepEqual(await w.both(), [ran, ran]);
});

for (const why of ["asks for more than that round may do", "was turned off since"]) test(`a round the person queued goes as they sent it, and so does the one after it, where the role picked meanwhile ${why}: the pick is left for their next message`, { timeout: 180_000 }, async t => {
  const w = await queuedBehind(t), { roles } = w.people.service, turnedOff = why.startsWith("was");
  const more = w.people.service.create({ title: "Keeper", instructions: "Remember it.", host_tools: ["read-file", "remember"] }), keeper = { kind: "project" as const, member_id: roles.addMember(w.project, more.character_id).current.member_id };
  assert.equal((await w.f.call(w.project, w.page, { character: turnedOff ? w.reviewer : keeper }, "en", "PATCH")).status, 200);
  if (turnedOff) roles.setMemberState(w.project, w.reviewer.member_id, "disabled");
  w.free();
  assert.deepEqual([await w.both(), (await w.read()).character_title], [[null, null], turnedOff ? "Reviewer" : "Keeper"]);
});

// The pick holds the project's line, and the plugin's start of what they queued needs that line to begin: neither may wait for the other.
for (const [when, queuedAs] of [["before the plugin is asked for it", "Reviewer"], ["at the same moment", undefined], ["once the plugin has put it together", null]] as const) test(`a role picked as a round the person queued begins, ${when}, holds nothing up, and is that of the round after it`, { timeout: 180_000 }, async t => {
  const w = await queuedBehind(t), { f, project, coding } = w, { agentHost } = ensureSystemAgentService(f.host, f.home), { session: { runtime_id, runtime_session_id } } = await w.read();
  const { handouts } = agentHost.adapter(runtime_id).collaboration!.boards!, scene = agentHost.dispatches(handouts.session(runtime_session_id)!.owner)!, goOn = scene.goOn.bind(scene), start = agentHost.start.bind(agentHost);
  const picked = Promise.withResolvers<number>();
  t.mock.method(scene, "goOn", async (...given: Parameters<typeof goOn>) => {
    if (queuedAs !== null) picked.resolve(w.pick());
    if (queuedAs) await picked.promise;
    return goOn(...given);
  });
  // The plugin holds the line by now, so what a pick just before it wrote is written here as that would have.
  if (queuedAs === null) t.mock.method(agentHost, "start", async (...given: Parameters<typeof start>) => {
    if (given[1].session.session_id === runtime_session_id) picked.resolve(handouts.pick(runtime_session_id, { character: w.reviewer, character_skill_ids: [] }).then(() => 200));
    await picked.promise;
    return start(...given);
  });
  w.free();
  assert.equal(await soon(picked.promise, "the pick"), 200);
  assert.equal((await soon(f.call(project, coding, {}), "another conversation of the project")).status, 200);
  const [first, second] = await w.both();
  assert.equal(second, "Reviewer");
  if (queuedAs !== undefined) assert.equal(first, queuedAs);
});

test("the plugin's own open page picks the role and has the conversation go on, as its buttons do", { timeout: 120_000 }, async t => {
  const w = await waiting(t, ["never"]), { session } = await w.read(), { runtime_id } = session, { agentHost } = ensureSystemAgentService(w.f.host, w.f.home), start = agentHost.start.bind(agentHost);
  const ask = (capability_id: string, input: object) => w.f.onPage<{ code?: string }>(w.project, "/api/host/plugin-page-actions", { reference: { capability_id }, input });
  const picked = await ask("agent.conversation.character.set", { session: { runtime_id, session_id: session.runtime_session_id }, character: w.reviewer });
  assert.equal(picked.status, 200, JSON.stringify(picked.body));
  // They change their mind as it begins: that is for what comes after it.
  const none = { character: null, character_skill_ids: [] }, begins = t.mock.method(agentHost, "start", async (...given: Parameters<typeof start>) => {
    begins.mock.restore();
    await agentHost.adapter(runtime_id).collaboration!.boards!.handouts.pick(session.runtime_session_id, none);
    return start(...given);
  });
  const pressed = await ask("agent.collaboration.control", { runtime_id, kind: "continue-now", wait_id: session.queued!.wait_id });
  assert.equal(pressed.status, 200, JSON.stringify(pressed.body));
  assert.deepEqual(await w.roles(), ["Reviewer"], "it began as they pressed");
  await untilPasses(() => assert.equal(w.script.length, 0), { timeout: 60_000 });
  assert.deepEqual((await pickedSince(agentHost.adapter(runtime_id), session.runtime_session_id, (await w.read()).runs.at(-1)!.ref.run_id)).chosen, none);
});
