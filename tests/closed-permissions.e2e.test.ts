import assert from "node:assert/strict";
import test from "node:test";
import type { ProjectPluginInstalledView, RestorablePlugin } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { AuthorizationList } from "@molis-ai/molis-work-contracts/services/agent-host";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pressWhileSettling, STEADY_MS } from "./fixtures/steady-press.js";
import { gitEditor } from "./fixtures/git-edit-drafts.js";

const GIT = builtinPluginUuid("git"), FEED = builtinPluginUuid("feed"), NOTICE = "[data-closed-permission-notice]", ROW = `[data-project-plugin="${GIT}"]`;

// S-closed-permissions: the person took Git's permissions back after an uninstall, puts Git back, and finds and turns them on where they stand.
test("C-09 a plugin put back names what the person took back, and one press in its row or over its page makes it work again", { timeout: 240_000 }, async t => {
  const ctx = await gitEditor(t); if (!ctx) return;
  const { browser, frame } = ctx, base = `/projects/${browser.projectId}`, api = base + "/api/plugin-trust";
  type Overview = { plugins: ProjectPluginInstalledView[]; restorable?: RestorablePlugin[] };
  const plugin = async (id: string) => (await browser.web.get<Overview>(api + "/overview")).plugins.find(row => row.plugin_id === id && row.state !== "uninstalled")!;
  const git = () => plugin(GIT);
  const go = (path: string) => browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + base + path }, browser.sessionId));
  const works = () => frame.waitFor("document.querySelector('[data-git-browser]')?.checkVisibility() && !document.querySelector('[data-git-refresh]').disabled", 60_000);

  /** 卸载并保留数据, then every agreement it left is taken back. */
  const takeBack = async (id: string) => {
    await browser.web.post(api + "/installed/uninstall", { plugin_id: id, keep_data: true, target: (await plugin(id)).uninstall_target });
    const left = await (await fetch(browser.origin + "/api/settings/authorizations?owner=uninstalled-plugin", { headers: { "x-molis-work-control-token": browser.controlToken } })).json() as AuthorizationList;
    await browser.web.post("/api/settings/authorizations", { owner: "uninstalled-plugin", id, expected: left.entries.find(row => row.id === id)!.expected, answer: null });
  };
  const putBack = async (id: string) => {
    const choice = (await browser.web.get<Overview>(api + "/overview")).restorable!.find(row => row.plugin_id === id)!;
    await browser.web.post(api + "/installed/restore", { plugin_id: id, target: choice.target, package_digest: choice.package_digest });
  };
  const seen = () => browser.waitFor(`document.querySelector('${NOTICE}')?.checkVisibility()`, 60_000);
  // Count permission changes only, including a failed first request. Each navigation creates a fresh page.
  const observe = () => browser.evaluate(`(() => {
    const fetch = window.fetch;
    window.permissionWrites = 0;
    window.fetch = async (input, init) => {
      if (String(input?.url ?? input).endsWith("/api/plugin-trust/installed/permissions")) {
        window.permissionWrites++;
        if (window.refusePermissionWrite) throw new TypeError("offline");
      }
      return fetch(input, init);
    };
  })()`);
  const writes = () => browser.evaluate<number>("window.permissionWrites");
  const all = "[data-open-all-permissions]";
  const press = async (control: string, failed = false) => {
    const selector = `${NOTICE} ${control}`, before = await writes();
    // Wait for a full steady window on the same notice without pressing, with nothing over any of it, such as the toast of what was just undone. A gap between observations starts it again.
    await browser.evaluate("window.permissionReady = undefined");
    await browser.waitFor(`(() => {
      const button = document.querySelector('${selector}:enabled'), now = performance.now();
      if (!button?.checkVisibility() || !button.closest('${NOTICE}').hasAttribute('data-cover-settled')) { window.permissionReady = undefined; return false; }
      const box = button.closest('${NOTICE}').getBoundingClientRect(), at = window.permissionReady;
      const rect = [box.x, box.y, box.width, box.height].join();
      if (!at || at.button !== button || at.rect !== rect || now - at.last >= ${STEADY_MS}) {
        window.permissionReady = { button, rect, since: now, last: now };
        return false;
      }
      at.last = now;
      return now - at.since >= ${STEADY_MS};
    })()`, 30_000);
    await browser.click(selector);
    await browser.waitFor(failed
      ? `document.querySelector('${selector}:enabled') && document.querySelector('${NOTICE} [role="alert"]')?.checkVisibility()`
      : `!document.querySelector('${NOTICE}')`, 30_000);
    assert.equal(await writes(), before + Number(control === all), "one permission request per press, none for Not now");
  };
  await takeBack(GIT);

  // Put back: nothing asks first, and the row opens on what is off.
  await go("/settings/plugins");
  await browser.waitFor(`document.querySelector('[data-restore-plugin="${GIT}"]')`, 30_000);
  await browser.click(`[data-restore-plugin="${GIT}"]`);
  await browser.waitFor(`document.querySelector('${ROW}')?.closest('details').querySelector('[data-open-permission="vcs:run"]')?.checkVisibility()`, 60_000);
  assert.deepEqual((await git()).closed_permissions?.map(row => row.permission).sort(), ["connections:use", "sources:pull_connector", "vcs:run"]);
  assert.match(await browser.evaluate<string>(`document.querySelector('${ROW}').innerText`), /3 项权限已关闭/u);

  // Its page cannot be used: the shell says why over it, and one press there turns them all on and brings the page back in its place.
  await go("/?openPlugin=" + GIT);
  await seen();
  await observe();
  await browser.evaluate(`document.querySelector('${NOTICE} ${all}').click()`);
  assert.equal(await writes(), 0);
  assert.equal((await git()).closed_permissions?.length, 3, "a scripted click with no press does not count");
  // Words on the page that cannot be kept (the save is made to fail): the page stays, says so beside 「重新加载」, and 「撤销」 is still there.
  await browser.evaluate("(() => { const page = globalThis.molisWorkAccountTransition; globalThis.keptSave = page.saveBeforeMove; page.saveBeforeMove = () => Promise.reject(new Error('not saved')); })()");
  await press(all);
  assert.equal((await git()).closed_permissions, undefined);
  await browser.waitFor("document.querySelector('[data-ui-client-retry]')?.checkVisibility()", 30_000);
  assert.match(await browser.evaluate<string>("document.querySelector('[data-ui-client-retry]').parentElement.innerText"), /草稿保存失败/u);
  await browser.evaluate("globalThis.molisWorkAccountTransition.saveBeforeMove = globalThis.keptSave");

  // 「撤销」 puts them back off, and the page says so again.
  await browser.waitFor("document.querySelector('[data-toast] button')?.checkVisibility()", 30_000);
  const beforeUndo = await writes();
  await pressWhileSettling(browser, {
    surface: NOTICE, locate: `document.querySelector('${NOTICE} ${all}')`, attempts: 1,
    scene: () => browser.click("[data-toast] button"),
  });
  await browser.waitFor(`document.querySelector('${NOTICE} [role="alert"]')?.checkVisibility()`);
  assert.equal(await writes(), beforeUndo + 1, "undo closed them, the real press while the notice appeared did not open them");
  assert.equal(await browser.evaluate("document.querySelector('[data-ui-client-retry]') !== null"), false, "the page is drawn again, so the offer to do it is gone");
  assert.equal((await git()).closed_permissions?.length, 3);
  // A failed change leaves the notice in place until the person explicitly tries again.
  await browser.evaluate("window.refusePermissionWrite = true");
  await press(all, true);
  assert.equal((await git()).closed_permissions?.length, 3);
  await browser.evaluate("window.refusePermissionWrite = false");
  await press(all);
  await works();
  await takeBack(GIT);
  await putBack(GIT);

  // The same press in settings, one at a time.
  await go("/settings/plugins");
  await browser.waitFor(`document.querySelector('${ROW}')`, 30_000);
  await browser.click(`summary:has(${ROW})`);
  await browser.click(`details:has(${ROW}) [data-open-permission="vcs:run"]`);
  await browser.waitFor(`document.querySelector('${ROW}')?.closest('details').open && !document.querySelector('details:has(${ROW}) [data-open-permission="vcs:run"]')`, 60_000);
  assert.deepEqual((await git()).closed_permissions?.map(row => row.permission), ["connections:use", "sources:pull_connector"], "only the one that was pressed");
  await go("/?openPlugin=" + GIT);
  await works();

  // A page that cannot be drawn at all, in a narrow window: the way out is not under the shell's own 「重新加载」.
  await takeBack(FEED);
  await putBack(FEED);
  await browser.setViewport(390, 844);
  await go("/?openPlugin=" + FEED);
  await seen();
  await observe();
  await press(".mw-btn--ghost");
  await go("/?openPlugin=" + FEED);
  await browser.waitFor("document.querySelector('[data-ui-client-retry]')?.checkVisibility()", 60_000);
  await browser.waitFor("performance.getEntriesByType('resource').some(entry => entry.name.includes('/api/plugin-trust/overview') && entry.responseEnd > 0)", 30_000);
  await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)))");
  assert.equal(await browser.evaluate(`document.querySelector('${NOTICE}') !== null`), false, "what the person left off is not brought up again");
  await browser.evaluate("localStorage.clear()");
  await go("/?openPlugin=" + FEED);
  await seen();
  await observe();
  await press(all);
  await browser.waitFor(`document.querySelector('[data-work-surface="${FEED}"]')?.dataset.uiClientState === 'ready'`, 60_000);
  assert.equal((await plugin(FEED)).closed_permissions, undefined);
});
