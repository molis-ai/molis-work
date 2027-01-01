import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { askUnpressed, gitEditor, chooseConflict, edit, decide, toList } from "./fixtures/git-edit-drafts.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
import test from "node:test";

test("129-2 Git opens the directory's selected change, reads it as it is then, and keeps the list and the draft through a narrow page", { timeout: 180_000 }, async t => {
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

  // The page starts at its list; an open file takes the list's place at every width.
  await browser.setViewport(1440, 1000);
  await browser.reloadPage();
  await ctx.show();
  assert.deepEqual(reads, ["/state"]);
  await frame.click("[data-git-path]");
  await shown(line);
  assert.deepEqual(reads, ["/state", "/diff"]);
  assert.deepEqual(await frame.evaluate("['browser', 'results'].map(part => document.querySelector('[data-git-' + part + ']').checkVisibility())"), [false, true]);
  assert.equal(await frame.evaluate("!!(window.ran || document.querySelector('[data-git-diff] script'))"), false);
  await frame.waitFor("document.querySelector('.mw-diff-notices')?.textContent.includes('新增执行权限')");
  assert.doesNotMatch(await frame.evaluate<string>("['browser', 'results', 'branches', 'quiet'].map(part => document.querySelector('[data-git-' + part + ']').textContent).join(' ')"), /git\.[a-z]+\./);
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
  await browser.waitFor(`document.querySelector(${JSON.stringify(row)}).getAttribute('aria-current') === 'page'`);
  await browser.click("[data-directory-toggle]");
  await browser.waitFor(`${directory} === 'closed'`);
  await toList(frame);
  await frame.click("[data-git-branch-toggle]");
  await frame.waitFor("document.activeElement.matches('[data-git-branch-name]')");
  assert.equal(await frame.evaluate("document.querySelector('.git-b.is-cur [data-git-branch-switch]').dataset.gitBranchSwitch"), "main");
  await frame.click("[data-git-branch-toggle]");
  await edit(ctx, "commit-message", "Keep my draft");

  // After working inside the page, a file chosen in the directory still opens.
  await showDirectory();
  await browser.click(row);
  await shown(line);
  assert.equal(await frame.evaluate("document.querySelector('[data-git-title]').textContent"), "one.txt");
  assert.equal(git("diff", "--cached", "--name-only"), "", "reading a file stages nothing");
  await browser.click("[data-directory-toggle]");
  await browser.waitFor(`${directory} === 'closed'`);

  // A reload comes back to the file that was open, as it is now. The directory stays closed.
  await writeFile(path, "changed later\n");
  await browser.setViewport(390, 844);
  reads.length = 0;
  await browser.reloadPage();
  await ctx.show();
  await shown("changed later");
  assert.equal(await browser.evaluate(directory), "closed");
  assert.deepEqual(reads, ["/state", "/diff"]);
  await toList(frame);
  reads.length = 0;
  await showDirectory();
  await browser.waitFor(`${directory} === 'over'`);
  assert.deepEqual(reads, []);
  await browser.click(row);
  await browser.waitFor(`${directory} === 'closed'`);
  await shown("changed later");
  // The compact directory returns focus to its toggle. Once inside Git, Back and Enter stay with the selected file.
  assert.equal(await browser.evaluate("document.activeElement.matches('[data-directory-toggle]')"), true,
    await browser.evaluate<string>("document.activeElement.tagName + ' ' + document.activeElement.getAttributeNames().join(' ')"));
  assert.equal(await frame.evaluate("document.querySelector('[data-git-commit-message]').value"), "Keep my draft");
  assert.deepEqual(reads, ["/diff"], "choosing a file reads its current contents exactly once");
  assert.equal(await frame.evaluate("document.querySelector('[data-git-list]').checkVisibility()"), false, "one page at a time");
  await frame.click("[data-git-close]");
  await frame.waitFor("document.hasFocus() && document.activeElement.matches('[data-git-path]') && document.activeElement.querySelector('strong').textContent === 'one.txt'");
  const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
  await browser.command("Input.dispatchKeyEvent", { type: "keyDown", text: "\r", ...key }, browser.sessionId);
  await browser.command("Input.dispatchKeyEvent", { type: "keyUp", ...key }, browser.sessionId);
  await shown("changed later");
  assert.equal(await frame.evaluate("document.hasFocus() && document.activeElement.matches('[data-git-close]')"), true);
  assert.deepEqual(reads, ["/diff", "/diff"]);
});

test("91B-3 Git stages the picked changes and then the rest at a press, says what it leaves alone, commits at a press and takes the commit back", { timeout: 180_000 }, async t => {
  const ctx = await gitEditor(t, false, chrome); if (!ctx) return;
  const { browser, frame, root, git } = ctx;
  await writeFile(join(root, "one.txt"), "changed one\n"); await writeFile(join(root, "two.txt"), "changed two\n");
  await writeFile(join(root, "new.txt"), "new file\n"); await writeFile(join(root, "logo.png"), Buffer.from([137, 80, 0, 1]));
  await browser.setViewport(1440, 1000);
  await frame.click("[data-git-refresh]"); await ctx.show();
  await frame.waitFor("document.querySelectorAll('[data-git-group=changes] [data-git-path]').length === 4", 30_000);
  const staged = () => git("diff", "--cached", "--name-only").split("\n").filter(Boolean);

  // The row action only moves that file. The list stays on screen and the reverse action is available there.
  const single = (action: string) => `[data-git-path][title="one.txt"] [data-git-single="${action}"]`;
  for (const [action, next, expected] of [["stage", "unstage", ["one.txt"]], ["unstage", "stage", []]] as const) {
    await frame.click(single(action));
    await frame.waitFor(`document.querySelector('${single(next)}')?.checkVisibility() && !document.querySelector('${single(next)}').disabled`, 30_000);
    assert.deepEqual(staged(), expected);
    assert.equal(await frame.evaluate("document.querySelector('[data-git-results]').checkVisibility()"), false);
  }

  // Two of them first, picked in the list.
  // A row shows its box once the pointer is on it.
  for (const name of ["one.txt", "two.txt"]) await frame.evaluate(`document.querySelector('[data-git-group=changes] [title="${name}"] .mw-check').click()`);
  assert.equal(await frame.evaluate("document.querySelector('[data-git-all=stage]').textContent"), "暂存已选的 2 个");
  // Asked for by the page with nobody pressing, it waits on its card.
  await askUnpressed(ctx, "[data-git-all=stage]");
  await browser.waitFor("document.querySelectorAll('[data-host-review-slot] .agent-review-changed').length === 2");
  assert.match(await browser.evaluate<string>("document.querySelector('[data-host-review-slot] .agent-review-changed').textContent"), /one\.txt.*\+1.*−1.*base one\.txt.*changed one/su);
  assert.deepEqual(staged(), [], "asking changes nothing");
  // While one waits, another file can still be read; nothing else can be asked for.
  await toList(frame);
  await frame.click('[data-git-group=changes] [title="new.txt"]');
  await frame.waitFor("document.querySelector('[data-git-diff]').textContent.includes('new file') && !document.querySelector('[data-git-index-action]').hidden");
  assert.equal(await frame.evaluate("document.querySelector('[data-git-index-action]').disabled"), true);
  await toList(frame);
  assert.deepEqual(await frame.evaluate("[document.querySelector('[data-git-all=stage]').disabled, document.querySelector('[data-git-waiting]').checkVisibility()]"), [true, true]);
  await frame.click("[data-git-waiting]");
  await decide(ctx, "reject");
  await frame.waitFor("document.querySelector('[data-git-browser]').checkVisibility() && !document.querySelector('[data-git-all=stage]').disabled", 30_000);
  assert.deepEqual(staged(), []);
  // The person's own press is the approval: no card, and it ends at the list it was pressed in.
  await frame.click("[data-git-all=stage]");
  await frame.waitFor("document.querySelector('[data-git-group=staged] [data-git-count]').textContent === '2' && document.querySelector('[data-git-browser]').checkVisibility()", 30_000);
  assert.deepEqual(staged(), ["one.txt", "two.txt"]);

  // Then everything that is left; the page names the picture it leaves alone.
  await frame.click("[data-git-all=stage]");
  await frame.waitFor("document.querySelector('[data-git-group=staged] [data-git-count]').textContent === '3' && document.querySelector('[data-git-sc-status]')?.textContent.includes('logo.png')", 30_000);
  assert.deepEqual(staged(), ["new.txt", "one.txt", "two.txt"]);

  await edit(ctx, "commit-message", "All three");
  await frame.click("[data-git-commit]");
  await frame.waitFor("document.querySelector('[data-git-good-title]').checkVisibility() && document.querySelector('[data-git-good-what]').textContent.includes('All three')", 30_000);
  assert.equal(git("show", "--name-only", "--format=%s", "HEAD"), "All three\n\nnew.txt\none.txt\ntwo.txt");
  assert.equal(await frame.evaluate("document.querySelector('[data-git-commit-message]').value"), "");
  assert.equal(await browser.evaluate("document.querySelectorAll('[data-agent-review-approve]').length"), 0, "nothing was asked again");

  // Taken back, its files are staged as before and the words are in the box again.
  await frame.click("[data-git-good-next] button:last-child");
  await frame.waitFor("document.querySelector('[data-git-group=staged] [data-git-count]').textContent === '3' && document.querySelector('[data-git-commit-message]').value === 'All three'", 30_000);
  assert.deepEqual([git("log", "-1", "--format=%s"), staged(), await readFile(join(root, "one.txt"), "utf8")], ["Initial", ["new.txt", "one.txt", "two.txt"], "changed one\n"]);
});

test("Git offers no undo for a first commit and distinguishes a missing upstream from a matching one", { timeout: 120_000 }, async t => {
  const ctx = await gitEditor(t, false, chrome); if (!ctx) return;
  const { browser, frame, git } = ctx;
  git("checkout", "-q", "--orphan", "fresh");
  await frame.click("[data-git-refresh]");
  await frame.waitFor("document.querySelector('[data-git-branch]').textContent === 'fresh' && !document.querySelector('[data-git-refresh]').disabled");
  await edit(ctx, "commit-message", "New history");
  await frame.click("[data-git-commit]");
  await frame.waitFor("document.querySelector('[data-git-good-what]').textContent.includes('New history')", 30_000);
  assert.equal(git("log", "-1", "--format=%P"), "");
  assert.equal(await frame.evaluate("document.querySelector('[data-git-good-next] button')"), null);
  git("remote", "add", "origin", join(browser.homeDirectory, "remote.git"));
  git("config", "branch.fresh.remote", "origin");
  git("config", "branch.fresh.merge", "refs/heads/fresh");
  await frame.click("[data-git-refresh]");
  await frame.waitFor("document.querySelector('[data-git-sync]').textContent.includes(t.text('git.sync.upstream-gone'))");
  assert.equal(await frame.evaluate("document.querySelector('[data-git-push]').checkVisibility()"), false);
  git("update-ref", "refs/remotes/origin/fresh", "HEAD");
  await frame.click("[data-git-refresh]");
  await frame.waitFor("document.querySelector('[data-git-sync]').textContent.includes(t.text('git.sync.even'))");
});

test("91B-3 Git reads on from file to file, and goes to the next one once a file is staged", { timeout: 180_000 }, async t => {
  const ctx = await gitEditor(t, false, chrome); if (!ctx) return;
  const { browser, frame, root, git } = ctx;
  for (const name of ["a", "b", "c", "d"]) await writeFile(join(root, name + ".txt"), `new ${name}\n`);
  await writeFile(join(root, "c.txt"), Buffer.from([1, 0, 2]));
  await browser.setViewport(1440, 1000);
  await frame.click("[data-git-refresh]"); await ctx.show();
  await frame.waitFor("document.querySelectorAll('[data-git-group=changes] [data-git-path]').length === 4", 30_000);
  const at = (title: string, position: string) => frame.waitFor(`document.querySelector('[data-git-title]').textContent === ${JSON.stringify(title)} && document.querySelector('[data-git-position]').textContent === ${JSON.stringify(position)}`, 30_000);
  await frame.click(openFile("a.txt"));
  await at("a.txt", "1 / 4");
  assert.deepEqual(await frame.evaluate("[-1, 1].map(step => document.querySelector(`[data-git-step=\"${step}\"]`).disabled)"), [true, false]);
  for (const touch of [true, false]) {
    const input = { enabled: touch, maxTouchPoints: 1 };
    await browser.command("Emulation.setTouchEmulationEnabled", input, browser.sessionId);
    await frame.frameCommand("Emulation.setTouchEmulationEnabled", input);
    await frame.waitFor(`matchMedia('(pointer: coarse)').matches === ${touch}`);
    const sizes = await frame.evaluate<[number, number, number][]>(`Array.from(document.querySelectorAll('[data-git-pager] button'), button => {
      const { width, height } = button.getBoundingClientRect();
      return [width, height, button.clientHeight];
    })`);
    assert.equal(sizes.length, 3, "previous, position and next");
    for (const [width, height, face] of sizes) {
      assert.equal(touch ? face : height, 28, `wide Git pager, touch=${touch}`);
      if (touch) assert.ok(Math.min(width, height) >= 44, `pager target ${width} × ${height}`);
    }
  }
  await frame.click('[data-git-step="1"]');
  await at("b.txt", "2 / 4");
  // The directory marks the file that is read now; one opened from it has a tab, which goes with the reading.
  const marked = (name: string) => browser.waitFor(`document.querySelector('[data-directory-list] [data-directory-row][aria-current]')?.title === ${JSON.stringify(name)}`);
  await browser.click("[data-directory-toggle]");
  await marked("b.txt");
  await browser.click('[data-directory-list] [data-directory-row][title="a.txt"]');
  await at("a.txt", "1 / 4");
  await frame.click('[data-git-step="1"]');
  await at("b.txt", "2 / 4");
  await marked("b.txt");
  await browser.waitFor("[...document.querySelectorAll('[data-tab-id]')].some(tab => tab.textContent.includes('b.txt')) && ![...document.querySelectorAll('[data-tab-id]')].some(tab => tab.textContent.includes('a.txt'))");
  await browser.click("[data-directory-toggle]");
  // The number opens the whole list; a file that has no comparison says so and stays.
  await frame.click("[data-git-position]");
  await frame.waitFor("document.activeElement.matches('[data-git-hop][aria-current]')");
  await frame.click("[data-git-hop]:nth-of-type(3)");
  await at("c.txt", "3 / 4");
  await frame.waitFor("document.querySelector('[data-git-diff] .git-blank')?.checkVisibility()", 30_000);
  await frame.click('[data-git-step="-1"]');
  await frame.waitFor(readable("b.txt"), 30_000);
  // Staged from the file, the next one that can be read opens: not the first again, and not the one without a comparison.
  await frame.click("[data-git-index-action]");
  await frame.waitFor(readable("d.txt"), 30_000);
  assert.equal(git("diff", "--cached", "--name-only"), "b.txt");
  // A review left for now goes back to the file it was asked from.
  await askUnpressed(ctx, "[data-git-index-action]");
  await frame.waitFor("document.querySelector('[data-git-results]').dataset.kind === 'review'");
  await frame.click("[data-git-close]");
  await frame.waitFor(readable("d.txt"), 30_000);
  assert.equal(await frame.evaluate("document.querySelector('[data-git-index-action]').disabled"), true);
});

const openFile = (name: string) => `[data-git-group=changes] [title="${name}"]`;
const readable = (name: string) => `document.querySelector('[data-git-title]').textContent==='${name}' && !document.querySelector('[data-git-index-action]').hidden && document.querySelector('[data-git-results]').getAttribute('aria-busy')==='false'`;

for (const reply of ["success", "failure"] as const) test(`QEA-78 git keeps the later file's diff when an earlier staging ${reply} arrives`,{timeout:120_000},async t=>{
  const ctx=await gitEditor(t,false,chrome);if(!ctx)return;
  const {browser,frame,root,git}=ctx;
  await writeFile(join(root,"one.txt"),"changed one\n");await writeFile(join(root,"two.txt"),"changed two\n");
  await browser.setViewport(1440, 1000);
  await frame.click('[data-git-refresh]');await ctx.show();
  await frame.click(openFile("one.txt"));
  await frame.waitFor(readable("one.txt"), 30_000);
  await frame.evaluate(`{const request=molisWorkRequest;window.molisWorkRequest=Object.assign(async(url,options)=>{const value=await request(url,options);if(String(url).endsWith('/prepare-index')||options?.body?.reference?.capability_id==='git.prepare-index'){window.reviewReplyHeld=true;await new Promise(resolve=>window.releaseReviewReply=resolve);window.reviewReplyDelivered=true;if(${JSON.stringify(reply)}==="failure")throw new Error("qea-old-index-reply");}return value;},request);}`);
  await frame.click('[data-git-index-action]');await frame.waitFor("window.reviewReplyHeld===true", 30_000);
  assert.equal(git("diff","--cached","--name-only"),"one.txt","what the person pressed for is done before it is answered");
  try {
    await frame.click('[data-git-step="1"]');
    await frame.waitFor(readable("two.txt"));
  } finally {await frame.evaluate("releaseReviewReply()");}
  // Both ways it is done at the Host, and the page finds out.
  await frame.waitFor("window.reviewReplyDelivered===true && document.querySelector('[data-git-group=staged]')?.textContent.includes('one.txt')", 30_000);
  assert.equal(await frame.evaluate("document.querySelector('[data-git-title]').textContent"),"two.txt","the earlier reply does not take the later file away");
  assert.equal(git("diff", "--cached", "--name-only"), "one.txt", "it wrote only its original file");
  await frame.waitFor(readable("two.txt") + " && !document.querySelector('[data-git-index-action]').disabled", 30_000);
});

test(`QEA-78 git finds what became of a lost staging response, or retries it as the original operation, and writes only once`, { timeout: 120_000 }, async t => {
  const ctx = await gitEditor(t, false, chrome); if (!ctx) return;
  const { frame, root, browser, git } = ctx;
  await browser.setViewport(780, 493);
  await writeFile(join(root, "one.txt"), "retry original staging review\n");
  await frame.click("[data-git-refresh]"); await ctx.show();
  await frame.click("[data-git-path]");
  await frame.waitFor(readable("one.txt"), 30_000);
  await frame.evaluate(`{
    const request = molisWorkRequest; window.preparedOperations = []; window.unreadableRecords = [];
    // Hold the push-triggered list read until the explicit retry. If it wins the race,
    // the file is already staged and the worktree diff is correctly closed.
    let release;
    const retried = new Promise(resolve => { release = resolve; });
    window.releaseHeldState = release;
    window.molisWorkRequest = Object.assign(async (url, options) => {
      const preparing = String(url).endsWith('/prepare-index') || options?.body?.reference?.capability_id === 'git.prepare-index';
      const route = new URL(url, 'http://plugin.invalid');
      if (route.pathname.endsWith('/state') && preparedOperations.length === 1) await retried;
      if (route.searchParams.has('operation_id') && preparedOperations.length === 1) {
        unreadableRecords.push(route.searchParams.get('operation_id'));
        throw new Error('qea-record-unreadable');
      }
      if (preparing) {
        preparedOperations.push((options.body.input ?? options.body).operation_id);
        if (preparedOperations.length === 2) release();
      }
      const value = await request(url, options);
      if (preparing && preparedOperations.length === 1) throw new Error('qea-staging-reply-lost');
      return value;
    }, request);
  }`);
  const heard = (key: "git.op.stage-file" | "git.op.unstage-file") => `document.querySelector('[data-git-heard]').textContent ===
    globalThis.t.text("git.op.done", { op: globalThis.t.text("${key}", { path: "one.txt" }) })`;
  try {
    await frame.click("[data-git-index-action]");
    await frame.waitFor("document.querySelector('[data-git-notice]').textContent.includes('qea-staging-reply-lost') && !document.querySelector('[data-git-index-action]').disabled", 30_000);
    await frame.click("[data-git-index-action]");
    await frame.waitFor(`document.querySelector('[data-git-group=staged]')?.textContent.includes('one.txt') && ${heard("git.op.stage-file")}`, 30_000);
  } finally {
    await frame.evaluate("window.releaseHeldState?.()");
  }
  const ids = await frame.evaluate<string[]>("preparedOperations");
  assert.ok(ids[0]);
  assert.deepEqual(await frame.evaluate("unreadableRecords"), [ids[0]], "the first operation could not be checked");
  assert.equal(ids.length, 2); assert.equal(ids[0], ids[1], "an explicit retry uses the original identity");
  const reviews = await browser.web.get<{ reviews: Array<{ request: { operation?: { kind: string } } }> }>(`/projects/${browser.projectId}/api/agent/reviews`);
  assert.equal(reviews.reviews.filter(row => row.request.operation?.kind === "git-index").length, 1);
  assert.equal(git("show", ":one.txt"), "retry original staging review");
  assert.equal(await frame.evaluate("document.querySelector('[data-git-failed]').hidden"), true, "what was done is not said to have failed");

  // With its record readable, a lost answer needs no second try.
  await frame.evaluate(`{
    const request = molisWorkRequest; window.recoveredRecords = [];
    window.molisWorkRequest = Object.assign(async (url, options) => {
      const value = await request(url, options);
      if (String(url).endsWith('/prepare-index') || options?.body?.reference?.capability_id === 'git.prepare-index') throw new Error('qea-staging-reply-lost');
      const id = new URL(url, 'http://plugin.invalid').searchParams.get('operation_id');
      if (id) recoveredRecords.push([id, value.items.map(item => [item.operation_id, item.tool, item.outcome])]);
      return value;
    }, request);
  }`);
  await toList(frame);
  await frame.click("[data-git-group=staged] [data-git-path]");
  await frame.waitFor(readable("one.txt"), 30_000);
  await frame.click("[data-git-index-action]");
  await frame.waitFor(`document.querySelector('[data-git-group=staged]').hidden && ${heard("git.op.unstage-file")}`, 30_000);
  const all = await frame.evaluate<string[]>("preparedOperations");
  assert.equal(all.length, 3);
  assert.ok(all[2] && all[2] !== all[0]);
  assert.deepEqual(await frame.evaluate("recoveredRecords"), [[all[2], [[all[2], "git-unstage", "succeeded"]]]],
    "the lost unstage reply was recovered without another press");
  assert.equal(await frame.evaluate("document.querySelector('[data-git-failed]').hidden"), true);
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
  await toList(frame);
  await frame.click("[data-git-refresh]"); await ctx.show();
  await frame.click(openFile("one.txt"));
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

type Editor = NonNullable<Awaited<ReturnType<typeof gitEditor>>>;
/** Holds what Git reads of the folder until `openGate()`; the further pages of its changes until `openPages()`. */
const holdReads = ({ frame }: Editor) => frame.evaluate(`{
  const request = molisWorkRequest;
  window.stateGate = window.pageGate = Promise.resolve();
  window.molisWorkRequest = Object.assign(async (url, options) => {
    const value = await request(url, options), asked = String(url) + JSON.stringify(options?.body ?? "");
    if (asked.includes("cursor")) { window.pageHeld = true; await window.pageGate; }
    else if (asked.includes("/state") || asked.includes('"git.state"')) { window.stateHeld = true; await window.stateGate; }
    return value;
  }, request);
}`);
const idOf = ({ frame }: Editor, name: string) => frame.evaluate<string>(`document.querySelector('[data-git-browser] [data-git-path][title="${name}"]').dataset.gitPath`);
/** The page asks for a commit of what is staged with nobody pressing, and waits for its card. */
async function askCommit(ctx: Editor, message: string) {
  const { frame } = ctx;
  await frame.click("[data-git-refresh]"); await ctx.show();
  await edit(ctx, "commit-message", message);
  await frame.waitFor("!document.querySelector('[data-git-commit]').disabled", 30_000);
  await askUnpressed(ctx, "[data-git-commit]");
  await frame.waitFor("document.querySelector('[data-git-results]').dataset.kind === 'review' && !document.querySelector('[data-git-refresh]').disabled", 30_000);
}
/** Approves the card, and picks a file, as the directory does, before the page has read the folder after it. */
async function approveAndPick(ctx: Editor, id: string) {
  const { frame } = ctx;
  await frame.evaluate("{window.stateHeld = false; window.stateGate = new Promise(resolve => { window.openGate = resolve; }); void 0;}");
  try {
    await decide(ctx, "approve");
    await frame.waitFor("window.stateHeld === true", 30_000);
    await frame.evaluate(`document.querySelector('[data-git-browser]').closest('[data-work-surface]').dispatchEvent(new CustomEvent('molis-work:select-item', { cancelable: true, detail: { itemId: ${JSON.stringify(id)}, intent: 'open' } }))`);
  } finally { await frame.evaluate("window.openGate()"); }
}
const atList = "document.querySelector('[data-git-browser]').checkVisibility() && !document.querySelector('[data-git-results]').checkVisibility() && !document.querySelector('[data-git-refresh]').disabled";
/** Its title stays behind when the page goes back to the list: the file itself has to be there. */
const onShow = (name: string) => `document.querySelector('[data-git-results]').checkVisibility() && ${readable(name)}`;
/** Reads the folder again with the file still open; `frame.click` would go back to the list for the button first. */
const readAgain = async ({ frame }: Editor) => { await frame.evaluate("document.querySelector('[data-git-refresh]').click()"); await frame.waitFor("!document.querySelector('[data-git-refresh]').disabled", 30_000); };

test("a file picked while Git reads how a commit ended stays open, and one that went with the commit leads back to the list", { timeout: 180_000 }, async t => {
  const ctx = await gitEditor(t, false, chrome); if (!ctx) return;
  const { browser, frame, root, git } = ctx;
  await browser.setViewport(1440, 1000);
  for (const file of ["one.txt", "two.txt"]) await writeFile(join(root, file), `changed ${file}\n`);
  await holdReads(ctx);
  git("add", "one.txt"); await askCommit(ctx, "One");
  await approveAndPick(ctx, await idOf(ctx, "two.txt"));
  await frame.waitFor(readable("two.txt"), 30_000);
  // Nothing that was to be opened again is left to take its place at the next reading.
  await readAgain(ctx);
  assert.equal(await frame.evaluate(onShow("two.txt")), true);

  await toList(frame);
  git("add", "two.txt"); await askCommit(ctx, "Two");
  await approveAndPick(ctx, await idOf(ctx, "two.txt"));
  await frame.waitFor(atList, 30_000);
  assert.equal(git("log", "-2", "--format=%s"), "Two\nOne");
});

test("a file opened while Git still looks for an earlier pick among many changes stays open at the next reading", { timeout: 180_000 }, async t => {
  const ctx = await gitEditor(t, false, chrome); if (!ctx) return;
  const { browser, frame, root, git } = ctx;
  await browser.setViewport(1440, 1000);
  await writeFile(join(root, "one.txt"), "changed\n"); git("add", "one.txt");
  // More than one page of changes: the last is not in the list yet.
  for (let at = 10; at < 80; at++) await writeFile(join(root, `n${at}.txt`), `${at}\n`);
  await askCommit(ctx, "One"); await holdReads(ctx);
  assert.equal(await frame.evaluate("document.querySelector('[data-git-path][title=\"n79.txt\"]') === null"), true);
  const last = (await idOf(ctx, "n10.txt")).replace("n10.txt", "n79.txt");
  await frame.evaluate("{window.pageGate = new Promise(resolve => { window.openPages = resolve; }); void 0;}");
  try {
    await approveAndPick(ctx, last);
    await frame.waitFor("window.pageHeld === true", 30_000);
    await toList(frame);
    await frame.click(openFile("n11.txt"));
    await frame.waitFor(readable("n11.txt"), 30_000);
  } finally { await frame.evaluate("window.openPages()"); }
  await readAgain(ctx);
  assert.equal(await frame.evaluate(onShow("n11.txt")), true);
});

test("the changes, the picks and the draft stay when Git cannot be read again, and a retry reads it", { timeout: 120_000 }, async t => {
  const ctx = await gitEditor(t, false, chrome); if (!ctx) return;
  const { browser, root, frame } = ctx;
  for (const name of ["one.txt", "two.txt"]) await writeFile(join(root, name), "changed\n");
  await browser.command("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const send = window.fetch;
    window.fetch = (url, init) => window.gitLost && /\\/state(?:\\?|$)/.test(String(url?.url ?? url)) ? Promise.reject(new TypeError('Lost')) : send(url, init);
  })()` }, browser.sessionId);
  await browser.reloadPage();
  await ctx.show();
  await frame.waitFor("document.querySelectorAll('[data-git-path]').length === 2");
  await frame.evaluate("document.querySelector('[data-git-group=changes] [title=\"one.txt\"] .mw-check').click()");
  await edit(ctx, "commit-message", "Keep my draft");
  const shown = () => frame.evaluate(`({ rows: [...document.querySelectorAll('[data-git-path]')].map(row => [row.title, row.getAttribute('aria-selected')]),
    draft: document.querySelector('[data-git-commit-message]').value, quiet: document.querySelector('[data-git-quiet]').checkVisibility() })`);
  const before = { rows: [["one.txt", "true"], ["two.txt", "false"]], draft: "Keep my draft", quiet: false };
  assert.deepEqual(await shown(), before);
  const retry = "[data-git-unread] [data-molis-failure-step=retry]";
  await browser.evaluate("window.gitLost = true");
  await frame.click("[data-git-refresh]");
  await frame.waitFor(`document.querySelector('${retry}')?.checkVisibility()`);
  assert.deepEqual(await shown(), before);
  await browser.evaluate("window.gitLost = false");
  await frame.click(retry);
  await frame.waitFor("!document.querySelector('[data-git-unread]') && !document.querySelector('[data-git-refresh]').disabled");
  assert.deepEqual(await shown(), before);
});
