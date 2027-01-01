import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import test from "node:test";
import { type ActionCallContext, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { PLUGIN_STUDIO_PERMISSIONS, PLUGIN_STUDIO_PROVIDER_ID, type StudioDraft, StudioDrafts } from "@molis-ai/molis-work-plugin-studio";
import { BUILDER_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { writeExpenses } from "./fixtures/studio-expenses.js";

// S-embed-mark: what stands in a view another page holds is that page's to know only as far as the person shows it. Plugin Studio is the page here.
const chrome = sharedGoalChrome(), WAIT_MS = 30_000;

test("114-2 on the tool itself the person points at a part or draws over it: the shell's own layer says who gets it, and nothing is shown without their press", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return;
  await browser.setViewport(1440, 960);
  const { homeDirectory, localHost } = browser;
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: simulatedPrincipal("user"), permissions: [...PLUGIN_STUDIO_PERMISSIONS] };
  const studioCall = <T>(name: string, input: Record<string, unknown>) =>
    localHost!.homeActionClient().invoke(caller, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: `plugin_builder.${name}` }, input) as Promise<T>;
  const { draft } = await studioCall<{ draft: StudioDraft }>("drafts.create", { title: "报销" });
  await writeExpenses(new StudioDrafts(homeDirectory, () => partitionRoot(realpathSync(homeDirectory), PERSONAL_SPACE_PROJECT_ID)).folders(draft.build_uuid).draft, draft.plugin_uuid,
    '<input type="text" aria-label="shown" value="for all to see"><input type="password" aria-label="code" value="hunter2-secret"><p style="margin-top:3000px">far below the screen</p>');
  assert.equal((await studioCall<{ ok: boolean }>("build", { build_uuid: draft.build_uuid })).ok, true);

  const page = await pluginFrameBrowser(t, browser, BUILDER_PLUGIN_ID), layer = ".mw-pointing", shown = `Boolean(document.querySelector('${layer}'))`;
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${PERSONAL_SPACE_PROJECT_ID}/?openPlugin=${BUILDER_PLUGIN_ID}` }, browser.sessionId));
  await page.waitFor(`Boolean(document.querySelector('[data-act=open][data-value="${draft.build_uuid}"]'))`, WAIT_MS);
  await page.click(`[data-act=open][data-value="${draft.build_uuid}"]`);
  await page.waitFor("document.querySelector('[data-act=show-part]')?.checkVisibility()", WAIT_MS);
  // What the draft's page says it looks like, asked the way the shell asks: its parts go by the names in its own source.
  type Part = { box: [number, number, number, number]; name: string; path: string };
  const look = `new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => resolve(data.parts.some(part => part.path.includes('#add')) ? data : null);
    document.querySelector('[data-sandbox-view] iframe')?.contentWindow.postMessage({ type: 'molis-work:sketch' }, '*', [port2]);
    setTimeout(() => resolve(null), 500);
  })`;
  let sketch: { parts: Part[] } | null = null;
  for (const until = Date.now() + WAIT_MS; !sketch && Date.now() < until;) sketch = await browser.evaluate<{ parts: Part[] } | null>(look);
  assert.ok(sketch, "the draft's page drew its button");
  const { parts } = sketch, said = JSON.stringify(sketch);
  assert.deepEqual(["for all to see", "hunter2-secret", "far below the screen"].map(words => said.includes(words)), [true, false, false], "a password shows nothing, and only what is on the screen is there");
  // Nobody but the window that holds it is told: the Studio's page, which asked for the view, hears nothing of it either.
  assert.equal(await page.evaluate(`new Promise(resolve => {
    for (let at = 0; at < parent.length; at++) { const { port1, port2 } = new MessageChannel(); port1.onmessage = () => resolve("told"); parent[at].postMessage({ type: "molis-work:sketch" }, "*", [port2]); }
    setTimeout(() => resolve("nothing"), 400);
  })`), "nothing");
  const button = parts.find(part => part.path.includes("#add"))!;

  const mouse = (type: string, x: number, y: number) => browser.command("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 }, browser.sessionId);
  const at = () => browser.evaluate<{ x: number; y: number }>(`(({ x, y }) => ({ x, y }))(document.querySelector('${layer}').getBoundingClientRect())`);
  /** A press by hand, long enough for the page that is pressed to have the focus. */
  const open = async (act: string) => {
    await browser.waitFor(`!${shown}`, WAIT_MS);
    for (let press = 0; press < 5 && !await browser.evaluate(shown); press++) { await page.click(`[data-act=${act}]`); await browser.waitFor(shown, 3_000).catch(() => undefined); }
    return at();
  };
  const box = await open("show-part");
  assert.match(await browser.evaluate<string>(`document.querySelector('${layer}').getAttribute('aria-label')`), /插件创作工作台/u, "it says who gets what is shown");
  const [x, y] = [box.x + button.box[0] + button.box[2] / 2, box.y + button.box[1] + button.box[3] / 2];
  await mouse("mouseMoved", x, y);
  await browser.waitFor(`document.querySelector('${layer} b')?.textContent === ${JSON.stringify(button.name)}`, WAIT_MS);
  assert.ok(!await browser.evaluate<boolean>("document.body.innerText.includes('已标注「')"), "looking hands nothing over");
  await mouse("mousePressed", x, y); await mouse("mouseReleased", x, y);
  await browser.waitFor(`document.body.innerText.includes(${JSON.stringify(`已标注「${button.name}」`)})`, WAIT_MS);

  // A script of the page's own opens nothing: each press of the person's opens it once, and that one is used up.
  await page.evaluate("document.querySelector('[data-act=show-part]').click()");
  await browser.evaluate("new Promise(resolve => setTimeout(resolve, 300))");
  assert.equal(await browser.evaluate(shown), false);

  const sheet = await open("show-drawing");
  assert.equal(await browser.evaluate(`document.querySelector('${layer} [data-mark=done]').disabled`), true, "there is nothing to hand over yet");
  await mouse("mousePressed", sheet.x + 60, sheet.y + 60);
  for (let step = 1; step <= 6; step++) await mouse("mouseMoved", sheet.x + 60 + step * 20, sheet.y + 60 + step * 6);
  await mouse("mouseReleased", sheet.x + 180, sheet.y + 96);
  await browser.waitFor(`document.querySelector('${layer} [data-mark=done]').disabled === false`, WAIT_MS);
  await browser.evaluate(`document.querySelector('${layer} [data-mark=done]').click()`);
  await browser.waitFor("document.body.innerText.includes('页面批注.png')", WAIT_MS);

  await open("show-part");
  // While one lies there, no other comes over it, though the person presses for it.
  await page.click("[data-act=show-drawing]");
  await browser.evaluate("new Promise(resolve => setTimeout(resolve, 300))");
  assert.deepEqual(await browser.evaluate(`[...document.querySelectorAll('${layer}')].map(one => one.dataset.way)`), ["part"]);
  await browser.evaluate(`document.querySelector('${layer}').focus()`);
  await browser.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, browser.sessionId);
  await browser.waitFor(`!${shown}`, WAIT_MS);

  // Nor does one come over a view that is out of sight.
  await page.evaluate("document.querySelector('[data-studio-tool]').style.display = 'none'");
  await browser.waitFor("document.querySelector('[data-sandbox-view]').parentElement.hidden", WAIT_MS);
  await page.click("[data-act=show-part]");
  await browser.evaluate("new Promise(resolve => setTimeout(resolve, 300))");
  assert.equal(await browser.evaluate(shown), false);
});
