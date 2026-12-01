import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { openProjectVersionStores } from '@molis-ai/molis-work-app-local-host';
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openGoalBrowser } from './fixtures/goal-browser.js';
import { reviewEvidenceUrl } from "./fixtures/review-evidence.js";
import { pinnedArtifact } from "./fixtures/artifacts.js";
import { installProducers } from "./fixtures/installed-producers.js";

const shots = reviewEvidenceUrl("product-experience-20260926/");

test('Product journeys: discover tools, create from empty states, save and recover without losing context', { timeout: 240_000 }, async t => {
  // Batch 107: Pages and Dataset are partition plugins, on where a project turned them on.
  const b = await openGoalBrowser(t, 'seeded', undefined, undefined, undefined, undefined, { projectPlugins: ['pages', 'dataset'] }); if (!b) return;
  try {
  const { origin, projectId, command, sessionId, navigate, evaluate, click, waitFor, reloadPage } = b;
  const views = Object.fromEntries(await Promise.all(["dataset", "form", "ppt", "lingguang", "cognia", "pages"].map(async id => [id, await pluginFrameBrowser(t, b, id)])));
  await mkdir(shots, { recursive: true });
  const size = (width: number, height = 900) => command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 }, sessionId);
  const shot = async (name: string) => {
    await evaluate('document.fonts.ready');
    const { data } = await command<{ data: string }>('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, sessionId);
    await writeFile(new URL(name + '.png', shots), Buffer.from(data, 'base64'));
  };
  const open = async (plugin: string) => {
    // A real click in the scrollable rail, using its actual hit target.
    await click(`[data-plugin-strip] [data-plugin-id="${plugin}"], [data-global-menu] [data-plugin-id="${plugin}"]`);
    await waitFor(`document.body.dataset.desktopSurface === '${plugin === 'goals' ? 'goal' : plugin}'`, 12_000);
  };
  const input = async (selector: string, value: string) => (views[selector.match(/data-(dataset|form|ppt|lingguang|cognia)-/)?.[1] ?? ""] ?? b).evaluate(`(() => { const input = document.querySelector(${JSON.stringify(selector)}); input.focus(); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await size(1440);
  await navigate(() => command('Page.navigate', { url: `${origin}/projects/${projectId}/` }, sessionId));
  await waitFor("document.querySelector('[data-home-sources]')", 20_000);
  await shot('home-desktop');
  // Every plugin is one click from the switcher in front of the Assistant; the Dock keeps the chosen ones on screen.
  await click('[data-plugin-picker-toggle]');
  assert.equal(await evaluate("document.querySelector('[data-plugin-picker-toggle]').getAttribute('aria-expanded')"), 'true');
  assert.ok(await evaluate("document.querySelector('[data-plugin-picker-popover] [data-plugin-id=dataset]').getBoundingClientRect().height > 0"));
  await shot('navigation-expanded');
  await click('[data-plugin-picker-toggle]');
  await reloadPage();
  await waitFor("document.querySelector('[data-dock-pins] [data-top-corner-toggle]')");
  const datasetTool = '[data-global-search-kind="plugin"][data-global-search-id="dataset"]';
  const findDatasetTool = async () => {
    await click('[data-global-search-open]');
    await input('[data-global-search]', 'dataset');
    // Remote hits appear above local tools. Indexing schedules another search, so wait for the displayed
    // query to finish before taking a picture or aiming at the tool, on either size of screen.
    await waitFor(`(() => {
      const status = document.querySelector('[data-global-search-status]');
      return document.querySelector('[data-global-search]')?.value === 'dataset'
        && (status?.hidden || status?.dataset.mwState === 'partial')
        && !!document.querySelector('${datasetTool}');
    })()`, 20_000);
  };
  await findDatasetTool();
  await shot('search-tools');
  await click(datasetTool);
  await waitFor("!document.querySelector('[data-global-search-dialog]').open && document.body.dataset.desktopSurface === 'dataset'");
  await views.dataset.click('[data-dataset-empty] [data-dataset-new]');
  await views.dataset.waitFor("!document.querySelector('[data-dataset-stage-workspace]').hidden && document.querySelector('[data-dataset=workbench]').getAttribute('aria-busy') === 'false'");
  await input('[data-dataset-title]', '产品体验验证');
  await views.dataset.waitFor("document.querySelector('[data-dataset-editor-status]').textContent === '已保存'");
  await views.dataset.click('[data-dataset-stage-workspace] .plugin-stage-more > summary');
  assert.equal(await views.dataset.evaluate("document.querySelector('[data-dataset-export-csv]').getBoundingClientRect().width > 0"), true);
  await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' }, sessionId);
  await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' }, sessionId);
  assert.equal(await views.dataset.evaluate("document.querySelector('[data-dataset-stage-workspace] .plugin-stage-more').open"), false);
  await shot('dataset-desktop');
  for (const [plugin, attr] of [['form', 'new'], ['ppt', 'new']] as const) {
    await open(plugin);
    await views[plugin].click(`[data-${plugin}-empty] [data-${plugin}-${attr}]`);
    await views[plugin].waitFor(`!document.querySelector('[data-${plugin}-stage-workspace]').hidden`);
    await shot(`${plugin}-desktop`);
  }
  await open('lingguang');
  await views.lingguang.click('[data-lingguang-empty] [data-lingguang-capture]');
  await views.lingguang.waitFor("!document.querySelector('[data-lingguang-stage-workspace]').hidden");
  await input('[data-lingguang-body]', '这一笔需要真实保存');
  await views.lingguang.waitFor("document.querySelector('[data-lingguang-save-status]').textContent === '已保存'");
  // An actual failed HTTP save must leave the draft available and offer recovery.
  await evaluate(`(() => { const original = window.fetch; window.restorePolishFetch = () => window.fetch = original; window.fetch = (url, init) => init?.method === 'POST' && String(url).includes('/api/plugins/1664eed4-14e6-4a1d-816d-0583cff24bab/sparks/') ? Promise.resolve(new Response(JSON.stringify({ error: '保存暂时失败' }), { status: 503, headers: { 'content-type': 'application/json' } })) : original(url, init); })()`);
  await input('[data-lingguang-body]', '失败后这一笔也要保留');
  await views.lingguang.waitFor("document.querySelector('[data-lingguang-save-status]').textContent === '保存失败'");
  assert.equal(await views.lingguang.evaluate("document.querySelector('[data-lingguang-body]').value"), '失败后这一笔也要保留');
  await shot('save-recovery');
  await evaluate('window.restorePolishFetch()');
  await views.lingguang.click('[data-lingguang-save-retry]');
  await views.lingguang.waitFor("document.querySelector('[data-lingguang-save-status]').textContent === '已保存'");
  await views.lingguang.click('[data-lingguang-back]');
  await views.lingguang.click('[data-lingguang-id]');
  assert.equal(await views.lingguang.evaluate("document.querySelector('[data-lingguang-body]').value"), '失败后这一笔也要保留');
  assert.equal(await views.lingguang.evaluate("document.querySelector('dialog[data-lingguang-dispatch]') === null"), true);
  await command('Browser.grantPermissions', { origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  await views.lingguang.click('[data-lingguang-dispatch-current]');
  // VUX-19: the icon button answers with a check in its own box once the clipboard took the text.
  await views.lingguang.waitFor("document.querySelector('[data-lingguang-dispatch-current]').dataset.copy === 'done' && document.querySelector('[data-lingguang-dispatch-current] [data-copy-face=done] use')?.getAttribute('href') === '#icon-check'");
  assert.match(await evaluate<string>('navigator.clipboard.readText()'), /失败后这一笔也要保留/);
  await open('market');
  await waitFor("!document.querySelector('[data-market-open=cognia]').hidden");
  await shot('market-desktop');
  await click('[data-market-open=cognia]');
  await waitFor("document.body.dataset.desktopSurface === 'cognia'");
  await views.cognia.waitFor("document.querySelector('[data-cognia-rows] .cognia-empty')");
  await input('[data-cognia-search]', '没有这份资料');
  await views.cognia.waitFor("document.querySelector('[data-cognia-rows]').textContent.includes('没有符合条件的资料')");
  await views.cognia.click('[data-cognia-action=clear-filters]');
  await views.cognia.waitFor("document.querySelector('[data-cognia-rows]').textContent.includes('把已有的知识带进来')");
  await shot('cognia-desktop');
  await views.cognia.click('[data-cognia-action=model-settings]');
  await waitFor("document.querySelector('[data-work-surface=settings] [data-model-settings]') || document.querySelector('[data-directory-panel=settings] [data-settings-section=models][aria-current]')", 10_000);
  // The first page lists no plugin for its own sake (specs/screen-polish §八之二); a plugin with nothing new opens from the strip.
  await open('home');
  await open('pages');
  await waitFor("document.body.dataset.desktopSurface === 'pages'");
  await size(390, 844);
  await shot('pages-mobile');
  await findDatasetTool();
  await click(datasetTool);
  await waitFor("document.body.dataset.desktopSurface === 'dataset' && !document.querySelector('[data-workspace]').classList.contains('is-directory-drawer-open')");

  for (const plugin of ['home', 'dataset', 'form', 'ppt', 'lingguang', 'cognia']) {
    await evaluate(`document.querySelector('[data-plugin-strip] [data-plugin-id="${plugin}"]').click()`);
    await waitFor(`document.body.dataset.desktopSurface === '${plugin}'`);
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), `${plugin} must fit the viewport`);
    await shot(`${plugin}-mobile`);
  }
  await evaluate("document.documentElement.dataset.resolvedTheme = 'dark'");
  await shot('cognia-mobile-dark');
  await command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, sessionId);
  await evaluate("document.querySelector('[data-plugin-id=home]').click()");
  await waitFor("document.querySelector('[data-home-sources] [data-home-control]')");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('[data-home-sources] [data-home-control]')).transitionDuration"), '0s');
  } catch (error) { console.error(error); throw error; }
});

test('Artifact tabs restore the exact item after switching, reload and split', { timeout: 180_000 }, async t => {
  const b = await openGoalBrowser(t, 'seeded'); if (!b) return;
  try {
  const { origin, projectId, command, sessionId, navigate, evaluate, click, waitFor, reloadPage } = b;
  const app = openProjectVersionStores(b.store);
  installProducers(b.store.db, { plugin_id: 'db155760-96b5-4c7f-aa1c-ce05ad88f8c4', artifact_types: ['io.molis.work.document'] });
  for (const id of ['polish/a', 'polish-b']) app.artifacts.commands.registerVersion({ ...pinnedArtifact(`验证 ${id}`),
    project_id: projectId!, actor_id: 'polish-test', artifact_id: id, version: 1,
    artifact_type_id: 'io.molis.work.document', schema_version: 1,
    producer: { plugin_id: 'db155760-96b5-4c7f-aa1c-ce05ad88f8c4', plugin_version: '1.0.0', binding_signature: 'polish-fixture' },
    content: { kind: 'inline', payload: { title: `验证 ${id}`, content: `内容 ${id}` } }, metadata: {},
  });
  const prefix = `/projects/${projectId}`;
  await command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command('Page.navigate', { url: origin + prefix + '/' }, sessionId));
  await click('[data-plugin-strip] [data-plugin-id=artifacts]');
  const openArtifact = async (id: string) => {
    const path = `${prefix}/artifacts/${encodeURIComponent(id)}/versions/1`;
    await waitFor(`document.querySelector('[data-artifact-directory] a[href="${path}"]')`, 10_000);
    await click(`[data-artifact-directory] a[href="${path}"]`);
    await waitFor(`document.querySelector('[data-artifact-detail] [data-artifact-id="${id}"][data-artifact-version="1"]')`, 10_000);
    return await evaluate<string>("document.querySelector('.tab-item[aria-current][data-plugin=artifacts]').dataset.tabId");
  };
  const a = await openArtifact('polish/a');
  await click('[data-artifact-collapse]');
  await waitFor("document.querySelector('[data-artifact-stage-shell]').dataset.expanded === 'false'");
  const second = await openArtifact('polish-b');
  assert.notEqual(a, second);
  const isA = "!!document.querySelector('[data-artifact-detail] [data-artifact-id=\"polish/a\"][data-artifact-version=\"1\"]') && document.querySelector('[data-artifact-stage-shell]').dataset.expanded === 'true'";
  await click(`[data-tab-id="${a}"]`); await waitFor(isA);
  await click('[data-plugin-id=home]');
  await click(`[data-tab-id="${a}"]`); await waitFor(isA);
  await reloadPage(); await waitFor(isA, 10_000);
  await click('[data-layout-open]'); await click('[data-layout-split=right]');
  await waitFor("document.querySelectorAll('[data-tab-pane]').length === 2 && document.querySelectorAll('iframe.tab-content-frame').length === 0 && [...document.querySelectorAll('[data-tab-pane]')].every(pane => pane.querySelector('[data-artifact-id=\"polish/a\"][data-artifact-version=\"1\"]'))", 20_000);
  } catch (error) { console.error(error); throw error; }
});

test('Search opens an owner record in the visible split pane without creating a false item tab', { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, 'seeded'); if (!b) return;
  const { origin, projectId, command, sessionId, navigate, evaluate, click, waitFor } = b;
  const dataset = await pluginFrameBrowser(t, b, "dataset");
  await command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command('Page.navigate', { url: `${origin}/projects/${projectId}/` }, sessionId));
  await click('[data-plugin-strip] [data-plugin-id=dataset]');
  await dataset.click('[data-dataset-empty] [data-dataset-new]');
  await dataset.waitFor("!document.querySelector('[data-dataset-stage-workspace]').hidden && document.querySelector('[data-dataset=workbench]').getAttribute('aria-busy') === 'false'");
  await dataset.evaluate("(() => { const el = document.querySelector('[data-dataset-title]'); el.value = '分屏查找这份数据'; el.dispatchEvent(new Event('input', {bubbles:true})); })()");
  await dataset.waitFor("document.querySelector('[data-dataset-editor-status]').textContent === '已保存'");
  assert.equal(await dataset.evaluate("document.querySelector('[data-dataset-id] strong').textContent"), '分屏查找这份数据');
  const id = await dataset.evaluate<string>("document.querySelector('[data-dataset-id]').dataset.datasetId");
  // 07-S2 (口径 8, PFG-24): a plugin still open in another column is recalled there, so Dataset's tab is closed first; this case
  // is about the search opening the record in the split pane itself (recall is open-recall-layout's).
  await click('.tab-item[data-plugin=dataset] [data-tab-close]');
  await waitFor("!document.querySelector('.tab-item[data-plugin=dataset]')");
  await click('[data-plugin-id=home]');
  await click('[data-layout-open]'); await click('[data-layout-split=right]');
  await waitFor("document.querySelectorAll('[data-tab-pane]').length === 2");
  const targetPane = await evaluate<string>("document.querySelector('.tab-pane.is-focused').dataset.tabPane");
  const ownerFrame = `[data-tab-pane="${targetPane}"] [data-work-surface="dataset"]:not([hidden]) iframe[data-plugin-frame="dataset"]`;
  const pane = await pluginFrameBrowser(t, b, "dataset", undefined, ownerFrame);
  const responses: Array<{ requestId: string; url: string }> = [];
  const contexts: unknown[] = [];
  t.after(b.on('Network.responseReceived', (params, sourceSession) => {
    const response = params.response as { url?: string } | undefined;
    if (sourceSession === sessionId && response?.url?.includes('/api/search/')) { responses.push({ requestId: String(params.requestId), url: response.url }); if (responses.length > 4) responses.shift(); }
  }));
  for (const method of ['Runtime.executionContextCreated', 'Runtime.executionContextDestroyed', 'Page.frameDetached']) t.after(b.on(method, (params, sourceSession) => {
    const context = params.context as { id?: number; auxData?: unknown } | undefined;
    contexts.push({ method, session: sourceSession, context: context ? { id: context.id, auxData: context.auxData } : undefined, executionContextId: params.executionContextId, frameId: params.frameId });
    if (contexts.length > 12) contexts.shift();
  }));
  await command('Network.enable', {}, sessionId);
  await click('[data-global-search-open]');
  await evaluate("(() => { const el = document.querySelector('[data-global-search]'); el.value = '分屏查找这份数据'; el.dispatchEvent(new Event('input', {bubbles:true})); })()");
  // Content results come from the system search, so they arrive after the request, not with the keystroke.
  await waitFor(`Boolean(document.querySelector('[data-global-search-id="${id}"]'))`);
  await click(`[data-global-search-id="${id}"]`);
  await waitFor(`document.querySelector(${JSON.stringify(ownerFrame)})`, 20_000);
  try { await pane.waitFor("document.querySelector('[data-dataset-title]')?.value === '分屏查找这份数据' && !document.querySelector('[data-dataset-stage-workspace]').hidden", 20_000); }
  catch (error) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reads = await Promise.allSettled([
      command('Runtime.evaluate', { expression: `(()=>{const f=document.querySelector(${JSON.stringify(ownerFrame)}),hit=document.querySelector('[data-global-search-id="${id}"]');return {id:${JSON.stringify(id)},targetPane:${JSON.stringify(targetPane)},hit:hit?{...hit.dataset}:null,pane:document.querySelector('.tab-pane.is-focused')?.dataset.tabPane,saved:localStorage.getItem('molis-work-tab-workspace:'+document.body.dataset.projectId),frame:f?{src:f.src,hidden:f.hidden,pane:f.dataset.paneOwner,tab:f.dataset.paneTab,ready:f.contentDocument?.readyState,children:[...f.contentDocument?.querySelectorAll('iframe[data-plugin-frame]')||[]].map(c=>({src:c.src,plugin:c.dataset.pluginFrame,connected:c.isConnected}))}:null}})()`, returnByValue: true }, sessionId, 1500),
      Promise.race([pane.evaluate("({url:location.href,title:document.querySelector('[data-dataset-title]')?.value,workspaceHidden:document.querySelector('[data-dataset-stage-workspace]')?.hidden,ids:[...document.querySelectorAll('[data-dataset-id]')].map(n=>n.dataset.datasetId)})", 1500), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('T405 Dataset child diagnostic unavailable after 1500ms')), 1500); })]).finally(() => clearTimeout(timer)),
      ...responses.map(async response => ({ url: response.url, body: (await command<{ body: string }>('Network.getResponseBody', { requestId: response.requestId }, sessionId, 1500)).body.slice(0, 6000) })),
    ]);
    t.diagnostic('T405 Dataset search/open failed ' + JSON.stringify({ contexts, reads: reads.map(value => value.status === 'fulfilled' ? value.value : { unavailable: String(value.reason) }) }));
    throw error;
  }
  assert.equal(await evaluate("document.querySelectorAll('.tab-item[data-plugin=dataset][data-item-id]').length"), 0);
});
