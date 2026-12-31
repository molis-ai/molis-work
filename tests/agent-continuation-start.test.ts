import assert from "node:assert/strict";
import test from "node:test";
import { AGENT_ROUNDS_ALONE, type AgentContinuationStartAnswer, type AgentContinuationStartRequest, type AgentContinuationStarter } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { agentContinuationStarts, type ContinuationStartHost } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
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
/**
 * The runtime as far as the Host tells it that something changed: it keeps what was put off or held, and asks for all of the session's once
 * more. When it asks again by the clock is its own and has its tests there.
 */
function runtimeOf(starts: ReturnType<typeof createContinuationStarts>, ready: () => readonly ReturnType<typeof due>[]) {
  const host = createCollaborationHost(checks, starts), told: string[] = [];
  starts.bind({ waits: { askAgain: async (session: string) => { told.push(session); for (const one of ready()) if (one.session_id === session) await host.startContinuation!(asked(session, one.request_key)); } } } as never);
  return { host, told };
}
const settled = async () => { for (let turn = 0; turn < 10; turn++) await new Promise(resolve => setImmediate(resolve)); };

test("S-continuation-start what the person gave up as they stopped the round that was to take it up starts nothing, whoever asks for it; what the runtime merged into it is asked about by itself", async () => {
  const starts = createContinuationStarts(async () => OWNER, async () => ({ alone: 0, stopped: true, let_go: ["w1"] }), async () => true), { host } = runtimeOf(starts, () => []), heard: string[] = [];
  starts.reads(() => [], known({ subtasks: () => true }));
  starts.serve(async request => { heard.push(request.wait_id); return { run: { run_id: "r1", session_id: "s1" } }; });
  const other = asked("s1", "k2") as { continuation: { wait: { ref: { id: string } } } };
  other.continuation.wait.ref.id = "w2";
  assert.deepEqual(await host.startContinuation!(asked()), { later: { code: "agent.queue_given_up" } });
  assert.deepEqual(await host.startContinuation!({ ...asked() as object, coalesced: [other] } as never), { later: { code: "agent.queue_given_up", again: true } });
  assert.deepEqual(heard, []);
  assert.deepEqual(await host.startContinuation!(other as never), { run: { kind: "run", id: "r1", revision: 1 } });
  assert.deepEqual(heard, ["w2"], "what sub-tasks bring otherwise still goes on after a stop");
});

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
  assert.deepEqual(await host.startContinuation!(asked()), { later: { code: "agent.storage_busy", again: true } }, "nothing in the session tells when that is over");
  assert.equal(starts.starting.size, 0);
  unavailable = false;
  // A session nobody owns on the record is refused before any starter is asked.
  assert.deepEqual(await host.startContinuation!(asked("gone", "k0")), { held: { code: "agent.continuation_unknown" } });
  assert.equal(heard.length, 0, "the starter was not asked for a session the index does not know");
  assert.deepEqual(await host.startContinuation!(asked()), { run: { kind: "run", id: "r9", revision: 1 } });
  assert.deepEqual(heard, [{ runtime_id: "prologue", project_id: "p", session_id: "s1", owner: { plugin_id: OWNER.plugin_id, install_id: OWNER.install_id },
    request_key: "k1", wait_id: "w1", taskboard_id: "g1", node_id: "n1", rounds_alone: 3 }], "the owner comes from the session index");
  assert.equal(during, true, "while the Host starts it, the next round of that session binds to the continuation");
  assert.equal(starts.starting.has("k1"), false, "and once answered it is no longer marked");
  // The runtime's own word for a refusal would close the continuation: it holds it for the person instead, and keeps why, the code cut to its 64 characters.
  starts.serve(async () => ({ refused: { code: "x".repeat(100) } }));
  assert.deepEqual(await host.startContinuation!(asked()), { held: { code: "x".repeat(64) } });
  installHostUiText();
  starts.serve(async () => ({ refused: { code: "actions.model_required", text_key: "common.error.model-required" } }));
  assert.deepEqual(await host.startContinuation!(asked()), { held: { code: "actions.model_required" } });
  assert.deepEqual([runWithLocale("zh", () => starts.wordsOf("k1")), runWithLocale("en", () => starts.wordsOf("k1"))].map(words => typeof words), ["string", "string"], "its words are read where it is shown, in the reader's language");
  // A round this session never had is no round: the runtime would let go of the wait on that word alone.
  starts.serve(async request => ({ run: { run_id: "never-was", session_id: request.session_id } }));
  assert.deepEqual(await host.startContinuation!(asked()), { held: { code: "agent.continuation_failed" } });
  withdraw(); starts.close();
});

test("S-continuation-start one put off, or waiting for the rest of what its round sent off, is asked for again by the runtime once there is something new to go on from; taken together with one that is ready, it goes along", async () => {
  const starts = createContinuationStarts(async () => OWNER, standing, async () => true), open = new Map([["k1", due()], ["k9", due("s9", "k9")]]), heard: string[] = [];
  let gathers: readonly string[] = ["k1"];
  const ready = () => [...open.values()].filter(one => !gathers.includes(one.request_key));
  const { host, told } = runtimeOf(starts, ready);
  starts.serve(async request => { heard.push(request.request_key); return { run: { run_id: "r1", session_id: "s1" } }; });
  starts.reads(session => ready().filter(one => session === undefined || one.session_id === session), known({ gathering: next => gathers.includes(next.request_key) }));
  assert.deepEqual([await host.startContinuation!(asked()), heard], [{ later: { code: "agent.gathering" } }, []], "nobody is asked about it, and no clock runs");
  await host.startContinuation!({ ...(asked() as object), coalesced: [asked("s1", "k2")] } as never);
  assert.deepEqual(heard, ["k1"]);
  heard.length = told.length = 0; gathers = [];
  starts.again(due()); await settled();
  assert.deepEqual([told, heard], [["s1"], ["k1"]], "its session alone, and once");
  starts.close();
});

test("S-continuation-start what waited for the starter or for its owner is asked for by the runtime once they are there, and never twice at once", async () => {
  const open = new Map([["k1", due()], ["k2", due("s2", "k2")]]), owners = new Map([["s1", OWNER], ["s2", { ...OWNER, install_id: "another" }]]);
  const starts = createContinuationStarts(async id => owners.get(id), standing, async () => true), { host, told } = runtimeOf(starts, () => [...open.values()]);
  starts.reads(session => [...open.values()].filter(one => session === undefined || one.session_id === session), known());
  const heard: string[] = [], release = Promise.withResolvers<void>();
  let answer: AgentContinuationStartAnswer = { later: { code: "agent.continuation_owner_not_running" } };
  starts.serve(async request => { heard.push(request.request_key); await release.promise; if ("run" in answer) open.delete(request.request_key); return answer; });
  await settled();
  assert.deepEqual(heard, ["k1"], "the next session waits its turn");
  // Asked for the same one meanwhile: it is answered after, and a round already being started binds to its claim.
  const claimed = host.startContinuation!(asked());
  await settled();
  assert.equal(starts.starting.has("k1"), true);
  assert.deepEqual(heard, ["k1"]);
  release.resolve(); await claimed; await settled();
  assert.deepEqual(heard.sort(), ["k1", "k1", "k2"]);
  heard.length = told.length = 0; answer = { run: { run_id: "r1", session_id: "s1" } };
  starts.ownerRuns(OWNER); await settled();
  assert.deepEqual([told, heard], [["s1"], ["k1"]], "only the sessions of the installation that came back");
  starts.ownerRuns(OWNER); await settled();
  assert.deepEqual(heard, ["k1"], "a session that went on is not asked for again");
  open.set("k3", due("s1", "k3")); heard.length = 0;
  starts.ownerRuns(PLUGIN, "s2"); await settled();
  assert.deepEqual(heard, [], "in one session: that one alone");
  starts.ownerRuns(PLUGIN); await settled();
  assert.deepEqual(heard, ["k3"], "in every project of the owner");
  starts.close();
});

test("S-continuation-start an owner that comes back while the runtime asks: the runtime is told, and looks at that one once more after the answer", async () => {
  const starts = createContinuationStarts(async () => OWNER, standing, async () => true), release = Promise.withResolvers<void>(), { host, told } = runtimeOf(starts, () => []);
  // It holds k1 while it asks, so that is not among what may go on now.
  starts.reads(() => [], known());
  starts.serve(async () => { await release.promise; return { later: { code: "agent.continuation_owner_not_running" } }; });
  const asking = host.startContinuation!(asked());
  await settled(); told.length = 0;
  starts.ownerRuns(OWNER); await settled();
  assert.deepEqual(told, ["s1"]);
  release.resolve(); assert.deepEqual(await asking, { later: { code: "agent.continuation_owner_not_running" } });
  starts.close();
});

test("S-continuation-start what can only be tried later is the runtime's to try again: the Host keeps no clock for it, whether the start says so, its record cannot be read or it breaks", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let how = "unreadable", asks = 0;
  const starts = createContinuationStarts(async () => { if (how === "unreadable") throw new Error("busy"); return OWNER; }, standing, async () => true), { host } = runtimeOf(starts, () => []);
  starts.reads(() => [due()], known());
  starts.serve(async () => { asks++; if (how === "breaks") throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" }); return { later: { code: "coding.session_busy", again: true } }; });
  for (const [next, code] of [["unreadable", "agent.storage_busy"], ["breaks", "agent.storage_busy"], ["busy", "coding.session_busy"]] as const) {
    how = next;
    assert.deepEqual(await host.startContinuation!(asked()), { later: { code, again: true } }, how);
  }
  t.mock.timers.tick(60_000); await settled();
  assert.equal(asks, 2);
  starts.close();
});

test("S-continuation-start one a round took up untold is asked for from here, longer apart each time, until a round has it, it is refused or the runtime closes", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const starts = createContinuationStarts(async () => OWNER, standing, async () => true), heard: string[] = [], answers: Array<AgentContinuationStartAnswer | "breaks"> = [], { told } = runtimeOf(starts, () => []);
  // Taken up already, so nothing on the board says it may go on.
  starts.reads(() => [], known({ state: () => "started" }));
  starts.serve(async ({ request_key, session_id }) => {
    heard.push(request_key); const answer = answers.shift() ?? { run: { run_id: "r1", session_id } };
    if (answer === "breaks") throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
    return answer;
  });
  const later = { later: { code: "assistant.send_in_progress", again: true as const } };
  answers.push("breaks", later);
  starts.again(due()); await settled();
  assert.deepEqual(told, [], "the runtime has it as taken up");
  t.mock.timers.tick(2_000); await settled();
  t.mock.timers.tick(2_000); await settled();
  assert.equal(heard.length, 2, "each pause is longer than the one before");
  t.mock.timers.tick(2_000); await settled();
  assert.equal(heard.length, 3, "broken, then busy, then started");
  t.mock.timers.tick(60_000); await settled();
  starts.ownerRuns(PLUGIN); await settled();
  assert.equal(heard.length, 3, "and no more once it went on");
  answers.push(later, { refused: { code: "coding.workspace_gone" } });
  starts.again(due()); await settled(); t.mock.timers.tick(2_000); await settled(); t.mock.timers.tick(60_000); await settled();
  assert.equal(heard.length, 5, "nor once it was refused");
  answers.push(later);
  starts.again(due()); await settled(); starts.close(); t.mock.timers.tick(60_000); await settled();
  assert.equal(heard.length, 6, "nor after the runtime closes");
});

test("S-continuation-start a round the person queued is theirs, however many went before it alone", async () => {
  const starts = createContinuationStarts(async () => OWNER, async () => ({ alone: AGENT_ROUNDS_ALONE, stopped: false }), async () => true), heard: number[] = [];
  const ready = [due("s1", "k1"), due("s2", "k2")]; runtimeOf(starts, () => ready);
  starts.reads(() => ready, known({ queued: next => next.request_key === "k2" }));
  starts.serve(async request => { heard.push(request.rounds_alone); return { run: { run_id: "r1", session_id: request.session_id } }; });
  await settled();
  assert.deepEqual(heard, [AGENT_ROUNDS_ALONE, 0]);
  starts.close();
});

test("S-continuation-start after the person stopped the latest round the start is told so, but not for what they queued, nor for what sub-tasks bring", async () => {
  const starts = createContinuationStarts(async () => OWNER, async () => ({ alone: 0, stopped: true }), async () => true), heard: Array<[string, true | undefined, true | undefined]> = [];
  const ready = [due("s1", "k1"), due("s2", "k2"), due("s3", "k3")]; runtimeOf(starts, () => ready);
  starts.reads(() => ready, known({ queued: next => next.request_key === "k2", subtasks: next => next.request_key === "k3" }));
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
