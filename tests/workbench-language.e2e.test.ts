import { pressSideTool } from "./fixtures/workbench-bar.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import test, { type TestContext } from "node:test";
import { hostTextProblems, pluginPagesFor, runningPluginDirectory } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createProject, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { ISSUES_PAGE, personalIssues } from "./fixtures/issue-browser.js";
import { openBoardBrowser } from "./fixtures/board-browser.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
import { deferred } from "./fixtures/home-runtime.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { pagePack } from "./fixtures/page-text.js";
import { PACKAGE_ACTIONS, packageAuthor, codeBundle, withStage } from "./fixtures/code-package.js";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";

test("FSS-33 FSS-35 the first Settings HTML marks the actual language preference", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "empty", undefined, null, undefined, undefined, { chrome });
  assert.ok(b);
  const standalone = "/settings/appearance";
  const options = "[data-ui-language-options]", documents = new Map<string, string>();
  await b.setViewport(1024, 900);
  await b.command("Network.enable", {}, b.sessionId);
  t.after(b.on("Network.responseReceived", ({ type, response, requestId }, session) => {
    if (session !== b.sessionId || type !== "Document") return;
    const { url, status } = response as { url: string; status: number };
    const address = new URL(url);
    if (address.origin === b.origin && status === 200) documents.set(address.pathname, String(requestId));
  }));
  let writes = 0;
  const observe = (request: IncomingMessage) => { if (request.method === "POST" && request.url === "/api/ui/locale") writes += 1; };
  b.server.on("request", observe);
  t.after(() => { b.server.off("request", observe); });
  const userAgent = await b.evaluate<string>("navigator.userAgent");
  const useBrowserLanguages = (acceptLanguage: string) => b.command("Emulation.setUserAgentOverride", { userAgent, acceptLanguage }, b.sessionId);
  const go = (path: string) => {
    documents.delete(new URL(path, b.origin).pathname);
    return b.navigate(() => b.command("Page.navigate", { url: b.origin + path }, b.sessionId));
  };
  const assertFirstPaint = async (path: string, tag: "zh" | "en", source: "system" | "default" | "explicit", preference: "system" | "zh") => {
    await b.waitFor(`document.readyState === 'complete' && document.querySelector('${options}')?.checkVisibility()`);
    const requestId = documents.get(path);
    assert.ok(requestId, `the browser got a real document from ${path}`);
    const { body, base64Encoded } = await b.command<{ body: string; base64Encoded: boolean }>("Network.getResponseBody", { requestId }, b.sessionId);
    const html = base64Encoded ? Buffer.from(body, "base64").toString("utf8") : body;
    const markup = /<div[^>]* data-ui-language-options>([\s\S]*?)<\/div>/u.exec(html)?.[1];
    const environment = /<script[^>]* id="ui-environment"[^>]*>([^<]+)<\/script>/u.exec(html)?.[1];
    assert.ok(markup && environment, path);
    const locale = JSON.parse(environment).locale;
    assert.deepEqual([locale.tag, locale.source], [tag, source]);
    const selected = [...markup.matchAll(/<a([^>]+)>/gu)].map(([, attrs]) => [
      /data-ui-language="([^"]+)"/u.exec(attrs!)?.[1], /aria-current="true"/u.test(attrs!), /class="[^"]*\bis-current\b/u.test(attrs!),
    ]).filter(([, aria, css]) => aria || css);
    assert.deepEqual(selected, [[preference, true, true]], `${source} selection in the first HTML for ${path}`);
    const visible = await b.evaluate(`[document.documentElement.lang,
      [...document.querySelectorAll('${options} [aria-current=true]')].map(link => link.dataset.uiLanguage),
      [...document.querySelectorAll('${options} .is-current')].map(link => link.dataset.uiLanguage)]`);
    assert.deepEqual(visible, [tag === "zh" ? "zh-CN" : "en", [preference], [preference]]);
  };

  await useBrowserLanguages("fr-CA,en-GB,zh-TW");
  await go(standalone);
  await assertFirstPaint(standalone, "en", "system", "system");
  assert.equal(writes, 0);

  await b.navigate(() => b.click(`${options} a[data-ui-language=zh]`));
  await b.waitFor(`document.documentElement.lang === 'zh-CN' && document.querySelector('${options} a[data-ui-language=zh]')?.getAttribute('aria-current') === 'true'`);
  documents.delete(standalone);
  await b.reloadPage();
  await assertFirstPaint(standalone, "zh", "explicit", "zh");

  // A normal settings navigation opens inside a project once the Home has one.
  const { project_id } = await createProject(b.web, "Language preference first paint");
  const project = `/projects/${encodeURIComponent(project_id)}/`;
  const projectAppearance = project + "?settings=appearance";
  await go(projectAppearance);
  await assertFirstPaint(project, "zh", "explicit", "zh");
  await b.navigate(() => b.click(`${options} a[data-ui-language=system]`));
  await b.waitFor(`document.documentElement.lang === 'en' && document.querySelector('${options} a[data-ui-language=system]')?.getAttribute('aria-current') === 'true'`);
  await useBrowserLanguages("fr-FR,de-DE");
  await go(projectAppearance);
  await assertFirstPaint(project, "zh", "default", "system");
  assert.equal(writes, 2);
});

const ISSUE_OWNER = "1af96624-4c5a-46a1-a53e-e5e5c6fdb973";

type LanguageBrowser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;

async function openLanguageSettings(t: TestContext, b: LanguageBrowser) {
  const { targetId } = await b.command<{ targetId: string }>("Target.createTarget", { url: "about:blank", background: true });
  t.after(async () => { await b.command("Target.closeTarget", { targetId }).catch(() => undefined); });
  const { sessionId } = await b.command<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  const path = "/settings/appearance", navigations: string[] = [];
  const stop = b.on("Page.frameNavigated", (event, session) => {
    const frame = event.frame as { url?: string; parentId?: string };
    if (session === sessionId && !frame.parentId && frame.url) navigations.push(frame.url);
  });
  t.after(stop);
  await b.command("Page.enable", {}, sessionId);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + path }, sessionId), sessionId);
  const evaluate = async <T>(expression: string): Promise<T> => {
    const answer = await b.command<{ result: { value: T }; exceptionDetails?: unknown }>("Runtime.evaluate", {
      expression, awaitPromise: true, returnByValue: true,
    }, sessionId, 16000);
    assert.equal(answer.exceptionDetails, undefined, JSON.stringify(answer.exceptionDetails));
    return answer.result.value;
  };
  const [address, request, text, settings] = await evaluate<[string, string, string, boolean]>(
    "[location.href, typeof molisWorkRequest, typeof t, !!document.querySelector('a[data-ui-language=en]')]");
  assert.equal(new URL(address).origin, b.origin);
  assert.deepEqual([request, text, settings], ["function", "function", true]);
  assert.ok(navigations.length > 0);
  const location = new URL(address), navigation = new URL(navigations.at(-1)!);
  assert.deepEqual([location.origin, location.pathname], [navigation.origin, navigation.pathname]);
  /** Chooses a language in this Settings window: the window loads again at the same address in that language, and the other windows follow. */
  const select = async (target: "zh" | "en" | "ja") => {
    const before = navigations.length;
    assert.equal(await evaluate(`(async () => {
      const stop = Date.now() + 15000;
      while (Date.now() < stop) {
        const control = [...document.querySelectorAll('a[data-ui-language=${target}]')].find(link => link.getClientRects().length);
        if (control) { window.languageSettingsBefore = true; control.click(); return true; }
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      return false;
    })()`), true, "the Settings control is visible");
    const stop = Date.now() + 20000;
    const ready = `document.readyState === 'complete' && !window.languageSettingsBefore && document.documentElement.dataset.uiLanguageTag === ${JSON.stringify(target)}`;
    while (!(await evaluate<boolean>(ready).catch(() => false))) {
      if (Date.now() > stop) {
        t.diagnostic(JSON.stringify({ settingsNavigations: navigations, status: await evaluate("[document.documentElement.lang, document.querySelector('[data-ui-language-status]')?.textContent ?? null]").catch(() => null) }));
        assert.fail(`the Settings window did not load again in ${target}`);
      }
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    assert.ok(navigations.length > before, "choosing a language loads the Settings window again");
    assert.equal(new URL(navigations.at(-1)!).pathname, location.pathname, "at the same address");
  };
  return select;
}

async function chooseEnglishInSettings(t: TestContext, b: LanguageBrowser, target: "zh" | "en" | "ja" = "en") {
  const select = await openLanguageSettings(t, b);
  await select(target);
  return select;
}

function holdIssueOpening(t: TestContext, b: LanguageBrowser) {
  const authority = pluginPagesFor(b.homeDirectory), open = authority.open.bind(authority);
  const entered = deferred(), finish = deferred();
  t.after(finish.resolve);
  t.mock.method(authority, "open", (...[plugin, project, actor, scope, ...options]: Parameters<typeof open>) =>
    open(plugin, project, actor, plugin === ISSUE_OWNER ? async () => { await scope?.(); entered.resolve(); await finish.promise; } : scope, ...options));
  return { entered, finish };
}

test("S-ui-text-page FSS-08 stopping the real plugin during the opening locale batch denies frame config", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "empty", undefined, null, undefined, undefined, { chrome }); if (!b) return;
  await personalIssues(b);
  const { entered, finish } = holdIssueOpening(t, b);
  const child = await pluginFrameBrowser(t, b, builtinPluginUuid("issues"));
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + ISSUES_PAGE }, b.sessionId));
  await entered.promise;
  await child.waitFor("document.querySelector('meta[name=molis-work-frame-mount]') && typeof t === 'undefined'");
  const opened = await b.evaluate<string>(`document.querySelector('iframe[data-plugin-frame="${builtinPluginUuid("issues")}"]').parentElement.dataset.pluginPage`);
  assert.ok(opened);
  // The personal space's plugin supervisor withdraws the running instance (Issues is removed from the space) while the actual HTTP scope check
  // is waiting (batch 108: Issues is a partition plugin, no longer a Home one).
  await b.web.delete(`/api/settings/projects/${PERSONAL_SPACE_PROJECT_ID}/plugins`, { plugin_id: builtinPluginUuid("issues"), expected_revision: await projectPluginRevision(b.web, PERSONAL_SPACE_PROJECT_ID) });
  finish.resolve();
  await b.waitFor(`!document.querySelector('iframe[data-plugin-frame="${builtinPluginUuid("issues")}"]')`, 15000);
  const batch = `/projects/${PERSONAL_SPACE_PROJECT_ID}/api/ui/locales?locale=zh&page=${encodeURIComponent(opened)}`;
  assert.equal(await b.evaluate(`molisWorkRequest(${JSON.stringify(batch)}, {control:true}).then(()=>200,error=>error.status)`), 403, "the withdrawn frame's original grant cannot read its config");
});

// C-10 frame isolation: Coding runs strictly in its own srcdoc frame without spliced Git HTML or Git's text pack.
test("S-ui-text-page FSS-37 C-10 Coding receives only its own text pack and never another plugin's HTML or words", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "seeded", undefined, null, undefined, undefined, { chrome }); if (!b) return;
  const child = await pluginFrameBrowser(t, b, builtinPluginUuid("coding"));
  const route = "/projects/" + b.projectId + `/?openPlugin=${builtinPluginUuid("coding")}`;
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/locale?lang=zh&next=" + encodeURIComponent(route) }, b.sessionId));
  await child.waitFor("typeof t === 'function'", 25000);
  // The frame gets its words before it loads Coding. Keep checking for foreign content at both stages.
  assert.equal(await child.evaluate("document.querySelector('[data-git-browser], [data-files-browser]') === null"), true);
  await child.clientReady(25000);
  assert.deepEqual(await child.evaluate("[!!document.querySelector('[data-coding-workbench]'), !document.querySelector('[data-git-browser]'), !!document.querySelector('[data-coding-home]'), !document.querySelector('[data-files-browser]')]"), [true, true, true, true]);
  const words = "[t.text('git.commit.label'),t.text('coding.home.search'),t.text('files.reader.copy'),t.text('issues.when.minutes-ago',{count:1})]";
  assert.deepEqual(await child.evaluate(words), ["暂时无法显示此内容", "搜索对话", "暂时无法显示此内容", "暂时无法显示此内容"]);
  await chooseEnglishInSettings(t, b);
  // Rule 93: the frame loads again. Its new document is English as served, before its client has put the words (`t`) in place
  // and connected; on a slow machine that is a while, so the words are read once the client is there, as they were at first.
  await child.waitFor("document.documentElement.lang === 'en' && typeof t === 'function'", 25000);
  await child.clientReady(25000);
  assert.deepEqual(await child.evaluate(words), ["This text cannot be shown right now", "Search conversations", "This text cannot be shown right now", "This text cannot be shown right now"]);
  assert.equal(await child.evaluate("document.querySelector('[data-coding-search]').placeholder"), "Search conversations", "Coding's own page consumes Coding's own words");
});

test("language save holds editors until reload, recovers on failure and stays blocked during account changes", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "seeded", undefined, null, undefined, undefined, { chrome }); if (!b) return;
  // Delay the first write below the request gate so the real session, settings and retry paths all run.
  await b.command("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const send = window.fetch.bind(window);
    window.localeCalls = [];
    window.fetch = (url, options) => {
      if (new URL(url, location.href).pathname === '/api/ui/locale') {
        localeCalls.push(options.method);
        if (options.method === 'POST' && !window.refuseLocale)
          return new Promise(resolve => { window.refuseLocale = () => resolve(Response.json({}, {status: 503})); });
      }
      return send(url, options);
    };
  }` }, b.sessionId);
  const path = "/projects/" + b.projectId + "/?settings=appearance";
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/locale?lang=zh&next=" + encodeURIComponent(path) }, b.sessionId));
  const control = "[data-ui-language-options] a[data-ui-language=en]";
  await b.waitFor(`document.querySelector('${control}')?.checkVisibility()`);
  await b.click(control);
  await b.waitFor("typeof window.refuseLocale === 'function'");
  const locked = `!!document.querySelector('${control}').closest('[inert]')`;
  assert.equal(await b.evaluate(locked), true);
  await b.evaluate("refuseLocale()");
  await b.waitFor("document.querySelector('[data-ui-language-status] button')");
  assert.equal(await b.evaluate(locked), false);
  assert.deepEqual(await b.evaluate("localeCalls"), ["POST", "GET"]);
  for (const purpose of ["switch", "logout"]) {
    assert.equal(await b.evaluate(`(async () => {
      await molisWorkAccountTransition.prepare('${purpose}');
      try { await molisWorkRequest('/api/ui/locale', { body: { preference: 'en' } }); return false; }
      catch { return true; }
      finally { molisWorkAccountTransition.resume(); }
    })()`), true);
  }
  assert.deepEqual(await b.evaluate("localeCalls"), ["POST", "GET"]);
  await b.navigate(() => b.click("[data-ui-language-status] button"));
  assert.equal(await b.evaluate("document.documentElement.lang"), "en");
});

test("FSS-20 FSS-37 the Workbench and its Goals frame load again together in the chosen language", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "seeded", undefined, null, undefined, undefined, { chrome }); if (!b) return;
  const problemsBefore = new Set(hostTextProblems());
  const route = "/projects/" + b.projectId + `/?openPlugin=${builtinPluginUuid("goals")}`;
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/locale?lang=zh&next=" + encodeURIComponent(route) }, b.sessionId));
  await b.waitFor("typeof t === 'function'");
  await b.goals.clientReady(25000);
  await b.goals.waitFor("typeof t === 'function' && document.querySelector('[data-open-create] span')", 25000);
  const projection = await b.evaluate("JSON.parse(document.querySelector('script[data-ui-page-text]')?.textContent || '[]').map(row => [row.slot,row.packs.map(pack => pack.owner)])");
  assert.deepEqual(projection, [["mainline:receive", ["system.shelf"]]]);
  const stationKeys = await b.evaluate("JSON.parse(document.querySelector('script[data-ui-page-text]').textContent).find(row => row.slot === 'mainline:receive').packs.flatMap(pack => Object.keys(pack.messages))");
  assert.deepEqual(stationKeys, ["shelf.directory.name"], "the placement menu receives only the station title");
  assert.equal(await b.goals.evaluate("t.text('goals.tree-ui.new-goal')"), "新建目标");
  assert.equal(await b.evaluate("t.text('goals.tree-ui.new-goal')"), "暂时无法显示此内容", "Goals' opaque client words do not enter the shell");
  assert.equal(await b.evaluate("t.text('git.commit.label')"), "暂时无法显示此内容", "an opaque client's words do not enter the shell");
  await chooseEnglishInSettings(t, b);
  await b.waitFor("document.documentElement?.lang === 'en' && typeof t === 'function'", 25000);
  await b.goals.waitFor("document.documentElement?.lang === 'en' && typeof t === 'function' && document.querySelector('[data-open-create] span')", 25000);
  await b.goals.clientReady(25000);
  assert.equal(await b.evaluate<string>("document.body.dataset.desktopSurface"), builtinPluginUuid("goals"), "the Workbench loads again where it was");
  assert.deepEqual(await b.goals.evaluate("[t.text('goals.tree-ui.new-goal'), document.querySelector('[data-open-create] span').textContent.trim()]"), ["New goal", "New goal"]);
  assert.deepEqual([...new Set(hostTextProblems().filter(problem => !problemsBefore.has(problem)).map(problem => problem.key ?? problem.code))], [], "the real Host rendered every visible owner without missing text");
});

test("FSS-20 FSS-34 FSS-37 the catalog loads again in the chosen language without saving a Home preference", { timeout: 120_000 }, async t => {
  const problemsBefore = new Set(hostTextProblems());
  const b = await openBoardBrowser(t, "seeded", undefined, null, undefined, undefined, { chrome }); if (!b) return;
  const { command, sessionId, origin, waitFor, evaluate } = b;
  let writes = 0;
  const observe = (request: IncomingMessage) => { if (request.method === "POST" && request.url === "/api/ui/locale") writes += 1; };
  b.server.on("request", observe);
  t.after(() => { b.server.off("request", observe); });
  // The browser opens only the two chapters whose controls are pressed here. The whole board is 32,000 elements: laying it out for each
  // language took most of this test's time, and its words are checked below without a browser.
  const openChapter = async (chapter: "language" | "motion", control: string) => {
    await b.navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=zh&next=${encodeURIComponent(`/__ui/catalog?chapter=${chapter}&lang=zh`)}` }, sessionId));
    await waitFor(`document.readyState === 'complete' && document.querySelector('[data-board-lang=en]') && document.querySelector('${control}')`);
    assert.equal(await evaluate("document.documentElement.lang"), "zh-CN");
    return async (tag: "zh" | "en" | "ja") => {
      await b.navigate(() => evaluate(`window.catalogBefore = true; document.querySelector('[data-board-lang=${tag}]').click()`));
      await waitFor(`document.readyState === 'complete' && !window.catalogBefore && document.documentElement.lang === ${JSON.stringify(tag === "zh" ? "zh-CN" : tag)}
        && document.querySelector('[data-board-lang=${tag}]')?.getAttribute('aria-pressed') === 'true' && document.querySelector('${control}')`);
      const address = new URL(await evaluate<string>("location.href"));
      assert.deepEqual([address.pathname, address.searchParams.get("chapter")], ["/__ui/catalog", chapter], "the catalog loads again at its own address");
    };
  };
  const zoomTo = async (label: string) => {
    await evaluate("document.querySelector('[data-catalog-media-zoom]').click()");
    await waitFor(`document.querySelector('[data-catalog-media-zoom]').textContent === ${JSON.stringify(label)}`);
  };
  // A chapter shows one example at a time; the picture has no size to zoom until its examples are expanded.
  const showPicture = async () => {
    await evaluate("document.querySelector('[data-expand-gallery]').click()");
    await waitFor("document.querySelector('[data-catalog-media]').clientWidth > 0 && document.querySelector('[data-catalog-media] img').naturalWidth > 0");
  };
  const motionTo = await openChapter("motion", "[data-catalog-media-zoom]");
  await showPicture();
  await zoomTo("适应窗口");
  await motionTo("en");
  await showPicture();
  await zoomTo("Fit to window");
  await zoomTo("Actual size");

  const switchTo = await openChapter("language", "[data-look-fade-to]");
  await evaluate("document.querySelector('[data-look-fade-to]').click()");
  await waitFor("document.querySelector('[data-look-fade-now]').textContent === '当前使用：暖色草稿'");
  await switchTo("en");
  await evaluate("document.querySelector('[data-look-fade-to]').click()");
  await waitFor("document.querySelector('[data-look-fade-now]').textContent === 'Using Warm draft'");
  assert.deepEqual(await evaluate(`[document.querySelector('h1').textContent.trim(), document.querySelector('#typeface h2').textContent,
    document.querySelector('[data-catalog-index] a[href="#typeface"]').textContent, document.documentElement.dataset.look]`),
    ["Molis Work Component catalog", "Font", "Font", "warm"]);
  await evaluate("document.querySelector('[data-look-fade-back]').click()");
  await waitFor("document.querySelector('[data-look-fade-now]').textContent === 'Using Garden & Pottery'");
  await switchTo("ja");
  await waitFor("document.querySelector('[data-look-fade-now]').textContent === '庭と陶器 を使用中'");
  await evaluate("document.querySelector('[data-look-fade-to]').click()");
  await waitFor("document.querySelector('[data-look-fade-now]').textContent === 'ウォームドラフト を使用中'");
  await switchTo("zh");
  await evaluate("document.querySelector('[data-look-fade-to]').click()");
  await waitFor("document.querySelector('[data-look-fade-now]').textContent === '当前使用：暖色草稿'");
  assert.match(await evaluate<string>("document.cookie"), /molis_work_locale=zh/u);
  assert.equal(writes, 0, "the catalog keeps its language in the address, not in the Home preference");

  // Every chapter and the conditions frame, drawn by the same Host in each language.
  for (const tag of ["zh", "en", "ja"] as const) for (const path of [`?chapter=all&lang=${tag}`, `/conditions?lang=${tag}&text=zh&kind=code&font=system&copy=ok`]) {
    const response = await fetch(`${origin}/__ui/catalog${path}`), html = await response.text();
    assert.deepEqual([response.status, /<html[^>]* lang="([^"]+)"/u.exec(html)?.[1]], [200, tag === "zh" ? "zh-CN" : tag], path);
    if (path.includes("chapter=all")) assert.ok(html.includes('data-catalog-page="all"'), path);
  }
  assert.deepEqual([...new Set(hostTextProblems().filter(problem => !problemsBefore.has(problem)).map(problem => problem.key ?? problem.code))], [], "the real catalog rendered its words from the exact packs");
});

/** What the reading-notes page keeps literally, never through `t`: no language switch touches it. */
const literalExcerpt = "  原文 {{reference}} <保留>  ";

/**
 * A signed code package of reading notes in two languages: its `client.mjs` draws every word through the frame's `t` from its own
 * `locales/<tag>.json` under its `text_prefix`, except the region's label and the heading's description, which keep a literal text. Its
 * list opens a record detail; a record carries the visibility the form chose.
 */
function readingNotesPackage(publisher: ReturnType<typeof packageAuthor>, pluginId: string) {
  const P = "reading-notes", add = { capability_id: PACKAGE_ACTIONS.add }, list = { capability_id: PACKAGE_ACTIONS.list };
  const client = `const P = ${JSON.stringify(P)}, ADD = ${JSON.stringify(add)}, LIST = ${JSON.stringify(list)}, LITERAL = ${JSON.stringify(literalExcerpt)};
export default host => {
  const make = (tag, attributes = {}, ...children) => { const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value); node.append(...children); return node; };
  const access = make("input", { type: "hidden", "data-field": "access", value: "personal" });
  const field = make("input", { "data-field": "text", placeholder: t(P + ".text-hint") });
  const choice = value => { const button = make("button", { type: "button", "data-value": value }, t(P + ".access-" + value)); button.onclick = () => { access.value = value; }; return button; };
  const form = make("form", {}, make("label", {}, make("span", { class: "field-label" }, t(P + ".text-label")), field), access, choice("personal"), choice("team"),
    make("button", { type: "submit" }, t(P + ".submit")));
  const records = make("ul", { "data-records": "" }), detail = make("div", { "data-detail": "" });
  const open = note => {
    detail.replaceChildren(make("section", { "data-detail-open": "", class: "detail-pane" }, make("h2", {}, note.text),
      make("p", { class: "detail-meta" }, make("span", {}, t(P + ".visibility-" + note.access)))));
  };
  const draw = notes => records.replaceChildren(...notes.map(note => { const select = make("button", { type: "button", "data-select": "" }, note.text);
    select.onclick = () => open(note); return make("li", { "data-record-id": note.id }, select); }));
  form.onsubmit = async event => { event.preventDefault(); await host.invokeAction(ADD, { text: field.value, access: access.value }); field.value = ""; draw(await host.invokeAction(LIST, {})); };
  host.root.replaceChildren(make("section", { class: "region", "aria-label": LITERAL }, make("h1", {}, t(P + ".title")), make("p", { "data-excerpt": "" }, LITERAL), form, records, detail));
  host.invokeAction(LIST, {}).then(draw);
};
`;
  const words = {
    zh: { name: "读书摘记", title: "读书摘记", submit: "保存摘记", "text-label": "摘录正文", "text-hint": "保留引文", "access-personal": "个人", "access-team": "小组",
      "visibility-personal": "可见范围 · 个人", "visibility-team": "可见范围 · 小组" },
    en: { name: "Reading notes", title: "Reading notes", submit: "Save excerpt", "text-label": "Excerpt text", "text-hint": "Keep the quotation", "access-personal": "Personal",
      "access-team": "Team", "visibility-personal": "Visibility · Personal", "visibility-team": "Visibility · Team" },
  };
  return codeBundle(publisher, (files, manifest) => {
    withStage(files, manifest);
    files[PLUGIN_PACKAGE_FILES.client] = client;
    for (const [locale, messages] of Object.entries(words)) files[PLUGIN_PACKAGE_FILES.locales + "/" + locale + ".json"] = JSON.stringify({ format_version: 1, owner: pluginId, locale,
      messages: Object.fromEntries(Object.entries(messages).map(([slot, text]) => [P + "." + slot, text])) });
    const visibility = { type: "string", enum: ["personal", "team"] };
    type Properties = { properties: Record<string, unknown> };
    const actions = structuredClone(manifest.actions!);
    for (const row of actions) {
      if (row.capability_id === PACKAGE_ACTIONS.add) (row.action.input_schema as Properties).properties.access = visibility;
      if (row.capability_id === PACKAGE_ACTIONS.list) (row.action.output_schema as { items: Properties }).items.properties.access = visibility;
    }
    return { ...manifest, name: words.zh.name, name_text: { key: P + ".name" }, actions,
      ui: { ...manifest.ui, locales: { default: "zh", available: ["zh", "en"], text_prefix: P } } };
  }, { pluginId, name: words.zh.name });
}

test("FSS-20 FSS-38 FSS-74 an installed code package loads again in the chosen language and keeps its record data", { timeout: 120_000 }, async t => {
  const problemsBefore = new Set(hostTextProblems());
  const plugin = (await import("node:crypto")).randomUUID(), bundle = readingNotesPackage(packageAuthor(), plugin);
  // The workbench opens an installed package's stage under its plugin UUID.
  const surface = plugin;
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome }); if (!b) return;
  const prefix = "/projects/" + b.projectId, source = prefix + "/plugins/" + plugin + "?frame=workbench";
  const child = await pluginFrameBrowser(t, b, surface);
  await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] }, b.sessionId);
  const navigate = (path: string) => b.navigate(() => b.command("Page.navigate", { url: b.origin + path }, b.sessionId));
  await navigate("/locale?lang=zh&next=" + encodeURIComponent(prefix + "/"));
  await b.waitFor("typeof molisWorkRequest === 'function'");
  await b.evaluate(`(async()=>{const bundle=${JSON.stringify(bundle)};
    const pending=await molisWorkRequest(${JSON.stringify(prefix + "/api/plugin-trust/install/preview")},{body:{bundle}});
    await molisWorkRequest(${JSON.stringify(prefix + "/api/plugin-trust/install/confirm")},{body:{preview_id:pending.preview_id,consent:true}});
  })()`);
  // FSS-20 / A5: a listed package can lack a running page. The retained installation still owns its directory words.
  const [beforeActivation] = runWithLocale("en", () => runningPluginDirectory({
    enabledPluginIds: () => [plugin], state: () => ({ status: "installed" }), manifest: () => undefined,
  }, b.homeDirectory));
  assert.equal(beforeActivation?.name, "Reading notes");
  const noProof = await b.evaluate<number>(`fetch(${JSON.stringify(source)}, {headers:{accept:"application/json"}}).then(response=>response.status)`);
  assert.ok(noProof >= 400, "a credentialless projection cannot mint a page grant");
  await navigate(prefix + "/?openSurface=" + encodeURIComponent(surface));
  const frame = `iframe[data-plugin-frame=${JSON.stringify(surface)}]`;
  await b.waitFor(`!!document.querySelector(${JSON.stringify(frame)})`, 15000);
  // The package's own page has drawn its form (its first words come through `t`).
  await child.waitFor("!!document.querySelector('[type=submit]')?.textContent");
  assert.deepEqual(await child.evaluate(`[document.querySelector("h1").textContent,document.querySelector(".region").getAttribute("aria-label"),
    document.querySelector('[data-excerpt]').textContent, document.querySelector('[data-field=text]').closest('label').querySelector('.field-label').textContent,
    document.querySelector('[data-field=text]').placeholder,document.querySelector('[type=submit]').textContent,document.querySelector('[data-value=personal]').textContent]`),
  ["读书摘记", literalExcerpt, literalExcerpt, "摘录正文", "保留引文", "保存摘记", "个人"]);
  await child.evaluate(`(() => { const field=document.querySelector('[data-field=text]');field.value='保存摘记';field.dispatchEvent(new Event('input',{bubbles:true}));
    document.querySelector('[data-value=personal]').click();field.form.requestSubmit(); })()`);
  await child.waitFor("document.querySelector('[data-record-id]')?.innerText.includes('保存摘记')");
  await child.click("[data-record-id] [data-select]");
  await child.waitFor("document.querySelector('[data-detail-open] .detail-meta span')?.textContent === '可见范围 · 个人'");
  // The saved excerpt leaves nothing typed behind, so the switch does not stop to ask.
  assert.equal(await child.evaluate("document.querySelector('[data-field=text]').value"), "");
  const tab = `.tab-item[data-tab-kind=plugin][data-plugin=${JSON.stringify(surface)}]`;
  await b.waitFor(`document.querySelector(${JSON.stringify(tab)})?.querySelector('.tab-item-name')?.textContent === '读书摘记'`);
  assert.equal(await b.evaluate(`document.querySelector('[data-market-plugin="${builtinPluginUuid("todo")}"] h3').textContent`), "待办");
  const address = await b.evaluate<string>("location.href");
  // The project home is composed when it is shown, so this window holds none of it; SCS-12 FSS-34 (surface-home-workbench) switches the shown home's owners' words.
  const selectLanguage = await chooseEnglishInSettings(t, b);
  await b.waitFor(`document.documentElement.lang === 'en' && document.querySelector(${JSON.stringify(tab)})?.querySelector('.tab-item-name')?.textContent === 'Reading notes'`, 25000);
  assert.equal(await b.evaluate<string>("location.href"), address, "the project page loads again at the same address");
  await child.waitFor("document.documentElement.lang === 'en' && document.querySelector('h1')?.textContent === 'Reading notes' && !!document.querySelector('[data-record-id]')", 25000);
  // FSS-38: the person's saved excerpt reads exactly like the interface's own button, and only the button changes language.
  assert.deepEqual(await child.evaluate(`[document.querySelector(".region").getAttribute("aria-label"), document.querySelector('[data-excerpt]').textContent,
    document.querySelector('[data-field=text]').closest('label').querySelector('.field-label').textContent, document.querySelector('[data-field=text]').placeholder,
    document.querySelector('[type=submit]').textContent, document.querySelector('[data-value=personal]').textContent, document.querySelector('[data-record-id]').innerText.includes('保存摘记')]`),
  [literalExcerpt, literalExcerpt, "Excerpt text", "Keep the quotation", "Save excerpt", "Personal", true]);
  await child.click("[data-record-id] [data-select]");
  await child.waitFor("document.querySelector('[data-detail-open] .detail-meta span')?.textContent === 'Visibility · Personal'");
  assert.equal(await child.evaluate("document.querySelector('[data-detail-open] h2').textContent"), "保存摘记");
  const todoSummary = pagePack("todo", "en").messages["todo.directory.summary"];
  assert.ok(todoSummary);
  assert.notEqual(todoSummary, pagePack("todo", "zh").messages["todo.directory.summary"]);
  assert.deepEqual(await b.evaluate(`[document.querySelector('[data-market-plugin="${builtinPluginUuid("todo")}"] h3').textContent, document.querySelector('[data-market-plugin="${builtinPluginUuid("todo")}"] h3').nextElementSibling.textContent,
    JSON.parse(document.querySelector('#workbench-plugin-titles').textContent)[${JSON.stringify(surface)}]]`),
  ["Todo", todoSummary, "Reading notes"]);
  const deletionLabel = () => b.evaluate<string>(`molisWorkRequest(${JSON.stringify("/api/settings/projects/" + b.projectId + "/delete-scope")}, {control:true})
    .then(scope => scope.owners.find(owner => owner.owner_id === ${JSON.stringify(plugin)})?.label)`);
  assert.ok((await deletionLabel()).includes("Reading notes"), "the project's deletion list uses the installed release's words");
  // ja: this package declares only zh and en, so it uses its default (zh) while the shell is in ja.
  await selectLanguage("ja");
  await b.waitFor(`document.documentElement.lang === 'ja' && document.querySelector('[data-market-plugin="${builtinPluginUuid("todo")}"] h3')?.textContent === 'ToDo'`, 25000);
  assert.ok((await deletionLabel()).includes("读书摘记"), "the deletion list uses the same fallback as the plugin");
  await child.waitFor("document.querySelector('h1')?.textContent === '读书摘记' && !!document.querySelector('[data-record-id]')", 25000);
  assert.deepEqual(await child.evaluate("[document.querySelector('[type=submit]').textContent, document.querySelector('[data-record-id]').innerText.includes('保存摘记')]"), ["保存摘记", true]);
  await selectLanguage("en");
  await child.waitFor("document.documentElement.lang === 'en' && document.querySelector('h1')?.textContent === 'Reading notes'", 25000);
  assert.deepEqual([...new Set(hostTextProblems().filter(problem => !problemsBefore.has(problem)).map(problem => problem.key ?? problem.code))], [], "a viewless Home half and the installed release used their actual owners");
  await b.waitFor(`document.querySelector(${JSON.stringify(frame)})?.title === 'Reading notes'`);
  const opened = await b.evaluate<string>(`document.querySelector(${JSON.stringify(frame)}).parentElement.dataset.pluginPage`);
  assert.ok(opened);
  const beforeLook = await child.evaluate<string[]>("['--page','--font'].map(name=>getComputedStyle(document.documentElement).getPropertyValue(name).trim())");
  const selectLook = (font: { policy: "follow-skin" } | { policy: "pinned"; scheme: { id: string; revision: number } }) => b.evaluate(
    `molisWorkRequest('/api/ui/appearance',${JSON.stringify({ body: {
      choice: { kind: "selection", selection: { skin: { id: "folio", revision: 1 }, font, mono: null } } } })})`);
  await child.evaluate("window.studioBeforeLook = document.body");
  await selectLook({ policy: "follow-skin" });
  await child.waitFor("document.documentElement.dataset.uiSkin === 'folio@1' && /Nunito Variable/u.test(getComputedStyle(document.documentElement).getPropertyValue('--font'))");
  const folioLook = await child.evaluate<string[]>("['--page','--font'].map(name=>getComputedStyle(document.documentElement).getPropertyValue(name).trim())");
  assert.equal(folioLook[0], "#fffdf8"); assert.notDeepEqual(folioLook, beforeLook);
  await selectLook({ policy: "pinned", scheme: { id: "system-sans", revision: 1 } });
  await child.waitFor("document.documentElement.dataset.uiFont === 'system-sans@1' && /system-ui/u.test(getComputedStyle(document.documentElement).getPropertyValue('--font'))");
  const finalLook = await child.evaluate<string[]>("['--page','--font'].map(name=>getComputedStyle(document.documentElement).getPropertyValue(name).trim())");
  assert.equal(finalLook[0], folioLook[0]); assert.notEqual(finalLook[1], folioLook[1]);
  assert.deepEqual(await child.evaluate("[window.studioBeforeLook === document.body, document.querySelector('[data-record-id]').innerText.includes('保存摘记')]"), [true, true], "an appearance change still applies in place");
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(frame)}).parentElement.dataset.pluginPage`), opened);
  const wrongProject = `/api/ui/locales?locale=en&page=${encodeURIComponent(opened)}`;
  const refused = await b.evaluate<number>(`molisWorkRequest(${JSON.stringify(wrongProject)}, {control:true}).then(()=>200,error=>error.status)`);
  assert.equal(refused, 403, "a project grant cannot be read from the Home route");
  await b.evaluate(`document.querySelector(${JSON.stringify(frame)}).parentElement.remove()`);
  const batch = `${prefix}/api/ui/locales?locale=en&page=${encodeURIComponent(opened)}`;
  await b.waitFor(`window.closedStudioGrant === true || (window.closedStudioGrant === undefined && (window.closedStudioGrant = false,molisWorkRequest(${JSON.stringify(batch)}, {control:true}).then(()=>window.closedStudioGrant=undefined,error=>window.closedStudioGrant=error.status===403),false))`);
});

async function applyDiscussionFolio(b: LanguageBrowser): Promise<void> {
  const applied = await b.evaluate<boolean>(`(async () => {
    document.querySelector('[data-look-card=folio] .mw-look-card__pick').click();
    const until = Date.now() + 14000;
    while (Date.now() < until) {
      // A click puts the look to use at once (113 ⑩); the card says so once the Home answers.
      if (document.querySelector('[data-look-card=folio] .mw-look-card__pick')?.getAttribute('aria-pressed') === 'true') return true;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    return false;
  })()`);
  assert.ok(applied, "Folio is selected through the real Settings controls");
}

test("FSS-07 the first visible discussion uses the already selected appearance", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome }); if (!b?.projectId) return;
  await b.setViewport(1440, 900);
  const settings = "/projects/" + b.projectId + "/?settings=appearance";
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/locale?lang=zh&next=" + encodeURIComponent(settings) }, b.sessionId));
  await b.waitFor("document.querySelector('[data-look-card=folio] .mw-look-card__pick')?.checkVisibility()");
  await applyDiscussionFolio(b);
  await b.waitFor("document.documentElement.dataset.uiSkin === 'folio@1'");
  // BLIND-25: project discussion renders natively in the workbench document (no legacy /im?embedded=1 iframe),
  // so it inherits the already selected skin, font, and language directly on first open.
  assert.equal(await b.evaluate("!!document.querySelector('[data-side-body=discussion] iframe')"), false);
  await b.navigate(() => b.evaluate("[...document.querySelectorAll('a[data-ui-language=en]')].find(link => link.checkVisibility()).click()"));
  await b.waitFor("document.documentElement.dataset.uiLanguageTag === 'en'");
  await pressSideTool(b, "discussion");
  await b.waitFor("document.querySelector('[data-discussion-pane]')?.checkVisibility()");
  assert.deepEqual(await b.evaluate("[document.documentElement.lang, document.documentElement.dataset.uiSkin, document.documentElement.dataset.uiFont]"), ["en", "folio@1", "folio-rounded@1"]);
  assert.match(await b.evaluate<string>("getComputedStyle(document.querySelector('[data-discussion-pane]')).fontFamily"), /Nunito Variable/u);
});

test("FSS-35 approved library titles and Assistant settings words preserve exact actions across languages", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "seeded", undefined, null, undefined, undefined, { chrome }); assert.ok(b?.projectId);
  const go = (path: string) => b.navigate(() => b.command("Page.navigate", { url: b.origin + path }, b.sessionId));
  await go(`/projects/${b.projectId}/?settings=assistant`);
  // specs/screen-polish/p5-settings.md: the capabilities are one row; their list opens in place under it.
  const openCapabilities = async (word: string) => {
    // A3 / Q3 fills in the installed actions asynchronously. Open the fold once its localized rows have arrived.
    const rowsReady = `[...document.querySelectorAll('[data-assistant-capabilities] .assistant-capability-effect')].some(node => node.textContent === ${JSON.stringify(word)})`;
    await b.waitFor(rowsReady, 25000);
    if (!await b.evaluate<boolean>("document.querySelector('[data-assistant-capabilities-fold]').open")) await b.click("[data-assistant-capabilities-fold] > summary");
    await b.waitFor("document.querySelector('[data-assistant-capabilities-fold]').open");
  };
  await openCapabilities("修改");
  // Track the same controls by provider and action even when both the title and the order change.
  type Capability = { provider_id: string; capability_id: string; title: string; effect: string; enabled: boolean };
  const catalog = () => b.evaluate<Capability[]>(`fetch('/projects/${b.projectId}/api/assistant/capabilities')
    .then(response => response.json()).then(body => body.capabilities)`);
  const initial = await catalog();
  const selected = ["read", "local_write"].map(effect => {
    const row = initial.find(item => item.effect === effect && item.provider_id.startsWith("system."));
    assert.ok(row, effect);
    return row;
  });
  const checkSettings = async (effects: string[]) => {
    const current = await catalog();
    const titles = selected.map(before => {
      const row = current.find(item => item.provider_id === before.provider_id && item.capability_id === before.capability_id);
      assert.ok(row);
      assert.deepEqual([row.effect, row.enabled], [before.effect, before.enabled]);
      return row.title;
    });
    const controls = await b.evaluate(`${JSON.stringify(titles)}.map(title => {
      const rows = [...document.querySelectorAll('[data-assistant-capabilities] .assistant-capability')]
        .filter(node => node.querySelector('.mw-setting-row__copy strong')?.textContent === title);
      const toggle = rows[0]?.querySelector('[role=switch]');
      return [rows.length, toggle?.checked, rows[0]?.querySelector('.assistant-capability-effect')?.textContent, toggle?.getAttribute('aria-label')];
    })`);
    assert.deepEqual(controls, selected.map((row, i) => [1, row.enabled, effects[i], titles[i]]));
    return titles;
  };
  const original = await checkSettings(["读取", "修改"]);
  const select = await openLanguageSettings(t, b);
  // The language picker waits for its own window. Listen for the reading window's
  // reload before clicking, or the DOM checks below can start on the departing page.
  for (const [locale, read, edit] of [["en", "Read", "Edit"], ["ja", "読み取り", "編集"], ["zh", "读取", "修改"]] as const) {
    await b.navigate(() => select(locale));
    await b.waitFor(`document.documentElement?.lang === '${locale === "zh" ? "zh-CN" : locale}'`, 25000);
    await openCapabilities(edit);
    const translated = await checkSettings([read, edit]);
    if (locale === "zh") assert.deepEqual(translated, original);
    else assert.notDeepEqual(translated, original);
  }
  const cases = [
    ["account.tenant.leave", "system.account", "退出租户", "Leave tenant"],
    ["dataset.create", "2c190cf4-acdf-4090-b805-ddfbc6327da3", "新建数据表", "Create data table"],
    ["goals.list", "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", "目标目录", "List goals"],
    ["todo.reminders.due", "e09bb1cc-e709-492a-a1f8-b27ed89514c8", "列出到期提醒", "List due reminders"],
  ];
  const ids = cases.map(([id, provider]) => `library-index-${provider}:${id}`);
  const detail = `library-detail-${cases[1][1]}:dataset.create`;
  const library = `/settings/library?project=${encodeURIComponent(b.projectId)}`;
  await go(library + "&action=dataset.create");
  await b.waitFor(`!!document.getElementById(${JSON.stringify(detail)})`);
  const libraryTitles = `[...${JSON.stringify(ids)}, ${JSON.stringify(detail)}].map(id => document.getElementById(id)?.textContent)`;
  assert.deepEqual(await b.evaluate(libraryTitles), [...cases.map(row => row[2]), "新建数据表"]);
  assert.match(await b.evaluate<string>("document.querySelector('.capability-detail').textContent"), /dataset\.create/u);
  await b.navigate(() => select("en"));
  await b.waitFor(`document.documentElement?.lang === 'en' && !!document.getElementById(${JSON.stringify(detail)})`, 25000);
  assert.deepEqual(await b.evaluate(libraryTitles), [...cases.map(row => row[3]), "Create data table"]);
  assert.match(await b.evaluate<string>("document.querySelector('.capability-detail').textContent"), /dataset\.create/u, "the same declaration stays open");
  await go(library + "&q=" + encodeURIComponent("新建数据表"));
  await b.waitFor(`!!document.getElementById(${JSON.stringify(ids[1])})`);
  assert.equal(await b.evaluate(`document.getElementById(${JSON.stringify(ids[1])}).textContent`), "Create data table", "the library still searches the original declaration");
});

test("FSS-34 the three-language switcher fits on one row without overflow at 1440, 1024 and 390 in en, ja and zh", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome });
  assert.ok(b?.projectId);
  const { command, sessionId, origin, waitFor, evaluate } = b;

  const switcherCases = [
    ["en", "en", "Follow system"],
    ["ja", "ja", "システムに合わせる"],
    ["zh", "zh-CN", "跟随系统"],
  ] as const;
  for (const [lang, htmlLang, systemLabel] of switcherCases) {
    await b.navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=${lang}&next=%2Fsettings%2Fappearance` }, sessionId));
    await waitFor(`typeof t === 'function' && document.documentElement.lang === '${htmlLang}' && !!document.querySelector('[data-ui-language-options] a[data-ui-language=ja]')`, 20_000);
    for (const width of [1440, 1024, 390] as const) {
      await b.setViewport(width, 900);
      // Measure the page laid out at this width: the window and its emulation resize apart, and the shell settles a frame later.
      await waitFor(`innerWidth === ${width}`, 15_000);
      await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
      const layout = await evaluate<{
        tags: string[];
        systemText: string;
        visible: boolean;
        groupOverflow: boolean;
        viewportOverflow: boolean;
        buttonOverflow: boolean;
        singleRow: boolean;
        itemWrapped: boolean;
      }>(`(() => {
        const group = document.querySelector('[data-ui-language-options]');
        const links = [...group.querySelectorAll('a[data-ui-language]')];
        const groupRect = group.getBoundingClientRect();
        const rects = links.map(link => ({
          tag: link.dataset.uiLanguage,
          text: link.textContent.trim(),
          rect: link.getBoundingClientRect(),
          scrollW: link.scrollWidth,
          clientW: link.clientWidth,
          lineHeight: parseFloat(getComputedStyle(link).lineHeight) || 20,
        }));
        const tops = rects.map(item => item.rect.top);
        return {
          tags: rects.map(item => item.tag),
          systemText: rects.find(item => item.tag === 'system')?.text ?? '',
          visible: rects.every(item => item.rect.width > 0 && item.rect.height > 0),
          groupOverflow: group.scrollWidth > group.clientWidth + 1 || rects.some(item => item.scrollW > item.clientW + 1),
          viewportOverflow: groupRect.right > window.innerWidth + 1,
          buttonOverflow: rects.some(item => item.rect.left < groupRect.left - 1 || item.rect.right > groupRect.right + 1 || item.rect.right > window.innerWidth + 1),
          singleRow: Math.max(...tops) - Math.min(...tops) <= 2,
          itemWrapped: rects.some(item => item.rect.height > Math.max(48, item.lineHeight * 2.2)),
        };
      })()`);
      assert.deepEqual(layout.tags, ["system", "zh", "en", "ja"], `all 3 languages + system shown in ${lang} at ${width}px`);
      assert.equal(layout.systemText, systemLabel, `system option label in ${lang} at ${width}px`);
      assert.deepEqual(
        [layout.visible, layout.groupOverflow, layout.viewportOverflow, layout.buttonOverflow, layout.itemWrapped],
        [true, false, false, false, false],
        `3-language switcher fits without horizontal overflow in ${lang} (${systemLabel}) at ${width}px`,
      );
      if (width >= 1024) {
        assert.equal(layout.singleRow, true, `3-language switcher stays single-row in ${lang} at ${width}px`);
      }
    }
  }
});
