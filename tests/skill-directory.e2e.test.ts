import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { parseMarkdown } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { packageAuthor } from "./fixtures/code-package.js";
import { contentBundle } from "./fixtures/content-package.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

test("SDIR-06 SDIR-07 SDIR-08 SDIR-10 SDIR-11 SDIR-12 SDIR-17 a skill wall becomes a reading list on demand and assignments belong to scenes", { timeout: 120_000 }, async t => {
  const site = await serveHomeRuntime(t);
  const profile = await mkdtemp(join(tmpdir(), "skill-wall-"));
  let browser: ChromeHarness | undefined;
  t.after(async () => { try { await browser?.close(); } finally { await rm(profile, { recursive: true, force: true }); } });
  const skills = [
    { id: "review-notes", name: "Iris review notes", body: "---\nname: review-notes\ndescription: Check quotations.\n---\n\n# Iris review notes\n\n- **Check** each quote.\n- List follow-ups." },
    { id: "review-outline", name: "Iris review outline", body: "## Outline\n\nKeep the original wording." },
  ];
  const installSamples = async () => {
    const install = "/projects/personal/api/plugin-trust/install/";
    const preview = await site.request(install + "preview", { method: "POST", body: { bundle: contentBundle(packageAuthor(), { scope: "home", skills }) } });
    assert.equal(preview.status, 200);
    const { preview_id } = await preview.json() as { preview_id: string };
    assert.equal((await site.request(install + "confirm", { method: "POST", body: { preview_id, consent: true } })).status, 200);
  };
  browser = await ChromeHarness.start(profile, { executable: requiredHeadlessTestBrowser() });
  const page = await browser.page();
  const resize = (width: number) => page.command("Emulation.setDeviceMetricsOverride", { width, height: 936, deviceScaleFactor: 1, mobile: false });
  const go = async (path: string, ready: string) => {
    await page.evaluate("globalThis.departing = true");
    await page.command("Page.navigate", { url: site.origin + "/locale?lang=zh&next=" + encodeURIComponent(path) });
    await page.wait(`!globalThis.departing && !!document.querySelector('${ready}')`);
  };
  const capture = async (name: string) => {
    const target = process.env.MOLIS_WORK_KIT_EVIDENCE;
    if (!target) return;
    await mkdir(target, { recursive: true });
    await page.evaluate("Promise.allSettled(document.getAnimations().filter(a=>a.effect?.getTiming().iterations===1).map(a=>a.finished))");
    const image = await page.command("Page.captureScreenshot", { format: "png" }) as { data: string };
    await writeFile(join(target, name + ".png"), Buffer.from(image.data, "base64"));
  };
  const toggleDetails = async (selector: string) => {
    const before = await page.evaluate<boolean>(`document.querySelector('${selector}').open`);
    await page.click(selector + " > summary");
    // The native content can remain hidden or clipped after the open attribute has changed.
    await page.wait(`(() => {
      const fold = document.querySelector('${selector}');
      const end = fold.lastElementChild;
      return fold.open === ${!before} && end.checkVisibility() === fold.open
        && (!fold.open || end.getBoundingClientRect().bottom <= fold.getBoundingClientRect().bottom + 1);
    })()`);
  };
  const visibleWidth = async () => {
    const overflow = await page.evaluate(`(() => {
      const kit = document.querySelector("[data-kit-settings],[data-prompt-settings]");
      const right = kit.getBoundingClientRect().right;
      if (document.documentElement.scrollWidth <= innerWidth && kit.scrollWidth <= kit.clientWidth + 1) return [];
      return [innerWidth, document.documentElement.scrollWidth, kit.clientWidth, kit.scrollWidth,
        ...Array.from(kit.querySelectorAll("*")).filter(el => el.getBoundingClientRect().right > right + 1).slice(0, 8).map(el => el.className)];
    })()`);
    assert.deepEqual(overflow, []);
  };
  const grid = ".kit-overview";
  const checkOverview = async (labelKey: string) => {
    const state = await page.evaluate(`(() => {
      const action = document.querySelector('${grid}'), button = action.getBoundingClientRect();
      const list = document.querySelector('.kit-rail').getBoundingClientRect();
      return {
        named: action.getAttribute('aria-label') === t.text('${labelKey}') && !!action.getAttribute('aria-label'),
        reachable: action.contains(document.elementFromPoint(button.left + button.width / 2, button.top + button.height / 2)),
        aboveList: button.bottom <= list.top && button.left < list.right && button.right > list.left,
        back: document.querySelector('.kit-detail [data-list-up]').checkVisibility()
      };
    })()`);
    assert.deepEqual(state, { named: true, reachable: true, aboveList: true, back: false });
  };
  const search = "[data-kit-search]", card = ".kit-row", scene = "[data-kit-act=scene][data-kit-v=assistant]";
  await resize(1440);
  await go("/settings/kit", card);
  assert.equal(await page.evaluate("!!document.querySelector('.kit-detail,.kit-rail,.kit-loadout')"), false);
  await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  await page.evaluate("document.documentElement.removeAttribute('data-craft-still')");
  const clearPaper = await page.evaluate(`[...document.querySelectorAll(".kit-row,.skill-face")].every(el =>
    [null, "::before", "::after"].every(pseudo => {
      const style = getComputedStyle(el, pseudo);
      return (pseudo && style.content === "none") || (style.boxShadow === "none" && style.filter === "none" &&
        style.borderTopWidth === "0px" && style.backgroundColor === "rgba(0, 0, 0, 0)" && style.clipPath === "none");
    }))`);
  assert.ok(clearPaper, "the tiles sit directly on the settings page");
  await capture("wall");
  await page.click('[data-kit-act="state-filter"][data-kit-v="manual"]');
  assert.ok(await page.evaluate("!!document.querySelector('.kit-row') && [...document.querySelectorAll('.kit-row')].every(row => row.querySelector('[data-mode=manual]'))"));
  const moving = await page.evaluate(`(() => {
    const card = document.querySelector(".kit-row");
    const start = card.querySelector("strong").getBoundingClientRect().top;
    card.click();
    const title = document.querySelector(".kit-rail [aria-current] strong");
    const flight = document.getAnimations().find(a => a.id === "kit-title" && a.effect.target.textContent === title.textContent);
    if (!flight || document.getAnimations().filter(a => a.id === "kit-title").length !== 1) return false;
    const halfway = flight.effect.getTiming().duration / 2;
    for (const effect of document.querySelector("[data-kit-body]").getAnimations({ subtree: true })) effect.currentTime = halfway;
    const y = flight.effect.target.getBoundingClientRect().top;
    const end = title.getBoundingClientRect().top;
    return getComputedStyle(title).opacity === "0" && y < Math.max(start, end) && y > Math.min(start, end);
  })()`);
  assert.equal(moving, true, "the title only appears once while travelling to the directory");
  await page.click(grid);
  assert.equal(await page.evaluate("document.querySelector('.kit-states [aria-pressed=true]').dataset.kitV"), "manual");
  await page.click('[data-kit-act="state-filter"][data-kit-v="all"]');
  const first = await page.evaluate("document.querySelector('.kit-row').dataset.kitV");
  await page.click(card);
  await page.wait("!!document.querySelector('.kit-rail [aria-current]')");
  assert.equal(await page.evaluate("document.querySelector('.kit-rail [aria-current]').dataset.kitV"), first);
  await page.wait("!document.querySelector('.kit-detail [aria-busy=true]')");
  await capture("directory");
  await page.evaluate("document.querySelector('.kit-rail').scrollTop = document.querySelector('.kit-rail').scrollHeight");
  await checkOverview("workbench.kit.overview-skills");
  await page.evaluate("document.querySelector('.kit-rail').scrollTop = 0");
  assert.ok(await page.evaluate(`(() => {
    const active = document.querySelector(".kit-rail [aria-current]");
    const ink = row => getComputedStyle(row.querySelector("strong")).color;
    return getComputedStyle(active).backgroundColor === "rgba(0, 0, 0, 0)" &&
      new Set([active, active.nextElementSibling, active.parentElement.lastElementChild].map(ink)).size === 3;
  })()`), "the current name and its neighbours use different ink on a plain background");
  const step = async (key: string) => {
    // Native popovers need the Escape virtual key in addition to the DOM key used by the directory.
    for (const type of ["keyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: key === "Escape" ? 27 : undefined });
  };
  await step("ArrowDown");
  await page.wait("document.querySelector('.kit-rail button:nth-child(2)')?.matches('[aria-current]:focus')");
  await step("ArrowUp");
  assert.equal(await page.evaluate("document.querySelector('.kit-rail [aria-current]').dataset.kitV"), first);
  const far = ".kit-rail button:nth-child(9)";
  if (await page.evaluate(`!!document.querySelector('${far}')`)) {
    const other = await page.evaluate(`document.querySelector('${far}').dataset.kitV`);
    await page.click(far);
    await page.click(grid);
    assert.equal(await page.evaluate("document.activeElement?.dataset.kitV"), other);
  } else {
    await page.click(grid);
    assert.equal(await page.evaluate("document.activeElement?.dataset.kitV"), first);
  }
  await installSamples();
  await go("/settings/kit", card);
  await page.fill(search, "Iris review");
  await page.wait("document.querySelectorAll('.kit-row').length === 2");
  await page.click(card);
  await page.wait("!!document.querySelector('.kit-detail .mw-prose strong')");
  assert.equal(await page.evaluate("document.querySelector('.kit-detail .mw-prose strong').textContent"), "Check");
  assert.ok(await page.evaluate("document.querySelector('.kit-rail').getBoundingClientRect().right < document.querySelector('.kit-detail').getBoundingClientRect().left"));
  assert.equal(await page.evaluate("document.querySelector('.kit-detail .mw-prose').innerText.includes('description: Check quotations.')"), false);
  assert.equal(await page.evaluate("document.querySelector('.kit-detail .mw-prose').innerText.includes('Iris review notes')"), false, "the document title only appears in the heading");
  assert.ok(await page.evaluate("document.querySelector('.kit-detail .mw-prose strong').getBoundingClientRect().bottom < innerHeight / 2"), "a short skill starts in the first half of the window");
  assert.ok(await page.evaluate("!document.querySelector('.kit-detail').innerText.includes(t.text('workbench.kit.no-assignments'))"));
  await checkOverview("workbench.kit.overview-skills");
  assert.ok(await page.evaluate(`(() => {
    const center = selector => {
      const box = document.querySelector(selector).getBoundingClientRect();
      return box.top + box.height / 2;
    };
    return Math.abs(center(".kit-rail [aria-current] strong") - center(".kit-detail h3")) < 3;
  })()`), "the first name on a short list aligns with the detail title");
  await capture("reading");
  // SDIR-16 Compare the deferred parser served to the browser with the SDK before client compaction.
  const markdown = "| 项目 | 状态 |\n| --- | --- |\n| 見出し | **完成** |\n\n> A &amp; B\n\n~~~ts\nconst value = '🙂';\n~~~\n";
  assert.equal(await page.evaluate(`molisFrameMarkdown(${JSON.stringify(markdown)})`), parseMarkdown(markdown));
  assert.ok(await page.evaluate(`(() => {
    const usage = document.querySelector('[data-kit-skill] fieldset');
    const selected = usage.querySelector('input:checked').closest('label');
    const resting = usage.querySelector('input:not(:checked)').closest('label');
    const source = document.querySelector('[data-sk-body]');
    return getComputedStyle(selected).backgroundColor !== getComputedStyle(resting).backgroundColor
      && selected.getBoundingClientRect().height >= 24
      && source.getBoundingClientRect().top > usage.getBoundingClientRect().bottom
      && source.getBoundingClientRect().bottom <= document.querySelector('.kit-detail .mw-prose').getBoundingClientRect().top;
  })()`), "the selected mode stands out, with document actions between the mode and the text");
  await toggleDetails(".kit-facts");
  await capture("skill-requirements");
  assert.ok(await page.evaluate("document.querySelector('.kit-facts dd').checkVisibility() && !document.querySelector('.kit-outer').open"));
  await toggleDetails(".kit-facts");
  await toggleDetails(".kit-outer");
  await capture("skill-usage");
  assert.ok(await page.evaluate("document.querySelector('.kit-outer').innerText.includes(t.text('workbench.kit.no-assignments'))"));
  await toggleDetails(".kit-outer");
  await page.click("[data-sk-body]");
  assert.equal(await page.evaluate("document.querySelector('.skill-full-text').textContent"), skills[0]!.body);
  await capture("reading-source");
  await page.click(".kit-rail button:nth-child(2)");
  await page.wait("document.querySelector('.kit-detail .mw-prose h2')?.textContent === 'Outline'");
  assert.equal(await page.evaluate("document.querySelector('.kit-rail [aria-current] strong').textContent"), "Iris review outline");
  await page.click(grid);
  assert.equal(await page.evaluate("document.activeElement.querySelector('strong')?.textContent"), "Iris review outline");
  assert.equal(await page.evaluate("document.querySelector('[data-kit-search]').value"), "Iris review");
  // SDIR-13 Keep the scene actions reachable as more selected skills take up space.
  await resize(390);
  await go("/settings/scenes", scene);
  await page.click(scene);
  const saveEdge = () => page.evaluate<number>("document.querySelector('[data-kit-act=scene-save]').getBoundingClientRect().right");
  const initialEdge = await saveEdge();
  await page.fill(search, "Iris review");
  const results = () => page.evaluate<string>("document.querySelector('[data-kit-count]').innerText");
  const filtered = await results();
  await page.click(card);
  await page.click(".kit-rows li:nth-child(2) button");
  assert.equal(await page.evaluate("document.querySelectorAll('[data-unpick]').length"), 2);
  assert.equal(await results(), filtered, "selecting skills does not change the filter total");
  assert.ok(Math.abs(await saveEdge() - initialEdge) <= 1, "saving stays on the same edge after two selections");
  assert.ok(await page.evaluate(`(() => {
    const actions = document.querySelector('[data-kit-act=scene-save]').getBoundingClientRect();
    return [...document.querySelectorAll('[data-unpick]')].every(el => el.getBoundingClientRect().top >= actions.bottom);
  })()`), "selected skills wrap below the scene actions");
  await visibleWidth();
  await capture("assignment");
  await page.click("[data-unpick]");
  assert.ok(await page.evaluate("document.activeElement.matches('[data-unpick]')"), "removing a skill focuses the remaining selection");
  assert.ok(Math.abs(await saveEdge() - initialEdge) <= 1);
  await page.click("[data-kit-act=scene-cancel]");
  await page.click(scene);
  assert.equal(await page.evaluate("document.querySelectorAll('[data-unpick]').length"), 0);
  await page.fill(search, "Iris review");
  await page.click(card);
  await page.click("[data-kit-act=scene-save]");
  await page.wait(`document.querySelector('${scene}')?.innerText.includes('Iris review notes')`);
  await go("/settings/scenes", scene);
  assert.ok(await page.evaluate(`document.querySelector('${scene}').innerText.includes('Iris review notes')`));
  await resize(1440);
  await go("/settings/kit", card);
  await page.fill(search, "Iris review notes");
  await page.click(card);
  await page.wait("!!document.querySelector('.kit-detail .mw-prose strong')");
  assert.ok(await page.evaluate("!!document.querySelector('.kit-associated strong')"));
  const alignedSkillRows = async () => {
    assert.ok(await page.evaluate(`(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const same = (...coords) => Math.max(...coords) - Math.min(...coords) <= 1;
      const title = box(".kit-detail h3"), mode = box(".skill-segments");
      const source = box("[data-sk-body]"), copy = box("[data-kit-act=skill-copy]");
      return same(title.left, box(".kit-skill-use > span").left, box(".kit-skill-body h4").left, box(".kit-associated > span").left)
        && same(mode.left, source.left) && same(mode.right, copy.right, box(".kit-associated strong").right)
        && same(source.top, copy.top) && source.right < copy.left && copy.right <= innerWidth;
    })()`), "skill labels and visible controls share the same edges without wrapping or clipping");
  };
  await resize(1024);
  await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }, { name: "prefers-reduced-motion", value: "reduce" }] });
  await page.evaluate("document.documentElement.removeAttribute('data-craft-still')");
  await page.click(grid);
  await page.click(card);
  assert.ok(await page.evaluate("!!document.querySelector('.kit-detail') && !document.querySelector('.kit-motion') && !document.getAnimations().some(a => a.id === 'kit-reading')"));
  await page.wait("!!document.querySelector('.kit-detail .mw-prose strong')");
  await capture("reading-dark");
  await visibleWidth();
  await alignedSkillRows();
  await resize(390);
  await alignedSkillRows();
  await capture("reading-dark-390");
  await page.command("Emulation.setEmulatedMedia", { features: [] });
  const filter = "[data-settings-nav-filter]";
  const openDirectory = async () => {
    await page.click(".kit-detail .settings-location button");
    await page.wait(`(() => {
      const nav = document.querySelector(".settings-navigation:popover-open");
      const active = nav?.querySelector('.settings-nav-body [aria-current=page]');
      if (!active) return false;
      const box = active.getBoundingClientRect();
      return box.height >= 44 && active.contains(document.elementFromPoint(box.left + 20, box.top + box.height / 2));
    })()`);
  };
  type ButtonBox = { top: number; left: number; right: number; width: number; height: number };
  await resize(790);
  assert.ok(await page.evaluate(`(() => {
    const back = document.querySelector('.kit-detail [data-list-up]');
    return !document.querySelector('${grid}').checkVisibility() && back.checkVisibility()
      && back.innerText.trim() === t.text('workbench.settings-skills.skills');
  })()`), "the compact reader names the destination even beside the settings sidebar");
  await capture("reading-790");
  for (const width of [720, 600, 390]) {
    await resize(width);
    await alignedSkillRows();
    assert.equal(await page.evaluate(`document.querySelector('${grid}').checkVisibility()`), false);
    assert.equal(await page.evaluate("document.querySelector('.kit-rail').checkVisibility()"), false);
    await capture("reading-" + width);
    await visibleWidth();
    for (const touch of [true, false]) {
      await page.command("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: 1 });
      await page.wait(`matchMedia('(pointer: coarse)').matches === ${touch}`);
      const row = await page.evaluate<{ hidden: boolean; title: number; back: ButtonBox; menu: ButtonBox }>(`({
        hidden: !document.querySelector('.settings-navigation').checkVisibility(),
        title: document.querySelector('.kit-detail h3').getBoundingClientRect().top,
        back: document.querySelector('.kit-detail [data-list-up]').getBoundingClientRect().toJSON(),
        menu: document.querySelector('.kit-detail .settings-location button').getBoundingClientRect().toJSON()
      })`);
      const context = `${width}px ${touch ? "touch" : "mouse"}: ${JSON.stringify(row)}`;
      assert.ok(row.hidden && row.back.right <= row.menu.left && Math.abs(row.back.top - row.menu.top) < 2 && row.title < 90,
        `back and directory share one row above the title at ${context}`);
      for (const target of [row.back, row.menu]) {
        if (touch) assert.ok(target.height >= 44 && target.width >= 44, context);
        else assert.equal(target.height, 28, context);
      }
    }
    if (width === 390) {
      await openDirectory();
      await capture("nav-menu");
      await page.fill(filter, "技能");
      await page.wait("document.querySelectorAll('.settings-nav-body > a:not([hidden])').length === 1");
      await capture("nav-search");
      await step("Escape");
      await page.wait("document.querySelector('.settings-navigation:popover-open') && !document.querySelector('.settings-nav-body > a[hidden]')");
      await step("Escape");
      await page.wait("!document.querySelector(':popover-open')");
      await openDirectory();
      await page.click(".kit-detail .mw-list-detail__trail");
      assert.ok(await page.evaluate(`!document.querySelector(':popover-open') && document.querySelector('.kit-detail h3').innerText === "Iris review notes"`));
    }
    await page.click("[data-kit-act=up]");
    await page.fill(search, "");
    await capture("wall-" + width);
    await visibleWidth();
    await page.fill(search, "Iris review notes");
    await page.click(card);
    await page.wait("!!document.querySelector('.kit-detail .mw-prose strong')");
  }
  await openDirectory();
  await resize(1440);
  await page.wait("!document.querySelector(':popover-open') && document.querySelector('.settings-navigation').checkVisibility()");
  assert.ok(await page.evaluate("[...document.querySelectorAll('.settings-location button')].every(button => !button.checkVisibility()) && !!document.querySelector('.kit-detail')"));
  await resize(390);
  await openDirectory();
  await page.command("Page.enable");
  await Promise.all([
    browser.event("Page.loadEventFired", (_, session) => session === page.sessionId),
    page.click(".settings-nav-body a[href^='/settings/library']"),
  ]);
  await page.wait("location.pathname === '/settings/library' && !!document.querySelector('.kit-library .kit-row')");
  await resize(1440);
  await page.click('[data-kit-category="prompt"]');
  await page.click(".kit-library .kit-row");
  await page.wait("!!document.querySelector('.kit-prompt-editor .mw-prose')?.innerText");
  await capture("library-prompt");
  const raw = ".kit-prompt-editor textarea", change = ".kit-prompt-editor [data-markdown-toggle]";
  assert.equal(await page.evaluate(`document.querySelector('${raw}').checkVisibility()`), false);
  await page.click(change);
  assert.ok(await page.evaluate(`document.querySelector('${raw}').value.length > 0`));
  assert.equal(await page.evaluate(`document.querySelector('${raw}').selectionStart`), 0);
  await page.fill(raw, "## Draft\n\n**Same text**");
  await page.click(change);
  await page.wait("document.querySelector('.kit-prompt-editor .mw-prose strong')?.textContent === 'Same text'");
  await page.click(change);
  assert.equal(await page.evaluate(`document.querySelector('${raw}').value`), "## Draft\n\n**Same text**");
  await page.click(grid);
  await page.wait("!!document.querySelector('dialog[data-page-dialog=confirm][open]')");
  await step("Escape");
  await page.wait("!document.querySelector('dialog[open]')");
  assert.equal(await page.evaluate(`document.querySelector('${raw}').value`), "## Draft\n\n**Same text**", "cancelling the return keeps the edited prompt");
  await go("/settings/prompts", ".kit-rows [data-prompt-open]");
  await capture("prompts");
  const prompt = await page.evaluate("document.querySelector('[data-prompt-open]').dataset.kitV");
  await step("1");
  // The preview first shows plain text while the shared Markdown parser loads.
  await page.wait("!!document.querySelector('.prompt-editor .mw-prose .prompt-passage span')");
  assert.equal(await page.evaluate("document.querySelector('.kit-rail [aria-current]').dataset.kitV"), prompt);
  assert.ok(await page.evaluate(`(() => {
    const preview = document.querySelector('.prompt-editor .mw-prose');
    const source = document.querySelector('.prompt-editor textarea').value.trim();
    return preview.textContent.trim() === source && preview.querySelector('.prompt-passage span')?.checkVisibility();
  })()`), "a long default prompt has reading breaks without losing or rewriting any words");
  await checkOverview("workbench.kit.overview-prompts");
  await capture("prompt-reading");
  await resize(390);
  await visibleWidth();
  await capture("prompt-reading-390");
  await resize(1440);
  await page.click("[data-prompt-edit]");
  assert.equal(await page.evaluate("document.querySelector('.prompt-editor textarea').scrollTop"), 0);
  await capture("prompt-editing");
  await page.fill(".prompt-editor textarea", "## Draft\n\n**Keep these words**");
  await page.evaluate("document.querySelector('.prompt-editor textarea').setSelectionRange(3, 8)");
  await page.click("[data-prompt-edit]");
  await page.click("[data-prompt-edit]");
  assert.deepEqual(await page.evaluate("((a) => [a.selectionStart, a.selectionEnd])(document.querySelector('.prompt-editor textarea'))"), [3, 8]);
  await page.click(".kit-rail button:nth-child(2)");
  assert.notEqual(await page.evaluate("document.querySelector('.kit-detail').dataset.key"), prompt);
  await page.click(".kit-rail button:first-child");
  await page.wait("document.querySelector('.prompt-editor .mw-prose strong')?.textContent === 'Keep these words'");
  await page.click("[data-prompt-edit]");
  assert.equal(await page.evaluate("document.querySelector('.prompt-editor textarea').value"), "## Draft\n\n**Keep these words**");
  await page.click(grid);
  assert.equal(await page.evaluate("document.activeElement.dataset.kitV"), prompt);

  // SDIR-09 The page follows the last name read. Editing a prompt and then moving elsewhere keeps its draft.
  await page.click("[data-prompt-filter=system]");
  await page.click(".kit-pager button:last-child");
  const later = await page.evaluate<string>("document.querySelector('[data-prompt-open]').dataset.kitV");
  assert.notEqual(later, prompt);
  await page.click("[data-prompt-open]");
  await step("Escape");
  assert.equal(await page.evaluate("document.activeElement.dataset.kitV"), later);
  await page.click(".kit-pager button:first-child");
  await page.click("[data-prompt-open]");
  await page.wait("document.querySelector('.prompt-editor .mw-prose strong')?.textContent === 'Keep these words'");
  await page.click(grid);
  await resize(390);
  await visibleWidth();
  await capture("prompts-narrow");

  await resize(1440);
  await go("/settings/tools", ".kit-row");
  await capture("tools");
  await page.click(".kit-row");
  await checkOverview("workbench.kit.overview-tools");
  await capture("tool-reading");
  const roles = ".kit-detail .kit-chips [data-kit-act=item]";
  assert.ok(await page.evaluate(`document.querySelector('${roles}').checkVisibility()
    && document.querySelector('.kit-detail').innerText.includes(t.text('workbench.characters.execution-read-only'))
    && !document.querySelector('#kit-export-menu-button').checkVisibility()`));
  await toggleDetails(".kit-supplement");
  assert.ok(await page.evaluate("document.querySelector('#kit-export-menu-button').checkVisibility()"));
  await capture("tool-expanded");
  await toggleDetails(".kit-supplement");
  const role = await page.evaluate(`document.querySelector('${roles}').innerText`);
  const tool = await page.evaluate<string>("document.querySelector('.kit-rail [aria-current] strong').textContent");
  await page.click(roles);
  assert.equal(await page.evaluate("document.querySelector('.kit-detail h3').innerText"), role);
  assert.ok((await page.evaluate<string>("document.querySelector('.kit-detail [data-list-up]').innerText")).includes(tool));
  assert.ok(await page.evaluate("document.querySelector('.kit-detail [data-up-entry]').checkVisibility()"));
  await capture("tool-role");
  const group = ".kit-role-links";
  await toggleDetails(group);
  assert.ok(await page.evaluate(`document.querySelector('${group} [data-kit-act=item]').checkVisibility()`));
  assert.ok(await page.evaluate(`(() => {
    const list = document.querySelector('${group}');
    const entries = list.querySelectorAll('[data-kit-act=item]');
    return entries.length === Number(list.querySelector("summary span").textContent)
      && entries[entries.length - 1].getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom;
  })()`), "the last linked prompt fits inside the expanded group");
  await capture("tool-role-prompts");
  await page.click("[data-kit-act=up]");
  assert.ok(await page.evaluate("!!document.querySelector('.kit-detail h3 code') && !document.querySelector('.kit-supplement').open"));
  await resize(390);
  await visibleWidth();
  await capture("tool-reading-390");
  await resize(1440);
  await page.click(roles);
  await page.click(grid);
  assert.equal(await page.evaluate("document.activeElement.querySelector('strong')?.textContent"), tool);
  await page.click(".kit-row");
  await step("Escape");
  assert.ok(await page.evaluate("document.activeElement.matches('.kit-row')"));
  const updated = new Map<string, string>();
  withConnectorConnections(site.home, store => {
    for (const displayName of ["设计资料室", "项目笔记"]) {
      const connectionId = randomUUID();
      const saved = store.saveProtocol({ connectionId, serviceId: "fixture", displayName, credentialRef: null, endpoint: "https://example.invalid/" + connectionId });
      updated.set(displayName, saved.updated_at.slice(0, 10));
    }
  });
  await go("/settings/mcp", ".kit-row");
  await page.wait("document.querySelectorAll('.kit-row').length >= 2");
  await capture("mcp");
  const target = await page.evaluate<number>(`[...document.querySelectorAll('.kit-row strong')].findIndex(title => title.textContent === "设计资料室")`);
  assert.ok(target >= 0);
  await page.click(`.kit-rows li:nth-child(${target + 1}) .kit-row`);
  await checkOverview("workbench.kit.overview-mcp");
  await capture("mcp-reading");
  await resize(390);
  await visibleWidth();
  await capture("mcp-reading-390");
  await resize(1440);
  await page.click(grid);
  assert.equal(await page.evaluate("document.activeElement.querySelector('strong')?.textContent"), "设计资料室");
  await page.click(`.kit-rows li:nth-child(${target + 1}) .kit-row`);
  // SDIR-04 A saved connection with no local tool list cannot tell us that the remote server has zero tools.
  const server = await page.evaluate<string>("document.querySelector('.kit-detail h3').textContent");
  const date = updated.get(server);
  assert.ok(date);
  const overview = await page.evaluate<string>("document.querySelector('.kit-detail').innerText");
  assert.ok(overview.includes(await page.evaluate<string>("t.text('workbench.kit.server-no-tools')")));
  assert.ok(!overview.includes(date) && !overview.includes(await page.evaluate<string>("t.text('workbench.kit.external-clients')")));
  assert.ok(await page.evaluate(`document.querySelector('.kit-detail a[href="/settings/connections"]')?.checkVisibility()
    && !document.querySelector('#kit-export-menu-button')?.checkVisibility()`));
  await toggleDetails(".kit-connection");
  await capture("mcp-details");
  const expanded = await page.evaluate<string>("document.querySelector('.kit-detail').innerText");
  assert.equal(expanded.split(server).length, 2, "the scope does not repeat the server name");
  assert.equal(expanded.split(date).length, 2, "the configuration date is shown once");
  await page.click("#kit-export-menu-button");
  await page.wait("document.querySelector('#kit-export-menu').matches(':popover-open')");
  await step("Escape");
  await page.wait("!document.querySelector('#kit-export-menu').matches(':popover-open')");
  await page.click(".kit-detail h3");
  await step(target === 0 ? "ArrowDown" : "ArrowUp");
  const second = await page.evaluate("document.querySelector('.kit-rail [aria-current] strong').textContent");
  assert.equal(await page.evaluate("document.querySelector('.kit-detail h3').textContent"), second);
  assert.notEqual(second, server);
  assert.ok(await page.evaluate("!document.querySelector('.kit-connection').open"));
  await step("Escape");
  assert.equal(await page.evaluate("document.activeElement.querySelector('strong').textContent"), second);
  await go("/settings/library", ".kit-library .kit-row");
  await capture("library");
  assert.equal(await page.evaluate("document.querySelectorAll('.kit-library .kit-row').length"), 8);
  await page.click('[data-kit-category="action"]');
  await page.click(".kit-pager button:last-child");
  const action = ".kit-row.capability-row";
  const href = await page.evaluate<string>(`document.querySelector('${action}').getAttribute('href')`);
  const nextHref = await page.evaluate<string>(`document.querySelectorAll('${action}')[1].getAttribute('href')`);
  await capture("actions");
  await page.evaluate("globalThis.libraryRoot = document.querySelector('.kit-library')");
  await page.command("Network.enable");
  await page.command("Network.setBlockedURLs", { urls: ["*/settings/library?*action=*"] });
  await page.click(action);
  await page.wait("!!document.querySelector('[data-action-content] button')");
  await page.command("Network.setBlockedURLs", { urls: [] });
  await page.click("[data-action-content] button");
  await page.wait("!!document.querySelector('.capability-detail .capability-contract')");
  const selected = ".capability-row[aria-current]";
  assert.equal(await page.evaluate(`document.querySelector('${selected}').getAttribute('href')`), href);
  assert.equal(await page.evaluate("location.pathname + location.search"), href);
  await page.click(".kit-rail [aria-current]");
  await step("ArrowDown");
  await page.wait(`document.querySelector('${selected}')?.matches(':focus') && !!document.querySelector('.capability-detail .capability-contract')`);
  assert.equal(await page.evaluate("location.pathname + location.search"), nextHref);
  assert.equal(await page.evaluate("document.querySelector('.capability-detail h3').textContent"), await page.evaluate(`document.querySelector('${selected} strong').textContent`));
  await step("Escape");
  assert.equal(await page.evaluate("document.activeElement.getAttribute('href')"), nextHref);
  assert.ok(await page.evaluate("globalThis.libraryRoot === document.querySelector('.kit-library') && !location.search && document.querySelector('[data-kit-category=action][aria-pressed=true]') !== null"));
  await go(href + "&version=1", ".kit-rail .capability-row[aria-current]");
  assert.ok(await page.evaluate(`document.querySelector('${selected}').checkVisibility()`));
  assert.ok(await page.evaluate("location.search.endsWith('&version=1') && !!document.querySelector('.capability-detail .capability-contract')"));
  await checkOverview("workbench.kit.overview-library");
  await capture("action");
  const technical = ".capability-detail section > .capability-contract";
  assert.ok(await page.evaluate(`document.querySelector('.capability-detail').innerText.includes(t.text('workbench.capabilities.required-permissions'))
    && !document.querySelector('${technical} code').checkVisibility()`));
  await toggleDetails(technical);
  assert.ok(await page.evaluate(`document.querySelector('${technical} code').checkVisibility()`));
  await toggleDetails(technical + " .capability-contract");
  assert.ok(await page.evaluate(`!!JSON.parse(document.querySelector('${technical} pre').innerText)`));
  await capture("action-expanded");
  await toggleDetails(technical);
  for (const width of [600, 390]) {
    await resize(width);
    assert.equal(await page.evaluate(`document.querySelector('${selected}').checkVisibility()`), false);
    assert.ok(await page.evaluate("document.querySelector('.kit-detail [data-list-up]').checkVisibility()"));
    await visibleWidth();
    await capture("action-" + width);
  }
  await page.click(".kit-detail [data-list-up]");
  await visibleWidth();
  assert.equal(await page.evaluate("document.activeElement.getAttribute('href')"), href);
  await capture("library-narrow");
  await resize(1440);
  await page.click("[data-kit-category=skill]");
  await page.fill(search, "Iris review");
  await Promise.all([
    browser.event("Page.loadEventFired", (_, session) => session === page.sessionId),
    page.click(".kit-toolbar [type=submit]"),
  ]);
  await page.wait("document.querySelectorAll('.kit-row').length === 2 && new URLSearchParams(location.search).get('q') === 'Iris review'");
  assert.equal(await page.evaluate("document.querySelector('[data-kit-category][aria-pressed=true]').dataset.kitCategory"), "skill");
  await page.click(".kit-row");
  await page.wait("document.querySelector('.kit-detail .mw-prose strong')?.textContent === 'Check'");
  await page.click(grid);
  assert.equal(await page.evaluate("document.querySelector('[data-kit-search]').value"), "Iris review");

  // SDIR-05 Clicking a mention moves focus back from the menu before attaching the skill.
  const field = "[data-assistant-composer] textarea", chip = ".assistant-context-strip .assistant-strip-chip";
  await go("/projects/personal/", field);
  await page.wait("document.readyState === 'complete' && document.querySelector('[data-bar-you]')?.checkVisibility()");
  const draft = "Review the report. ";
  await page.fill(field, draft);
  const pick = async (name: string) => {
    await page.command("Input.insertText", { text: "@" });
    await page.command("Input.insertText", { text: "Iris" });
    const row = `[...document.querySelectorAll('[data-composer-mention]')].find(el => el.textContent.includes(${JSON.stringify(name)}))`;
    await page.wait(`(${row})?.checkVisibility()`);
    assert.ok(await page.evaluate(`(() => {
      const attached = document.querySelector('${chip}');
      const menu = (${row}).closest('[data-compose-menu]');
      return !attached || menu.getBoundingClientRect().bottom <= attached.getBoundingClientRect().top;
    })()`), "the next mention menu leaves attached skills visible");
    const index = await page.evaluate<string>(`(${row}).dataset.composerMention`);
    await page.click(`[data-composer-mention="${index}"]`);
    assert.ok(await page.evaluate(`document.activeElement.matches('${field}') && document.activeElement.value === ${JSON.stringify(draft)}`));
  };
  const names = () => page.evaluate<string[]>(`[...document.querySelectorAll("${chip} .assistant-strip-label")].filter(el => el.checkVisibility()).map(el => el.textContent)`);
  await pick(skills[0]!.name);
  await resize(320);
  await pick(skills[1]!.name);
  // SDIR-13 The newest skill and its remove action must be visible without moving focus from the draft.
  await page.wait(`(() => {
    const last = document.querySelector('${chip}:last-child');
    const row = last.parentElement;
    const { left, right } = row.getBoundingClientRect();
    const item = last.getBoundingClientRect();
    return row.scrollWidth > row.clientWidth && item.left >= left - 1 && item.right <= right + 1;
  })()`);
  await resize(1440);
  await pick(skills[0]!.name);
  const added = await names();
  assert.equal(added.length, 2);
  for (const [i, skill] of skills.entries()) assert.ok(added[i]!.includes(skill.name));
  await page.click(chip + " .assistant-strip-act");
  assert.deepEqual(await names(), [added[1]]);

  // With a project, top-level navigation hands settings to the workbench's own directory.
  await resize(390);
  await go("/projects/personal/settings/kit", "[data-work-surface=project-settings] .kit-row");
  assert.equal(await page.evaluate("!!document.querySelector('.settings-location')"), false);
  // SDIR-04 Project settings share the toolbar across categories. Only skills have batch operations.
  const projectKit = "[data-work-surface=project-settings] [data-kit-settings]";
  const batch = projectKit + " .kit-tools [data-kit-act=batch]";
  const switchKind = (kind: string) => page.evaluate(`(() => {
    const select = document.querySelector('${projectKit} [data-kit-kind]');
    select.value = ${JSON.stringify(kind)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return select.value;
  })()`);
  await page.click(batch);
  await page.click(projectKit + " [data-kit-act=pick]");
  await page.wait(`!!document.querySelector('${projectKit} [data-kit-act=batch-export]:enabled')`);
  for (const kind of ["prompt", "role", "tool", "mcp"]) {
    assert.equal(await switchKind(kind), kind);
    assert.equal(await page.evaluate(`document.querySelector('${batch}').checkVisibility()`), false);
    assert.equal(await page.evaluate(`document.querySelector('${projectKit} .kit-loadout, ${projectKit} [data-kit-act=pick]')`), null);
  }
  await switchKind("skill");
  await page.click(batch);
  await page.wait(`!!document.querySelector('${projectKit} [data-kit-act=batch-export]:disabled')`);
  await page.click(projectKit + " .kit-loadout [data-kit-act=batch]");
  // SDIR-17 The project reader returns to the selected category, even though the page is called Skills.
  for (const [kind, key] of [["role", "workbench.kit.overview-roles"], ["prompt", "workbench.kit.overview-prompts"]] as const) {
    await resize(1440);
    await switchKind(kind);
    const row = projectKit + " .kit-row";
    const id = await page.evaluate(`document.querySelector('${row}').dataset.kitV`);
    await page.click(row);
    const overview = projectKit + " .kit-overview";
    const label = await page.evaluate(`t.text('${key}')`);
    assert.equal(await page.evaluate(`document.querySelector('${overview}').getAttribute('aria-label')`), label);
    const point = await page.evaluate<{ x: number; y: number }>(`(() => {
      const box = document.querySelector('${overview}').getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    })()`);
    await page.command("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    await page.wait(`document.querySelector('.craft-tip[data-shown]')?.textContent === t.text('${key}')`);
    await capture("project-" + kind);
    await resize(390);
    const back = projectKit + " [data-list-up]";
    assert.ok(await page.evaluate(`(() => {
      const button = document.querySelector('${back}');
      const name = document.querySelector('${projectKit} [data-kit-kind] option:checked').text;
      return button.checkVisibility() && button.innerText.trim() === name
        && button.getAttribute('aria-label') === t.text('workbench.kit.back-to-entry', { name });
    })()`), kind);
    if (kind === "role") await resize(1440);
    await page.click(kind === "role" ? overview : back);
    await page.wait(`document.activeElement.matches('${row}')`);
    assert.equal(await page.evaluate("document.activeElement.dataset.kitV"), id);
    assert.equal(await page.evaluate(`document.querySelector('${projectKit} [data-kit-kind]').value`), kind);
  }
  await switchKind("skill");
  await page.click("[data-directory-toggle]");
  await page.wait("document.querySelector('[data-directory-panel=project-settings] [data-settings-section=kit][aria-current=page]')?.checkVisibility()");
  await capture("nav-project");
  await page.click("[data-plugin-section=project-settings] [data-directory-open=settings]");
  await page.wait("document.querySelector('[data-work-surface=settings] [data-settings-panel=kit] .kit-row')?.checkVisibility()");
  await capture("nav-global");
  // SDIR-07 Return to the very same skill after an edit in another panel, without reloading the workbench.
  await resize(1440);
  const globalKit = "[data-work-surface=settings] [data-settings-panel=kit] ";
  const scenes = "[data-work-surface=settings] [data-settings-panel=scenes] ";
  const openSection = async (section: string) => {
    const row = `[data-directory-panel=settings] [data-settings-section=${section}]`;
    if (!await page.evaluate(`document.querySelector('${row}')?.checkVisibility()`)) await page.click("[data-directory-toggle]");
    await page.wait(`document.querySelector('${row}')?.checkVisibility()`);
    await page.click(row);
  };
  await page.fill(globalKit + search, "Iris review outline");
  await page.click(globalKit + card);
  await page.wait(`document.querySelector('${globalKit}.kit-detail .mw-prose h2')?.textContent === 'Outline'`);
  assert.equal(await page.evaluate(`!!document.querySelector('${globalKit}.kit-associated strong')`), false);
  await openSection("scenes");
  await page.wait(`document.querySelector('${scenes}${scene}')?.checkVisibility()`);
  await page.click(scenes + scene);
  await page.fill(scenes + search, "Iris review outline");
  await page.click(scenes + card);
  await page.click(scenes + "[data-kit-act=scene-save]");
  await page.wait(`document.querySelector('${scenes}${scene}')?.innerText.includes('Iris review outline')`);
  await openSection("kit");
  await page.wait(`document.querySelector('${globalKit}.kit-associated strong')?.checkVisibility()`);
  await page.wait(`document.querySelector('${globalKit}.kit-detail .mw-prose h2')?.textContent === 'Outline'`);
  assert.equal(await page.evaluate(`document.querySelector('${globalKit}${search}').value`), "Iris review outline");
});
