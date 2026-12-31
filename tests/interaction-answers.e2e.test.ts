import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test, { after } from "node:test";
import { agentQuestionHtml } from "@molis-ai/molis-work-app-local-host/testing";
import { INTERACTION_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { withPageText } from "./fixtures/page-text.js";
import { renderMolisWorkWorkbenchStylesheet } from "../apps/workbench/dist/page-assets.js";

// 118-4: a question that comes with an answer is one line. Pressing the answer opens its control in place, and the line says what it holds now.

const directory = await mkdtemp(join(tmpdir(), "interaction-answers-")), harness = await ChromeHarness.start(directory);
after(async () => { await harness?.close(); await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); });

const choice = (index: number, prompt: string, labels: string[], more: object = {}) => ({ index, prompt, type: "choice", required: true, options: labels.map((label, at) => ({ index: at + 1, label })), multiple: false, allow_other: true, default: [1], ...more });
const card = () => withPageText("zh", [], () => agentQuestionHtml({ pending_id: "ask", kind: "questionnaire", prompt: "先对一下这几样。", options: [], allow_free_text: false, answerable: true,
  questions: [choice(1, "几点送到？", ["周六 13:00", "周六 15:00"]), choice(2, "要带哪些？", ["幕布", "音箱"], { multiple: true })] } as never, ((key: string, args?: never) => t.text(key, args)) as Parameters<typeof agentQuestionHtml>[1]));

test("an answer is changed in place: a pick settles its line, words of one's own replace the pick, and Escape folds it as it was", { skip: harness ? false : "this machine has no Chrome" }, async () => {
  const css = renderMolisWorkWorkbenchStylesheet().replace(/@font-face\s*\{[^}]*\}/g, ""), file = join(directory, "page.html");
  await writeFile(file, `<!doctype html><html lang="zh"><meta charset="utf-8"><style>${css} body{display:block;height:auto;overflow:auto;padding:16px}</style><body><main style="width:520px">${card()}</main>
    <script>globalThis.sent = []; globalThis.client = (${INTERACTION_CLIENT_SCRIPT})(document.querySelector("[data-ix-question]"), { onChange: values => sent.push(values), onSubmit() {} });</script>`);
  const page = await harness!.page();
  await page.viewport(900, 900);
  await page.command("Page.navigate", { url: pathToFileURL(file).href });
  await page.wait("!!globalThis.client");
  const lines = () => page.evaluate<string[]>("[...document.querySelectorAll('[data-ix-answer]')].map(node => node.textContent)");
  const open = () => page.evaluate<number[]>("[...document.querySelectorAll('[data-ix-ask]')].flatMap((node, at) => node.ariaExpanded === 'true' ? [at] : [])");
  const focused = () => page.evaluate<number>("[...document.querySelectorAll('[data-ix-ask]')].indexOf(document.activeElement)");
  const key = async (name: string) => { for (const type of ["rawKeyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: name === "Escape" ? 27 : 13 }); };
  const line = (at: number) => `[data-ix-asked]:nth-of-type(${at}) [data-ix-ask]`, option = (at: number, label: string) =>
    page.evaluate(`[...document.querySelectorAll('[data-ix-asked]')][${at - 1}].querySelectorAll('[data-ix-option]').forEach(node => { if (node.textContent.includes(${JSON.stringify(label)})) node.click(); })`);

  assert.deepEqual([await lines(), await open()], [["周六 13:00", "幕布"], []], "every line says what it goes by, and nothing is open");
  await page.click(line(1)); assert.deepEqual(await open(), [0]);
  // Check the same question with a mouse and a finger. The choices occupy rows.
  // The actions keep a compact visible face inside their own hit areas.
  await page.viewport(600, 900);
  for (const touch of [false, true]) {
    await page.command("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: 1 });
    await page.wait(`matchMedia('(pointer: coarse)').matches === ${touch}`);
    const sizes = await page.evaluate<{ choices: number[]; actions: number[][] }>(`(() => {
      const shown = selector => [...document.querySelectorAll(selector)].filter(el => el.offsetWidth);
      return {
        choices: shown('[data-ix-option]').map(el => el.offsetHeight),
        actions: shown('.mw-ix-card .mw-btn:not(.mw-btn--link)').map(el =>
          [Math.min(el.offsetWidth, el.offsetHeight), ${touch} ? el.clientHeight : el.offsetHeight])
      };
    })()`);
    assert.ok(sizes.choices.length >= 2 && sizes.actions.length > 0, JSON.stringify(sizes));
    if (touch) assert.ok(sizes.choices.every(h => h >= 44), JSON.stringify(sizes));
    for (const [target, face] of sizes.actions) {
      assert.equal(face, 28);
      if (touch) assert.ok(target! >= 44);
    }
  }
  await option(1, "15:00");
  assert.deepEqual([(await lines())[0], await open(), await focused()], ["周六 15:00", [], 0], "one pick settles it, and the line has the focus back");

  await page.click(line(2)); await option(2, "音箱");
  assert.deepEqual([(await lines())[1], await open()], ["幕布、音箱", [1]], "several can be picked, so it stays open");
  await page.click(line(1)); assert.deepEqual(await open(), [0], "one at a time");

  await page.evaluate("document.querySelector('[data-ix-asked] [data-ix-other]').focus()");
  await page.command("Input.insertText", { text: "周日上午" });
  assert.equal((await lines())[0], "周日上午");
  assert.equal(await page.evaluate("[...document.querySelector('[data-ix-asked]').querySelectorAll('[data-ix-option]')].some(node => node.getAttribute('aria-checked') === 'true' || node.querySelector('input')?.checked)"), false, "the pick gave way");
  await key("Escape");
  assert.deepEqual([(await lines())[0], await open(), await focused()], ["周日上午", [], 0], "what was written stays");
  await page.click(line(1)); await option(1, "13:00");
  assert.deepEqual([(await lines())[0], await page.evaluate("document.querySelector('[data-ix-asked] [data-ix-other]').value")], ["周六 13:00", ""], "and gives way to a pick again");
});
