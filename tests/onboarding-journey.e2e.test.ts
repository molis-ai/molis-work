import { writeWebTestInstallation } from "./fixtures/web-test-installation.js";
import { onboardingText } from "./fixtures/onboarding-model.js";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import assert from "node:assert/strict";
import { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { PERSONAL_SPACE_PROJECT_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OnboardingDraftBatch, OnboardingDraftInput } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import { molisWorkHostProjectReference, onboardingTakers, type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { withContextJourneys, type ContextJourney, type ContextReference, type ImportFile } from "../apps/local-host/dist/context-onboarding-store.js";
import { typedActionClient } from "./fixtures/typed-actions.js";
import { startContextJourney, waitContextJourney } from "@molis-ai/molis-work-app-local-host";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

const chrome = sharedGoalChrome();
import { assertLayoutClean } from "./fixtures/layout-audit.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { NATIVE_WINDOW_MARK } from "./fixtures/native-window.js";

/** The layout sweep treats windows from 760px up as the desktop app's window (what `desktop=1` used to say); the mark cannot be removed from a session, so it is applied per page by width. */
const markWideWindowNative = (command: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<unknown>, sessionId: string) =>
  command("Page.addScriptToEvaluateOnNewDocument", { source: `if (innerWidth >= 760) {${NATIVE_WINDOW_MARK}}` }, sessionId);

// The way in for a new person and for a new project, in a real browser (specs/archive/project-arrival-flow): the opening, the
// two Welcome questions, and the journey from existing materials to a named project. The first test follows a person
// through it; the rest put every screen — including the ones that need a journey already part-way — at every width, in
// light and dark, and check that nothing overlaps, is cut off, or out of reach.

const MAIL = "小王你好，请周五前发新版方案，预算等小李确认。另外，下周的团建改到周四，大家知悉。";
const TODOS = JSON.stringify({
  candidates: [
    { ref: "c1", kind: "request", title: "发送新版方案", why: "张总要求周五前收到", owner: { who: "你", stated: true }, due: { date: null, phrase: null },
      evidence: [{ material: 1, excerpt: "请周五前发新版方案" }], depends_on: ["c2"] },
    { ref: "c2", kind: "waiting", title: "等待小李确认预算", why: "预算要小李确认", owner: { who: "小李", stated: true }, due: { date: null, phrase: null },
      waiting: { who: "小李", what: "确认预算" }, evidence: [{ material: 1, excerpt: "预算等小李确认" }] },
    { ref: "c3", kind: "suggestion", title: "今天催小李确认预算，并把新版方案里还没定的预算项逐条列给他看一遍", why: "预算影响周五交付", owner: { who: "你", stated: false }, due: { date: null, phrase: null },
      evidence: [{ material: 1, excerpt: "预算等小李确认" }] },
  ],
  reference_only: [{ summary: "团建改到周四（通知）", material: 1 }],
});
const LONG_NAME = "一个名字特别特别长的项目——用来确认标题、预览和底栏里的名字都不会顶破各自的框，也不会盖住旁边的按钮";
const SUMMARY = `# 新版方案\n\n## 当前进展\n张总要求周五前发新版方案，预算等小李确认；团建改到周四。[S1]\n\n## 下一步\n1. 周四前把预算项列给小李，请他逐条确认。[S1]\n2. **周五上午**把新版方案发给张总。\n\n一段很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长的话，用来确认摘要里的长行会自己折行而不是撑出横向滚动条。https://example.com/a/very/long/path/that/never/breaks/anywhere/at/all/in/the/text`;

// Every seeded material is the same mail; the journey's staging holds it once, as its file and as its text, under its digest.
const MAIL_SHA256 = createHash("sha256").update(MAIL).digest("hex");
const reference = (n: number, title = `材料 ${n}：张总的邮件`): ContextReference => ({
  source_id: `m${n}`, version: 1, label: `S${n}`, title, path: `${title}.md`, text: { sha256: MAIL_SHA256, bytes: Buffer.byteLength(MAIL), chars: MAIL.length },
  original: { filename: `${title}.md`, mime: "text/markdown", sha256: MAIL_SHA256, size_bytes: Buffer.byteLength(MAIL) },
});
const fileMeta = (count: number) => Array.from({ length: count }, (_, index) => ({
  path: index % 3 === 0 ? `会议纪要/第${index + 1}次产品评审会议纪要与后续跟进事项的完整记录（含各方意见）.md` : `资料-${index + 1}.md`,
  size: 800 + index * 410, modified_ms: 1_700_000_000_000, identity: "upload",
}));

/** An isolated Home with a stub model: a Todo batch can be organized, so a journey can already be reviewing drafts. */
async function openJourneyBrowser(t: TestContext, mode: true | "empty") {
  const browser = await openGoalBrowser(t, mode, undefined, async () => TODOS, undefined, undefined, { chrome });
  if (!browser) return null;
  const { command, sessionId, evaluate, waitFor, navigate, origin, homeDirectory, localHost } = browser;
  const view = (width: number, height = 900, scheme: "light" | "dark" = "light") => Promise.all([
    browser.setViewport(width, height, width < 600),
    command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: scheme }] }, sessionId),
  ]);
  const press = async (key: string) => {
    const base = { key, code: key, windowsVirtualKeyCode: key === "Enter" ? 13 : 27 };
    // Enter is typed with its character, so a field's form takes it as a submit the way a keyboard does.
    await command("Input.dispatchKeyEvent", key === "Enter" ? { type: "keyDown", ...base, text: "\r", unmodifiedText: "\r" } : { type: "rawKeyDown", ...base }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", ...base }, sessionId);
  };
  const go = (path: string) => navigate(() => command("Page.navigate", { url: origin + path }, sessionId));
  const seed = (build: (journey: ContextJourney) => void) => {
    const id = randomUUID();
    withContextJourneys(homeDirectory, store => { const journey = store.create(id); build(journey); return store.save(journey); });
    for (const kind of ["files", "texts"]) {
      const directory = join(homeDirectory, "context-onboarding", "journeys", id, kind);
      mkdirSync(directory, { recursive: true }); writeFileSync(join(directory, MAIL_SHA256), MAIL);
    }
    return id;
  };
  // Drafts by the plugin that declares it drafts (Todo), through its own declared action (contract-design §2.5); each call is its own batch.
  // Since batch 108 Todo is a partition plugin and a new project's drafts are made in the personal space (draftPartition), which has only
  // what the person added: the first seeded batch adds Todo there, so the journeys that never seed keep a personal space without it.
  let drafted = 0, personal: ReturnType<MolisWorkLocalHost["actionClient"]> | undefined;
  const batch = async () => {
    const drafter = onboardingTakers("drafts")[0]!;
    if (!personal) {
      await addProjectPlugin(browser.web, PERSONAL_SPACE_PROJECT_ID, drafter.plugin_id);
      const space = await localHost!.ensureWebCatalog(homeDirectory, openMolisWorkProjectCatalog).withCatalog({ homeDirectory }, catalog => catalog.getProject(PERSONAL_SPACE_PROJECT_ID));
      personal = localHost!.actionClient(molisWorkHostProjectReference({ databasePath: space.database_path, projectId: PERSONAL_SPACE_PROJECT_ID }));
    }
    const { batch: made } = await typedActionClient(personal).invoke({ actor_id: "web-user", project_id: PERSONAL_SPACE_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...drafter.take.action.permissions] },
      drafter.take as ActionDefinition<OnboardingDraftInput, { batch: OnboardingDraftBatch }>,
      { title: "开始使用时整理的待办", origin: "onboarding", request_id: `onboarding:e2e:${++drafted}`, materials: [{ title: "张总：新版方案", text: MAIL }] });
    return { plugin_id: drafter.plugin_id, surface: drafter.surface, batch: made };
  };
  /** The input a `webkitdirectory` chooser takes is a directory path; the browser lists what it holds. */
  const setFiles = async (selector: string, paths: string[]) => {
    const { root } = await command<{ root: { nodeId: number } }>("DOM.getDocument", { depth: 0 }, sessionId);
    const { nodeId } = await command<{ nodeId: number }>("DOM.querySelector", { nodeId: root.nodeId, selector }, sessionId);
    assert.ok(nodeId, `no input ${selector}`);
    await command("DOM.setFileInputFiles", { nodeId, files: paths }, sessionId);
  };
  await command("DOM.enable", {}, sessionId);
  return { ...browser, view, press, go, seed, batch, setFiles, evaluate, waitFor };
}
const screen = (name: string) => `document.querySelector('.arrival')?.dataset.screen === ${JSON.stringify(name)}`;
const obView = (name: string) => `!!document.querySelector('[data-ob-view=${JSON.stringify(name)}]')`;
const resetIntro = "try { sessionStorage.clear(); localStorage.removeItem('molis-work:onboarding-intro'); } catch {}";

/** Ignored review evidence from the actual page; no tracked screenshot group is added. */
async function reviewShot(journey: NonNullable<Awaited<ReturnType<typeof openJourneyBrowser>>>, name: string) {
  if (!shouldSaveReviewScreenshots()) return;
  const directory = join(process.cwd(), ".impeccable", "qa", "review", "onboarding-review-fixes");
  await mkdir(directory, { recursive: true });
  const { data } = await journey.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, journey.sessionId);
  await writeFile(join(directory, name + ".png"), Buffer.from(data, "base64"));
}

// QEA-75: late startup work must not replace the welcome node after the user starts choosing a language.
test("FSS-37 a new person's first run: the opening, two questions, materials, a name, and the project they made", { timeout: 180_000 }, async t => {
  const journey = await openJourneyBrowser(t, "empty");
  if (!journey) return;
  const { view, press, go, setFiles, evaluate, waitFor, click, origin, navigate } = journey;
  const folder = await mkdtemp(join(tmpdir(), "molis-arrival-files-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  for (const name of ["首版功能范围.md", "用户访谈-0926.md", "竞品笔记.md", "设计评审纪要.txt"]) await writeFile(join(folder, name), `# ${name}\n\n${"这是一份示例材料，用来确认带入、阅读和保存的每一步。".repeat(20)}`);
  await view(1440);

  // The way in lands in the person's own space; its first card leads to the first run, and the opening has a screen of its own.
  await go("/");
  assert.equal(await evaluate("location.pathname"), "/projects/personal/");
  await waitFor("document.querySelector('[data-first-run-start]')?.checkVisibility()");
  await navigate(() => click("[data-first-run-start]"));
  assert.equal(await evaluate("location.pathname"), "/onboarding");
  assert.equal(await evaluate("document.body.dataset.onboardingMode"), "first_run");
  await waitFor(screen("opening"));
  await waitFor("document.querySelector('.opening')?.classList.contains('is-done')");
  assert.ok(await evaluate("!!document.querySelector('.opening .mw-wordmark') && !!document.querySelector('.opening [data-caption]')"), "the wordmark and the caption");
  assert.equal(await evaluate("document.querySelector('[data-action=intro-next] .mw-btn__key').textContent"), "↵");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.arrival-tools')).visibility"), "hidden", "no global entrances on the opening");
  await assertLayoutClean(evaluate, "opening");
  await press("Enter");
  await waitFor(screen("welcome") + " && document.querySelector('.welcome')?.dataset.step === 'language'");
  assert.equal(await evaluate("document.querySelectorAll('.mw-steps li').length"), 7);
  assert.equal(await evaluate("[...document.querySelectorAll('.mw-steps li')].findIndex(li => li.hasAttribute('aria-current'))"), 0);
  assert.equal(await evaluate("document.querySelector('#cx-exit').textContent.trim()"), "回个人空间");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.arrival-global')).display"), "none", "only the theme switch stays in the titlebar");
  await assertLayoutClean(evaluate, "language");
  // Rule 93: a language change loads the page again, and the welcome comes back on the same question in the chosen language.
  // OPENFIX-01: a later paint of the step keeps the translated text and its language.
  const choose = async (tag: string) => {
    await navigate(() => evaluate(`setTimeout(() => document.querySelector('.welcome-options a[data-ui-language=${tag}]').click())`));
    await waitFor(`document.readyState === 'complete' && document.documentElement.dataset.uiLanguageTag === '${tag}' && document.querySelector('.welcome')?.dataset.step === 'language'`, 30_000);
  };
  await choose("en");
  assert.deepEqual(await evaluate("[document.querySelector('#ob-title').textContent, document.querySelector('.ob-greeting strong').textContent]"), ["Language", "Hello."]);
  assert.equal(await evaluate("document.querySelector('#cx-exit').textContent.trim()"), "Back to personal space");
  assert.deepEqual(await evaluate("document.body.innerText.replace('简体中文', '').replace('日本語', '').match(/\\p{Script=Han}/gu)"), null, "nothing is left in Chinese but the languages' own names");
  assert.deepEqual(await evaluate(`[
    document.querySelector('.welcome-options [data-ui-language=en]').getAttribute('aria-current'),
    document.querySelector('.welcome-options').getAttribute('aria-label')
  ]`), ["true", "Language"]);
  // The titlebar always shows one switch, including when following the system.
  const theme = await evaluate<"light" | "dark">("document.documentElement.dataset.resolvedTheme");
  const switchTheme = async (to: "light" | "dark") => {
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.arrival-theme button')].filter(b => b.getClientRects().length).map(b => b.dataset.themeOption)"), [to]);
    await click(`.arrival-theme [data-theme-option=${to}]`);
    assert.equal(await evaluate("document.documentElement.dataset.resolvedTheme"), to);
  };
  await switchTheme(theme === "light" ? "dark" : "light");
  assert.equal(await evaluate("molisWorkPreferences.theme() === document.documentElement.dataset.resolvedTheme && document.documentElement.dataset.resolvedTerminalTheme === molisWorkPreferences.theme()"), true);
  await switchTheme(theme);
  assert.deepEqual(await evaluate(`[
    document.querySelector('.ob-greeting strong').matches(':lang(en)'),
    getComputedStyle(document.querySelector('.ob-greeting strong')).fontSize,
    document.querySelector('[data-action=intro-next] [data-slot=button-label]').textContent
  ]`), [true, "72px", "Continue"], "a later paint keeps the translated text and its language");
  await assertLayoutClean(evaluate, "language, English");
  await choose("zh");
  assert.deepEqual(await evaluate(`[
    document.querySelector('.welcome-options [data-ui-language=zh]').getAttribute('aria-current'),
    document.querySelector('.ob-greeting strong').matches(':lang(zh)'),
    getComputedStyle(document.querySelector('.ob-greeting strong')).fontSize,
    document.querySelector('.ob-greeting strong').textContent
  ]`), ["true", true, "66px", "你好。"]);
  // The first-paint values are still available if the page preferences haven't been installed.
  await evaluate("window.savedPreferences = window.molisWorkPreferences; window.molisWorkPreferences = undefined");
  await click("[data-action=intro-next]");
  await waitFor("document.querySelector('.welcome')?.dataset.step === 'appearance'");
  assert.deepEqual(await evaluate(`[
    document.querySelector('.welcome-options [data-theme-option][aria-pressed=true]').dataset.themeOption,
    document.querySelector('.welcome-options [data-density-option][aria-pressed=true]').dataset.densityOption
  ]`), [theme, "standard"]);
  await evaluate("window.molisWorkPreferences = window.savedPreferences; delete window.savedPreferences");
  await click(".welcome-options [data-theme-option=dark]");
  assert.equal(await evaluate("document.documentElement.dataset.resolvedTheme"), "dark", "a theme takes hold the moment it is chosen");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#cx-exit')).visibility"), "visible", "appearance step keeps an exit button");
  await assertLayoutClean(evaluate, "appearance, dark");
  await click(".welcome-options [data-theme-option=light]");
  // The option just chosen has the focus, so Enter would choose it again; the button in the bar goes on.
  await click("[data-action=intro-next]");
  await waitFor(obView("sources"));
  assert.equal(await evaluate("document.querySelector('#ob-title').textContent"), "带入已有的材料");
  // The sources are a list on the Welcome steps' sheet; the bar is theirs too (the way back, then skip and go on), and the empty card says what goes there.
  // SRB-09: the sixth row is the person's AI tool sessions; a new project reads them once it exists, so the row says when.
  assert.equal(await evaluate("document.querySelectorAll('.welcome.onboard .ob-sources .ob-source').length"), 6);
  assert.match(await evaluate<string>("document.querySelector('.ob-source[data-src=sessions]').textContent"), /项目建好后接着读归到它的会话/);
  assert.equal(await evaluate("document.querySelector('[data-open=files] .ob-source__act.mw-btn').textContent"), "添加", "a row says what pressing it does, drawn as a button");
  assert.equal(await evaluate("document.querySelector('[data-action=prepare]').disabled"), true, "nothing to confirm yet");
  assert.equal(await evaluate("document.querySelector('.arrival-bar .mw-bar-status')"), null);
  assert.match(await evaluate<string>("document.querySelector('.ob-right .ob-scene-note').textContent"), /材料会按来源排在这里/);
  // ONB-INT-02: the 200 / 50 MB / 20 MB line was the old cap (2026-10-22). The sources step says there is no cap.
  assert.doesNotMatch(await evaluate<string>("document.querySelector('.ob-left').textContent"), /200 份|50 MB|20 MB/);
  assert.match(await evaluate<string>("document.querySelector('.ob-left').textContent"), /不限份数和大小/);
  await assertLayoutClean(evaluate, "sources, empty");

  // A folder: its files are listed by name and size at once, and a pasted page adds a group beside it.
  // A source that only chooses files opens the system chooser at once: one press, nothing to open first.
  await journey.command("Page.setInterceptFileChooserDialog", { enabled: true }, journey.sessionId);
  await evaluate("window.chosen = []; const open = HTMLInputElement.prototype.click; HTMLInputElement.prototype.click = function () { window.chosen.push(this.id); return open.call(this); };");
  await click("[data-open=folder]");
  assert.deepEqual(await evaluate("window.chosen"), ["cx-upload-directory"], "the folder choice opens the chooser");
  assert.equal(await evaluate("document.querySelector('.ob-source__cfg')"), null, "and opens no settings of its own");
  await setFiles("#cx-upload-directory", [folder]);
  await waitFor("document.querySelectorAll('.ob-right .mw-file-group .mw-file-row').length === 4");
  assert.match(await evaluate<string>("document.querySelector('.ob-right .ob-stage-head span').textContent"), /^4 份/);
  assert.equal(await evaluate("document.querySelector('[data-open=folder] .ob-source__act.mw-badge').textContent"), "已添加 4");
  assert.equal(await evaluate("document.querySelector('.arrival-bar .mw-btn--secondary[data-action=blank]').textContent"), "跳过", "the step can still be skipped");
  await assertLayoutClean(evaluate, "sources, folder added");
  await click("[data-open=browser]");
  await evaluate("document.getElementById('cx-browser-text').focus()");
  await journey.command("Input.insertText", { text: "这是一段从网页复制来的正文。" }, journey.sessionId);
  await waitFor("document.querySelectorAll('.ob-right .mw-file-group').length === 2");
  assert.equal(await evaluate("document.activeElement?.id"), "cx-browser-text", "typing is not interrupted by the list redrawing");
  await assertLayoutClean(evaluate, "sources, two groups");
  // BL-onboarding-journey-flaky: a save that failed leaves its line on screen; the person types on, that typing is saved, and then
  // the press on the group's remove leaves the field. The field's change must not redraw the page under the pressed button.
  await evaluate(`(() => { const send = window.fetch; let fail = true; window.savedTyping = 0;
    window.fetch = (url, init) => { if (!String(url).endsWith('/selection')) return send(url, init);
      if (fail) { fail = false; return Promise.resolve(new Response(JSON.stringify({ error: { code: 'e2e.failed', message: 'e2e' } }), { status: 500, headers: { 'content-type': 'application/json' } })); }
      return send(url, init).then(response => { window.savedTyping += 1; return response; }); }; })()`);
  await journey.command("Input.insertText", { text: "接着补一句。" }, journey.sessionId);
  await waitFor("!!document.querySelector('.cx-error')?.textContent.trim() && document.activeElement?.id === 'cx-browser-text'");
  await journey.command("Input.insertText", { text: "再补一句。" }, journey.sessionId);
  // The typing is saved 400 ms later; the field is left only after that, as a person who reads before pressing does.
  await waitFor("window.savedTyping === 1");
  await click(".ob-right .mw-file-group[data-group=browser] .mw-file-group__x");
  await waitFor("document.querySelectorAll('.ob-right .mw-file-group').length === 1");
  assert.equal(await evaluate("document.querySelector('.ob-right .mw-file-group')?.dataset.group"), "directory", "only the folder is left");
  assert.equal(await evaluate("document.getElementById('cx-browser-text')?.value ?? ''"), "", "the removed text is not shown again");

  // Confirm the scope: sources advances sequentially to scope/preview, then to model, and model-back returns to preview.
  await click("[data-action=prepare]");
  await waitFor(obView("preview"));
  // What is taken on is the folder alone: the removed page text is neither chosen nor kept in the saved selection.
  const journeyId = new URL(await evaluate<string>("location.href")).searchParams.get("journey")!;
  const taken = withContextJourneys(journey.homeDirectory, store => store.get(journeyId)).sources;
  assert.deepEqual(taken.filter(s => s.selected).map(s => s.kind), ["directory"]);
  assert.equal(taken.find(s => s.kind === "browser")?.text, undefined, "the removed page text is not kept");
  await click("[data-action=model]");
  await waitFor(`${obView("model")} && !!document.querySelector('[data-action=model-back]')`);
  assert.equal(await evaluate("(document.querySelector('.ob-right')?.textContent || '').includes('首版功能范围')"), false, "the model step does not list the files");
  await click("[data-action=model-back]");
  await waitFor(obView("preview"));
  assert.ok(await evaluate("document.querySelectorAll('.ob-right .mw-file-row .mw-check').length >= 4"));
  // No count or size limit (user 2026-10-22): no meters against a cap, no “up to 200 files / 50 MB”.
  assert.equal(await evaluate("document.querySelectorAll('.ob-meter, .ob-meters').length"), 0);
  assert.doesNotMatch(await evaluate<string>("document.querySelector('.ob-left').textContent"), /200 份|50 MB|上限/);
  await click(".ob-right .mw-file-row .mw-check[data-file]");
  await waitFor("document.querySelector('.mw-file-group__count')?.textContent.trim() === '3/4'");
  assert.equal(await evaluate("document.querySelector('.mw-file-group__head .mw-check').indeterminate"), true);
  assert.equal(await evaluate("document.activeElement?.matches('.mw-check[data-file]')"), true, "the focus stays on the row that changed");
  // ONB-FILE-01: the range controls are not inside the checkbox label, the rest of the row selects, and the group folds.
  assert.equal(await evaluate("document.querySelectorAll('label.mw-file-group__pick button, label.mw-file-group__head button').length"), 0);
  await click(".ob-right .mw-file-row:has(.mw-check[data-file]:checked) .mw-file-row__size");
  await waitFor("document.querySelector('.mw-file-group__count')?.textContent.trim() === '2/4'");
  await click("[data-fold]");
  await waitFor("document.querySelectorAll('.ob-right .mw-file-row').length === 0");
  assert.equal(await evaluate("document.querySelector('[data-fold]')?.getAttribute('aria-expanded')"), "false");
  await click("[data-fold]");
  await waitFor("document.querySelectorAll('.ob-right .mw-file-row').length >= 4");
  await assertLayoutClean(evaluate, "scope");
  await click("[data-action=sources]");
  await waitFor(obView("sources"));
  assert.equal(await evaluate("document.querySelectorAll('.ob-right .mw-file-group').length"), 1, "going back keeps what was added");
  await click("[data-action=prepare]");
  await waitFor(obView("preview"));
  await click("[data-action=model]");
  await waitFor(`${obView("model")} && !!document.querySelector('[data-action=start]')`);

  // No model is connected in this Home: the materials are kept, and the person names the project they begin.
  assert.equal(await evaluate("document.querySelector('[data-action=start] [data-slot=button-label]').textContent"), "先带入资料");
  assert.match(await evaluate<string>("document.querySelector('.ob-right')?.textContent || ''"), /常用供应商/);
  // ONB-LIM-10: the upload goes by bytes across every source. Each upload waits a moment here, so the bar can be read part-way.
  await evaluate("(() => { const send = window.fetch; window.fetch = (url, init) => String(url).includes('/files?path=') ? new Promise(resolve => setTimeout(resolve, 400)).then(() => send(url, init)) : send(url, init); })()");
  await click("[data-action=start]");
  await waitFor("Number(document.querySelector('.ob-upload [role=progressbar]')?.getAttribute('aria-valuenow')) > 0");
  const upload = await evaluate<{ now: number; max: number; text: string }>("(() => { const bar = document.querySelector('.ob-upload [role=progressbar]'); return { now: +bar.getAttribute('aria-valuenow'), max: +bar.getAttribute('aria-valuemax'), text: document.querySelector('.ob-upload small').textContent }; })()");
  assert.ok(upload.now < upload.max, JSON.stringify(upload)); assert.match(upload.text, /^已上传 \d.* \/ \d.*B$/);
  await assertLayoutClean(evaluate, "scope, uploading");
  await waitFor(obView("materials"), 20_000);
  assert.ok(await evaluate("!!document.querySelector('[data-action=materials-only]')"));
  await assertLayoutClean(evaluate, "materials ready");
  await click("[data-action=materials-only]");
  await waitFor("!!document.getElementById('cx-blank-name')");
  await evaluate("document.getElementById('cx-blank-name').focus()");
  await journey.command("Input.insertText", { text: LONG_NAME }, journey.sessionId);
  assert.equal(await evaluate("document.querySelector('.ob-project-name').textContent"), LONG_NAME, "the preview follows the name as it is typed");
  await assertLayoutClean(evaluate, "naming, long name");
  const create = "document.querySelector('[form=cx-blank-form]')";
  const width = await evaluate(create + ".getBoundingClientRect().width");
  await evaluate(`(() => {
    const send = window.fetch;
    window.fetch = (url, init) => String(url).endsWith('/adopt')
      ? new Promise(resolve => { window.finishCreate = () => resolve(send(url, init)); })
      : send(url, init);
    ${create}.click();
    if (!${create}.disabled || ${create}.querySelector('.mw-spinner')) throw Error("The click should lock silently");
  })()`);
  await waitFor(`window.finishCreate && ${create}.querySelector('.mw-spinner')`);
  assert.equal(await evaluate(create + ".getBoundingClientRect().width"), width);
  await navigate(() => evaluate("window.finishCreate()"));
  await waitFor("location.pathname.startsWith('/projects/')", 20_000);
  assert.match(await evaluate<string>("location.pathname"), /^\/projects\/[^/]+\/?$/);
  const created = await (await fetch(origin + "/api/settings/projects")).json() as { projects: Array<{ display_name: string }> };
  assert.deepEqual(created.projects.map(project => project.display_name), [LONG_NAME]);
});

// ONB-INT-01: choosing a large folder used to freeze the sources page until every name was saved.
// The count is on screen first, part-way, and the old 200 / 50 MB / 20 MB line stays gone.
test("ONB-INT-01 a large folder shows how far the count has come before the list appears", { timeout: 120_000 }, async t => {
  const journey = await openJourneyBrowser(t, "empty");
  if (!journey) return;
  const { go, evaluate, waitFor } = journey;
  await go("/onboarding");
  await waitFor("!!document.querySelector('.arrival')");
  await evaluate("localStorage.setItem('molis-work:onboarding-intro','done')");
  await go("/onboarding");
  await waitFor(obView("sources"));
  await evaluate(`(() => {
    const real = window.setTimeout;
    window.setTimeout = (fn, ms, ...rest) => ms === 0 ? (window.__holdCount = fn, 1) : real(fn, ms, ...rest);
    window.__restoreTimeout = () => { window.setTimeout = real; };
    const input = document.getElementById('cx-upload-directory');
    const data = new DataTransfer();
    for (let i = 0; i < 3000; i++) data.items.add(new File(['x'], 'n' + i + '.md'));
    input.files = data.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor("!!document.querySelector('.ob-upload [role=progressbar]')");
  const progress = await evaluate<{ now: number; max: number; text: string }>("(() => { const bar = document.querySelector('.ob-upload [role=progressbar]'); return { now: +bar.getAttribute('aria-valuenow'), max: +bar.getAttribute('aria-valuemax'), text: document.querySelector('.ob-upload small').textContent }; })()");
  assert.ok(progress.now > 0 && progress.now < progress.max, JSON.stringify(progress));
  assert.equal(progress.max, 3000);
  assert.match(progress.text, /已查看 \d+ \/ 3000 项 · 收录 \d+ 份/);
  await evaluate("const resume = window.__holdCount; window.__restoreTimeout(); resume();");
  await waitFor("document.querySelector('[data-open=folder] .ob-source__act.mw-badge')?.textContent === '已添加 3000'", 20_000);
  assert.match(await evaluate<string>("document.querySelector('.ob-left').textContent"), /不限份数和大小/);
  assert.doesNotMatch(await evaluate<string>("document.querySelector('.ob-left').textContent"), /200 份|50 MB|20 MB/);
});

// ONB-MODEL-01: the step after the files is the text model. The right side is that step's own content, saved through
// the model settings capability. Automation (arrival.still) shows the end state of the 130ms leave and 420ms enter.
test("ONB-MODEL-01 connecting a text model is its own journey step and returns to the files", { timeout: 120_000 }, async t => {
  const journey = await openJourneyBrowser(t, "empty");
  if (!journey) return;
  const { go, evaluate, waitFor, click, seed } = journey;
  const id = seed(item => {
    item.sources = [{ kind: "files", selected: true, files: [{ path: "笔记.md", size: 120, modified_ms: 1 } as unknown as ImportFile], metadata: { files: [{ path: "笔记.md", size: 120, modified_ms: 1, identity: "upload" }], skipped: 0, truncated: false } }];
    item.previewed = true;
  });
  await go("/onboarding");
  await waitFor("!!document.querySelector('.arrival')");
  await evaluate("localStorage.setItem('molis-work:onboarding-intro','done')");
  await go(`/onboarding?journey=${id}`);
  await waitFor(`${obView("preview")} && location.pathname === '/onboarding' && location.search.includes(${JSON.stringify(id)})`, 20_000);
  await click("[data-action=model]");
  await waitFor(`${obView("model")} && location.pathname === '/onboarding' && location.search.includes(${JSON.stringify(id)}) && !!document.querySelector('[data-ob-template=deepseek]')`, 20_000);
  const step = await evaluate<{ settings: boolean; files: boolean; title: string; back: string; choices: string }>(`(() => ({
    settings: !!document.querySelector('.settings-navigation, .project-preferences-chrome, [data-model-settings]'),
    files: (document.querySelector('.ob-right')?.textContent || '').includes('笔记.md'),
    title: document.querySelector('.ob-left #ob-title')?.textContent || '',
    back: document.querySelector('[data-action=model-back]')?.textContent || '',
    choices: document.querySelector('.ob-right [data-ob-template=deepseek]')?.textContent || '',
  }))()`);
  assert.equal(step.settings, false);
  assert.equal(step.files, false);
  assert.equal(step.title, "连接文字模型");
  assert.equal(step.back, "返回");
  assert.equal(step.choices, "DeepSeek");
  await click("[data-ob-template=deepseek]");
  await waitFor("!!document.querySelector('#ob-model-key')");
  assert.equal(await evaluate("!!document.querySelector('[data-ob-base], [data-ob-model-id]')"), false, "DeepSeek already has an address and a model");
  assert.equal(await evaluate("document.activeElement?.id"), "ob-model-key");
  assert.equal(await evaluate("(document.querySelector('.ob-right')?.textContent || '').includes('笔记.md')"), false);
  await click("[data-action=model-back]");
  await waitFor(`${obView("preview")} && location.search.includes(${JSON.stringify(id)})`, 20_000);
  assert.match(await evaluate<string>("document.querySelector('.ob-right')?.textContent || ''"), /笔记\.md/);
  await click("[data-action=model]");
  await waitFor(`${obView("model")} && !!document.querySelector('[data-ob-template=deepseek]')`);
  assert.equal(await evaluate("(document.querySelector('.ob-right')?.textContent || '').includes('笔记.md')"), false);
});

test("ONB-FIX-01 connected provider and model text stays literal in the real journey DOM", { timeout: 120_000 }, async t => {
  const journey = await openJourneyBrowser(t, "empty");
  if (!journey) return;
  const provider = '<img data-ob-injected="provider" src=x onerror="globalThis.__obXss = 1"> & "供应商"';
  const model = '<svg data-ob-injected="model" onload="globalThis.__obXss = 2"></svg> <model>&\'';
  await seedConfiguredModels(journey.homeDirectory, [{ provider_id: "literal-provider", display_name: provider, model_id: model }], undefined, journey.localHost!.configurePersonalPlanning(journey.homeDirectory, withMolisWorkProjectCatalog));
  const id = journey.seed(item => {
    item.sources = [{ kind: "files", selected: true, files: [{ path: "笔记.md", size: 120, modified_ms: 1 } as unknown as ImportFile], metadata: { files: [{ path: "笔记.md", size: 120, modified_ms: 1, identity: "upload" }], skipped: 0, truncated: false } }];
    item.previewed = true;
  });
  await journey.go("/onboarding");
  await journey.evaluate("localStorage.setItem('molis-work:onboarding-intro','done')");
  for (const [width, scheme] of [[1440, "light"], [390, "dark"]] as const) {
    await journey.view(width, width === 390 ? 844 : 900, scheme);
    await journey.go(`/onboarding?journey=${id}`);
    await journey.waitFor(obView("preview"), 20_000);
    await journey.click("[data-action=model]");
    await journey.waitFor(`${obView("model")} && !!document.querySelector('.ob-stage-head span') && !!document.querySelector('[data-ob-template=deepseek]')`, 20_000);
    const configuration: { model: string } = await journey.evaluate<{ model: string }>("(async () => (await fetch('/api/onboarding/context')).json())()");
    assert.ok(configuration.model.includes(provider)); assert.ok(configuration.model.includes(model));
    const state: { text: string; elements: number; injected: number; executed: number } = await journey.evaluate<{ text: string; elements: number; injected: number; executed: number }>(`(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const label = document.querySelector('.ob-stage-head span');
      return { text: label?.textContent || '', elements: label?.childElementCount ?? -1,
        injected: document.querySelectorAll('[data-ob-injected]').length, executed: Number(globalThis.__obXss || 0) };
    })()`);
    t.diagnostic(JSON.stringify({ acceptance: "ONB-FIX-01", width, scheme, ...state }));
    assert.equal(state.text, configuration.model, `${width}/${scheme}: the raw provider and model text is preserved`);
    assert.equal(state.elements, 0); assert.equal(state.injected, 0); assert.equal(state.executed, 0);
    await reviewShot(journey, `model-label-${width}-${scheme}`);
  }
});

// ONB-FOLDER-01: on the desktop, Downloads, Documents, Desktop and another folder are one vertical list and any of them can be on together.
test("ONB-FOLDER-01 folder places are a vertical list and more than one can be included", { timeout: 120_000 }, async t => {
  const journey = await openJourneyBrowser(t, "empty");
  if (!journey) return;
  const { go, evaluate, waitFor, click, command, sessionId } = journey;
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const grants = {};
    window.__TAURI__ = { core: { invoke: async (command, args = {}) => {
      if (command === 'context_directory_status') return Object.values(grants);
      if (command === 'context_directory_authorize') {
        const grant = { id: args.id, name: args.id, path: '/Users/me/' + args.id, state: 'ready' };
        grants[args.id] = grant;
        return grant;
      }
      if (command === 'context_directory_forget') { delete grants[args.id]; return { id: args.id, name: args.id, state: 'unconnected' }; }
      if (command === 'context_directory_preview') {
        (window.scannedRanges ||= []).push([args.id, args.days]);
        return { files: [{ path: args.id + '/笔记.md', size: 20, modified_ms: 1, identity: 'desktop' }], skipped: 0, truncated: false };
      }
      throw new Error('unexpected ' + command);
    } } };
  })();` }, sessionId);
  await go("/onboarding");
  await waitFor("!!document.querySelector('.arrival')");
  await evaluate("localStorage.setItem('molis-work:onboarding-intro','done')");
  await go("/onboarding");
  await waitFor(obView("sources"));
  await click("[data-open=folder]");
  await waitFor("!!document.querySelector('.ob-picks')");
  assert.equal((await evaluate<string>("getComputedStyle(document.querySelector('.ob-picks')).gridTemplateColumns")).split(" ").length, 1);
  assert.deepEqual(await evaluate<string[]>("[...document.querySelectorAll('.ob-picks [data-pick]')].map(node => node.dataset.pick)"), ["downloads", "documents", "desktop", "custom"]);
  await click("[data-pick=downloads]");
  await waitFor("document.querySelector('[data-pick=downloads]')?.getAttribute('aria-pressed') === 'true'");
  await click("[data-pick=documents]");
  await waitFor("document.querySelectorAll('.ob-picks [aria-pressed=true]').length === 2");
  assert.deepEqual(await evaluate<string[]>("[...document.querySelectorAll('.ob-picks [aria-pressed=true]')].map(node => node.dataset.pick)"), ["downloads", "documents"]);
  await click("[data-pick=downloads]");
  await waitFor("document.querySelector('[data-pick=downloads]')?.getAttribute('aria-pressed') === 'false' && document.querySelector('[data-pick=documents]')?.getAttribute('aria-pressed') === 'true'");
  // FSS-37: the real confirmation page draws ranges for metadata from the existing native bridge.
  await click("[data-action=prepare]");
  await waitFor(`${obView("preview")} && document.querySelectorAll('[data-range=documents]').length === 4`);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-range=documents]')].map(button => [button.dataset.days, button.textContent.trim()])"),
    [["7", "7 天"], ["30", "30 天"], ["90", "90 天"], ["0", "全部时间"]]);
  await click("[data-range=documents][data-days='90']");
  await waitFor("document.querySelector('[data-range=documents][data-days=\"90\"]')?.getAttribute('aria-pressed') === 'true'");
  assert.deepEqual(await evaluate("scannedRanges.at(-1)"), ["documents", 90]);
  assert.match(await evaluate<string>("document.querySelector('[data-group=documents]').textContent"), /笔记.md/);
});

// While organizing (user 2026-10-22): reading goes by bytes, the summary by its calls, and once a call has finished the page says how
// long the rest may take, worked out from the calls done; reopening the page shows the same, from the journey.
test("ONB-LIM-10 while organizing, bars go by bytes and by calls, the time left comes once a call has finished, and reopening shows the same", { timeout: 120_000 }, async t => {
  const journey = await openJourneyBrowser(t, true);
  if (!journey) return;
  const { view, go, evaluate, waitFor, homeDirectory } = journey;
  await view(1440);
  // One long material, already read: about 270,000 characters make several batches, one more for their notes, then the proposal.
  const text = "# 长材料\n\n" + "普通的工作背景。\n".repeat(30_000), sha256 = createHash("sha256").update(text).digest("hex"), bytes = Buffer.byteLength(text);
  const id = journey.seed(item => { item.sources = [{ kind: "files", selected: true, references: [{ ...reference(1, "长材料"), text: { sha256, bytes, chars: text.length }, original: { filename: "长材料.md", mime: "text/markdown", sha256, size_bytes: bytes } }] }]; });
  for (const kind of ["files", "texts"]) writeFileSync(join(homeDirectory, "context-onboarding", "journeys", id, kind, sha256), text);
  let first!: () => void, hold!: (error: Error) => void;
  const firstGate = new Promise<void>(resolve => { first = resolve; }), held = new Promise<never>((_, reject) => { hold = reject; });
  let calls = 0;
  const completeText = async () => { if (++calls > 1) return held; await firstGate; return onboardingText("普通的工作背景 [S1]"); };
  startContextJourney(homeDirectory, id, { model: async () => ({ runtimeLabel: "stub", completeText }) } as never);
  // On a failure the round is let go here; the Home goes in the browser's own clean-up, which runs before this one.
  const release = () => { first(); hold(new Error("test over")); };
  t.after(release);
  const summary = "document.querySelectorAll('.ob-phase')[1]";
  const bar = `${summary}?.querySelector('[role=progressbar]')`;
  await go(`/onboarding?mode=new-project&journey=${id}`);
  await waitFor(`/正在估算剩余时间/.test(${summary}?.textContent ?? '')`, 20_000);
  const all = withContextJourneys(homeDirectory, store => store.get(id)).synthesis!.batches.all;
  assert.ok(all > 2, "the first round's batches, a round for their notes, and the proposal");
  assert.deepEqual(await evaluate(`[${bar}.getAttribute('aria-valuenow'), ${bar}.getAttribute('aria-valuemax')]`), ["0", String(all)], "every call is counted before the first is made");
  assert.deepEqual(await evaluate("(() => { const b = document.querySelector('.ob-right [role=progressbar]'); return [b.getAttribute('aria-valuenow'), b.getAttribute('aria-valuemax')]; })()"), [String(bytes), String(bytes)], "reading goes by bytes");
  first();
  await waitFor(`/还要不到 1 分钟/.test(${summary}?.textContent ?? '') && ${bar}.getAttribute('aria-valuenow') === '1'`, 20_000);
  await assertLayoutClean(evaluate, "reading, time left");
  await go(`/onboarding?mode=new-project&journey=${id}`);
  await waitFor(`/还要不到 1 分钟/.test(${summary}?.textContent ?? '') && ${bar}?.getAttribute('aria-valuenow') === '1'`, 20_000);
  await view(390);
  await assertLayoutClean(evaluate, "reading, time left, 390");
  release(); await waitContextJourney(homeDirectory, id);
});

const SCREENS: Array<{ name: string; width: number; height?: number }> = [
  { name: "1920", width: 1920, height: 1080 }, { name: "1440", width: 1440 }, { name: "1280", width: 1280, height: 720 }, { name: "1024", width: 1024, height: 700 },
  { name: "900", width: 900, height: 700 }, { name: "768", width: 768, height: 800 }, { name: "600", width: 600, height: 800 }, { name: "390 phone", width: 390, height: 844 }, { name: "375 phone", width: 375, height: 667 }, { name: "320 phone", width: 320, height: 568 }, { name: "phone, sideways", width: 667, height: 375 },
];

/** The page's motion rests under automation and reduced motion; the tests of the motion itself say the browser is neither. */
async function withMotion(journey: { command: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<unknown>; sessionId: string }) {
  await journey.command("Page.addScriptToEvaluateOnNewDocument", { source: "Object.defineProperty(navigator, 'webdriver', { get: () => false });" }, journey.sessionId);
  await journey.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] }, journey.sessionId);
  await journey.command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, journey.sessionId);
}

test("the opening types its name, the way on arrives a moment after it, and a first Enter only ends the typing", { timeout: 90_000 }, async t => {
  const journey = await openJourneyBrowser(t, "empty");
  if (!journey) return;
  const { go, evaluate, waitFor, press } = journey;
  await withMotion(journey);
  const wayOn = "getComputedStyle(document.querySelector('.arrival-bar .bar-end')).visibility";
  // Left alone, the name types and the way on appears a few seconds in.
  await go("/onboarding");
  await waitFor(screen("opening"));
  assert.equal(await evaluate("document.querySelector('.opening .mw-wordmark').dataset.state"), "typing");
  assert.equal(await evaluate(wayOn), "hidden", "no way on while the name is being typed");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#cx-exit')).visibility"), "visible", "but a way out is always there");
  await waitFor(`${wayOn} === 'visible'`, 8_000);
  assert.equal(await evaluate("document.querySelector('.arrival').dataset.screen"), "opening", "it waits to be asked");
  // A first Enter before that ends the typing and nothing more; the second goes on.
  await go("/onboarding");
  await waitFor(screen("opening"));
  await press("Enter");
  await waitFor("document.querySelector('.opening').classList.contains('is-ready') && document.querySelector('.opening .mw-wordmark').dataset.state === 'done'");
  assert.equal(await evaluate("document.querySelector('.arrival').dataset.screen"), "opening", "the first Enter only ended the typing");
  await waitFor(`${wayOn} === 'visible'`);
  await press("Enter");
  await waitFor("document.querySelector('.welcome')?.dataset.step === 'language'", 5_000);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.arrival-titlebar .mw-wordmark')).visibility"), "visible", "the name has settled into the titlebar");
});

test("the opening and the two questions lay out cleanly at every width, in light and dark", { timeout: 300_000 }, async t => {
  // ONB-FIX-02: real computed styles guard both the element and the welcome pseudo-element, not CSS text.
  const journey = await openJourneyBrowser(t, "empty");
  if (!journey) return;
  const { view, press, go, evaluate, waitFor } = journey;
  for (const scheme of ["light", "dark"] as const) {
    for (const { name, width, height } of SCREENS) {
      const where = (state: string) => `${state} · ${name} · ${scheme}`;
      await view(width, height ?? 900, scheme);
      await go("/onboarding");
      await evaluate(resetIntro);
      await go("/onboarding");
      await waitFor(screen("opening"));
      await waitFor("document.querySelector('.opening')?.classList.contains('is-done')");
      await waitFor(`document.documentElement.dataset.resolvedTheme === ${JSON.stringify(scheme)}`);
      const glow = await evaluate<string>("getComputedStyle(document.querySelector('.opening-glow')).backgroundImage");
      const accent = await evaluate<string>(`(() => {
        const swatch = document.createElement('span');
        swatch.style.color = 'var(--accent-soft)';
        document.body.append(swatch);
        const color = getComputedStyle(swatch).color;
        swatch.remove();
        return color;
      })()`);
      assert.ok(glow.includes(accent), where("opening uses the active palette"));
      if (width === 1440 && scheme === "dark") await reviewShot(journey, "opening-1440-dark");
      await assertLayoutClean(evaluate, where("opening"));
      await press("Enter");
      await waitFor("document.querySelector('.welcome')?.dataset.step === 'language'");
      assert.equal(await evaluate("getComputedStyle(document.querySelector('.welcome'), '::before').backgroundImage"), glow, where("welcome uses the same palette"));
      if ([1440, 1024, 390].includes(width)) await reviewShot(journey, `welcome-${width}-${scheme}`);
      await assertLayoutClean(evaluate, where("language"));
      await press("Enter");
      await waitFor("document.querySelector('.welcome')?.dataset.step === 'appearance'");
      await assertLayoutClean(evaluate, where("appearance"));
      await press("Enter");
      await waitFor(obView("sources"));
      await assertLayoutClean(evaluate, where("sources, empty"));
    }
  }
});

/** Every screen the journey can be on that a person reaches only part-way: each is a journey the Host already holds. */
async function seededScreens(journey: NonNullable<Awaited<ReturnType<typeof openJourneyBrowser>>>, locale: "zh" | "en" = "zh"): Promise<Array<[string, string, string]>> {
  const { seed, batch } = journey;
  const drafts = await batch();
  const scope = seed(item => {
    item.sources = [
      { kind: "directory", selected: true, days: 30, excluded: ["资料-2.md"], files: fileMeta(24).map(file => ({ path: file.path, staged: MAIL_SHA256 })), metadata: { files: fileMeta(24), skipped: 3, truncated: false } },
      { kind: "browser", selected: true, text: MAIL.repeat(40), url: "https://example.com/some/very/long/address/that/goes/on/and/on/and/on" },
    ];
    item.previewed = true;
  });
  const added = seed(item => {
    item.sources = [{ kind: "directory", selected: true, days: 30, files: fileMeta(12).map(file => ({ path: file.path, staged: MAIL_SHA256 })), metadata: { files: fileMeta(12), skipped: 0, truncated: false } },
      { kind: "browser", selected: true, text: MAIL }];
  });
  const reviewWithDrafts = seed(item => {
    item.sources = [{ kind: "browser", selected: true, references: [reference(1)] }];
    item.phase = "review";
    item.summary = { title: "新版方案", body: SUMMARY, truncated: false, references: [reference(1), reference(2, "材料 2：预算表（含各部门明细与历史对比的完整版本）")] };
    item.drafts = { plugin_id: drafts.plugin_id, surface: drafts.surface, status: "ready", key: "e2e", batches: [{ batch_id: drafts.batch.batch_id, snapshot: drafts.batch }],
      total: 1, error: null, timing: { ms: 0, calls: 0 } };
  });
  const reviewPlain = seed(item => {
    item.sources = [{ kind: "browser", selected: true, references: [reference(1)] }];
    item.phase = "review";
    item.summary = { title: LONG_NAME, body: SUMMARY, truncated: true, references: [reference(1)] };
    item.drafts = { plugin_id: drafts.plugin_id, surface: drafts.surface, status: "failed", key: "e2e", batches: [], total: 1, error: null, failure: { code: "actions.timeout", text_key: "common.error.timeout" }, timing: { ms: 0, calls: 0 } };
  });
  const interrupted = seed(item => {
    item.sources = [{ kind: "browser", selected: true, references: [reference(1)] }, { kind: "directory", selected: true, failure: { code: "material.invalid_document", text_key: "workbench.material.error.invalid-upload", text_args: { name: "会议纪要/第1次产品评审会议纪要与后续跟进事项的完整记录（含各方意见）.md" } }, files: [{ path: "a.md", data: "" } as unknown as ImportFile] }];
    item.phase = "failed";
    item.failure = { code: "actions.stopped", text_key: "common.error.unavailable" };
  });
  const needsModel = seed(item => {
    item.sources = [{ kind: "directory", selected: true, references: [reference(1), reference(2, "竞品笔记"), reference(3, "设计评审纪要与后续跟进事项的完整记录")], skipped: 2 }];
    item.phase = "failed";
    item.needs_model = true;
    item.failure = { code: "actions.model_required", text_key: "common.error.model-required" };
  });
  const saving = seed(item => {
    item.sources = [{ kind: "browser", selected: true, references: [reference(1)] }];
    item.phase = "failed";
    item.adoption = { title: LONG_NAME, body: SUMMARY, blank: false };
    item.summary = { title: "新版方案", body: SUMMARY, truncated: false, references: [reference(1)] };
  });
  // A4 localizes the summary sentence. The draft counter uses current/total in both languages.
  const summaryProgress = locale === "en" ? /\b4\/8\b/ : /8\D+4/, todoProgress = /\b1\/6\b/;
  // A long round stopped part-way: the checkpoint says how far reading, the summary's batches and the todo batches came.
  const longQueue = seed(item => {
    item.sources = [{ kind: "files", selected: true, files: fileMeta(12).map(file => ({ path: file.path, staged: MAIL_SHA256 })), reading: { done: 120, total: 300, references: [], issues: [] } }];
    item.phase = "failed"; item.failure = { code: "actions.stopped", text_key: "common.error.unavailable" };
    item.reading_bytes = { done: 48_000_000, total: 120_000_000 };
    item.synthesis = { key: "fixture", stage: 1, completed: 3, total: 8, notes: [], batches: { done: 3, all: 10 }, timing: { ms: 90_000, calls: 3 } };
    item.drafts = { plugin_id: drafts.plugin_id, surface: drafts.surface, status: "pending", key: "e2e", batches: [], total: 6, error: null, timing: { ms: 0, calls: 0 } };
  });
  const reselect = seed(item => {
    item.sources = [{ kind: "browser", selected: true, references: [reference(1)] }];
    item.phase = "review";
    item.staging_removed = true;
  });
  return [
    ["sources, nothing added", "/onboarding?mode=new-project", obView("sources")],
    ["sources, materials added", `/onboarding?mode=new-project&journey=${added}`, `${obView("sources")} && document.querySelectorAll('.ob-right .mw-file-group').length === 2`],
    ["scope, long names", `/onboarding?mode=new-project&journey=${scope}`, `${obView("preview")} && document.querySelectorAll('.mw-file-row').length > 20`],
    ["reading, interrupted", `/onboarding?mode=new-project&journey=${interrupted}`, obView("reading")],
    ["reading, a long queue interrupted", `/onboarding?mode=new-project&journey=${longQueue}`, `${obView("reading")} && document.querySelectorAll('.ob-phase').length === 3 && /120\\D+300/.test(document.querySelector('.ob-phases').textContent) && ${summaryProgress}.test(document.querySelectorAll('.ob-phase')[1].textContent) && ${todoProgress}.test(document.querySelectorAll('.ob-phase')[2].textContent) && /48\\.0 MB \\/ 120\\.0 MB/.test(document.querySelector('.ob-phases').textContent) && document.querySelector('.ob-right [role=progressbar]').getAttribute('aria-valuenow') === '48000000' && document.querySelectorAll('.ob-phase [role=progressbar]').length === 2`],
    ["materials ready", `/onboarding?mode=new-project&journey=${needsModel}`, obView("materials")],
    ["review with drafts", `/onboarding?mode=new-project&journey=${reviewWithDrafts}`, `${obView("review")} && document.querySelectorAll('[data-draft]').length === 3`],
    ["review, long name, no drafts", `/onboarding?mode=new-project&journey=${reviewPlain}`, `${obView("review")} && document.body.innerText.includes(globalThis.t.text("workbench.context-onboarding.summary-truncated"))`],
    ["saving, interrupted", `/onboarding?mode=new-project&journey=${saving}`, obView("saving")],
    ["choose the materials again", `/onboarding?mode=new-project&journey=${reselect}`, obView("reselect")],
    ["naming, long name", `/onboarding?mode=new-project&start=blank&name=${encodeURIComponent(LONG_NAME)}`, `${obView("blank")} && !!document.getElementById('cx-blank-name')`],
    ["naming, empty", "/onboarding?mode=new-project&start=blank", `${obView("blank")} && !!document.getElementById('cx-blank-name')`],
    ["the guide cannot open", `/onboarding?mode=new-project&journey=${randomUUID()}`, obView("error")],
    ["after an update", "/onboarding?mode=update", screen("update")],
  ];
}

test("every screen of the journey lays out cleanly at every width, in light and dark — including a long name, long files and drafts", { timeout: 600_000 }, async t => {
  const journey = await openJourneyBrowser(t, true);
  if (!journey) return;
  const { view, go, evaluate, waitFor, click, command, sessionId } = journey;
  await markWideWindowNative(command, sessionId);
  const states = await seededScreens(journey);
  for (const scheme of ["light", "dark"] as const) {
    for (const { name, width, height } of SCREENS) {
      await view(width, height ?? 900, scheme);
      for (const [state, path, ready] of states) {
        await go(path);
        await waitFor(ready, 10_000);
        await assertLayoutClean(evaluate, `${state} · ${name} · ${scheme}`);
        if (state === "reading, interrupted") {
          // RING-05: keep the source failure distinct from retained materials, with no activity after interruption.
          assert.deepEqual(await evaluate("[...document.querySelectorAll('.is-receipts [data-slot=status]')].map(node => node.dataset.mwState)"), ["done", "failed"]);
          assert.equal(await evaluate("document.querySelectorAll('[data-ob-view=reading] [data-mw-state=running]').length"), 0);
        }
      }
      // A source's own settings open under the choices: open each that has them, one at a time.
      await go("/onboarding?mode=new-project");
      await waitFor(obView("sources"));
      const rows = await evaluate<string[]>("[...document.querySelectorAll('.ob-sources [aria-expanded]')].map((row) => row.dataset.open)");
      assert.ok(rows.includes("browser"), "pasting a page has settings");
      for (const row of rows) {
        await click(`[data-open=${row}]`);
        await waitFor(`!!document.querySelector('#cfgp-${row}')`);
        await assertLayoutClean(evaluate, `${row} settings open · ${name} · ${scheme}`);
      }
    }
  }
});

test("in English every screen of the journey lays out cleanly too: longer words, the same room", { timeout: 300_000 }, async t => {
  const journey = await openJourneyBrowser(t, true);
  if (!journey) return;
  const { view, go, evaluate, waitFor, click, command, sessionId, origin } = journey;
  await markWideWindowNative(command, sessionId);
  await command("Network.enable", {}, sessionId);
  await command("Network.setCookie", { name: "molis_work_locale", value: "en", url: origin }, sessionId);
  const states = await seededScreens(journey, "en");
  for (const { name, width, height } of SCREENS.filter(screen => ["1440", "768", "390 phone", "320 phone"].includes(screen.name))) {
    await view(width, height ?? 900, "light");
    for (const [state, path, ready] of states) {
      await go(path);
      await waitFor(ready, 10_000);
      await assertLayoutClean(evaluate, `${state} · ${name} · English`);
    }
  }
});

test("104-1b: a cut draft answer keeps the choices and puts one platform notice before literal and shared notes", { timeout: 60_000 }, async t => {
  const journey = await openJourneyBrowser(t, true);
  if (!journey) return;
  const { seed, batch, go, evaluate, waitFor } = journey;
  const drafts = await batch();
  const snapshot: OnboardingDraftBatch = {
    ...drafts.batch, truncated: true, notes: [{ literal: "材料 <A>" }, { key: "common.control.retry" }],
  };
  const id = seed(item => {
    item.sources = [{ kind: "browser", selected: true, references: [reference(1)] }];
    item.phase = "review";
    item.summary = { title: "新版方案", body: SUMMARY, truncated: false, references: [reference(1)] };
    item.drafts = { plugin_id: drafts.plugin_id, surface: drafts.surface, status: "ready", key: "cut", total: 1,
      batches: [{ batch_id: snapshot.batch_id, snapshot }], error: null, timing: { ms: 0, calls: 0 } };
  });
  await go(`/onboarding?mode=new-project&journey=${id}`);
  await waitFor(`${obView("review")} && document.querySelectorAll('[data-draft]').length === 3`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-cx-truncated]')].map(node => [
    node.textContent, node.nextElementSibling.textContent, node.nextElementSibling.nextElementSibling.textContent
  ])`), [[await evaluate('globalThis.t.text("common.model.answer-truncated")'), "材料 <A>", await evaluate('globalThis.t.text("common.control.retry")')]]);
});

test("the new project is previewed in the sentence the chooser will use for it, and a blank start carries one line about the personal space, not a paragraph", { timeout: 60_000 }, async t => {
  const journey = await openJourneyBrowser(t, true);
  if (!journey) return;
  const { view, go, seed, evaluate, waitFor, click } = journey;
  await view(1440);
  const id = seed(item => {
    item.sources = [{ kind: "browser", selected: true, references: [reference(1)] }];
    item.phase = "review";
    item.summary = { title: "新版方案", body: SUMMARY, truncated: false, references: [reference(1)] };
  });
  await go(`/onboarding?mode=new-project&journey=${id}`);
  await waitFor(obView("review"));
  assert.equal(await evaluate("document.querySelector('.ob-preview .mw-brief__desc').textContent"), "张总要求周五前发新版方案，预算等小李确认；团建改到周四。",
    "the first paragraph that says something: not the heading, not the [S1] mark");
  // A cited material's text is staged on the Host, not in the journey: the dialog reads it from there (no limits, 2026-10-22).
  await click(".cx-citation[data-cite=S1]");
  await waitFor("document.getElementById('cx-dialog').open && document.querySelector('#cx-dialog .cx-source-body').textContent.length > 0");
  assert.equal(await evaluate("document.querySelector('#cx-dialog .cx-source-body').textContent"), MAIL);
  await click("#cx-dialog [data-close]");
  await go("/onboarding?mode=new-project&start=blank");
  await waitFor(`${obView("blank")} && !!document.getElementById('cx-blank-name')`);
  assert.equal(await evaluate("document.querySelectorAll('.ob-left .ob-note').length"), 0, "no long note under the name");
  assert.equal(await evaluate("document.querySelectorAll('.ob-left [data-action=personal]').length"), 1, "the way to the personal space is one line");
});

test("a new project begun from the chooser starts at the sources, a blank start can be named and left, and the way back is the chooser", { timeout: 90_000 }, async t => {
  const journey = await openJourneyBrowser(t, true);
  if (!journey) return;
  const { view, go, evaluate, waitFor, click, navigate } = journey;
  await view(1440);
  await go("/onboarding?mode=new-project&name=Footballnia");
  await waitFor(`${obView("blank")} && !!document.getElementById('cx-blank-name')`);
  assert.equal(await evaluate("document.getElementById('cx-blank-name').value"), "Footballnia", "the name typed in the chooser's search comes with it");
  assert.equal(await evaluate("document.querySelector('.ob-project-name').textContent"), "Footballnia");
  assert.equal(await evaluate("document.querySelector('#cx-exit').textContent.trim()"), "返回项目");
  assert.equal(await evaluate("document.querySelectorAll('.mw-steps li').length"), 5, "no Welcome questions on the way to a second project");
  await click("[data-action=back]");
  await waitFor(obView("sources"));
  await navigate(() => click("#cx-exit"));
  assert.equal(await evaluate("location.pathname"), "/");
  await waitFor("document.querySelector('.chooser')");
});

test("connecting mail in the first run comes back to the first run, and with no project the way out is the personal space", { timeout: 90_000 }, async t => {
  const journey = await openJourneyBrowser(t, "empty");
  if (!journey) return;
  const { view, go, evaluate, waitFor, click, navigate, command, sessionId } = journey;
  await view(1440);
  // A mailbox this computer can sign in to; its provider sends the person straight back, in a browser with no record of the opening.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `{ const send = window.fetch; window.fetch = async (input, init) => {
    const path = new URL(String(input?.url ?? input), location.href).pathname;
    if (path === "/api/onboarding/context" && !init?.body) {
      const config = await (await send(input, init)).json();
      return Response.json({ ...config, mailboxes: [{ service_id: "gmail", title: "Gmail", account_title: "Gmail", configured: true, connections: [] }] });
    }
    if (!path.endsWith("/oauth/start")) return send(input, init);
    const { onboarding_id, onboarding_first_run } = JSON.parse(init.body);
    localStorage.removeItem("molis-work:onboarding-intro");
    return Response.json({ authorization_url: location.origin + "/onboarding?" + (onboarding_first_run ? "" : "mode=new-project&") + "journey=" + onboarding_id + "&oauth=cancelled" });
  }; }` }, sessionId);
  await go("/projects/personal/");
  await evaluate("localStorage.setItem('molis-work:onboarding-intro', 'done')");
  await go("/onboarding");
  await waitFor(obView("sources"));
  await click("[data-open=mail]");
  await navigate(() => click("[data-action=connect]"));
  await waitFor(`${obView("sources")} && !!document.querySelector('.cx-error')?.textContent.trim()`);
  const frame = "[document.body.dataset.onboardingMode, document.querySelectorAll('.mw-steps li').length, document.querySelector('#cx-exit').textContent.trim()]";
  assert.deepEqual(await evaluate(frame), ["first_run", 7, "回个人空间"]);
  await navigate(() => click("#cx-exit"));
  assert.equal(await evaluate("location.pathname"), "/projects/personal/");
  // The first run put off, a new project is begun the way anyone does; there is still no project to go back to.
  await journey.web.post("/api/onboarding/dismiss", { kind: "first_run" });
  await go("/onboarding?mode=new-project");
  await waitFor(obView("sources"));
  assert.deepEqual(await evaluate(frame), ["new_project", 5, "回个人空间"]);
  await navigate(() => click("#cx-exit"));
  assert.equal(await evaluate("location.pathname"), "/projects/personal/");
});

test("files and a whole folder chosen before reload reach the Host with their original paths and contents", { timeout: 90_000 }, async t => {
  const journey = await openJourneyBrowser(t, true);
  if (!journey) return;
  const { view, go, setFiles, waitFor, evaluate, click, navigate, command, sessionId, homeDirectory } = journey;
  const dir = await mkdtemp(join(tmpdir(), "molis-onboarding-file-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const text = "# 项目笔记\n\n这是刷新后继续带入的文件。";
  const path = join(dir, "笔记.md");
  await writeFile(path, text);
  const folder = join(dir, "资料");
  const parts = ["甲", "乙"];
  for (const part of parts) {
    await mkdir(join(folder, part), { recursive: true });
    await writeFile(join(folder, part, "笔记.md"), text + part);
  }
  await view(1440);
  await go("/onboarding?mode=new-project");
  await waitFor(obView("sources"));
  const id = await evaluate<string>("new URL(location.href).searchParams.get('journey')");
  await setFiles("#cx-upload-files", [path]);
  const listedFile = "document.querySelector('.ob-right [data-group=files] .mw-file-row')?.textContent.includes('笔记.md')";
  await waitFor(listedFile);
  await setFiles("#cx-upload-directory", [folder]);
  const listed = listedFile + " && document.querySelectorAll('.ob-right [data-group=directory] .mw-file-row').length === 2";
  await waitFor(listed);
  await navigate(() => command("Page.reload", {}, sessionId));
  await waitFor(listed);
  await click("[data-action=prepare]");
  await waitFor(obView("preview"));
  await click("[data-action=model]");
  await waitFor(obView("model"));
  await click("[data-action=start]");
  await waitFor(obView("materials"), 20_000);
  const { sources } = withContextJourneys(homeDirectory, store => store.get(id));
  const digest = (body: string) => createHash("sha256").update(body).digest("hex");
  assert.equal(sources.find(s => s.kind === "files")?.references?.[0]?.original.sha256, digest(text));
  const refs = sources.find(s => s.kind === "directory")?.references ?? [];
  assert.deepEqual(new Map(refs.map(ref => [ref.path, ref.original.sha256])), new Map(parts.map(part => [`资料/${part}/笔记.md`, digest(text + part)])));
});

test("a folder with only a saved listing asks for the originals again", { timeout: 90_000 }, async t => {
  const journey = await openJourneyBrowser(t, true);
  if (!journey) return;
  const { seed, go, waitFor, evaluate, click } = journey;
  const id = seed(item => {
    item.sources = [{ kind: "directory", selected: true, metadata: { files: fileMeta(1), skipped: 0, truncated: false } }];
  });
  await go(`/onboarding?mode=new-project&journey=${id}`);
  await waitFor(obView("sources"));
  assert.match(await evaluate<string>("document.querySelector('.cx-error').textContent"), /重新选择/);
  await click("[data-action=prepare]");
  await waitFor(obView("preview"));
  assert.match(await evaluate<string>("document.querySelector('.mw-file-group').textContent"), /重新选择/);
  await click("[data-add=directory]");
  await waitFor("document.querySelector('#cx-upload-directory')");
});

test("a dropped folder resumes both sides of a paused scan after reload", { timeout: 90_000 }, async t => {
  const journey = await openJourneyBrowser(t, true);
  if (!journey) return;
  const { go, waitFor, evaluate, click, navigate, command, sessionId, homeDirectory } = journey;
  await go("/onboarding?mode=new-project");
  await waitFor(obView("sources"));
  const id = await evaluate<string>("new URL(location.href).searchParams.get('journey')");
  // Stop on the first visible batch. Only the two notes straddling the checkpoint should be uploaded.
  await evaluate(`(() => {
    const stop = new MutationObserver(() => {
      const button = document.querySelector('[data-action=stop-scan]');
      if (button) { stop.disconnect(); button.click(); }
    });
    stop.observe(document.body, { childList: true, subtree: true });
    const file = (path, body) => ({ isFile: true, fullPath: '/资料/' + path,
      file: resolve => resolve(new File([body], path.split('/').at(-1))) });
    const batch = [file('甲/笔记.md', 'first note'),
      ...Array.from({ length: 2499 }, (_, i) => file('node_modules/' + i + '.md', 'ignored')),
      file('乙/笔记.md', 'second note')];
    const folder = { isDirectory: true, createReader: () => ({ readEntries: resolve => resolve(batch.splice(0)) }) };
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: { types: ['Files'],
      items: [{ kind: 'file', webkitGetAsEntry: () => folder, getAsFile: () => null }] } });
    document.querySelector('.ob-sources').dispatchEvent(drop);
  })()`);
  await waitFor("document.querySelector('[data-action=continue-scan]')");
  await navigate(() => command("Page.reload", {}, sessionId));
  await waitFor("document.querySelector('.ob-right [data-group=directory] .mw-file-row')");
  await click("[data-action=prepare]");
  await waitFor("document.querySelector('[data-continue-upload=directory]')");
  await click("[data-continue-upload=directory]");
  await waitFor("document.querySelectorAll('[data-file=directory]').length === 2 && !document.querySelector('[data-continue-upload]')");
  await click("[data-action=model]");
  await waitFor(obView("model"));
  await click("[data-action=start]");
  await waitFor(obView("materials"), 20_000);
  const source = withContextJourneys(homeDirectory, store => store.get(id)).sources.find(s => s.kind === "directory");
  assert.deepEqual(source?.references?.map(ref => [ref.path, ref.original.sha256]), [
    ["资料/甲/笔记.md", createHash("sha256").update("first note").digest("hex")],
    ["资料/乙/笔记.md", createHash("sha256").update("second note").digest("hex")],
  ]);
});

test("a new project keeps its session choice through reload and continues it after a blank start", { timeout: 90_000 }, async t => {
  const journey = await openJourneyBrowser(t, true);
  if (!journey) return;
  const { view, go, waitFor, evaluate, click, navigate, command, sessionId, press, homeDirectory } = journey;
  await view(1440);
  await go("/onboarding?mode=new-project");
  await waitFor(obView("sources"));
  const id = await evaluate<string>("new URL(location.href).searchParams.get('journey')");
  const selected = "document.querySelector('[data-sessions-pick]')?.getAttribute('aria-pressed') === 'true'";
  await click("[data-open=sessions]");
  await click("[data-sessions-pick]");
  await waitFor(selected);
  assert.ok(withContextJourneys(homeDirectory, store => store.get(id)).sources.some(s => s.kind === "sessions" && s.selected));

  await navigate(() => command("Page.reload", {}, sessionId));
  await waitFor(obView("sources"));
  await click("[data-open=sessions]");
  await waitFor(selected);
  assert.equal(await evaluate("document.querySelector('.arrival-bar .mw-btn--secondary[data-action=blank]').textContent"), "跳过");
  await click("[data-action=blank]");
  await waitFor("!!document.getElementById('cx-blank-name')");
  await evaluate("document.getElementById('cx-blank-name').focus()");
  await command("Input.insertText", { text: "会话接续" }, sessionId);
  await navigate(() => press("Enter"));
  await waitFor(obView("sources"));
  const created = withContextJourneys(homeDirectory, store => store.get(id));
  assert.equal(created.phase, "complete");
  assert.equal(created.adoption?.blank, true);
  assert.equal(created.adoption?.title, "会话接续");
  const next = new URL(await evaluate<string>("location.href"));
  assert.equal(next.searchParams.get("project"), created.project_id);
  assert.equal(next.searchParams.get("sessions"), "1");
  assert.ok(await evaluate("!!document.querySelector('.ob-source[data-src=sessions].is-open')"));
});

test("the update page says what is new, offers one way on, and goes on to the chooser", { timeout: 60_000 }, async t => {
  const journey = await openJourneyBrowser(t, true);
  if (!journey) return;
  const { view, go, evaluate, waitFor, click, navigate, origin } = journey;
  await view(1440);
  writeWebTestInstallation(journey.homeDirectory, "0.8.2");
  const status = async () => {
    const response = await fetch(origin + "/api/onboarding/status");
    assert.equal(response.status, 200);
    const data = await response.json() as { current_version: string | null; state: { last_seen_app_version: string | null }; update_required: boolean };
    return [data.current_version, data.state.last_seen_app_version, data.update_required];
  };
  assert.deepEqual(await status(), ["0.8.2", null, true]);
  await go("/onboarding?mode=update");
  await waitFor(screen("update"));
  assert.match(await evaluate<string>("document.querySelector('#onboarding-update-title').textContent"), /Molis Work 已更新/);
  assert.equal(await evaluate("document.querySelectorAll('.ob-update-list li').length"), 2);
  assert.equal(await evaluate("document.querySelector('[data-onboarding-dismiss=update] .mw-btn__key').textContent"), "↵");
  await assertLayoutClean(evaluate, "update page");
  // Dismissing records that this version was seen; the page stays the way into the chooser.
  await navigate(() => click("[data-onboarding-dismiss=update]"));
  assert.equal(await evaluate("location.pathname"), "/");
  assert.deepEqual(await status(), ["0.8.2", "0.8.2", false]);
});

// RAC-2251 (决定 91): the onboarding's two project-name fields keep every character the person writes or pastes, two-unit characters and
// past 120 too; neither field has a length cap that would eat part of a paste. Whether a name is too long is the save's to say, not the field's.
const wide = "🟢".repeat(150);
test("RAC-2251 the onboarding's two project-name fields keep a long paste of two-unit characters whole", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, origin, homeDirectory } = browser;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  // A journey that has already reached the review step: its name field is the one the person edits there.
  const id = randomUUID();
  withContextJourneys(homeDirectory, store => {
    const journey = store.create(id);
    journey.phase = "review";
    journey.summary = { title: "", body: "正文", truncated: false, references: [] };
    return store.save(journey);
  });
  await navigate(() => command("Page.navigate", { url: `${origin}/onboarding?mode=new-project&journey=${id}` }, sessionId));
  await waitFor("Boolean(document.getElementById('cx-project-title'))");
  await evaluate("document.getElementById('cx-project-title').focus()");
  assert.equal(await evaluate("document.getElementById('cx-project-title').value"), "", "an untitled proposal opens ready for the person to name");
  await command("Input.insertText", { text: wide }, sessionId);
  assert.equal(await evaluate("document.getElementById('cx-project-title').value"), wide, "the whole paste is in the field");
  await command("Input.insertText", { text: "尾" }, sessionId);
  assert.equal(await evaluate("document.getElementById('cx-project-title').value"), wide + "尾", "a character typed after it is kept too");
  // The blank start's field keeps it whole as well.
  await navigate(() => command("Page.navigate", { url: `${origin}/onboarding?mode=new-project` }, sessionId));
  await waitFor("Boolean(document.querySelector('[data-action=blank]'))");
  await click("[data-action=blank]");
  await waitFor("Boolean(document.getElementById('cx-blank-name'))");
  await evaluate("document.getElementById('cx-blank-name').focus()");
  await command("Input.insertText", { text: wide }, sessionId);
  assert.equal(await evaluate("document.getElementById('cx-blank-name').value"), wide, "the whole paste is in the field");
});

for (const refuse of [false, true]) test(`QEA-76 reselecting expired materials creates a new saved journey${refuse ? " after a visible SQLite refusal and explicit retry" : ""}`, {timeout:90_000}, async t=>{
  const journey=await openJourneyBrowser(t,true);if(!journey)return;
  const {seed,view,go,click,evaluate,waitFor,homeDirectory}=journey;
  const old=seed(item=>{item.phase="review";item.staging_removed=true;item.sources=[{kind:"browser",selected:true,text:"Previously chosen material"}];});
  await view(1440);await go(`/onboarding?mode=new-project&journey=${old}`);await waitFor(obView("reselect"));
  const db=openHomeSqliteDatabase(homeDirectory,"home");
  try {
    if(refuse){
      db.exec("CREATE TRIGGER qea76_refuse_create BEFORE INSERT ON context_onboarding_journeys BEGIN SELECT RAISE(ABORT, 'qea76_create_refused'); END");
      await evaluate(`window.__newJourneyReplies=[];const original=window.fetch;window.fetch=async(input,init)=>{const result=await original(input,init);if(String(input?.url||input).endsWith('/api/onboarding/context')&&init?.method==='POST')window.__newJourneyReplies.push(result.status);return result;};`);
      await click('[data-action=new-journey]');
      await waitFor("window.__newJourneyReplies.length===1 && document.getElementById('cx-app').getAttribute('aria-busy')==='false'");
      assert.ok(await evaluate("window.__newJourneyReplies[0]>=400"), "the real creation request was refused");
      assert.equal(await evaluate("document.querySelector('[data-action=new-journey]').disabled"),false,"the retry button is usable after the actual failure");
      assert.equal((db.prepare("SELECT count(*) AS n FROM context_onboarding_journeys").get() as {n:number}).n,1,"no new journey was written");
      assert.ok(await evaluate("Boolean(document.querySelector('.cx-error[role=alert]')?.textContent.trim())"),"the actual creation failure is shown with a way to retry");
      for (const scheme of ["light", "dark"] as const) for (const width of [1440, 1024, 390]) {
        await view(width,900,scheme);
        await assertLayoutClean(evaluate,`QEA-76 retry after refusal · ${width} · ${scheme}`);
        await reviewShot(journey,`qea76-reselect-refusal-${scheme}-${width}`);
      }
      db.exec("DROP TRIGGER qea76_refuse_create");
    }
    await click('[data-action=new-journey]');await waitFor(obView("sources"));
    const next=await evaluate<string>("new URL(location.href).searchParams.get('journey')");assert.notEqual(next,old);
    const saved=withContextJourneys(homeDirectory,store=>store.get(next));
    assert.equal(saved.phase,"selecting");assert.ok(saved.sources.length>0);assert.ok(saved.sources.every(item=>!item.selected));
    assert.equal(withContextJourneys(homeDirectory,store=>store.get(old)).staging_removed,true,"the original historical journey is kept");
    assert.equal(await evaluate("document.getElementById('cx-app').getAttribute('aria-busy')"),"false");
  } finally {db.close();}
});
