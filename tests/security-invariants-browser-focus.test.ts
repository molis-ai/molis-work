import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { BrowserHost, createBrowserSurfaceDriver } from "@molis-ai/molis-work-service-browser";
import { locateTestChrome } from "@molis-ai/molis-work-test-kit/browser";
import { surfaceTarget } from "./fixtures/surface-target.js";
import type { HostSurfaceContext } from "@molis-ai/molis-work-contracts/services/ui-surfaces";

function makeSolidPng(width: number, height: number): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type: string, data: Buffer) => {
    const named = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const len = Buffer.alloc(4), sum = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(named));
    return Buffer.concat([len, named, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc(height * (1 + width * 4), 0xff);
  for (let row = 0; row < height; row++) raw[row * (1 + width * 4)] = 0;
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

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

  await t.test("PR-11 / P0-22: shortcuts Meta/Control+a/c/x and Backspace/Delete respect sensitive focus; isolated world ignores main-world rect tampering", async () => {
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
  });

  await t.test("C-07 C-02 P1-4: a screenshot has sensitive fields and frames that cannot be read painted over, wherever they stand, leaves the page alone, and is refused when that cannot be done", async () => {
    const viewport = page.snapshot().viewport, cover = [0x1d, 0x1d, 0x1f], white = [0xff, 0xff, 0xff], green = [0, 0xff, 0];
    const realSession = page.session.bind(page);
    /** Puts `build` on an empty page and takes its picture; every change to the page while it is taken counts. */
    const picture = async (build: string, scroll = 0) => {
      await page.evaluate(`(async () => {
        document.documentElement.replaceChild(document.createElement('body'), document.body);
        document.body.style.cssText = 'margin:0;background:#ffffff;';
        const box = (tag, left, top, more, into) => {
          const el = document.createElement(tag);
          Object.assign(el, more);
          el.style.cssText = 'position:absolute;margin:0;border:0;padding:0;outline:0;background:#00ff00;width:160px;height:40px;left:' + left + 'px;top:' + top + 'px;' + (more?.css ?? '');
          (into ?? document.body).append(el);
          return el;
        };
        const loaded = frame => new Promise(resolve => { frame.onload = resolve; });
        await (${build})({ box, loaded });
        scrollTo(0, ${scroll});
        window.changes = 0;
        const seen = new MutationObserver(records => { window.changes += records.length; });
        seen.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      })()`);
      const png = await surface.observe("screenshot", context, original);
      assert.equal(await page.evaluate("window.changes"), 0, "taking a picture changes nothing in the page");
      return (x: number, y: number) => readPngPixel(png, x, y, viewport);
    };

    const fields = await picture(`({ box }) => {
      box('input', 20, 20, { type: 'password', value: 'secret' });
      box('input', 220, 20, { value: 'an ordinary field' }).style.color = 'transparent';
      const open = document.createElement('div').attachShadow({ mode: 'open' }), closed = document.createElement('div').attachShadow({ mode: 'closed' });
      const deeper = document.createElement('div').attachShadow({ mode: 'closed' });
      document.body.append(open.host, closed.host); closed.append(deeper.host);
      box('input', 20, 80, { autocomplete: 'ONE-TIME-CODE', value: '987654' }, open).setAttribute('autocomplete', 'ONE-TIME-CODE');
      box('input', 20, 140, { type: 'password', value: 'secret' }, closed);
      box('input', 20, 200, { value: '4111 1111 1111 1111' }, deeper).setAttribute('autocomplete', 'section-pay cc-number');
      box('input', 20, 260, { type: 'password', css: 'visibility:hidden' });
      box('input', 20, 320, { type: 'password', css: 'display:none' });
      // P2-9: a visibility:hidden sensitive container with a visibility:visible descendant (light DOM or closed shadow root) must still be covered.
      const visHost = box('div', 220, 80, { css: 'visibility:hidden;background:transparent' });
      visHost.setAttribute('autocomplete', 'cc-number');
      box('span', 0, 0, { textContent: '4111', css: 'visibility:visible;display:block' }, visHost);
      const shadowVisHost = box('div', 220, 140, { css: 'visibility:hidden;background:transparent' });
      shadowVisHost.setAttribute('autocomplete', 'cc-number');
      const closedVis = shadowVisHost.attachShadow({ mode: 'closed' });
      box('span', 0, 0, { textContent: '4111', css: 'visibility:visible;display:block' }, closedVis);
      const hiddenContainer = box('div', 220, 200, { css: 'visibility:hidden;background:transparent' });
      hiddenContainer.setAttribute('autocomplete', 'cc-number');
      box('span', 0, 0, { textContent: '4111', css: 'display:block' }, hiddenContainer);
    }`);
    assert.deepEqual(fields(100, 40), cover, "a password");
    assert.deepEqual(fields(300, 24), green, "an ordinary field stays readable");
    assert.deepEqual(fields(100, 100), cover, "a one-time code in an open shadow root");
    assert.deepEqual(fields(100, 160), cover, "a password in a closed shadow root");
    assert.deepEqual(fields(100, 220), cover, "a card number in a closed shadow root inside another");
    assert.deepEqual([fields(100, 280), fields(100, 340)], [white, white], "a field the page hides blacks nothing out");
    assert.deepEqual(fields(300, 100), cover, "P2-9: visibility:visible light-DOM descendant inside visibility:hidden sensitive container is covered");
    assert.deepEqual(fields(300, 160), cover, "P2-9: visibility:visible closed-shadow descendant inside visibility:hidden sensitive container is covered");
    assert.deepEqual(fields(300, 220), white, "P2-9: visibility:hidden sensitive container with no visible descendant blacks nothing out");

    // The clip of a picture is counted from the top of the document: without the scroll it was of a part nobody was looking at.
    const scrolled = await picture(`({ box }) => {
      document.body.style.height = '4000px';
      box('div', 0, 1000, { css: 'background:#0000ff;width:200px;height:200px' });
      box('input', 220, 1040, { type: 'password' });
      box('input', 420, 100, { type: 'password', css: 'position:fixed' });
    }`, 1000);
    assert.deepEqual(scrolled(100, 100), [0, 0, 0xff], "what is on the screen is what the picture shows");
    assert.deepEqual([scrolled(300, 60), scrolled(500, 120)], [cover, cover], "and its fields are covered where they are now");
    assert.deepEqual(scrolled(300, 120), white);

    const frames = await picture(`async ({ box, loaded }) => {
      const own = box('iframe', 20, 20, { srcdoc: '<body style="margin:0;background:#fff"><input type="password" style="position:fixed;left:10px;top:10px;width:100px;height:20px;border:0">', css: 'width:200px;height:100px;border:5px solid #00f' });
      await loaded(own);
      const dialog = document.createElement('dialog');
      document.body.append(dialog); dialog.style.cssText = 'margin:0;border:0;padding:0;inset:auto;left:300px;top:20px;width:200px;height:100px';
      box('input', 20, 20, { type: 'password' }, dialog); dialog.showModal();
    }`);
    assert.deepEqual(frames(80, 45), cover, "a password in a frame, counted from the page");
    assert.deepEqual(frames(200, 100), [0xe5, 0xe5, 0xe5], "the rest of that frame stays, dimmed behind the dialog");
    assert.deepEqual(frames(380, 60), cover, "a password in a dialog above everything");

    // Real frames of another site, straight in the page and inside a frame of the page's own site, with nothing of the browser's answers
    // changed: whether this browser gives what they hold (their password is covered) or keeps it (all of the frame is).
    const apart = await picture(`async ({ box, loaded }) => {
      const near = box('iframe', 20, 20, { src: ${JSON.stringify(`${crossSiteOrigin}/secret`)}, css: 'width:200px;height:120px' });
      await loaded(near);
      const own = box('iframe', 320, 20, { src: '/same-child-oopif', css: 'width:300px;height:200px' });
      await loaded(own);
    }`);
    assert.deepEqual([apart(40, 30), apart(360, 50)], [cover, cover], "the password in each");
    assert.deepEqual(apart(330, 30), white, "the frame around the second stays readable");

    // A page's strict style policy kept style-based masks out; nothing here depends on the page.
    const strict = await picture(`({ box }) => {
      const policy = document.createElement('meta');
      policy.httpEquiv = 'Content-Security-Policy'; policy.content = "style-src 'none'";
      const field = box('input', 20, 20, { type: 'password', value: 'secret' });
      document.head.append(policy);
    }`);
    assert.deepEqual(strict(100, 40), cover);

    let shots = 0, change: ((method: string, answer: Record<string, unknown>) => Record<string, unknown>) | undefined;
    page.session = (async (assertCurrent?: () => void) => {
      const inner = await realSession(assertCurrent);
      return { ...inner, send: async (method: string, params: Record<string, unknown> = {}, beforeSend?: () => void) => {
        const answer = await inner.send(method, params, beforeSend);
        if (method === "Page.captureScreenshot") shots += 1;
        return change?.(method, answer) ?? answer;
      } };
    }) as typeof page.session;
    try {
      // A site in a process of its own is a frame whose content the browser does not give: all of it is covered.
      type Tree = { localName?: string; contentDocument?: unknown; children?: Tree[]; shadowRoots?: Tree[] };
      change = (method, answer) => {
        if (method !== "DOM.getDocument") return answer;
        const strip = (node: Tree): Tree => {
          const { contentDocument, ...rest } = node;
          return { ...rest, ...(node.localName !== "iframe" && contentDocument ? { contentDocument } : {}), children: node.children?.map(strip), shadowRoots: node.shadowRoots?.map(strip) };
        };
        return { root: strip(answer.root as Tree) };
      };
      const foreign = await picture(`async ({ box, loaded }) => {
        const closed = document.createElement('div').attachShadow({ mode: 'closed' }); document.body.append(closed.host);
        const frame = box('iframe', 20, 20, { src: ${JSON.stringify(`${foreignOrigin}/secret`)}, css: 'width:200px;height:120px' }, closed);
        await loaded(frame);
      }`);
      assert.deepEqual(foreign(120, 80), cover, "a frame that cannot be read");
      assert.deepEqual(foreign(300, 80), white);

      for (const failing of ["DOM.getDocument", "DOM.getContentQuads", "Page.getLayoutMetrics"]) {
        shots = 0;
        change = method => { if (method === failing) throw new Error("no answer"); return undefined as never; };
        await assert.rejects(surface.observe("screenshot", context, original), { code: "browser.load_failed", text_key: "workbench.browser.error.mask-failed" });
        assert.equal(shots, 0, `${failing} failing leaves no picture`);
      }
      change = (method, answer) => method === "Page.captureScreenshot" ? { data: Buffer.from("not a picture").toString("base64") } : answer;
      await assert.rejects(surface.observe("screenshot", context, original), { code: "browser.load_failed", text_key: "workbench.browser.error.mask-failed" }, "a picture that could not be painted is not shown");
      // P1-12: a screenshot whose PNG dimensions disagree with the CSS viewport (e.g. 0.5x or 2x DPR mismatch) fails closed.
      for (const [label, w, h] of [["0.5x", Math.round(viewport.width / 2), Math.round(viewport.height / 2)], ["2x", viewport.width * 2, viewport.height * 2]] as const) {
        const mismatched = makeSolidPng(w, h).toString("base64");
        change = (method, answer) => method === "Page.captureScreenshot" ? { data: mismatched } : answer;
        await assert.rejects(surface.observe("screenshot", context, original), { code: "browser.load_failed", text_key: "workbench.browser.error.mask-failed" }, `P1-12: ${label} PNG mismatch must fail closed`);
      }
    } finally { page.session = realSession; }
  });
});
