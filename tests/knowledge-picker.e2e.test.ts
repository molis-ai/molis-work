import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();

async function picker(t: TestContext) {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome });
  if (!b) return;
  await b.setViewport(1280, 840);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + b.projectId + "/" }, b.sessionId));
  await b.waitFor("document.documentElement.dataset.knowledgePicker === '1' && globalThis.molisWorkMaterials");
  await b.evaluate(`(() => {
    const original = molisWorkRequest;
    window.k = name => document.querySelector("[data-knowledge-picker-" + name + "]");
    window.ask = id => document.dispatchEvent(new CustomEvent("molis-work:knowledge-pick", {detail:{request_id:id}}));
    window.files = () => {
      k('kind').value = 'files';
      k('kind').dispatchEvent(new Event('change'));
    };
    window.card = n => ({ subject: {kind:'page',id:n}, title:n, plugin_title:n, brief:"", revision:"1", state:"ready", excluded:false });
    window.overview = () => ({ cards: [card('Atlas'), card('Best')], total:2, listing:false });
    window.replies = [];
    window.fileId = 'work:report.md';
    window.loads = 0;
    window.previewCalls = 0;
    window.ready = Promise.withResolvers();
    window.info = Promise.withResolvers();
    document.addEventListener("molis-work:knowledge-picked", e => replies.push(e.detail));
    window.molisWorkRequest = Object.assign(async (path, init) => {
      const url = new URL(path, location.href);
      if (path.includes('/knowledge/overview')) return overview(Number(url.searchParams.get('offset')));
      if (path.includes('/knowledge/search')) return {cards:[],status:"indexing"};
      if (path.includes('/knowledge/glob')) return { files: [{ subject:{kind:"workspace_file",id:fileId},path:'report.md',workspace_name:"Folder" }], more:false };
      if (path.includes('/materials/content')) {
        const old = previewCalls++ === 0;
        if (old) await ready.promise;
        return { subject:{kind:"workspace_file",id:fileId},title:"report.md",media_type:"text/markdown",encoding:"utf8",revision:"v"+previewCalls,data:old?"OLD":"NEW" };
      }
      if (path.endsWith('/materials/read')) {
        loads++;
        await info.promise;
        return {title:"report.md", read_revision:'a'.repeat(64)};
      }
      return original(path, init);
    }, original);
    ask("first");
  })()`);
  await b.waitFor("k('list').textContent.includes('Atlas')");
  return b;
}

test("reopening the same file ignores the previous preview and keeps the new selection", { timeout: 90_000 }, async t => {
  const b = await picker(t); if (!b) return;
  await b.evaluate("files()");
  await b.waitFor("k('open')");
  await b.evaluate("k('open').click()");
  await b.waitFor("previewCalls === 1");
  await b.evaluate("ask('second'); files()");
  await b.waitFor("k('open')");
  await b.evaluate("k('open').click()");
  await b.waitFor("k('preview-body').textContent === 'NEW'");
  await b.evaluate("ready.resolve(); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.deepEqual(await b.evaluate("[k('preview-body').textContent, replies.map(r => [r.request_id, r.outcome])]"), ["NEW", [["first", "cancelled"]]]);
});

test("changing the source while a tick is pending keeps a single checked file and a single read", { timeout: 90_000 }, async t => {
  const b = await picker(t); if (!b) return;
  await b.evaluate("files()");
  await b.waitFor("k('open')");
  const during = await b.evaluate(`(() => {
    window.tick = () => k('list').querySelector('input');
    tick().click(); k('source').dispatchEvent(new Event("change"));
    const view = [tick().checked, tick().disabled, k("confirm").disabled];
    tick().click(); info.resolve();
    return view;
  })()`);
  await b.waitFor("!k('confirm').disabled");
  assert.deepEqual(await b.evaluate("[loads, tick().checked, tick().disabled, k('chosen').children.length]"), [1, true, false, 1]);
  assert.deepEqual(during, [true,true,true]);
  await b.evaluate("tick().click()");
  assert.deepEqual(await b.evaluate("[k('confirm').disabled, k('chosen').children.length]"), [true,0]);
});

for (const fail of [false, true]) test(`removing the whole preview supersedes its earlier tick even if that read ${fail ? "fails during reselection" : "arrives late"}`, { timeout: 90_000 }, async t => {
  const b = await picker(t); if (!b) return;
  await b.evaluate(`(() => {
    const request = molisWorkRequest;
    window.pending = [];
    window.tick = n => k("list").querySelectorAll("input")[n];
    window.molisWorkRequest = Object.assign(async (path, init) => {
      if (path.includes("/knowledge/glob")) return { more: false, files: ["work", "other"].map(folder =>
        ({ subject: { kind: "workspace_file", id: folder + ":report.md" }, workspace_name: folder, path: "report.md" })) };
      if (path.endsWith("/materials/read")) {
        const read = Promise.withResolvers(); pending.push(read); return read.promise;
      }
      return request(path, init);
    }, request);
    ready.resolve(); files();
  })()`);
  await b.waitFor("tick(1)");
  await b.evaluate("k('open').click()");
  await b.waitFor("k('preview-body').textContent === 'OLD'");
  await b.evaluate(`tick(0).click(); tick(1).click(); document.querySelector('[data-picker-materials=add]').click();
    k('chosen').querySelector('button').click();`);
  assert.deepEqual(await b.evaluate("[pending.length, tick(0).checked, tick(0).disabled, tick(1).disabled, k('chosen').children.length]"), [2, false, false, true, 0]);
  if (fail) await b.evaluate("tick(0).click(); pending[0].reject(new Error('old read'))");
  else await b.evaluate("pending[0].resolve({read_revision:'a'.repeat(64)})");
  await b.evaluate("pending[1].resolve({read_revision:'b'.repeat(64)})");
  await b.waitFor("!tick(1).disabled && tick(1).checked");
  assert.deepEqual(await b.evaluate("[tick(0).checked, tick(0).disabled, k('status').getAttribute('role'), k('chosen').children.length]"), [fail, fail, "status", 1]);
  if (!fail) await b.evaluate("tick(0).click()");
  await b.evaluate("pending[2].resolve({read_revision:'c'.repeat(64)})");
  await b.waitFor("!k('confirm').disabled");
  await b.evaluate("k('confirm').click()");
  assert.deepEqual(await b.evaluate("replies[0].items.map(item => [item.ref.subject.id, item.ref.pin.read_revision])"),
    [["other:report.md", "b".repeat(64)], ["work:report.md", "c".repeat(64)]]);
});

test("each request starts with all sources, typing invalidates earlier rows before debounce", { timeout: 90_000 }, async t => {
  const b = await picker(t); if (!b) return;
  await b.evaluate("k('source').value = 'Atlas'; k('source').dispatchEvent(new Event('change')); ask('next')");
  await b.waitFor("k('list').textContent.includes('Atlas')");
  const scope = await b.evaluate("[k('source').value, k('list').children.length]");
  const count = await b.evaluate("k('query').value = 'missing'; k('query').dispatchEvent(new Event('input')); k('list').querySelectorAll('input').length");
  await b.waitFor("k('list').querySelectorAll('input').length === 0 && k('status').textContent !== t.text('workbench.picker.searching')");
  assert.deepEqual([scope, count], [["",2],0]);
  assert.equal(await b.evaluate("!k('list').querySelector('.knowledge-picker-empty') && !!k('status').textContent"), true);
});

test("a page of unavailable cards never hides later selectable materials", { timeout: 90_000 }, async t => {
  const b = await picker(t); if (!b) return;
  await b.evaluate(`window.pages = [];
    window.overview = start => {
      pages.push(start);
      return {total:3, listing:false, cards:start ? [card("Available")] : [{...card("kept"),excluded:true},{...card("gone"),state:"missing"}]};
    };ask("again")`);
  await b.waitFor("k('list').children.length > 0");
  assert.deepEqual(await b.evaluate("[pages, [...k('list').querySelectorAll('strong')].map(el=>el.textContent)]"), [[0, 2], ["Available"]]);
});

test("a failed next page retains choices, retries the same page, and sends both choices once", { timeout: 90_000 }, async t => {
  const b = await picker(t); if (!b) return;
  await b.evaluate(`window.pages = [];
    window.overview = offset => {
      pages.push(offset);
      if (pages.length === 2) throw new Error("Offline");
      return {total:3, listing:false, cards:offset ? [card("Delta")] : [card("North"),{...card("gone"),state:"missing"}]};
    }; ask("many")`);
  await b.waitFor("k('list').querySelector('button')");
  await b.evaluate("k('list').querySelector('input').click(); k('list').querySelector('button').click()");
  await b.waitFor("k('status').querySelector('button')");
  assert.deepEqual(await b.evaluate("[k('list').querySelector('input').checked, k('chosen').children.length]"), [true,1]);
  await b.evaluate("k('status').querySelector('button').click()");
  await b.waitFor("k('list').textContent.includes('Delta')");
  await b.evaluate(`
    k('list').querySelectorAll('input')[1].click();
    document.addEventListener('molis-work:knowledge-picked', () => ask('last'), {once:true});
    k('confirm').click();
  `);
  await b.waitFor("pages.length >= 4");
  assert.deepEqual(await b.evaluate("[pages, replies[1].outcome, replies[1].items.map(item=>item.ref.subject.id), k('list').closest('dialog').open]"),
    [[0,2,2,0], "confirmed", ["North", "Delta"], true]);
});

test("a confirmed choice starts at the visible chip and still lets the next request open", { timeout: 90_000 }, async t => {
  const b = await picker(t); if (!b) return;
  await b.evaluate("ask('assistant:transfer')");
  await b.waitFor("k('list').querySelector('input')");
  await b.evaluate("k('list').querySelector('input').click()");
  await b.waitFor("k('chosen').querySelector('li')?.getBoundingClientRect().width > 0");
  const result = await b.evaluate(`(() => {
    const chip = k('chosen').querySelector('li').getBoundingClientRect();
    const detail = [];
    document.addEventListener("molis-work:transfer-animate", e => {
      if (e.detail.to.kind === "assistant-composer") detail.push(e.detail.from.rect);
    }, { once:true });
    document.addEventListener("molis-work:knowledge-picked", () => ask("next"), { once:true });
    k("confirm").click();
    return { expected: { x: chip.left, y: chip.top, width: chip.width, height: chip.height }, detail };
  })()`) as { expected: Record<string, number>; detail: unknown[] };
  assert.deepEqual(result.detail, [result.expected]);
  await b.waitFor("k('list').closest('dialog').open && k('list').querySelector('input')");
  assert.deepEqual(await b.evaluate("replies.map(r => [r.request_id, r.outcome])"), [["first", "cancelled"], ["assistant:transfer", "confirmed"]]);
});

test("the preview’s whole file matches its checkbox and clearing a previous choice confirms an empty list", { timeout: 90_000 }, async t => {
  const b = await picker(t); if (!b) return;
  await b.evaluate("ready.resolve(); files()");
  await b.waitFor("k('open')");
  await b.evaluate("k('open').click()");
  await b.waitFor("k('preview-body').textContent === 'OLD'");
  await b.evaluate("document.querySelector('[data-picker-materials=add]').click()");
  assert.deepEqual(await b.evaluate("[k('list').querySelector('input').checked,k('chosen').children.length,loads]"), [true,1,0]);
  await b.evaluate(`
    k('confirm').click();
    document.dispatchEvent(new CustomEvent("molis-work:knowledge-pick", {detail:{request_id:"reopen",selected:replies[0].items}}));
    k("chosen").querySelector("button").click();
  `);
  assert.deepEqual(await b.evaluate("[k('confirm').disabled, k('confirm').textContent === t.text('workbench.picker.clear')]"), [false,true]);
  await b.evaluate("k('confirm').click()");
  assert.deepEqual(await b.evaluate("replies[1]"), { request_id: "reopen", outcome: "confirmed", items: [] });
});

test("the search label follows the scope at desktop and phone widths", { timeout: 120_000 }, async t => {
  const b = await picker(t); if (!b) return;
  const next = "/projects/" + b.projectId + "/";
  for (const [language, width] of [["zh", 1440], ["en", 1024], ["ja", 390]] as const) {
    await b.setViewport(width, 800);
    await b.navigate(() => b.command("Page.navigate", {url:b.origin + "/locale?lang=" + language + "&next=" + encodeURIComponent(next)}, b.sessionId));
    await b.waitFor("document.documentElement.dataset.knowledgePicker === '1'");
    const result = await b.evaluate(`(() => {
      const q = name => document.querySelector("[data-knowledge-picker-" + name + "]");
      document.dispatchEvent(new CustomEvent("molis-work:knowledge-pick", {detail:{request_id:"scope"}}));
      const initial = q("query").placeholder;
      q('kind').value = 'files'; q('kind').dispatchEvent(new Event('change'));
      const dialog = q("list").closest("dialog");
      return [document.documentElement.lang,innerWidth,initial,q("query").placeholder,q("query").getAttribute("aria-label"),
        dialog.scrollWidth - dialog.clientWidth, dialog.getBoundingClientRect().right <= innerWidth];
    })()`) as [string, number, string, string, string, number, boolean];
    t.diagnostic(JSON.stringify(result));
    assert.ok(result[0].startsWith(language));
    assert.notEqual(result[2], result[3]);
    assert.ok(result[3] && result[3] === result[4]);
    assert.deepEqual([result[1], result[5], result[6]], [width,0,true]);
  }
});
