import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { MolisWorkProjectCatalog } from "@molis-ai/molis-work-app-local-host";
import { addProjectPlugin, createProject } from "@molis-ai/molis-work-test-kit/local-host-http";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PROJECT_ARRIVAL_RELATIVE_PATH } from "../apps/local-host/dist/project-arrival.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pageText } from "./fixtures/page-text.js";

const chrome = sharedGoalChrome();
import { assertLayoutClean } from "./fixtures/layout-audit.js";
import { NATIVE_WINDOW_MARK } from "./fixtures/native-window.js";

/** The width sweeps treat windows from 760px up as the desktop app's window (what `desktop=1` used to say); the mark cannot be removed from a session, so it is applied per page by width. */
const markWideWindowNative = (command: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<unknown>, sessionId: string) =>
  command("Page.addScriptToEvaluateOnNewDocument", { source: `if (innerWidth >= 760) {${NATIVE_WINDOW_MARK}}` }, sessionId);
import { renderMolisWorkProjectIndex } from "./workbench-renderer-fixture.js";
import { openCogniaStore } from "./fixtures/plugin-home-stores.js";

// The project chooser in a real browser (specs/archive/project-arrival-flow): the directory on the desk, the brief on the sheet,
// one bar below. These follow a person through it — what is preselected, what the keys do, what an empty search or an
// unreadable brief says — and check at every width that nothing sits on anything else.

const LONG_NAME = "一个名字特别特别长的项目——用来确认目录里的名字不会顶到右边的计数和状态，也不会把整行撑破";
/** Words the page itself says, in Chinese: none of them may show in English. */
const CHINESE_CHROME = ["新建项目", "进入项目", "进入个人空间", "预览中", "回车进入", "搜索项目", "按最近打开", "当前目标", "最近打开", "还没打开过", "项目和文档保存在这台电脑", "暂停标题动画", "后台任务", "个人空间"];
/** What someone might type into the search and find nothing: long enough to test the sheet's wrapping and its buttons. */
const LONG_QUERY = "没有这个项目的名字，也没有任何和它沿着相近的叫法".repeat(2);
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

/** The seeded project (with goals), three empty ones, and the chooser's own memory of when each was opened. */
async function openChooser(t: TestContext) {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return null;
  const { homeDirectory, projectId } = browser;
  const others: string[] = [];
  for (const name of ["Coding 开发沙盒", LONG_NAME, "Footballnia"]) others.push((await createProject(browser.web, name)).project_id);
  // PEQ-02: Goals is off on new projects by default; enable it on the first empty project so the chooser shows a publisher with no progress yet.
  await addProjectPlugin(browser.web, others[0]!, builtinPluginUuid("goals"));
  mkdirSync(join(homeDirectory, "config"), { recursive: true });
  const memory = { schema_version: 1, last_project_id: projectId!, projects: {
    [projectId!]: { last_opened_at: hoursAgo(2), description: "把目录交互的每一步都在真实浏览器里走一遍，确认它们顺手。" },
    [others[0]!]: { last_opened_at: hoursAgo(30), description: null },
    [others[1]!]: { last_opened_at: hoursAgo(200), description: null },
  } };
  writeFileSync(join(homeDirectory, PROJECT_ARRIVAL_RELATIVE_PATH), JSON.stringify(memory));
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
  // A brief the page is told to hold, fail, or let through: the sheet's other states. Installed before the page's own
  // scripts run, and switchable in the page that is open (a retry after a failure reads the real one).
  let installed: string | null = null;
  const briefs = async (mode: "pass" | "hold" | "fail") => {
    if (installed) await command("Page.removeScriptToEvaluateOnNewDocument", { identifier: installed }, sessionId);
    installed = mode === "pass" ? null : (await command<{ identifier: string }>("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
      window.__briefMode = ${JSON.stringify(mode)};
      const real = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = String(input?.url ?? input);
        if (!/\\/api\\/projects\\/[^/]+\\/brief/.test(url) || window.__briefMode === 'pass') return real(input, init);
        if (window.__briefMode === 'fail') return Promise.reject(new TypeError('Failed to fetch'));
        return new Promise(() => {});
      };
    })()` }, sessionId)).identifier;
    await evaluate(`window.__briefMode = ${JSON.stringify(mode)}`);
  };
  const open = async (path = "/", mode: "pass" | "hold" | "fail" = "pass") => {
    await briefs(mode);
    await navigate(() => command("Page.navigate", { url: origin + path }, sessionId));
  };
  const settled = () => waitFor("document.querySelector('#chooser-detail .mw-brief') && document.querySelector('#chooser-detail .mw-brief').getAttribute('aria-busy') !== 'true'", 8_000);
  return { ...browser, projectId: projectId!, others, press, view, briefs, open, settled, homeDirectory };
}

const selected = "document.querySelector('.chooser').dataset.selected";
const rowIds = "[...document.querySelectorAll('.chooser-dir [role=option]')].map(row => row.dataset.id)";

test("the chooser opens on the project last opened, shows its brief, and Enter goes in", { timeout: 90_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, navigate, press, view, open, settled, projectId, others, homeDirectory } = chooser;
  await view(1440);
  await chooser.command("Network.enable", {}, chooser.sessionId);
  const reads: string[] = [];
  const routes = ["/api/assistant/surface-kinds", "/api/assistant/executors"];
  t.after(chooser.on("Network.requestWillBeSent", ({ request }) => {
    const { pathname } = new URL((request as { url: string }).url);
    if (routes.some(route => pathname.endsWith(route))) reads.push(pathname);
  }));
  await open("/");
  await waitFor("document.querySelectorAll('.chooser-dir [role=option]').length === 5");
  await waitFor(`${JSON.stringify(routes)}.every(route => performance.getEntriesByType("resource").some(entry => new URL(entry.name).pathname.endsWith(route)))`);
  assert.deepEqual(reads.sort(), routes.map(route => "/projects/" + encodeURIComponent(projectId) + route).sort(),
    "the first assistant reads use the selected project exactly once, including canceled attempts");
  // Personal space first, then by when each was opened; the one never opened (the seeded order's last) comes after the rest.
  assert.deepEqual(await evaluate<string[]>(rowIds), ["personal", projectId, others[0], others[1], others[2]]);
  assert.equal(await evaluate(selected), projectId);
  await settled();
  assert.equal(await evaluate("document.querySelector('#chooser-detail .mw-brief__title').textContent"), "目录交互验证");
  assert.match(await evaluate<string>("document.querySelector('#chooser-detail .mw-brief__desc').textContent"), /真实浏览器里走一遍/, "the sentence kept at creation introduces it");
  assert.match(await evaluate<string>("document.querySelector('#chooser-detail').textContent"), /当前目标/);
  assert.match(await evaluate<string>("document.querySelector('.arrival-bar .mw-bar-context').textContent"), /目录交互验证[\s\S]*预览中 · 回车进入/);
  assert.equal(await evaluate("document.querySelector('.arrival-bar [data-act=enter] .mw-btn__key').textContent"), "↵");
  // The row says what the brief found, so looking down the list needs no clicking.
  assert.match(await evaluate<string>("document.querySelector('#row-' + CSS.escape(" + JSON.stringify(projectId) + ") + ' .mw-dir-row__count')?.textContent ?? ''"), /^\d+\/\d+$/);
  await navigate(() => press("Enter"));
  assert.equal(await evaluate("location.pathname + location.search"), `/projects/${projectId}/`);
  // Going in is what the chooser remembers: the same project is preselected next time, with a fresh stamp.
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
    zh: ["本机服务暂时不可用", "稍等片刻后重试。如果还是打不开，请重新打开 Molis Work。", "重试"],
    en: ["The local service is temporarily unavailable", "Wait a moment and try again. If the page still won’t open, reopen Molis Work.", "Retry"],
  };
  for (const [lang, width, scheme] of [["zh", 1440, "light"], ["en", 680, "light"], ["en", 390, "dark"]] as const) {
    const [heading, guidance, retry] = words[lang];
    await setViewport(width, 900, width < 600);
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] }, sessionId);
    await command("Network.setCookie", { name: "molis_work_locale", value: lang, url: origin }, sessionId);
    await navigate(() => command("Page.navigate", { url }, sessionId));
    assert.deepEqual(documents.at(-1), { status: 503, mimeType: "text/html" });
    assert.equal(await evaluate("document.documentElement.lang"), lang === "zh" ? "zh-CN" : "en");
    assert.equal(await evaluate("document.querySelector('main h2')?.innerText"), heading);
    assert.equal(await evaluate("document.querySelector('main p')?.innerText"), guidance);
    assert.equal(await evaluate("document.querySelector('main a[href]')?.innerText"), retry);
    assert.equal(await evaluate("[...document.querySelectorAll('main h2, main p, main a[href]')].every(node => node.checkVisibility())"), true);
    assert.doesNotMatch(await evaluate<string>("document.documentElement.outerHTML"), /actions\.service_unavailable|synthetic catalog failure|catalog\.sqlite/u);
    if (width < 600) assert.ok(await evaluate<number>("document.querySelector('main a[href]').getBoundingClientRect().height") >= 44);
    await assertLayoutClean(evaluate, `workbench 503 (${lang}, ${width}px, ${scheme})`);
  }

  unavailable = false;
  await navigate(() => browser.click("main a[href]"));
  await waitFor(`document.body.dataset.projectId === ${JSON.stringify(projectId)}`);
  assert.equal(await evaluate("location.href"), url);
  assert.equal(documents.at(-1)?.status, 200);
});

test("FSS-36 the project chooser opens sign-in methods in its own language", { timeout: 60_000 }, async t => {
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
    ["en", ["Password", "Email code", "Phone code"], ["Sign in with Google", "Sign in with GitHub"], "Reset password", "Back to sign in"],
    ["zh", ["账号密码", "邮箱验证", "手机验证"], ["使用 Google 登录", "使用 GitHub 登录"], "找回密码", "返回登录"],
  ] as const) {
    await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/locale?lang=${locale}&next=%2F` }, browser.sessionId));
    await browser.waitFor("document.querySelector('.chooser') && document.querySelector('[data-unified-account-link]')");
    const currentProject: unknown = await browser.evaluate(selected);
    assert.equal(await browser.evaluate("document.querySelectorAll('.arrival-titlebar [data-account-link], .arrival-titlebar [data-unified-account-link]').length"), 1);
    await browser.click(".arrival-titlebar [data-account-link]");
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
    assert.equal(await browser.evaluate("document.activeElement?.matches('.arrival-titlebar [data-account-link]')"), true);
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

test("a returning person's first look in a session types the name in the titlebar and never stands in the way; later looks do not replay it", { timeout: 90_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, command, sessionId, waitFor, navigate, press, view, open, projectId } = chooser;
  await view(1440);
  // The page's motion rests under automation and reduced motion; this is about the motion itself.
  await command("Page.addScriptToEvaluateOnNewDocument", { source: "Object.defineProperty(navigator, 'webdriver', { get: () => false });" }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] }, sessionId);
  const wordmark = "document.querySelector('.arrival-titlebar .mw-wordmark').dataset.state";
  // The typing lasts under three seconds, which a loaded runner can spend between the navigation and the first look; the page's
  // animation clock runs at a twentieth while the test looks, so what it sees is the page's state and not the runner's speed.
  await command("Animation.enable", {}, sessionId);
  const clock = (playbackRate: number) => command("Animation.setPlaybackRate", { playbackRate }, sessionId);
  await clock(0.05);
  await open("/");
  assert.equal(await evaluate(wordmark), "typing", "a new session starts with the name being typed");
  assert.ok(await evaluate("!!document.querySelector('.arrival-titlebar [data-caption]')"), "and the caption beside it");
  await clock(1);
  await waitFor(`${wordmark} === 'done'`, 8_000);
  await open("/");
  assert.equal(await evaluate(wordmark), "done", "the same session finds it already typed");
  // Typing is never in the way: a fresh session and Enter at once goes in.
  await evaluate("sessionStorage.clear()");
  await clock(0.05);
  await open("/");
  assert.equal(await evaluate(wordmark), "typing");
  await navigate(() => press("Enter"));
  await clock(1);
  assert.equal(await evaluate("location.pathname"), `/projects/${projectId}/`);
});

test("the arrow keys move through the directory and the brief and the bar follow; Enter goes in to the one in view", { timeout: 90_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, navigate, press, view, open, settled, others, projectId } = chooser;
  await view(1440);
  await open("/");
  await settled();
  await evaluate("document.querySelector('.chooser-dir [aria-selected=true]').focus()");
  await press("ArrowDown");
  assert.equal(await evaluate(selected), others[0], "down moves to the next project");
  await waitFor("document.querySelector('#chooser-detail .mw-brief__title')?.textContent === 'Coding 开发沙盒'");
  await settled();
  assert.match(await evaluate<string>("document.querySelector('.arrival-bar .mw-bar-context strong').textContent"), /Coding 开发沙盒/);
  assert.equal(await evaluate("document.activeElement.dataset.id"), others[0], "focus travels with the selection");
  // Progress a plugin publishes with nothing in it draws no focus and no count (M2): what to start with is that plugin's to say on its page.
  assert.equal(await evaluate<boolean>("Boolean(document.querySelector('#chooser-detail .mw-brief__focus'))"), false, "a project with no progress shows no zero");
  await press("End");
  assert.equal(await evaluate(selected), others[2]);
  await press("Home");
  assert.equal(await evaluate(selected), "personal");
  await waitFor("document.querySelector('#chooser-detail .mw-brief__title')?.textContent === '个人空间'");
  assert.equal(await evaluate("document.querySelector('.arrival-bar [data-act=enter] [data-slot=button-label]').textContent"), "进入个人空间");
  await press("ArrowDown");
  assert.equal(await evaluate(selected), projectId);
  await navigate(() => press("Enter"));
  assert.equal(await evaluate("location.pathname"), `/projects/${projectId}/`);
});

test("moving quickly down the directory asks the Host for the project it stops on, not for every one it passes", { timeout: 90_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, view, open, settled, others } = chooser;
  await view(1440);
  await open("/");
  await settled();
  await evaluate(`(() => {
    window.__briefCalls = [];
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => { const url = String(input?.url ?? input); if (/\\/api\\/projects\\/[^/]+\\/brief/.test(url)) window.__briefCalls.push(decodeURIComponent(url)); return real(input, init); };
  })()`);
  // Keep the rapid burst and its immediate feedback in one browser task: CDP round trips can outlast the 160 ms settle window.
  // These synthetic keys exercise the production handler; the adjacent navigation test keeps native CDP keyboard coverage.
  const burst = await evaluate<{ selected: string; loading: boolean }>(`(() => {
    document.querySelector('.chooser-dir [aria-selected=true]').focus();
    for (let step = 0; step < 3; step++) document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'ArrowDown', code: 'ArrowDown', bubbles: true, cancelable: true,
    }));
    return { selected: document.querySelector('.chooser').dataset.selected, loading: !!document.querySelector('#chooser-detail .mw-brief--loading') };
  })()`);
  assert.equal(burst.selected, others[2], "three rows down");
  assert.ok(burst.loading, "the sheet answers at once with what is known");

  await waitFor("document.querySelector('#chooser-detail .mw-brief__title')?.textContent === 'Footballnia'");
  await settled();
  const calls = await evaluate<string[]>("window.__briefCalls");
  assert.equal(calls.length, 1, `one read for the project it stopped on: ${JSON.stringify(calls)}`);
  assert.match(calls[0]!, new RegExp(`/api/projects/${others[2]}/brief`));
});

test("search narrows the directory, ⌘K reaches it from anywhere, and nothing found offers a new project of that name", { timeout: 90_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, navigate, click, press, view, open, settled } = chooser;
  await view(1440);
  await open("/");
  await settled();
  await press("k", 4); // ⌘K on a Mac keyboard (Meta)
  assert.equal(await evaluate("document.activeElement.id"), "chooser-q");
  await chooser.command("Input.insertText", { text: "foot" }, chooser.sessionId);
  await waitFor("[...document.querySelectorAll('.chooser-dir [role=option]')].filter(row => !row.hidden).length === 1");
  assert.equal(await evaluate("document.querySelector('.chooser-dir [role=option]:not([hidden])').dataset.name"), "Footballnia");
  assert.equal(await evaluate("[...document.querySelectorAll('.chooser-dir [data-slot=directory-heading]')].filter(heading => !heading.hidden).length"), 1, "a heading with nothing under it goes quiet");
  assert.equal(await evaluate(selected), await evaluate("document.querySelector('.chooser-dir [role=option]:not([hidden])').dataset.id"), "the one left is the one in view");
  await settled();
  assert.equal(await evaluate("document.querySelector('#chooser-detail .mw-brief__title').textContent"), "Footballnia");
  // Nothing matches: the sheet says so and offers the name as a new project; the bar can no longer go in.
  await chooser.command("Input.insertText", { text: "不存在的" }, chooser.sessionId);
  await waitFor("document.querySelector('#chooser-detail .brief-none')");
  assert.match(await evaluate<string>("document.querySelector('#chooser-detail').textContent"), /没有叫「foot不存在的」的项目/);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('#chooser-detail .mw-btn--primary, .arrival-bar .bar-end .mw-btn--primary')].map(b => b.dataset.act)"), ["new-named"]);
  assert.equal(await evaluate("document.querySelector('.arrival-bar [data-act=enter]').getAttribute('aria-disabled')"), "true");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.arrival-bar [data-act=enter]')).opacity"), "0.42", "and looks as unavailable as it is");
  assert.equal(await evaluate("document.querySelector('[data-chooser-none]').hidden"), false);
  await navigate(() => click("#chooser-detail [data-act=new-named]"));
  assert.equal(await evaluate("location.pathname"), "/onboarding");
  assert.equal(await evaluate("new URLSearchParams(location.search).get('name')"), "foot不存在的");
  assert.equal(await evaluate("new URLSearchParams(location.search).get('mode')"), "new-project");
});

test("BCS-01 BCS-02 BCS-03: the chooser searches the person's own content in the workbench's dialog; Escape returns to its button, ⌘K to the filter, and a hit opens in the personal space without opening the project in view", { timeout: 120_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, navigate, click, press, view, open, settled, command, sessionId, homeDirectory, others } = chooser;
  // The personal space starts with Schedule only (decision 66): the person adds Knowledge there before it holds anything to find.
  await addProjectPlugin(chooser.web, PERSONAL_SPACE_PROJECT_ID, builtinPluginUuid("cognia"));
  const store = openCogniaStore(homeDirectory);
  try { store.createMaterial({ title: "个人知识：鲸落", body: "鲸落是深海生态的重要养分来源" }); } finally { store.close(); }
  await view(1440);
  await open("/");
  await settled();
  // BCS-01: the button sits under the project filter, as wide as it.
  const box = (selector: string) => evaluate<{ top: number; bottom: number; width: number; height: number }>(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, width: r.width, height: r.height }; })()`);
  const [filter, button] = [await box(".chooser-search"), await box(".chooser-personal-search")];
  assert.ok(button.top >= filter.bottom, `under the filter: ${JSON.stringify({ filter, button })}`);
  assert.ok(Math.abs(button.width - filter.width) <= 1, "as wide as the filter");
  assert.equal(await evaluate("document.querySelector('.chooser-personal-search').textContent.trim()"), "搜索全部内容");
  // The filter and the project in view stay as they were while the dialog comes and goes.
  await click("#chooser-q");
  await command("Input.insertText", { text: "foot" }, sessionId);
  await waitFor(`document.querySelector('.chooser').dataset.selected === ${JSON.stringify(others[2])}`);
  await settled();
  // The search's program is not in the list's document, read on every visit: it comes on the first press of the button, and a fetch
  // that fails says so under it and leaves the next press to try again (user 2026-11-12).
  assert.equal(await evaluate("Boolean(globalThis.__CHOOSER_SEARCH__) || [...document.scripts].some(script => script.src.endsWith('/assets/molis-work-chooser-search.js'))"), false,
    "nothing of the search's program before the first press");
  await command("Network.enable", {}, sessionId);
  await command("Network.setBlockedURLs", { urls: ["*/assets/molis-work-chooser-search.js"] }, sessionId);
  try {
    await click(".chooser-personal-search");
    await waitFor("!document.querySelector('[data-chooser-search-error]').hidden && !document.querySelector('.chooser-personal-search').hasAttribute('aria-busy')");
    assert.equal(await evaluate("document.querySelector('[data-chooser-search-error]').textContent"), "暂时搜不了，稍后再试");
    assert.equal(await evaluate("document.querySelector('[data-global-search-dialog]').open"), false);
  } finally { await command("Network.setBlockedURLs", { urls: [] }, sessionId); }
  await click(".chooser-personal-search");
  await waitFor("document.querySelector('[data-global-search-dialog]').open && document.activeElement === document.querySelector('[data-global-search]')");
  assert.equal(await evaluate("document.querySelector('[data-chooser-search-error]').hidden"), true, "the retry clears the failure");
  assert.equal(await evaluate("document.querySelector('[data-global-search-dialog]').getAttribute('aria-label')"), "搜索全部内容");
  // BLIND-21: from the project list the person searches every open project and their own content, or their own content only.
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-global-search-scope-option]')].filter(option => !option.hidden).map(option => option.dataset.globalSearchScopeOption)"), ["everywhere", "personal"]);
  assert.equal(await evaluate("document.querySelector('[data-global-search-status]').textContent"), "搜索全部项目与个人内容");
  await press("Escape");
  await waitFor("!document.querySelector('[data-global-search-dialog]').open && document.activeElement === document.querySelector('.chooser-personal-search')");
  assert.equal(await evaluate("document.getElementById('chooser-q').value"), "foot");
  assert.equal(await evaluate(selected), others[2]);
  // BCS-03: ⌘K belongs to the filter, even with the dialog open; the late close does not take focus back to the button.
  await click(".chooser-personal-search");
  await waitFor("document.querySelector('[data-global-search-dialog]').open");
  await press("k", 4);
  await waitFor("!document.querySelector('[data-global-search-dialog]').open");
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(await evaluate("document.activeElement.id"), "chooser-q");
  // BCS-02: a personal hit, found from here, opens in the personal space; the project in view is not opened.
  await click(".chooser-personal-search");
  await waitFor("document.querySelector('[data-global-search-dialog]').open");
  await command("Input.insertText", { text: "深海生态" }, sessionId);
  await waitFor("[...document.querySelectorAll('[data-global-search-hit]')].some(hit => hit.textContent.includes('个人知识：鲸落'))", 20_000);
  assert.equal(await evaluate(selected), others[2], "searching does not change the project in view");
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
  await waitFor("document.activeElement.id === 'chooser-q'");
  await evaluate("window.__releaseSearch(); true");
  await waitFor("window.__released");
  await evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
  assert.deepEqual(await evaluate("[location.pathname, document.activeElement.id, document.activeElement.value]"), ["/", "chooser-q", "foot"]);
  await click(".chooser-personal-search");
  await waitFor("document.querySelector('[data-global-search-dialog]').open");
  await command("Input.insertText", { text: "深海生态" }, sessionId);
  await waitFor("document.querySelector('[data-global-search-hit]')");
  // A typed Enter (a key with its character), which submits the dialog's form as a person's would.
  await navigate(() => command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }, sessionId));
  assert.match(await evaluate<string>("location.pathname"), /^\/projects\/personal\//);
  const memory = JSON.parse(readFileSync(join(homeDirectory, PROJECT_ARRIVAL_RELATIVE_PATH), "utf8")) as { projects: Record<string, { last_opened_at?: string | null }> };
  assert.ok(!memory.projects[others[2]!]?.last_opened_at, "the project in view was only previewed");
});

test("BCS-01: on a phone the personal search keeps its words and a 44px target", { timeout: 60_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, view, open, settled } = chooser;
  await view(390, 844);
  await chooser.command("Emulation.setTouchEmulationEnabled", { enabled: true }, chooser.sessionId);
  await open("/");
  await settled();
  assert.ok(await evaluate("matchMedia('(pointer: coarse)').matches && [...document.querySelectorAll('.chooser-dir [role=option]')].every(row => row.getBoundingClientRect().height >= 44)"));
  assert.ok(await evaluate<number>("document.querySelector('.chooser-personal-search').getBoundingClientRect().height") >= 44);
  assert.notEqual(await evaluate("getComputedStyle(document.querySelector('.chooser-personal-search [data-slot=button-label]')).display"), "none", "the words stay");
});

test("Escape clears a search and brings the directory back", { timeout: 60_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, press, view, open, settled, command, sessionId } = chooser;
  await view(1440);
  await open("/");
  await settled();
  await evaluate("document.getElementById('chooser-q').focus()");
  await command("Input.insertText", { text: "zzzz" }, sessionId);
  await waitFor("document.querySelector('#chooser-detail .brief-none')");
  await press("Escape");
  await waitFor("[...document.querySelectorAll('.chooser-dir [role=option]')].every(row => !row.hidden) && !document.querySelector('#chooser-detail .brief-none')");
  assert.equal(await evaluate("document.getElementById('chooser-q').value"), "");
  await settled();
});

test("everything on the chooser can be reached with the Tab key, in the order it is read, and the way in is one Tab away from the list", { timeout: 90_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, command, sessionId, view, open, settled, projectId } = chooser;
  await view(1440);
  await open("/");
  await settled();
  const tab = async () => {
    await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 }, sessionId);
    await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 }, sessionId);
    return evaluate<string>(`(() => { const a = document.activeElement; if (!a || a === document.body) return ''; return a.id || a.dataset.act || a.getAttribute('aria-label') || a.className.split(' ')[0] || a.tagName; })()`);
  };
  // One lap: from the first stop until the way in has been reached.
  const visited: string[] = [];
  for (let step = 0; step < 30 && !visited.includes("enter"); step++) { const at = await tab(); if (at && visited.at(-1) !== at) visited.push(at); }
  const at = (name: string) => visited.indexOf(name);
  for (const name of ["chooser-q", `row-${projectId}`, "chooser-detail", "new", "enter"]) assert.ok(at(name) >= 0, `${name} can be reached: ${JSON.stringify(visited)}`);
  assert.ok(at("chooser-q") < at(`row-${projectId}`) && at(`row-${projectId}`) < at("chooser-detail") && at("chooser-detail") < at("new") && at("new") < at("enter"),
    `the search, the selected project, its sheet (which scrolls), then the way in: ${JSON.stringify(visited)}`);
  assert.equal(visited.filter(name => name.startsWith("row-")).length, 1, `the list is one stop (the selected row), the arrows do the rest: ${JSON.stringify(visited)}`);
  assert.ok(visited.some(name => /助理|assistant/i.test(name)), `the Assistant's line is reachable: ${JSON.stringify(visited)}`);
  // Each stop shows where it is.
  await evaluate("document.getElementById('chooser-q').focus()");
  assert.notEqual(await evaluate("getComputedStyle(document.getElementById('chooser-q').closest('.mw-input-group')).boxShadow"), "none", "the focused search has a ring");
  assert.equal(await evaluate("getComputedStyle(document.getElementById('chooser-q')).boxShadow"), "none", "and the field inside it adds no second one");
});

test("the personal space opens from the chooser without a project in view", { timeout: 60_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, navigate, click, view, open, settled } = chooser;
  await view(1440);
  await open("/");
  await settled();
  await click("#row-personal");
  await waitFor("document.querySelector('#chooser-detail .mw-brief__title')?.textContent === '个人空间'");
  await settled();
  assert.match(await evaluate<string>("document.querySelector('#chooser-detail').textContent"), /不属于任何项目的资料和工作/);
  assert.doesNotMatch(await evaluate<string>("document.querySelector('#chooser-detail').textContent"), /当前目标|还没有项目描述/);
  await navigate(() => click(".arrival-bar [data-act=enter]"));
  assert.equal(await evaluate("location.pathname"), "/projects/personal/");
});

test("a brief that cannot be read says so where it would be, the project still opens, and retry reads it again", { timeout: 90_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, navigate, click, view, open, briefs, projectId } = chooser;
  await view(1440);
  await open("/", "fail");
  await waitFor("document.querySelector('#chooser-detail .mw-brief--error')");
  assert.match(await evaluate<string>("document.querySelector('#chooser-detail').textContent"), /项目简介暂时读不到/);
  assert.equal(await evaluate("document.querySelector('.arrival-bar [data-act=enter]').getAttribute('aria-disabled')"), null, "the way in stays open");
  await briefs("pass");
  await click("#chooser-detail [data-act=retry-brief]");
  await waitFor("document.querySelector('#chooser-detail .mw-brief:not(.mw-brief--error):not(.mw-brief--loading)')");
  assert.equal(await evaluate("document.querySelector('#chooser-detail .mw-brief__title').textContent"), "目录交互验证");
  await navigate(() => click(".arrival-bar [data-act=enter]"));
  assert.equal(await evaluate("location.pathname"), `/projects/${projectId}/`);
});

// K05-01: the personal-space primary action remains on screen in longer translations.
test("in English the chooser lays out cleanly too: longer words, the same room", { timeout: 300_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, click, view, open, settled, command, sessionId, origin, others } = chooser;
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
    await assertLayoutClean(evaluate, where("project in view"));
    await click("#row-personal");
    await waitFor("document.querySelector('#chooser-detail .mw-brief__title')?.textContent === 'Personal space'");
    await settled();
    await assertLayoutClean(evaluate, where("personal space in view"));
    await click(`#row-${others[1]}`);
    await settled();
    await assertLayoutClean(evaluate, where("long name in view"));
    await evaluate("document.getElementById('chooser-q').focus()");
    await command("Input.insertText", { text: LONG_QUERY }, sessionId);
    await waitFor("document.querySelector('#chooser-detail .brief-none')");
    await assertLayoutClean(evaluate, where("nothing found"));
  }
});

// UIC-14 (home draft, one per project): words typed while a project is in view, another project chosen and the first chosen
// again, are where they were left; the personal space has its own, and no project's words follow the person into another.
test("UIC-14: the Assistant in the bar speaks for the project in view, and keeps a draft for each one", { timeout: 90_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, click, view, open, settled, command, sessionId, others, projectId } = chooser;
  await view(1440);
  await open("/");
  await settled();
  const placeholder = () => evaluate<string>("document.querySelector('[data-assistant-composer] .mw-composer__input').placeholder");
  assert.match(await placeholder(), /目录交互验证/, "the first words it offers are about the project in view");
  await evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').focus()");
  await command("Input.insertText", { text: "把周五的发布清单整理出来" }, sessionId);
  await click(`#row-${others[0]}`);
  await waitFor("document.querySelector('#chooser-detail .mw-brief__title')?.textContent === 'Coding 开发沙盒'");
  assert.match(await placeholder(), /Coding 开发沙盒/);
  assert.equal(await evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').value"), "", "another project starts with an empty line");
  await evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').focus()");
  await command("Input.insertText", { text: "先看看沙盒的测试" }, sessionId);
  await click("#row-personal");
  await waitFor("document.querySelector('#chooser-detail .mw-brief__title')?.textContent === '个人空间'");
  assert.match(await placeholder(), /个人空间/);
  assert.equal(await evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').value"), "");
  await click(`#row-${projectId}`);
  await waitFor("document.querySelector('#chooser-detail .mw-brief__title')?.textContent === '目录交互验证'");
  assert.equal(await evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').value"), "把周五的发布清单整理出来", "each project's words are where they were left");
  await click(`#row-${others[0]}`);
  assert.equal(await evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').value"), "先看看沙盒的测试");
  // A long line in the bar stays inside it, whatever the width.
  await evaluate("document.querySelector('[data-assistant-composer] .mw-composer__input').focus()");
  await command("Input.insertText", { text: "再补一句很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长的话，看看输入框会不会顶到旁边的按钮".repeat(2) }, sessionId);
  for (const width of [1440, 768, 390]) { await view(width, 900); await assertLayoutClean(evaluate, `a long line in the bar · ${width}`); }
});

test("sixty projects scroll inside the directory, the keys keep the selection in view, and the frame never moves", { timeout: 180_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, origin, click } = browser;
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
    await waitFor("document.querySelectorAll('.chooser-dir [role=option]').length === 62");
    assert.ok(await evaluate("(() => { const dir = document.querySelector('.chooser-dir'); return dir.scrollHeight > dir.clientHeight; })()"), "the directory is longer than its column and scrolls there");
    const frame = await evaluate<{ title: number; bar: number }>("({ title: document.querySelector('.arrival-titlebar').getBoundingClientRect().top, bar: document.querySelector('.arrival-bar').getBoundingClientRect().top })");
    await evaluate("document.querySelector('.chooser-dir [aria-selected=true]').focus()");
    await press("End");
    await waitFor("document.querySelector('.chooser').dataset.selected === [...document.querySelectorAll('.chooser-dir [role=option]')].at(-1).dataset.id");
    const inView = await evaluate<{ row: boolean; page: number; title: number; bar: number }>(`(() => {
      const dir = document.querySelector('.chooser-dir').getBoundingClientRect(), row = document.querySelector('.chooser-dir [aria-selected=true]').getBoundingClientRect();
      return { row: row.top >= dir.top - 1 && row.bottom <= dir.bottom + 1, page: document.documentElement.scrollTop + document.body.scrollTop,
        title: document.querySelector('.arrival-titlebar').getBoundingClientRect().top, bar: document.querySelector('.arrival-bar').getBoundingClientRect().top };
    })()`);
    assert.deepEqual(inView, { row: true, page: 0, ...frame }, `the last project is in view and nothing else moved at ${width}`);
    await assertLayoutClean(evaluate, `sixty projects, last in view · ${width}`);
    await press("Home");
    await waitFor("document.querySelector('.chooser').dataset.selected === 'personal'");
    assert.ok(await evaluate("document.querySelector('.chooser-dir').scrollTop === 0"), "Home brings the top back");
  }
  // Search reaches into the middle of the list, and ⌘K / Esc come back.
  await evaluate("document.getElementById('chooser-q').focus()");
  await command("Input.insertText", { text: "项目 5" }, sessionId);
  await waitFor("[...document.querySelectorAll('.chooser-dir [role=option]')].filter(row => !row.hidden).length === 10");
  await click("#chooser-q");
});

test("a project list that could not be read still opens on the personal space, with its brief, and says so beside it", { timeout: 90_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, navigate, view, settled, command, sessionId, origin } = chooser;
  for (const width of [1440, 390]) {
    await view(width, 900);
    // The page the Host sends when the catalog does not answer, shown on the real server so its sheet and scripts are the real ones.
    await navigate(() => command("Page.navigate", { url: origin + "/health" }, sessionId));
    const html = renderMolisWorkProjectIndex([], "goals-risk-test-control-token-0123456789", { now: new Date().toISOString(), last_project_id: null, opened: {}, load_error: true });
    await evaluate(`document.open(); document.write(${JSON.stringify(html)}); document.close();`);
    await waitFor("document.querySelector('.chooser-error') && document.querySelector('#chooser-detail .mw-brief')");
    await settled();
    assert.equal(await evaluate("document.querySelector('#chooser-detail .mw-brief__title').textContent"), "个人空间", "the personal space is what there is to look at");
    assert.doesNotMatch(await evaluate<string>("document.querySelector('#chooser-detail').textContent"), /从一个真实项目开始/, "not a claim that there are no projects");
    assert.match(await evaluate<string>("document.querySelector('.chooser-error').textContent"), /项目列表暂时读不到/);
    assert.equal(await evaluate("!!document.querySelector('.chooser-error [data-act=reload-list]')"), true, "with a way to try again");
    assert.equal(await evaluate("document.querySelector('.arrival-bar [data-act=enter] [data-slot=button-label]').textContent"), "进入个人空间");
    await assertLayoutClean(evaluate, `the list could not be read · ${width}`);
  }
});

test("a Home with no project opens on the personal space and offers to begin the first one", { timeout: 60_000 }, async t => {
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
  await waitFor("document.querySelector('#chooser-detail .brief-none')");
  assert.deepEqual(await evaluate<string[]>(rowIds), ["personal"]);
  assert.equal(await evaluate(selected), "personal");
  assert.match(await evaluate<string>("document.querySelector('#chooser-detail').textContent"), /从一个真实项目开始/);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('#chooser-detail .mw-btn--primary, .arrival-bar .bar-end .mw-btn--primary')].map(b => b.dataset.act)"), ["enter"]);
  await assertLayoutClean(evaluate, "an empty Home at 1440");
  await navigate(() => click("#chooser-detail .brief-none__actions a:last-child"));
  assert.equal(await evaluate("location.pathname"), "/onboarding");
  assert.equal(await evaluate("document.body.dataset.onboardingMode"), "new_project");
});

const SCREENS: Array<{ name: string; width: number; height?: number }> = [
  { name: "1920", width: 1920, height: 1080 }, { name: "1440", width: 1440 }, { name: "1280", width: 1280, height: 720 }, { name: "1024", width: 1024, height: 700 },
  { name: "900", width: 900, height: 700 }, { name: "768", width: 768, height: 800 }, { name: "600", width: 600, height: 800 }, { name: "390 phone", width: 390, height: 844 }, { name: "375 phone", width: 375, height: 667 }, { name: "320 phone", width: 320, height: 568 }, { name: "phone, sideways", width: 667, height: 375 },
];

// K05-02: landscape phones keep every chooser action visible and reachable.
// T01-ACCOUNT-ARRIVAL-01: the narrow titlebar has room for both account entries.
test("every state of the chooser lays out cleanly at every width, in light and dark: nothing overlaps, is cut off, or out of reach", { timeout: 600_000 }, async t => {
  const chooser = await openChooser(t);
  if (!chooser) return;
  const { evaluate, waitFor, click, view, open, settled, command, sessionId, others } = chooser;
  await markWideWindowNative(command, sessionId);
  for (const scheme of ["light", "dark"] as const) {
    for (const { name, width, height } of SCREENS) {
      const where = (state: string) => `${state} · ${name} · ${scheme}`;
      await view(width, height ?? 900, scheme);
      await open("/");
      await settled();
      await assertLayoutClean(evaluate, where("project in view"));
      await click("#row-personal");
      await waitFor("document.querySelector('#chooser-detail .mw-brief__title')?.textContent === '个人空间'");
      await settled();
      await assertLayoutClean(evaluate, where("personal space in view"));
      // The long name, in the directory and as the sheet's title.
      await click(`#row-${others[1]}`);
      await waitFor(`document.querySelector('#chooser-detail .mw-brief__title')?.textContent === ${JSON.stringify(LONG_NAME)}`);
      await settled();
      await assertLayoutClean(evaluate, where("long name in view"));
      await evaluate("document.getElementById('chooser-q').focus()");
      await command("Input.insertText", { text: LONG_QUERY }, sessionId);
      await waitFor("document.querySelector('#chooser-detail .brief-none')");
      await assertLayoutClean(evaluate, where("nothing found"));
      // The sheet keeps what it already read (that is the point of it); an empty cache shows the states a first look would.
      await evaluate("localStorage.clear()");
      await open("/", "hold");
      await waitFor("document.querySelector('#chooser-detail .mw-brief--loading')");
      await assertLayoutClean(evaluate, where("brief loading"));
      await evaluate("localStorage.clear()");
      await open("/", "fail");
      await waitFor("document.querySelector('#chooser-detail .mw-brief--error')");
      await assertLayoutClean(evaluate, where("brief unreadable"));
    }
  }
});
