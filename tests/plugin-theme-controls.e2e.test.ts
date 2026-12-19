import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openPagesStore, openPptStore } from "./fixtures/plugin-home-stores.js";

const chrome = sharedGoalChrome();

test("a framed copy button reports its result through the workbench announcer", async t => {
  const b = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!b) return;
  const { goals } = b;
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + b.projectId + `/?openPlugin=${builtinPluginUuid("goals")}` }, b.sessionId));
  await goals.clientReady();
  // Keep the real clipboard untouched. Only the workbench may receive a write.
  await b.evaluate(`Object.defineProperty(navigator, "clipboard", { value: {
    async writeText(text) { window.copied = text; }
  } }); true`);
  await goals.evaluate(`(() => {
    const button = document.createElement('button');
    button.id = 'copy-notes';
    button.textContent = 'Copy';
    button.style.cssText = 'position:fixed;top:60px;left:60px;z-index:10000';
    button.onclick = () => molisBusy(button, () => molisCopy(button, 'Notes', { done: 'Notes copied' }));
    document.body.append(button);
  })()`);
  await goals.click("#copy-notes");
  await goals.waitFor("document.querySelector('#copy-notes').dataset.copy === 'done'");
  assert.equal(await b.evaluate("window.copied"), "Notes");
  await b.waitFor("[...document.querySelectorAll('[data-mw-announce]')].some(region => region.textContent.includes('Notes copied'))");
});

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

test("a Japanese Pages title keeps its text and visible caret without a frame after a theme change", async t => {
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
  const modules = await pages.evaluate<string[]>("performance.getEntriesByType('resource').map(r => new URL(r.name).pathname).filter(p => /\\.m?js$/.test(p))");
  // Pages' page code is its package's `client.mjs`, from the project's keyed route (129-6 ④a); no other plugin code loads.
  assert.deepEqual(modules.filter(p => p.startsWith("/assets/molis-work-plugins/") || /\/plugins\/[^/]+\/client\.mjs$/u.test(p)),
    [`/projects/${b.projectId}/plugins/${builtinPluginUuid("pages")}/client.mjs`]);
  assert.ok(!modules.includes("/assets/molis-work-pages-editor.js"), "the editor ships inside the Pages module");
  await pages.click("[data-pages-title]");
  await pages.waitFor(`document.activeElement === ${title}`);
  for (const theme of ["light", "dark"]) {
    await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, b.sessionId);
    await pages.waitFor(`document.documentElement.dataset.resolvedTheme === '${theme}'`);
    assert.equal(await pages.evaluate(`${title}.value`), record.title);
    const focus = await pages.evaluate(`(() => {
      const el = ${title}, style = getComputedStyle(el);
      const paper = getComputedStyle(el.parentElement).backgroundColor;
      return {
        focused: el.matches(':focus-visible'),
        caret: el.selectionStart === el.selectionEnd && style.caretColor === style.color && style.caretColor !== paper,
        outline: style.outlineStyle, shadow: style.boxShadow,
      };
    })()`);
    assert.deepEqual(focus, { focused: true, caret: true, outline: "none", shadow: "none" }, theme);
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
