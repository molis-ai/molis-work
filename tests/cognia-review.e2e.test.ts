import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addProjectPlugin, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import test from "node:test";
import { COGNIA_PLUGIN_ID, type Draft, type Material } from "@molis-ai/molis-work-plugin-cognia";
import { seedBoard } from "./fixtures/goal-application.js";
import { organizedCard } from "./fixtures/knowledge-organize.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { assertNumberContrast } from "./fixtures/skin-contrast.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

test("Cognia keeps a failed ask with the model's whole reply, and marks an unsupported citation during review and after adoption without making it a link", { timeout: 90_000 }, async t => {
  const invalid = '選材失败「原答」、source  list\n<em>保留原文</em> & {title}。\n' + "word".repeat(70);
  const answer = { title: "Library review", body: "A claim with no source [S1]", cited: [] };
  const browser = await openGoalBrowser(t, "user", seedBoard, async (_data, options) => {
    if (options?.structured?.name === "knowledge_card") return organizedCard;
    if (options?.structured?.name === "cognia_pick") return invalid;
    assert.equal(options?.structured?.name, "cognia_answer");
    return JSON.stringify(answer);
  }, undefined, undefined, { projectPlugins: ["cognia"], requireChrome: true });
  assert.ok(browser, "A dedicated Chrome is required");
  const { origin, projectId, web, navigate, command, sessionId } = browser;
  assert.ok(projectId);
  const path = `/projects/${projectId}/api/plugins/${COGNIA_PLUGIN_ID}/library`;
  const { material } = await web.post<{ material: Material }>(path + "/materials", { title: "Original", body: "A source." });
  const { click, evaluate, waitFor, frameCommand } = await pluginFrameBrowser(t, browser, COGNIA_PLUGIN_ID);
  const search = "[data-cognia-search]", failed = "[data-cognia-asks] .cognia-running";
  const open = async (locale: string, width: number) => {
    await browser.setViewport(width, 900);
    const page = encodeURIComponent(`/projects/${projectId}/?openPlugin=${COGNIA_PLUGIN_ID}`);
    await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=${locale}&next=${page}` }, sessionId));
    await browser.surfaceReady(COGNIA_PLUGIN_ID);
    await waitFor("document.querySelector('[data-cognia-select]')");
    const pack = new URL(`../plugins/native/cognia/locales/${locale}.json`, import.meta.url);
    const words = JSON.parse(readFileSync(pack, "utf8")).messages;
    assert.equal(await evaluate(`document.querySelector('${search}').placeholder`), words["cognia.search.placeholder"]);
    const question = "What does the source say?  保留问题";
    const before = (await web.get<{ drafts: Draft[] }>(path)).drafts;
    await click(search);
    await frameCommand("Input.insertText", { text: question });
    await waitFor("document.querySelector('[data-cognia-scope]')?.checkVisibility()");
    assert.ok(await evaluate(`(note => note.innerText.includes(${JSON.stringify(words["cognia.ask.hint"])}) && note.scrollWidth <= note.clientWidth)(document.querySelector('[data-cognia-scope]'))`));
    await click("[data-cognia-action=query]");
    assert.equal(await evaluate(`document.querySelector('${search}').value`), "", "the box is free for the next search at once");
    await waitFor(`document.querySelector('${failed} [data-cognia-ask-why]')?.checkVisibility()`, 20_000);
    for (const theme of ["light", "dark"]) {
      await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, sessionId);
      await waitFor("document.documentElement.dataset.resolvedTheme === " + JSON.stringify(theme));
      const where = locale + " / " + theme;
      assert.equal(await evaluate(`document.querySelector('${failed} strong').textContent`), question, where + ": the question stays as it was written");
      assert.ok((await evaluate<string>(`document.querySelector('${failed} [data-cognia-ask-why]').innerText`)).startsWith(words["cognia.ai.invalid-selection"]), where + ": localized refusal");
      assert.equal(await evaluate(`document.querySelector('${failed} [data-cognia-ask-reply]').textContent`), invalid, where + ": exact plain-text reply");
      assert.ok(await evaluate(`(reply => reply.scrollWidth <= reply.clientWidth)(document.querySelector('${failed} [data-cognia-ask-reply]'))`), where + ": a long reply wraps");
      if (process.env.BL_SCREENSHOT_DIR) {
        await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
        const shot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
        await writeFile(join(process.env.BL_SCREENSHOT_DIR, `cognia-${locale}-${theme}.png`), Buffer.from(shot.data, "base64"));
      }
    }
    assert.deepEqual((await web.get<{ drafts: Draft[] }>(path)).drafts, before);
    const next = "新的问题  文本";
    await click(search);
    await frameCommand("Input.insertText", { text: next });
    await click(`${failed} [data-cognia-ask-reword]`);
    assert.deepEqual(await evaluate(`[document.querySelector('${search}').value, document.querySelector('${failed} strong').textContent]`),
      [next, question], "rewording must not overwrite another question");
    await frameCommand("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await waitFor(`document.querySelector('${search}').value === ''`);
    await click(`${failed} [data-cognia-ask-reword]`);
    await waitFor(`document.activeElement?.matches('${search}')`);
    assert.equal(await evaluate(`document.querySelector('${search}').value`), question, "rewording starts from the very same words");
    await frameCommand("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await waitFor(`document.querySelector('${search}').value === '' && document.querySelector('[data-cognia-id="${material.id}"]')`);
    return words["cognia.draft.uncited-note"] as string;
  };
  const reading = "[data-cognia-reading]";
  const check = async (label: string) => {
    await waitFor(`document.querySelector('${reading}')?.innerText.includes(${JSON.stringify(answer.body)})`);
    const text = await evaluate<string>(`document.querySelector('${reading}').innerText`);
    assert.ok(text.includes(label), text);
    assert.equal(await evaluate(`document.querySelectorAll('${reading} [data-cognia-action=reference]').length`), 0);
  };
  const label = await open("zh", 1440);
  await click(`[data-cognia-select="${material.id}"]`);
  await click("[data-selection-bar] [data-cognia-action=synthesize]");
  await waitFor("document.activeElement?.matches('[data-cognia-synthesis] textarea')");
  await click("[data-cognia-synthesis] [type=submit]");
  await waitFor("document.querySelector('[data-cognia-drafts] [data-cognia-action=draft][data-fresh]')", 20_000);
  assert.equal((await web.get<{ items: Material[] }>(path)).items.length, 1, "a draft is not in the library");
  await click("[data-cognia-action=draft]");
  await check(label);
  await click("[data-cognia-action=back]");
  await waitFor("document.querySelector('[data-cognia-action=draft]')?.checkVisibility()");
  await click("[data-cognia-action=draft]");
  await check(label);
  await click("[data-cognia-action=save-draft]");
  await waitFor("document.querySelector('[data-cognia-action=edit-material]')?.checkVisibility()");
  await check(label);
  const [saved] = (await web.get<{ drafts: Draft[] }>(path)).drafts;
  assert.ok(saved?.saved_id && saved.uncited);
  await click("[data-cognia-action=back]");
  await waitFor(`document.querySelector('[data-cognia-id="${saved.saved_id}"]')?.checkVisibility()`);
  assert.equal(await evaluate("document.querySelector('[data-cognia-action=draft]')"), null, "a saved draft is not waiting any more");
  for (const [locale, width] of [["en", 390], ["ja", 1024]] as const) {
    const translated = await open(locale, width);
    await click(`[data-cognia-id="${saved.saved_id}"]`);
    await check(translated);
  }
});

test("an ask runs beside the list, stops the model when stopped, and answers as a draft whose numbers open the cited versions", { timeout: 90_000 }, async t => {
  const signals: AbortSignal[] = [], gate: { open?: () => void } = {};
  let hold = true;
  const browser = await openGoalBrowser(t, "user", seedBoard, async (_data, options) => {
    if (options?.structured?.name === "knowledge_card") return organizedCard;
    if (options?.structured?.name === "cognia_pick") {
      if (hold) {
        const signal = (options as { signal?: AbortSignal }).signal;
        if (signal) signals.push(signal);
        await new Promise<void>((resolve, reject) => { gate.open = resolve; signal?.addEventListener("abort", () => reject(signal.reason), { once: true }); });
      }
      return JSON.stringify({ labels: ["M1"] });
    }
    return JSON.stringify({ title: "Width", body: "At least 1.4 metres [S1].", cited: ["S1"] });
  }, undefined, undefined, { projectPlugins: ["cognia"], requireChrome: true });
  assert.ok(browser, "A dedicated Chrome is required");
  const path = `/projects/${browser.projectId}/api/plugins/${COGNIA_PLUGIN_ID}/library`;
  const { material } = await browser.web.post<{ material: Material }>(path + "/materials", { title: "Fire rules", body: "The exit is 1.4 metres wide." });
  await browser.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, browser.sessionId);
  await browser.setViewport(1440, 900);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${COGNIA_PLUGIN_ID}` }, browser.sessionId));
  await browser.surfaceReady(COGNIA_PLUGIN_ID);
  const { click, evaluate, waitFor, frameCommand } = await pluginFrameBrowser(t, browser, COGNIA_PLUGIN_ID);
  const search = "[data-cognia-search]", row = `[data-cognia-id="${material.id}"]`;
  const ask = async (question: string) => {
    await waitFor(`document.querySelector('${row}')?.checkVisibility()`);
    await click(search);
    await frameCommand("Input.insertText", { text: question });
    // ⌘↵ asks the words in the box; plain Enter goes to the list.
    for (const type of ["rawKeyDown", "keyUp"]) await frameCommand("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 4 });
    await waitFor("document.querySelector('[data-cognia-ask-stop]')?.checkVisibility()");
  };
  await ask("How wide?");
  assert.equal(await evaluate(`document.querySelector('${row}').checkVisibility()`), true, "the library is there to use while the model looks");
  for (let tries = 0; !gate.open && tries < 200; tries++) await new Promise(resolve => setTimeout(resolve, 25));
  assert.ok(gate.open, "the model was asked");
  await click("[data-cognia-ask-stop]");
  await waitFor("!document.querySelector('[data-cognia-ask-stop]')");
  assert.deepEqual(await evaluate(`[document.querySelector('${search}').value, document.activeElement.matches('${search}')]`), ["How wide?", true], "a stopped question is back where it was asked");
  await frameCommand("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  for (let tries = 0; !signals[0]?.aborted && tries < 200; tries++) await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(signals[0]?.aborted, true, "stopping reaches the model call under way");
  assert.deepEqual((await browser.web.get<{ drafts: Draft[] }>(path)).drafts, []);

  hold = false;
  await ask("How wide is it?").catch(error => { if (!String(error).includes("ask-stop")) throw error; });
  await waitFor("document.querySelector('[data-cognia-action=draft]')?.checkVisibility()", 20_000);
  await click("[data-cognia-action=draft]");
  const cite = ".cognia-body [data-cite='1']";
  await waitFor(`document.querySelector("${cite}")?.checkVisibility()`);
  assert.equal(await evaluate(`document.querySelector("${cite}").dataset.revision`), "1");
  await evaluate(`document.querySelector("${cite}").focus()`, undefined, "person");
  const source = ".cognia-beside[data-cite='1'][data-lit] > b";
  await waitFor(`document.querySelector("${cite}[data-lit]")?.textContent === "1" && document.querySelector("${source}")?.textContent === "1"`);
  await assertNumberContrast(evaluate, browser.origin, cite + "[data-lit]", source);
  await click(cite);
  const source = "#cognia-proof [data-cognia-action=reference]";
  await waitFor(`document.querySelector("${source}")?.checkVisibility()`);
  assert.ok((await evaluate<string>("document.querySelector('#cognia-proof blockquote').innerText")).includes("1.4 metres"));
  assert.ok(await evaluate(`document.querySelector("${cite}").checkVisibility()`), "the reviewed draft stays visible alongside the quote");
  await click(source);
  await waitFor("document.querySelector('[data-cognia-action=edit-material]').checkVisibility()");
  // The library moves on while the cited version is read: that version stays, and says there is a newer one.
  await browser.web.post(`${path}/materials/${material.id}/update`, { title: "Fire rules", body: "The exit is 1.6 metres wide.", domain_id: null });
  await waitFor("document.querySelector('[data-cognia-action=current]')?.checkVisibility()");
  assert.ok((await evaluate<string>("document.querySelector('[data-cognia-reading]').innerText")).includes("1.4 metres"), "the cited version is the one read");
  assert.equal(await evaluate("document.querySelector('[data-cognia-action=edit-material]').checkVisibility()"), false);
  await click("[data-cognia-action=current]");
  await waitFor("document.querySelector('[data-cognia-reading]').innerText.includes('1.6 metres')");
  await click("[data-cognia-action=back]");
  await waitFor(`document.querySelector("${cite}")?.checkVisibility()`);
  // Throwing a draft away cannot be undone, so it is asked first, as a danger.
  await click("[data-cognia-bar=draft] summary");
  await click("[data-cognia-action=delete-draft]");
  const discard = "[...document.querySelectorAll('dialog[open] button')].find(button => button.textContent.trim() === '丢弃草稿')";
  await waitFor(`Boolean(${discard})`);
  assert.match(await evaluate<string>(`${discard}.className`), /danger/);
  await evaluate(`${discard}.click()`);
  await waitFor(`document.querySelector('${row}')?.checkVisibility() && !document.querySelector('[data-cognia-action=draft]')`);
  assert.deepEqual((await browser.web.get<{ drafts: Draft[] }>(path)).drafts, []);
});

test("RAC-43 and directory_preview@3: the mounted library previews the chosen root, leaves the project and reopens", { timeout: 90_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "cognia-source-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "review.md"), "# Review\nA single note in the chosen directory.");
  let picks = 0;
  const browser = await openGoalBrowser(t, "user", seedBoard, undefined, undefined, undefined, {
    projectPlugins: ["cognia"],
    requireChrome: true,
    chooseDirectory: async () => { picks++; return { status: "picked", path: root }; },
  });
  assert.ok(browser, "A dedicated Chrome is required");
  const { origin, projectId, web, navigate, command, sessionId } = browser;
  assert.ok(projectId);
  await browser.setViewport(1440, 900);
  const open = (plugin: boolean) => navigate(() => command("Page.navigate", {
    url: origin + "/projects/" + projectId + "/" + (plugin ? "?openPlugin=" + COGNIA_PLUGIN_ID : ""),
  }, sessionId));
  const library = async () => {
    await open(true);
    await browser.surfaceReady(COGNIA_PLUGIN_ID);
    const frame = await pluginFrameBrowser(t, browser, COGNIA_PLUGIN_ID);
    await frame.waitFor("document.querySelector('[data-cognia=workbench] [data-cognia-workspace]')");
    assert.equal(await frame.evaluate("document.querySelectorAll('[data-cognia=workbench]').length"), 1);
    await frame.click("#cognia-page-more-button");
    await frame.click(".mw-menu__item[data-cognia-action=import]");
    await frame.waitFor("document.querySelector('[data-cognia-dialog]')?.open");
    return frame;
  };
  const frame = await library();
  await frame.click("[data-cognia-action=choose-folder]");
  await frame.waitFor("document.querySelector('[data-cognia-dialog-content]')?.textContent.includes('review.md')");
  const shown = await frame.evaluate<string>("document.querySelector('[data-cognia-dialog]').textContent");
  assert.ok(shown.includes(root), shown);
  for (const width of [1440, 390]) {
    await browser.setViewport(width, 900);
    await frame.waitFor(`(() => {
      const note = document.querySelector('[data-cognia-dialog] .mw-form__header p');
      const role = document.querySelector('.cognia-files li em');
      return note?.checkVisibility() && note.scrollWidth <= note.clientWidth && note.textContent.includes('Markdown')
        && note.textContent.includes(globalThis.t.text('cognia.domain.unfiled')) && role?.checkVisibility()
        && role.textContent.includes(globalThis.t.text('cognia.role.material'));
    })()`);
  }
  await browser.setViewport(1440, 900);
  assert.equal(picks, 1);
  const list = `/projects/${projectId}/api/plugins/${COGNIA_PLUGIN_ID}/library`;
  assert.deepEqual((await web.get<{ items: Material[] }>(list)).items, [], "looking at a folder brings nothing in");
  const expected_revision = await projectPluginRevision(web, projectId);
  await web.delete("/api/settings/projects/" + projectId + "/plugins", { plugin_id: COGNIA_PLUGIN_ID, expected_revision });
  await open(false);
  assert.equal(await browser.evaluate(`document.querySelector('[data-plugin-client="${COGNIA_PLUGIN_ID}"]')`), null);
  await addProjectPlugin(web, projectId, COGNIA_PLUGIN_ID);
  await library();
  assert.equal(picks, 1, "reopening does not reuse or request a directory grant");
});

test("Cognia import preview in two windows shows the source that was created before the second confirmation", { timeout: 120_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "cognia-windows-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "index.md"), "# Index\nBody");
  let picks = 0;
  const browser = await openGoalBrowser(t, "user", seedBoard, undefined, undefined, undefined, {
    projectPlugins: ["cognia"], requireChrome: true,
    chooseDirectory: async () => { picks++; return { status: "picked", path: root }; },
  });
  assert.ok(browser);
  const url = browser.origin + "/projects/" + browser.projectId + "/?openPlugin=" + COGNIA_PLUGIN_ID;
  const path = "/projects/" + browser.projectId + "/api/plugins/" + COGNIA_PLUGIN_ID + "/library";
  const read = () => browser.web.get<{ items: Material[] }>(path);
  await browser.setViewport(1440, 900);
  await browser.navigate(() => browser.command("Page.navigate", { url }, browser.sessionId));
  await browser.surfaceReady(COGNIA_PLUGIN_ID);
  const first = await pluginFrameBrowser(t, browser, COGNIA_PLUGIN_ID);
  const choose = "[data-cognia-action=choose-folder]", confirm = "[data-cognia-action=import-commit]";
  await first.click("[data-cognia-action=import]");
  await first.click("[data-cognia-dialog] details summary");
  await first.click("[data-cognia-dialog] .mw-check-row");
  await first.click(choose);
  await first.waitFor("document.querySelector('.cognia-files li em')?.textContent.includes(globalThis.t.text('cognia.role.index'))");

  const { targetId } = await browser.command<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
  t.after(() => browser.command("Target.closeTarget", { targetId }).catch(() => undefined));
  const other = await browser.openPage(targetId);
  await other.viewport(1440, 900);
  const second = await pluginFrameBrowser(t, { ...browser, sessionId: other.sessionId, evaluate: <T>(expression: string) => other.evaluate<T>(expression) }, COGNIA_PLUGIN_ID);
  await other.command("Page.navigate", { url });
  await second.clientReady(30_000);
  await second.click("[data-cognia-action=import]");
  await second.click(choose);
  await second.waitFor("document.querySelector('.cognia-files li em')?.textContent.includes(globalThis.t.text('cognia.role.material'))");
  await second.click(confirm);
  await second.waitFor("document.querySelector('[data-cognia-action=see-source]')?.checkVisibility()");
  const saved = await read();
  assert.deepEqual(saved.items.map(item => [item.role, item.revision]), [["material", 1]]);

  await browser.command("Page.bringToFront", {}, browser.sessionId);
  await first.click(confirm);
  await first.waitFor("document.querySelector('[data-cognia-error]')?.textContent.includes(globalThis.t.text('cognia.error.preview-source-changed'))");
  assert.equal(await first.evaluate("document.querySelector('[name=wiki]')?.checked"), true);
  assert.equal(picks, 2);
  await first.click(choose);
  await first.waitFor("document.querySelector('.cognia-files li[data-status=unchanged] em')?.textContent.includes(globalThis.t.text('cognia.role.material'))");
  assert.equal(await first.evaluate("document.querySelector('[data-cognia-action=import-commit]')"), null);
  assert.equal(picks, 3);
  assert.deepEqual((await read()).items, saved.items);
});

test("a folder dropped on the page is looked at before it comes in, one of the same name asks whether it is the same, and the library's domains and sources are kept in one place", { timeout: 90_000 }, async t => {
  const place = await realpath(await mkdtemp(join(tmpdir(), "cognia-drop-"))), folder = join(place, "Field notes");
  t.after(() => rm(place, { recursive: true, force: true }));
  await mkdir(join(folder, "rules"), { recursive: true });
  await mkdir(join(folder, ".git"), { recursive: true });
  await writeFile(join(folder, "rules", "exit.md"), "# Exit\nKeep 1.4 metres free.");
  await writeFile(join(folder, "table.xls"), "x");
  await writeFile(join(folder, ".git", "config"), "x");
  const browser = await openGoalBrowser(t, "user", seedBoard, undefined, undefined, undefined, { projectPlugins: ["cognia"], requireChrome: true });
  assert.ok(browser, "A dedicated Chrome is required");
  type Library = { items: Material[]; domains: { id: string; name: string }[]; sources: { id: string; name: string }[] };
  const path = `/projects/${browser.projectId}/api/plugins/${COGNIA_PLUGIN_ID}/library`, library = () => browser.web.get<Library>(path);
  await browser.setViewport(1440, 900);
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${COGNIA_PLUGIN_ID}` }, browser.sessionId));
  await browser.surfaceReady(COGNIA_PLUGIN_ID);
  const { click, evaluate, waitFor, frameCommand, point } = await pluginFrameBrowser(t, browser, COGNIA_PLUGIN_ID);
  await waitFor("document.querySelector('[data-cognia-empty] .mw-empty')?.checkVisibility()");
  const drop = async () => {
    const at = await point("[data-cognia=directory]");
    for (const type of ["dragEnter", "dragOver", "drop"]) {
      await browser.command("Input.dispatchDragEvent", { type, ...at, data: { items: [], files: [folder], dragOperationsMask: 1 } }, browser.sessionId);
      if (type === "dragOver") await waitFor("document.querySelector('[data-cognia=workbench]').hasAttribute('data-dropping')");
    }
    await waitFor("document.querySelector('.cognia-files')?.checkVisibility()");
    assert.equal(await evaluate("document.querySelector('[data-cognia=workbench]').hasAttribute('data-dropping')"), false);
  };
  const files = "[...document.querySelectorAll('.cognia-files li')].map(row => [row.querySelector('span').textContent, row.dataset.status])";
  const destination = "document.querySelector('[data-cognia-dialog] .mw-form__header p')?.innerText";
  await drop();
  const newSource = await evaluate<string>(destination);
  assert.ok(newSource?.includes("Markdown"));
  assert.deepEqual(await evaluate(files), [["rules/exit.md", "new"], [".git", "skipped"], ["table.xls", "skipped"]]);
  assert.equal(await evaluate("document.querySelector('.cognia-same')"), null);
  assert.deepEqual((await library()).items, [], "looking at a folder brings nothing in");
  await click("[data-cognia-action=import-commit]");
  await waitFor("document.querySelector('[data-cognia-action=see-source]')?.checkVisibility()");
  await click("[data-cognia-action=see-source]");
  await waitFor("document.querySelectorAll('[data-cognia-id]').length === 1 && !document.querySelector('[data-cognia-dialog]').open");
  assert.equal(await evaluate("document.querySelector('.cognia-origin').textContent"), "Field notes › rules");

  await writeFile(join(folder, "rules", "exit.md"), "# Exit\nKeep 1.6 metres free.");
  await drop();
  assert.deepEqual(await evaluate(`[document.querySelector('[data-cognia-action=import-as][aria-pressed=true]').dataset.update, ${files}[0]]`), ["true", ["rules/exit.md", "update"]]);
  const existing = await evaluate<string>(destination);
  assert.ok(existing?.includes("Markdown") && existing !== newSource);
  await click("[data-cognia-action=import-as][data-update=false]");
  await waitFor("document.querySelector('.cognia-files li')?.dataset.status === 'new'");
  assert.equal(await evaluate(destination), newSource);
  await click("[data-cognia-action=import-as][data-update=true]");
  await waitFor("document.querySelector('.cognia-files li')?.dataset.status === 'update'");
  assert.equal(await evaluate(destination), existing);
  // Closing the dialog once the folder is on its way in neither takes it back nor brings the dialog up again: a message says it came.
  await evaluate(`{
    const request = window.molisWorkRequest;
    window.importCalls = [];
    window.molisWorkRequest = Object.assign(async (url, init) => {
      const call = /\\/import\\/(\\w+)$/.exec(String(url))?.[1];
      if (!call) return request(url, init);
      window.importCalls.push(call);
      if (call === "commit") await new Promise(resolve => window.releaseImport = resolve);
      return request(url, init);
    }, request);
  }`);
  await click("[data-cognia-action=import-commit]");
  await waitFor("typeof window.releaseImport === 'function'");
  await click("[data-cognia-dialog] [data-cognia-action=close]");
  await evaluate("window.releaseImport()");
  for (let tries = 0; (await library()).items[0]?.revision !== 2 && tries < 100; tries++) await new Promise(resolve => setTimeout(resolve, 50));
  const { items } = await library();
  assert.deepEqual(items.map(item => item.revision), [2]);
  await click("[data-cognia-action=manage]");
  assert.deepEqual(await evaluate("[window.importCalls, Boolean(document.querySelector('[data-cognia-action=see-source]'))]"), [["commit"], false]);
  await click("[data-cognia-dialog] [data-cognia-action=close]");

  await click("[data-cognia-action=manage]");
  const enter = async () => { for (const type of ["rawKeyDown", "keyUp"]) await frameCommand("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }); };
  await click("[data-cognia-new-domain]");
  await frameCommand("Input.insertText", { text: "Rules" });
  await enter();
  await enter();
  await waitFor("document.querySelector('[data-cognia-rename=domains]')?.value === 'Rules' && document.activeElement?.matches('[data-cognia-new-domain]')");
  await click("[data-cognia-rename=domains]");
  await evaluate("document.querySelector('[data-cognia-rename=domains]').select()");
  const newName = "House rules\n冬季";
  await frameCommand("Input.insertText", { text: newName });
  await enter();
  await waitFor(`document.querySelector('[data-cognia-rename=domains]')?.dataset.name === ${JSON.stringify(newName)}`);
  assert.deepEqual((await library()).domains.map(domain => domain.name), [newName]);
  const answer = async (label: string) => {
    const button = `[...document.querySelectorAll('dialog[open] button')].find(item => item.textContent.trim() === ${JSON.stringify(label)})`;
    await waitFor(`Boolean(${button})`);
    await evaluate(`${button}.click()`);
  };
  await click("[data-cognia-action=delete-source]");
  await answer("删除来源");
  await waitFor("!document.querySelector('[data-cognia-rename=sources]')");
  const left = await library();
  assert.deepEqual([left.items, left.sources.filter(source => source.name === "Field notes")], [[], []]);
  await click("[data-cognia-dialog] [data-cognia-action=close]");
  await waitFor("document.querySelector('[data-cognia-action=manage]')?.checkVisibility()");
  await click("[data-cognia-action=manage]");
  assert.equal(await evaluate("document.querySelector('[data-cognia-rename=domains]').value"), newName);
  await click("[data-cognia-action=delete-domain]");
  await answer("删除领域");
  await waitFor("!document.querySelector('[data-cognia-rename=domains]')");
  assert.deepEqual((await library()).domains, []);
});

test("124-6 a conclusion whose cited text changed waits above the list, shows what changed, and becomes its next version when the person keeps the new answer", { timeout: 90_000 }, async t => {
  let answer = { title: "120 seats", body: "The terrace holds 120 people [S1].", cited: ["S1"] };
  const browser = await openGoalBrowser(t, "user", seedBoard, async (_data, options) => options?.structured?.name === "knowledge_card" ? organizedCard : JSON.stringify(answer),
    undefined, undefined, { projectPlugins: ["cognia"], requireChrome: true });
  assert.ok(browser, "A dedicated Chrome is required");
  const { web, projectId } = browser, path = `/projects/${projectId}/api/plugins/${COGNIA_PLUGIN_ID}/library`;
  const { material } = await web.post<{ material: Material }>(path + "/materials", { title: "Venue", body: "The terrace holds 120 people." });
  const { draft } = await web.post<{ draft: Draft }>(path + "/ai", { mode: "synthesize", material_ids: [material.id] });
  const { material: conclusion } = await web.post<{ material: Material }>(`${path}/drafts/${draft.id}/save`, {});
  const change = (title: string, body: string, expected_revision: number) => web.post<{ material: Material }>(`${path}/materials/${material.id}/update`, { title, body, expected_revision });
  const { material: renamed } = await change("Venue notes", "The terrace holds 120 people.", material.revision);
  await browser.setViewport(1440, 900);
  const { click, evaluate, waitFor } = await pluginFrameBrowser(t, browser, COGNIA_PLUGIN_ID);
  const open = async () => {
    await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${COGNIA_PLUGIN_ID}` }, browser.sessionId));
    await browser.surfaceReady(COGNIA_PLUGIN_ID);
    await waitFor(`document.querySelector('[data-cognia-id="${conclusion.id}"]')?.checkVisibility()`);
  };
  const rows = "[data-cognia-rechecks] [data-cognia-recheck]";
  await open();
  assert.equal(await evaluate(`document.querySelectorAll('${rows}').length`), 0, "another title is not another text");

  await change("Venue notes", "The terrace holds 100 people.", renamed.revision);
  await open();
  await waitFor(`document.querySelector('${rows}')?.checkVisibility()`);
  const usage = (selector: string) => evaluate<boolean>(`(() => {
    const button = document.querySelector('${selector} [data-cognia-action=recheck]');
    const text = document.getElementById(button.getAttribute('aria-describedby'));
    return text?.checkVisibility() && text.innerText === globalThis.t.text('cognia.recheck.usage') && text.scrollWidth <= text.clientWidth;
  })()`);
  assert.ok(await usage(rows));
  await click(`${rows} [data-cognia-action=see-change]`);
  await waitFor(`document.querySelector('${rows} [data-cognia-changes] ins')?.checkVisibility()`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('${rows} [data-cognia-changes] mark')].map(mark => mark.textContent)`), ["120", "100"]);

  await click(`${rows} [data-cognia-action=link]`);
  const here = "[data-cognia-recheck-here]";
  await waitFor(`document.querySelector('${here} [data-cognia-action=recheck]')?.checkVisibility()`);
  assert.ok(await usage(here));
  answer = { title: "100 seats", body: "The terrace holds 100 people [S1].", cited: ["S1"] };
  await click(`${here} [data-cognia-action=recheck]`);
  await waitFor(`document.querySelector('${here} [data-cognia-action=draft]')?.checkVisibility()`, 20_000);
  assert.equal(await evaluate(`document.querySelector('${here}').innerText.includes(globalThis.t.text('cognia.recheck.usage'))`), false);
  assert.ok(await evaluate<boolean>("document.querySelector('[data-cognia-reading]').innerText.includes('holds 120 people')"), "the conclusion is as it was until the person keeps the answer");
  await click(`${here} [data-cognia-action=draft]`);
  await waitFor("document.querySelector('[data-cognia-reading]').innerText.includes('holds 100 people')");
  await click("[data-cognia-action=save-draft]");
  await waitFor("document.querySelector('[data-cognia-action=edit-material]')?.checkVisibility()");
  // The saved material opens before the library reload updates both sets of reminders.
  await waitFor(`document.querySelector('${here}') && !document.querySelector('${rows}') && !document.querySelector('${here} [data-cognia-recheck]')`);
  assert.equal(await evaluate(`document.querySelectorAll('${rows}').length`), 0);
  assert.equal(await evaluate(`document.querySelectorAll('${here} [data-cognia-recheck]').length`), 0, "nothing is left to look at again");
  const kept = (await web.get<{ items: Material[] }>(path)).items;
  assert.deepEqual(kept.map(item => item.id).sort(), [material.id, conclusion.id].sort(), "no second conclusion");
  assert.deepEqual([kept.find(item => item.id === conclusion.id)?.title, kept.find(item => item.id === conclusion.id)?.revision], ["100 seats", conclusion.revision + 1]);
  assert.equal((await web.get<{ material: Material }>(`${path}/materials/${conclusion.id}?revision=${conclusion.revision}`)).material.title, "120 seats", "the version before is kept");

  // An answer that cites nothing ends the reminders once it is kept, so it says that before the person keeps it.
  await change("Venue notes", "The terrace holds 90 people.", renamed.revision + 1);
  answer = { title: "90 seats", body: "The terrace holds 90 people.", cited: [] };
  await web.post(path + "/ai", { mode: "synthesize", replaces: conclusion.id });
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${COGNIA_PLUGIN_ID}` }, browser.sessionId));
  await browser.surfaceReady(COGNIA_PLUGIN_ID);
  const draftButton = "[...document.querySelectorAll('[data-cognia-action=draft]')].find(button => button.checkVisibility())";
  await waitFor(`Boolean(${draftButton})`);
  await evaluate(`${draftButton}.click()`);
  await waitFor("document.querySelector('[data-cognia-reading]').innerText.includes('holds 90 people')");
  const words = JSON.parse(readFileSync(new URL("../plugins/native/cognia/locales/zh.json", import.meta.url), "utf8")).messages as Record<string, string>;
  assert.ok((await evaluate<string>("document.querySelector('[data-cognia-reading] .cognia-note').innerText")).includes(words["cognia.draft.uncited-ends-recheck"]!));
});
