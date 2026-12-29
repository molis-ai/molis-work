import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { CODING_OPEN, codingControl } from "./fixtures/coding-composer.js";
import { addProjectFolder, setProjectFolderAccess } from "./fixtures/project-directories-http.js";

type Folders = { directories: Array<{ workspace_id: string; canonical_path: string; display_name: string; access: "read" | "read_write"; default: boolean }>; revision: string };

test("SYS-15-U9 S-47 Coding links a folder and makes a read-only one read-write only through the trusted workspace service", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome }); if (!browser) return;
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("coding"));
  const prefix = `/projects/${browser.projectId}`;
  const first = join(browser.homeDirectory, "first-workspace"), second = join(browser.homeDirectory, "cancelled-workspace");
  await mkdir(first); await mkdir(second);
  browser.observePageClient(builtinPluginUuid("coding"), "window.workspaceHost = host;");
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + prefix + `/?openPlugin=${builtinPluginUuid("coding")}` }, browser.sessionId));
  await browser.surfaceReady(builtinPluginUuid("coding"));
  // The front page takes the workbench bar's one input for the conversation it begins.
  await browser.waitFor(CODING_OPEN, 20_000);
  // The system's folder window, as the person would answer it: the folder they chose, or nothing.
  await browser.evaluate("(()=>{window.chosen=null;window.windows=0;const inner=window.fetch;window.fetch=async(input,init)=>{if(!String(input?.url||input).endsWith('/api/workspaces/pick'))return inner(input,init);windows++;return Response.json(chosen?{path:chosen}:{cancelled:true});};})()");
  const state = () => browser.evaluate<Folders>(
    `fetch(${JSON.stringify(prefix + "/api/project-settings/directories")}).then(r=>r.json())`);
  const initial = await state();
  for (const path of ["/api/workspaces", "/api/project-settings/directories", "/api/host/plugin-page-workspaces"]) {
    assert.equal(await child.evaluate(`fetch(${JSON.stringify(prefix + path)},{method:'POST',headers:{'x-molis-context-page':'invented'},body:JSON.stringify({operation:'add',value:${JSON.stringify(first)},workspace_path:${JSON.stringify(first)},user_confirmed:true})}).then(r=>r.status)`), 403);
  }
  const defaultFolder = initial.directories.find(item => item.default)!;
  assert.equal(await child.evaluate(`fetch(${JSON.stringify(prefix + "/api/host/plugin-page-workspaces")},{method:'POST',headers:{'x-molis-context-page':'invented'},body:JSON.stringify({operation:'set_read_write',value:${JSON.stringify(defaultFolder.workspace_id)}})}).then(r=>r.status)`), 403);
  const open = async () => {
    await browser.click(codingControl("folder"));
    await child.waitFor("document.querySelector('[data-coding-workspace-dialog]').open");
  };
  const request = async (path: string) => {
    await browser.evaluate(`void(window.chosen=${JSON.stringify(path)})`);
    await child.click("[data-coding-workspace-add]");
    await browser.waitFor(`document.querySelector('[data-page-dialog=confirm]')?.textContent.includes(${JSON.stringify(path)})`);
  };
  await open();
  await child.click("[data-coding-workspace-add]");
  await browser.waitFor("window.windows === 1");
  await child.waitFor("!document.querySelector('[data-coding-workspace-add]').disabled");
  assert.deepEqual([await state(), await browser.evaluate("!!document.querySelector('[data-page-dialog=confirm]')"), await child.evaluate("document.querySelector('[data-coding-workspace-error]').textContent")], [initial, false, ""],
    "closing the folder window changes nothing and is no failure");
  await request(first);
  assert.deepEqual(await state(), initial, "choosing a folder has not authorized it");
  await browser.evaluate("document.querySelector('[data-page-dialog=confirm] [type=submit]').click();document.querySelector('[data-page-dialog=confirm] form').requestSubmit()");
  assert.deepEqual(await state(), initial, "scripted clicks and form submissions cannot confirm the Host dialog");
  await browser.click("[data-page-dialog=confirm] [type=submit]");
  await child.waitFor("!document.querySelector('[data-coding-workspace-dialog]').open");
  const linked = await state(), canonical = await realpath(first), workspace = linked.directories.find(item => item.canonical_path === canonical);
  assert.ok(workspace, JSON.stringify(linked));
  assert.deepEqual([workspace.access, workspace.default], ["read_write", false], "a folder a page adds is read-write, and not the default directory");
  await browser.waitFor(`document.querySelector(${JSON.stringify(codingControl("folder"))})?.textContent.includes('first-workspace')`);
  await open(); await request(second);
  await browser.click("[data-page-dialog=confirm] [type=button]");
  await child.waitFor("!document.querySelector('[data-coding-workspace-add]').disabled");
  assert.deepEqual(await state(), linked, "cancelling adds no directory");
  await child.click("[data-coding-workspace-close]");
  // Making a folder read-write: one outside this project is refused before any dialog; one already read-write asks nothing; a read-only
  // one is named by the Host, not the page.
  const setReadWrite = (id: string) => child.evaluate(`(()=>{const button=document.createElement('button');document.body.append(button);
    window.setReadWriteResult=new Promise(resolve=>button.addEventListener('click',()=>workspaceHost.workspaces.setReadWrite(${JSON.stringify(id)}).then(()=>resolve('set'),error=>resolve(String(error.message))),{once:true}));
    return true})()`).then(() => child.click("body > button:last-of-type"));
  await setReadWrite("outside-this-project");
  assert.notEqual(await child.evaluate("window.setReadWriteResult"), "set");
  assert.deepEqual(await state(), linked, "a folder outside the project is not changed");
  await setReadWrite(workspace.workspace_id);
  assert.equal(await child.evaluate("window.setReadWriteResult"), "set", "already read-write: nothing to ask");
  assert.deepEqual(await state(), linked);
  await setProjectFolderAccess(browser.web, browser.projectId!, first, "read");
  const readOnly = await state();
  await setReadWrite(workspace.workspace_id);
  await browser.waitFor(`document.querySelector('[data-page-dialog=confirm]')?.textContent.includes(${JSON.stringify(workspace.display_name)})`);
  const asked = String(await browser.evaluate("document.querySelector('[data-page-dialog=confirm]').textContent"));
  assert.ok(asked.includes("可读写"), asked);
  await browser.click("[data-page-dialog=confirm] [type=button]");
  assert.equal(await child.evaluate("window.setReadWriteResult"), "已取消");
  assert.deepEqual(await state(), readOnly, "cancelling keeps the folder read-only");
  await setReadWrite(workspace.workspace_id);
  await browser.waitFor(`document.querySelector('[data-page-dialog=confirm]')?.textContent.includes(${JSON.stringify(workspace.display_name)})`);
  await browser.click("[data-page-dialog=confirm] [type=submit]");
  assert.equal(await child.evaluate("window.setReadWriteResult"), "set");
  const moved = await state();
  assert.deepEqual(moved.directories.find(item => item.workspace_id === workspace.workspace_id)?.access, "read_write", "the person confirmed: it is read-write now");
  assert.deepEqual(moved.directories.find(item => item.default)?.workspace_id, defaultFolder.workspace_id, "the default directory stays where it was");
  await open(); await request(second);
  await browser.evaluate(`document.querySelector('[data-work-surface="${builtinPluginUuid("coding")}"]').hidden=true`);
  await browser.waitFor("!document.querySelector('[data-page-dialog=confirm]')");
  assert.deepEqual(await state(), moved, "hiding cancels the pending confirmation");
});

test("BL-set-read-write-revision SYS-15-U9 a read-write switch confirmed in one window after another window changed a different folder succeeds without losing either change", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome }); if (!browser) return;
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("coding"));
  const prefix = `/projects/${browser.projectId}`;
  const asked = join(browser.homeDirectory, "asked-folder"), elsewhere = join(browser.homeDirectory, "elsewhere-folder");
  await mkdir(asked); await mkdir(elsewhere);
  for (const path of [asked, elsewhere]) await addProjectFolder(browser.web, browser.projectId!, path, "read");
  const state = () => browser.evaluate<Folders>(`fetch(${JSON.stringify(prefix + "/api/project-settings/directories")}).then(r=>r.json())`);

  // Window B: the project settings in a second window of its own (not a background tab, so window A stays visible and keeps its dialog),
  // opened before window A brings Coding forward so B shows the project's home rather than the restored Coding tab.
  const { targetId } = await browser.command<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
  t.after(() => browser.command("Target.closeTarget", { targetId }).catch(() => undefined));
  const other = await browser.openPage(targetId);
  await other.viewport(1360, 900);
  await other.command("Page.navigate", { url: browser.origin + prefix + "/" });
  await other.wait("document.readyState === 'complete' && !!document.querySelector('[data-tab-home]') && !!document.querySelector('[data-bar-menu=projects]')", { timeoutMs: 30_000 });
  // Wait for the client to mount the workspace before pressing the projects circle.
  await other.click("[data-bar-menu=projects]");
  await other.wait("document.querySelector('[data-project-panel]')?.checkVisibility()");
  await other.click("[data-project-more]");
  await other.click("[data-project-panel] [data-directory-open=project-settings]");
  await other.wait("!!document.querySelector('[data-directory-panel=project-settings] [data-settings-section=workspaces]')");
  await other.click("[data-directory-panel=project-settings] [data-settings-section=workspaces]");
  await other.wait("!!document.querySelector('[data-directories-add]') && document.querySelector('[data-project-directories]')?.dataset.state==='ready'");
  // Window A: Coding, whose page asks for a folder to be read-write.
  browser.observePageClient(builtinPluginUuid("coding"), "window.workspaceHost = host;");
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + prefix + `/?openPlugin=${builtinPluginUuid("coding")}` }, browser.sessionId));
  await browser.surfaceReady(builtinPluginUuid("coding"));
  await browser.waitFor(CODING_OPEN, 20_000);
  const before = await state();
  const [askedPath, elsewherePath] = [await realpath(asked), await realpath(elsewhere)];
  const askedFolder = before.directories.find(item => item.canonical_path === askedPath)!, elsewhereFolder = before.directories.find(item => item.canonical_path === elsewherePath)!;
  assert.ok(askedFolder && elsewhereFolder, JSON.stringify(before));

  const setReadWrite = (id: string) => child.evaluate(`(()=>{const button=document.createElement('button');document.body.append(button);
    window.setReadWriteResult=new Promise(resolve=>button.addEventListener('click',()=>workspaceHost.workspaces.setReadWrite(${JSON.stringify(id)}).then(()=>resolve('set'),error=>resolve(String(error.message))),{once:true}));
    return true})()`).then(() => child.click("body > button:last-of-type"));
  const dialogNames = (name: string) => browser.waitFor(`document.querySelector('[data-page-dialog=confirm]')?.textContent.includes(${JSON.stringify(name)})`);

  // A opens the confirmation; B then makes another folder read-write; A confirms its own folder (P1-06: no single-user CAS refusal).
  await setReadWrite(askedFolder.workspace_id);
  await dialogNames(askedFolder.display_name);
  const elsewhereSwitch = `[data-directory-row="${elsewhereFolder.workspace_id}"] input[data-act=access]`;
  await other.wait(`!!document.querySelector(${JSON.stringify(elsewhereSwitch)})`);
  await other.evaluate(`document.querySelector(${JSON.stringify(elsewhereSwitch)}).click()`);
  await other.wait("document.querySelector('[data-directories-status]')?.textContent.includes('设为可读写')");
  await browser.click("[data-page-dialog=confirm] [type=submit]");
  assert.equal(await child.evaluate("window.setReadWriteResult"), "set");
  const after = await state();
  assert.equal(after.directories.find(item => item.workspace_id === askedFolder.workspace_id)?.access, "read_write", "A's folder is read-write now");
  assert.equal(after.directories.find(item => item.workspace_id === elsewhereFolder.workspace_id)?.access, "read_write", "B's change stays");
  assert.equal(after.directories.filter(item => item.default).length, 1);
});
