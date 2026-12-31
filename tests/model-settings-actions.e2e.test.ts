import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { scheduleActions } from "@molis-ai/molis-work-plugin-schedule";
import { typedActionClient } from "./fixtures/typed-actions.js";

const chrome = sharedGoalChrome();
type Browser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;
type Page = Browser | Awaited<ReturnType<typeof pluginFrameBrowser>>;

async function click(page: Page, selector: string) {
  await page.waitFor(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`, 20_000);
  await page.click(selector);
}

// Use the first and last lines of actual text, so a short sentence and a wrapped one both count.
// A stretched link, or an inline link that just happens to wrap at one width, must fail.
async function checkActions(b: Browser, page: Page, hints: string[]) {
  for (const width of [320, 1440]) for (const touch of [true, false]) {
    await b.setViewport(width, width === 320 ? 844 : 960, touch && width === 320);
    const emulation = { enabled: touch, maxTouchPoints: 1 };
    await b.command("Emulation.setTouchEmulationEnabled", emulation, b.sessionId);
    if ("frameCommand" in page) await page.frameCommand("Emulation.setTouchEmulationEnabled", emulation);
    await page.waitFor(`matchMedia('(pointer: coarse)').matches === ${touch}`);
    for (const hint of hints) {
      const root = `document.querySelector('${hint}')`;
      await page.waitFor(`${root}?.querySelector("a, button")?.checkVisibility()`, 15_000);
      await page.evaluate(`${root}.querySelector("a, button").scrollIntoView({ block: "center", behavior: "instant" })`);
      await page.waitFor(`(() => {
        const a = ${root}.querySelector("a, button"), r = a.getBoundingClientRect();
        // The workflow popover scales in. Measure the final hit area, after that transform settles.
        if ((innerWidth <= 600) !== ${width === 320}) return false;
        for (let el = a; el; el = el.parentElement) {
          if (el.getAnimations().some(anim => anim.playState === "running" && anim.effect.getTiming().iterations !== Infinity)) return false;
        }
        return a.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      })()`);
      const m = await page.evaluate<{ gap: number; left: number; width: number; height: number; fits: boolean; offset: number }>(`(() => {
        const hint = ${root}, a = hint.querySelector("a, button"), box = a.getBoundingClientRect();
        const text = document.createTreeWalker(hint, NodeFilter.SHOW_TEXT), range = document.createRange(), lines = [];
        while (text.nextNode()) {
          if (a.contains(text.currentNode)) break;
          if (!text.currentNode.textContent.trim()) continue;
          range.selectNodeContents(text.currentNode);
          lines.push(...range.getClientRects());
        }
        const first = lines[0], last = lines.at(-1), icon = hint.querySelector("svg")?.getBoundingClientRect();
        range.selectNodeContents(a);
        const label = range.getBoundingClientRect();
        return { gap: box.top - last.bottom, left: box.left - first.left, width: box.width, height: box.height,
          fits: box.right <= innerWidth && box.left >= 0 && box.width - label.width <= 40,
          offset: icon ? icon.top + icon.height / 2 - first.top - first.height / 2 : 0 };
      })()`);
      const context = `${hint} at ${width}px with ${touch ? "touch" : "mouse"}: ${JSON.stringify(m)}`;
      assert.ok(m.gap >= 10 && m.gap <= 18 && Math.abs(m.left) < 1, context);
      assert.ok(m.fits && (touch ? Math.min(m.width, m.height) >= 44 : m.height >= 28), context);
      if (!touch && width === 320) assert.equal(m.height, 28, context);
      assert.ok(Math.abs(m.offset) <= 1, context);
    }
  }
}

/** Goes to the model settings from `action`, comes back, and finds what was being written in `field` as it was. */
async function settingsAndBack(b: Browser, page: Page, action: string, field: string) {
  const draft = "留在这一页的草稿";
  await page.waitFor(`document.querySelector('${field}')`, 15_000);
  await page.evaluate(`(() => {
    const input = document.querySelector('${field}');
    if (input.isContentEditable) input.textContent = ${JSON.stringify(draft)}; else input.value = ${JSON.stringify(draft)};
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await click(page, action);
  await b.waitFor("document.querySelector('[data-model-template]')?.checkVisibility()", 15_000);
  await click(b, "[data-settings-return-bar] [data-return-bar-back]");
  await b.waitFor("document.body.dataset.desktopSurface !== 'settings' && !document.querySelector('[data-cover-chip=settings]')", 15_000);
  await page.waitFor(`document.querySelector('${action}')?.checkVisibility()`, 15_000);
  assert.equal(await page.evaluate(`(field => field.isContentEditable ? field.textContent : field.value)(document.querySelector('${field}'))`), draft);
}

test("workflows keeps settings actions below the hint and returns to the same form", async t => {
  const b = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome, projectPlugins: ["workflows", "feed", "inbox", "pages"] });
  if (!b) return;
  const id = builtinPluginUuid("workflows"), page = await pluginFrameBrowser(t, b, id);
  const { workflow } = await b.web.post<{ workflow: { workflow_id: string } }>(`/projects/${b.projectId}/api/plugins/${id}/workflows`, { title: "周报", steps: [{ step_id: "step-write", type: "ai", how: "write", instructions: "写三句话", uses: [] }] });
  await b.setViewport(1440, 960);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/?openPlugin=${id}&openItem=${workflow.workflow_id}` }, b.sessionId));
  await b.surfaceReady(id);
  await checkActions(b, page, [".wf-nomodel"]);
  await b.setViewport(1440, 960);
  await settingsAndBack(b, page, "[data-wf=model]", "[data-wf-ask]");
});

test("125-4b schedule goes to the model settings from its one line and returns to the form that was open", async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["schedule"] });
  if (!b) return;
  const id = builtinPluginUuid("schedule"), page = await pluginFrameBrowser(t, b, id);
  const client = typedActionClient(b.localHost!.actionClient(molisWorkHostProjectReference({ databasePath: b.databasePath, projectId: b.projectId! })));
  await client.invoke({ actor_id: "web-user", project_id: b.projectId!, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["schedule:read", "schedule:write"] },
    scheduleActions.create, { title: "周一简报", instructions: "写三句话的简报。", repeat: { rule: { unit: "week", every: 1, weekdays: [1] }, start: "2026-12-01", time: "09:00", time_zone: null } });
  await b.setViewport(1440, 960);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/?openPlugin=${id}` }, b.sessionId));
  await b.surfaceReady(id);
  await click(page, '[data-schedule-act="new"]');
  await settingsAndBack(b, page, '.sch-notice [data-schedule-act="model"]', "[data-schedule-form] textarea[name=title]");
});

test("project knowledge keeps the setting action clear of the pending import notice", async t => {
  const b = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome });
  if (!b) return;
  const open = () => b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/` }, b.sessionId));
  await b.setViewport(1440, 960);
  await open();
  await b.waitFor("!!document.querySelector('[data-knowledge-import-dialog]')");
  await b.evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'files' } }))");
  await click(b, "[data-knowledge-import-open]");
  const file = join(b.homeDirectory, "readme.txt");
  await writeFile(file, "项目资料，等待模型整理。");
  const doc = await b.command<{ root: { nodeId: number } }>("DOM.getDocument", {}, b.sessionId);
  const input = await b.command<{ nodeId: number }>("DOM.querySelector", { nodeId: doc.root.nodeId, selector: "[data-knowledge-import-pick]" }, b.sessionId);
  await b.command("DOM.setFileInputFiles", { nodeId: input.nodeId, files: [file] }, b.sessionId);
  await b.waitFor("!!document.querySelector('[data-knowledge-import-picked] li')");
  await click(b, "[data-knowledge-import-submit]");
  await b.waitFor("!!document.querySelector('[data-knowledge-import-picked] .is-done')", 20_000);
  await click(b, "header [data-knowledge-import-close]");
  await open();
  await click(b, "[data-bar-you]");
  await click(b, '#mw-account-menu [data-directory-open="settings"]');
  await click(b, "[data-plugin-section=settings] [data-directory-open=project-settings]");
  await click(b, "[data-plugin-section=project-settings] [data-settings-section=knowledge]");
  await checkActions(b, b, ["[data-knowledge-model]"]);
  await click(b, "[data-knowledge-model] a");
  await b.waitFor("document.querySelector('[data-model-template]')?.checkVisibility()", 15_000);
});
