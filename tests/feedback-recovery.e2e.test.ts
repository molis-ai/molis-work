import { ComputerRecords } from "@molis-ai/molis-work-service-computer";
import { openTestShelfStore } from "./shelf-direct-actions.js";
import { quietNow } from "../horizontal/notifications/dist/quiet.js";
import assert from "node:assert/strict";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";

const chrome = sharedGoalChrome();

for (const [name, path, field] of [
  ["dataset", "datasets", "dataset"], ["ppt", "ppt", "presentation"], ["form", "forms", "form"], ["lingguang", "sparks", "spark"],
] as const) test(`${name}: retry only the directory after creation, distinguish a refusal and a lost reply`, { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: [name] });
  if (!b) return;
  const plugin = builtinPluginUuid(name), frame = await pluginFrameBrowser(t, b, plugin);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/?openPlugin=${plugin}` }, b.sessionId));
  await frame.clientReady();
  const press = name === "lingguang" ? "[data-lingguang-capture]" : `[data-${name}-new]`;
  const note = `document.querySelector('[data-${name}-note]')`, title = `document.querySelector('[data-${name}-title]')`;
  await frame.waitFor(`document.querySelector('${press}:enabled')?.checkVisibility()`);
  const rows = async () => (await b.web.get<{ items: Array<{ id: string }> }>(`/projects/${b.projectId}/api/plugins/${plugin}/${path}`)).items.map(item => item.id);
  const errorShown = `[...document.querySelectorAll('[role=alert], .is-error, [data-${name}-note]')].some(line => line.checkVisibility() && line.innerText.trim())`;
  let mode = "refresh", writes = 0, misses = 0;
  const listHeld = Promise.withResolvers<void>(), releaseList = Promise.withResolvers<void>();
  const ids: string[] = [];
  const off = b.on("Fetch.requestPaused", async (event, session) => {
    if (session !== b.sessionId) return;
    const requestId = String(event.requestId), { method, url } = event.request as { method: string; url: string };
    if (new URL(url).pathname.endsWith("/" + path)) {
      if (method === "POST") {
        writes++;
        if (mode === "refuse") {
          await b.command("Fetch.fulfillRequest", { requestId, responseCode: 403,
            responseHeaders: [{ name: "Content-Type", value: "application/json" }],
            body: Buffer.from(JSON.stringify({ code: "actions.forbidden", error: "此次操作已被拒绝" })).toString("base64") }, session);
          return;
        }
        const answer = await b.command("Fetch.getResponseBody", { requestId }, session) as { body: string; base64Encoded: boolean };
        const payload = JSON.parse(answer.base64Encoded ? Buffer.from(answer.body, "base64").toString() : answer.body);
        ids.push(payload[field].id);
        if (mode === "lost") { await b.command("Fetch.failRequest", { requestId, errorReason: "ConnectionClosed" }, session); return; }
      } else if (method === "GET" && mode === "refresh" && writes) {
        misses++;
        await b.command("Fetch.failRequest", { requestId, errorReason: "ConnectionClosed" }, session);
        return;
      } else if (method === "GET" && mode === "retry") {
        listHeld.resolve();
        await releaseList.promise;
      }
    }
    await b.command("Fetch.continueRequest", { requestId }, session);
  });
  const patterns = ["Request", "Response"].map(requestStage => ({ urlPattern: `*/api/plugins/*/${path}*`, requestStage }));
  const listed = (i: number) => `document.querySelector('[data-${name}-id="${ids[i]}"]')`;
  try {
    await b.command("Fetch.enable", { patterns: [patterns[1]] }, b.sessionId);
    await frame.click(press);
    await frame.waitFor(`${title}?.checkVisibility() && document.querySelector('[data-refresh-list]:enabled')?.checkVisibility()`);
    assert.ok(misses > 0);
    assert.ok(ids[0]);
    mode = "retry";
    await frame.click("[data-refresh-list]");
    await listHeld.promise;
    await frame.waitFor("document.querySelector('[data-refresh-list]')?.disabled");
    await frame.click(`[data-${name}-title]`);
    await b.command("Input.insertText", { text: "保留新建内容" }, b.sessionId);
    await frame.waitFor(`${title}.value.includes('保留新建内容')`);
    mode = "ok";
    releaseList.resolve();
    await frame.waitFor(`${listed(0)} && !document.querySelector('[data-refresh-list]')`);
    assert.equal(writes, 1);
    assert.ok(await frame.evaluate(`${title}.checkVisibility() && ${title}.value.includes('保留新建内容')`));
    assert.deepEqual(await rows(), [ids[0]]);
    mode = "refuse";
    await b.command("Fetch.enable", { patterns: [patterns[0]] }, b.sessionId);
    await frame.click(press);
    await frame.waitFor(`${errorShown} && !document.querySelector('[data-refresh-list]')`);
    assert.equal(writes, 2);
    assert.deepEqual(await rows(), [ids[0]]);
    mode = "lost";
    await b.command("Fetch.enable", { patterns: [patterns[1]] }, b.sessionId);
    await frame.click(press);
    await frame.waitFor(`document.querySelectorAll('[data-${name}-id]').length >= 2 && ${errorShown}`);
    assert.equal(writes, 3);
    assert.ok(ids[1] && ids[1] !== ids[0]);
    assert.deepEqual((await rows()).sort(), [...ids].sort());
    assert.ok(await frame.evaluate(`!!${listed(1)}`));
  } catch (error) {
    const screen = await frame.evaluate(`({ title: ${title}?.checkVisibility(), note: ${note}?.innerText,
      shown: ${note}?.checkVisibility(), retry: !!document.querySelector('[data-refresh-list]'),
      lines: [...document.querySelectorAll('[role=alert],.is-error')].map(line=>[line.checkVisibility(),line.textContent.slice(0,60)]), listed: document.querySelectorAll('[data-${name}-id]').length })`).catch(() => null);
    t.diagnostic(JSON.stringify({ name, mode, writes, misses, created: ids.length, screen }));
    throw error;
  } finally { releaseList.resolve(); off(); await b.command("Fetch.disable", {}, b.sessionId); }
});

test("A quiet pause has one pending write. Ending it leaves independent quiet hours intact", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome });
  if (!b) return;
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/` }, b.sessionId));
  await b.waitFor("typeof molisWorkRequest === 'function'");
  await b.evaluate(`document.dispatchEvent(new CustomEvent("molis-work:open-settings-path", { detail: { href: location.origin + "/settings/notifications" } }))`);
  const hour = "[data-quiet-mute=hour]", end = "[data-quiet-end]";
  const ready = (selector: string) => b.waitFor(`document.querySelector('[data-notification-settings][data-bound] ${selector}:enabled')?.checkVisibility()`);
  await ready(hour);
  await b.evaluate(`(() => {
    const real = window.fetch, toast = window.molisToast;
    window.receipts = []; window.notices = []; window.posts = 0;
    window.molisToast = (...args) => { notices.push(args[0]); return toast(...args); };
    window.fetch = async (input, init) => {
      if (!String(input?.url ?? input).endsWith("/api/notifications") || init?.method !== "POST") return real(input, init);
      posts++;
      const reply = await real(input, init);
      receipts.push((await reply.clone().json()).quiet);
      if (posts === 1) await new Promise(resolve => { window.proceed = resolve; });
      return reply;
    };
  })()`);
  const rules = () => b.evaluate<Parameters<typeof quietNow>[0][]>("receipts.at(-1)");
  await b.click(hour);
  await b.waitFor(`!!window.proceed && document.querySelector('${hour}:disabled[data-loading]')?.checkVisibility()`);
  // The busy button lets pointer events through. Press its visible centre and verify where the press landed.
  const point = await b.evaluate<{ x: number; y: number }>(`(() => {
    const button = document.querySelector('${hour}'), box = button.getBoundingClientRect();
    document.addEventListener("pointerdown", event => {
      const current = button.getBoundingClientRect();
      window.pressedAgain = event.isTrusted && button.disabled && event.target === button.parentElement &&
        event.clientX >= current.left && event.clientX < current.right && event.clientY >= current.top && event.clientY < current.bottom;
    }, { capture: true, once: true });
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  })()`);
  for (const type of ["mousePressed", "mouseReleased"])
    await b.command("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 }, b.sessionId);
  assert.equal(await b.evaluate("window.pressedAgain"), true);
  assert.ok(await b.evaluate("document.querySelector('[data-quiet-mute=morning]').disabled"));
  await b.click("[data-quiet-mute=morning]", { allowDisabled: true });
  assert.equal(await b.evaluate("posts"), 1);
  assert.equal((await rules()).length, 1);
  assert.equal(quietNow((await rules())[0]!, new Date()), true);
  await b.evaluate("proceed()");
  await ready(end);
  await b.click(end);
  await ready(hour);
  assert.deepEqual(await rules(), []);
  const at = new Date(), clock = (offset: number) => `${String((at.getHours() + offset + 24) % 24).padStart(2, "0")}:00`;
  await b.evaluate(`molisWorkRequest("/api/notifications", {body:{quiet:{kind:"hours",from:"${clock(-1)}",to:"${clock(2)}"}}}).then(() => true)`);
  await b.click("[data-quiet-mute=morning]");
  await ready(end);
  await b.click(end);
  await ready(hour);
  const left = await rules();
  assert.equal(left.length, 1);
  assert.equal(left[0]!.kind, "hours");
  assert.equal(quietNow(left[0]!, new Date()), true);
  assert.ok(await b.evaluate("notices.includes(t.text('workbench.notification.other-quiet'))"));
});

test("Computer adds a single record and its latest screenshot to the actual Shelf on repeated presses", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!b) return;
  const { command, sessionId } = b;
  await b.setViewport(1440, 900);
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const Native = window.WebSocket, send = window.fetch;
    window.WebSocket = class extends Native { constructor(...args) { super(...args); if (String(args[0]).endsWith('/computer')) window.computerSocket = this; } };
    window.recordCalls = [];
    window.fetch = async (input, init) => {
      const path = new URL(input?.url ?? input, location.href).pathname;
      if (!path.includes("/api/computer/records/")) return send(input, init);
      recordCalls.push(init?.method ?? "GET");
      if (recordCalls.length === 1) await new Promise(done => window.readNow = done);
      const reply = await send(input, init);
      if (path.endsWith("/receive")) window.receipt = await reply.clone().json();
      return reply;
    };
  })()` }, sessionId);
  await b.navigate(() => command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/` }, sessionId));
  await b.waitFor("window.computerSocket?.readyState === 1 && document.querySelector('[data-side-tool=computer]')", 30_000);
  const records = new ComputerRecords(b.homeDirectory), shelf = openTestShelfStore(b.homeDirectory);
  const before = (await shelf.snapshot()).materials;
  const record = records.start({ session_id: "sample", run_id: null, project_id: b.projectId, goal: "核对布局" });
  const { data } = await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
  records.step(record.id, { kind: "act", app: { bundle_id: "com.example.fixture", name: "Example" }, summary: "已核对" }, Buffer.from(data, "base64"));
  const state = { enabled: true, helper: { state: "ready", problem: null, version: "1" },
    permissions: { accessibility: true, screen_recording: true, input_monitoring: true },
    presence: { locked: false, away: false, reason: null }, control: { mode: "assistant", session_id: "sample", activity: null },
    target: { bundle_id: "com.example.fixture", name: "Example", tier: "allowed" }, record_id: record.id, queue: [] };
  await b.evaluate(`computerSocket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({type:"state", state:${JSON.stringify(state)}}) }))`);
  const key = "[data-computer-action=shelf]";
  await b.waitFor(`document.querySelector('${key}')?.checkVisibility()`);
  await b.click(key);
  await b.waitFor("typeof window.readNow === 'function'");
  await b.click(key, { allowDisabled: true });
  assert.deepEqual(await b.evaluate("recordCalls"), ["GET"]);
  await b.evaluate("readNow()");
  await b.waitFor("window.receipt && !document.querySelector('[data-computer-action=shelf]').disabled");
  const receipt = await b.evaluate<{ item_id: string; shot: boolean }>("receipt");
  assert.equal(receipt.shot, true);
  assert.deepEqual(await b.evaluate("recordCalls"), ["GET", "POST"]);
  const added = (await shelf.snapshot()).materials.filter(item => !before.some(previous => previous.item_id === item.item_id));
  assert.equal(added.length, 2);
  assert.ok(added.some(item => item.item_id === receipt.item_id));
  assert.equal(added.filter(item => item.name.endsWith(".png")).length, 1);
});
