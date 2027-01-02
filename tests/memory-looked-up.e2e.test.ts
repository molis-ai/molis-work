import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { openWork, sendBrowser, waitWork, type SendBrowser } from "./fixtures/assistant-send-journey.js";
import { openConversation } from "./fixtures/coding-conversation.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";

/**
 * 116-4 (decision 130): what an answer was given of the person's memories is one quiet line, folded, as a tool's is; opened, it names them. The look-up
 * and what came of it are one step. Real pages of a real Host; only the model's answers are scripted.
 */
const EVIDENCE = process.env.MOLIS_TURN_SHOTS, NOTICES = "system.assistant/conversation/notices";
const WORDS = ["通知先写时间和地点，不然总有人问。", "对外的通知发出前先给赵敏看一遍。\n\n上次没给她看，时间写错了，补发了一次。"];
const flat = (selector: string) => `(document.querySelector(${JSON.stringify(selector)})?.innerText.replace(/\\s+/g," ").trim() ?? null)`;
const coverSettled = (selector: string) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && el.getAttribute("data-cover-settled") === [b.left, b.top, b.width, b.height].map(Math.round).join(","); })()`;
async function shot(take: () => Promise<{ data: string }>, name: string) {
  if (!EVIDENCE) return;
  await mkdir(EVIDENCE, { recursive: true });
  const image = await take();
  await writeFile(join(EVIDENCE, name + ".png"), Buffer.from(image.data, "base64"));
}

async function say(page: SendBrowser, text: string, work_id?: string) {
  const sent = await page.evaluate<{ work: { work_id: string }; run_id: string }>(`fetch("/projects/${page.projectId}/api/assistant/send", { method: "POST", headers: molisWorkControlHeaders(),
    body: JSON.stringify({ ...${JSON.stringify({ text, scope: page.projectId, ...(work_id ? { work_id } : {}) })}, request_id: crypto.randomUUID() }) }).then(answer => answer.json())`);
  assert.ok(sent.work, JSON.stringify(sent));
  return { work: sent.work.work_id, run: sent.run_id };
}

test("the Assistant's line says how many memories were looked at, and opened it names them once", { timeout: 120_000 }, async t => {
  const page = await sendBrowser(t, true, ["pages"], { script: [{ name: "list-memories", input: { card_id: NOTICES } }, { text: "通知写好了：周六晚七点，河岸放映厅。" }, { text: "那就先这样。" }] });
  if (!page) return;
  const { evaluate, waitFor, click, navigate, command, sessionId } = page as SendBrowser;
  const take = () => command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
  await navigate(() => command("Page.navigate", { url: page.origin + "/projects/" + page.projectId + "/" }, sessionId));
  await waitFor("document.querySelector('[data-assistant-composer] textarea')");
  for (const text of WORDS) await evaluate(`fetch("/api/memory/items", { method: "POST", headers: molisWorkControlHeaders(), body: JSON.stringify(${JSON.stringify({ text, kind: "convention", spaces: [page.projectId], card_id: NOTICES })}) }).then(answer => answer.json())`);
  const first = await say(page, "eins zwei");
  await waitWork(page, first.work, view => view.work.state === "completed");
  await openWork(page, first.work);
  const line = `[data-round="${first.run}"] .mw-process`;
  await waitFor(`${flat(line + " summary")}?.includes("已查看 2 条记忆")`);
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(line + " details")}).open`), false, "folded");
  await shot(take, "assistant-line");
  await click(line + " summary");
  const row = line + " [data-memory-looked-row]", words = `[...document.querySelectorAll(${JSON.stringify(row + " .memory-looked__words")})].map(one => one.textContent)`;
  await waitFor(`${words}.length === 2 && document.querySelector(${JSON.stringify(row)}).checkVisibility()`);
  assert.deepEqual((await evaluate<string[]>(words)).sort(), [...WORDS].sort());
  assert.equal(await evaluate(`${flat(line)}.split("已查看").length - 1`), 2, "the line and its one step");
  await shot(take, "assistant-open");
  // One opened where it stands: kept out of this conversation from the next message on, and given every time in any other.
  const press = async (act: string) => { await click(`${row}[open] [data-memory-looked-act="${act}"]`); await waitFor(`document.querySelector(${JSON.stringify(`${row}[open] [data-memory-looked-act="${act}"]`)})?.getAttribute("aria-pressed") === "true"`); };
  await click(row + " summary"); await waitFor(`document.querySelector(${JSON.stringify(row + '[open] [data-memory-looked-act="skip"]')})?.checkVisibility()`);
  await shot(take, "assistant-one");
  await press("skip"); await press("always");
  assert.equal(await evaluate(`${flat(row + "[open]")}.includes("从下一条消息起，本次对话不再参考这条记忆")`), true);
  await shot(take, "assistant-skip");
  const wide = (width: number) => command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await wide(390); await waitFor(`document.querySelector(${JSON.stringify(row + "[open]")})?.checkVisibility()`);
  assert.equal(await evaluate(`(() => { const place = document.querySelector(${JSON.stringify(line + " [data-memory-looked]")}); return place.scrollWidth <= place.clientWidth; })()`), true, "narrow, nothing of it is cut off at the side");
  await shot(take, "assistant-skip-390"); await wide(1440);
  // Reworded and forgotten in the same place, and brought back within its minute.
  const pressed = (act: string) => click(`${row}[open] [data-memory-looked-act="${act}"]`), board = async () => (await evaluate<{ rows: { text: string }[] }>(`fetch("/api/memory/board").then(answer => answer.json())`)).rows.map(one => one.text).sort();
  const opened = await evaluate<string>(`document.querySelector(${JSON.stringify(row + "[open] .memory-looked__words")}).textContent`), other = WORDS.find(text => text !== opened)!, reworded = "对外的通知先给赵敏看";
  // Two at once: rewording the second leaves what was begun on the first.
  const nth = (at: number, inside: string) => `document.querySelectorAll(${JSON.stringify(row)})[${at}].querySelector(${JSON.stringify(inside)})`, edit = (at: number) => evaluate(`${nth(at, '[data-memory-looked-act="edit"]')}.click()`);
  const at = await evaluate<number>(`[...document.querySelectorAll(${JSON.stringify(row)})].findIndex(one => one.open)`), beside = 1 - at;
  await edit(at); await waitFor(`!!${nth(at, "textarea")}`); await evaluate(`${nth(at, "textarea")}.value = "写到一半"`);
  await evaluate(`${nth(beside, "summary")}.click()`); await edit(beside); await waitFor(`!!${nth(beside, "textarea")}`);
  assert.equal(await evaluate(`${nth(at, "textarea")}?.value`), "写到一半");
  for (const one of [beside, at]) { await evaluate(`${nth(one, '[data-memory-looked-act="cancel"]')}.click()`); await waitFor(`!${nth(one, "textarea")}`); }
  await evaluate(`${nth(beside, "summary")}.click()`);
  await pressed("edit"); await waitFor(`document.activeElement?.matches(${JSON.stringify(row + "[open] textarea")})`);
  const input = (text: string) => evaluate(`(() => {
    const field = document.activeElement;
    field.value = ${JSON.stringify(text)};
    field.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await input(reworded);
  await evaluate(`(() => {
    const send = window.fetch;
    window.fetch = async (...args) => {
      const answer = await send(...args);
      if (new URL(args[0]?.url ?? args[0], location.href).pathname === "/api/memory/change") {
        window.fetch = send;
        await new Promise(resolve => { window.releaseChange = resolve; });
      }
      return answer;
    };
  })()`);
  await pressed("save"); await waitFor("!!window.releaseChange");
  const drafts = `[...document.querySelectorAll(${JSON.stringify(row + " textarea")})].map(field => field.value)`;
  try {
    await click(row + "[open] textarea"); await input("还有一份附件");
    await click(row + ":not([open]) summary");
    await click(row + ':last-of-type [data-memory-looked-act="edit"]');
    await input("地点写全称");
    assert.deepEqual(await evaluate(drafts), ["还有一份附件", "地点写全称"]);
  } finally { await evaluate("window.releaseChange()"); }
  await waitFor(`${flat(row + "[open] .memory-looked__words")} === ${JSON.stringify(reworded)}`);
  assert.deepEqual(await board(), [reworded, other].sort());
  assert.deepEqual(await evaluate(drafts), ["还有一份附件", "地点写全称"]);
  await pressed("cancel");
  assert.deepEqual(await evaluate(drafts), ["地点写全称"]);
  await pressed("cancel");
  await pressed("forget"); await waitFor(`!!document.querySelector(${JSON.stringify(row + '[open] [data-memory-looked-act="back"]')})`);
  assert.deepEqual(await board(), [other]);
  await pressed("back"); await waitFor(`!!document.querySelector(${JSON.stringify(row + '[open] [data-memory-looked-act="skip"]')})`);
  assert.deepEqual(await board(), [reworded, other].sort());
  assert.equal(await evaluate("document.querySelector('[data-side-memory]')?.checkVisibility() ?? false"), false, "nothing opens beside it");
  const second = await say(page, "drei", first.work);
  await waitWork(page, first.work, view => view.work.state === "completed" && view.rounds.at(-1)!.run_id === second.run);
  await waitFor(`${flat(`[data-round="${second.run}"]`)}?.includes("那就先这样")`);
  assert.equal(await evaluate(`document.querySelector('[data-round="${second.run}"] .mw-process')`), null, "given again, it has nothing new to say of them");
  await shot(take, "assistant-next");
});

test("Coding's line says the same, and which ones they are is named right there by the platform", { timeout: 120_000 }, async t => {
  let asked = 0;
  const at = await openConversation(t, () => ++asked === 1 ? cogniaScriptedResponse({ name: "list-memories", input: { card_id: NOTICES } }) : cogniaModelResponse("按项目的约定写好了。"));
  const { home, page, frame } = at, take = () => page.command<{ data: string }>("Page.captureScreenshot", { format: "png" });
  for (const text of WORDS) await home.web.post("/api/memory/items", { text, kind: "convention", spaces: [home.project.project_id], card_id: NOTICES });
  const run = await at.start("eins zwei", "discuss");
  await home.ended(run);
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await frame.waitFor(`${flat(".mw-process summary")}?.includes("已查看 2 条记忆")`, 30_000);
  await shot(take, "coding-line");
  await frame.click(".mw-process summary");
  const place = "[data-coding-memory-looked]", SLOT = "[data-host-memory-slot] [data-memory-looked-row]";
  await frame.waitFor(`document.querySelector('${place}')?.checkVisibility()`);
  assert.equal(await frame.evaluate(`${flat(".mw-process")}.split("已查看").length - 1`), 2, "the line and its one step");
  await page.wait(`document.querySelectorAll("${SLOT}").length === 2 && document.querySelector("${SLOT}").checkVisibility({ visibilityProperty: true })`, { timeoutMs: 20_000 });
  assert.equal(await frame.evaluate(`document.body.innerText.includes("通知先写时间和地点")`), false, "the page learns none of the words");
  await shot(take, "coding-open");
  await page.click(`${SLOT} summary`);
  await page.wait(`document.querySelector('${SLOT}[open] [data-memory-looked-act="skip"]')?.checkVisibility()`, { timeoutMs: 10_000 });
  await shot(take, "coding-one");
  const wideWidth = await page.evaluate<number>(`document.querySelector("[data-host-memory-slot]").getBoundingClientRect().width`);
  await page.viewport(390, 844);
  await page.wait(`window.innerWidth === 390 && document.querySelector("[data-host-memory-slot]").getBoundingClientRect().right <= 391 && ${coverSettled(`${SLOT}[open] .memory-noted`)}`, { timeoutMs: 5_000 });
  await shot(take, "coding-one-390");
  await page.viewport(1440, 900);
  // Kept out of this conversation by a real press on the platform's own button, over the page.
  await page.wait(`window.innerWidth === 1440 && Math.abs(document.querySelector("[data-host-memory-slot]").getBoundingClientRect().width - ${wideWidth}) <= 2 && ${coverSettled(`${SLOT}[open] .memory-noted`)}`, { timeoutMs: 5_000 });
  await page.click(`${SLOT}[open] [data-memory-looked-act="skip"]`);
  await page.wait(`document.querySelector('${SLOT}[open] [data-memory-looked-act="skip"]')?.getAttribute("aria-pressed") === "true"`, { timeoutMs: 10_000 });
  await shot(take, "coding-skip");
});
