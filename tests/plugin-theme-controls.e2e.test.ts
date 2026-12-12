import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openPagesStore, openPptStore } from "./fixtures/plugin-home-stores.js";

const chrome = sharedGoalChrome();

test("the open Goals filter follows the skin's popover surface in both themes", async t => {
  const b = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!b) return;
  const { goals } = b;
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + b.projectId + `/?openPlugin=${builtinPluginUuid("goals")}` }, b.sessionId));
  await goals.clientReady();
  await goals.click("[data-tree-filter-trigger]");
  await goals.waitFor("document.querySelector('[data-tree-filter]')?.checkVisibility()");
  // Give popovers a distinct skin color even in light mode, where the baseline uses the same white as paper.
  await goals.evaluate("document.documentElement.style.setProperty('--popover', 'var(--green-soft)')");
  for (const theme of ["light", "dark"]) {
    await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, b.sessionId);
    await goals.waitFor(`document.documentElement.dataset.resolvedTheme === '${theme}'`);
    const colors = await goals.evaluate<string[]>(`(() => {
      const sample = document.createElement('span');
      sample.style.backgroundColor = 'var(--popover)';
      document.body.append(sample);
      const expected = getComputedStyle(sample).backgroundColor;
      sample.remove();
      return [getComputedStyle(document.querySelector('[data-tree-filter]')).backgroundColor, expected];
    })()`);
    assert.equal(colors[0], colors[1], theme);
  }
});

test("a Japanese Pages title keeps its text and shows keyboard focus after a theme change", async t => {
  const b = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!b) return;
  const store = openPagesStore(b.homeDirectory, b.projectId!);
  const record = store.create({ title: "月曜日の会議" });
  store.close();
  const pages = await pluginFrameBrowser(t, b, builtinPluginUuid("pages"));
  const path = `/projects/${b.projectId}/?openPlugin=${builtinPluginUuid("pages")}&openItem=${record.id}`;
  await b.command("Emulation.setTimezoneOverride", { timezoneId: "America/Los_Angeles" }, b.sessionId);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/locale?lang=ja&next=" + encodeURIComponent(path) }, b.sessionId));
  const title = "document.querySelector('[data-pages-title]')";
  await pages.waitFor(`${title}?.value === ${JSON.stringify(record.title)} && document.documentElement.lang === 'ja'`);
  await pages.click("[data-pages-title]");
  await pages.waitFor(`document.activeElement === ${title}`);
  for (const theme of ["light", "dark"]) {
    await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, b.sessionId);
    await pages.waitFor(`document.documentElement.dataset.resolvedTheme === '${theme}'`);
    assert.equal(await pages.evaluate(`${title}.value`), record.title);
    const focus = await pages.evaluate<{ visible: boolean; outline: string; shadow: string }>(`(() => {
      const el = ${title}, style = getComputedStyle(el);
      return { visible: el.matches(':focus-visible'), outline: style.outlineStyle, shadow: style.boxShadow };
    })()`);
    assert.ok(focus.visible && (focus.outline !== "none" || focus.shadow !== "none"), `${theme}: ${JSON.stringify(focus)}`);
  }
});

test("presenter notes and navigation follow the theme while the slide keeps the deck's colors", async t => {
  const b = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!b) return;
  const store = openPptStore(b.homeDirectory, b.projectId!);
  const deck = store.create({ title: "Review" });
  const notes = "Mention the changes since Monday";
  store.update(deck.id, { slides: [{ title: deck.title, bullets: [], notes }] });
  store.close();
  const ppt = await pluginFrameBrowser(t, b, builtinPluginUuid("ppt"));
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/?openPlugin=${builtinPluginUuid("ppt")}&openItem=${deck.id}` }, b.sessionId));
  await ppt.click("[data-ppt-present]");
  await ppt.waitFor("document.querySelector('.ppt-present-slide')?.checkVisibility()");
  await ppt.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'n' }))");
  await ppt.waitFor("document.querySelector('.ppt-present-notes')?.checkVisibility()");
  const samples = [];
  for (const theme of ["light", "dark"]) {
    await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, b.sessionId);
    await ppt.waitFor(`document.documentElement.dataset.resolvedTheme === '${theme}'`);
    assert.equal(await ppt.evaluate("document.querySelector('.ppt-present-notes').textContent"), notes);
    samples.push(await ppt.evaluate<{ slide: string; notes: string; bar: string }>(`(() => {
      const colors = name => {
        const style = getComputedStyle(document.querySelector(name));
        return style.backgroundColor + ' / ' + style.color;
      };
      return { slide: colors('.ppt-present-slide'), notes: colors('.ppt-present-notes'), bar: colors('.ppt-present-bar') };
    })()`));
  }
  assert.equal(samples[0].slide, samples[1].slide);
  assert.notEqual(samples[0].notes, samples[1].notes);
  assert.notEqual(samples[0].bar, samples[1].bar);
});
