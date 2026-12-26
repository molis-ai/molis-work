import assert from "node:assert/strict";
import test from "node:test";
import { AGENT_ROUNDS_ALONE, type AgentContinuationStartAnswer, type AgentContinuationStartRequest, type AgentContinuationStarter } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { agentContinuationStarts, type ContinuationStartHost } from "@molis-ai/molis-work-app-local-host/testing";
import { createCollaborationHost, createContinuationStarts, roundsAlone, stoppedByPerson } from "@molis-ai/molis-work-service-agent-host/testing";

// S-continuation-start (specs/work-line/spec.md, result return; decision 118): a session whose wait is over goes on by itself through one
// starter of the Home. The Assistant starts its own sessions; a plugin's are started by the installation that owns them.

const OWNER = { project_id: "p", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install-coding" };
const asked = (session = "s1", key = "k1") => ({ continuation: { target: { session: { kind: "session", id: session } }, requestKey: key, wait: { ref: { kind: "wait", id: "w1" } } },
  scope: { board: "g1", node: "n1" } }) as never;
const checks = { forRun: () => undefined } as never;
/** The installation a session belongs to, as a start request names it. */
const PLUGIN = { plugin_id: OWNER.plugin_id, install_id: OWNER.install_id };
const due = (session_id = "s1", request_key = "k1") => ({ session_id, request_key, wait_id: "w1", taskboard_id: "g1", node_id: "n1" });
type Known = Parameters<ReturnType<typeof createContinuationStarts>["reads"]>[1];
/** What the boards say of a continuation: nothing special, unless a test says otherwise. */
const known = (more: Partial<Known> = {}): Known => ({ queued: () => false, subtasks: () => false, gathering: () => false, state: () => "eligible", ...more });
const standing = async () => ({ alone: 0, stopped: false });
const settled = async () => { for (let turn = 0; turn < 10; turn++) await new Promise(resolve => setImmediate(resolve)); };

test("S-continuation-start the start ask names the owner the session index holds, no owner is asked for a session the index does not know, and a refusal leaves the continuation to the person (PWA-155)", async () => {
  const owners = new Map([["s1", OWNER]]);
  let unavailable = true;
  const starts = createContinuationStarts(async id => {
    if (unavailable) throw new Error("session index temporarily unavailable");
    return owners.get(id);
  }, async () => ({ alone: 3, stopped: false }), async (_session, run) => run === "r9");
  const host = createCollaborationHost(checks, starts);
  // Nothing served yet: the continuation stays eligible for the next round.
  assert.deepEqual(await host.startContinuation!(asked()), { later: { code: "agent.continuation_no_starter" } });
  const heard: AgentContinuationStartRequest[] = [];
  let during: boolean | undefined;
  const withdraw = starts.serve(async request => { heard.push(request); during = starts.starting.has(request.request_key); return { run: { run_id: "r9", session_id: request.session_id } }; });
  assert.deepEqual(await host.startContinuation!(asked()), { later: { code: "agent.storage_busy" } });
  assert.equal(starts.starting.size, 0);
  unavailable = false;
  // A session nobody owns on the record is refused before any starter is asked.
  assert.deepEqual(await host.startContinuation!(asked("gone", "k0")), { later: { code: "agent.continuation_unknown" } });
  assert.deepEqual(starts.refusal("k0"), { code: "agent.continuation_unknown" });
  assert.equal(heard.length, 0, "the starter was not asked for a session the index does not know");
  assert.deepEqual(await host.startContinuation!(asked()), { run: { kind: "run", id: "r9", revision: 1 } });
  assert.deepEqual(heard, [{ runtime_id: "prologue", project_id: "p", session_id: "s1", owner: { plugin_id: OWNER.plugin_id, install_id: OWNER.install_id },
    request_key: "k1", wait_id: "w1", taskboard_id: "g1", node_id: "n1", rounds_alone: 3 }], "the owner comes from the session index");
  assert.equal(during, true, "while the Host starts it, the next round of that session binds to the continuation");
  assert.equal(starts.starting.has("k1"), false, "and once answered it is no longer marked");
  // The runtime's own word for a refusal would close the continuation; it is told "later", and the reason is read here, as its code alone,
  // cut to the runtime's 64 characters: words are read from the code where it is shown.
  starts.serve(async () => ({ refused: { code: "x".repeat(100) } }));
  assert.deepEqual(await host.startContinuation!(asked()), { later: { code: "x".repeat(64) } });
  assert.deepEqual(starts.refusal("k1"), { code: "x".repeat(64) });
  // A round this session never had is no round: the runtime would let go of the wait on that word alone.
  starts.serve(async request => ({ run: { run_id: "never-was", session_id: request.session_id } }));
  assert.deepEqual(await host.startContinuation!(asked()), { later: { code: "agent.continuation_failed" } });
  assert.deepEqual(starts.refusal("k1"), { code: "agent.continuation_failed" });
  withdraw(); starts.close();
});

test("S-continuation-start one put off is asked for again when there is something new to go on from, and one the runtime has still to ask about is left to it", async () => {
  const starts = createContinuationStarts(async () => OWNER, standing, async () => true), open = new Map([["k1", due()]]), heard: string[] = [];
  starts.serve(async request => { heard.push(request.request_key); return { later: { code: "agent.handout_changed" } }; });
  starts.reads(session => [...open.values()].filter(one => session === undefined || one.session_id === session), known());
  starts.again(due()); await settled();
  assert.deepEqual(heard, [], "what comes close together still gathers");
  await createCollaborationHost(checks, starts).startContinuation!(asked());
  starts.again(due()); await settled();
  assert.deepEqual(heard, ["k1", "k1"]);
  starts.close();
});

test("S-continuation-start one that waits for the rest of what its round sent off is put off without asking anybody, and goes on once it is asked for again; taken together with one that is ready, it goes along", async () => {
  const starts = createContinuationStarts(async () => OWNER, standing, async () => true), open = new Map([["k1", due()]]), heard: string[] = [];
  let gathers: readonly string[] = ["k1"];
  starts.serve(async request => { heard.push(request.request_key); return { run: { run_id: "r1", session_id: "s1" } }; });
  starts.reads(session => [...open.values()].filter(one => !gathers.includes(one.request_key) && (session === undefined || one.session_id === session)), known({ gathering: next => gathers.includes(next.request_key) }));
  const host = createCollaborationHost(checks, starts);
  assert.deepEqual([await host.startContinuation!(asked()), heard], [{ later: { code: "agent.gathering" } }, []]);
  await host.startContinuation!({ ...(asked() as object), coalesced: [asked("s1", "k2")] } as never);
  assert.deepEqual(heard, ["k1"]);
  heard.length = 0;
  await host.startContinuation!(asked());
  gathers = [];
  starts.again(due()); await settled();
  assert.deepEqual(heard, ["k1"]);
  starts.close();
});

test("S-continuation-start one that waits for the rest of what its round sent off is still asked for once that is back, whatever other sessions were asked about in between", async () => {
  const starts = createContinuationStarts(async () => OWNER, standing, async () => true), open = new Map([["k1", due()], ["k2", due("s2", "k2")]]), heard: string[] = [];
  let gathers: readonly string[] = ["k1"];
  starts.serve(async request => { heard.push(request.request_key); return { run: { run_id: `r-${request.request_key}`, session_id: request.session_id } }; });
  starts.reads(session => [...open.values()].filter(one => !gathers.includes(one.request_key) && (session === undefined || one.session_id === session)), known({ gathering: next => gathers.includes(next.request_key) }));
  await settled();
  const host = createCollaborationHost(checks, starts);
  assert.deepEqual(await host.startContinuation!(asked()), { later: { code: "agent.gathering" } });
  await host.startContinuation!(asked("s2", "k2")); open.delete("k2");
  gathers = []; heard.length = 0;
  starts.again(due()); await settled();
  assert.deepEqual(heard, ["k1"]);
  starts.close();
});

test("S-continuation-start what waited for the starter or for its owner is asked for once they are there, one session at a time, and never twice at once", async () => {
  const open = new Map([["k1", due()], ["k2", due("s2", "k2")]]), owners = new Map([["s1", OWNER], ["s2", { ...OWNER, install_id: "another" }]]);
  const starts = createContinuationStarts(async id => owners.get(id), standing, async () => true);
  starts.reads(session => [...open.values()].filter(one => session === undefined || one.session_id === session), known());
  const heard: string[] = [], release = Promise.withResolvers<void>();
  let answer: AgentContinuationStartAnswer = { later: { code: "agent.continuation_owner_not_running" } };
  starts.serve(async request => { heard.push(request.request_key); await release.promise; if ("run" in answer) open.delete(request.request_key); return answer; });
  await settled();
  assert.deepEqual(heard, ["k1"], "the next session waits its turn");
  // The runtime asks for the same one meanwhile: it is answered after, and a round already being started binds to its claim.
  const host = createCollaborationHost(checks, starts), claimed = host.startContinuation!(asked());
  await settled();
  assert.equal(starts.starting.has("k1"), true);
  assert.deepEqual(heard, ["k1"]);
  release.resolve(); await claimed; await settled();
  assert.deepEqual(heard.sort(), ["k1", "k1", "k2"]);
  heard.length = 0; answer = { run: { run_id: "r1", session_id: "s1" } };
  starts.ownerRuns(OWNER); await settled();
  assert.deepEqual(heard, ["k1"], "only the sessions of the installation that came back");
  starts.ownerRuns(OWNER); await settled();
  assert.deepEqual(heard, ["k1"], "a session that went on is not asked for again");
  // A round took one up and was not told all it brought: the session is asked for once more, though nothing on the board may go on.
  starts.again(due()); await settled();
  assert.deepEqual(heard, ["k1", "k1"]);
  open.set("k3", due("s1", "k3")); heard.length = 0;
  starts.ownerRuns(PLUGIN, "s2"); await settled();
  assert.deepEqual(heard, [], "in one session: that one alone");
  starts.ownerRuns(PLUGIN); await settled();
  assert.deepEqual(heard, ["k3"], "in every project of the owner");
  starts.close();
});

test("S-continuation-start a start that can only be tried again later is asked for again, and nothing is after the runtime closes", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const starts = createContinuationStarts(async () => OWNER, standing, async () => true);
  starts.reads(() => [due()], known());
  let asks = 0;
  starts.serve(async () => { asks++; return { later: { code: "coding.session_busy", again: true } }; });
  await settled();
  assert.equal(asks, 1);
  t.mock.timers.tick(2_000); await settled();
  assert.equal(asks, 2);
  t.mock.timers.tick(2_000); await settled();
  assert.equal(asks, 2, "each pause is longer than the one before");
  t.mock.timers.tick(2_000); await settled();
  assert.equal(asks, 3);
  starts.close();
  t.mock.timers.tick(60_000); await settled();
  assert.equal(asks, 3);
});

test("S-continuation-start a session whose record cannot be read is asked about again until it can, and a refusal of waits taken together is kept for each", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let busy = true, asks = 0;
  const starts = createContinuationStarts(async () => { if (busy) throw new Error("busy"); return OWNER; }, standing, async () => true);
  starts.reads(() => [due()], known());
  starts.serve(async () => { asks++; return { refused: { code: "coding.workspace_gone" } }; });
  await settled();
  for (let pause = 0; pause < 4; pause++) { t.mock.timers.tick(30_000); await settled(); }
  assert.equal(asks, 0);
  busy = false;
  t.mock.timers.tick(30_000); await settled();
  assert.equal(asks, 1, "storage was busy for longer than one pause");
  await createCollaborationHost(checks, starts).startContinuation!({ ...(asked() as object), coalesced: [asked("s1", "k2")] } as never);
  assert.deepEqual([starts.refusal("k1"), starts.refusal("k2")], [{ code: "coding.workspace_gone" }, { code: "coding.workspace_gone" }]);
  starts.close();
});

test("S-continuation-start a start that breaks closes nothing: the runtime is told later and it is asked for again, one a round took up untold included", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const starts = createContinuationStarts(async () => OWNER, standing, async () => true), open = new Map<string, ReturnType<typeof due>>(), heard: string[] = [];
  starts.reads(() => [...open.values()], known());
  let broken = true;
  const answers: AgentContinuationStartAnswer[] = [];
  starts.serve(async ({ request_key, session_id }) => {
    heard.push(request_key);
    if (broken) { broken = false; throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" }); }
    return answers.shift() ?? { run: { run_id: "r1", session_id } };
  });
  assert.deepEqual(await createCollaborationHost(checks, starts).startContinuation!(asked()), { later: { code: "agent.storage_busy" } });
  assert.equal(starts.refusal("k1"), undefined, "nothing was refused");
  open.set("k1", due());
  t.mock.timers.tick(2_000); await settled();
  assert.deepEqual(heard, ["k1", "k1"]);
  // Taken up already, so nothing on the board says it may go on: it is asked for by itself until a round has it.
  open.clear(); heard.length = 0; broken = true;
  answers.push({ later: { code: "assistant.send_in_progress", again: true } });
  starts.again(due()); await settled();
  t.mock.timers.tick(2_000); await settled();
  t.mock.timers.tick(4_000); await settled();
  assert.deepEqual(heard, ["k1", "k1", "k1"], "broken, then busy, then started");
  t.mock.timers.tick(60_000); await settled();
  starts.ownerRuns(PLUGIN); await settled();
  assert.equal(heard.length, 3, "and no more once it went on");
  starts.close();
});

test("S-continuation-start an owner that comes back while the runtime asks is asked once that is answered, and a refused neighbour is left to the person", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const starts = createContinuationStarts(async () => OWNER, standing, async () => true), open = new Map([["k2", due("s1", "k2")]]), heard: string[] = [];
  starts.reads(() => [...open.values()], known());
  const release = Promise.withResolvers<void>();
  starts.serve(async ({ request_key }) => {
    heard.push(request_key);
    if (request_key === "k2") return { refused: { code: "coding.workspace_gone" } };
    await release.promise;
    return { later: { code: "agent.continuation_owner_not_running" } };
  });
  await settled();
  // The runtime holds k1 while it asks, so it is not among what may go on: the owner's return finds nothing of it to ask about yet.
  const asking = createCollaborationHost(checks, starts).startContinuation!(asked());
  await settled();
  open.delete("k2"); starts.ownerRuns(OWNER); await settled(); open.set("k2", due("s1", "k2"));
  release.resolve(); await asking; open.set("k1", due()); await settled();
  assert.deepEqual(heard, ["k2", "k1"]);
  t.mock.timers.tick(2_000); await settled();
  assert.deepEqual(heard, ["k2", "k1", "k1"], "asked again, and only what was not refused");
  starts.close();
});

test("S-continuation-start a round the person queued is theirs, however many went before it alone", async () => {
  const starts = createContinuationStarts(async () => OWNER, async () => ({ alone: AGENT_ROUNDS_ALONE, stopped: false }), async () => true), heard: number[] = [];
  starts.reads(() => [due("s1", "k1"), due("s2", "k2")], known({ queued: next => next.request_key === "k2" }));
  starts.serve(async request => { heard.push(request.rounds_alone); return { run: { run_id: "r1", session_id: request.session_id } }; });
  await settled();
  assert.deepEqual(heard, [AGENT_ROUNDS_ALONE, 0]);
  starts.close();
});

test("S-continuation-start after the person stopped the latest round the start is told so, but not for what they queued, nor for what sub-tasks bring", async () => {
  const starts = createContinuationStarts(async () => OWNER, async () => ({ alone: 0, stopped: true }), async () => true), heard: Array<[string, true | undefined, true | undefined]> = [];
  starts.reads(() => [due("s1", "k1"), due("s2", "k2"), due("s3", "k3")], known({ queued: next => next.request_key === "k2", subtasks: next => next.request_key === "k3" }));
  starts.serve(async ({ request_key, stopped, queued, session_id }) => { heard.push([request_key, stopped, queued]); return { run: { run_id: "r1", session_id } }; });
  await settled();
  assert.deepEqual(heard, [["k1", true, undefined], ["k2", undefined, true], ["k3", undefined, undefined]]);
  starts.close();
});

test("the person stopped a session's latest round when the round keeps their stop and no reason of the Host's", () => {
  const stop = { run_id: "r", stop_intent: "stopped" };
  assert.equal(stoppedByPerson([{ run_id: "r" }, stop, {}]), true, "a start that never got a run is none");
  assert.equal(stoppedByPerson([stop, { run_id: "r" }]), false, "a round of theirs has run since");
  assert.equal(stoppedByPerson([stop, { run_id: "r", by_itself: true }]), true, "what sub-tasks brought ran a round, not the person");
  assert.equal(stoppedByPerson([{ run_id: "r" }, { ...stop, by_itself: true }]), true, "nor does it matter who started the one they stopped");
  assert.equal(stoppedByPerson([{ ...stop, stop_category: "guardrail" }]), false, "the Host's own stop");
  assert.equal(stoppedByPerson([]), false);
});

test("a session's rounds in a row are counted from the person's last one", () => {
  const ran = (by_itself?: true) => ({ run_id: "r", ...(by_itself ? { by_itself } : {}) });
  assert.equal(roundsAlone([ran(), ran(true), {}, ran(true)]), 2, "one that never got a run is none");
  assert.equal(roundsAlone([ran(true), ran()]), 0);
  assert.equal(roundsAlone([]), 0);
  const told = { run_id: "r", telling: true as const };
  assert.deepEqual([roundsAlone([ran(), ran(true), told, ran(true), told]), roundsAlone([ran(true), ran(), told])], [2, 0], "RRC-01 RRC-02 one that only told the person something neither counts nor begins the count again");
  assert.equal(stoppedByPerson([{ run_id: "r", stop_intent: "stopped" }, told]), true, "nor does it take back their stop");
});

/** An Agent Host as the hub sees it: which runtimes are registered, and the one starter each serves. */
function fakeHost() {
  const runtimes: string[] = [], served: AgentContinuationStarter[] = [], back: Array<{ plugin_id: string; install_id: string }> = [];
  const host: ContinuationStartHost = {
    descriptors: () => runtimes.map(runtime_id => ({ runtime_id })),
    adapter: (id: string) => { if (!runtimes.includes(id)) throw new Error(`no runtime ${id}`); return { collaboration: { serveStarts: (starter: AgentContinuationStarter) => { served.push(starter); return () => {}; }, ownerRuns: (owner: { plugin_id: string; install_id: string }) => { back.push(owner); } } }; },
  };
  return { host, runtimes, served, back, ask: (request: AgentContinuationStartRequest) => served.at(-1)!(request) };
}
const request = (owner: { plugin_id: string; install_id: string }, project_id = "p"): AgentContinuationStartRequest => ({ runtime_id: "prologue", project_id, session_id: "s1", owner,
  request_key: "k1", wait_id: "w1", taskboard_id: "g1", node_id: "n1", rounds_alone: 0 });

test("PWA-155 the Home serves its starter once the runtime is there, however many times it is asked for", () => {
  const { host, runtimes, served } = fakeHost();
  const hub = agentContinuationStarts(host);
  assert.equal(served.length, 0, "no runtime yet: nothing served, nothing thrown (a project's plugins still start)");
  runtimes.push("prologue");
  assert.equal(agentContinuationStarts(host), hub, "one hub per Agent Host");
  assert.equal(served.length, 1, "served as soon as the runtime registered");
  agentContinuationStarts(host);
  assert.equal(served.length, 1, "and only once");
});

test("S-continuation-start an owner's own start hears only its own sessions, any other session goes to its plugin, and what shows one that was refused is told (PWA-155)", async () => {
  const { host, runtimes, back, ask } = fakeHost();
  runtimes.push("prologue");
  const hub = agentContinuationStarts(host);
  const assistant = { plugin_id: ASSISTANT_PLUGIN_ID, install_id: "assistant" };
  assert.deepEqual(await ask(request(assistant, "assistant-personal")), { later: { code: "agent.continuation_owner_not_running" } });
  const own: AgentContinuationStartRequest[] = [], plugins: AgentContinuationStartRequest[] = [], held: string[] = [];
  let answer: AgentContinuationStartAnswer = { later: { code: "plugin" } };
  hub.servePlugins(async heard => { plugins.push(heard); return answer; }, heard => held.push(heard.session_id));
  hub.serve(assistant, async heard => { own.push(heard); return { run: { run_id: "r1", session_id: "s1" } } satisfies AgentContinuationStartAnswer; });
  assert.deepEqual(back, [assistant], "what was put off while nobody started this owner's sessions is asked for again, in every project");
  assert.deepEqual(await ask(request(assistant, "assistant-personal")), { run: { run_id: "r1", session_id: "s1" } });
  // The same plugin under another installation, and another plugin, are not this owner: its start is never asked for them.
  await ask(request({ ...assistant, install_id: "other-install" }, "assistant-personal"));
  assert.deepEqual(await ask(request(PLUGIN)), { later: { code: "plugin" } });
  assert.deepEqual([own.length, plugins.length], [1, 2]);
  await settled(); assert.deepEqual(held, [], "one that only waits is shown as it was");
  answer = { refused: { code: "agent.auto_round_cap" } };
  assert.deepEqual(await ask(request(PLUGIN)), answer);
  await settled(); assert.deepEqual(held, ["s1"]);
  answer = { later: { code: "plugin" } };
  // One that starts its own rounds, the Assistant and the Studio, is no different: what it refuses, or cannot do for good, waits for the person and is told; what the Host broke on is asked for again.
  let own_start = async (): Promise<AgentContinuationStartAnswer> => answer;
  const studio = { plugin_id: "studio", install_id: "draft" }; hub.serve(studio, () => own_start());
  const withdraw = hub.serve(assistant, () => own_start());
  for (const owner of [assistant, studio]) for (const [start, comes, tells] of [
    [async () => ({ refused: { code: "agent.auto_round_cap" } }), { refused: { code: "agent.auto_round_cap" } }, true],
    [async () => { throw new ActionError("actions.model_required", "No model", { text_key: "common.error.model-required" }); }, { refused: { code: "actions.model_required", text_key: "common.error.model-required" } }, true],
    [async () => { throw new ActionError("actions.host_closed", "Closed", { text_key: "common.error.unavailable" }); }, { later: { code: "actions.host_closed" } }, false],
  ] as Array<[typeof own_start, AgentContinuationStartAnswer, boolean]>) {
    own_start = start; held.length = 0;
    assert.deepEqual(await ask(request(owner)), comes);
    await settled(); assert.deepEqual(held, tells ? ["s1"] : []);
  }
  own_start = async () => { throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" }); };
  for (const owner of [assistant, studio]) await assert.rejects(async () => ask(request(owner)), /locked/u);
  withdraw();
  assert.deepEqual(await ask(request(assistant, "assistant-personal")), { later: { code: "plugin" } }, "withdrawn, the owner starts nothing");
});
