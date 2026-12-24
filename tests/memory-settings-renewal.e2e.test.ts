import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, type TestContext } from "node:test";
import { ChromeHarness, locateTestChrome, type ChromeContext, type ChromePage } from "@molis-ai/molis-work-test-kit/browser";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_PERMISSIONS, memoryActions, type MemoryPageResponse } from "@molis-ai/molis-work-contracts/services/memory";
import { MemoryService } from "@molis-ai/molis-work-service-memory";
import { ensureSystemAgentService, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { STORE } from "./fixtures/memory-service-home.js";
import { person } from "./fixtures/home-runtime.js";
import { openTestHome, serveTestHost } from "./fixtures/test-home.js";
import { readFileSync } from "node:fs";

const ZH = (JSON.parse(readFileSync(new URL("../apps/workbench/resources/locales/zh.json", import.meta.url), "utf8")) as { messages: Record<string, string> }).messages;

/** Native date segments receive pointer/key events; no assignment to the date value. */
async function enterDeadline(page: ChromePage, selector: string, year: number) {
  await page.click(selector);
  const { root } = await page.command<{ root: { nodeId: number } }>("DOM.getDocument", { depth: 0 });
  const { nodeId } = await page.command<{ nodeId: number }>("DOM.querySelector", { nodeId: root.nodeId, selector });
  interface Node { backendNodeId: number; attributes?: string[]; children?: Node[]; shadowRoots?: Node[] }
  const { node } = await page.command<{ node: Node }>("DOM.describeNode", { nodeId, depth: -1, pierce: true });
  const nodes: Node[] = [];
  const collect = (one: Node) => { nodes.push(one); for (const child of [...one.children || [], ...one.shadowRoots || []]) collect(child); };
  collect(node);
  const field = (name: string) => nodes.find(one => one.attributes?.includes("-webkit-datetime-edit-" + name + "-field"));
  for (const [name, value] of Object.entries({ year: String(year), month: "10", day: "24", hour: field("ampm") ? "04" : "16", minute: "45", second: "30", ...(field("ampm") ? { ampm: "p" } : {}) })) {
    const segment = field(name); assert.ok(segment, `native ${name} segment`);
    const { model } = await page.command<{ model: { content: number[] } }>("DOM.getBoxModel", { backendNodeId: segment.backendNodeId });
    const [x1, y1, x2, , , y2] = model.content;
    for (const type of ["mousePressed", "mouseReleased"]) await page.command("Input.dispatchMouseEvent", { type, x: (x1! + x2!) / 2, y: (y1! + y2!) / 2, button: "left", clickCount: 1 });
    for (const key of value) {
      const numeric = /[0-9]/.test(key), code = numeric ? "Digit" + key : "KeyP", windowsVirtualKeyCode = numeric ? 48 + Number(key) : 80;
      await page.command("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode, text: key });
      await page.command("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode });
    }
  }
  assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).value`), `${year}-10-24T16:45:30`);
}

let sharedRenewalChrome: Promise<{ dir: string; harness: ChromeHarness }> | undefined;
async function getRenewalChrome(executable: string): Promise<ChromeHarness> {
  sharedRenewalChrome ??= (async () => {
    const dir = await mkdtemp(join(tmpdir(), "memory-renewal-chrome-"));
    const harness = await ChromeHarness.start(dir, { executable });
    return { dir, harness };
  })();
  return (await sharedRenewalChrome).harness;
}
after(async () => {
  const launched = await sharedRenewalChrome?.catch(() => undefined);
  if (!launched) return;
  try { await launched.harness.close(); } finally { await rm(launched.dir, { recursive: true, force: true }); }
});

// MEM-08/17/28/34: nonempty production page -> native date input -> HTTP -> SDK -> complete Home close/reopen.
for (const laterEdit of [false, true]) test(laterEdit
  ? "a stale renewal retry shows the conflict and preserves a later edit after Home restart"
  : "expired disabled memory renews by an explicit date, retries the same decision and retains its state after Home restart", { timeout: 180_000 }, async t => {
  const executable = locateTestChrome(); assert.ok(executable, "Chrome is required for the real renewal journey");
  const start = Date.now(); t.mock.timers.enable({ apis: ["Date"], now: start });
  let context: ChromeContext | undefined, stopNetwork: (() => void) | undefined;
  t.after(async () => { stopNetwork?.(); await context?.close(); });
  const env = await openTestHome(t), project = await env.createProject("明确续期验收");
  const client = bindActionClient(env.host.actionClient(project.reference), () => person(MEMORY_PERMISSIONS, project.project_id));
  const saved = (await client.invoke(memoryActions.write, { text: "续期保持原状态与来源", kind: "convention", expires_at: new Date(start + 1000).toISOString() })).memory!;
  const disabled = (await client.invoke(memoryActions.change, { action: "disable", memory_id: saved.memory_id, expected_version: saved.version })).memory!;
  t.mock.timers.setTime(start + 2000);
  const original = MemoryService.prototype.change; let loseReply = true;
  t.mock.method(MemoryService.prototype, "change", async function(this: MemoryService, ...args: Parameters<MemoryService["change"]>) {
    const result = await original.apply(this, args);
    if (args[1].action === "renew" && loseReply) { loseReply = false; throw new Error("Committed renewal response unavailable"); }
    return result;
  });
  const browser = await getRenewalChrome(executable);
  context = await browser.context();
  const page = await context.page(), deliveries: Array<Record<string, unknown>> = [];
  stopNetwork = browser.on("Network.requestWillBeSent", (params, sessionId) => {
    const request = params.request as { url?: string; postData?: string };
    if (sessionId === page.sessionId && request.url?.endsWith("/api/memory/change") && request.postData) deliveries.push(JSON.parse(request.postData));
  });
  await page.command("Network.enable"); await page.viewport(1440, 1000);
  await page.command("Page.navigate", { url: env.origin + `/projects/${project.project_id}/settings/memory` });
  await page.wait("[...document.querySelectorAll('[data-memory-settings]')].some(node => node.checkVisibility())");
  await page.evaluate("[...document.querySelectorAll('[data-memory-settings]')].find(node => node.checkVisibility()).dataset.renewalTest = ''");
  const root = "[data-renewal-test]", row = `${root} [data-memory-id="${saved.memory_id}"]`;
  await page.wait(`document.querySelector('${row}') && document.querySelector('${root} [data-memory-list]')?.getAttribute('aria-busy') === 'false'`);
  assert.ok(String(await page.evaluate(`document.querySelector('${row}').textContent`)).includes("已到期"));
  const openRenewal = async () => {
    await page.click(row + " summary[aria-label^=更多操作]");
    await page.evaluate(`document.querySelectorAll('${row} .memory-menu button').forEach(button => { if (button.textContent === '续期') button.dataset.renewalOpen = ''; })`);
    await page.click("[data-renewal-open]");
  };
  await openRenewal();
  const input = row + " [data-memory-renew-expiry]";
  await page.evaluate(`document.querySelector('${input}').focus()`);
  await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  assert.ok(await page.evaluate(`document.activeElement !== document.querySelector('${input}') && document.querySelector('${input}').checkVisibility()`), "Escape leaves the enhanced date field without losing the edit");
  assert.equal(await page.evaluate(`document.querySelector('${input}').value`), "", "no default expiry decision");
  await enterDeadline(page, input, new Date(start).getFullYear() + 1);
  const expiry = await page.evaluate<string>(`new Date(document.querySelector('${input}').value).toISOString()`);
  await page.click(row + " .memory-editor-actions .mw-btn--ghost");
  await page.wait(`!document.querySelector('${input}')`);
  assert.equal(deliveries.length, 0, "cancelling the editor sends no mutation");
  const cancelled = (await client.invoke(memoryActions.page, { spaces: [project.project_id] })).items.find(one => one.memory_id === saved.memory_id)!;
  assert.equal(cancelled.version, disabled.version); assert.equal(cancelled.expires_at, disabled.expires_at); assert.equal(cancelled.state, "disabled");
  const historyAfterCancel = (await client.invoke(memoryActions.history, { memory_id: saved.memory_id })).revisions;
  assert.deepEqual(historyAfterCancel.map(row => [row.version, row.by, row.expires_at]), [
    [saved.version, "person", saved.expires_at], [disabled.version, "person", saved.expires_at],
  ]);
  await openRenewal();
  await enterDeadline(page, input, new Date(start).getFullYear() + 1);
  await page.click(row + " button[type=submit]"); await page.wait(`document.querySelector('${root} [data-memory-retry]')`);
  const renewed = (await client.invoke(memoryActions.page, { spaces: [project.project_id] })).items.find(one => one.memory_id === saved.memory_id)!;
  const laterText = "另一窗口已纠正，旧续期不能覆盖";
  if (laterEdit) await client.invoke(memoryActions.change, { action: "update", memory_id: saved.memory_id,
    expected_version: renewed.version, text: laterText });
  const beforeRetry = (await client.invoke(memoryActions.page, { spaces: [project.project_id] })).items.find(one => one.memory_id === saved.memory_id)!;
  const historyBeforeRetry = (await client.invoke(memoryActions.history, { memory_id: saved.memory_id })).revisions;
  await page.click(root + " [data-memory-retry]");
  if (laterEdit) {
    // The stale retry is refused by the memory store's version check, in its dictionary words (decision 97), never a message.
    await page.wait(`document.querySelector('${root} [data-memory-error]')?.checkVisibility()`);
    assert.ok((await page.evaluate<string>(`document.querySelector('${root} [data-memory-error]').textContent`)).includes(ZH["workbench.agent-host.error.memory-changed"]!));
    assert.equal(await page.evaluate(`document.querySelector('${root} [data-memory-retry]')?.checkVisibility()`), true);
    await page.screenshot(join(tmpdir(), "molis-memory-renewal-conflict-20261104.png"));
  } else await page.wait(`!document.querySelector('${root} [data-memory-retry]') && document.querySelector('${root} [data-memory-list]')?.getAttribute('aria-busy') === 'false'`);
  assert.equal(deliveries.length, 2); assert.deepEqual(deliveries[0], deliveries[1]);
  assert.equal(deliveries[0]!.expected_version, disabled.version); assert.equal(deliveries[0]!.expires_at, expiry);
  const item = (await client.invoke(memoryActions.page, { spaces: [project.project_id] })).items.find(one => one.memory_id === saved.memory_id)!;
  assert.deepEqual(item, beforeRetry);
  assert.equal(item.expired, false); assert.equal(item.state, "disabled"); assert.equal(item.expires_at, expiry); assert.equal(item.version, disabled.version + 1 + Number(laterEdit));
  assert.deepEqual((await client.invoke(memoryActions.history, { memory_id: saved.memory_id })).revisions, historyBeforeRetry);
  assert.deepEqual(historyBeforeRetry.slice(0, 2), historyAfterCancel);
  assert.deepEqual(historyBeforeRetry.slice(2).map(row => [row.version, row.by, row.expires_at, row.text]), [
    [disabled.version + 1, "person", expiry, saved.text],
    ...(laterEdit ? [[disabled.version + 2, "person", expiry, laterText]] : []),
  ]);
  if (!laterEdit) {
    const copy = String(await page.evaluate(`document.querySelector('${row}').textContent`)); assert.ok(copy.includes("停用")); assert.equal(copy.includes("已到期"), false);
    await page.screenshot(join(tmpdir(), "molis-memory-renewal-success-20261104.png"));
  }
  await page.command("Page.navigate", { url: "about:blank" }); await page.wait("location.href === 'about:blank'"); await env.close(); await env.host.close();
  const reopened = new MolisWorkLocalHost({ homeDirectory: env.home, completeText: null });
  let served: Awaited<ReturnType<typeof serveTestHost>> | undefined;
  try {
    served = await serveTestHost(null, { home: env.home, host: reopened });
    const read = bindActionClient(reopened.actionClient(project.reference), () => person(MEMORY_PERMISSIONS, project.project_id));
    const after: MemoryPageResponse = await read.invoke(memoryActions.page, { spaces: [project.project_id] });
    assert.deepEqual(after.items.find(one => one.memory_id === saved.memory_id), item);
    const system = ensureSystemAgentService(reopened, env.home); await system.ready;
    const raw = await system.agentHost.adapter("prologue").memory!.withCaller({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id,
      person: true, consumer: "ui", purpose: "management", current_scene: "common" }).list(STORE.scope, STORE.owner);
    assert.equal(raw[0]!.meta.expires_at_ms, Date.parse(expiry)); assert.ok(raw[0]!.disabled); assert.equal(raw[0]!.origin, saved.origin);
  } finally { await served?.close(); await reopened.close(); }
});

test("D-16 memory settings save on submit, read back after reopening and allow undo, delete, batch forget and clear directly", async t => {
  const executable = locateTestChrome(); assert.ok(executable);
  const browser = await getRenewalChrome(executable), context = await browser.context();
  t.after(() => context.close());
  const env = await openTestHome(t), project = await env.createProject("记忆设置");
  const client = bindActionClient(env.host.actionClient(project.reference), () => person(MEMORY_PERMISSIONS, project.project_id));
  const stored = async () => (await client.invoke(memoryActions.page, { spaces: [project.project_id] })).items;
  const page = await context.page(), url = env.origin + "/projects/" + project.project_id + "/settings/memory";
  await page.viewport(1440, 1000);
  const list = "[data-memory-list]", row = list + " [data-memory-id]";
  const ready = `document.querySelector('${list}')?.getAttribute('aria-busy') === 'false' && !document.querySelector('${list}').inert`;
  const waitForText = (text: string) => page.wait(`${ready} && document.querySelector('${row} .memory-text')?.textContent === ${JSON.stringify(text)}`);
  const expectEmpty = async () => {
    await page.wait(`${ready} && document.querySelector('${list} .memory-empty')`);
    assert.deepEqual(await stored(), []);
  };
  const add = async (text: string) => {
    await page.evaluate("document.querySelector('[data-memory-add]').focus()");
    await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13 });
    await page.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    assert.ok(await page.evaluate("document.activeElement.matches('[data-memory-new] textarea')"));
    await page.command("Input.insertText", { text });
    await page.click("[data-memory-new] button[type=submit]");
    await waitForText(text);
  };
  await page.command("Page.navigate", { url });
  await expectEmpty();
  assert.equal(await page.evaluate("document.querySelector('[data-memory-classes], [data-memory-class-form]') === null"), true);
  await add("每次交付附复验步骤");
  await page.click(".is-visible [data-toast-action]");
  await expectEmpty();

  const original = "项目文档写明变更原因", edited = "变更原因和复验步骤都写进 <说明> 文档";
  await add(original);
  const [before] = await stored();
  const change = MemoryService.prototype.change;
  let refuseUpdate = true;
  t.mock.method(MemoryService.prototype, "change", async function(this: MemoryService, ...args: Parameters<MemoryService["change"]>) {
    if (args[1].action === "update" && refuseUpdate) {
      refuseUpdate = false;
      throw new Error("Update unavailable");
    }
    return change.apply(this, args);
  });
  await page.click(row + " .memory-actions > button");
  assert.equal(await page.evaluate("document.activeElement.value"), original);
  await page.fill(row + " textarea", edited);
  await page.click(row + " button[type=submit]");
  await page.wait("document.querySelector('[data-memory-error]')?.checkVisibility() && document.querySelector('[data-memory-retry]')");
  assert.equal(await page.evaluate(`document.querySelector('${row} textarea').value`), edited);
  assert.deepEqual(await stored(), [before]);
  await page.click(row + " button[type=submit]");
  await waitForText(edited);
  assert.equal(await page.evaluate("document.querySelector('[data-memory-retry]') === null"), true);
  assert.deepEqual((await stored()).map(item => [item.memory_id, item.version, item.text]), [[before!.memory_id, before!.version + 1, edited]]);
  await page.command("Page.navigate", { url: "about:blank" });
  await page.wait("location.href === 'about:blank'");
  await page.command("Page.navigate", { url });
  await waitForText(edited);
  await page.click(row + " .memory-more summary");
  await page.click(row + " .mw-menu__item--danger");
  await expectEmpty();
  assert.ok(await page.evaluate("document.activeElement.matches('[data-memory-add]')"));

  await add("项目里用统一的日期格式");
  await page.click(row + " [data-memory-select]");
  await page.click("[data-memory-batch-action=remove]");
  await expectEmpty();
  await add("周一整理本周需求");
  await page.click("[data-memory-clear]");
  await page.wait("Boolean(document.querySelector('[data-page-dialog=\"confirm\"]'))");
  await page.click('[data-page-dialog="confirm"] button[type="submit"]');
  await expectEmpty();
});

test("a memory being written survives searching, another row's action and a change made elsewhere; only its own save or cancel closes it", { timeout: 90_000 }, async t => {
  const executable = locateTestChrome(); assert.ok(executable);
  const browser = await getRenewalChrome(executable), context = await browser.context();
  t.after(() => context.close());
  const env = await openTestHome(t), project = await env.createProject("边写边查");
  const client = bindActionClient(env.host.actionClient(project.reference), () => person(MEMORY_PERMISSIONS, project.project_id));
  const write = async (text: string) => (await client.invoke(memoryActions.write, { text, kind: "convention" })).memory!;
  const first = await write("周报按项目分段"), second = await write("数字保留两位小数");
  const page = await context.page();
  await page.viewport(1440, 1000);
  await page.command("Page.navigate", { url: env.origin + "/projects/" + project.project_id + "/settings/memory" });
  const idle = "document.querySelector('[data-memory-list]')?.getAttribute('aria-busy') === 'false'";
  const row = (id: string) => `[data-memory-list] [data-memory-id="${id}"]`, fresh = "[data-memory-new] textarea", editing = row(first.memory_id) + " textarea";
  await page.wait(`${idle} && document.querySelector('${row(second.memory_id)}')`);
  await page.click("[data-memory-add]");
  await page.command("Input.insertText", { text: "  新的约定\n写到一半" });
  await page.click(row(first.memory_id) + " .memory-actions > button");
  await page.fill(editing, "周报按项目分段，另附风险");
  const written = () => page.evaluate(`[${JSON.stringify(fresh)}, ${JSON.stringify(editing)}].map(one => document.querySelector(one)?.checkVisibility() && document.querySelector(one).value)`);
  const both = ["  新的约定\n写到一半", "周报按项目分段，另附风险"];

  await page.click("[data-memory-add]");
  assert.deepEqual(await written(), both, "adding again returns to the open editor");
  await page.fill("[data-memory-filter=query]", "小数");
  await page.wait(`${idle} && document.querySelectorAll('[data-memory-list] [data-memory-id]').length === 2 && document.querySelector('[data-memory-list] > :first-child').dataset.memoryId === ${JSON.stringify(first.memory_id)}`);
  assert.deepEqual(await written(), both, "a search that leaves the row out");
  await page.click(row(second.memory_id) + " .memory-actions > button:nth-of-type(2)");
  await page.wait(`${idle} && document.querySelector('${row(second.memory_id)}').classList.contains('is-off')`);
  assert.deepEqual(await written(), both, "another row switched off");
  // The change elsewhere comes while the page is still reading an answer that does not have it, and nobody touches the page after.
  await page.evaluate(`(() => { const send = window.fetch; window.fetch = async (...sent) => {
    const answer = await send(...sent);
    if (!window.releaseRead && String(sent[0]?.url ?? sent[0]).includes("/page?input=")) await new Promise(resolve => { window.releaseRead = resolve; });
    return answer;
  }; })()`);
  await page.fill("[data-memory-filter=query]", "");
  await page.wait("Boolean(window.releaseRead)");
  await write("别处新加的一条");
  await page.evaluate(`document.querySelector(${JSON.stringify(editing)}).focus(); document.dispatchEvent(new CustomEvent("molis-work:memory-changed")); window.releaseRead()`);
  await page.wait(`${idle} && document.querySelectorAll('[data-memory-list] [data-memory-id]').length === 3`);
  assert.deepEqual(await written(), both, "a change made elsewhere");
  assert.equal(await page.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(editing)})`), true, "the caret stays where the person writes");

  await page.click(row(first.memory_id) + " button[type=submit]");
  await page.wait(`${idle} && !document.querySelector(${JSON.stringify(editing)}) && document.querySelector('${row(first.memory_id)} .memory-text')?.textContent === ${JSON.stringify(both[1])}`);
  assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(fresh)}).value`), both[0], "saving one editor leaves the other");
  await page.click("[data-memory-new] .memory-editor-actions .mw-btn--ghost");
  assert.equal(await page.evaluate("document.querySelector('[data-memory-new]').checkVisibility()"), false);
  await page.click("[data-memory-add]");
  assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(fresh)}).value`), "", "cancelled words are gone");
});

// Put together here, so that this file holds no key shape itself.
const KEY = ["sk-proj-", "abcdefghijklmnopqrstu12345"].join("");
async function memoryPage(t: TestContext, name: string) {
  const executable = locateTestChrome(); assert.ok(executable);
  const browser = await getRenewalChrome(executable), context = await browser.context();
  const env = await openTestHome(t), project = await env.createProject(name);
  const client = bindActionClient(env.host.actionClient(project.reference), () => person(MEMORY_PERMISSIONS, project.project_id));
  const page = await context.page(), sent: Array<{ operation_id: string; text?: string }> = [];
  const stop = browser.on("Network.requestWillBeSent", (params, sessionId) => {
    const request = params.request as { url?: string; postData?: string };
    if (sessionId === page.sessionId && /\/api\/memory\/(items|change)$/.test(request.url ?? "") && request.postData) sent.push(JSON.parse(request.postData));
  });
  t.after(async () => { stop(); await context.close(); });
  await page.command("Network.enable");
  await page.viewport(1440, 1000);
  const idle = "document.querySelector('[data-memory-list]')?.getAttribute('aria-busy') === 'false' && !document.querySelector('[data-memory-list]').inert";
  const shows = (selector: string, words: string) => page.wait(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility() && document.querySelector(${JSON.stringify(selector)}).textContent.includes(${JSON.stringify(words)})`);
  return { client, page, sent, shows,
    suggest: (text: string) => memoryHostFor(env.host)!.service.propose({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, consumer: "ui", person: true, purpose: "management", operation_id: crypto.randomUUID() },
      { text, kind: "convention", basis: "explicit", why: "说过两次", from: "work" }),
    open: async () => {
      await page.command("Page.navigate", { url: "about:blank" }); await page.wait("location.href === 'about:blank'");
      await page.command("Page.navigate", { url: env.origin + "/projects/" + project.project_id + "/settings/memory" });
      await page.wait(idle);
    },
    idle: () => page.wait(idle),
    value: (selector: string) => page.evaluate<string | null>(`document.querySelector(${JSON.stringify(selector)})?.value ?? null`),
    retries: () => page.evaluate<number>("document.querySelectorAll('[data-memory-retry]').length"),
    stored: async () => (await client.invoke(memoryActions.page, { spaces: [project.project_id] })).items.map(item => item.text) };
}

test("a save the Host refuses keeps the words and says why, and one already kept is not called new", { timeout: 90_000 }, async t => {
  const f = await memoryPage(t, "没存就说没存"), fresh = "[data-memory-new] textarea", save = "[data-memory-new] button[type=submit]", error = "[data-memory-error]", toast = "[data-toast]";
  await f.open();
  await f.page.click("[data-memory-add]");
  const withKey = `部署用这个密钥 ${KEY}`, plain = "部署前先跑冒烟测试";
  await f.page.fill(fresh, withKey);
  await f.page.click(save);
  await f.shows(error, ZH["workbench.memory.refused.vendor-key"]!);
  assert.deepEqual([await f.value(fresh), await f.retries(), await f.stored()], [withKey, 0, []], "the words stay, with nothing to retry and nothing kept");
  await f.page.fill(fresh, plain);
  await f.page.click(save);
  await f.shows("[data-memory-list] .memory-text", plain);
  assert.equal(await f.page.evaluate(`document.querySelector('${error}').checkVisibility()`), false);

  const row = "[data-memory-list] [data-memory-id]", words = row + " textarea", edited = "部署前先跑完整的冒烟测试";
  await f.page.click(row + " .memory-actions > button");
  await f.page.fill(words, withKey);
  // The reply to the first Save is lost; the refusal of the second still ends it, since these words can never have been saved.
  const lost = t.mock.method(MemoryService.prototype, "change", async () => { throw new Error("Reply lost"); });
  await f.page.click(row + " button[type=submit]");
  await f.page.wait("document.querySelectorAll('[data-memory-retry]').length === 1");
  lost.mock.restore();
  await f.page.click(row + " button[type=submit]");
  await f.shows(error, ZH["workbench.memory.refused.vendor-key"]!);
  assert.deepEqual([await f.value(words), await f.retries(), await f.stored()], [withKey, 0, [plain]], "an edit refused the same way");
  await f.page.fill(words, edited);
  await f.page.click(row + " button[type=submit]");
  await f.shows(row + " .memory-text", edited);

  const [kept] = (await f.client.invoke(memoryActions.page, {})).items;
  for (const state of ["active", "disabled"] as const) {
    if (state === "disabled") await f.client.invoke(memoryActions.change, { action: "disable", memory_id: kept!.memory_id, expected_version: kept!.version });
    await f.page.click("[data-memory-add]");
    await f.page.fill(fresh, edited);
    await f.page.click(save);
    await f.shows(toast, ZH[`workbench.memory.duplicate.${state}`]!);
    await f.idle();
    assert.deepEqual([await f.page.evaluate("document.querySelector('[data-memory-new]').hidden"), await f.stored()], [true, [edited]]);
  }
});

test("a suggestion reworded with a provider's key says why it was not kept, keeps the words and can then be saved", { timeout: 90_000 }, async t => {
  const f = await memoryPage(t, "改一下再记"), row = "[data-memory-candidates] [data-memory-candidate-id]", words = row + " textarea", save = row + " button[type=submit]", error = "[data-memory-error]";
  await f.open();
  await f.suggest("部署前先跑一遍测试");
  await f.open();
  const withKey = `部署前先跑一遍测试，用 ${KEY}`, plain = "部署前先跑一遍完整的测试";
  await f.page.click(row + " .memory-actions > button:nth-child(2)");
  await f.page.fill(words, withKey);
  await f.page.click(save);
  await f.shows(error, ZH["workbench.memory.refused.vendor-key"]!);
  assert.deepEqual([await f.value(words), await f.retries(), await f.stored()], [withKey, 0, []], "the words stay, with nothing to retry and nothing kept");
  await f.page.fill(words, plain);
  await f.page.click(save);
  await f.shows("[data-memory-list] .memory-text", plain);
  await f.page.wait("document.querySelector('[data-memory-candidates-section]').hidden");
  assert.deepEqual([await f.retries(), await f.stored()], [0, [plain]]);
});

test("words refused while memory is off are saved by the next Save; one whose reply was lost keeps its operation", { timeout: 90_000 }, async t => {
  const f = await memoryPage(t, "关了再开"), fresh = "[data-memory-new] textarea", save = "[data-memory-new] button[type=submit]", error = "[data-memory-error]";
  const turn = (preset: "off" | "assisted") => f.client.invoke(memoryActions.savePrefs, { scope: "project", preset });
  const add = async (text: string) => { await f.page.click("[data-memory-add]"); await f.page.fill(fresh, text); await f.page.click(save); };
  await f.open();
  await turn("off");
  await add("发布说明写明影响范围");
  await f.shows(error, ZH["workbench.memory.error.memory-off"]!);
  assert.deepEqual([await f.value(fresh), await f.retries()], ["发布说明写明影响范围", 0]);
  await turn("assisted");
  await f.page.click(save);
  await f.shows("[data-memory-list] .memory-text", "发布说明写明影响范围");
  assert.notEqual(f.sent[0]!.operation_id, f.sent[1]!.operation_id, "a refusal known to have written nothing ends that operation");

  // This one was saved and only its reply was lost: whatever is answered later, it must never be written twice.
  const write = MemoryService.prototype.write;
  const lost = t.mock.method(MemoryService.prototype, "write", async function(this: MemoryService, ...args: Parameters<MemoryService["write"]>) {
    await write.apply(this, args);
    throw new Error("Reply lost");
  });
  f.sent.length = 0;
  await add("接口改动先写迁移步骤");
  await f.page.wait("document.querySelectorAll('[data-memory-retry]').length === 1");
  lost.mock.restore();
  await turn("off");
  await f.page.click(save);
  await f.shows(error, ZH["workbench.memory.error.memory-off"]!);
  assert.equal(await f.retries(), 1, "the refusal says nothing about the delivery before it");
  await turn("assisted");
  await f.page.click(save);
  await f.page.wait("document.querySelector('[data-memory-new]').hidden && !document.querySelector('[data-memory-retry]')");
  await f.idle();
  assert.equal(new Set(f.sent.map(one => one.operation_id)).size, 1, `one operation throughout: ${JSON.stringify(f.sent)}`);
  assert.deepEqual((await f.stored()).sort(), ["发布说明写明影响范围", "接口改动先写迁移步骤"].sort());
});

test("suggestions that could not be read are not shown as none, and tidying that only resumed says so", { timeout: 90_000 }, async t => {
  const f = await memoryPage(t, "没读到就说没读到"), section = "[data-memory-candidates-section]", unread = ZH["workbench.assistant-island.memory-candidates-unavailable"]!;
  const down = t.mock.method(MemoryService.prototype, "candidates", async () => { throw new Error("Suggestions unavailable"); });
  t.mock.method(MemoryService.prototype, "lastUpkeep", () => ({ at: new Date().toISOString(), expired: 0, unused: 0, merged: 0, basis_gone: 0, resumed: 2, pairs: 0, tidied: false }));
  await f.open();
  await f.shows(section, unread);
  await f.shows("[data-memory-summary]", unread);
  await f.shows("[data-memory-upkeep]", ZH["workbench.settings-memory.resumed-n"]!.replace("{n}", "2"));
  assert.equal(await f.page.evaluate(`document.querySelector('[data-memory-upkeep]').textContent.includes(${JSON.stringify(ZH["workbench.settings-memory.nothing-do"])})`), false);
  down.mock.restore();
  await f.page.click(section + " .memory-row button");
  await f.page.wait(`document.querySelector('${section}').hidden`);
  assert.equal(await f.page.evaluate(`document.querySelector('[data-memory-summary]').textContent.includes(${JSON.stringify(unread)})`), false);
});
