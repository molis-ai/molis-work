import assert from "node:assert/strict";
import test from "node:test";
import { writeFile } from "node:fs/promises";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";

// Actual Home -> Host event revalidation -> installed Coding stage, using only the isolated test browser/profile.
test("BL-home-recent-coverage Home shows a completed Coding round at desktop and phone widths and opens its original session", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["coding"] });
  if (!b) return;
  const project = b.projectId!, sessions = codingSessions(b.homeDirectory, project);
  const at = new Date(Date.now() - 60_000).toISOString();
  await sessions.create(noEffect, { project_id: project, session_id: "recent-session", title: "首页最近验收", runtime_id: "prologue", at });
  await sessions.setState(noEffect, project, "recent-session", "done", at);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project}` }, b.sessionId));
  await b.waitFor("[...document.querySelectorAll('[data-home-recent]')].some(row => row.textContent.includes('首页最近验收'))", 25_000);
  for (const width of [1440, 390]) {
    await b.setViewport(width, 950, width === 390);
    assert.equal(await b.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    assert.equal(await b.evaluate("[...document.querySelectorAll('[data-home-recent]')].filter(row => row.textContent.includes('首页最近验收')).length"), 1);
    if (process.env.BL_RECENT_SCREENSHOT_DIRECTORY) {
      const shot = await b.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, b.sessionId);
      await writeFile(`${process.env.BL_RECENT_SCREENSHOT_DIRECTORY}/home-recent-${width}.png`, Buffer.from(shot.data, "base64"));
    }
  }
  await b.setViewport(1440, 950);
  await b.click('[data-home-recent] [data-home-control]');
  await b.waitFor("Boolean(document.querySelector('iframe[data-plugin-frame=\"coding\"]'))", 20_000);
  assert.equal(await b.evaluate("document.querySelector('[data-work-surface=\"coding\"]')?.hidden === false || Boolean(document.querySelector('iframe[data-plugin-frame=\"coding\"]')?.getClientRects().length)"), true);
});
