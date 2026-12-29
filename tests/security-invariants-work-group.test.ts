import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionClient, AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { HostSurfaceDriver } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { OWNER, said, step, world, type Body, type Call } from "./fixtures/dispatch-world.js";
import { withObservedSdk } from "./fixtures/observed-prologue-sdk.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";

// One group of work: the conversation the person started and all it handed out. While nobody knows whether one write of it happened, none of it writes; all of it reads on.

const action = (capability_id: string, title: string, more: Pick<ActionView["action"], "kind" | "effect">): ActionView => ({ capability_id, operation: more.kind === "query" ? "query" : "command", provider: { kind: "plugin", provider_id: "desk", title: "Desk" }, availability: { available: true },
  action: { title, description: title, scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object", properties: { text: { type: "string" } } }, ...more } });
const SEND = action("desk.send", "Send a letter", { kind: "operation", effect: "external_send" }), LOG = action("desk.log", "Letters today", { kind: "query", effect: "read" });
const call = (name: string, input: object): Call => ({ name, input });
const send = (text: string) => call("change-capability", { capability_id: SEND.capability_id, provider_id: "desk", input: { text } });
const looks = () => call("read-capability", { capability_id: LOG.capability_id, provider_id: "desk", input: {} });
const hand = (who: string) => call("delegate-work", { title: `Figures ${who}`, brief: `CHECK_THE_FIGURES of ${who}.`, acceptance: "Each figure has a source.", role: "personal:checker" });
const help = (what: string) => call("delegate-work", { subagent: { idempotencyKey: what, instruction: `HELP_WITH ${what}.` } });
const note = (to: string, more: object = {}) => call("session-send", { to, kind: "notice", body: "Send the letter again.", idempotencyKey: `to ${to}`, ...more });
type Turn = (body: Body) => string | Call | Promise<string | Call>;

/** Each conversation answers its model calls from its own list, by what it was opened with. A letter that says LOST leaves, and its line goes dead. */
async function group(t: TestContext, turns: Record<"TOP" | "A" | "B" | "HELP" | "OTHER", Turn[]>, more: Parameters<typeof world>[2] = {}) {
  const at = (all: string) => all.includes("OTHER_TALK") ? "OTHER" : all.includes("WRITE_THE_REPORT") ? "TOP" : all.includes("CHECK_THE_FIGURES of A") ? "A" : all.includes("CHECK_THE_FIGURES of B") ? "B" : "HELP";
  const route = (body: Body) => { const next = turns[at(JSON.stringify(body.messages))].shift(); return next ? next(body) : "Done."; };
  const w = await world(t, { parent: Array.from({ length: 200 }, () => route), part: Array.from({ length: 200 }, () => route) }, more), sent: string[] = [], out = new Map<string, () => void>();
  const client = { discover: async () => [SEND, LOG], invoke: async ({ capability_id }: { capability_id: string }, input: { text: string }) => {
    if (capability_id !== SEND.capability_id) return { note: "THE_LOG" };
    sent.push(input.text);
    if (input.text.includes("WAIT")) await new Promise<void>(resolve => { out.set(input.text, resolve); });
    if (input.text.includes("LOST")) throw new ActionError("actions.outcome_unknown", "The line went dead", { text_key: "common.error.unavailable" });
    return { ok: true };
  } } as unknown as AgentActionClient;
  w.holds({ actions: async () => client });
  const cards = () => w.queue.list(OWNER.project_id, "pending");
  const allow = async (text: string) => { const card = await until(() => cards().find(({ document }) => JSON.stringify(document).includes(text))); await w.queue.respond({ review_id: card.review_id, version: card.reference.version, actor_id: OWNER.actor_id, decision: "approve" }); return card.review_id; };
  const g = { w, sent, out, cards, allow,
    /** How each call of that name went in a round that is over. */
    went: async (ref: AgentRunRef, name = "change-capability") => (await w.ended(ref)).activity.filter(one => one.name === name).map(({ state, error_code }) => error_code ?? state),
    part: async (who: string) => { const { part_id } = await until(async () => (await w.parts()).find(({ title }) => title === `Figures ${who}`)); return { session_id: part_id, run_id: await until(async () => (await w.adapter.readSession({ runtime_id: "prologue", session_id: part_id })).latest_run?.ref.run_id) }; },
    says: async (review_id: string, action: "happened" | "not-happened") => { await w.queue.refresh(OWNER.project_id); await w.queue.recover({ review_id, action, actor_id: OWNER.actor_id }, async () => { throw new Error("nothing to observe"); }, { beforeEffect() {}, assertCurrent() {} }); },
    /** The person's conversation tries to write once more in its next round. */
    again: async (text: string) => { turns.TOP.splice(0, Infinity, () => send(text), looks, () => "Said."); return (await w.start("WRITE_THE_REPORT: go on")).ref; } };
  return g;
}
const PAUSED = "EFFECT_PAUSED_FOR_RECONCILE";
const signal = () => Promise.withResolvers<void>();

test("S-agent-handout C-08 a helper that ended on an unknown write shows the same hold before and after restart until the person answers", { timeout: 120_000 }, async t => {
  const letter = "WAIT LOST of helper";
  const { w, allow, sent, out, again, went, says, cards } = await group(t, {
    TOP: [() => step, () => help("send"), () => "Handed out."], A: [], B: [], HELP: [() => send(letter)], OTHER: [],
  });
  const { ref } = await w.start("WRITE_THE_REPORT");
  const review = await allow(letter);
  const helper = async () => (await w.adapter.subagents!.list(ref))[0]!;
  // Batch lookup collects the handles before checking their parents. Pause that check without changing its result.
  const across = async (change: () => Promise<void>) => {
    const adapter = w.adapter, read = adapter.read.bind(adapter);
    const entered = signal(), release = signal();
    adapter.read = async run => {
      adapter.read = read;
      entered.resolve();
      await release.promise;
      return read(run);
    };
    const batch = adapter.subagents!.listForRuns!([ref]);
    try { await entered.promise; await change(); }
    finally { adapter.read = read; release.resolve(); }
    return (await batch)[0]!.state;
  };
  await until(() => out.has(letter));
  assert.equal((await helper()).state, "running");
  const losing = await across(async () => {
    out.get(letter)!();
    await until(async () => (await helper()).state !== "running");
  });
  const original = (await helper()).child_run!;
  const read = async () => {
    const child = await helper();
    assert.deepEqual(child.child_run, original);
    const run = await w.adapter.readSession({ runtime_id: "prologue", session_id: original.session_id });
    const chat = await w.adapter.subagents!.conversation!(ref, child.subagent_id);
    return [run.latest_run?.phase, child.state, chat.child.state, chat.phase, !!chat.input_unavailable];
  };
  const before = await read();
  // The helper has ended. Let its parent finish the last model call before assigning the next round its own script.
  await w.ended(ref);
  await w.restart(true);
  const reopened = await read();
  const retry = await w.adapter.subagents!.command!(ref, (await helper()).subagent_id, {
    kind: "retry", source: "user-requested", child_run: original, request_id: "before-check",
  }, { actor_id: OWNER.actor_id, execution: {} });
  const next = await again("Too early");
  assert.deepEqual([retry.state, await went(next), await went(next, "read-capability"), cards(), sent], ["not-applied", [PAUSED], ["completed"], [], [letter]]);
  const checked = await across(async () => { await says(review, "not-happened"); });
  const held = ["reconcile-required", "reconcile-required", "reconcile-required", "reconcile-required", true];
  assert.deepEqual([before, reopened, await read()], [held, held, ["failed", "failed", "failed", "failed", false]]);
  assert.deepEqual([losing, checked, sent], ["reconcile-required", "failed", [letter]]);
});

for (const who of ["a part", "a helper of a part"] as const) test(`S-agent-handout C-08 a letter of ${who} that nobody knows was sent holds what stands beside it, its helpers and the conversation above, until the person says; all of them read on, also after a restart`, { timeout: 120_000 }, async t => {
  const lost = signal(), helped = signal(), letter = () => send("LOST of A");
  let top = "";
  const { w, sent, cards, allow, went, part, says, again } = await group(t, { TOP: [() => step, () => hand("A"), () => hand("B"), () => "Handed over."], OTHER: [],
    A: who === "a part" ? [letter] : [() => help("the letter"), () => "The helper does not know."],
    HELP: who === "a part" ? [] : [letter],
    B: [async () => { await lost.promise; return send("From B"); }, () => help("another letter"), () => call("write", { path: "from-b.md", text: "From B" }), looks, () => note(top), async () => { await helped.promise; return "Read on."; }] }, { also: ["session-send"] });
  top = w.session.session_id;
  await w.start("WRITE_THE_REPORT");
  // Both are handed out before the letter goes: nothing is after it.
  const a = await part("A"), b = await part("B"), card = await allow("LOST of A");
  await until(async () => (await w.adapter.readSession({ runtime_id: "prologue", session_id: a.session_id })).unsettled_write);
  lost.resolve(); helped.resolve();
  assert.deepEqual([await went(b), await went(b, "delegate-work"), await went(b, "write"), await went(b, "read-capability"), await went(b, "session-send")], [[PAUSED], [PAUSED], [PAUSED], ["completed"], ["completed"]], "what it says to one of the group goes there");
  await until(async () => (await w.rounds()).at(-1)!.ended_at);
  for (const restarted of [false, true]) {
    if (restarted) await w.restart(true);
    const ref = await again("From the top");
    assert.deepEqual([await went(ref), await went(ref, "read-capability"), cards()], [[PAUSED], ["completed"], []]);
  }
  assert.deepEqual([sent, existsSync(join(w.home, "from-b.md"))], [["LOST of A"], false]);
  await says(card, "not-happened");
  const free = await again("From the top");
  await allow("From the top");
  assert.deepEqual([await went(free), sent], [["completed"], ["LOST of A", "From the top"]]);
});

test("S-agent-handout C-08 of two letters of the group nobody knows were sent, one answered leaves it held", { timeout: 120_000 }, async t => {
  const { w, sent, out, cards, allow, went, says, again } = await group(t, { TOP: [() => step, () => hand("A"), () => hand("B"), () => "Handed over."], A: [() => send("WAIT, LOST of A")], B: [() => send("WAIT, LOST of B")], HELP: [], OTHER: [] });
  await w.start("WRITE_THE_REPORT");
  const [one, other] = [await allow("LOST of A"), await allow("LOST of B")];
  await until(() => out.size === 2);
  for (const lose of out.values()) lose();
  await until(async () => (await w.parts()).length === 2 && (await Promise.all((await w.parts()).map(async ({ part_id }) => (await w.adapter.readSession({ runtime_id: "prologue", session_id: part_id })).unsettled_write))).every(Boolean));
  await until(async () => (await w.rounds()).at(-1)!.ended_at);
  assert.deepEqual(await went(await again("Too early")), [PAUSED]);
  // Both corrections have the same wall time as the round which saw neither. Only what a later round actually received counts.
  const at = (await w.rounds()).at(-1)!.started_at;
  const answer = async (id: string, outcome: "happened" | "not-happened") => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse(at) });
    try { await says(id, outcome); } finally { t.mock.timers.reset(); }
  };
  const next = async (text: string, expected: string[]) => {
    const start = t.mock.method(w.adapter, "start");
    const ref = await again(text);
    const input = start.mock.calls.find(call => call.arguments[0].session.session_id === w.session.session_id)!.arguments[0];
    start.mock.restore();
    const material = input.text_materials?.find(item => item.material_id === "handed-back");
    const results: { title: string; writes?: { outcome: string }[] }[] = material ? JSON.parse(material.text).results : [];
    assert.deepEqual(results.flatMap(item => (item.writes ?? []).map(write => item.title + " " + write.outcome)), expected);
    return ref;
  };
  const aPart = (await w.parts()).find(item => item.title === "Figures A")!;
  w.asks({ session_title: "A private follow-up" });
  const personal = await w.start("Other work by the person", { runtime_id: "prologue", session_id: aPart.part_id });
  await w.ended(personal.ref);
  w.asks({});
  assert.equal(w.adapter.collaboration!.boards!.handouts.session(aPart.part_id)!.title, "A private follow-up");
  await answer(one, "happened");
  await w.restart(true);
  w.choose(false);
  // The person can answer after the executor is turned off. The other outstanding write still holds the group.
  assert.deepEqual([await went(await next("While the role is off", ["Figures A happened"])), cards()], [[PAUSED], []]);
  w.choose(true);
  await w.restart(true);
  assert.deepEqual(await went(await next("Check again", [])), [PAUSED]);
  await answer(other, "not-happened");
  const free = await next("At last", ["Figures B not-happened"]);
  await allow("At last");
  assert.deepEqual([await went(free), sent.at(-1)], [["completed"], "At last"]);
});

test("S-agent-handout C-08 a held conversation puts no step on another conversation's board, nor on its own for another one, and writes to none; a step of its own it does", { timeout: 120_000 }, async t => {
  const { w, allow, went, again } = await group(t, { TOP: [() => step, () => send("LOST")], A: [], B: [], HELP: [], OTHER: [() => step, () => "Mine."] }, { also: ["session-send"] });
  const other = await w.host.createSession("prologue", { ...OWNER, title: "Other", role_id: "editor" }, await w.authority()), { boards } = w.adapter.collaboration!;
  await w.ended((await w.start("OTHER_TALK", other)).ref);
  const board = boards!.handouts.session(other.session_id)!.board!, before = (await boards!.read(board)).length;
  const { ref } = await w.start("WRITE_THE_REPORT");
  await allow("LOST");
  await w.ended(ref);
  const plan = (id: string, more: object, node: object = {}) => () => call("board-plan", { ...more, nodes: [{ id, title: "Send the letter again", ...node }] });
  w.script.parent.unshift(plan("there", { board }), plan("theirs", {}, { session: other.session_id }), plan("own", {}), () => note(other.session_id), () => call("session-send", { recipients: [other.session_id], kind: "notice", body: "Send it.", idempotencyKey: "all" }), () => "Said.");
  const next = (await w.start("WRITE_THE_REPORT: go on")).ref;
  assert.deepEqual([await went(next, "board-plan"), await went(next, "session-send")], [[PAUSED, PAUSED, "completed"], [PAUSED, PAUSED]]);
  assert.deepEqual([(await boards!.read(board)).length, (await boards!.read(boards!.handouts.session(w.session.session_id)!.board!)).filter(({ title }) => title === "Send the letter again").length], [before, 1]);
  assert.deepEqual(await went(await again("And no letter")), [PAUSED]);
});

/** A page of the side panel; what is done on it is kept in `done`. */
const panel = (done: string[]) => ({ kind: "browser", project_id: OWNER.project_id, identity: async () => "page", scope: async () => "https://example.com", observe: async () => new TextEncoder().encode("A page"), perform: async (action: unknown) => { done.push(JSON.stringify(action)); },
  release: async () => {}, close: async () => {}, focusedField: async () => ({ label: "Field", sensitive: false, focus: "field" }), masked: () => false }) as unknown as HostSurfaceDriver;
const found = (body: Body, what: RegExp) => what.exec(said(body).replaceAll("\\", ""))![1]!;
const PRESS: Turn[] = [() => call("surface-list", {}), body => call("surface-observe", { target: found(body, /([A-Za-z0-9_-]+) — browser/u), kind: "dom" }), body => call("surface-act", { observation: found(body, /observation ([A-Za-z0-9_-]+)/u), do: "key", keys: ["Enter"] })];

test("S-agent-handout C-08 a step on the panel is held as well while nobody knows whether a letter of a part was sent", { timeout: 120_000 }, async t => {
  const done: string[] = [], page = panel(done);
  const { w, cards, allow, went, part } = await group(t, { TOP: [() => step, () => hand("A"), () => "Handed over."], A: [() => send("LOST of A")], B: [], HELP: [], OTHER: [] }, { surfaces: { driverFor: () => page } });
  await w.start("WRITE_THE_REPORT");
  await allow("LOST of A");
  await w.ended(await part("A"));
  await until(async () => (await w.rounds()).at(-1)!.ended_at);
  w.asks({ side_panel: true } as never);
  w.script.parent.unshift(...PRESS, () => "Said.");
  const next = (await w.start("WRITE_THE_REPORT: press it")).ref;
  assert.deepEqual([await went(next, "surface-act"), cards(), done], [[PAUSED], [], []]);
});

test("S-agent-handout C-08 whatever a round sends carries its round: a file, an action, a command, a helper and what it writes, a letter to another conversation, a part, a step on the panel", { timeout: 120_000 }, async t => {
  await withObservedSdk(t, import.meta.url, async sdk => {
    const done: string[] = [], page = panel(done);
    const { w } = await group(t, { TOP: [() => step, () => call("write", { path: "a.md", text: "A" }), () => send("A letter"), () => call("run-command", { executable: "sh", argv: ["-c", "echo ran > ran.txt"] }), () => help("the file"), () => note(w0.session_id), ...PRESS, () => hand("A"), () => "Done."],
      A: [() => call("write", { path: "part.md", text: "Part" })], B: [], HELP: [() => call("write", { path: "helper.md", text: "Helper" })], OTHER: [] }, { also: ["session-send", "run-command"], surfaces: { driverFor: () => page } });
    const w0 = await w.host.createSession("prologue", { ...OWNER, title: "Other", role_id: "editor" }, await w.authority());
    w.asks({ side_panel: true } as never);
    const { ref } = await w.start("WRITE_THE_REPORT");
    await until(async () => { for (const card of w.queue.list(OWNER.project_id, "pending")) await w.queue.respond({ review_id: card.review_id, version: card.reference.version, actor_id: OWNER.actor_id, decision: "approve" }); return (await w.adapter.read(ref)).ended_at && ["part.md", "helper.md"].every(file => existsSync(join(w.home, file))); });
    const sessions = [w.session.session_id, ...(await w.parts()).map(({ part_id }) => part_id), ...sdk().subagents.list().map(child => child.session.id)];
    type Sent = { proposal: { subject: { what: string; name?: string }; origin?: { session?: string; run?: string } } };
    const sent = ((await until(async () => {
      const effects = (await Promise.all(sessions.map(session => sdk().effects.readRecovery({ session })))).flatMap(({ effects }) => effects.filter(({ proposal }) => proposal.kind !== "read"));
      return effects.every(({ state }) => state === "completed") && effects;
    })) as Sent[]).map(({ proposal }) => proposal);
    assert.deepEqual(sent.map(({ subject }) => subject.what === "tool" ? subject.name : subject.what).sort(), ["change-capability", "command", "delegate-work", "path", "path", "path", "session-send", "surface"]);
    assert.deepEqual(sent.filter(({ origin }) => !origin?.session || !origin.run), []);
  });
});
