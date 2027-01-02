import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ChromeHarness, locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import { UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";

import { chinesePagePacks, pageTextForPacks, pageTextScriptForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";
import { MICRO_INTERACTION_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import { FUNCTIONS_CLIENT_FACTORY_SCRIPT } from "../apps/workbench/src/judgment-rules/client.ts";
import { renderFunctionsWorkbench } from "../apps/workbench/src/judgment-rules/ui.ts";

const packs = chinesePagePacks();
const primitives = {
  escape: (value: unknown) => String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;"),
  text: pageTextForPacks("zh", packs),
};

function pageHtml(): string {
  const embed = (source: string) => source.replace(/<\/script/gi, "<\\/script");
  const workbench = withPagePacks("zh", packs, () => renderFunctionsWorkbench({ primitives }));
  return `<!doctype html><meta charset="utf-8"><body>${workbench}
<script>
${embed(pageTextScriptForPacks("zh", packs))}
${embed(MICRO_INTERACTION_CLIENT_SCRIPT)}
const catalog = {
  subjects: [],
  destinations: [{ destination_id: "agent.mcp", kind: "mcp", title: "Agent", when: "", configure_at: "", effect: "", subject_kinds: [], option_ids: ["action.notes"] }],
  options: [{ option_id: "action.notes", destination_id: "agent.mcp", title: "读取笔记", source: "plugin",
    plugin_id: "notes", plugin_title: "项目笔记", subject_kinds: [], clickable: true,
    action_ref: { capability_id: "notes.read", provider_id: "notes-install" } }]
};
var records = {
  "fn-1": { id: "fn-1", name: "旧名称", function_key: "old_key", instructions: "旧说明",  primitive: "choice", criteria: [{ key: "yes", description: "是" }, { key: "no", description: "否" }], updated_at: "t0", use_id: "agent.mcp", subject_kinds: [], option_map: {},
    action_map: { yes: { provider_id: "notes-install", capability_id: "notes.read" } }, samples: [], last_preview: null },
  "fn-2": { id: "fn-2", name: "另一条", function_key: "other_key", instructions: "另一说明",  primitive: "choice", criteria: [{ key: "yes", description: "是" }, { key: "no", description: "否" }], updated_at: "t0", use_id: null, subject_kinds: [], option_map: {}, samples: [], last_preview: null },
  "fn-3": { id: "fn-3", name: "旧种类", function_key: "unlisted_key", instructions: "说明", primitive: "choice", criteria: [{ key: "yes", description: "是" }, { key: "no", description: "否" }], updated_at: "t0", use_id: null, subject_kinds: ["coding_run"], option_map: {}, action_map: {}, samples: [], last_preview: null }
};
window.__posts = [];
window.__handle = async (method, path, body) => {
  if (method === "GET" && path === "/api/functions/namesakes") return { status: 200, body: { rules: window.__namesakes || [] } };
  if (method === "POST" && path === "/api/functions/namesakes") {
    window.__posts.push({ path, body });
    return { status: 200, body: { rules: window.__namesakes } };
  }
  if (method === "GET" && path.endsWith("/places")) {
    if (window.__holdPlaces) await window.__holdPlaces;
    return { status: 200, body: { places: window.__places || [] } };
  }
  if (method === "POST" && path.endsWith("/configure")) {
    window.__posts.push({ path, body });
    return { status: 200, body: {} };
  }
  if (method === "POST" && path.endsWith("/samples")) {
    const current = records[path.split("/")[3]];
    window.__posts.push({ path, body });
    if (window.__holdSample) await window.__holdSample;
    current.samples.push({ id: "row-" + current.samples.length, input: body.input, label: body.label || "" });
    return { status: 200, body: { function: current } };
  }
  if (method === "GET" && path === "/api/functions/catalog") return { status: 200, body: { catalog } };
  if (method === "GET" && path === "/api/functions") return { status: 200, body: { functions: Object.values(records).filter(rec => rec.id !== window.__omit) } };
  const one = path.match(/^\\/api\\/functions\\/([^/]+)$/);
  if (method === "GET" && one && records[decodeURIComponent(one[1])]) return { status: 200, body: { function: records[decodeURIComponent(one[1])] } };
  if (method === "POST" && path === "/api/functions") {
    window.__posts.push({ path, body });
    const created = { id: "fn-created-" + window.__posts.length, name: body.primitive, function_key: body.primitive + window.__posts.length, instructions: "",  primitive: body.primitive, criteria: body.primitive === "score" ? [{ endpoint: "low" }, { endpoint: "high" }] : body.primitive === "noul" ? { true_description: "", false_description: "" } : [{ key: "yes", description: "" }, { key: "no", description: "" }], updated_at: "t-created", use_id: null, subject_kinds: [], option_map: {}, samples: [], last_preview: null };
    records[created.id] = created;
    return { status: 200, body: { function: created } };
  }
  const remove = path.match(/^\\/api\\/functions\\/([^/]+)\\/delete$/);
  if (method === "POST" && remove && records[remove[1]]) {
    const deleted = records[remove[1]];
    delete records[remove[1]];
    return { status: 200, body: { function: deleted } };
  }
  const preview = path.match(/^\\/api\\/functions\\/([^/]+)\\/preview$/);
  if (method === "POST" && preview) {
    const id = decodeURIComponent(preview[1]);
    window.__posts.push({ path, body });
    if (window.__previewDelay) await window.__previewDelay;
    const current = records[id];
    if (!current) return { status: 404, body: { error: "missing preview" } };
    current.last_preview = { input: body && body.input || "", outcome: "needs_review", primitive: current.primitive, probabilities: {}, model: "fixture" };
    return { status: 200, body: { function: current } };
  }
  if (method === "POST" && one && records[decodeURIComponent(one[1])]) {
    const id = decodeURIComponent(one[1]);
    window.__posts.push({ path, body });
    if (window.__delay) await window.__delay;
    const current = records[id];
    if (current.declared_by) return { status: 400, body: { error: "read-only", code: "functions.declared_fixed" } };
    if ("name" in body && !String(body.name || "").trim()) return { status: 400, body: { error: "名称须为 1 到 80 个字", code: "functions.invalid" } };
    // A save sends only the fields that changed (D-16); the rest of the rule stays as it was, as the service keeps it.
    for (const field of ["name", "function_key", "instructions", "criteria"]) if (field in body) current[field] = body[field];
    current.updated_at = "t-saved-" + window.__posts.length;
    return { status: 200, body: { function: current } };
  }
  return { status: 404, body: { error: "missing " + method + " " + path } };
};
window.fetch = async (url, init) => {
  const path = new URL(url, location.origin).pathname;
  const method = (init && init.method) || "GET";
  const body = init && init.body ? JSON.parse(init.body) : undefined;
  if (method === "GET" && path === window.__holdRead) await new Promise(resolve => { window.__resumeRead = resolve; });
  const result = await window.__handle(method, path, body);
  return new Response(JSON.stringify(result.body), { status: result.status, headers: { "content-type": "application/json" } });
};
${embed(UI_REQUEST_CLIENT_SCRIPT)}
try {
  // The same host the standalone rules page gives it (functions/bootstrap.ts): its own document and address.
  (${embed(FUNCTIONS_CLIENT_FACTORY_SCRIPT)})({ translate: globalThis.t.text, api: null, root: document,
    page: { address: () => new URL(location.href), replace: (next) => history.replaceState(null, "", next) } });
  window.__booted = true;
} catch (error) {
  window.__bootError = String(error && error.stack || error);
}
window.__read = () => ({
  name: document.querySelector("[data-functions-name]").value,
  key: document.querySelector("[data-functions-key]").value,
  instructions: document.querySelector("[data-functions-instructions]").value,
  note: document.querySelector("[data-functions-note]").textContent,
  noteHidden: document.querySelector("[data-functions-note]").hidden,
  posts: window.__posts.map((post) => post.body),
  dialog: Boolean(document.querySelector("[data-functions-create-dialog]").open)
});
window.__type = (field, value) => {
  const input = document.querySelector(field === "instructions" ? "[data-functions-instructions]" : "[data-functions-name]");
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return input.value;
};
window.__clickRow = (id) => {
  document.querySelector('[data-function-id="' + id + '"]').click();
  return document.querySelector("[data-functions-name]").value;
};
window.__armDelay = () => { window.__delay = new Promise(resolve => { window.__release = resolve; }); };
window.__openCreate = () => {
  const dialog = document.querySelector("[data-functions-create-dialog]");
  try { document.querySelector("[data-functions-new]").click(); } catch (error) {}
  if (!dialog.open) {
    try { dialog.showModal(); } catch (error) { dialog.setAttribute("open", ""); }
  }
  return Boolean(dialog.open);
};
window.__shortcut = (primitive) => {
  const button = document.querySelector('[data-functions-create-form] button[value="' + primitive + '"]');
  button.disabled = false;
  button.focus();
  button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
  return document.activeElement === button;
};
window.__shortcutDisabled = () => {
  const form = document.querySelector("[data-functions-create-form]");
  form.querySelectorAll('button[type="submit"]').forEach((button) => { button.disabled = true; });
  const noul = form.querySelector('button[value="noul"]');
  noul.disabled = false;
  noul.focus();
  noul.disabled = true;
  noul.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
  return true;
};
</script></body>`;
}

test("failed rule saves keep the typed fields, a trial runs once at a time, switching rules mid-save keeps each its own, and shortcut submit uses the focused type", { timeout: 60_000 }, async (t) => {
  const chrome = locateTestChrome();
  if (!chrome) { t.skip("Chrome is required for the rule editor check"); return; }
  const directory = await mkdtemp(join(tmpdir(), "molis-functions-draft-"));
  const html = pageHtml();
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}/`;
  let harness: ChromeHarness | undefined;
  t.after(async () => {
    await harness?.close();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  const browser = await ChromeHarness.start(directory, { executable: chrome, commandTimeoutMs: 8_000 });
  harness = browser;
  const { targetId } = await browser.command<{ targetId: string }>("Target.createTarget", { url: origin });
  const page = await browser.page(targetId);
  const evaluate = <T = unknown>(expression: string) => page.evaluate<T>(expression);
  const read = () => evaluate<{
    name: string; key: string; instructions: string; note: string; noteHidden: boolean;
    posts: { name?: string; input?: string; primitive?: string }[];
  }>("window.__read()");
  const waitFor = async (expression: string) => {
    const started = Date.now();
    while (Date.now() - started < 5_000) {
      if (await evaluate<boolean>(expression)) return;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    throw new Error("timeout: " + expression + " boot=" + await evaluate("window.__bootError || ''"));
  };
  await waitFor("window.__booted === true && document.querySelector('[data-function-id=\"fn-1\"]')");
  assert.equal(await evaluate("window.__bootError || ''"), "");
  // Opening a row reads the rule before it fills the editor; typing waits for that, or the fill would overwrite what was typed.
  const opened = (id: string, name: string) => `document.querySelector('[data-function-id="${id}"]')?.getAttribute('aria-selected') === 'true' && document.querySelector('[data-functions-name]').value === ${JSON.stringify(name)}`;
  // A save is over once the fixture has answered it and the status line says how it went.
  const saveSettled = (name: string, statusKey: string) => `window.__posts.at(-1)?.body.name === ${JSON.stringify(name)} && document.querySelector('[data-functions-save-status]').textContent === globalThis.t.text(${JSON.stringify(statusKey)})`;
  await evaluate("window.__clickRow('fn-1')");
  await waitFor(opened("fn-1", "旧名称"));
  assert.deepEqual(await evaluate(`(() => {
    const selected = document.querySelector('[data-map-key="yes"]').selectedOptions[0];
    return { label: selected.textContent, ref: JSON.parse(selected.value), disabled: selected.disabled };
  })()`), {
    label: "读取笔记 · 项目笔记", ref: { capability_id: "notes.read", provider_id: "notes-install" }, disabled: false,
  }, "the saved recommendation selects the provider's action without a version suffix");
  // A failed save re-reads the list. Even if the row changed or disappeared, the editor still belongs to the draft.
  const title = "document.querySelector('[data-functions-editor-title]').textContent";
  await evaluate(`records["fn-1"].name = "他人改名"; document.querySelector("[data-functions-name]").focus()`);
  for (const missing of [false, true]) {
    const other = missing ? "又改过的另一条" : "改过的另一条";
    await evaluate(`window.__omit = ${missing} ? "fn-1" : null; records["fn-2"].name = "${other}"`);
    assert.equal(await evaluate("window.__type('name', '')"), "");
    await waitFor(saveSettled("", "workbench.client-records.not-saved-fix-issue-retry") + " && !document.querySelector('[data-functions-note]').hidden");
    await waitFor(`document.querySelector('[data-function-id="fn-2"]').textContent.includes('${other}')`);
    const first = await evaluate<string | null>(`document.querySelector('[data-function-id="fn-1"]')?.textContent ?? null`);
    if (missing) assert.equal(first, null);
    else assert.ok(first?.includes("他人改名"));
    assert.equal(await evaluate("document.querySelector('[data-functions-stage-workspace]').checkVisibility() && document.activeElement.matches('[data-functions-name]')"), true);
    assert.equal(await evaluate(title), "旧名称");
    const kept = await read();
    assert.equal(kept.name, "");
    assert.equal(kept.key, "old_key");
    assert.equal(kept.instructions, "旧说明");
    assert.match(kept.note, /名称/);
    assert.equal(kept.posts.at(-1)!.name, "");
  }
  await evaluate("window.__omit = null");

  assert.equal(await evaluate("window.__type('name', '修好了')"), "修好了");
  await waitFor(saveSettled("修好了", "workbench.client-records.saved"));
  const fixed = await read();
  assert.equal(fixed.name, "修好了");
  assert.equal(fixed.posts.at(-1)!.name, "修好了");
  assert.equal(fixed.noteHidden, true);
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  await evaluate("(() => { window.__previewDelay = new Promise((resolve) => { window.__releasePreview = resolve; }); return true; })()");
  await evaluate("(() => { const input = document.querySelector('[data-functions-preview-input]'); input.value = '一段不计费的试跑'; return input.value; })()");
  await evaluate(`(() => {
    const button = document.querySelector('[data-functions-preview]');
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  })()`);
  // Both presses ran their handlers when they were dispatched: once the first trial is out, a second would be out with it.
  await waitFor("window.__posts.some((post) => post.body?.input === '一段不计费的试跑') && document.querySelector('[data-functions-preview]').disabled");
  const duringPreview = await read();
  assert.equal(duringPreview.posts.filter(post => post.input === "一段不计费的试跑").length, 1);
  assert.equal(await evaluate("document.querySelector('[data-functions-preview]').disabled"), true);
  await evaluate("window.__releasePreview()");
  // The trial is over once its button is free again (the handler's finally).
  await waitFor("!document.querySelector('[data-functions-preview]').disabled");
  const previewed = await read();
  assert.equal(previewed.posts.filter(post => post.input === "一段不计费的试跑").length, 1);
  assert.equal(await evaluate("document.querySelector('[data-functions-preview]').disabled"), false);

  // Start the independent in-flight-save scenario with fresh fixture data.
  await page.command("Page.reload");
  await waitFor("window.__booted === true && window.__posts.length === 0 && document.querySelector('[data-function-id=\"fn-1\"]')");
  // Either the save starts first and the switch waits, or the read starts first and the save arrives after the switch.
  for (const late of [false, true]) {
    const previous = late ? "A草稿" : "旧名称", draft = late ? "A迟到的保存" : "A草稿";
    await evaluate("window.__armDelay(); window.__clickRow('fn-1')");
    await waitFor(opened("fn-1", previous));
    if (late) {
      await evaluate("window.__holdRead = '/api/functions/fn-2'; window.__clickRow('fn-2')");
      await waitFor("!!window.__resumeRead");
    }
    await evaluate(`window.__type('name', '${draft}')`);
    await waitFor(`window.__posts.at(-1)?.body.name === '${draft}'`);
    assert.equal(await evaluate("window.__posts.at(-1).path"), "/api/functions/fn-1");
    if (late) {
      await evaluate("window.__holdRead = null; window.__resumeRead()");
      await waitFor(opened("fn-2", "另一条"));
    } else assert.equal(await evaluate("window.__clickRow('fn-2')"), draft);
    await evaluate("window.__release()");
    await waitFor(`document.querySelector('[data-function-id="fn-1"]').textContent.includes('${draft}')`);
    await waitFor(opened("fn-2", "另一条"));
    assert.equal(await evaluate(title), "另一条");
    assert.equal((await read()).instructions, "另一说明");
  }
  await evaluate("window.__type('instructions', 'B补充说明')");
  await waitFor("window.__posts.at(-1)?.body.instructions === 'B补充说明' && records['fn-2'].instructions === 'B补充说明'");
  assert.equal(await evaluate("window.__posts.at(-1).path"), "/api/functions/fn-2");

  // A kind the settings no longer list stays on the rule that has it, and is offered to no other.
  const kindsShown = "[...document.querySelectorAll('[data-functions-source]')].map(input => [input.dataset.functionsSource, input.checked])";
  await evaluate("window.__clickRow('fn-3')");
  await waitFor(opened("fn-3", "旧种类"));
  assert.deepEqual(await evaluate(kindsShown), [["coding_run", true]]);
  await evaluate("window.__clickRow('fn-2')");
  await waitFor(opened("fn-2", "另一条"));
  assert.deepEqual(await evaluate(kindsShown), []);

  // Changes visible only on the server must reach the list on create, return and delete without losing its scroll.
  const ruleList = "document.querySelector('[data-functions=directory]')";
  await evaluate(`${ruleList}.style.cssText = 'height: 40px; overflow: auto'; ${ruleList}.scrollTop = 12`);
  const refreshed = async (name: string) => {
    await waitFor(`document.querySelector('[data-function-id="fn-1"]').textContent.includes(${JSON.stringify(name)})`);
    assert.equal(await evaluate(`${ruleList}.scrollTop`), 12);
  };
  for (const primitive of ["noul", "score", "choice"] as const) {
    await evaluate(`records["fn-1"].name = "新增 ${primitive}"`);
    assert.equal(await evaluate("window.__openCreate()"), true);
    const before = (await read()).posts.length;
    await evaluate(`window.__shortcut(${JSON.stringify(primitive)})`);
    // The create is over once its dialog closed, the new rule is open in the editor and the form's buttons are free again.
    await waitFor(`window.__posts.length > ${before} && window.__posts.at(-1).body.primitive === ${JSON.stringify(primitive)}
      && !document.querySelector('[data-functions-create-dialog]').open && document.querySelector('[data-functions-name]').value === ${JSON.stringify(primitive)}
      && ![...document.querySelectorAll('[data-functions-create-form] button')].some((button) => button.disabled)`);
    await refreshed("新增 " + primitive);
    const created = await read();
    assert.equal(created.posts.at(-1)!.primitive, primitive);
    assert.ok(created.posts.length > before);
  }
  await evaluate(`records["fn-1"].name = "返回"; document.querySelector("[data-functions-back]").click()`);
  await refreshed("返回");
  await evaluate("window.__clickRow('fn-2')");
  await waitFor(opened("fn-2", "另一条"));
  await evaluate(`records["fn-1"].name = "删除"; document.querySelector("[data-functions-delete]").click()`);
  await refreshed("删除");
  assert.equal(await evaluate(`document.querySelector('[data-function-id="fn-2"]') === null`), true);
  assert.equal(await evaluate("window.__openCreate()"), true);
  const blocked = (await read()).posts.length;
  await evaluate("window.__shortcutDisabled()");
  await sleep(250);
  assert.equal((await read()).posts.length, blocked);

  await page.command("Page.reload");
  await waitFor("window.__booted && window.__posts.length === 0 && document.querySelector('[data-function-id=\"fn-2\"]')");
  const selected = "document.querySelector('[data-functions-preview-input]')";
  const sample = "document.querySelector('[data-functions-save-sample]')";
  await evaluate("records['fn-2'].declared_by = 'system.notes'");
  await evaluate("window.__clickRow('fn-2')");
  await waitFor(opened("fn-2", "另一条"));
  await evaluate(selected + ".value = '测试内置规则'; " + selected + ".dispatchEvent(new Event('change', { bubbles: true })); " +
    "document.querySelector('[data-functions-preview]').click()");
  await waitFor("window.__posts.length && !document.querySelector('[data-functions-preview]').disabled");
  assert.deepEqual(await evaluate("window.__posts.map(({ path }) => path)"), ["/api/functions/fn-2/preview"]);
  await evaluate("window.__holdSample = new Promise(resolve => window.__resumeSample = resolve); " + sample + ".click(); " + sample + ".click()");
  await waitFor("window.__posts.length >= 2");
  await evaluate("window.__resumeSample()");
  await waitFor("document.querySelector('[data-sample-load]')");
  assert.deepEqual(await evaluate("window.__posts.slice(1)"), [{ path: "/api/functions/fn-2/samples", body: { input: "测试内置规则" } }]);
  assert.equal(await evaluate("document.querySelector('[data-sample-load]').textContent"), "样例 1");
  await evaluate("records['fn-2'].samples.push({ id: 'typed', input: '第二段', label: 'Sample 1' })");
  for (const [lang, first] of [["en", "Sample 1"], ["ja", "サンプル 1"], ["zh", "样例 1"]] as const) {
    await evaluate(pageTextScriptForPacks(lang, [shippedPagePack("workbench", lang)]));
    await evaluate("window.__clickRow('fn-1')");
    await waitFor(opened("fn-1", "旧名称"));
    await evaluate("window.__clickRow('fn-2')");
    await waitFor(opened("fn-2", "另一条"));
    assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-sample-load]')].map(n => n.textContent)"), [first, "Sample 1"]);
    await evaluate("document.querySelectorAll('[data-sample-load]')[1].click()");
    assert.equal(await evaluate(selected + ".value"), "第二段");
  }

  await evaluate("window.__posts = []; window.__namesakes = ['one','two'].map(function_key => ({ function_key, name:'同名', own_id:'fn-1', choice:'undecided' }));" +
    "window.__places = ['甲','乙'].map(provider_title => ({ provider_title, provider_id: provider_title, use_id:'same', use_title:'同名用途', title:'位置', slot_id:'slot', state:'none', availability:{ available:true } })); window.__clickRow('fn-1')");
  await waitFor(opened("fn-1", "旧名称") + " && document.querySelector('[data-functions-namesake]')");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-functions-namesake]')].map(n => n.dataset.functionsNamesake)"), ["one", "two"]);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-functions-place]')].map((n,i) => n.parentElement.textContent.includes(['甲','乙'][i]))"), [true, true]);
  await evaluate("document.querySelectorAll('[data-functions-place]')[1].click()");
  await waitFor("window.__posts.length === 1 && document.querySelector('[data-functions-place]:not(:disabled)')");
  assert.equal(await evaluate("window.__posts[0].body.provider_id"), "乙");
  await evaluate("document.querySelectorAll('[data-functions-namesake]')[1].click()");
  await waitFor("window.__posts.length === 2 && !document.querySelectorAll('[data-functions-namesake]')[1].disabled");
  assert.deepEqual(await evaluate("window.__posts[1].body"), { function_key: "two", own_id: "fn-1", use_own: true });
  await evaluate("window.__holdPlaces = new Promise(resolve => window.__resumePlaces = resolve); window.__clickRow('fn-2')");
  await waitFor(opened("fn-2", "另一条"));
  assert.equal(await evaluate("document.querySelectorAll('[data-functions-namesake]').length"), 0, "an older rule's switch is gone while the new one loads");
  await evaluate("window.__resumePlaces()");
});
