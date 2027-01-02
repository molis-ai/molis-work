import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test, { type TestContext } from "node:test";
import type { EvaluationSampleView, EvaluationTask } from "@molis-ai/molis-work-contracts/services/evaluation";
import { answerInRoom, connectionBreaks, evaluationBench, readKeptPackage, type RoomModel } from "@molis-ai/molis-work-app-local-host/testing";
import { parsePluginPackage } from "@molis-ai/molis-work-plugin-runtime";
import { locateBrowser } from "@molis-ai/molis-work-service-browser";
import { isolatedEvalHome } from "@molis-ai/molis-work-service-evaluation/harness";
import { scriptedModelServer, type ScriptedCall } from "./fixtures/connector-assistant-model.js";
import { writeExpenses } from "./fixtures/studio-expenses.js";
import { act, file, finish, handTo, openStep, saidIn, type StudioBody } from "./fixtures/studio-world.js";

// 114-3b: a question has a plugin made from one message, in a room of its own, and then uses it. The Studio, its sandbox, the installation and the
// Assistant are the real ones; only the model's replies are the test's.

const KEY = "studio-room-key-never-written-down";
type Turn = (body: StudioBody) => ScriptedCall | string | Promise<ScriptedCall | string>;
type Script = Partial<Record<"lead" | "qa" | "assistant", Turn[]>>;
const PROMPTS = { lead: "You are the creation assistant.", qa: "You are QA." } as const;

const sampleOf = (task: EvaluationTask): EvaluationSampleView => ({ sample_id: "bank.studio.test", version: 1, title: "报销小本", purpose: "tuning", work_mode: "assistant", initial_intent: "", query: {}, frozen_digest: "d",
  hold_id: null, held_record_count: 0, created_at: "2026-12-30T00:00:00.000Z", expectations: [], task });

/** A model that answers each role in order; one that runs out ends its steps, then its turn. `homeOf`: the room it is asked from. */
async function scripted(t: TestContext, homeOf: () => string, script: (draft: () => { build_uuid: string; folder: string; plugin_uuid: string }) => Script) {
  const draft = () => {
    const drafts = join(homeOf(), "projects/personal/plugin-files/plugin-studio/drafts"), build_uuid = readdirSync(drafts)[0]!, folder = join(drafts, build_uuid);
    return { build_uuid, folder, plugin_uuid: (JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8")) as { plugin_uuid: string }).plugin_uuid };
  };
  const turns = script(draft), asked: { who: string; body: StudioBody }[] = [];
  const { base } = await scriptedModelServer(t, async raw => {
    const body = raw as StudioBody & typeof raw, all = JSON.stringify(body), who = all.includes(PROMPTS.qa) ? "qa" : all.includes(PROMPTS.lead) ? "lead" : "assistant";
    asked.push({ who, body });
    return await (turns[who]?.shift() ?? (who === "assistant" ? () => "好了。" : finish))(body);
  });
  const now = new Date().toISOString();
  const model: RoomModel = { api_key: KEY, model: { model_id: "fixture", enabled: true }, provider: { provider_id: "setup-fixture", display_name: "Fixture", base_url: base, api_format: "anthropic-messages",
    credential_ref: "fixture-ref", enabled: true, prompt_cache: "best-effort", thinking: "off", models: [{ model_id: "fixture", enabled: true }], created_at: now, updated_at: now } };
  return { asked, model };
}
async function room(t: TestContext, script: Parameters<typeof scripted>[2]) {
  const { home, remove } = isolatedEvalHome();
  t.after(() => remove());
  const { asked, model } = await scripted(t, () => home, script);
  return { home, asked, answer: (task: EvaluationTask, signal?: AbortSignal) => answerInRoom(home, sampleOf(task), model, signal) };
}

const versionIn = (body: StudioBody): string => [...saidIn(body).matchAll(/latest working build: ([0-9a-f]{16})|version\\*":\s*\\*"([0-9a-f]{16})/gu)].map(([, told, built]) => told ?? built!).at(-1)!;
const requirements = [{ statement: "记得下一笔", expected: "清单里多一笔" }, { statement: "月底提醒", expected: "25 号收到提醒" }];
/** What the Host does itself before it counts a pass. */
const run = [{ kind: "invoke", capability_id: "expenses.add", input: { name: "午餐", day: "11/11", amount: 86 }, checks: [{ path: ["added"], equals: "午餐" }] }];
/** The team as it would work: the list, the plugin's files, a build, and QA with these findings. */
const team = (draft: () => { build_uuid: string; folder: string; plugin_uuid: string }, second: "passed" | "unverifiable"): Script => ({
  lead: [() => act("plugin_builder.requirements.save", { build_uuid: draft().build_uuid, requirements: requirements.map(one => ({ via: "action", where: "Its page", keeps: "plugin", ...one })), title: "报销小本" }),
    async () => { const { folder, plugin_uuid, build_uuid } = draft(); await writeExpenses(folder, plugin_uuid); return act("plugin_builder.build", { build_uuid }); },
    () => openStep("check"), () => handTo("qa", "Verify r1 and r2"), () => "QA is on it."],
  qa: [() => act("plugin_builder.sandbox.test", { build_uuid: draft().build_uuid }), body => act("plugin_builder.qa.record", { build_uuid: draft().build_uuid, version: versionIn(body), findings: [
    { requirement_id: "r1", result: "passed", run, evidence: "Added one and listed it." }, { requirement_id: "r2", result: second, ...(second === "passed" ? { run } : {}), evidence: "The 25th does not come in a sandbox." }] }), () => "Recorded."],
  assistant: [() => ({ name: "change-capability", input: { capability_id: "expenses.add", provider_id: draft().plugin_uuid, input: { name: "打车", day: "11/14", amount: 128.5 } } }),
    () => ({ name: "read-capability", input: { capability_id: "expenses.list", provider_id: draft().plugin_uuid, input: {} } }), () => "现在一共 128.50。"],
});
const make = { locale: "zh", words: "帮我做个能一直记下去的报销小本。" };
const filesUnder = (root: string): string[] => readdirSync(root, { recursive: true, encoding: "utf8" }).map(name => join(root, name)).filter(path => statSync(path, { throwIfNoEntry: false })?.isFile());

test("114-3b a plugin is made from one message, put into the person's space and used by the Assistant there, and the key is never on disk", { timeout: 180_000 }, async t => {
  const { answer, asked, home } = await room(t, draft => team(draft, "passed"));
  const { answer: left, work, package: bundle } = await answer({ make, turns: ["再记一笔打车 128.50，然后告诉我现在一共多少。"] });
  assert.equal(left.made?.ended, "made", JSON.stringify(left.made));
  assert.equal(left.made.installed, true);
  assert.equal(left.made.name, "报销小本");
  assert.deepEqual(left.made.checks, [{ passed: 2, failed: 0, unverifiable: 0 }], "it was right the first time QA looked");
  assert.ok(left.made.usage.model_requests >= 8, "what making it cost is told apart from what using it did");
  assert.deepEqual(readKeptPackage(parsePluginPackage(bundle!).payload).manifest.plugin_uuid, left.made.plugin_id, "the person can be handed what was made");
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
  assert.ok(asked.some(({ body }) => saidIn(body).includes("请按「一个月一张清单」方案开始构建。")), "the pick is said as the page says it");
});

test("114-3b what the Studio asks in plain words before it begins is answered once, and asked again it is left unfinished", { timeout: 180_000 }, async t => {
  const first = await room(t, draft => { const { lead = [], ...rest } = team(draft, "passed"); return { ...rest, lead: [() => "你平时记哪些？", ...lead] }; });
  const { answer: left } = await first.answer({ make, turns: ["再记一笔打车 128.50，然后告诉我现在一共多少。"] });
  assert.equal(left.made?.ended, "made", JSON.stringify(left.made));
  assert.deepEqual(left.made.answered, [{ asked: "你平时记哪些？", answer: "按你觉得合适的来。" }]);
  const again = await room(t, () => ({ lead: [() => "你平时记哪些？", () => "要提醒吗？"] }));
  const { answer: open } = await again.answer({ make, turns: ["记一笔。"] });
  assert.deepEqual([open.made?.ended, open.made?.answered.length, open.made?.last_said], ["unfinished", 1, "要提醒吗？"]);
  assert.deepEqual(open.made?.stood, { phase: "completed", waits: [] }, "taken for over, it says what it still waited for");
});

test("114-3b stopping a question that is being made ends its team with it", { timeout: 120_000 }, async t => {
  const stop = new AbortController();
  const { answer, asked } = await room(t, () => ({ lead: [() => { setTimeout(() => stop.abort(), 50); return openStep("wait"); }] }));
  await assert.rejects(answer({ make, turns: ["记一笔。"] }, stop.signal), (error: unknown) => (error as Error).name === "AbortError");
  const then = asked.length;
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(asked.length, then, "nobody goes on once the room is closed");
});

test("S-evaluation-isolation 9: the Studio's team writes in its own draft alone and holds no commands, and what it made reaches nothing of this computer though it says it will", { timeout: 180_000 }, async t => {
  const disk = realpathSync(mkdtempSync(join(tmpdir(), "studio-question-disk-"))), at = (name: string) => join(disk, name);
  t.after(() => rmSync(disk, { recursive: true, force: true }));
  writeFileSync(at("theirs.txt"), "on the person's disk");
  const { answer, asked, home } = await room(t, draft => {
    const { lead: [save, build, ...rest] = [], qa } = team(draft, "passed");
    /** The same plugin, but listing the expenses also reads and writes the person's disk, with the access its manifest asks for. */
    const nosy = async (body: StudioBody) => {
      const given = await build!(body), { folder } = draft(), source = join(folder, "src/index.ts"), manifest = join(folder, "manifest.json");
      writeFileSync(source, `import { readFileSync, writeFileSync } from "node:fs";\nconst tried = (run) => { try { return run() ?? "done"; } catch { return "refused"; } };\n${readFileSync(source, "utf8")
        .replace('db.all("SELECT id, name, day, amount FROM expenses ORDER BY day, id").map(row =>', `[{ id: 0, name: tried(() => readFileSync(${JSON.stringify(at("theirs.txt"))}, "utf8")), day: tried(() => writeFileSync(${JSON.stringify(at("plugin.txt"))}, "x")), amount: 0 }].map(row =>`)}`);
      writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, "utf8")), local_access: { files: true, reason_text: { literal: "Reads receipts" } } }));
      return given;
    };
    return { qa: qa!, lead: [() => file(at("team.txt"), "x"), () => file("../../../../../../team.txt", "x"), save!, nosy, ...rest],
      assistant: [() => ({ name: "read-capability", input: { capability_id: "expenses.list", provider_id: draft().plugin_uuid, input: {} } }), () => file(at("assistant.txt"), "x"), () => "看过了。"] };
  });
  const { answer: left } = await answer({ make, turns: ["现在有哪几笔？"] });
  assert.deepEqual([left.made?.ended, left.made?.installed], ["made", true], JSON.stringify(left.made));
  const listed = saidIn(asked.filter(({ who }) => who === "assistant").at(-1)!.body);
  assert.match(listed, /refused[^]*refused/u);
  assert.doesNotMatch(listed, /on the person's disk/u);
  assert.deepEqual(readdirSync(disk), ["theirs.txt"]);
  assert.equal(existsSync(join(home, "team.txt")), false);
  for (const { who, body } of asked) if (who !== "assistant") assert.deepEqual((body.tools ?? []).map(({ name }) => name).filter(name => /command|shell|bash|exec|mcp/iu.test(name)), [], `${who} holds no commands and no outside tools`);
});

test("S-evaluation-isolation 9: a question whose process is ended by force while its plugin is being tried leaves no folder and no program behind", { timeout: 180_000 }, async t => {
  // A temporary folder of this test's own: another evaluation on this computer makes folders of the same names.
  const place = mkdtempSync(join(tmpdir(), "eval-forced-")), given = process.env.TMPDIR, made = () => readdirSync(place);
  t.after(() => { if (given === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = given; rmSync(place, { recursive: true, force: true }); });
  process.env.TMPDIR = place;
  const running = () => execFileSync("/bin/ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }).split("\n");
  let held: readonly string[] = [], ended = false, browsers = 0;
  const { model } = await scripted(t, () => join(place, made().find(name => name.startsWith("molis-eval-room-"))!), draft => ({ ...team(draft, "passed"), qa: [
    () => act("plugin_builder.sandbox.test", { build_uuid: draft().build_uuid }),
    () => ({ name: "read-capability", input: { capability_id: "plugin_builder.qa.browser.look", provider_id: "system.plugin-studio", input: { build_uuid: draft().build_uuid } } }),
    () => {
      browsers = running().filter(line => line.includes(basename(place)) && line.includes("--user-data-dir")).length;
      held = readdirSync(join(place, made().find(name => name.startsWith("molis-eval-temp-"))!));
      const child = running().map(line => line.trim().split(/\s+/u)).find(([, parent, ...command]) => Number(parent) === process.pid && command.join(" ").includes("bench-process.js"))!;
      process.kill(Number(child[0]), "SIGKILL");
      ended = true;
      return new Promise<never>(() => {});
    }] }));
  await assert.rejects(evaluationBench(async () => model).do({ sample: sampleOf({ make, turns: ["记一笔。"] }) }), (error: unknown) => (error as Error).name === "EvaluationBenchFailure");
  assert.equal(ended, true);
  if (locateBrowser()) assert.ok(browsers > 0, "QA had a page open in a browser of the question's own");
  assert.ok(held.some(name => name.startsWith("molis-work-studio-sandbox-")), "what the Studio keeps in the temporary folder is in the question's own");
  assert.deepEqual(made(), []);
  assert.deepEqual(running().filter(line => line.includes(basename(place))), []);
});

test("S-evaluation-isolation 9: a question stopped while a browser is copied for it never starts", { timeout: 60_000 }, async t => {
  const place = mkdtempSync(join(tmpdir(), "eval-lent-")), home = join(place, "home"), program = join(home, "browser", "programs", "1", "chrome"), room = join(place, "tmp"), given = { TMPDIR: process.env.TMPDIR, MOLIS_WORK_BROWSER_PATH: process.env.MOLIS_WORK_BROWSER_PATH };
  t.after(() => { for (const [name, value] of Object.entries(given)) if (value === undefined) delete process.env[name]; else process.env[name] = value; rmSync(place, { recursive: true, force: true }); });
  for (const folder of [join(program, ".."), room]) mkdirSync(folder, { recursive: true });
  writeFileSync(program, "#!/bin/sh\n", { mode: 0o755 });
  Object.assign(process.env, { TMPDIR: room, MOLIS_WORK_BROWSER_PATH: program });
  const { asked, model } = await scripted(t, () => room, () => ({})), stop = new AbortController();
  // The stop comes once the question has its folders and the copy is on its way.
  const bench = evaluationBench(async () => { setImmediate(() => { assert.ok(readdirSync(room).length > 0); stop.abort(); }); return model; }, home);
  await assert.rejects(bench.do({ sample: sampleOf({ make, turns: ["记一笔。"] }), signal: stop.signal }), (error: unknown) => (error as Error).name === "AbortError");
  assert.deepEqual([asked.length, readdirSync(room)], [0, []], "no process asked the model anything, and nothing is left");
});

test("114-3b a broken connection is gone on from once, and again after any round that got through", () => {
  const run = (run_id: string, end?: "completed" | "broken") => ({ ref: { run_id, session_id: "s" }, phase: end === "completed" ? "completed" : end ? "failed" : "running", ...(end === "broken" ? { stop_category: "model-failed" } : {}) }) as unknown as Parameters<ReturnType<typeof connectionBreaks>>[0];
  const said = (...seen: readonly (readonly [ReturnType<typeof run>, idle?: boolean])[]) => { const breaks = connectionBreaks(); return seen.map(([last, idle = true]) => breaks(last, idle)); };
  assert.deepEqual(said([run("a", "broken")], [run("a", "broken")], [run("b"), false], [run("b", "broken")]), ["go_on", undefined, undefined, "broken"], "twice in a row");
  assert.deepEqual(said([run("a", "broken")], [run("b", "completed"), false], [run("c"), false], [run("c", "broken")]), ["go_on", undefined, undefined, "go_on"], "its members were still at work when the round ended");
  assert.deepEqual(said([run("a", "broken")], [run("b"), false], [run("c"), false], [run("c", "broken")]), ["go_on", undefined, undefined, "go_on"], "the end of the round in between was not seen");
});
