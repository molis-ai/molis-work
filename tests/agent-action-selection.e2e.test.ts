import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { definePlugin } from "@molis-ai/molis-work-plugin-sdk";
import { PERSONAL_SPACE_PROJECT_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { openCharacters } from "@molis-ai/molis-work-module-characters";
import { grantMcpActions } from "@molis-ai/molis-work-test-kit/local-host-http";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { grantPartitionFixture } from "./fixtures/partition-plugin-fixture-b.js";
import { REVIEW_EVIDENCE } from "./fixtures/review-evidence.js";
import { CODING_COMPOSER, CODING_OPEN, codingAdd, codingType } from "./fixtures/coding-composer.js";

test("Character and Coding discover authorized unknown actions, preserve exact selections and explain withdrawn providers", { timeout: 180_000 }, async t => {
  const read: ActionDefinition = { capability_id: "unknown.character-notes.read", version: 2, operation: "query", action: {
    title: "读取校验笔记", description: "读取此插件的原始笔记", kind: "query", effect: "read", scope: "project", audiences: ["agent"], permissions: ["notes:read"], subject_kinds: [],
    input_schema: { type: "object" }, output_schema: { type: "string" } } };
  const write: ActionDefinition = { ...read, capability_id: "unknown.character-notes.write", operation: "command", action: { ...read.action, title: "修改校验笔记", kind: "operation", effect: "local_write", permissions: ["notes:write"] } };
  const plugin = definePlugin({ manifest: { plugin_uuid: "0e200ea6-9e96-4597-8dfe-06c27e6e9648", version: "1.0.0", name: "校验笔记插件", kind: "app",
    publisher: { publisher_id: "example", signature: "fixture" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: ["notes:read", "notes:write"].map(permission => ({ permission, reason: "访问原笔记" })),
    capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [read, write] },
    async start() { return { kind: "app", actions: [read, write].map(def => ({ ...def, handle: () => "原笔记" })) }; } });
  // The provider is a plugin of this Host, run in the project like any other (batch 109-3: a project library keeps no install table of its own).
  const b = await openGoalBrowser(t, "seeded", undefined, null, undefined, undefined, {}, { project: [plugin] }); if (!b) return;
  const { localHost, projectId, homeDirectory, command, sessionId } = b;
  const child = await pluginFrameBrowser(t,b,"coding");
  let active: Pick<typeof b,"evaluate" | "waitFor" | "click"> = b;
  const evaluate: typeof b.evaluate = (...args) => active.evaluate(...args);
  const waitFor: typeof b.waitFor = (...args) => active.waitFor(...args);
  const click: typeof b.click = (...args) => active.click(...args);
  assert.ok(localHost); assert.ok(projectId);
  const project = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId });
  const { platform, install } = await grantPartitionFixture(localHost, { project_id: projectId, reference: project }, plugin.manifest.plugin_uuid);
  const ref = { capability_id: read.capability_id, version: 2, provider_id: install.plugin_id };
  const caller = { actor_id: "agent:prologue", project_id: projectId, audience: "agent" as const, principal: { kind: "assistant" as const }, permissions: [] };
  // The agent is granted through the access settings, as a person grants it; the Host checks each grant against what the agent can really use.
  await grantMcpActions(b.web, { clientId: caller.actor_id, projectId,
    actions: (await localHost.inspectActions(caller, project)).filter(row => [read.capability_id, write.capability_id].includes(row.capability_id)) });
  const fill = (selector: string, value: string) => evaluate(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});node.value=${JSON.stringify(value)};node.dispatchEvent(new Event('input',{bubbles:true}));node.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  const choose = (selector: string, title: string) => evaluate(`(()=>{const label=[...document.querySelectorAll(${JSON.stringify(selector)})].find(node=>node.textContent.includes(${JSON.stringify(title)}));if(!label)throw new Error('missing choice');label.querySelector('input').click();})()`);
  // Characters' page is Settings › 角色 (specs/archive/page-interaction-flow); other plugins open from the switcher.
  const open = async (id: string) => {
    active = b;
    if (id === "characters") {
      // Settings › 角色 is a settings panel, not a work surface: it is open once the panel shows.
      await click('[data-directory-open="settings"]'); await click('[data-directory-panel=settings] [data-settings-section="characters"]');
      await waitFor("Boolean(document.querySelector('[data-work-surface=settings] [data-settings-panel=characters]')?.getClientRects().length)");
      return;
    }
    await click(`[data-plugin-id="${id}"][data-work-surface-open]`);
    await waitFor(`!document.querySelector('[data-work-surface="${id}"]').hidden`);
    if (id === "coding") active = child;
  };
  const capture = async (name: string) => { const directory = join(process.cwd(), `${REVIEW_EVIDENCE}/agent-actions`); await mkdir(directory, { recursive: true });
    const shot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId); await writeFile(join(directory, name + ".png"), Buffer.from(shot.data, "base64")); };
  await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await b.navigate(() => command("Page.navigate", { url: `${b.origin}/projects/${projectId}/` }, sessionId));
  // The list buttons are enabled once the page script has read the list; a click before that would do nothing.
  // Plan C: a new role is written in the drawer and saved as its first version; there is no separate publish step. Written from
  // 项目设置 › 角色 it also joins this project, and the actions it can be limited to are this project's (where the plugin runs).
  const drawerOpen = "document.querySelector('[data-character-drawer]')?.open && !document.querySelector('[data-character-title]').disabled";
  const savedNow = "document.querySelector('[data-character-drawer]')?.open && !document.querySelector('[data-roles-drawer=save]')";
  const projectRoles = "[data-characters][data-character-scope=project]";
  await b.navigate(() => command("Page.navigate", { url: `${b.origin}/projects/${projectId}/settings/characters` }, sessionId));
  const mountedRoles = `${projectRoles}[data-characters-mounted]`;
  const addRole = `${mountedRoles} [data-roles-act="add"]:enabled`;
  const newRole = `${mountedRoles} .roles-inset--add [data-roles-act="open"][data-roles-arg="new"]:enabled`;
  await waitFor(`document.querySelector(${JSON.stringify(addRole)})?.checkVisibility()`, 60_000);
  await click(addRole);
  // The expanded panel can only be used after the templates read settles.
  await waitFor(`document.querySelector(${JSON.stringify(`${addRole}[aria-expanded="true"]`)})?.checkVisibility()
    && document.querySelector(${JSON.stringify(newRole)})?.checkVisibility()`);
  await click(newRole);
  await waitFor(drawerOpen);
  await fill('[data-character-title]', "仅查询笔记"); await fill('[data-character-instructions]', "只依据实际读取结果回答。");
  await click('[data-character-actions-inherit]');
  await waitFor("document.querySelector('[data-character-actions-list]').textContent.includes('读取校验笔记')");
  await choose('[data-character-actions-list] label', "读取校验笔记");
  await evaluate("document.querySelector('[data-character-actions-field]').scrollIntoView({block:'center'})"); await capture("character-desktop");
  await click('[data-roles-drawer="save"]'); await waitFor(savedNow);
  const personal = openCharacters(homeDirectory, "web-user"); t.after(() => personal.close());
  let draft = personal.service.list().find(row => row.title === "仅查询笔记")!; assert.ok(draft); assert.deepEqual(draft.action_tools, [ref]);
  assert.equal(personal.service.roles.latestVersion(draft.character_id)?.version, 1);
  assert.equal(await evaluate(`document.querySelectorAll('${projectRoles} [data-roles-act="open"][data-roles-arg^="member:"]').length`), 1, "saved here, the role joined this project");
  await click('[data-roles-drawer="close"]');
  // Coding offers this project's roles, so the role just written here is one of its choices.
  await open("coding"); await click('[data-coding-workbench] [data-coding-new]');
  // The box is the workbench bar's (one input), taken by the session on show.
  await b.waitFor(`${CODING_OPEN}`); await b.evaluate(codingType("保留这段任务草稿"));
  await b.evaluate(codingAdd("character")); await waitFor("document.querySelector('[data-coding-character-list]').textContent.includes('仅查询笔记')");
  await choose('[data-coding-character-list] label', "仅查询笔记"); await click('[data-coding-character-save]');
  await waitFor("!document.querySelector('[data-coding-character-dialog]').open");
  await b.evaluate(codingAdd("actions")); await waitFor("document.querySelector('[data-coding-actions-list]').textContent.includes('读取校验笔记')");
  assert.equal(await evaluate("[...document.querySelectorAll('[data-coding-actions-list] label')].find(row=>row.textContent.includes('修改校验笔记')).querySelector('input').disabled"), true);
  await choose('[data-coding-actions-list] label', "读取校验笔记"); await capture("coding-desktop"); await click('[data-coding-actions-save]');
  await waitFor("!document.querySelector('[data-coding-actions-dialog]').open");
  const codingId = await evaluate<string>("document.querySelector('[data-coding-session][aria-current=true]').dataset.codingSession");
  const sessionPath = `/projects/${projectId}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/${codingId}`;
  const saved = await evaluate<any>(`fetch(${JSON.stringify(sessionPath)}).then(response=>response.json())`);
  assert.deepEqual(saved.action_tools, [ref]); assert.equal(saved.draft, "保留这段任务草稿");
  // Coding's rail button opens its session list; the session is opened from there, as a person does after a reload.
  // Withdrawn everywhere it runs, the way switching it off does (revoked, then stopped, so no call starts it again): this project, and the
  // personal space, where Settings › 角色 saves the original (a Host's fixture runs in every partition, batch 109-3).
  const personalSpace = await localHost.ensureWebCatalog(homeDirectory, openMolisWorkProjectCatalog).withCatalog({ homeDirectory }, catalog => catalog.getProject(PERSONAL_SPACE_PROJECT_ID));
  const withdrawn = [{ platform, install }, await grantPartitionFixture(localHost, { project_id: personalSpace.project_id,
    reference: molisWorkHostProjectReference({ databasePath: personalSpace.database_path, projectId: personalSpace.project_id }) }, plugin.manifest.plugin_uuid)];
  for (const running of withdrawn) { running.platform.supervisor.revoke(plugin.manifest.plugin_uuid); await running.platform.runtime.stop(running.install.install_id); }
  await b.reloadPage(); await open("coding");
  // The list is drawn from the page first and redrawn once the state is read: click the row after it settles.
  const row = `document.querySelector('[data-coding-session="${codingId}"]') !== null`;
  await waitFor(row); await new Promise(resolve => setTimeout(resolve, 1000)); await waitFor(row); await click(`[data-coding-session="${codingId}"]`);
  await b.waitFor(`document.querySelector('${CODING_COMPOSER} .mw-composer__input').value === '保留这段任务草稿'`);
  await b.evaluate(codingAdd("actions")); await waitFor("document.querySelector('[data-coding-actions-list]').textContent.includes('原能力、版本或授权不可用')");
  assert.equal(await evaluate("document.querySelector('[data-coding-actions-list] input:checked') !== null"), true);
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false }, sessionId);
  await capture("coding-missing-narrow"); assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
  await click('[data-coding-actions-save]'); await waitFor("!document.querySelector('[data-coding-actions-dialog]').open");
  assert.deepEqual((await evaluate<any>(`fetch(${JSON.stringify(sessionPath)}).then(response=>response.json())`)).action_tools, [ref]);
  // At phone width the rail folds away; the rest of the check is on the desktop layout again.
  await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  // The original is edited where originals live, Settings › 角色. Its first read opens the personal space: allow for its cold start.
  await open("characters");
  const adjust = `[data-characters] [data-roles-act="open"][data-roles-arg="original:${draft.character_id}"]`;
  await waitFor(`Boolean(document.querySelector(${JSON.stringify(adjust)}))`, 60_000);
  // MR19-08: hold the real version read so the editor cannot appear ready while edits would be discarded.
  await evaluate(`(() => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      if (String(args[0]).endsWith('/roles/versions')) {
        window.fetch = original;
        await new Promise(resolve => { window.releaseRoleRead = resolve; });
      }
      return original.apply(window, args);
    };
  })()`);
  await click(adjust);
  await waitFor("typeof window.releaseRoleRead === 'function'");
  assert.equal(await evaluate("document.querySelector('[data-character-title]').disabled"), true);
  await evaluate("window.releaseRoleRead(); delete window.releaseRoleRead");
  await waitFor(drawerOpen);
  // Saving is a new version that runs: with its chosen action withdrawn, the save is refused and the person's edit stays in the drawer.
  await fill('[data-character-title]', "保留失效能力的角色"); await click('[data-roles-drawer="save"]');
  await waitFor("[...document.querySelectorAll('[data-character-drawer-notices], [data-character-notice]')].some(node => node.textContent.includes('不可用'))");
  assert.equal(await evaluate("document.querySelector('[data-character-title]').value"), "保留失效能力的角色", "a refused save keeps the edit");
  draft = personal.service.get(draft.character_id)!; assert.deepEqual([draft.title, draft.action_tools], ["仅查询笔记", [ref]]);
  assert.equal(personal.service.roles.latestVersion(draft.character_id)?.version, 1, "no version is saved over a withdrawn action");
});
