import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { openConversation } from "./fixtures/coding-conversation.js";
import { untilSetup } from "./fixtures/connector-assistant-model.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";

const EVIDENCE = process.env.MOLIS_TURN_SHOTS, NAMING = "system.assistant/conversation/naming", HABIT = "对话名写成「事｜要点」";

/** 116-4: where a conversation is renamed, one small line says its name goes by a habit of the person's, and leads to it; there the names it gave are listed. */
test("renaming the Assistant's or Coding's conversation says what its name goes by, and leads there; a name of the person's own says nothing", { timeout: 180_000 }, async t => {
  const at = await openConversation(t, () => cogniaModelResponse("好的。")), { home, page, frame } = at, project = home.project.project_id;
  const shot = async (name: string) => { if (!EVIDENCE) return; await mkdir(EVIDENCE, { recursive: true }); await writeFile(join(EVIDENCE, name + ".png"), Buffer.from((await page.command<{ data: string }>("Page.captureScreenshot", { format: "png" })).data, "base64")); };
  const habit = (await home.web.post<MemoryWriteResult>("/api/memory/items", { text: HABIT, kind: "preference", card_id: NAMING, spaces: ["*"] })).memory!.memory_id;
  const { body: { work } } = await home.call<AssistantSendResult>(project, "/api/assistant/send", { request_id: randomUUID(), scope: project, text: "核对放映时长" });
  const names = async () => (await home.web.get<{ names: { name: string }[] }>(`/api/memory/items/${habit}/names`)).names;
  const title = (await untilSetup(async () => (await names())[0], "the Assistant's name")).name;
  const id = await frame.evaluate<string>(`document.querySelector("[data-coding-session]").dataset.codingSession`);
  memoryHostFor(home.host)!.service.noteName({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project, consumer: "agent", plugin_id: CODING_PLUGIN_ID }, { name: "Release review", by: CODING_PLUGIN_ID, project_id: project, kind: "coding_session", id }, [habit]);

  // In the plugin's page the platform says it, on a place under the field; the page learns nothing of it.
  const SLOT = "[data-host-memory-slot] [data-memory-named]";
  await frame.click("[data-coding-rename]");
  await page.wait(`document.querySelector(${JSON.stringify(SLOT)})?.checkVisibility() && getComputedStyle(document.querySelector("[data-host-memory-slot]")).visibility === "visible"`, { timeoutMs: 30_000 });
  assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(SLOT)}).innerText`), "参考了你的命名习惯");
  assert.equal(await frame.evaluate(`document.querySelector(".coding-title-habit").textContent`), "");
  const [under, field] = [await page.evaluate<number>(`document.querySelector(${JSON.stringify(SLOT)}).getBoundingClientRect().top - document.querySelector('[data-work-surface="${CODING_PLUGIN_ID}"] iframe[data-plugin-frame]').getBoundingClientRect().top`), await frame.evaluate<number>(`document.querySelector(".coding-title-field").getBoundingClientRect().bottom`)];
  assert.ok(under >= field - 1 && under <= field + 16, `right under the field: ${under}, ${field}`);
  await shot("coding-rename");
  await page.click(SLOT);
  const beside = `document.querySelector('[data-memory-one="${habit}"]')`;
  await page.wait(`${beside}?.checkVisibility() && ${beside}.querySelectorAll("[data-memory-names] li").length === 2`, { timeoutMs: 30_000 });
  assert.match(await page.evaluate<string>(`${beside}.querySelector("[data-memory-names]").innerText.replace(/\\s+/g, " ")`), /Release review .*Coding.*助理/u);
  await shot("habit-names");
  // Gone on elsewhere, the field keeps what was written, which was nothing new.
  await frame.waitFor(`document.querySelector("[data-coding-title]")?.textContent === "Release review" && !document.querySelector(".coding-title-field")`, 15_000);
  await frame.click("[data-coding-rename]");
  await frame.evaluate(`(() => { const field = document.querySelector(".coding-title-field"); field.value = "我自己起的"; field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); })()`);
  await frame.waitFor(`document.querySelector("[data-coding-title]")?.textContent === "我自己起的" && !document.querySelector(".coding-title-field") && document.querySelector('[data-coding-session="${id}"]')?.innerText.includes("我自己起的")`, 15_000);
  await page.wait(`!document.querySelector("[data-host-memory-slot]")`, { timeoutMs: 10_000 });
  await frame.click("[data-coding-rename]");
  await page.wait(`document.querySelector("[data-host-memory-slot] [data-memory-named-checked]")?.dataset.memoryNamedChecked === "none"`, { timeoutMs: 10_000 });
  assert.equal(await page.evaluate(`document.querySelectorAll(${JSON.stringify(SLOT)}).length`), 0, "a name of their own goes by nothing");

  // The Assistant's, in the dialog it is renamed in.
  await page.command("Page.navigate", { url: `${home.origin}/projects/${project}/?openPlugin=memory` });
  await page.wait("document.querySelector('[data-memory-page] [data-memory-row]')?.checkVisibility() && document.querySelector('[data-assistant-composer] textarea')?.checkVisibility()", { timeoutMs: 60_000 });
  // The block beside is as it was left; without it there is room for the Assistant to be opened wide.
  await page.wait(`${beside}?.checkVisibility()`, { timeoutMs: 30_000 });
  await page.evaluate(`[...document.querySelectorAll("[data-side-close]")].find(one => one.checkVisibility()).click()`);
  await page.wait(`!${beside}?.checkVisibility()`, { timeoutMs: 15_000 });
  await page.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: ${JSON.stringify(work.work_id)} } }))`);
  await page.wait(`document.querySelector("[data-assistant-expand]")?.checkVisibility()`, { timeoutMs: 60_000 });
  await page.click("[data-assistant-expand]");
  const actions = `.assistant-directory [data-conversation="${work.work_id}"] button`;
  await page.wait(`document.querySelector(${JSON.stringify(actions)})?.checkVisibility()`, { timeoutMs: 30_000 });
  await page.click(actions);
  await page.click(".conversation-menu button:first-child");
  await page.wait(`document.querySelector("[data-page-dialog=prompt] [data-memory-named]")?.checkVisibility()`, { timeoutMs: 15_000 });
  assert.equal(await page.evaluate(`document.querySelector("[data-page-dialog=prompt] input").value`), title);
  assert.ok(await page.evaluate(`document.activeElement?.matches("[data-page-dialog=prompt] input")`), "the field has the keyboard");
  await shot("assistant-rename");
  await page.click("[data-page-dialog=prompt] [data-memory-named]");
  await page.wait(`!document.querySelector("[data-page-dialog]") && ${beside}?.checkVisibility()`, { timeoutMs: 30_000 });
  await shot("assistant-rename-habit");
});
