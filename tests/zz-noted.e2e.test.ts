import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { MemoryBoard } from "@molis-ai/molis-work-contracts/services/memory";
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
const high = (within: string) => `document.querySelector(${JSON.stringify(`${within} ${LINE} summary`)}).getBoundingClientRect().height`;

test("the Assistant says under its latest answer what it kept, and it is taken back, brought back and widened there", { timeout: 150_000 }, async t => {
  const page = await sendBrowser(t, true, ["pages"], { script: [{ name: "remember", input: { text: LONG, said: LONG, kind: "convention" } }, { text: "记住了，这份就照这样写。" }, { text: "好的。" }] });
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
  assert.ok(oneLine <= 32, `long words keep to one line: ${oneLine}`);
  assert.equal(await evaluate(`(() => { const line = document.querySelector(${JSON.stringify(`${round} ${LINE}`)}), reply = [...document.querySelectorAll(${JSON.stringify(`${round} .assistant-msg--assistant`)})].at(-1); return line.getBoundingClientRect().top >= reply.getBoundingClientRect().bottom; })()`), true, "under the answer");
  await shot(take, "assistant-noted");
  await click(`${round} ${LINE} summary`);
  await waitFor(`document.querySelector(${JSON.stringify(`${round} [data-memory-noted="undo"]`)})?.checkVisibility()`);
  await shot(take, "assistant-noted-open");
  await wide(390); await shot(take, "assistant-noted-open-390"); await wide(1440);
  await click(`${round} [data-memory-noted="undo"]`);
  await waitFor(`${said(round)} === "已撤销，没有记录"`);
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(`${round} ${LINE} details`)}).open`), true, "it stays open where the person is");
  assert.ok(await evaluate(`document.querySelector(${JSON.stringify(`${round} ${LINE}`)}).innerText.includes("以后给住户的通知")`), "and still says which one");
  await shot(take, "assistant-noted-undone");
  await click(`${round} [data-memory-noted="again"]`);
  await waitFor(`${said(round)}?.startsWith("已记录")`);
  await click(`${round} [data-memory-noted="everywhere"]`);
  await waitFor(`document.querySelector(${JSON.stringify(`${round} .memory-noted`)})?.innerText.includes("适用于所有空间")`);
  const second = await say("好", first.work.work_id);
  await waitWork(page, first.work.work_id, view => view.work.state === "completed" && view.rounds.at(-1)!.run_id === second.run_id);
  console.error("PROBE2", JSON.stringify(await evaluate(`fetch('/api/assistant/works/${first.work.work_id}').then(r => r.json()).then(view => [view.work.state, view.rounds.map(one => [one.run_id, one.phase, one.text.slice(0, 20), one.turns.map(x => [x.kind, x.text.slice(0, 40)])])])`)), await evaluate(`[...document.querySelectorAll("[data-round]")].map(one => [one.dataset.round, one.innerText.slice(0, 120)])`));
  await waitFor(`document.querySelector('[data-round="${second.run_id}"]')?.innerText.includes("好的。")`);
  assert.equal(await evaluate(`[...document.querySelectorAll(${JSON.stringify(LINE)})].filter(one => one.checkVisibility()).length`), 0, "their next message takes it away");
});

test("Coding's page keeps the place and the shell says it there; the page learns only how high it is", { timeout: 180_000 }, async t => {
  const WORDS = "以后提交说明都写中文";
  const at = await openConversation(t, () => cogniaModelResponse("说明改成中文了。\n\n" + "这里是改动的说明。\n\n".repeat(6)), "", { extracted: raw => {
    const { destinations } = parseFencedMaterials<{ destinations: { replacement?: string; slots: Record<string, string> }[] }>(directCallOf(raw)!.user);
    return JSON.stringify({ drafts: raw.includes(WORDS) ? [{ slot_id: destinations.find(one => !one.replacement)!.slots.convention, text: WORDS, suggested_basis: "explicit", evidence: [{ source_id: "s0", quote: WORDS }] }] : [] });
  } });
  const { home, page, frame } = at, SLOT = "[data-host-memory-slot]", take = () => page.command<{ data: string }>("Page.captureScreenshot", { format: "png" });
  const run = await at.start(WORDS, "discuss", { original_input: { input_id: randomUUID(), text: WORDS } });
  await home.ended(run);
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  const reply = `[...document.querySelectorAll('[data-kind="assistant"]')].at(-1)`;
  await frame.waitFor(`${reply}?.innerText.includes("说明改成中文了")`, 30_000);
  const before = await frame.evaluate<number>(`${reply}.getBoundingClientRect().top`);
  for (let n = 0; n < 5; n++) { await new Promise(resolve => setTimeout(resolve, 3000)); console.error("PROBE", n, JSON.stringify({ rows: (await home.web.get<MemoryBoard>("/api/memory/board")).rows.map(row => row.text),
    place: await frame.evaluate(`(() => { const one = document.querySelector("[data-coding-kept]"); return one && [one.outerHTML, JSON.stringify(one.getBoundingClientRect()), one.closest("[data-run]")?.dataset.run]; })()`),
    slot: await page.evaluate(`document.querySelector("[data-host-memory-slot]")?.outerHTML.slice(0, 600) ?? null`),
    kept: await page.evaluate(`(async () => { const all = performance.getEntriesByType("resource").filter(one => one.name.includes("/api/memory/sessions")).map(one => one.name); return [all, all.length ? await fetch(all.at(-1)).then(async one => [one.status, await one.text()]) : null]; })()`) })); }

  await frame.waitFor(`document.querySelector("[data-coding-kept]")?.getBoundingClientRect().height > 0`, 10_000);
  const after = await frame.evaluate<number>(`${reply}.getBoundingClientRect().top`);
  t.diagnostic(`the answer moved by ${after - before}px as the line came`);
  assert.ok(Math.abs(after - before) <= 1, `what is being read stays where it is: ${before} → ${after}`);
  assert.equal(await frame.evaluate(`document.querySelector("[data-coding-kept]").textContent`), "", "the page holds none of its words");
  await shot(take, "coding-noted");
  await page.click(`${SLOT} ${LINE} summary`);
  await page.wait(`document.querySelector(${JSON.stringify(`${SLOT} [data-memory-noted="undo"]`)})?.checkVisibility()`);
  const [slot, place] = [await page.evaluate<number>(`document.querySelector(${JSON.stringify(SLOT)}).firstElementChild.getBoundingClientRect().height`), await frame.evaluate<number>(`document.querySelector("[data-coding-kept]").getBoundingClientRect().height`)];
  assert.ok(Math.abs(slot - place) <= 1, `the place is as high as what stands on it: ${slot}, ${place}`);
  await shot(take, "coding-noted-open");
  // A press right as it comes is not taken for one of the person's; it stands still for a moment first.
  await new Promise(resolve => setTimeout(resolve, 900));
  await page.click(`${SLOT} [data-memory-noted="undo"]`);
  await page.wait(`${said(SLOT)} === "已撤销，没有记录"`, { timeoutMs: 15_000 });
  assert.deepEqual((await home.web.get<MemoryBoard>("/api/memory/board")).rows, []);
  await page.evaluate(`document.querySelector(${JSON.stringify(`${SLOT} [data-memory-noted="again"]`)}).click()`);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal((await home.web.get<MemoryBoard>("/api/memory/board")).rows.length, 0, "a click no person made does nothing");
  await new Promise(resolve => setTimeout(resolve, 900));
  await page.click(`${SLOT} [data-memory-noted="again"]`);
  await page.wait(`${said(SLOT)}?.startsWith("已记录")`, { timeoutMs: 15_000 });
  await page.viewport(390, 844); await shot(take, "coding-noted-390"); await page.viewport(1440, 900);
  const next = await at.start("看一下当前目录", "discuss", { original_input: { input_id: randomUUID(), text: "看一下当前目录" } });
  await home.ended(next);
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await page.wait(`![...document.querySelectorAll(${JSON.stringify(`${SLOT} ${LINE}`)})].some(one => one.checkVisibility())`, { timeoutMs: 30_000 });
});
