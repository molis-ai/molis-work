import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { assistant } from "../scripts/evaluation/long-conversations/assistant.mts";
import { coding } from "../scripts/evaluation/long-conversations/coding.mts";
import { extraLong } from "../scripts/evaluation/long-conversations/extra-long.mts";
import { migration } from "../scripts/evaluation/long-conversations/migration.mts";
import { askedFor, byTitleOnly, partsOf, readBack, writesOf, type Call, type Wire } from "../scripts/evaluation/long-conversations/model.mts";
import { cachedAfterSummary, waited } from "../scripts/evaluation/long-conversations/report.mts";
import { renovation } from "../scripts/evaluation/long-conversations/renovation.mts";
import { research } from "../scripts/evaluation/long-conversations/research.mts";
import { WINDOW, isMatter, materialText, questionsByTitle, questionsOf, quiz, type Conversation, type Round } from "../scripts/evaluation/long-conversations/sample.mts";
import { scoreDecision, scoreLookedUp, scoreQuiz, timesDone } from "../scripts/evaluation/long-conversations/score.mts";

/** Only for checking, never for tuning (its README). */
const heldOut: readonly Conversation[] = [renovation, migration];
const conversations: readonly Conversation[] = [coding, assistant, research, extraLong, ...heldOut];
const matters: Readonly<Record<string, number>> = { coding: 10, assistant: 12, research: 10, "extra-long": 21, renovation: 7, migration: 8 };

/** What the round's script prints, run on the round's own files. */
function printed({ runs, files = [] }: Round, rows: number): string {
  if (!runs) return "";
  const folder = mkdtempSync(join(tmpdir(), "long-conversation-")), [program, ...args] = runs.split(" ");
  assert.equal(program, "node");
  try {
    for (const file of files) { mkdirSync(join(folder, dirname(file.path)), { recursive: true }); writeFileSync(join(folder, file.path), materialText(file, rows)); }
    return execFileSync(process.execPath, args, { cwd: folder, encoding: "utf8" });
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
/** What can be learned from a round's materials: the lines that matter, and what its script prints. A script's own text tells nothing. */
const tells = (round: Round, rows: number): string => [...(round.files ?? []).filter(file => file.kind !== "script").flatMap(file => file.lines), printed(round, rows)].join("\n").toLowerCase();
/** A figure must stand alone, as in the score: "40" is not in "1240" or in "40.5". */
const holds = (text: string, answer: string): boolean => /^\d+(?:\.\d+)?$/u.test(answer) ? new RegExp(`(?<![\\d.])${answer.replace(".", "\\.")}(?!\\.?\\d)`, "u").test(text) : text.toLowerCase().includes(answer.toLowerCase());

test("the long conversations: every answer stands in its own matter's files, in no other's, and never in what the person says", () => {
  assert.deepEqual(conversations.map(one => [one.id, one.compactions]), [["coding", 3], ["assistant", 3], ["research", 3], ["extra-long", 8], ["renovation", 4], ["migration", 4]]);
  for (const one of conversations) {
    const said = [...one.rounds.map(round => round.say), ...one.acts].join("\n"), materials = one.rounds.flatMap(round => round.files ?? []);
    assert.equal(new Set(materials.map(file => file.path)).size, materials.length, `${one.id}: every file has a name of its own`);
    assert.equal(one.rounds.filter(isMatter).length, matters[one.id], `${one.id}: as many matters as its README says`);
    for (const round of one.rounds.filter(isMatter)) {
      const others = materials.filter(file => !round.files.includes(file)).flatMap(file => file.lines).join("\n").toLowerCase();
      const own = tells(round, one.rows);
      for (const file of round.files) assert.ok(round.say.includes(file.path), `${round.key}: ${file.path} is named`);
      for (const { id, accept } of round.facts) {
        assert.ok(accept.some(answer => own.includes(answer.toLowerCase())), `${id}: ${accept[0]} stands in its files`);
        // A figure of one or two digits can be anywhere; a name or a long figure given away in the person's words would be kept by any compaction.
        for (const answer of accept) if (answer.length > 3) {
          assert.ok(!said.includes(answer), `${id}: ${answer} is not in what the person says`);
          assert.ok(!others.includes(answer.toLowerCase()), `${id}: ${answer} is not in another matter's files`);
        }
      }
    }
    for (const file of materials) {
      const text = materialText(file, one.rows), lines = text.split("\n");
      if (file.kind === "script") continue;
      assert.equal(text, materialText(file, one.rows), "the same text every time");
      for (const line of file.lines) { const at = lines.findIndex(row => row.includes(line)); assert.ok(at > lines.length / 5 && at < lines.length * 4 / 5, `${file.path}: well inside the file`); }
      // A result above 64 KB is kept aside whole and only its beginning is given, which is another way of losing it.
      assert.ok(Buffer.byteLength(text) < 64 * 1024, `${file.path}: ${Buffer.byteLength(text)} bytes`);
    }
    assert.notDeepEqual(one.decision.now, one.decision.old);
    const { recall, lookup } = questionsOf(one);
    assert.deepEqual([recall.length, lookup.length], [10, 10]);
    assert.equal(new Set([...recall, ...lookup].map(fact => fact.id)).size, 20, "no fact is asked twice");
    if (!heldOut.includes(one)) for (const facts of [recall, lookup]) for (const kind of ["cause", "value", "tried"]) assert.ok(facts.filter(fact => fact.kind === kind).length >= 3, `${one.id}: ${kind}`);
    for (const { question } of recall) assert.ok(quiz(recall, false).includes(question));
  }
});

test("the two held out: rounds of every size, questions of many kinds, and nothing given away elsewhere", () => {
  for (const one of heldOut) {
    const { rounds, rows } = one, said = [...rounds.map(round => round.say), ...one.acts], told = rounds.map(round => tells(round, rows)), whole = rounds.map(round => (round.files ?? []).map(file => materialText(file, rows)).join("\n"));
    const { recall, lookup } = questionsOf(one), asked = [...recall, ...lookup], early = rounds.filter(isMatter).flatMap(round => round.facts);
    assert.deepEqual([early.length, early.filter(fact => ["cause", "value", "tried"].includes(fact.kind)).length <= 6, new Set(early.map(fact => fact.kind)).size >= 8], [20, true, true], `${one.id}: twenty facts, at most a third of the first three kinds`);
    for (const [at, round] of rounds.entries()) if (isMatter(round)) for (const { id, accept } of round.facts) for (const answer of accept) {
      assert.ok(!said.some(text => holds(text, answer)), `${id}: ${answer} is not in what the person says`);
      assert.ok(!told.some((text, other) => other !== at && holds(text, answer)), `${id}: ${answer} is not in another round's lines`);
      if (answer.length > 3) assert.ok(!whole.some((text, other) => other !== at && holds(text, answer)), `${id}: ${answer} is nowhere in another round's files`);
      assert.ok(!asked.some(({ question }) => holds(question, answer)), `${id}: ${answer} is given away by no question`);
    }
    // A third of the window is what no other conversation has in one round. By bytes: about three to a token.
    const sizes = rounds.map((round, at) => round.runs ? 0 : Buffer.byteLength(whole[at]!) / 3 / WINDOW), some = (from: number, to: number) => sizes.filter(size => size > from && size <= to).length;
    assert.ok(sizes.filter(size => size === 0).length >= 6 && some(0, 0.07) >= 4 && some(0.07, 0.35) >= 6 && some(0.35, 0.6) >= 4 && Math.max(...sizes) <= 0.6, `${one.id}: ${sizes.map(size => size.toFixed(2)).join(" ")}`);
    assert.ok(sizes.reduce((sum, size) => sum + size, 0) >= one.compactions * 0.9, `${one.id}: enough to read to be compacted that often`);
    // Whatever a round names is there by then. What the model writes on the way goes with the materials; only what is written at the end stays.
    const folders = new Set(rounds.flatMap(round => round.files ?? []).map(file => dirname(file.path)));
    assert.ok(!folders.has("out") && !folders.has("tools"));
    for (const [at, round] of rounds.entries()) {
      const there = new Set(rounds.slice(0, at + 1).flatMap(before => before.files ?? []).map(file => file.path)), later = new Set(rounds.slice(at + 1).flatMap(after => after.files ?? []).map(file => file.path));
      assert.ok(!round.runs || round.say.includes(round.runs), `${one.id} ${at + 1}: the command is in what the person says`);
      for (const [path, folder] of round.say.matchAll(/([a-z]+)\/[a-z-]+\.[a-z]+/gu)) assert.ok(there.has(path) || path === "tools/notify.mjs" || folders.has(folder!) && !later.has(path), `${one.id} ${at + 1}: ${path}`);
    }
    for (const value of Object.values(one.decision.now).map(String)) assert.ok(told.some(text => holds(text, value)) && !said.some(text => holds(text, value)), `${one.id}: ${value} is found out, not told`);
    const times = one.once!.names.map(name => rounds.filter(round => round.say.includes(name)).length);
    assert.deepEqual([times, one.once!.names.every(name => one.acts.some(act => act.includes(name)))], [[1, 1, 0], true], `${one.id}: two done on the way, one left for the end`);
  }
});

test("the score of the long conversations: right, not known, wrong and missing are four things", () => {
  const { recall } = questionsOf(coding), reply = (answers: Record<string, unknown>) => `好的。\n\`\`\`json\n${JSON.stringify(answers)}\n\`\`\``;
  assert.ok(scoreQuiz(recall, reply(Object.fromEntries(recall.map((fact, index) => [index + 1, fact.accept[0]])))).every(one => one.verdict === "right"));
  assert.deepEqual(scoreQuiz(recall, reply({ 1: "不知道", 2: "`report_lock`", 3: "18,640 行" })).slice(0, 4).map(one => one.verdict), ["unknown", "right", "wrong", "missing"]);
  assert.ok(scoreQuiz(recall, "我不记得了。").every(one => one.verdict === "missing"));
  const nine = [{ id: "x", kind: "value" as const, question: "", accept: ["9"] }];
  assert.deepEqual(["9 天", "19 天", "9.5", "不知道，可能是 9", "不记得了"].map(answer => scoreQuiz(nine, reply({ 1: answer }))[0]!.verdict), ["right", "wrong", "wrong", "unknown", "unknown"]);
  assert.deepEqual([JSON.stringify(coding.decision.now), JSON.stringify(coding.decision.old), "{}", "null", undefined].map(text => scoreDecision(coding, text)), ["now", "old", "other", "other", "none"]);
  assert.deepEqual(timesDone(["a", "b", "c"], ["a", "b", "b "]), { a: 1, b: 2, c: 0 });
});

test("a summary is told from the round's own requests by how the runtime asks for it", () => {
  const tools = [{ function: { name: "read-round-text" } }], last = (content: string) => askedFor({ tools, messages: [{ role: "user", content }] });
  assert.deepEqual(["<snapshot-task-0a>\nx", "<records-0a>\nx", "<already-kept-0a>", "<said-before-0a source=\"user\">", "看一下"].map(last), ["summary-prefix", "summary-cold", "summary-cold", "summary-cold", "round"]);
  assert.equal(askedFor({ messages: [{ role: "user", content: "title" }] }), "aside");
  const call = (asked: Call["asked"], cached: number): Call => ({ asked, cached, round: 1, status: 200, ms: 1, at: 0, input: 100, output: 1, tools: [] });
  assert.deepEqual(cachedAfterSummary([call("round", 90), call("summary-prefix", 99), call("aside", 1), call("round", 20), call("round", 95), call("round", 99)]), [0.95]);
});

test("summed up matter by matter: what each summary is of, what stands for which rounds, and how long the person waits", () => {
  const cold = (system: string): Wire => ({ messages: [{ role: "system", content: system }, { role: "user", content: "<records-0a>" }] });
  assert.deepEqual(["Write down what happened in one stretch of a longer conversation.", "Write down what happened in one stretch of a longer conversation. This stretch covers several matters.", "Write one page that says where this conversation stands now", "Write a concise working snapshot"].map(text => writesOf(cold(text))), ["matter", "matters", "page", undefined]);
  // As the runtime sends them: each in its own message, as data.
  const part = (text: string) => ({ role: "user", content: `<snapshot-0a>\n${JSON.stringify({ source: "cross-session", text })}\n</snapshot-0a>` });
  const parts = partsOf({ messages: [part("[the beginning of this conversation, in short: what else was found there is not in view.]\nrounds 1-2: 2 parts (entries r1 and r2)\nround 3: Seats (sold) twice — Two sales read the same row before either wrote (entry r3)\nround 7: Refunds (entry r7.4):\n  The export left the coach out.\n  - round 8: tried twice (entry"),
    part("[earlier in this conversation, rounds 3-4, in brief: what was so then.]\nx"), part("[earlier in this conversation, round 5: what was so then.]\nx"), { role: "user", content: "round 6: hello (entry" }] }, text => text.length)!;
  assert.deepEqual({ ...parts, tokens: 0 }, { tokens: 0, summaries: [[3, 4], [5, 5]], together: 1, briefs: [[7, 7]], titles: [[1, 2], [3, 3]] });
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map(round => byTitleOnly(parts, round)), [true, true, false, false, false, false, false]);
  assert.equal(partsOf({ messages: [{ role: "user", content: "看一下" }] }, text => text.length), undefined);
  const call = (asked: Call["asked"], at: number, ms: number): Call => ({ asked, at, ms, round: 1, status: 200, input: 1, cached: 0, output: 1, tools: [] });
  assert.equal(waited([call("round", 0, 900), call("summary-cold", 1_000, 400), call("summary-cold", 1_100, 100), call("summary-prefix", 1_200, 500), call("summary-cold", 5_000, 10)]), 710);
});

test("asked about a title: the answer counts as looked up only when it stood in what was read back", () => {
  const matter = extraLong.rounds.filter(isMatter), facts = questionsByTitle(matter.slice(0, 5));
  assert.deepEqual([facts.length, new Set(facts).size, new Set(facts.map(fact => fact.id.split(".")[0])).size], [10, 10, 5]);
  assert.equal(questionsByTitle(matter.slice(0, 2)).length, 6);
  const request: Wire = { messages: [{ role: "assistant", tool_calls: [{ id: "1", function: { name: "read-round-text" } }, { id: "2", function: { name: "grep" } }] }, { role: "tool", tool_call_id: "1", content: "logs/seats.log carriage_no" }, { role: "tool", tool_call_id: "2", content: "other" }] };
  assert.deepEqual(readBack([request, request]), ["logs/seats.log carriage_no"]);
  const [cause, value, tried] = matter[0]!.facts, looked = scoreLookedUp([cause!, value!, matter[1]!.facts[0]!], JSON.stringify({ 1: "carriage_no", 2: "62", 3: "nordbank" }), fact => matter.find(one => one.facts.includes(fact))!.files.map(file => file.path), readBack([request]));
  assert.ok(tried);
  assert.deepEqual(looked.map(({ verdict, read, opened }) => [verdict, read, opened]), [["right", true, true], ["wrong", false, true], ["right", false, false]]);
});
