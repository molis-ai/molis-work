import { pressSideTool } from "./fixtures/workbench-bar.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { tightenServedCss } from "@molis-ai/molis-work-app-local-host";
import { BASELINE_SKIN, renderSkinScope } from "@molis-ai/molis-work-design-system";
import { installedAppearance, installedAppearanceChoices } from "@molis-ai/molis-work-service-appearance";
import { codingLibrary, noEffect } from "./fixtures/coding-sessions.js";
import { assertNumberContrast, assertReadable, luminance } from "./fixtures/skin-contrast.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
import { issueView, ISSUE_FRAME } from "./fixtures/issue-browser.js";
import { deferred } from "./fixtures/home-runtime.js";

const candidate = '[data-look-card="folio"] .mw-look-card__pick';
const proof = "document.querySelector('.mw-look-proof')";
const canvas = `${proof}.querySelector('.mw-look-proof__canvas')`;
const pageSkin = "document.documentElement.dataset.uiSkin";
const shown = "JSON.parse(document.getElementById('ui-environment')?.dataset.selection ?? 'null')?.skin.id";
const toast = "document.querySelector('[data-toast], [data-molis-host-toast]')";
const folio = "folio@1";
const standard = "garden-pottery@1";

test("the shared stylesheet applies each skin's own colors to the page, previews and a separately pinned terminal", async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { chrome });
  if (!b) return;
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/?settings=appearance` }, b.sessionId));
  const skins = installedAppearanceChoices().skins.filter(skin => skin.ref.id !== BASELINE_SKIN.ref.id);
  assert.ok(skins.length > 1);
  for (const { ref } of skins) {
    const resolved = installedAppearance({ skin: ref, font: { policy: "follow-skin" }, mono: null });
    assert.ok(resolved);
    const separate = await tightenServedCss(renderSkinScope(resolved.skin));
    const id = `${ref.id}@${ref.revision}`;
    const mismatches: string[] = await b.evaluate<string[]>(`(async () => {
      const response = await fetch("/assets/ui-skin/folio-1.css");
      if (!response.ok) throw Error("Could not load optional skins");
      const frame = document.body.appendChild(document.createElement("iframe"));
      try {
        const doc = frame.contentDocument, root = doc.documentElement, preview = doc.body;
        const style = doc.head.appendChild(doc.createElement("style"));
        const terminal = preview.appendChild(doc.createElement("div"));
        terminal.dataset.terminalSurface = "";
        const read = css => {
          style.textContent = css;
          const values = {};
          for (const theme of ["light", "dark"]) {
            const opposite = theme === "dark" ? "light" : "dark";
            root.dataset.uiSkin = ${JSON.stringify(id)};
            root.dataset.resolvedTheme = theme;
            root.dataset.terminalTheme = opposite;
            delete preview.dataset.resolvedTheme;
            delete preview.dataset.uiSkin;
            function record(label, element) {
              const computed = frame.contentWindow.getComputedStyle(element);
              for (const name of computed) if (name.startsWith("--") || name === "color-scheme")
                values[theme + " " + label + " " + name] = computed.getPropertyValue(name).trim();
            }
            record("page", root);
            record("terminal", terminal);
            delete root.dataset.uiSkin;
            preview.dataset.uiSkin = ${JSON.stringify(id)};
            record("inherited", preview);
            preview.dataset.resolvedTheme = opposite;
            record("explicit", preview);
          }
          return values;
        };
        const expected = read(${JSON.stringify(separate)}), actual = read(await response.text());
        if (!expected["light page --paper"] || !expected["dark terminal --terminal"]) throw Error("Missing reference skin");
        return Object.keys({ ...expected, ...actual }).filter(key => expected[key] !== actual[key]);
      } finally { frame.remove(); }
    })()`);
    assert.deepEqual(mismatches, [], id);
  }
});

/** The Home's stored appearance row, read beside the running Host (113 ⑩: one row in home.db, last write wins). */
function storedAppearance(home: string): { selection_json: string; updated_at: string } | undefined {
  const db = new DatabaseSync(join(home, "home", "home.db"), { readOnly: true });
  try { return db.prepare("SELECT selection_json, updated_at FROM appearance_selection WHERE id = 1").get() as { selection_json: string; updated_at: string } | undefined; }
  finally { db.close(); }
}

test("the personal plugin enable prompt follows the workbench theme and skin while it stays open", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { chrome });
  if (!b) return;
  const scheme = (value: string) => b.command("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value }, { name: "prefers-reduced-motion", value: "reduce" }],
  }, b.sessionId);
  await b.setViewport(1440, 940);
  await scheme("light");
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/?settings=appearance` }, b.sessionId));
  await b.waitFor(`document.querySelector(${JSON.stringify(candidate)})?.getClientRects().length`);
  await pressSideTool(b, `plugin:${builtinPluginUuid("issues")}/capture`);
  const panel = `document.querySelector(${JSON.stringify(ISSUE_FRAME)})?.contentDocument`;
  await b.waitFor(`${panel}?.querySelector('[data-side-enable-confirm]')?.checkVisibility()`);
  const bg = `getComputedStyle(${panel}.body).backgroundColor`;
  await b.waitFor(`${bg} === 'rgb(247, 241, 231)'`);
  const initial = await b.evaluate(`${panel}.defaultView.performance.timeOrigin`);
  await scheme("dark");
  await b.waitFor(`${bg} === 'rgb(25, 26, 29)'`);
  await b.click(candidate);
  await b.waitFor(`${panel}.documentElement.dataset.uiSkin === ${JSON.stringify(folio)}`);
  assert.equal(await b.evaluate(`${panel}.defaultView.performance.timeOrigin`), initial);
  assert.equal(await b.evaluate(`!!${panel}.querySelector('[data-side-enable-confirm]')`), true);

  // If a panel disappears after the tab opened, the read-only page still opens in the chosen skin.
  await b.command("Page.navigate", { url: `${b.origin}/projects/${b.projectId}/side/nothing/side` }, b.sessionId);
  await b.waitFor("location.pathname.endsWith('/side/nothing/side') && document.querySelector('p[role=status]')?.checkVisibility()");
  assert.equal(await b.evaluate(pageSkin), folio);
  const color = "getComputedStyle(document.body).backgroundColor";
  const night = await b.evaluate<string>(color);
  await scheme("light");
  await b.waitFor(`${color} !== ${JSON.stringify(night)}`);
  assert.ok(luminance(await b.evaluate<string>(color)) > luminance(night));
});

test("FSS-01 FSS-02 FSS-08 FSS-20 FSS-27 FSS-32 a click in real settings puts a look to use at once, the toast undoes it, and the Issues frame follows without reloading", { timeout: 140_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { chrome });
  if (!b) return;
  const issue = await issueView(t, b, "batch-16-appearance");
  const requests: string[] = [];
  await b.command("Network.enable", {}, b.sessionId);
  t.after(b.on("Network.requestWillBeSent", params => {
    const request = params.request as { url: string };
    if (request.url.startsWith(b.origin)) requests.push(new URL(request.url).pathname);
  }));
  await b.setViewport(1440, 940);
  await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: "light" }] }, b.sessionId);
  await issue.go(`/projects/${b.projectId}/?settings=appearance`);
  await b.waitFor(`document.querySelector(${JSON.stringify(candidate)})?.getClientRects().length && typeof molisWorkRestoreAppearance === 'function'`);
  await pressSideTool(b, `plugin:${builtinPluginUuid("issues")}/capture`);
  await issue.composerFocused();
  const originalFrame = await issue.frame.frameId();
  const outer = `document.querySelector(${JSON.stringify(ISSUE_FRAME)})?.contentDocument?.documentElement`;
  // The side view paints its paper behind the transparent plugin frame. Composite the
  // control fill and placeholder on that actual paper, including color(srgb ... / alpha).
  for (const theme of ["dark", "light"]) {
    await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: theme }] }, b.sessionId);
    await issue.until(`d.documentElement.dataset.resolvedTheme === '${theme}'`);
    await b.waitFor(`${outer}?.dataset.resolvedTheme === '${theme}'`);
    const paper: string = await b.evaluate(`getComputedStyle(${outer}.ownerDocument.body).backgroundColor`);
    const colors: [number[], number[]] = await issue.ask(`(() => {
      const field = $('[data-issue-composer] textarea');
      const layers = [];
      for (let el = field; el; el = el.parentElement) layers.unshift(getComputedStyle(el).backgroundColor);
      const canvas = d.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d");
      const paint = color => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); };
      const sample = () => Array.from(ctx.getImageData(0, 0, 1, 1).data);
      paint(${JSON.stringify(paper)});
      layers.forEach(paint);
      const background = sample();
      const placeholder = getComputedStyle(field, "::placeholder");
      ctx.globalAlpha = Number(placeholder.opacity);
      paint(placeholder.color);
      return [sample(), background];
    })()`);
    assert.equal(colors[1][3], 255, `the ${theme} background is fully resolved`);
    assertReadable(colors[0], colors[1]);
  }
  await issue.type("保留这段 Issue 草稿");
  assert.equal(await issue.ask("$('[data-issue-composer] [name=description]').value"), "保留这段 Issue 草稿");
  assert.equal(await b.evaluate(pageSkin), standard);
  assert.equal(await issue.ask("d.documentElement.dataset.uiSkin"), standard);
  assert.equal(requests.filter(path => path.includes("/folio-") && path.endsWith(".woff2")).length, 0, "Soft requests no Folio face");
  assert.equal(storedAppearance(b.homeDirectory), undefined, "an untouched Home stores no choice");

  // One click: the page, the stored row and the Issues frame change; the draft and the frame stay.
  await b.click(candidate);
  await b.waitFor(`${pageSkin} === '${folio}' && ${shown} === 'folio'`);
  assert.equal(JSON.parse(storedAppearance(b.homeDirectory)!.selection_json).skin.id, "folio");
  await b.waitFor(`${outer}?.dataset.uiSkin === '${folio}'`);
  await issue.until(`d.documentElement.dataset.uiSkin === '${folio}'`);
  assert.equal(await issue.frame.frameId(), originalFrame);
  assert.equal(await issue.ask("$('[data-issue-composer] [name=description]').value"), "保留这段 Issue 草稿");
  assert.equal(await b.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--page').trim()"), "#fffdf8");
  assert.equal(await b.evaluate(`getComputedStyle(${proof}.querySelector('.mw-look-proof__canvas')).getPropertyValue('--page').trim()`), "#fffdf8", "the specimen draws the look in use");
  assert.match(await issue.ask<string>("getComputedStyle(d.documentElement).getPropertyValue('--font')"), /Nunito Variable/u);
  assert.ok(requests.some(path => path === "/assets/folio-nunito-latin.woff2"));
  assert.equal(await b.evaluate(`document.querySelector(${JSON.stringify(candidate)}).getAttribute('aria-pressed')`), "true");
  await b.waitFor(`${toast}?.classList.contains('is-visible') && ${toast}.querySelector('span')?.textContent === '已切换为「Folio · Folio 圆润」'
    && ${toast}.querySelector('[data-toast-action]')?.checkVisibility()
    && ${toast}.querySelector('[data-toast-action]').textContent === '撤销'`);
  await issue.shot("02-folio-workbench-and-issues");
  for (const theme of ["light", "dark"]) {
    await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: theme }] }, b.sessionId);
    await b.waitFor(`document.documentElement.dataset.resolvedTheme === '${theme}'`);
    const colors = await b.evaluate<{ ground: string; message: string; undo: string }>(`(() => {
      const host = ${toast};
      return { ground: getComputedStyle(host).backgroundColor, message: getComputedStyle(host.querySelector('span')).color, undo: getComputedStyle(host.querySelector('[data-toast-action]')).color };
    })()`);
    assertReadable(colors.message, colors.ground);
    assertReadable(colors.undo, colors.ground);
    await issue.shot(`workbench-issues-toast-${theme}`);
  }

  // The toast's undo is the same direct write of what was in use before.
  await b.click("[data-toast-action]");
  await b.waitFor(`${pageSkin} === '${standard}' && ${shown} === 'garden-pottery'`);
  await issue.until(`d.documentElement.dataset.uiSkin === '${standard}'`);
  await b.waitFor(`${toast}.querySelector('span')?.textContent === '已撤销' && !${toast}.querySelector('[data-toast-action]')`);
  assert.equal(await issue.frame.frameId(), originalFrame);

  // Restoring the default (the native tray calls the same hook) writes the baseline back.
  await b.click(candidate);
  await b.waitFor(`${pageSkin} === '${folio}'`);
  await b.evaluate("molisWorkRestoreAppearance()");
  await b.waitFor(`${pageSkin} === '${standard}' && ${shown} === 'garden-pottery'`);
  await issue.until(`d.documentElement.dataset.uiSkin === '${standard}'`);

  // A second, independently authorized document writes; the settings page hears the Home and follows.
  await b.click('[data-appearance-font="system-sans"]');
  await b.waitFor("document.documentElement.dataset.uiFont === 'system-sans@1'");
  await b.evaluate(`document.querySelector(${JSON.stringify(ISSUE_FRAME)}).contentWindow.molisWorkRequest('/api/ui/appearance', { body: { choice: { kind: 'selection',
    selection: { skin: { id: 'folio', revision: 1 }, font: { policy: 'follow-skin' }, mono: null } } } })`);
  await b.waitFor(`${pageSkin} === '${folio}' && document.querySelector(${JSON.stringify(candidate)}).getAttribute('aria-pressed') === 'true'
    && document.querySelector('[data-appearance-font="follow"]').getAttribute('aria-pressed') === 'true'`);
  assert.equal(await issue.frame.frameId(), originalFrame);
  assert.equal(await issue.ask("$('[data-issue-composer] [name=description]').value"), "保留这段 Issue 草稿");
});

test("FSS-14 FSS-27 a reply lost after the Home wrote is settled by reading the Home, with nothing to retry", { timeout: 75_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { chrome });
  if (!b) return;
  await b.setViewport(1024, 900);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/settings/appearance" }, b.sessionId));
  await b.waitFor(`typeof molisWorkRestoreAppearance === 'function' && document.querySelector(${JSON.stringify(candidate)})?.getClientRects().length`);
  await b.evaluate(`(() => {
    const original = window.fetch;
    window.appearanceWrites = 0;
    window.fetch = async (input, options) => {
      const url = new URL(input, location.href);
      const response = await original(input, options);
      if (url.pathname === '/api/ui/appearance' && options?.method === 'POST') {
        appearanceWrites += 1;
        await response.text();
        throw new TypeError('reply lost after the Home wrote');
      }
      return response;
    };
  })()`);
  await b.click(candidate);
  await b.waitFor(`${pageSkin} === '${folio}' && document.querySelector('[data-appearance-notice]').hidden`);
  assert.equal(await b.evaluate("appearanceWrites"), 1, "one write, no retry");
  assert.equal(JSON.parse(storedAppearance(b.homeDirectory)!.selection_json).skin.id, "folio");

  await b.evaluate("molisWorkRestoreAppearance()");
  await b.waitFor(`${pageSkin} === '${standard}' && document.querySelector('[data-appearance-notice]').hidden`);
  assert.equal(await b.evaluate("appearanceWrites"), 2, "restore is also acknowledged by the reread");

  // Hold the read after an unsuccessful write. Only the stored choice can establish that the save failed.
  await b.evaluate(`(() => {
    const original = window.fetch;
    const gate = new Promise(resolve => { window.resumeAppearanceRead = resolve; });
    window.failedAppearanceWrites = 0;
    window.checkingAppearance = false;
    window.fetch = async (input, options) => {
      const url = new URL(input, location.href);
      if (url.pathname === '/api/ui/appearance') {
        if (options?.method === 'POST') {
          failedAppearanceWrites++;
          throw new TypeError('the Home did not answer');
        }
        if (failedAppearanceWrites) {
          checkingAppearance = true;
          await gate;
        }
      }
      return original(input, options);
    };
  })()`);
  await b.click(candidate);
  await b.waitFor("checkingAppearance && document.querySelector('[data-appearance-notice]').hidden === false");
  const entry = "document.querySelector('[data-appearance-message]').textContent";
  const checking = await b.evaluate(entry);
  assert.equal(checking, await b.evaluate("globalThis.t.text('workbench.appearance-entry.checking-save')"));
  assert.equal(await b.evaluate("document.querySelector('[data-appearance-read]').hidden"), true);
  await b.evaluate("resumeAppearanceRead()");
  await b.waitFor(`${entry} !== ${JSON.stringify(checking)} && !document.querySelector('[data-appearance-notice]').hidden`);
  assert.equal(await b.evaluate("document.querySelector('[data-appearance-message]').textContent"), "外观未保存，可以再试一次。");
  assert.equal(await b.evaluate("failedAppearanceWrites"), 1, "rereading never submits another write");
  assert.equal(await b.evaluate(pageSkin), standard, "the page keeps what the Home holds");
  assert.equal(JSON.parse(storedAppearance(b.homeDirectory)!.selection_json).skin.id, "garden-pottery");
});

test("FSS-03 FSS-27 FSS-32 a fresh Workbench retries its saved Folio font in place", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { chrome });
  if (!b) return;
  const workbench = `${b.origin}/projects/${b.projectId}/?settings=appearance`;
  const navigate = (url: string) => b.navigate(() => b.command("Page.navigate", { url }, b.sessionId));
  const fontPath = "/assets/folio-nunito-latin.woff2";
  const notice = "document.querySelector('[data-appearance-notice]')";
  const sample = "[data-font-retry-glyphs]";
  await b.setViewport(1440, 900);
  await b.command("DOM.enable", {}, b.sessionId);
  await b.command("CSS.enable", {}, b.sessionId);
  await b.command("Network.enable", {}, b.sessionId);
  // Exercise the cold response in this document even if another document requested the same stylesheet.
  await b.command("Network.setCacheDisabled", { cacheDisabled: true }, b.sessionId);
  await navigate(workbench);
  await b.waitFor("typeof molisWorkRestoreAppearance === 'function'");
  await b.evaluate("molisWorkRequest('/api/ui/locale', { body: { preference: 'en' } })");

  let unavailable = true, retrying = false;
  const writes: string[] = [];
  const listeners = b.server.listeners("request");
  b.server.removeAllListeners("request");
  b.server.on("request", (request, response) => {
    if (retrying && request.method === "POST" && request.url?.startsWith("/api/ui/")) writes.push(request.url);
    if (unavailable && request.url === fontPath) {
      response.writeHead(503, { "cache-control": "no-store" });
      response.end();
      return;
    }
    for (const listener of listeners) listener.call(b.server, request, response);
  });
  const replies: { path: string; status: number }[] = [];
  t.after(b.on("Network.responseReceived", (params) => {
    const response = params.response as { url: string; status: number };
    if (!response.url.startsWith(b.origin + "/")) return;
    const path = new URL(response.url).pathname;
    if (path === "/api/ui/appearance" || path.endsWith(".woff2")) replies.push({ path, status: response.status });
  }));
  const written = await b.evaluate<{ current: { selection: { skin: { id: string } } } }>(`molisWorkRequest('/api/ui/appearance', { body: {
    choice: { kind: 'selection', selection: { skin: { id: 'folio', revision: 1 }, font: { policy: 'follow-skin' }, mono: null } }
  } })`);
  assert.equal(written.current.selection.skin.id, "folio");
  const saved = storedAppearance(b.homeDirectory);
  assert.equal(JSON.parse(saved!.selection_json).skin.id, "folio");

  replies.length = 0;
  await navigate(workbench + "&font-startup=1");
  await b.waitFor(`document.documentElement.lang === 'en' && ${notice}?.hidden === false`);
  assert.equal(await b.evaluate(`${notice}.querySelector('[data-appearance-message]').textContent`),
    "This window couldn’t load the new look and is keeping its current style.");
  assert.ok(replies.some(reply => reply.path === fontPath && reply.status === 503), JSON.stringify(replies));
  assert.equal(await b.evaluate(pageSkin), folio);
  assert.deepEqual(storedAppearance(b.homeDirectory), saved, "a page that cannot load a face does not write");
  await b.evaluate(`(() => {
    const glyphs = document.createElement('span');
    glyphs.setAttribute('data-font-retry-glyphs', '');
    glyphs.style.cssText = 'display:block;font:24px var(--font)';
    glyphs.textContent = 'Readable 2026';
    document.body.append(glyphs);
    window.fontRetryGlyphs = glyphs;
  })()`);
  type GlyphFont = { familyName: string; isCustomFont: boolean; glyphCount: number };
  const actualFonts = async () => {
    await b.evaluate(`(async () => { document.querySelector('${sample}').getBoundingClientRect(); await document.fonts.ready; })()`);
    const { root } = await b.command<{ root: { nodeId: number } }>("DOM.getDocument", {}, b.sessionId);
    const { nodeId } = await b.command<{ nodeId: number }>("DOM.querySelector", { nodeId: root.nodeId, selector: sample }, b.sessionId);
    return (await b.command<{ fonts: GlyphFont[] }>("CSS.getPlatformFontsForNode", { nodeId }, b.sessionId)).fonts;
  };
  const usesNunito = ({ familyName, isCustomFont, glyphCount }: GlyphFont) =>
    isCustomFont && glyphCount > 0 && /Nunito/u.test(familyName);
  const fallback = await actualFonts();
  assert.ok(fallback.some(font => !font.isCustomFont && font.glyphCount > 0) && !fallback.some(usesNunito), JSON.stringify(fallback));

  replies.length = 0;
  unavailable = false;
  retrying = true;
  await b.click("[data-appearance-read]");
  await b.waitFor(`${notice}?.hidden === true`);
  assert.ok(replies.some(reply => reply.path === "/api/ui/appearance" && reply.status === 200), JSON.stringify(replies));
  assert.ok(replies.some(reply => reply.path === fontPath && reply.status === 200), JSON.stringify(replies));
  const recovered = await actualFonts();
  assert.ok(recovered.some(usesNunito), JSON.stringify(recovered));
  assert.equal(await b.evaluate(`window.fontRetryGlyphs === document.querySelector('${sample}')`), true);
  assert.equal(await b.evaluate(pageSkin), folio);
  assert.equal(await b.evaluate("document.documentElement.lang"), "en");
  assert.deepEqual(writes, [], "retrying reads the saved choice without another appearance or language write");
  assert.deepEqual(storedAppearance(b.homeDirectory), saved, "the stored row and its time stay as they were");
  t.diagnostic(JSON.stringify({ fallback, recovered, replies, retryWrites: writes.length }));
  retrying = false;

  await b.evaluate("molisWorkRestoreAppearance()");
  await b.waitFor(`${pageSkin} === '${standard}' && ${shown} === 'garden-pottery'`);
  assert.equal(await b.evaluate("document.documentElement.lang"), "en");
});

test("FSS-28 an old document preparation cannot repaint a newer Home selection", { timeout: 75_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { chrome });
  if (!b) return;
  await b.setViewport(1024, 900);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/settings/appearance" }, b.sessionId));
  await b.waitFor("typeof molisWorkRestoreAppearance === 'function'");
  // What each of the page's own reads of the Home said, in order.
  await b.evaluate(`(() => {
    const original = window.fetch;
    window.appearanceReads = [];
    window.fetch = async (input, options) => {
      const response = await original(input, options);
      if (new URL(input, location.href).pathname === '/api/ui/appearance' && (options?.method ?? 'GET') === 'GET')
        appearanceReads.push((await response.clone().json()).current.selection.skin.id);
      return response;
    };
  })()`);
  const second = await fetch(b.origin + "/settings/appearance");
  const html = await second.text();
  const proof = /<meta name="molis-work-page-session" content="([^"]+)"/u.exec(html)?.[1];
  const cookie = second.headers.getSetCookie().find(value => value.startsWith("molis-work-web-"))?.split(";")[0];
  assert.ok(proof && cookie);

  const requested = deferred(), release = deferred();
  t.after(release.resolve);
  const listeners = b.server.listeners("request");
  b.server.removeAllListeners("request");
  b.server.on("request", (request, response) => {
    const handle = () => { for (const listener of listeners) listener.call(b.server, request, response); };
    if (request.url === "/assets/folio-nunito-latin.woff2") {
      requested.resolve();
      void release.promise.then(handle);
    } else handle();
  });
  const apply = async (choice: unknown) => {
    const response = await fetch(b.origin + "/api/ui/appearance", { method: "POST",
      headers: { cookie, origin: b.origin, "content-type": "application/json", "x-molis-work-page-session": proof, "x-molis-work-idempotency-key": randomUUID() },
      body: JSON.stringify({ choice }),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const request = { skin: { id: "folio", revision: 1 }, font: { policy: "follow-skin" }, mono: null };
  await apply({ kind: "selection", selection: request });
  await requested.promise;
  assert.equal(await b.evaluate(pageSkin), standard, "the earlier font is still loading");
  const readsBefore = await b.evaluate<number>("appearanceReads.length");
  await apply({ kind: "restore" });
  // The page has read the restored baseline while the Folio face is still held.
  await b.waitFor(`appearanceReads.length > ${readsBefore} && appearanceReads.at(-1) === 'garden-pottery'`);
  await b.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  release.resolve();
  await b.evaluate("document.fonts.load('400 1em \"Nunito Variable\"', 'Aa').then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))");
  assert.equal(await b.evaluate(pageSkin), standard);
  assert.equal(await b.evaluate(shown), "garden-pottery");
});

test("FSS-02 FSS-17 FSS-20 skin choices and the expandable specimen fit at three widths in three languages and both themes", { timeout: 150_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { chrome });
  if (!b) return;
  const capture = await issueView(t, b, "batch-16-appearance");
  for (const width of [1440, 1024, 390]) for (const language of ["zh", "en", "ja"]) for (const theme of ["light", "dark"]) {
    await b.setViewport(width, width === 390 ? 844 : 900);
    await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: theme }] }, b.sessionId);
    await capture.go(`/locale?lang=${language}&next=%2Fsettings%2Fappearance`);
    await b.waitFor(`document.querySelector(${JSON.stringify(candidate)})?.getClientRects().length`);
    assert.equal(await b.evaluate("document.documentElement.lang"), language === "zh" ? "zh-CN" : language);
    assert.equal(await b.evaluate("document.documentElement.dataset.resolvedTheme"), theme);
    assert.equal(await b.evaluate(pageSkin), standard);
    assert.equal(await b.evaluate(`${proof}.getClientRects().length > 0`), true, "the specimen is in the page at every width");
    assert.equal(await b.evaluate(`${canvas}.checkVisibility()`), false, "the sample form starts out of sight");
    const tops: number[] = await b.evaluate<number[]>(`[...document.querySelectorAll('[data-look-card] button')].map(button => Math.round(button.getBoundingClientRect().top))`);
    assert.equal(tops.length, 5);
    assert.equal(new Set(tops).size, width === 390 ? 3 : 1, `skin rows at ${width}px in ${language}`);
    assert.equal(await b.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    await capture.shot(`settings-${width}-${language}-${theme}`);

    await b.evaluate(`${proof}.querySelector('summary').focus()`);
    // Native <summary> activation needs the full Enter press, including the carriage return.
    const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
    await b.command("Input.dispatchKeyEvent", { type: "keyDown", ...enter, text: "\r", unmodifiedText: "\r" }, b.sessionId);
    await b.command("Input.dispatchKeyEvent", { type: "keyUp", ...enter }, b.sessionId);
    await b.waitFor(`${canvas}.checkVisibility()`);
    assert.equal(await b.evaluate(`${canvas}.inert`), true);
    assert.equal(await b.evaluate(`getComputedStyle(${canvas}).getPropertyValue('--page').trim()
      === getComputedStyle(document.documentElement).getPropertyValue('--page').trim()`), true, "the specimen draws the look in use");
    const clipped: string[] = await b.evaluate<string[]>(`[...document.querySelectorAll('.appearance-document :is(.mw-settings-section__rows, .mw-toggle, .mw-look-proof__sheet, .mw-look-card__pick)')]
      .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className)`);
    assert.deepEqual(clipped, [], `no controls or sample cut off at ${width}px in ${language} / ${theme}`);
    await b.click(".mw-look-proof > summary");
    await b.waitFor(`!${canvas}.checkVisibility()`);
  }
  assert.equal(storedAppearance(b.homeDirectory), undefined, "viewing samples never saves a choice");
});

test("FSS-20 FSS-35 after switching language the look in use is named in that language", { timeout: 75_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { chrome });
  if (!b) return;
  await b.setViewport(1440, 900);
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/locale?lang=zh&next=%2Fsettings%2Fappearance` }, b.sessionId));
  await b.waitFor(`document.querySelector(${JSON.stringify(candidate)})?.getClientRects().length`);
  await b.click(candidate);
  const title = `${proof}.querySelector('.mw-card__description').textContent`;
  const label = `${proof}.querySelector('.mw-look-proof__canvas').parentElement.getAttribute('aria-label')`;
  await b.waitFor(`${pageSkin} === '${folio}' && ${title}.includes('Folio 圆润')`);
  // Choosing English loads the page again in English; the look the click put to use stays.
  await b.navigate(() => b.click('[data-ui-language="en"]'));
  await b.waitFor(`document.documentElement.lang === 'en' && document.querySelector(${JSON.stringify(candidate)})?.getClientRects().length`);
  assert.equal(await b.evaluate(pageSkin), folio);
  assert.equal(await b.evaluate(title), "In use: Folio · Folio Rounded");
  assert.match(await b.evaluate<string>(label), /Folio Rounded/u);
  const recommendation = "document.querySelector('[data-appearance-recommendation]').textContent";
  assert.match(await b.evaluate<string>(recommendation), /Folio Rounded/u);

  await b.click(".mw-look-proof > summary");
  await b.click('[data-appearance-font="system-sans"]');
  await b.waitFor("document.documentElement.dataset.uiFont === 'system-sans@1'");
  await b.click('[data-appearance-mono="system-menlo"]');
  await b.waitFor("document.documentElement.dataset.uiMono === 'system-menlo@1'");
  assert.equal(await b.evaluate(title), "In use: Folio · System Sans · Menlo");
  assert.match(await b.evaluate<string>(recommendation), /Folio Rounded/u, "the recommendation stays independent of a pinned font");
  await b.click('[data-look-card="warm-atelier"] .mw-look-card__pick');
  await b.waitFor(`${pageSkin} === 'warm-atelier@1'`);
  assert.match(await b.evaluate<string>(recommendation), /System Sans/u);
  assert.deepEqual(await b.evaluate(`[${canvas}.checkVisibility(), ${canvas}.dataset.uiSkin, ${canvas}.dataset.uiFont, ${canvas}.dataset.uiMono]`),
    [true, "warm-atelier@1", "system-sans@1", "system-menlo@1"]);
  const saved = JSON.parse(storedAppearance(b.homeDirectory)!.selection_json);
  assert.deepEqual([saved.font.policy, saved.font.scheme.id, saved.mono.id], ["pinned", "system-sans", "system-menlo"]);
  await b.click(".appearance-document [data-appearance-restore]");
  await b.waitFor(`${pageSkin} === '${standard}' && document.documentElement.dataset.uiMono === 'system-sans@1'`);
  const restored = JSON.parse(storedAppearance(b.homeDirectory)!.selection_json);
  assert.deepEqual([restored.skin.id, restored.font.policy, restored.mono], ["garden-pottery", "follow-skin", null]);
  assert.equal(await b.evaluate(title), "In use: Garden & Pottery · System Sans");
});

test("FSS-17 FSS-68 a trusted language click works during the live Folio fade", { timeout: 50_000 }, async t => {
  const b = await openGoalBrowser(t, "empty", seedBoard, null, undefined, undefined, { chrome });
  assert.ok(b);
  const english = "a[data-ui-language=en]";
  await b.setViewport(1024, 900);
  await b.command("Emulation.setEmulatedMedia", { features: [
    { name: "prefers-reduced-motion", value: "no-preference" }, { name: "prefers-color-scheme", value: "light" },
  ] }, b.sessionId);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/locale?lang=zh&next=%2Fsettings%2Fappearance" }, b.sessionId));
  await b.waitFor(`typeof molisWorkLookFade === 'function' && typeof molisWorkRequest === 'function'
    && document.querySelector('[data-appearance-settings]') && document.querySelector(${JSON.stringify(english)})`);
  assert.deepEqual(await b.evaluate(`[document.documentElement.lang, ${pageSkin}]`), ["zh-CN", standard]);
  await b.evaluate(`(() => {
    const link = document.querySelector(${JSON.stringify(english)});
    link.addEventListener('click', event => {
      const fade = document.getAnimations().find(animation => animation.id === 'mw-look-fade');
      sessionStorage.setItem('lookFadeClick', JSON.stringify({ trusted: event.isTrusted, animation: fade?.playState ?? null, skin: ${pageSkin} }));
    }, { once: true });
    document.documentElement.removeAttribute('data-craft-still');
    link.scrollIntoView({ block: 'center', behavior: 'instant' });
  })()`);
  const body = { choice: { kind: "selection", selection: {
    skin: { id: "folio", revision: 1 }, font: { policy: "pinned", scheme: { id: "system-sans", revision: 1 } }, mono: null,
  } } };
  await b.evaluate(`molisWorkRequest('/api/ui/appearance', { body: ${JSON.stringify(body)} })`);
  await b.waitFor(`${pageSkin} === '${folio}' && ${shown} === 'folio'`);
  // The click lands during the fade and loads the page again in English, keeping the applied look.
  await b.navigate(() => b.click(english));
  await b.waitFor(`document.documentElement.lang === 'en' && document.querySelector(${JSON.stringify(english)})?.getAttribute('aria-current') === 'true'`);
  assert.deepEqual(await b.evaluate("JSON.parse(sessionStorage.getItem('lookFadeClick'))"), { trusted: true, animation: "running", skin: folio });
  assert.deepEqual(await b.evaluate(`[location.pathname, ${pageSkin}, document.documentElement.dataset.uiFont, ${shown}]`),
    ["/settings/appearance", folio, "system-sans@1", "folio"]);
});

test("the project chooser shows a readable count for the tasks it opens", async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { chrome, projectPlugins: ["coding"] });
  if (!b) return;
  assert.ok(b.projectId);
  const library = codingLibrary(b.homeDirectory, b.projectId), at = new Date().toISOString();
  try {
    await library.sessions.create(noEffect, { project_id: b.projectId, session_id: "r1", title: "Prepare invoices", runtime_id: "prologue", at });
    await library.sessions.setState(noEffect, b.projectId, "r1", "running", at);
  } finally { library.close(); }
  await b.setViewport(1800, 990);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/" }, b.sessionId));
  const selector = "[data-side-tool=tasks] [data-background-tasks-count]";
  const count = `document.querySelector('${selector}')`;
  await b.waitFor(`${count}?.checkVisibility() && ${count}.textContent === "1"`);
  for (const theme of ["light", "dark"]) {
    await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: theme }] }, b.sessionId);
    await b.waitFor(`document.documentElement.dataset.resolvedTheme === '${theme}'`);
    const [ink, ground] = await b.evaluate<[string, string]>(`[getComputedStyle(${count}).color, getComputedStyle(${count}).backgroundColor]`);
    assert.ok(ground.startsWith("rgb("), ground);
    assertReadable(ink, ground);
  }
  await assertNumberContrast(b.evaluate, b.origin, selector);
  await b.click("[data-side-tool=tasks]");
  const titles = "[data-background-tasks-list] .background-task-title";
  await b.waitFor(`document.querySelector("${titles}")?.checkVisibility()`);
  assert.deepEqual(await b.evaluate(`[...document.querySelectorAll("${titles}")].map(el => el.textContent)`), ["Prepare invoices"]);
});
