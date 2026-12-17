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
  for (const lang of ["zh", "en", "ja"]) {
    await setViewport(1440, 900);
    await open("/locale?lang=" + lang + "&next=" + encodeURIComponent("/projects/" + projectId + "/"));
    await waitFor("document.querySelector('[data-bar-menu=plugins]')?.checkVisibility()");
    await click("[data-bar-menu=plugins]");
    await click("[data-bar-panel=plugins] [data-plugin-id=market]");
    await waitFor("document.querySelector('.plugin-market-body')?.checkVisibility() && !document.querySelector('[data-market-project]').disabled");
    assert.equal(await evaluate("document.documentElement.lang.split('-')[0]"), lang);
    for (const theme of ["light", "dark"]) {
      await evaluate(`localStorage.setItem("molis-work:theme", "${theme}"); molisWorkPreferences.sync()`);
      await waitFor(`document.documentElement.dataset.resolvedTheme === "${theme}"`);
      for (const width of [1440, 1024, 390]) {
        await setViewport(width, 840);
        const layout = await evaluate<{ width: number; columns: number; spread: number; overflow: number; revealed: number; scrolled: boolean }>(`(() => {
          const body = document.querySelector(".plugin-market-body"), grid = body.querySelector(".plugin-market-list");
          const cards = [...grid.children].filter(n => n.checkVisibility());
          body.scrollTop = 100;
          const scrolled = body.scrollTop > 0 && document.scrollingElement.scrollTop === 0;
          body.scrollTop = 0;
          return {
            width: grid.clientWidth,
            columns: cards.filter(card => card.offsetTop === cards[0].offsetTop).length,
            spread: Math.max(...cards.map(card => card.offsetHeight)) - Math.min(...cards.map(card => card.offsetHeight)),
            overflow: Math.max(...[body, grid, ...cards].map(n => n.scrollWidth - n.clientWidth)),
            revealed: [...grid.querySelectorAll("[hidden]")].filter(n => n.checkVisibility()).length,
            scrolled,
          };
        })()`);
        const at = lang + " " + theme + " " + width + " " + JSON.stringify(layout);
        assert.ok(layout.width > 0 && layout.width <= 960 && (width < 1440 || layout.width === 960), at);
        assert.equal(layout.columns, width === 390 ? 1 : 2, at);
        if (layout.columns === 2) assert.ok(layout.spread <= 1, at);
        assert.ok(layout.overflow <= 1 && layout.revealed === 0, at);
        if (width === 390) assert.ok(layout.scrolled, at);
        if (shouldSaveReviewScreenshots()) {
          await mkdir(REVIEW_EVIDENCE, { recursive: true });
          const shot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
          await writeFile(REVIEW_EVIDENCE + "/market-" + lang + "-" + theme + "-" + width + ".png", Buffer.from(shot.data, "base64"));
        }
      }
    }
  }
  await setViewport(1440, 900);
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
