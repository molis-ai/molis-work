import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openBoardBrowser as openGoalBrowser } from "./fixtures/board-browser.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";
import { shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

const GIT_PLUGIN_ID = builtinPluginUuid("git");
const DIFF_PLUGIN_ID = builtinPluginUuid("diff");
const chrome = sharedGoalChrome();
import { CODING_BOX, CODING_COMPOSER, CODING_OPEN, CODING_SEND, CODING_SEND_READY, CODING_TAKEN, codingAdd } from "./fixtures/coding-composer.js";
import { saveFirstModel, standInKey } from "./fixtures/first-model-browser.js";
import { startModelStandIn } from "./fixtures/model-stand-in.js";

const modelHint = ".mw-composer-requirement";

test("Coding keeps one model action above the input until setup succeeds, without sending the draft", { timeout: 120_000 }, async t => {
  const standIn = await startModelStandIn(standInKey);
  t.after(() => standIn.close());
  const b = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!b) return;
  const id = builtinPluginUuid("coding"), frame = await pluginFrameBrowser(t, b, id);
  await b.setViewport(1440, 960);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/?openPlugin=${id}` }, b.sessionId));
  await b.surfaceReady(id);
  await frame.click("[data-coding-face=sessions]");
  await frame.waitFor("document.querySelector('[data-coding-new]')?.disabled === false");
  await frame.click("[data-coding-new]");
  const ready = `${CODING_OPEN} && document.querySelector('${modelHint} button')?.checkVisibility()`;
  await b.waitFor(ready, 25_000);
  const mode = `${CODING_COMPOSER} [role=combobox]`;
  const pickMode = async (way: string) => {
    await b.click(mode);
    const choice = `.mw-select-picker__menu:popover-open [data-value=${way}]`;
    await b.waitFor(`document.querySelector('${choice}')?.checkVisibility()`);
    await b.click(choice);
    await b.waitFor(`document.querySelector('${CODING_COMPOSER} [data-composer-control=intent]')?.value === '${way}'`);
  };
  const draft = "你好  帮我看一下这个项目";
  await b.click(CODING_BOX);
  await b.command("Input.insertText", { text: draft }, b.sessionId);
  await pickMode("plan");
  await b.waitFor(`document.querySelector('${mode}')?.title.includes('规划')`);
  await pickMode("discuss");
  await b.waitFor(`document.querySelector('${mode}')?.getAttribute('aria-label')?.includes('讨论')`);
  assert.equal(await b.evaluate(`document.querySelector('${CODING_BOX}').value`), draft);
  for (const width of [1440, 320]) {
    await b.setViewport(width, width === 320 ? 844 : 960, width === 320);
    await b.waitFor(CODING_SEND_READY);
    assert.ok(await b.evaluate(`(() => {
      const key = document.querySelector('${mode}'), r = key.getBoundingClientRect();
      const clock = document.querySelector('.mw-capsule__state:not([hidden])').getBoundingClientRect();
      const icon = key.closest('.mw-composer__choice').querySelector(':scope > svg').getBoundingClientRect();
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      return r.width === clock.width && r.height === clock.height && clock.right < r.left
        && Math.abs(r.top - clock.top) < 1 && Math.abs(x - icon.x - icon.width / 2) < 1
        && Math.abs(y - icon.y - icon.height / 2) < 1 && key.contains(document.elementFromPoint(x, y));
    })()`), `the mode glyph is centered inside a reachable circle next to history at ${width}px`);
    await b.click(CODING_SEND);
    await b.waitFor(`document.activeElement === document.querySelector('${modelHint} button')`);
    assert.ok(await b.evaluate(`(() => {
      const row = document.querySelector('${modelHint}'), input = document.querySelector('[data-assistant-island] .mw-composer__box');
      const box = input.getBoundingClientRect(), line = row.getBoundingClientRect(), button = row.querySelector('button');
      const tag = document.querySelector('[data-assistant-island] [data-composer-receiver]'), chip = tag.parentElement.getBoundingClientRect();
      const mid = node => { const r = node.getBoundingClientRect(); return r.y + r.height / 2; };
      const reachable = node => {
        const rect = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(rect.right - 12, mid(node)));
      };
      const status = row.querySelector('[role=status]'), warning = row.querySelector('svg');
      return document.querySelectorAll('${modelHint}').length === 1 && !input.contains(row) && !input.contains(tag)
        && line.bottom < box.top && chip.bottom < box.top && Math.abs(mid(button) - mid(tag)) < 1
        && Math.abs(chip.top - line.top) < 1 && Math.abs(chip.bottom - line.bottom) < 1
        && (innerWidth > 600 || (chip.height >= 44 && button.getBoundingClientRect().height >= 44))
        && Math.abs(chip.left - box.left) < 1 && Math.abs(line.right - box.right) < 1 && chip.right + 5 <= line.left
        && chip.left >= 0 && line.right <= innerWidth && reachable(button) && reachable(tag)
        && Math.abs(mid(warning) - mid(button)) < 1
        && (innerWidth === 320 ? button.title === status.textContent : Math.abs(mid(warning) - mid(status)) < 1)
        && button.textContent.trim() === '打开模型设置' && !input.innerText.includes('请先选择可用的模型')
        && status.textContent === '请先选择可用的模型' && row.scrollWidth <= row.clientWidth;
    })()`), `one aligned, reachable action at ${width}px`);
    assert.equal(await b.evaluate(`document.querySelector('${CODING_BOX}').value`), draft);
    if (width === 320) {
      assert.ok(await frame.evaluate(`(() => {
        const title = document.querySelector('[data-coding-welcome] h2').getBoundingClientRect();
        const turns = document.querySelector('[data-coding-turns]').getBoundingClientRect();
        const help = document.querySelector('.mw-help-auto-trigger')?.getBoundingClientRect();
        const workspace = document.querySelector('.coding-welcome-kicker').getBoundingClientRect();
        return title.top >= turns.top && title.bottom <= turns.bottom && workspace.right <= turns.right && (!help || turns.bottom <= help.top);
      })()`), "the welcome still starts in view when the bar takes more height");
    }
    await b.click(`${modelHint} button`);
    await b.waitFor("document.querySelector('[data-assistant-island]')?.dataset.receiver !== 'page' && document.querySelector('[data-model-template]') && document.querySelector('[data-return-bar-back]')?.checkVisibility()", 15_000);
    assert.equal(await b.evaluate(`!!document.querySelector('${modelHint}')?.checkVisibility()`), false, "the settings input has no Coding hint");
    if (width === 1440) {
      await b.click("[data-settings-return-bar] [data-return-bar-back]");
      await b.waitFor(ready, 20_000);
      assert.equal(await b.evaluate(`document.querySelector('${CODING_BOX}').value`), draft);
    }
  }
  await saveFirstModel(b, standIn.baseUrl, true);
  await b.waitFor(`!document.querySelector('[data-cover-chip=settings]') && ${CODING_OPEN} && !document.querySelector('${modelHint}')`, 25_000);
  await frame.waitFor("document.querySelector('[data-coding-resume] [data-resume-prompt=dismiss]')?.checkVisibility()", 15_000);
  await frame.click("[data-coding-resume] [data-resume-prompt=dismiss]");
  assert.equal(await b.evaluate(`document.querySelector('${CODING_BOX}').value`), draft);
  assert.equal(standIn.requests.length, 1, "only the connection test ran");
});

// W5-02-REG-06: real generated-catalog startup, materials snapshots, Diff and Git readers, and Coding's files face (WMD-05: a file
// opened there shows in the side panel's reader, whose 固定快照 menu hands Diff its versions before and after). WMD-01: with Files
// retired, Coding's own face and the side-panel materials reader still browse, preview and reference the same project folder.
test("QEA-186: Coding tools open real stages, preserve session tabs and read fixed workspace content", { timeout: 240_000 }, async t => {
  const b = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome }); if (!b) return;
  const { command, sessionId } = b;
  const views = Object.fromEntries(await Promise.all([GIT_PLUGIN_ID, DIFF_PLUGIN_ID, builtinPluginUuid("coding")].map(async id => [id, await pluginFrameBrowser(t, b, id)])));
  type Frame = (typeof views)[string];
  let active: typeof b | Frame = b;
  const evaluate: typeof b.evaluate = (...args) => active.evaluate(...args);
  const waitFor = (expression: string, timeoutMs = 30_000): Promise<void> => active.waitFor(expression, timeoutMs);
  const click = (selector: string): Promise<void> => active === b
    ? b.click(selector)
    : (active as Frame).click(selector, 1, "center", 30_000);
  const prefix = `${b.origin}/projects/${b.projectId}`;
  const workspace = join(b.homeDirectory, "coding-fixture");
  await writeFile(join(b.homeDirectory, "language-servers.json"), JSON.stringify({ servers: [{ extensions: [".ts"], command: process.execPath, args: [fileURLToPath(new URL("./fixtures/fake-lsp-server.mjs", import.meta.url))] }] }));
  await mkdir(join(workspace, "nested"), { recursive: true });
  await writeFile(join(workspace, "note.txt"), "first\n中文🙂\n");
  await writeFile(join(workspace, "symbols.ts"), "export function greet(name: string): string {\n  return `hi ${name}`;\n}\n");
  await writeFile(join(workspace, "nested", "empty.txt"), "");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: workspace, stdio: "pipe" });
  git("init", "-b", "main"); git("config", "user.name", "Fixture"); git("config", "user.email", "fixture@example.invalid");
  git("add", "."); git("commit", "-m", "initial");
  const fill = (selector: string, value: string) => evaluate(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});node.value=${JSON.stringify(value)};node.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  // The box and its controls are the workbench bar's (one input): set in the top document.
  const barFill = (selector: string, value: string) => b.evaluate(`(()=>{const node=document.querySelector(${JSON.stringify(selector)});node.value=${JSON.stringify(value)};node.dispatchEvent(new Event('input',{bubbles:true}));node.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  const open = async (plugin: string) => {
    await b.click("[data-bar-menu=plugins]");
    await b.waitFor("document.querySelector('[data-plugin-find]') === document.activeElement");
    await b.click(`[data-plugin-strip] [data-work-surface-open="${plugin}"]`);
    await b.waitFor(`document.querySelector('[data-work-surface="${plugin}"]').getBoundingClientRect().width > 100 && !document.querySelector('[data-work-surface="${plugin}"]').hidden`, 30_000);
    active = views[plugin]!;
  };
  const coding = '[data-coding-workbench]';
  const capture = async (name: string) => {
    if (!shouldSaveReviewScreenshots()) return;
    const directory = join(process.cwd(), ".tmp/coding-component-board-v2"); await mkdir(directory, { recursive: true });
    const shot = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
    await writeFile(join(directory, `${name}.png`), Buffer.from(shot.data, "base64"));
  };
  await command("Emulation.setDeviceMetricsOverride", { width: 1360, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await command("Page.addScriptToEvaluateOnNewDocument", { source: "window.codingTestErrors=[];addEventListener('error',e=>codingTestErrors.push(e.message));addEventListener('unhandledrejection',e=>codingTestErrors.push(String(e.reason)));" }, sessionId);
  await b.navigate(() => command("Page.navigate", { url: b.origin + "/__ui/catalog?chapter=all" }, sessionId));
  const boardFrame = await evaluate(`(()=>{const h=document.querySelector('.mw-catalog-shell .mw-frame__header'),title=h.querySelector('h2');return {padding:getComputedStyle(h).padding,font:getComputedStyle(title).fontSize,weight:getComputedStyle(title).fontWeight};})()`);
  await b.navigate(() => command("Page.navigate", { url: prefix + "/" }, sessionId));
  // Folders are added in project settings (「文件夹」); the default working directory is the folder Git and Coding use when none is named.
  const showWorkspaceSettings = async () => {
    active = b;
    await click('[data-project-panel] [data-directory-open=project-settings]');
    await waitFor("!!document.querySelector('[data-directory-panel=project-settings] [data-settings-section=workspaces]')");
    await click('[data-directory-panel=project-settings] [data-settings-section=workspaces]');
    await waitFor("!!document.querySelector('[data-directories-add]') && document.querySelector('[data-project-directories]')?.dataset.state==='ready'");
  };
  await showWorkspaceSettings();
  await fill('[data-directories-add] [name=path]', workspace);
  await click('[data-directories-add] [type=submit]');
  await waitFor("document.querySelector('[data-directories-list]').textContent.includes('coding-fixture') && !document.querySelector('[data-directories-add] [type=submit]').disabled");
  await click("[data-directories-list] [data-directory-row]:has([title$='/coding-fixture']) [data-act=set-default]");
  await waitFor("document.querySelector('[data-directories-default] [data-text=default]')?.title.endsWith('/coding-fixture')");
  await capture("workspace-desktop");
  // Coding's files face reads the folder it works in through the platform; a file opens in the side panel's reader, and 固定快照
  // there fixes it as Diff's version before or after (materials-ui-contract §2, §5).
  const codingTree = `${coding} [data-coding-files-tree]`;
  const showCodingFiles = async () => {
    await open(builtinPluginUuid("coding"));
    await click(`${coding} [data-coding-face="files"]`);
    await waitFor(`document.querySelector('${codingTree} [title="note.txt"]') && document.querySelector('${coding} [data-coding-files-role]').textContent === '项目目录'`).catch(async error => {
      throw new Error(JSON.stringify(await evaluate(`({status:document.querySelector('[data-coding-files-status]')?.textContent,role:document.querySelector('[data-coding-files-role]')?.textContent,tree:document.querySelector('[data-coding-files-tree]')?.outerHTML,root:document.querySelector('[data-coding-workbench]')?.dataset})`)), { cause: error });
    });
  };
  const fixFromCoding = async (port: "before" | "after", text: string) => {
    await showCodingFiles();
    await click(`${codingTree} [title="note.txt"]`);
    await waitFor(`document.querySelector('${coding} [data-coding-files-status]').textContent.includes('note.txt')`);
    active = b;
    await waitFor(`!document.querySelector('[data-side-materials-tools]').hidden && (document.querySelector('[data-side-materials-window]')?.textContent ?? '').startsWith(${JSON.stringify(text)})`, 15_000);
    await click('[data-side-materials="pin"]');
    await click(`[data-side-materials-menu] [data-port="${port}"]`);
    await waitFor(`(document.querySelector('[data-side-materials-held]:not([hidden]) span')?.textContent ?? '').includes(${JSON.stringify(port === "before" ? "对比前" : "对比后")})`, 10_000);
    // Escape in the side panel puts it away, as the person would before going back to the page under it.
    await evaluate("document.querySelector('[data-side-materials=pin]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await waitFor("document.body.dataset.sideOpen === 'false'");
  };
  await fixFromCoding("before", "first");
  await writeFile(join(workspace, "note.txt"), "second\n中文🙂\n");
  // Since S1 Diff compares the versions fixed through the materials service, from the reader's 固定快照 menu.
  await fixFromCoding("after", "second");
  await command("Network.enable", {}, sessionId);
  // Diff is laid out as a plugin stage (E-14): the heading drawn by the stage, the page's actions at its right,
  // one centred column at most 960px wide, and the content inside it, not from the window's edge.
  const stage = (id: string) => evaluate<{ heading: string; actions: string[]; inset: number; column: number; contentLeft: number }>(`(() => {
    const shell = document.querySelector('[data-companion="${id}"]'), list = shell.querySelector(':scope > .plugin-stage-list'), chrome = list.querySelector(':scope > .plugin-stage-chrome');
    const style = getComputedStyle(list), inset = parseFloat(style.paddingLeft), box = list.getBoundingClientRect();
    return { heading: getComputedStyle(chrome, '::before').content, actions: [...chrome.querySelectorAll(':scope > button')].map(button => button.textContent.trim()),
      inset, column: list.clientWidth - inset - parseFloat(style.paddingRight), contentLeft: shell.querySelector('[data-companion-content]').getBoundingClientRect().left - box.left }; })()`);
  await open(DIFF_PLUGIN_ID);
  await waitFor(`document.querySelector('[data-companion="${DIFF_PLUGIN_ID}"] [data-phase=ready]')`);
  const compared = await evaluate<string>(`document.querySelector('[data-companion="${DIFF_PLUGIN_ID}"] [data-companion-content]').textContent`);
  assert.match(compared, /first/); assert.match(compared, /second/, "Diff reads both versions fixed from the reader");
  const diffStage = await stage(DIFF_PLUGIN_ID);
  assert.match(diffStage.heading, /Diff/); assert.deepEqual(diffStage.actions, ["打开资料", "刷新", "帮助"]);
  // A comparison takes the wide measure: two columns of code do not fit the one for reading.
  assert.ok(diffStage.inset >= 32 && diffStage.column <= 1152 && diffStage.contentLeft >= 32, JSON.stringify(diffStage));
  await capture("diff-desktop");
  await writeFile(join(workspace, "note.txt"), "staged\n中文🙂\n");
  git("add", "note.txt");
  await writeFile(join(workspace, "note.txt"), "second\n中文🙂\n");
  await command("Network.setBlockedURLs", { urls: [`${prefix}/api/plugins/${GIT_PLUGIN_ID}/state`] }, sessionId);
  await open(GIT_PLUGIN_ID);
  await waitFor(`/连不上/.test(document.querySelector('[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-status]').textContent) && !/fetch/i.test(document.querySelector('[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-status]').textContent)`);
  await command("Network.setBlockedURLs", { urls: [] }, sessionId);
  // The page also reads again by itself when it hears of a change in the project; then the list is there and nothing is left to retry.
  await click(`[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-status] button`).catch(async (error: unknown) => {
    if (!await evaluate(`Boolean(document.querySelector('[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-path]'))`)) throw error;
  });
  await waitFor(`document.querySelector('[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-path]')`);
  await waitFor(`!document.querySelector('[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-refresh]').disabled`);
  await click(`[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-group=staged] [data-git-path]`);
  await waitFor(`document.querySelector('[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-diff] [data-phase=ready]')`);
  const staged = await evaluate<string>(`document.querySelector('[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-diff]').textContent`);
  assert.match(staged, /first/); assert.match(staged, /staged/, "Git reads the actual HEAD→index change");
  await click(`[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-close]`);
  await click(`[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-group=changes] [data-git-path]`);
  await waitFor(`document.querySelector('[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-diff]').textContent.includes('second')`);
  assert.match(await evaluate<string>(`document.querySelector('[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-diff]').textContent`), /staged/,
    "the worktree comparison reads the actual index→worktree change");
  assert.equal(await evaluate(`document.querySelector('[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-position]').textContent`), "2 / 2", "the same path on two Git sides is two files to read");
  await capture("git-desktop");

  await showCodingFiles();
  // A folder opens in place the first time; its file is listed under it.
  await click(`${codingTree} [title="nested"]`);
  await waitFor(`document.querySelector('${codingTree} [title="nested/empty.txt"]') && document.querySelector('${codingTree} [title="nested"]').getAttribute('aria-expanded') === 'true'`);
  // Layout can settle a frame after the rows arrive under a loaded suite; a face that never shows still fails here.
  await waitFor(`document.querySelector('${codingTree}').getBoundingClientRect().width > 100`);
  assert.equal(await evaluate(`document.querySelector('${codingTree}').getBoundingClientRect().width > 100`), true, "the files face is visible before a Coding session exists");
  await capture("coding-files-desktop");
  await click(`${codingTree} [title="note.txt"]`);
  active = b;
  await waitFor("document.body.dataset.sideOpen === 'true'", 15_000);
  await waitFor(`(document.querySelector('[data-side-materials-window]')?.textContent ?? '').startsWith('second')`, 15_000);
  // The reader can draw its window again once the read settles, so the key goes to the panel's body, which stays.
  await evaluate("document.querySelector('[data-side-files-body]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  await waitFor("document.body.dataset.sideOpen === 'false'");
  await open(builtinPluginUuid("coding"));
  await click(`${coding} [data-coding-face="sessions"]`);
  await waitFor(`Boolean(document.querySelector('${coding} [data-coding-new]')?.checkVisibility()) && !document.querySelector('${coding} [data-coding-new]').disabled`);
  await click(`${coding} [data-coding-new]`);
  await b.waitFor(`${CODING_TAKEN} && !document.querySelector('${CODING_COMPOSER} .mw-composer__input').disabled`, 30_000);
  // K4/UIV-18, 62-4B-1a: @ names this session's workspace files and definitions; a chosen one goes on the strip as its exact reference,
  // and its plain name into the box, sent as written and never read back.
  // Type the `@` first (the composer opens its lookup on that keystroke), then the words after it.
  const mention = (value: string) => b.evaluate(`(() => { const node = document.querySelector('${CODING_BOX}'); node.focus();
    node.value = '@'; node.setSelectionRange(1, 1); node.dispatchEvent(new InputEvent('input', { bubbles: true, data: '@', inputType: 'insertText' }));
    node.value = ${JSON.stringify(value)}; node.setSelectionRange(node.value.length, node.value.length);
    node.dispatchEvent(new InputEvent('input', { bubbles: true, data: ${JSON.stringify(value.slice(-1))}, inputType: 'insertText' })); })()`);
  const mentionRow = (text: string) => `[...document.querySelectorAll('${CODING_COMPOSER} [data-composer-mention]')].find(node => node.textContent.includes(${JSON.stringify(text)}))`;
  await mention("@note");
  await b.waitFor(`Boolean(${mentionRow("note.txt")})`, 15_000);
  await b.evaluate(`${mentionRow("note.txt")}.click()`);
  await b.waitFor(`document.querySelector('${CODING_BOX}').value === 'note.txt '`, 30_000);
  await mention("@symbols.ts#gre");
  await b.waitFor(`Boolean(${mentionRow("greet")})`, 30_000);
  await b.evaluate(`${mentionRow("greet")}.click()`);
  await b.waitFor(`document.querySelector('${CODING_BOX}').value === 'greet '`, 30_000);
  const strip = `[...document.querySelectorAll('${CODING_COMPOSER} .mw-composer__files .mw-upload')]`;
  assert.deepEqual(await b.evaluate(`${strip}.map(row => row.querySelector('.mw-composer__name').textContent)`), ["note.txt", "greet"],
    "each chosen one is on the strip by its exact reference; the box has only its plain name");
  // Taken off again, so the draft below starts empty.
  while (await b.evaluate<number>(`${strip}.length`)) await b.evaluate(`document.querySelector('${CODING_COMPOSER} [data-composer-remove]').click()`);
  await b.evaluate(`(() => { const node = document.querySelector('${CODING_BOX}'); node.value = ''; node.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' })); })()`);
  await waitFor(`document.querySelector('${coding} [data-coding-prompt]')`);
  await capture("coding-welcome-desktop");
  await click(`${coding} [data-coding-prompt][data-coding-prompt-intent="discuss"]`);
  await b.waitFor(`document.querySelector('${CODING_COMPOSER} .mw-composer__input').value.includes('主要模块')`, 30_000);
  assert.equal(await b.evaluate(`document.querySelector('${CODING_COMPOSER} [data-composer-control=intent]').value`), "discuss", "a starter also picks the way the round runs");
  assert.equal(await evaluate(`document.querySelector('${coding} [data-coding-prompt]').disabled`), true, "examples never overwrite an existing draft");
  await barFill(`${CODING_COMPOSER} .mw-composer__input`, "first session draft");
  await click(`${coding} [data-coding-new]`);
  await waitFor(`document.querySelector('${coding} [data-coding-sessions]').querySelectorAll('[data-coding-session]').length === 2`, 30_000);
  await b.waitFor(`document.querySelector('${CODING_BOX}').value === ''`, 30_000);
  await barFill(`${CODING_COMPOSER} .mw-composer__input`, "second session draft");
  const sessions = await evaluate<string[]>(`[...document.querySelectorAll('${coding} [data-coding-session]')].map(node=>node.dataset.codingSession)`);
  const current = await evaluate<string>(`document.querySelector('${coding} [data-coding-session][aria-current=true]').dataset.codingSession`);
  const first = sessions.find(id => id !== current)!;
  // Select through the actual tab system, rather than the directory's direct select handler.
  // Tabs store semantic ownership in persisted UI state, not a duplicated DOM id scheme.
  const state = await b.evaluate<any>(`JSON.parse(localStorage.getItem('molis-work-tab-workspace:${b.projectId}'))`);
  const tabs = state.panes.flatMap((pane: any) => pane.tabs);
  const firstTab = tabs.find((tab: any) => tab.itemId === first);
  const secondTab = tabs.find((tab: any) => tab.itemId === current);
  await b.click(`[data-tab-id="${firstTab.id}"]`);
  await b.waitFor(`document.querySelector('${CODING_COMPOSER} .mw-composer__input').value === 'first session draft'`, 30_000);
  await b.click(`[data-tab-id="${secondTab.id}"]`);
  await b.waitFor(`document.querySelector('${CODING_COMPOSER} .mw-composer__input').value === 'second session draft'`, 30_000);
  await click(`${coding} [data-coding-new]`);
  await waitFor(`document.querySelectorAll('${coding} [data-coding-session]').length === 3 && !!document.querySelector('${coding} [data-coding-session][aria-current=true]')`, 30_000);
  await b.waitFor(`document.querySelector('${CODING_BOX}').value === ''`, 30_000);
  const untouched = await evaluate<string>(`document.querySelector('${coding} [data-coding-session][aria-current=true]').dataset.codingSession`);
  await click(`${coding} [data-coding-new]`);
  await waitFor(`!document.querySelector('${coding} [data-coding-new]').disabled`);
  assert.equal(await evaluate(`document.querySelectorAll('${coding} [data-coding-session]').length`), 3, "an untouched new session is reused instead of piling up");
  assert.equal(await evaluate(`document.querySelector('${coding} [data-coding-session][aria-current=true]').dataset.codingSession`), untouched);
  assert.deepEqual(await evaluate(`(()=>{const h=document.querySelector('${coding} .coding-dialogue-head'),title=h.querySelector('[data-coding-title]');return {padding:getComputedStyle(h).padding,font:getComputedStyle(title).fontSize,weight:getComputedStyle(title).fontWeight};})()`), boardFrame, 'real Coding heading matches the component board, not just its class names');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('${coding} [data-coding-tools]')).display`), 'none', 'empty results do not consume a permanent column');
  await click(`${coding} [data-coding-results-open]`);
  assert.notEqual(await evaluate(`getComputedStyle(document.querySelector('${coding} [data-coding-tools]')).display`), 'none');
  await click(`${coding} [data-coding-results-close]`);
  assert.equal(await evaluate(`document.querySelector('${coding} [data-coding-directory]').getBoundingClientRect().left < 70`), true, 'embedded directory does not open an empty second host directory');
  await capture("coding-desktop");
  await open(builtinPluginUuid("coding"));
  await waitFor(`document.querySelector('${coding}').dataset.codingDetail === 'false'`);
  await b.click(`[data-tab-id="${secondTab.id}"]`);
  await b.waitFor(`document.querySelector('${CODING_COMPOSER} .mw-composer__input').value === 'second session draft'`, 30_000);
  await b.reloadPage();
  // Send as soon as the field is restored, even if the project's models are still being read.
  await b.waitFor(`document.querySelector('${CODING_BOX}').value === 'second session draft'`, 30_000);
  await b.click(CODING_SEND);
  await b.waitFor(`document.querySelector('${modelHint}')?.innerText.includes('请先选择可用的模型')`, 30_000);
  assert.equal(await b.evaluate(`document.querySelector('${CODING_COMPOSER} .mw-composer__input').value`), 'second session draft', "no model cannot execute a run");
  const sessionsResponse = await fetch(`${prefix}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/state`);
  const sessionState = await sessionsResponse.json();
  assert.equal(sessionState.sessions.length, 3, "two drafted sessions plus one reused untouched session: opening and restoring never creates extra sessions");
  for (const row of sessionState.sessions) {
    const detail = await (await fetch(`${prefix}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/${row.session_id}`)).json();
    assert.equal(detail.runs.length, 0, "opening and typing do not launch a model");
  }
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 780, deviceScaleFactor: 1, mobile: false }, sessionId);
  await b.evaluate(`document.querySelector('${CODING_COMPOSER} [data-composer-send]').scrollIntoView({block:'nearest'})`);
  const sendBottom = await b.evaluate<number>(`document.querySelector('${CODING_COMPOSER} [data-composer-send]').getBoundingClientRect().bottom`);
  assert.ok(sendBottom <= 780, "send remains reachable on a narrow screen");
  // Session settings and context sources live behind the composer's ＋ so the bar stays about the task, each with its glyph.
  const addMenu = `document.querySelector('${CODING_COMPOSER} .mw-composer__start [data-compose-menu]')`;
  assert.equal(await b.evaluate(`!${addMenu} || ${addMenu}.hidden`), true);
  await b.click(`${CODING_COMPOSER} [data-composer-add]`);
  assert.deepEqual(await b.evaluate(`Array.from(${addMenu}.querySelectorAll('[data-composer-command]'), item => [item.querySelector('kbd, .mw-menu__shortcut')?.textContent.trim(), !!item.querySelector('svg')])`),
    ["settings", "materials", "character", "methods", "mcp", "delegate", "memory", "context"].map(command => [`/${command}`, true]),
    "each command in the ＋ menu has its glyph, including the Session memory shortcut");
  await b.evaluate(codingAdd("context"));
  assert.equal(await b.evaluate(`${addMenu}.hidden && !${addMenu}.childElementCount`), true, "choosing an item closes the menu");
  assert.equal(await evaluate(`document.querySelector('${coding} [data-coding-rename]').getBoundingClientRect().height > 0`), true, 'compact session settings retain rename');
  await b.evaluate(codingAdd("context"));
  await capture("coding-mobile");
  // The frame's MCP dialog must release its modal focus before the workbench takes over.
  await b.evaluate(codingAdd("mcp"));
  await waitFor("document.querySelector('[data-coding-mcp-dialog][open]')", 30_000);
  await click("[data-coding-mcp-settings-link]");
  const back = "document.querySelector('[data-settings-return-bar] [data-return-bar-back]')";
  await b.waitFor(`${back}?.checkVisibility() && !${back}.closest('[inert]')`, 30_000);
  await b.click("[data-settings-return-bar] [data-return-bar-back]");
  await b.waitFor(`!document.querySelector('[data-settings-return-bar]')?.checkVisibility() && ${CODING_TAKEN}`, 30_000);
  assert.equal(await b.evaluate(`document.querySelector('${CODING_BOX}').value`), "second session draft");
  assert.equal(await evaluate("!!document.querySelector('[data-coding-mcp-dialog][open]')"), false);
  await click(`${coding} [data-coding-results-open]`);
  // 07-1 S3: a phone's strip shows the current tab only; the others are opened from 全部标签.
  await b.click("[data-titlebar-tabs] [data-tab-all]");
  // The menu is the workbench's, not the Coding frame's, so it is waited for on the page itself.
  await b.waitFor(`document.querySelector('[data-workspace-all-tabs] [data-all-tab="${firstTab.id}"]')?.checkVisibility()`, 30_000);
  await b.click(`[data-workspace-all-tabs] [data-all-tab="${firstTab.id}"]`);
  await waitFor(`document.querySelector('${coding}').dataset.codingResults === 'false'`);
  await b.waitFor(`document.querySelector('${CODING_BOX}').value === 'first session draft'`, 30_000);
  await click(`${coding} [data-coding-results-open]`);
  await click(`${coding} [data-coding-results-close]`);
  await click(`${coding} [data-coding-directory-back]`);
  await click(`${coding} [data-coding-session]`);
  await waitFor(`document.querySelector('${coding}').dataset.codingDetail === 'true'`);
  await b.waitFor(CODING_TAKEN, 30_000);
  // The drawer and the explicit main navigation, on a companion's page (Git's; Files', which this used, retired in batch 06).
  await open(GIT_PLUGIN_ID);
  await waitFor(`!document.querySelector('[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-refresh]').disabled`);
  const drawer = "document.querySelector('[data-workspace]').dataset.directory";
  await b.click("[data-directory-toggle]");
  await b.waitFor(`${drawer} === 'over'`);
  await b.evaluate(`molisWorkOpenPlugin('${GIT_PLUGIN_ID}')`);
  assert.equal(await b.evaluate(drawer), "closed", "explicit main navigation dismisses the floating directory");
  await b.evaluate("localStorage.setItem('molis-work:theme','dark');dispatchEvent(new StorageEvent('storage',{key:'molis-work:theme',newValue:'dark'}))");
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  assert.equal(await evaluate("document.scrollingElement.scrollWidth <= innerWidth"), true);
  await open(GIT_PLUGIN_ID);
  await waitFor(`!document.querySelector('[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-refresh]').disabled`);
  await b.click("[data-directory-toggle]");
  await b.waitFor(`${drawer} === 'over'`);
  await b.click("[data-directory-toggle]");
  assert.equal(await b.evaluate(drawer), "closed");
  await click(`[data-work-surface="${GIT_PLUGIN_ID}"] .git-more > summary`);
  await click(`[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-history]`);
  assert.equal(await evaluate("document.activeElement.hasAttribute('data-git-close')"), true);
  assert.equal(await evaluate(`document.querySelector('[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-results]').getAttribute('aria-busy')`), 'false');
  await click(`[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-close]`);
  assert.equal(await evaluate(`document.querySelector('[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-list]').checkVisibility()`), true, "one side at a time: Back shows the list again");
  await click(`[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-path]`);
  await waitFor(`document.querySelector('[data-work-surface="${GIT_PLUGIN_ID}"] [data-git-diff] [data-phase=ready]')`);
  assert.equal(await evaluate("document.activeElement.hasAttribute('data-git-close')"), true);
  await capture('git-mobile-dark');
  await showWorkspaceSettings();
  await capture('workspace-mobile-dark');
  assert.equal(await evaluate("document.scrollingElement.scrollWidth <= innerWidth"), true);
  await command("Emulation.setDeviceMetricsOverride", { width: 1024, height: 600, deviceScaleFactor: 1, mobile: false }, sessionId);
  await b.click(`[data-tab-id="${secondTab.id}"]`);
  active = views[builtinPluginUuid("coding")]!;
  await waitFor(`document.querySelector('${coding}').dataset.codingDetail === 'true'`);
  await capture('coding-compact-dark');
  assert.equal(await evaluate("document.scrollingElement.scrollWidth <= innerWidth"), true);
  assert.deepEqual(await b.evaluate("window.codingTestErrors"), []);
});

// PCSYNC-22/23: browser display evidence only; canonical SDK/digest/SQL behavior is exercised in coding-sync safety tests.
test('received saved history is readable on a narrow new-device page without reviving old approvals',{timeout:120_000},async t=>{
 const b=await openGoalBrowser(t,'seeded',undefined,undefined,undefined,undefined,{chrome});if(!b)return;
 const frame=await pluginFrameBrowser(t,b,builtinPluginUuid("coding"));
 await b.command('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]},b.sessionId);
 await b.command('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{const original=fetch.bind(window);window.historyCalls=[];window.fetch=async(url,init)=>{const response=await original(url,init),path=new URL(String(url),location.href).pathname;
 if((init?.method||'GET')==='GET'&&/\\/api\\/plugins\\/4195638c-0ef3-4d89-9f95-e97baad5e8c8\\/sessions\\/[^/]+(?:\\/runs)?$/.test(path)&&(response.ok||path.endsWith('/runs'))){const value=await response.json();window.historyCalls.push(path);value.runs=[];value.saved_history={state:'fixture',total:25,offset:path.endsWith('/runs')?0:5,runs:[{ref:{session_id:'source',run_id:path.endsWith('/runs')?'earlier-source-run':'saved-source-run'},phase:'completed',started_at:'2026-12-20T08:00:00.000Z',ended_at:'2026-12-20T08:00:12.000Z',requested:true,materials:[{material_id:'m1',title:'说明.md'}],
  turns:[{turn_id:'1',kind:'user',text:'原设备的完整请求 <script>window.historyXss=true</script>',sequence:1},{turn_id:'2',kind:'assistant',text:'已保存的完整答复 — 尾部标记',sequence:9}],
  activity:[{call_id:'t',name:'reasoning',target:'',state:'completed',output:'先想清楚再答',sequence:2},{call_id:'w',name:'write',activity_kind:'file-change',target:'src/a.ts',state:'completed',sequence:3},{call_id:'c',name:'run-command',activity_kind:'command',target:'pnpm test',state:'completed',command_end:1,output:'E_INTERNAL 1 failing',sequence:4},{call_id:'cut-9f',name:'write',activity_kind:'file-change',target:'src/b.ts',state:'started',sequence:5}]}]};return Response.json(value);}return response;};})();`},b.sessionId);
 await b.navigate(()=>b.command('Page.navigate',{url:b.origin+'/projects/'+b.projectId+'/'},b.sessionId));await b.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("coding")}"]`);await b.surfaceReady(builtinPluginUuid("coding"));await frame.waitFor("Boolean(document.querySelector('[data-coding-new]')?.checkVisibility()) && !document.querySelector('[data-coding-new]').disabled",30_000);await frame.click('[data-coding-new]',1,'center',30_000);
 await frame.waitFor("document.querySelector('[data-coding-saved-history]')?.textContent.includes('尾部标记')",30_000);assert.equal(await frame.evaluate('Boolean(window.historyXss)'),false);assert.equal(await frame.evaluate("Boolean(document.querySelector('[data-coding-turns] [data-coding-welcome]'))"),false,'saved history is not an empty new conversation');
 assert.equal(await frame.evaluate("document.querySelector('[data-coding-saved-history]').querySelectorAll('[data-coding-continue], [data-coding-approve], [data-coding-question], [data-saved-run] button').length"),0);
 // 134-5: read as a round of this device is, in words: no role names, states or raw calls, and an attachment by its name only.
 const saved=await frame.evaluate<string>("document.querySelector('[data-saved-run]').innerText");
 assert.doesNotMatch(saved,/尾部标记/);
 await frame.click('[data-saved-run] [data-reading-original] > summary',1,'center',30_000);
 assert.match(await frame.evaluate<string>("document.querySelector('[data-saved-run]').innerText"),/尾部标记/);
 for(const words of ['说明.md','修改','没通过','src/b.ts'])assert.ok(saved.includes(words),words+': '+saved);assert.doesNotMatch(saved,/assistant|completed|run-command|cut-9f|saved-source-run/);
 // What the model thought is there to open, never on show as part of the answer.
 const thought="document.querySelector('[data-coding-saved-history] details')";
 assert.deepEqual(await frame.evaluate(`[${thought}.open,${thought}.textContent.includes('先想清楚再答'),${thought}.textContent.includes('尾部标记'),${thought}.lastElementChild.checkVisibility()]`),[false,true,false,false],'what it thought is behind the line');
 await frame.evaluate(`${thought}.scrollIntoView({block:'center'})`);await frame.click('[data-coding-saved-history] details > summary',1,'center',30_000);await frame.waitFor(`${thought}.lastElementChild.checkVisibility()`);
 await b.command('Emulation.setDeviceMetricsOverride',{width:390,height:900,deviceScaleFactor:1,mobile:false},b.sessionId);assert.equal(await frame.evaluate('document.documentElement.scrollWidth<=innerWidth'),true);
 if(shouldSaveReviewScreenshots()){const shot=await b.command<{data:string}>('Page.captureScreenshot',{format:'png'},b.sessionId);await mkdir('.impeccable/qa/review',{recursive:true});await writeFile('.impeccable/qa/review/coding-saved-history-390.png',Buffer.from(shot.data,'base64'));}
 await frame.evaluate("document.querySelector('[data-coding-saved-history] button').scrollIntoView({block:'center'})");await frame.click('[data-coding-saved-history] button',1,'center',30_000);await frame.waitFor("document.querySelector('[data-coding-saved-history] [data-saved-run=earlier-source-run]')",30_000);
});
