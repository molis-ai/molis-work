import assert from "node:assert/strict";
import test from "node:test";
import type { ProjectPluginInstalledView, RestorablePlugin } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { AuthorizationList } from "@molis-ai/molis-work-contracts/services/agent-host";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { gitEditor } from "./fixtures/git-edit-drafts.js";

const GIT = builtinPluginUuid("git"), NOTICE = "[data-closed-permission-notice]", ROW = `[data-project-plugin="${GIT}"]`;

// S-closed-permissions: the person took Git's permissions back after an uninstall, puts Git back, and finds and turns them on where they stand.
test("C-09 a plugin put back names what the person took back, and one press in its row or over its page makes it work again", { timeout: 240_000 }, async t => {
  const ctx = await gitEditor(t); if (!ctx) return;
  const { browser, frame } = ctx, base = `/projects/${browser.projectId}`, api = base + "/api/plugin-trust";
  type Overview = { plugins: ProjectPluginInstalledView[]; restorable?: RestorablePlugin[] };
  const git = async () => (await browser.web.get<Overview>(api + "/overview")).plugins.find(row => row.plugin_id === GIT && row.state !== "uninstalled")!;
  const go = (path: string) => browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + base + path }, browser.sessionId));
  const works = () => frame.waitFor("document.querySelector('[data-git-browser]')?.checkVisibility() && !document.querySelector('[data-git-refresh]').disabled", 60_000);

  await browser.web.post(api + "/installed/uninstall", { plugin_id: GIT, keep_data: true, target: (await git()).uninstall_target });
  const left = await (await fetch(browser.origin + "/api/settings/authorizations?owner=uninstalled-plugin", { headers: { "x-molis-work-control-token": browser.controlToken } })).json() as AuthorizationList;
  await browser.web.post("/api/settings/authorizations", { owner: "uninstalled-plugin", id: GIT, expected: left.entries.find(row => row.id === GIT)!.expected, kind: "revoke" });

  // Put back: nothing asks first, and the row opens on what is off.
  await go("/settings/plugins");
  await browser.waitFor(`document.querySelector('[data-restore-plugin="${GIT}"]')`, 30_000);
  await browser.click(`[data-restore-plugin="${GIT}"]`);
  await browser.waitFor(`document.querySelector('${ROW}')?.closest('details').querySelector('[data-open-permission="vcs:run"]')?.checkVisibility()`, 60_000);
  assert.deepEqual((await git()).closed_permissions?.map(row => row.permission).sort(), ["connections:use", "vcs:run"]);
  assert.match(await browser.evaluate<string>(`document.querySelector('${ROW}').innerText`), /有 2 项权限关着/u);

  // Its page cannot be used: the shell says why over it, and one press there turns both on and brings the page back in its place.
  await go("/?openPlugin=" + GIT);
  await browser.waitFor(`document.querySelector('${NOTICE}')?.checkVisibility()`, 60_000);
  await browser.evaluate(`document.querySelector('${NOTICE} [data-open-all-permissions]').click()`);
  assert.equal((await git()).closed_permissions?.length, 2, "a press on words that have only just come up does not count");
  for (let presses = 0; await browser.evaluate<boolean>(`document.querySelector('${NOTICE} [data-open-all-permissions]:enabled') !== null`); presses++) {
    assert.ok(presses < 8, "the press is taken once the words have stood");
    await new Promise(resolve => setTimeout(resolve, 600));
    await browser.click(`${NOTICE} [data-open-all-permissions]`);
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  await browser.waitFor(`!document.querySelector('${NOTICE}')`, 30_000);
  assert.equal((await git()).closed_permissions, undefined);
  await works();

  // 「撤销」 puts them back off, and the page says so again.
  await browser.waitFor("document.querySelector('[data-toast] button')?.checkVisibility()", 30_000);
  await browser.click("[data-toast] button");
  await browser.waitFor(`document.querySelector('${NOTICE}')?.checkVisibility()`, 60_000);
  assert.equal((await git()).closed_permissions?.length, 2);

  // The same press in settings, one at a time.
  await go("/settings/plugins");
  await browser.waitFor(`document.querySelector('${ROW}')`, 30_000);
  await browser.click(`summary:has(${ROW})`);
  await browser.click(`details:has(${ROW}) [data-open-permission="vcs:run"]`);
  await browser.waitFor(`document.querySelector('${ROW}')?.closest('details').open && !document.querySelector('details:has(${ROW}) [data-open-permission="vcs:run"]')`, 60_000);
  assert.deepEqual((await git()).closed_permissions?.map(row => row.permission), ["connections:use"], "only the one that was pressed");
  await go("/?openPlugin=" + GIT);
  await works();
});
