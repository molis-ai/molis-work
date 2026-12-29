import { foldConversation, selectMatter } from "./fixtures/workbench-bar.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { openCharacters } from "./fixtures/characters-store.js";
import { molisWorkHostProjectReference, pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { defineBackgroundTasksAction, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codeBundle } from "./fixtures/code-package.js";
import { person, ref } from "./fixtures/home-sandbox.js";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";
import { CODING_BOX, CODING_OPEN } from "./fixtures/coding-composer.js";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { typedActionClient } from "./fixtures/typed-actions.js";
import { JELLY_PLUGIN_ID, jellyActions } from "@molis-ai/molis-work-plugin-jelly";
import { addLocalDays } from "@molis-ai/molis-work-plugin-sdk";

const chrome = sharedGoalChrome();
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { cogniaScriptedResponse as reply } from "./fixtures/cognia-model-response.js";
import { assistantTextModel } from "./fixtures/assistant-text-model.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

// specs/work-line §4.4 as §16「第十三版的落点」 rewrote it: a press on an event turns the conversation to it — its name in the
// conversation's line, its page in a tab at the top, what is known of it in the information column. The event here is a plugin's
// (a todo planned for today), so nothing in the workbench knows its kind: the card is the platform's composed display.

const pad = (value: number) => String(value).padStart(2, "0");
const today = () => { const at = new Date(); return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`; };
/** Whom the conversation is with: the name in its one line — an event's, a work's, a Character's, or 新工作 for a new conversation. */
const ABOUT = "document.querySelector('[data-assistant-head-title]')?.textContent";
const NEW = "新工作";

test("WLHR-02 WLHR-03: the real event card shows each Agent proposal and records both answers in its original queue", { timeout: 120_000 }, async t => {
  const ids = ["file-to-approve", "file-to-reject"], agentSession = "quote-agent-session";
  let eventId: string;
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { localHost, projectId, origin, homeDirectory, databasePath, command, sessionId, navigate, waitFor, evaluate, click, setViewport } = browser;
  assert.ok(localHost && projectId);
  const store = openTodoStore(homeDirectory, undefined, projectId!);
  try {
    eventId = store.create({ title: "核对报价", planned_date: today() }, { actor: "user", actorId: "test" }).item.id;
  } finally { store.close(); }
  await setViewport(1440, 900);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  const event = `[data-work-lists] [data-work-event*="todo-planned:${eventId}"]`;
  const card = `[data-assistant-event-card] [data-event-card="todo_item:${eventId}"]`;
  await waitFor(`document.querySelector(${JSON.stringify(event)})`, 20_000);
  await openEvent(browser, event);
  await waitFor(`document.querySelector(${JSON.stringify(card)})?.getClientRects().length`, 15_000);
  const reference = molisWorkHostProjectReference({ projectId, databasePath });
  const tasks = defineBackgroundTasksAction("fixture.quotes", ["quote"], "Quotes", []);
  const collection = { source: { surface: "quotes", title: "示例", icon: "list" }, tasks: [{
    subject: { kind: "quote", id: "quote" }, title: "整理报价单", state: "approval", details: [], waiting: true,
    updated_at: new Date().toISOString(), executor: { kind: "plugin", label: "示例" }, serves: [{ kind: "todo_item", id: eventId }],
    scope: "project", commands: [], decisions: [], held_reviews: { session_id: agentSession, ids }, open: null,
  }] };
  const bundle = codeBundle(undefined, (files, manifest) => {
    files[PLUGIN_PACKAGE_FILES.entry] = `export default { start() { return { views: [], actions: [{
      capability_id: ${JSON.stringify(tasks.capability_id)}, version: 1, handle: () => (${JSON.stringify(collection)})
    }] }; } };`;
    return { ...manifest, permissions: [], actions: [{ ...tasks, action: { ...tasks.action, local_id: "quotes" } }] };
  });
  const client = localHost.actionClient(reference), caller = person(projectId);
  const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  const provider = (await localHost.inspectActions(caller, reference)).find(action => action.capability_id === tasks.capability_id)?.provider;
  assert.ok(provider?.plugin_id && provider.plugin_install_id);
  const agents = localHost.ensureAgentService(homeDirectory, () => { throw new Error("The web composition owns the Agent service"); });
  await agents.ready;
  const queue = agents.agentHost.reviews;
  const delivered: Array<[string, string]> = [];
  // C6: a non-bundled installation's proposal, including escaped HTML, spans several pages of changes.
  const removed = Array.from({ length: 729 }, (_, i) => `旧报价 · ${i}`);
  const added = Array.from({ length: 1357 }, (_, i) => `新报价 <1200> · ${i}`);
  const afterText = added.join("\n") + "\n";
  for (const id of ids) {
    queue.request({ review_id: id, reference: { owner: { kind: "agent-review", project_id: projectId, plugin_id: provider.plugin_id, install_id: provider.plugin_install_id }, id, version: "proposal-1" },
      project_id: projectId, plugin_id: provider.plugin_id, kind: "text-edit", run: { session_id: agentSession, run_id: "run" },
      requested_at: new Date().toISOString(),
      document: { kind: "text-edit", target_path: id + ".md", exists: true, before_text: id === ids[0] ? removed.join("\n") + "\n" : "旧报价\n", after_text: id === ids[0] ? afterText : "新报价 <1200>" } });
    queue.registerDecisionHandler(id, async (input, commit) => {
      const receipt = await commit();
      delivered.push([id, input.decision]);
      return receipt;
    });
  }
  await evaluate("document.dispatchEvent(new CustomEvent('molis-work:attention-refresh'))");
  const selector = (id: string) => card + ` [data-task-decision="${id}"]`;
  const kept = ids.map(selector);
  await waitFor(`document.querySelector(${JSON.stringify(kept[1])})?.getClientRects().length`, 15_000);
  const snapshot = await evaluate<string>(`sessionStorage.getItem(${JSON.stringify(`molis.work-line.last:${projectId}`)})`);
  assert.match(snapshot, /核对报价/);
  assert.doesNotMatch(snapshot, /review_html|file-to-approve|file-to-reject|新报价/);
  for (const [at, id] of ids.entries()) {
    const part = `document.querySelector(${JSON.stringify(kept[at])})`;
    assert.equal(await evaluate(`${part}.dataset.reviewVersion`), "proposal-1");
    assert.match(await evaluate<string>(`${part}.querySelector('.agent-review-doc').textContent`), /新报价 <1200>/);
    assert.match(await evaluate<string>(`${part}.querySelector('.agent-review-doc').textContent`), new RegExp(id));
  }
  const approval = kept[0] + ' [data-decision-answer="approve"]';
  const rejection = kept[1] + ' [data-decision-answer="reject"]';
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(approval)}).textContent.trim()`), "批准");
  const capture = async (name: string) => {
    if (!shouldSaveReviewScreenshots()) return;
    const directory = reviewEvidenceUrl("work-line-held-reviews/");
    await mkdir(directory, { recursive: true });
    const screenshot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
    await writeFile(new URL(name, directory), Buffer.from(screenshot.data, "base64"));
  };
  await capture("held-review-event-card.png");
  const showInformation = async () => {
    const toggle = "[data-assistant-side-toggle]";
    if (await evaluate(`document.querySelector('${toggle}').ariaExpanded === 'false'`)) await click(toggle);
  };
  await setViewport(1024, 800);
  await showInformation();
  await waitFor(`innerWidth === 1024 && document.querySelector(${JSON.stringify(rejection)})?.getClientRects().length`);
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, "1024px: the event card fits the page");
  await capture("held-review-event-card-1024.png");
  // A language change in another window loads this page again in the window's own layout (rule 93), and the held card is drawn in the new words.
  await navigate(() => evaluate(`(async () => {
    await molisWorkRequest('/api/ui/locale', { body: { preference: 'en' } });
    const channel = new BroadcastChannel('molis-work-ui-language');
    channel.postMessage({ tag: 'en' });
    channel.close();
  })()`));
  // The reloaded page keeps the conversation on this event and its card, with the conversation folded: open it again.
  const expand = "[data-work-bar] .work-expand[aria-controls=assistant-panel]";
  await waitFor(`document.readyState === 'complete' && document.documentElement.lang === 'en' && document.querySelector(${JSON.stringify(approval)})?.textContent.trim() === 'Approve' && document.querySelector(${JSON.stringify(expand)})`, 20_000);
  if (await evaluate(`document.querySelector(${JSON.stringify(expand)}).getAttribute('aria-expanded') === 'false'`)) await click(expand);
  await showInformation();
  await waitFor(`document.querySelector(${JSON.stringify(approval)})?.getClientRects().length`, 15_000);
  const fullChange = kept[0] + ' [data-review-detail="full-change"]';
  await click(fullChange + " > summary");
  const pages = await evaluate<string[]>(`[...document.querySelectorAll(${JSON.stringify(fullChange + " > details")})].map(page => page.dataset.reviewDetail)`);
  assert.ok(pages.length > 1);
  const seen: string[] = [];
  for (const page of pages) {
    const selector = fullChange + ` > [data-review-detail="${page}"]`;
    if (!await evaluate(`document.querySelector(${JSON.stringify(selector)}).open`)) await click(selector + " > summary");
    const code = `document.querySelector(${JSON.stringify(selector + " code")})`;
    assert.ok(await evaluate(`${code}.checkVisibility()`));
    seen.push(...(await evaluate<string>(`${code}.innerText`)).split("\n"));
  }
  assert.deepEqual(seen, [...removed.map(line => "− " + line), ...added.map(line => "+ " + line)]);
  await click(approval);
  await waitFor(`!document.querySelector(${JSON.stringify(kept[0])})`, 15_000);
  assert.equal(queue.receipt(ids[0])?.status, "approved");
  assert.deepEqual(queue.receipt(ids[0])?.source, { kind: "person", actor_id: LOCAL_PERSON_ACTOR_ID });

  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] }, sessionId);
  await waitFor("document.documentElement.dataset.resolvedTheme === 'dark'");
  await setViewport(680, 844);
  await showInformation();
  await waitFor(`innerWidth === 680 && document.querySelector(${JSON.stringify(rejection)})?.getClientRects().length`);
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, "680px: the event card fits the page");
  await setViewport(390, 844, true);
  await waitFor("innerWidth === 390 && document.querySelector('[data-assistant-panel][data-layout=drawer]')");
  await showInformation();
  await waitFor(`document.querySelector(${JSON.stringify(rejection)})?.getClientRects().length`);
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, "390px: the event card fits the page");
  await capture("held-review-event-card-390-dark.png");
  await click(rejection);
  await waitFor(`!document.querySelector(${JSON.stringify(kept[1])})`, 15_000);
  assert.equal(queue.receipt(ids[1])?.status, "rejected");
  assert.deepEqual(queue.receipt(ids[1])?.source, { kind: "person", actor_id: LOCAL_PERSON_ACTOR_ID });
  assert.deepEqual(delivered, [[ids[0], "approve"], [ids[1], "reject"]]);
});
type EventBrowser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;

async function openEvent(browser: EventBrowser, row: string) {
  await foldConversation(browser);
  await browser.click("[data-work-state]");
  await openInList(browser, row.replace("[data-work-lists]", "[data-work-pop]"));
}

/** Goes to an event from the open list: what is done is a row that leads there; anything else opens in the list first, with its own way there. */
async function openInList(browser: EventBrowser, row: string) {
  const card = row.replace("[data-work-event", "[data-work-stack-card");
  await browser.waitFor(`document.querySelector(${JSON.stringify(card)})?.checkVisibility() || document.querySelector('[data-work-overview-open]')?.checkVisibility()`);
  if (!await browser.evaluate(`Boolean(document.querySelector(${JSON.stringify(card)}))`)) {
    if (await browser.evaluate("document.querySelector('[data-work-overview-open]').ariaExpanded === 'false'")) await browser.click("[data-work-overview-open]");
    await browser.waitFor(`document.querySelector(${JSON.stringify(row)})?.checkVisibility()`);
    await browser.click(row);
    return;
  }
  if (!await browser.evaluate(`document.querySelector(${JSON.stringify(card)}).hasAttribute('data-open')`)) await browser.click(`${card} .work-stack-head`);
  await browser.waitFor(`document.querySelector(${JSON.stringify(card + " [data-work-stack-open]")})?.checkVisibility()`);
  await browser.click(`${card} [data-work-stack-open]`);
}

test("JPRV-05 the upcoming event opens the rescheduled date even when a note shares its ID", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["jelly"], requireChrome: true });
  assert.ok(browser?.localHost && browser.projectId);
  const { localHost, projectId, databasePath, command, sessionId, origin } = browser;
  const client = typedActionClient(localHost.actionClient(molisWorkHostProjectReference({ projectId, databasePath })));
  const caller = { ...person(projectId), permissions: ["jelly:read", "jelly:write"] };
  const original = addLocalDays(today(), 2), moved = addLocalDays(original, 1);
  const { series } = await client.invoke(caller, jellyActions.createSeries, { series: {
    title: "每周核对", start_date: original, rule: { unit: "day", every: 7 },
  } });
  await client.invoke(caller, jellyActions.updateSeries, { id: series.id, scope: "onlyThis", original_date: original, patch: { start_date: moved, title: "周会改期" } });
  const id = series.id + "@" + original;
  const { note } = await client.invoke(caller, jellyActions.saveNote, { id, body: "单独的笔记" });
  const stage = await pluginFrameBrowser(t, browser, JELLY_PLUGIN_ID);
  await browser.setViewport(1440, 900);
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  const row = `[data-work-lists] [data-work-event*="jelly:${id}"]`;
  await browser.waitFor(`document.querySelector(${JSON.stringify(row)})`, 20_000);
  await openEvent(browser, row);
  await stage.waitFor("document.querySelector('[data-jelly-form] [name=start_date]')?.checkVisibility()");
  assert.deepEqual(await stage.evaluate("['start_date', 'title'].map(name => document.querySelector('[data-jelly-form]').elements.namedItem(name).value)"), [moved, "周会改期"]);
  assert.deepEqual((await client.invoke(caller, jellyActions.note, { id })).note, note);
});

const press = (selector: string) => `document.querySelector(${JSON.stringify(selector)}).click()`;
/** The page in front, at the top: its tab, and the key that closes it (which goes back to a new conversation, WLN-07). */
const PAGE = "[...document.querySelectorAll('.tab-item.is-active')].find(tab => tab.getClientRects().length)";
const CLOSE_PAGE = `${PAGE}.querySelector('[data-tab-close]').click()`;
/** Back with the Assistant: 「给谁」 → 助理 (WLN-03: the receiver, the conversation's line and the placeholder are one thing). */
const TAG = "document.querySelector('[data-assistant-composer] [data-composer-receiver]')", SEND_TO = "document.querySelector('[data-assistant-send-to]')";
async function openReceiver({ click, evaluate, waitFor }: EventBrowser) {
  // A new conversation names nobody in the input. More opens the same menu.
  if (await evaluate(`${TAG}?.checkVisibility()`)) await click("[data-assistant-composer] [data-composer-receiver]");
  else {
    await click("[data-assistant-composer] [data-composer-add]");
    await click("[data-assistant-composer] [data-composer-control=to]");
  }
  await waitFor(`${SEND_TO}?.matches(':popover-open')`, 15_000);
}
async function toAssistant(browser: EventBrowser): Promise<void> {
  const { evaluate, waitFor } = browser;
  await openReceiver(browser);
  await evaluate(`[...${SEND_TO}.querySelectorAll('[role=menuitemradio]')].find(item => item.querySelector('[data-slot=menu-item-label] > span').textContent === '助理').click()`);
  await waitFor(`${ABOUT} === ${NEW_TITLE}`, 10_000);
}
const NEW_TITLE = `'${NEW}'`;
/** 在办, the one way in to the tasks (POLISH-69): its tab in the information column. */
const INPUT = "document.querySelector('[data-assistant-composer] .mw-composer__input')";
const type = (words: string) => `(() => { const input = ${INPUT}; input.focus(); input.value = ${JSON.stringify(words)}; input.dispatchEvent(new Event('input', { bubbles: true })); })()`;
async function waitForWorks<T extends { work_id: string; serves?: Array<{ id: string }> }>(
  evaluate: <V>(expression: string) => Promise<V>,
  worksExpr: string,
  predicate: (list: T[]) => boolean,
  timeoutMs = 15_000,
): Promise<T[]> {
  const deadline = Date.now() + timeoutMs;
  let list: T[] = [];
  while (Date.now() < deadline) {
    list = await evaluate<T[]>(worksExpr);
    if (predicate(list)) return list;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error(`waitForWorks timed out after ${timeoutMs}ms: ${JSON.stringify(list)}`);
}

test("MLN-06 WLN-20: returning to an item's event restores its conversation, draft and selection", { timeout: 180_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser?.projectId) return;
  const { projectId, web, evaluate, waitFor, click } = browser;
  const store = openTodoStore(browser.homeDirectory, undefined, browser.projectId!);
  const task = store.create({ title: "核对合同", planned_date: today() },
    { actor: "user", actorId: "test" }).item;
  store.close();
  const api = `/projects/${projectId}/api/mainline/`;
  const create = async (name: string) => (await web.post<{ item: { item_id: string } }>(api + "items/create", { name })).item.item_id;
  const first = await create("合同事项"), second = await create("另一件事");
  await web.post(api + "holds/bind", { subject: { kind: "todo_item", id: task.id }, target: { kind: "work_item", id: first } });
  // A desktop window: the demo project has five more plugins' rows since batch 108, and the default window no longer holds the item list.
  await browser.setViewport(1440, 960);
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + "/projects/" + projectId + "/" }, browser.sessionId));
  const selectItem = (id: string, name: string) => selectMatter(browser, id, name);
  await selectItem(first, "合同事项");
  const row = `[data-work-lists] [data-work-event*="todo-planned:${task.id}"]`;
  await waitFor(`Boolean(document.querySelector(${JSON.stringify(row)}))`);
  await openEvent(browser, row);
  const aboutTask = `${INPUT}?.placeholder.includes('核对合同')`;
  await waitFor(aboutTask);
  await evaluate(type("再确认落款日期"));
  await evaluate(`${INPUT}.setSelectionRange(1, 4, 'backward')`);
  await selectItem(second, "另一件事");
  await waitFor(`${INPUT}?.value === '' && !(${aboutTask})`);
  await selectItem(first, "合同事项");
  await waitFor(aboutTask);
  await waitFor(`${INPUT}.value === '再确认落款日期' && ${INPUT}.selectionStart === 1 && ${INPUT}.selectionEnd === 4`);
  await browser.reloadPage();
  await waitFor(aboutTask);
  await waitFor(`${INPUT}.value === '再确认落款日期' && ${INPUT}.selectionDirection === 'backward'`);

  // A page with its own receiver saves words with their business owner. The workspace restores the editor over that same tab.
  const sessionId = "item-contract-coding";
  await codingSessions(browser.homeDirectory, projectId!).create(noEffect, { project_id: projectId, session_id: sessionId, title: "合同代码", runtime_id: "prologue", at: new Date().toISOString() });
  await web.post(api + "holds/bind", { subject: { kind: "coding_session", id: sessionId }, target: { kind: "work_item", id: first } });
  const url = browser.origin + "/projects/" + projectId + "/?openObject=coding_session&openItem=" + sessionId;
  await browser.navigate(() => browser.command("Page.navigate", { url }, browser.sessionId));
  const coding = `${CODING_OPEN} && globalThis.molisBarReceivers.front()?.options.receiver()?.label === '合同代码'`;
  // The first open of the Coding page in this Home loads its client cold; on an overloaded runner that passed the default 10 seconds.
  await waitFor(coding, 30_000);
  await click(CODING_BOX);
  await browser.command("Input.insertText", { text: "先核对这两行代码" }, browser.sessionId);
  await evaluate(`${INPUT}.setSelectionRange(1, 4, 'backward')`);
  await selectItem(second, "另一件事");
  await waitFor(`${INPUT}.value === '' && !(${coding})`);
  // Return from an already open menu with the group expanded. Pressing the project circle again would hide it.
  await foldConversation(browser);
  await click("[data-bar-menu=projects]");
  await click("[data-ml-index-open]");
  await waitFor(`document.querySelector('[data-project-matters] [data-ml-pick="${first}"]')?.checkVisibility()`);
  await selectItem(first, "合同事项");
  assert.equal(await evaluate("document.querySelector('[data-bar-panel=projects]').hidden"), true);
  const restored = async () => {
    await waitFor(coding);
    await waitFor(`${INPUT}.value === '先核对这两行代码'`);
    await waitFor(`${INPUT}.selectionStart === 1 && ${INPUT}.selectionEnd === 4 && ${INPUT}.selectionDirection === 'backward'`);
  };
  await restored();
  await browser.reloadPage();
  await restored();
});

test("WLN-03 WLN-07 WLN-08 WLN-12 WLN-13 POLISH-66: a press on an event turns the conversation to it (its line, the placeholder, the row marked) and opens its page at the top, with its composed card in the information column, its own draft, and words sent for it", { timeout: 150_000 }, async t => {
  // A task behind an event is one under way: the fixture model holds its first reply, so the round the words start is really running.
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome, prepareHome: async home => { await assistantTextModel(t, home, "好的。"); } });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, homeDirectory, evaluate, waitFor, click } = browser;
  const store = openTodoStore(homeDirectory, undefined, projectId!);
  const item = store.create({ title: "给王总回电话", notes: "问预算", planned_date: today() }, { actor: "user" as const, actorId: "test" }).item;
  store.close();
  const subject = { kind: "todo_item", id: item.id };
  // The todo's event among the line's others (the demo project's Inbox and Feed put theirs there too).
  const PRESS = `[data-work-lists] [data-work-event*="todo-planned:${item.id}"]`, EVENT = `document.querySelector(${JSON.stringify(PRESS)})`;
  // Every Send's body, as the page posted it.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `window.__sent = []; (() => { const real = window.fetch; window.fetch = function (input, init) {
    try { const url = typeof input === 'string' ? input : input.url; if (/\\/api\\/assistant\\/send$/.test(new URL(url, location.href).pathname) && init && typeof init.body === 'string') window.__sent.push(JSON.parse(init.body)); } catch {}
    return real.apply(this, arguments); }; })();` }, sessionId);
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));

  // The todo is on the line, from the page's one attention read.
  await waitFor(`${EVENT}?.textContent.includes('给王总回电话')`, 20_000);
  assert.equal(await evaluate(`${EVENT}.hasAttribute('aria-current')`), false, "nothing is focused at now");

  // WLN-07: a press opens the conversation on the event — its name in the conversation's line, its page in a tab at the top;
  // the event keeps its place in its list and is the one marked there.
  await openEvent(browser, PRESS);
  await waitFor(`${ABOUT} === '给王总回电话'`);
  assert.equal(await evaluate("document.querySelector('[data-assistant-panel]').hidden"), false, "the conversation opened");
  assert.equal(await evaluate(`${EVENT}.getAttribute('aria-current')`), "true", "its row is the one marked in the list");
  await waitFor(`(${PAGE}?.textContent ?? '').includes('给王总回电话')`, 15_000);
  assert.equal(await evaluate("document.querySelector('.assistant-tab, [data-assistant-tabs]')"), null, "POLISH-68: there is no tab row over the conversation");
  // WLN-03: the one input now speaks to the event, and the receiver names it.
  assert.match(String(await evaluate(`${INPUT}.placeholder`)), /给王总回电话/u);
  assert.match(String(await evaluate("document.querySelector('[data-assistant-composer]').textContent")), /给王总回电话/u, "the receiver tag names the event");

  // WLN-08: the card is the platform's composed display of the event's object.
  await waitFor("(document.querySelector('[data-assistant-event-card]')?.textContent || '').includes('给王总回电话')", 15_000);
  assert.equal(await evaluate("Boolean(document.querySelector('[data-assistant-event-card]').closest('[data-assistant-side]')) && !document.querySelector('[data-assistant-thread]').contains(document.querySelector('[data-assistant-event-card]'))"), true, "POLISH-11: the card stands in the information column, not among what was said");
  if (shouldSaveReviewScreenshots()) {
    const shot = new URL("../.impeccable/qa/review/work-line/", import.meta.url);
    await mkdir(shot, { recursive: true });
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await writeFile(new URL("event-tab-1440.png", shot), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  }

  // WLN-13: words half written here stay here; a new conversation's box is its own.
  await evaluate(type("先问预算"));
  await toAssistant(browser);
  await waitFor(`${INPUT}.value === ''`);
  assert.equal(await evaluate(`${EVENT}.hasAttribute('aria-current')`), false, "back with the Assistant no row is marked");
  assert.doesNotMatch(String(await evaluate(`${INPUT}.placeholder`)), /给王总回电话/u);
  await openEvent(browser, PRESS);
  await waitFor(`${ABOUT} === '给王总回电话' && ${INPUT}.value === '先问预算'`);

  // WLN-12: sent here, the words start a work done for this event — not a conversation of its own, not another work.
  await evaluate("document.querySelector('[data-assistant-composer] [data-composer-send]').click()");
  await waitFor("window.__sent.length > 0");
  const [sent] = await evaluate<Array<{ text: string; for_event?: unknown; scope?: unknown; work_id?: string }>>("window.__sent");
  assert.deepEqual([sent!.text, sent!.for_event, sent!.work_id, sent!.scope], ["先问预算", subject, undefined, projectId]);
  const works = `fetch(${JSON.stringify(`/projects/${projectId}/api/assistant/works`)}).then(response => response.json()).then(body => body.items)`;
  const made = await waitForWorks(evaluate, works, list => list.some(work => (work.serves || []).some(one => one.id === item.id)), 15_000);
  assert.deepEqual(made.map(work => work.serves), [[subject]], "one work, done for the event");
  await waitFor(`${ABOUT} === '给王总回电话'`);
  // The line now shows the event with a task behind it (the work serves it), and it is still the focused one.
  await waitFor(`${EVENT}?.getAttribute('aria-current') === 'true'`);

  // WLN-36: the work is a task behind the event: a row under it in 在办. The row opens the task's card in the information
  // column's place: whom it is done for, one step to that event, and 「修改」 to move it — off the event it is an event of its
  // own, and back.
  const CARD = "document.querySelector('[data-work-task-float] [data-task-card]')";
  const ROW = "[...document.querySelectorAll('[data-work-lists] [data-task-open]')].find(row => row.textContent.includes('先问预算'))", LIST = `${ROW}.closest('[data-work-list-rows]').dataset.workListRows`;
  // The row's list is chosen (its tab), then the row is pressed: the event stands in 在办 while a task runs for it, in 接下来 before one starts.
  const openRow = `(() => { const row = ${ROW}; document.querySelector('[data-info-tab="' + ${LIST} + '"]').click(); row.click(); })()`;
  await waitFor(`Boolean(${ROW})`, 20_000);
  assert.match(String(await evaluate(`${ROW}.closest('.work-list-item').textContent`)), /给王总回电话[\s\S]*先问预算/u, "the row stands under the event it is done for");
  await evaluate(openRow);
  await waitFor(`${CARD} && document.activeElement?.matches('[data-task-panel-close]')`);
  // Report a layout regression independently so Escape and the subsequent keyboard checks still run.
  await t.test("decision 49: the task card fits under the information tabs", async () => {
    const { card, column, tabs } = await evaluate<Record<string, { left: number; right: number; top: number; bottom: number }>>(`(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
      return { card: rect('[data-work-task-float]'), column: rect('[data-assistant-side]'), tabs: rect('[data-info-tabs]') };
    })()`);
    assert.ok(card.left >= column.left && card.right <= column.right && card.top >= tabs.bottom && card.bottom <= column.bottom,
      JSON.stringify({ card, column, tabs }));
  });
  // Esc takes the innermost first (36A-3): the card goes, the row it was opened from has the focus again and its list still shows.
  for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
  await waitFor(`!document.querySelector('[data-work-task-float]') && document.activeElement === ${ROW} && document.querySelector('[data-assistant-side]').dataset.info === ${LIST}`);
  await evaluate(`${ROW}.click()`);
  await waitFor(`${CARD} && document.activeElement?.matches('[data-task-panel-close]')`);
  // WLN-35, WLN-18: narrower, the card stays inside the window; on a phone it is a layer that stands clear of the line.
  for (const [width, height] of [[900, 800], [390, 780]] as const) {
    await command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
    await waitFor(`(() => { const card = document.querySelector('[data-work-task-float]')?.firstElementChild?.getBoundingClientRect(), line = document.querySelector('.work-line[data-work-line]').getBoundingClientRect(); return Boolean(card) && card.width > 0 && card.left >= -1 && card.right <= innerWidth + 1 && card.top >= -1 && card.bottom <= innerHeight + 1 && (innerWidth > 540 || card.bottom <= line.top + 1); })()`, 10_000);
  }
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await waitFor(`Boolean(${CARD}) && document.querySelector('[data-work-task-float]').dataset.place === 'column'`, 10_000);
  assert.equal(await evaluate(`${CARD}.querySelector('[data-task-acceptance]').hidden`), true, "PWA-146: a task nothing is asked of says nothing about requirements");
  assert.match(String(await evaluate(`${CARD}.querySelector('.work-task-facts').textContent`)), /为哪个事件给王总回电话/u);
  await click("[data-work-task-float] [data-place-change]");
  await waitFor("document.querySelector('[data-place-menu]')");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-place-menu] [aria-checked=\"true\"]')].map(item => item.textContent.trim())"), ["给王总回电话"], "the menu ticks where it is now");
  await click('[data-place-menu] [data-place-to="new_event"]');
  await waitForWorks(evaluate, works, list => list.some(work => work.work_id === made[0]!.work_id && !(work.serves || []).length), 15_000);
  await waitFor(`/为哪个事件先问预算/u.test(${CARD}?.querySelector('.work-task-facts').textContent || '') && [...document.querySelectorAll('[data-work-lists] [data-work-event]')].some(node => node.textContent.includes('先问预算'))`, 20_000);
  await click("[data-work-task-float] [data-place-change]");
  await click(`[data-place-menu] [data-place-event*="todo-planned:${item.id}"]`);
  await waitForWorks(evaluate, works, list => list.some(work => work.work_id === made[0]!.work_id && (work.serves || []).some(one => one.id === item.id)), 15_000);
  await waitFor(`/为哪个事件给王总回电话/u.test(${CARD}?.querySelector('.work-task-facts').textContent || '')`, 20_000);
  // One step from the card to the event; the card's back key is one press back to the list.
  await toAssistant(browser);
  await evaluate(openRow);
  await waitFor(`Boolean(${CARD})`);
  await evaluate(press("[data-work-task-float] [data-task-event]"));
  await waitFor(`${ABOUT} === '给王总回电话' && !document.querySelector('[data-work-task-float]')`);
  assert.equal(await evaluate("document.querySelector('[data-toast]:not([hidden])')?.textContent || ''"), "", "nothing was refused on the way");
  await evaluate(openRow);
  await waitFor(`Boolean(${CARD})`);
  if (shouldSaveReviewScreenshots()) {
    const shot = new URL("../.impeccable/qa/review/work-line/", import.meta.url);
    await mkdir(shot, { recursive: true });
    await writeFile(new URL("task-panel-1440.png", shot), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  }
  await evaluate(press("[data-work-task-float] [data-task-panel-close]"));
  await waitFor(`!document.querySelector('[data-work-task-float]') && document.querySelector('[data-info-tab="' + ${LIST} + '"]').getAttribute('aria-selected') === 'true'`);

  // PWA-145 PWA-146: what is asked of a task hangs on the task itself. Its card in the panel sums the requirements up in the same
  // three readings an event's card does, and 「逐项审阅」 opens the column on the task — a task done for no event gets there too.
  const asked = await evaluate<{ status: number; body: unknown }>(`fetch(${JSON.stringify(`/projects/${projectId}/api/acceptance/requirements`)}, { method: 'POST',
    headers: { 'content-type': 'application/json', ...(globalThis.molisWorkControlHeaders?.() || {}) },
    body: ${JSON.stringify(JSON.stringify({ subject: { provider_id: "system.assistant.rules", subject: { kind: "assistant_work", id: made[0]!.work_id } },
      requirements: [{ id: "r1", statement: "先问清预算上限", requires_person: false }, { id: "r2", statement: "回电前给你看一眼要点", requires_person: true }] }))} }).then(async response => ({ status: response.status, body: await response.json().catch(() => ({})) }))`);
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  await evaluate(openRow);
  await waitFor(`${CARD} && !${CARD}.querySelector('[data-task-acceptance]').hidden`, 15_000);
  assert.match(String(await evaluate(`${CARD}.querySelector('[data-task-acceptance]').textContent`)), /0\/2.*逐项审阅/su, "the card counts what is asked of the task");
  assert.equal(await evaluate(`(() => { const card = ${CARD}.getBoundingClientRect(), part = ${CARD}.querySelector('[data-task-acceptance]').getBoundingClientRect(); const sum = ${CARD}.querySelector('[data-task-acceptance] .work-reqs-sum'); return part.left >= card.left && part.right <= card.right + 0.5 && ${CARD}.scrollWidth <= ${CARD}.clientWidth + 1 && sum.scrollWidth <= sum.clientWidth + 1; })()`), true, "the summary fits the card and none of its readings is cut");
  if (shouldSaveReviewScreenshots()) {
    const shot = new URL("../.impeccable/qa/review/work-line/", import.meta.url);
    await mkdir(shot, { recursive: true });
    await writeFile(new URL("task-card-requirements-1440.png", shot), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  }
  await click("[data-work-task-float] [data-acceptance-open]");
  await waitFor("!document.querySelector('[data-work-task-float]') && document.querySelector('[data-side-block=acceptance] [data-acceptance-column]')?.checkVisibility() && document.querySelectorAll('[data-acceptance-column] [data-requirement]').length === 2", 15_000);
  assert.match(String(await evaluate("document.querySelector('[data-acceptance-column]').textContent")), /先问清预算上限.*回电前给你看一眼要点/su, "the column goes through the task's own requirements");
  // It is a block of the right column like any other, beside the page: Escape puts it away.
  assert.equal(await evaluate("document.querySelector('[data-plugin-stage]').getBoundingClientRect().right <= document.querySelector('[data-side-panel]').getBoundingClientRect().left + 1"), true, "the page gives way to it");
  await evaluate("document.querySelector('[data-acceptance-column]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  await waitFor("document.querySelector('[data-side-block=\"acceptance\"]').hidden");

  // WLN-07: closing the event's page goes back to a new conversation with the Assistant.
  await openEvent(browser, PRESS);
  await waitFor(`${ABOUT} === '给王总回电话' && (${PAGE}?.textContent ?? '').includes('给王总回电话')`, 15_000);
  await evaluate(CLOSE_PAGE);
  await waitFor(`${ABOUT} === ${NEW_TITLE}`);
  assert.equal(await evaluate(`${EVENT}.hasAttribute('aria-current')`), false);
  assert.equal(await evaluate("document.documentElement.scrollWidth <= window.innerWidth"), true, "no sideways scroll");

  // WLN-17: Alt+L opens the overview. Escape returns to the circle. The conversation's tabs and rows keep their own arrow navigation.
  const key = (init: string) => `(document.activeElement && document.activeElement !== document.body ? document.activeElement : document).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ${init} }))`;
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'KeyL', key: 'l', altKey: true }))`);
  assert.equal(await evaluate("document.activeElement.closest('[data-work-pop]') !== null && document.activeElement.matches('button')"), true, "Alt+L opens the list and focuses a row of it");
  await evaluate(key("key: 'Escape'"));
  await waitFor("document.querySelector('[data-work-pop]').hidden && document.activeElement.matches('[data-work-state]')");
  if (await evaluate("document.querySelector('[data-assistant-panel]').hidden")) await browser.click("button[data-dialog-open]");
  const list = await evaluate<string>(`${EVENT}.closest('[data-work-list-rows]').dataset.workListRows`);
  const LIST_TAB = `document.querySelector('[data-info-tab="${list}"]')`, INFO_TAB = `document.querySelector('[data-info-tab="info"]')`;
  await evaluate(`${INFO_TAB}.click(); ${INFO_TAB}.focus()`);
  for (let at = 0; at < 4 && !await evaluate<boolean>(`document.activeElement === ${LIST_TAB}`); at++) await evaluate(key("key: 'ArrowRight'"));
  await waitFor(`document.activeElement === ${LIST_TAB} && ${LIST_TAB}.getAttribute('aria-selected') === 'true' && !document.querySelector('[data-work-lists]').hidden`);
  await evaluate(key("key: 'ArrowDown'"));
  const ROWS = `[...document.querySelectorAll('[data-work-lists] [data-work-list-rows="${list}"] :is([data-work-event],[data-task-open],[data-subtask-open],[data-work-lists-earlier])')]`;
  assert.equal(await evaluate(`document.activeElement === ${ROWS}[0]`), true, "↓ from the list's tab goes to its first row");
  if (await evaluate<number>(`${ROWS}.length`) > 1) {
    await evaluate(key("key: 'ArrowDown'"));
    assert.equal(await evaluate(`document.activeElement === ${ROWS}[1]`), true, "↓ moves to the next row");
    await evaluate(key("key: 'ArrowUp'"));
    assert.equal(await evaluate(`document.activeElement === ${ROWS}[0]`), true, "↑ moves back");
  }
  await evaluate(`${EVENT}.focus()`);
  await evaluate(key("key: 'Escape'"));
  await waitFor(`${INFO_TAB}.getAttribute('aria-selected') === 'true' && document.querySelector('[data-work-lists]').hidden && !document.querySelector('[data-assistant-panel]').hidden`);
  assert.equal(await evaluate(`document.activeElement === ${INFO_TAB}`), true, "Escape puts keyboard focus back on the information tab");
  await evaluate(key("key: 'Escape'"));
  await waitFor("document.querySelector('[data-assistant-panel]').hidden");

  // The personal menu opens notices. Start from another focus target so simply
  // hiding the popup without restoring keyboard focus cannot satisfy either assertion.
  for (const [name, trigger, popup] of [
    ["composer add menu", "[data-assistant-composer] [data-composer-add]", "[data-assistant-composer] .mw-composer__start [data-compose-menu]"],
    ["notices", "[data-bar-notices]", "[data-notifications]"],
  ] as const) {
    if (name === "notices") await browser.click("[data-bar-you]");
    const button = `document.querySelector('${trigger}')`, panel = `document.querySelector('${popup}')`;
    // The list of notifications is not on the page before it is first opened.
    await waitFor(`${button}?.checkVisibility() && ${panel}?.hidden !== false`);
    await evaluate(`${INPUT}.focus(); ${button}.click()`);
    await waitFor(`${panel}?.checkVisibility() && ${panel}.contains(document.activeElement)`);
    await evaluate(`${panel}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await waitFor(`${panel}.hidden`);
    assert.equal(await evaluate(name === "notices" ? "document.activeElement.matches('[data-bar-you]')" : `document.activeElement === ${button}`), true, "Escape returns focus to the button for " + name);
  }
  await browser.click("button[data-dialog-open]");
  await browser.click(`[data-info-tab="${list}"]`);
  await waitFor(`!document.querySelector('[data-assistant-panel]').hidden && ${LIST_TAB}.getAttribute('aria-selected') === 'true'`);
  await evaluate(`${EVENT}.focus()`);
  const from = await evaluate<string>("document.activeElement.dataset.workEvent");
  await evaluate("document.activeElement.click()");
  await waitFor(`${ABOUT} === '给王总回电话' && document.querySelector('[data-work-lists] [data-work-event][aria-current]')?.dataset.workEvent === ${JSON.stringify(from)}`);
  await waitFor(`(${PAGE}?.textContent ?? '').includes('给王总回电话')`, 15_000);
  await evaluate(CLOSE_PAGE);
  await waitFor(`${ABOUT} === ${NEW_TITLE}`);
  assert.equal(await evaluate("document.querySelectorAll('[data-work-lists] [data-work-event][aria-current]').length"), 0, "closing its page goes back to a new conversation");

  // The card route answers only for an event that is on the person's line.
  const refused = await evaluate<{ status: number; code?: string }>(`fetch(${JSON.stringify(`/projects/${projectId}/api/mainline/event/surfaces`)}, { method: 'POST', headers: { 'content-type': 'application/json', ...(globalThis.molisWorkControlHeaders?.() || {}) },
    body: JSON.stringify({ subject: { kind: 'todo_item', id: 'not-on-the-line' } }) }).then(async response => ({ status: response.status, code: (await response.json().catch(() => ({}))).error?.code }))`);
  assert.equal(refused.status >= 400, true, "an object that is not on the line gets no card");
});

test("WLN-18: at 390 the event's conversation is a layer above the one input and its work state, which stay in reach", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, homeDirectory, evaluate, waitFor } = browser;
  const store = openTodoStore(homeDirectory, undefined, projectId!);
  const item = store.create({ title: "给王总回电话", planned_date: today() }, { actor: "user" as const, actorId: "test" }).item;
  store.close();
  const PRESS = `[data-work-lists] [data-work-event*="todo-planned:${item.id}"]`;
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await waitFor(`document.querySelector(${JSON.stringify(PRESS)})`, 20_000);
  await openEvent(browser, PRESS);
  await waitFor(`${ABOUT} === '给王总回电话'`);
  await waitFor("(document.querySelector('[data-assistant-event-card]')?.textContent || '').includes('给王总回电话')", 15_000);
  if (shouldSaveReviewScreenshots()) {
    const shot = new URL("../.impeccable/qa/review/work-line/", import.meta.url);
    await mkdir(shot, { recursive: true });
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await writeFile(new URL("event-tab-390.png", shot), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  }
  const box = await evaluate<{ panel: number; foot: number; input: number; width: boolean; small: string[] }>(`(() => { const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
    return { panel: Math.round(rect('[data-assistant-panel]').bottom), foot: Math.round(rect('[data-work-line-slot]').top), input: Math.round(rect('[data-assistant-composer] .mw-composer__input').top),
      width: document.documentElement.scrollWidth <= window.innerWidth,
      small: [...document.querySelectorAll('[data-work-state], button[data-dialog-open], [data-assistant-head] .dock-window-action, [data-info-tab]')].filter(node => { const at = node.getBoundingClientRect(); return at.width > 0 && (at.height < 44 || at.width < 44); }).map(node => [node.outerHTML.slice(0,100), node.offsetWidth, node.offsetHeight].join(" ")) }; })()`);
  assert.equal(box.width, true, "no sideways scroll");
  // The conversation must leave the input and its work state within reach.
  assert.ok(box.panel <= box.foot + 1 && box.panel <= box.input + 1, `the dialog ends above the input's block and the input (${JSON.stringify(box)})`);
  assert.deepEqual(box.small, [], "every target in the foot, the conversation's line and the column's tabs is at least 44px");
});

// A genuine delegation with a still-running child. A change of event must reach
// both the original reply and the open task through their authorised streams.
test("WLN-32: the reply that handed a task out says where it went; 「修改」 opens the task's card with where it can go, and the row follows the change", { timeout: 150_000 }, async t => {
  let eventId: string, handed = false, childCalls = 0;
  const finish = Promise.withResolvers<void>();
  t.after(() => finish.resolve());
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome, prepareHome: async home => {
    await recordingTextModel(t, home, async body => {
      const first = JSON.stringify(body.messages.find(message => message.role === "user")?.content);
      if (first?.includes("询问会议预算")) {
        childCalls++;
        await finish.promise;
      } else if (!handed && first?.includes("顺便订会议室")) {
        handed = true;
        return reply({ name: "delegate-work", input: { title: "先问预算", brief: "询问会议预算", acceptance: "确认金额", for_event: { kind: "todo_item", id: eventId } } });
      }
      return reply(undefined, "好的。");
    });
  } });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, homeDirectory, evaluate, waitFor, click } = browser;
  const store = openTodoStore(homeDirectory, undefined, projectId!);
  const item = store.create({ title: "给王总回电话", planned_date: today() }, { actor: "user" as const, actorId: "test" }).item;
  store.close();
  const PRESS = `[data-work-lists] [data-work-event*="todo-planned:${item.id}"]`;
  eventId = item.id;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  const send = "document.querySelector('[data-assistant-composer] [data-composer-send]').click()";
  const works = `fetch(${JSON.stringify(`/projects/${projectId}/api/assistant/works`)}).then(response => response.json()).then(body => body.items)`;

  await waitFor(`document.querySelector(${JSON.stringify(PRESS)})?.textContent.includes('给王总回电话')`, 20_000);
  await toAssistant(browser);
  await waitFor(`${INPUT}.value === ''`);
  await evaluate(type("顺便订会议室")); await evaluate(send);
  const made = await waitForWorks(evaluate, works, list => childCalls > 0 && list.some(work => work.serves?.some(one => one.id === item.id)), 20_000);
  const task = made.find(work => work.serves?.some(one => one.id === item.id))!.work_id;
  const talk = made.find(work => work.work_id !== task)!.work_id;
  // Come back through the list: both the initial snapshot and later changes matter.
  await openEvent(browser, PRESS);
  await waitFor(`${ABOUT} === '给王总回电话'`);
  await evaluate("document.querySelector('[data-assistant-works-toggle]').click()");
  await waitFor(`document.querySelector('[data-assistant-works] [data-work-id=${JSON.stringify(talk)}]')`, 15_000);
  await evaluate(`document.querySelector('[data-assistant-works] [data-work-id=${JSON.stringify(talk)}]').click()`);
  await waitFor(`${ABOUT} === '测试工作' && document.querySelector('[data-assistant-thread] .assistant-msg--user')?.textContent === '顺便订会议室'`, 15_000);

  // The row stands under that reply: done for the event, by the event's name on the line.
  const ROW = `document.querySelector(${JSON.stringify(`[data-assistant-thread] [data-placed-task="${task}"]`)})`, WHERE = `${ROW}?.querySelector('.work-reply-placed-where')?.textContent`;
  await waitFor(`${WHERE} === '关联到「给王总回电话」'`, 20_000);
  assert.equal(await evaluate(`${ROW}.previousElementSibling?.matches('.assistant-round')`), true, "it ends the reply that handed the task out");
  const entry = ".assistant-board button.mw-task-line:not([data-board-group])";
  await waitFor(`document.querySelector('${entry}')?.offsetWidth > 0`);
  assert.equal(await evaluate(`${ROW}.checkVisibility()`), false, "the board represents the child only once");
  await click(entry);
  const placed = `.assistant-main > [data-placed-task="${task}"]`, current = `document.querySelector('${placed} .work-reply-placed-where')`;
  await waitFor(`${current}?.checkVisibility() && ${current}.textContent === '关联到「给王总回电话」'`);
  const button = await evaluate<{ name: string; border: string }>(`(() => { const node = document.querySelector('${placed} [data-place-change]'); return { name: node.textContent.trim(), border: getComputedStyle(node).borderTopWidth }; })()`);
  assert.deepEqual(button, { name: "修改", border: "1px" }, "「修改」 is a button with an edge");
  if (shouldSaveReviewScreenshots()) {
    const shot = new URL("../.impeccable/qa/review/work-line/", import.meta.url);
    await mkdir(shot, { recursive: true });
    await writeFile(new URL("reply-placed-1440.png", shot), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  }

  // 「修改」: the task's card in the information column's place, with where it can go; the event it is on is ticked.
  await click(`${placed} [data-place-change]`);
  await waitFor("document.querySelector('[data-work-task-float] [data-task-card] [data-place-menu]')", 20_000);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-place-menu] [aria-checked=\"true\"]')].map(node => node.textContent.trim())"), ["给王总回电话"]);
  // Moved: the work goes on as it was (same work, nothing started again), and the row, the line and the panel say the new place.
  const before = await evaluate<Array<{ work_id: string }>>(works);
  // Focus must not reread a streamed conversation. Hold a real view from the
  // step switch instead, until the child has moved on the live subscription.
  await evaluate(`(() => {
    const inner = window.fetch, target = '/api/assistant/works/' + encodeURIComponent(${JSON.stringify(talk)});
    window.__reads = 0;
    window.fetch = async function (input, init) {
      const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
      if (path.endsWith(target) && (init?.method || 'GET') === 'GET') window.__reads++;
      const response = await inner.apply(this, arguments);
      if (path.endsWith(target + '/ask-each-step')) {
        window.__oldTask = (await response.clone().json()).delegated?.find(task => task.work_id === ${JSON.stringify(task)});
        await new Promise(resolve => { window.__releaseLate = resolve; });
        window.__delivered = true;
      }
      return response;
    };
    window.dispatchEvent(new Event('focus'));
    document.querySelector('[data-assistant-block="path"] input[role="switch"]').click();
  })()`);
  await waitFor("window.__releaseLate", 10_000);
  assert.equal(await evaluate("window.__oldTask?.serves?.[0]?.id"), item.id, "the held reply really has the old place");
  await click('[data-place-menu] [data-place-to="new_event"]');
  await waitFor(`${WHERE} === '新事件「先问预算」'`, 25_000);
  await waitFor(`${current}?.checkVisibility() && ${current}.textContent === '新事件「先问预算」'`);
  const said = await evaluate<string[]>(`new Promise(resolve => {
    const seen = new Set(), end = performance.now() + 500;
    window.__releaseLate();
    const look = () => {
      seen.add(${WHERE}); seen.add(${current}?.textContent);
      if (performance.now() < end || !window.__delivered) requestAnimationFrame(look);
      else resolve([...seen]);
    };
    look();
  })`);
  assert.deepEqual(said, ["新事件「先问预算」"], "neither the reply nor the open task shows the old place for even one frame");
  assert.equal(await evaluate("window.__reads"), 0, "focus did not reread the streamed work");
  assert.equal(childCalls, 1, "changing the event never restarts the child");
  await waitFor("[...document.querySelectorAll('[data-work-lists] [data-work-event]')].some(node => node.textContent.includes('先问预算'))", 20_000);
  assert.match(String(await evaluate("document.querySelector('[data-work-task-float] .work-task-facts').textContent")), /为哪个事件先问预算/u);
  assert.deepEqual((await evaluate<Array<{ work_id: string }>>(works)).map(work => work.work_id).sort(), before.map(work => work.work_id).sort(), "no work was started or ended by moving it");
  assert.equal(await evaluate("document.querySelector('[data-toast]:not([hidden])')?.textContent || ''"), "");
  assert.equal(await evaluate("document.documentElement.scrollWidth <= window.innerWidth"), true, "no sideways scroll");
});

// WLN-32: the list under the circle is drawn again whenever an event changes. Drawn between a press and its release, the row
// pressed was another node by then: the browser sent no click, and the focus fell off the page.
test("an event pressed as the line changes still opens: its row stays until the press is over", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, homeDirectory, evaluate, waitFor, click, setViewport } = browser;
  const add = (title: string) => {
    const store = openTodoStore(homeDirectory, undefined, projectId!);
    try { return store.create({ title, planned_date: today() }, { actor: "user" as const, actorId: "test" }).item.id; } finally { store.close(); }
  };
  const id = add("给王总回电话"), OVERVIEW = "document.querySelector('[data-work-overview]')";
  const CARD_ROW = `[data-work-overview] [data-work-stack-card*="todo-planned:${id}"]`, ROW = `document.querySelector('${CARD_ROW} .work-stack-head')`;
  await setViewport(1440, 900);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await waitFor(`document.querySelector('[data-work-lists] [data-work-event*="todo-planned:${id}"]')`, 20_000);
  await foldConversation(browser);
  await click("[data-work-state]");
  await waitFor(`${ROW}?.checkVisibility()`);
  const point = await evaluate<{ x: number; y: number }>(`(() => { window.__row = ${ROW}; const box = __row.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
  const mouse = (type: string) => command("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 }, sessionId);
  // The read that brings the change is the page's own; it is seen here to have arrived while the button is still held.
  await evaluate(`document.addEventListener('molis-work:attention', event => { if (event.detail.line?.events.some(one => one.title === '核对合同')) setTimeout(() => { window.__read = true; }); })`);
  await mouse("mousePressed");
  add("核对合同");
  await evaluate("document.dispatchEvent(new CustomEvent('molis-work:attention-refresh'))");
  await waitFor("window.__read", 15_000);
  assert.equal(await evaluate("__row.isConnected"), true, "the row pressed is still there");
  await mouse("mouseReleased");
  await waitFor(`document.querySelector('${CARD_ROW}').hasAttribute('data-open') && ${OVERVIEW}.textContent.includes('核对合同')`);
  // What its owner declares of it stands under the row, without the name and the way to it that the row already has.
  await waitFor(`document.querySelector('${CARD_ROW} [data-work-stack-object] .mw-presentation--card')?.checkVisibility()`, 15_000);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('${CARD_ROW} :is(.mw-preview-card>strong,.mw-presentation__band,[data-presentation-action$=":open"])')].filter(node => node.checkVisibility()).length`), 0);
  await click(`${CARD_ROW} [data-work-stack-open]`);
  await waitFor(`${ABOUT} === '给王总回电话'`);
});

// WLN-03, WLN-40, B36F-04: 「发给」 lists the project's real Characters and the line's events. The chosen member has its own draft
// and is sent as a stable reference to start a new conversation with it.
test("WLN-03 WLN-40: 「发给」 lists the Assistant, the Characters and the line's events; a Character chosen there is whom the conversation is with, with a draft of its own, and the next Send starts a conversation with it", { timeout: 150_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, homeDirectory, evaluate, waitFor } = browser;
  const store = openTodoStore(homeDirectory, undefined, projectId!);
  const item = store.create({ title: "给王总回电话", planned_date: today() }, { actor: "user" as const, actorId: "test" }).item;
  store.close();
  const characters = openCharacters(homeDirectory, "web-user");
  t.after(() => characters.close());
  const original = characters.service.create({ title: "严格的编辑", instructions: "先核对文章结构", host_tools: [] });
  const member = characters.service.roles.addMember(projectId!, original.character_id);
  const editor = { kind: "project", member_id: member.current.member_id };
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `window.__sent = []; (() => { const real = window.fetch; window.fetch = async function (input, init) {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (/\\/api\\/assistant\\/send$/.test(url.pathname) && init && typeof init.body === 'string') window.__sent.push(JSON.parse(init.body));
    return real.apply(this, arguments); }; })();` }, sessionId);
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await waitFor(`document.querySelector('[data-work-lists] [data-work-event*="todo-planned:${item.id}"]')?.textContent.includes('给王总回电话')`, 20_000);

  const MENU = SEND_TO;
  const rows = `[...${MENU}.querySelectorAll('[role=menuitemradio]')].map(item => item.getAttribute('aria-checked') + ':' + item.querySelector('[data-slot=menu-item-label] > span').textContent)`;
  const open = async () => {
    await openReceiver(browser);
    await waitFor(`${MENU}.textContent.includes('严格的编辑')`, 15_000);
  };
  const pick = (label: string) => evaluate(`[...${MENU}.querySelectorAll('[role=menuitemradio]')].find(item => item.textContent.includes(${JSON.stringify(label)})).click()`);

  // At now the Assistant is ticked; the project's discussion has its own box, in the side panel.
  await open();
  assert.deepEqual(await evaluate(`[...${MENU}.querySelectorAll('.mw-menu__label')].map(node => node.textContent)`), ["现在", "事项线上的事件"]);
  const listed = await evaluate<string[]>(rows);
  assert.deepEqual(listed.slice(0, 2), ["true:助理", "false:严格的编辑"]);
  const onLine = await evaluate<string[]>("[...document.querySelectorAll('[data-work-lists] [data-work-event]:not([data-work-line-retry]) .work-event-name')].map(node => node.textContent)");
  // POLISH-40: an event that waits for the person is a card of the stack and in no list; the menu names it all the same.
  const named = listed.slice(2).map(row => row.slice(row.indexOf(":") + 1));
  assert.ok(onLine.length > 0 && onLine.every(name => named.includes(name)), "every event of the lists is offered");
  assert.ok(listed.some(row => row === "false:给王总回电话"));
  assert.equal(await evaluate(`${MENU}.scrollWidth <= ${MENU}.clientWidth && [...${MENU}.querySelectorAll('[role=menuitemradio]')].every(item => item.getBoundingClientRect().height >= 32)`), true);
  if (shouldSaveReviewScreenshots()) {
    const shot = new URL("../.impeccable/qa/review/work-line/", import.meta.url);
    await mkdir(shot, { recursive: true });
    await writeFile(new URL("send-to-1440.png", shot), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  }

  // An event chosen here turns the conversation to it, as a press on its row.
  await pick("给王总回电话");
  await waitFor(`${ABOUT} === '给王总回电话' && !${MENU}.matches(':popover-open')`);
  await open();
  assert.ok((await evaluate<string[]>(rows)).includes("true:给王总回电话"), "the menu ticks what the tag shows");

  // WLN-40: a Character chosen here is who the box speaks to: its name in the conversation's line and in the tag, a draft of its own.
  await pick("严格的编辑");
  await waitFor(`${ABOUT} === '严格的编辑' && ${TAG}.textContent.includes('严格的编辑')`);
  await evaluate(type("帮我改改周报开头"));
  await open();
  assert.deepEqual((await evaluate<string[]>(rows)).slice(0, 2), ["false:助理", "true:严格的编辑"]);
  await pick("助理");
  await waitFor(`${ABOUT} === ${NEW_TITLE} && ${INPUT}.value === ''`);
  await evaluate(type("今天有什么要办"));
  await open(); await pick("严格的编辑");
  await waitFor(`${ABOUT} === '严格的编辑' && ${INPUT}.value === '帮我改改周报开头'`);
  await open(); await pick("助理");
  await waitFor(`${ABOUT} === ${NEW_TITLE} && ${INPUT}.value === '今天有什么要办'`);

  // The Send to the Character starts a conversation with it: that Character, no work named and no event.
  await open(); await pick("严格的编辑");
  await waitFor(`${ABOUT} === '严格的编辑' && ${INPUT}.value === '帮我改改周报开头'`);
  await evaluate("document.querySelector('[data-assistant-composer] [data-composer-send]').click()");
  await waitFor("window.__sent.length > 0");
  const [sent] = await evaluate<Array<{ text: string; character?: unknown; work_id?: string; for_event?: unknown }>>("window.__sent");
  assert.deepEqual([sent!.text, sent!.character, sent!.work_id, sent!.for_event], ["帮我改改周报开头", editor, undefined, undefined]);
  assert.equal(await evaluate("document.documentElement.scrollWidth <= window.innerWidth"), true, "no sideways scroll");
});

// WLN-09, WLN-14: the card says who registered the event and lists the tasks done for it; parked, the same card stays open in the
// side panel's 「对话」 page while the dialog is closed, and what is pressed there is what is pressed in the dialog.
test("WLN-09 WLN-14: an event's card lists the tasks done for it; parked in the side panel it stays open, acts the same and goes back to the dialog", { timeout: 150_000 }, async t => {
  // A task behind an event is one under way: the fixture model holds its first reply, so the round the words start is really running.
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome, prepareHome: async home => { await assistantTextModel(t, home, "好的。"); } });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, homeDirectory, evaluate, waitFor, click } = browser;
  const store = openTodoStore(homeDirectory, undefined, projectId!);
  const item = store.create({ title: "给王总回电话", planned_date: today() }, { actor: "user" as const, actorId: "test" }).item;
  store.close();
  const PRESS = `[data-work-lists] [data-work-event*="todo-planned:${item.id}"]`, KEY = `todo_item:${item.id}`;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await waitFor(`document.querySelector(${JSON.stringify(PRESS)})?.textContent.includes('给王总回电话')`, 20_000);
  await openEvent(browser, PRESS);
  const CARD = `document.querySelector('[data-assistant-event-card] [data-event-card=${JSON.stringify(KEY)}]')`;
  await waitFor(`${CARD}?.querySelector('[data-card-body]')?.textContent.includes('给王总回电话')`, 15_000);
  // A duplicate title chip is hidden in this card. Refresh the owner's actual presentation while the card stays open.
  const owner = openTodoStore(homeDirectory, undefined, projectId!);
  try {
    owner.update(item.id, { title: "给王总回电话（已确认）" }, { actor: "user", actorId: "test" });
  } finally { owner.close(); }
  await evaluate("document.dispatchEvent(new CustomEvent('molis-work:plugins-changed'))");
  await waitFor(`${CARD}?.querySelector('[data-card-body]')?.textContent.includes('给王总回电话（已确认）')`, 15_000);
  // Who registered it, then how it stands; no task yet, so nothing handed out is listed.
  assert.match(String(await evaluate(`${CARD}.querySelector('.work-card-facts').textContent`)), /^待办/u);
  assert.equal(await evaluate(`${CARD}.querySelector('[data-card-tasks]').hidden`), true);

  // Words said here start a task done for the event: the card lists it, by the row the task panel gives the same task.
  await evaluate(type("先问预算"));
  await evaluate("document.querySelector('[data-assistant-composer] [data-composer-send]').click()");
  await waitFor(`${CARD}?.querySelector('[data-card-tasks] .work-task-row-title')?.textContent === '先问预算'`, 25_000);
  assert.equal(await evaluate(`${CARD}.querySelector('[data-card-tasks] small').textContent`), "已委派的任务");
  assert.equal(await evaluate(`Boolean(${CARD}.querySelector('[data-card-tasks] .work-task-serves'))`), false, "inside its own event's card a row does not repeat the event");
  if (shouldSaveReviewScreenshots()) {
    const shot = new URL("../.impeccable/qa/review/work-line/", import.meta.url);
    await mkdir(shot, { recursive: true });
    await writeFile(new URL("event-card-tasks-1440.png", shot), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  }

  // WLN-14: parked — the card is in the side panel's 「对话」 page and the conversation is closed.
  await click("[data-assistant-event-card] [data-event-park]");
  const SIDE = `document.querySelector('[data-side-body="conversation"] [data-event-card=${JSON.stringify(KEY)}]')`;
  await waitFor(`${SIDE} && !document.querySelector('[data-side-body="conversation"]').hidden && document.querySelector('[data-assistant-panel]').hidden`, 15_000);
  assert.equal(await evaluate("document.querySelector('[data-side-tool=\"conversation\"]').hidden"), false, "the page is offered while a card is parked");
  await waitFor(`${SIDE}.querySelector('[data-card-name] strong')?.textContent === '给王总回电话（已确认）' && ${SIDE}.querySelector('[data-card-body]')?.textContent.includes('给王总回电话') && ${SIDE}.querySelector('[data-card-tasks] .work-task-row-title')?.textContent === '先问预算'`, 15_000);
  assert.equal(await evaluate(`(() => { const box = ${SIDE}.getBoundingClientRect(), side = document.querySelector('[data-side-panel]').getBoundingClientRect(); return box.left >= side.left && box.right <= side.right + 1 && ${SIDE}.scrollWidth <= ${SIDE}.clientWidth + 1; })()`), true, "the card fits the side panel");
  if (shouldSaveReviewScreenshots()) {
    const shot = new URL("../.impeccable/qa/review/work-line/", import.meta.url);
    await mkdir(shot, { recursive: true });
    await writeFile(new URL("event-card-parked-1440.png", shot), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  }
  // A row pressed there opens that task's card in the background-task panel, as in the dialog.
  await click(`[data-side-body="conversation"] [data-card-tasks] [data-task-open]`);
  await waitFor("document.querySelector('[data-work-task-float] [data-task-card]')?.textContent.includes('先问预算')");
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  await waitFor("!document.querySelector('[data-work-task-float]')");
  // It stays parked over a reload (this viewer's own, per project). WLN-28: what is kept says which event, never its name; the
  // name comes back only from the line.
  assert.doesNotMatch(String(await evaluate(`Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter(key => key?.startsWith('molis.work-line.parked:')).map(key => localStorage.getItem(key)).join('')`)), /给王总回电话/u);
  await navigate(() => command("Page.reload", {}, sessionId));
  await waitFor(`${SIDE}?.querySelector('[data-card-name] strong')?.textContent === '给王总回电话（已确认）' && ${SIDE}.querySelector('[data-card-tasks] .work-task-row-title')?.textContent === '先问预算'`, 25_000);

  // Back in the conversation: about the event again, and nothing left parked.
  await evaluate(`${SIDE}.querySelector('[data-event-unpark]').click()`);
  await waitFor(`${ABOUT} === '给王总回电话（已确认）' && !document.querySelector('[data-assistant-panel]').hidden && !${SIDE}`);
  await waitFor(`${CARD}?.querySelector('[data-card-tasks] .work-task-row-title')?.textContent === '先问预算'`, 15_000);
  assert.equal(await evaluate("document.querySelector('[data-side-parked]').dataset.empty"), "true");
  assert.equal(await evaluate("document.documentElement.scrollWidth <= window.innerWidth"), true, "no sideways scroll");
});

// WLN-10 (PWA-135): a task that waits on the person shows what it asks at the head of the event's card — the question, why, what
// would change — with 批准／要求修改／拒绝; an answer names that question of that task only. The task table here is the real one with
// the question written onto the task's row on its way to the page (the fixture model asks nothing, so no step is really held);
// that the service runs only what the owner still asks is tests/mainline-background-tasks.test.ts.
test("WLN-10: a waiting task's question heads the event's card with what would change; 批准 and 「要求修改」 with its words answer that question only", { timeout: 150_000 }, async t => {
  // A task behind an event is one under way: the fixture model holds its first reply, so the round the words start is really running.
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome, prepareHome: async home => { await assistantTextModel(t, home, "好的。"); } });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, homeDirectory, evaluate, waitFor } = browser;
  const store = openTodoStore(homeDirectory, undefined, projectId!);
  const item = store.create({ title: "给王总回电话", planned_date: today() }, { actor: "user" as const, actorId: "test" }).item;
  store.close();
  const PRESS = `[data-work-lists] [data-work-event*="todo-planned:${item.id}"]`, KEY = `todo_item:${item.id}`;
  const choice = "给王总发一封确认邮件，主题写 work-decision-changes";
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `window.__asks = []; window.__decided = []; window.__sent = []; window.__facts = [];
    document.addEventListener('molis-work:transfer-animate', event => { if (event.detail?.to?.kind === 'attention-stack') window.__sent.push(event.detail); });
    (() => { const real = window.fetch; window.fetch = async function (input, init) {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (url.pathname.endsWith('/api/observation/ui')) window.__facts.push(...JSON.parse(init.body).facts.filter(fact => fact.detail?.list === 'circle'));
    if (url.pathname.endsWith('/api/mainline/tasks/decide')) {
      const body = JSON.parse(init.body); window.__decided.push(body); window.__asks = window.__asks.filter(id => id !== body.decision);
      return new Response(JSON.stringify({ role: body.role, output: {} }), { status: 200, headers: { "content-type": "application/json" } });
    }
    const response = await real.apply(this, arguments);
    try {
      if (!window.__asks.length || !url.pathname.endsWith('/api/attention')) return response;
      const body = await response.clone().json();
      for (const event of body.line?.events ?? []) if (event.subject.id === ${JSON.stringify(item.id)}) event.waiting = true;
      for (const task of body.tasks?.tasks ?? []) if (task.serves.some(one => one.id === ${JSON.stringify(item.id)})) Object.assign(task, { state: 'approval', waiting: true, decisions: window.__asks.map(id => ({ id, ask: id === 'q1' ? '把回电时间改到下午三点' : ${JSON.stringify(choice)},
        why: '按你的设置，执行这一步前需要你确认。', changes: id === 'q1' ? [{ label: '计划时间', value: '上午十点 → 下午三点' }, { label: '提醒', value: '提前十分钟' }] : [],
        answers: ['approve', 'revise', 'reject'].map(role => ({ role, action: { capability_id: 'assistant.background.decide', version: 1, provider_id: task.source.provider_id }, input: {}, summary: role })) })) });
      return new Response(JSON.stringify(body), { status: response.status, headers: { "content-type": "application/json" } });
    } catch { return response; }
  }; })();` }, sessionId);
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await waitFor(`document.querySelector(${JSON.stringify(PRESS)})?.textContent.includes('给王总回电话')`, 20_000);
  await openEvent(browser, PRESS);
  const CARD = `document.querySelector('[data-assistant-event-card] [data-event-card=${JSON.stringify(KEY)}]')`, ASKS = `[...${CARD}.querySelectorAll('[data-card-decisions] [data-task-decision]')]`;
  await evaluate(type("先问预算"));
  await evaluate("document.querySelector('[data-assistant-composer] [data-composer-send]').click()");
  await waitFor(`${CARD}?.querySelector('[data-card-tasks] .work-task-row-title')?.textContent === '先问预算'`, 25_000);
  assert.equal(await evaluate(`${CARD}.querySelector('[data-card-decisions]').hidden`), true, "a task that asks nothing puts nothing at the head of the card");
  // S-49 (user decision 2026-11-15): the Assistant's own Agent is offered the reading copy of the task table in this project; the table's own read and its commands stay the person's.
  const offered = await evaluate<Array<{ capability_id: string }>>(`fetch(${JSON.stringify(`/projects/${projectId}/api/assistant/capabilities`)}).then(response => response.json()).then(body => body.capabilities.map(one => ({ capability_id: one.capability_id })))`);
  assert.ok(offered.some(one => one.capability_id === "assistant.background.read"), "assistant.background.read is among what the Assistant may use here");
  assert.ok(!offered.some(one => ["background.tasks.read", "background.tasks.command", "background.tasks.decide", "assistant.background.decide", "assistant.background.stop"].includes(one.capability_id)), "nothing that acts on a task is offered to it");

  // The task stops on two questions: both head the card, above what the owner shows and 「在办」, the first with the one primary button.
  const again = "document.dispatchEvent(new CustomEvent('molis-work:attention-refresh'))";
  await evaluate(`window.__asks = ['q1', 'q2']; ${again}`);
  await waitFor(`${CARD} && ${ASKS}.length === 2`, 15_000);
  // T-27: what began to wait goes from the conversation before the person to the circle, once.
  assert.deepEqual(await evaluate("window.__sent"), [{ from: { kind: "assistant-composer" }, to: { kind: "attention-stack" }, tone: "ask", snapshot: { title: "给王总回电话" }, coalesceKey: "asks:assistant-composer" }]);
  // The focused event leaves the stack while open. Closing the same event twice restores the same card twice.
  const stackOpen = `[data-work-stack] [data-work-stack-open*="todo-planned:${item.id}"]`;
  for (let turn = 0; turn < 2; turn++) {
    await evaluate(press("[data-assistant-panel-close]"));
    await browser.click("[data-work-state]");
    await waitFor("document.querySelector('[data-work-stack-card]')?.checkVisibility()");
    // The questions are here to be answered as well, each with its digit.
    assert.equal(await evaluate("document.querySelectorAll('[data-work-stack] [data-work-stack-card][data-open] [data-task-decision]').length"), 2);
    assert.equal(await evaluate(`Boolean(document.querySelector(${JSON.stringify(stackOpen)}))`), true);
    await evaluate(press(stackOpen));
    await waitFor(`!document.querySelector('[data-assistant-panel]').hidden && ${ASKS}.length === 2`);
  }
  // Each opening of the list is told apart: the event was listed, was in sight, and was opened, each once, whatever was drawn again meanwhile.
  // It was opened from there once before anything was asked, and twice since.
  await waitFor("window.__facts.filter(fact => fact.stage === 'chosen').length === 3", 10_000);
  const facts = await evaluate<Array<{ stage: string; work: { work_ref: string }; subjects: Array<{ kind: string; id: string }>; detail: { how?: string } }>>("window.__facts");
  const openings = [...new Set(facts.map(fact => fact.work.work_ref))];
  assert.equal(openings.length, 3);
  for (const opening of openings) assert.deepEqual(facts.filter(fact => fact.work.work_ref === opening && fact.subjects.some(one => one.id === item.id)).map(fact => [fact.stage, fact.detail.how]),
    [["presented", undefined], ["viewed", undefined], ["chosen", "open"]]);
  const tone = `${CARD}.querySelector('[data-card-ask]').dataset.tone`;
  assert.equal(await evaluate(tone), "approve");
  assert.deepEqual(await evaluate(`${ASKS}.map(part => ({ ask: part.querySelector('.work-decision-ask').textContent, why: part.querySelector('.work-decision-why').textContent,
    changes: [...part.querySelectorAll('.work-decision-changes > li')].map(line => line.querySelector('b').textContent + '：' + line.querySelector('span').textContent.slice(line.querySelector('b').textContent.length).trim()),
    answers: [...part.querySelectorAll('[data-decision-answer]')].map(button => button.textContent.trim() + (button.classList.contains('mw-btn--primary') ? '*' : '')) }))`), [
    { ask: "把回电时间改到下午三点", why: "来自任务「先问预算」的确认 · 确认原因：按你的设置，执行这一步前需要你确认。", changes: ["计划时间：上午十点 → 下午三点", "提醒：提前十分钟"], answers: ["批准*", "要求修改", "拒绝"] },
    { ask: choice, why: "来自任务「先问预算」的确认 · 确认原因：按你的设置，执行这一步前需要你确认。", changes: [], answers: ["批准", "要求修改", "拒绝"] }]);
  assert.deepEqual(await evaluate(`(() => { const card = ${CARD}, asks = card.querySelector('[data-card-decisions]'), body = card.querySelector('.work-card-now'); return { first: asks.getBoundingClientRect().bottom <= body.getBoundingClientRect().top + 1, fits: card.scrollWidth <= card.clientWidth + 1,
    edged: [...asks.querySelectorAll('.mw-btn')].every(button => getComputedStyle(button).borderTopWidth !== '0px' || button.classList.contains('mw-btn--primary')) }; })()`), { first: true, fits: true, edged: true }, "the questions stand first, fit the card, and every answer has an edge");
  assert.equal(await evaluate(`Boolean(${CARD}.querySelector('[data-card-tasks] [data-task-control="decide"]'))`), false, "the row offers no second way to decide what the card already asks");
  if (shouldSaveReviewScreenshots()) {
    const shot = new URL("../.impeccable/qa/review/work-line/", import.meta.url);
    await mkdir(shot, { recursive: true });
    await writeFile(new URL("event-card-decision-1440.png", shot), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  }

  // 「要求修改」: the field takes the answers' place; no words, nothing is sent; the words written stay through a new read; Enter sends them for that question.
  await evaluate(`${ASKS}[0].querySelector('[data-decision-answer="revise"]').click()`);
  const NOTE = `${CARD}.querySelector('[data-task-decision="q1"] [data-decision-note]')`;
  await waitFor(`document.activeElement === ${NOTE}`);
  await evaluate(`${CARD}.querySelector('[data-task-decision="q1"] [data-decision-send]').click()`);
  assert.equal(await evaluate(`${NOTE}.getAttribute('aria-invalid')`), "true");
  assert.deepEqual(await evaluate("window.__decided"), []);
  await evaluate(`(() => { const note = ${NOTE}; note.value = '改到下午四点'; note.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await evaluate(`window.__asks = ['q1', 'q2', 'q3']; ${again}`);
  await waitFor(`${ASKS}.length === 3`, 15_000);
  assert.equal(await evaluate(`${NOTE}.value`), "改到下午四点", "what was being written survives the redraw");
  assert.equal(await evaluate("window.__sent.length"), 1, "one more question of what already waits is no new arrival");
  await evaluate(`${NOTE}.focus(); ${NOTE}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
  await waitFor(`window.__decided.length === 1 && ${ASKS}.length === 2`, 15_000);
  assert.equal(await evaluate(tone), "decide", "the remaining questions have no changes even when their text names the styling class");
  // 批准 on the next one: that question, and only it.
  await evaluate(`${CARD}.querySelector('[data-task-decision="q2"] [data-decision-answer="approve"]').click()`);
  await waitFor(`window.__decided.length === 2 && ${ASKS}.length === 1`, 15_000);
  const decided = await evaluate<Array<{ subject: { kind: string }; decision: string; role: string; note?: string; source: { capability_id: string } }>>("window.__decided");
  assert.deepEqual(decided.map(one => [one.subject.kind, one.source.capability_id, one.decision, one.role, one.note]), [["assistant_work", "assistant.background.tasks", "q1", "revise", "改到下午四点"], ["assistant_work", "assistant.background.tasks", "q2", "approve", undefined]]);

  // The same question in the task's own card in the panel, where no other task is named.
  await evaluate(press("[data-assistant-event-card] [data-card-tasks] [data-task-open]"));
  await waitFor("document.querySelector('[data-work-task-float] [data-task-card] [data-task-decision=\"q3\"]')");
  assert.equal(await evaluate("Boolean(document.querySelector('[data-work-task-float] [data-task-decision=\"q3\"] .work-decision-why')?.textContent.includes('在问'))"), false);
  await evaluate("document.querySelector('[data-work-task-float] [data-task-decision=\"q3\"] [data-decision-answer=\"reject\"]').click()");
  await waitFor(`window.__decided.length === 3 && ${CARD}.querySelector('[data-card-decisions]').hidden`, 15_000);
  assert.equal((await evaluate<Array<{ decision: string; role: string }>>("window.__decided"))[2]!.role, "reject");
  assert.equal(await evaluate("document.documentElement.scrollWidth <= window.innerWidth"), true, "no sideways scroll");
});
