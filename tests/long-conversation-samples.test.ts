import assert from "node:assert/strict";
import test from "node:test";
import { assistant } from "../scripts/evaluation/long-conversations/assistant.mts";
import { coding } from "../scripts/evaluation/long-conversations/coding.mts";
import { extraLong } from "../scripts/evaluation/long-conversations/extra-long.mts";
import { askedFor, type Call } from "../scripts/evaluation/long-conversations/model.mts";
import { cachedAfterSummary } from "../scripts/evaluation/long-conversations/report.mts";
import { research } from "../scripts/evaluation/long-conversations/research.mts";
import { isMatter, materialText, questionsOf, quiz, type Conversation } from "../scripts/evaluation/long-conversations/sample.mts";
import { scoreDecision, scoreQuiz, timesDone } from "../scripts/evaluation/long-conversations/score.mts";

const conversations: readonly Conversation[] = [coding, assistant, research, extraLong];
const matters: Readonly<Record<string, number>> = { coding: 10, assistant: 12, research: 10, "extra-long": 21 };

test("the long conversations: every answer stands in its own matter's files, in no other's, and never in what the person says", () => {
  assert.deepEqual(conversations.map(one => [one.id, one.compactions]), [["coding", 3], ["assistant", 3], ["research", 3], ["extra-long", 8]]);
  for (const one of conversations) {
    const said = [...one.rounds.map(round => round.say), ...one.acts].join("\n"), materials = one.rounds.flatMap(round => round.files ?? []);
    assert.equal(new Set(materials.map(file => file.path)).size, materials.length, `${one.id}: every file has a name of its own`);
    assert.equal(one.rounds.filter(isMatter).length, matters[one.id], `${one.id}: as many matters as its README says`);
    for (const round of one.rounds.filter(isMatter)) {
      const others = materials.filter(file => !round.files.includes(file)).flatMap(file => file.lines).join("\n").toLowerCase();
      const own = round.files.flatMap(file => file.lines).join("\n").toLowerCase();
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
      assert.equal(text, materialText(file, one.rows), "the same text every time");
      for (const line of file.lines) { const at = lines.findIndex(row => row.includes(line)); assert.ok(at > lines.length / 5 && at < lines.length * 4 / 5, `${file.path}: well inside the file`); }
      // A result above 64 KB is kept aside whole and only its beginning is given, which is another way of losing it.
      assert.ok(Buffer.byteLength(text) < 64 * 1024, `${file.path}: ${Buffer.byteLength(text)} bytes`);
    }
    assert.notDeepEqual(one.decision.now, one.decision.old);
    const { recall, lookup } = questionsOf(one);
    assert.deepEqual([recall.length, lookup.length], [10, 10]);
    assert.equal(new Set([...recall, ...lookup].map(fact => fact.id)).size, 20, "no fact is asked twice");
    for (const facts of [recall, lookup]) for (const kind of ["cause", "value", "tried"]) assert.ok(facts.filter(fact => fact.kind === kind).length >= 3, `${one.id}: ${kind}`);
    for (const { question } of recall) assert.ok(quiz(recall, false).includes(question));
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
  assert.deepEqual(["<snapshot-task-0a>\nx", "<records-0a>\nx", "<already-kept-0a>", "看一下"].map(last), ["summary-prefix", "summary-cold", "summary-cold", "round"]);
  assert.equal(askedFor({ messages: [{ role: "user", content: "title" }] }), "aside");
  const call = (asked: Call["asked"], cached: number): Call => ({ asked, cached, round: 1, status: 200, ms: 1, input: 100, output: 1, tools: [] });
  assert.deepEqual(cachedAfterSummary([call("round", 90), call("summary-prefix", 99), call("aside", 1), call("round", 20), call("round", 95), call("round", 99)]), [0.95]);
});
