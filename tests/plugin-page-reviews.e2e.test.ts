import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

// GITREF-02 QEA-133: real Host confirmation, refusal, index and commit, including an already prepared review through two Settings covers.
// Batch 109-2: the review kinds and the Git operations are the Git plugin's (`services.vcs`, plugin review kinds); the card is still drawn
// only in the Host's slot, never in the plugin's frame, and only the person's real click in the Host's own dialog decides it.
for (const holdLayout of [false, true]) test(`SYS-15-U10 S-47 Git's reviews show only in the Host's slot and require a real Host confirmation${holdLayout ? " (T405-GIT-04 show before layout)" : ""}`, { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded"); if (!browser) return;
  const child = await pluginFrameBrowser(t, browser, "git");
  let indexPreparations = 0, commitPreparations = 0;
  browser.server.on("request", request => {
    if (request.method !== "POST") return;
    if (request.url?.endsWith("/prepare-index")) indexPreparations++;
    if (request.url?.endsWith("/operations")) commitPreparations++;
  });
  // The page reads Git's view revision every two seconds and reads the workspace again when it changed (watchRevision in
  // packages/ui-host). Its reads are recorded here, so the test can wait until the page has read the newest revision and refreshed for
  // it: two reads in a row return the same revision, and the later one is made only after the refresh the earlier one started.
  const revisions: string[] = [];
  let revisionRead = () => {};
  browser.server.on("request", (request, response) => {
    if (request.method !== "GET" || !request.url?.includes("/view-revision")) return;
    const end = response.end.bind(response) as (...args: unknown[]) => unknown;
    Object.assign(response, { end: (...args: unknown[]) => {
      try { revisions.push(String(JSON.parse(String(args[0])).revision)); } catch { /* not a revision answer */ }
      revisionRead();
      return end(...args);
    } });
  });
  /** Resolves once the page, in reads made after the `from`-th, has read and refreshed for a revision other than the one read before. */
  const revisionSettled = (from: number) => new Promise<void>(resolve => {
    const before = revisions[from - 1];
    revisionRead = () => {
      const [earlier, later] = revisions.slice(-2);
      if (revisions.length - from >= 2 && earlier === later && later !== before) { revisionRead = () => {}; resolve(); }
    };
    revisionRead();
  });
  const prefix = `/projects/${browser.projectId}`, repo = join(browser.homeDirectory, "review-repo");
  await mkdir(repo);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd: repo, encoding: "utf8" });
  git("init", "-q", "-b", "main"); await writeFile(join(repo, "note.md"), "first\n");
  git("config", "user.name", "Test"); git("config", "user.email", "test@example.com");
  git("add", "."); git("commit", "-q", "-m", "first"); await writeFile(join(repo, "note.md"), "first\nsecond\n");
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + prefix + "/" }, browser.sessionId));
  await browser.click(".navigator-project-settings"); await browser.click("[data-directory-panel=project-settings] [data-settings-section=workspaces]");
  await browser.waitFor("document.querySelector('[data-directories-add]') && document.querySelector('[data-project-directories]')?.dataset.state==='ready'");
  await browser.evaluate(`document.querySelector('[data-directories-add] [name=path]').value=${JSON.stringify(repo)}`);
  await browser.click("[data-directories-add] [type=submit]");
  await browser.waitFor("document.querySelector('[data-directories-inputs]').textContent.includes('review-repo')");
  await browser.click("[data-directories-inputs] [data-directory-row]:has([title$='/review-repo']) [data-act=set-output]");
  await browser.waitFor("document.querySelector('[data-directories-output] [data-directory-row] [data-text=path]')?.title.endsWith('/review-repo')");
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + prefix + "/?openPlugin=git" }, browser.sessionId));
  await browser.surfaceReady("git"); await child.click("[data-git-path]"); await child.click("[data-git-index-action]");
  await browser.waitFor("document.querySelector('[data-host-review-slot] [data-agent-review-approve]')?.getClientRects().length");
  assert.equal(await child.evaluate("document.querySelector('[data-agent-review-approve]')"), null, "the review DOM never enters the child");
  const reviewId = await browser.evaluate<string>("document.querySelector('[data-agent-review-approve]').dataset.agentReviewApprove");
  if (holdLayout) {
    await browser.click(".navigator-project-settings");
    await child.waitFor("document.body.hidden");
    await browser.waitFor("[...document.querySelectorAll('[data-host-review-slot]')].every(node => node.hidden || getComputedStyle(node).visibility === 'hidden')");
    await browser.click("[data-cover-close]");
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
  await browser.click("[data-host-review-slot] [data-agent-review-approve]");
  await browser.waitFor("document.querySelector('[data-page-dialog=confirm]')?.textContent.includes('note.md')");
  await browser.evaluate("document.querySelector('[data-page-dialog=confirm] [type=submit]').click();document.querySelector('[data-page-dialog=confirm] form').requestSubmit()");
  assert.equal(git("diff", "--cached", "--name-only"), "", "scripted dialog submission is not approval");
  // The Host delivers the settled outcome to the page asynchronously after the real confirmation, and that delivery
  // changes the notice before it refreshes the list. Record the change so the next open waits for it deterministically.
  const readsBeforeDecision = revisions.length;
  await child.evaluate("const notice=document.querySelector('[data-git-notice]');notice.dataset.decisionBefore=notice.textContent;new MutationObserver(()=>{if(notice.textContent!==notice.dataset.decisionBefore)notice.dataset.decisionNoticed='1'}).observe(notice,{childList:true,characterData:true,subtree:true})");
  await browser.click("[data-page-dialog=confirm] [type=submit]");
  await child.waitFor("[...document.querySelectorAll('[data-git-path]')].some(node=>node.textContent.includes('note.md'))");
  await browser.waitFor("!document.querySelector('[data-host-review-slot] [data-agent-review-approve]')");
  // Batch 109-2: the review is Git's own kind, and Git publishes the index after the person's decision settles it, so the card can leave
  // before the write lands (note.md is listed as a change before and after). Wait for the page to show it staged, then read the index.
  await child.waitFor("!document.querySelector('[data-git-refresh]').disabled && [...document.querySelectorAll('[data-git-path]')].some(node=>JSON.parse(node.dataset.gitPath)[1]==='index')");
  assert.equal(git("diff", "--cached", "--name-only").trim(), "note.md", "real confirmation stages the exact requested file");
  await child.waitFor("document.querySelector('[data-git-notice]').dataset.decisionNoticed==='1' && !document.querySelector('[data-git-refresh]').disabled");
  // The decision also moves Git's view revision (its settled event reads the workspace again), and the page's next revision read
  // refreshes the list. A row pressed during that refresh can move between press and release (#2429's merge-queue run, line 71).
  await revisionSettled(readsBeforeDecision);
  await child.waitFor("!document.querySelector('[data-git-refresh]').disabled");
  await child.click("[data-git-close]");
  await child.click("[data-git-path]");
  try { await child.click("[data-git-index-action]"); } catch(error){t.diagnostic(await child.evaluate("document.querySelector('[data-git-notice]').textContent"));throw error;}
  await browser.waitFor("document.querySelector('[data-host-review-slot] [data-agent-review-reject]')?.getClientRects().length");
  await browser.click("[data-host-review-slot] [data-agent-review-reject]");
  await browser.click("[data-page-dialog=confirm] [type=submit]");
  await browser.waitFor("!document.querySelector('[data-host-review-slot] [data-agent-review-reject]')");
  assert.equal(git("diff", "--cached", "--name-only").trim(), "note.md", "rejecting the unstage request preserves the index");
  await child.click("[data-git-close]");
  let reviewReads = 0;
  if (holdLayout) {
    // T405-GIT-04: keep the real closed slot hidden until its next show has completed. A layout update is
    // geometry, not an owner-page lifecycle transition; it must not suppress the authoritative review read.
    await browser.waitFor("[...document.querySelectorAll('[data-host-review-slot]')].every(node => node.hidden || getComputedStyle(node).visibility === 'hidden')");
    browser.server.on("request", request => { if (request.method === "GET" && request.url?.includes("/api/agent/reviews")) reviewReads++; });
    await child.evaluate(`(() => {
      const post=MessagePort.prototype.postMessage, held=[];
      window.releaseReviewLayout=()=>{MessagePort.prototype.postMessage=post;for(const [port,value] of held)post.call(port,value);};
      MessagePort.prototype.postMessage=function(value,...rest){
        if(value?.type==='review-layout' && value.box){held.push([this,value]);return;}
        return post.call(this,value,...rest);
      };
    })()`);
  }
  await child.waitFor("!document.querySelector('[data-git-refresh]').disabled && !document.querySelector('[data-git-commit]').disabled");
  await child.evaluate("const field=document.querySelector('[data-git-commit-message]');field.value='reviewed commit';field.dispatchEvent(new Event('input',{bubbles:true}))");
  const visibleApprove = "[...document.querySelectorAll('[data-host-review-slot]')].some(s => !s.hidden && getComputedStyle(s).visibility !== 'hidden' && s.getBoundingClientRect().height > 0 && s.querySelector('[data-agent-review-approve]'))";
  if (!holdLayout) {
    // Requesting a review while covered by settings waits until the frame returns to view, and hiding/showing again restores an active slot.
    await child.evaluate(`(() => {
      const post=MessagePort.prototype.postMessage, held=[];
      window.releaseReviewShow=()=>{
        MessagePort.prototype.postMessage=post;
        const shown=held.find(([,v])=>v?.type==='review-show');
        for(const [port,value] of held)post.call(port,value);
        if(shown){
          const [port,msg]=shown;
          window.closePersistentSlot=()=>post.call(port,{type:'review-close',id:7});
          post.call(port,{type:'review-show',id:7,query:msg.query});
          post.call(port,{type:'review-layout',id:7,box:{x:8,y:8,width:280,height:120}});
        }
      };
      window.reviewShownHeld=0;
      MessagePort.prototype.postMessage=function(value,...rest){
        if(value?.type?.startsWith('review-')){if(value.type==='review-show')window.reviewShownHeld++;held.push([this,value]);return;}
        return post.call(this,value,...rest);
      };
    })()`);
    await child.click("[data-git-commit]");
    // The commit's own review has opened the result region. A held review-show alone does not say so: a refresh still running
    // shows the workspace's reviews too, and a page covered before the Host answers the commit leaves its result closed (#2429's
    // merge-queue run, shard 2/8).
    await child.waitFor("window.reviewShownHeld > 0 && !document.querySelector('[data-git-results]').hidden");
    await browser.click(".navigator-project-settings");
    await browser.waitFor("document.querySelector('[data-tab-workspace]')?.dataset.exclusive==='project-settings'");
    await child.waitFor("document.body.hidden");
    await child.evaluate("releaseReviewShow()");
    assert.equal(await browser.evaluate("Boolean(document.querySelector('[data-host-review-slot=\"7\"]'))"), false, "covered review-show waits before mounting");
    assert.equal(await browser.evaluate("[...document.querySelectorAll('[data-host-review-slot]')].every(node => node.hidden || getComputedStyle(node).visibility === 'hidden')"), true);
    await browser.click("[data-cover-close]");
    await child.waitFor("!document.body.hidden");
    assert.equal(await child.evaluate("document.querySelector('[data-git-results]').hidden"), false, "the accepted review stays in its result region");
    await browser.waitFor("(() => { const s = document.querySelector('[data-host-review-slot=\"7\"]'); return Boolean(s && getComputedStyle(s).visibility !== 'hidden' && s.querySelector('[data-agent-review-approve]')); })()");
    await browser.click(".navigator-project-settings");
    await child.waitFor("document.body.hidden");
    await browser.waitFor("[...document.querySelectorAll('[data-host-review-slot]')].every(node => node.hidden || getComputedStyle(node).visibility === 'hidden')");
    await browser.click("[data-cover-close]");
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
  await browser.click("[data-host-review-slot] [data-agent-review-approve]");
  await browser.click("[data-page-dialog=confirm] [type=submit]");
  await child.waitFor("document.querySelector('[data-git-commit-message]').value===''");
  assert.equal(git("log", "-1", "--format=%s").trim(), "reviewed commit", "only a settled commit clears its draft");
  assert.equal(git("rev-list", "--count", "HEAD").trim(), "2");
});
