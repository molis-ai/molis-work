import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { EvaluationSampleView, EvaluationTask } from "@molis-ai/molis-work-contracts/services/evaluation";
import { answerInRoom, type RoomModel } from "@molis-ai/molis-work-app-local-host/testing";
import { isolatedEvalHome } from "@molis-ai/molis-work-service-evaluation/harness";
import { scriptedModelServer, type ScriptedCall } from "./fixtures/connector-assistant-model.js";
import { writeExpenses } from "./fixtures/studio-expenses.js";
import { act, finish, handTo, openStep, saidIn, type StudioBody } from "./fixtures/studio-world.js";

// 114-3b: a question has a plugin made from one message, in a room of its own, and then uses it. The Studio, its sandbox, the installation and the
// Assistant are the real ones; only the model's replies are the test's.

const KEY = "studio-room-key-never-written-down";
type Turn = (body: StudioBody) => ScriptedCall | string | Promise<ScriptedCall | string>;
type Script = Partial<Record<"lead" | "qa" | "assistant", Turn[]>>;
const PROMPTS = { lead: "You are the creation assistant.", qa: "You are QA." } as const;

const sampleOf = (task: EvaluationTask): EvaluationSampleView => ({ sample_id: "bank.studio.test", version: 1, title: "报销小本", purpose: "tuning", work_mode: "assistant", initial_intent: "", query: {}, frozen_digest: "d",
  hold_id: null, held_record_count: 0, created_at: "2026-12-30T00:00:00.000Z", expectations: [], task });

/** A room whose model answers each role in order; one that runs out ends its steps, then its turn. */
async function room(t: TestContext, script: (draft: () => { build_uuid: string; folder: string; plugin_uuid: string }) => Script) {
  const { home, remove } = isolatedEvalHome();
  t.after(() => remove());
  const drafts = join(home, "projects/personal/plugin-files/plugin-studio/drafts");
  const draft = () => {
    const build_uuid = readdirSync(drafts)[0]!, folder = join(drafts, build_uuid);
    return { build_uuid, folder, plugin_uuid: (JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8")) as { plugin_uuid: string }).plugin_uuid };
  };
  const turns = script(draft), asked: { who: string; body: StudioBody }[] = [];
  const { base } = await scriptedModelServer(t, async raw => {
    const body = raw as unknown as StudioBody, all = JSON.stringify(body), who = all.includes(PROMPTS.qa) ? "qa" : all.includes(PROMPTS.lead) ? "lead" : "assistant";
    asked.push({ who, body });
    return await (turns[who]?.shift() ?? (who === "assistant" ? () => "好了。" : finish))(body);
  });
  const now = new Date().toISOString();
  const model: RoomModel = { api_key: KEY, model: { model_id: "fixture", enabled: true }, provider: { provider_id: "setup-fixture", display_name: "Fixture", base_url: base, api_format: "anthropic-messages",
    credential_ref: "fixture-ref", enabled: true, prompt_cache: "best-effort", thinking: "off", models: [{ model_id: "fixture", enabled: true }], created_at: now, updated_at: now } };
  return { home, asked, answer: (task: EvaluationTask, signal?: AbortSignal) => answerInRoom(home, sampleOf(task), model, signal) };
}

const versionIn = (body: StudioBody): string => [...saidIn(body).matchAll(/latest working build: ([0-9a-f]{16})|version\\*":\s*\\*"([0-9a-f]{16})/gu)].map(([, told, built]) => told ?? built!).at(-1)!;
const requirements = [{ statement: "记得下一笔", expected: "清单里多一笔" }, { statement: "月底提醒", expected: "25 号收到提醒" }];
/** The team as it would work: the list, the plugin's files, a build, and QA with these findings. */
const team = (draft: () => { build_uuid: string; folder: string; plugin_uuid: string }, second: "passed" | "unverifiable"): Script => ({
  lead: [() => act("plugin_builder.requirements.save", { build_uuid: draft().build_uuid, requirements, title: "报销小本" }),
    async () => { const { folder, plugin_uuid, build_uuid } = draft(); await writeExpenses(folder, plugin_uuid); return act("plugin_builder.build", { build_uuid }); },
    () => openStep("check"), () => handTo("qa", "Verify r1 and r2"), () => "QA is on it."],
  qa: [() => act("plugin_builder.sandbox.test", { build_uuid: draft().build_uuid }), body => act("plugin_builder.qa.record", { build_uuid: draft().build_uuid, version: versionIn(body), findings: [
    { requirement_id: "r1", result: "passed", evidence: "Added one and listed it." }, { requirement_id: "r2", result: second, evidence: "The 25th does not come in a sandbox." }] }), () => "Recorded."],
  assistant: [() => ({ name: "change-capability", input: { capability_id: "expenses.add", provider_id: draft().plugin_uuid, input: { name: "打车", day: "11/14", amount: 128.5 } } }),
    () => ({ name: "read-capability", input: { capability_id: "expenses.list", provider_id: draft().plugin_uuid, input: {} } }), () => "现在一共 128.50。"],
});
const make = { locale: "zh", words: "帮我做个能一直记下去的报销小本。" };
const filesUnder = (root: string): string[] => readdirSync(root, { recursive: true, encoding: "utf8" }).map(name => join(root, name)).filter(path => statSync(path, { throwIfNoEntry: false })?.isFile());

test("114-3b a plugin is made from one message, put into the person's space and used by the Assistant there, and the key is never on disk", { timeout: 180_000 }, async t => {
  const { answer, asked, home } = await room(t, draft => team(draft, "passed"));
  const { answer: left, work } = await answer({ make, turns: ["再记一笔打车 128.50，然后告诉我现在一共多少。"] });
  assert.equal(left.made?.ended, "made", JSON.stringify(left.made));
  assert.equal(left.made.installed, true);
  assert.equal(left.made.name, "报销小本");
  assert.deepEqual(left.made.requirements.map(({ statement, result }) => [statement, result]), [["记得下一笔", "passed"], ["月底提醒", "passed"]]);
  assert.match(left.reply, /128\.50/u);
  const calls = work.records.filter(record => record.fact === "action.call").map(record => [record.provider_id === left.made!.plugin_id, record.detail.action, record.outcome]);
  assert.deepEqual(calls, [[true, "expenses.add", "succeeded"], [true, "expenses.list", "succeeded"]], "what is scored is what was done with it, not how it was made");
  assert.ok(saidIn(asked.find(({ who }) => who === "lead")!.body).includes(make.words));
  for (const file of filesUnder(home)) assert.ok(!readFileSync(file).includes(KEY), `${file} holds the model's key`);
});

test("114-3b what QA could not check in the sandbox is the person's to try, and is told apart from what was seen to work", { timeout: 180_000 }, async t => {
  const { answer } = await room(t, draft => team(draft, "unverifiable"));
  const { answer: left } = await answer({ make, turns: ["记一笔打车 128.50。"] });
  assert.deepEqual([left.made?.ended, left.made?.installed], ["to_try", true]);
  assert.deepEqual(left.made!.requirements[1], { ...requirements[1], result: "unverifiable", evidence: "The 25th does not come in a sandbox." });
});

test("114-3b the person takes the Studio's pick, answers what they can and gives up where only they could know", { timeout: 180_000 }, async t => {
  const pick = { build_uuid: "", title: "报销小本", steps: [], pages: [], rules: [], uses: [], options: [{ title: "一个月一张清单", why: "和你现在那张表最像。" }, { title: "按出差归好", why: "一趟花了多少，一眼看到。" }] };
  const ask = (question: object) => ({ name: "ask-user", input: { why: "要先定这一件。", questions: [question] } });
  const { answer, asked } = await room(t, draft => ({ lead: [
    () => ask({ prompt: "报销单抬头写什么？", options: [{ label: "个人" }, { label: "公司", recommended: true }] }),
    () => act("plugin_builder.plan.save", { ...pick, build_uuid: draft().build_uuid }), () => "两种做法，你挑一个。", () => ask({ id: "limit", type: "number", prompt: "每月上限多少？" })] }));
  const { answer: left } = await answer({ make, turns: ["记一笔打车 128.50。"] });
  assert.equal(left.made?.ended, "asked");
  assert.equal(left.made.installed, false);
  assert.deepEqual(left.made.answered, [{ asked: "报销单抬头写什么？", answer: "公司" }, { asked: "一个月一张清单 / 按出差归好", answer: "一个月一张清单" }, { asked: left.made.answered[2]!.asked, answer: "" }]);
  assert.equal(left.reply, "", "there is nothing to use");
  assert.equal(asked.some(({ who }) => who === "assistant"), false);
  assert.ok(asked.some(({ body }) => saidIn(body).includes("就按「一个月一张清单」做。")), "the pick is said as the page says it");
});

test("114-3b stopping a question that is being made ends its team with it", { timeout: 120_000 }, async t => {
  const stop = new AbortController();
  const { answer, asked } = await room(t, () => ({ lead: [() => { setTimeout(() => stop.abort(), 50); return openStep("wait"); }] }));
  await assert.rejects(answer({ make, turns: ["记一笔。"] }, stop.signal), (error: unknown) => (error as Error).name === "AbortError");
  const then = asked.length;
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(asked.length, then, "nobody goes on once the room is closed");
});
