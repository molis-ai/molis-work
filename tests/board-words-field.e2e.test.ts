import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test, { after } from "node:test";
import { build } from "esbuild";
import { pluginFrameServedStylesheet, renderMolisWorkPluginBaseStylesheet } from "@molis-ai/molis-work-app-workbench";
import type { AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { FIELD_FIT_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import { conversationTaskLines, renderBoardFoot, renderTaskBoard, type BoardHand } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ChromeHarness, type ChromePage } from "@molis-ai/molis-work-test-kit/browser";
import { withPageText } from "./fixtures/page-text.js";
import { renderMolisWorkWorkbenchStylesheet } from "../apps/workbench/dist/page-assets.js";

// 115-2A 2A-3, VUX-16: the words of a step are written in a field sized the platform's one way, on Coding's board and the Assistant's, each
// drawn by its own page's code. `measured`: an engine without `field-sizing` (the system web view of an older macOS), where the height is
// written on the field and must not make a redraw put the field anew under the person's hands.

const directory = await mkdtemp(join(tmpdir(), "board-words-e2e-"));
const harness = await ChromeHarness.start(directory);
const client = harness && (await build({
  stdin: { contents: `export { paintBoard as coding } from "./plugins/native/coding/src/browser/task-lines.ts"; export { patchBoard as assistant } from "./apps/workbench/src/browser/assistant/work-objects.ts"; export { boardHand } from "@molis-ai/molis-work-plugin-sdk/ui";`, resolveDir: process.cwd(), loader: "ts" },
  bundle: true, format: "iife", globalName: "boards", platform: "browser", write: false,
})).outputFiles[0]!.text;
after(async () => { await harness?.close(); await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); });
const skip = harness ? false : "this machine has no Chrome";

const task = (id: string, state: AgentBoardTask["state"], more: Partial<AgentBoardTask> = {}): AgentBoardTask => ({ id, generation: 1, title: id, title_from: "ai", state, ...more });
const states = Object.fromEntries(["queued", "running", "waiting", "held", "checking", "failed", "skipped", "done", "unknown"].map(state => [state, state])) as Record<AgentBoardTask["state"], string>;
const board = (hand: BoardHand, ...more: AgentBoardTask[]) => withPageText("zh", [], () => {
  const tasks = [task("look", "running", { attempt: { session_id: "s", run_id: "r" } }), task("guide", "queued", { title: "写说明", changeable: true }), ...more];
  return renderTaskBoard({ label: "任务", lines: conversationTaskLines({ session_id: "s", version: 1, tasks }, { words: { states, elapsed: String, fresh: String }, worker: () => undefined, now: 0, hand }), foot: renderBoardFoot(hand, tasks) });
});

let files = 0;
async function open(end: "coding" | "assistant", measured: boolean, width: number, height: number): Promise<ChromePage> {
  const css = (end === "coding" ? renderMolisWorkPluginBaseStylesheet() + pluginFrameServedStylesheet("feature-task-board") : renderMolisWorkWorkbenchStylesheet()).replace(/@font-face\s*\{[^}]*\}/g, "");
  const file = join(directory, `page-${files++}.html`);
  await writeFile(file, `<!doctype html><html lang="zh" data-theme="light" data-resolved-theme="light" data-ui-skin="garden-pottery@1"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
    <style>${css} html, body { margin: 0; } body { display: block; padding: 12px; }${measured ? " textarea { field-sizing: fixed !important; }" : ""}</style><body data-ui-skin="garden-pottery@1"><main id="place"></main>
    ${measured ? "<script>CSS.supports = () => false;</script>" : ""}<script>${FIELD_FIT_CLIENT_SCRIPT}</script><script>${client!.replaceAll("</script", "<\\/script")}</script>`);
  const page = await harness!.page();
  await page.viewport(width, height);
  await page.command("Page.navigate", { url: pathToFileURL(file).href });
  await page.wait("window.boards && window.molisFit");
  return page;
}

for (const end of ["coding", "assistant"] as const) for (const measured of [false, true]) for (const [width, height] of [[380, 900], [320, 480]] as const)
  test(`${end}: a step's words start on one line, grow, stop at the platform's limit and stay through a redraw (${width}×${height}${measured ? ", measured" : ""})`, { timeout: 60_000, skip }, async () => {
    const page = await open(end, measured, width, height), field = "document.querySelector('.mw-step-words textarea')";
    const draw = (html: string) => page.evaluate(`boards.${end}(place, ${JSON.stringify(html)})`);
    const look = () => page.evaluate<{ height: number; scrolls: boolean }>(`(() => { const field = ${field}; return { height: Math.round(field.getBoundingClientRect().height), scrolls: field.scrollHeight > field.clientHeight + 1 }; })()`);
    const type = (text: string) => page.command("Input.insertText", { text });
    await draw(board({ at: "guide" }));
    // Written in the step's own line: one line of the line's type, with no box around it.
    assert.deepEqual(await look(), { height: 20, scrolls: false }, "one line");
    assert.equal(await page.evaluate(`${field}.closest(".mw-task-line[data-step=guide]") !== null`), true, "the field stands in the step's line");
    await page.evaluate(`globalThis.kept = ${field}; kept.focus(); kept.setSelectionRange(kept.value.length, kept.value.length)`);
    await type("，给第一次用的客户看，讲清楚怎么开始、哪里容易出错，再配上两张图说明每一步要点哪里");
    const grown = await look();
    assert.ok(grown.height > 20 && !grown.scrolls, JSON.stringify(grown));

    // Another step comes in while the person writes.
    await draw(board({ at: "guide" }, task("ship", "queued", { title: "发出去", changeable: true })));
    assert.deepEqual(await page.evaluate(`[${field} === kept, document.activeElement === kept, kept.value.startsWith("写说明，给第一次"), document.querySelectorAll(".mw-step-menu--order [role=menuitemcheckbox]").length]`), [true, true, true, 3]);
    assert.deepEqual(await look(), grown);

    await type("\n又一行".repeat(30));
    assert.deepEqual(await look(), { height: Math.min(240, height * 0.4), scrolls: true }, "at its limit it scrolls inside");
    assert.equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    // A new step's field starts on one line again, whatever was in the one before.
    await draw(board({ at: "+" }));
    assert.deepEqual(await look(), { height: 20, scrolls: false });
    // Sent, the same field is there for the next step, empty and on one line.
    await page.evaluate(`globalThis.sent = []; globalThis.kept = ${field}; kept.focus();
      globalThis.hand = boards.boardHand(place, { at: "+" }, { change: async change => { sent.push(change.title); return { told: true }; }, goOn() {}, redraw() {}, explain: String });
      place.addEventListener("submit", event => hand.submit(event))`);
    await type("第一行\n第二行\n第三行");
    assert.ok((await look()).height > 20);
    await page.evaluate("kept.form.requestSubmit()");
    await page.wait("sent.length === 1 && kept.value === ''");
    assert.equal(await page.evaluate(`${field} === kept`), true);
    assert.deepEqual(await look(), { height: 20, scrolls: false });
  });
