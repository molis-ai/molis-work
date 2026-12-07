import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { openBoardBrowser as openGoalBrowser } from "./fixtures/board-browser.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

// specs/plugin-builder-upgrade/spec.md §7.0, PBU-47-5: the install sheet the shell draws on a plugin page, every stage as the component
// board shows it (原处的安装单 · 平台区域版, drawn with the sheet's own markup, styles and counted height). One screen: at the height the
// shell gives it nothing in the sheet scrolls and nothing is cut by its edge, with its one list of permissions (install means grant: no
// switches) at 720, 560 and the narrow step (375), in Chinese, English and Japanese, light and dark. MOLIS_WORK_SAVE_SCREENSHOTS=1 writes each specimen into the ignored
// review folder.

const CJK = /[㐀-鿿]/u;

const MEASURE = `(() => {
  const box = node => node.getBoundingClientRect();
  return [...document.querySelectorAll('#install-sheet [data-install-sheet-specimen]')].map(card => {
    const own = box(card), problems = [], main = card.querySelector('.install-sheet__main');
    if (main && main.scrollHeight > main.clientHeight + 0.5) problems.push('the middle scrolls by ' + (main.scrollHeight - main.clientHeight));
    if (card.scrollWidth > card.clientWidth + 0.5) problems.push('it scrolls sideways');
    for (const node of card.querySelectorAll('button, input, .install-tile, .install-chip, .install-steps, h3, h4, p')) {
      const b = box(node);
      if (!b.width || !b.height) continue;
      if (b.top < own.top - 0.5 || b.bottom > own.bottom + 0.5 || b.left < own.left - 0.5 || b.right > own.right + 0.5) problems.push((node.textContent || node.tagName).trim().slice(0, 20) + ' leaves the sheet');
    }
    for (const button of card.querySelectorAll('button')) {
      if (button.scrollWidth > button.clientWidth + 0.5) problems.push(button.textContent + ' is cut');
      if (own.width < 480 && box(button).height < 43.5) problems.push(button.textContent + ' is under 44px');
    }
    // The steps row holds its three names on one line each and cuts none of them (行不折行; review J-1).
    for (const steps of card.querySelectorAll('.install-steps')) if (steps.scrollWidth > steps.clientWidth + 0.5 || steps.scrollHeight > steps.clientHeight + 0.5) problems.push('the steps are cut');
    for (const name of card.querySelectorAll('.install-steps li>span')) {
      const range = document.createRange(); range.selectNodeContents(name);
      const rects = [...range.getClientRects()];
      if (new Set(rects.map(rect => Math.round(rect.top))).size > 1)
        problems.push(name.textContent + ' wraps: ' + JSON.stringify(rects.map(rect => [rect.x, rect.y, rect.width, rect.height])));
      if (name.scrollWidth > name.clientWidth + 0.5) problems.push(name.textContent + ' is cut');
    }
    // The author the package names is never squeezed out or cut: the chips give way first, and at the narrow step it has a line of its own (review 12-05).
    for (const author of card.querySelectorAll('.install-sheet__author')) {
      const b = box(author), row = box(author.parentElement);
      if (b.width < 40 || b.bottom > row.bottom + 0.5 || author.scrollWidth > author.clientWidth + 0.5) problems.push('the author is squeezed out: ' + Math.round(b.width));
    }
    const notice = card.querySelector('.install-sheet__replacement');
    if (notice) {
      const changed = notice.firstElementChild;
      if (!card.hasAttribute('data-specimen-addresses') && (!changed?.textContent.includes('Calendar Studio') || !changed.textContent.includes('molis-samples'))) problems.push('missing previous or new author');
      for (const line of notice.children) {
        if (line.scrollHeight > line.clientHeight + 0.5 || line.scrollWidth > line.clientWidth + 0.5) problems.push('replacement text is clipped');
      }
    }
    const tiles = [...card.querySelectorAll('.install-tile:not([data-addresses])')].map(tile => Math.round(box(tile).height));
    if (new Set(tiles).size > 1) problems.push('tiles differ in height: ' + tiles.join());
    // A tile listing exact addresses is its name and note and one line per address, at the height the shell counts for it.
    for (const tile of card.querySelectorAll('.install-tile[data-addresses]')) {
      const lines = [...tile.querySelectorAll('.install-tile__addresses > li')], want = (own.width < 480 ? 52 : 56) + 16 * lines.length;
      if (lines.length !== Number(tile.dataset.addresses)) problems.push('address lines ' + lines.length + ' for ' + tile.dataset.addresses);
      if (Math.abs(box(tile).height - want) > 0.5) problems.push('address tile is ' + box(tile).height + ', counted ' + want);
      for (const line of lines) if (box(line).height > 16.5 || box(line).right > box(tile).right + 0.5) problems.push(line.textContent + ' wraps or leaves its tile');
    }
    const head = card.querySelector('[data-framed-area-head]'), foot = card.querySelector('[data-framed-area-foot]');
    if (!head || !foot) problems.push('no head or foot for the press checks');
    return { stage: card.dataset.stage, width: Math.round(own.width), height: Math.round(own.height), problems,
      scrolls: main ? getComputedStyle(main).overflowY : '', columns: card.querySelector('.install-sheet__grid') ? getComputedStyle(card.querySelector('.install-sheet__grid')).gridTemplateColumns.split(' ').length : 0 };
  });
})()`;

test("PBU-47-5 every stage of the install sheet stands in one screen at the height the shell counts, in three languages and both themes", { timeout: 240_000 }, async (t) => {
  if (process.platform === "darwin") requiredHeadlessTestBrowser();
  const browser = await openGoalBrowser(t, true);
  if (!browser) return;
  const { command, sessionId, evaluate, navigate, waitFor, origin } = browser;
  const shots = shouldSaveReviewScreenshots() ? reviewEvidenceUrl("install-sheet-board/") : null;
  if (shots) await mkdir(shots, { recursive: true });
  await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  for (const lang of ["zh", "en", "ja"] as const) for (const theme of ["light", "dark"] as const) {
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, sessionId);
    // The address differs each round (the theme is the browser's; the parameter only makes the navigation a new document).
    await navigate(() => command("Page.navigate", { url: `${origin}/__ui/catalog?chapter=all&lang=${lang}&theme=${theme}#install-sheet` }, sessionId));
    await waitFor("document.readyState === 'complete' && !!document.querySelector('#install-sheet [data-install-sheet-specimen]')", 20_000);
    const found = await evaluate<Array<{ stage: string; width: number; height: number; problems: string[]; scrolls: string; columns: number }>>(MEASURE);
    const at = `${lang} ${theme}`;
    assert.equal(await evaluate<string>("document.documentElement.dataset.resolvedTheme"), theme, `${at}: the board is drawn in that theme`);
    assert.deepEqual([...new Set(found.map(card => card.stage))].sort(), ["done", "failed", "line", "loading", "review", "working"], `${at}: every stage is on the board`);
    for (const card of found) assert.deepEqual(card.problems, [], `${at} ${card.stage} ${card.width}×${card.height}`);
    // Install means grant: every permission is in one list at every width.
    const first = found.filter(card => card.stage === "review").slice(0, 3);
    assert.deepEqual(first.map(card => [card.width, card.columns]), [[720, 1], [560, 1], [375, 1]], `${at}: one list at every width`);
    for (const card of found) assert.ok(card.height <= 640, `${at} ${card.stage}: no taller than the cap (${card.height})`);
    if (lang === "en") assert.equal(CJK.test(await evaluate<string>(`[...document.querySelectorAll('#install-sheet .mw-platform-area')].map(card => card.textContent).join(" ")`)), false, "in English the sheets have no Chinese");
    // A permission tile is something to read, not to press: no switch, no pick, and it still takes focus so a cut name shows whole.
    const tiles = await evaluate<{ count: number; switches: number; unfocusable: number }>(`(() => { const tiles = [...document.querySelectorAll('#install-sheet .install-tiles .install-tile, #install-sheet .install-sheet__tiles .install-tile')];
      return { count: tiles.length, switches: document.querySelectorAll('#install-sheet .install-tile input, #install-sheet .install-tile [role=switch], #install-sheet .install-tile[data-pick]').length, unfocusable: tiles.filter(tile => tile.tabIndex !== 0).length }; })()`);
    assert.ok(tiles.count >= 6, `${at}: the permission tiles are on the board`);
    // X-3: the sites a package reaches and the addresses an integration reaches with the person's account are each written out, a long
    // list folded on its last line, which (brought into view and pressed) opens every address of the tile under it, inside the window and
    // without changing the sheet's height; the ones an upgrade adds are marked new.
    const listed = await evaluate<{ sites: string[]; account: string[]; more: string; added: number }>(`(() => { const tile = document.querySelector('[data-install-sheet-specimen="review"][data-specimen-addresses] .install-tile[data-addresses]'), service = tile.nextElementSibling;
      return { sites: [...tile.querySelectorAll('.install-tile__addresses > [data-address] code')].map(code => code.textContent), account: [...service.querySelectorAll('[data-address] code')].map(code => code.textContent), more: tile.querySelector('[data-address-more] > button').textContent, added: tile.closest('[data-install-sheet-specimen]').querySelectorAll('.install-tile__addresses > [data-address-new]').length }; })()`);
    assert.deepEqual({ ...listed, more: /11/.test(listed.more) }, { sites: ["calendar.example.com", "api.calendar.example.com"], account: ["https://mail.example.com", "https://files.example.com"], more: true, added: 1 }, `${at}: ${JSON.stringify(listed)}`);
    const opened = await evaluate<{ open: boolean; all: string[]; inView: boolean; before: number; after: number }>(`(async () => { const card = document.querySelector('[data-install-sheet-specimen="review"][data-specimen-addresses]'), button = card.querySelector('[data-address-more] > button'), pop = document.getElementById(button.getAttribute('popovertarget'));
      button.scrollIntoView({ block: 'center' }); const before = card.getBoundingClientRect().height; button.click(); await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const b = pop.getBoundingClientRect(); return { open: pop.matches(':popover-open'), all: [...pop.querySelectorAll('code')].map(code => code.textContent), inView: b.top >= 0 && b.left >= 0 && b.bottom <= innerHeight && b.right <= innerWidth && pop.scrollHeight <= pop.clientHeight + 0.5, before, after: card.getBoundingClientRect().height }; })()`);
    assert.deepEqual({ open: opened.open, count: opened.all.length, last: opened.all.at(-1), inView: opened.inView, same: Math.abs(opened.before - opened.after) <= 0.5 }, { open: true, count: 13, last: "hooks.example.org", inView: true, same: true }, `${at}: ${JSON.stringify(opened)}`);
    if (shots) {
      const shot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
      await writeFile(new URL(`addresses-open-${lang}-${theme}.png`, shots), Buffer.from(shot.data, "base64"));
    }
    await evaluate("document.querySelector('.install-addresses:popover-open')?.hidePopover()");
    assert.deepEqual([tiles.switches, tiles.unfocusable], [0, 0], `${at}: ${JSON.stringify(tiles)}`);
    if (shots) {
      // The board scrolls inside its own column, so each figure is brought to the top of a tall window and cut out of what shows.
      await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1900, deviceScaleFactor: 1, mobile: false }, sessionId);
      const figures = await evaluate<number>("document.querySelectorAll('#install-sheet figure').length");
      for (let index = 0; index < figures; index += 1) {
        // Twice: the sections above settle their real heights as they come into view.
        const place = `(async () => { const figure = document.querySelectorAll('#install-sheet figure')[${index}], board = document.querySelector('.mw-catalog'); board.style.scrollBehavior = 'auto';
          for (let turn = 0; turn < 3; turn += 1) { board.scrollTop += figure.getBoundingClientRect().top - board.getBoundingClientRect().top - 8; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); }
          const b = figure.getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: Math.min(b.height, innerHeight - b.top) }; })()`;
        const clip = await evaluate<{ x: number; y: number; width: number; height: number }>(place);
        const shot = await command<{ data: string }>("Page.captureScreenshot", { format: "png", clip: { ...clip, scale: 1 } }, sessionId);
        await writeFile(new URL(`${String(index + 1).padStart(2, "0")}-${lang}-${theme}.png`, shots), Buffer.from(shot.data, "base64"));
      }
      await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
    }
  }
});
