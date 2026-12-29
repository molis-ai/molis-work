import assert from "node:assert/strict";
import test from "node:test";
import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { build } from "esbuild";
import { openBoardBrowser } from "./fixtures/board-browser.js";

test("CUI-03: one glyph has a moving edge, and only new assistant text in an open subtask flows", { timeout: 90_000 }, async t => {
  const b = await openBoardBrowser(t, "empty", undefined, null);
  if (!b) return;
  const { command, sessionId, evaluate, waitFor } = b;
  await b.setViewport(390, 844);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] }, sessionId);
  await b.navigate(() => command("Page.navigate", { url: `${b.origin}/__ui/catalog?chapter=all&lang=en` }, sessionId));
  await waitFor("globalThis.molisComposerProgram && window.molisStreamText");

  // Step only the callbacks queued within this synchronous probe. The browser
  // resolves the actual mask, blur and layout at each step, independent of CI speed.
  assert.deepEqual(await evaluate(`(() => {
    const root = document.body.appendChild(document.createElement('div'));
    const original = window.requestAnimationFrame;
    let paint;
    window.requestAnimationFrame = callback => { paint = callback; return -1; };
    try {
      const show = html => molisStreamText(root, html, { reveal: true });
      show('<p>水</p>');
      const glyph = root.querySelector('.mw-fresh'), start = performance.now();
      const sample = at => {
        paint(start + at);
        const css = getComputedStyle(glyph);
        return { mask: css.maskImage, blur: css.filter, height: root.offsetHeight };
      };
      const first = sample(24), mid = sample(160);
      paint(start + 340);
      const settled = root.textContent === "水" && !root.querySelector('.mw-fresh');
      show('<p><strong>粗体</strong>后面</p>');
      show('<p><strong>粗体</strong>后面是</p>');
      const tail = root.querySelector('p > .mw-fresh');
      show('<p><strong>粗体</strong>后面是流水</p>');
      const held = tail?.isConnected && !root.querySelector('strong .mw-fresh');
      molisStreamText(root, '<p><strong>粗体</strong>后面是流水</p>');
      const final = root.textContent === '粗体后面是流水' && !root.querySelector('.mw-fresh');
      molisStreamText(root, '');
      show('<p>one two three</p>'.repeat(500));
      paint(performance.now() + 16);
      const bounded = root.textContent === 'one two three'.repeat(500) && root.querySelectorAll('.mw-fresh').length <= 7;
      molisStreamText(root, '');
      return [first.mask !== 'none' && first.mask !== mid.mask, first.blur !== mid.blur, first.height === mid.height, settled, held, final, bounded];
    } finally {
      window.requestAnimationFrame = original;
      root.remove();
    }
  })()`), [true, true, true, true, true, true, true]);

  // A single packet may close earlier markup and contain the next word.
  // Compare the actual text under the moving edge, including partial words.
  const render = (text: string) => renderRichText(text, { link: (_target, label) => `<a>${label}</a>` });
  for (const [before, delta, expected] of [
    ["**", "水**", "水"],
    ["__", "水__", "水"],
    ["~~", "水~~", "水"],
    ["[", "水](https://example.com)", "水"],
    ["`", "js`水", "水"],
    ["先**审核", "**水", "水"],
    ["先", "看**水**", "看水"],
    ["**审", "核**水", "核水"],
    ["看 `code", "`后", "后"],
    ["先[打开](https://example.com", ")a", "a"],
    ["先**完成", "**🚀", "🚀"],
  ] as const) {
    assert.equal(await evaluate(`(() => {
      const root = document.body.appendChild(document.createElement('div'));
      molisStreamText(root, ${JSON.stringify(render(before))}, { reveal: true });
      molisStreamText(root, ${JSON.stringify(render(before + delta))}, { reveal: true });
      const visible = [...root.querySelectorAll('.mw-fresh')].map(node => node.textContent).join('');
      molisStreamText(root, '');
      root.remove();
      return visible;
    })()`), expected, before + delta);
  }

  const bundle = await build({ entryPoints: ["tests/fixtures/subtask-probe.ts"], bundle: true, write: false, format: "iife", globalName: "SubtaskProbe", platform: "browser" });
  await evaluate(bundle.outputFiles[0]!.text);
  await evaluate("globalThis.probe = SubtaskProbe.mountProbe(); probe.handle.open('a')");
  const words = "probe.root.querySelector('[data-subtask-messages]')";
  await waitFor(`${words}?.textContent.includes('a original')`);
  assert.equal(await evaluate(`!!${words}.querySelector('[data-streamed]')`), false);
  assert.deepEqual(await evaluate(`(async () => {
    const item = probe.owner.record('a');
    item.messages = [...item.messages, { id: 'you', role: 'user', content: { text: 'Question' } },
      { id: 'note', role: 'notice', content: { text: 'Started' } },
      { id: 'new', role: 'assistant', content: { html: '<p>水</p><pre><code>x()</code></pre>' } }];
    await probe.handle.refresh();
    const live = [...${words}.querySelectorAll('[data-streamed]')];
    const proof = [live.length, live[0]?.closest('article').dataset.subtaskMessage, !!live[0]?.querySelector('p .mw-fresh'), !!live[0]?.querySelector('code .mw-fresh')];
    item.running = false;
    await probe.handle.refresh();
    return [...proof, !!${words}.querySelector('.mw-fresh'), live[0]?.textContent];
  })()`), [1, "new", true, false, false, "水x()"]);

  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await waitFor("matchMedia('(prefers-reduced-motion: reduce)').matches");
  assert.deepEqual(await evaluate(`(() => {
    const root = document.body.appendChild(document.createElement('p'));
    molisStreamText(root, "水", { reveal: true, plain: true });
    root.remove();
    return [root.textContent, root.childElementCount];
  })()`), ["水", 0]);
});
