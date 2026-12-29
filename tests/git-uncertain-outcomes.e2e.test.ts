import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { confirmWhenAsked, decide, gitEditor } from "./fixtures/git-edit-drafts.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();

// A push nobody knows the outcome of, as the person meets it on Git's page: the page holds, the card says how things stand, and one press later
// the folder is theirs again, with nothing said to have happened.
test("a push that was cut off is checked on its card in Git's page, and going on frees the page", { timeout: 180_000 }, async t => {
  const ctx = await gitEditor(t, false, chrome); if (!ctx) return;
  const { browser, frame, git, root } = ctx, remote = join(browser.homeDirectory, "remote.git"), hook = join(remote, "hooks", "post-receive");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  git("remote", "add", "origin", remote); git("push", "-q", "-u", "origin", "main");
  await writeFile(join(root, "one.txt"), "changed\n"); git("commit", "-qam", "work");
  // The remote has taken it, and the push is gone before it hears so.
  await writeFile(hook, '#!/bin/sh\nkill -9 "$(ps -o ppid= -p $PPID | tr -d " ")"\n'); await chmod(hook, 0o755);
  await browser.setViewport(1280, 900);
  const shot = async (name: string) => { const dir = process.env.MOLIS_WORK_VISUAL_OUT; if (dir) await writeFile(join(dir, `${name}.png`), Buffer.from((await browser.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, browser.sessionId)).data, "base64")); };

  await frame.click("[data-git-refresh]");
  await frame.waitFor("document.querySelector('[data-git-push]')?.checkVisibility() && !document.querySelector('[data-git-push]').disabled && !document.querySelector('[data-git-refresh]').disabled", 30_000);
  await frame.click("[data-git-push]"); await decide(ctx, "approve").catch(async error => { await shot("0-stuck"); throw error; });
  await browser.waitFor("document.querySelector('[data-agent-review-inspect]')?.checkVisibility()", 30_000);
  await shot("1-not-known");
  await browser.click("[data-agent-review-inspect]");
  await browser.waitFor("document.querySelector('[data-review-acknowledge]')?.checkVisibility() && !document.querySelector('[data-review-acknowledge]').disabled", 30_000);
  const card = await browser.evaluate<string>("document.querySelector('[data-review-recovery-view]').innerText");
  assert.match(card, /即本次要推送的提交/u); assert.match(card, /已核对当前内容，继续使用此文件夹/u);
  await shot("2-how-it-stands");
  // Within reach as the card opens, not under the message box.
  await browser.waitFor("(() => { const button = document.querySelector('[data-review-acknowledge]'), box = button.getBoundingClientRect(); return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)); })()");
  await browser.click("[data-review-acknowledge]");
  await confirmWhenAsked(browser, "[data-review-acknowledge]");
  // Back at the list, which says so. Whether there is still something to push depends on how much git heard before it was cut off.
  await frame.waitFor("document.querySelector('[data-git-browser]').checkVisibility() && document.querySelector('[data-git-browser]').innerText.includes('可以继续使用此文件夹')", 30_000)
    .catch(async error => { throw new Error(await frame.evaluate<string>("document.body.innerText"), { cause: error }); });
  assert.equal(await frame.evaluate("document.querySelector('[data-git-waiting]').checkVisibility()"), false);
  assert.doesNotMatch(await frame.evaluate<string>("document.querySelector('[data-git-browser]').innerText"), /请在审批卡片中核对/u);
  assert.equal(await frame.evaluate("document.querySelector('[data-git-recent] li').dataset.outcome"), "unconfirmed");
  await shot("3-free-again");
});
