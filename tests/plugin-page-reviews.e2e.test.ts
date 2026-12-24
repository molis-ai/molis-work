import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
import { pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";
import { cardStandsUntilPressed } from "./fixtures/review-card.js";

// Installed before `startChild` calls `hardenFramePort(port)` (BLIND-22 / C-05) so the test can deterministically
// hold and release `review-layout` or `review-*` messages without weakening production MessagePort hardening.
const REVIEW_MESSAGE_GATE = `(() => {
  const nativePost = MessagePort.prototype.postMessage;
  const gate = window.__reviewGate = { mode: "pass", held: [], reviewShownHeld: 0, port: null };
  MessagePort.prototype.postMessage = function (value, ...rest) {
    if (gate.mode === "hold-layout" && value?.type === "review-layout" && value.box) {
      gate.held.push([this, value]);
      return;
    }
    if (gate.mode === "hold-all" && value?.type?.startsWith("review-")) {
      if (value.type === "review-show") gate.reviewShownHeld++;
      gate.held.push([this, value]);
      return;
    }
    return nativePost.call(this, value, ...rest);
  };
  window.releaseReviewLayout = () => {
    gate.mode = "pass";
    for (const [port, value] of gate.held.splice(0)) nativePost.call(port, value);
  };
  window.releaseReviewShow = () => {
    gate.mode = "pass";
    const held = gate.held.splice(0);
    const shown = held.find(([, v]) => v?.type === "review-show");
    for (const [port, value] of held) nativePost.call(port, value);
    if (shown) {
      const [port, msg] = shown;
      window.closePersistentSlot = () => nativePost.call(port, { type: "review-close", id: 7 });
      nativePost.call(port, { type: "review-show", id: 7, nonce: 1, query: msg.query });
      nativePost.call(port, { type: "review-layout", id: 7, box: { x: 8, y: 8, width: 280, height: 120 } });
    }
  };
})();`;

// GITREF-02 QEA-133: real Host confirmation, refusal, index and commit, including an already prepared review through two Settings covers.
// Batch 109-2: the review kinds and the Git operations are the Git plugin's (`services.vcs`, plugin review kinds); the card is still drawn
// only in the Host's slot, never in the plugin's frame. The person's real press on a card that shows whole and stands still decides it (115-9,
// decision 116 ⑥); on any other card the Host asks again in its own dialog, and only a real press there decides.
for (const holdLayout of [false, true]) test(`SYS-15-U10 S-47 Git's reviews show only in the Host's slot, and only a real press on the whole card, or in the Host's own box, decides one${holdLayout ? " (T405-GIT-04 show before layout)" : ""}`, { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome, projectPlugins: ["git", "diff"] }); if (!browser) return;
  // At this width the settings directory covers the title bar until dismissed.
  await browser.setViewport(780, 900);
  await pluginFrameInitScript(t, browser, REVIEW_MESSAGE_GATE);
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("git"));
  const closeSettings = async () => {
    await browser.click("[data-directory-toggle][aria-expanded=true]");
    await browser.waitFor("document.querySelector('[data-workspace][data-directory=closed] [data-cover-close]')?.checkVisibility({ visibilityProperty: true })");
    assert.equal(await child.evaluate("document.body.hidden"), true, "closing only the directory keeps the Git page covered");
    await browser.click("[data-cover-close]");
  };
  const ASKED = "[data-page-dialog=confirm]", asked = () => browser.evaluate<boolean>(`!!document.querySelector('${ASKED}')`);
  const declines = async () => { await browser.click(`${ASKED} [type=button]`); await browser.waitFor(`!document.querySelector('${ASKED}')`); };
  /**
   * The person reads the card, which stands still, and presses once: the Host asks nothing more. Only where the page itself stalled right before the
   * press, so that nobody could see the card, is it right to ask; the person says no there, reads the card and presses again. With `slowLooks` both
   * looks the Host takes at the press last longer than a card may go unlooked at, as on a slow computer: that is no reason to ask.
   */
  const pressCard = async (button: string, slowLooks = false) => {
    const at = `[data-host-review-slot] ${button}`, control = `document.querySelector('${at}')`;
    for (let presses = 1; ; presses++) {
      await browser.waitFor(`${control}?.checkVisibility({ visibilityProperty: true }) && !${control}.disabled`);
      const pressed = await cardStandsUntilPressed(browser, at);
      if (slowLooks) await browser.evaluate(`void (() => { const real = Document.prototype.elementFromPoint, sheets = document.adoptedStyleSheets.length, slow = window.slowLooks = { wide: 0, close: 0 };
        window.addEventListener("pointerdown", () => { Document.prototype.elementFromPoint = function (...at) {
          const look = this.adoptedStyleSheets.length > sheets ? "close" : "wide";
          if (!slow[look]) { slow[look]++; for (const end = performance.now() + 700; performance.now() < end;); }
          if (slow.close) Document.prototype.elementFromPoint = real;
          return real.apply(this, at); }; }, { capture: true, once: true }); })()`);
      await browser.click(at);
      // A card that had to be read anew before the press is not looked at closely: then that press tried nothing.
      const tried = slowLooks && await browser.evaluate<boolean>("window.slowLooks.wide === 1 && window.slowLooks.close === 1");
      if (!await asked()) { assert.equal(tried, slowLooks, "both looks at the press were slow"); return; }
      const { stalled, saw } = await pressed();
      assert.equal(tried, false, `the Host's own looks are no time the card went unseen (${saw})`);
      assert.ok(stalled, `one press on the whole card is the decision (${saw})`);
      t.diagnostic(`the page stalled before press ${presses}, so the Host asked: ${saw}`);
      assert.ok(presses < 5, "the page stalled before every one of five presses");
      await declines();
    }
  };
  /** The page stands still for longer than a card may go unlooked at while the button is held down, and not in the Host's looks: it is asked about. */
  const pressStalled = async (button: string) => {
    const at = `[data-host-review-slot] ${button}`, pressed = await cardStandsUntilPressed(browser, at);
    await browser.evaluate(`void document.querySelector('${at}').addEventListener("pointerdown", () => { for (const end = performance.now() + 700; performance.now() < end;); }, { once: true })`);
    await browser.click(at);
    const { stalled, saw } = await pressed();
    assert.deepEqual([stalled, await asked()], [true, true], `a card nobody could see until the press is asked about (${saw})`);
    await declines();
  };
  let indexPreparations = 0, commitPreparations = 0;
  browser.server.on("request", request => {
    if (request.method !== "POST") return;
    if (request.url?.endsWith("/prepare-index")) indexPreparations++;
    if (request.url?.endsWith("/operations")) commitPreparations++;
  });
  // Observe the next authoritative Git state response after approval, including its real staged path.
  const stagedRead = Promise.withResolvers<void>();
  browser.server.on("request", (request, response) => {
    if (request.method !== "GET" || !request.url?.includes("/state") || !request.url.includes("920e5488-c8d1-41dc-a336-5bcfd3581a69")) return;
    const end = response.end.bind(response) as (...args: unknown[]) => unknown;
    Object.assign(response, { end: (...args: unknown[]) => {
      try { if (JSON.parse(String(args[0])).items?.some((row: { kind: string; label: string }) => row.kind === "staged" && row.label === "note.md")) stagedRead.resolve(); } catch { /* non-state response */ }
      return end(...args);
    } });
  });
  const prefix = `/projects/${browser.projectId}`, repo = join(browser.homeDirectory, "review-repo");
  await mkdir(repo);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd: repo, encoding: "utf8" });
  git("init", "-q", "-b", "main"); await writeFile(join(repo, "note.md"), "first\n");
  git("config", "user.name", "Test"); git("config", "user.email", "test@example.com");
  git("add", "."); git("commit", "-q", "-m", "first"); await writeFile(join(repo, "note.md"), "first\nsecond\n");
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + prefix + "/" }, browser.sessionId));
  await browser.click("[data-bar-menu=projects]"); await browser.click("[data-project-panel] [data-directory-open=project-settings]");
  // The settings' own list stands in the directory once the cover is up.
  const section = "[data-directory-panel=project-settings] [data-settings-section=workspaces]";
  await browser.waitFor(`document.querySelector(${JSON.stringify(section)})?.checkVisibility()`); await browser.click(section);
  await browser.waitFor("document.querySelector('[data-directories-add]') && document.querySelector('[data-project-directories]')?.dataset.state==='ready'");
  await browser.evaluate(`document.querySelector('[data-directories-add] [name=path]').value=${JSON.stringify(repo)}`);
  await browser.click("[data-directories-add] [type=submit]");
  await browser.waitFor("document.querySelector('[data-directories-list]').textContent.includes('review-repo')");
  await browser.click("[data-directories-list] [data-directory-row]:has([title$='/review-repo']) [data-act=set-default]");
  await browser.waitFor("document.querySelector('[data-directories-default] [data-text=default]')?.title.endsWith('/review-repo')");
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + prefix + `/?openPlugin=${builtinPluginUuid("git")}` }, browser.sessionId));
  // The page starts at its list of changes; the one file is opened from it.
  await browser.surfaceReady(builtinPluginUuid("git")); await child.waitFor("document.querySelector('[data-git-path]')?.checkVisibility() && !document.querySelector('[data-git-refresh]').disabled"); await child.click("[data-git-path]");
  await child.waitFor("!document.querySelector('[data-git-index-action]').hidden"); await child.click("[data-git-index-action]");
  await browser.waitFor("document.querySelector('[data-host-review-slot] [data-agent-review-approve]')?.getClientRects().length");
  assert.equal(await child.evaluate("document.querySelector('[data-agent-review-approve]')"), null, "the review DOM never enters the child");
  const reviewId = await browser.evaluate<string>("document.querySelector('[data-agent-review-approve]').dataset.agentReviewApprove");
  if (holdLayout) {
    await browser.click("[data-project-panel] [data-directory-open=project-settings]");
    await child.waitFor("document.body.hidden");
    await browser.waitFor("[...document.querySelectorAll('[data-host-review-slot]')].every(node => node.hidden || getComputedStyle(node).visibility === 'hidden')");
    await closeSettings();
    const sameApproval = `[data-host-review-slot] [data-agent-review-approve=${JSON.stringify(reviewId)}]`;
    await browser.waitFor(`document.querySelector(${JSON.stringify(sameApproval)})?.checkVisibility()`);
    assert.equal(indexPreparations, 1, "returning to the same index review only reads it");
  }
  for (const path of ["/api/agent/reviews", "/api/agent/reviews/decide", "/api/agent/reviews/recovery"]) {
    assert.equal(await child.evaluate(`fetch(${JSON.stringify(prefix + path)},{method:'POST',headers:{'x-molis-context-page':'invented'},body:JSON.stringify({review_id:${JSON.stringify(reviewId)},decision:'approve'})}).then(r=>r.status)`), 403);
  }
  await browser.evaluate("document.querySelector('[data-agent-review-approve]').click()");
  assert.equal(await browser.evaluate("!!document.querySelector('[data-page-dialog=confirm]')"), false);
  assert.equal(git("diff", "--cached", "--name-only"), "", "a synthetic click cannot stage anything");
  // Something of the workbench lies over a corner of the card: what is approved does not show whole, so the press alone is not enough.
  await browser.evaluate(`(() => { const card = document.querySelector('[data-host-review-slot] [data-agent-review-item]').getBoundingClientRect(), over = document.body.appendChild(document.createElement("div"));
    over.id = "over-the-card"; over.style.cssText = \`position:fixed;z-index:2147483000;left:\${card.left}px;top:\${card.top}px;width:40px;height:40px\`; })()`);
  await browser.click("[data-host-review-slot] [data-agent-review-approve]");
  await browser.waitFor("document.querySelector('[data-page-dialog=confirm]')?.textContent.includes('note.md')");
  await browser.evaluate("document.querySelector('[data-page-dialog=confirm] [type=submit]').click();document.querySelector('[data-page-dialog=confirm] form').requestSubmit()");
  assert.equal(git("diff", "--cached", "--name-only"), "", "scripted dialog submission is not approval");
  await browser.click("[data-page-dialog=confirm] [type=button]");
  await browser.waitFor("!document.querySelector('[data-page-dialog=confirm]')");
  await browser.evaluate("document.getElementById('over-the-card').remove()");
  assert.equal(git("diff", "--cached", "--name-only"), "", "taking the question back decides nothing");
  await pressStalled("[data-agent-review-approve]");
  assert.equal(git("diff", "--cached", "--name-only"), "", "nor does a press the page slept through");
  await pressCard("[data-agent-review-approve]", true);
  await child.waitFor("[...document.querySelectorAll('[data-git-path]')].some(node=>node.textContent.includes('note.md'))");
  await browser.waitFor("!document.querySelector('[data-host-review-slot] [data-agent-review-approve]')");
  // Batch 109-2: the review is Git's own kind, and Git publishes the index after the person's decision settles it, so the card can leave
  // before the write lands (note.md is listed as a change before and after). Wait for the page to show it staged, then read the index.
  await child.waitFor("!document.querySelector('[data-git-refresh]').disabled && [...document.querySelectorAll('[data-git-path]')].some(node=>JSON.parse(node.dataset.gitPath)[1]==='index')");
  assert.equal(git("diff", "--cached", "--name-only").trim(), "note.md", "real confirmation stages the exact requested file");
  await stagedRead.promise;
  // With nothing left to stage, the page is back at its list, where the staged file stands in its new group.
  await child.waitFor("document.querySelector('[data-git-group=staged] [data-git-path]')?.checkVisibility()"); await child.click("[data-git-group=staged] [data-git-path]");
  await child.waitFor("!document.querySelector('[data-git-refresh]').disabled && document.querySelector('[data-git-index-action]').textContent==='取消暂存' && !document.querySelector('[data-git-index-action]').hidden && !document.querySelector('[data-git-index-action]').disabled");
  try { await child.click("[data-git-index-action]"); } catch(error){t.diagnostic(await child.evaluate("document.querySelector('[data-git-notice]').textContent"));throw error;}
  await browser.waitFor("document.querySelector('[data-host-review-slot] [data-agent-review-reject]')?.getClientRects().length");
  await pressCard("[data-agent-review-reject]");
  await browser.waitFor("!document.querySelector('[data-host-review-slot] [data-agent-review-reject]')");
  assert.equal(git("diff", "--cached", "--name-only").trim(), "note.md", "rejecting the unstage request preserves the index");
  await child.waitFor("document.querySelector('[data-git-results]').dataset.kind==='diff'");
  let reviewReads = 0;
  if (holdLayout) {
    // T405-GIT-04: keep the real closed slot hidden until its next show has completed. A layout update is
    // geometry, not an owner-page lifecycle transition; it must not suppress the authoritative review read.
    await browser.waitFor("[...document.querySelectorAll('[data-host-review-slot]')].every(node => node.hidden || getComputedStyle(node).visibility === 'hidden')");
    browser.server.on("request", request => { if (request.method === "GET" && request.url?.includes("/api/agent/reviews")) reviewReads++; });
    await child.evaluate(`window.__reviewGate.held.length = 0; window.__reviewGate.mode = "hold-layout";`);
  }
  await child.click("[data-git-close]");
  await child.waitFor("!document.querySelector('[data-git-refresh]').disabled && !document.querySelector('[data-git-commit]').disabled && document.querySelector('[data-git-commit]').checkVisibility()");
  await child.evaluate("const field=document.querySelector('[data-git-commit-message]');field.value='reviewed commit';field.dispatchEvent(new Event('input',{bubbles:true}))");
  const visibleApprove = "[...document.querySelectorAll('[data-host-review-slot]')].some(s => !s.hidden && getComputedStyle(s).visibility !== 'hidden' && s.getBoundingClientRect().height > 0 && s.querySelector('[data-agent-review-approve]'))";
  if (!holdLayout) {
    // Requesting a review while covered by settings waits until the frame returns to view, and hiding/showing again restores an active slot.
    await child.evaluate(`window.__reviewGate.held.length = 0; window.__reviewGate.reviewShownHeld = 0; window.__reviewGate.mode = "hold-all";`);
    await child.click("[data-git-commit]");
    // The commit's own review has opened the result region. A held review-show alone does not say so: a refresh still running
    // shows the workspace's reviews too, and a page covered before the Host answers the commit leaves its result closed (#2429's
    // merge-queue run, shard 2/8).
    await child.waitFor("window.__reviewGate.reviewShownHeld > 0 && document.querySelector('[data-git-results]').dataset.kind==='review'");
    await browser.click("[data-project-panel] [data-directory-open=project-settings]");
    await browser.waitFor("document.querySelector('[data-tab-workspace]')?.dataset.exclusive==='project-settings'");
    await child.waitFor("document.body.hidden");
    await child.evaluate("releaseReviewShow()");
    assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-host-review-slot=\"7\"]'))"), false, "covered review-show waits before mounting");
    assert.equal(await browser.evaluate("[...document.querySelectorAll('[data-host-review-slot]')].every(node => node.hidden || getComputedStyle(node).visibility === 'hidden')"), true);
    await closeSettings();
    await child.waitFor("!document.body.hidden");
    assert.equal(await child.evaluate("document.querySelector('[data-git-results]').dataset.kind"), "review", "the accepted review stays in its result region");
    await browser.waitFor("(() => { const s = document.querySelector('[data-host-review-slot=\"7\"]'); return Boolean(s && getComputedStyle(s).visibility !== 'hidden' && s.querySelector('[data-agent-review-approve]')); })()");
    await browser.click("[data-project-panel] [data-directory-open=project-settings]");
    await child.waitFor("document.body.hidden");
    await browser.waitFor("[...document.querySelectorAll('[data-host-review-slot]')].every(node => node.hidden || getComputedStyle(node).visibility === 'hidden')");
    await closeSettings();
    await browser.waitFor("(() => { const s = document.querySelector('[data-host-review-slot=\"7\"]'); return Boolean(s && getComputedStyle(s).visibility !== 'hidden' && s.querySelector('[data-agent-review-approve]')); })()");
    await child.evaluate("closePersistentSlot()");
    await browser.waitFor("!document.querySelector('[data-host-review-slot=\"7\"]')");
  } else {
    await child.click("[data-git-commit]");
  }
  if (holdLayout) {
    await browser.waitFor("Boolean(document.querySelector('[data-host-review-slot] [data-agent-review-approve]'))");
    assert.ok(reviewReads > 0, "show reads the current review before geometry makes its slot visible");
    assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-host-review-slot] [data-agent-review-approve]'))"), true);
    assert.equal(await browser.evaluate("[...document.querySelectorAll('[data-host-review-slot]')].every(node => node.hidden || getComputedStyle(node).visibility === 'hidden')"), true);
    await child.evaluate("releaseReviewLayout()");
  }
  await browser.waitFor(visibleApprove);
  assert.equal(commitPreparations, 1, "showing the existing review never prepares another commit");
  assert.equal(git("log", "-1", "--format=%s").trim(), "first", "the original commit is unchanged before confirmation");
  await pressCard("[data-agent-review-approve]");
  await child.waitFor("document.querySelector('[data-git-commit-message]').value===''");
  assert.equal(git("log", "-1", "--format=%s").trim(), "reviewed commit", "only a settled commit clears its draft");
  assert.equal(git("rev-list", "--count", "HEAD").trim(), "2");
});
