import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { inflateSync } from "node:zlib";
import { BrowserHost, createBrowserSurfaceDriver } from "@molis-ai/molis-work-service-browser";
import { locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import { surfaceTarget } from "./fixtures/surface-target.js";
import type { HostSurfaceContext } from "@molis-ai/molis-work-contracts/services/ui-surfaces";

function readPngPixel(png: Uint8Array, cssX: number, cssY: number, viewport: { width: number; height: number }): [number, number, number] {
  const buf = Buffer.from(png);
  assert.equal(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "valid PNG signature");
  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idat: Buffer[] = [];
  for (let offset = 8; offset < buf.length;) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]!;
      colorType = data[9]!;
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  assert.equal(bitDepth, 8);
  assert.ok(colorType === 2 || colorType === 6, `expected RGB/RGBA PNG, got colorType=${colorType}`);
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const x = Math.min(width - 1, Math.max(0, Math.round((cssX * width) / viewport.width)));
  const y = Math.min(height - 1, Math.max(0, Math.round((cssY * height) / viewport.height)));
  let prev = new Uint8Array(stride);
  let curr = new Uint8Array(stride);
  for (let row = 0; row <= y; row++) {
    const rowStart = row * (stride + 1);
    const filter = raw[rowStart]!;
    for (let i = 0; i < stride; i++) {
      const value = raw[rowStart + 1 + i]!;
      const a = i >= bpp ? curr[i - bpp]! : 0;
      const b = row > 0 ? prev[i]! : 0;
      const c = row > 0 && i >= bpp ? prev[i - bpp]! : 0;
      let recon = value;
      if (filter === 1) recon = (value + a) & 0xff;
      else if (filter === 2) recon = (value + b) & 0xff;
      else if (filter === 3) recon = (value + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        recon = (value + pr) & 0xff;
      }
      curr[i] = recon;
    }
    if (row < y) {
      const next = prev;
      prev = curr;
      curr = next;
    }
  }
  const at = x * bpp;
  return [curr[at]!, curr[at + 1]!, curr[at + 2]!];
}

test("APR-13: production browser focus reads the open shadow chain and refuses unverifiable frame or closed shadow input", { timeout: 45_000 }, async t => {
  const chrome = locateTestChrome(); assert.ok(chrome, "a dedicated test browser is required");
  const home = await mkdtemp(join(tmpdir(), "surface-focus-"));
  const foreignServer = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<!doctype html><body style=\"margin:0;background:#00ff00\"><input type=\"password\" value=\"top-secret\"></body>");
  });
  foreignServer.listen(0, "127.0.0.1"); await once(foreignServer, "listening");
  const foreignAddress = foreignServer.address(); assert.ok(foreignAddress && typeof foreignAddress !== "string");
  const foreignOrigin = `http://127.0.0.1:${foreignAddress.port}`;
  const crossSiteOrigin = `http://localhost:${foreignAddress.port}`;
  const server = createServer((request, response) => {
    if (request.url === "/strict-csp") {
      response.writeHead(200, {
        "content-type": "text/html",
        "content-security-policy": "style-src 'none'",
      });
      response.end(`<!doctype html><title>Strict CSP</title><body><input id="csp-pw" type="password" value="secret"></body>`);
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    if (request.url === "/same-child") {
      response.end(`<!doctype html><body style="margin:0;background:#ffffff"><iframe id="foreign-grandchild" src="${foreignOrigin}/secret" style="position:fixed;left:20px;top:20px;width:200px;height:120px;border:0"></iframe></body>`);
      return;
    }
    if (request.url === "/same-child-oopif") {
      response.end(`<!doctype html><body style="margin:0;background:#ffffff"><iframe id="oopif-grandchild" src="${crossSiteOrigin}/secret" style="position:fixed;left:20px;top:20px;width:200px;height:120px;border:0"></iframe></body>`);
      return;
    }
    response.end("<!doctype html><title>Focus fixture</title><body></body>");
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const host = new BrowserHost({ homeDirectory: home, locate: () => ({ path: chrome, name: basename(chrome) }) });
  const page = host.page("fixture"), surface = createBrowserSurfaceDriver(page);
  t.after(async () => {
    await surface.close();
    await host.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await new Promise<void>(resolve => foreignServer.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  });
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

  await t.test("C-07 C-02 P1-4: screenshot masks cross-origin grandchild inside same-origin child frame, masks cross-origin iframe inside open shadow DOM, and fails closed if overlay injection fails", async () => {
    const viewport = page.snapshot().viewport;
    const realSession = page.session.bind(page);

    // 1. Nested: main -> same-origin child -> failed cross-origin grandchild.
    await page.evaluate(`(async () => {
      document.documentElement.replaceChild(document.createElement('body'), document.body);
      document.body.style.cssText = 'margin:0;background:#ffffff;';
      const child = document.createElement('iframe');
      child.id = 'same-child';
      child.src = '/same-child';
      child.style.cssText = 'position:fixed;left:30px;top:30px;width:300px;height:200px;border:0;';
      const loaded = new Promise(resolve => { child.onload = resolve; });
      document.body.append(child);
      await loaded;
      const grandchild = child.contentDocument.getElementById('foreign-grandchild');
      if (grandchild && grandchild.getBoundingClientRect().width === 0) throw new Error('missing grandchild');
    })()`);

    let grandchildFrameId: string | undefined;
    let sameChildFrameId: string | undefined;
    let sameChildContextId: number | undefined;
    let failOverlayOnChild = false;
    let screenshotCalls = 0;

    page.session = (async (assertCurrent?: () => void) => {
      const inner = await realSession(assertCurrent);
      return {
        ...inner,
        send: async (method: string, params: Record<string, unknown> = {}, beforeSend?: () => void) => {
          if (method === "Page.getFrameTree") {
            const res = await inner.send(method, params, beforeSend) as {
              frameTree?: { frame?: { id?: string }; childFrames?: Array<{ frame?: { id?: string }; childFrames?: Array<{ frame?: { id?: string } }> }> };
            };
            sameChildFrameId = res.frameTree?.childFrames?.[0]?.frame?.id;
            grandchildFrameId = res.frameTree?.childFrames?.[0]?.childFrames?.[0]?.frame?.id;
            return res;
          }
          if (method === "Page.createIsolatedWorld" && params.frameId === grandchildFrameId && grandchildFrameId) {
            throw new Error("Cross-origin grandchild isolated world unavailable");
          }
          if (method === "Page.createIsolatedWorld" && params.frameId === sameChildFrameId && sameChildFrameId) {
            const res = await inner.send(method, params, beforeSend);
            sameChildContextId = res.executionContextId as number;
            return res;
          }
          if (failOverlayOnChild && method === "Runtime.evaluate" && params.contextId === sameChildContextId
            && typeof params.expression === "string" && params.expression.includes("_ov_")) {
            return { exceptionDetails: { text: "overlay injection failed" } };
          }
          if (method === "Page.captureScreenshot") screenshotCalls += 1;
          return inner.send(method, params, beforeSend);
        },
      };
    }) as typeof page.session;

    try {
      const nestedPng = await surface.observe("screenshot", context, original);
      assert.ok(grandchildFrameId, "frame tree must include cross-origin grandchild frame");
      // Center of cross-origin grandchild (30+20+100 = 150, 30+20+60 = 110) must be masked #1d1d1f, NOT #00ff00.
      assert.deepEqual(readPngPixel(nestedPng, 150, 110, viewport), [0x1d, 0x1d, 0x1f],
        "cross-origin grandchild inside same-origin child must be masked with #1d1d1f overlay");
      // Same-origin child area outside grandchild (30+8 = 38, 30+8 = 38) stays visible white.
      assert.deepEqual(readPngPixel(nestedPng, 38, 38, viewport), [0xff, 0xff, 0xff],
        "same-origin child frame outside the unreadable grandchild stays visible");
      const nestedLeftovers = await page.evaluate(`(() => {
        const main = document.querySelectorAll('[id^="__molis_side_mask_"]').length;
        const child = document.getElementById('same-child').contentDocument.querySelectorAll('[id^="__molis_side_mask_"]').length;
        return main + child;
      })()`);
      assert.equal(nestedLeftovers, 0, "all nested mask styles and overlays must be cleaned up");

      // Fail-closed: if foreign-frame overlay injection fails on the same-origin child context, screenshot must refuse without capturing.
      failOverlayOnChild = true;
      screenshotCalls = 0;
      await assert.rejects(surface.observe("screenshot", context, original), {
        code: "browser.load_failed",
        text_key: "workbench.browser.error.mask-failed",
      });
      assert.equal(screenshotCalls, 0, "failed overlay injection must fail closed before Page.captureScreenshot");
      const failedLeftovers = await page.evaluate(`(() => {
        const main = document.querySelectorAll('[id^="__molis_side_mask_"]').length;
        const child = document.getElementById('same-child').contentDocument.querySelectorAll('[id^="__molis_side_mask_"]').length;
        return main + child;
      })()`);
      assert.equal(failedLeftovers, 0, "failed overlay pass must still clean up earlier masks");
      failOverlayOnChild = false;

      // 2. Shadow DOM: main -> open shadowRoot -> nested open shadowRoot -> failed cross-origin iframe.
      await page.evaluate(`(async () => {
        document.documentElement.replaceChild(document.createElement('body'), document.body);
        document.body.style.cssText = 'margin:0;background:#ffffff;';
        const outer = document.createElement('div');
        const outerShadow = outer.attachShadow({ mode: 'open' });
        const inner = document.createElement('div');
        const innerShadow = inner.attachShadow({ mode: 'open' });
        const frame = document.createElement('iframe');
        frame.src = ${JSON.stringify(`${foreignOrigin}/secret`)};
        frame.style.cssText = 'position:fixed;left:40px;top:40px;width:200px;height:120px;border:0;';
        const loaded = new Promise(resolve => { frame.onload = resolve; });
        innerShadow.append(frame);
        outerShadow.append(inner);
        document.body.append(outer);
        await loaded;
        window.shadowMaskOuter = outer;
      })()`);

      grandchildFrameId = undefined;
      page.session = (async (assertCurrent?: () => void) => {
        const inner = await realSession(assertCurrent);
        return {
          ...inner,
          send: async (method: string, params: Record<string, unknown> = {}, beforeSend?: () => void) => {
            if (method === "Page.getFrameTree") {
              const res = await inner.send(method, params, beforeSend) as {
                frameTree?: { childFrames?: Array<{ frame?: { id?: string } }> };
              };
              grandchildFrameId = res.frameTree?.childFrames?.[0]?.frame?.id;
              return res;
            }
            if (method === "Page.createIsolatedWorld" && params.frameId === grandchildFrameId && grandchildFrameId) {
              throw new Error("Shadow DOM cross-origin iframe isolated world unavailable");
            }
            return inner.send(method, params, beforeSend);
          },
        };
      }) as typeof page.session;

      const shadowPng = await surface.observe("screenshot", context, original);
      assert.ok(grandchildFrameId, "frame tree must include shadow DOM cross-origin iframe");
      assert.deepEqual(readPngPixel(shadowPng, 140, 100, viewport), [0x1d, 0x1d, 0x1f],
        "cross-origin iframe inside nested open shadowRoot must be masked with #1d1d1f overlay");
      const shadowLeftovers = await page.evaluate(`(() => {
        const main = document.querySelectorAll('[id^="__molis_side_mask_"]').length;
        const outer = window.shadowMaskOuter.shadowRoot.querySelectorAll('[id^="__molis_side_mask_"]').length;
        const inner = window.shadowMaskOuter.shadowRoot.firstElementChild.shadowRoot.querySelectorAll('[id^="__molis_side_mask_"]').length;
        return main + outer + inner;
      })()`);
      assert.equal(shadowLeftovers, 0, "shadow DOM overlay and style masks must be cleaned up");

      // 3. Real unmocked cross-site OOPIF (127.0.0.1 -> same-origin child -> localhost OOPIF omitted from Page.getFrameTree).
      page.session = realSession;
      await page.evaluate(`(async () => {
        document.documentElement.replaceChild(document.createElement('body'), document.body);
        document.body.style.cssText = 'margin:0;background:#ffffff;';
        const child = document.createElement('iframe');
        child.id = 'same-child-oopif';
        child.src = '/same-child-oopif';
        child.style.cssText = 'position:fixed;left:30px;top:30px;width:300px;height:200px;border:0;';
        const loaded = new Promise(resolve => { child.onload = resolve; });
        document.body.append(child);
        await loaded;
      })()`);
      const oopifPng = await surface.observe("screenshot", context, original);
      assert.deepEqual(readPngPixel(oopifPng, 150, 110, viewport), [0x1d, 0x1d, 0x1f],
        "unmocked real Chrome cross-site OOPIF grandchild omitted from Page.getFrameTree must still be masked with #1d1d1f");

      // 4. Closed shadow root: password input, nested OTP input, and cross-site OOPIF iframe must all be redacted.
      await page.evaluate(`(async () => {
        document.documentElement.replaceChild(document.createElement('body'), document.body);
        document.body.style.cssText = 'margin:0;background:#ffffff;';
        const host = document.createElement('div');
        const closed = host.attachShadow({ mode: 'closed' });
        const pw = document.createElement('input');
        pw.type = 'password';
        pw.value = 'top-secret';
        pw.style.cssText = 'position:fixed;left:20px;top:20px;width:160px;height:40px;border:0;padding:0;background:#00ff00;';
        const nestedHost = document.createElement('div');
        const nestedClosed = nestedHost.attachShadow({ mode: 'closed' });
        const otp = document.createElement('input');
        otp.setAttribute('autocomplete', 'one-time-code');
        otp.value = '123456';
        otp.style.cssText = 'position:fixed;left:20px;top:80px;width:160px;height:40px;border:0;padding:0;background:#00ff00;';
        nestedClosed.append(otp);
        const frame = document.createElement('iframe');
        frame.src = ${JSON.stringify(`${crossSiteOrigin}/secret`)};
        frame.style.cssText = 'position:fixed;left:20px;top:140px;width:200px;height:120px;border:0;';
        const loaded = new Promise(resolve => { frame.onload = resolve; });
        closed.append(pw, nestedHost, frame);
        document.body.append(host);
        await loaded;
      })()`);
      const closedPng = await surface.observe("screenshot", context, original);
      assert.deepEqual(readPngPixel(closedPng, 100, 40, viewport), [0x1d, 0x1d, 0x1f],
        "password input inside closed shadow root must be redacted #1d1d1f");
      assert.deepEqual(readPngPixel(closedPng, 100, 100, viewport), [0x1d, 0x1d, 0x1f],
        "one-time-code input inside nested closed shadow root must be redacted #1d1d1f");
      assert.deepEqual(readPngPixel(closedPng, 120, 200, viewport), [0x1d, 0x1d, 0x1f],
        "cross-site OOPIF iframe inside closed shadow root must be redacted #1d1d1f");
      assert.deepEqual(readPngPixel(closedPng, 350, 40, viewport), [0xff, 0xff, 0xff],
        "ordinary page area outside closed shadow sensitive elements stays visible");

      // 5. Top-Layer <dialog>.showModal() and [popover] containing cross-site OOPIF iframes, plus <object> and <embed>.
      await page.evaluate(`(async () => {
        document.documentElement.replaceChild(document.createElement('body'), document.body);
        document.body.style.cssText = 'margin:0;background:#ffffff;';
        const dlg = document.createElement('dialog');
        dlg.style.cssText = 'position:fixed;margin:0;padding:0;border:0;left:20px;top:20px;width:180px;height:120px;background:#ffffff;';
        const dlgFrame = document.createElement('iframe');
        dlgFrame.src = ${JSON.stringify(`${crossSiteOrigin}/secret`)};
        dlgFrame.style.cssText = 'display:block;width:180px;height:120px;border:0;';
        const dlgLoaded = new Promise(resolve => { dlgFrame.onload = resolve; });
        dlg.append(dlgFrame);
        document.body.append(dlg);
        dlg.showModal();

        const pop = document.createElement('div');
        pop.setAttribute('popover', 'manual');
        pop.style.cssText = 'position:fixed;inset:auto;margin:0;padding:0;border:0;left:240px;top:20px;width:180px;height:120px;background:#ffffff;';
        const popFrame = document.createElement('iframe');
        popFrame.src = ${JSON.stringify(`${crossSiteOrigin}/secret`)};
        popFrame.style.cssText = 'display:block;width:180px;height:120px;border:0;';
        const popLoaded = new Promise(resolve => { popFrame.onload = resolve; });
        pop.append(popFrame);
        document.body.append(pop);
        pop.showPopover();

        const obj = document.createElement('object');
        obj.data = ${JSON.stringify(`${crossSiteOrigin}/secret`)};
        obj.type = 'text/html';
        obj.style.cssText = 'position:fixed;left:20px;top:180px;width:180px;height:120px;border:0;';
        const objLoaded = new Promise(resolve => { obj.onload = resolve; });
        document.body.append(obj);

        const emb = document.createElement('embed');
        emb.src = ${JSON.stringify(`${crossSiteOrigin}/secret`)};
        emb.type = 'text/html';
        emb.style.cssText = 'position:fixed;left:240px;top:180px;width:180px;height:120px;border:0;';
        const embLoaded = new Promise(resolve => { emb.onload = resolve; });
        document.body.append(emb);

        const dataObj = document.createElement('object');
        dataObj.data = 'data:text/html,<body style="margin:0;background:%2300ff00"></body>';
        dataObj.type = 'text/html';
        dataObj.style.cssText = 'position:fixed;left:460px;top:180px;width:180px;height:120px;border:0;';
        const dataLoaded = new Promise(resolve => { dataObj.onload = resolve; });
        document.body.append(dataObj);

        await Promise.all([dlgLoaded, popLoaded, objLoaded, embLoaded, dataLoaded]);
      })()`);
      const topLayerPng = await surface.observe("screenshot", context, original);
      assert.deepEqual(readPngPixel(topLayerPng, 110, 80, viewport), [0x1d, 0x1d, 0x1f],
        "cross-site iframe inside Top-Layer dialog.showModal() must be redacted #1d1d1f");
      assert.deepEqual(readPngPixel(topLayerPng, 330, 80, viewport), [0x1d, 0x1d, 0x1f],
        "cross-site iframe inside Top-Layer [popover] must be redacted #1d1d1f");
      assert.deepEqual(readPngPixel(topLayerPng, 110, 240, viewport), [0x1d, 0x1d, 0x1f],
        "cross-site <object> nested context must be redacted #1d1d1f");
      assert.deepEqual(readPngPixel(topLayerPng, 330, 240, viewport), [0x1d, 0x1d, 0x1f],
        "cross-site <embed> nested context must be redacted #1d1d1f");
      assert.deepEqual(readPngPixel(topLayerPng, 550, 240, viewport), [0x1d, 0x1d, 0x1f],
        "opaque data: <object> nested context must be redacted #1d1d1f");
      const topLayerLeftovers = await page.evaluate(`document.querySelectorAll('[id^="__molis_side_mask_"]').length`);
      assert.equal(topLayerLeftovers, 0, "Top-Layer popover overlays and mask styles must be cleaned up");

      // 6. Fail-closed when CDP DOM.getDocument fails: refuse before Page.captureScreenshot and clean up DOM masks.
      screenshotCalls = 0;
      page.session = (async (assertCurrent?: () => void) => {
        const inner = await realSession(assertCurrent);
        return {
          ...inner,
          send: async (method: string, params: Record<string, unknown> = {}, beforeSend?: () => void) => {
            if (method === "DOM.getDocument") throw new Error("DOM inspection failed");
            if (method === "Page.captureScreenshot") screenshotCalls += 1;
            return inner.send(method, params, beforeSend);
          },
        };
      }) as typeof page.session;
      await assert.rejects(surface.observe("screenshot", context, original), {
        code: "browser.load_failed",
        text_key: "workbench.browser.error.mask-failed",
      });
      assert.equal(screenshotCalls, 0, "failed DOM.getDocument must fail closed before Page.captureScreenshot");
      const domFailLeftovers = await page.evaluate(`document.querySelectorAll('[id^="__molis_side_mask_"]').length`);
      assert.equal(domFailLeftovers, 0, "failed DOM.getDocument pass must still clean up injected masks");
      page.session = realSession;

      // 7. Strict CSP (style-src 'none') blocks DOM style/inline-style masking, yet PNG redaction still hides the password input.
      await page.navigate(`http://127.0.0.1:${address.port}/strict-csp`);
      for (let attempt = 0; ; attempt++) {
        if (page.snapshot().title === "Strict CSP" && !page.snapshot().loading) break;
        assert.ok(attempt < 100); await new Promise(resolve => setTimeout(resolve, 20));
      }
      const cspTarget = await surfaceTarget(surface, context);
      const cspBox = await page.evaluate(`(() => {
        const r = document.getElementById('csp-pw').getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`) as { x: number; y: number };
      const cspPng = await surface.observe("screenshot", context, cspTarget);
      assert.deepEqual(readPngPixel(cspPng, cspBox.x, cspBox.y, page.snapshot().viewport), [0x1d, 0x1d, 0x1f],
        "password input on strict style-src 'none' CSP page must still be redacted #1d1d1f in PNG");
    } finally {
      page.session = realSession;
    }
  });
});
