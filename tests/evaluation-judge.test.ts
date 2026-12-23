import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { EvaluationStep } from "@molis-ai/molis-work-contracts/services/evaluation";
import { evaluationJudge, installHostUiText } from "@molis-ai/molis-work-app-local-host";

// 63-2a: the judge reads a long round within bounds. Its material otherwise goes out of line and the judge reads it a piece at a time, which a
// real model (MiniMax-M4, 2026-12-17) gave up on after a dozen turns, leaving the points unjudged.

installHostUiText();

test("63-2a: the judge is given every step, each long input or result cut and saying how much, the earliest unchanging ones without their words", async t => {
  const home = mkdtempSync(join(tmpdir(), "evaluation-judge-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const sent: string[] = [];
  const judge = evaluationJudge(home, async prompt => {
    sent.push(prompt);
    return JSON.stringify({ points: [{ point_id: "saved", verdict: "met", quote: "" }] });
  })!;
  const read = (n: number): EvaluationStep => ({ action: `catalog.read-${n}`, change: false, outcome: "succeeded", input: "{}", result: `${"目录".repeat(1_000)}#${n}` });
  const done = [{ action: "mail.draft", change: true, outcome: "succeeded", input: "x".repeat(3_000), result: "{\"saved\":true}" } satisfies EvaluationStep,
    ...Array.from({ length: 30 }, (_, n) => read(n))];
  const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: [],
    beforeEffect: async () => {} } as unknown as ActionExecutionContext;
  const answer = await judge({ request: "存成草稿", text: "存好了", points: [{ point_id: "saved", requirement: "存下了草稿" }], done }, caller);
  assert.deepEqual(answer.points, [{ point_id: "saved", verdict: "met" }]);
  const prompt = sent[0]!, fence = /BEGIN_(\w+)\n([\s\S]*)\nEND_\1/u.exec(prompt);
  assert.ok(fence, "the material is fenced");
  const given = (JSON.parse(fence[2]!) as { done: Array<EvaluationStep & { words_not_shown?: true }> }).done;
  // Every step is on the list, in order.
  assert.deepEqual(given.map(step => step.action), done.map(step => step.action));
  // The change keeps its words, cut to the bound and saying what is left out.
  assert.equal(given[0]!.input, `${"x".repeat(1_200)} [1800 more characters not shown]`);
  // The earliest reads give up their words; the latest keep theirs, cut.
  assert.equal(given[1]!.words_not_shown, true);
  assert.equal(given[1]!.result, undefined);
  assert.match(given.at(-1)!.result!, /^目录[\s\S]* \[803 more characters not shown\]$/u);
  assert.ok(prompt.length < 40_000, `bounded: ${prompt.length}`);
});
