import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import test from "node:test";
import { createServer } from "node:http";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { homePrompts } from "@molis-ai/molis-work-app-local-host/testing";
import { SEARCH_FRAGMENT_CHOICES } from "@molis-ai/molis-work-contracts/services/search";
import { pageText } from "./fixtures/page-text.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { allowedEditor } from "./fixtures/agent-prompts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { parseFencedMaterials } from "./fixtures/fenced-materials.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";

test("selecting a real passage automatically highlights the choice from the registered judgment without running it", { timeout: 120_000 }, async t => {
  const calls: { state: string; questions: Record<string, unknown>; choice: string }[] = [];
  let preferred: "find" | "counter" = "find";
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const { state, questions } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const criteria = questions?.next?.criteria;
    const choice = Object.keys(criteria ?? {}).find(key => JSON.parse(criteria[key]).offer_id === preferred);
    if (!choice) { res.writeHead(400).end(); return; }
    calls.push({ state, questions, choice });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ answers: { next: { choice, probabilities: { [choice]: 1 }, confidence: 1 }, surface: { choice: "none" } } }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  let writingRequests = 0;
  const browser = await openGoalBrowser(t, "user", undefined, async () => {
    writingRequests++;
    throw new Error("A selection must not start a writing action.");
  }, undefined, undefined, {
    projectPlugins: ["pages"],
    async prepareHome(home) {
      await seedConfiguredModels(home, [{ provider_id: "local-judge", model_id: "jev-latest" }], `http://127.0.0.1:${address.port}`);
      await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => {
        catalog.models.upsert({ ...catalog.models.get("local-judge")!, api_format: "typesafe" });
      });
    },
  });
  if (!browser) return;
  const { origin, projectId, homeDirectory, navigate, command, sessionId, waitFor, evaluate } = browser;
  const pagesId = builtinPluginUuid("pages"), frame = await pluginFrameBrowser(t, browser, pagesId);
  const prompts = homePrompts(homeDirectory), key = "system:contextual/contextual.next";
  const mine = "Prefer finding the same word.\n\n保留我的规则。", original = prompts.view(key).body;
  const editor = allowedEditor("web-user");
  const next = (index: number) => (calls[index]!.questions.next as { instructions: string }).instructions;
  const active = '.mw-ctx:not([hidden]) button[data-key][data-emphasis="true"]';
  const action = SEARCH_FRAGMENT_CHOICES.find(choice => choice.offer_id === "find")!;
  const screens = [["zh", 1440], ["en", 1024], ["ja", 390]] as const;
  let passageHint: string | undefined;
  const examples = [...screens, screens[0], ...screens];
  for (const [i, [locale, width]] of examples.entries()) {
    preferred = i < 4 ? "find" : "counter";
    const words = pageText(locale, "pages");
    if (i === 0) prompts.save(key, mine, editor);
    if (i === 3) prompts.reset(key, editor);
    const text = preferred === "find" ? `Prototype${i}` : `The new design reduced queue time by ${i}%.`;
    const store = openPagesStore(homeDirectory, projectId!);
    let id: string;
    try {
      id = store.create({ title: `Review ${i}`, body: { type: "doc", content: [
        { type: "paragraph", attrs: { id: "paragraph" }, content: [{ type: "text", text }] },
      ] } }).id;
    } finally { store.close(); }
    await browser.setViewport(width, 900);
    const where = encodeURIComponent(`/projects/${projectId}/?openPlugin=${pagesId}&openItem=${id}`);
    await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=${locale}&next=${where}` }, sessionId));
    await frame.waitFor(`document.querySelector('.ProseMirror')?.textContent === ${JSON.stringify(text)}`);
    assert.equal(calls.length, i);
    // The pointer rests on the passage: a bar that opens under it would hold its first draft for it.
    await frame.click("[data-pages-editor] .ProseMirror > p");
    await frame.evaluate(`(() => {
      const editor = document.querySelector('.ProseMirror');
      editor.focus();
      const range = document.createRange();
      range.selectNodeContents(editor.querySelector('p'));
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    })()`);
    const button = `document.querySelector(${JSON.stringify(active)})`;
    await waitFor(button);
    assert.equal(calls.length, i + 1);
    assert.equal(await evaluate(button + ".dataset.key"), calls[i]!.choice);
    assert.equal(await evaluate(button + ".firstChild.textContent.trim()"), words(preferred === "find" ? "workbench.contextual.find.title" : "pages.offer.counter"));
    if (preferred === "counter" && width > 1200) {
      // What the judgment picked did not take the place of the way to put the words somewhere, and that still opens.
      await evaluate(`document.querySelector('.mw-ctx:not([hidden]) button[data-key^="intake."]').click()`);
      await waitFor("document.querySelector('.mw-make .mw-make__lead')?.value");
      await evaluate("document.querySelector('.mw-make').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
      await waitFor(`!document.querySelector('.mw-make') && ${button}`);
    }
    const material = parseFencedMaterials<{ source: string; selection: { text: string }[]; options: { key: string; hint: string }[] }>(calls[i]!.state);
    assert.equal(material.source, "workbench.selection");
    const hint = material.options.find(entry => entry.key === calls[i]!.choice)?.hint;
    assert.ok(hint);
    if (preferred === "find") {
      assert.equal(hint, action.hint);
      assert.equal(await evaluate(button + ".title"), words("workbench.contextual.find.hint"));
    } else {
      assert.equal(await evaluate(button + ".title"), words("pages.offer.counter.hint"));
      passageHint ??= hint;
      assert.equal(hint, passageHint, "the registered Pages action keeps one meaning across locales");
      assert.ok(hint.includes("counterexamples"));
      assert.equal(next(i), next(4), "the passage judgment keeps the same instructions in every language");
    }
    assert.deepEqual(material.selection.map(p => p.text), [text]);
    assert.ok(!JSON.stringify(calls[i]!.questions).includes(text));
    assert.ok(next(i).includes(i >= 3 ? original : mine));
    if (i === 1 || i === 2) assert.equal(next(i), next(0));
    if (i === 3) assert.equal(next(i), next(0).replace(mine, original));
    const history = prompts.uses(key);
    assert.equal(history.length, calls.length);
    assert.equal(history[0]?.user_revision, i >= 3 ? null : 1);
    assert.equal(prompts.uses(`${pagesId}/pages.writing-assistant`).length, 0);
    assert.equal(writingRequests, 0);
    for (const theme of ["light", "dark"]) {
      await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme },
        { name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
      await waitFor(`document.documentElement.dataset.resolvedTheme === '${theme}'`);
      const passage = await frame.evaluate<{ top: number; bottom: number }>(
        "getSelection().getRangeAt(0).getBoundingClientRect().toJSON()");
      const bar = await evaluate<{ top: number; bottom: number }>(`(() => {
        const offset = document.querySelector('iframe[data-plugin-frame="${pagesId}"]').getBoundingClientRect().top;
        const { top, bottom } = ${button}.closest('.mw-ctx').getBoundingClientRect();
        return { top: top - offset, bottom: bottom - offset };
      })()`);
      assert.ok(passage.bottom > passage.top && (bar.top >= passage.bottom || bar.bottom <= passage.top),
        `${locale} at ${width}px: the recommendation bar (${bar.top}–${bar.bottom}) must leave the selection (${passage.top}–${passage.bottom}) readable`);
      assert.ok(await evaluate(`(() => { const r = ${button}.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.width > 0 })()`));
      assert.ok(await evaluate(`(() => {
        const node = ${button}, range = document.createRange();
        range.selectNodeContents(node.firstChild);
        return range.getBoundingClientRect().right <= node.getBoundingClientRect().right;
      })()`), "the word label fits the button");
      if (preferred === "counter") {
        const note = `${button}.querySelector('.mw-ctx__badge')`;
        assert.equal(await evaluate(`${note}?.innerText`), words("common.presentation.cost"));
        assert.ok(await evaluate(`(() => {
          const fee = ${note}, box = fee.getBoundingClientRect();
          return box.width > 0 && box.height > 0 && fee.scrollWidth <= fee.clientWidth && fee.scrollHeight <= fee.clientHeight;
        })()`), `the cost is readable at ${width}px in ${locale}`);
      }
      if (process.env.BL_SCREENSHOT_DIR && i !== 3) {
        const shot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
        await writeFile(`${process.env.BL_SCREENSHOT_DIR}/selection-${preferred}-${locale}-${theme}.png`, Buffer.from(shot.data, "base64"));
      }
    }
    if (preferred === "counter") {
      const notes = await evaluate<string[]>(`(() => {
        const key = ${button}.dataset.key;
        ${button}.closest('.mw-ctx').querySelector('[data-more]').click();
        return [...document.querySelectorAll('.mw-ctx-menu [data-key]')]
          .filter(item => item.dataset.key === key).map(item => item.querySelector('small')?.innerText);
      })()`);
      assert.ok(notes.length && notes.every(note => note === words("common.presentation.cost")));
      assert.equal(writingRequests, 0);
    }
  }
});
