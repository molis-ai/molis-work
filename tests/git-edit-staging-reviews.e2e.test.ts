import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gitEditor, chooseConflict, edit, decide } from "./fixtures/git-edit-drafts.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

const chrome = sharedGoalChrome();
import test from "node:test";

test("129-2 Git opens a pinned change from its own directory and keeps it usable after collapse", { timeout: 120_000 }, async t => {
  const ctx = await gitEditor(t, false, chrome); if (!ctx) return;
  const { browser, root, frame, git } = ctx;
  await browser.setViewport(1536, 1000);
  const directory = await pluginFrameBrowser(t, browser, builtinPluginUuid("git") + ":changes");
  const path = join(root, "one.txt"), line = '<strong>literal</strong><script>window.ran=true</script>';
  await writeFile(path, line + "\n");
  await chmod(path, 0o755);
  await directory.click("[data-git-refresh]");
  await directory.click("[data-git-path]");
  await frame.waitFor("document.querySelector('[data-git-diff] .mw-diff-rows') && !document.querySelector('[data-git-index-action]').hidden", 30_000);
  assert.equal(await frame.evaluate("document.querySelector('[data-git-title]').textContent"), "one.txt");
  assert.ok(await frame.evaluate(`document.querySelector('[data-git-diff]').textContent.includes(${JSON.stringify(line)})`));
  assert.equal(await frame.evaluate("!!(window.ran || document.querySelector('[data-git-diff] script'))"), false);
  await frame.waitFor("document.querySelector('.mw-diff-notices')?.textContent.includes('新增执行权限')");
  await browser.setViewport(390, 844);
  await browser.click("[data-directory-show]");
  await browser.waitFor("document.querySelector('.is-directory-drawer-open #shell-directory-pane')?.checkVisibility()");
  await browser.click("[data-directory-toggle]");
  await browser.waitFor("!document.querySelector('#shell-directory-pane').checkVisibility()");
  await writeFile(path, "changed later\n");
  await frame.click("[data-git-close]");
  await frame.click("[data-git-reopen]");
  await frame.waitFor(`document.querySelector('[data-git-diff]').textContent.includes(${JSON.stringify(line)})`);
  assert.equal(git("diff", "--cached", "--name-only"), "");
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
