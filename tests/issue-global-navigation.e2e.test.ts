import assert from "node:assert/strict";
import test from "node:test";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { enablePersonalPlugin, openGoalBrowser } from "./fixtures/goal-browser.js";
import { issueModel } from "./fixtures/issue-model.js";
import { ISSUE_FRAME, issueView, type IssueBrowser } from "./fixtures/issue-browser.js";

// Issue's way in is its glyph on the right side of the titlebar: its titlebar button left with the personal-tool slot (07-1 S4b).
const entry = '[data-side-tab="plugin:issues/capture"]';
const open = "document.body.dataset.sideOpen === 'true'", closed = "document.body.dataset.sideOpen === 'false'";

// Count the actual document requests at the fixture Host, including those from a hidden iframe.
function captureRequests(b: IssueBrowser) {
  const paths: string[] = [];
  b.server.on("request", req => {
    const url = new URL(req.url!, b.origin);
    if (url.pathname.endsWith("/side/issues/capture") || url.pathname === "/plugins/issues" && url.searchParams.get("side") === "capture") paths.push(url.pathname + url.search);
  });
  return paths;
}

async function expectClosedCapture(b: IssueBrowser, requests: readonly string[]) {
  await b.waitFor(closed);
  // Give any startup idle callback its turn, as on the measured first screen.
  await b.evaluate("new Promise(resolve => requestIdleCallback(resolve, {timeout: 4000}))");
  assert.deepEqual(requests, [], "a closed panel requests no capture document");
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(ISSUE_FRAME)}).getAttribute('src')`), null);
}

/** T405-FULL-03: one observation on refusal, without changing focus or the wait's bound. */
async function composerFocused(t: Parameters<typeof openGoalBrowser>[0], b: IssueBrowser, v: Awaited<ReturnType<typeof issueView>>) {
  try { await v.composerFocused(); }
  catch (error) {
    const child = await v.ask(`(() => {
      const input = $('[data-issue-composer] [name=description]'), style = input && d.defaultView.getComputedStyle(input);
      return { focus: d.hasFocus(), visibility: d.visibilityState, ready: d.readyState, active: d.activeElement?.outerHTML.slice(0, 260),
        input: input && { rects: input.getClientRects().length, bounds: input.getBoundingClientRect().toJSON(), disabled: input.disabled,
          hidden: !!input.closest('[hidden], [inert]'), display: style.display, visibility: style.visibility } };
    })()`).catch(String);
    const owners = await b.evaluate(`(() => {
      const describe = node => node && { tag: node.tagName, id: node.id, title: node.getAttribute('title'), side: node.getAttribute('data-side-body') };
      const frame = node => { const style = getComputedStyle(node); return { ...describe(node), src: new URL(node.src).pathname,
        rects: node.getClientRects().length, bounds: node.getBoundingClientRect().toJSON(), hidden: !!node.closest('[hidden], [inert]'),
        display: style.display, visibility: style.visibility }; };
      const outer = document.querySelector(${JSON.stringify(ISSUE_FRAME)}), owner = outer?.contentDocument;
      return { top: { focus: document.hasFocus(), visibility: document.visibilityState, active: describe(document.activeElement),
          sideOpen: document.body.dataset.sideOpen, selected: document.querySelector('[data-side-tab][aria-selected=true]')?.dataset.sideTab },
        outer: outer && frame(outer), owner: owner && { focus: owner.hasFocus(), visibility: owner.visibilityState, ready: owner.readyState,
          active: describe(owner.activeElement), children: [...owner.querySelectorAll('iframe')].slice(0, 4).map(frame) } };
    })()`).catch(String);
    t.diagnostic(`Issue composer focus: ${JSON.stringify({ child, owners })}`);
    throw error;
  }
}

/** The page and the panel side by side (or stacked on a phone), nothing cut off, the entry still clickable. */
async function beside(b: IssueBrowser, v: Awaited<ReturnType<typeof issueView>>, width: number, name: string) {
  await v.viewport(width, width < 600 ? 844 : 900); await b.waitFor(open);
  await v.shot(`${name}-${width}`);
  const geometry = await b.evaluate<Record<string, boolean>>(`(() => {
    const main = document.querySelector('[data-plugin-stage]').getBoundingClientRect(), panel = document.querySelector('[data-side-panel]').getBoundingClientRect();
    const raw = document.querySelector(${JSON.stringify(entry)});
    // In a project's Scheme C top strip (POLISH-01/02), side-view tabs live inside [data-side-menu] behind the visible [data-side-ear].
    const button = raw.closest('[data-side-menu]') ? document.querySelector('[data-side-ear]') : raw, box = button.getBoundingClientRect();
    return { visible: main.width > 200 && main.height > 100 && panel.height > 200, separate: innerWidth > 760 ? main.right <= panel.left : main.bottom <= panel.top,
      clickable: button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)), fits: document.documentElement.scrollWidth <= innerWidth };
  })()`);
  assert.deepEqual(geometry, { visible: true, separate: true, clickable: true, fits: true }, `${name} at ${width}`);
  assert.equal(await v.ask("d.documentElement.scrollWidth <= d.documentElement.clientWidth"), true, `${name} panel content fits at ${width}`);
}

test("ISSUE-35 UPP-30 the project chord requests personal membership before opening Issues and works inside other frames", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, {
    prepareHome: async homeDirectory => { await issueModel(t, homeDirectory); },
  }); if (!b) return;
  const v = await issueView(t, b, "issue-global-navigation", { enablePersonal: false });
  const requests = captureRequests(b);
  await v.viewport(1440); await v.go(`/projects/${b.projectId}/`);
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(entry)}).getAttribute('aria-keyshortcuts')`), "Meta+Shift+I");
  assert.match(await b.evaluate<string>(`document.querySelector(${JSON.stringify(entry)}).parentElement.title`), /Issue (⌘⇧I|Ctrl\+Shift\+I)/);
  await expectClosedCapture(b, requests);
  const url = await b.evaluate<string>("location.href");
  await v.chord(); await b.waitFor(open);
  const documentInPanel = `document.querySelector(${JSON.stringify(ISSUE_FRAME)})?.contentDocument`;
  const confirm = `${documentInPanel}?.querySelector('[data-side-enable-confirm]')`;
  const hasIssues = async () => (await b.web.get<{ projects: Array<{ project_id: string; plugins: string[] }> }>("/api/settings/project-plugins"))
    .projects.find(project => project.project_id === "personal")?.plugins.includes("issues");
  await b.waitFor(confirm);
  assert.equal(await hasIssues(), false);
  await b.command("Network.enable", {}, b.sessionId);
  await b.command("Network.setBlockedURLs", { urls: [b.origin + "/api/settings/projects/personal/plugins"] }, b.sessionId);
  try {
    await b.evaluate(`${confirm}.click()`);
    await b.waitFor(`${documentInPanel}?.querySelector('[data-side-enable-error]:not([hidden])')?.textContent && !${confirm}.disabled`);
    assert.equal(await hasIssues(), false, "a failed confirmation leaves the plugin disabled");
  } finally {
    await b.command("Network.setBlockedURLs", { urls: [] }, b.sessionId);
  }
  await b.evaluate(`${confirm}.click()`);
  await composerFocused(t, b, v);
  assert.equal(await hasIssues(), true, "retrying the confirmation enables Issues");
  // The chord opens the personal space's Issues wherever it is pressed (R14, batch 108).
  assert.deepEqual(requests, ["/projects/personal/side/issues/capture", "/projects/personal/side/issues/capture"]);
  assert.equal(await b.evaluate("location.href"), url, "the work stays where it was");
  await beside(b, v, 1440, "project");
  // From inside the tool the chord puts it away and the keyboard goes back to the page.
  await v.chord(); await b.waitFor(closed);
  assert.equal(await b.evaluate("document.querySelector('[data-side-panel]').contains(document.activeElement)"), false);
  // The glyph opens it and brings the keyboard along; the chord from inside puts it away. (Its titlebar button was a switch; the
  // side's glyphs open, and the side closes from its chord, ⌘\ or the layout menu — 07-1 S4b.)
  const requestsBeforeReopen = requests.length;
  await b.click(entry); await b.waitFor(open);
  await composerFocused(t, b, v);
  assert.equal(requests.length, requestsBeforeReopen, "reopening reuses the loaded view");
  await v.type("项目页里写了一半");
  await v.chord(); await b.waitFor(closed);
  // Pressed while the keyboard is inside another side view's frame, the chord still reaches the shell.
  const other = await b.evaluate<string | null>("document.querySelector('[data-side-tab^=\"plugin:\"]:not([data-side-keys])')?.dataset.sideTab ?? null");
  assert.ok(other, "a project offers another plugin side view to type in");
  {
    await b.evaluate(`document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'plugin', view: ${JSON.stringify(other.slice(7))} }, cancelable: true }))`);
    await b.waitFor(`document.querySelector('[data-side-body="${other}"] iframe')?.contentDocument?.readyState === 'complete' && 'loaded' in document.querySelector('[data-side-body="${other}"] iframe').dataset`, 15_000);
    await b.evaluate(`document.querySelector('[data-side-body="${other}"] iframe').focus()`);
    await v.chord();
    await b.waitFor(`document.querySelector('[data-side-tab="plugin:issues/capture"]').getAttribute('aria-selected') === 'true'`);
    await composerFocused(t, b, v);
  }
  assert.equal(await v.ask("$('[data-issue-composer] [name=description]').value"), "项目页里写了一半", "the draft was kept while closed");
  // The discussion is its own app in a frame; typing there, the chord still reaches the shell.
  await b.evaluate("document.dispatchEvent(new CustomEvent('molis:side-open', { detail: { tab: 'discussion' }, cancelable: true }))");
  await b.waitFor("document.querySelector('[data-side-body=\"discussion\"] iframe')?.contentDocument?.readyState === 'complete' && !!document.querySelector('[data-side-body=\"discussion\"] iframe').contentDocument.querySelector('[data-im-app]')", 15_000);
  await b.evaluate("document.querySelector('[data-side-body=\"discussion\"] iframe').focus()");
  await v.chord();
  await b.waitFor("document.querySelector('[data-side-tab=\"plugin:issues/capture\"]').getAttribute('aria-selected') === 'true'");
  await composerFocused(t, b, v);
  for (const width of [1024, 390, 320]) await beside(b, v, width, "project");

  // D-2: a target sent on the first open reaches the actual Issue detail inside the plugin frame.
  await v.viewport(1440);
  await b.click("[data-layout-open]"); await b.click("[data-layout-action=side]"); await b.waitFor(closed);
  const title = "Cold-open destination", description = "Issue selected before the panel document loads";
  const record = await v.api<{ id: string }>("/projects/personal/api/plugins/1af96624-4c5a-46a1-a53e-e5e5c6fdb973/create", { title, description, type: "bug" });
  await v.go(`/projects/${b.projectId}/`);
  await b.waitFor(closed);
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(ISSUE_FRAME)}).getAttribute('src')`), null);
  // Both requests precede the cold frame's load; its target messages must contain only the latest choice.
  await b.evaluate(`(() => {
    const frame=document.querySelector(${JSON.stringify(ISSUE_FRAME)});
    frame.addEventListener('load',()=>frame.contentWindow.addEventListener('message',event=>{
      if(event.data?.type==='molis:side-target')(window.__issueDestinations??=[]).push(event.data.target.item);
    }),{once:true});
    for(const id of ['superseded',${JSON.stringify(record.id)}])
      document.dispatchEvent(new CustomEvent('molis:side-open',{detail:{tab:'plugin',view:'issues/capture',target:{item:id}},cancelable:true}));
  })()`);
  await v.until(`!$('[data-issue-detail]').hidden && $('[data-issue-title]').textContent === ${JSON.stringify(title)}`, 15_000);
  assert.equal(await v.ask("$('[data-issue-text]').textContent"), description);
  assert.deepEqual(await b.evaluate('window.__issueDestinations'), [record.id]);

  // Save B with the same right-hand view open. Start from a closed A in a new document so its destination must await the frame load.
  const switchItem = (id: string) => `document.dispatchEvent(new CustomEvent('molis-work:work-item-changed',{detail:{item_id:${JSON.stringify(id)}}}))`;
  const openIssues = "document.dispatchEvent(new CustomEvent('molis:side-open',{detail:{tab:'plugin',view:'issues/capture'},cancelable:true}))";
  await b.evaluate(switchItem("right-pane-b") + ";" + openIssues);
  await b.waitFor(open);
  await b.evaluate(switchItem("right-pane-a"));
  if (await b.evaluate(open)) {
    await b.click("[data-layout-open]"); await b.click("[data-layout-action=side]");
  }
  await b.waitFor(closed);
  await v.go(`/projects/${b.projectId}/`);
  await b.waitFor(closed);
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(ISSUE_FRAME)}).getAttribute('src')`), null);
  await b.evaluate(`(() => {
    const frame=document.querySelector(${JSON.stringify(ISSUE_FRAME)}); window.destinationsAfterSwitch=[];
    frame.addEventListener('load',()=>frame.contentWindow.addEventListener('message',event=>{
      if(event.data?.type==='molis:side-target')window.destinationsAfterSwitch.push(event.data.target.item);
      if(event.data==='frame-checkpoint')window.frameCheckpoint=true;
    }),{once:true});
    document.dispatchEvent(new CustomEvent('molis:side-open',{detail:{tab:'plugin',view:'issues/capture',target:{item:${JSON.stringify(record.id)}}},cancelable:true}));
    ${switchItem("right-pane-b")};
  })()`);
  await b.waitFor(open);
  await v.until("!!$('[data-issue-composer]')");
  await b.evaluate(`document.querySelector(${JSON.stringify(ISSUE_FRAME)}).contentWindow.postMessage('frame-checkpoint',location.origin)`);
  await b.waitFor("window.frameCheckpoint === true");
  assert.deepEqual(await b.evaluate("window.destinationsAfterSwitch"), []);
});

test("ISSUE-31 ISSUE-35 on Home the draft survives closing and a full navigation, and Escape closes from the composer", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null); if (!b) return;
  const v = await issueView(t, b, "issue-global-navigation");
  const requests = captureRequests(b);
  await v.viewport(1440);
  await v.go("/onboarding");
  await expectClosedCapture(b, requests);
  await b.click(entry); await composerFocused(t, b, v);
  assert.deepEqual(requests, ["/projects/personal/side/issues/capture"]);
  requests.length = 0;
  await v.go("/");
  await expectClosedCapture(b, requests);
  await b.click(entry); await b.waitFor(open); await composerFocused(t, b, v);
  assert.deepEqual(requests, ["/projects/personal/side/issues/capture"]);
  await beside(b, v, 1440, "home");
  await v.type("首页写到一半，");
  await v.escape(); await b.waitFor(closed);
  assert.equal(await b.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(entry)})`), true, "focus returns to what opened it");
  // Writing is kept on this device until it is sent, across pages that each have their own panel.
  await v.go(`/projects/${b.projectId}/`);
  await v.chord(); await b.waitFor(open); await composerFocused(t, b, v);
  assert.equal(await v.ask("$('[data-issue-composer] [name=description]').value"), "首页写到一半，");
  await v.go("/"); await v.chord(); await b.waitFor(open); await composerFocused(t, b, v);
  await v.type("接着写"); await v.go("/"); await v.chord(); await b.waitFor(open); await composerFocused(t, b, v);
  assert.equal(await v.ask("$('[data-issue-composer] [name=description]').value"), "首页写到一半，接着写");
  for (const width of [1024, 390, 320]) await beside(b, v, width, "home");
});

// RAC-2803: the two ISSUE-35 cases above remain complete, including other-side and discussion recall.
test("RAC-2801 RAC-2802: native search from the nested Issue composer keeps its draft and rejects invisible or foreign senders", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null); if (!b) return;
  const v = await issueView(t, b, "issue-global-navigation");
  await v.viewport(1440); await v.go(`/projects/${b.projectId}/`);
  await b.click(entry); await b.waitFor(open); await composerFocused(t, b, v);
  await v.type("Keep this unsent draft");
  await b.evaluate(`(() => { window.searchSenders=[]; window.issueSearchFrame=document.querySelector(${JSON.stringify(ISSUE_FRAME)});
    addEventListener('message', event => { if(event.data?.type==='molis:side-key') { const f=window.issueSearchFrame, body=f.closest('[data-side-body]');
      window.searchSenders.push({keys:event.data.keys,origin:event.origin===location.origin,source:event.source===f.contentWindow,
        connected:f.isConnected,visible:!body.hidden&&!body.closest('[inert]')&&document.body.dataset.sideOpen==='true',current:body.dataset.sideBody===document.querySelector('[data-side-tab][aria-selected=true]')?.dataset.sideTab}); } }); })()`);
  await v.ask(`(() => { window.nativeSearchKeys=[]; d.addEventListener('keydown',e=>{if(['KeyK','KeyF'].includes(e.code))window.nativeSearchKeys.push({trusted:e.isTrusted,code:e.code,meta:e.metaKey,prevented:e.defaultPrevented,composing:e.isComposing,repeat:e.repeat,focused:d.activeElement===e.target});});return true; })()`);
  const press = async (code: string, modifiers = 4) => {
    for (const type of ['keyDown','keyUp']) await b.command('Input.dispatchKeyEvent', {type,code,key:code==='Escape'?'Escape':code.slice(3).toLowerCase(),modifiers,
      windowsVirtualKeyCode:code==='Escape'?27:code.charCodeAt(3)}, b.sessionId);
  };
  const closedSearch = "!document.querySelector('[data-global-search-dialog]').open";
  const openedSearch = "document.querySelector('[data-global-search-dialog]').open && document.activeElement===document.querySelector('[data-global-search]')";
  for (const code of ['KeyK','KeyF']) {
    await v.press('[data-issue-composer] [name=description]');
    await press(code); await b.waitFor(openedSearch);
    await b.evaluate('new Promise(resolve=>setTimeout(resolve,100))');
    assert.equal(await b.evaluate(openedSearch), true, 'one chord must not toggle search twice');
    await press('Escape',0); await b.waitFor(closedSearch);
    assert.equal(await b.evaluate(open), true);
  }
  const receipts=await v.ask<Array<Record<string,unknown>>>('window.nativeSearchKeys');
  t.diagnostic('RAC-2801 native receipts: '+JSON.stringify(receipts));
  assert.deepEqual(receipts.map(r=>({trusted:r.trusted,meta:r.meta,prevented:r.prevented,composing:r.composing,repeat:r.repeat,focused:r.focused})),
    Array.from({length:2},()=>({trusted:true,meta:true,prevented:false,composing:false,repeat:false,focused:true})));
  assert.deepEqual(await b.evaluate('window.searchSenders'), ['Mod+K','Mod+F'].map(keys=>({keys,origin:true,source:true,connected:true,visible:true,current:true})));
  await v.press('[data-issue-composer] [name=description]'); await v.type("; continued");
  assert.equal(await v.ask("$('[data-issue-composer] [name=description]').value"), "Keep this unsent draft; continued");
  assert.equal(await b.evaluate(`window.issueSearchFrame===document.querySelector(${JSON.stringify(ISSUE_FRAME)})`), true);

  // Protocol probes exercise the actual shell listener; these are not native-input evidence.
  const probe = async (setup: string, keys = 'Mod+K', origin = 'location.origin', source = 'window.issueSearchFrame.contentWindow') => {
    await b.evaluate(`(() => { ${setup}; window.dispatchEvent(new MessageEvent('message',{origin:${origin},source:${source},data:{type:'molis:side-key',keys:${JSON.stringify(keys)}}})); })()`);
    await b.evaluate('new Promise(resolve=>setTimeout(resolve,100))');
    assert.equal(await b.evaluate(closedSearch), true, `source boundary: ${setup || keys}`);
  };
  await probe('', 'Mod+Shift+K');
  await probe('', 'Mod+K', "'https://wrong-origin.invalid'");
  await probe("const frame=document.createElement('iframe');frame.id='foreign-shortcut';document.body.append(frame)", 'Mod+K', 'location.origin', "document.querySelector('#foreign-shortcut').contentWindow");
  await probe("window.issueSearchFrame.closest('[data-side-body]').hidden=true");
  await b.evaluate("window.issueSearchFrame.closest('[data-side-body]').hidden=false");
  await probe("window.issueSearchFrame.style.visibility='hidden'");
  await b.evaluate("window.issueSearchFrame.style.visibility=''");
  await probe("window.issueSearchFrame.closest('[data-side-body]').inert=true");
  await b.evaluate("window.issueSearchFrame.closest('[data-side-body]').inert=false");
  await probe("window.issueSearchFrame.closest('[data-side-body]').dataset.sideBody='plugin:inactive/probe'");
  await b.evaluate("window.issueSearchFrame.closest('[data-side-body]').dataset.sideBody='plugin:issues/capture'");
  // The probes above took the keyboard out of the tool, so the side closes from the layout menu (its titlebar button that did
  // this left in 07-1 S4b).
  await b.click("[data-layout-open]"); await b.click("[data-layout-action=side]"); await b.waitFor(closed);
  await probe(''); // mounted but panel closed
  await b.click(entry); await b.waitFor(open);
  await probe("window.removedSearchSource=window.issueSearchFrame.contentWindow;window.issueSearchFrame.remove()", 'Mod+K', 'location.origin', 'window.removedSearchSource');
});

test("UPP-30 B2R-09 capture into personal space through whichever plugin takes a sentence there, then find it from the overview grouped by plugin", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["todo"] });
  if (!b) return;
  const todo = await pluginFrameBrowser(t, b, "todo");
  const visit = (path: string) => b.navigate(() => b.command("Page.navigate", { url: b.origin + path }, b.sessionId));
  const { todoManifest } = await import("@molis-ai/molis-work-plugin-todo");
  await visit("/projects/" + b.projectId + "/");
  const panel = "[data-personal-tasks=capture]";
  const offered = "Array.from(document.querySelectorAll('[data-personal-tasks-body] option'), option => option.value.split('\\u0000')[1])";
  const settled = "!!document.querySelector('[data-personal-tasks-body] form') || document.querySelector('[data-personal-tasks-body]').textContent === t.text('workbench.personal-tasks.no-entry')";
  // Todo is not in the personal space yet: nothing names it, and the capture offers only what the personal space takes.
  await b.click(panel + " summary"); await b.waitFor(settled);
  assert.equal((await b.evaluate<string[]>(offered)).includes("todo"), false);
  await b.click(panel + " summary");
  await enablePersonalPlugin(b.web, "todo");
  // The personal space starts Todo after its membership changes: its creation entry is offered once that start has finished.
  const focus = { context_id: "personal-capture", plugin_id: "home", activity: "editing", granularity: "object", object: { kind: "project", id: b.projectId }, targets: [{ kind: "object", role: "object", text: "" }] };
  for (const deadline = Date.now() + 15_000; ; await new Promise(resolve => setTimeout(resolve, 100))) {
    const { plan } = await b.web.post<{ plan: { candidates: { origin: string; offer_id: string }[] } }>("/projects/personal/api/contextual/candidates", { pane_id: "personal-capture", focus });
    if (plan.candidates.some(entry => entry.origin === "intake" && entry.offer_id === "todo")) break;
    assert.ok(Date.now() < deadline, "the personal space offers Todo's creation entry once Todo has started there");
  }
  await b.click(panel + " summary");
  await b.waitFor("!!document.querySelector('[data-personal-tasks-body]').firstChild");
  assert.ok(await b.evaluate("!!document.querySelector('[data-personal-tasks-body] form input')"), await b.evaluate<string>("document.querySelector('[data-personal-tasks-body]').textContent"));
  assert.ok((await b.evaluate<string[]>(offered)).includes("todo"));
  await b.evaluate("(select => { select.value = Array.from(select.options).find(option => option.value.endsWith('\\u0000todo')).value; })(document.querySelector('[data-personal-tasks-body] select'))");
  // A language choice now reloads the page (总规范第 93 条), so the open capture form is not carried across one here; the
  // reload itself is covered by tests/language-switch-reload.e2e.test.ts.
  await b.evaluate("window.captureInput=document.querySelector('[data-personal-tasks-body] form input'); captureInput.value='B2 personal capture'; captureInput.focus()");
  assert.equal(await b.evaluate("captureInput.form.querySelector('button[type=submit]').textContent"), await b.evaluate("t.text('workbench.personal-tasks.save')"));
  // A rejected write leaves the original form editable and retryable.
  await b.evaluate(`(() => { const real = window.fetch;
    window.fetch = (input, init) => {
      if (new URL(input?.url || input, location.href).pathname === '/projects/personal/api/contextual/create' && (init?.method || input?.method) === 'POST') {
        window.fetch = real;
        return new Promise(resolve => { window.rejectCapture = () => resolve(Response.json({ message: 'capture temporarily unavailable' }, { status: 503 })); });
      }
      return real(input, init);
    };
  })()`);
  await b.click(panel + " form button[type=submit]");
  await b.waitFor("typeof window.rejectCapture === 'function'");
  assert.equal(await b.evaluate("captureInput.readOnly"), true);
  await b.evaluate("window.rejectCapture()");
  await b.waitFor("captureInput.form?.lastElementChild.textContent && !captureInput.form.querySelector('button[type=submit]').disabled");
  assert.deepEqual(await b.evaluate("[captureInput.readOnly, captureInput.value]"), [false, "B2 personal capture"]);
  await b.click(panel + " form button[type=submit]");
  await b.waitFor("!document.querySelector('[data-personal-tasks-body] form')");
  await b.waitFor("document.querySelector('[data-personal-tasks-body]').textContent === t.text('workbench.personal-tasks.saved')");
  await b.web.post("/projects/" + b.projectId + "/api/plugins/" + todoManifest.plugin_uuid + "/items", { title: "B2 project task" });
  await visit("/projects/personal/");
  const { runningPartitionPlatformServices } = await import("@molis-ai/molis-work-app-local-host");
  const { installIdentity } = await import("@molis-ai/molis-work-plugin-runtime");
  const { refreshedOverview } = await import("./fixtures/overview-read.js");
  await refreshedOverview(() => b.web.post("/api/runtime/overview/read", { kinds: ["task"] }));
  // SLIM-20. Ask the real Host for one record per page so both projects exercise the panel’s continuation.
  await b.evaluate(`(() => { const fetchPage = window.fetch;
    window.fetch = (input, init) => {
      if (new URL(input?.url || input, location.href).pathname.endsWith('/api/runtime/overview/read') && typeof init?.body === 'string') {
        init = { ...init, body: JSON.stringify({ ...JSON.parse(init.body), page_size: 1 }) };
      }
      return fetchPage(input, init);
    };
  })()`);
  const overview = runningPartitionPlatformServices(b.homeDirectory)!.overview;
  for (const id of ["personal", b.projectId!]) overview.markDirty(id, installIdentity(todoManifest));
  await b.click("[data-personal-tasks=overview] summary");
  await b.waitFor("!!document.querySelector('[data-personal-tasks-body] [role=status]')");
  assert.equal(await b.evaluate("document.querySelectorAll('[data-personal-tasks-body] a').length"), 0);

  const more = "[data-personal-tasks-body] button";
  await b.waitFor("document.querySelector('[data-personal-tasks-body] button')?.textContent === t.text('workbench.personal-tasks.load-more')");
  const first = await b.evaluate<string>("document.querySelector('[data-personal-tasks-body] a').textContent");
  assert.ok(first.includes("B2 personal capture") || first.includes("B2 project task"));
  await b.click(more);
  await b.waitFor(`(() => {
    const body = document.querySelector('[data-personal-tasks-body]');
    return !body.querySelector('button') && body.textContent.includes('B2 personal capture') && body.textContent.includes('B2 project task');
  })()`);
  // One group per plugin, under the plugin's own name; both rows are Todo's.
  const groups = await b.evaluate<{ name: string; rows: number }[]>("Array.from(document.querySelectorAll('[data-personal-tasks-body] > section'), section => ({ name: section.querySelector('h3').textContent, rows: section.querySelectorAll('a').length }))");
  const todoGroup = groups.find(group => group.rows === 2);
  assert.ok(todoGroup && todoGroup.name !== await b.evaluate("t.text('workbench.personal-tasks.another-plugin')"), JSON.stringify(groups));
  const links = await b.evaluate<{ title: string; url: string }[]>("Array.from(document.querySelectorAll('[data-personal-tasks-body] a'), a => ({ title: a.textContent, url: a.href }))");
  assert.equal(new URL(links.find(row => row.title.includes("B2 personal capture"))!.url).pathname, "/projects/personal/");
  const owner = new URL(links.find(row => row.title.includes("B2 project task"))!.url);
  assert.equal(owner.pathname, "/projects/" + b.projectId + "/");
  assert.equal(owner.searchParams.get("openPlugin"), todoManifest.plugin_uuid);
  await b.navigate(() => b.click("[data-personal-tasks-body] a[href^='/projects/" + b.projectId + "/']"));
  await todo.waitFor("document.querySelector('[data-todo-field=title]')?.value === 'B2 project task'");
});
