import type { ProjectLine } from "@molis-ai/molis-work-contracts/services/project-line";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { MolisWorkProjectCatalog } from "@molis-ai/molis-work-app-local-host";
import { ProjectService } from "@molis-ai/molis-work-module-projects";
import { addProjectPlugin, createProject, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PROJECT_ARRIVAL_RELATIVE_PATH } from "../apps/local-host/dist/project-arrival.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pageText } from "./fixtures/page-text.js";
import { aimAt } from "./fixtures/assistant-send-journey.js";
import { selectMatter } from "./fixtures/workbench-bar.js";

const chrome = sharedGoalChrome();
import { assertLayoutClean } from "./fixtures/layout-audit.js";
import { markNativeWindow, NATIVE_WINDOW_MARK } from "./fixtures/native-window.js";

/** The width sweeps treat windows from 760px up as the desktop app's window (what `desktop=1` used to say); the mark cannot be removed from a session, so it is applied per page by width. */
const markWideWindowNative = (command: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<unknown>, sessionId: string) =>
  command("Page.addScriptToEvaluateOnNewDocument", { source: `if (innerWidth >= 760) {${NATIVE_WINDOW_MARK}}` }, sessionId);
import { openCogniaStore } from "./fixtures/plugin-home-stores.js";

test("native navigation keeps the window buttons on the same center line as each page's controls", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, origin, projectId, navigate, setViewport, evaluate } = browser;
  await markNativeWindow(command, sessionId);
  for (const [path, controls] of [
    ["/", [".arrival-brand > svg", "[data-global-search-open]"]],
    ["/onboarding?mode=new-project", [".arrival-brand > svg", "#cx-skip"]],
    [`/projects/${projectId}/`, ["[data-directory-toggle]"]],
    // This settings page opens on its own. Ordinary settings links open inside the workbench.
    ["/settings/update?desktop=running", [".project-preferences-chrome > span", ".project-preferences-chrome > a"]],
  ] as const) {
    await navigate(() => command("Page.navigate", { url: origin + path }, sessionId));
    for (const width of [1180, 760, 460, 761, 1600]) {
      await setViewport(width, 760);
      const [bar, ...items] = await evaluate<{ left: number; y: number }[]>(`["header[data-tauri-drag-region]", ...${JSON.stringify(controls)}].map(selector => {
        const rect = document.querySelector(selector).getBoundingClientRect();
        return { left: rect.left, y: rect.top + rect.height / 2 };
      })`);
      const center = width > 760 ? 26 : 24;
      assert.equal(bar.y, center, `${path} at ${width}px would move the native buttons`);
      assert.equal(items[0].left, 88, `${path} at ${width}px would move the first control`);
      items.forEach(({ y }, i) => assert.ok(Math.abs(y - center) <= 1, `${path} at ${width}px: ${controls[i]} is centered at ${y}`));
    }
  }
});

// The project list in a real browser (docs/design/whole-product, 项目入口): names set like a film's credits, one of them in focus, one
// line under them, the workbench's bar. These follow a person through it — which name is in focus, what the keys and the pointer do,
// where the words they write go, what an unreadable line says — and check at every width that nothing sits on anything else.

const LONG_NAME = "一个名字特别特别长的项目——用来确认目录里的名字不会顶到右边的计数和状态，也不会把整行撑破";
/** Words the page itself says, in Chinese: none of them may show in English. */
const CHINESE_CHROME = ["新建项目", "还未打开过", "仅自己可见", "后台任务", "我的工作台", "在做", "正在进行", "接下来", "最近", "重试"];
/** What someone might look for and not find: long enough to test how the dialog wraps it. */
const LONG_QUERY = "没有这个项目的名字，也没有任何和它沿着相近的叫法".repeat(2);
const zh = pageText("zh");
const lineFailure = zh("workbench.project-arrival-http.can-t-read-project-summary-right-now");
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
/** What was kept of the seeded project when it was last open: every kind of row, and one title longer than its place. */
const FRONT = "确认周六入场指引，时间和入口都改了";
const keptLine = (): ProjectLine => ({ read_at: hoursAgo(1), waiting: 2, yours: 2, past: { title: "开发者排好了两个场次", at: hoursAgo(26) },
  now: { title: FRONT, subjects: [], reason: { code: "asked", who: "编辑", since: hoursAgo(3) }, said: "", matter: "河岸放映会", open: { surface: builtinPluginUuid("goals"), id: "guide", title: "入场指引" }, source: { icon: "document", title: "Pages" } },
  rows: [
    { title: "给报名页加场次选择，同时核对每一场的人数上限和候补规则，改完要再通知一遍志愿者", subjects: [], way: { code: "waiting", reason: { code: "asked", who: "开发者", since: hoursAgo(50) } }, open: null },
    { title: "场地方在回：露台能用到几点", subjects: [], way: { code: "running", who: "助理" }, open: null },
    { title: "放映后收反馈", subjects: [], way: { code: "dated", at: hoursAgo(-48) }, open: null },
  ] });

/** The seeded project (with goals), three empty ones, and the chooser's own memory of when each was opened. */
async function openChooser(t: TestContext, line = keptLine()) {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return null;
  const { homeDirectory, projectId } = browser;
  const others: string[] = [];
  for (const name of ["Coding 开发沙盒", LONG_NAME, "Footballnia"]) others.push((await createProject(browser.web, name)).project_id);
  // PEQ-02: Goals is off on new projects by default; enable it on the first empty project so the list shows a publisher with no progress yet.
  await addProjectPlugin(browser.web, others[0]!, builtinPluginUuid("goals"));
  mkdirSync(join(homeDirectory, "config"), { recursive: true });
  const memory = { schema_version: 1, last_project_id: projectId!, projects: {
    // Under an hour ago: two hours ago is yesterday when the test runs just after midnight.
    [projectId!]: { last_opened_at: hoursAgo(1 / 3), description: "把目录交互的每一步都在真实浏览器里走一遍，确认它们顺手。", line },
    [others[0]!]: { last_opened_at: hoursAgo(30), description: null },
    [others[1]!]: { last_opened_at: hoursAgo(200), description: null },
  } };
  /** The list's memory as it was at first: what was read since is forgotten. */
  const remember = () => writeFileSync(join(homeDirectory, PROJECT_ARRIVAL_RELATIVE_PATH), JSON.stringify(memory));
  remember();
  /** Opens a project in the Host the way its page's own requests do, without a visit the list would remember. */
  const openInHost = (id: string) => browser.web.post(`/projects/${id}/api/mainline/items/view`, {});
  const { command, sessionId, evaluate, waitFor, navigate, origin } = browser;
  const press = async (key: string, modifiers = 0) => {
    const codes: Record<string, number> = { Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38, k: 75 };
    const base = { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, windowsVirtualKeyCode: codes[key] ?? 0, modifiers };
    await command("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base, ...(key === "Enter" ? { text: "\r" } : {}) }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", ...base }, sessionId);
  };
  const view = (width: number, height = 900, scheme: "light" | "dark" = "light") => Promise.all([
    command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 }, sessionId),
    command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: scheme }] }, sessionId),
  ]);
  // The reading of the open projects' lines, which the page is told to hold, fail, or let through. Let through, it brings every line but
  // the seeded project's: that one is open here too, and these look at the line that was kept of it. Installed before the page's own
  // scripts run, and switchable in the page that is open (a retry after a failure reads the real one).
  let installed: string | null = null;
  const briefs = async (mode: "pass" | "hold" | "fail") => {
    if (installed) await command("Page.removeScriptToEvaluateOnNewDocument", { identifier: installed }, sessionId);
    installed = (await command<{ identifier: string }>("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
      window.__briefMode = ${JSON.stringify(mode)};
      const real = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = String(input?.url ?? input);
        if (!url.endsWith('/api/projects/lines')) return real(input, init);
        if (window.__briefMode === 'pass') return real(input, init).then(async answer => Response.json({ lines: (await answer.json()).lines.filter(line => line.project_id !== ${JSON.stringify(projectId)}) }));
        if (window.__briefMode === 'fail') return Promise.resolve(Response.json({ error: ${JSON.stringify(lineFailure)}, code: 'actions.service_unavailable', text_key: 'workbench.project-arrival-http.can-t-read-project-summary-right-now', call_id: '00000000-0000-4000-8000-0000000000ff' }, { status: 503 }));
        return new Promise(() => {});
      };
    })()` }, sessionId)).identifier;
    await evaluate(`window.__briefMode = ${JSON.stringify(mode)}`);
  };
  const open = async (path = "/", mode: "pass" | "hold" | "fail" = "pass") => {
    await briefs(mode);
    await navigate(() => command("Page.navigate", { url: origin + path }, sessionId));
    // Only the chooser binds the arrow keys and adds letters. Project pages wait for their own surface.
    if (path === "/") await waitFor("document.querySelector('#row-personal .credit-letter')");
  };
  const settled = () => waitFor("document.querySelector('#chooser-line :is(.credits-say, .mt-line)') && !document.querySelector('#chooser-line [aria-busy=true]')", 20_000);
  const write = async (text: string) => { await evaluate(`${input}.focus()`); await command("Input.insertText", { text }, sessionId); };
  return { ...browser, projectId: projectId!, others, press, view, briefs, open, write, settled, homeDirectory, remember, openInHost };
}

/** The space the input speaks to; and the name in focus, which is only what the person is looking at. */
const selected = "document.querySelector('.chooser').dataset.selected";
const shown = "document.querySelector('.credit[aria-current]').dataset.id";
const rowIds = "[...document.querySelectorAll('.credits .credit')].map(row => row.dataset.id)";
const lineText = "document.querySelector('#chooser-line').textContent";
const emptyProjectLines = [zh("workbench.project-line.begin"), zh("workbench.project-line.not-kept")];
const input = "document.querySelector('[data-assistant-composer] .mw-composer__input')";
const tag = "document.querySelector('[data-assistant-composer] [data-composer-receiver]')?.textContent ?? null";
const find = "[data-global-search-open]";

test("the list opens on the project last opened, says where it stands, and Enter goes in", { timeout: 90_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, navigate, press, view, open, settled, projectId, others, homeDirectory } = chooser;
  await view(1440);
  await chooser.command("Network.enable", {}, chooser.sessionId);
  const reads: string[] = [];
  const routes = ["/api/assistant/surface-kinds"];
  t.after(chooser.on("Network.requestWillBeSent", ({ request }) => {
    const { pathname } = new URL((request as { url: string }).url);
    if (routes.some(route => pathname.endsWith(route))) reads.push(pathname);
  }));
  await open("/");
  await waitFor("document.querySelectorAll('.credits .credit').length === 5");
  await waitFor(`${JSON.stringify(routes)}.every(route => performance.getEntriesByType("resource").some(entry => new URL(entry.name).pathname.endsWith(route)))`);
  assert.deepEqual(reads.sort(), routes.map(route => "/projects/" + encodeURIComponent(projectId) + route).sort(),
    "the first assistant reads use the selected project exactly once, including canceled attempts");
  // The pinned workbench, the one last opened, then by when each was opened; the one never opened comes after the rest.
  assert.deepEqual(await evaluate<string[]>(rowIds), ["personal", projectId, others[0], others[1], others[2]]);
  assert.deepEqual([await evaluate(selected), await evaluate(shown)], [projectId, projectId]);
  await settled();
  assert.equal(await evaluate("document.querySelector('#chooser-line .credits-now .mt-title').textContent"), FRONT, "what is before the person there");
  assert.match(await evaluate<string>("document.querySelector('#chooser-line .credits-why').textContent"), /编辑/, "and who waits for it");
  assert.equal(await evaluate("document.querySelector('.credit[aria-current] .credit-words').textContent"), "目录交互验证", "set letter by letter, it is the same name");
  assert.match(await evaluate<string>("document.querySelector('.credit[aria-current]').getAttribute('aria-label')"), /^目录交互验证，2\d 分钟前，2 项待处理/);
  await navigate(() => press("Enter"));
  assert.equal(await evaluate("location.pathname + location.search"), `/projects/${projectId}/`);
  // Going in is what the list remembers: the same project is first next time, with a fresh stamp.
  const remembered = JSON.parse(readFileSync(join(homeDirectory, PROJECT_ARRIVAL_RELATIVE_PATH), "utf8")) as { last_project_id: string; projects: Record<string, { last_opened_at: string }> };
  assert.equal(remembered.last_project_id, projectId);
  assert.ok(Date.now() - Date.parse(remembered.projects[projectId]!.last_opened_at) < 60_000, "stamped just now");
});

test("OPENFIX-02 a workbench page that gets 503 explains the failure and can be retried", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, setViewport, origin, projectId } = browser;
  const read = MolisWorkProjectCatalog.prototype.getProject;
  let unavailable = true;
  const diagnostic = "synthetic catalog failure at /tmp/private-home/catalog.sqlite";
  t.mock.method(MolisWorkProjectCatalog.prototype, "getProject", function (this: MolisWorkProjectCatalog, id: string) {
    if (unavailable && id === projectId) throw new ActionError("actions.service_unavailable", diagnostic, { text_key: "" });
    return read.call(this, id);
  });

  const api = await fetch(`${origin}/projects/${projectId}/api/goals`);
  assert.equal(api.status, 503);
  assert.match(api.headers.get("content-type") ?? "", /^application\/json/u);
  assert.equal((await api.json() as { code: string }).code, "actions.service_unavailable");

  const url = `${origin}/projects/${projectId}/`;
  const documents: Array<{ status: number; mimeType: string }> = [];
  await command("Network.enable", {}, sessionId);
  t.after(browser.on("Network.responseReceived", ({ type, response }) => {
    const result = response as { url: string; status: number; mimeType: string };
    if (type === "Document" && result.url === url) documents.push({ status: result.status, mimeType: result.mimeType });
  }));
  const words = {
    zh: ["本机服务暂时不可用", "稍等片刻后重试。如果仍无法打开，请重新打开 Molis Work。", "重试"],
    en: ["The local service is temporarily unavailable", "Wait a moment and try again. If the page still won’t open, reopen Molis Work.", "Retry"],
  };
  for (const [lang, width, scheme] of [["zh", 1440, "light"], ["en", 680, "light"], ["en", 390, "dark"]] as const) {
    const [heading, guidance, retry] = words[lang];
    await setViewport(width, 900, width < 600);
    await command("Emulation.setTouchEmulationEnabled", { enabled: width < 600, maxTouchPoints: 1 }, sessionId);
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] }, sessionId);
    await command("Network.setCookie", { name: "molis_work_locale", value: lang, url: origin }, sessionId);
    await navigate(() => command("Page.navigate", { url }, sessionId));
    assert.deepEqual(documents.at(-1), { status: 503, mimeType: "text/html" });
    // This static error page can reach DOMContentLoaded before its stylesheet arrives.
    await waitFor("document.readyState === 'complete'");
    assert.equal(await evaluate("document.documentElement.lang"), lang === "zh" ? "zh-CN" : "en");
    assert.equal(await evaluate("document.querySelector('main h2')?.innerText"), heading);
    assert.equal(await evaluate("document.querySelector('main p')?.innerText"), guidance);
    assert.equal(await evaluate("document.querySelector('main a[href]')?.innerText"), retry);
    assert.equal(await evaluate("[...document.querySelectorAll('main h2, main p, main a[href]')].every(node => node.checkVisibility())"), true);
    assert.doesNotMatch(await evaluate<string>("document.documentElement.outerHTML"), /actions\.service_unavailable|synthetic catalog failure|catalog\.sqlite/u);
    assert.equal(await evaluate(`document.querySelector('main a[href]').${width < 600 ? "clientHeight" : "offsetHeight"}`), 28);
    if (width < 600) {
      const size = await evaluate<{ width: number; height: number }>("document.querySelector('main a[href]').getBoundingClientRect().toJSON()");
      assert.ok(size.width >= 44 && size.height >= 44, `Retry target was ${size.width} × ${size.height}`);
    }
    await assertLayoutClean(evaluate, `workbench 503 (${lang}, ${width}px, ${scheme})`);
  }

  unavailable = false;
  await navigate(() => browser.click("main a[href]"));
  await waitFor(`document.body.dataset.projectId === ${JSON.stringify(projectId)}`);
  assert.equal(await evaluate("location.href"), url);
  assert.equal(documents.at(-1)?.status, 200);
});

test("FSS-36 the project list opens sign-in methods in its own language", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome }); if (!browser) return;
  // This checks translated controls; the account integration suite exercises the real Auth capability endpoint.
  await browser.command("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.origin === location.origin && url.pathname === '/api/account/auth/capabilities') {
        return Promise.resolve(Response.json({ data: { methods: ['ACCOUNT_PASSWORD', 'EMAIL_CODE', 'PHONE_OTP', 'GOOGLE', 'GITHUB'] }, requestId: crypto.randomUUID() }));
      }
      return real(input, init);
    };
  })()` }, browser.sessionId);
  for (const [locale, modes, providers, reset, back] of [
    ["en", ["Password", "Email code", "SMS code"], ["Sign in with Google", "Sign in with GitHub"], "Reset password", "Back"],
    ["zh", ["密码登录", "邮箱验证码", "短信验证码"], ["使用 Google 登录", "使用 GitHub 登录"], "找回密码", "返回上一步"],
  ] as const) {
    await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/locale?lang=${locale}&next=%2F` }, browser.sessionId));
    await browser.waitFor("document.querySelector('.chooser') && document.querySelector('[data-unified-account-link]')");
    const currentProject: unknown = await browser.evaluate(selected);
    assert.equal(await browser.evaluate("document.querySelectorAll('.arrival [data-account-link], .arrival [data-unified-account-link]').length"), 1);
    await browser.click("[data-bar-you]");
    await browser.click("#mw-account-menu [data-unified-account-link]");
    await browser.waitFor("document.querySelector('.account-dialog[open] .account-form input[name=password]')");
    assert.deepEqual(await browser.evaluate("[...document.querySelectorAll('.account-dialog .account-modes button')].filter(button => !button.hidden).map(button => button.textContent)"), modes);
    assert.deepEqual(await browser.evaluate("[...document.querySelectorAll('.account-dialog .account-social button[type=button]')].filter(button => !button.hidden).map(button => button.textContent)"), providers);
    assert.equal(await browser.evaluate("document.querySelector('.account-form .account-recover').textContent"), reset);
    await browser.click(".account-form .account-recover");
    assert.equal(await browser.evaluate("document.querySelector('.account-form .account-back').textContent"), back);
    assert.equal(await browser.evaluate("document.querySelector('.account-form input[name=address]').type"), "email");
    await browser.click(".account-form .account-back");
    assert.equal(await browser.evaluate("document.querySelector('.account-form input[name=password]').autocomplete"), "current-password");
    await browser.click(".account-dialog > button");
    await browser.waitFor("!document.querySelector('.account-dialog')");
    assert.equal(await browser.evaluate("document.activeElement?.matches('[data-bar-you]')"), true);
    assert.equal(await browser.evaluate("location.pathname"), "/");
    assert.equal(await browser.evaluate(selected), currentProject);
  }
});

test("104-2 an address with no page goes back to the projects, which say so once in the page's own language", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome }); if (!browser) return;
  for (const locale of ["en", "ja"] as const) {
    await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/locale?lang=${locale}&next=%2F` }, browser.sessionId));
    await browser.waitFor("document.querySelector('.chooser')");
    await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/no-such-page` }, browser.sessionId));
    const said = pageText(locale)("workbench.chooser.page-not-found");
    await browser.waitFor(`document.querySelector('.chooser') && document.querySelector('[data-molis-host-toast], [data-toast]')?.textContent.includes(${JSON.stringify(said)})`);
    assert.equal(await browser.evaluate("location.pathname + location.search + location.hash"), "/", "the projects keep their own address");
  }
});

test("the first look in a session plays the opening, once, and it never stands in the way", { timeout: 90_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, command, sessionId, waitFor, navigate, press, view, open, projectId } = chooser;
  await view(1440);
  // The page's motion rests under automation and reduced motion; this is about the motion itself.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: "Object.defineProperty(navigator, 'webdriver', { get: () => false });" }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] }, sessionId);
  // The page's animation clock runs at a twentieth while the test looks, so what it sees is the page's state and not the runner's speed.
  await command("Animation.enable", {}, sessionId);
  const clock = (playbackRate: number) => command("Animation.setPlaybackRate", { playbackRate }, sessionId);
  const playing = "document.querySelector('.credit[aria-current] .credit-name').getAnimations().length > 0 && document.querySelector('.credit:not([aria-current])').getAnimations().length > 0";
  await clock(0.05);
  await open("/");
  assert.equal(await evaluate(playing), true, "a new session starts with the name coming into focus and the others after it");
  assert.equal(await evaluate("document.documentElement.hasAttribute('data-arriving')"), false, "nothing is held back once the page's program is there");
  await clock(1);
  await waitFor(`!(${playing})`, 8_000);
  await clock(0.05);
  await open("/");
  assert.equal(await evaluate(playing), false, "the same session does not play it again");
  // The opening is never in the way: a fresh session and Enter at once goes in.
  await evaluate("sessionStorage.clear()");
  await open("/");
  assert.equal(await evaluate(playing), true);
  await navigate(() => press("Enter"));
  await clock(1);
  assert.equal(await evaluate("location.pathname"), `/projects/${projectId}/`);
});

test("the arrow keys bring another name into focus and the line follows; what the input speaks to stays; Enter goes in to the one in focus", { timeout: 90_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, navigate, press, view, open, settled, others, projectId } = chooser;
  await view(1440);
  await open("/");
  await settled();
  await press("ArrowUp");
  assert.equal(await evaluate(shown), "personal", "up moves to the workbench, from anywhere on the page");
  assert.equal(await evaluate("document.activeElement.dataset.id"), "personal", "and the focus is there");
  await waitFor(`${lineText}.includes('不属于任何项目的资料与临时工作')`);
  assert.equal(await evaluate(selected), projectId, "looking is not choosing");
  await press("End");
  assert.equal(await evaluate(shown), others[2]);
  await waitFor(`${JSON.stringify(emptyProjectLines)}.includes(${lineText}.trim())`);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.credit')].map(row => [row.style.getPropertyValue('--d'), row.tabIndex])"), [["3", -1], ["3", -1], ["2", -1], ["1", -1], ["0", 0]], "the rest stand back by how far they are, and are not tab stops");
  await press("Home");
  await press("ArrowDown"); await press("ArrowDown");
  assert.equal(await evaluate(shown), others[0]);
  await navigate(() => press("Enter"));
  assert.equal(await evaluate("location.pathname"), `/projects/${others[0]}/`);
});

test("the pointer brings a name into focus by stopping on it, not by passing over it on its way to the line", { timeout: 90_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, press, view, open, settled, others, projectId } = chooser;
  await view(1440);
  await open("/");
  await settled();
  // Synthetic moves in one browser task: how fast the pointer goes is what is tested, and CDP round trips or a busy runner would set the speed.
  const move = (speed: "passing" | "resting") => evaluate(`(() => {
    const from = document.querySelector('.credit[aria-current]').getBoundingClientRect(), to = document.querySelector('#chooser-line').getBoundingClientRect();
    const passing = ${JSON.stringify(speed)} === 'passing', rows = [...document.querySelectorAll('.credit')], third = rows[2].getBoundingClientRect();
    const start = { x: from.left + 40, y: from.top + 10 }, stop = passing ? { x: to.left + 60, y: to.bottom - 4 } : { x: start.x, y: third.top + third.height / 2 }, end = stop.y, x = start.x;
    for (let step = 0; step <= 12; step++) {
      const at = { clientX: start.x + (stop.x - start.x) * step / 12, clientY: start.y + (stop.y - start.y) * step / 12 };
      document.elementFromPoint(at.clientX, at.clientY)?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, ...at, pointerType: 'mouse' }));
    }
    if (${JSON.stringify(speed)} === 'resting') rows[2].dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: end, pointerType: 'mouse' }));
  })()`);
  await move("passing");
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(await evaluate(shown), projectId, "the names it passed over did not answer");
  await move("resting");
  await waitFor(`${shown} === ${JSON.stringify(others[0])}`);
  assert.equal(await evaluate(selected), projectId);
  // The keyboard's place goes along, so Enter opens the one that says ↵ and not the one the arrows left.
  await press("Home"); await press("ArrowDown");
  assert.equal(await evaluate("document.activeElement.dataset.id"), projectId);
  await move("resting");
  await waitFor(`${shown} === ${JSON.stringify(others[0])}`);
  assert.equal(await evaluate("document.activeElement.dataset.id"), others[0]);
});

test("going down the names asks the Host for nothing: each brings its line with it, at once", { timeout: 90_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, view, open, settled, others } = chooser;
  await view(1440);
  await open("/");
  await settled();
  await evaluate(`(() => {
    window.__asked = [];
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => { window.__asked.push(String(input?.url ?? input)); return real(input, init); };
  })()`);
  // The burst and what it shows are one browser task, so nothing that arrives later can stand in for it.
  // These synthetic keys exercise the production handler; the adjacent navigation test keeps native CDP keyboard coverage.
  const burst = await evaluate<{ shown: string; down: string; back: string }>(`(() => {
    document.querySelector('.credit[aria-current]').focus();
    const press = (key) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
    for (let step = 0; step < 3; step++) press('ArrowDown');
    const shown = ${shown}, down = ${lineText};
    press('Home'); press('ArrowDown');
    return { shown, down, back: ${lineText} };
  })()`);
  assert.equal(burst.shown, others[2], "three names down");
  assert.ok(emptyProjectLines.includes(burst.down.trim()), burst.down);
  assert.ok(burst.back.includes(FRONT), "and back at the first, its own again");
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual(await evaluate<string[]>("window.__asked.filter(url => url.includes('/api/projects/'))"), []);
});

test("an exact plugin name focuses Add without changing the project until that button is activated", { timeout: 90_000 }, async t => {
  const browser = await openChooser(t);
  if (!browser) return;
  const { web, others, open, click, waitFor, command, sessionId, press, evaluate } = browser;
  const project = others[1]!, todo = builtinPluginUuid("todo");
  await addProjectPlugin(web, project, builtinPluginUuid("lingguang"));
  const before = await projectPluginRevision(web, project);
  await open(`/projects/${project}/?openPlugin=home`);
  await browser.surfaceReady("home");
  await click("[data-bar-menu=plugins]");
  await waitFor("document.activeElement.matches('[data-plugin-find]')");
  await command("Input.insertText", { text: "待办" }, sessionId);
  const add = `[data-plugin-toggle="${todo}"][data-state=available]`;
  // A native button activates on a typed Enter, not a raw keydown alone.
  const enter = async () => {
    const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
    await command("Input.dispatchKeyEvent", { type: "keyDown", ...key, text: "\r" }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", ...key }, sessionId);
  };
  await enter();
  assert.equal(await evaluate(`document.activeElement.matches('${add}')`), true);
  await press("ArrowUp");
  await waitFor("document.activeElement.matches('[data-plugin-find]')");
  await press("ArrowDown");
  assert.equal(await evaluate(`document.activeElement.matches('${add}')`), true);
  assert.equal(await projectPluginRevision(web, project), before);
  await enter();
  await waitFor(`document.querySelector('[data-plugin-toggle="${todo}"][data-state=added]')`);
  assert.notEqual(await projectPluginRevision(web, project), before);
});

test("personal results and exact plugin names keep the active keyboard choice in scope", { timeout: 90_000 }, async t => {
  const browser = await openChooser(t);
  if (!browser) return;
  const { web, projectId, open, press, click, waitFor, evaluate, command, sessionId } = browser;
  const title = "确认东门开放时间";
  const { item } = await web.post<{ item: { item_id: string } }>(`/projects/${projectId}/api/mainline/items/create`, { name: title });
  await open(`/projects/${projectId}/?openPlugin=home`);
  await browser.surfaceReady("home");
  await selectMatter(browser, item.item_id, title);
  const currentTitle = "document.querySelector('.mt-face [data-stop=now] .mt-title')";
  await waitFor(`${currentTitle}?.checkVisibility() && ${currentTitle}.textContent === ${JSON.stringify(title)}`);
  await press("k", 4);
  await waitFor("document.activeElement.matches('[data-global-search]')");
  await command("Input.insertText", { text: "东门" }, sessionId);
  const found = `document.querySelector('[data-global-search-results]').innerText.includes(${JSON.stringify(title)})`;
  await click("[data-global-search-scope-option=project]");
  await waitFor(found);
  await click("[data-global-search-scope-option=personal]");
  await waitFor("document.querySelector('[data-global-search-widen]')");
  assert.equal(await evaluate(found), false);
  await press("Escape");
  await click("[data-bar-menu=plugins]");
  await waitFor("document.activeElement.matches('[data-plugin-find]')");
  const order = "Array.from(document.querySelectorAll('[data-plugin-tile]'), tile => tile.dataset.pluginTile)";
  const before = await evaluate<string[]>(order);
  await command("Input.insertText", { text: "待办" }, sessionId);
  await press("ArrowDown");
  const todo = builtinPluginUuid("todo");
  assert.equal(await evaluate("document.activeElement.closest('[data-plugin-tile]')?.dataset.pluginTile"), todo);
  await press("ArrowUp");
  await press("Enter");
  await browser.surfaceReady(todo);
  assert.deepEqual(await evaluate(order), before, "the search does not repin plugins");
});

test("BCS-01 BCS-02 BCS-03: ⌘K and 找 open the one search: projects first, then what is in them; nothing found offers a new project of that name", { timeout: 120_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, navigate, click, press, view, open, settled, command, sessionId, homeDirectory, projectId, others } = chooser;
  // The personal space starts with Schedule only (decision 66): the person adds Knowledge there before it holds anything to find.
  await addProjectPlugin(chooser.web, PERSONAL_SPACE_PROJECT_ID, builtinPluginUuid("cognia"));
  const store = openCogniaStore(homeDirectory);
  try { store.createMaterial({ title: "个人知识：鲸落", body: "鲸落是深海生态的重要养分来源" }); } finally { store.close(); }
  await view(1440);
  await open("/");
  await settled();
  const dialog = "document.querySelector('[data-global-search-dialog]')", opened = `${dialog}.open && document.activeElement === document.querySelector('[data-global-search]')`;
  const hits = "[...document.querySelectorAll('[data-global-search-hit]')].map(hit => hit.querySelector('.global-search-hit-title').textContent)";
  // The search's program is not in the list's document, read on every visit: it comes on the first press, and a fetch that fails says
  // so and leaves the next press to try again (user 2026-11-12).
  assert.equal(await evaluate("Boolean(globalThis.__CHOOSER_SEARCH__) || [...document.scripts].some(script => script.src.endsWith('/assets/molis-work-chooser-search.js'))"), false,
    "nothing of the search's program before the first press");
  await command("Network.enable", {}, sessionId);
  await command("Network.setBlockedURLs", { urls: ["*/assets/molis-work-chooser-search.js"] }, sessionId);
  try {
    await press("k", 4);
    await waitFor(`!document.querySelector('[data-chooser-search-error]').hidden && !document.querySelector('${find}').hasAttribute('aria-busy')`);
    assert.equal(await evaluate("document.querySelector('[data-chooser-search-error]').textContent"), "搜索暂不可用，请稍后重试");
    assert.equal(await evaluate(`${dialog}.open`), false);
  } finally { await command("Network.setBlockedURLs", { urls: [] }, sessionId); }
  await press("k", 4); // ⌘K on a Mac keyboard (Meta)
  await waitFor(opened);
  assert.equal(await evaluate("document.querySelector('[data-chooser-search-error]').hidden"), true, "the retry clears the failure");
  assert.equal(await evaluate("document.querySelector('[data-global-search-dialog]').getAttribute('aria-label')"), "搜索已打开的项目和个人内容");
  assert.deepEqual(await evaluate(hits), ["我的工作台", "目录交互验证", "Coding 开发沙盒", LONG_NAME, "Footballnia"], "before anything is typed: the names, as the list has them");
  // BLIND-21: from the project list the person searches every open project and their own content, or their own content only.
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-global-search-scope-option]')].filter(option => !option.hidden).map(option => option.dataset.globalSearchScopeOption)"), ["everywhere", "personal"]);
  await press("k", 4);
  await waitFor(`!${dialog}.open`);
  await click(find);
  await waitFor(opened);
  await press("Escape");
  await waitFor(`!${dialog}.open && document.activeElement === document.querySelector('${find}')`);
  // Opened by its key, the first time as any other, it gives the focus back to where the person was.
  await evaluate(`${input}.focus()`);
  await press("k", 4);
  await waitFor(opened);
  await press("Escape");
  await waitFor(`!${dialog}.open && document.activeElement === ${input}`);
  // Nothing is called that: the words make a new project, by the button or by Enter.
  await press("k", 4);
  await waitFor(opened);
  await command("Input.insertText", { text: "foot" }, sessionId);
  // Something else carries those words, and a project can still be called just that.
  await waitFor("document.querySelector('[data-global-search-create]')?.textContent === '新建「foot」'", 20_000);
  assert.ok((await evaluate<string[]>(hits)).includes("Footballnia"));
  await command("Input.insertText", { text: "不存在的" }, sessionId);
  await waitFor("document.querySelector('[data-global-search-create]')?.textContent === '新建「foot不存在的」' && !document.querySelector('[data-global-search-hit]')", 20_000);
  const enter = () => command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }, sessionId);
  await navigate(enter);
  assert.equal(await evaluate("location.pathname"), "/onboarding");
  assert.deepEqual(await evaluate("['name', 'mode'].map(key => new URLSearchParams(location.search).get(key))"), ["foot不存在的", "new-project"]);
  // BCS-02: a personal hit, found from here, opens in the personal space; the project in focus is not opened.
  await open("/");
  await settled();
  await click(find);
  await waitFor(opened);
  await command("Input.insertText", { text: "深海生态" }, sessionId);
  await waitFor("[...document.querySelectorAll('[data-global-search-hit]')].some(hit => hit.textContent.includes('个人知识：鲸落'))", 20_000);
  assert.deepEqual([await evaluate(shown), await evaluate(selected)], [projectId, projectId], "searching changes neither");
  // QRF-06: this is a real successful open, held after the server replies. Closing discards its navigation.
  await evaluate(`{
    const real = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const reply = await real(input, init);
      if (new URL(String(input), location.href).pathname.endsWith("/api/search/open") && !window.__released) {
        await new Promise(resolve => window.__releaseSearch = resolve);
        window.__released = true;
      }
      return reply;
    };
  }`);
  await click("[data-global-search-hit]");
  await waitFor("typeof window.__releaseSearch === 'function'");
  await press("k", 4);
  await waitFor(`!${dialog}.open`);
  await evaluate("window.__releaseSearch(); true");
  await waitFor("window.__released");
  await evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
  assert.equal(await evaluate("location.pathname"), "/");
  await click(find);
  await waitFor(opened);
  await command("Input.insertText", { text: "深海生态" }, sessionId);
  await waitFor("document.querySelector('[data-global-search-hit]')", 20_000);
  // A typed Enter (a key with its character), which submits the dialog's form as a person's would.
  await navigate(enter);
  assert.match(await evaluate<string>("location.pathname"), /^\/projects\/personal\//);
  // A project found by its name opens as pressing its name does.
  await open("/");
  await press("k", 4);
  await waitFor(opened);
  await command("Input.insertText", { text: "foot" }, sessionId);
  await waitFor(`${hits}[0] === 'Footballnia'`);
  await navigate(enter);
  assert.equal(await evaluate("location.pathname"), `/projects/${others[2]}/`);
});

test("on a phone every name, what waits and the search are 44px targets, and a name opens with one tap", { timeout: 60_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, navigate, click, view, open, settled, command, sessionId, others } = chooser;
  await view(390, 844);
  await chooser.command("Emulation.setTouchEmulationEnabled", { enabled: true }, chooser.sessionId);
  await open("/");
  await settled();
  assert.ok(await evaluate("matchMedia('(pointer: coarse)').matches"));
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.credit, .credits-line a, .arrival-tools .mw-btn, .mw-bar-circle')].filter(one => one.checkVisibility()).filter(one => { const r = one.getBoundingClientRect(); return r.width < 44 || r.height < 44; }).map(one => one.id || one.className)`), []);
  await evaluate(`${input}.focus()`);
  await command("Input.insertText", { text: "把周五的发布清单整理出来" }, sessionId);
  await waitFor("!document.querySelector('#chooser-line').checkVisibility({ visibilityProperty: true })");
  await open("/");
  await settled();
  await navigate(() => click(`#row-${others[0]}`));
  assert.equal(await evaluate("location.pathname"), `/projects/${others[0]}/`);
});

test("everything on the list can be reached with the Tab key, in the order it is read", { timeout: 90_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, command, sessionId, view, open, settled, projectId } = chooser;
  await view(1440);
  await open("/");
  await settled();
  const tab = async () => {
    await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 }, sessionId);
    return evaluate<string>(`(() => { const a = document.activeElement; if (!a || a === document.body) return ''; return a.id || (a.matches('[data-global-search-open]') ? 'find' : a.matches('[data-bar-you]') ? 'you' : a.matches('.mw-composer__input') ? 'input' : a.dataset.sideTool ? 'side' : a.dataset.act) || a.getAttribute('aria-label') || a.tagName; })()`);
  };
  const visited: string[] = [];
  for (let step = 0; step < 30 && !visited.includes("side"); step++) { const at = await tab(); if (at && visited.at(-1) !== at) visited.push(at); }
  const order = ["find", "new", `row-${projectId}`, "you", "input", "side"], at = order.map(name => visited.indexOf(name));
  assert.ok(at.every((place, index) => place >= 0 && (!index || place > at[index - 1]!)), `${JSON.stringify(order)} in ${JSON.stringify(visited)}`);
  assert.equal(visited.filter(name => name.startsWith("row-")).length, 1, `the names are one stop, the arrows do the rest: ${JSON.stringify(visited)}`);
});

test("the personal space opens from the list with one click", { timeout: 60_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, navigate, click, view, open, settled, press, waitFor } = chooser;
  await view(1440);
  await open("/");
  const when = "document.querySelector('#row-personal .credit-when').textContent";
  const preview = "document.querySelector('#chooser-line').textContent.trim()";
  assert.equal(await evaluate(when), zh("workbench.chooser.not-opened-yet"));
  await navigate(() => click("#row-personal"));
  assert.equal(await evaluate("location.pathname"), "/projects/personal/");
  await open("/");
  await settled();
  assert.equal(await evaluate(rowIds + "[0]"), "personal");
  assert.equal(await evaluate(when), zh("workbench.chooser-client.just-now"));
  assert.equal(await evaluate(preview), zh("workbench.project-line.begin-personal"));
  await press("ArrowDown");
  await waitFor(`${shown} !== "personal"`);
  assert.notEqual(await evaluate(preview), zh("workbench.project-line.begin-personal"));
  await press("ArrowUp");
  await waitFor(`${shown} === "personal"`);
  assert.equal(await evaluate(preview), zh("workbench.project-line.begin-personal"));
});

test("a live project shows its running indicator beside the name when nothing is waiting", { timeout: 90_000 }, async t => {
  const line = keptLine();
  const chooser = await openChooser(t, { ...line, waiting: 0, yours: 0, now: null, rows: line.rows.filter(row => row.way.code === "running") });
  if (!chooser) return;
  await chooser.openInHost(chooser.projectId);
  chooser.remember();
  const rowId: string = "row-" + chooser.projectId;
  for (const width of [1440, 390]) {
    await chooser.view(width);
    await chooser.open("/", "hold");
    await chooser.settled();
    const mark: { visible: boolean; fits: boolean; count: boolean; followsText: boolean; stroke: number } = await chooser.evaluate(`(() => {
      const row = document.getElementById(${JSON.stringify(rowId)}), icon = row.querySelector('[data-running] svg');
      const box = icon.getBoundingClientRect(), parent = row.getBoundingClientRect();
      const size = parseFloat(getComputedStyle(row.querySelector('.credit-name')).fontSize) + 2;
      const segment = icon.querySelector('[data-ring-segments] path');
      const stroke = parseFloat(getComputedStyle(segment).strokeWidth) * box.width / icon.viewBox.baseVal.width;
      return { visible: icon.checkVisibility() && box.width > 0 && box.height > 0,
        followsText: Math.abs(box.width - size) < 0.1 && Math.abs(box.height - size) < 0.1, stroke,
        fits: box.left >= parent.left && box.right <= parent.right && box.top >= parent.top && box.bottom <= parent.bottom,
        count: row.querySelector('[data-waiting]').checkVisibility() };
    })()`);
    assert.ok(mark.visible && mark.fits && mark.followsText, JSON.stringify({ width, mark }));
    assert.ok(mark.stroke >= 1.4, String(mark.stroke));
    assert.equal(mark.count, false, String(width));
  }
});

test("a matter without a source opens in its project without switching the current matter", { timeout: 60_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { others, web, open, press, click, waitFor, navigate, evaluate } = chooser, project = others[2]!;
  const api = `/projects/${project}/api/mainline`;
  const add = async (name: string) => (await web.post<{ item: { item_id: string } }>(api + "/items/create", { name })).item.item_id;
  const hall = await add("准备会场"), photo = await add("联系摄影师");
  await web.post(api + "/switch", { item_id: hall });
  chooser.remember();
  await chooser.view(1440);
  await open();
  await press("End");
  await waitFor(`${lineText}.includes("联系摄影师")`);
  const index = await evaluate<number>(`[...document.querySelectorAll('#chooser-line .mt-row')].findIndex(row => row.textContent === "联系摄影师")`);
  await navigate(() => click(`#chooser-line [data-mt-key="${index}"] .mt-row`));
  await waitFor(`(() => {
    const row = document.querySelector('[data-mt-open="${photo}"][aria-expanded=true]');
    if (!row?.checkVisibility()) return false;
    const box = row.getBoundingClientRect(), list = row.closest(".mt-scroll").getBoundingClientRect();
    return box.top >= list.top - 1 && box.bottom <= list.bottom + 1;
  })()`);
  assert.equal(await evaluate("location.pathname + location.hash"), `/projects/${project}/`);
  assert.equal((await web.post<{ mainline: { current: string } }>(api + "/items/view", {})).mainline.current, hall);
});

test("reading the open projects again fails quietly over what was kept; a line that never came says so, and retry reads it", { timeout: 90_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, navigate, press, click, view, open, briefs, command, sessionId, projectId, others } = chooser;
  await view(1440);
  // A project open in this Host whose line was never kept.
  await chooser.openInHost(others[2]!);
  chooser.remember();
  await open("/", "fail");
  await press("End");
  await waitFor(`${lineText}.includes(${JSON.stringify(lineFailure)}) && document.querySelector('#chooser-line [data-act=retry-line]')?.checkVisibility()`);
  await press("Home"); await press("ArrowDown");
  assert.ok((await evaluate<string>(lineText)).includes(FRONT), "the one that was kept stands as it was");
  assert.equal(await evaluate("document.querySelector('.credit[aria-current] [data-waiting]').textContent"), "2");
  assert.equal(await evaluate("document.querySelector('.credit[aria-current] [data-running]').checkVisibility()"), false, "the count takes precedence");
  await press("End");
  await briefs("pass");
  // A typed Enter (a key with its character), which presses a button as a person's would.
  await evaluate("document.querySelector('#chooser-line [data-act=retry-line]').focus()");
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }, sessionId);
  await waitFor(`${lineText}.includes(${JSON.stringify(zh("workbench.project-line.begin"))})`, 20_000);
  assert.equal(await evaluate("document.activeElement.dataset.id"), others[2], "the button that was pressed is gone, and the keyboard is on the name it was about");
  // From the line straight to the thing it names.
  await press("Home"); await press("ArrowDown");
  await navigate(() => click("#chooser-line .credits-now"));
  assert.equal(await evaluate("location.pathname"), `/projects/${projectId}/`);
});

test("in English the list lays out cleanly too: longer words, the same room", { timeout: 300_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, press, view, open, settled, command, sessionId, origin, others } = chooser;
  await markWideWindowNative(command, sessionId);
  await command("Network.enable", {}, sessionId);
  await command("Network.setCookie", { name: "molis_work_locale", value: "en", url: origin }, sessionId);
  for (const { name, width, height } of SCREENS.filter(screen => ["1440", "768", "390 phone", "320 phone"].includes(screen.name))) {
    const where = (state: string) => `${state} · ${name} · English`;
    await view(width, height ?? 900);
    await open("/");
    await settled();
    assert.equal(await evaluate("document.documentElement.lang"), "en");
    const bodyText = await evaluate<string>("document.body.innerText");
    // What a person wrote (project names, goals, their introduction) stays as written; the page's own words are English.
    assert.deepEqual(CHINESE_CHROME.filter(word => bodyText.includes(word)), [], "no word of the page is left in Chinese");
    await assertLayoutClean(evaluate, where("project in focus"));
    await press("ArrowUp");
    await waitFor(`${shown} === "personal" && ${lineText}.includes(${JSON.stringify(pageText("en")("workbench.project-line.begin-personal"))})`);
    await assertLayoutClean(evaluate, where("personal space in focus"));
    await press("ArrowDown"); await press("ArrowDown"); await press("ArrowDown");
    assert.equal(await evaluate(shown), others[1]);
    await settled();
    await assertLayoutClean(evaluate, where("long name in focus"));
  }
});

// UIC-14 (home draft, one per project): the input speaks to one space, says which once something is written, and only the person changes
// it, on the input itself. The words of a new conversation go along; what was already written for the other space comes first.
test("UIC-14: the input keeps speaking to one space whatever is looked at, and its words go along when the person turns it to another", { timeout: 90_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, press, view, open, write, settled, others } = chooser;
  await view(1440);
  await open("/");
  await settled();
  assert.match(await evaluate<string>(`${input}.placeholder`), /目录交互验证/, "the first words it offers are about the project last opened");
  assert.equal(await evaluate(tag), null, "nothing is written, so nothing needs saying");
  await press("End");
  assert.equal(await evaluate(shown), others[2]);
  await write("把周五的发布清单整理出来");
  await waitFor(`(${tag}) === '目录交互验证'`);
  assert.equal(await evaluate("document.querySelector('#chooser-line').checkVisibility({ visibilityProperty: true })"), true, "the line stands beside the names, out of the way of what is being written");
  await aimAt(chooser, others[0]!);
  await waitFor(`${input}.value === '把周五的发布清单整理出来' && (${tag}) === 'Coding 开发沙盒'`);
  assert.equal(await evaluate(shown), others[0], "and the name comes into focus");
  await write("，先看测试");
  await aimAt(chooser, "personal");
  await waitFor(`${input}.value === '把周五的发布清单整理出来，先看测试' && (${tag}) === '我的工作台'`);
  // The personal space keeps these; the project they were first written for has none of them left.
  await open("/");
  await settled();
  assert.equal(await evaluate(`${input}.value`), "");
  await write("再加一件");
  await aimAt(chooser, "personal");
  await waitFor(`${input}.value === '把周五的发布清单整理出来，先看测试\\n再加一件'`);
  assert.equal(await evaluate(selected), "personal");
  // A long line in the bar stays inside it, whatever the width.
  await write("再补一句很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长的话，看看输入框会不会顶到旁边的按钮".repeat(2));
  for (const width of [1440, 768, 390]) { await view(width, 900); await assertLayoutClean(evaluate, `a long line in the bar · ${width}`); }
});

test("what is attached stays with the space it was attached for, and the menu says why; a conversation that opens brings its name into focus and keeps its own keys", { timeout: 90_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, click, press, view, open, settled, projectId, others } = chooser;
  await view(1440);
  await open("/");
  await settled();
  await press("End");
  assert.equal(await evaluate(shown), others[2]);
  // Opened with something for it, as a page hands it over: the conversation is about the space the input speaks to.
  await evaluate("document.dispatchEvent(new CustomEvent('molis:assistant-open', { detail: { materials: [{ title: '排班表', text: '周六三个人' }] } }))");
  await waitFor(`!document.querySelector('[data-assistant-panel]').hidden && ${shown} === ${JSON.stringify(projectId)}`);
  // Words pressed in the conversation leave the focus on the page. Its keys are not the names' then.
  await click("[data-assistant-empty]");
  await evaluate("document.activeElement.blur()");
  await press("ArrowDown"); await press("Enter");
  assert.deepEqual([await evaluate(shown), await evaluate("location.pathname")], [projectId, "/"]);
  await evaluate(`${input}.focus(); ${input}.value = '照这份排'; ${input}.dispatchEvent(new Event('input', { bubbles: true }))`);
  await click("[data-assistant-composer] [data-composer-receiver]");
  await waitFor("document.querySelector('[data-assistant-send-to]:popover-open')?.textContent.includes('附件已关联「目录交互验证」。要切换，请先移除附件。')");
  assert.equal(await evaluate("document.querySelectorAll('[data-assistant-send-to]:popover-open [data-space]').length"), 0);
});

test("sixty projects scroll in their own place, the keys keep the one in focus in view, and the frame never moves", { timeout: 180_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, origin } = browser;
  for (let index = 1; index <= 60; index++) await createProject(browser.web, `项目 ${String(index).padStart(2, "0")}`);
  const press = async (key: string) => {
    const codes: Record<string, number> = { End: 35, Home: 36, ArrowDown: 40 };
    await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code: key, windowsVirtualKeyCode: codes[key] }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: codes[key] }, sessionId);
  };
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  for (const width of [1440, 390]) {
    await command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 }, sessionId);
    await navigate(() => command("Page.navigate", { url: origin + "/" }, sessionId));
    await waitFor("document.querySelectorAll('.credits .credit').length === 62 && document.querySelector('.credits').dataset.more === 'end'");
    const frame = await evaluate<{ title: number; bar: number; line: number }>("({ title: document.querySelector('.arrival-titlebar').getBoundingClientRect().top, bar: document.querySelector('.arrival-bar').getBoundingClientRect().top, line: document.querySelector('#chooser-line').getBoundingClientRect().bottom })");
    await press("End");
    await waitFor(`${shown} === [...document.querySelectorAll('.credit')].at(-1).dataset.id`);
    const inView = await evaluate<{ row: boolean; page: number; title: number; bar: number; line: number }>(`(() => {
      const list = document.querySelector('.credits').getBoundingClientRect(), row = document.querySelector('.credit[aria-current]').getBoundingClientRect();
      return { row: row.top >= list.top - 1 && row.bottom <= list.bottom + 1, page: document.documentElement.scrollTop + document.body.scrollTop,
        title: document.querySelector('.arrival-titlebar').getBoundingClientRect().top, bar: document.querySelector('.arrival-bar').getBoundingClientRect().top, line: document.querySelector('#chooser-line').getBoundingClientRect().bottom };
    })()`);
    assert.deepEqual(inView, { row: true, page: 0, ...frame }, `the last project is in view and nothing else moved at ${width}`);
    await assertLayoutClean(evaluate, `sixty projects, last in focus · ${width}`);
    await press("Home");
    assert.ok(await evaluate("document.querySelector('.credits').scrollTop === 0"), "Home brings the top back");
  }
});

test("a project list that could not be read still opens on the personal space, and the line says so until it is read", { timeout: 90_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, navigate, click, view, command, sessionId, origin, server } = chooser;
  for (const width of [1440, 390]) {
    await view(width, 900);
    await navigate(() => command("Page.navigate", { url: origin + "/health" }, sessionId));
    // The page's own read (`catalog.listPartitions()`) fails once, from its request on: the browser's request for an icon reads the same list.
    server.prependListener("request", function failTheRead(request) {
      if (request.url !== "/") return;
      server.off("request", failTheRead);
      t.mock.method(ProjectService.prototype, "partitions", () => {
        throw new ActionError("actions.service_unavailable", "The project list is temporarily unavailable", { text_key: "" });
      }, { times: 1 });
    });
    await chooser.open();
    assert.deepEqual(await evaluate(rowIds), ["personal"], "not a claim that there are no projects");
    assert.match(await evaluate<string>("document.querySelector('#chooser-line [role=alert]').textContent"), /未能读取项目列表，我的工作台仍可正常使用。/);
    assert.equal(await evaluate("!!document.querySelector('#chooser-line [data-act=reload-list]')"), true, "with a way to try again");
    await assertLayoutClean(evaluate, `the list could not be read · ${width}`);
    if (width === 1440) {
      const words = "记一下周五的私人行程";
      await chooser.write(words);
      await waitFor(`(${tag}) === '我的工作台'`);
      await click("#chooser-line [data-act=reload-list]");
      await waitFor(`${shown} === '${chooser.projectId}'`);
      assert.deepEqual(await evaluate(`[${selected}, ${tag}, ${input}.value]`), ["personal", "我的工作台", words]);
      await aimAt(chooser, chooser.others[0]!);
      await waitFor(`(${tag}) === 'Coding 开发沙盒' && ${input}.value === ${JSON.stringify(words)}`);
      await chooser.open();
      assert.deepEqual([await evaluate(selected), await evaluate(shown)], [chooser.projectId, chooser.projectId]);
    }
  }
  await navigate(() => click("#row-personal"));
  assert.equal(await evaluate("location.pathname"), "/projects/personal/");
});

test("a Home with no project has the workbench followed by project creation", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, "empty", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { origin, sessionId, command, evaluate, waitFor, click, navigate } = browser;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + "/onboarding" }, sessionId));
  // The opening is no step to pass over; the way past the guide is there from its first question on.
  await waitFor("!!document.querySelector('.opening.is-ready') && document.querySelector('.arrival-bar .bar-end button')?.checkVisibility()");
  await click(".arrival-bar .bar-end button");
  await waitFor("document.querySelector('#cx-skip').checkVisibility()");
  await navigate(() => click("#cx-skip"));
  // Leaving the first run goes back to the person's own space with its card; only 「以后再说」 puts it off, and then the way in is the chooser.
  assert.equal(await evaluate("location.pathname"), "/projects/personal/");
  await click("[data-first-run-later]");
  await waitFor("!document.querySelector('[data-first-run]')");
  await navigate(() => command("Page.navigate", { url: origin + "/" }, sessionId));
  await waitFor(`document.querySelector('.credit-letter') && ${shown} === 'personal'`);
  assert.deepEqual(await evaluate<string[]>(rowIds), ["personal", "new"]);
  assert.equal(await evaluate(selected), "personal", "what is written here goes to the personal space");
  assert.equal(await evaluate("document.querySelector('#chooser-line').textContent.trim()"), zh("workbench.project-line.begin-personal"));
  assert.equal(await evaluate("document.querySelectorAll('[data-act=new]').length"), 0, "it is not offered twice");
  await assertLayoutClean(evaluate, "an empty Home at 1440");
  await navigate(() => click("#row-new"));
  assert.equal(await evaluate("location.pathname"), "/onboarding");
  assert.equal(await evaluate("document.body.dataset.onboardingMode"), "new_project");
});

const SCREENS: Array<{ name: string; width: number; height?: number }> = [
  { name: "1920", width: 1920, height: 1080 }, { name: "1440", width: 1440 }, { name: "1280", width: 1280, height: 720 }, { name: "1024", width: 1024, height: 700 },
  { name: "900", width: 900, height: 700 }, { name: "768", width: 768, height: 800 }, { name: "600", width: 600, height: 800 }, { name: "390 phone", width: 390, height: 844 }, { name: "375 phone", width: 375, height: 667 }, { name: "320 phone", width: 320, height: 568 }, { name: "phone, sideways", width: 667, height: 375 },
];

// K05-02: landscape phones keep every action of the list visible and reachable.
test("every state of the project list lays out cleanly at every width, in light and dark: nothing overlaps, is cut off, or out of reach", { timeout: 600_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, press, view, open, settled, command, sessionId, others } = chooser;
  await markWideWindowNative(command, sessionId);
  await chooser.openInHost(others[2]!);
  for (const scheme of ["light", "dark"] as const) {
    for (const { name, width, height } of SCREENS) {
      const where = (state: string) => `${state} · ${name} · ${scheme}`;
      await view(width, height ?? 900, scheme);
      await open("/");
      await settled();
      await assertLayoutClean(evaluate, where("project in focus"));
      await press("ArrowUp");
      await waitFor(`${lineText}.includes('不属于任何项目的资料与临时工作')`);
      await assertLayoutClean(evaluate, where("personal space in focus"));
      // The long name wraps in its own column.
      await press("ArrowDown"); await press("ArrowDown"); await press("ArrowDown");
      assert.equal(await evaluate(shown), others[1]);
      await settled();
      await assertLayoutClean(evaluate, where("long name in focus"));
      await press("k", 4);
      await waitFor("document.querySelector('[data-global-search-dialog]').open");
      await command("Input.insertText", { text: LONG_QUERY }, sessionId);
      await waitFor("document.querySelector('[data-global-search-create]')", 20_000);
      // A dialog covers what is behind it by design, so it is looked at by itself: inside the window, and nothing running out of it.
      assert.deepEqual(await evaluate(`(() => { const dialog = document.querySelector('[data-global-search-dialog]'), box = dialog.getBoundingClientRect();
        return [box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight, [...dialog.querySelectorAll('*')].filter(one => one.checkVisibility() && one.getBoundingClientRect().right > box.right + 1).map(one => one.className)]; })()`), [true, []], where("nothing found"));
      // A project that is open and was never read is the only one with something to wait for.
      chooser.remember();
      await open("/", "hold");
      await press("End");
      await waitFor("document.querySelector('#chooser-line [aria-busy=true]')");
      await assertLayoutClean(evaluate, where("line on its way"));
      chooser.remember();
      await open("/", "fail");
      await press("End");
      await waitFor("document.querySelector('#chooser-line [data-act=retry-line]')");
      await assertLayoutClean(evaluate, where("line unreadable"));
    }
  }
});
