import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pullShop } from "./fixtures/git-pull-shop.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { cardStands } from "./fixtures/review-card.js";

const chrome = sharedGoalChrome();
const GIT = builtinPluginUuid("git"), APPROVE = "[data-host-review-slot] [data-agent-review-approve]";

// 115-9 ④: what failed is handed over from where it stands, how that goes is told there, and one card there commits only that and pushes it. A real browser
// over the product's own host; GitHub, the remote and the plugin that changes files are stand-ins.
test("115-9 a thread is fixed, committed and pushed under it, with the person's own changes left alone, and the reply is ready to send", { timeout: 300_000 }, async t => {
  // The browser context first: `after` hooks run in the order they were added, so it lets go of the page before the Home closes.
  const browser = await chrome.harness();
  if (!browser) { t.skip("Chrome is required"); return; }
  const context = await browser.context();
  t.after(() => context.close());
  const s = await pullShop(t), { coding, run, root } = s, page = await context.page(), wait = (condition: string) => page.wait(condition, { timeoutMs: 60_000 });
  await page.viewport(1180, 900);
  const driver = { sessionId: page.sessionId, command: browser.command.bind(browser), on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
  const press = async (selector: string) => {
    await wait(`(() => { const at = document.querySelector(${JSON.stringify(selector)}); if (!at?.checkVisibility() || at.disabled) return false; at.scrollIntoView({ block: "nearest", behavior: "instant" }); return true; })()`);
    // A card counts a press once it has stood still for a moment (S-47).
    await cardStands(page, selector);
    const { x, y } = await page.evaluate<{ x: number; y: number }>(`(() => { const at = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: at.x + at.width / 2, y: at.y + at.height / 2 }; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) await page.command("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  };
  run("switch", "-q", "main");
  await page.command("Page.navigate", { url: `${s.s.origin}/projects/${s.project.project_id}/?openPlugin=${GIT}` });
  const git = await pluginFrameBrowser(t, driver, GIT), shows = (condition: string) => git.waitFor(condition, 60_000), act = (name: string, value: string) => `[data-pull-do=${JSON.stringify(name)}][data-value=${JSON.stringify(value)}]`;
  const works = (words: string) => shows(`document.querySelector('.pr-work')?.innerText.includes(${JSON.stringify(words)})`);
  await shows("document.querySelectorAll('.pr-row').length === 3");
  await git.click('[data-pull-anchor="row:18"]');
  await shows("document.querySelector('[data-pull-anchor=\"item:talk\"]')");
  // What is changed has to be on the pull request's own branch: until the folder is, that is said, and nothing is offered.
  await shows("document.querySelector('[data-fix-block=branch]')?.checkVisibility()");
  assert.equal(await git.evaluate("document.querySelector('[data-pull-do=fix]')"), null);
  run("switch", "-q", "feature/pickup");
  await git.click("[data-git-refresh]");
  await shows("document.querySelector('[data-pull-do=fix]')");
  await git.click('[data-pull-anchor="item:talk"]');
  await git.click(act("fix", "thread:t1"));
  await works("Coder 正在修复");
  const at = (phase: string, more: object = {}) => { coding.runs = coding.runs.map(one => ({ ...one, phase, ...more })); };
  at("running", { activity: [{ state: "started", activity_kind: "file-change", target: "src/OrderPanel.tsx" }] });
  await works("修改 OrderPanel.tsx");

  // Done while the person was on another page; and they have work of their own, some of it staged.
  await page.evaluate("document.querySelector('[data-tab-home] .tab-item-trigger').click()");
  await wait(`!document.querySelector('iframe[data-plugin-frame="${GIT}"]')?.checkVisibility()`);
  await writeFile(join(root, "order.ts"), "one\nmine\n"); await writeFile(join(root, "notes.md"), "mine\n"); run("add", "notes.md");
  await writeFile(join(root, "fixed.ts"), "fixed\n");
  at("completed", { activity: [], turn_changes: [{ turn: 0, sequence: 0, at: null, files: [{ path: "fixed.ts", digest: "1", byte_length: 1, checkpoint_id: "c" }] }] });
  await page.evaluate(`document.querySelector('[data-tab-kind="plugin"][data-plugin="${GIT}"] .tab-item-trigger').click()`);
  await works("Coder 修改了 1 个文件");

  // The message is the person's to change; the card stands under it and shows the one file.
  await git.click("[data-fix-message]");
  await git.evaluate("document.querySelector('[data-fix-message]').select()");
  await git.frameCommand("Input.insertText", { text: "No pickup in the last half hour" });
  await git.click("[data-pull-do=fix-ship]");
  // Turned down, nothing happens and it can be asked again; the card of the last time does not come back with it.
  await press("[data-host-review-slot] [data-agent-review-reject]");
  await shows("document.querySelector('[data-pull-do=fix-ship]')?.disabled === false");
  assert.equal(await git.evaluate("document.querySelector('[data-fix-message]').value"), "No pickup in the last half hour");
  await git.click("[data-pull-do=fix-ship]");
  await wait(`document.querySelector('${APPROVE}')?.checkVisibility()`);
  assert.equal(await page.evaluate("document.querySelectorAll('[data-host-review-slot] [data-agent-review-item]').length"), 1);
  const card = await page.evaluate<string>(`document.querySelector('${APPROVE}').closest('[data-agent-review-item]').innerText`);
  assert.match(card, /No pickup in the last half hour[\s\S]*fixed\.ts/u);
  assert.doesNotMatch(card, /order\.ts|notes\.md/u);
  assert.equal(run("log", "-1", "--format=%s"), "init", "nothing happens before the person says so");
  await press(APPROVE);
  await works("已提交并推送");
  assert.equal(await page.evaluate("document.querySelector('[data-page-dialog=confirm][open]')"), null, "one press is enough");
  assert.equal(run("show", "--format=%s", "--name-only", "HEAD"), "No pickup in the last half hour\n\nfixed.ts");
  assert.equal(run("--git-dir", s.bare, "rev-parse", "feature/pickup"), run("rev-parse", "HEAD"));
  assert.equal(run("status", "--porcelain"), "A  notes.md\n M order.ts", "their own work is as they left it");

  // The reply says so to begin with, and goes out only from the card.
  await git.click(act("reply", "t1"));
  await wait("document.querySelector('[data-send-field]')?.checkVisibility()");
  assert.equal(await page.evaluate("document.querySelector('[data-send-field]').value"), `已修改，见提交 ${run("rev-parse", "HEAD").slice(0, 8)}。`);
  assert.equal(s.world.writes.length, 0);
});

// Coding's own page over the same folder: which pull request its branch is, and the way to it without leaving the conversation.
test("115-9 a conversation in Coding says which pull request its folder is on, and opens it beside itself", { timeout: 300_000 }, async t => {
  const browser = await chrome.harness();
  if (!browser) { t.skip("Chrome is required"); return; }
  const context = await browser.context();
  t.after(() => context.close());
  const coding = builtinPluginUuid("coding"), s = await pullShop(t, [coding]), page = await context.page(), prefix = `/projects/${s.project.project_id}`;
  await page.viewport(1440, 900);
  const driver = { sessionId: page.sessionId, command: browser.command.bind(browser), on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
  const { session } = await s.s.web.post<{ session: { session_id: string } }>(`${prefix}/api/plugins/${coding}/sessions`, { title: "Pickup" });
  const open = (query: string) => page.command("Page.navigate", { url: `${s.s.origin}${prefix}/?openPlugin=${query}` });
  await open(`${coding}&openItem=${encodeURIComponent(session.session_id)}`);
  const talk = await pluginFrameBrowser(t, driver, coding);
  await talk.waitFor("document.querySelector('[data-coding-title]')?.textContent.includes('Pickup')", 60_000);
  await s.actions.invoke(gitActions.pullsList, {});
  await open(`${coding}&openItem=${encodeURIComponent(session.session_id)}`);
  await talk.waitFor("document.querySelector('[data-coding-pull]')?.checkVisibility()", 60_000);
  assert.match(await talk.evaluate<string>("document.querySelector('[data-coding-pull]').innerText"), /#18\s*1 项检查未通过\s*1 条未处理讨论/u);
  await talk.click("[data-coding-pull]");
  const git = await pluginFrameBrowser(t, driver, GIT);
  await git.waitFor("document.querySelector('[data-pull-anchor=\"row:18\"]')?.getAttribute('aria-expanded') === 'true'", 60_000);
  assert.equal(await page.evaluate(`document.querySelector('iframe[data-plugin-frame="${coding}"]').checkVisibility()`), true, "the conversation is still there, beside it");
  // What is settled in Git beside it is not still said to be open here.
  Object.assign(s.mine, { checks: s.mine.checks.map(check => ({ ...check, conclusion: "SUCCESS" })), threads: s.mine.threads.map(thread => ({ ...thread, isResolved: true })), reviewDecision: "CHANGES_REQUESTED" });
  await git.click("[data-git-refresh]");
  await talk.waitFor("/#18\\s*有人要求修改$/u.test(document.querySelector('[data-coding-pull]').innerText.trim())", 60_000);
});
