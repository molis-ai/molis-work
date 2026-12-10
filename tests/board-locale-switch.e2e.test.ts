import assert from "node:assert/strict";
import test from "node:test";
import { openBoardBrowser as openGoalBrowser } from "./fixtures/board-browser.js";

// FSS-61: the component board switches language the way the product does (总规范第 93 条, spec FSS-35): it loads again in the chosen language, and every
// word, date, number and attribute is that language's; the person's own words that happen to be interface words stay as written.

type Browser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;

async function openSection(browser: Browser) {
  const { navigate, command, sessionId, origin, waitFor } = browser;
  await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=all&lang=zh` }, sessionId));
  await waitFor("document.readyState === 'complete' && document.querySelector('#environment')?.dataset.boardEnvShown === 'zh' && document.querySelector('[data-board-env-snapshot]')?.dataset.same === 'true'", 20_000);
}

// Arm the navigation listener before the click and wait for the new document before polling its DOM.
async function clickLanguage(browser: Browser, selector: string) {
  await browser.navigate(() => browser.evaluate(`(() => {
    const button = document.querySelector(${JSON.stringify(selector)});
    if (!button) throw new Error("Missing language switch");
    window.__beforeSwitch = true;
    setTimeout(() => button.click(), 0);
  })()`));
}

/** Clicks a language of the section and waits for the board to load again in it, at the section. */
async function switchTo(browser: Browser, locale: "zh" | "en" | "ja") {
  await clickLanguage(browser, `[data-board-env-lang=${locale}]`);
  await browser.waitFor(`!window.__beforeSwitch && document.readyState === 'complete' && document.querySelector('#environment')?.dataset.boardEnvShown === '${locale}' && document.querySelector('[data-board-env-snapshot]')?.dataset.same === 'true'`, 20_000);
}

/** The same-words row: the label, the person's 保存 drawn by the server and the interface's 保存. */
const SAME_ROW = "[...document.querySelector('[data-board-env-same]').children].filter((el) => el.localName !== 'span' || !el.matches(':first-child')).map((el) => (el.matches('[data-board-env-user]') ? 'user:' : el.matches('[data-board-env-word]') ? 'word:' : 'client:') + el.textContent)";

const READ = `(() => {
  const input = document.querySelector('[data-board-env-search]'), facts = [...document.querySelectorAll('.mw-board-env__facts dd')];
  return {
    title: document.querySelector('#board-env h2').textContent,
    skin: facts[0].textContent, font: facts[1].textContent, owners: facts[2].textContent,
    when: document.querySelector('.mw-board-env__facts time').textContent, count: facts[4].textContent,
    rename: document.querySelector('.mw-board-env__actions .mw-btn [data-slot=button-label]')?.textContent ?? document.querySelector('.mw-board-env__actions .mw-btn').textContent.trim(),
    clear: document.querySelector('.mw-board-env__actions input[type=button]').value,
    placeholder: input.placeholder, label: input.getAttribute('aria-label'), scrollLabel: document.querySelector('[data-board-env-scroll]').getAttribute('aria-label'),
    secondLine: document.querySelectorAll('[data-board-env-scroll] p')[1].textContent,
    firstRow: document.querySelector('[data-board-env-rows] li').textContent,
    same: ${SAME_ROW},
    save: document.querySelector('[data-board-env-save]').textContent, editable: document.querySelector('[data-board-env-editable]').textContent,
    snapshot: document.querySelector('[data-board-env-snapshot]').textContent,
    path: location.pathname, hash: location.hash,
    pressed: document.querySelector('[data-board-env-lang][aria-pressed=true]')?.dataset.boardEnvLang,
  };
})()`;

test("FSS-61 the board section loads again in the chosen language: words, dates, numbers and attributes change; the person's words that match interface words stay", async (t) => {
  const browser = await openGoalBrowser(t, "seeded"); if (!browser) return;
  const { evaluate } = browser;
  await openSection(browser);
  const zh = await evaluate<Record<string, unknown>>(READ);
  await switchTo(browser, "en");
  const en = await evaluate<Record<string, unknown>>(READ);
  assert.equal(en.title, "Language and text");
  assert.equal(en.skin, "Soft Workbench");
  assert.equal(en.font, "System Sans");
  assert.equal(en.owners, "Words of the workbench · Words of a sample plugin", "two owners on one page, each with its own words");
  assert.notEqual(en.when, zh.when, "the date is drawn in the new language");
  assert.match(String(en.count), /^1 note saved · 3 notes saved · 12K$/u);
  assert.equal(en.rename, "Rename “Tom's R&D notes”");
  assert.equal(en.clear, "Clear", "a button's label is its value");
  assert.equal(en.placeholder, "Type what to find");
  assert.equal(en.label, "Search notes");
  assert.equal(en.scrollLabel, "Content that scrolls");
  assert.equal(en.secondLine, "Line 2");
  assert.equal(en.firstRow, "List row 1");
  assert.deepEqual(en.same, ["user:保存", "word:Save"], "the person's 保存 stays as written; the interface's word beside it is the new language's");
  assert.equal(en.save, "Save");
  assert.equal(en.editable, "保存", "an editable text is the person's, in any language");
  assert.equal(en.snapshot, "The server and the page agree on the display snapshot", "the page works the snapshot out again and both agree");
  assert.equal(en.path, zh.path, "the board stays where it was");
  assert.equal(en.hash, "#environment");
  assert.equal(en.pressed, "en");

  await switchTo(browser, "ja");
  const ja = await evaluate<Record<string, unknown>>(READ);
  assert.equal(ja.title, "言語とテキスト");
  assert.equal(ja.font, "システムサンセリフ");
  assert.equal(ja.owners, "ワークベンチの語句 · サンプルプラグイン独自の文言");
  assert.notEqual(ja.when, en.when, "the date is drawn in Japanese");
  assert.match(String(ja.count), /^1件のメモを保存しました · 3件のメモを保存しました · 1\.2万$/u);
  assert.equal(ja.rename, "「Tom's R&D notes」の名前を変更");
  assert.equal(ja.clear, "クリア");
  assert.equal(ja.placeholder, "探したい言葉を入力");
  assert.equal(ja.label, "メモを検索");
  assert.equal(ja.scrollLabel, "スクロール可能なテキスト");
  assert.equal(ja.secondLine, "2行目");
  assert.equal(ja.firstRow, "リスト1行目");
  assert.deepEqual(ja.same, ["user:保存", "word:保存"]);
  assert.equal(ja.editable, "保存");
  assert.equal(ja.snapshot, "サーバーとページで算出した表示スナップショットが一致しています");
  assert.equal(ja.pressed, "ja");

  await switchTo(browser, "zh");
  const back = await evaluate<Record<string, unknown>>(READ);
  assert.deepEqual([back.title, back.firstRow, back.same, back.pressed], ["语言与文字", "列表第 1 行", ["user:保存", "word:保存"], "zh"]);
});

test("FSS-61 /__ui/catalog switches across zh | en | ja with zero leftover Chinese in en and ja", { timeout: 120_000 }, async (t) => {
  const browser = await openGoalBrowser(t, "seeded"); if (!browser) return;
  const { navigate, command, sessionId, origin, waitFor, evaluate } = browser;
  await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=all&lang=zh` }, sessionId));
  await waitFor("document.readyState === 'complete' && document.querySelector('[data-board-lang=ja]') && document.querySelector('#environment')?.dataset.boardEnvShown === 'zh'", 25_000);

  // Collect visible text outside explicit non-translated/language-autonym/typography-proof slots
  // and the 6 SDK-default primitive labels (packages/plugin-sdk/src/ui/{field,calendar,number-field}.ts).
  const scanLeftover = (mode: "en" | "ja", rootSelectors?: readonly string[]) => evaluate<string[]>(`(() => {
    const IGNORED = '[translate="no"], script, style, template, svg, textarea, [data-board-lang], [data-board-env-lang], [data-cond-value=zh], [data-cond-value=ja], [data-board-env-user], [data-board-env-editable], .mw-board-env__checks';
    const ALLOWED_TEXT = /中\\u2060?文\\s+mixed\\s+with\\s+English|简体中文|日本語|繁體中文|Aa\\s+123|Aa\\s+你好\\s+12|文字\\s+Aa|中英文混排|“保存”|「保存」/gu;
    const SDK_SR_DEFAULTS = /^(?:减少|增加|上个月|下个月|打开日历)$/u;
    const EN_CJK = /[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}]/u;
    const JA_SC = /[请这吗吧们还给让个无页读删设击错误败经过时间话说关闭开结获验证权记录检查确认编辑创执发连账码钥夹项题链试图网络务应统环输异态进详筛销导评论历级启继续您哪么什为从对你咱呢啊哦啦呗]/u;
    const re = ${mode === "en" ? "EN_CJK" : "JA_SC"};
    const selectors = ${JSON.stringify(rootSelectors ?? null)};
    const roots = selectors ? selectors.flatMap(sel => [...document.querySelectorAll(sel)]) : [document.body];
    const hits = [];
    for (const root of roots) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (!parent || parent.closest(IGNORED)) continue;
        if (parent.closest('[hidden]')) continue;
        const text = (node.data || '').trim();
        if (!text) continue;
        if (parent.matches('span.mw-sr-only') && SDK_SR_DEFAULTS.test(text)) continue;
        if (parent.matches('small') && text === '必填') continue;
        const cleaned = text.replace(ALLOWED_TEXT, '');
        if (re.test(cleaned)) {
          const section = parent.closest('section[id]')?.id || parent.tagName.toLowerCase();
          hits.push(section + ': ' + text.slice(0, 80));
          if (hits.length >= 25) return hits;
        }
      }
    }
    return hits;
  })()`);

  const LIVE_ROOTS = [
    ".mw-catalog-top",
    "[data-catalog-index]",
    "#typeface",
    "#language",
    "#zones",
    "#palette",
    "#buttons",
    "#platform-area",
    "#conditions",
    "#assistant",
    "#plugin-rows",
  ] as const;

  const switchTop = async (tag: "zh" | "en" | "ja", htmlLangExpected: string) => {
    await clickLanguage(browser, `[data-board-lang=${tag}]`);
    await waitFor(`!window.__beforeSwitch && document.readyState === 'complete' && document.documentElement.lang === '${htmlLangExpected}' && document.querySelector('[data-board-lang=${tag}]')?.getAttribute('aria-pressed') === 'true'`, 25_000);
  };

  // Part A: switching from the board's own control zh → en → ja → zh, each a reload in the chosen language.
  await switchTop("en", "en");
  assert.equal(await evaluate("document.querySelector('h1').textContent.trim()"), "Molis Work Component catalog");
  assert.equal(await evaluate("document.querySelector('#typeface h2').textContent.trim()"), "Font");
  assert.deepEqual(await scanLeftover("en", LIVE_ROOTS), [], "no leftover Chinese after switching to en");

  await switchTop("ja", "ja");
  assert.notEqual(await evaluate("document.querySelector('h1').textContent.trim()"), "Molis Work Component catalog");
  assert.equal(await evaluate("document.querySelector('#typeface h2').textContent.trim()"), "フォント");
  assert.deepEqual(await scanLeftover("ja", LIVE_ROOTS), [], "no leftover Simplified-Chinese leaks after switching to ja");

  await switchTop("zh", "zh-CN");
  assert.equal(await evaluate("document.querySelector('#typeface h2').textContent.trim()"), "字体");

  // Part B: Full-page /__ui/catalog?lang=en and ?lang=ja across every section on the board.
  await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=all&lang=en` }, sessionId));
  await waitFor("document.readyState === 'complete' && document.documentElement.lang === 'en'", 25_000);
  assert.deepEqual(await scanLeftover("en"), [], "zero leftover Chinese across entire /__ui/catalog?chapter=all&lang=en");

  await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=all&lang=ja` }, sessionId));
  await waitFor("document.readyState === 'complete' && document.documentElement.lang === 'ja'", 25_000);
  assert.deepEqual(await scanLeftover("ja"), [], "zero leftover Simplified-Chinese leaks across entire /__ui/catalog?chapter=all&lang=ja");
});
