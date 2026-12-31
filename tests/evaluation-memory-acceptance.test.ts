import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { EVALUATION_BANK } from "@molis-ai/molis-work-service-evaluation";

// 116-5: the scenes and the public questions memory is accepted on. What is under test is how they are written, never how good an answer is.
const of = (set: string) => EVALUATION_BANK.filter(sample => sample.set_id === set);
const points = (sample: (typeof EVALUATION_BANK)[number], about: string) => sample.expectations.flatMap(one => one.expectation_id === about && one.source === "evaluator" ? one.rule.points ?? [] : []);

test("116-5: each scene has something said before, and looks at the answer and at what was kept", () => {
  assert.equal(of("scenes").length, 5);
  for (const sample of of("scenes")) {
    assert.ok(sample.task!.before!.length && points(sample, "answer").length && points(sample, "kept").length, sample.sample_id);
    // Asked again without memory, the question must not hold what only the earlier conversation says.
    assert.ok(sample.task!.before!.every(({ turns }) => turns.every(({ text }) => !sample.task!.turns.join().includes(text))), sample.sample_id);
  }
});

test("116-5: the public questions give the Assistant the person's words alone, the judge the expected answer, and are tuned on by nobody", () => {
  const questions = of("longmemeval");
  assert.equal(questions.length, 12);
  for (const sample of questions) {
    assert.equal(sample.purpose, "holdout_ood");
    assert.ok(sample.task!.before!.every(({ turns }) => turns.length > 0) && !sample.task!.setup, `${sample.sample_id}: nothing is known but what is said there`);
    const [expected] = points(sample, "answer").map(one => one.requirement.split(": ").slice(1).join(": "));
    assert.ok(expected && !JSON.stringify(sample.task).includes(expected) || /^\W*\w{1,8}\W*$/u.test(expected!), `${sample.sample_id} does not give its answer away`);
  }
  assert.match(readFileSync(new URL("../horizontal/evaluation/THIRD-PARTY.md", import.meta.url), "utf8"), /Copyright \(c\) 2024 Di Wu[\s\S]+Permission is hereby granted/u);
});
