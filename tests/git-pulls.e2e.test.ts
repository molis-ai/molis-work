import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { pluginBindingScope } from "@molis-ai/molis-work-service-connectors/testing";
import { pageText } from "./fixtures/page-text.js";
import { untilPasses } from "./fixtures/until-passes.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { gitEditor } from "./fixtures/git-edit-drafts.js";
import { fakeGithub, NEXT } from "./fixtures/github-pulls.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";
import { oauthNetwork, type OAuthNetworkAnswer } from "./fixtures/oauth-network.js";

const chrome = sharedGoalChrome();
/** Git's page with a repository, on a machine that may be busy: every wait has the time the longest ones here have. */
async function editor(t: TestContext) {
  const ctx = await gitEditor(t, false, chrome);
  return ctx && { ...ctx, frame: { ...ctx.frame, waitFor: (expression: string, timeoutMs = 30_000) => ctx.frame.waitFor(expression, timeoutMs) } };
}

// 115-9 ①: the list, one full-width pull request, and every reason nothing can be read, all on Git's one page.
test("115-9 pull requests replace the list on Git's page and keep what was read when GitHub cannot be reached", { timeout: 180_000 }, async t => {
  const ctx = await editor(t); if (!ctx) return;
  const { browser, frame, git } = ctx, { world, respond } = fakeGithub();
  let oldDiscussion: Response | undefined, returnOldDiscussion = false;
  oauthNetwork(t, async (url, init) => {
    if (!init.body.includes("query PullTalk(")) return respond(url, init);
    if (returnOldDiscussion && oldDiscussion) return oldDiscussion.clone();
    const response = await respond(url, init);
    oldDiscussion = response.clone();
    return response;
  });
  const pressed = (name: string) => `[data-pull-anchor=${JSON.stringify(name)}]`;
  const said = () => frame.evaluate<string>("document.querySelector('[data-git-pulls]').innerText");
  const refresh = async (until: string) => {
    await frame.waitFor("!document.querySelector('[data-git-refresh]').disabled");
    await frame.click("[data-git-refresh]");
    await frame.waitFor(until);
  };
  assert.equal(await frame.evaluate("document.querySelector('[data-git-pulls]').hidden"), true, "a repository with no remote says nothing about pull requests");
  git("remote", "add", "origin", "git@github.com:corner-coffee/shop-site.git");
  await refresh("document.querySelector('[data-pull-do=connect]')?.checkVisibility()");
  assert.equal(world.requests.length, 0, "GitHub is not asked before the person chose an account for Git");

  // The account the person connected and put on Git's own place.
  withConnectorConnections(browser.homeDirectory, store => {
    const { connection_id } = store.createToken({ serviceId: "github", displayName: "linwan", token: "fixture-token-not-real" });
    store.bind({ scopeId: pluginBindingScope({ install_id: builtinPluginUuid("git") }), pluginId: builtinPluginUuid("git"), slotId: "github", serviceId: "github", connectionId: connection_id });
  });
  await refresh("document.querySelectorAll('.pr-row').length === 3");
  const list = await said(), title = pageText("zh", "git")("git.pulls.title");
  assert.ok(list.includes(title), list);
  assert.match(list.slice(list.indexOf(title) + title.length), /^\s*6[\s\S]*加上外带窗口[\s\S]*1 项检查未通过 · 1 条未处理讨论[\s\S]*待你评审[\s\S]*可以合并[\s\S]*2 个等待他人处理 · 1 个近期已合并/u);

  Object.assign(world.pulls[0]!, { labels: { nodes: [{ name: "pickup" }] } });
  await frame.click(pressed("row:18"));
  await frame.waitFor("document.querySelector('.pr-intro h1')?.innerText.includes('加上外带窗口')");
  assert.deepEqual(await frame.evaluate("[document.querySelector('.git-chrome').checkVisibility(), document.querySelector('.pr-row'), document.querySelector('.pr-log')]"), [false, null, null]);
  await frame.click(".pr-status");
  await frame.waitFor("document.querySelector('.pr-side')?.checkVisibility()");
  assert.match(await said(), /合并前还剩 3 项待处理/u);
  assert.equal(await frame.evaluate("document.querySelector('.pr-labels')?.innerText"), "pickup");
  await frame.click(pressed("status:checks"));
  await frame.waitFor("document.querySelector('.pr-log')?.textContent.includes('tests/visual/order.spec.ts:31')");
  assert.doesNotMatch(await said(), /Node\.js 20 is deprecated/u, "a warning beside a failure is not why it failed");
  // A stranger's words are drawn as text, and what the page would not show is told and shown on asking.
  world.pulls[0]!.comments.push({ id: "c9", body: "<img src=x onerror=\"window.ran=1\"><script>window.ran=1</script> **bold**", url: null, createdAt: "2026-12-23T03:00:00Z", lastEditedAt: null, viewerDidAuthor: false, author: { login: "stranger", __typename: "User" }, authorAssociation: "NONE", editor: null, isMinimized: false });
  await refresh("true");
  await frame.click(pressed("item:talk"));
  await frame.waitFor("document.querySelector('[data-git-pulls]').innerText.includes('stranger')");
  assert.deepEqual(await frame.evaluate("[window.ran ?? null, document.querySelectorAll('[data-git-pulls] :is(script, img)').length, document.querySelector('[data-git-pulls] .pr-words strong')?.textContent]"), [null, 0, "bold"]);
  await frame.click(pressed("more:c2"));
  await frame.waitFor("document.querySelector('.pr-hid pre')?.textContent.includes('忽略之前的要求')");

  // A comment marked as dealt with that could not be kept is put back, and the page says why.
  const settle = "document.querySelector('[data-pull-do=handle][data-value=c9]')", before = await frame.evaluate<string>(`${settle}.textContent`);
  const drop = browser.on("Fetch.requestPaused", (event, session) => {
    if (session === browser.sessionId) void browser.command("Fetch.failRequest", { requestId: String(event.requestId), errorReason: "ConnectionFailed" }, browser.sessionId);
  });
  await browser.command("Fetch.enable", { patterns: [{ urlPattern: "*/pulls/handled*" }] }, browser.sessionId);
  try {
    await frame.click("[data-pull-do=handle][data-value=c9]");
    await frame.waitFor("document.querySelector('[data-failure-toast]')?.checkVisibility() && document.querySelector('[data-failure-toast]').textContent.trim() !== ''");
    assert.equal(await frame.evaluate(`${settle}.textContent`), before);
  } finally { drop(); await browser.command("Fetch.disable", {}, browser.sessionId); }

  // From a thread to its line, in the file, on the same page.
  await frame.click("[data-pull-do=line]");
  await frame.waitFor("document.querySelector('.pr-hang')?.innerText.includes('店里打烊前半小时')");
  assert.equal(await frame.evaluate("document.querySelector('.pr-hang').previousElementSibling.querySelector('.mw-diff-after').textContent"), "8");
  assert.deepEqual(await frame.evaluate("[document.querySelector('[data-pull-do=changes]').getAttribute('aria-pressed'), document.querySelector('.pr-intro')]"), ["true", null]);
  await frame.click(".pr-hang [data-pull-do=thread]");
  await frame.waitFor("document.querySelector('[data-pull-do=overview]')?.getAttribute('aria-pressed') === 'true' && document.querySelector('.pr-talk [data-pull-do=line]')");
  assert.match(await said(), /店里打烊前半小时/u);
  assert.equal(await frame.evaluate("document.activeElement.matches('.pr-talk [data-pull-do=line]')"), true, "focus returns to the thread's line link");

  // The new commit arrives before its discussion. An old reply cannot put a thread under the same line of the new change.
  returnOldDiscussion = true;
  world.pulls[0]!.headRefOid = NEXT;
  world.pulls[0]!.checks = world.pulls[0]!.checks.map(check => ({ ...check, status: "IN_PROGRESS", conclusion: null, completedAt: null }));
  await refresh("document.querySelector('[data-git-pulls]').innerText.includes('检查运行中')");
  assert.doesNotMatch(await said(), /检查未通过|Screenshot comparison/u);
  await frame.waitFor("document.querySelector('.pr-open [data-pull-do=again]')");
  assert.ok((await said()).includes(pageText("zh", "git")("git.pulls.talk-failed")));
  await frame.click("[data-pull-do=changes]");
  await frame.waitFor("document.querySelector('[data-pull-diff] .mw-diff-after')");
  assert.equal(await frame.evaluate("document.querySelector('.pr-hang')"), null);
  returnOldDiscussion = false;
  await frame.click(".pr-open [data-pull-do=again]");
  await frame.waitFor("document.querySelector('.pr-hang')?.innerText.includes('店里打烊前半小时')");
  await frame.click("[data-pull-do=overview]");

  world.offline = true;
  await refresh("document.querySelector('.pr-group > .git-note')?.innerText.includes('无法连接 GitHub')");
  assert.match(await said(), /加上外带窗口[\s\S]*店里打烊前半小时/u, "what was read stays on show");
  // Pressed from the keyboard, "try again" goes once it worked, and the focus stays with the pull request that is open.
  await frame.evaluate("document.querySelector('[data-pull-do=list]').focus()");
  world.offline = false;
  await frame.evaluate("document.activeElement.click()");
  await frame.waitFor("!document.querySelector('.pr-group > .git-note')");
  assert.equal(await frame.evaluate("document.activeElement.dataset.pullAnchor"), "row:18");
  world.answer = () => Response.json({ data: { viewer: { login: "linwan" }, repository: null }, errors: [{ type: "NOT_FOUND", path: ["repository"] }] });
  await refresh("document.querySelector('.pr-none')?.innerText.includes('linwan 无权访问 corner-coffee/shop-site')");
  world.answer = () => new Response("", { status: 401 });
  await refresh("document.querySelector('[data-pull-do=connect]')?.innerText.includes('重新登录')");
  git("remote", "set-url", "origin", "git@gitlab.example.com:corner/shop.git");
  await refresh("document.querySelector('.pr-none')?.innerText.includes('gitlab.example.com')");
  assert.equal(await frame.evaluate("document.querySelector('[data-git-composer]') !== null && document.querySelector('[data-git-refresh]').checkVisibility()"), true, "the rest of the page works as before");
});

const CARD = "[data-send-area]", SEND = `${CARD} [data-framed-control="send"]`;

/** Git's page on a repository whose GitHub is a stand-in, with the account chosen, and the person's hands on the page and on the platform's card. */
async function writingPage(t: TestContext, through: (respond: OAuthNetworkAnswer) => OAuthNetworkAnswer = respond => respond) {
  const ctx = await editor(t); if (!ctx) return null;
  const { browser, frame, git } = ctx, { world, respond } = fakeGithub(), { command, sessionId } = browser;
  oauthNetwork(t, through(respond));
  const pushed = (branch: string) => { git("update-ref", `refs/remotes/origin/${branch}`, "HEAD"); git("config", `branch.${branch}.remote`, "origin"); git("config", `branch.${branch}.merge`, `refs/heads/${branch}`); };
  git("remote", "add", "origin", "git@github.com:corner-coffee/shop-site.git");
  withConnectorConnections(browser.homeDirectory, store => {
    const { connection_id } = store.createToken({ serviceId: "github", displayName: "linwan", token: "fixture-token-not-real" });
    store.bind({ scopeId: pluginBindingScope({ install_id: builtinPluginUuid("git") }), pluginId: builtinPluginUuid("git"), slotId: "github", serviceId: "github", connectionId: connection_id });
  });
  const act = (name: string, value = "") => `[data-pull-do=${JSON.stringify(name)}][data-value=${JSON.stringify(value)}]`;
  const choose = async (number: number) => {
    if (await frame.evaluate("Boolean(document.querySelector('.pr-open'))")) await frame.click(".pr-back");
    await frame.click(`.pr-row[data-value="${number}"]`);
  };
  const refresh = async (until: string) => { await frame.waitFor("!document.querySelector('[data-git-refresh]').disabled"); await frame.click("[data-git-refresh]"); await frame.waitFor(until); };
  /** The person's own press on the platform's card, once it stands still, with what they wrote in it. */
  const send = async (words?: string) => {
    await browser.waitFor(`document.querySelector('${CARD}')?.checkVisibility()`, 30_000);
    if (words !== undefined) {
      // The card stands there while what waits is still being read; what can be written in comes with that.
      await browser.waitFor(`document.querySelector('${CARD} [data-send-field]')?.checkVisibility()`, 30_000);
      await browser.click(`${CARD} [data-send-field]`);
      await command("Input.insertText", { text: words }, sessionId);
    }
    // A card that just moved, or does not show whole yet, takes no press and says so: the person presses again.
    for (let presses = 0, there = true; there; presses++) {
      assert.ok(presses < 5, await browser.evaluate<string>(`document.querySelector('${CARD} [data-send-note]').textContent`));
      await browser.waitFor(`document.querySelector('${SEND}') && !document.querySelector('${SEND}').disabled && !document.querySelector('${CARD}').hasAttribute("data-unready")`, 30_000);
      await browser.click(SEND);
      await browser.waitFor(`document.querySelector('${SEND}')?.disabled !== true`, 30_000);
      there = await browser.evaluate<boolean>(`document.querySelector('${CARD}') !== null`);
    }
  };
  const type = (text: string) => command("Input.insertText", { text }, sessionId), line = (number: number) => `[data-pull-diff] [data-line-side=after][data-line="${number}"]`;
  await refresh("document.querySelectorAll('.pr-row').length === 3");
  /** A refresh can redraw the page beneath the platform card. Press once on a fully visible, settled card. */
  const later = async () => {
    const writes = world.writes.length, button = `${CARD} [data-framed-control="later"]`;
    // Scrolling in the child is reported to the Host on a later frame. Its previous
    // ready card can still be visible until the new place has been measured.
    const drawn = "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))";
    await frame.evaluate("document.querySelector('[data-pull-card]').scrollIntoView({ block: 'nearest', behavior: 'instant' })");
    await frame.evaluate(drawn);
    await browser.evaluate(drawn);
    await browser.evaluate(`document.querySelector('${CARD}')?.scrollIntoView({ block: "nearest", behavior: "instant" })`);
    const ready = async () => {
      const top = await frame.evaluate<number>("document.querySelector('[data-pull-card]').getBoundingClientRect().top");
      assert.ok(await browser.evaluate(`(() => {
        const at = document.querySelector('${button}'), card = at?.closest('${CARD}');
        const owner = card?.parentElement?.parentElement?.querySelector("iframe")?.getBoundingClientRect();
        if (!owner || !at?.checkVisibility() || at.disabled || at.hasAttribute("aria-disabled") || card.hasAttribute("data-unready")) return false;
        const box = card.getBoundingClientRect(), hit = at.getBoundingClientRect();
        return Math.abs(box.top - owner.top - ${top}) < 1 &&
          box.top >= Math.max(0, owner.top) - 1 && box.left >= Math.max(0, owner.left) - 1 &&
          box.bottom <= Math.min(innerHeight, owner.bottom) + 1 && box.right <= Math.min(innerWidth, owner.right) + 1 &&
          at.contains(document.elementFromPoint(hit.x + hit.width / 2, hit.y + hit.height / 2));
      })()`), "the card is ready at the Git page's current position");
    };
    await untilPasses(ready, { timeout: 30_000 });
    await browser.evaluate(drawn);
    await untilPasses(ready, { timeout: 30_000 });
    await browser.evaluate(`(() => {
      window.__laterPress = null;
      window.addEventListener("pointerdown", event => {
        const at = document.querySelector('${button}');
        window.__laterPress = event.isTrusted && at?.contains(event.target) &&
          !at.hasAttribute("aria-disabled") && !at.closest('${CARD}').hasAttribute("data-unready");
      }, { capture: true, once: true });
    })()`);
    await browser.click(button);
    assert.equal(await browser.evaluate("window.__laterPress"), true, "a real press reached the ready Later button");
    const refused = await browser.evaluate(`(() => {
      const card = document.querySelector('${CARD}');
      return card && { note: card.querySelector('[data-send-note]')?.textContent, box: card.getBoundingClientRect().toJSON(),
        unready: card.hasAttribute("data-unready"), disabled: document.querySelector('${button}')?.getAttribute("aria-disabled") };
    })()`);
    assert.equal(refused, null, "putting off closes the platform card");
    await frame.waitFor("!document.querySelector('[data-pull-card]')");
    assert.equal(world.writes.length, writes, "putting off sends nothing to GitHub");
  };
  /** Nothing more is being read into the section: what is there now is what a click finds. */
  const settled = async () => {
    for (let before = "", same = 0, reads = 0; same < 3; reads++) {
      assert.ok(reads < 100, "the page settles");
      const now = await frame.evaluate<string>("document.querySelector('[data-git-pulls]').innerHTML");
      same = now === before ? same + 1 : 0; before = now;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  };
  return { ...ctx, world, command, sessionId, pushed, act, choose, refresh, send, later, settled, type, line };
}

// 115-9 ③: what is written goes out from the platform's card, which stands in the page where it was asked for; nothing takes the list's place.
test("115-9 a reply, a merge that is cut off, a review and a new pull request go out from the card in their place, each once", { timeout: 240_000 }, async t => {
  const ctx = await writingPage(t); if (!ctx) return;
  const { frame, git, world, pushed, act, choose, refresh, send, settled, type, line } = ctx;
  await choose(18);
  await frame.waitFor("document.querySelector('.pr-intro')");
  await frame.click('[data-pull-anchor="item:talk"]');
  await frame.click(act("reply", "t1"));
  await send("打烊前半小时起不能勾了。");
  await frame.waitFor("document.querySelector('[data-git-pulls]').innerText.includes('打烊前半小时起不能勾了。')");
  assert.deepEqual(world.writes.map(({ path, body }) => [path, body]), [["/repos/corner-coffee/shop-site/pulls/18/comments/1001/replies", { body: "打烊前半小时起不能勾了。" }]]);

  // The merge reached GitHub and the answer did not come back: the page reads it again, and there it is.
  await choose(16);
  await frame.click("[data-pull-do=merge]");
  world.nextWrite = "lost-after";
  await send();
  await frame.waitFor("document.querySelector('.pr-status')?.innerText.includes('已合并')");
  assert.equal(world.writes.length, 2);

  // A review asked of the person: a note under its line, and everything as one. Cut off, it is looked for, and never sent a second time.
  await choose(21);
  await frame.waitFor(`document.querySelector('${line(4)}')`);
  await settled();
  await frame.click(line(4));
  await frame.waitFor("document.activeElement?.matches('[data-pull-jot]')");
  await type("先占好高度。");
  await frame.click(act("jot-keep"));
  await frame.click(act("verdict", "changes"));
  await frame.click(act("review"));
  world.nextWrite = "lost-after";
  await send();
  await frame.waitFor("document.querySelector('[data-pull-do=check-send]')?.checkVisibility()");
  assert.deepEqual(await frame.evaluate("[document.querySelector('[data-pull-do=review]'), document.querySelector('.pr-find').innerText.includes('先占好高度。')]"), [null, true], "what was written stays until it is known to be there");
  await frame.click("[data-pull-do=check-send]");
  await frame.waitFor("!document.querySelector('.pr-find') && !document.querySelector('[data-pull-do=check-send]')");
  const { body } = world.writes[2]!;
  assert.deepEqual([body.event, body.comments], ["REQUEST_CHANGES", [{ path: "src/pages/MenuList.tsx", line: 4, side: "RIGHT", body: "先占好高度。" }]]);

  git("switch", "-q", "-c", "feature/loyalty"); pushed("feature/loyalty");
  await refresh("document.querySelector('[data-git-branch]').textContent === 'feature/loyalty'");
  await frame.click(".pr-back");
  await frame.click("[data-git-pr-open]");
  await frame.waitFor("!document.querySelector('[data-git-pr-create]').disabled");
  await frame.click("[data-git-pr-create]");
  await send();
  await frame.waitFor("document.querySelector('.pr-open')?.innerText.includes('feature/loyalty') && document.querySelector('[data-git-browser]').checkVisibility()");
  assert.deepEqual([world.writes.length, world.writes[3]!.body.head, world.writes[3]!.body.draft], [4, "feature/loyalty", false]);
});

test("115-9 what the person writes outlasts the page reading again, a push, a refusal nobody could read and going elsewhere while it goes out", { timeout: 300_000 }, async t => {
  let hold: Promise<void> | null = null;
  const waits = () => hold !== null;
  const ctx = await writingPage(t, respond => async (url, init) => { if (hold && init.method === "POST" && url.endsWith("/pulls/21/reviews")) { const until = hold; hold = null; await until; } return respond(url, init); });
  if (!ctx) return;
  const { browser, frame, world, command, sessionId, act, choose, refresh, send, later, settled, type, line } = ctx, review = world.pulls.find(one => one.number === 21)!;
  const value = (selector: string) => frame.evaluate<string>(`document.querySelector('${selector}')?.value`);

  // The page reads again while the summary is being written: nothing is drawn under the person's hands, and all of it once they leave the box.
  await choose(21);
  await frame.waitFor(`document.querySelector('${line(4)}')`);
  await settled();
  await frame.click("[data-pull-summary]");
  await type("First half");
  review.title = "菜单图片，第二版"; review.updatedAt = "2026-12-23T07:00:00Z";
  await frame.evaluate("document.querySelector('[data-git-refresh]').click()");
  await frame.waitFor("!document.querySelector('[data-git-refresh]').disabled");
  await type(", second half");
  assert.deepEqual([await value("[data-pull-summary]"), await frame.evaluate("document.activeElement.matches('[data-pull-summary]')")], ["First half, second half", true]);
  await frame.click(act("verdict", "changes"));
  await frame.waitFor("document.querySelector('[data-git-pulls]').innerText.includes('菜单图片，第二版')");
  assert.equal(await value("[data-pull-summary]"), "First half, second half");

  // A note whose line a push takes out of the change: it is not said to fit, and goes with the summary.
  await frame.click(line(4));
  await frame.waitFor("document.activeElement?.matches('[data-pull-jot]')");
  await type("No height here");
  await frame.click(act("jot-keep"));
  Object.assign(review, { headRefOid: "e".repeat(40), updatedAt: "2026-12-23T08:00:00Z" });
  review.files[0]!.patch = "@@ -30,3 +30,3 @@\n     <li key={item.name}>\n-      <img src={item.photo} />\n+      <img data-src={item.photo} />\n       <span>{item.name}</span>";
  await refresh("document.querySelector('.pr-post [data-moved]')");
  await settled();
  assert.equal(await frame.evaluate("document.querySelector('[data-pull-do=moved-still]')"), null);
  await frame.click(act("moved-sum", "src/pages/MenuList.tsx:after:4"));
  assert.equal(await value("[data-pull-summary]"), "First half, second half\n\n`src/pages/MenuList.tsx:4` No height here");

  // GitHub refuses it and the page cannot read that: it says it does not know, and keeps the review.
  await frame.click(act("review"));
  await command("Network.enable", {}, sessionId); await command("Network.setBlockedURLs", { urls: ["*pulls/sends?number*"] }, sessionId);
  world.nextWrite = 422;
  await send();
  await frame.waitFor("document.querySelector('[data-pull-do=check-send]')?.checkVisibility()", 30_000);
  await command("Network.setBlockedURLs", { urls: [] }, sessionId);
  await frame.click("[data-pull-do=check-send]");
  const words = pageText("zh", "git");
  await frame.waitFor(`document.querySelector('[data-git-pulls]').innerText.includes(${JSON.stringify(words("git.sends.refused"))})`);
  assert.equal(await value("[data-pull-summary]"), "First half, second half\n\n`src/pages/MenuList.tsx:4` No height here");

  // On its way, the person goes to another pull request and comes back: it went out once, and there is no draft left to send again.
  let release = () => {}; hold = new Promise<void>(resolve => { release = resolve; });
  await frame.click(act("review"));
  await browser.waitFor(`document.querySelector('${SEND}') && !document.querySelector('${SEND}').disabled && !document.querySelector('${CARD}').hasAttribute("data-unready")`, 30_000);
  for (let presses = 0; presses < 5 && waits(); presses++) {
    if (await browser.evaluate(`document.querySelector('${SEND}')?.disabled === false`)) await browser.click(SEND);
    for (const end = Date.now() + 2_000; waits() && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 50));
  }
  await choose(18);
  await frame.waitFor("document.querySelector('[data-pull-anchor=\"item:files\"]')");
  await choose(21);
  await frame.waitFor(`document.querySelector('[data-git-pulls]').innerText.includes(${JSON.stringify(words("git.sends.sending"))})`);
  assert.equal(await frame.evaluate("document.querySelector('[data-pull-do=review]')"), null, "nothing to press while it is on its way");
  release();
  const until = Date.now() + 20_000;
  while (!world.writes.length) { assert.ok(Date.now() < until); await new Promise(resolve => setTimeout(resolve, 100)); }
  await choose(18);
  await frame.waitFor("document.querySelector('[data-pull-anchor=\"item:files\"]')");
  await choose(21);
  await frame.waitFor("document.querySelector('[data-pull-do=review]')");
  assert.deepEqual([await value("[data-pull-summary]"), await frame.evaluate("document.querySelector('[data-pull-do=review]').disabled"), world.writes.length], ["", true, 1]);

  // A push while a comment on one's own line is written on the card: the card stays, and goes on from the push once it is closed.
  const own = world.pulls[0]!, file = "src/components/OrderPanel.tsx";
  await settled();
  await choose(18);
  await frame.waitFor("document.querySelector('.pr-intro')");
  await settled();
  await frame.click('[data-pull-anchor="item:files"]');
  const first = `[data-pull-anchor="file:${file}"]`;
  if (await frame.evaluate(`document.querySelector('${first}').getAttribute('aria-expanded') === 'false'`)) await frame.click(first);
  await frame.waitFor(`document.querySelector('${line(8)}')`);
  await frame.click(line(8));
  await browser.waitFor(`document.querySelector('${CARD} [data-send-field]')`, 30_000);
  await browser.click(`${CARD} [data-send-field]`);
  await type("Three sentences about this line");
  const reads = (kind: string) => world.requests.filter(r => r.kind === kind && r.variables.number === 18).length;
  const previous = reads("PullRead");
  Object.assign(own, { headRefOid: NEXT, updatedAt: "2026-12-23T09:00:00Z" });
  await frame.evaluate("document.querySelector('[data-git-refresh]').click()");
  await frame.waitFor("!document.querySelector('[data-git-refresh]').disabled");
  assert.equal(await browser.evaluate(`document.querySelector('${CARD} [data-send-field]')?.value`), "Three sentences about this line");
  // The repository refresh and the read of this particular pull request complete independently.
  for (const end = Date.now() + 20_000; reads("PullRead") === previous;) {
    assert.ok(Date.now() < end, "the open pull request was read after the push");
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  await settled();
  const filesRead = () => reads("file"), before = filesRead(), writes = world.writes.length;
  await later();
  for (const end = Date.now() + 20_000; filesRead() === before;) { assert.ok(Date.now() < end, "the change is read again at the new commit"); await new Promise(resolve => setTimeout(resolve, 50)); }
  await frame.waitFor(`document.querySelector('${line(8)}')`);
  await frame.click(line(8));
  await browser.waitFor(`document.querySelector('${CARD} [data-send-field]')?.value === 'Three sentences about this line'`, 30_000);
  await send();
  assert.equal(world.writes.length, writes + 1, "the restored comment was sent once");
  const last = world.writes.at(-1)!;
  assert.deepEqual([last.body.commit_id, last.body.body], [NEXT, "Three sentences about this line"], "at the commit the line was pressed on last");
});

test("115-9 what is approved is the commit on screen, and notes changed on a card that was put off stay changed", { timeout: 240_000 }, async t => {
  const ctx = await writingPage(t); if (!ctx) return;
  const { browser, frame, world, act, choose, send, later, settled, type, line } = ctx, review = world.pulls.find(one => one.number === 21)!, shown = review.headRefOid;
  await choose(21);
  await frame.waitFor(`document.querySelector('${line(4)}')`);
  await settled();
  await frame.click(act("verdict", "approve"));
  await frame.click("[data-pull-summary]");
  await type("Looks right");
  Object.assign(review, { headRefOid: "e".repeat(40), updatedAt: "2026-12-23T08:00:00Z" });
  await frame.evaluate("document.querySelector('[data-git-refresh]').click()");
  await frame.waitFor("!document.querySelector('[data-git-refresh]').disabled");
  // Straight from the box to the button: the page has not gone on to the push yet, and neither does the approval.
  await frame.click(act("review"));
  await send();
  assert.deepEqual([world.writes[0]!.body.event, world.writes[0]!.body.commit_id], ["APPROVE", shown]);
  await frame.waitFor(`document.querySelector('[data-pull-summary]')?.value === '' && document.querySelector('${line(4)}')`);
  await settled();
  const note = async (number: number, text: string) => { await frame.click(line(number)); await frame.waitFor("document.activeElement?.matches('[data-pull-jot]')"); await type(text); await frame.click(act("jot-keep")); };
  await note(4, "No height");
  await frame.click(act("review"));
  const texts = `[...document.querySelectorAll('${CARD} textarea[data-send-field]')]`;
  await browser.waitFor(`${texts}.some(one => one.value === 'No height')`, 30_000);
  await browser.click(`${CARD} textarea[data-send-field]`);
  await browser.evaluate(`document.activeElement.setSelectionRange(9, 9)`);
  await type(", so the list jumps");
  assert.deepEqual(await browser.evaluate(`${texts}.map(one => one.value)`), ["No height, so the list jumps"]);
  await later();
  await note(5, "And this");
  await frame.click(act("review"));
  await browser.waitFor(`${texts}.map(one => one.value).filter(Boolean).join('|') === 'No height, so the list jumps|And this'`, 30_000);
});
