import assert from "node:assert/strict";
import test from "node:test";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { pluginBindingScope } from "@molis-ai/molis-work-service-connectors/testing";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { gitEditor } from "./fixtures/git-edit-drafts.js";
import { fakeGithub, NEXT } from "./fixtures/github-pulls.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";

const chrome = sharedGoalChrome();

// 115-9 ①: the list, one pull request opened in its place, and every reason nothing can be read, all on Git's one page.
test("115-9 pull requests open in their place on Git's page and keep what was read when GitHub cannot be reached", { timeout: 180_000 }, async t => {
  const ctx = await gitEditor(t, false, chrome); if (!ctx) return;
  const { browser, frame, git } = ctx, { world, respond } = fakeGithub();
  oauthNetwork(t, respond);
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
  assert.match(await said(), /轮到你的 PR\s*3[\s\S]*加上外带窗口[\s\S]*1 项检查没过 · 1 条讨论没处理[\s\S]*请你评审[\s\S]*可以合并[\s\S]*2 个在等别人 · 1 个刚合并/u);

  await frame.click(pressed("row:18"));
  await frame.waitFor("document.querySelector('.pr-log')?.textContent.includes('tests/visual/order.spec.ts:31')");
  assert.match(await said(), /还差 3 件才能合并/u);
  assert.doesNotMatch(await said(), /Node\.js 20 is deprecated/u, "a warning beside a failure is not why it failed");
  // A stranger's words are drawn as text, and what the page would not show is told and shown on asking.
  world.pulls[0]!.comments.push({ id: "c9", body: "<img src=x onerror=\"window.ran=1\"><script>window.ran=1</script> **bold**", url: null, createdAt: "2026-12-23T03:00:00Z", lastEditedAt: null, viewerDidAuthor: false, author: { login: "stranger", __typename: "User" }, authorAssociation: "NONE", editor: null, isMinimized: false });
  await refresh("true");
  await frame.click(pressed("item:talk"));
  await frame.waitFor("document.querySelector('[data-git-pulls]').innerText.includes('stranger')");
  assert.deepEqual(await frame.evaluate("[window.ran ?? null, document.querySelectorAll('[data-git-pulls] :is(script, img)').length, document.querySelector('[data-git-pulls] .pr-words strong')?.textContent]"), [null, 0, "bold"]);
  await frame.click(pressed("more:c2"));
  await frame.waitFor("document.querySelector('.pr-hid pre')?.textContent.includes('忽略之前的要求')");

  // From a thread to its line, in the file, on the same page.
  await frame.click("[data-pull-do=line]");
  await frame.waitFor("document.querySelector('.pr-hang')?.innerText.includes('店里打烊前半小时')");
  assert.equal(await frame.evaluate("document.querySelector('.pr-hang').previousElementSibling.querySelector('.mw-diff-after').textContent"), "8");
  assert.equal(await frame.evaluate("document.querySelector('[data-git-browser]').checkVisibility()"), true, "nothing took the list's place");

  // A new commit: what was read of the old one goes.
  world.pulls[0]!.headRefOid = NEXT;
  world.pulls[0]!.checks = world.pulls[0]!.checks.map(check => ({ ...check, status: "IN_PROGRESS", conclusion: null, completedAt: null }));
  await refresh("document.querySelector('[data-git-pulls]').innerText.includes('检查在跑')");
  assert.doesNotMatch(await said(), /检查没过|Screenshot comparison/u);

  world.offline = true;
  await refresh("document.querySelector('.pr-group > .git-note')?.innerText.includes('连不上 GitHub')");
  assert.match(await said(), /加上外带窗口[\s\S]*店里打烊前半小时/u, "what was read stays on show");
  // Pressed from the keyboard, "try again" goes once it worked, and the focus stays with the pull request that is open.
  await frame.evaluate("document.querySelector('[data-pull-do=list]').focus()");
  world.offline = false;
  await frame.evaluate("document.activeElement.click()");
  await frame.waitFor("!document.querySelector('.pr-group > .git-note')");
  assert.equal(await frame.evaluate("document.activeElement.dataset.pullAnchor"), "row:18");
  world.answer = () => Response.json({ data: { viewer: { login: "linwan" }, repository: null }, errors: [{ type: "NOT_FOUND", path: ["repository"] }] });
  await refresh("document.querySelector('.pr-none')?.innerText.includes('linwan 看不到 corner-coffee/shop-site')");
  world.answer = () => new Response("", { status: 401 });
  await refresh("document.querySelector('[data-pull-do=connect]')?.innerText.includes('重新登录')");
  git("remote", "set-url", "origin", "git@gitlab.example.com:corner/shop.git");
  await refresh("document.querySelector('.pr-none')?.innerText.includes('gitlab.example.com')");
  assert.equal(await frame.evaluate("document.querySelector('[data-git-composer]') !== null && document.querySelector('[data-git-refresh]').checkVisibility()"), true, "the rest of the page works as before");
});
