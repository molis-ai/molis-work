import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { BrowserHost, createBrowserSurfaceDriver } from "@molis-ai/molis-work-app-local-host";
import { locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import { surfaceTarget } from "./fixtures/surface-target.js";
import type { HostSurfaceContext } from "@molis-ai/molis-work-contracts/services/ui-surfaces";

test("APR-13: production browser focus reads the open shadow chain and refuses unverifiable frame or closed shadow input", { timeout: 45_000 }, async t => {
  const chrome = locateTestChrome(); assert.ok(chrome, "a dedicated test browser is required");
  const home = await mkdtemp(join(tmpdir(), "surface-focus-"));
  const server = createServer((_request, response) => { response.writeHead(200, { "content-type": "text/html" }); response.end("<!doctype html><title>Focus fixture</title><body></body>"); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const host = new BrowserHost({ homeDirectory: home, locate: () => ({ path: chrome, name: basename(chrome) }) });
  const page = host.page("fixture"), surface = createBrowserSurfaceDriver(page);
  t.after(async () => { await surface.close(); await host.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(home, { recursive: true, force: true }); });
  const context: HostSurfaceContext = { session_id: "focus", assertCurrent() {}, beforeEffect() {} };
  await page.navigate(`http://127.0.0.1:${address.port}/`);
  for (let attempt = 0; ; attempt++) {
    if (page.snapshot().title === "Focus fixture" && !page.snapshot().loading) break;
    assert.ok(attempt < 100); await new Promise(resolve => setTimeout(resolve, 20));
  }
  const original = await surfaceTarget(surface, context);
  // body-closed: the page body itself hosts a closed shadow root around a password field (activeElement is the body).
  // role-textbox: a non-field that says it is a text box. card-div: any element marked as a card number. tampered stays last:
  // it rewrites the page's own prototypes.
  for (const mode of ["open-password", "open-otp", "closed", "editable-closed", "frame", "body-closed", "role-textbox", "card-div", "tampered"]) {
    await page.evaluate(`(async () => {
      document.documentElement.replaceChild(document.createElement('body'), document.body);
      if (${JSON.stringify(mode)} === 'body-closed') {
        const root = document.body.attachShadow({ mode: 'closed' }), field = document.createElement('input'); field.type = 'password';
        root.append(field); field.focus(); window.fixtureField = field; return;
      }
      if (${JSON.stringify(mode)} === 'role-textbox' || ${JSON.stringify(mode)} === 'card-div') {
        const box = document.createElement('div'); box.tabIndex = 0;
        if (${JSON.stringify(mode)} === 'role-textbox') box.setAttribute('role', 'textbox'); else box.setAttribute('autocomplete', 'cc-number');
        document.body.append(box); box.focus(); window.fixtureField = box; return;
      }
      if (${JSON.stringify(mode)} === 'tampered') {
        const field = document.createElement('input'); field.type = 'password'; document.body.append(field); field.focus(); window.fixtureField = field;
        Object.defineProperty(HTMLInputElement.prototype, 'type', { get() { return 'text'; }, configurable: true });
        Element.prototype.getAttribute = () => ''; return;
      }
      if (${JSON.stringify(mode)} === 'frame') {
        const frame = document.createElement('iframe'); frame.srcdoc = '<input id="field" type="password">';
        const loaded = new Promise(resolve => frame.onload = resolve); document.body.append(frame); await loaded;
        frame.contentDocument.querySelector('input').focus(); return;
      }
      const host = document.createElement('div'); if (${JSON.stringify(mode)} === 'editable-closed') host.contentEditable = 'true'; document.body.append(host);
      const root = host.attachShadow({ mode: ${JSON.stringify(mode.includes("closed") ? "closed" : "open")} });
      const field = document.createElement('input'); field.id = 'field'; field.type = ${JSON.stringify(mode === "open-otp" ? "text" : "password")};
      field.autocomplete = ${JSON.stringify(mode === "open-otp" ? "one-time-code" : "current-password")};
      root.append(field); field.focus(); window.fixtureField = field;
    })()`);
    const sensitive = mode.startsWith("open") || mode === "tampered" || mode === "card-div";
    if (sensitive) assert.equal((await surface.focusedField!(context, original)).sensitive, true);
    else await assert.rejects(surface.focusedField!(context, original), { code: "browser.load_failed", text_key: "workbench.computer.error.field" });
    for (const action of [{ what: "text", text: "must not type" }, { what: "key", keys: ["x"] }, { what: "key", keys: ["Enter"] }, { what: "key", keys: ["Space"] },
      { what: "key", keys: ["Control", "v"] }, { what: "key", keys: ["Shift+Insert"] }] as const) {
      await assert.rejects(surface.perform(action, context, original), {
        code: "browser.load_failed", text_key: sensitive ? "workbench.browser.error.sensitive-field" : "workbench.computer.error.field",
      }, `${mode} ${JSON.stringify(action)}`);
    }
    assert.equal(await page.evaluate(mode === "frame" ? "document.querySelector('iframe').contentDocument.querySelector('input').value" : "window.fixtureField.value ?? window.fixtureField.textContent"), "");
  }
  await page.evaluate("document.body.innerHTML = '<input id=plain aria-label=Name>'; document.getElementById('plain').focus()");
  const plain = await surface.focusedField!(context, original);
  assert.equal(plain.label, "Name"); assert.equal(plain.sensitive, false); assert.ok(plain.focus);
  await surface.perform({ what: "text", text: "permitted text" }, context, original);
  assert.equal(await page.evaluate("document.getElementById('plain').value"), "permitted text");

  await t.test("BM-1145 BM-1146 LH4D: real Chrome gets Enter on a focused button, keys on a re-rendered page, punctuation and Shift case", async () => {
    await page.evaluate(`(() => { document.body.innerHTML = '<button id=go>Go</button>'; window.keysSeen = []; window.clicked = 0;
      document.getElementById('go').onclick = () => { window.clicked++; document.body.innerHTML = '<p>re-rendered</p>'; };
      document.addEventListener('keydown', event => window.keysSeen.push([event.key, event.code, event.shiftKey, event.ctrlKey].join('|')), true);
      document.getElementById('go').focus(); })()`);
    await surface.perform({ what: "key", keys: ["Enter"] }, context, original);
    assert.equal(await page.evaluate("window.clicked"), 1);
    assert.equal(await page.evaluate("document.activeElement === document.body"), true);
    for (const keys of [["k"], ["/"], ["Shift+a"], ["Ctrl++"], ["Space"]]) await surface.perform({ what: "key", keys }, context, original);
    assert.deepEqual(await page.evaluate("window.keysSeen"), ["Enter|Enter|false|false", "k|KeyK|false|false", "/|Slash|false|false", "A|KeyA|true|false", "+|Equal|true|true", " |Space|false|false"]);
    // A designMode page is editable as a whole: its body is a field, checked like contenteditable, for keys and text alike.
    await page.evaluate("document.documentElement.replaceChild(document.createElement('body'), document.body); document.designMode = 'on'; document.body.focus()");
    const whole = await surface.focusedField!(context, original);
    assert.equal(whole.sensitive, false); assert.ok(whole.focus);
    await surface.perform({ what: "key", keys: ["k"] }, context, original);
    await surface.perform({ what: "text", text: "page text" }, context, original);
    assert.equal(await page.evaluate("document.body.textContent"), "kpage text");
    await page.evaluate("document.designMode = 'off'");
  });

  await t.test("APR-11/13: an editable host keeps its label and loses input when it gains an opaque shadow field", async () => {
    await page.evaluate("document.body.innerHTML = '<div id=editor contenteditable aria-label=Editor></div>'; document.getElementById('editor').focus()");
    const editor = await surface.focusedField!(context, original);
    assert.equal(editor.label, "Editor"); assert.ok(editor.focus);
    await surface.perform({ what: "text", text: "plain editor" }, context, { ...original, approved_focus: editor.focus });
    assert.equal(await page.evaluate("document.getElementById('editor').textContent"), "plain editor");
    await page.evaluate(`(() => { const host = document.getElementById('editor'); const root = host.attachShadow({ mode: 'closed' });
      const input = document.createElement('input'); input.type = 'password'; root.append(input); window.closedFixture = input; input.focus(); })()`);
    assert.equal(await page.evaluate("document.activeElement.id"), "editor");
    await assert.rejects(surface.perform({ what: "text", text: "must not type" }, context, { ...original, approved_focus: editor.focus }),
      { code: "browser.load_failed", text_key: "workbench.computer.error.field" });
    assert.equal(await page.evaluate("window.closedFixture.value"), "");
  });

  await t.test("PR-11 / P0-22: shortcuts Meta/Control+a/c/x and Backspace/Delete respect sensitive focus; isolated world ignores main-world rect tampering; masks clean up in iframe/shadow DOM", async () => {
    await page.evaluate(`(() => {
      document.documentElement.replaceChild(document.createElement('body'), document.body);
      const card = document.createElement('input');
      card.id = 'card';
      card.setAttribute('autocomplete', 'cc-number');
      card.value = '4111222233334444';
      document.body.append(card);
      card.focus();
    })()`);
    for (const keys of [["Meta", "a"], ["Meta", "c"], ["Meta", "x"], ["Control", "a"], ["Control", "c"], ["Control", "x"], ["Backspace"], ["Delete"]]) {
      await assert.rejects(surface.perform({ what: "key", keys }, context, original), {
        code: "browser.load_failed", text_key: "workbench.browser.error.sensitive-field",
      }, `shortcut ${keys.join("+")} must be blocked on cc-number`);
    }
    assert.equal(await page.evaluate("document.getElementById('card').value"), "4111222233334444");
    await surface.perform({ what: "key", keys: ["Tab"] }, context, original);
    await surface.perform({ what: "key", keys: ["Escape"] }, context, original);

    // Main-world Element.prototype.getBoundingClientRect monkey-patch cannot spoof isolated-world observe().
    await page.evaluate(`(() => {
      document.documentElement.replaceChild(document.createElement('body'), document.body);
      const btn = document.createElement('button');
      btn.id = 'real-btn';
      btn.textContent = 'RealButton';
      btn.style.cssText = 'position:fixed;left:120px;top:90px;width:100px;height:40px;';
      document.body.append(btn);
      Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1, bottom: 1, width: 1, height: 1, x: 0, y: 0, toJSON() { return this; } });
    })()`);
    const tree = new TextDecoder().decode(await surface.observe("accessibility-tree", context, original));
    assert.match(tree, /RealButton.*@\(170,110\)/, "isolated-world node capture must ignore main-world getBoundingClientRect tampering");

    // Screenshot on page containing same-origin iframe password field + open Shadow DOM uppercase ONE-TIME-CODE masks and leaves zero leftover style tags.
    await page.evaluate(`(async () => {
      document.documentElement.replaceChild(document.createElement('body'), document.body);
      const host = document.createElement('div');
      const shadow = host.attachShadow({ mode: 'open' });
      const otp = document.createElement('input');
      otp.setAttribute('autocomplete', 'ONE-TIME-CODE');
      otp.value = '987654';
      shadow.append(otp);
      document.body.append(host);
      const frame = document.createElement('iframe');
      frame.srcdoc = '<input type="password" value="secret">';
      const loaded = new Promise(resolve => { frame.onload = resolve; });
      document.body.append(frame);
      await loaded;
      window.shadowHost = host;
    })()`);
    const png = await surface.observe("screenshot", context, original);
    assert.ok(png.byteLength > 0);
    const leftovers = await page.evaluate(`(() => {
      const mainStyles = document.querySelectorAll('style[id^="__molis_side_mask_"]').length;
      const shadowStyles = window.shadowHost.shadowRoot.querySelectorAll('style[id^="__molis_side_mask_"]').length;
      const frameStyles = document.querySelector('iframe').contentDocument.querySelectorAll('style[id^="__molis_side_mask_"]').length;
      return mainStyles + shadowStyles + frameStyles;
    })()`);
    assert.equal(leftovers, 0, "screenshot mask styles must be cleaned up in main, shadow DOM, and iframe");
  });
});
