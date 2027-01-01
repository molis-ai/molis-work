import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ConversationSearchResult } from "@molis-ai/molis-work-contracts/services/conversations";
import { MEMORY_PERMISSIONS, memoryActions } from "@molis-ai/molis-work-contracts/services/memory";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { openConversation } from "./fixtures/coding-conversation.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { parseFencedMaterials } from "./fixtures/fenced-materials.js";
import { person } from "./fixtures/home-runtime.js";
import { isMemoryExtract } from "./fixtures/memory-extract.js";
import { pageText } from "./fixtures/page-text.js";
import { directCallOf } from "./fixtures/prompt-body.js";

/**
 * 116-5: the memory main path in one Home, one thing after the other as a person meets them, where the other tests take each by itself. What was said
 * once is kept and told, is with the next conversation, is put right, reaches only the spaces it is let into, is taken back out of a space, is summed
 * up at night, and is gone with what rested on it once forgotten; a restart changes none of it. Only the model's answers are scripted.
 */
const EVIDENCE = process.env.MOLIS_TURN_SHOTS;
const FIRST = "以后回复先给结论", NOTICE = "以后给住户的通知都先写时间和地点", RIGHTED = "给住户的通知改成先写要他们做什么，时间放第二句", HIDDEN = "以后标题都用蓝色", SEEN = "以后落款都写物业服务中心";
/** What the model draws out of each message, and the card it puts it on. */
const DRAWN: Record<string, { kind: string; card: string; over?: string }> = { [FIRST]: { kind: "preference", card: "工作方式" }, [NOTICE]: { kind: "convention", card: "通知" }, [RIGHTED]: { kind: "convention", card: "通知", over: NOTICE }, [HIDDEN]: { kind: "preference", card: "通知" }, [SEEN]: { kind: "convention", card: "通知" } };

test("what was said once is kept, used, put right, let in and out of a space, summed up at night and forgotten, in one Home", { timeout: 300_000 }, async t => {
  const extractions: string[] = [];
  const at = await openConversation(t, () => cogniaModelResponse("好的，照这样写。"), "", { extracted: raw => {
    const data = parseFencedMaterials<{ sources: { id: string; text: string }[]; existing: { id: string; text: string }[]; cards: { id: string; name?: string; keeps: string }[]; destinations: { replacement?: string; slots: Record<string, string> }[] }>(directCallOf(raw)!.user);
    extractions.push(...data.sources.map(one => one.text));
    return JSON.stringify({ drafts: data.sources.flatMap(({ id, text }) => {
      const drawn = DRAWN[text]; if (!drawn) return [];
      const old = drawn.over && data.existing.find(one => one.text === drawn.over)?.id;
      const to = data.destinations.find(one => old ? one.replacement === old : !one.replacement)!, card = data.cards.find(one => JSON.stringify(one).includes(drawn.card))?.id;
      return [{ slot_id: to.slots[drawn.kind] ?? Object.values(to.slots)[0], text, suggested_basis: "explicit", evidence: [{ source_id: id, quote: text }], ...(card ? { card } : {}) }];
    }) });
  } });
  const { home, page } = at, here = home.project.project_id, there = home.other.project_id;
  const own = bindActionClient(home.host.homeActionClient(), () => person(MEMORY_PERMISSIONS));
  const shot = async (name: string) => { if (!EVIDENCE) return; await new Promise(resolve => setTimeout(resolve, 400)); await mkdir(EVIDENCE, { recursive: true }); await writeFile(join(EVIDENCE, name + ".png"), Buffer.from((await page.command<{ data: string }>("Page.captureScreenshot", { format: "png" })).data, "base64")); };
  const until = (expression: string) => page.wait(expression, { timeoutMs: 30_000 });
  const all = async () => (await own.invoke(memoryActions.list, {})).items, one = async (text: string) => { const found = (await all()).find(item => item.text === text); assert.ok(found, `${text}\n${JSON.stringify((await all()).map(item => item.text))}`); return found; };
  const soon = async (holds: () => Promise<boolean>, what: string) => { for (let tries = 0; tries < 200; tries++) { if (await holds()) return; await new Promise(resolve => setTimeout(resolve, 100)); } assert.fail(what); };
  /** One message to the Assistant, answered; and what the model was sent for that round. */
  const say = async (text: string, { project = here, work_id, incognito }: { project?: string; work_id?: string; incognito?: boolean } = {}) => {
    const from = home.requests.length;
    const sent = await home.call<AssistantSendResult & { run_id: string }>(project, "/api/assistant/send", { request_id: randomUUID(), scope: project, text, ...(work_id ? { work_id } : {}), ...(incognito ? { remembering: { incognito: true, no_earlier: false } } : {}) });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    const id = sent.body.work.work_id;
    await soon(async () => { const view = (await home.call<AssistantWorkView>(project, `/api/assistant/works/${id}`)).body; return view.work.state === "completed" && view.rounds.at(-1)!.run_id === sent.body.run_id; }, `not answered: ${text}`);
    return { work_id: id, run_id: sent.body.run_id, asked: home.requests.slice(from).map(request => JSON.stringify(request)).filter(raw => !isMemoryExtract(raw) && raw.includes(JSON.stringify(text).slice(1, -1))).join("\n") };
  };
  const open = async (work_id: string) => { await page.evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: ${JSON.stringify(work_id)} } }))`); };
  const memories = async () => { await page.command("Page.navigate", { url: `${home.origin}/projects/${here}/?openPlugin=memory` }); await until("document.querySelector('[data-memory-page]')?.checkVisibility() && document.querySelectorAll('[data-memory-page] .memory-card').length > 0"); };
  /** One night, whose model sums up what it is told to where those stand together, and puts what is on no card on a new one. */
  const night = (sum: { text: string; from: readonly string[] }, card: { name: string; keeps: string; open_when: string }) => memoryHostFor(home.host)!.service.upkeep(
    { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, consumer: "ui", person: true, operation_id: randomUUID() }, { patterns: async data => {
      const id = (text: string) => data.memories.find(item => item.text === text)?.id, from = sum.from.flatMap(text => id(text) ?? []), righted = data.memories.find(item => item.text === RIGHTED), loose = data.memories.filter(item => !item.card);
      if (righted) assert.deepEqual(righted.said, [RIGHTED], "the night is not shown the words they took back");
      return { patterns: from.length === sum.from.length ? [{ kind: "convention" as const, text: sum.text, rests_on: from }] : [],
        new_cards: loose.length ? [{ id: "new-1", category: data.categories[0]!.id, ...card }] : [], file: loose.map(item => ({ memory: item.id, card: "new-1" })) };
    } });

  // Said once, kept, and told in one folded line under the answer.
  await say(FIRST);
  await soon(async () => (await all()).some(item => item.text === FIRST), "the first was not kept");
  const notice = await say(NOTICE);
  await soon(async () => (await all()).some(item => item.text === NOTICE), "the notice rule was not kept");
  assert.deepEqual((await one(NOTICE)).spaces, [here], "only where it was said");
  await open(notice.work_id);
  const line = `document.querySelector('[data-round="${notice.run_id}"] [data-reading-key="noted"] summary')`;
  await until(`${line}?.innerText.includes("已记录")`);
  await shot("walk-01-noted");
  assert.deepEqual([(await one(FIRST)).cards, (await one(NOTICE)).cards], [["system.assistant/conversation/working"], ["system.assistant/conversation/notices"]]);

  // The next conversation has what every task needs, and is told where the rest is.
  const next = await say("帮我写张停水通知");
  assert.ok(next.asked.includes(FIRST), "the way of working is with it");
  assert.ok(!next.asked.includes(NOTICE), "what is on another card is not given unasked");

  // Put right: the old words are out of use, the new ones are the same memory.
  const before = await one(NOTICE);
  await say(RIGHTED);
  await soon(async () => (await all()).some(item => item.text === RIGHTED), "it was not put right");
  assert.ok(!(await all()).some(item => item.text === NOTICE && item.state === "active"), "the old one is not used beside it");
  assert.equal((await one(RIGHTED)).memory_id, before.memory_id, "the same memory, with other words");

  // Another project has none of it until the person lets it in, and no longer once they take that back.
  let turn = 0;
  const elsewhere = async () => (await say(`帮我拟第 ${++turn} 个回复`, { project: there })).asked.includes(FIRST);
  assert.equal(await elsewhere(), false);
  await own.invoke(memoryActions.change, { action: "spaces", memory_id: (await one(FIRST)).memory_id, spaces: [here, there] });
  assert.equal(await elsewhere(), true);
  await own.invoke(memoryActions.change, { action: "spaces", memory_id: (await one(FIRST)).memory_id, spaces: [here] });
  assert.equal(await elsewhere(), false);

  // Unseen: nothing is kept of it.
  await say(HIDDEN, { incognito: true });
  await say(SEEN);
  await soon(async () => (await all()).some(item => item.text === SEEN), "what was said after it was not kept");
  assert.ok(!extractions.includes(HIDDEN) && !(await all()).some(item => item.text === HIDDEN));
  const found = async (query: string) => (await home.call<ConversationSearchResult>(here, "/api/memory/conversations?" + new URLSearchParams({ query, from: "molis" }))).body.conversations.length;
  assert.deepEqual([await found("都用蓝色"), await found("时间放第二句")], [1, 1], "their own search still finds both (S-conversations-search)");

  await memories(); await shot("walk-02-page");
  await page.click(`[data-memory-page] [data-memory-row="${(await one(RIGHTED)).memory_id}"] .memory-row__open`);
  await until("document.querySelector('[data-side-memory] .memory-said')");
  assert.ok((await page.evaluate<string>("document.querySelector('[data-side-memory] .memory-said').innerText")).startsWith(RIGHTED), "it quotes what was said last, not what they took back");
  await shot("walk-03-beside");

  // At night: summed up on top of a card, and put on a card of its own when none fits.
  const write = async (text: string) => (await own.invoke(memoryActions.write, { text, kind: "convention", spaces: [here] })).memory!;
  const mail = await write("给业主的邮件先写要对方确认什么"); const loose = await write("海报用横版，四周留白");
  // The night looks at what stands on one card together.
  await own.invoke(memoryActions.changeCards, { action: "file", id: (await one(RIGHTED)).cards![0]!, memory_ids: [mail.memory_id] });
  const SUM = "写给别人的东西，第一句先写要对方做什么。";
  const report = await night({ text: SUM, from: [RIGHTED, "给业主的邮件先写要对方确认什么"] }, { name: "排版", keeps: "版面怎么排。", open_when: "排版面时。" });
  assert.deepEqual([report.patterns, report.filed, report.new_cards], [1, 1, 1]);
  const sum = await one(SUM);
  assert.match((await one(loose.text)).cards![0]!, /^own\//u, "on a card made for it");
  await memories(); await until(`document.querySelector('[data-memory-page] [data-memory-row="${sum.memory_id}"]')`); await shot("walk-04-night");
  await page.click(`[data-memory-page] [data-memory-row="${sum.memory_id}"] .memory-row__open`);
  await until("document.querySelector('[data-side-memory] [data-memory-edit=\"text\"]')"); await shot("walk-05-rests-on");
  const told = await say("再核对一遍");
  await open(told.work_id);
  const notedNight = pageText("zh")("workbench.memory-page.noted-night-one", { text: "" }).split("「")[0]!;
  await until(`document.querySelector('[data-round="${told.run_id}"] [data-reading-key="noted-night"] summary')?.innerText.includes(${JSON.stringify(notedNight)})`);
  await page.click(`[data-round="${told.run_id}"] [data-reading-key="noted-night"] summary`);
  await shot("walk-06-night-told");

  // Forgotten, what rested on it goes too; both are gone after a restart, and the rest is as it was.
  const live = async () => (await all()).filter(item => item.state === "active" && [RIGHTED, SUM].includes(item.text)).map(item => item.text).sort(), both = [RIGHTED, SUM].sort();
  assert.deepEqual(await live(), both);
  const forgetting = await own.invoke(memoryActions.forget, { memory_ids: [(await one(RIGHTED)).memory_id] });
  assert.deepEqual(await live(), [], "what was forgotten, and what rested on it alone, is not used");
  await own.invoke(memoryActions.takeBack, { forget_id: forgetting.forget_id });
  assert.deepEqual(await live(), both, "taken back in time, both are as they were");
  await own.invoke(memoryActions.forget, { memory_ids: [(await one(RIGHTED)).memory_id] });
  assert.deepEqual(await live(), []);
  // No key of a service gets in, whoever writes it.
  const key = "sk-ant-api03-" + "A1b2C3d4".repeat(12);
  assert.equal((await own.invoke(memoryActions.write, { text: `模型服务的密钥是 ${key}`, kind: "convention", spaces: [here] })).outcome, "refused");
  assert.ok(!(await all()).some(item => item.text.includes(key)));
  await page.command("Page.navigate", { url: "about:blank" });
  const kept = (await all()).map(item => item.text).sort();
  await home.restart();
  const again = bindActionClient(home.host.homeActionClient(), () => person(MEMORY_PERMISSIONS));
  assert.deepEqual((await again.invoke(memoryActions.list, {})).items.map(item => item.text).sort(), kept);
  assert.ok(!kept.some(text => [RIGHTED, SUM].includes(text)));
});
