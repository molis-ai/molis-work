import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { askUnpressed, decide, edit, gitEditor } from "./fixtures/git-edit-drafts.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pageText } from "./fixtures/page-text.js";
import { asPersonOf, signingAgent } from "./fixtures/signing-agent.js";

const chrome = sharedGoalChrome();

// 115-9 ②: who a commit is by and how it is signed, chosen where the commit waits; what was typed is never lost, and the new card says it.
test("115-9 how a waiting commit is signed is changed beside its card, and the card asked again says so", { timeout: 180_000 }, async t => {
  const agent = await signingAgent(t);
  await writeFile(asPersonOf(t, agent), "");
  const ctx = await gitEditor(t, false, chrome); if (!ctx) return;
  const { browser, frame, git, root } = ctx, card = "document.querySelector('[data-host-review-slot]')";
  const cardSays = (words: string) => browser.waitFor(`${card}?.innerText.includes(${JSON.stringify(words)})`, 30_000);
  const type = async (field: "name" | "email", text: string) => frame.evaluate(`(() => { const field = document.querySelector('[data-git-identity=${field}]'); field.focus(); field.value = ${JSON.stringify(text)}; field.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const saveOffered = () => frame.evaluate<boolean>("document.querySelector('[data-git-identity-save]').checkVisibility()");
  const typed = () => frame.evaluate<string[]>("[...document.querySelectorAll('[data-git-identity]')].map(field => field.value)");

  await writeFile(path.join(root, "one.txt"), "changed\n"); git("add", ".");
  await frame.click("[data-git-refresh]");
  await frame.waitFor("document.querySelector('[data-git-group=staged] [data-git-count]').textContent === '1'", 30_000);
  await edit(ctx, "commit-message", "work");
  await frame.waitFor("!document.querySelector('[data-git-commit]').disabled", 30_000);
  await askUnpressed(ctx, "[data-git-commit]");
  await cardSays("Fixture <fixture@example.test>");
  await cardSays("不签名");

  await frame.click("[data-git-signing-change]");
  await frame.waitFor("document.querySelector('[data-git-identity=name]')?.checkVisibility()");
  // Half an identity waits for the other half, and an answer from GitHub or a refusal leaves what was typed.
  await type("name", '"Molis Bot"');
  assert.deepEqual([await typed(), await saveOffered()], [['"Molis Bot"', ""], false]);
  await type("email", "bot@example.test");
  await frame.click("[data-git-identity-save]");
  await frame.waitFor("document.querySelector('[data-git-signing-say]').innerText.includes('Molis Bot <bot@example.test>')");
  assert.deepEqual(await typed(), ['"Molis Bot"', "bot@example.test"]);
  await cardSays("Fixture <fixture@example.test>");
  await type("name", "Molis Bot");
  await frame.click("[data-git-identity-save]");
  await cardSays("Molis Bot <bot@example.test>");
  await frame.waitFor("document.querySelector('[data-git-signing-said]').checkVisibility() && document.querySelector('[data-git-signing-said]').innerText.includes('重新发起')");

  // Changing both: leaving the name for the address asks nothing yet, and the box stays under the person's hands.
  await frame.click("[data-git-signing-change]");
  await frame.waitFor("document.querySelector('[data-git-identity=name]')?.value === 'Molis Bot'");
  await type("name", "Second Bot"); await type("email", "second@example.test");
  assert.deepEqual([await saveOffered(), await frame.evaluate("document.activeElement.dataset.gitIdentity")], [true, "email"]);
  await cardSays("Molis Bot <bot@example.test>");
  await frame.click("[data-git-identity-save]");
  await cardSays("Second Bot <second@example.test>");

  await frame.click("[data-git-signing-change]");
  // The select is drawn as the SDK's own picker; the element behind it holds the choice.
  await frame.waitFor("document.querySelector('[data-git-signing-how]') && document.querySelector('[data-git-signing-key]').checkVisibility()");
  assert.ok((await frame.evaluate<string>("document.querySelector('[data-git-signing-how]').textContent")).includes(`work laptop（${agent.fingerprint.slice(0, 15)}…）`));
  await frame.evaluate(`(() => { const field = document.querySelector('[data-git-signing-how]'); field.value = ${JSON.stringify("ssh:" + agent.held)}; field.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await cardSays(agent.fingerprint);
  // A key's name is as long as its owner made it: the choice stays inside its box at any width.
  await frame.click("[data-git-signing-change]");
  await frame.waitFor("document.querySelector('[data-git-signing-how]') && document.querySelector('[data-git-signing-key]').checkVisibility()");
  const unread = pageText("zh", "git")("git.signing.unread");
  await frame.waitFor(`document.querySelector('[data-git-signing-key] .git-seal[data-no]')?.innerText.includes(${JSON.stringify(unread)})`);
  assert.equal(await frame.evaluate("document.querySelector('[data-git-key-copy]')"), null, "an account that was not read is not a known missing key");
  for (const width of [390, 1280]) {
    await browser.setViewport(width, 844);
    await frame.waitFor("(() => { const box = document.querySelector('[data-git-signing]').getBoundingClientRect(), picked = document.querySelector('.git-signing .mw-select-picker__trigger').getBoundingClientRect(); return picked.width > 0 && picked.right <= box.right; })()");
  }
  assert.equal(await browser.evaluate(`document.querySelectorAll('[data-host-review-slot] [data-agent-review-approve]').length`), 1, "the cards taken back are gone");
  await decide(ctx, "approve");
  // The page empties the box once the commit has settled and its own reading is over: only then is its refresh free to press.
  await frame.waitFor("document.querySelector('[data-git-commit-message]').value === '' && !document.querySelector('[data-git-refresh]').disabled", 30_000);
  const deadline = Date.now() + 20_000;
  while (git("log", "-1", "--format=%s") !== "work") { assert.ok(Date.now() < deadline, "the commit was made"); await new Promise(resolve => setTimeout(resolve, 100)); }
  assert.equal(git("log", "-1", "--format=%an <%ae>"), "Second Bot <second@example.test>");
  assert.match(git("cat-file", "commit", "HEAD"), /^gpgsig -----BEGIN SSH SIGNATURE-----/mu);

  // After a reload the page no longer has what was asked, so the waiting card cannot be asked again: it says that card stays.
  await writeFile(path.join(root, "two.txt"), "changed\n"); git("add", ".");
  await frame.click("[data-git-refresh]");
  await frame.waitFor("document.querySelector('[data-git-group=staged] [data-git-count]').textContent === '1'", 30_000);
  await edit(ctx, "commit-message", "more");
  await frame.waitFor("!document.querySelector('[data-git-commit]').disabled", 30_000);
  await askUnpressed(ctx, "[data-git-commit]");
  await cardSays("Second Bot <second@example.test>");
  await browser.reloadPage();
  await ctx.show();
  await frame.waitFor("document.querySelector('[data-git-waiting]').checkVisibility()", 30_000);
  await frame.click(".git-more > summary");
  await frame.click("[data-git-signing-open]");
  await frame.waitFor("document.querySelector('[data-git-identity=name]')?.value === 'Second Bot'", 30_000);
  await type("name", "Third Bot");
  // The header menu opens on the right. Narrowing the window must keep the typed name and the close control in reach.
  await browser.setViewport(390, 844);
  await frame.waitFor(`(() => {
    const box = document.querySelector('[data-git-signing]').getBoundingClientRect();
    const close = document.querySelector('[data-git-signing-close]'), rect = close.getBoundingClientRect();
    return innerWidth <= 390 && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
      && close.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
  })()`);
  assert.deepEqual(await typed(), ["Third Bot", "second@example.test"]);
  await frame.click("[data-git-identity-save]");
  await frame.waitFor("document.querySelector('[data-git-signing-say]').innerText.includes('当前待审批的请求未变更')", 30_000);
  assert.equal(await frame.evaluate("document.activeElement.dataset.gitIdentity"), "email");
});
