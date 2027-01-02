import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { materialOpening, roundOpenings, toldBefore, withdrawTold, type SessionIndex } from "@molis-ai/molis-work-service-agent-host/testing";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { at, conversation, finish, goesOn, holds, list, look, read } from "./fixtures/ai-conversation.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { compactionOf } from "./fixtures/compaction.js";
import { roundOpening, roundSourceTexts } from "./fixtures/round-parts.js";
import { slowDocuments } from "./fixtures/slow-documents.js";

/** What the conversation keeps of what its rounds opened with (handbook 13.6): `prologue-openings.ts` alone decides what a round tells, what it takes back and what stands. */

const NONE = "Nothing is given now.";
type Attempt = Pick<SessionIndex["attempts"][number], "run_id" | "refused" | "told">;

/** Rounds over a runtime that only keeps texts. */
function rounds() {
  const kept = new Map<string, string>(), attempts: Attempt[] = [], index = { attempts } as Pick<SessionIndex, "attempts">;
  const runtime = { resources: {
    stage: () => { let text = ""; return { write: (bytes: Uint8Array) => { text = new TextDecoder().decode(bytes); }, discard() {}, publishDurable: async () => { const id = `r${kept.size}-${Math.random()}`; kept.set(id, text); return { ref: { kind: "resource", id, revision: 1 } }; } }; },
    inspect: (ref: { id: string }) => kept.has(ref.id) ? { ref, mediaKind: "text", byteLength: Buffer.byteLength(kept.get(ref.id)!) } : undefined,
    readChunk: async ({ id }: { id: string }, offset: number, length: number) => { const all = Buffer.from(kept.get(id)!), bytes = all.subarray(offset, offset + length); return { offset, bytes, done: offset + bytes.byteLength === all.byteLength }; },
    revoke: async ({ id }: { id: string }) => { kept.delete(id); } } } as never;
  let runs = 0;
  return { index, runtime, texts: () => [...kept.values()],
    /** What one start mounts, by name, and what is recorded of it. */
    async start(texts: Array<{ name?: string; text: string; once?: true; quotes?: MaterialRef[]; stands?: true; unread?: string; whole?: { id: string; header: number; text: string } }>, { refused, gone = [], later = [], from }: { refused?: true; gone?: string[]; later?: Array<{ name: string; text: string }>; from?: string[] } = {}) {
      const openings = roundOpenings(runtime, index), blocks = texts.map(one => ({ label: "t", ...one }));
      await openings.withdraw(blocks, async quotes => quotes.filter(one => gone.includes(one.subject.id)));
      const mounts = await openings.stage(blocks);
      if (from) mounts.push(...(await openings.again(from, ({ quotes }) => quotes?.some(({ subject }) => subject.id === "way"))).mounts);
      let ended = await openings.end(NONE);
      if (later.length) { mounts.push(...await openings.stage(later.map(one => ({ label: "t", ...one })))); ended = await openings.end(NONE); }
      for (const round of attempts) round.told = round.told?.filter(openings.needed);
      attempts.push({ ...(refused ? { refused: { code: "CONTEXT_BUDGET_EXCEEDED", at: "" } } : { run_id: `run-${++runs}` }), told: structuredClone([...openings.told]) } as Attempt);
      return [...mounts, ...ended].map(({ ref, stays }) => [stays, kept.get(ref.id)]);
    } };
}
const source = (id: string): MaterialRef => ({ subject: { kind: "page", id }, pin: { mode: "current", read_revision: "1" } });
const page = (text: string) => ({ name: "given:page", text });

test("a refused start told nobody: what it did not give is still said to hold no longer, and nothing is said of what only it had brought", async () => {
  const r = rounds();
  await r.start([page("PAGE_A")]);
  await r.start([{ name: "given:doc", text: "DOC" }, { text: "LENT" }], { refused: true });
  assert.deepEqual(await r.start([]), [["given:page", NONE]]);
  assert.deepEqual(r.texts(), ["PAGE_A", NONE], "and what it had brought is taken back");
  assert.deepEqual(await r.start([]), [], "said once");
});

test("a round that goes on from another is given again what that one went by, whatever was told in between, until it is taken back", async () => {
  const way = (name: string, text: string) => ({ name, text, quotes: [source("way")] }), WAY = ["given:way", "WAY"], OVER = ["given:way", NONE];
  const r = rounds();
  await r.start([way("given:way", "WAY"), page("PAGE_A")]);
  await r.start([way("given:other", "OTHER")]);
  assert.deepEqual(await r.start([], { from: ["run-1"] }), [WAY, ["given:other", NONE]], "not the way of the one in between, and nothing else of the first");
  assert.deepEqual(await r.start([], { from: ["run-3"] }), [WAY], "one that goes on from there goes by it too");
  assert.equal(r.texts().filter(text => text === "WAY").length, 2, "stored once more after it had ended, and not where it stands");
  assert.deepEqual(await r.start([]), [OVER], "the next one is not given it");
  assert.deepEqual(await r.start([], { from: ["run-2", "run-4"] }), [["given:other", "OTHER"], WAY], "of every round it goes on from");
  assert.deepEqual(await r.start([], { from: ["run-1"], gone: ["way"] }), [], "taken back meanwhile, it is not said again");
  assert.deepEqual(r.texts().filter(text => ["WAY", "OTHER"].includes(text)), []);
});

test("what a round went by is not what an earlier one did, once its own went with its source", async () => {
  const goal = (id: string) => ({ name: "given:goal", text: id, quotes: [source(id)], stands: true as const }), r = rounds();
  await r.start([goal("ONE")]); await r.start([goal("TWO")]);
  assert.deepEqual(await r.start([page("PAGE")], { gone: ["TWO"] }), [["given:page", "PAGE"], ["given:goal", NONE]]);
  const from = (run: string, lost: string[] = []) => { const openings = roundOpenings(r.runtime, r.index); return openings.withdraw([], async quotes => quotes.filter(({ subject }) => lost.includes(subject.id)), { run, names: ["given:goal"], lost: name => new Error(name) }).then(async () => (await openings.again([run], ({ stands }) => stands)).mounts.length); };
  await assert.rejects(from("run-2"), { message: "given:goal" }, "nor is one put in its place");
  await assert.rejects(from("run-1", ["ONE"]), { message: "given:goal" });
  assert.equal(await from("run-1"), 1, "refused, nothing was taken back: it can go on once its source is back");
});

test("what a round reads by range is kept with what points to it: given again whole, told anew once only the whole changed, and gone with its source", async () => {
  const r = rounds(), points = (text: string) => ({ name: "given:way", text: "READ_IT", quotes: [source("way")], whole: { id: "way", header: 3, text } });
  const wholes = async () => { const openings = roundOpenings(r.runtime, r.index), { wholes } = await openings.again(["run-1"], ({ whole }) => Boolean(whole)); await openings.discard(); return wholes; };
  await r.start([points("ONE")]); await r.start([points("ONE")]);
  assert.deepEqual([r.texts(), await wholes()], [["READ_IT", "ONE"], [{ id: "way", header: 3, text: "ONE" }]], "kept once");
  assert.deepEqual(await r.start([points("TWO")]), [["given:way", "READ_IT"]]);
  assert.deepEqual([r.texts(), await wholes()], [["READ_IT", "ONE", "READ_IT", "TWO"], [{ id: "way", header: 3, text: "ONE" }]], "as that round was given it");
  await r.start([], { gone: ["way"] });
  assert.deepEqual([r.texts(), await wholes()], [[], []]);
});

/** What is asked before a request, of whom, and who has taken back what by then. */
function looks(openings: ReturnType<typeof roundOpenings>) {
  const gone = new Set<string>(), kept = new Set<string>(), asked: string[] = [], slow = new Map<string, number>();
  let stopped = false;
  return { gone, kept, asked, slow, stop() { stopped = true; },
    now: async (assertCurrent = () => {}) => (await openings.recheck({ assertCurrent, stopped: () => stopped, keptFromAi: ({ id }) => kept.has(id), async goneSources([quote], during) {
      asked.push(`${during}:${quote!.subject.id}`);
      await new Promise(answered => setTimeout(answered, slow.get(quote!.subject.id) ?? 0));
      return gone.has(quote!.subject.id) ? [quote!] : [];
    } })).map(({ name }) => name) };
}
const doc = (id: string) => ({ name: `record:${id}`, text: id, once: true as const, quotes: [source(id)], whole: { id, header: 3, text: `ALL_OF_${id}` } });
const staged = (openings: ReturnType<typeof roundOpenings>, texts: object[]) => openings.stage(texts.map(one => ({ label: "t", ...one })) as never);

test("before each request of a round, what was taken back since goes; a directory only once a source of it is kept from AI", async () => {
  const r = rounds();
  await r.start([doc("OLD")]);
  const openings = roundOpenings(r.runtime, r.index), look = looks(openings);
  await staged(openings, [doc("NEW"), { ...doc("OPENED"), during_round: "archived" }, { name: "given:directory", text: "DIRECTORY", during_round: "never", quotes: [source("NEW"), source("LISTED")] }]);
  assert.deepEqual([await look.now(), look.asked], [[], ["any:OLD", "any:NEW", "archived:OPENED"]]);
  look.gone.add("NEW").add("LISTED");
  assert.deepEqual([await look.now(), await look.now()], [["record:NEW"], []]);
  assert.deepEqual([openings.whole("NEW"), openings.whole("OLD").length, openings.of(({ id }) => id === "LISTED")], [[], 1, []], "nothing is read of what is gone, and no answer hangs on a directory");
  look.kept.add("LISTED").add("OPENED"); look.asked.length = 0;
  assert.deepEqual([await look.now(), look.asked], [["record:OPENED", "given:directory"], ["any:OLD"]]);
  assert.deepEqual(r.texts(), ["OLD", "ALL_OF_OLD"]);
});

test("taken back while a request waits for another source, it is not in that request either; a round stopped meanwhile loses nothing", async () => {
  for (const how of ["gone", "kept"] as const) {
    const r = rounds(), openings = roundOpenings(r.runtime, r.index), look = looks(openings);
    await staged(openings, [doc("QUICK"), doc("SLOW")]);
    look.slow.set("SLOW", 1_500);
    setTimeout(() => look[how].add("QUICK"), 500);
    assert.deepEqual(await look.now(), ["record:QUICK"], how);
    assert.ok(look.asked.filter(one => one === "any:SLOW").length === 1, "the one that took long has just answered");
  }
  const r = rounds(), openings = roundOpenings(r.runtime, r.index), look = looks(openings);
  await staged(openings, [doc("SLOW")]);
  look.slow.set("SLOW", 100); look.gone.add("SLOW");
  setTimeout(() => look.stop(), 20);
  assert.deepEqual([await look.now(), r.texts()], [[], ["SLOW", "ALL_OF_SLOW"]]);
});

test("one owner asked about several at once: what it took back while another of its own was waited for is not in that request either", async () => {
  const r = rounds(), openings = roundOpenings(r.runtime, r.index), docs = slowDocuments();
  await staged(openings, ["QUICK", "SLOW"].map(id => ({ ...doc(id), quotes: [docs.source(id)] })));
  docs.takes.set("SLOW", 600);
  setTimeout(() => docs.archived.add("QUICK"), 300);
  const gone = await openings.recheck({ assertCurrent() {}, stopped: () => false, keptFromAi: () => false, goneSources: async (quotes, during) =>
    (await docs.gone(quotes.map(({ subject }) => subject.id), 15_000, during === "archived" ? undefined : during)).map(docs.source) });
  assert.deepEqual(gone.map(({ name }) => name), ["record:QUICK"]);
  assert.deepEqual(docs.calls, [["QUICK", "SLOW"], ["SLOW"], ["QUICK"]]);
});

test("of two owners that both take long, neither's answer is older when the request goes out than it takes to give one more", async () => {
  const r = rounds(), openings = roundOpenings(r.runtime, r.index), look = looks(openings), took = { ONE: 1_200, TWO: 3_000 }, answered = new Map<string, number>();
  await staged(openings, [doc("ONE"), doc("TWO")]);
  assert.deepEqual(await openings.recheck({ assertCurrent() {}, stopped: () => false, keptFromAi: () => false, async goneSources([quote]) {
    const id = quote!.subject.id as keyof typeof took;
    await new Promise(done => setTimeout(done, took[id]));
    answered.set(id, Date.now()); return [];
  } }), []);
  for (const [id, ms] of Object.entries(took)) assert.ok(Date.now() - answered.get(id)! < ms + 400, `${id} was asked again meanwhile`);
  look.slow.set("TWO", 2_000); setTimeout(() => look.gone.add("ONE"), 200);
  assert.deepEqual(await look.now(), ["record:ONE"]);
});

test("many owners that all take long and all stand lose nothing, and each is asked twice at most", async () => {
  const r = rounds(), openings = roundOpenings(r.runtime, r.index), look = looks(openings), ids = Array.from({ length: 20 }, (_, n) => `D${n}`);
  await staged(openings, ids.map(doc));
  ids.forEach((id, n) => look.slow.set(id, 1_000 + n * 100));
  const began = Date.now();
  assert.deepEqual(await look.now(), []);
  assert.ok(Date.now() - began < 7_000);
  for (const id of ids) assert.ok(look.asked.filter(one => one === `any:${id}`).length <= 2);
});

test("a check the platform closes in takes nothing out, and the request does not go", async () => {
  const r = rounds(), openings = roundOpenings(r.runtime, r.index);
  await staged(openings, [doc("ONE"), doc("TWO")]);
  await assert.rejects(openings.recheck({ assertCurrent() {}, stopped: () => false, keptFromAi: () => false, async goneSources([quote]) { if (quote!.subject.id === "ONE") throw new Error("closing"); return [quote!]; } }), { message: "closing" });
  const look = looks(openings); look.gone.add("TWO");
  await assert.rejects(look.now(() => { throw new Error("closed"); }), { message: "closed" });
  assert.deepEqual(r.texts(), ["ONE", "ALL_OF_ONE", "TWO", "ALL_OF_TWO"]);
});

test("how a text is given up goes by how this round gave it, not by how it was given when it was first said", async () => {
  const r = rounds(), as = (during_round?: "archived") => [{ ...doc("PAGE"), once: undefined, ...(during_round ? { during_round } : {}) }];
  await r.start(as("archived") as never);
  for (const [given, asked] of [[as(), "any:PAGE"], [as("archived"), "archived:PAGE"], [[], "any:PAGE"]] as const) {
    const openings = roundOpenings(r.runtime, r.index), look = looks(openings);
    await staged(openings, given as never); await look.now();
    assert.deepEqual(look.asked, [asked]);
  }
  await r.start([{ name: "given:directory", text: "DIRECTORY", stands: true, during_round: "never", quotes: [source("LISTED")] }] as never);
  const openings = roundOpenings(r.runtime, r.index), look = looks(openings), last = r.index.attempts.at(-1)!.run_id!;
  assert.equal((await openings.again([last], ({ stands }) => stands)).mounts.length, 1);
  await look.now();
  assert.deepEqual(look.asked, ["any:PAGE"], "a directory given again as that round had it is still a directory");
});

test("a text lent to one round goes as the next one starts, with the whole that was read of it by range", async () => {
  const r = rounds();
  await r.start([{ text: "READ_IT", whole: { id: "terminal", header: 3, text: "ALL_OF_IT" } }]);
  assert.deepEqual(r.texts(), ["READ_IT", "ALL_OF_IT"]);
  await r.start([]);
  assert.deepEqual(r.texts(), []);
});

test("a text staged once the role is settled has not ended, whatever was found before that", async () => {
  const r = rounds();
  await r.start([{ name: "given:role", text: "ROLE" }, page("PAGE_A")]);
  assert.deepEqual(await r.start([], { later: [{ name: "given:role", text: "ROLE" }] }), [["given:role", "ROLE"], ["given:page", NONE]]);
  assert.deepEqual([toldBefore(r.index).map(one => one.name), r.texts()], [["given:role", "given:page", "given:page"], ["ROLE", "PAGE_A", NONE]], "the first answer is neither on record nor kept");
});

test("a failed read is no ending: what stands under those ids stands, and an empty answer later ends it", async () => {
  const r = rounds();
  await r.start([{ name: "given:knowledge", text: "CATALOG" }, { name: "given:knowledge.2", text: "MORE" }, page("PAGE_A")]);
  assert.deepEqual(await r.start([{ name: "given:knowledge:unread", text: "UNREAD", unread: "knowledge" }]), [["given:knowledge:unread", "UNREAD"], ["given:page", NONE]]);
  assert.deepEqual((await r.start([])).map(([name]) => name).sort(), ["given:knowledge", "given:knowledge.2", "given:knowledge:unread"]);
  // Another thing whose id only starts the same is not what could not be read. What a plugin gives has many ids, which all start so.
  const alike = rounds();
  await alike.start([{ name: "given:object-report", text: "ONE" }, { name: "given:object-report-2", text: "TWO" }, { name: "given:plugin-prices", text: "PRICES" }]);
  assert.deepEqual(await alike.start([{ name: "given:object-report:unread", text: "UNREAD", unread: "object-report" }, { name: "given:plugin-:unread", text: "UNREAD", unread: "plugin-" }]),
    [["given:object-report:unread", "UNREAD"], ["given:plugin-:unread", "UNREAD"], ["given:object-report-2", NONE]]);
  // An id the runtime takes for no name goes by its digest, its parts too: they are found by the id all the same.
  const long = rounds(), id = `object-笔记/${"x".repeat(80)}`, [first, second] = [materialOpening(`${id}.1`), materialOpening(`${id}.2`)];
  assert.ok(first !== second && [first, second].every(name => /^[\w.:-]{1,64}$/.test(name)));
  await long.start([{ name: first, text: "ONE" }, { name: second, text: "TWO" }]);
  assert.deepEqual(await long.start([{ name: materialOpening(`${id}:unread`), text: "UNREAD", unread: id }]), [[materialOpening(`${id}:unread`), "UNREAD"]]);
});

test("what is on record of earlier rounds is what is still asked for: how things were, and what goes with its source", async () => {
  const r = rounds(), states = () => toldBefore(r.index).filter(one => one.name === "given:page").length;
  for (let n = 0; n < 6; n++) await r.start([page(`PAGE_${n >> 1}`), { name: `record:${n}`, text: `LETTER_${n}`, once: true }, ...(n === 3 ? [{ name: "record:doc", text: "DOC", once: true as const, quotes: [source("doc")] }] : [])]);
  assert.deepEqual([states(), toldBefore(r.index).filter(one => one.once).map(one => one.name)], [3, ["record:doc", "record:5"]], "a letter told once is on record for its own round");
  await r.start([page("PAGE_2")], { gone: ["doc"] });
  assert.ok(!r.texts().includes("DOC"), "found by its source however long ago it was told");
  await r.start([page("PAGE_2")]);
  assert.ok(!toldBefore(r.index).some(one => one.name === "record:doc"));
});

test("once the newest text of a name went with its source, the one before it is the last word, and is said to hold no longer too", async () => {
  const r = rounds();
  await r.start([{ name: "given:objects", text: "ONE", quotes: [source("a")] }]);
  await r.start([{ name: "given:objects", text: "TWO", quotes: [source("b")] }]);
  assert.deepEqual(await r.start([], { gone: ["b"] }), [["given:objects", NONE]]);
  const older = rounds();
  await older.start([{ name: "given:objects", text: "MINE" }]);
  await older.start([{ name: "given:objects", text: "THEIRS", quotes: [source("b")] }]);
  await older.start([{ name: "given:objects", text: "THEIRS", quotes: [source("b")] }]);
  assert.deepEqual(await older.start([], { gone: ["b"] }), [["given:objects", NONE]], "nor is it forgotten while a newer one can still go");
  const alone = rounds();
  await alone.start([{ name: "given:objects", text: "ONE", quotes: [source("a")] }]);
  assert.deepEqual(await alone.start([], { gone: ["a"] }), [], "nothing is said of what is not there");
});

test("what is taken back between two rounds is what the next one would take back", async () => {
  const r = rounds();
  await r.start([{ text: "LENT" }, page("PAGE_A"), { name: "record:doc", text: "DOC", once: true, quotes: [source("doc")] }]);
  await withdrawTold(r.runtime, r.index, async quotes => quotes);
  assert.deepEqual(r.texts(), ["PAGE_A"]);
});

test("a compaction the person asks for between two rounds is sent what stands, and nothing of what was kept from the AI meanwhile", { timeout: 120_000 }, async t => {
  const { f, project, coding, requests, summaries, say, open, shelved } = await conversation(t, "Coding", [read("a.txt"), () => "Noted.", read("a.txt"), () => "Still here.", read("a.txt"), () => "Fine.", () => "Yes."], { thinking: true });
  await writeFile(join(f.directory, "a.txt"), "NOTE_a\n".repeat(400));
  const terms = await shelved("terms.md", "THE_TERMS are thirty days.", "Terms"), compact = async () => (await f.call(project, `${coding}/${await open()}/compact`, {})).body;
  await say("Keep to these terms.", { materials: [terms.pick] }); await say("Do you still have them?");
  assert.deepEqual(await compact(), { status: "compacted" });
  const before = summaries.length;
  assert.deepEqual(summaries.map(one => [compactionOf(one), holds(one, "THE_TERMS")]), [["stretch", true], ["page", false]], "a document that stands is there to sum up");
  assert.ok(holds(summaries[1]!, "THE_SNAPSHOT_1."), "and where things stand is written from what the stretch says");
  await say("Go on.");
  for (const text of ["THE_SNAPSHOT_1.", "THE_SNAPSHOT_2."]) assert.ok(holds(requests.at(-1)!, text));
  await terms.exclude();
  assert.deepEqual(await compact(), { status: "compacted" });
  assert.ok(summaries.length > before);
  for (const one of summaries.slice(before)) for (const text of ["THE_TERMS", "THE_SNAPSHOT_1.", "THE_SNAPSHOT_2.", "THOUGHT_"]) assert.ok(!holds(one, text), `${text} is gone: the text, the summaries made from it and what was thought with it in sight`);
  await say("And now?");
  for (const text of ["THE_TERMS", "THE_SNAPSHOT_1.", "THE_SNAPSHOT_2."]) assert.ok(!holds(requests.at(-1)!, text), `${text} is gone from the rounds after it too`);
});

test("a compaction in the middle of a round of Coding leaves it what it works by: its goal, its plan, its board and the document", { timeout: 180_000 }, async t => {
  let compact: () => Promise<unknown> = async () => undefined;
  const c = await conversation(t, "Coding", [() => ({ name: "submit-result", input: { title: "Ship it", steps: [{ title: "READ_THE_NOTES", acceptance: "ALL_FOUR_READ" }], blockers: [], change_reason: "" } }), () => "Submitted.",
    () => ({ name: "board-open", input: { node: "plan-1.step-1" } }), read("a.txt"), read("b.txt"), async () => { assert.deepEqual(await compact(), { status: "requested" }); return { name: "read", input: { path: "c.txt" } }; }, read("d.txt")], { plugins: ["coding", "goals"].map(builtinPluginUuid) });
  const { f, project, coding, requests, summaries, script, ends, say, open, shelved, goal } = c;
  script.push(finish(script, "Done."), () => "Yes.");
  for (const name of ["a", "b", "c", "d"]) await writeFile(join(f.directory, `${name}.txt`), `NOTE_${name}\n`.repeat(1500));
  await goal("printer", "PRINT_IN_BLUE");
  const terms = await shelved("terms.md", "THE_TERMS are thirty days.", "Terms"), at = `${coding}/${await open()}`;
  compact = async () => (await f.call(project, `${at}/compact`, {})).body;
  const planned = await say("Plan it.", { intent: "plan" });
  const saved = await f.call<{ plan: { revision: number } }>(project, `${at}/plan`, { expected_revision: 0, run_id: planned!.run_id });
  const { body: { plan } } = await f.call<{ plan: { revision: number; confirmed: { version_uuid: string } } }>(project, `${at}/plan/confirm`, { expected_revision: saved.body.plan.revision });
  await say("Carry it out by these terms.", { plan_revision: plan.revision, plan_version_uuid: plan.confirmed.version_uuid, materials: [terms.pick] });
  assert.deepEqual(summaries.map(compactionOf).sort(), ["page", "stretch", "stretch"], "each of the two matters is written of once, and the page");
  const after = requests.slice(requests.findIndex(one => holds(one, "THE_SNAPSHOT")));
  assert.ok(after.length && after.length < requests.length, "it was compacted on the way");
  await say("Is all done?");
  // Only a round that carries a confirmed plan out has the rules and the tools for doing so.
  const said = (request: (typeof requests)[number]) => ({ ...request, system: [], tools: [] });
  goesOn(said(requests[ends[1]! - 1]!), said(requests[ends[1]!]!), "the next round");
  assert.equal(roundSourceTexts(JSON.stringify(requests.at(-1))).filter(text => text.includes("THE_TERMS")).length, 1, "nor is it said again");
  assert.match(roundOpening(JSON.stringify(requests.at(-1)), "round:plan")!, /^Nothing is given under this name now\./, "and the plan it was not given again is not to be carried out any more");
  for (const [n, one] of after.entries()) for (const text of ["PRINT_IN_BLUE", "THE_TERMS", "ALL_FOUR_READ", "Task board as the Host read it"]) assert.ok(holds(one, text), `${text} is there in request ${n + 1} after it`);
});

test("a compaction in the middle of a round of the Assistant leaves it its board and the document", { timeout: 180_000 }, async t => {
  let compact: () => Promise<unknown> = async () => undefined;
  const { f, project, requests, summaries, ends, say, shelved } = await conversation(t, "the Assistant", [read("steps.txt"), look, list, at("one", "running"), at("one", "succeeded"), at("two", "running"), at("two", "blocked"), () => "Two waits for you.",
    read("a.txt"), read("b.txt"), async () => { assert.deepEqual(await compact(), { status: "requested" }); return { name: "read", input: { path: "c.txt" } }; }, () => "Done.", () => "Yes."]);
  // Each of the two rounds reads enough to be written of by itself, however little the platform says as it opens.
  for (const name of ["steps", "a", "b", "c"]) await writeFile(join(f.directory, `${name}.txt`), `NOTE_${name}\n`.repeat(1500));
  const terms = await shelved("terms.md", "THE_TERMS are thirty days.", "Terms");
  compact = async () => {
    const [work] = (await f.call<{ items: Array<{ session_id: string }> }>(project, "/api/assistant/works")).body.items;
    return ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue").conversation!.compact({ runtime_id: "prologue", session_id: work!.session_id }, { prompt: "", window_ratio: 0.8 });
  };
  await say("List the steps.");
  assert.ok(requests.some(one => holds(one, "NOTE_steps")), "the Assistant saw the contents of steps.txt in the first round");
  await say("Go on by these terms.", { materials: [terms.pick] });
  assert.deepEqual(summaries.map(compactionOf).sort(), ["page", "stretch", "stretch"], "each of the two matters is written of once, and the page");
  const after = requests.slice(requests.findIndex(one => holds(one, "THE_SNAPSHOT")));
  assert.ok(after.length && after.length < requests.length);
  await say("Is all done?");
  goesOn(requests[ends[1]! - 1]!, requests[ends[1]!]!, "the next round");
  for (const [n, one] of after.entries()) for (const text of ["THE_TERMS", "Task board as the Host read it", "Send them", "Go on by these terms."]) assert.ok(holds(one, text), `${text} is there in request ${n + 1} after it`);
});
