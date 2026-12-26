import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { openGoalBrowser } from "./goal-browser.js";
import { CODING_BOX, CODING_ON_SHOW, CODING_OPEN, codingSelect } from "./coding-composer.js";
import { pluginFrameBrowser, pluginFrameInitScript } from "./plugin-frame-browser.js";

export const coding = "[data-coding-workbench]";
/**
 * The Coding surface, with the page's requests kept: `posts` and `patches` in the frame are what it sent, `stateReads` how often it read
 * its state. `fakes` answers the requests a test has no real data for (a fixed change set) with what it holds. `before` is a script run
 * first on every page (a capability taken away); `prepareHome` sets the Home up before the Host starts (a model to talk to). `ownHost` gives the test the Host behind
 * the page (`localHost`).
 */
export async function openCoding(t: TestContext, before = "", prepareHome?: (homeDirectory: string) => void | Promise<void>, ownHost = false) {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, prepareHome ? { prepareHome } : {}, ownHost ? {} : undefined); if (!browser) return null;
  const { command, sessionId, navigate, origin, projectId, homeDirectory } = browser;
  const frame = await pluginFrameBrowser(t, browser, builtinPluginUuid("coding"));
  const { evaluate, waitFor } = frame;
  // The page's own frame and the workbench around it: since one input (§10.3) the box Coding writes into is the bar's.
  if (before) { await pluginFrameInitScript(t, browser, before); await command("Page.addScriptToEvaluateOnNewDocument", { source: before }, sessionId); }
  const interceptRequests = `
    window.stateReads=0;window.posts=[];window.patches=[];window.fakes=[];const originalFetch=window.fetch;
    window.fetch=(input,init)=>{const path=String(input?.url||input),method=init?.method||'GET';
      if(method==='POST'||method==='PATCH')(method==='POST'?posts:patches).push({path,body:typeof init?.body==='string'?init.body:''});
      const fake=fakes.find(one=>one.method===method&&path.includes(one.path));
      if(fake)return Promise.resolve(new Response(JSON.stringify(fake.body),{status:200,headers:{'content-type':'application/json'}}));
      if(method==='GET'&&/\\/api\\/plugins\\/4195638c-0ef3-4d89-9f95-e97baad5e8c8\\/state(\\?|$)/.test(path))stateReads++;
      return originalFetch(input,init);};
  `;
  const workspace = join(homeDirectory, "coding-first-read");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "note.txt"), "release notes go in CHANGELOG.md\n");
  await command("Emulation.setDeviceMetricsOverride", { width: 1360, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await browser.click("[data-project-panel] [data-directory-open=project-settings]");
  await browser.waitFor("!!document.querySelector('[data-directory-panel=project-settings] [data-settings-section=workspaces]')");
  await browser.click("[data-directory-panel=project-settings] [data-settings-section=workspaces]");
  await browser.waitFor("!!document.querySelector('[data-directories-add]') && document.querySelector('[data-project-directories]')?.dataset.state==='ready'");
  await browser.evaluate(`(()=>{const node=document.querySelector('[data-directories-add] [name=path]');node.value=${JSON.stringify(workspace)};node.dispatchEvent(new Event('input',{bubbles:true}));node.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await browser.click("[data-directories-add] [type=submit]");
  await browser.waitFor("document.querySelector('[data-directories-list]').textContent.includes('coding-first-read')");
  await browser.click("[data-directories-list] [data-directory-row]:has([title$='/coding-first-read']) [data-act=set-default]");
  await browser.waitFor("document.querySelector('[data-directories-default] [data-text=default]')?.title.endsWith('/coding-first-read')");
  await browser.click(`[data-plugin-strip] [data-work-surface-open="${builtinPluginUuid("coding")}"]`);
  await browser.waitFor(`document.querySelector('[data-work-surface="${builtinPluginUuid("coding")}"]')?.getBoundingClientRect().width > 100`);
  await browser.waitFor(`document.querySelector('[data-work-surface="${builtinPluginUuid("coding")}"]')?.dataset.uiClientState === 'ready'`);
  await evaluate(interceptRequests);
  // The box is the workbench bar's (one input): what touches it runs in the top document; the page's own parts run in the frame.
  const box = `document.querySelector('${CODING_BOX}')`;
  /** Writes into the box the way typing does: the value, then the input event the composer listens to. */
  const type = (text: string) => browser.evaluate(`(()=>{const node=${box};node.value=${JSON.stringify(text)};node.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}));})()`);
  /** The conversation on show; "" on the front page. */
  const current = () => evaluate<string>(CODING_ON_SHOW);
  /** Where requests that start or steer work carried these words (a draft is saved with PATCH, not counted). */
  const sentWith = (words: string) => evaluate<string[]>(`posts.filter(one=>one.body.includes(${JSON.stringify(words)})).map(one=>one.path)`);
  /** Opens the conversation the front page writes to in a tab of its own, with words in its box, and returns its id. */
  const start = async (words = "甲会话里写了一半的任务") => {
    await browser.waitFor(CODING_OPEN);
    const { sessions } = await browser.web.get<{ sessions: { session_id: string; unstarted?: string }[] }>(`/projects/${projectId}/api/plugins/${builtinPluginUuid("coding")}/state`);
    const id = sessions.find(item => item.unstarted)!.session_id;
    await openItem(id);
    await waitFor(`${CODING_ON_SHOW} === ${JSON.stringify(id)}`);
    await browser.waitFor(CODING_OPEN);
    await type(words);
    return id;
  };
  /**
   * The person comes back to the window: Coding's conversation view reads again (its Manifest declares `revalidate_on_focus`; the page
   * keeps no timer of its own).
   */
  const comeBack = () => browser.evaluate("window.dispatchEvent(new Event('focus'))");
  /** Has the page read its state again (the read whose `controls()` used to open the box), and waits a little more. */
  const afterAStateRead = async () => {
    const reads = await evaluate<number>("stateReads");
    await comeBack();
    await waitFor(`stateReads > ${reads}`, 15_000);
    await new Promise(resolve => setTimeout(resolve, 300));
  };
  /** Presses ⌘ with these keys on the page, as the shortcuts read them. */
  const press = (keys: string) => evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{${keys},ctrlKey:true,bubbles:true,cancelable:true}))`);
  /** The commands the palette offers now (⌘⇧P opens it and closes it again). */
  const offered = async () => {
    await press("key:'p',code:'KeyP',shiftKey:true");
    const shown = await evaluate<string[]>(`[...document.querySelectorAll('${coding} [data-coding-palette-list] .coding-palette-detail')].map(node=>node.textContent)`);
    await press("key:'p',code:'KeyP',shiftKey:true");
    return shown;
  };
  /** What the page saved into this session with PATCH. */
  const saved = (id: string) => evaluate<Array<Record<string, unknown>>>(`patches.filter(one=>one.path.endsWith('/sessions/'+${JSON.stringify(encodeURIComponent(id))})).map(one=>JSON.parse(one.body))`);
  /** Opens an item the way the workbench does: a session by its id, a fixed change by its version path. */
  const openItem = (itemId: string) => evaluate(codingSelect(itemId));
  return { ...browser, ...frame, frame, owner: browser, box, type, current, sentWith, start, comeBack, afterAStateRead, press, offered, saved, openItem };
}
