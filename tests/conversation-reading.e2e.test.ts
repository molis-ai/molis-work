import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { after } from "node:test";
import { build } from "esbuild";
import { pluginFrameServedStylesheet, renderMolisWorkPluginBaseStylesheet } from "@molis-ai/molis-work-app-workbench";
import { CONVERSATION_READING_STYLES, renderIconSprite, SCROLL_FOLLOW_CLIENT_SCRIPT, STATE_RING_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import { readingChecked, readingTurns, type ReadingEnd } from "@molis-ai/molis-work-design-board";
import { readTurn, renderTurn, type ReadingTurn } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { ChromeHarness, type ChromePage } from "@molis-ai/molis-work-test-kit/browser";
import type { DrawnTurn } from "./fixtures/reading-page-client.js";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { UNAVAILABLE_WORDS, withBoardText } from "./fixtures/board-text.js";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { renderMolisWorkWorkbenchStylesheet } from "../apps/workbench/dist/page-assets.js";

// 134-3, CUI-26 to CUI-29 in a real browser: the shared parts with the same turns at both ends, on a page built the way either end builds it.
// The Assistant's and Coding's own pages take the parts in 134-4 and 134-5, and test their own data, input and permissions there.

type Locale = "zh" | "en" | "ja";
const ENDS: readonly ReadingEnd[] = ["assistant", "coding"];
const directory = await mkdtemp(join(tmpdir(), "reading-e2e-"));
const harness = await ChromeHarness.start(directory);
const client = harness && (await build({ entryPoints: [fileURLToPath(new URL("./fixtures/reading-page-client.ts", import.meta.url))], bundle: true, format: "iife", globalName: "reading", platform: "browser", write: false })).outputFiles[0]!.text;
after(async () => { await harness?.close(); await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); });
const skip = harness ? false : "this machine has no Chrome";

const LAYOUT = `html, body { margin: 0; height: 100%; overflow: hidden; } body { display: grid; background: var(--paper); color: var(--ink); font: 13px/1.7 system-ui; }
  #thread { overflow: auto; padding: 16px; } #thread > article { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; max-width: 704px; margin: 0 auto 26px; } #thread p { margin: 0; }
  .asked { justify-self: end; max-width: 86%; padding: 9px 15px; border-radius: 16px 16px 4px 16px; background: var(--control-fill); }
  [data-part=after] { display: grid; gap: 8px; } [data-part]:empty { display: none; }`;

const say = (key: string, values?: Record<string, string | number>) => t.text(key, values);
const drawn = (locale: Locale, turn: ReadingTurn & { asked?: string; answer?: string }, id = turn.id): DrawnTurn => withBoardText(locale, () =>
  ({ id, asked: turn.asked ?? "", answer: turn.answer ? `<p>${turn.answer}</p>` : "", ...renderTurn(readTurn({ ...turn, id })) }));
const scenes = (locale: Locale, end: ReadingEnd) => withBoardText(locale, () => readingTurns(say, end));

let files = 0;
async function open(end: ReadingEnd, turns: readonly DrawnTurn[], { width = 1024, height = 760, mobile = false, theme = "light", locale = "zh" as Locale } = {}): Promise<ChromePage> {
  const css = (end === "assistant" ? renderMolisWorkWorkbenchStylesheet() + CONVERSATION_READING_STYLES
    : [renderMolisWorkPluginBaseStylesheet(), ...["composer", "conversation-reading"].map(feature => pluginFrameServedStylesheet(`feature-${feature}`))].join("\n")).replace(/@font-face\s*\{[^}]*\}/g, "");
  const file = join(directory, `page-${files++}.html`);
  await writeFile(file, `<!doctype html><html lang="${locale}" data-theme="${theme}" data-resolved-theme="${theme}" data-ui-skin="garden-pottery@1" style="color-scheme:${theme}"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
    <style>${css}${LAYOUT}</style><body data-ui-skin="garden-pottery@1">${renderIconSprite()}<main id="thread" tabindex="-1"></main><script>${STATE_RING_CLIENT_SCRIPT}</script><script>${SCROLL_FOLLOW_CLIENT_SCRIPT}</script><script>${client!.replaceAll("</script", "<\\/script")}</script></body></html>`);
  const page = await harness!.page();
  await page.viewport(width, height, mobile);
  if (mobile) await page.command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await page.command("Page.navigate", { url: pathToFileURL(file).href });
  await page.wait("window.reading && window.molisFollow");
  assert.ok(!UNAVAILABLE_WORDS.some(words => JSON.stringify(turns).includes(words)), "every word is there");
  await draw(page, turns);
  return page;
}
const draw = (page: ChromePage, turns: readonly DrawnTurn[]) => page.evaluate(`reading.draw(${JSON.stringify(turns)})`);
const key = async (page: ChromePage, name: string, code: string, windowsVirtualKeyCode: number) => { for (const type of ["keyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: name, code, windowsVirtualKeyCode, ...(name === "Enter" && type === "keyDown" ? { text: "\r" } : {}) }); };

for (const end of ENDS) test(`CUI-28 CUI-29 ${end}: reading turn 60 of 200 while the last one goes on, ends and is read again after a lost connection`, { timeout: 90_000, skip }, async () => {
  const all = scenes("zh", end), cycle = [all.made, all.declined, all.plain, all.mixed];
  const turns = Array.from({ length: 200 }, (_, at) => drawn("zh", at === 199 ? all.live : cycle[at % 4]!, `t${at}`));
  const page = await open(end, turns);
  await page.wait("document.querySelector('#thread').scrollHeight - document.querySelector('#thread').scrollTop - document.querySelector('#thread').clientHeight < 80");
  // Up to turn 60: open how it went, keep a passage of its answer selected and leave the focus on the line.
  await page.evaluate("molisFollow(thread).release(); document.querySelector('[data-turn=t60]').scrollIntoView({ block: 'center', behavior: 'instant' })");
  await page.click("[data-turn=t60] summary");
  await page.evaluate(`(() => { const words = document.querySelector('[data-turn=t60] [data-part=answer] p').firstChild, range = document.createRange(); range.setStart(words, 1); range.setEnd(words, 7);
    getSelection().removeAllRanges(); getSelection().addRange(range); globalThis.line = document.querySelector('[data-turn=t60] summary'); line.focus({ preventScroll: true }); })()`);
  const place = () => page.evaluate(`({ top: Math.round(document.querySelector('[data-turn=t60]').getBoundingClientRect().top), said: String(getSelection()), open: line.parentElement.open, focus: document.activeElement === line, same: line.isConnected, follow: thread.dataset.follow })`);
  const before = await place();
  assert.deepEqual({ ...before as object, top: 0 }, { top: 0, said: (before as { said: string }).said, open: true, focus: true, same: true, follow: "detached" });
  assert.equal((before as { said: string }).said.length, 6);
  for (let at = 0; at < 12; at++) await draw(page, [drawn("zh", { ...all.live, ...(at % 2 ? { writing: true, steps: all.live.steps.filter(step => step.outcome === "done") } : {}) }, "t199")]);
  await draw(page, [drawn("zh", all.mixed, "t199")]);
  // After a reconnect every turn is read again, and the owners' answers may come back in another order.
  const reread = turns.map((turn, at) => at === 199 ? drawn("zh", all.mixed, "t199") : turn);
  await draw(page, [...reread].reverse()); await draw(page, reread);
  assert.deepEqual(await place(), before, "the line being read, the selection, the open steps and the focus are where they were");
  assert.equal(await page.evaluate("document.querySelectorAll('article').length"), 200);
  assert.deepEqual(await page.evaluate("['.mw-unsettled', '.mw-made', '.mw-process'].map(part => document.querySelectorAll('[data-turn=t199] ' + part).length)"), [1, 1, 1], "each said once");
  await page.evaluate("molisFollow(thread).toLatest()");
  await page.wait("(() => { const last = document.querySelector('[data-turn=t199] .mw-unsettled').getBoundingClientRect(); return last.bottom <= innerHeight && last.top >= 0; })()");
});

for (const end of ENDS) test(`CUI-26 ${end}: a doubtful step is checked by keyboard and answers in the same place, once`, { timeout: 60_000, skip }, async () => {
  const all = scenes("zh", end), page = await open(end, [drawn("zh", all.mixed)]);
  const strip = () => page.evaluate<{ count: number; state: string; words: string; buttons: string[]; focus: boolean }>(`(() => { const all = document.querySelectorAll('.mw-unsettled'), one = all[0];
    return { count: all.length, state: one.dataset.state, words: one.querySelector(':scope > span').textContent, buttons: [...one.querySelectorAll('button')].map(node => node.textContent), focus: one === document.activeElement || one.contains(document.activeElement) }; })()`);
  assert.deepEqual({ ...await strip(), words: "" }, { count: 1, state: "open", words: "", buttons: ["核实状态"], focus: false });
  await page.evaluate("document.querySelector('[data-reading-check]').focus()");
  const top = await page.evaluate("document.querySelector('.mw-unsettled').getBoundingClientRect().top");
  for (const checked of ["checking", "settled"] as const) {
    await draw(page, [drawn("zh", { ...withBoardText("zh", () => readingChecked(say, end, checked)), asked: all.mixed.asked, answer: all.mixed.answer })]);
    const now = await strip();
    assert.deepEqual([now.count, now.state, now.focus], [1, checked, true], "the button in hand is gone, the focus is not lost");
    assert.deepEqual(now.buttons, checked === "settled" && end === "coding" ? ["重新推送"] : [], "again only once it is known not to have happened");
  }
  assert.equal(await page.evaluate("document.querySelector('.mw-unsettled').getBoundingClientRect().top"), top);
  assert.equal(await page.evaluate("document.querySelectorAll('.mw-made__item[data-attention]').length"), 0, "never also a failure");
});

test("the pages a round looked at: a press opens the page while the round goes on, and before and after once it is over, folded onto what has come since", { timeout: 60_000, skip }, async () => {
  const page = await open("coding", []), one = (id: string, at: string) => ({ picture_id: id, view: { width: 1280, page: at } });
  await page.evaluate(`reading.words(${JSON.stringify({ locale: "zh", packs: [shippedPagePack("workbench", "zh")] })})`);
  const pictures = (taken: object[], live = false) => page.evaluate(`reading.pictures(${JSON.stringify(taken)}, ${live})`);
  const stands = () => page.evaluate("[...document.querySelectorAll('[data-taken-views] button')].map(button => button.dataset.viewsClose === undefined ? button.dataset.picture : 'fold')");
  const first = [one("a1", "a"), one("a2", "a")], loaded = "[...document.querySelectorAll('[data-taken-views] figure')].every(one => one.querySelector('img'))";
  await pictures(first, true); await page.wait(loaded);
  await page.click("[data-picture=a2]");
  assert.deepEqual([await page.evaluate("reading.watched"), await stands()], [["2"], ["a2"]], "it opens the page, and nothing in the conversation");
  await pictures(first); await page.wait(loaded);
  await page.click("[data-picture=a2]");
  assert.deepEqual(await stands(), ["fold", "a1", "a2"]);
  await pictures([...first, one("b1", "b"), one("a3", "a")]); await page.wait(loaded);
  assert.deepEqual([await stands(), await page.evaluate("document.activeElement.hasAttribute('data-views-close')")], [["fold", "a1", "a3"], true], "drawn again under the keyboard, it keeps it");
  await key(page, "Escape", "Escape", 27); await page.wait(loaded);
  assert.deepEqual([await stands(), await page.evaluate("document.activeElement.dataset.picture")], [["a3", "b1"], "a3"], "what came meanwhile is there");
});

test("CUI-28 what changed opens under its row, stays through a repaint, and a read that failed is asked again by pressing again", { timeout: 60_000, skip }, async () => {
  const all = scenes("zh", "assistant"), page = await open("assistant", [drawn("zh", all.made)]), button = "[data-made-changes]";
  const state = () => page.evaluate(`(() => { const button = document.querySelector('${button}'), region = document.querySelector('.mw-made__changes'); return { expanded: button.getAttribute('aria-expanded'), label: button.textContent, hidden: region.hidden, words: region.textContent, focus: document.activeElement === button }; })()`);
  await page.evaluate(`reading.failNext(); document.querySelector('${button}').focus()`);
  await key(page, "Enter", "Enter", 13);
  await page.wait("document.querySelector('.mw-made__changes').dataset.failed !== undefined");
  assert.deepEqual(await state(), { expanded: "false", label: "查看改动", hidden: false, words: "没读到 重试 诊断号", focus: true });
  assert.equal(await page.evaluate("document.querySelector('.mw-made__changes [role=status]').textContent"), "没读到 重试 诊断号", "said to someone who does not see it, with the ID and the way to read it again");
  await key(page, "Enter", "Enter", 13);
  await page.wait("document.querySelector('.mw-made__changes p')");
  const opened = await state();
  assert.deepEqual(opened, { expanded: "true", label: "收起改动", hidden: false, words: "assistant-made: ten to nine", focus: true });
  // The turn is read again with one more thing in it: what is being read stays as it is.
  await page.evaluate("getSelection().selectAllChildren(document.querySelector('.mw-made__changes p')); globalThis.reading1 = document.querySelector('.mw-made__changes p')");
  await draw(page, [drawn("zh", { ...all.made, made: [{ verb: "已新建", name: "另一份", attrs: { "data-reading-key": "other" } }, ...all.made.made!] })]);
  assert.deepEqual(await state(), opened);
  assert.deepEqual(await page.evaluate("[document.querySelectorAll('.mw-made__item').length, reading1.isConnected, String(getSelection())]"), [2, true, "assistant-made: ten to nine"]);
  await page.click(button); await page.click(button);
  assert.deepEqual(await page.evaluate("reading.reads"), ["assistant-made", "assistant-made"], "read again only because the first read failed");
  // The button beside the failure reads it again as well, and leaves the keyboard on the row.
  const other = await open("assistant", [drawn("zh", all.made)]);
  await other.evaluate("reading.failNext()");
  await other.click(button); await other.wait("document.querySelector('.mw-made__changes [data-molis-failure-step]')");
  await other.click(".mw-made__changes [data-molis-failure-step]");
  await other.wait("document.querySelector('.mw-made__changes p')");
  assert.deepEqual(await other.evaluate(`[document.querySelector('${button}').getAttribute('aria-expanded'), document.activeElement === document.querySelector('${button}')]`), ["true", true]);
});

test("CUI-26 CUI-28 what goes, comes or changes places above leaves the button in hand and the change being read where they are", { timeout: 60_000, skip }, async () => {
  const all = scenes("zh", "assistant"), mail = all.mixed.steps.find(one => one.outcome === "unknown")!, doc = all.made.made![0]!;
  const steps = (...ids: string[]) => ids.map(id => ({ ...mail, id })), row = (id: string) => ({ ...doc, name: id, changes: { ...doc.changes!, id: `c-${id}` }, attrs: { "data-reading-key": id } });
  const turn = (ids: string[], rows: string[]) => drawn("zh", { ...all.mixed, steps: steps(...ids), made: rows.map(row) });
  const page = await open("assistant", [turn(["one", "two"], ["a", "b"])]);
  await page.click("[data-made-changes=c-b]"); await page.wait("document.querySelector('#c-b p')");
  await page.evaluate(`(() => { const text = document.querySelector('#c-b p'); text.style.cssText = 'height:12px;overflow:auto;padding-bottom:80px'; text.scrollTop = 15; getSelection().selectAllChildren(text);
    globalThis.held = document.querySelector('.mw-unsettled[data-reading-key=two] button'); held.focus(); globalThis.text = text; })()`);
  const now = () => page.evaluate("[document.activeElement === held, text.isConnected && !text.parentElement.hidden, text.scrollTop, String(getSelection())]");
  const before = await now();
  assert.deepEqual(before, [true, true, 15, "c-b: ten to nine"]);
  for (const [ids, rows] of [[["two"], ["b"]], [["zero", "two"], ["c", "b"]], [["zero", "one", "two", "three"], ["a", "c", "b", "d"]]] as const) { await draw(page, [turn([...ids], [...rows])]); assert.deepEqual(await now(), before, ids.join()); }
  await draw(page, [turn(["two", "three", "one"], ["b"])]);
  assert.equal(await page.evaluate("document.activeElement === held"), true, "in another order the focus is still on the same button");
  await draw(page, [turn(["three"], ["b"])]);
  assert.deepEqual(await page.evaluate("[document.activeElement.dataset.part, document.activeElement.closest('[data-turn]')?.dataset.turn]"), ["after", "mixed"], "what was in hand is said nowhere now: the reader stays in this turn");
  // The page empties the place itself, then draws the same again.
  await page.evaluate("document.querySelector('[data-part=after]').replaceChildren()"); await draw(page, [turn(["three"], ["b"])]);
  assert.equal(await page.evaluate("document.querySelectorAll('[data-part=after] .mw-unsettled').length"), 1);
  await page.evaluate("document.querySelector('[data-part=after]').innerHTML = '<button>again</button>'; document.querySelector('[data-part=after] button').focus()"); await draw(page, [turn(["three"], ["b"])]);
  assert.deepEqual(await page.evaluate("[document.querySelector('[data-part=after]').textContent.includes('again'), document.activeElement.dataset.part]"), [false, "after"], "nor does a note of the page's own stay in its place, and the focus is not lost with it");
  await page.evaluate("document.querySelector('.mw-unsettled button').focus()"); await draw(page, [turn([], [])]);
  assert.deepEqual(await page.evaluate("[document.querySelector('[data-part=after]').childNodes.length, document.activeElement.dataset.turn]"), [0, "mixed"], "nothing is left under the answer: the focus stays in the turn");
});

test("CUI-28 a change is never shown under another version or another thing", { timeout: 60_000, skip }, async () => {
  const all = scenes("zh", "assistant"), doc = all.made.made![0]!;
  const row = (name: string, id: string, keyed = true) => ({ ...doc, name, changes: { ...doc.changes!, id }, attrs: keyed ? { "data-reading-key": name } : {} });
  const turn = (...rows: ReturnType<typeof row>[]) => drawn("zh", { ...all.made, made: rows });
  const page = await open("assistant", [turn(row("doc", "v2"))]);
  const seen = () => page.evaluate("[...document.querySelectorAll('.mw-made__item')].map(node => [node.querySelector('.mw-made__name').textContent, node.querySelector('[data-made-changes]').getAttribute('aria-expanded'), node.querySelector('.mw-made__changes').hidden ? '' : node.querySelector('.mw-made__changes').textContent])");
  await page.click("[data-made-changes=v2]"); await page.wait("document.querySelector('#v2 p')");
  await page.evaluate("document.querySelector('[data-made-changes]').focus()");
  await draw(page, [turn(row("doc", "v3"))]);
  assert.deepEqual(await seen(), [["doc", "false", ""]]);
  assert.equal(await page.evaluate("document.activeElement.dataset.madeChanges"), "v3", "the focus is on the button that opens the newer one");
  await key(page, "Enter", "Enter", 13); await page.wait("document.querySelector('#v3 p')");
  assert.deepEqual(await seen(), [["doc", "true", "v3: ten to nine"]]);
  await draw(page, [turn(row("doc", "v3-empty"))]); await page.click("[data-made-changes=v3-empty]");
  await page.wait("document.querySelector('#v3-empty [role=status]')?.textContent === '没有可看的改动'");
  await draw(page, [turn(row("doc", "v3"))]);
  // Rows a page gave no key: the opened one may close, its content never moves under the other name.
  await draw(page, [{ ...turn(row("A", "of-a", false)), id: "loose" }]);
  await page.evaluate("document.querySelector('[data-made-changes=of-a]').scrollIntoView({ block: 'center', behavior: 'instant' })");
  await page.click("[data-made-changes=of-a]"); await page.wait("document.querySelector('#of-a p')");
  await draw(page, [{ ...turn(row("B", "of-b", false), row("A", "of-a", false)), id: "loose" }]);
  assert.deepEqual((await seen() as string[][]).slice(1), [["B", "false", ""], ["A", "false", ""]]);
});

test("CUI-28 the second mark of one source is the one the reader comes back to, from the preview and from the original", { timeout: 60_000, skip }, async () => {
  const all = scenes("zh", "assistant"), cited = '还差 6 份<button type="button" class="mw-citation" data-cite="发货清单.xlsx">1</button>';
  const page = await open("assistant", [{ ...drawn("zh", all.made), answer: `<p>${cited}，明早先复点。</p><p>${"明早 10 点前回复客户。".repeat(60)}</p><p>再说一遍，${cited}。</p>` }]);
  await page.evaluate("reading.cite(); globalThis.marks = [...document.querySelectorAll('[data-cite]')]; marks[1].id = 'second'; molisFollow(thread).release()");
  const back = () => page.evaluate("[document.activeElement === marks[1], !document.querySelector('.mw-source-preview'), marks[1].getBoundingClientRect().top < innerHeight && marks[1].getBoundingClientRect().top >= 0]");
  await page.click("#second"); await page.wait("document.querySelector('.mw-source-preview[role=dialog]')");
  await key(page, "Escape", "Escape", 27);
  assert.deepEqual(await back(), [true, true, true]);
  await page.click("#second"); await page.wait("document.querySelector('.mw-source-preview > button:last-child')?.textContent === '打开原件'");
  await page.click(".mw-source-preview > button:last-child");
  await page.evaluate("thread.scrollTo(0, 0); reading.comeBack()");
  assert.deepEqual(await back(), [true, true, true]);
  // One that could not be read says why in the card, with its ID, and is read again there.
  await page.evaluate("reading.failNext()");
  await page.click("#second"); await page.wait("document.querySelector('.mw-source-preview [data-molis-failure-step]')");
  assert.equal(await page.evaluate("document.querySelector('.mw-source-preview [data-molis-call-id]').dataset.molisCallId"), "reading-12345678");
  await page.click(".mw-source-preview [data-molis-failure-step]");
  await page.wait("document.querySelector('.mw-source-preview p').textContent === '还差 6 份'");
  assert.deepEqual(await page.evaluate("[document.querySelector('.mw-source-preview').contains(document.activeElement), document.querySelector('.mw-source-preview p').hasAttribute('data-problem')]"), [true, false]);
  await key(page, "Escape", "Escape", 27);
  assert.deepEqual(await back(), [true, true, true]);
});

const LOOKS = [[1440, "light", "zh"], [1024, "dark", "en"], [600, "light", "ja"], [390, "dark", "zh"], [390, "light", "ja"], [320, "light", "en"]] as const;
test("CUI-26 CUI-28 at any width of a split pane the refusal and the numbers of lines are read whole", { timeout: 60_000, skip }, async () => {
  const long = "Customers, locations and contact changes to go through one by one before the fourth December shipment", refused = scenes("en", "assistant").declined;
  const turn: ReadingTurn = { ...refused, steps: [{ ...refused.steps[0]!, tally: { key: "all", say: () => "read 3 materials, checked the schedule and ran 2 checks" } }, ...refused.steps.slice(1)], made: [{ verb: "Changed", icon: "code", name: long, counts: { added: 12845, removed: 67890 }, meta: long, more: { label: "More" }, changes: { id: "wide", label: "See changes", closeLabel: "Hide changes" } }] };
  const page = await open("assistant", [drawn("en", { ...turn, asked: "", answer: "" })], { width: 1024, locale: "en" });
  const cut = await page.evaluate<string[]>(`(async () => { const found = [], block = document.querySelector('article');
    for (let width = 280; width <= 760; width += 20) { block.style.maxWidth = width + 'px'; await new Promise(requestAnimationFrame);
      for (const node of document.querySelectorAll('.mw-process__declined, .mw-made__count')) { const box = node.getBoundingClientRect(), line = node.closest('.mw-process, .mw-made__row').getBoundingClientRect(); if (node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== 'inline' || box.right > line.right + 1) found.push(width + node.className); }
      const name = document.querySelector('.mw-made__name').getBoundingClientRect(), row = document.querySelector('.mw-made__row'); if (name.width < 96 || row.scrollWidth > row.clientWidth) found.push(width + 'name ' + name.width); }
    return found; })()`);
  assert.deepEqual(cut, []);
});

test("CUI-28 both ends at every width: nothing is wider than the page, the last action can be reached, and a finger has 44 px", { timeout: 120_000, skip }, async () => {
  const out = process.env.MOLIS_WORK_VISUAL_OUT;
  if (out) await mkdir(out, { recursive: true });
  for (const end of ENDS) for (const [width, theme, locale] of LOOKS) {
    const all = scenes(locale, end), mobile = width < 600, at = `${end} ${width} ${theme} ${locale}`;
    const page = await open(end, [all.live, all.waiting, all.declined, all.plain, all.made, all.mixed].map(turn => drawn(locale, turn)), { width, height: 900, mobile, theme, locale });
    await page.evaluate("document.querySelectorAll('[data-turn=declined] details, [data-turn=made] details').forEach(node => { node.open = true; })");
    const found = await page.evaluate<{ wide: string[]; small: string[]; page: number; dead: string[] }>(`(async () => {
      const seen = [...document.querySelectorAll('.mw-process, .mw-made, .mw-unsettled, .mw-made__row > *, .mw-process__line > *')].filter(node => node.getClientRects().length), edge = thread.clientWidth;
      const press = [...document.querySelectorAll('#thread :is(button, summary)')].filter(node => node.getClientRects().length), dead = [];
      for (const node of press) { node.scrollIntoView({ block: 'center', behavior: 'instant' }); const box = node.getBoundingClientRect(); if (!node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))) dead.push(node.textContent); }
      return { wide: seen.filter(node => node.getBoundingClientRect().right > edge + 1).map(node => node.className), small: matchMedia('(pointer: coarse)').matches ? press.filter(node => node.getBoundingClientRect().height < 44).map(node => node.className + node.textContent) : [], page: document.documentElement.scrollWidth - innerWidth, dead };
    })()`);
    assert.deepEqual(found, { wide: [], small: [], page: 0, dead: [] }, at);
    if (mobile) assert.equal(await page.evaluate("matchMedia('(pointer: coarse)').matches"), true, "measured as a touch screen");
    if (out) for (const [name, turn] of [["top", "live"], ["end", "mixed"]] as const) { await page.evaluate(`document.querySelector('[data-turn=${turn}]').scrollIntoView({ block: '${name === "top" ? "start" : "end"}', behavior: 'instant' })`); await page.screenshot(join(out, `${end}-${width}-${theme}-${locale}-${name}.png`)); }
    await page.command("Page.close").catch(() => undefined);
  }
});
