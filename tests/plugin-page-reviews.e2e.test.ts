import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunView, Workflow } from "@molis-ai/molis-work-plugin-workflows";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";

const chrome = sharedGoalChrome();
import { pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";
import { askUnpressed } from "./fixtures/git-edit-drafts.js";
import { cardBroke, cardStands } from "./fixtures/review-card.js";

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
  /** The person reads the card, which stands still, and presses once: the Host asks nothing more. */
  const pressCard = async (button: string) => {
    const control = `document.querySelector('[data-host-review-slot] ${button}')`;
    await browser.waitFor(`${control}?.checkVisibility({ visibilityProperty: true }) && !${control}.disabled`);
    await cardStands(browser, `[data-host-review-slot] ${button}`);
    await browser.click(`[data-host-review-slot] ${button}`);
    if (await browser.evaluate("!!document.querySelector('[data-page-dialog=confirm]')")) assert.fail(`one press on the whole card is the decision: ${await cardBroke(browser)}`);
  };
  // How long a card may go unlooked at is counted between the Host's looks (S-47): a page that stands still while the button is down was seen by
  // nobody and is asked about, and the looks themselves, which take that long on a slow computer, are no reason to ask.
  const APPROVE = "[data-host-review-slot] [data-agent-review-approve]", asked = () => browser.evaluate<boolean>("!!document.querySelector('[data-page-dialog=confirm]')");
  const pressStalled = async () => {
    await cardStands(browser, APPROVE);
    await browser.evaluate(`void document.querySelector('${APPROVE}').addEventListener("pointerdown", () => { for (const end = performance.now() + 700; performance.now() < end;); }, { once: true })`);
    await browser.click(APPROVE);
    assert.equal(await asked(), true, "a card nobody could see until the press is asked about");
    await browser.click("[data-page-dialog=confirm] [type=button]");
    await browser.waitFor("!document.querySelector('[data-page-dialog=confirm]')");
  };
  const pressLookedAtSlowly = async () => {
    await browser.waitFor(`document.querySelector('${APPROVE}')?.disabled === false`);
    await cardStands(browser, APPROVE);
    // The wide look at the press, and the close one, which adds a sheet of its own.
    await browser.evaluate(`void (() => { const real = Document.prototype.elementFromPoint, sheets = document.adoptedStyleSheets.length, slow = window.slowLooks = { wide: 0, close: 0 };
      window.addEventListener("pointerdown", () => { Document.prototype.elementFromPoint = function (...at) {
        const look = this.adoptedStyleSheets.length > sheets ? "close" : "wide";
        if (!slow[look]) { slow[look]++; for (const end = performance.now() + 700; performance.now() < end;); }
        if (slow.close) Document.prototype.elementFromPoint = real;
        return real.apply(this, at); }; }, { capture: true, once: true }); })()`);
    await browser.click(APPROVE);
    assert.deepEqual([await asked(), await browser.evaluate("window.slowLooks")], [false, { wide: 1, close: 1 }], "the Host's own looks are no time the card went unseen");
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
  await child.waitFor("!document.querySelector('[data-git-index-action]').hidden");
  // Asked for by the page with nobody pressing there: what the person's own press on Git's page would approve waits on a card (decision 126 ③).
  const ask = (selector: string) => askUnpressed({ browser, frame: child }, selector);
  await ask("[data-git-index-action]");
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
  await pressStalled();
  assert.equal(git("diff", "--cached", "--name-only"), "", "nor does a press the page slept through");
  await pressLookedAtSlowly();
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
  try { await ask("[data-git-index-action]"); } catch(error){t.diagnostic(await child.evaluate("document.querySelector('[data-git-notice]').textContent"));throw error;}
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
    await ask("[data-git-commit]");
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
    await ask("[data-git-commit]");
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

// Work a plugin's own call hands to another plugin waits for the person's yes (S-agent-works). Workflows keeps a place for that card; the same page
// without one stands here for a plugin that keeps none.
test("S-47 a plugin's page that keeps no place for what waits for the person has it at its head: the notice leads there, the page gives way, one press decides, and it is never there twice", { timeout: 180_000 }, async t => {
  const WORKFLOWS = builtinPluginUuid("workflows"), HEAD = "[data-host-review-head]", APPROVE = "[data-agent-review-approve]:not([data-agent-review-remember])";
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome, projectPlugins: ["workflows", "coding"],
    prepareHome: async home => { await recordingTextModel(t, home, body => cogniaModelResponse((body.tools as unknown[] | undefined)?.length ? "March is right." : "Title")); } });
  if (!browser) return;
  const { origin, projectId, web, navigate, command, sessionId, homeDirectory } = browser, folder = join(homeDirectory, "figures"), project = `/projects/${projectId}`;
  await mkdir(folder);
  await setProjectDefaultFolder(web, projectId!, folder);
  const path = `${project}/api/plugins/${WORKFLOWS}/workflows`, LONG = "每一个数字都要找到来源，对不上的单独列出来，写清差多少、可能是哪一笔。\n不要改原来的表，只在旁边新建一页写结论。\n".repeat(6);
  const begin = async (instructions = "Check the figures.") => {
    const { workflow } = await web.post<{ workflow: Workflow }>(path, { title: "Figures", steps: [{ step_id: "step-check", type: "ai", how: "work", instructions, uses: [], role: { ref: { kind: "plugin", plugin_id: builtinPluginUuid("coding"), role_id: "builder" }, title: "执行" } }] });
    return web.post<RunView>(`${path}/${workflow.workflow_id}/runs`, {});
  }, done = async ({ run: { run_id } }: RunView) => {
    for (const end = Date.now() + 60_000; ; await new Promise(resolve => setTimeout(resolve, 100))) { const { run } = await web.get<RunView>(`${path}/runs/${run_id}`); if (run.steps[0]!.state === "done") return; assert.ok(Date.now() < end, JSON.stringify(run.steps)); }
  };
  // What the page asks of the shell for that card is held back until “keepNow”; everything else of it is as it ships.
  browser.observePageClient(WORKFLOWS, `const { reviews } = host; host = Object.create(host, { reviews: { value: { ...reviews, show: (place, query, options) => {
    if (!query.handing) return reviews.show(place, query, options);
    globalThis.keepNow = () => { void reviews.show(place, query, options); }; return Promise.resolve(); } } } });`);
  const page = await pluginFrameBrowser(t, browser, WORKFLOWS), shown = (selector: string) => browser.waitFor(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility({ visibilityProperty: true }) && !document.querySelector(${JSON.stringify(selector)}).disabled`);
  const cards = () => browser.evaluate<number>("[...document.querySelectorAll('[data-host-review-slot] [data-agent-review-item]')].filter(card => card.checkVisibility({ visibilityProperty: true })).length");
  const boxes = () => browser.evaluate<{ page: number; frame: number; bottom: number; end: number; head: number }>(`(() => { const frame = document.querySelector('iframe[data-plugin-frame="${WORKFLOWS}"]').getBoundingClientRect(), own = document.querySelector('iframe[data-plugin-frame="${WORKFLOWS}"]').parentElement.getBoundingClientRect(), head = document.querySelector('${HEAD}');
    return { page: Math.round(own.top), frame: Math.round(frame.top), bottom: Math.round(frame.bottom), end: Math.round(own.bottom), head: head?.checkVisibility() ? Math.round(head.getBoundingClientRect().bottom) : Math.round(own.top) }; })()`);
  await browser.setViewport(1440, 900);
  await navigate(() => command("Page.navigate", { url: `${origin}${project}/` }, sessionId));
  const first = await begin();
  // From wherever they are, by the notice that something waits.
  await browser.waitFor("document.querySelector('[data-bar-notices-count]')?.textContent === '1'");
  await browser.click("[data-bar-you]"); await browser.click("[data-bar-notices]");
  await browser.waitFor("document.querySelector('[data-notifications] [data-notice-open]')?.checkVisibility()");
  await browser.click("[data-notifications] [data-notice-open]");
  await browser.surfaceReady(WORKFLOWS);
  await shown(`${HEAD} ${APPROVE}`);
  assert.equal(await cards(), 1);
  assert.match(await browser.evaluate<string>(`document.querySelector('${HEAD}').textContent`), /Coding[^]*Check the figures\./u);
  assert.equal(await page.evaluate("document.querySelector('[data-agent-review-item]')"), null, "the page itself has none of it");
  const wide = await boxes();
  assert.ok(wide.head > wide.page && wide.frame === wide.head && wide.bottom === wide.end, `the page gives way, and nothing of it is covered: ${JSON.stringify(wide)}`);
  assert.equal(await page.evaluate("document.querySelector('[data-wf-list] .wf-row')?.checkVisibility()"), true);
  await browser.click("[data-directory-toggle]");
  await browser.waitFor("document.querySelector('[data-workspace]').dataset.directory === 'open'");
  const offset = await browser.evaluate<number>(`(() => {
    const card = document.querySelector('${HEAD}').firstElementChild.getBoundingClientRect();
    return (card.left + card.right - innerWidth) / 2;
  })()`);
  assert.ok(Math.abs(offset) <= 1, `review shifted ${offset}px when the directory opened`);
  await browser.click("[data-directory-toggle]");
  // On a phone the whole decision stands on the one screen, over the page, which is there again once the card is folded.
  const narrow = () => browser.evaluate<object>(`(() => { const head = document.querySelector('${HEAD}'), at = head.getBoundingClientRect(), page = head.parentElement.getBoundingClientRect(), scrolls = one => one.scrollHeight > one.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(one).overflowY);
    return { whole: head.hasAttribute('data-whole'), page: document.querySelector('iframe[data-plugin-frame="${WORKFLOWS}"]').inert, fills: at.left >= 0 && at.right <= 360 && Math.abs(at.bottom - page.bottom) <= 1 && head.scrollWidth <= head.clientWidth, scrolls: scrolls(head), within: [...head.querySelectorAll('*')].filter(scrolls).length }; })()`);
  await browser.setViewport(360, 740);
  await browser.waitFor(`document.querySelector('${HEAD}').hasAttribute('data-whole')`);
  assert.deepEqual(await narrow(), { whole: true, page: true, fills: true, scrolls: false, within: 0 });
  await browser.click(`${HEAD} [data-deck-fold]`);
  await browser.waitFor(`!document.querySelector('${HEAD}').hasAttribute('data-whole')`);
  const folded = await boxes();
  assert.ok(folded.frame === folded.head && folded.end - folded.head > 400 && !await browser.evaluate(`document.querySelector('iframe[data-plugin-frame="${WORKFLOWS}"]').inert`), JSON.stringify(folded));
  await browser.click(`${HEAD} [data-deck-fold]`);
  await cardStands(browser, `${HEAD} ${APPROVE}`);
  await browser.click(`${HEAD} ${APPROVE}`);
  if (await browser.evaluate("!!document.querySelector('[data-page-dialog=confirm]')")) assert.fail(`one press on the whole card is the decision: ${await cardBroke(browser)}`);
  await done(first);
  await browser.waitFor(`!document.querySelector('${HEAD}')?.checkVisibility()`);
  const after = await boxes();
  assert.deepEqual([after.frame, after.bottom, await browser.evaluate(`document.querySelector('iframe[data-plugin-frame="${WORKFLOWS}"]').inert || !!document.querySelector('[data-whole]')`)], [after.page, after.end, false], "the page has its room back");
  // A long task has all the room it needs: that scrolls once, as a page does, down to the last answer.
  const second = await begin(LONG);
  await browser.waitFor(`document.querySelector('${HEAD}')?.hasAttribute('data-whole')`);
  assert.deepEqual(await narrow(), { whole: true, page: true, fills: true, scrolls: true, within: 0 });
  await browser.evaluate(`document.querySelector('${HEAD}').scrollTop = 9999`);
  assert.equal(await browser.evaluate(`(() => { const last = document.querySelector('${HEAD} [data-deck-choice=skip]').getBoundingClientRect(); return document.elementFromPoint(last.left + 40, last.top + 8)?.closest('[data-deck-choice]')?.dataset.deckChoice; })()`), "skip");
  await browser.setViewport(1440, 900);
  await cardStands(browser, `${HEAD} ${APPROVE}`);
  await browser.click(`${HEAD} ${APPROVE}`);
  await done(second);
  // The page has begun to keep a place: the card is there, and there alone.
  const third = await begin();
  await shown(`${HEAD} ${APPROVE}`);
  await page.evaluate("keepNow()");
  await browser.waitFor(`!document.querySelector('${HEAD}')`);
  const kept = `[data-host-review-slot]:not(${HEAD}) ${APPROVE}`;
  await shown(kept);
  assert.equal(await cards(), 1);
  await cardStands(browser, kept);
  await browser.click(kept);
  await done(third);
  // One that keeps it from the start never has the shell's.
  browser.observePageClient(WORKFLOWS, "");
  await navigate(() => command("Page.navigate", { url: `${origin}${project}/?openPlugin=${WORKFLOWS}` }, sessionId));
  await browser.surfaceReady(WORKFLOWS);
  await browser.evaluate(`void (window.heads = 0, new MutationObserver(() => { if (document.querySelector('${HEAD}')) window.heads += 1; }).observe(document.documentElement, { subtree: true, childList: true }))`);
  await begin();
  await shown(kept);
  assert.deepEqual([await cards(), await browser.evaluate("window.heads")], [1, 0]);
});
