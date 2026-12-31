import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { REVIEW_EVIDENCE, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

test("the market cover fits its space, keeps hidden actions out of the grid and acknowledges an added plugin", { timeout: 240_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: [] });
  if (!b) return;
  const { command, sessionId, setViewport, navigate, origin, projectId, waitFor, click, evaluate } = b;
  const open = (path: string) => navigate(() => command("Page.navigate", { url: origin + path }, sessionId));
  // The design system rests under automation. Run the same transition people see for an install.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: "Object.defineProperty(navigator, 'webdriver', { get: () => false })" }, sessionId);
  // Measure the settled grid without the arrival stagger, then allow motion for the add action.
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  const plugin = builtinPluginUuid("todo");
  const card = '[data-market-plugin="' + plugin + '"]';
  const checkActions = async (count: 1 | 2 | 3) => {
    const rows = await evaluate<{ top: number; bottom: number }[]>(`(() => {
      const card = document.querySelector('${card}');
      return [card.querySelector(".plugin-market-copy"), ...card.querySelectorAll("button")]
        .filter(node => node.checkVisibility()).map(node => {
          const { top, bottom } = node.getBoundingClientRect();
          return { top, bottom };
        });
    })()`);
    const [copy, ...actions] = rows;
    assert.equal(actions.length, count);
    const top = Math.max(...actions.map(r => r.top));
    const bottom = Math.min(...actions.map(r => r.bottom));
    assert.ok(top < bottom, "the actions share a row");
    if (count === 3) assert.ok(actions.every(r => r.top >= copy.bottom), "three actions go below the description");
    else assert.ok(top < copy.bottom && bottom > copy.top, "one or two actions stay beside the description");
  };
  for (const lang of ["zh", "en", "ja"]) {
    await setViewport(1440, 900);
    await open("/locale?lang=" + lang + "&next=" + encodeURIComponent("/projects/" + projectId + "/"));
    await waitFor("document.querySelector('[data-bar-menu=plugins]')?.checkVisibility()");
    await click("[data-bar-menu=plugins]");
    await click("[data-bar-panel=plugins] [data-plugin-id=market]");
    await waitFor("document.querySelector('.plugin-market-body')?.checkVisibility() && !document.querySelector('[data-market-project]').disabled");
    await waitFor("document.querySelector('[data-plugin-events-status]:not(.mw-loading)')?.textContent.trim()");
    assert.equal(await evaluate("document.querySelector('[data-plugin-events]').checkVisibility()"), false, "a new project has no notification history");
    assert.equal(await evaluate("document.documentElement.lang.split('-')[0]"), lang);
    for (const theme of ["light", "dark"]) {
      await evaluate(`localStorage.setItem("molis-work:theme", "${theme}"); molisWorkPreferences.sync()`);
      await waitFor(`document.documentElement.dataset.resolvedTheme === "${theme}"`);
      for (const width of [1440, 1024, 390]) {
        await setViewport(width, 840);
        const layout = await evaluate<{ scrolled: boolean; groups: { width: number; cards: number; columns: number; spread: number; overflow: number; revealed: number }[] }>(`(() => {
          const body = document.querySelector(".plugin-market-body");
          body.scrollTop = 100;
          const scrolled = body.scrollTop > 0 && document.scrollingElement.scrollTop === 0;
          body.scrollTop = 0;
          return { scrolled, groups: [...body.querySelectorAll(".plugin-market-list")].map(grid => {
            const cards = [...grid.children].filter(n => n.checkVisibility());
            return {
              width: grid.clientWidth,
              cards: cards.length,
              columns: cards.filter(card => card.offsetTop === cards[0].offsetTop).length,
              spread: Math.max(...cards.map(card => card.offsetHeight)) - Math.min(...cards.map(card => card.offsetHeight)),
              overflow: Math.max(...[body, grid, ...cards].map(n => n.scrollWidth - n.clientWidth)),
              revealed: [...grid.querySelectorAll("[hidden]")].filter(n => n.checkVisibility()).length,
            };
          }) };
        })()`);
        const at = lang + " " + theme + " " + width + " " + JSON.stringify(layout);
        assert.ok(layout.groups.length > 0, at);
        for (const group of layout.groups) {
          assert.ok(group.width > 0 && group.width <= 960 && (width < 1440 || group.width === 960), at);
          assert.equal(group.columns, width === 390 ? 1 : Math.min(2, group.cards), at);
          if (group.columns === 2) assert.ok(group.spread <= 1, at);
          assert.ok(group.overflow <= 1 && group.revealed === 0, at);
        }
        if (width === 390) assert.ok(layout.scrolled, at);
        if (width === 1440) await checkActions(1);
        if (shouldSaveReviewScreenshots()) {
          await mkdir(REVIEW_EVIDENCE, { recursive: true });
          const shot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
          await writeFile(REVIEW_EVIDENCE + "/market-" + lang + "-" + theme + "-" + width + ".png", Buffer.from(shot.data, "base64"));
        }
      }
    }
  }
  await setViewport(1440, 900);
  const search = (words: string) => evaluate(`{
    const field = document.querySelector("[data-market-search]");
    field.value = ${words};
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }`);
  const shownGroups = () => evaluate<boolean[]>("[...document.querySelectorAll('.plugin-market-group h2')].map(title => title.checkVisibility())");
  await search(`document.querySelector('${card} h3').textContent`);
  assert.ok(await evaluate(`document.querySelector('${card}').closest(".plugin-market-group").querySelector("h2").checkVisibility()`));
  assert.ok((await shownGroups()).includes(false), "a group with no matching plugin hides with its heading");
  await search("''");
  assert.ok((await shownGroups()).every(Boolean), "clearing the search brings every group back");
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] }, sessionId);
  await evaluate(`{
    const card = document.querySelector('${card}');
    card.scrollIntoView({ block: "center" });
    window.landed = false;
    new MutationObserver(() => { window.landed = true; }).observe(card, { attributes:true, attributeFilter:["data-craft-new"] });
  }`);
  await click(card + " [data-market-membership=available]");
  await waitFor(`document.querySelector('${card} [data-market-membership=added]:enabled') && document.querySelector('${card} [data-market-open]').checkVisibility()`, 30_000);
  assert.ok(await evaluate("window.landed"), "the card of the newly added plugin receives the landing feedback");
  await checkActions(2);
  const installed = "[data-market-installed]";
  const shortcut = `[data-market-focus="${plugin}"]`;
  await waitFor(`document.querySelector('${installed} summary')?.checkVisibility()`);
  assert.equal(await evaluate(`document.querySelector('${installed}').open`), false);
  assert.ok(await evaluate(`Number(document.querySelector('[data-market-installed-count]').textContent) === document.querySelectorAll('[data-market-focus]').length`));
  await search(`document.querySelector('${card} h3').textContent`);
  assert.equal(await evaluate(`document.querySelector('${installed}').checkVisibility()`), false);
  await search("''");
  await click(installed + " summary");
  await waitFor(`document.querySelector('${shortcut}')?.checkVisibility()`);
  await click(shortcut);
  await waitFor(`document.activeElement.matches('${card}')`);
  for (const type of ["rawKeyDown", "keyUp"]) {
    await command("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 }, sessionId);
  }
  await waitFor(`document.activeElement.matches('${card} [data-market-open]')`);
  // Only the update list is a fixture. The market reads the installed project and renders all three actions.
  await evaluate(`(() => {
    const transport = window.molisWorkUiTransport;
    window.molisWorkUiTransport = (url, options) => {
      if (options.method !== "GET" || !new URL(url).pathname.endsWith("/api/plugins/runtime/updates")) return transport?.(url, options);
      window.molisWorkUiTransport = transport;
      return Promise.resolve(Response.json({ updates: [{ plugin_id: "${plugin}" }] }));
    };
    document.dispatchEvent(new CustomEvent("molis-work:plugins-changed"));
  })()`);
  await waitFor(`document.querySelector('${card} [data-market-upgrade]:enabled')?.checkVisibility()`);
  await checkActions(3);
  await setViewport(390, 840, true);
  // The list opened just above rises into place for 250ms; mid-move its position is fractional and a 44px box can read 43.99998.
  await waitFor(`!document.querySelector('${installed}').getAnimations({ subtree: true }).length`);
  assert.ok(await evaluate(`(() => {
    const card = document.querySelector('${card}');
    return card.scrollWidth <= card.clientWidth + 1 && [...card.querySelectorAll("button")].every(button => button.checkVisibility());
  })()`), "all three actions fit the narrow card");
  for (const selector of [installed + " summary", shortcut]) {
    assert.ok(await evaluate(`document.querySelector('${selector}').getBoundingClientRect().height >= 44`), selector);
  }
  assert.equal(await evaluate(`(() => {
    document.dispatchEvent(new CustomEvent("molis-work:plugin-events-reveal"));
    return document.querySelector("[data-plugin-events]").checkVisibility();
  })()`), true, "show the requested section while loading");
  await waitFor("document.activeElement.matches('[data-plugin-events-heading]') && document.activeElement.checkVisibility()");
});

test("the judgment editor scrolls its fields with the previous and next actions still in view", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user");
  if (!b) return;
  await b.setViewport(1024, 584);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/settings/judgment-rules?project=" + b.projectId }, b.sessionId));
  await b.waitFor("document.querySelector('[data-functions-new]')?.checkVisibility()");
  await b.click("[data-functions-new]");
  await b.waitFor("document.querySelector('[data-functions-create-dialog]').open");
  await b.click("[data-functions-create-dialog] [value=choice]");
  await b.waitFor("document.querySelector('[data-functions-columns]')?.checkVisibility()", 25_000);
  for (const width of [1024, 390]) {
    await b.setViewport(width, 520);
    assert.ok(await b.evaluate(`(() => {
      const fields = document.querySelector('[data-functions-columns]'), footer = document.querySelector('[data-functions-next]').closest('footer');
      fields.scrollTop = 0;
      const before = footer.getBoundingClientRect();
      fields.scrollTop = fields.scrollHeight;
      return fields.scrollTop > 0 && footer.getBoundingClientRect().y === before.y && before.bottom <= innerHeight + 1 &&
        fields.scrollWidth <= fields.clientWidth + 1 && fields.clientHeight > 0 && document.scrollingElement.scrollTop === 0;
    })()`), "editor at " + width);
  }
});
