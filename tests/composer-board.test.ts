import { withPageText } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import test from "node:test";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { PLUGIN_ICON_NAMES } from "@molis-ai/molis-work-plugin-sdk/ui";
import { listedIconNames, renderIconSprite, renderMenuItem } from "@molis-ai/molis-work-design-system";
import { renderPrimitiveCatalog } from "@molis-ai/molis-work-design-board";
// The board's words (`resources/locales/catalog/`) are registered by the board's own entry, as when the Host loads it in developer mode.
import "@molis-ai/molis-work-app-workbench/board";

// The unified input's three new board parts (specs/unified-input-voice/implementation-plan.md §3.6, UIC-04): the multi-row
// composer shell, the menu item's description line and the microphone glyph. K0c's renderComposer() and K2's client use these
// class names, so the board pins them.

const board = (options?: Parameters<typeof renderPrimitiveCatalog>[0]) => withPageText("zh", [], () => renderPrimitiveCatalog(options));

const sectionOf = (html: string, id: string) => {
  const start = html.indexOf(`<section class="mw-catalog__section" id="${id}"`);
  assert.ok(start >= 0, `section ${id}`);
  return html.slice(start, html.indexOf("</section>", start));
};

test("UIC-04: the board has a composer section with every state on one attribute", () => {
  const composer = sectionOf(board(), "composer");
  assert.equal(composer.match(/class="mw-composer" data-slot="composer"/g)?.length, 19, "eleven states (one carrying a one-round folder), the two at rest in one row and the six lines above the box");
  // BCD-01 BCD-11: the line above the box sits before the box, read-only marks the shell, and the narrow and at-rest boxes carry it too.
  const notices = composer.match(/data-notice="(readonly|info)"[^]*?<div class="mw-composer__notice"[^>]*data-tone="\1"[^]*?<div class="mw-composer__box">/g) ?? [];
  assert.equal(notices.length, 6);
  assert.equal((composer.match(/data-composer-notice/g) ?? []).length, 5, "a way out where the page gives one, and a lesser second beside it (A3 「不带图发」)");
  assert.equal((composer.match(/data-composer-notice="also"/g) ?? []).length, 1, "the second way out only beside a first");
  // At rest in one row (user 11-08): a phone's (a finger's targets) and a short window's, each the empty composer marked at rest.
  for (const mark of ['<div data-catalog-compact="touch">', "<div data-catalog-compact>"]) {
    assert.match(composer.slice(composer.indexOf(mark) + mark.length), /^<div class="mw-composer" data-slot="composer" data-rest[ >]/, mark);
  }
  // The plain kind (the editor layer only, review desk): no receiver row, no ＋ when the page gives nothing behind it, no delivery.
  const plain = composer.slice(composer.indexOf("普通 · 只有编辑器层"));
  const plainShell = plain.slice(plain.indexOf('<div class="mw-composer"'), plain.indexOf("</figure>"));
  assert.match(plainShell, /aria-label="评论"/);
  assert.doesNotMatch(plainShell, /mw-composer__to|data-composer-add|data-compose-menu-toggle|data-composer-stop/);
  // The running specimen's ▾ menu is the client's own (renderComposerDeliveryMenu): three modes, each with its consequence; the
  // two with keys show them and interrupting has none.
  const running = composer.slice(composer.indexOf('data-state="running"'));
  for (const [mode, label, shortcut] of [["next-boundary", "补充", "↵"], ["interrupt", "打断并改向", ""], ["after-run", "下一轮再做", "⌘⇧↵"]] as const) {
    const item = new RegExp(`<button type="button" class="mw-menu__item mw-menu__item--described" role="menuitem" aria-labelledby="catalog-composer-running-delivery-${mode}-label" aria-describedby="catalog-composer-running-delivery-${mode}-desc" data-composer-delivery="${mode}">.*?</button>`, "s").exec(running)?.[0];
    assert.ok(item, mode);
    assert.match(item, new RegExp(`<span id="catalog-composer-running-delivery-${mode}-label">${label}</span><small class="mw-menu__desc"`));
    if (shortcut) assert.match(item, new RegExp(`<span class="mw-menu__shortcut">${shortcut}</span>`)); else assert.doesNotMatch(item, /mw-menu__shortcut/);
  }
  for (const state of ["sending", "running", "failed", "unknown", "disabled"]) assert.match(composer, new RegExp(`class="mw-composer" data-slot="composer" data-state="${state}"`), state);
  for (const part of ["mw-composer__to", "mw-composer__box", "mw-uploads mw-composer__files", "mw-composer__restore", "mw-composer__text", "mw-composer__status", "mw-composer__foot", "mw-composer__start", "mw-composer__end"]) {
    assert.match(composer, new RegExp(`class="[^"]*${part}`), part);
  }
  assert.match(composer, /<textarea class="mw-composer__input" data-fit rows="1"/, "the text area grows with data-fit");
  assert.match(composer, /class="mw-btn-group" role="group"[^>]*>.*data-compose-menu-toggle/s, "running sends from a split button with a ▾ menu");
  assert.match(composer, /mw-btn--danger-outline/, "stop is the danger-outline button");
  const english = withPageText("en", [], renderPrimitiveCatalog);
  const text = sectionOf(english, "composer").replace(/访谈记录\.docx|首页草图\.png|年度报告\.pdf/g, "");
  assert.doesNotMatch(text, /\p{Script=Han}/u);
  // The board still shows the microphone (a product page draws it only once it takes voice, user 11-08): first in the end group,
  // aria-disabled so it keeps its focus stop and says why, never `disabled`.
  assert.match(composer, /<div class="mw-composer__end"><button(?![^>]* disabled\b)(?=[^>]*aria-disabled="true")[^>]*aria-label="语音输入（还没有接上）"[^>]*>(?:(?!<\/button>).)*href="#icon-mic"/s, "the microphone holds its place first in the end group, unavailable and saying why");
  assert.match(sectionOf(english, "composer"), /<h2>Composer<\/h2>/);
});

test("UIC-04: a menu item's description line sits under its name; an unavailable item keeps its reason", () => {
  const item = renderMenuItem({ label: "打断并改向", iconName: "zap", description: "这个对象不支持打断", disabled: true });
  assert.match(item, /class="mw-menu__item mw-menu__item--described"[^>]* disabled/);
  assert.match(item, /<span data-slot="menu-item-label"><span id="([\w-]+)-label">打断并改向<\/span><small class="mw-menu__desc" id="\1-desc">这个对象不支持打断<\/small><\/span>/);
  // The accessible name is the label alone; the description line is the item's description, not part of its name
  // (#1850 D-track review, item 2).
  const [, ident] = item.match(/<span id="([\w-]+)-label">/)!;
  assert.match(item, new RegExp(`role="menuitem" aria-labelledby="${ident}-label" aria-describedby="${ident}-desc"`));
  assert.equal(renderMenuItem({ label: "打断并改向", description: "这个对象不支持打断" }).match(/id="([\w-]+)-label"/)![1], ident, "the derived id is stable");
  const given = renderMenuItem({ id: "c1-delivery-interrupt", label: "打断并改向", description: "x" });
  assert.match(given, /aria-labelledby="c1-delivery-interrupt-label" aria-describedby="c1-delivery-interrupt-desc"/, "a caller's id is used");
  assert.doesNotMatch(renderMenuItem({ label: "重命名" }), /mw-menu__desc|--described/, "an item without one is unchanged");
  const menu = sectionOf(board(), "menu-desc");
  assert.match(menu, /mw-menu__shortcut/, "with shortcuts");
  assert.ok((menu.match(/mw-menu__item--described"[^>]*disabled/g)?.length ?? 0) >= 2, "unavailable items with reasons");
  // The same delivery menu is drawn more than once on the board; every copy names its own items.
  const ids = [...board().matchAll(/<(?:span|small)(?: class="mw-menu__desc")? id="([^"]+-(?:label|desc))"/g)].map((match) => match[1]!);
  assert.ok(ids.length >= 20, `read ${ids.length} described items' ids`);
  assert.deepEqual(ids.filter((id, index) => ids.indexOf(id) !== index), [], "no described item's id is repeated on the board");
});

test("UIC-04: the microphone is in the icon set, the sprite and the board at 16 and 20px", () => {
  assert.ok((PLUGIN_ICON_NAMES as readonly string[]).includes("mic"));
  assert.ok(listedIconNames().includes("mic"));
  assert.match(renderIconSprite(), /<symbol id="icon-mic" viewBox="0 0 24 24">/);
  const mic = sectionOf(board(), "mic");
  assert.match(mic, /--mic-size: 16px/);
  assert.match(mic, /--mic-size: 20px/);
});

test("UIC-04: the running send is named by its stable key on the board, so the board and the product say the same word (Add, not the receipts' Supplement)", async (t) => {
  // D0292: catalog HTTP specimens are development tools; the production Host deliberately refuses this route.
  const previous = process.env.MOLIS_WORK_DEVELOPER_MODE;
  process.env.MOLIS_WORK_DEVELOPER_MODE = "1";
  t.after(() => { if (previous === undefined) delete process.env.MOLIS_WORK_DEVELOPER_MODE; else process.env.MOLIS_WORK_DEVELOPER_MODE = previous; });
  const label = (html: string) => /<span id="catalog-composer-running-delivery-next-boundary-label">([^<]*)<\/span>/.exec(sectionOf(html, "composer"))?.[1];
  assert.equal(label(board()), "补充", "without the platform's words, the Chinese");
  assert.equal(label(board({ delivery: "Add" })), "Add");
  const f = await serveHomeRuntime(t);
  for (const [lang, word] of [["en", "Add"], ["zh", "补充"]] as const) {
    const response = await f.request(`/__ui/catalog?chapter=all&lang=${lang}`);
    assert.equal(response.status, 200, "the development catalog is actually served");
    const page = await response.text();
    assert.equal(label(page), word, lang);
    assert.match(sectionOf(page, "menu-desc"), new RegExp(`<span id="catalog-menu-desc-delivery-next-boundary-label">${word}</span>`), `${lang}: the menu section too`);
  }
});
