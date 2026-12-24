import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { until } from "./fixtures/assistant-gateway.js";
import { decide, gitEditor, toList } from "./fixtures/git-edit-drafts.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";

const chrome = sharedGoalChrome();

// 125-3a · 「推送没成」 as the person meets it: no banner over the page they watch it fail on, a line among their notifications that leads back to that
// branch, and gone once the branch is pushed.
test("a push that failed on Git's page is among the notifications, opens the branch, and is gone once it is pushed", { timeout: 180_000 }, async t => {
  const ctx = await gitEditor(t, false, chrome); if (!ctx) return;
  const { browser, frame, git, root } = ctx, remote = join(browser.homeDirectory, "remote.git"), hook = join(remote, "hooks", "pre-receive");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  git("remote", "add", "origin", remote); git("push", "-q", "-u", "origin", "main");
  await writeFile(join(root, "one.txt"), "changed\n"); git("commit", "-qam", "work");
  await writeFile(hook, "#!/bin/sh\necho SECRET-LINE >&2\nexit 1\n"); await chmod(hook, 0o755);
  // Room for the list above the foot, which holds why it failed and the commit box.
  await browser.setViewport(1280, 900);
  const notices = "[...document.querySelectorAll('[data-notice-group=fresh] .notice-row')].map(row => row.innerText)";
  const push = async () => { await frame.click("[data-git-refresh]"); await frame.waitFor("document.querySelector('[data-git-push]')?.checkVisibility() && !document.querySelector('[data-git-push]').disabled && !document.querySelector('[data-git-refresh]').disabled", 30_000); await frame.click("[data-git-push]"); await decide(ctx, "approve"); };
  const shot = async (name: string) => { const dir = process.env.MOLIS_WORK_VISUAL_OUT; if (dir) await writeFile(join(dir, `${name}.png`), Buffer.from((await browser.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, browser.sessionId)).data, "base64")); };
  const list = async () => { await browser.click("[data-bar-you]"); await browser.click("[data-bar-notices]"); await browser.waitFor("document.querySelector('[data-notifications]')?.checkVisibility()"); };

  await push();
  await frame.waitFor("document.querySelector('[data-git-failed]')?.checkVisibility()", 30_000);
  await shot("1-on-the-page");
  await list();
  await browser.waitFor(`${notices}.some(text => text.includes("「main」没有推上去"))`, 30_000);
  const [said] = (await browser.evaluate<string[]>(notices)).filter(text => text.includes("main"));
  assert.match(said!, /origin 没有接受这次推送/u);
  assert.doesNotMatch(said!, /SECRET-LINE/u);
  assert.equal(await browser.evaluate("document.querySelector('.notice-banner') !== null"), false, "no banner over the page it failed on");
  await shot("2-in-the-list");

  // The project works in another folder by now: the notification still leads to the one the branch is in, and what is opened there stays there.
  const other = join(browser.homeDirectory, "other"); await mkdir(other);
  execFileSync("git", ["init", "-q", "-b", "elsewhere", other]); await writeFile(join(other, "other.txt"), "other\n");
  await writeFile(join(root, "two.txt"), "changed\n");
  await setProjectDefaultFolder(browser.web, browser.projectId!, other);
  await browser.evaluate("[...document.querySelectorAll('[data-notice-group=fresh] [data-notice-open]')].find(row => row.innerText.includes('main')).click()");
  await frame.waitFor("document.querySelector('[data-git-browser]')?.checkVisibility() && document.querySelector('[data-git-browser]').innerText.includes('main')", 30_000);
  assert.equal(await browser.evaluate("document.querySelector('.tab-item.is-active .tab-item-name')?.textContent"), "main", "its tab carries the branch's name");
  await shot("3-opened");
  const file = "[data-git-group=changes] [data-git-path]";
  await frame.waitFor(`document.querySelector('${file}')?.checkVisibility() && document.querySelector('${file}').innerText.includes('two.txt') && !document.querySelector('[data-git-refresh]').disabled`, 30_000);
  await frame.click(file);
  await frame.waitFor("document.querySelector('[data-git-results]').checkVisibility() && document.querySelector('[data-git-title]').textContent.includes('two.txt')", 30_000);
  // The workbench says the opened file back to the page; the other folder's list would be read by then.
  await browser.waitFor("[...document.querySelectorAll('[data-tab-id]')].some(tab => tab.textContent.includes('two.txt'))", 30_000);
  await frame.click("[data-git-refresh]");
  await frame.waitFor("!document.querySelector('[data-git-refresh]').disabled");
  assert.match(await frame.evaluate<string>("document.querySelector('[data-git-title]').textContent"), /two\.txt/u);
  await toList(frame);

  await writeFile(hook, "#!/bin/sh\nexit 0\n");
  await push();
  await until(() => git("--git-dir", remote, "rev-parse", "main") === git("rev-parse", "main"), "the push to arrive");
  await list();
  await browser.waitFor(`!${notices}.some(text => text.includes("main"))`, 30_000);
  await shot("4-taken-down");
});
