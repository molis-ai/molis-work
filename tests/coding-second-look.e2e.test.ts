import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { decide, openConversation } from "./fixtures/coding-conversation.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";

// 115-8 on the real page: another AI looks over what a round changed before the person gets it. Only the two AIs' words are scripted; what stands on the
// page comes from the round's own record of the look.
const EVIDENCE = process.env.MOLIS_TURN_SHOTS;
type Conversation = Awaited<ReturnType<typeof openConversation>>;
async function shot({ page }: Pick<Conversation, "page">, name: string) {
  if (!EVIDENCE) return;
  await mkdir(EVIDENCE, { recursive: true });
  const image = await page.command<{ data: string }>("Page.captureScreenshot", { format: "png" });
  await writeFile(join(EVIDENCE, name + ".png"), Buffer.from(image.data, "base64"));
}
const call = (name: string, input: object) => () => cogniaScriptedResponse({ name, input }), say = (text: string) => () => cogniaModelResponse(text);
const write = (path: string, text: string) => call("write", { path, text }), run = (code: string) => call("run-command", { executable: "node", argv: ["-e", code] });
const finding = (more: object) => ({ file: "waitlist.js", line: 3, problem: "两个人同时退订，同一个人会被补两次。", effect: "他会收到两条短信，还空着一个位子没人补。", evidence: "先读名单再写回，中间没有锁。", ...more });
const sms = { line: 5, problem: "短信没发出去，名额也已经给了他。", effect: "他不知道自己补上了，位子一直占着，后面的人也进不来。", evidence: "先占名额，再发短信，发失败只记一行日志。" };
const handIn = (findings: readonly object[]) => call("submit-result", { findings, covered: "看了 1 个文件的改动，和用到它的 2 处代码。", unverified: ["真的发一条短信，这台电脑上没有短信服务"] });
const FIRST = "export async function fillSeat(session) {\n  const list = await read(session);\n  const next = list.shift();\n  await giveSeat(next);\n  await sendText(next).catch(log);\n}\n";

test("115-8: what is left of a review stands under the answer, opens to what shows it, is left or sent back, and the switch beside it is the one in the settings", { timeout: 300_000 }, async t => {
  const does = [write("waitlist.js", FIRST), run("console.log('ok')"), say("有人退订，排第一的会自动补上。"),
    call("read", { path: "waitlist.js" }), write("waitlist.js", FIRST.replace("  const list", "  await lock(session.id);\n  const list")), run("console.log('ok')"), say("有人退订，排第一的会自动补上，马上收到短信。两个人同时退订，也只各补一个。"),
    say("短信发不出去，名额就让给下一位。")];
  let free = () => {}; const held = new Promise<void>(resolve => { free = resolve; });
  const looks = [async () => { await held; return handIn([finding({}), finding(sms)])(); }, say("."), handIn([finding({ ...sms, line: 6, earlier: 2 })]), say("."), handIn([]), say(".")];
  const conversation = await openConversation(t, async request => (request.tools?.some(tool => tool.name === "submit-result") ? looks : does).shift()?.() ?? cogniaModelResponse("没有了。"), "", { looks: "scripted" }), { home, page, frame, start } = conversation;
  decide(t, conversation);
  const ref = await start("有人退订，就让排队的第一个人自动补上，再发短信告诉他。"), at = `[data-run="${ref.run_id}"]`;
  const words = (selector: string) => frame.evaluate<string[]>(`[...document.querySelectorAll('${at} ${selector}')].filter(one => one.checkVisibility()).map(one => one.innerText.replace(/\\s+/g, ' ').trim())`);
  const until = (selector: string, pattern: RegExp) => frame.waitFor(`[...document.querySelectorAll('${at} ${selector}')].some(one => ${pattern}.test(one.innerText.replace(/\\s+/g, ' ')))`, 60_000);

  // While it is looked over the line says so, and nothing is asked of the person.
  await until("[data-coding-process]", /另一个 AI 在看这次改动 1 个文件/);
  await shot(conversation, "look-going");
  free();
  assert.equal((await home.ended(ref)).phase, "completed");
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await until(".mw-turn-end__fact", /评审 改好 1 处，剩 1 处/);
  assert.deepEqual(await words(".mw-turn-end__item"), ["短信没发出去，名额也已经给了他。 waitlist.js 6 行 · 读代码看出来的"]);
  assert.deepEqual(await words(".mw-turn-end__act"), ["让它接着修"]);
  await until("[data-coding-process]", /评审过/);
  await shot(conversation, "look-left");

  // What shows it opens under it.
  await frame.click(`${at} .mw-turn-end__name`);
  await until(".mw-look__proof", /他不知道自己补上了[^]*读代码看出来的：先占名额[^]*sendText\(next\)/);
  await shot(conversation, "look-proof");

  // Behind the word: what was put right, what was not established, and the switch, which is the person's own setting.
  await frame.click(`${at} [data-reading-key="look:${ref.run_id}"]`);
  await until(".coding-look", /两个人同时退订[^]*改好了[^]*没验证：真的发一条短信/);
  await frame.waitFor(`document.querySelector('${at} [data-coding-look-setting]')?.checked === true`, 30_000);
  await frame.click(`${at} .coding-look .mw-did__row`);
  await until(".mw-look__proof", /他会收到两条短信[^]*list\.shift\(\)/);
  await shot(conversation, "look-opened");
  const setting = async () => (await home.call<{ on: boolean }>(home.project.project_id, `/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/look-setting`)).body.on;
  await frame.click(`${at} [data-coding-look-setting]`);
  await frame.waitFor(`document.querySelector('${at} [data-coding-look-setting]')?.checked === false`, 10_000);
  for (let tries = 0; await setting(); tries++) { assert.ok(tries < 50, "the switch is kept"); await new Promise(resolve => setTimeout(resolve, 100)); }

  // Left as it is: it asks for nothing any more, and can be taken up again.
  await frame.click(`${at} [data-reading-key="look:${ref.run_id}"]`);
  if (!await frame.evaluate<boolean>(`Boolean(document.querySelector('${at} [data-coding-finding-leave="true"]')?.checkVisibility())`)) await frame.click(`${at} .mw-turn-end__name`);
  await frame.click(`${at} [data-coding-finding-leave="true"]`);
  await until(".mw-turn-end__fact", /评审 改好 1 处，1 处不用改/);
  assert.deepEqual([await words(".mw-turn-end__item"), await words(".mw-turn-end__act")], [[], []]);

  // Changed by hand since: what was found is not said of the new version, and only that is looked at.
  await writeFile(join(home.directory, "waitlist.js"), "export const mine = 1;\n");
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await until(".mw-turn-end__fact", /评审 之后又改了 1 个文件/);
  if (!await frame.evaluate<boolean>(`Boolean(document.querySelector('${at} [data-coding-look-over]')?.checkVisibility())`)) await frame.click(`${at} [data-reading-key="look:${ref.run_id}"]`);
  await shot(conversation, "look-stale");
  await frame.click(`${at} [data-coding-look-over]`);
  await until(".mw-turn-end__fact", /评审 改好 1 处，1 处不用改/);

  // Turned off, the next piece of work is not looked over.
  const before = looks.length, next = await start("改一下名字。");
  await home.ended(next);
  assert.equal(looks.length, before);
});

test("115-8: looked at more closely from the angles the person picks, each step stands there, and what did not hold is set apart with why", { timeout: 300_000 }, async t => {
  const does = [write("waitlist.js", FIRST), say("有人退订，排第一的会自动补上。")];
  let free = () => {}; const held = new Promise<void>(resolve => { free = resolve; });
  const conversation = await openConversation(t, async request => {
    if (!request.tools?.some(tool => tool.name === "submit-result")) return does.shift()?.() ?? cogniaModelResponse("没有了。");
    const sent = JSON.stringify(request);
    if (/"name":"submit-result","input"|"tool_use_id"|"role":"tool"/.test(sent)) return cogniaModelResponse(".");
    if (sent.includes("Argue against each of these findings.")) {
      const wrong = Number(/"number":(\d+)[^{}]*字太长/.exec(sent.replaceAll("\\", ""))?.[1]);
      return cogniaScriptedResponse({ name: "submit-result", input: { verdicts: [1, 2].map(number => ({ finding: number, holds: number !== wrong, why: number === wrong ? "这里最多十个字。" : "退订前没有核对是谁。" })) } });
    }
    if (sent.includes("Your angle: security")) { await held; return handIn([finding({ problem: "知道编号的人，能退掉别人的名额。", line: 2 })])(); }
    return handIn(sent.includes("Your angle: whether it works") ? [finding({ problem: "字太长时会断开。", line: 3 })] : [])();
  }, "", { looks: "scripted" }), { home, page, frame, start } = conversation;
  decide(t, conversation);
  const ref = await start("有人退订，就让排队的第一个人自动补上。"), at = `[data-run="${ref.run_id}"]`;
  const until = (selector: string, pattern: RegExp) => frame.waitFor(`[...document.querySelectorAll('${at} ${selector}')].some(one => one.checkVisibility() && ${pattern}.test(one.innerText.replace(/\\s+/g, ' ')))`, 60_000);
  await home.ended(ref);
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await until(".mw-turn-end__fact", /评审 没发现问题/);
  await frame.click(`${at} [data-reading-key="look:${ref.run_id}"]`);
  await frame.click(`${at} [data-coding-deeper]`);
  // Five are picked to begin with; the folder has no history, so that angle is not there to pick.
  const picked = () => frame.evaluate<string[]>(`[...document.querySelectorAll('${at} [data-coding-angle]')].filter(one => one.checked).map(one => one.dataset.codingAngle)`);
  await until(".coding-deeper", /开 5 个子任务/);
  assert.deepEqual([await picked(), await frame.evaluate<boolean>(`Boolean(document.querySelector('${at} [data-coding-angle="past"]'))`)], [["logic", "rules", "quiet", "tests", "safe"], false]);
  for (const angle of ["rules", "quiet", "tests"]) await frame.click(`${at} [data-coding-angle="${angle}"]`);
  await until(".coding-deeper", /开 2 个子任务/);
  await shot(conversation, "deeper-pick");
  await frame.click(`${at} [data-coding-deeper-start]`);
  await until(".mw-turn-end__fact", /评审 在仔细查/);
  await until(".coding-deeper__row", /逻辑 .* 1 处/);
  await shot(conversation, "deeper-going");
  free();
  await until(".mw-turn-end__fact", /评审 反驳掉 1 处，剩 1 处/);
  await until(".mw-turn-end__item", /知道编号的人，能退掉别人的名额。 waitlist\.js 2 行 · 安全 · 读代码看出来的/);
  await frame.click(`${at} [data-reading-key="look-refuted:${ref.run_id}"]`);
  await until(".coding-look", /字太长时会断开。\s*这里最多十个字。/);
  await shot(conversation, "deeper-done");
});

test("115-8: a round that was cut off says that nobody looked over what it changed, and the person can have it done there", { timeout: 300_000 }, async t => {
  const broken = () => new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "no" } }), { status: 400, headers: { "content-type": "application/json" } });
  const does = [write("waitlist.js", FIRST), broken], looks = [handIn([finding({})]), say(".")];
  const conversation = await openConversation(t, async request => (request.tools?.some(tool => tool.name === "submit-result") ? looks : does).shift()?.() ?? cogniaModelResponse("没有了。"), "", { looks: "scripted" }), { home, page, frame, start } = conversation;
  decide(t, conversation);
  const ref = await start("有人退订，就让排队的第一个人自动补上。"), at = `[data-run="${ref.run_id}"]`;
  const until = (selector: string, pattern: RegExp) => frame.waitFor(`[...document.querySelectorAll('${at} ${selector}')].some(one => one.checkVisibility() && ${pattern}.test(one.innerText.replace(/\\s+/g, ' ')))`, 60_000);
  assert.equal((await home.ended(ref)).phase, "failed");
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await until(".mw-turn-end__fact", /评审 没评审/);
  await shot(conversation, "look-cut-off");
  await frame.click(`${at} [data-reading-key="look:${ref.run_id}"]`);
  await frame.click(`${at} [data-coding-look-over]`);
  await until(".mw-turn-end__item", /两个人同时退订，同一个人会被补两次。/);
  await shot(conversation, "look-cut-off-seen");
});
