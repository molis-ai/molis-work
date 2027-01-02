import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_IDENTITY_SETTING, faceOfName, type AssistantIdentity } from "@molis-ai/molis-work-contracts/services/assistant-identity";
import { pressReadLost } from "@molis-ai/molis-work-test-kit/browser";
import { untilPasses } from "./fixtures/until-passes.js";
import { ARRANGEMENT_PROVIDER_ID, arrangementActions as tools } from "@molis-ai/molis-work-contracts/services/arrangement";
import { withContextJourneys, type ContextJourney } from "../apps/local-host/dist/context-onboarding-store.js";
import { addProjectPlugin, createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import { pageText } from "./fixtures/page-text.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { packageAuthor } from "./fixtures/code-package.js";
import { contentBundle } from "./fixtures/content-package.js";
import { sendBarrier } from "./fixtures/assistant-send-journey.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { assertLayoutClean, layoutFindings, type LayoutFinding } from "./fixtures/layout-audit.js";
import { startModelStandIn } from "./fixtures/model-stand-in.js";
import { shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";
import { writeWebTestInstallation } from "./fixtures/web-test-installation.js";

const chrome = sharedGoalChrome();
const pages = builtinPluginUuid("pages"), todo = builtinPluginUuid("todo"), dataset = builtinPluginUuid("dataset");
const WISH = "筹备周六的放映会，把 <b>入场</b> 先安排好";
const LONG_NAME = "一个名字特别特别长的项目——用来确认标题、预览和底栏里的名字都不会顶破各自的框，也不会盖住旁边的按钮";
const SCREENS = [[1440, 900], [1024, 768], [768, 1024], [390, 844], [320, 640]] as const;

// The way in for a new person, for a new project and for a project one has, in a real browser (118-2): the Assistant asks, the person answers in
// their own words or picks a ready-made scene, looks over one page, and lands where the first task is already written.

type Call = { name: string; input: unknown } | undefined;
const gateway = (name: string, capability_id: string, input: unknown) => ({ name, input: { capability_id, provider_id: ARRANGEMENT_PROVIDER_ID, input } });
const QUESTIONS = { name: "ask-user", input: { why: "听起来像要办一场活动，我按活动来摆。", questions: [
  { prompt: "哪天放映？", required: false, options: [{ label: "12 月 19 日" }, { label: "还没定" }] },
  { prompt: "要收报名吗？", required: false, options: [{ label: "要" }, { label: "不用" }] }] } };
const propose = (input: Record<string, unknown>) => gateway("change-reversible", tools.propose.capability_id, { understanding: "像是一次线下放映的筹备", title: "河岸放映会", plugins: [], first_task: "写好周六的入场指引", ...input });
const EVENT = propose({ plugins: [pages, todo, dataset], roles: [{ title: "编辑", instructions: "先列提纲，再写。" }], gaps: ["自动售票做不了，要另外找工具。"] });
/** What the scripted model does in one round after the person speaks: `steps` in order, then a short reply. */
const inOrder = (steps: readonly Call[]) => (messages: { role: string; tool_calls?: unknown[] }[]): Call =>
  steps[messages.slice(messages.findLastIndex(one => one.role === "user")).flatMap(one => one.tool_calls ?? []).length];

async function openPage(t: TestContext, options: { mode?: true | "empty"; round?: ReturnType<typeof inOrder>; model?: boolean } = {}) {
  // What the person does in the system's own folder window: the folder they choose, or close it.
  let folder = "";
  const browser = await openGoalBrowser(t, options.mode ?? "empty", undefined, undefined, undefined, undefined, { chrome, chooseDirectory: async () => folder ? { status: "picked", path: folder } : { status: "cancelled" } });
  if (!browser) return null;
  const { command, sessionId, evaluate, waitFor, navigate, origin, homeDirectory, web } = browser;
  let last = "";
  const model = await startModelStandIn("journey-key", "摆好了，你看看。", { beforeReply: async body => { last = body; }, tool: () => options.round?.((JSON.parse(last) as { messages: never }).messages) });
  t.after(() => model.close());
  const connect = () => web.post("/api/settings/models/stand-in", { display_name: "本机", base_url: model.baseUrl, api_format: "openai-chat-completions", prompt_cache: "off", enabled: true, api_key: "journey-key", models: [{ model_id: "stand-in", enabled: true }] });
  if (options.model !== false) await connect();
  const view = (width: number, height = 900, scheme: "light" | "dark" = "light") => Promise.all([browser.setViewport(width, height, width < 600),
    command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: scheme }] }, sessionId)]);
  const press = async (key: "Enter" | "Escape" | "Tab" | "Backspace") => {
    const base = { key, code: key, windowsVirtualKeyCode: { Enter: 13, Escape: 27, Tab: 9, Backspace: 8 }[key] };
    await command("Input.dispatchKeyEvent", key === "Enter" ? { type: "keyDown", ...base, text: "\r", unmodifiedText: "\r" } : { type: "rawKeyDown", ...base }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", ...base }, sessionId);
  };
  const go = (path: string) => navigate(() => command("Page.navigate", { url: origin + path }, sessionId));
  const write = async (selector: string, text: string) => { await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`); await command("Input.insertText", { text }, sessionId); };
  const setFiles = async (selector: string, paths: string[]) => {
    const { root } = await command<{ root: { nodeId: number } }>("DOM.getDocument", { depth: 0 }, sessionId);
    const { nodeId } = await command<{ nodeId: number }>("DOM.querySelector", { nodeId: root.nodeId, selector }, sessionId);
    assert.ok(nodeId, `no input ${selector}`);
    await command("DOM.setFileInputFiles", { nodeId, files: paths }, sessionId);
  };
  const seed = (build: (journey: ContextJourney) => void, id = randomUUID()) => { withContextJourneys(homeDirectory, store => { const journey = store.create(id); build(journey); return store.save(journey); }); return id; };
  const round = (id: string) => withContextJourneys(homeDirectory, store => store.get(id));
  const id = () => evaluate<string>("new URL(location.href).searchParams.get('journey')");
  /** The projects the person sees in their own list. */
  const projects = async () => [...(await (await fetch(origin + "/")).text()).matchAll(/data-id="(project-[^"]+)" data-name="([^"]*)"/gu)].map(([, project, name]) => ({ id: project!, name: name! }));
  /** The state on screen at every width, in both themes: nothing overlaps, is cut off or out of reach. */
  const everyWidth = async (state: string, allow: (finding: LayoutFinding) => boolean = () => false) => {
    const found: string[] = [];
    for (const scheme of ["light", "dark"] as const) for (const [width, height] of SCREENS) {
      await view(width, height, scheme);
      await waitFor(`innerWidth === ${width} && document.documentElement.dataset.resolvedTheme === '${scheme}'`);
      for (const finding of await layoutFindings(evaluate)) if (!allow(finding)) found.push(`${state} · ${width} · ${scheme}: ${JSON.stringify(finding)}`);
      if (shouldSaveReviewScreenshots() && [1440, 1024, 390].includes(width)) {
        const directory = join(process.cwd(), ".impeccable", "qa", "review", "onboarding-118-2");
        await mkdir(directory, { recursive: true });
        const { data } = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
        await writeFile(join(directory, `${state}-${width}-${scheme}.png`), Buffer.from(data, "base64"));
      }
    }
    await view(1440);
    assert.deepEqual(found, []);
  };
  await command("DOM.enable", {}, sessionId);
  await view(1440);
  return { ...browser, model, connect, view, press, go, write, setFiles, seed, round, id, projects, everyWidth, chooses: (path: string) => { folder = path; } };
}
type JourneyPage = NonNullable<Awaited<ReturnType<typeof openPage>>>;
const on = (view: string) => `!!document.querySelector('[data-ob-view=${JSON.stringify(view)}]') && document.querySelector('#cx-app').getAttribute('aria-busy') !== 'true'`;
const text = (selector: string) => `document.querySelector(${JSON.stringify(selector)})?.textContent.trim()`;
const zh = pageText("zh");
const workbenchTitle = zh("workbench.arrange.plan.personal");
const newProject = zh("workbench.arrange.plan.new-project");
const whereIs = (name: string) => `document.querySelector('[data-where]')?.textContent === ${JSON.stringify(name)}`;
const skipLabels = "[document.querySelector('#cx-skip').innerText.trim(), document.querySelector('#cx-skip').getAttribute('aria-label')]";
const waitSaved = async (page: JourneyPage, wish: string, timeoutMs = 10_000) => {
  const journeyId = await page.id();
  assert.ok(journeyId, "expected active onboarding journey id");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (page.round(journeyId).wish === wish) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(page.round(journeyId).wish, wish, "timed out waiting for onboarding wish to persist");
};
const NEW = "/onboarding?mode=new-project";
const toPlan = async ({ waitFor, press, write }: JourneyPage) => {
  await waitFor(on("ask")); await write("#ob-wish", WISH); await press("Enter");
  await waitFor(on("asking"), 20_000); await press("Enter");
  await waitFor(on("plan"), 20_000);
};
const enter = async ({ press, waitFor, navigate }: JourneyPage) => { await waitFor(`${on("adopting")} && !!document.querySelector('[data-action=land]')`, 20_000); await navigate(() => press("Enter")); };

test("FSS-37 118-2 a new person's first run: the opening, two questions, one sentence, a plan to look over, and the first task waiting in the new project", { timeout: 240_000 }, async t => {
  const page = await openPage(t, { round: inOrder([gateway("read-capability", tools.state.capability_id, {}), QUESTIONS, EVENT]) });
  if (!page) return;
  const { go, press, click, navigate, evaluate, waitFor, write, everyWidth, model, command, sessionId } = page;
  await go("/");
  await waitFor("document.querySelector('[data-first-run-start]')?.checkVisibility()");
  await navigate(() => click("[data-first-run-start]"));
  await waitFor(`${on("opening")} && document.querySelector('.opening')?.classList.contains('is-done')`);
  assert.equal(await evaluate("document.querySelector('#cx-skip').hidden"), true, "the opening is no step of the guide");
  await press("Enter");
  await waitFor(on("language"));
  assert.deepEqual(await evaluate(`[document.querySelectorAll('.mw-steps li').length, ${text("#cx-skip .arrival-skip__short")}, document.querySelector('#cx-skip').getAttribute('aria-label')]`), [8, "跳过", "跳过，直接进入工作台"]);
  assert.equal(await evaluate("getComputedStyle(document.activeElement).outlineStyle"), "none", "the step's own words take the focus without a frame around them");
  await everyWidth("language");
  await navigate(() => evaluate("setTimeout(() => document.querySelector('a[data-ui-language=en]').click())"));
  await waitFor(`document.documentElement.dataset.uiLanguageTag === 'en' && ${on("language")}`, 30_000);
  assert.deepEqual(await evaluate("document.body.innerText.replace('简体中文', '').replace('日本語', '').match(/\\p{Script=Han}/gu)"), null, "nothing is left in Chinese but the languages' own names");
  await navigate(() => evaluate("setTimeout(() => document.querySelector('a[data-ui-language=zh]').click())"));
  await waitFor(`document.documentElement.dataset.uiLanguageTag === 'zh' && ${on("language")}`, 30_000);
  await press("Enter");
  await waitFor(on("appearance"));
  await click("[data-theme-option=dark]");
  await waitFor("document.documentElement.dataset.resolvedTheme === 'dark' && document.querySelector('[data-theme-option=dark]').getAttribute('aria-pressed') === 'true'");
  await click("[data-theme-option=system]");
  await everyWidth("appearance");
  await press("Enter");
  // The Assistant is met before anything is asked of the person (117-6): it is given a name, and every act goes on with Enter.
  const act = (name: string) => `document.querySelector('.meet')?.dataset.act === '${name}'`, record = async () => (await (await fetch(page.origin + "/api/assistant/preferences")).json() as { values: { key: string; value: unknown }[] })
    .values.find(one => one.key === ASSISTANT_IDENTITY_SETTING)!.value as AssistantIdentity;
  await waitFor(`${act("name")} && document.activeElement?.id === 'meet-name'`);
  // It covers the whole page, so the page under it is not looked at.
  await evaluate("document.querySelector('.meet').dataset.auditScope = ''");
  await command("Input.insertText", { text: "阿笺" }, sessionId);
  await waitFor(`${text(".meet-go [data-slot=button-label]")} === '就叫阿笺'`);
  await everyWidth("meet-name");
  await press("Enter"); await waitFor(act("form"));
  assert.deepEqual(await evaluate("[document.querySelector('[data-look^=shape][aria-checked=true]').dataset.look, document.querySelector('[data-look^=color][aria-checked=true]').dataset.look]"),
    [`shape:${faceOfName("阿笺").shape}`, `color:${faceOfName("阿笺").color}`], "the name gives it its look");
  await click('[data-look="shape:leaf"]'); await waitFor("document.querySelector('[data-look=\"shape:leaf\"]').getAttribute('aria-checked') === 'true'");
  await everyWidth("meet-form");
  await press("Enter"); await waitFor(act("voice"));
  await click('[data-meet="manner:gentle"]'); await everyWidth("meet-voice");
  await press("Enter"); await waitFor(`${act("you")} && document.activeElement?.id === 'meet-call'`);
  await command("Input.insertText", { text: "林禾" }, sessionId); await everyWidth("meet-you");
  await press("Escape"); await waitFor(act("voice"));
  assert.equal(await evaluate("document.querySelector('[data-meet^=manner][aria-checked=true]').dataset.meet"), "manner:gentle", "going back keeps what was chosen");
  await press("Enter"); await waitFor(`${act("you")} && document.activeElement?.id === 'meet-call' && document.activeElement.value === '林禾'`, 30_000);
  await press("Enter"); await waitFor(`${act("about")} && document.activeElement?.id === 'meet-about'`);
  await command("Input.insertText", { text: "我在做社区放映会。\n<b>周六</b>有一场。" }, sessionId); await everyWidth("meet-about");
  await press("Enter"); await waitFor(`${act("keep")} && !!document.querySelector('.meet-noted button')`); await everyWidth("meet-keep");
  assert.equal(await evaluate("!!document.querySelector('.meet-noted b')"), false, "their words are words");
  // What they said is not kept at the first try: it is told, and Enter tries it again before the meeting ends.
  await evaluate(`(() => { const sent = window.fetch; let refused = false; window.fetch = (at, init) => !refused && String(at?.url ?? at).includes("/api/memory/items") ? (refused = true, Promise.reject(new TypeError("offline"))) : sent(at, init); })()`);
  await press("Enter"); await waitFor(act("end")); await everyWidth("meet-end");
  await waitFor("document.querySelector('.meet-refused')?.hidden === false && document.querySelector('.meet-refused').textContent.includes('按回车再试一次')");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.meet-credits span')].slice(0, 2).map(node => node.textContent)"), ["阿笺", "林禾"]);
  await press("Enter"); await waitFor(`${on("ask")} && !document.querySelector('.meet')`);
  const met = await record();
  assert.deepEqual({ ...met, met_on: typeof met.met_on }, { name: "阿笺", face: { ...faceOfName("阿笺"), shape: "leaf" }, picture: null, manner: "gentle", call: "林禾", met_on: "string" });
  const { rows } = await (await fetch(page.origin + "/api/memory/board")).json() as { rows: { text: string; cards: string[]; spaces: string[] }[] };
  assert.deepEqual(rows.map(({ text, cards }) => ({ text, cards })), [{ text: "我在做社区放映会。\n<b>周六</b>有一场。", cards: ["system.assistant/conversation/about-you"] }], "kept as written while nothing has sorted it");
  assert.equal(await evaluate(text(".ob-who")), "阿笺", "and from here on it goes by its name");
  await everyWidth("ask");
  assert.equal(await evaluate("document.querySelector('.ob-continue').disabled"), true, "nothing to start with yet");

  await write("#ob-wish", WISH);
  await press("Enter");
  await waitFor(on("asking"), 20_000);
  assert.deepEqual(await evaluate(`[${text("#ob-title")}, ${text(".ob-said p")}, ${text(".ob-continue [data-slot=button-label]")}]`), ["听起来像要办一场活动，我按活动来摆。", WISH, "让阿笺选择"], "the person's words stay above, exactly as written");
  await click("[data-question][data-option]");
  await waitFor(`${text(".ob-continue [data-slot=button-label]")} === '提交回答'`);
  await click("[data-own-open='2'], [data-own-open='1'] ~ [data-own-open], .ob-questions section:last-child [data-own-open]");
  await waitFor("!!document.querySelector('.ob-own')");
  await write(".ob-own", "只收会员的");
  await everyWidth("asking");
  await press("Enter");
  await waitFor(`${on("plan")} || ${on("failed")}`, 20_000);
  assert.equal(await evaluate("(document.querySelector('.cx-error') ?? document.querySelector('.ob-sub'))?.textContent"), "点击带下划线的内容即可修改。");
  assert.ok(model.bodies.at(-1)!.includes("12 月 19 日") && model.bodies.at(-1)!.includes("只收会员的"), "both answers reach the model");
  // The first thing the model is asked is to take the introduction apart.
  assert.ok(model.bodies.some(body => JSON.stringify(body).includes(JSON.stringify(JSON.stringify(WISH).slice(1, -1)).slice(1, -1))), "so does the sentence as it was written");
  await everyWidth("plan");
  assert.equal(await evaluate(text("#ob-title-word")), "河岸放映会");
  assert.ok(await evaluate("document.querySelector('.ob-plan').textContent.includes('自动售票做不了')"), "what cannot be done is said before the yes");

  // The plan is the person's to change where it stands: a plugin left out, another name, another first task.
  for (const [width, height] of [[390, 844], [1440, 900]] as const) {
    await page.view(width, height);
    await click("#ob-what-button");
    await waitFor(`(() => { const layer = document.querySelector('#ob-what'), box = layer.getBoundingClientRect(), button = document.querySelector('#ob-what-button').getBoundingClientRect();
      return innerWidth === ${width} && layer.matches(':popover-open') && box.top >= button.bottom && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight; })()`);
    if (width === 390) await press("Escape");
  }
  await click(`[data-part="${dataset}"]`);
  await waitFor(`document.querySelector('[data-part="${dataset}"]').getAttribute('aria-checked') === 'false' && document.querySelector('#ob-what').matches(':popover-open')`);
  await press("Escape");
  for (const [selector, words] of [["#ob-title-word", "周六放映"], ["#ob-first-word", "先写入场指引"]] as const) {
    await evaluate(`(() => { const node = document.querySelector('${selector}'); node.focus(); getSelection().selectAllChildren(node); })()`);
    await page.command("Input.insertText", { text: words }, page.sessionId);
    await press("Enter");
  }
  await waitFor("document.querySelector('.ob-mini-name').textContent === '周六放映'");
  await press("Enter");
  await waitFor(`${on("adopting")} && !!document.querySelector('[data-action=land]')`, 20_000);
  await everyWidth("ready");
  await enter(page);
  await waitFor("[...document.querySelectorAll('textarea')].some(field => field.value === '先写入场指引')", 20_000);
  const made = (await page.projects()).filter(project => project.name === "周六放映");
  assert.equal(made.length, 1);
  assert.equal(await evaluate("location.pathname"), `/projects/${made[0]!.id}/`);
  const space = await evaluate<{ plugins: { plugin_uuid: string }[] }>(`(async () => { const { id } = await molisWorkRequest('/api/onboarding/context', { body: { id: crypto.randomUUID(), project_id: '${made[0]!.id}' } }); return molisWorkRequest('/api/onboarding/context/' + id + '/space?project=${made[0]!.id}'); })()`);
  const opened = space.plugins.map(plugin => plugin.plugin_uuid);
  assert.ok(opened.includes(pages) && opened.includes(todo) && !opened.includes(dataset), "what was left out does not open");
});

test("the opening lays out cleanly at every width, in light and dark", { timeout: 120_000 }, async t => {
  const page = await openPage(t);
  if (!page) return;
  for (const scheme of ["light", "dark"] as const) for (const [width, height] of SCREENS) {
    await page.view(width, height, scheme);
    await page.go("/onboarding");
    await page.evaluate("sessionStorage.clear(); localStorage.removeItem('molis-work:onboarding-intro')");
    await page.go("/onboarding");
    await page.waitFor(`${on("opening")} && document.querySelector('.opening')?.classList.contains('is-done')`);
    await assertLayoutClean(page.evaluate, `opening · ${width} · ${scheme}`);
  }
});

async function openSources({ click, waitFor }: JourneyPage) {
  await click("#ob-sources-button"); await waitFor("document.querySelector('#ob-sources').matches(':popover-open')");
}

async function untick({ click, waitFor }: JourneyPage, group: string) {
  const selector = `[data-group="${group}"]`;
  await click(selector + "[aria-pressed=true]");
  await waitFor(`${on("materials")} && !!document.querySelector('${selector}[aria-pressed=false]')`);
}

async function changeBeforeSaved(page: JourneyPage, first: string, edit: () => Promise<void>) {
  const writes = await sendBarrier(page, [{ urlPattern: "*/selection", requestStage: "Response" }], "POST");
  try {
    await page.click(first);
    const pending = await writes.next();
    await edit();
    await writes.release(pending);
    const last = await writes.next();
    assert.equal(await page.evaluate("document.querySelector('[data-action=read]').disabled"), true);
    await writes.release(last);
  } finally { await writes.close(); }
  await page.waitFor(on("materials"));
}

test("ONB-FOLDER-01 menu selections, shared date range and recovery keep the other folder intact", { timeout: 90_000 }, async t => {
  const page = await openPage(t, { model: false });
  if (!page) return;
  const { go, click, evaluate, waitFor, command, sessionId } = page;
  // Only the native dialog and scan are stood in. The page saves and restores its journey through the host.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const grants = new Map();
    window.picks = [];
    window.scans = [];
    window.__TAURI__ = { core: { async invoke(command, args) {
      if (command === 'context_directory_status') return [...grants.values()];
      if (command === 'context_directory_authorize') {
        window.picks.push(args.id);
        if (window.dialog === 'cancel') return null;
        if (window.dialog === 'reject') throw 'private native diagnostic';
        const grant = { id: args.id, state: 'ready', path: '/qa/' + args.id };
        grants.set(args.id, grant);
        return grant;
      }
      if (command === 'context_directory_preview') {
        window.scans.push([args.id, args.days]);
        if (window.dialog === 'unreadable') throw 'private read diagnostic';
        const paths = window.dialog === 'empty' ? [] : [args.id + '.md'];
        if (args.id === 'documents' && args.days !== 7) paths.push('名单.csv');
        return { files: paths.map(path => ({ path, size: 42, modified_ms: Date.now(), identity: path })), skipped: 0, truncated: false };
      }
      throw new Error('Unexpected native operation ' + command);
    } } };
  }` }, sessionId);
  await go(NEW); await waitFor(on("ask"));
  const choose = async (kind: string, dialog = "accept") => {
    await evaluate(`window.dialog = ${JSON.stringify(dialog)}`);
    await openSources(page);
    await click(`#ob-sources [data-bring="${kind}"]`);
    await waitFor(`${on("ask")} && document.activeElement.id === 'ob-wish' && !document.querySelector('#ob-sources').matches(':popover-open')`);
  };
  const picked = () => evaluate("[...document.querySelectorAll('.ob-brought [data-remove]')].map(el => el.dataset.remove).sort()");
  const alert = () => evaluate<string>("document.querySelector('.cx-error')?.textContent ?? ''");
  await choose("downloads"); await choose("documents");
  assert.deepEqual(await picked(), ["documents", "downloads"]);
  await choose("downloads");
  assert.deepEqual(await picked(), ["documents"]);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('#ob-sources [aria-checked=true]')].map(el => el.dataset.bring)"), ["documents"]);
  await click("[data-action=begin]"); await waitFor(on("materials"));
  const nextRange = async () => {
    const label = "document.querySelector('[data-folder-days]').textContent";
    const before = await evaluate(label);
    await click("[data-folder-days]");
    await waitFor(`${on("materials")} && ${label} !== ${JSON.stringify(before)}`);
  };
  const table = `document.querySelector('[data-group="kind:table"]')?.getAttribute('aria-pressed') ?? null`;
  await changeBeforeSaved(page, "[data-folder-days]", () => click('[data-group="kind:table"][aria-pressed=true]'));
  assert.deepEqual(page.round(await page.id()).sources.find(source => source.kind === "documents")!.excluded, ["名单.csv"]);
  assert.deepEqual(await evaluate("window.scans.at(-1)"), ["documents", 90]);
  assert.equal(await evaluate(table), "false");
  await click("[data-action=back]"); await waitFor(on("ask"));
  await choose("downloads");
  assert.deepEqual(await evaluate("window.picks"), ["downloads", "documents"], "removing a selection kept its grant");
  assert.deepEqual(await evaluate("window.scans.at(-1)"), ["downloads", 90], "rejoining the current time range");
  await choose("desktop", "cancel");
  assert.equal(await alert(), "");
  await choose("desktop", "reject");
  const rejected = await alert();
  assert.ok(rejected && !rejected.includes("private native diagnostic"));
  await choose("desktop", "unreadable");
  const unreadable = await alert();
  assert.ok(unreadable && unreadable !== rejected && !unreadable.includes("private read diagnostic"));
  await choose("desktop", "empty");
  assert.ok(await alert());
  assert.deepEqual(await picked(), ["documents", "downloads"]);
  await choose("desktop");
  assert.deepEqual(await picked(), ["desktop", "documents", "downloads"]);
  await click("[data-action=begin]"); await waitFor(on("materials"));
  await nextRange();
  assert.deepEqual(await evaluate("window.scans.slice(-3).sort()"), [["desktop", 0], ["documents", 0], ["downloads", 0]]);
  const saved = page.round(await page.id()).sources.filter(source => source.selected);
  assert.deepEqual(saved.map(source => [source.kind, source.days]).sort(), [["desktop", 0], ["documents", 0], ["downloads", 0]]);
  await nextRange();
  assert.equal(await evaluate(table), null, "the table is outside the seven-day range");
  await untick(page, "kind:document");
  assert.equal(await evaluate("document.querySelector('[data-action=read]').disabled"), true, "no file is selected");
  await nextRange();
  assert.equal(await evaluate(table), "false");
  assert.deepEqual(page.round(await page.id()).sources.find(s => s.kind === "documents")!.excluded?.sort(), ["documents.md", "名单.csv"]);
  await click("[data-action=back]"); await waitFor(on("ask"));
  await evaluate("performance.clearResourceTimings()");
  await click("[data-open-folder]"); await waitFor(on("materials"));
  assert.equal(await evaluate("performance.getEntriesByType('resource').filter(entry => new URL(entry.name).pathname.endsWith('/selection')).length"), 1);
  const opened = page.round(await page.id());
  assert.deepEqual([opened.previewed, opened.sources.find(s => s.kind === "custom")?.selected], [true, true]);
});

test("118-2 what the person brings is told apart by kind, a password-like file is asked about, and it all survives a reload", { timeout: 180_000 }, async t => {
  const page = await openPage(t, { round: inOrder([QUESTIONS, EVENT]) });
  if (!page) return;
  const { go, setFiles, waitFor, evaluate, click, press, write, navigate, command, sessionId, everyWidth } = page;
  const dir = await mkdtemp(join(tmpdir(), "molis-onboarding-file-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const note = "# 入场\n\n闸口在东门，六点半开放。", folder = join(dir, "资料");
  await writeFile(join(dir, "笔记.md"), note); await writeFile(join(dir, "报名.csv"), "姓名,人数\n甲,2"); await writeFile(join(dir, ".env"), "SECRET_KEY=not-a-real-value\n");
  for (const part of ["甲", "乙"]) { await mkdir(join(folder, part), { recursive: true }); await writeFile(join(folder, part, "笔记.md"), note + part); }
  await go(NEW); await waitFor(on("ask"));
  await setFiles("#ob-pick-files", ["笔记.md", "报名.csv"].map(name => join(dir, name)));
  await waitFor("document.querySelectorAll('.ob-chip').length === 1");
  const pasted = "上期放映地点为旧礼堂";
  await openSources(page); await click('#ob-sources [data-bring="browser"]');
  await waitFor("document.activeElement.id === 'ob-page-text'");
  await write("#ob-page-text", pasted); await click("[data-action=page-done]");
  await waitFor("document.querySelectorAll('.ob-chip').length === 2");
  await click("[data-action=begin]"); await waitFor(on("materials"));
  await untick(page, "source:browser");
  await untick(page, "kind:table");
  await click("[data-action=back]"); await waitFor(on("ask"));
  await setFiles("#ob-pick-files", [join(dir, ".env")]);
  await waitFor(`${on("ask")} && ${text(".ob-chip")} === ${JSON.stringify(zh("workbench.arrange.materials.partial", { name: zh("workbench.arrange.files-n", { n: 3 }), n: 2 }))}`);
  await setFiles("#ob-pick-directory", [folder]);
  await waitFor("document.querySelectorAll('.ob-chip').length === 2");
  await write("#ob-wish", WISH);
  await waitSaved(page, WISH);
  await navigate(() => command("Page.reload", {}, sessionId));
  await waitFor(`${on("ask")} && document.querySelectorAll('.ob-chip').length === 2 && document.querySelector('#ob-wish').value === ${JSON.stringify(WISH)}`);
  const chats = ["签到.txt", "场地.txt"].map(name => join(dir, name));
  await writeFile(chats[0]!, "签到处改在北门"); await writeFile(chats[1]!, "活动在小剧场");
  await setFiles("#ob-pick-chat", chats);
  await waitFor("document.querySelectorAll('.ob-chip').length === 3");
  await press("Enter");
  await waitFor(on("materials"));
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-group]')].map(node => [node.dataset.group, node.textContent.trim(), node.getAttribute('aria-pressed')])"),
    [["kind:document", "3 份文档", "true"], ["kind:table", "1 份表格", "false"], ["kind:secret", "1 份可能包含密码的文件", "true"], ["source:chat", "2 个文件", "true"]]);
  assert.equal(await evaluate(text("[data-action=read] [data-slot=button-label]")), "读取所选资料", "group count is not the number of selected files");
  await click("#ob-files summary");
  await waitFor("document.querySelectorAll('#ob-files .mw-file-row').length === 7");
  const group = '[data-group="source:chat"]', venue = '[data-file="chat"][data-path="场地.txt"]';
  await changeBeforeSaved(page, group, async () => {
    assert.equal(await evaluate(`document.querySelector('${group}')?.getAttribute('aria-pressed')`), "false");
    assert.equal(await evaluate("document.querySelectorAll('[data-file=chat]:checked').length"), 0);
    await click(venue);
  });
  await waitFor(`document.querySelector('${group}')?.getAttribute('aria-pressed') === 'true' && document.querySelector('${venue}')?.checked`);
  assert.deepEqual(page.round(await page.id()).sources.find(source => source.kind === "chat")!.excluded, ["签到.txt"]);
  await everyWidth("materials");
  await click("[data-action=read]");
  await waitFor(on("held"), 20_000);
  assert.equal(page.model.requests.length, 0, "nothing goes to a model while the person is still being asked");
  await everyWidth("held");
  await click("[data-decision=strip]");
  await waitFor(on("asking"), 20_000);
  const { sources } = page.round(await page.id()), digest = (body: string) => createHash("sha256").update(body).digest("hex");
  const web = sources.find(source => source.kind === "browser");
  assert.deepEqual([web?.selected, web?.text, web?.references?.length ?? 0], [false, pasted, 0]);
  assert.ok(!page.model.bodies.some(body => body.includes(pasted)));
  assert.deepEqual(new Map(sources.find(source => source.kind === "directory")!.references!.map(ref => [ref.path, ref.original.sha256])), new Map(["甲", "乙"].map(part => [`资料/${part}/笔记.md`, digest(note + part)])));
  assert.deepEqual(sources.find(source => source.kind === "files")!.references!.map(ref => [ref.path, ref.secret_mode ?? null]).sort(), [[".env", "strip"], ["笔记.md", null]], "the unticked table is not read");
  assert.deepEqual(sources.find(source => source.kind === "chat")!.references!.map(ref => [ref.path, ref.original.sha256]), [["场地.txt", digest("活动在小剧场")]]);
  assert.ok(!page.model.bodies.some(body => body.includes("not-a-real-value")), "no value of it reaches the model");
  await press("Enter"); await waitFor(on("plan"), 20_000); await press("Enter");
  await enter(page);
  assert.equal(page.round(sources.length ? (await evaluate<string>("document.referrer")).match(/journey=([\w-]+)/)![1]! : "").phase, "complete");
});

test("118-2 a ready-made scene needs no model; a sentence does, and goes on where it was once there is one", { timeout: 120_000 }, async t => {
  const page = await openPage(t, { model: false, round: inOrder([EVENT]) });
  if (!page) return;
  const { go, waitFor, evaluate, click, press, write, navigate, everyWidth } = page;
  await go(NEW); await waitFor(on("ask"));
  await write("#ob-wish", WISH); await press("Enter");
  await waitFor(on("model"));
  await everyWidth("model");
  await navigate(() => click("[data-action=model-settings]"));
  assert.equal(await evaluate("location.pathname"), "/settings/models");
  await page.connect();
  await navigate(() => evaluate("history.back()"));
  await waitFor(`${on("ask")} && document.querySelector('#ob-wish').value === ${JSON.stringify(WISH)}`);
  await press("Enter");
  await waitFor(on("plan"), 20_000);

  await go(NEW); await waitFor(on("ask"));
  await click("[data-pack]");
  await waitFor(on("plan"));
  assert.equal(page.model.requests.length, 2, "one round for the sentence, nothing for the scene");
  // Where it goes is one press: the person's own space or a project of its own.
  await click("[data-where]"); await waitFor(whereIs(workbenchTitle));
  await click("[data-where]"); await waitFor(whereIs(newProject));
  await press("Enter"); await enter(page);
  assert.ok((await page.projects()).some(project => project.name === "文档、待办与日程"));
});

/** A ready-made scene someone else made, installed the way a person installs one. */
async function installScene({ web }: JourneyPage, scene: { uuid: string; name: string; plugins: string[]; first: string; place?: "personal"; ask?: { prompt: string; options: string[]; title: string; first_task: string } }) {
  const messages: Record<string, string> = {}, word = (name: string, text: string) => { messages[`scene.${name}`] = text; return { key: `scene.${name}` }; };
  const title = word("title", scene.name), first = word("first", scene.first), { ask } = scene;
  const bundle = contentBundle(packageAuthor(), { pluginId: scene.uuid, skills: [] }, (files, manifest) => {
    delete manifest.methods;
    Object.assign(manifest, { name: scene.name, blueprint: { locales: [] } });
    manifest.ui.locales = { default: "zh", available: ["zh"], text_prefix: "scene" };
    files["blueprint.json"] = JSON.stringify({ title, purpose: { audience: title, work: title, inputs: title, outputs: title, first_result: title },
      parts: scene.plugins.map(id => ({ part_id: id, required: false, layer: "project", proposal: { kind: "plugin", plugin_uuid: id, name: title } })),
      steps: [{ step_id: "start", title, part_ids: scene.plugins }], example_task: { title, input: first, step_ids: ["start"], result: { part_id: scene.plugins[0], location: title } },
      ...(scene.place ? { place: scene.place } : {}),
      ...(ask ? { ask: { prompt: word("ask.prompt", ask.prompt), options: ask.options.map((option, at) => word(`ask.option-${at}`, option)), title: word("ask.title", ask.title), first_task: word("ask.first", ask.first_task) } } : {}) });
    files["locales/zh.json"] = JSON.stringify({ format_version: 1, owner: scene.uuid, locale: "zh", messages });
  });
  const trust = `/projects/${PERSONAL_SPACE_PROJECT_ID}/api/plugin-trust/install`, { preview_id } = await web.post<{ preview_id: string }>(`${trust}/preview`, { bundle });
  await web.post(`${trust}/confirm`, { preview_id, consent: true });
}
const PICKED = (uuid: string) => `[data-pack="${uuid}"]`;

test("117-6 in Settings and in the meeting nothing the person wrote is lost: a sentence not sent, a name too long, an introduction passed over", { timeout: 120_000 }, async t => {
  const page = await openPage(t, { model: false });
  if (!page) return;
  const { go, waitFor, evaluate, click, press, command, sessionId } = page;
  const type = (words: string) => command("Input.insertText", { text: words }, sessionId), act = (name: string) => `document.querySelector('.meet')?.dataset.act === '${name}'`;
  const identity = `fetch("/api/assistant/preferences").then(one => one.json()).then(({ values }) => values.find(one => one.key === ${JSON.stringify(ASSISTANT_IDENTITY_SETTING)}))`;
  const kept = async () => (await evaluate(`${identity}.then(one => one.value)`)) as AssistantIdentity, LONG = "一个特别特别长的名字".repeat(5), SAID = "我养了一只猫，叫筹筹", INTRO = "我在做社区放映会，这周六有一场。";
  await go("/settings/names"); await waitFor("!!document.querySelector('[data-names=name]')");

  const refusing = (path: string, method: string) => evaluate(`(() => { window.__fetch ??= window.fetch; window.fetch = (at, init) => String(at?.url ?? at).includes(${JSON.stringify(path)}) && (init?.method ?? "GET") === ${JSON.stringify(method)} ? Promise.reject(new TypeError("offline")) : window.__fetch(at, init); })()`), answering = () => evaluate("(() => { window.fetch = window.__fetch; })()");
  await refusing("/api/assistant/preferences", "POST");
  await click("[data-names=name]"); await type("阿笺"); await press("Enter"); await waitFor("!!document.querySelector('.mw-toast--host.is-visible')");
  assert.equal(await evaluate("document.querySelector('[data-names=name]').value"), "阿笺", "what could not be kept is still there to try again");
  await answering(); await evaluate("document.querySelector('[data-names=name]').select()");

  await type(LONG); await press("Enter");
  await waitFor("document.querySelector('[data-names=name]').ariaInvalid === 'true'");
  await click("[data-names-add] input"); await type(SAID);
  await click('[data-look="color:blue"]'); await waitFor("document.querySelector('[data-look=\"color:blue\"]').getAttribute('aria-checked') === 'true'");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('input.names-field')].map(one => one.value)"), [LONG, "", SAID], "pressing a colour draws the page anew, and what is written stays");
  assert.equal((await kept()).name, "", "a name too long is not kept, and not cut either");
  await click("[data-names-add] input"); await press("Enter");
  await waitFor(`document.querySelector('.names-you').textContent.includes('${SAID}') && document.querySelector('[data-names-add] input').value === ''`);

  // It has a look and no day they met: the meeting goes on from the manner.
  await click("[data-names-meet]"); await waitFor(act("voice"));
  await press("Enter"); await waitFor(`${act("you")} && document.activeElement?.id === 'meet-call'`);
  await type(LONG); await press("Enter");
  await waitFor("document.querySelector('.meet-refused').hidden === false");
  assert.deepEqual(await evaluate("[document.querySelector('.meet').dataset.act, document.querySelector('#meet-call').value]"), ["you", LONG]);
  await evaluate("document.querySelector('#meet-call').select()"); await type("林禾"); await waitFor("document.querySelector('.meet-refused').hidden");
  await press("Enter"); await waitFor(`${act("about")} && document.activeElement?.id === 'meet-about'`);
  assert.deepEqual(await evaluate("(({ borderTopWidth, paddingTop, fontSize }) => [borderTopWidth, paddingTop, parseFloat(fontSize) > 20])(getComputedStyle(document.querySelector('#meet-about')))"), ["0px", "0px", true], "over Settings too it is written on the plain ground");
  // Passed over while it cannot be kept: it is told, and passed over again it goes.
  await type("这句没存上"); await refusing("/api/memory/items", "POST");
  await click(".meet [data-meet=skip]"); await waitFor("document.querySelector('.meet-refused').hidden === false");
  assert.equal(await evaluate("document.querySelector('#meet-about').value"), "这句没存上");
  // Enter tries again, and is not the same button once more: the keyboard is back where they wrote.
  await waitFor("document.activeElement?.id === 'meet-about'"); await press("Enter"); await waitFor("document.querySelector('.meet-refused').hidden === false"); assert.equal(await evaluate(act("about")), true);
  await type("，改一改"); await click(".meet [data-meet=skip]"); await waitFor("document.querySelector('.meet-go').disabled === false && document.querySelector('.meet-refused').hidden === false");
  await click(".meet [data-meet=skip]"); await waitFor("!document.querySelector('.meet')"); await answering();

  assert.ok((await kept()).met_on, "what could not be kept of them holds the day back no longer");

  // Gone back from, what they wrote is there again; taken away, it is not kept.
  const through = async (...acts: string[]) => { await click("[data-names-meet]"); await waitFor(act("name")); for (const next of acts) { await press("Enter"); await waitFor(act(next)); } };
  await through("form", "voice", "you", "about");
  await type("这句不要了"); await press("Escape"); await waitFor(`${act("you")} && document.activeElement?.id === 'meet-call'`);
  await press("Enter"); await waitFor(`${act("about")} && document.activeElement?.value === '这句不要了'`);
  await evaluate("document.activeElement.select()"); await press("Backspace"); await press("Escape"); await waitFor(`${act("you")} && document.activeElement?.id === 'meet-call'`);
  await press("Enter"); await waitFor(`${act("about")} && document.activeElement?.value === ''`);
  await type(INTRO); await click(".meet [data-meet=skip]"); await waitFor("!document.querySelector('.meet')");
  await waitFor(`document.querySelector('.names-you').textContent.includes('${INTRO}')`);
  assert.doesNotMatch(await evaluate("document.querySelector('.names-you').textContent") as string, /这句/u);
  assert.equal((await kept()).call, "林禾");

  // Gone through again, the day is still the one they first met.
  const elsewhere = (part: Partial<AssistantIdentity>) => evaluate(`${identity}.then(one => molisWorkRequest("/api/assistant/preferences", { body: { key: one.key, layer: "personal", expected_revision: one.revision, change: { set: { ...one.value, ...${JSON.stringify(part)} } }, request_id: crypto.randomUUID() } }))`);
  await elsewhere({ met_on: "2020-03-04" });
  await through("form", "voice", "you", "about", "end");
  assert.match(await evaluate("document.querySelector('.meet-credits > div:last-child span').textContent") as string, /2020.*3.*4/u);
  await press("Enter"); await waitFor("!document.querySelector('.meet')");

  // The name too long is still there from before: shortened, it is kept.
  await click("[data-names=name]"); await evaluate("document.activeElement.select()"); await type("阿笺"); await press("Enter");
  await waitFor("document.activeElement?.dataset.names !== 'name' && document.querySelector('[data-names=name]').defaultValue === '阿笺' && !document.querySelector('[data-names=name]').ariaInvalid");
  // Renamed in a conversation while the keyboard is in the name here: the field shows the new one, and leaving it does not put the old one back.
  await click("[data-names=name]"); await elsewhere({ name: "小舟" });
  await evaluate("document.dispatchEvent(new CustomEvent('molis-work:assistant-shown'))");
  await waitFor("document.activeElement?.dataset.names === 'name' && document.activeElement.value === '小舟'");
  await press("Enter"); await click('[data-look="color:red"]'); await waitFor("document.querySelector('[data-look=\"color:red\"]').getAttribute('aria-checked') === 'true'");
  assert.equal((await kept()).name, "小舟");
});

test("117-6 in motion, a key pressed twice, a name still being typed and a row pressed as it goes do what the person meant", { timeout: 120_000 }, async t => {
  const page = await openPage(t, { model: false });
  if (!page) return;
  const { go, waitFor, evaluate, click, press, command, sessionId } = page;
  const act = (name: string) => `document.querySelector('.meet')?.dataset.act === '${name}'`, on = (id: string) => `document.activeElement?.id === '${id}'`, manner = `${act("voice")} && !!document.activeElement?.closest('[data-meet^=manner]')`;
  // Everywhere else it stands still for the tests: here each act takes its time, as for most people.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: "Object.defineProperty(navigator, 'webdriver', { get: () => false })" }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }, { name: "prefers-color-scheme", value: "light" }] }, sessionId);
  /** Enter, and `then` while the act before is still going: both by the page's own clock, however slow the machine is. */
  const enterAnd = (then: string, first = "") => evaluate(`(async () => { ${first}; const enter = () => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })), soon = () => new Promise(done => setTimeout(done, 20)); enter(); await soon(); ${then}; })()`);
  await go("/settings/names"); await waitFor("!!document.querySelector('[data-names-meet]')");
  await click("[data-names-meet]"); await waitFor(`${act("name")} && ${on("meet-name")}`);

  await enterAnd("enter()", "document.querySelector('[data-meet=suggest]').click()");
  await waitFor(`${act("form")} && !document.querySelector('.meet.is-crossing')`);
  assert.equal(await evaluate("document.querySelector('.meet-letters').textContent"), "阿笺", "gone on while it was typing the name, it is the whole name");
  assert.equal(await evaluate("(({ x, y, width, height }) => !!document.elementFromPoint(x + width / 2, y + height / 2)?.closest('[data-meet=suggest]'))(document.querySelector('[data-meet=suggest]').getBoundingClientRect())"), false, "what is out of sight cannot be pressed");

  await press("Enter"); await waitFor(manner);
  await enterAnd("enter()"); await waitFor(`${act("you")} && ${on("meet-call")}`);
  await command("Input.insertText", { text: "林禾" }, sessionId); await press("Enter"); await waitFor(`${act("about")} && ${on("meet-about")}`);
  await press("Escape"); await waitFor(`${act("you")} && ${on("meet-call")}`); await press("Escape"); await waitFor(manner);
  await enterAnd("enter()"); await waitFor(`${act("you")} && ${on("meet-call")} && document.activeElement.value === '林禾'`);
  await press("Enter"); await waitFor(`${act("about")} && ${on("meet-about")}`);

  await command("Input.insertText", { text: "我养了一只猫" }, sessionId); await press("Enter"); await waitFor(`${act("keep")} && !!document.querySelector('.meet-noted button')`);
  const tint = "document.querySelector('.meet').style.getPropertyValue('--meet-tint')", before = await evaluate(tint);
  await enterAnd("document.querySelector('.meet-noted button').click()"); await waitFor(`${act("end")} && !!document.querySelector('.meet-credits')`);
  assert.equal(await evaluate(tint), before, "its look is as it was");
  await press("Enter"); await waitFor("!document.querySelector('.meet') && document.querySelector('.names-you').textContent.includes('我养了一只猫')");
  const { values } = await (await fetch(page.origin + "/api/assistant/preferences")).json() as { values: { key: string; value: unknown }[] }, { name, call, face } = values.find(one => one.key === ASSISTANT_IDENTITY_SETTING)!.value as AssistantIdentity;
  assert.deepEqual({ name, call, face }, { name: "阿笺", call: "林禾", face: faceOfName("阿笺") });
});

test("111-3a the personal home resumes the chosen scene after the WebView loses its welcome state", { timeout: 120_000 }, async t => {
  const page = await openPage(t, { model: false });
  if (!page) return;
  const { go, waitFor, evaluate, click, press, navigate } = page;
  const uuid = "14bc9380-ba41-495a-b87a-53a4ab9ff159";
  await installScene(page, { uuid, name: "整理采购单", plugins: [pages], first: "检查交货日期" });
  await go("/onboarding");
  await waitFor(`${on("opening")} && document.querySelector('.opening')?.classList.contains('is-done')`);
  await press("Enter"); await waitFor(on("language"));
  await press("Enter"); await waitFor(on("appearance"));
  // Passed over, it stays unnamed, and the first run goes on.
  await press("Enter"); await waitFor("!!document.querySelector('.meet [data-meet=skip]')"); await click(".meet [data-meet=skip]"); await waitFor(`${on("ask")} && !document.querySelector('.meet')`);
  assert.equal(await evaluate(text(".ob-who")), "助理");
  await click(PICKED(uuid)); await waitFor(on("plan"));
  const journey = await evaluate("new URL(location.href).searchParams.get('journey')");
  assert.ok(journey);
  await evaluate("sessionStorage.clear(); localStorage.removeItem('molis-work:onboarding-intro')");
  await go("/");
  await waitFor("document.querySelector('[data-first-run-start]')?.checkVisibility()");
  await navigate(() => click("[data-first-run-start]"));
  await waitFor(on("plan"));
  assert.deepEqual(await evaluate(`[new URL(location.href).searchParams.get('journey'), document.body.dataset.onboardingMode, ${text("#ob-first-word")}]`),
    [journey, "first_run", "检查交货日期"]);

  const edit = async (selector: string, value: string) => {
    await evaluate(`(() => { const field = document.querySelector('${selector}'); field.focus(); getSelection().selectAllChildren(field); })()`);
    if (value) await page.command("Input.insertText", { text: value }, page.sessionId);
    else await press("Backspace");
    await press("Tab");
  };
  const title = "布展交接跟踪", message = "检查  12 个展台的交货日期";
  await click("[data-where]"); await waitFor(whereIs(workbenchTitle));
  await click("[data-where]"); await waitFor(whereIs(newProject));
  await edit("#ob-title-word", title);
  await edit("#ob-first-word", message);
  const id = await page.id();
  await untilPasses(() => {
    const pick = page.round(id).pick;
    assert.equal(pick?.personal, false);
    assert.equal(pick?.title, title);
    assert.equal(pick?.first_task, message);
  }, { timeout: 10_000 });
  const resume = async () => {
    await evaluate("sessionStorage.clear(); localStorage.removeItem('molis-work:onboarding-intro')");
    await go("/");
    await waitFor(`document.querySelector('[data-first-run]')?.innerText.includes('${title}')`);
    await navigate(() => click("[data-first-run-start]"));
    await waitFor(on("plan"));
    assert.equal(await page.id(), id);
    assert.equal(await evaluate(text("#ob-title-word")), title);
  };
  await resume();
  assert.equal(await evaluate(text("#ob-first-word")), message);
  await edit("#ob-first-word", "");
  await untilPasses(() => assert.equal(page.round(id).pick?.first_task, ""), { timeout: 10_000 });
  await resume();
  assert.equal(await evaluate(text("#ob-first-word")), "", "an empty message is a choice, not the default");
  await click("[data-action=back]"); await waitFor(on("ask"));
  await click(PICKED(uuid)); await waitFor(on("plan"));
  assert.deepEqual(await evaluate(`[${text("#ob-title-word")}, ${text("#ob-first-word")}]`), ["整理采购单", "检查交货日期"]);
});

const emptyFirstMessage = `!sessionStorage.getItem("molis-work:first-task") && document.querySelector("[data-assistant-composer] textarea")?.value === ""`;

test("118-3 skipping the field in Industry Watch leaves the first message to the person", { timeout: 120_000 }, async t => {
  const page = await openPage(t);
  if (!page) return;
  const { go, click, waitFor, evaluate, navigate, command, sessionId } = page;
  await go(NEW); await waitFor(on("ask"));
  await click(PICKED("2b7e4c91-5d38-4f0a-9c6e-71a4d0b85f23")); await waitFor(on("asking"));
  await page.view(390, 844);
  assert.equal(await evaluate(text(".ob-continue [data-slot=button-label]")), zh("workbench.arrange.talk.skip"));
  await click("[data-action=answer]"); await waitFor(on("plan"));
  await navigate(() => command("Page.reload", {}, sessionId)); await waitFor(on("plan"));
  assert.equal(await evaluate(text("#ob-first-word")), "");
  assert.ok(await evaluate("document.querySelector('#ob-first-word').getBoundingClientRect().width >= 44"));
  await click("#ob-first-word"); assert.equal(await evaluate("document.activeElement?.id"), "ob-first-word");
  await click("[data-action=adopt]"); await enter(page);
  await waitFor(emptyFirstMessage, 20_000);
  assert.equal(page.model.requests.length, 0);
});

test("118-3 a ready-made scene asks its one thing without a model, keeps the answer as it was given, and goes where it says", { timeout: 180_000 }, async t => {
  const page = await openPage(t, { model: false });
  if (!page) return;
  const { go, waitFor, evaluate, click, press, write, navigate, command, sessionId, everyWidth } = page, uuid = "5d0c2f3a-6f1b-4a55-9a0e-2f8f5a4b7c10";
  await installScene(page, { uuid, name: "看一个行业", plugins: [pages], first: "先选一个行业", place: "personal", ask: { prompt: "盯哪个行业？", options: ["人工智能", "新能源"], title: "{answer}观察", first_task: "给{answer}找三个来源" } });
  const answer = "半导体$&设备 <b>与</b>材料，" + "以及它们的上下游".repeat(40);
  /** What a new project of it would be called; the person's own space has its name already. */
  const named = async () => {
    assert.equal(await evaluate("Boolean(document.querySelector('#ob-title-word'))"), false);
    await click("[data-where]"); await waitFor(whereIs(newProject));
    const name = await evaluate(text("#ob-title-word"));
    await click("[data-where]"); await waitFor(whereIs(workbenchTitle));
    return name;
  };
  await go(NEW); await waitFor(on("ask"));
  await click(PICKED(uuid)); await waitFor(on("asking"));
  assert.deepEqual(await evaluate(`[document.querySelector('.ob-questions h2').textContent, [...document.querySelectorAll('[data-option]')].map(node => node.textContent.trim()), ${text(".ob-continue [data-slot=button-label]")}, document.querySelectorAll('.mw-steps li').length]`),
    ["盯哪个行业？", ["人工智能", "新能源"], zh("workbench.arrange.talk.skip"), 5]);
  await everyWidth("scene-asking");
  await click("[data-option='2']");
  await waitFor(`${text(".ob-continue [data-slot=button-label]")} === '提交回答'`);
  await press("Enter"); await waitFor(on("plan"));
  assert.deepEqual(await evaluate(`[${text("#ob-first-word")}, ${text("[data-where]")}, [...document.querySelectorAll('.ob-said p')].map(node => node.textContent.trim())]`),
    ["给新能源找三个来源", workbenchTitle, ["使用「看一个行业」", "新能源"]]);
  // The answer is the round's: it is there after a reload, and going back to the scenes asks again.
  await navigate(() => command("Page.reload", {}, sessionId)); await waitFor(on("plan"));
  assert.deepEqual([await evaluate(text("#ob-first-word")), await named()], ["给新能源找三个来源", "新能源观察"]);
  await click("[data-action=back]"); await waitFor(on("ask"));
  await click(PICKED(uuid)); await waitFor(on("asking"));
  await click("[data-own-open]"); await waitFor("!!document.querySelector('.ob-own')");
  await write(".ob-own", answer); await press("Enter"); await waitFor(on("plan"));
  assert.deepEqual([await named(), await evaluate(text("#ob-first-word"))], [answer + "观察", `给${answer}找三个来源`], "not a character of it is changed");
  // Left alone, the scene keeps its own words.
  await click("[data-action=back]"); await waitFor(on("ask"));
  await click(PICKED(uuid)); await waitFor(on("asking")); await press("Enter"); await waitFor(on("plan"));
  assert.deepEqual([await named(), await evaluate(text("#ob-first-word"))], ["看一个行业", "先选一个行业"]);
  assert.equal(page.model.requests.length, 0);

  // It goes into the person's own space, and is not offered there again; a new project can still have it.
  await press("Enter"); await enter(page);
  assert.equal(await evaluate("location.pathname"), `/projects/${PERSONAL_SPACE_PROJECT_ID}/`);
  const offered = "[...document.querySelectorAll('[data-pack]')].map(node => node.dataset.pack)";
  await go(`${NEW}&project=${PERSONAL_SPACE_PROJECT_ID}`); await waitFor(on("ask"));
  const here = await evaluate<string[]>(offered);
  assert.ok(here.length > 0 && !here.includes(uuid));
  await go(NEW); await waitFor(on("ask"));
  assert.ok((await evaluate<string[]>(offered)).includes(uuid));
});

const PLAN_WORDS = "document.querySelector('.ob-plan').textContent", CHOOSE = ".ob-plan [data-code-folder]";
const defaultCodeFolder = `${PLAN_WORDS}.includes(${JSON.stringify(zh("workbench.arrange.plan.code-folder", { folder: zh("workbench.arrange.talk.folder-pick") }))})`;
/** Where the project's work goes by default, as its settings say. */
const defaultFolder = async ({ evaluate, web }: JourneyPage) => {
  const at = (await evaluate<string>("location.pathname")).split("/")[2]!;
  return (await web.get<{ directories: { default: boolean; canonical_path: string }[] }>(`/projects/${at}/api/project-settings/directories`)).directories.find(one => one.default)!.canonical_path;
};

/** The box is the one of the page the person lands on: the Assistant's, there until that page is up, does not count, and has no copy. */
const inTakersBox = (words: string) => `!sessionStorage.getItem('molis-work:first-task') && !Object.entries(localStorage).some(([key, value]) => key.includes('new-drafts') && value.includes(${JSON.stringify(words)})) && document.querySelector('[data-assistant-island]')?.dataset.receiver === 'page' && document.querySelector('[data-assistant-composer] textarea').value === ${JSON.stringify(words)}`;

test("118-3 the code of a scene goes in the default folder, or in the person's own once they choose it in the plan: any folder, read by nobody, and the work starts in it", { timeout: 180_000 }, async t => {
  const page = await openPage(t, { model: false });
  if (!page) return;
  const { go, waitFor, evaluate, click, press, everyWidth, chooses } = page, uuid = "6e1d3f4b-7a2c-4b66-8b1f-3a9a6b5c8d21";
  await installScene(page, { uuid, name: "写程序", plugins: [builtinPluginUuid("coding"), todo], first: "读一遍代码" });
  await go(NEW); await waitFor(on("ask"));
  await click(PICKED(uuid)); await waitFor(on("plan"));
  assert.deepEqual(await evaluate(`[${text("#ob-first-word")}, ${defaultCodeFolder}, ${text("[data-where]")}]`), ["读一遍代码", true, newProject]);
  await everyWidth("scene-no-folder");

  await click(CHOOSE); await waitFor(on("plan"));
  assert.equal(await evaluate(defaultCodeFolder), true, "the window was closed");
  const dir = await mkdtemp(join(tmpdir(), "molis-scene-code-")), folder = join(dir, "放映站"); t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(folder); await writeFile(join(folder, "index.html"), "<h1>放映站</h1>\n");
  chooses(folder);
  await click(CHOOSE); await waitFor(`${on("plan")} && ${PLAN_WORDS}.includes('放映站')`);
  assert.deepEqual(await evaluate(`[${text("#ob-first-word")}, ${defaultCodeFolder}, ${text("[data-take-next]")}]`), ["读一遍代码", false, "用 Coding 打开"]);
  await everyWidth("scene-folder");
  // Out of the plan, the plugin takes no folder; back in it, it does.
  const coding = `[data-part="${builtinPluginUuid("coding")}"]`;
  await click("#ob-what-button"); await click(coding); await waitFor(`!${PLAN_WORDS}.includes('放映站')`);
  await click(coding); await waitFor(`${PLAN_WORDS}.includes('放映站')`);
  await press("Escape"); await waitFor("!document.querySelector('#ob-what').matches(':popover-open')");
  await evaluate("document.querySelector('[data-action=adopt]').click()"); await enter(page);
  assert.equal(await defaultFolder(page), await realpath(folder));
  await waitFor(inTakersBox("读一遍代码"), 20_000);
});

test("118-3 in the personal space the person's own folder takes the place of its default one, and the plan says so before the yes", { timeout: 120_000 }, async t => {
  const page = await openPage(t, { model: false });
  if (!page) return;
  const { go, waitFor, evaluate, click, chooses, navigate, command, sessionId } = page, uuid = "6e1d3f4b-7a2c-4b66-8b1f-3a9a6b5c8d21";
  await installScene(page, { uuid, name: "写程序", plugins: [builtinPluginUuid("coding")], first: "读一遍代码" });
  const dir = await mkdtemp(join(tmpdir(), "molis-own-space-")); t.after(() => rm(dir, { recursive: true, force: true }));
  chooses(dir);
  await go(NEW); await waitFor(on("ask")); await click(PICKED(uuid)); await waitFor(on("plan"));
  await click(CHOOSE); await waitFor(`${on("plan")} && !!document.querySelector('[data-take-next]')`);
  const said = `${PLAN_WORDS}.includes(${JSON.stringify(zh("workbench.arrange.plan.folder-personal"))})`;
  assert.equal(await evaluate(said), false);
  await click("[data-where]"); await waitFor(`${on("plan")} && ${said}`);
  await evaluate("document.querySelector('[data-action=adopt]').click()"); await waitFor(`${on("adopting")} && !!document.querySelector('[data-action=land]')`, 20_000);
  // Loaded again instead of going on with the button: it goes to the same place, and the first task is there once.
  await navigate(() => command("Page.reload", {}, sessionId));
  // The page loaded again goes on by itself, so it may be replaced while it is being read.
  const arrived = () => evaluate<boolean>("location.pathname.startsWith('/projects/')").catch(error => { if (pressReadLost(error)) return false; throw error; });
  for (const until = Date.now() + 20_000; !await arrived();) { assert.ok(Date.now() < until, "it stayed on the setup page"); await new Promise(resolve => setTimeout(resolve, 25)); }
  await waitFor(inTakersBox("读一遍代码"), 20_000);
  assert.equal(await defaultFolder(page), await realpath(dir));
});

test("118-3 a plan of the Assistant's own choice takes a code folder too, stays as it is, and has its first task with one or without", { timeout: 180_000 }, async t => {
  const page = await openPage(t, { round: inOrder([propose({ understanding: "写一个只在本机用的小工具", title: "小工具", plugins: [builtinPluginUuid("coding"), todo], first_task: "先读一遍，再搭好目录" })]) });
  if (!page) return;
  const { go, waitFor, evaluate, write, press, click, everyWidth, model, chooses } = page;
  await go(NEW); await waitFor(on("ask"));
  await write("#ob-wish", "写个小工具，别放 Git"); await press("Enter");
  await waitFor(on("plan"), 20_000);
  assert.deepEqual(await evaluate(`[${text("#ob-first-word")}, ${defaultCodeFolder}]`), ["先读一遍，再搭好目录", true]);
  await everyWidth("own-plan-no-folder");
  const dir = await mkdtemp(join(tmpdir(), "molis-own-plan-")), folder = join(dir, "小工具"), asked = model.bodies.length; t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(folder); chooses(folder);
  await click(CHOOSE); await waitFor(`${on("plan")} && !!document.querySelector('[data-take-next]')`);
  assert.deepEqual([await evaluate(`[${text("#ob-title-word")}, ${text("#ob-first-word")}, ${text("[data-take-next]")}]`), model.bodies.length], [["小工具", "先读一遍，再搭好目录", "用 Coding 打开"], asked], "the same plan, and nothing is asked of the model again");
  await everyWidth("own-plan-folder");
  await evaluate("document.querySelector('[data-action=adopt]').click()"); await enter(page);
  assert.equal(await defaultFolder(page), await realpath(folder));
  await waitFor(inTakersBox("先读一遍，再搭好目录"), 20_000);
});

test("118-3 a question of the Assistant's left open is not asked any more once the person went on with a ready-made scene", { timeout: 120_000 }, async t => {
  const page = await openPage(t, { round: inOrder([QUESTIONS]) });
  if (!page) return;
  const { go, waitFor, evaluate, click, write, press, web } = page;
  await go(NEW); await waitFor(on("ask"));
  await write("#ob-wish", WISH); await press("Enter"); await waitFor(on("asking"), 20_000);
  const work = page.round(await page.id()).arrangement!.work_id!, state = async () => (await web.get<{ work: { state: string } }>(`/api/assistant/works/${work}`)).work.state;
  assert.equal(await state(), "waiting-input");
  await click("[data-action=back]"); await waitFor(on("ask"));
  await click(PICKED("4c8f1a27-93be-4d65-8a10-6e2b7f50c9d4")); await waitFor(on("plan"));
  await evaluate("document.querySelector('[data-action=adopt]').click()"); await waitFor(`${on("adopting")} && !!document.querySelector('[data-action=land]')`, 20_000);
  assert.notEqual(await state(), "waiting-input");
});

test("118-3 the coding scene is all set without a folder and without an account, and does not call either a failure", { timeout: 120_000 }, async t => {
  const page = await openPage(t, { model: false });
  if (!page) return;
  const { go, waitFor, evaluate, click, press, everyWidth } = page;
  await go(NEW); await waitFor(on("ask"));
  await click(PICKED("4c8f1a27-93be-4d65-8a10-6e2b7f50c9d4")); await waitFor(on("plan"));
  const firstTask = await evaluate<string>(text("#ob-first-word"));
  const scene = JSON.parse(await readFile(new URL("../plugins/content/coding-project/locales/zh.json", import.meta.url), "utf8")) as { messages: Record<string, string> };
  assert.ok(firstTask.trim());
  assert.equal(firstTask, scene.messages["coding-project.task.input"], "the chosen scene supplies the first instruction");
  await press("Enter"); await waitFor(`${on("adopting")} && !!document.querySelector('[data-action=land]')`, 20_000);
  assert.deepEqual(await evaluate(`[${text("#ob-title")}, ${text(".ob-sub")}, ${text(".ob-continue [data-slot=button-label]")}, !!document.querySelector('.ob-ticks [data-state=failed], .cx-error')]`),
    ["工作台设置完成", "首条消息会填入输入框，确认后再发送。", "打开工作台", false]);
  await everyWidth("scene-coding-ready");
  await enter(page);
  await waitFor(`!sessionStorage.getItem('molis-work:first-task') && document.querySelector('[data-assistant-composer] textarea')?.value === ${JSON.stringify(firstTask)}`, 20_000);
  assert.match(await evaluate<string>("location.pathname"), /^\/projects\/project-/u);
  const send = await sendBarrier(page, [{ urlPattern: "*/api/assistant/send", requestStage: "Request" }]);
  try {
    await click("[data-assistant-composer] [data-composer-send]");
    const request = await send.next(), body = JSON.parse(request.request.postData!);
    assert.deepEqual([body.text, body.materials], [firstTask, []], "the chosen setup is already in place");
    await send.drop(request);
  } finally { await send.close(); }
});

test("118-2 every step can be passed over: a new project starts empty, one the person has is left as it is, and the first run is kept for later", { timeout: 120_000 }, async t => {
  const page = await openPage(t, { mode: true });
  if (!page) return;
  const { go, waitFor, evaluate, click, navigate, write } = page;
  await go(`${NEW}&name=${encodeURIComponent(LONG_NAME)}`); await waitFor(on("ask"));
  assert.deepEqual(await evaluate(skipLabels), ["跳过，创建空项目", "跳过，创建空项目"]);
  await page.view(390);
  assert.deepEqual(await evaluate(skipLabels), ["创建空项目", "跳过，创建空项目"]);
  await navigate(() => click("#cx-skip"));
  const [made] = (await page.projects()).filter(project => project.name === LONG_NAME);
  assert.equal(await evaluate("location.pathname"), `/projects/${made!.id}/`, "named as it was asked for in the project list");
  await waitFor("document.querySelector('[data-home-start=scene]')?.checkVisibility()", 20_000);
  await navigate(() => click("[data-home-start=scene]"));
  await waitFor(on("ask"));
  assert.ok((await evaluate<string>(text("#ob-title"))).includes(LONG_NAME));
  await page.view(390);
  assert.deepEqual(await evaluate(skipLabels), ["跳过", "跳过，返回项目"]);
  await page.everyWidth("ask-long-name");
  const before = (await page.projects()).length;
  await navigate(() => click("#cx-skip"));
  assert.deepEqual([await evaluate("location.pathname"), (await page.projects()).length], [`/projects/${made!.id}/`, before]);

  await evaluate("localStorage.setItem('molis-work:onboarding-intro', 'done')");
  await go("/onboarding"); await waitFor(on("ask"));
  if (await evaluate("document.body.dataset.onboardingMode") !== "first_run") return;
  await write("#ob-wish", WISH); await waitSaved(page, WISH);
  await navigate(() => click("#cx-skip"));
  assert.equal(await evaluate("location.pathname"), `/projects/${PERSONAL_SPACE_PROJECT_ID}/`);
});

test("118-2 a project is tidied from its menu: how it is now, one list of changes, and one undo", { timeout: 180_000 }, async t => {
  let tidying = false;
  const event = inOrder([EVENT]), tidy = inOrder([propose({ understanding: "放映结束了，收个尾", put_away: [dataset], roles: [{ title: "复盘", instructions: "写复盘。" }], first_task: "写一份复盘" })]);
  const page = await openPage(t, { round: messages => (tidying ? tidy : event)(messages) });
  if (!page) return;
  const { go, waitFor, evaluate, click, press, write, navigate, everyWidth } = page;
  await go(NEW); await waitFor(on("ask")); await write("#ob-wish", WISH); await press("Enter");
  await waitFor(on("plan"), 20_000); await press("Enter"); await enter(page);
  tidying = true;
  await waitFor("!!document.querySelector('a[href*=tidy]')", 20_000);
  await navigate(() => evaluate("location.assign(document.querySelector('a[href*=tidy]').href)"));
  await waitFor(`${on("tidy")} && document.querySelectorAll('.ob-side .ob-chip').length >= 3`, 20_000);
  await everyWidth("tidy");
  await click("[data-wish]");
  await waitFor(on("plan"), 20_000);
  assert.deepEqual(await evaluate("[document.querySelectorAll('.is-gone').length, document.querySelectorAll('.is-new').length]"), [1, 1]);
  await click(`[data-part="away-${dataset}"]`); await waitFor("document.querySelectorAll('.is-gone').length === 0");
  await click(`[data-part="away-${dataset}"]`); await waitFor("document.querySelectorAll('.is-gone').length === 1");
  await everyWidth("tidy-plan");
  const now = "(async () => { const at = new URLSearchParams(location.search); const space = await molisWorkRequest('/api/onboarding/context/' + at.get('journey') + '/space?project=' + at.get('project')); return [space.plugins.map(plugin => plugin.plugin_uuid).sort(), space.roles]; })()";
  const was = await evaluate<[string[], string[]]>(now);
  await click("[data-action=adopt]");
  await waitFor("!!document.querySelector('[data-action=undo-tidy]')", 20_000);
  assert.deepEqual(await evaluate(now), [was[0].filter(plugin => plugin !== dataset), [...was[1], "复盘"]]);
  await click("[data-action=undo-tidy]");
  await waitFor(on("undone"), 20_000);
  assert.deepEqual(await evaluate(now), was, "the project is as it was");
});

test("118-2 when the model does not answer, the sentence is kept and there is always another way on", { timeout: 90_000 }, async t => {
  const page = await openPage(t, { round: () => undefined });
  if (!page) return;
  const { go, waitFor, evaluate, click, press, write, everyWidth } = page;
  page.model.revoke();
  await go(NEW); await waitFor(on("ask")); await write("#ob-wish", WISH); await press("Enter");
  await waitFor(on("failed"), 40_000);
  assert.ok(await evaluate(`${text(".ob-said p")} === ${JSON.stringify(WISH)} && !!document.querySelector('[data-action=again]')`));
  await everyWidth("failed");
  await click("[data-action=to-packs]");
  await waitFor(on("ask"));
  assert.equal(await evaluate("document.querySelector('#ob-wish').value"), WISH);
});

test("connecting mail in the first run comes back to the first run", { timeout: 90_000 }, async t => {
  const page = await openPage(t);
  if (!page) return;
  const { go, evaluate, waitFor, click, navigate, command, sessionId } = page;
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
  await go("/onboarding"); await waitFor(on("ask"));
  await openSources(page);
  await navigate(() => click("[data-bring=mail]"));
  await waitFor(`${on("ask")} && !!document.querySelector('.cx-error')?.textContent.trim()`);
  assert.deepEqual(await evaluate("[document.body.dataset.onboardingMode, document.querySelectorAll('.mw-steps li').length]"), ["first_run", 8]);

  const id = page.seed(journey => {
    journey.oauth_status = "connected";
    journey.sources = [{ kind: "mail", selected: true, service_id: "gmail", connection_id: "office", days: 30 }];
  });
  const back = `${NEW}&journey=${id}&oauth=connected`;
  await go(back); await waitFor(`${on("ask")} && !!document.querySelector('[data-remove=mail]')`);
  await click("[data-remove=mail]");
  await waitFor(`${on("ask")} && !document.querySelector('[data-remove=mail]')`);
  await go(back); await waitFor(on("ask"));
  assert.equal(await evaluate("!!document.querySelector('[data-remove=mail]')"), false);
  assert.equal(page.round(id).sources.find(source => source.kind === "mail")?.selected, false);
});

test("files whose originals are gone are asked for again, and nothing else is lost", { timeout: 60_000 }, async t => {
  const page = await openPage(t);
  if (!page) return;
  const id = page.seed(journey => { journey.wish = WISH; journey.sources = [{ kind: "directory", selected: true, metadata: { files: [{ path: "资料/笔记.md", size: 8, modified_ms: 1, identity: "upload" }], skipped: 0, truncated: false } }]; });
  await page.go(`${NEW}&journey=${id}`);
  await page.waitFor(`${on("ask")} && !!document.querySelector('.cx-error')?.textContent.trim()`);
  assert.deepEqual(await page.evaluate("[document.querySelector('#ob-wish').value, document.querySelectorAll('.ob-chip').length]"), [WISH, 0]);
});

test("118-2 a reload while a space is being set up goes on with it: one project, with what the person changed", { timeout: 120_000 }, async t => {
  const page = await openPage(t, { model: false });
  if (!page) return;
  const { go, waitFor, evaluate, click, press, navigate, command, sessionId } = page;
  await go(NEW); await waitFor(on("ask"));
  await click("[data-pack]");
  await waitFor(on("plan"));
  for (const [selector, words] of [["#ob-title-word", "刷新也不丢"], ["#ob-first-word", "先写入场指引"]] as const) {
    await evaluate(`(() => { const node = document.querySelector('${selector}'); node.focus(); getSelection().selectAllChildren(node); })()`);
    await command("Input.insertText", { text: words }, sessionId);
    await press("Enter");
  }
  // The project is made; the answer about what goes in it never arrives.
  await evaluate("(() => { const send = window.fetch; window.fetch = (at, ...rest) => /projects\\/.*blueprints\\/apply/.test(String(at?.url ?? at)) ? (window.held = true, new Promise(() => {})) : send(at, ...rest); })()");
  await waitFor("document.querySelector('.ob-mini-name').textContent === '刷新也不丢'");
  await press("Enter");
  await waitFor("window.held === true", 20_000);
  await navigate(() => command("Page.reload", {}, sessionId));
  await enter(page);
  await waitFor("[...document.querySelectorAll('textarea')].some(field => field.value === '先写入场指引')", 20_000);
  assert.equal((await page.projects()).filter(project => project.name === "刷新也不丢").length, 1);
});

test("retrying an empty project opens it without the suggested first message", { timeout: 60_000 }, async t => {
  const page = await openPage(t);
  if (!page) return;
  const id = page.seed(journey => {
    journey.phase = "failed";
    journey.arrangement = { target: "new_project", wish: WISH, proposal: { source: { kind: "draft", draft_id: "d", revision: 1 },
      title: "河岸放映会", understanding: "周五晚放映", first_task: "订场地", plugins: [], put_away: [], unknown_plugins: [], gaps: [] } };
    journey.adoption = { title: "接着放", body: "", blank: true, keep: [] };
    journey.failure = { code: "onboarding.context.disk_full", text_key: "common.error.unavailable" };
  });
  await page.go(`${NEW}&journey=${id}`);
  await page.waitFor(on("adopting"));
  assert.equal(await page.evaluate(text("#ob-title")), "保存未完成，请重试。");
  await page.everyWidth("stopped");
  await page.navigate(() => page.press("Enter"));
  const made = (await page.projects()).filter(project => project.name === "接着放");
  assert.equal(made.length, 1);
  assert.equal(await page.evaluate("location.pathname"), `/projects/${made[0]!.id}/`);
  await page.waitFor(emptyFirstMessage, 20_000);
});

test("118-2 writing is never interrupted: the field stays the same one through an input method, an answer and what is drawn around it", { timeout: 90_000 }, async t => {
  const page = await openPage(t, { round: inOrder([QUESTIONS, EVENT]) });
  if (!page) return;
  const { go, waitFor, evaluate, click, press, write, command, sessionId } = page;
  const compose = (text: string) => command("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length }, sessionId);
  await go(NEW); await waitFor(on("ask"));
  await evaluate("(() => { const field = window.field = document.querySelector('#ob-wish'); field.focus(); window.ends = 0; field.addEventListener('compositionend', () => window.ends++); })()");
  for (const text of ["f", "fang", "fang'ying"]) await compose(text);
  assert.deepEqual(await evaluate("[window.ends, window.field.isConnected, document.activeElement === window.field, window.field.value, document.querySelector('.ob-continue').disabled]"), [0, true, true, "fang'ying", false]);
  await command("Input.insertText", { text: "放映" }, sessionId);
  await compose("hui"); await command("Input.insertText", { text: "会" }, sessionId);
  assert.equal(await evaluate("window.field.value"), "放映会");
  // The Enter that confirms a candidate in WebKit comes with no composition under way, and sends nothing.
  await evaluate("window.field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true }))");
  assert.equal(await evaluate(on("ask")), true);
  await press("Enter");
  await waitFor(on("asking"), 20_000);
  await click("[data-own-open]"); await waitFor("!!document.querySelector('.ob-own')");
  await evaluate("window.field = document.querySelector('.ob-own')");
  await write(".ob-own", "十二月"); await compose("mo");
  assert.deepEqual(await evaluate("[window.field.isConnected, document.activeElement === window.field, window.field.value]"), [true, true, "十二月mo"]);
});

test("118-2 losing both project creation and final adoption replies still opens just the original project", { timeout: 90_000 }, async t => {
  const page = await openPage(t, { model: false });
  if (!page) return;
  const { go, waitFor, evaluate, click } = page;
  await go(NEW); await waitFor(on("ask"));
  await click("[data-pack]"); await waitFor(on("plan"));
  const id = await page.id(), before = await page.projects();
  // Let the Host finish the real request, then lose its reply before the page can read it.
  await evaluate(`(() => {
    const send = window.fetch;
    let lose = "/api/blueprints/apply";
    window.fetch = async (at, ...rest) => {
      const reply = await send(at, ...rest);
      if (reply.ok && new URL(reply.url).pathname.endsWith(lose)) {
        if (lose === "/adopt") window.fetch = send; else lose = "/adopt";
        await reply.arrayBuffer();
        throw new TypeError("lost response");
      }
      return reply;
    };
  })()`);
  const applyAndWaitForRetry = async () => {
    await click("[data-action=adopt]");
    await waitFor(`${on("adopting")} && !!document.querySelector('[data-action=adopt]:enabled')`, 20_000);
  };
  await applyAndWaitForRetry();
  assert.equal(await evaluate("!!document.querySelector('.ob-ticks [data-state=failed], .cx-error')"), false, "no failed steps or conflicting refresh instruction before setup");
  const created = await page.projects();
  assert.equal(created.length, before.length + 1);
  await applyAndWaitForRetry();
  const completed = page.round(id);
  assert.equal(completed.phase, "complete");
  assert.ok(created.some(project => project.id === completed.project_id));
  await click("[data-action=adopt]");
  await enter(page);
  assert.equal(await evaluate("location.pathname"), `/projects/${completed.project_id}/`);
  assert.deepEqual(await page.projects(), created);
});

test("118-2 a scene that stops part way keeps its project and goes on in it; whoever does not wait still lands there", { timeout: 120_000 }, async t => {
  const page = await openPage(t, { model: false });
  if (!page) return;
  const { go, waitFor, evaluate, click, press, navigate } = page;
  const named = async (name: string) => { await evaluate("(() => { const node = document.querySelector('#ob-title-word'); node.focus(); getSelection().selectAllChildren(node); })()"); await page.command("Input.insertText", { text: name }, page.sessionId); await press("Enter"); };
  const plan = async (name: string, hold: string) => {
    await go(NEW); await waitFor(on("ask")); await click("[data-pack]"); await waitFor(on("plan")); await named(name);
    await evaluate(`(() => { const send = window.fetch; let once = true; window.fetch = (at, ...rest) => once && /projects\\/.*blueprints\\/apply/.test(String(at?.url ?? at)) ? (once = false, ${hold}) : send(at, ...rest); })()`);
    await press("Enter");
  };
  const made = async (name: string) => (await page.projects()).filter(project => project.name === name);
  await plan("停了再接", "Promise.reject(new TypeError('lost'))");
  await waitFor(`${text("#ob-title")} === '设置已中断'`, 20_000);
  assert.equal((await made("停了再接")).length, 1);
  await page.view(390);
  assert.deepEqual(await evaluate(skipLabels), ["打开工作台", "打开工作台"]);
  await page.everyWidth("part-way");
  await press("Enter"); await enter(page);
  assert.equal((await made("停了再接")).length, 1, "the same project, set up the rest of the way");
  assert.equal(await evaluate("location.pathname"), `/projects/${(await made("停了再接"))[0]!.id}/`);

  await plan("不等了", "new Promise(go => { window.release = () => go(send(at, ...rest)); })");
  await waitFor("typeof window.release === 'function'", 20_000);
  await page.view(390);
  assert.deepEqual(await evaluate(skipLabels), ["跳过等待", "跳过等待"]);
  await click("#cx-skip");
  await waitFor(`${text(".ob-sub")} === '资料导入后将自动打开工作台。' && document.querySelector('#cx-skip').hidden`);
  await navigate(() => evaluate("window.release()"));
  assert.equal(await evaluate("location.pathname"), `/projects/${(await made("不等了"))[0]!.id}/`);
});

test("118-2 what a model says at length still reads: a paragraph over the questions, and a plan that keeps its words inside", { timeout: 90_000 }, async t => {
  const why = "你提到要筹备周六的河岸放映会，我想把它做成一个轻量的活动筹备空间：用待办和日历管任务与时间，用文档整理放映方案；是否公开、筹备到哪一步会决定要不要加报名、风险跟踪，以及第一件事从哪儿开始。";
  const first_task = "帮我把周六河岸放映会的筹备清单列出来：场地、片单、放映设备与电源、保暖防雨备用方案、人员分工和当天流程，并标出这周内要敲定的事。";
  const page = await openPage(t, { round: inOrder([{ ...QUESTIONS, input: { ...QUESTIONS.input, why } }, propose({ title: "周六河岸放映会", plugins: [pages, todo, dataset], first_task, roles: [{ title: "放映会统筹", instructions: "盯进度。" }],
    gaps: ["没有预算记账或费用分摊工具；如果有设备租赁、采购或分摊费用，只能把金额和付款事项记成待办。"] })]) });
  if (!page) return;
  const { go, waitFor, write, press, evaluate, everyWidth } = page;
  await go(NEW); await waitFor(on("ask")); await write("#ob-wish", WISH); await press("Enter");
  await waitFor(on("asking"), 20_000);
  assert.deepEqual(await evaluate(`[${text("#ob-title")}, ${text(".ob-sub")}]`), ["请补充以下 2 项信息", why]);
  await everyWidth("asking-long");
  await press("Enter"); await waitFor(on("plan"), 20_000);
  assert.equal(await evaluate(text("#ob-first-word")), first_task);
  await everyWidth("plan-long");
});

test("the page says it cannot open and tries again in place", { timeout: 60_000 }, async t => {
  const page = await openPage(t);
  if (!page) return;
  await page.go(`${NEW}&journey=${randomUUID()}`);
  await page.waitFor(on("error"));
  await page.everyWidth("error");
  await page.view(390);
  assert.deepEqual(await page.evaluate(skipLabels), ["跳过", "跳过，直接进入工作台"]);
  const before = (await page.projects()).length;
  await page.navigate(() => page.click("#cx-skip"));
  assert.deepEqual([await page.evaluate("location.pathname"), (await page.projects()).length], [`/projects/${PERSONAL_SPACE_PROJECT_ID}/`, before]);
});

test("RAC-2251 the name of a new project keeps a long paste of two-unit characters whole", { timeout: 60_000 }, async t => {
  const page = await openPage(t);
  if (!page) return;
  const { go, waitFor, evaluate, click, press } = page, wide = "🟢".repeat(150);
  await go(NEW); await waitFor(on("ask")); await click("[data-pack]"); await waitFor(on("plan"));
  await evaluate("(() => { const node = document.querySelector('#ob-title-word'); node.focus(); getSelection().selectAllChildren(node); })()");
  await page.command("Input.insertText", { text: wide }, page.sessionId);
  await press("Enter");
  assert.equal(await evaluate("document.querySelector('#ob-title-word').textContent"), wide);
  // A name that runs over several lines of the sentence: the box around it holds the words that follow it on its last line.
  await page.everyWidth("plan-long-name", ({ kind, a, b }) => kind === "overlap" && !!a?.startsWith("span#ob-title-word") && !!b?.startsWith("button.ob-token"));
});

test("118-4 a project is kept as a setup where it stands, put in order in the list, and a new project starts from it with the same panes", { timeout: 240_000 }, async t => {
  const page = await openPage(t);
  if (!page) return;
  const { go, waitFor, evaluate, click, press, write, web, command, sessionId, navigate } = page;
  const project = await createProject(web, "河岸放映会"), home = `/projects/${project.project_id}/`;
  for (const id of [pages, dataset]) await addProjectPlugin(web, project.project_id, id);
  const kept = () => evaluate<string[]>("fetch('/api/blueprints/library').then(answer => answer.json()).then(({ packs }) => packs.filter(pack => pack.source.kind === 'saved').map(pack => pack.title.literal))");
  const back = "!document.querySelector('.su-save') && !document.querySelector('.app').hasAttribute('data-setup-save') && !document.querySelector('.app > .immersive-workspace').inert";
  const look = async () => { await go(home + "?save-setup"); await waitFor("!!document.querySelector('.su-save [data-setup-tick]') && document.activeElement?.id === 'su-save-name'", 20_000); };

  // Two panes, so there is something to come back to.
  await go(home);
  await waitFor(`!!document.querySelector('.plugin-rail-item[data-plugin-id="${pages}"]')`);
  await evaluate(`document.querySelector('.plugin-rail-item[data-plugin-id="${pages}"]').click()`);
  await evaluate(`document.querySelector('[data-rail-beside="${dataset}"]').click()`);
  await waitFor("document.querySelectorAll('[data-tab-pane]').length === 2");

  await look();
  assert.equal(await evaluate("document.querySelector('.app > .immersive-workspace').inert"), true, "the work stands back until this is decided");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-tab-pane]')].map(pane => pane.dataset.setupShown)"), ["文档", "数据表"], "and is named as it stood, not as a project just entered");
  await press("Escape");
  // Opened again before the workbench is back in its place: the last leave is over at once and puts nothing back under this one.
  assert.deepEqual(await evaluate("document.querySelector('[data-setup-save-open]').click(), new Promise(done => setTimeout(() => done([document.querySelectorAll('.su-save').length, document.querySelector('.app').dataset.setupSave]), 100))"), [1, "open"]);
  await waitFor("!!document.querySelector('.su-save [data-setup-tick]')", 20_000);
  await press("Escape");
  await waitFor(back);

  // Whoever leaves while it is still being kept is back at work, and it is kept all the same.
  // Watched from before the page is there: a page just opened can still send one unseen.
  const held: string[] = [], stop = page.on("Fetch.requestPaused", ({ requestId }) => { held.push(requestId as string); });
  await command("Fetch.enable", { patterns: [{ urlPattern: "*/api/blueprints/save" }] }, sessionId);
  await look();
  await evaluate("document.querySelector('#su-save-name').select()"); await write("#su-save-name", "放映活动");
  await press("Enter");
  for (const end = Date.now() + 10_000; !held.length; await new Promise(done => setTimeout(done, 25))) assert.ok(Date.now() < end, "the setup was sent");
  await press("Escape"); await waitFor(back);
  await command("Fetch.continueRequest", { requestId: held[0] }, sessionId); await command("Fetch.disable", {}, sessionId); stop();
  await waitFor("[...document.querySelectorAll('button')].some(button => button.checkVisibility() && button.textContent.trim() === '撤销')");
  await waitFor(back);
  assert.deepEqual(await kept(), ["放映活动"]);

  // In the list a name is changed where it stands, and the very next press is not lost to it.
  await go(NEW); await waitFor(on("ask"));
  assert.equal(await evaluate(text(".su-pick strong")), "放映活动");
  await page.everyWidth("setup-pick");
  await click("#su-sort"); await waitFor("!!document.querySelector('[data-setup-name]')");
  await page.everyWidth("setup-sort");
  await evaluate("document.querySelector('[data-setup-name]').select()"); await write("[data-setup-name]", "放映活动 二");
  await click("[data-setup-copy]");
  for (const end = Date.now() + 10_000; (await kept()).length < 2; await new Promise(done => setTimeout(done, 50))) assert.ok(Date.now() < end, "the copy was made");
  assert.ok((await kept()).every(name => name.startsWith("放映活动 二")), JSON.stringify(await kept()));
  await click("#su-sort"); await waitFor("document.querySelectorAll('.su-pick').length > 2 && !document.querySelector('[data-setup-name]')");

  await evaluate("[...document.querySelectorAll('.su-pick')].find(one => one.querySelector('strong').textContent === '放映活动 二').click()");
  await waitFor(on("plan"), 20_000);
  assert.equal(await evaluate("!document.querySelector('#ob-first-word')"), true, "it brought no first task, so none is made up");
  await press("Enter");
  await waitFor("!!document.querySelector('[data-action=land]')", 20_000);
  assert.deepEqual(await evaluate(`[${text("#ob-title")}, ${text(".ob-sub")} ?? "", ${text(".ob-continue [data-slot=button-label]")}]`),
    ["工作台设置完成", "", "打开工作台"], "no message is promised when the template has no draft");
  await enter(page);
  await waitFor("document.querySelectorAll('[data-tab-pane]').length === 2", 20_000);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-tab-pane]')].map(pane => [...pane.querySelectorAll('.tab-item-name')].map(name => name.textContent.trim()).at(-1))"), ["文档", "数据表"]);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-tab-pane]')].map(pane => pane.querySelector('.tab-item-trigger[aria-selected=\"true\"]')?.textContent.trim())"), ["文档", "数据表"], "and shows them");
  await navigate(() => evaluate("setTimeout(() => location.reload())"));
  await waitFor("document.querySelectorAll('[data-tab-pane]').length === 2", 20_000);
});

test("in English every step lays out cleanly too: longer words, the same room", { timeout: 120_000 }, async t => {
  const page = await openPage(t, { round: inOrder([QUESTIONS, EVENT]) });
  if (!page) return;
  await page.command("Network.enable", {}, page.sessionId);
  await page.command("Network.setCookie", { name: "molis_work_locale", value: "en", url: page.origin }, page.sessionId);
  await page.go(NEW); await page.waitFor(on("ask")); await page.everyWidth("english-ask");
  await toPlan(page); await page.everyWidth("english-plan");
});

test("the update page says what is new, offers one way on, and goes on to the chooser", { timeout: 60_000 }, async t => {
  const page = await openPage(t, { mode: true });
  if (!page) return;
  const { go, evaluate, waitFor, click, navigate, origin } = page;
  writeWebTestInstallation(page.homeDirectory, "0.8.2");
  const status = async () => {
    const data = await (await fetch(origin + "/api/onboarding/status")).json() as { current_version: string | null; state: { last_seen_app_version: string | null }; update_required: boolean };
    return [data.current_version, data.state.last_seen_app_version, data.update_required];
  };
  assert.deepEqual(await status(), ["0.8.2", null, true]);
  await go("/onboarding?mode=update");
  await waitFor("document.querySelector('.arrival')?.dataset.screen === 'update'");
  assert.match(await evaluate<string>("document.querySelector('#onboarding-update-title').textContent"), /Molis Work 已更新/);
  assert.equal(await evaluate("document.querySelectorAll('.ob-update-list li').length"), 2);
  await page.everyWidth("update");
  await navigate(() => click("[data-onboarding-dismiss=update]"));
  assert.equal(await evaluate("location.pathname"), "/");
  assert.deepEqual(await status(), ["0.8.2", "0.8.2", false]);
});
