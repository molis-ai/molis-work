import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gitEditor, chooseConflict, edit, decide } from "./fixtures/git-edit-drafts.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
import test from "node:test";

test("129-2 Git opens the directory's selected change, reads it as it is then, and keeps the list and the draft through a narrow page", { timeout: 120_000 }, async t => {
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
  const shown = (text: string) => frame.waitFor(`document.querySelector('[data-git-diff]').textContent.includes(${JSON.stringify(text)}) && !document.querySelector('[data-git-index-action]').hidden`, 30_000);

  // A wide page opens the first change by itself; a narrow one starts at its list.
  await browser.setViewport(1440, 1000);
  await browser.reloadPage();
  await ctx.show();
  await shown(line);
  assert.deepEqual(reads, ["/state", "/diff"]);
  assert.equal(await frame.evaluate("!!(window.ran || document.querySelector('[data-git-diff] script'))"), false);
  await frame.waitFor("document.querySelector('.mw-diff-notices')?.textContent.includes('新增执行权限')");
  assert.doesNotMatch(await frame.evaluate<string>("document.body.textContent"), /git\.[a-z]+\./);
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
  assert.deepEqual(reads, ["/state", "/diff"], "the read-only directory does not refresh the Git page or pin a change");
  await browser.click("[data-directory-toggle]");
  await browser.waitFor(`${directory} === 'closed'`);
  await frame.click("[data-git-branch-toggle]");
  await frame.waitFor("document.activeElement.matches('[data-git-branch-name]')");
  assert.equal(await frame.evaluate("document.querySelector('.git-b.is-cur [data-git-branch-switch]').dataset.gitBranchSwitch"), "main");
  await frame.click("[data-git-branch-toggle]");
  await edit(ctx, "commit-message", "Keep my draft");

  // Opening the same file unchanged shows the copy already kept.
  const version = "JSON.stringify(document.querySelector('[data-git-title]').textContent)";
  await frame.click("[data-git-path]"); await shown(line);
  assert.equal(await frame.evaluate(version), '"one.txt"');
  assert.equal(git("diff", "--cached", "--name-only"), "");

  // A fresh compact page starts at its list, with the directory closed, and reads a file when it is asked for.
  await writeFile(path, "changed later\n");
  await browser.setViewport(390, 844);
  reads.length = 0;
  await browser.reloadPage();
  await ctx.show();
  assert.equal(await browser.evaluate(directory), "closed");
  await showDirectory();
  await browser.waitFor(`${directory} === 'over'`);
  assert.deepEqual(reads, ["/state"]);
  await browser.click(row);
  await browser.waitFor(`${directory} === 'closed'`);
  await shown("changed later");
  // The compact directory returns focus to its toggle. Once inside Git, Back and Enter stay with the selected file.
  assert.equal(await browser.evaluate("document.activeElement.matches('[data-directory-toggle]')"), true,
    await browser.evaluate<string>("document.activeElement.tagName + ' ' + document.activeElement.getAttributeNames().join(' ')"));
  assert.equal(await frame.evaluate("document.querySelector('[data-git-commit-message]').value"), "Keep my draft");
  assert.deepEqual(reads, ["/state", "/diff"], "choosing a file reads its current contents exactly once");
  assert.equal(await frame.evaluate("document.querySelector('[data-git-list]').checkVisibility()"), false, "one side at a time");
  await frame.click("[data-git-close]");
  await frame.waitFor("document.hasFocus() && document.activeElement.matches('[data-git-path]') && document.activeElement.querySelector('strong').textContent === 'one.txt'");
  const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
  await browser.command("Input.dispatchKeyEvent", { type: "keyDown", text: "\r", ...key }, browser.sessionId);
  await browser.command("Input.dispatchKeyEvent", { type: "keyUp", ...key }, browser.sessionId);
  await shown("changed later");
  assert.equal(await frame.evaluate("document.hasFocus() && document.activeElement.matches('[data-git-close]')"), true);
  assert.deepEqual(reads, ["/state", "/diff", "/diff"]);
});

test("91B-3 Git stages every change under one review, leaves out what it cannot show, and goes on to the commit", { timeout: 120_000 }, async t => {
  const ctx = await gitEditor(t, false, chrome); if (!ctx) return;
  const { browser, frame, root, git } = ctx;
  await writeFile(join(root, "one.txt"), "changed one\n"); await writeFile(join(root, "two.txt"), "changed two\n");
  await writeFile(join(root, "new.txt"), "new file\n"); await writeFile(join(root, "logo.png"), Buffer.from([137, 80, 0, 1]));
  await browser.setViewport(1440, 1000);
  await frame.click("[data-git-refresh]"); await ctx.show();
  // The picture sorts first and has no comparison, so the page opens the next file on its own.
  await frame.waitFor("document.querySelector('[data-git-title]').textContent === 'new.txt' && !document.querySelector('[data-git-index-action]').hidden", 30_000);
  const staged = () => git("diff", "--cached", "--name-only").split("\n").filter(Boolean);

  // Two of them first, picked in the list.
  for (const name of ["one.txt", "two.txt"]) await frame.click(`[data-git-group=changes] [title="${name}"] .mw-check`);
  assert.equal(await frame.evaluate("document.querySelector('[data-git-all=stage]').textContent"), "暂存这 2 个");
  await frame.click("[data-git-all=stage]");
  await browser.waitFor("document.querySelectorAll('[data-host-review-slot] .agent-review-changed').length === 2");
  assert.match(await browser.evaluate<string>("document.querySelector('[data-host-review-slot] .agent-review-changed').textContent"), /one\.txt.*\+1.*−1.*base one\.txt.*changed one/su);
  assert.deepEqual(staged(), [], "asking changes nothing");
  // While one waits, another file can still be read; nothing else can be asked for.
  await frame.click('[data-git-group=changes] [title="new.txt"]');
  await frame.waitFor("document.querySelector('[data-git-diff]').textContent.includes('new file') && !document.querySelector('[data-git-index-action]').hidden");
  assert.deepEqual(await frame.evaluate("[document.querySelector('[data-git-index-action]').disabled, document.querySelector('[data-git-all=stage]').disabled, document.querySelector('[data-git-waiting]').checkVisibility()]"), [true, true, true]);
  await frame.click("[data-git-waiting]");
  await decide(ctx, "approve");
  await frame.waitFor("document.querySelector('[data-git-group=staged] [data-git-count]').textContent === '2' && document.querySelector('[data-git-title]').textContent === 'new.txt'", 30_000);
  assert.deepEqual(staged(), ["one.txt", "two.txt"]);

  // Then everything that is left; the card names the picture it leaves alone.
  await frame.click("[data-git-all=stage]");
  await browser.waitFor("document.querySelector('[data-host-review-slot]')?.textContent.includes('没有包括') && document.querySelector('[data-host-review-slot]').textContent.includes('logo.png')");
  await decide(ctx, "approve");
  await frame.waitFor("document.querySelector('[data-git-group=staged] [data-git-count]').textContent === '3'", 30_000);
  assert.deepEqual(staged(), ["new.txt", "one.txt", "two.txt"]);

  await edit(ctx, "commit-message", "All three");
  await frame.click("[data-git-commit]");
  await decide(ctx, "approve");
  await frame.waitFor("document.querySelector('[data-git-done-title]').checkVisibility() && document.querySelector('[data-git-done-what]').textContent.includes('All three')", 30_000);
  assert.equal(git("show", "--name-only", "--format=%s", "HEAD"), "All three\n\nnew.txt\none.txt\ntwo.txt");
  assert.equal(await frame.evaluate("document.querySelector('[data-git-commit-message]').value"), "");
});

const openFile = (name: string) => `[data-git-group=changes] [title="${name}"]`;
const readable = (name: string) => `document.querySelector('[data-git-title]').textContent==='${name}' && !document.querySelector('[data-git-index-action]').hidden && document.querySelector('[data-git-results]').getAttribute('aria-busy')==='false'`;

for (const reply of ["success", "failure"] as const) test(`QEA-78 git keeps the later file's diff when an earlier staging review ${reply} arrives`,{timeout:120_000},async t=>{
  const ctx=await gitEditor(t,false,chrome);if(!ctx)return;
  const {browser,frame,root,git}=ctx;
  await writeFile(join(root,"one.txt"),"changed one\n");await writeFile(join(root,"two.txt"),"changed two\n");
  await browser.setViewport(1440, 1000);
  await frame.click('[data-git-refresh]');await ctx.show();
  await frame.waitFor(readable("one.txt"), 30_000);
  await frame.evaluate(`{const request=molisWorkRequest;window.molisWorkRequest=Object.assign(async(url,options)=>{const value=await request(url,options);if(String(url).endsWith('/prepare-index')||options?.body?.reference?.capability_id==='git.prepare-index'){window.reviewReplyHeld=true;await new Promise(resolve=>window.releaseReviewReply=resolve);window.reviewReplyDelivered=true;if(${JSON.stringify(reply)}==="failure")throw new Error("qea-old-index-reply");}return value;},request);}`);
  await frame.click('[data-git-index-action]');await frame.waitFor("window.reviewReplyHeld===true", 30_000);
  try {
    await frame.click(openFile("two.txt"));
    await frame.waitFor(readable("two.txt"));
    assert.equal(git("diff","--cached","--name-only"),"","preparing a review never stages the file by itself");
  } finally {await frame.evaluate("releaseReviewReply()");}
  await frame.waitFor("window.reviewReplyDelivered===true && !document.querySelector('[data-git-waiting]').hidden", 30_000);
  assert.equal(await frame.evaluate("document.querySelector('[data-git-title]').textContent"),"two.txt","the earlier reply does not take the later file away");
  // Both ways the review exists at the Host, and the page knows it waits: one operation at a time.
  assert.equal(await frame.evaluate("document.querySelector('[data-git-index-action]').disabled"), true);
  await frame.click("[data-git-waiting]");
  await decide(ctx, "approve");
  await frame.waitFor("document.querySelector('[data-git-group=staged]')?.textContent.includes('one.txt')", 30_000);
  assert.equal(git("diff", "--cached", "--name-only"), "one.txt", "the accepted old review still writes only its original file");
  await frame.waitFor(readable("two.txt") + " && !document.querySelector('[data-git-index-action]').disabled", 30_000);
});

test(`QEA-78 git finds the review of a lost staging response, or retries it as the original operation, and writes only once`, { timeout: 120_000 }, async t => {
  const ctx = await gitEditor(t, false, chrome); if (!ctx) return;
  const { frame, root, browser, git } = ctx;
  await writeFile(join(root, "one.txt"), "retry original staging review\n");
  await frame.click("[data-git-refresh]"); await ctx.show();
  await frame.click("[data-git-path]");
  await frame.waitFor(readable("one.txt"), 30_000);
  await frame.evaluate(`{
    const request = molisWorkRequest; window.preparedOperations = [];
    window.molisWorkRequest = Object.assign(async (url, options) => {
      const preparing = String(url).endsWith('/prepare-index') || options?.body?.reference?.capability_id === 'git.prepare-index';
      if (String(url).includes('operation_id=') && preparedOperations.length === 1) throw new Error('qea-record-unreadable');
      if (preparing) preparedOperations.push((options.body.input ?? options.body).operation_id);
      const value = await request(url, options);
      if (preparing && preparedOperations.length === 1) throw new Error('qea-staging-reply-lost');
      return value;
    }, request);
  }`);
  await frame.click("[data-git-index-action]");
  await frame.waitFor("document.querySelector('[data-git-notice]').textContent.includes('qea-staging-reply-lost') && !document.querySelector('[data-git-index-action]').disabled");
  await frame.click("[data-git-index-action]");
  await frame.waitFor("document.querySelector('[data-git-reviews]').checkVisibility()");
  const ids = await frame.evaluate<string[]>("preparedOperations");
  assert.equal(ids.length, 2); assert.equal(ids[0], ids[1], "an explicit retry uses the original identity");
  const reviews = await browser.web.get<{ reviews: Array<{ request: { operation?: { kind: string } } }> }>(`/projects/${browser.projectId}/api/agent/reviews?status=pending`);
  assert.equal(reviews.reviews.filter(row => row.request.operation?.kind === "git-index").length, 1);
  assert.equal(git("diff", "--cached", "--name-only"), "");
  await decide(ctx, "approve");
  await frame.waitFor("document.querySelector('[data-git-group=staged]')?.textContent.includes('one.txt')", 30_000);
  assert.equal(git("show", ":one.txt"), "retry original staging review");

  // With its record readable, a lost answer needs no second try.
  await frame.evaluate("{const request=molisWorkRequest;let lost=false;window.molisWorkRequest=Object.assign(async(url,options)=>{const value=await request(url,options);if(String(url).endsWith('/prepare-index')&&!lost){lost=true;throw new Error('qea-staging-reply-lost');}return value;},request);}");
  await frame.click("[data-git-group=staged] [data-git-path]");
  await frame.waitFor(readable("one.txt"), 30_000);
  await frame.click("[data-git-index-action]");
  await decide(ctx, "approve");
  await frame.waitFor("document.querySelector('[data-git-group=staged]').hidden", 30_000);
  assert.equal(git("diff", "--cached", "--name-only"), "");
});

const settled = "!document.querySelector('[data-git-conflict-text]').disabled";
const raw = async (frame: NonNullable<Awaited<ReturnType<typeof gitEditor>>>["frame"]) => { await frame.click("[data-git-conflict-raw]"); await frame.waitFor("document.querySelector('[data-git-conflict-text]').checkVisibility()"); };

test(`QEA-77 QEA-78 git comes back to the conflict or the file it had open after switching away`, { timeout: 120_000 }, async t => {
  const ctx = await gitEditor(t, true, chrome); if (!ctx) return;
  const { frame, browser } = ctx;
  await browser.setViewport(1440, 1000);
  const roundTrip = async () => {
    await browser.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("goals")}"]`);
    await browser.waitFor(`document.body.dataset.desktopSurface === '${builtinPluginUuid("goals")}'`);
    await browser.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("git")}"]`);
    await browser.waitFor(`document.body.dataset.desktopSurface === '${builtinPluginUuid("git")}'`);
    await ctx.show();
  };
  await chooseConflict(frame, 1); await frame.waitFor(settled);
  await raw(frame);
  await edit(ctx, "conflict-text", "Draft retained through actual navigation\n");
  await roundTrip();
  await frame.waitFor(settled);
  assert.deepEqual(await frame.evaluate("[document.querySelector('[data-git-title]').textContent, document.querySelector('[data-git-conflict-text]').value]"), ["one.txt", "Draft retained through actual navigation\n"]);
  ctx.git("merge", "--abort");
  await writeFile(join(ctx.root, "one.txt"), "Changed after the merge was aborted\n");
  await frame.click("[data-git-refresh]"); await ctx.show();
  await frame.waitFor(readable("one.txt"), 30_000);
  await roundTrip();
  await frame.waitFor(readable("one.txt"), 30_000);
  assert.equal(await frame.evaluate("document.querySelector('[data-git-diff]').textContent.includes('Changed after the merge was aborted')"), true);
  assert.equal(ctx.git("diff", "--cached", "--name-only"), "", "navigation does not stage the file");
});

test("SLIM-15 Git blocks unresolved default and custom markers in the shipped editor and preserves ordinary lines", { timeout: 120_000 }, async t => {
  const ctx = await gitEditor(t, true, chrome); if (!ctx) return;
  const { frame, root } = ctx;
  const disk = await readFile(join(root, "one.txt"), "utf8");
  await chooseConflict(frame, 1);
  await frame.waitFor(settled);
  const value = () => frame.evaluate("document.querySelector('[data-git-conflict-text]').value");
  const disabled = () => frame.evaluate("document.querySelector('[data-git-conflict-resolve]').disabled");
  const take = "[data-git-conflict-places] [data-git-take=ours]";
  assert.equal(await value(), disk);
  assert.equal(await disabled(), true);
  await frame.click(take);
  assert.equal(await value(), "current one.txt\n");
  assert.equal(await disabled(), false);
  // A choice can be taken back, and made the other way.
  await frame.click("[data-git-again]");
  assert.equal(await value(), disk);
  await frame.click("[data-git-conflict-places] [data-git-take=both]");
  assert.equal(await value(), "current one.txt\nincoming one.txt\n");
  await frame.click("[data-git-again]");
  await frame.click("[data-git-conflict-places] [data-git-write]");
  await frame.evaluate("{const own=document.querySelector('[data-git-own]');own.value='written here';own.dispatchEvent(new Event('input',{bubbles:true}));}");
  await frame.click("[data-git-own-use]");
  assert.equal(await value(), "written here\n");

  await edit(ctx, "conflict-text", [
    "<<<<<<<<<<< HEAD", "current", "<<<<<<< example", "===========", "incoming", ">>>>>>>>>>> incoming", "",
  ].join("\n"));
  assert.equal(await disabled(), true);
  await frame.click(take);
  assert.equal(await value(), "current\n<<<<<<< example\n");
  assert.equal(await disabled(), false);
  assert.equal(await readFile(join(root, "one.txt"), "utf8"), disk, "choosing a side only edits the draft");
});
