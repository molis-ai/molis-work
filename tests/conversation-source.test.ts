import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
/** A plugin's own conversation on its own page (`createAgentConversationSource`): one call over the page's client, with nothing written by the plugin. */
import assert from "node:assert/strict";
import test from "node:test";
import { agentHostCapabilities, type AgentRunView, type AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentCollaborationActions } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentConversationActions } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { agentInputActions } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { createAgentConversationSource, type AgentConversationSourcePorts, type SubtaskActionOutcome } from "@molis-ai/molis-work-plugin-sdk/subtask-conversation";
import { runStateText, renderSubtaskConversation, type MwSubtaskConversationView } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MwSubtaskContent } from "../packages/plugin-sdk/dist/ui/boards.js";

installHostUiText();

const CALLS = {
  session: agentHostCapabilities.readSession.capability_id,
  round: agentHostCapabilities.readRun.capability_id,
  control: agentHostCapabilities.controlRun.capability_id,
  waits: agentCollaborationActions.read.capability_id,
  wait: agentCollaborationActions.control.capability_id,
  send: agentInputActions.send.capability_id,
  part: agentHostCapabilities.commandSubagent.capability_id,
  sent: agentHostCapabilities.checkSubagentRequest.capability_id,
  undo: agentConversationActions.undo.capability_id,
} as const;

const ref = (n: number) => ({ session_id: "s", run_id: `r${n}` });
const words = (n: number, text: string) => ({ ref: { session_id: "s", input_id: `i${n}`, run_id: `r${n}` }, text, written_by: "person", occurred_at: "2026-12-24T00:00:00.000Z" });
const round = (n: number, phase: AgentRunView["phase"], turns: Array<[string, string, object?]>, more: object = {}) => ({ ref: ref(n), phase, awaiting_input: [], activity: [], frozen: { role_id: "maker", action_gateway: true, directory: { canonical_path: "/work", realpath_verified: true } },
  turns: turns.map(([kind, text, extra], at) => ({ turn_id: `t${at}`, kind, text, at: null, ...extra })), ...more }) as unknown as AgentRunView;

/** A conversation as the platform has it: `rounds`, what it is asked, and the stream of the round that is on. */
function fixture(rounds: AgentRunView[], more: Partial<AgentConversationSourcePorts> = {}, session: Partial<AgentSessionView> = {}, waits: object[] = []) {
  const storage = new Map<string, string>(), calls: Array<[string, any]> = [], reads = new Set<string>(), followed: Array<{ run: string; receive(view: AgentRunView): void; done(): void; left: boolean }> = [];
  const refreshers = new Set<(event: never) => unknown>();
  let refuse: unknown;
  const source = createAgentConversationSource({
    drafts: { compareAndSwap: async (key: string, expected: string | null, value: string | null) => { if ((storage.get(key) ?? null) !== expected) return false; if (value === null) storage.delete(key); else storage.set(key, value); return true; }, read: async (key: string) => storage.get(key) ?? null, write: async () => {} } as never,
    labels: {} as never, text: key => key, ...more,
    host: { onRefresh: handler => { refreshers.add(handler); return () => { refreshers.delete(handler); }; }, runs: { follow: (_session, run, receive, done) => { const one = { run: run.run_id, receive, done: () => done?.(true), left: false }; followed.push(one); return () => { one.left = true; }; } },
      invokeAction: async (reference, input, options) => {
        calls.push([reference.capability_id, input]);
        if (options?.readOnly) reads.add(reference.capability_id);
        if (refuse) throw refuse;
        switch (reference.capability_id) {
          case CALLS.session: return { session: { runtime_id: "prologue", session_id: "s" }, title: "March", runs: rounds.map(one => one.ref), latest_run: rounds.at(-1) ?? null, ...session } as never;
          case CALLS.round: return rounds.find(one => one.ref.run_id === (input as [unknown, { run_id: string }])[1].run_id) as never;
          case CALLS.send: return { input_id: "sent", replayed: false, delivered: "run" } as never;
          case CALLS.waits: return { sessions: waits } as never;
          case CALLS.part: return { state: "applied", run: ref(1) } as never;
          case CALLS.sent: return { state: "applied", run: ref(1) } as never;
          default: return undefined as never;
        }
      } } });
  const view = async (): Promise<MwSubtaskConversationView> => { const result = await source.read("s", new AbortController().signal); assert.equal(result.state, "available"); return (result as { view: MwSubtaskConversationView }).view; };
  return { source, calls, reads, followed, refreshers, refresh() { for (const one of refreshers) one(undefined as never); }, view, rounds, refuse(error: unknown) { refuse = error; }, asked: (id: string) => calls.filter(([one]) => one === id).length };
}

/** What a message says: a person's words are kept as they are, an AI's are drawn. */
const said = (content: MwSubtaskContent) => "text" in content ? content.text : content.html.replace(/<[^>]+>/gu, "");

test("the page checks a lost part answer through the platform's checkSubagentRequest action", async () => {
  const seen: AgentPendingQuestion[] = [], details: AgentConversationSourcePorts["details"] = (_id, one) => { seen.splice(0, seen.length, ...one.awaiting_input); return []; };
  const part = { question: { pending_id: "ask-1", pending_revision: 2, kind: "clarification", prompt: "a asks", options: [], allows_free_text: true }, parent_run: ref(1), subagent_id: "a", child_run: { session_id: "a", run_id: "p1" } };
  const f = fixture([round(1, "completed", [["assistant", "Handed over."]])], { details }, {}, [{ session_id: "s", ...wait(1), asks: [part] }]);
  const view = await f.view(), { signal } = new AbortController();
  f.refuse(Object.assign(new Error("offline"), { status: 0 }));
  assert.equal((await f.source.act(view, { id: "answer", label: "", ref: JSON.stringify({ pending_id: seen[0]!.pending_id, pending_revision: 2, text: "March" }) }, "lost-1", signal)).state, "unknown");
  f.calls.length = 0;
  f.refuse(undefined);
  assert.deepEqual(await f.source.check!("s", "lost-1", signal), { state: "applied" });
  assert.deepEqual(f.calls.filter(([id]) => id === CALLS.sent), [[CALLS.sent, [{ runtime_id: "prologue", session_id: "s" }, ref(1), "a", "lost-1"]]]);
  assert.equal(f.reads.has(CALLS.sent), true, "checking a lost part request is sent as a read");
});

test("what the AI changed there stands under the words with one press that takes it back, with nothing for the plugin to write; one that was taken back has none", async () => {
  const undo = { undo_id: "u1", title: "Todo · Create a to-do", what: "Buy paper", state: "available" as const }, step = { call_id: "c", name: "change-reversible", target: "", state: "completed", summary: "", at: null };
  const f = fixture([round(1, "completed", [["assistant", "Noted."]], { activity: [{ ...step, undos: [undo] }] }), round(2, "completed", [["assistant", "Anything else?"]])]);
  const undos = (view: MwSubtaskConversationView) => (view.details ?? []).filter(({ id }) => id.startsWith("undo:")), view = await f.view(), [detail] = undos(view);
  assert.ok(said(detail!.content).includes("Todo · Create a to-do") && said(detail!.content).includes("Buy paper"));
  f.rounds[0] = { ...f.rounds[0]!, activity: [{ ...step, undos: [{ ...undo, state: "undone" }] }] } as unknown as AgentRunView;
  assert.deepEqual(await f.source.act(view, detail!.actions![0]!, "q1", new AbortController().signal), { state: "applied" });
  assert.deepEqual(f.calls.flatMap(([id, input]) => id === agentConversationActions.undo.capability_id ? [input] : []), [{ session: { runtime_id: "prologue", session_id: "s" }, run: ref(1), undo_id: "u1" }]);
  assert.deepEqual(undos(await f.view()).map(({ actions }) => actions), [undefined]);
  assert.deepEqual([...f.reads].sort(), [CALLS.session, CALLS.round, CALLS.waits].filter(call => f.asked(call)).sort(), "only what reads is sent as a read; taking back is not");
});

test("a conversation of the plugin's own reads as one run of messages, says each of the person's words once, and has nothing above it to go back to", async () => {
  const f = fixture([round(1, "completed", [["user", "Assembled for the model: check March."], ["assistant", "March is right."]], { original_input: words(1, "Check March.") }),
    round(2, "completed", [["user", "{\"event\":\"wait\"}"], ["assistant", "April too."]], { original_input: words(1, "Check March."), frozen: { role_id: "maker", continued_from: ref(1) } }),
    round(3, "completed", [["user", "And May."], ["system", "hidden"], ["assistant", "May too."]])]);
  const view = await f.view(), labels = { back: "back", close: "close" } as never;
  assert.deepEqual(view.messages.map(one => [one.role, said(one.content)]), [["user", "Check March."], ["assistant", "March is right."], ["assistant", "April too."], ["notice", "And May."], ["assistant", "May too."]], "whose words opened the last one nobody says, so they are not shown as the person's");
  assert.deepEqual([view.title, view.parent, view.summary, view.running, view.inputUnavailable], ["March", undefined, undefined, false, "unavailable"], "a page with no way of starting a round of its own only shows it");
  assert.doesNotMatch(renderSubtaskConversation({ view, labels }), /data-subtask-back/u);
  assert.match(renderSubtaskConversation({ view: { ...view, parent: { target: "p", title: "Report" } }, labels }), /data-subtask-back/u);
});

test("the round that is on is followed and not asked for again at each word, what ended is read once, and the next one is found when it ends", async () => {
  const f = fixture([round(1, "completed", [["assistant", "First."]]), round(2, "running", [["assistant", "Sec"]])]), life = new AbortController();
  let changed = 0;
  const leave = await f.source.subscribe!("s", () => { changed++; }, life.signal);
  assert.equal((await f.view()).running, true);
  assert.deepEqual(f.followed.map(one => one.run), ["r2"]);
  const before = f.calls.length;
  f.followed[0]!.receive(round(2, "running", [["assistant", "Second."]]));
  assert.deepEqual((await f.view()).messages.map(one => said(one.content)), ["First.", "Second."]);
  assert.deepEqual([changed, f.calls.length], [1, before], "from the stream alone");
  f.rounds.splice(1, 1, round(2, "completed", [["assistant", "Second."]]), round(3, "awaiting-input", [["assistant", "Which month?"]]));
  f.followed[0]!.done();
  assert.deepEqual([(await f.view()).status.state, changed], ["answer", 2]);
  assert.deepEqual([f.followed.map(one => [one.run, one.left]), f.asked(CALLS.round)], [[["r2", true], ["r3", false]], 2]);
  leave();
  assert.equal(f.followed[1]!.left, true, "nothing is followed once it is off the page");
});

test("a question the stream only announces is read whole for the page to show, once however often the round is heard of", async () => {
  const shown: unknown[] = [], question = { pending_id: "p", pending_revision: 1, prompt: "Which month?" }, whole = { ...question, options: [{ value: "0", label: "March" }] };
  const f = fixture([round(1, "running", [["assistant", "Let me ask."]])], { details: (_id, latest) => { shown.push(latest.awaiting_input); return []; } }), life = new AbortController();
  await f.source.subscribe!("s", () => {}, life.signal);
  await f.view();
  f.rounds.splice(0, 1, round(1, "awaiting-input", [["assistant", "Let me ask."]], { awaiting_input: [whole] }));
  for (const text of ["Let me ask.", "Let me ask you."]) {
    f.followed[0]!.receive(round(1, "awaiting-input", [["assistant", text]], { awaiting_input: [{ ...question, options: [], answerable: false, unavailable_code: "loading" }] }));
    assert.deepEqual((await f.view()).messages.map(one => said(one.content)), [text]);
  }
  assert.deepEqual([shown, f.asked(CALLS.round)], [[[], [whole], [whole]], 1]);
  life.abort();
});

test("a question that is not there whole yet is read again until it is, and reads at once share one", async () => {
  const question = { pending_id: "p", pending_revision: 1, prompt: "Which month?" }, whole = { ...question, options: [{ value: "0", label: "March" }] }, shown: unknown[] = [];
  const f = fixture([round(1, "running", [["assistant", "Let me ask."]])], { details: (_id, latest) => { shown.push(latest.awaiting_input); return []; } }), life = new AbortController();
  await f.source.subscribe!("s", () => {}, life.signal);
  await f.view();
  f.followed[0]!.receive(round(1, "awaiting-input", [["assistant", "Let me ask."]], { awaiting_input: [{ ...question, options: [], answerable: false, unavailable_code: "loading" }] }));
  for (const [kept, times] of [[[], 1], [[{ ...question, options: [], unavailable_code: "loading" }], 2], [[whole], 3], [[whole], 3]] as const) {
    f.rounds.splice(0, 1, round(1, "awaiting-input", [["assistant", "Let me ask."]], { awaiting_input: kept }));
    shown.length = 0;
    await Promise.all([f.view(), f.view(), f.view()]);
    assert.deepEqual([shown, f.asked(CALLS.round)], [[kept, kept, kept], times]);
  }
  life.abort();
});

test("a question whose read failed is read again the next time", async () => {
  const question = { pending_id: "p", pending_revision: 1, prompt: "Which month?" }, whole = { ...question, options: [{ value: "0", label: "March" }] }, shown: unknown[] = [];
  const f = fixture([round(1, "running", [["assistant", "Let me ask."]])], { details: (_id, latest) => { shown.push(latest.awaiting_input); return []; } }), life = new AbortController();
  await f.source.subscribe!("s", () => {}, life.signal);
  await f.view();
  f.followed[0]!.receive(round(1, "awaiting-input", [["assistant", "Let me ask."]], { awaiting_input: [{ ...question, options: [], answerable: false, unavailable_code: "loading" }] }));
  f.rounds.splice(0, 1, round(1, "awaiting-input", [["assistant", "Let me ask."]], { awaiting_input: [whole] }));
  shown.length = 0;
  f.refuse(Object.assign(new Error("Not now"), { status: 503 }));
  await assert.rejects(f.view(), { message: "Not now" });
  f.refuse(undefined);
  await f.view();
  assert.deepEqual([shown, f.asked(CALLS.round)], [[[whole]], 2]);
  life.abort();
});

test("it is added to, answered and stopped where it runs, and gone on with in the person's words only by the page's own way", async () => {
  const signal = new AbortController().signal, started: unknown[] = [], on = fixture([round(1, "awaiting-input", [["assistant", "Which month?"]])], { start: async (...given) => { started.push(given); } });
  const act = async (f: typeof on, id: string, ref: string): Promise<SubtaskActionOutcome> => { const view = await f.view(); return f.source.act(view, { id, ref, label: id }, "q1", signal); };
  assert.deepEqual(await act(on, "answer", JSON.stringify({ pending_id: "p", pending_revision: 2, text: "March" })), { state: "applied" });
  assert.deepEqual(on.calls.filter(([id]) => id === CALLS.control).map(([, input]) => input), [[{ runtime_id: "prologue", session_id: "s" }, ref(1), { kind: "answer", pending_id: "p", pending_revision: 2, text: "March" }]]);
  assert.deepEqual(await act(on, "stop", "x"), { state: "applied" });
  assert.deepEqual(await on.source.composer(await on.view()).submit!({ request_id: "q2", text: "Only the table." } as never, signal, () => {}), { state: "sent" });
  assert.deepEqual(on.calls.find(([id]) => id === CALLS.send)![1], { runtime_id: "prologue", session_id: "s", run_id: "r1", text: "Only the table.", key: "q2", require_running: true });
  const over = fixture([round(1, "completed", [["assistant", "Done."]])], { start: async (...given) => { started.push(given.slice(0, 2)); } });
  assert.equal((await over.view()).inputUnavailable, undefined);
  await over.source.composer(await over.view()).submit!({ request_id: "q3", text: "And April." } as never, signal, () => {});
  assert.deepEqual(started.map(given => { const [session, { request_id, text }] = given as [string, { request_id: string; text: string }]; return [session, request_id, text]; }), [["s", "q3", "And April."]]);
  assert.equal(over.asked(agentHostCapabilities.startRun.capability_id), 0, "the person's words never go as the plugin's");
  // Refused is said, with why; only an answer that was lost is unknown.
  const refused = fixture([round(1, "running", [["assistant", "Working."]])]);
  const view = await refused.view();
  refused.refuse(Object.assign(new Error("Not now."), { status: 409 }));
  assert.deepEqual(await refused.source.act(view, { id: "stop", ref: "x", label: "stop" }, "q4", signal), { state: "not-applied", reason: "Not now." });
  refused.refuse(Object.assign(new Error("offline"), { status: 0 }));
  assert.equal((await refused.source.act(view, { id: "stop", ref: "x", label: "stop" }, "q5", signal)).state, "unknown");
});

test("a question kept over a restart is answered, and the platform has the next round take the answer up", async () => {
  const f = fixture([round(1, "awaiting-input", [["assistant", "Which month?"]])], {}, { queued_inputs: [{ input_id: "queued", text: "March", source: "person", key: "answer.p", left_by: { run_id: "r1", applied: false } }] });
  assert.deepEqual(await f.source.act(await f.view(), { id: "answer", ref: JSON.stringify({ pending_id: "p", pending_revision: 1, text: "March" }), label: "answer" }, "q1", new AbortController().signal), { state: "applied" });
  assert.deepEqual(f.calls.filter(([id]) => id === CALLS.control).map(([, input]) => input[2]), [{ kind: "answer", pending_id: "p", pending_revision: 1, text: "March" }, { kind: "take-up", pending_id: "p" }], "the page answers, and the platform begins the round that takes it up");
  assert.equal(f.asked(agentHostCapabilities.startRun.capability_id), 0);
  // One that was kept and that nobody had taken up can be taken up later.
  const left = fixture([round(1, "awaiting-input", [["assistant", "Which month?"]])], { start: async () => {} }, { queued_inputs: [{ input_id: "queued", text: "March", source: "person", key: "answer.p", left_by: { run_id: "r1", applied: false } }] }), view = await left.view();
  assert.deepEqual(view.actions?.map(one => one.id), ["resume-answer"]);
  assert.deepEqual(await left.source.act(view, view.actions![0]!, "q2", new AbortController().signal), { state: "applied" });
  assert.deepEqual(left.calls.filter(([id]) => id === CALLS.control).map(([, input]) => input[2]), [{ kind: "take-up", pending_id: "p" }]);
});

/** A wait of the conversation's after round `n`. */
const wait = (n: number, more: object = {}) => ({ wait: { wait_id: `w${n}`, session_id: "s", run_id: `r${n}`, by: "agent", state: "waiting", ...more } });

test("between its rounds a conversation says what it waits for, and is stopped from going on by itself", async () => {
  const labels = { back: "back", close: "close" } as never, over = [round(1, "completed", [["assistant", "Waiting for the command."]])], signal = new AbortController().signal;
  const waits = fixture(over, {}, {}, [{ session_id: "s", ...wait(1), waits: [wait(1), wait(2)] }]), view = await waits.view();
  assert.deepEqual([view.status, view.running, view.actions?.map(one => one.id)], [{ state: "waiting", label: runStateText("waiting") }, false, ["stop"]]);
  assert.match(renderSubtaskConversation({ view, labels }), new RegExp(runStateText("waiting"), "u"));
  assert.deepEqual(await waits.source.act(view, { id: "stop", ref: "x", label: "stop" }, "q1", signal), { state: "applied" });
  assert.deepEqual(waits.calls.filter(([id]) => id === CALLS.wait).map(([, input]) => input), ["w1", "w2"].map(wait_id => ({ runtime_id: "prologue", kind: "cancel-wait", wait_id })));
  assert.equal(waits.asked(CALLS.control), 0, "no round is on");
  const held = await fixture(over, {}, {}, [{ session_id: "s", ...wait(1, { state: "settled" }), continuation: { state: "eligible", auto: true, reason: { code: "agent.auto_round_cap" } } }]).view();
  assert.deepEqual([held.status, held.actions?.map(one => one.id)], [{ state: "answer", label: runStateText("held") }, ["stop"]]);
  // A round the person queued there is theirs, and one that waits for nothing has ended.
  for (const sessions of [[{ session_id: "s", ...wait(1, { by: "app" }) }], []]) assert.deepEqual([(await fixture(over, {}, {}, sessions).view()).status], [{ state: "round-ended", label: runStateText("completed") }]);
});

test("what works for a conversation and waits for the person's approval is said of the conversation, with a place for the card, between its rounds and during one", async () => {
  const told: boolean[] = [], details: AgentConversationSourcePorts["details"] = (_id, _round, { approval }) => { told.push(approval); return approval ? [{ id: "approvals", content: { text: "" } }] : []; };
  const stands: object[] = [{ session_id: "s", ...wait(1), asks_approval: true }], f = fixture([round(1, "completed", [["assistant", "Handed over."]])], { details }, {}, stands), life = new AbortController();
  let changed = 0;
  await f.source.subscribe!("s", () => { changed++; }, life.signal);
  const asks = await f.view();
  assert.deepEqual([asks.status, asks.details!.map(one => one.id), asks.actions?.map(one => one.id)], [{ state: "approval", label: runStateText("awaiting-review") }, ["approvals"], ["stop"]]);
  // It was answered elsewhere, and the conversation went on: the platform tells the page.
  stands[0] = { session_id: "s" };
  f.rounds.push(round(2, "running", [["assistant", "Go"]]));
  f.refresh();
  assert.equal(changed, 1);
  const on = await f.view(), before = f.asked(CALLS.waits);
  assert.deepEqual([on.status.state, on.details, f.followed.map(one => one.run)], ["running", [], ["r2"]]);
  // A sub-task of the round that is on: the words that come meanwhile ask for nothing again.
  stands[0] = { session_id: "s", asks_approval: true };
  f.followed[0]!.receive(round(2, "running", [["assistant", "Going"]]));
  assert.deepEqual([(await f.view()).status.state, f.asked(CALLS.waits)], ["running", before]);
  f.refresh();
  assert.deepEqual([(await f.view()).status, told.at(-1), f.asked(CALLS.waits)], [{ state: "approval", label: runStateText("awaiting-review") }, true, before + 1]);
  // Its own question comes first.
  f.followed[0]!.receive(round(2, "awaiting-input", [["assistant", "Which one?"]]));
  assert.equal((await f.view()).status.state, "answer");
  life.abort();
  assert.equal(f.refreshers.size, 0);
});

test("what its parts leave to the person is asked among the round's own questions, and each answer goes to the part that asks", async () => {
  const seen: AgentPendingQuestion[] = [], details: AgentConversationSourcePorts["details"] = (_id, one) => { seen.splice(0, seen.length, ...one.awaiting_input); return []; };
  const part = (id: string) => ({ question: { pending_id: "ask-1", pending_revision: 2, kind: "clarification", prompt: `${id} asks`, options: [], allows_free_text: true }, parent_run: ref(1), subagent_id: id, child_run: { session_id: id, run_id: "p1" } });
  const f = fixture([round(1, "completed", [["assistant", "Handed over."]])], { details }, {}, [{ session_id: "s", ...wait(1), asks_approval: true, asks: [part("a"), part("b")] }]), view = await f.view(), { signal } = new AbortController();
  assert.deepEqual([view.status, seen.map(one => one.prompt), new Set(seen.map(one => one.pending_id)).size], [{ state: "answer", label: runStateText("awaiting-input") }, ["a asks", "b asks"], 2], "a question before an approval, and two that are called the same are told apart");
  assert.deepEqual(await f.source.act(view, { id: "answer", label: "", ref: JSON.stringify({ pending_id: seen[1]!.pending_id, pending_revision: 2, text: "March" }) }, "a1", signal), { state: "applied" });
  assert.deepEqual(f.calls.filter(([id]) => [CALLS.part, CALLS.control].includes(id as never)), [[CALLS.part, [{ runtime_id: "prologue", session_id: "s" }, ref(1), "b",
    { kind: "answer", request_id: "a1", child_run: { session_id: "b", run_id: "p1" }, pending_id: "ask-1", pending_revision: 2, text: "March" }]]]);
});

test("a new conversation is begun on its page in the person's words, where the page can begin one", async () => {
  const started: unknown[] = [], f = fixture([], { start: async (...given) => { started.push([given[0], given[1].text, given[2]]); } }), view = await f.view();
  assert.deepEqual([view.status, view.running, view.inputUnavailable, view.messages], [{ state: "idle", label: runStateText("idle") }, false, undefined, []]);
  assert.deepEqual(await f.source.composer(view).submit!({ request_id: "q1", text: "Check March." } as never, new AbortController().signal, () => {}), { state: "sent" });
  assert.deepEqual(started, [["s", "Check March.", null]]);
  assert.equal((await fixture([]).view()).inputUnavailable, "unavailable");
});
