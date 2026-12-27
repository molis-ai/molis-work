/**
 * What the person is told of the parts a plugin's AI hands out (horizontal/agent-host/src/dispatch/news.ts), a role's and another plugin's
 * alike: only what the conversation above cannot take care of, once, and over when it is.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { newsOfPart } from "../horizontal/agent-host/dist/dispatch/news.js";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ownAsksOver, tellPart } from "../apps/local-host/dist/notifications/parts.js";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { finishSteps } from "./fixtures/board-report.js";
import { handOut, OWNER, said, step, world, type Body } from "./fixtures/dispatch-world.js";
import { MAKER, TAKER } from "./fixtures/work-taker.js";

installHostUiText();

async function until<T>(read: () => Promise<T> | T, what: string): Promise<NonNullable<T>> {
  for (const end = Date.now() + 40_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 20))) { const value = await read(); if (value) return value as NonNullable<T>; }
  throw new Error(`Expected ${what} not reached`);
}
const ends = (n = 6) => Array.from({ length: n }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready.");
const ask = (purpose: "person" | "information") => ({ name: "ask-user", input: { purpose, why: "Which month counts?" } });

/** One part, handed to a role or to another plugin, whose first round answers with `part`. */
async function handed(t: TestContext, role: string | undefined, script: Parameters<typeof world>[1]) {
  const w = await world(t, { parent: [() => step, () => handOut(role), () => "Handed out.", ...script.parent], part: script.part }, { taker: true });
  const text = "WRITE_THE_REPORT for March", original_input = { input_id: randomUUID(), text, written_by: "person" as const, occurred_at: new Date().toISOString() };
  w.asks({ original_input }); w.holds({ original_input: { ...original_input, install_id: OWNER.install_id } });
  const { ref: from } = await w.start(text);
  w.asks({}); w.holds({});
  if (role) { const { review_id, reference } = await until(() => w.queue.list(OWNER.project_id, "pending")[0], "the card"); await w.queue.respond({ review_id, version: reference.version, decision: "approve", actor_id: OWNER.actor_id }); }
  await w.ended(from);
  const { part_id } = (await w.parts())[0]!;
  const command = async (more: object) => w.subtasks().command!(from, part_id, { child_run: (await w.subtasks().list(from))[0]!.child_run!, request_id: randomUUID(), ...more } as never, { actor_id: OWNER.actor_id, original_text: "March", execution: {} } as never);
  const answers = async () => { const [question] = (await w.subtasks().conversation!(from, part_id)).questions; return command({ kind: "answer", pending_id: question!.pending_id, pending_revision: question!.pending_revision, text: "March" }); };
  return { w, from, part_id, command, answers, news: () => w.told.get(part_id)?.what,
    /** What was told of the part. The conversation above is one of the plugin's own, and what is told of that stands by itself. */
    told: () => w.toldEver.flatMap(([id, what]) => id === part_id ? [what] : []), above: () => w.toldEver.flatMap(([id, what]) => id === part_id ? [] : [what]) };
}

for (const [who, role] of [["a role", undefined], ["another plugin", MAKER]] as const) {
  test(`what ${who} asks the person is told at once, once, also after a restart, and is over when they answered`, { timeout: 120_000 }, async t => {
    const h = await handed(t, role, { parent: ends(), part: [() => ask("person"), () => "March it is."] });
    await until(() => h.news() === "asks", "the question");
    const { key } = h.w.told.get(h.part_id)!;
    await h.w.restart();
    await until(() => h.told().length > 1, "the same one again");
    assert.deepEqual([[...new Set(h.told())], h.above()], [["asks"], []], "the conversation above is not over while its part asks");
    assert.equal(h.w.told.get(h.part_id)!.key, key, "the same key: the person is told once");
    await h.answers();
    await until(async () => (await h.w.rounds()).length === 2 && (await h.w.rounds())[1]!.ended_at, "what came back");
    await until(() => h.above().length === 1, "the end of the conversation above");
    assert.deepEqual([h.news(), h.told().some(what => what !== "asks"), h.above(), h.w.failures], [undefined, false, ["done"], []], "its end is the conversation's above to tell");
  });

  test(`a fact ${who} asks for is the conversation's above to answer, and the person's once that had its turn and did not`, { timeout: 120_000 }, async t => {
    for (const answered of [true, false]) await t.test(answered ? "it answers" : "it does not", async t => {
      const thinks = Promise.withResolvers<void>(), before: unknown[] = [];
      let id = "";
      t.after(() => thinks.resolve());
      const h = await handed(t, role, { part: [() => ask("information"), () => "March it is."], parent: [async body => {
        await thinks.promise;
        const pending_id = /pending_id\\+": ?\\+"([\w-]+)/u.exec(said(body))?.[1];
        return answered ? { name: "follow-up-delegated-work", input: { work_id: id, pending_id, facts: ["March"] } } : "I do not know that either.";
      }, ...ends()] });
      id = h.part_id;
      await until(async () => (await h.w.rounds()).length === 2, "the conversation's turn");
      await new Promise(resolve => setTimeout(resolve, 200));
      before.push(...h.told());
      thinks.resolve();
      if (answered) await until(async () => (await h.w.rounds(h.part_id)).at(-1)!.phase === "completed", "the part's end");
      else await until(() => h.news() === "asks", "the person's question");
      assert.deepEqual([before, h.told().length, h.w.failures], [[], answered ? 0 : 1, []]);
    });
  });
}

test("a role's part held for the person is told, and is over once it is stopped; what another plugin took is told of only when that plugin leaves it to the platform", { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>(), helper = { name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES: find the sources", idempotencyKey: "sources", background: true } } };
  const h = await handed(t, undefined, { parent: ends(), part: [() => helper, ...Array.from({ length: 4 }, () => async (body: Body) => { if (body.tools!.some(tool => tool.name === "delegate-work")) return "The helper is looking."; await held.promise; return "Sources listed."; })] });
  await until(async () => (await h.w.adapter.collaboration!.read(OWNER.project_id, h.part_id))[0]?.wait?.state === "waiting", "its wait");
  assert.equal(h.news(), undefined, "it goes on by itself");
  h.w.choose(false); held.resolve();
  await until(() => h.news() === "held", "what is held");
  await h.command({ kind: "stop" });
  await until(() => h.news() === undefined, "its end");
});

test("how an exchange the person started in a role's part ended is told, for no plugin tells it; one they started in another plugin's conversation is that plugin's", { timeout: 120_000 }, async t => {
  for (const role of [undefined, MAKER]) await t.test(role ? "another plugin's" : "a role's", async t => {
    const h = await handed(t, role, { parent: ends(8), part: [() => "March is right.", () => "May as well."] });
    await until(async () => (await h.w.rounds()).length === 2 && (await h.w.rounds())[1]!.ended_at, "what came back");
    assert.equal(h.told().length, 0);
    await h.command({ kind: "continue", text: "And May?" });
    await until(async () => (await h.w.rounds(h.part_id))[1]?.ended_at, "their exchange");
    if (role === undefined) await until(() => h.news() === "done", "its end");
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.deepEqual([h.told(), h.w.failures], [role ? [] : ["done"], []]);
  });
});

test("it is told in the name of the plugin whose conversation handed it out and opens that conversation, each once, and a question that was answered is over", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-part-news-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const owner = { plugin_id: TAKER, project_id: "board" }, of = { id: "above", title: "Report", item_id: "above" }, part = { id: "below", title: "Figures" };
  const open = () => withPersonNotices(home, false, notices => notices.all.current().filter(one => one.state === "new").map(({ channel_id, content: { by, place, open, text } }) => [channel_id, by, place, open?.surface, open?.id, "key" in text ? text.key : ""]));
  tellPart(home, owner, of, part, null);
  assert.equal(open(), undefined, "nothing was ever told: nothing is made for it");
  const asks = { what: "asks", key: "asks:1" } as const, asked = ["confirm", TAKER, undefined, TAKER, "above", "workbench.assistant-notice.waiting-input"];
  tellPart(home, owner, of, part, asks); tellPart(home, owner, of, part, asks);
  tellPart(home, owner, of, { id: "another", title: "Layout" }, { what: "held", key: "held:1" });
  assert.deepEqual(open()!.sort(), [[...asked.slice(0, 5), "workbench.assistant-notice.held"], asked].sort());
  // A part another plugin has is that plugin's own there. What is told of it as that is not this conversation's to take back, nor the other way round.
  const there = { ...part, item_id: "row" };
  tellPart(home, { ...owner, plugin_id: OWNER.plugin_id }, there, there, asks);
  assert.equal(open()!.length, 3);
  tellPart(home, owner, of, part, null);
  assert.deepEqual(open()!.map(([, by]) => by).sort(), [OWNER.plugin_id, TAKER].sort());
  // That plugin is turned off: what its own conversation asked is asked no more, though the person had put it off. What another asks stays.
  withPersonNotices(home, false, ({ all }) => { const [mine] = all.current().filter(one => one.content.by === OWNER.plugin_id); all.later(mine!.notification_id, new Date(Date.now() + 3_600_000).toISOString()); });
  const kept = () => withPersonNotices(home, false, ({ all }) => all.standing("system.platform", "own:").length);
  ownAsksOver(home, () => false);
  assert.equal(kept(), 1);
  ownAsksOver(home, (plugin_id, project_id) => plugin_id === OWNER.plugin_id && project_id === owner.project_id);
  assert.equal(kept(), 0);
  assert.deepEqual(open(), [[...asked.slice(0, 5), "workbench.assistant-notice.held"]], "only its own is over");
  const done = { what: "done", key: "round-done:1" } as const;
  tellPart(home, owner, of, part, done); tellPart(home, owner, of, { ...part, title: "Renamed" }, done);
  assert.equal(open()!.length, 2);
  // Nobody was here to tell it as it came to be so: what is no news any more by now is not told anew, and what was told of it stands. A weekend is not too long.
  const [old, fresh] = [100, 90].map(hours => new Date(Date.now() - hours * 3_600_000).toISOString()), late = { id: "late", title: "Late" }, unfinished = { what: "unfinished", key: "round-done:2" } as const;
  tellPart(home, owner, of, late, unfinished, old);
  assert.equal(open()!.length, 2);
  tellPart(home, owner, of, late, unfinished, fresh);
  assert.equal(open()!.length, 3);
  tellPart(home, owner, of, { id: "another", title: "Layout" }, { what: "held", key: "held:1" }, old);
  assert.equal(open()!.filter(([kind]) => kind === "confirm").length, 1, "a question still open stays where it was told");
  tellPart(home, owner, { id: "nameless", title: "" }, { id: "unnamed", title: "Notes" }, asks);
  const [unnamed] = withPersonNotices(home, false, notices => notices.all.current().filter(one => one.content.open?.id === "nameless"))!;
  assert.deepEqual([unnamed!.content.open, "args" in unnamed!.content.text && unnamed!.content.text.args], [{ surface: TAKER, project_id: "board", id: "nameless" }, textArgs({ title: "Notes" })],
    "a conversation without a name, and with no other name on the plugin's page: the part says what it is about, and it opens by its id");
});

test("a title arriving during a held wait updates the same notice, still opening the same conversation", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-held-title-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const owner = { plugin_id: TAKER, project_id: "board" };
  const report = (title: string) => {
    const conversation = { id: "export", title };
    tellPart(home, owner, conversation, conversation, { what: "held", key: "held:1" });
    const rows = withPersonNotices(home, false, notices => notices.all.current())!;
    assert.equal(rows.length, 1);
    const row = rows[0]!;
    assert.equal(row.state, "new");
    assert.equal(row.content.open?.id, "export");
    return row;
  };
  const first = report("");
  assert.deepEqual(first.content.text, { owner: "workbench", key: "workbench.assistant-notice.unnamed-held" });
  const named = report("Export report");
  assert.equal(named.notification_id, first.notification_id);
  assert.deepEqual(named.content.text, { owner: "workbench", key: "workbench.assistant-notice.held", args: textArgs({ title: "Export report" }) });
  assert.deepEqual(report("Export report"), named);
});

test("a conversation is told of by the name its latest round gave it, not the one it was made with", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => "Ready.", () => "Ready."], part: [] });
  const named = async (task: string) => { const { ref } = await w.start(task); await w.ended(ref); return w.adapter.collaboration!.boards!.handouts.session(ref.session_id)!.title; };
  assert.equal(await named("WRITE_THE_REPORT"), "Report");
  w.asks({ session_title: "March figures" });
  assert.equal(await named("AND_THE_FIGURES"), "March figures");
});

test("a part broken off in the middle of something is told of here, whoever does it: nobody goes on before the person has looked at it", async () => {
  const ref = { session_id: "below", run_id: "one" }, adapter = { readSession: async () => ({ latest_run: { ref, phase: "reconcile-required", awaiting_input: [] } }) };
  for (const taken of [undefined, { plugin_id: TAKER, session_id: "made:below" }])
    assert.deepEqual(await newsOfPart({ adapter, boards: { handouts: { session: () => ({ rounds: [{ run_id: "one", given: { person: false } }] }) } }, returns: {}, takers: { read: async () => ({}) } } as never,
      { id: "below", session_id: "below", space: "board", title: "Figures", ...(taken ? { taken } : {}) } as never), { what: "unfinished", key: "look-first:one" });
});

test("a part that goes on from its wait while it is looked at has not ended", async () => {
  let looks = 0;
  const [one, two] = ["one", "two"].map(run_id => ({ session_id: "below", run_id }));
  const adapter = { collaboration: { read: async () => [{ session_id: "below" }] }, readSession: async () => ({ latest_run: looks++ ? { ref: two, phase: "running", awaiting_input: [] } : { ref: one, phase: "completed", awaiting_input: [] } }) };
  const boards = { handouts: { session: () => ({ rounds: [{ run_id: "one", given: { person: true } }] }) } };
  assert.equal(await newsOfPart({ adapter, boards, returns: {} } as never, { id: "below", session_id: "below", space: "board", title: "Figures" } as never), null);
});
