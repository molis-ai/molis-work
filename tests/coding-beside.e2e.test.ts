import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import test, { type TestContext } from "node:test";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { asideReply } from "./fixtures/background-calls.js";
import { CODING_BOX, CODING_COMPOSER, CODING_COMPOSER_STATUS, CODING_OPEN, CODING_SEND, codingType } from "./fixtures/coding-composer.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { codingToolResponse } from "./fixtures/coding-sdk-runtime.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { untilSetup } from "./fixtures/connector-assistant-model.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { confirmWhenAsked } from "./fixtures/git-edit-drafts.js";
import { pageText } from "./fixtures/page-text.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

const exec = promisify(execFile);
/** Presses what closes the very page it stands on: the page is gone before a press could be answered. */
const closing = (half: { evaluate(expression: string): Promise<unknown> }, selector: string) => half.evaluate(`void setTimeout(() => document.querySelector(${JSON.stringify(selector)}).click())`);
/** What the words sent to a round under way say to read: the pieces by reference, never their text. */
const attached = (raw: string): { tool: string; input: unknown }[] =>
  JSON.parse((/\{\\+"source\\+":\\+"attachments\\+".*?\]\}/u.exec(raw)?.[0] ?? '{"references":[]}').replace(/\\+"/gu, '"')).references;
const FIRST = "让观众能在报名时选择场次。东门提前半小时开放，放映时间不变。", SECOND = "满员的场次别让人再选。", THIRD = "再做候补名单，满员时能排队。";
const DROPDOWN = "换成下拉框，少占地方。", CAPACITY = "名额是写死的吗？", ADJUST = "改成后台能调，麻烦吗？", LATER = "那夜场呢？", KEY = "sk-" + "river".repeat(4);

/** Two finished turns and a third under way, on the page of a real workbench; only what the model says is scripted. */
async function talk(t: TestContext, { width = 1440, height = 900, lang = "zh" as "zh" | "en" | "ja", dark = false, file = "", front = false } = {}) {
  const third = Promise.withResolvers<void>(), later = Promise.withResolvers<void>(), asked: string[] = [];
  let read = false;
  const home = await codingProductHost(t, async request => {
    const raw = JSON.stringify(request), aside = asideReply(raw);
    if (aside) return cogniaModelResponse(aside);
    asked.push(raw);
    // What was said last decides: a request holds everything said before it too.
    const says: readonly (readonly [string, string])[] = [[FIRST, "能选场次了，三场都在报名页上，入场时间写成了 18:30。"], [SECOND, "满员的场次点不了了，短信也收得到。"], [THIRD, "候补名单做好了，满员时会显示「排队」。"],
      [DROPDOWN, "换成下拉框了，满员的场次是灰的，点不了。原来那段的写法没动。"], [CAPACITY, "是。三场的上限都写在 `screenings.ts` 里，夜场是 100 人。"], [ADJUST, "不麻烦。报名表里已经有「名额」这一列，改成从那里读就行，大约动两个文件。"]];
    const [passage] = attached(raw);
    if (passage && !read) { read = true; return codingToolResponse("read-capability", { capability_id: passage.tool, provider_id: "system.knowledge", input: passage.input }); }
    if (raw.includes(LATER) && !raw.includes("按这个改")) { await later.promise; return cogniaModelResponse("夜场也一样，一起改。"); }
    if (raw.includes(ADJUST) && !raw.includes("按这个改")) return cogniaModelResponse(says.at(-1)![1]);
    const [said, answer] = says.reduce((last, one) => raw.lastIndexOf(one[0]) > raw.lastIndexOf(last[0]) ? one : last);
    if (said === THIRD) await third.promise;
    return cogniaModelResponse(answer);
  }, { memoryExtractAside: true });
  t.after(() => { third.resolve(); later.resolve(); });
  const project = home.project.project_id, at = "/api/plugins/" + CODING_PLUGIN_ID + "/sessions/", words = pageText(lang, "coding");
  const { session } = await home.web.post<{ session: { session_id: string } }>("/projects/" + project + at.slice(0, -1), { title: "报名页场次选择" });
  const id = session.session_id;
  const start = async (task: string) => {
    const started = await home.call<{ run: { ref: AgentRunRef } }>(project, at + id + "/runs", { task, intent: "execute", workspace_id: home.workspaceId, provider_id: "fixture", model_id: "fixture-model", original_input: { input_id: randomUUID(), text: task } });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    return started.body.run.ref;
  };
  for (const task of [FIRST, SECOND + "短信用这个 key 试：" + KEY]) assert.equal((await home.ended(await start(task))).phase, "completed");
  if (file) {
    await mkdir(join(home.directory, "src"), { recursive: true });
    const commands = join(home.directory, ".molis", "commands");
    await mkdir(commands, { recursive: true });
    await writeFile(join(commands, "dropdown.md"), `把 $ARGUMENTS ${DROPDOWN}`);
    await writeFile(join(home.directory, file), "export const sessions = [];\n");
    for (const args of [["init", "-b", "main"], ["config", "user.name", "Fixture"], ["config", "user.email", "fixture@example.invalid"], ["add", "."], ["commit", "-m", "base"]]) await exec("git", args, { cwd: home.directory });
  }
  await start(file ? `${THIRD} 改 ${file}` : THIRD);

  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  const page = await browser.page(), shots = process.env.MOLIS_WORK_SHOTS ?? ".impeccable/qa/review";
  const shot = async (name: string) => {
    if (!shouldSaveReviewScreenshots()) return;
    await mkdir(shots, { recursive: true });
    await new Promise(resolve => setTimeout(resolve, 400));
    await page.screenshot(join(shots, `115-5-${name}.png`));
  };
  t.after(async () => { try { await shot("last"); } finally { await browser.close(); } });
  await page.viewport(width, height);
  await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: dark ? "dark" : "light" }] });
  const top = { sessionId: page.sessionId, command: browser.command.bind(browser), on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
  await pluginFrameBrowser(t, top, CODING_PLUGIN_ID);
  await page.command("Page.navigate", { url: home.origin + `/locale?lang=${lang}&next=` + encodeURIComponent("/projects/" + project + "/?openPlugin=" + CODING_PLUGIN_ID) });
  const frames = `[...document.querySelectorAll('[data-tab-pane] iframe[data-plugin-frame="${CODING_PLUGIN_ID}"]')].filter(frame => frame.getClientRects().length)`;
  let halves = 0;
  /** One half of the split by where it stands, or the page alone. */
  const half = async (index: number, of: number) => {
    await page.wait(`${frames}.length === ${of}`, { timeoutMs: 20_000 });
    // A mark of its own each time: a page that is out of sight by now keeps the one it was found by.
    const mark = `data-half-${++halves}`;
    await page.evaluate(`${frames}[${index}].setAttribute("${mark}", "")`);
    return pluginFrameBrowser(t, top, CODING_PLUGIN_ID, undefined, `[${mark}]`);
  };
  const say = async (text: string) => {
    await page.evaluate(codingType(text));
    await page.wait(`!document.querySelector(${JSON.stringify(CODING_SEND)}).disabled`, { timeoutMs: 10_000 });
    await page.evaluate(`document.querySelector(${JSON.stringify(CODING_SEND)}).click()`);
  };
  const talkPage = await half(0, 1), link = `[data-coding-session="${id}"]`;
  await talkPage.waitFor(`document.querySelector(${JSON.stringify(link)})?.checkVisibility()`, 60_000);
  if (front) {
    // Nothing has been said here yet, so there is nothing to ask beside: the words stay in the box, with why.
    await page.wait(CODING_OPEN, { timeoutMs: 30_000 });
    await say("/btw " + CAPACITY);
    await page.wait(`document.querySelector(${JSON.stringify(CODING_COMPOSER_STATUS)})?.textContent.includes(${JSON.stringify(words("coding.aside.not-begun"))})`, { timeoutMs: 10_000 });
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(CODING_BOX)}).value`), "/btw " + CAPACITY);
    await shot("btw-early");
  }
  await talkPage.click(link);
  await page.wait(CODING_OPEN, { timeoutMs: 30_000 });
  await talkPage.waitFor(`document.querySelectorAll("[data-coding-turns] > [data-run]").length === 3`, 20_000);
  const receiver = (name: string) => page.wait(`document.querySelector(${JSON.stringify(CODING_COMPOSER)})?.textContent.includes(${JSON.stringify(name)}) && document.querySelector(${JSON.stringify(CODING_BOX)}) && !document.querySelector(${JSON.stringify(CODING_BOX)}).disabled`, { timeoutMs: 15_000 });
  return { home, project, at, id, words, page, shot, half, frames, say, receiver, asked, talkPage, finishThird: () => third.resolve(), answerLater: () => later.resolve() };
}

test("115-5: a branch opens beside the conversation, shows where it came from, is marked on its turn and gets words of its own", { timeout: 300_000 }, async t => {
  const c = await talk(t), { words } = c;
  await c.shot("talk");
  await c.talkPage.click("[data-coding-fork]");
  const left = await c.half(0, 2), right = await c.half(1, 2);
  await right.waitFor(`document.querySelector("[data-coding-fork-origin]")?.checkVisibility()`, 20_000);
  assert.equal(await right.evaluate(`document.querySelector("[data-coding-title]").textContent`), words("coding.session.new-fork"));
  assert.ok(await right.evaluate(`document.querySelector("[data-coding-fork-origin]").textContent.includes("报名页场次选择")`));
  // Right beside what they came from, the two turns are one line; it opens where it stands.
  assert.deepEqual(await right.evaluate(`[document.querySelectorAll(".coding-saved-round").length, [...document.querySelectorAll(".coding-saved-round")].some(node => node.checkVisibility())]`), [2, false]);
  await left.waitFor(`document.querySelectorAll("[data-coding-fork-open]").length === 1`, 20_000);
  assert.equal(await left.evaluate(`document.querySelector("[data-coding-fork-open]").closest("[data-run]").dataset.runIndex`), "1", "the mark stands on the last turn that was over");
  await c.receiver(words("coding.session.new-fork"));
  await c.shot("fork-new");
  await right.click("[data-coding-fork-fold]");
  await right.waitFor(`[...document.querySelectorAll(".coding-saved-round")].every(node => node.checkVisibility())`);
  await c.shot("fork-unfolded");
  await right.click("[data-coding-fork-fold]");

  assert.ok(await right.evaluate(`document.querySelector("[data-coding-fork-origin]").textContent.includes(${JSON.stringify(words("coding.fork.same-folder"))})`));
  await c.say(DROPDOWN);
  await right.waitFor(`document.querySelector("[data-coding-turns] > [data-run] [data-kind=assistant]")?.textContent.includes("换成下拉框了")`, 30_000);
  assert.equal(await left.evaluate(`document.querySelector("[data-coding-turns]").textContent.includes("下拉框")`), false, "the conversation it is of hears nothing of it");
  // Once its first turn is over it goes by what it does.
  await right.waitFor(`document.querySelector("[data-coding-title]").textContent !== ${JSON.stringify(words("coding.session.new-fork"))}`, 20_000);
  await left.waitFor(`document.querySelector("[data-coding-fork-open]").textContent.trim() !== ${JSON.stringify(words("coding.session.new-fork"))}`, 20_000);
  await c.shot("fork-go");

  // From an earlier turn: what came after it is not carried over.
  await left.evaluate(`document.querySelector("[data-coding-fork-round]").focus()`);
  await c.shot("fork-turn");
  await left.click("[data-coding-fork-round]");
  await c.page.wait(`${c.frames}.length === 2`);
  await left.waitFor(`document.querySelectorAll("[data-coding-fork-open]").length === 2`, 20_000);
  const branches = await c.home.call<{ sessions: { forked_from?: { session_id?: string; run_id?: string }; session_id: string }[] }>(c.project, c.at.replace(/sessions\/$/u, "state"));
  assert.equal(branches.body.sessions.filter(session => session.forked_from?.session_id === c.id).length, 2);
});

test("115-5: a side question is answered beside the running task, goes on, comes back after being dropped, and goes with the next words once brought in", { timeout: 300_000 }, async t => {
  const c = await talk(t, { front: true }), { words } = c;
  // Written out in the conversation's own box, it is asked beside it.
  await c.say("/btw " + CAPACITY);
  const right = await c.half(1, 2), left = await c.half(0, 2);
  await right.waitFor(`document.querySelector("[data-coding-aside] [data-kind=assistant]")?.textContent.includes("screenings.ts")`, 30_000);
  assert.equal(await right.evaluate(`document.querySelector(".coding-aside__asked").textContent`), CAPACITY);
  assert.equal(await left.evaluate(`document.querySelector("[data-coding-turns]").textContent.includes(${JSON.stringify(CAPACITY)})`), false);
  await c.receiver(words("coding.aside.title"));
  await c.shot("btw-ask");
  await c.say(ADJUST);
  await right.waitFor(`document.querySelectorAll("[data-coding-aside] [data-kind=assistant]").length === 2`, 30_000);
  assert.ok(c.asked.at(-1)!.includes(ADJUST));
  await c.shot("btw-more");

  // What has no answer yet is the person's words too: given back, it is asked again.
  const waiting = () => c.asked.filter(one => one.includes(LATER)).length;
  await c.say(LATER);
  await untilSetup(async () => waiting() === 1 || undefined, "the third question is on its way");
  await closing(right, "[data-coding-aside-drop]");
  await c.page.wait(`${c.frames}.length === 1`, { timeoutMs: 10_000 });
  await c.page.wait(`[...document.querySelectorAll("button")].some(button => button.checkVisibility() && button.textContent.includes("撤销"))`, { timeoutMs: 10_000 });
  await c.shot("btw-dropped");
  await c.page.evaluate(`[...document.querySelectorAll("button")].find(button => button.checkVisibility() && button.textContent.includes("撤销")).click()`);
  const again = await c.half(1, 2);
  await again.waitFor(`document.querySelectorAll("[data-coding-aside] [data-kind=assistant]").length === 2 && document.querySelectorAll(".coding-aside__asked").length === 3`, 20_000);
  await untilSetup(async () => waiting() === 2 || undefined, "it is asked again");
  assert.equal(await again.evaluate(`Promise.race([molisWorkRequest.waitForWrites().then(() => "free"), new Promise(done => setTimeout(() => done("held up"), 2_000))])`), "free",
    "nothing is being saved: quitting does not wait for the answer");

  // Brought in meanwhile, what is answered goes and the open question stays with its page.
  await again.click("[data-coding-aside-bring]");
  await again.waitFor(`[...document.querySelectorAll(".coding-aside__asked")].map(one => one.textContent).join() === ${JSON.stringify(LATER)}`, 20_000);
  c.answerLater();
  await again.waitFor(`document.querySelectorAll("[data-coding-aside] [data-kind=assistant]").length === 1`, 20_000);
  await closing(again, "[data-coding-aside-bring]");
  await c.page.wait(`${c.frames}.length === 1`, { timeoutMs: 10_000 });
  const talkPage = await c.half(0, 1);
  await talkPage.waitFor(`document.querySelectorAll(".coding-brought").length === 2 && document.querySelector(".coding-brought").textContent.includes(${JSON.stringify(CAPACITY)})`, 20_000);
  await c.receiver("报名页场次选择");
  await c.shot("btw-brought");
  await c.say("按这个改。");
  await talkPage.waitFor(`!document.querySelector(".coding-brought")`, 20_000);
  c.finishThird();
  const told = await untilSetup(async () => c.asked.find(one => one.includes("按这个改") && !one.includes("大约动两个文件")), "the round under way gets the words");
  assert.equal(attached(told).length, 2, "the words say which passages to read, and do not carry them");
  await untilSetup(async () => c.asked.find(one => one.includes("按这个改") && one.includes(CAPACITY) && one.includes("大约动两个文件")), "it reads the questions and answers that were brought");
  // Asked for anew, it starts from nothing.
  await talkPage.click("[data-coding-aside-open]");
  const fresh = await c.half(1, 2);
  await fresh.waitFor(`document.querySelector("[data-coding-aside-empty]")?.checkVisibility()`, 20_000);
  await c.shot("btw-empty");

  // Bring the reply, keep the next question unsent in its own box.
  await c.receiver(words("coding.aside.title"));
  await c.say(CAPACITY);
  await fresh.waitFor('document.querySelector("[data-coding-aside-bring]")?.checkVisibility()', 30_000);
  const draft = "晚场几点开门？";
  await c.page.evaluate(codingType(draft));
  await fresh.click("[data-coding-aside-bring]");
  await fresh.waitFor('document.querySelector("[data-coding-aside-empty]")?.checkVisibility()', 20_000);
  assert.equal(await c.page.evaluate(`document.querySelector(${JSON.stringify(CODING_BOX)}).value`), draft);
  assert.ok(!c.asked.some(request => request.includes(draft)));
  await c.page.click(CODING_SEND);
  await fresh.waitFor(`document.querySelector(".coding-aside__asked")?.textContent === ${JSON.stringify(draft)}`, 20_000);
});

test("115-5: the conversation is saved from the menu it was chosen in, with its keys hidden", { timeout: 300_000 }, async t => {
  const c = await talk(t);
  await c.page.command("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: c.home.home, eventsEnabled: true }).catch(() => undefined);
  await c.talkPage.click("#coding-head-more-button");
  await c.talkPage.click("[data-coding-export]");
  await c.talkPage.waitFor(`document.querySelector("#coding-export").matches(":popover-open")`, 10_000);
  await c.shot("export-pick");
  await c.talkPage.click("[data-coding-export-as=html]");
  await c.page.wait(`document.body.textContent.includes(${JSON.stringify(c.words("coding.export.saved-hidden", { name: "报名页场次选择.html", count: 1 }))})`, { timeoutMs: 20_000 });
  await c.shot("export-saved");
  assert.equal(await c.talkPage.evaluate(`document.querySelector("#coding-head-more-button").getAttribute("popovertarget")`), "coding-head-more", "the button opens its own menu again");
});

test("115-5: each overlap names its own files and the wait names exactly the conversation it follows", { timeout: 240_000 }, async t => {
  const file = "src/signup.tsx", other = "src/schedule.ts", c = await talk(t, { file, width: 1024, dark: true });
  const { project, home, at, words } = c, title = "夜场排期", initial = "报名页场次选择";
  const second = (await home.call<{ session: { session_id: string } }>(project, at.slice(0, -1), { title })).body.session.session_id;
  const task = `${LATER} 改 ${other}`;
  const started = await home.call(project, at + second + "/runs", { task, intent: "execute", workspace_id: home.workspaceId,
    provider_id: "fixture", model_id: "fixture-model", original_input: { input_id: randomUUID(), text: task } });
  assert.equal(started.status, 200);
  await untilSetup(async () => c.asked.some(request => request.includes(LATER)) || undefined, "second conversation started");
  await c.talkPage.click("[data-coding-fork]");
  const right = await c.half(1, 2), box = `document.querySelector("[data-coding-overlap]")`;
  await c.receiver(words("coding.session.new-fork"));
  await c.say(`改 ${file} 和 ${other}。${DROPDOWN}`);
  await right.waitFor(`${box}.checkVisibility()`, 30_000);
  const rows = await right.evaluate<string[]>(`[...${box}.querySelectorAll("li")].map(row => row.textContent)`);
  assert.equal(rows.length, 2);
  for (const [name, path, another] of [[initial, file, other], [title, other, file]] as const) {
    const row = rows.find(text => text.includes(name));
    assert.ok(row?.includes(words("coding.overlap.title", { title: name, paths: path })) && !row.includes(another));
  }
  const first = rows[0]!.includes(initial) ? initial : title;
  assert.equal(await right.evaluate(`${box}.querySelector("[data-coding-overlap-choice=wait]").textContent.trim()`), words("coding.overlap.wait-for", { title: first }));
  await c.shot("fork-overlaps");
  await right.click("[data-coding-overlap-choice=wait]");
  await right.waitFor(`document.querySelector("[data-coding-queued]")?.textContent.includes(${JSON.stringify(first)})`, 30_000);
  (first === initial ? c.finishThird : c.answerLater)();
  await right.waitFor(`document.querySelector("[data-coding-turns] > [data-run] [data-kind=assistant]")?.textContent.includes("换成下拉框了")`, 45_000);
});

test("115-5: where both would change one file the person says which way, over the box; a folder of its own is made once they approve it, and is not offered while it cannot be", { timeout: 300_000 }, async t => {
  const file = "src/signup.tsx", c = await talk(t, { file }), { words } = c;
  await c.talkPage.click("[data-coding-fork]");
  const left = await c.half(0, 2), right = await c.half(1, 2), asked = `document.querySelector("[data-coding-overlap]")`, choices = `[...${asked}.querySelectorAll("[data-coding-overlap-choice]")].map(node => node.dataset.codingOverlapChoice)`;
  await right.waitFor(`document.querySelector("[data-coding-fork-origin]")?.checkVisibility()`, 20_000);
  await c.receiver(words("coding.session.new-fork"));
  const ownButton = 'document.querySelector("[data-coding-fork-folder=own]")';
  await right.waitFor(`${ownButton}?.checkVisibility()`, 20_000);
  const command = CODING_COMPOSER + " .mw-compose__menu:not([hidden]) [data-composer-command]";
  await c.page.evaluate(codingType("/"));
  await c.page.evaluate(codingType("/dropdown"));
  await c.page.wait(`document.querySelector(${JSON.stringify(command)})?.querySelector(".mw-menu__shortcut")?.textContent.trim() === "/dropdown"`, { timeoutMs: 10_000 });
  await c.page.click(command);
  await c.page.wait(`document.querySelector(${JSON.stringify(CODING_COMPOSER + " [data-composer-chip]")})?.textContent.includes("/dropdown")`, { timeoutMs: 10_000 });
  await c.say(file);
  await right.waitFor(`${asked}.checkVisibility()`, 30_000);
  assert.deepEqual(await right.evaluate(choices), ["folder", "wait", "parallel", "cancel"]);
  assert.equal(await right.evaluate(`${asked}.querySelector("h3").textContent`), words("coding.overlap.title", { title: "报名页场次选择", paths: "signup.tsx" }));
  assert.equal(await right.evaluate(`document.querySelectorAll("dialog[open]").length`), 0, "asked where the words stand, in no dialog");
  await c.shot("fork-both");
  await right.click("[data-coding-overlap-choice=folder]");
  const approve = "[data-host-review-slot] [data-agent-review-approve]";
  await c.page.wait(`document.querySelector(${JSON.stringify(approve)})?.checkVisibility({ visibilityProperty: true })`, { timeoutMs: 30_000 });
  await c.shot("fork-folder");
  await c.page.click(approve);
  await confirmWhenAsked({ waitFor: (condition, timeoutMs) => c.page.wait(condition, { timeoutMs }), evaluate: expression => c.page.evaluate(expression), click: selector => c.page.click(selector) }, approve);
  await right.waitFor(`document.querySelector("[data-coding-turns] > [data-run] [data-kind=assistant]")?.textContent.includes("换成下拉框了")`, 40_000);
  const origin = `document.querySelector("[data-coding-fork-origin]").textContent`, own = words("coding.fork.own-folder");
  await right.waitFor(`${origin}.includes(${JSON.stringify(own)})`, 20_000);
  assert.equal(await right.evaluate(`${asked}.hidden`), true);
  assert.equal(await left.evaluate(`document.querySelector("[data-coding-turns]").textContent.includes("下拉框")`), false);
  await c.shot("fork-apart");
  // The next send uses the saved selection too, while the original is still working on this file.
  await c.say(`再把 ${file} ${DROPDOWN}`);
  await right.waitFor(`document.querySelectorAll("[data-coding-turns] > [data-run] [data-kind=assistant]").length >= 2`, 40_000);
  assert.equal(await right.evaluate(`${asked}.hidden`), true);

  // A branch of this branch shares its worktree. A clean project root cannot supply that tree's uncommitted work.
  const trees = await c.home.call<{ worktrees: { canonical_path: string }[] }>(c.project, `/api/plugins/${CODING_PLUGIN_ID}/workspaces/${c.home.workspaceId}/worktrees`);
  const tree = trees.body.worktrees[0]!.canonical_path;
  await writeFile(join(tree, file), "export const sessions = [2];\n");
  await c.page.viewport(2160, 900);
  await right.click("[data-coding-fork]");
  const nested = await c.half(2, 3);
  await nested.waitFor(`document.querySelector("[data-coding-fork-origin]")?.textContent.includes(${JSON.stringify(words("coding.fork.same-folder"))})`, 20_000);
  await nested.waitFor(`document.querySelector("[data-coding-workspace-label]")?.title === ${JSON.stringify(tree)}`, 20_000);
  assert.equal(await nested.evaluate(`Boolean(${ownButton})`), false, "a nested branch cannot split the project root instead of its shared worktree");
  await c.shot("fork-shared-worktree");

  await right.click("[data-coding-fork-folder=back]");
  await right.waitFor(`${origin}.includes(${JSON.stringify(words("coding.fork.same-folder"))})`, 20_000);
  // A change nobody committed would not come along: that way out is not offered, and the words can be taken back.
  await writeFile(join(c.home.directory, file), "export const sessions = [1];\n");
  await c.say(`再把 ${file} 理一理`);
  await right.waitFor(`${asked}.checkVisibility()`, 30_000);
  assert.deepEqual(await right.evaluate(choices), ["wait", "parallel", "cancel"]);
  assert.equal(await right.evaluate(`Boolean(${ownButton})`), false, "the origin no longer offers a folder either");
  await right.click("[data-coding-overlap-choice=cancel]");
  await right.waitFor(`${asked}.hidden && document.querySelector("[data-coding-status]").textContent.includes(${JSON.stringify(words("coding.overlap.not-sent"))})`, 10_000);
  assert.equal(await right.evaluate(`Boolean(${ownButton})`), false, "taking back the send leaves the dirty branch unavailable");
  await exec("git", ["commit", "-am", "save changes"], { cwd: c.home.directory });
  await c.say(`再检查 ${file}`);
  await right.waitFor(`${asked}.checkVisibility()`, 30_000);
  assert.deepEqual(await right.evaluate(choices), ["folder", "wait", "parallel", "cancel"]);
  assert.equal(await right.evaluate(`Boolean(${ownButton})`), false, "only the overlap question can offer a folder during a send");
  await right.click("[data-coding-overlap-choice=cancel]");
  await right.waitFor(`${asked}.hidden && ${ownButton}?.checkVisibility()`, 20_000);
  assert.equal(await right.evaluate(`${ownButton}?.checkVisibility()`), true);
  await c.shot("fork-clean-again");
});
