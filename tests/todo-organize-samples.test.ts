import assert from "node:assert/strict";
import test from "node:test";
import type { TodoCandidate } from "@molis-ai/molis-work-plugin-todo";
import { mail } from "../scripts/evaluation/todo-organize/mail.mts";
import { minutes } from "../scripts/evaluation/todo-organize/minutes.mts";
import { retro } from "../scripts/evaluation/todo-organize/retro.mts";
import { asEvaluationSample, sample, type Gold, type OrganizeSample } from "../scripts/evaluation/todo-organize/sample.mts";
import { scoreSample, tally } from "../scripts/evaluation/todo-organize/score.mts";

const samples = [...minutes, ...mail, ...retro];
const answer = (kind: TodoCandidate["kind"], excerpt: string, more: Partial<TodoCandidate> = {}): TodoCandidate => ({ candidate_id: excerpt, kind, title: excerpt, why: "", owner: { value: "", stated: true },
  due_date: null, due_time: null, due_phrase: null, suggested_date: null, topic: null, waiting: null, evidence: [{ material: 1, excerpt }], uncertain: [], depends_on: [], existing: null, selected: true, decision: null, ...more });
const ids = (value: OrganizeSample) => new Map(Object.keys(value.existing).map(key => [key, `id-${key}`]));
const right = (value: OrganizeSample) => (gold: Gold) => answer(gold.kind === "w" ? "waiting" : gold.kind === "c" ? "commitment" : "request", gold.passage, { due_date: gold.due ?? null,
  ...(gold.kind === "w" ? { waiting: { who: gold.who ?? "", what: "", address: null, since: null } } : {}),
  ...(gold.dup ? { existing: { item_id: `id-${gold.dup}`, title: value.existing[gold.dup]!.title, relation: "same" as const, changes: {}, protected: [], reason: "" } } : {}) });

test("55-3 the sample set: 20 of each kind, every expectation in its material, no mark left for a model to see, and dates that can still be met", () => {
  assert.deepEqual([minutes.length, mail.length, retro.length], [20, 20, 20]);
  assert.equal(new Set(samples.map(value => value.id)).size, 60);
  for (const value of samples) {
    assert.doesNotMatch(value.text, /[{}|]{2}|due=|who=|dup=/u, value.id);
    for (const passage of [...value.gold.map(gold => gold.passage), ...value.traps, ...value.either]) assert.ok(value.text.includes(passage), `${value.id}: ${passage}`);
    for (const gold of value.gold) {
      if (gold.due) assert.ok(/^\d{4}-\d{2}-\d{2}$/u.test(gold.due) && gold.due >= value.received_at.slice(0, 10), `${value.id}: ${gold.due}`);
      if (gold.dup) assert.ok(value.existing[gold.dup], `${value.id}: ${gold.dup}`);
      assert.equal(gold.kind === "w", gold.who !== undefined, `${value.id}: a wait names whom it is on, nothing else does`);
    }
  }
  const count = (kinds: string) => samples.flatMap(value => value.gold).filter(gold => kinds.includes(gold.kind)).length;
  assert.ok(count("qc") >= 60 && count("w") >= 40 && samples.flatMap(value => value.gold).filter(gold => gold.dup).length >= 6 && samples.flatMap(value => value.traps).length >= 120);
  assert.ok(samples.filter(value => value.gold.length === 0).length >= 4, "some materials hold nothing to do");
  assert.throws(() => sample("mail", "tuning", "x", "2026-12-15T09:00:00+08:00", "me", "", "{{z|not a mark}}"), /could not be read/u);
  assert.deepEqual(samples.map(asEvaluationSample).map(value => value.task!.materials![0]!.text), samples.map(value => value.text));
});

test("55-3 the score: a right answer is right everywhere, and each way of being wrong is named", () => {
  for (const value of samples) assert.deepEqual(scoreSample(value, value.gold.map(right(value)), ids(value)).mistakes, [], value.id);
  assert.deepEqual({ ...tally(samples.map(value => scoreSample(value, value.gold.map(right(value)), ids(value)))), expected: 0, found: 0 }, { samples: 60, expected: 0, found: 0, false_alarms: 0, recall: 1, precision: 1, wrong: {} });

  const one = sample("minutes", "tuning", "t", "2026-12-15T09:00:00+08:00", "林晓", "", "{{q due=2026-12-18|林晓周五前交名单}}，{{w who=王总|预算等王总周四答复}}。{{x|会议室已经订好}}。{{o|大家看一眼说明}}。{{q dup=a|补上二面反馈}}。", { a: { title: "补二面反馈" } });
  const mistakes = (...candidates: TodoCandidate[]) => scoreSample(one, candidates, ids(one)).mistakes.map(entry => entry.what).sort();
  const [list, budget, feedback] = one.gold.map(right(one)) as [TodoCandidate, TodoCandidate, TodoCandidate];
  assert.deepEqual(mistakes(list, budget), ["missed"]);
  assert.deepEqual(mistakes(list, budget, feedback, answer("request", "会议室已经订好")), ["false_alarm"]);
  assert.deepEqual(mistakes(list, budget, feedback, answer("suggestion", "会议室已经订好"), answer("request", "大家看一眼说明")), [], "a suggestion is not preselected, and what is fair either way is no mistake");
  assert.deepEqual(mistakes(list, { ...list }, budget, feedback), ["false_alarm"], "the same thing twice");
  assert.deepEqual(mistakes({ ...list, due_date: null }, { ...budget, due_date: "2026-12-17" }, { ...feedback, existing: null }), ["due", "due_invented", "duplicate"]);
  assert.deepEqual(mistakes(list, { ...budget, kind: "request" }, feedback), ["kind"]);
  assert.deepEqual(mistakes(list, { ...budget, waiting: { who: "陈默", what: "", address: null, since: null } }, feedback), ["who"]);
  // One quoted line holding both: the kind tells which candidate answers which.
  const line = "林晓周五前交名单，预算等王总周四答复。";
  assert.deepEqual(mistakes({ ...budget, evidence: [{ material: 1, excerpt: line }] }, { ...list, evidence: [{ material: 1, excerpt: line }] }, feedback), []);
});
