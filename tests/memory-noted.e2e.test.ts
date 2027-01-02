import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryBoard } from "@molis-ai/molis-work-contracts/services/memory";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { openWork, sendBrowser, waitWork, type SendBrowser } from "./fixtures/assistant-send-journey.js";
import { openConversation } from "./fixtures/coding-conversation.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { parseFencedMaterials } from "./fixtures/fenced-materials.js";
import { directCallOf } from "./fixtures/prompt-body.js";

/**
 * 116-4: what a conversation kept is one folded line right under its latest answer; opened in place it says where each is used, and there it is
 * widened, taken back and brought back. The person's next message takes it away. Real pages of a real Host; only the model's answers are scripted.
 */
const EVIDENCE = process.env.MOLIS_TURN_SHOTS;
const LONG = "以后给住户的通知都先写时间和地点，再写要他们做什么，最后写找谁问，不然每次都有人来问同样的事，前台一天要答好几十遍，写之前先看一眼上一次的那份。";
async function shot(take: () => Promise<{ data: string }>, name: string) {
  if (!EVIDENCE) return;
  await mkdir(EVIDENCE, { recursive: true });
  await writeFile(join(EVIDENCE, name + ".png"), Buffer.from((await take()).data, "base64"));
}
const LINE = `[data-reading-key="noted"]`, said = (within: string) => `(document.querySelector(${JSON.stringify(`${within} ${LINE} summary`)})?.innerText.replace(/\\s+/g," ").trim() ?? null)`;
const coverSettled = (selector: string) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && el.getAttribute("data-cover-settled") === [b.left, b.top, b.width, b.height].map(Math.round).join(","); })()`;
/** How high its words stand: on a touch screen the line around them is higher than one row. */
const high = (within: string) => `document.querySelector(${JSON.stringify(`${within} ${LINE} summary .mw-process__text`)}).getBoundingClientRect().height`;

test("the Assistant says under its latest answer what it kept, and it is taken back, brought back and widened there", { timeout: 150_000 }, async t => {
  const page = await sendBrowser(t, true, ["pages"], { script: [{ name: "remember", input: { text: LONG, said: LONG, kind: "convention" } }, { text: "记住了，这份就照这样写。" }] });
  if (!page) return;
  const { evaluate, waitFor, click, navigate, command, sessionId } = page as SendBrowser;
  const take = () => command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
  const wide = (width: number) => command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: page.origin + "/projects/" + page.projectId + "/" }, sessionId));
  await waitFor("document.querySelector('[data-assistant-composer] textarea')");
  const say = (text: string, work_id?: string) => evaluate<{ work: { work_id: string }; run_id: string }>(`fetch("/projects/${page.projectId}/api/assistant/send", { method: "POST", headers: molisWorkControlHeaders(),
    body: JSON.stringify({ ...${JSON.stringify({ text, scope: page.projectId, ...(work_id ? { work_id } : {}) })}, request_id: crypto.randomUUID() }) }).then(answer => answer.json())`);
  const first = await say(LONG), round = `[data-round="${first.run_id}"]`;
  await waitWork(page, first.work.work_id, view => view.work.state === "completed");
  await openWork(page, first.work.work_id);
  await waitFor(`${said(round)}?.startsWith("已记录「以后给住户的通知")`);
  assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(`${round} ${LINE}`)}).length`), 1);
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(`${round} ${LINE} details`)}).open`), false, "folded");
  const oneLine = await evaluate<number>(high(round));
  assert.ok(oneLine <= 24, `long words keep to one line: ${oneLine}`);
  assert.equal(await evaluate(`(() => { const line = document.querySelector(${JSON.stringify(`${round} ${LINE}`)}), reply = [...document.querySelectorAll(${JSON.stringify(`${round} .assistant-msg--assistant`)})].at(-1); return line.getBoundingClientRect().top >= reply.getBoundingClientRect().bottom; })()`), true, "under the answer");
  await shot(take, "assistant-noted");
  await click(`${round} ${LINE} summary`);
  await waitFor(`document.querySelector(${JSON.stringify(`${round} [data-memory-noted="undo"]`)})?.checkVisibility()`);
  await waitFor(`(() => { const undo = document.querySelector(${JSON.stringify(`${round} [data-memory-noted="undo"]`)}).getBoundingClientRect(); return !!document.elementFromPoint(undo.left + undo.width / 2, undo.top + undo.height / 2)?.closest("[data-memory-noted]"); })()`); // What came under it is brought into view, once the line has opened.
  await shot(take, "assistant-noted-open");
  await wide(390);
  await waitFor(`${high(round)} <= 24`); // Narrow, long words still keep to one line, and are read whole behind it.
  await shot(take, "assistant-noted-open-390"); await wide(1440);
  await click(`${round} [data-memory-noted="undo"]`);
  await waitFor(`${said(round)} === "已撤销，没有记录"`);
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(`${round} ${LINE} details`)}).open`), true, "it stays open where the person is");
  assert.ok(await evaluate(`document.querySelector(${JSON.stringify(`${round} ${LINE}`)}).innerText.includes("以后给住户的通知")`), "and still says which one");
  await shot(take, "assistant-noted-undone");
  await click(`${round} [data-memory-noted="again"]`);
  await waitFor(`${said(round)}?.startsWith("已记录")`);
  await click(`${round} [data-memory-noted="everywhere"]`);
  await waitFor(`document.querySelector(${JSON.stringify(`${round} .memory-noted`)})?.innerText.includes("适用于所有空间")`);
  // All of this conversation's forgotten for good in the block beside it: its words do not stand on under the answer.
  await evaluate('document.querySelector("[data-assistant-memory]").click()');
  const act = (name: string) => `[data-memory-act="${name}"]`;
  await waitFor(`document.querySelector('${act("forget-round")}')?.checkVisibility()`);
  await evaluate(`document.querySelector('${act("forget-round")}').click()`);
  await waitFor(`document.querySelector('${act("forget-round-do")}')?.parentElement.parentElement.innerText.includes("在别的对话里也搜不到")`);
  await evaluate(`document.querySelector('${act("forget-round-do")}').click()`);
  await waitFor(`document.querySelectorAll(${JSON.stringify(`${round} ${LINE}`)}).length === 0`);
  const second = await say("好", first.work.work_id);
  await waitWork(page, first.work.work_id, view => view.work.state === "completed" && view.rounds.at(-1)!.run_id === second.run_id);
  await waitFor(`document.querySelector('[data-round="${second.run_id}"] .assistant-msg--assistant')?.checkVisibility()`);
  assert.equal(await evaluate(`[...document.querySelectorAll(${JSON.stringify(LINE)})].filter(one => one.checkVisibility()).length`), 0, "their next message takes it away");
});

test("Coding's page keeps the place and the shell says it there; the page learns only how high it is", { timeout: 180_000 }, async t => {
  const WORDS = "以后提交说明都写中文";
  const at = await openConversation(t, () => cogniaModelResponse("说明改成中文了。\n\n" + "这里是改动的说明。\n\n".repeat(40)), "", { extracted: raw => {
    const { destinations } = parseFencedMaterials<{ destinations: { replacement?: string; slots: Record<string, string> }[] }>(directCallOf(raw)!.user);
    return JSON.stringify({ drafts: raw.includes(WORDS) ? [{ slot_id: destinations.find(one => !one.replacement)!.slots.convention, text: WORDS, suggested_basis: "explicit", evidence: [{ source_id: "s0", quote: WORDS }] }] : [] });
  } });
  const { home, page, frame } = at, SLOT = "[data-host-memory-slot]", take = () => page.command<{ data: string }>("Page.captureScreenshot", { format: "png" });
  const run = await at.start(WORDS, "discuss", { original_input: { input_id: randomUUID(), text: WORDS } });
  await home.ended(run);
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  const reply = `[...document.querySelectorAll('[data-kind="assistant"]')].at(-1)`;
  await frame.waitFor(`${reply}?.innerText.includes("说明改成中文了")`, 30_000);
  await page.wait(`${said(SLOT)} === ${JSON.stringify(`已记录「${WORDS}」`)}`, { timeoutMs: 60_000 });
  await frame.waitFor(`document.querySelector("[data-coding-kept]")?.getBoundingClientRect().height > 0`, 10_000);
  // Room for it comes at the end of what a following reader is at: they are at the end still, whenever it comes.
  await frame.waitFor(`(() => { const turns = document.querySelector("[data-coding-turns]"); return turns.dataset.follow === "following" && turns.scrollHeight - turns.clientHeight - turns.scrollTop <= 1; })()`, 5_000);
  assert.equal(await frame.evaluate(`document.querySelector("[data-coding-kept]").textContent`), "", "the page holds none of its words");
  // A long answer, read to its end: the line is there to be seen, over nothing else of the page's.
  const where = `(() => { const line = document.querySelector(${JSON.stringify(`${SLOT} ${LINE} summary`)}).getBoundingClientRect(), slot = document.querySelector(${JSON.stringify(SLOT)}), box = slot.getBoundingClientRect(); return { shown: getComputedStyle(slot).visibility !== "hidden" && box.height > 0 && line.top >= box.top - 1 && line.bottom <= box.bottom + 1, bottom: box.bottom, height: box.height }; })()`;
  t.diagnostic(`at the end of a long answer: ${JSON.stringify(await page.evaluate(where))}, ${JSON.stringify(await frame.evaluate(`(() => { const turns = document.querySelector("[data-coding-turns]"); return [turns.scrollTop, turns.clientHeight, turns.scrollHeight, turns.dataset.follow]; })()`))}`);
  await shot(take, "coding-noted");
  assert.equal((await page.evaluate<{ shown: boolean }>(where)).shown, true, "seen where the person is reading");
  // Read back up: it goes out of view with its place, never on to what lies under the conversation.
  for (const back of [12, 40, 400]) {
    await frame.evaluate(`(() => { const turns = document.querySelector("[data-coding-turns]"); turns.scrollTop = turns.scrollHeight - turns.clientHeight - ${back}; })()`);
    await new Promise(resolve => setTimeout(resolve, 300));
    const end = await frame.evaluate<number>(`document.querySelector("[data-coding-turns]").getBoundingClientRect().bottom + 0`), top = await page.evaluate<number>(`document.querySelector('[data-work-surface="${CODING_PLUGIN_ID}"] iframe[data-plugin-frame]').getBoundingClientRect().top`);
    const at = await page.evaluate<{ bottom: number; height: number }>(where);
    assert.ok(at.height === 0 || at.bottom <= top + end + 1, `scrolled back by ${back}: ${JSON.stringify(at)} below ${top + end}`);
  }
  await frame.evaluate(`(() => { const turns = document.querySelector("[data-coding-turns]"); turns.scrollTop = turns.scrollHeight; })()`);
  await page.wait(`${where}.shown`, { timeoutMs: 5_000 });
  await page.click(`${SLOT} ${LINE} summary`);
  await page.wait(`(() => { const undo = document.querySelector(${JSON.stringify(`${SLOT} [data-memory-noted="undo"]`)})?.getBoundingClientRect(); return !!undo?.width && !!document.elementFromPoint(undo.left + undo.width / 2, undo.top + undo.height / 2)?.closest("[data-memory-noted]"); })()`);
  const [slot, place] = [await page.evaluate<number>(`document.querySelector(${JSON.stringify(SLOT)}).firstElementChild.getBoundingClientRect().height`), await frame.evaluate<number>(`document.querySelector("[data-coding-kept]").getBoundingClientRect().height`)];
  assert.ok(Math.abs(slot - place) <= 1, `the place is as high as what stands on it: ${slot}, ${place}`);
  await shot(take, "coding-noted-open");
  // A press right as it comes is not taken for one of the person's; it stands still for a moment first. So it is too when the page has cut its
  // place away and brings it back right where it was, under a press meant for what the page showed there.
  await page.wait(coverSettled(`${SLOT} .memory-noted`), { timeoutMs: 5_000 });
  const cut = (away: boolean) => frame.evaluate(`(() => { const kept = document.querySelector("[data-coding-kept]"), block = kept.parentElement, high = kept.getBoundingClientRect().height;
    block.style.cssText = ${away} ? "overflow:hidden;box-sizing:border-box;height:" + (kept.getBoundingClientRect().top - block.getBoundingClientRect().top) + "px;margin-bottom:" + (high + (block.getBoundingClientRect().bottom - kept.getBoundingClientRect().bottom)) + "px" : ""; })()`);
  const undoAt = () => page.evaluate<{ x: number; y: number }>(`(() => { const box = document.querySelector(${JSON.stringify(`${SLOT} [data-memory-noted="undo"]`)}).getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`);
  const stood = await undoAt();
  await cut(true); await page.wait(`(() => { const slot = document.querySelector(${JSON.stringify(SLOT)}), box = slot.getBoundingClientRect(); return (getComputedStyle(slot).visibility === "hidden" || box.height < 1) && !document.querySelector(${JSON.stringify(`${SLOT} .memory-noted[data-cover-settled]`)}); })()`, { timeoutMs: 5_000 });
  await cut(false); await page.wait(`${where}.shown`, { timeoutMs: 5_000 });
  const back = await undoAt();
  assert.ok(Math.abs(back.x - stood.x) < 1 && Math.abs(back.y - stood.y) < 1, `back where it was: ${JSON.stringify([stood, back])}`);
  await page.click(`${SLOT} [data-memory-noted="undo"]`);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal((await home.web.get<MemoryBoard>("/api/memory/board")).rows.length, 1, "brought back under the press, it is not pressed");
  await page.wait(coverSettled(`${SLOT} .memory-noted`), { timeoutMs: 5_000 });
  await page.click(`${SLOT} [data-memory-noted="undo"]`);
  await page.wait(`${said(SLOT)} === "已撤销，没有记录"`, { timeoutMs: 15_000 });
  assert.deepEqual((await home.web.get<MemoryBoard>("/api/memory/board")).rows, []);
  await page.evaluate(`document.querySelector(${JSON.stringify(`${SLOT} [data-memory-noted="again"]`)}).click()`);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal((await home.web.get<MemoryBoard>("/api/memory/board")).rows.length, 0, "a click no person made does nothing");
  await page.wait(`!!document.querySelector(${JSON.stringify(`${SLOT} [data-memory-noted="again"]`)}) && ${coverSettled(`${SLOT} .memory-noted`)}`, { timeoutMs: 5_000 });
  await page.click(`${SLOT} [data-memory-noted="again"]`);
  await page.wait(`${said(SLOT)}?.startsWith("已记录")`, { timeoutMs: 15_000 });
  await page.viewport(390, 844); await page.wait(`${high(SLOT)} <= 24`, { timeoutMs: 5_000 }); await shot(take, "coding-noted-390"); await page.viewport(1440, 900);
  const next = await at.start("看一下当前目录", "discuss", { original_input: { input_id: randomUUID(), text: "看一下当前目录" } });
  await home.ended(next);
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await page.wait(`![...document.querySelectorAll(${JSON.stringify(`${SLOT} ${LINE}`)})].some(one => one.checkVisibility())`, { timeoutMs: 30_000 });
});

test("what the night added is said once, under the first answer after it, in Coding or by the Assistant", { timeout: 180_000 }, async t => {
  const at = await openConversation(t, () => cogniaModelResponse("好的。")), { home, page } = at, project = home.project.project_id, SLOT = "[data-host-memory-slot]", take = () => page.command<{ data: string }>("Page.captureScreenshot", { format: "png" });
  const NIGHT = `[data-reading-key="noted-night"]`, line = (within: string) => `(document.querySelector(${JSON.stringify(`${within} ${NIGHT} summary`)})?.innerText.replace(/\\s+/g," ").trim() ?? null)`;
  const write = (text: string) => home.web.post("/api/memory/items", { text, kind: "convention", spaces: [project] });
  const night = async (text: string) => { await memoryHostFor(home.host)!.service.upkeep({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, consumer: "ui", person: true, operation_id: randomUUID() }, { patterns: async data =>
    ({ file: [], new_cards: [], patterns: [{ kind: "convention", text, rests_on: data.memories.map(one => one.id) }] }) }); };
  await write("提交说明第一行写改了什么"); await write("回复第一行写结论");
  await night("第一行就写结果，经过放后面。");
  const run = await at.start("看一下当前目录", "discuss", { original_input: { input_id: randomUUID(), text: "看一下当前目录" } });
  await home.ended(run);
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await page.wait(`${line(SLOT)} === "夜间整理时记录了「第一行就写结果，经过放后面。」"`, { timeoutMs: 60_000 });
  await page.click(`${SLOT} ${NIGHT} summary`);
  await page.wait(`document.querySelector(${JSON.stringify(`${SLOT} ${NIGHT} [data-memory-noted="undo"]`)})?.checkVisibility()`, { timeoutMs: 15_000 });
  await shot(take, "coding-noted-night");

  const send = async (text: string, work_id?: string) => (await home.call<AssistantSendResult & { run_id: string }>(project, "/api/assistant/send", { request_id: randomUUID(), scope: project, text, ...(work_id ? { work_id } : {}) })).body;
  const first = await send("核对放映时长");
  await page.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: ${JSON.stringify(first.work.work_id)} } }))`);
  const round = (id: string) => `[data-round="${id}"]`, answered = (id: string) => page.wait(`document.querySelector(${JSON.stringify(`${round(id)} .assistant-msg--assistant`)})?.checkVisibility()`, { timeoutMs: 60_000 });
  await answered(first.run_id);
  assert.equal(await page.evaluate(line(round(first.run_id))), null, "said in Coding already");
  await write("邮件第一行写要对方做什么");
  await night("写给别人的，第一行先写最要紧的。");
  const second = await send("再核对一遍", first.work.work_id);
  await answered(second.run_id);
  await page.wait(`${line(round(second.run_id))} === "夜间整理时记录了「写给别人的，第一行先写最要紧的。」"`, { timeoutMs: 30_000 });
  await page.click(`${round(second.run_id)} ${NIGHT} summary`);
  await page.wait(`document.querySelector(${JSON.stringify(`${round(second.run_id)} [data-memory-noted="undo"]`)})?.checkVisibility()`, { timeoutMs: 15_000 });
  await shot(take, "assistant-noted-night");
  await page.click(`${round(second.run_id)} [data-memory-noted="undo"]`);
  await page.wait(`${line(round(second.run_id))} === "已撤销夜间整理时的记录"`, { timeoutMs: 15_000 });
  const third = await send("好", first.work.work_id);
  await answered(third.run_id);
  await page.wait(`![...document.querySelectorAll('[data-round] ${NIGHT}')].some(one => one.checkVisibility())`, { timeoutMs: 15_000 });
});
