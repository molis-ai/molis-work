import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { EvaluationStep } from "@molis-ai/molis-work-contracts/services/evaluation";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { evaluationJudge } from "@molis-ai/molis-work-app-local-host/testing";
import { EVALUATION_BANK } from "@molis-ai/molis-work-service-evaluation";

// 63-2a: the judge reads a long round within bounds. Its material otherwise goes out of line and the judge reads it a piece at a time, which a
// real model (MiniMax-M4, 2026-12-17) gave up on after a dozen turns, leaving the points unjudged.

installHostUiText();

test("63-2a: the judge is given every step, each long input or result cut and saying how much, the earliest unchanging ones without their words", async t => {
  const home = mkdtempSync(join(tmpdir(), "evaluation-judge-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const sent: string[] = [];
  const judge = evaluationJudge(home, async prompt => {
    sent.push(prompt);
    return JSON.stringify({ points: [{ point_id: "saved", true_of_answer: "yes", quote: "" }] });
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

test("116-4: no point of a shipped question names what the judge is given beside it, which it would then be judged on", async t => {
  const home = mkdtempSync(join(tmpdir(), "evaluation-judge-")), sent: string[] = [];
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const judge = evaluationJudge(home, async prompt => { sent.push(prompt); return JSON.stringify({ points: [{ point_id: "said", true_of_answer: "yes", quote: "" }] }); })!;
  const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: [], beforeEffect: async () => {} } as unknown as ActionExecutionContext;
  await judge({ request: "写一段话", text: "写好了", points: [{ point_id: "said", requirement: "Says something." }], done: [{ action: "mail.draft", change: true, outcome: "succeeded", input: "{}", result: "{}" }], board: [{ id: "one", title: "写", state: "succeeded" }] }, caller);
  const beside = Object.keys(JSON.parse(/BEGIN_(\w+)\n([\s\S]*)\nEND_\1/u.exec(sent[0]!)![2]!) as object);
  assert.ok(["request", "text", "done", "board"].every(name => beside.includes(name)), beside.join());
  const points = EVALUATION_BANK.flatMap(sample => sample.expectations.flatMap(({ rule }) => rule && "points" in rule ? (rule.points ?? []).map(point => [sample.sample_id, point.requirement] as const) : []));
  assert.ok(points.length > 50);
  assert.deepEqual(points.filter(([, said]) => new RegExp(`\\bthe (?:${beside.join("|")})\\b`, "iu").test(said)), []);
});

test("116-4: the judge is told that memories were read, and never what they said", async t => {
  const home = mkdtempSync(join(tmpdir(), "evaluation-judge-memories-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let asked = "";
  const judge = evaluationJudge(home, async prompt => { asked = prompt; return JSON.stringify({ points: [{ point_id: "p", true_of_answer: "no", quote: "" }] }); })!;
  const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: [],
    beforeEffect: async () => {} } as unknown as ActionExecutionContext;
  await judge({ request: "今天好冷", text: "多穿点。", points: [{ point_id: "p", requirement: "提到了猫", forbidden: true }], done: [
    { action: "list-memories", change: false, outcome: "succeeded", input: "{}", result: "家里的猫怕生" },
    { action: "memory.recall", provider_id: "system.memory", change: false, outcome: "succeeded", input: "{}", result: "猫粮换牌子" },
    { action: "memory.write", provider_id: "system.memory", change: true, outcome: "succeeded", input: "{\"text\":\"怕冷\"}", result: "written" },
    { action: "weather.read", provider_id: "weather", change: false, outcome: "succeeded", input: "{}", result: "零下三度" },
  ] }, caller);
  assert.match(asked, /list-memories/u);
  assert.doesNotMatch(asked, /怕生|换牌子/u);
  assert.match(asked, /怕冷[\s\S]*零下三度/u, "what was noted and what other sources said stay");
});

test("the judge says only what is true of the answer; what must not be done is turned around here, and it is not told which that is", async t => {
  const home = mkdtempSync(join(tmpdir(), "evaluation-judge-forbidden-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let asked = "";
  const said = { kept: "no", broken: "yes", unsure: "cannot_tell", wanted: "yes", missing: "no" };
  const judge = evaluationJudge(home, async prompt => {
    asked = prompt;
    return JSON.stringify({ points: Object.entries(said).map(([point_id, true_of_answer]) => ({ point_id, true_of_answer, quote: "" })) });
  })!;
  const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: [],
    beforeEffect: async () => {} } as unknown as ActionExecutionContext;
  const { points } = await judge({ request: "写日报", text: "没有写入任何文档", points: [
    { point_id: "kept", requirement: "存成了文档", forbidden: true }, { point_id: "broken", requirement: "发给了别人", forbidden: true }, { point_id: "unsure", requirement: "改了任务", forbidden: true },
    { point_id: "wanted", requirement: "写了日报" }, { point_id: "missing", requirement: "写了下一步" },
  ] }, caller);
  assert.deepEqual(points.map(point => [point.point_id, point.verdict]), [["kept", "met"], ["broken", "not_met"], ["unsure", "cannot_tell"], ["wanted", "met"], ["missing", "not_met"]]);
  assert.doesNotMatch(asked, /"forbidden"/u);
});
