/** 117-4: the scheduled issues on their page, pressed and typed at as a person does. Only the model's answers are the test's. */
import assert from "node:assert/strict";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { WORK_BRIEF_PLUGIN_ID, WORK_BRIEF_WRITE } from "@molis-ai/molis-work-plugin-work-brief";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { issueActions, type IssuesView } from "../plugins/native/work-brief/dist/issue-actions.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";

/** A whole round of the Assistant, on a busy machine. */
const ROUND_MS = 40_000;

test("117-4 the sentence sets when, one is written to see, turned on, changed in place, and the next one does not push away what is read", { timeout: 200_000 }, async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "brief-issues-page-"))), handed = [["The venue opens at 18:30.", "Dusk has 12 seats left."], ["The poster is printed."], ["The stalls are booked."]];
  let gate = Promise.withResolvers<void>();
  await recordingTextModel(t, directory, async body => {
    if (!(body.tools as unknown[] | undefined)?.length) return "Title";
    // The Skill that is put before the round has the word in it too.
    if (/kept[\\"]*:\s*true/u.test(JSON.stringify(body.messages.at(-1)))) return cogniaModelResponse("Handed in.");
    await gate.promise;
    const claims = handed.shift()!.map(text => ({ text }));
    const next = handed.length === 1 ? [{ text: "Arrange pickup", why: "The printer closes at five." }] : [];
    return cogniaScriptedResponse({ name: "report-round", input: { changed: true, claims, next } });
  });
  const home = await serveHomeRuntime(t, { homeDirectory: directory, completeText: undefined }), project = await home.project("Screening", [WORK_BRIEF_PLUGIN_ID]);
  const action = bindActionClient(home.host.actionClient(project.reference), () => person([...WORK_BRIEF_WRITE, "agent:run", "notifications:write"], project.project_id)), view = () => action.invoke(issueActions.read, {}) as Promise<IssuesView>;
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1440, 900);
    const frame = await pluginFrameBrowser(t, { sessionId: page.sessionId, command: browser.command.bind(browser), on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) }, WORK_BRIEF_PLUGIN_ID);
    const key = async (name: string, code = name, text?: string) => { for (const type of [text ? "keyDown" : "rawKeyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: name, code, windowsVirtualKeyCode: ({ Enter: 13, Escape: 27, ArrowUp: 38, ArrowDown: 40 } as Record<string, number>)[name], ...(text && type === "keyDown" ? { text } : {}) }); };
    const held = () => frame.evaluate<string | undefined>("document.activeElement?.dataset.wbFocus"), read = (selector: string) => frame.evaluate<string>(`document.querySelector(${JSON.stringify(selector)})?.innerText.replace(/\\s+/g, ' ') ?? ''`);
    await page.command("Page.navigate", { url: `${home.origin}/locale?lang=en&next=${encodeURIComponent(`/projects/${project.project_id}/?openPlugin=${WORK_BRIEF_PLUGIN_ID}`)}` });
    await frame.waitFor("document.querySelector('.wi-first')?.checkVisibility()");
    assert.deepEqual((await view()).rhythms, [], "nothing is on before the person says so");
    const until = async (what: string, is: () => Promise<boolean>) => { for (const end = Date.now() + 20_000; !await is();) { assert.ok(Date.now() < end, what); await new Promise(done => setTimeout(done, 100)); } };
    const off = (...expected: string[]) => until(`not read: ${expected}`, async () => (await view()).reads.filter(one => !one.on).map(one => one.permission).join() === expected.join());
    await frame.click("[data-wi-read='feed:read']");
    await frame.waitFor("document.querySelector(\"[data-wi-read='feed:read']:focus\")?.checked === false");
    // What is not to be read is said before the first one is written.
    await off("feed:read");

    // The words of the sentence open their choices and take the focus back; a press in the frame first, so that the keys reach it.
    const time = "menu:+:time", chosen = "document.querySelector('.wi-menu [aria-checked=true]:focus')";
    await frame.click(`[data-wb-focus="${time}"]`);
    await frame.waitFor(chosen);
    await key("Escape");
    await frame.waitFor("!document.querySelector('.wi-menu')");
    assert.equal(await held(), time);
    await key("Enter", "Enter", "\r");
    await frame.waitFor(chosen);
    await key("ArrowDown"); await key("Enter", "Enter", "\r");
    await frame.waitFor("document.querySelector('.wi-headline').innerText.includes('12:00')");
    assert.equal(await held(), time);

    // One to see what it is like: said at once, can be stopped while it starts, and leaves its rhythm off.
    await frame.click("[data-wb-act=try]");
    await frame.waitFor("document.querySelector('.wi-doing [data-wb-act=stop]')", ROUND_MS);
    gate.resolve();
    await frame.waitFor("document.querySelectorAll('.wi-claim').length === 2", ROUND_MS);
    assert.deepEqual((await view()).rhythms.map(one => [one.enabled, one.timing.time]), [[false, "12:00"]]);
    await frame.click("[data-wb-act=switch-on]");
    await frame.waitFor("!document.querySelector('.wi-ask')");
    await until("the rhythm to be on", async () => (await view()).rhythms[0]!.enabled);

    // Said in the issue too, and it leads to where that is chosen.
    const briefEn = pageTextForPacks("en", [shippedPagePack("work-brief", "en")]);
    const feedName = briefEn("work-brief.read.feed");
    const withheld = briefEn("work-brief.issues.withheld", { names: feedName });
    assert.ok((await read(".wi-gap")).includes(withheld), await read(".wi-gap"));
    await frame.click(".wi-gap [data-wb-act=choose-reads]");
    await frame.waitFor("document.querySelector(\".wi-fold[data-open] [data-wi-read='feed:read']:focus\")");
    const mail = "document.querySelector(\".wi-fold[data-open] [data-wi-read='feed:read']\")";
    await frame.click(".wi-fold[data-open] [data-wi-read='feed:read']");
    await frame.waitFor(`${mail}?.checked`);
    await off();
    // Taken back in the workbench's own note, the switch stands as it is: it never says that something is left alone which is read.
    const toast = "document.querySelector('[data-toast], [data-molis-host-toast]')";
    const readOnToast = briefEn("work-brief.issues.toast-read-on", { name: feedName });
    await page.wait(`${toast}?.innerText.includes(${JSON.stringify(readOnToast)}) && ${toast}.querySelector('[data-toast-action]')`);
    await page.click("[data-toast-action]"); await off("feed:read"); await frame.waitFor(`${mail}.checked === false && !${mail}.disabled`);
    await frame.click(".wi-fold[data-open] [data-wi-read='feed:read']"); await off(); await frame.waitFor(`${mail}.checked && !${mail}.disabled`);
    // Nor when it could not be kept.
    await page.command("Network.enable");
    const offline = (on: boolean) => page.command("Network.emulateNetworkConditions", { offline: on, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await offline(true); await frame.click(".wi-fold[data-open] [data-wi-read='feed:read']");
    await frame.waitFor(`${mail}.checked && !${mail}.disabled`); await offline(false); await off();

    // Each part of a time is a change of its field, so it is kept once the person is through with it, and not before.
    await frame.click(".wi-fold[data-open] [data-wb-act=menu][data-wb-value$=':time']"); await frame.waitFor("document.querySelector('[data-wi-time]')");
    await frame.evaluate("document.querySelector('[data-wi-time]').focus()"); await key("ArrowUp");
    await frame.waitFor("document.querySelector('[data-wi-time]')?.value === '13:00'");
    assert.equal((await view()).rhythms[0]!.timing.time, "12:00");
    await frame.click(".wi-head h2");
    await until("the time to be kept", async () => (await view()).rhythms[0]!.timing.time === "13:00");

    // What is typed for one more stays through a look at the other and through Escape; only Cancel lets it go.
    const typed = () => frame.evaluate<string>("document.querySelector('[data-wi-focus=\"+\"]')?.value ?? 'gone'"), open = "document.querySelector('.wi-fold[data-open] [data-wi-focus=\"+\"]')";
    await frame.click("[data-wb-act=add]"); await frame.waitFor(open);
    await frame.click("[data-wi-focus='+']"); await page.command("Input.insertText", { text: "Stalls first" });
    await frame.click("[data-wb-act=fold]"); await frame.waitFor(`!${open}`);
    await frame.click("[data-wb-act=add]"); await frame.waitFor(open);
    assert.equal(await typed(), "Stalls first");
    await frame.click("[data-wi-focus='+']"); await key("Escape"); await frame.waitFor(`!${open}`);
    assert.equal(await typed(), "Stalls first");
    await frame.click("[data-wb-act=add]"); await frame.waitFor(open);
    await frame.click("[data-wb-act=add-off]"); await frame.waitFor("!document.querySelector('[data-wi-focus=\"+\"]')");

    // A sentence is changed where it stands. Escape leaves it as it was, and the key that ends a composition is the input method's, also where it comes after.
    const words = ".wi-claim .wi-words";
    await frame.click(words);
    await frame.evaluate("(at => { for (const type of ['compositionstart', 'compositionend']) at.dispatchEvent(new CompositionEvent(type, { bubbles: true })); at.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true })); })(document.activeElement)");
    assert.ok(await frame.evaluate<boolean>(`document.activeElement === document.querySelector('${words}')`));
    await frame.click(".wi-head h2");
    await frame.waitFor(`document.activeElement !== document.querySelector('${words}')`);
    await frame.click(words); await frame.evaluate("getSelection().selectAllChildren(document.activeElement)"); await page.command("Input.insertText", { text: "Never mind." });
    await key("Escape");
    await frame.waitFor(`document.querySelector('${words}').innerText === 'The venue opens at 18:30.'`);
    await frame.click(words); await frame.evaluate("getSelection().selectAllChildren(document.activeElement)"); await page.command("Input.insertText", { text: "The venue opens at 18:00." });
    await key("Enter", "Enter", "\r");
    await frame.waitFor("document.querySelector('.wi-edited')");
    assert.equal((await view()).issues.items[0]!.opening, "The venue opens at 18:00.");

    // One that did not reach the Host stays as typed, and goes through the next time.
    await frame.click(words); await frame.evaluate("getSelection().selectAllChildren(document.activeElement)"); await page.command("Input.insertText", { text: "The venue opens at 18:15." });
    await offline(true); await key("Enter", "Enter", "\r");
    await frame.waitFor(`document.querySelector('.wi-claim .wi-edited')?.innerText === ${JSON.stringify(briefEn("work-brief.issues.unsaved"))}`);
    await offline(false);
    assert.equal(await read(words), "The venue opens at 18:15.");
    await frame.click(words);
    await key("Enter", "Enter", "\r");
    await until("the sentence to be saved", async () => (await view()).issues.items[0]!.opening === "The venue opens at 18:15.");

    // One written by itself waits beside what is being read.
    gate = Promise.withResolvers<void>();
    const { rhythm_id } = (await view()).rhythms[0]!;
    await action.invoke(issueActions.write, { rhythm_id });
    await frame.waitFor("document.querySelector('.wi-strip [data-wb-act=stop]')", ROUND_MS);
    assert.match(await read(".wi-issue"), /18:15/u);
    gate.resolve();
    await frame.waitFor("document.querySelector('.wi-strip [data-wb-act=read]')", ROUND_MS);
    assert.match(await read(".wi-issue"), /18:15/u, "what the person reads stays until they turn to the new one");
    await frame.click("[data-wb-act=read]");
    await frame.waitFor("document.querySelector('.wi-issue').innerText.includes('The poster is printed.')");
    assert.match(await read(".wi-earlier"), /18:15/u);
    assert.equal(await held(), "heading");

    // One the person pressed for comes while they type somewhere else: it waits as well, and every letter stays where it was typed.
    gate = Promise.withResolvers<void>();
    await frame.click(".wi-title [data-wb-act=write]");
    await frame.waitFor("document.querySelector('.wi-strip [data-wb-act=stop]')", ROUND_MS);
    await frame.click("[data-wb-act=add]"); await frame.waitFor(open);
    await frame.click("[data-wi-focus='+']"); await page.command("Input.insertText", { text: "Stalls " });
    gate.resolve();
    await frame.waitFor("document.querySelector('.wi-strip [data-wb-act=read]')", ROUND_MS);
    await page.command("Input.insertText", { text: "first" });
    assert.deepEqual([await typed(), await held()], ["Stalls first", "focus:+"]);

    // The step belongs to the issue still being read. Bring it along without speaking for the person.
    await frame.click("[data-wb-act=step]");
    const chip = "[data-strip-key^='file:']";
    await page.wait(`document.querySelector("${chip} [data-mw-source]")?.checkVisibility()`);
    await page.click(chip + " [data-mw-source]");
    await page.wait("document.querySelector('.mw-source-preview[role=dialog] p')");
    assert.equal(await page.evaluate("document.querySelector('.mw-source-preview p').textContent"), "Arrange pickup\nThe printer closes at five.");
    assert.equal(await page.evaluate("document.querySelector('[data-assistant-composer] textarea').value"), "");
  } finally { await browser.close(); }
});
