import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gitEditor, chooseConflict, edit, decide } from "./fixtures/git-edit-drafts.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
import test from "node:test";

test("129-2 Git opens the directory's selected change and keeps the pinned diff usable after collapse", { timeout: 120_000 }, async t => {
  const ctx = await gitEditor(t, false, chrome); if (!ctx) return;
  const { browser, root, frame, git } = ctx;
  const plugin = builtinPluginUuid("git");
  const path = join(root, "one.txt"), line = '<strong>literal</strong><script>window.ran=true</script>';
  await writeFile(path, line + "\n");
  await chmod(path, 0o755);
  const api = `/projects/${browser.projectId}/api/plugins/${plugin}`;
  const reads: string[] = [];
  browser.server.on("request", request => {
    const url = request.url?.split("?")[0];
    if (url === api + "/state" || url === api + "/diff" || url === api + "/invalidate") reads.push(url.slice(api.length));
  });

  await browser.setViewport(1440, 1000);
  await browser.reloadPage();
  await ctx.show();
  const stage = '[data-coding-companion=workbench][data-companion="' + builtinPluginUuid("git") + '"]';
  await frame.waitFor(`document.querySelector(${JSON.stringify(stage)})?.textContent.includes("查看工作区的改动")`);
  assert.equal(await frame.evaluate("!!(document.querySelector('[data-git-browser]') && document.querySelector('[data-git-results]'))"), true);
  assert.doesNotMatch(await frame.evaluate<string>("document.body.textContent"), /git\.stage\./);
  assert.deepEqual(await frame.evaluate("[t.text('git.commit.label'), document.querySelector('label[for=git-commit-message]').textContent]"),
    ["提交说明", "提交说明"], "Git renders the same word the shell and Coding must not receive");
  const row = `[data-directory-list] [data-directory-plugin="${plugin}"][title="one.txt"]`;
  const directory = "document.querySelector('[data-workspace]').dataset.directory";
  const showDirectory = async () => {
    await browser.click("[data-directory-toggle]");
    await browser.waitFor(`document.querySelector(${JSON.stringify(row)})?.checkVisibility()`);
    assert.equal(await browser.evaluate("!!document.querySelector('[data-directory-list] iframe, [data-git-list], [data-git-refresh], [data-git-path]')"), false);
    assert.equal(await browser.evaluate(`document.querySelector(${JSON.stringify(row)}).dataset.directoryRow`),
      await frame.evaluate("document.querySelector('[data-git-path]').dataset.gitPath"));
  };
  await showDirectory();
  assert.deepEqual(reads, ["/state"], "the read-only directory does not refresh the Git page or pin a change");
  assert.equal(await frame.evaluate("document.querySelector('[data-git-commit-message]').value"), "");
  await browser.click("[data-directory-toggle]");
  await browser.waitFor(`${directory} === 'closed'`);
  await frame.click("[data-git-branch-toggle]");
  await frame.waitFor("document.querySelector('[data-git-branch-name]').checkVisibility()");
  assert.equal(await frame.evaluate("document.querySelector('[data-git-branch]').textContent"), "main");
  await frame.click("[data-git-branch-toggle]");
  await edit(ctx, "commit-message", "Keep my draft");
  await browser.setViewport(1024, 900);
  await frame.evaluate("document.querySelector('[data-git-path]').focus()");
  await frame.waitFor("document.hasFocus() && document.activeElement.matches('[data-git-path]') && document.activeElement.textContent === 'one.txt'");
  assert.equal(await frame.evaluate("document.querySelector('[data-git-commit-message]').value"), "Keep my draft");
  const enter = async () => {
    const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
    await browser.command("Input.dispatchKeyEvent", { type: "keyDown", text: "\r", ...key }, browser.sessionId);
    await browser.command("Input.dispatchKeyEvent", { type: "keyUp", ...key }, browser.sessionId);
  };
  await enter();
  await frame.waitFor("document.querySelector('[data-git-diff] .mw-diff-rows') && !document.querySelector('[data-git-index-action]').hidden", 30_000);
  assert.equal(await frame.evaluate("document.querySelector('[data-git-title]').textContent"), "one.txt");
  assert.ok(await frame.evaluate(`document.querySelector('[data-git-diff]').textContent.includes(${JSON.stringify(line)})`));
  assert.equal(await frame.evaluate("!!(window.ran || document.querySelector('[data-git-diff] script'))"), false);
  await frame.waitFor("document.querySelector('.mw-diff-notices')?.textContent.includes('新增执行权限')");
  await browser.setViewport(390, 844);
  await showDirectory();
  await browser.waitFor(`${directory} === 'over'`);
  await browser.click("[data-directory-toggle]");
  await browser.waitFor(`${directory} === 'closed'`);
  await writeFile(path, "changed later\n");
  await frame.click("[data-git-close]");
  await frame.waitFor("document.activeElement.matches('[data-git-path]') && document.activeElement.textContent === 'one.txt'");
  await frame.click("[data-git-reopen]");
  await frame.waitFor(`document.querySelector('[data-git-diff]').textContent.includes(${JSON.stringify(line)})`);
  assert.deepEqual(reads, ["/state", "/diff"], "reopening reads the same pinned version without pinning the later edit");
  assert.equal(git("diff", "--cached", "--name-only"), "");

  // Reopen acts on the pinned selection. It is not a row that can open an independent tab.
  await frame.click("[data-git-close]");
  const tabs = "document.querySelectorAll('[data-titlebar-tabs] [data-tab-id]').length";
  const count = await browser.evaluate<number>(tabs);
  assert.ok(count > 0);
  const mouse = { ...await frame.point("[data-git-reopen]"), button: "left", clickCount: 1, modifiers: process.platform === "darwin" ? 4 : 2 };
  try { await browser.command("Input.dispatchMouseEvent", { type: "mousePressed", ...mouse }, browser.sessionId); }
  finally { await browser.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...mouse }, browser.sessionId); }
  await frame.waitFor(`document.querySelector('[data-git-results]').checkVisibility() && document.querySelector('[data-git-diff]').textContent.includes(${JSON.stringify(line)})`);
  assert.equal(await browser.evaluate(tabs), count);
  assert.deepEqual(reads, ["/state", "/diff"]);

  // A fresh compact page starts with the drawer closed and loads it on demand.
  reads.length = 0;
  await browser.reloadPage();
  await ctx.show();
  assert.equal(await browser.evaluate(directory), "closed");
  await showDirectory();
  await browser.waitFor(`${directory} === 'over'`);
  assert.deepEqual(reads, ["/state"]);
  await browser.click(row);
  await browser.waitFor(`${directory} === 'closed'`);
  await frame.waitFor("document.querySelector('[data-git-diff]').textContent.includes('changed later') && !document.querySelector('[data-git-index-action]').hidden");
  // The compact directory returns focus to its toggle. Once inside Git, Back and Enter stay with the selected file.
  assert.equal(await browser.evaluate("document.activeElement.matches('[data-directory-toggle]')"), true,
    await browser.evaluate<string>("document.activeElement.tagName + ' ' + document.activeElement.getAttributeNames().join(' ')"));
  assert.equal(await frame.evaluate("document.querySelector('[data-git-commit-message]').value"), "Keep my draft");
  assert.deepEqual(reads, ["/state", "/diff"], "choosing a file pins its current contents exactly once");
  await frame.click("[data-git-close]");
  await frame.waitFor("document.hasFocus() && document.activeElement.matches('[data-git-path]') && document.activeElement.textContent === 'one.txt'");
  await enter();
  await frame.waitFor("document.querySelector('[data-git-diff]').textContent.includes('changed later') && !document.querySelector('[data-git-index-action]').hidden");
  assert.equal(await frame.evaluate("document.hasFocus() && document.activeElement.matches('[data-git-close]')"), true);
  assert.deepEqual(reads, ["/state", "/diff", "/diff"]);

  // Select from the directory again after interacting inside the frame.
  await frame.click("[data-git-close]");
  await frame.waitFor("document.hasFocus() && document.activeElement.matches('[data-git-path]')");
  await showDirectory();
  await browser.waitFor(`${directory} === 'over'`);
  await browser.click(row);
  await browser.waitFor(`${directory} === 'closed'`);
  await frame.waitFor("document.querySelector('[data-git-results]').checkVisibility() && document.querySelector('[data-git-diff]').textContent.includes('changed later') && !document.querySelector('[data-git-index-action]').hidden");
  assert.equal(await browser.evaluate("document.activeElement.matches('[data-directory-toggle]')"), true);
  assert.deepEqual(reads, ["/state", "/diff", "/diff", "/diff"]);
});

for (const reply of ["success", "failure"] as const) test(`QEA-78 git keeps the later file's diff and action when an earlier staging review ${reply} arrives`,{timeout:120_000},async t=>{
  const ctx=await gitEditor(t,false,chrome);if(!ctx)return;
  const {frame,root,git}=ctx;
  await writeFile(join(root,"one.txt"),"changed one\n");await writeFile(join(root,"two.txt"),"changed two\n");
  await frame.click('[data-git-refresh]');await ctx.show();
  const row=(name:string)=>'[data-git-path='+JSON.stringify(JSON.stringify([[name],"worktree"]))+']';
  await frame.click(row("one.txt"));
  await frame.waitFor("document.querySelector('[data-git-title]').textContent==='one.txt' && !document.querySelector('[data-git-index-action]').hidden && document.querySelector('[data-git-results]').getAttribute('aria-busy')==='false'");
  await frame.evaluate(`{const request=molisWorkRequest;window.molisWorkRequest=Object.assign(async(url,options)=>{const value=await request(url,options);if(String(url).endsWith('/prepare-index')||options?.body?.reference?.capability_id==='git.prepare-index'){window.reviewReplyHeld=true;await new Promise(resolve=>window.releaseReviewReply=resolve);window.reviewReplyDelivered=true;if(${JSON.stringify(reply)}==="failure")throw new Error("qea-old-index-reply");}return value;},request);}`);
  await frame.click('[data-git-index-action]');await frame.waitFor("window.reviewReplyHeld===true", 30_000);
  try {
    await frame.click("[data-git-close]");
    await frame.click(row("two.txt"));
    await frame.waitFor("document.querySelector('[data-git-title]').textContent==='two.txt' && !document.querySelector('[data-git-index-action]').hidden && document.querySelector('[data-git-results]').getAttribute('aria-busy')==='false'");
    assert.equal(git("diff","--cached","--name-only"),"","preparing a review never stages the file by itself");
  } finally {await frame.evaluate("releaseReviewReply()");}
  await frame.waitFor("!document.querySelector('[data-git-index-action]').disabled");
  await frame.waitFor("window.reviewReplyDelivered===true");
  assert.deepEqual(await frame.evaluate("[document.querySelector('[data-git-title]').textContent,document.querySelector('[data-git-index-action]').hidden]"),["two.txt",false],"the earlier reply does not take away the later file's action");
  await decide(ctx, "approve");
  await frame.waitFor("document.querySelector('[data-git-group=staged]')?.textContent.includes('one.txt')", 30_000);
  assert.equal(git("diff", "--cached", "--name-only"), "one.txt", "the accepted old review still writes only its original file");
  assert.deepEqual(await frame.evaluate("[document.querySelector('[data-git-title]').textContent,document.querySelector('[data-git-index-action]').hidden]"), ["two.txt", false]);
});

test(`QEA-78 git retries an unknown staging response with the original operation and writes only once`, { timeout: 120_000 }, async t => {
  const ctx = await gitEditor(t, false, chrome); if (!ctx) return;
  const { frame, root, browser, git } = ctx;
  await writeFile(join(root, "one.txt"), "retry original staging review\n");
  await frame.click("[data-git-refresh]"); await ctx.show();
  await frame.click("[data-git-path]");
  await frame.waitFor("!document.querySelector('[data-git-index-action]').hidden && document.querySelector('[data-git-results]').getAttribute('aria-busy')==='false'");
  await frame.evaluate(`{
    const request = molisWorkRequest; window.preparedOperations = [];
    window.molisWorkRequest = Object.assign(async (url, options) => {
      const preparing = String(url).endsWith('/prepare-index') || options?.body?.reference?.capability_id === 'git.prepare-index';
      if (preparing) preparedOperations.push((options.body.input ?? options.body).operation_id);
      const value = await request(url, options);
      if (preparing && preparedOperations.length === 1) throw new Error('qea-staging-reply-lost');
      return value;
    }, request);
  }`);
  await frame.click("[data-git-index-action]");
  await frame.waitFor("document.querySelector('[data-git-notice]').textContent.includes('qea-staging-reply-lost') && !document.querySelector('[data-git-index-action]').disabled");
  await frame.click("[data-git-index-action]");
  await frame.waitFor("document.querySelector('[data-git-index-action]').hidden");
  const ids = await frame.evaluate<string[]>("preparedOperations");
  assert.equal(ids.length, 2); assert.equal(ids[0], ids[1], "an explicit retry uses the original identity");
  const reviews = await browser.web.get<{ reviews: Array<{ request: { operation?: { kind: string } } }> }>(`/projects/${browser.projectId}/api/agent/reviews?status=pending`);
  assert.equal(reviews.reviews.filter(row => row.request.operation?.kind === "git-index").length, 1);
  assert.equal(git("diff", "--cached", "--name-only"), "");
  await decide(ctx, "approve");
  await frame.waitFor("document.querySelector('[data-git-group=staged]')?.textContent.includes('one.txt')", 30_000);
  assert.equal(git("show", ":one.txt"), "retry original staging review");
});

test(`QEA-77 QEA-78 git returns to a usable directory after switching away from a conflict and a fixed diff`, { timeout: 120_000 }, async t => {
  const ctx = await gitEditor(t, true, chrome); if (!ctx) return;
  const { frame, browser } = ctx;
  await browser.setViewport(1440, 1000);
  const roundTrip = async () => {
    await browser.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("goals")}"]`);
    await browser.waitFor(`document.body.dataset.desktopSurface === '${builtinPluginUuid("goals")}'`);
    await browser.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("git")}"]`);
    await browser.waitFor(`document.body.dataset.desktopSurface === '${builtinPluginUuid("git")}'`);
    await ctx.show();
    assert.equal(await frame.evaluate("document.querySelector('[data-git-results]').hidden"), true, "no abandoned heading or disabled result remains after re-entry");
    assert.equal(await frame.evaluate("document.querySelector('[data-git-browser]').checkVisibility()"), true);
  };
  await chooseConflict(frame, 1); await frame.waitFor("!document.querySelector('[data-git-conflict-text]').disabled");
  await edit(ctx, "conflict-text", "Draft retained through actual navigation\n");
  await roundTrip();
  await chooseConflict(frame, 1); await frame.waitFor("!document.querySelector('[data-git-conflict-text]').disabled");
  assert.equal(await frame.evaluate("document.querySelector('[data-git-conflict-text]').value"), "Draft retained through actual navigation\n");
  await frame.click("[data-git-close]");
  ctx.git("merge", "--abort");
  await writeFile(join(ctx.root, "one.txt"), "Changed after the merge was aborted\n");
  await frame.click("[data-git-refresh]"); await ctx.show();
  await frame.click("[data-git-path]"); await frame.waitFor("!document.querySelector('[data-git-index-action]').hidden");
  await roundTrip();
  await frame.click("[data-git-reopen]");
  await frame.waitFor("!document.querySelector('[data-git-index-action]').hidden && document.querySelector('[data-git-results]').getAttribute('aria-busy')==='false'");
  assert.equal(await frame.evaluate("document.querySelector('[data-git-title]').textContent"), "one.txt");
  assert.equal(ctx.git("diff", "--cached", "--name-only"), "", "navigation and reopening do not stage the file");
});

test("SLIM-15 Git blocks unresolved default and custom markers in the shipped editor and preserves ordinary lines", { timeout: 120_000 }, async t => {
  const ctx = await gitEditor(t, true, chrome); if (!ctx) return;
  const { frame, root } = ctx;
  const disk = await readFile(join(root, "one.txt"), "utf8");
  await chooseConflict(frame, 1);
  await frame.waitFor("!document.querySelector('[data-git-conflict-text]').disabled");
  const value = () => frame.evaluate("document.querySelector('[data-git-conflict-text]').value");
  const disabled = () => frame.evaluate("document.querySelector('[data-git-conflict-resolve]').disabled");
  const pick = "[data-git-conflict-picks] button:first-of-type";
  assert.equal(await value(), disk);
  assert.equal(await disabled(), true);
  await frame.click(pick);
  assert.equal(await value(), "current one.txt\n");
  assert.equal(await disabled(), false);

  await edit(ctx, "conflict-text", [
    "<<<<<<<<<<< HEAD", "current", "<<<<<<< example", "===========", "incoming", ">>>>>>>>>>> incoming", "",
  ].join("\n"));
  assert.equal(await disabled(), true);
  await frame.click(pick);
  assert.equal(await value(), "current\n<<<<<<< example\n");
  assert.equal(await disabled(), false);
  assert.equal(await readFile(join(root, "one.txt"), "utf8"), disk, "choosing a side only edits the draft");
});
