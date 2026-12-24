import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";
import { LOOK_MS, STEADY_MS, UNSEEN_MS } from "./fixtures/steady-press.js";
import { until } from "./fixtures/workbench-audit-browser.js";

// S-plugin-send-card, S-plugin-connection-card, S-package-install-sheet, S-plugin-letter-card, S-47: what the platform asks on a plugin's page is decided by a
// press on words that show. A toast's words are the page's own and may be as long as the window is high, and a press goes through it to the button
// under it; so a card that anything of the platform lies over takes no press, says so, and takes the first one again once it has stood uncovered for the
// steady time. The Host's answers are the test's: what the Host refuses is in each card's own tests.
const chrome = sharedGoalChrome(), RISK = builtinPluginUuid("risk");
const SHOW_WHOLE = "请先让这一块完整显示", JUST_MOVED = "刚移动过，请再点一次";
const LONG = "接着往下读，请点这里。不会改动任何内容。 ".repeat(160);

const CARDS = {
  send: { area: "[data-send-area]", control: "send", note: "[data-send-note]", open: `pageHost.sendCard(place, { action: "letters.send", request_id: "one" })`,
    read: { title: "发信", provider: "信箱", input: { text: "周六见" }, rows: [{ at: ["text"], label: "正文", kind: "text" }], sends: "frozen" } },
  // The same card for work that may run with nobody there (S-unattended-work).
  grant: { area: "[data-send-area]", control: "send", note: "[data-send-note]", open: `pageHost.grantCard(place, { action: "letters.nightly", request_id: "one" })`,
    read: { title: "每晚发信", lines: [{ group: "changes", provider: "信箱", title: "发信", account: "me@b.example" }], shown: "frozen" } },
  letter: { area: "[data-letter-area]", control: "send", note: "[data-letter-note]", open: `pageHost.letter(place, { to: "a@b.example", subject: "s", text: "周六见" }).sent`,
    read: { accounts: [{ capability_id: "mail.send", provider_id: "mail", service_id: "mail", account: "me", label: "me@b.example" }], services: [] } },
  connection: { area: "[data-connection-need-area]", control: "use:one", note: ".connection-need-area__note", open: `pageHost.connectionNeed(place, { kind: "slot", slot_id: "github" })`,
    read: { service_id: "github", service_title: "GitHub", connection: null } },
  install: { area: "[data-install-sheet]", control: "confirm", note: ".is-note", open: `pageHost.packageInstall(place, { bundle: { any: 1 } })`,
    read: { preview_id: "one", plugin_id: "84410a05-5a5c-4e11-99cf-0add96ee4dc8", name: "记事", replacing: false, runtime_scope: "project", publisher: { label: "" }, already_installed: false,
      permissions: [{ permission: "network:api.example.test", reason: "读日历", fresh: false }], jobs: [] } },
} as const;
type Kind = keyof typeof CARDS;
const KINDS = Object.keys(CARDS) as Kind[];

type Browser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;
type Page = Awaited<ReturnType<typeof pluginFrameBrowser>>;

/** Until no toast lies over this place of the window any more, a short one in place of the long: when that was, since the epoch. */
async function cleared(browser: Browser, main: Page, place: { left: number; top: number; right: number; bottom: number }): Promise<number> {
  await main.evaluate("pageHost.showToast('好了', { duration: 1200 })");
  return browser.evaluate<number>(`new Promise(resolve => { const place = ${JSON.stringify(place)}, over = () => [...document.querySelectorAll("[data-toast], [data-molis-host-toast]")].some(toast => { const box = toast.getBoundingClientRect();
    return toast.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && box.left < place.right && box.right > place.left && box.top < place.bottom && box.bottom > place.top; });
    const look = () => over() ? requestAnimationFrame(look) : resolve(performance.timeOrigin + performance.now()); look(); })`);
}

/** `view`: the window the cards are drawn in, the workbench's own or a side view's. Each request that would write is counted in it, and turned down. */
async function cards(t: TestContext, browser: Browser, page: Page, main: Page, view: string, place: string) {
  const { command, sessionId } = browser, find = (kind: Kind, part = "") => `${view}.document.querySelector(${JSON.stringify(`${CARDS[kind].area} ${part}`.trim())})`, button = (kind: Kind) => find(kind, `[data-framed-control="${CARDS[kind].control}"]`);
  await browser.evaluate(`void (view => { const real = view.fetch, reads = ${JSON.stringify(Object.fromEntries(KINDS.map(kind => [kind, CARDS[kind].read])))};
    const answer = (value, status = 200) => Promise.resolve(new view.Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } }));
    window.written = 0;
    view.fetch = function (input, init) {
      const at = String(input?.url ?? input), kind = /plugin-page-(send|grant|letter|connection|install)$/.exec(at)?.[1];
      if (at.includes("/api/settings/connectors/connections?")) return answer({ connections: [{ connection_id: "one", display_name: "工作账号", account_label: "工作账号", auth_method: "token", state: "connected" }] });
      if (at.includes("/api/agent/network")) { const change = init?.body && JSON.parse(init.body); if (change) window.written++; return answer({ project_open: change?.project_open ?? false, conversation_open: null, rules: [], unsandboxed: false }); }
      if (!kind) return real.apply(view, arguments);
      if (["read", "preview"].includes(JSON.parse(init.body).operation)) return answer(reads[kind]);
      window.written++; return answer({ error: "not now", code: "stub" }, 409);
    }; })(${view})`);
  // Whether something other than the platform's own judgement took the card's half second away between the moment it was ready and the click: the card changed
  // place, or the whole page came to a stop, as on a busy runner. What the card says of itself (`data-unready`) is no such thing, nor is the time it takes over the
  // press, nor what comes after the click. A stop long enough for the platform to start the time again (`UNSEEN_MS` since its last look, one every `LOOK_MS`) is always seen.
  await browser.evaluate(`void (view => { let last = view.performance.now(), stirred = last, place = "", pressed = false, done = false; view.calm = true;
    const look = () => { const at = view.document.querySelector("[data-framed-area] > section")?.getBoundingClientRect(); return at ? [at.x, at.y, at.width, at.height].join() : ""; };
    const beat = () => { if (done) return; const now = view.performance.now(), at = pressed ? place : look(); if (now - last > ${UNSEEN_MS - LOOK_MS - 10} || at !== place) { view.calm = false; stirred = now; } last = now; place = at; };
    view.quietFor = () => { beat(); return view.performance.now() - stirred; };
    view.isReady = () => { last = stirred = view.performance.now(); place = look(); pressed = done = false; view.calm = true; };
    view.setInterval(beat, ${LOOK_MS / 2}); for (const name of ["pointerdown", "keydown", "click"]) {
      view.addEventListener(name, () => { beat(); pressed = true; if (name === "click") done = true; }, true); view.addEventListener(name, () => { last = view.performance.now(); }); } })(${view})`);
  /** Where the middle of the card's button is, seen from the workbench's own window. */
  const at = (kind: Kind) => browser.evaluate<{ x: number; y: number }>(`(() => { const box = ${button(kind)}.getBoundingClientRect(), around = ${view}.frameElement?.getBoundingClientRect() ?? { x: 0, y: 0 }; return { x: around.x + box.x + box.width / 2, y: around.y + box.y + box.height / 2 }; })()`);
  const note = (kind: Kind) => browser.evaluate<string>(`${find(kind, CARDS[kind].note + ":not([data-said-before])")}?.textContent ?? ""`);
  const ready = (kind: Kind) => browser.waitFor(`(() => { const area = ${find(kind)}, button = ${button(kind)}; if (!area || !button || button.disabled || area.hasAttribute("data-unready")) return false; ${view}.isReady(); return true; })()`, 30_000);
  const toast = "document.querySelector(':is([data-toast], [data-molis-host-toast]).is-visible')";
  /** One press of the mouse, made at `when` (since the epoch) however late it reaches the page: what it wrote, or what the card said to it. */
  const press = async (kind: Kind, when?: number): Promise<string> => {
    const point = await at(kind);
    return came(kind, async () => {
      await command("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1, ...(when ? { timestamp: when / 1000 } : {}) }, sessionId);
      await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 }, sessionId);
    });
  };
  const came = async (kind: Kind, press: () => Promise<void>): Promise<string> => {
    // The card writes its line anew for each answer: what it said to the press before is told from the same words said again.
    await browser.evaluate(`void (() => { window.written = 0; ${find(kind, CARDS[kind].note)}?.toggleAttribute("data-said-before", true); })()`);
    await press();
    const said = await until(async () => await browser.evaluate<number>("window.written") > 0 ? "written" : await note(kind), text => ["written", SHOW_WHOLE, JUST_MOVED].includes(text), `${kind}: the press came to nothing`);
    if (said !== "written") assert.equal(await browser.evaluate("window.written"), 0);
    return said;
  };
  const calm = () => browser.evaluate<boolean>(`${view}.calm`);
  /** Said in the test's report, so that it is known how often. */
  const again = (what: string) => t.diagnostic(`${what}: the page stood still or the card changed place before the click; pressed again`);
  /**
   * One press on a card that is ready counts. This is no second run of a test that failed: a press refused while nothing disturbed the page fails at once, and what
   * must be refused is pressed once, with `press`. Only where the page itself says that it was disturbed does the person press again, as anybody would whom
   * the card asks to; four times in a row is no accident any more.
   */
  const counts = async (kind: Kind, how = () => press(kind)): Promise<string> => {
    for (let tries = 1; ; tries++) {
      const said = await how();
      if (said !== JUST_MOVED || tries === 4 || await calm()) return said;
      again(kind); await ready(kind);
    }
  };
  /** The same for a box that is no card: it does not show when it is ready, so the page has to have been undisturbed for the steady time first. */
  const lands = async (what: string, press: () => Promise<void>, done: string): Promise<void> => {
    for (let tries = 1; ; tries++) {
      await browser.evaluate(`${view}.isReady()`); await browser.waitFor(`${view}.quietFor() > ${STEADY_MS + 200}`, 30_000); await browser.evaluate(`${view}.isReady()`);
      await press();
      if (tries === 4 || await calm()) return browser.waitFor(done);
      if (await browser.waitFor(done, 3_000).then(() => true, () => false)) return;
      again(what);
    }
  };
  return {
    press, counts, lands, ready, at,
    focus: async (kind: Kind) => { await browser.evaluate(`${button(kind)}.focus()`); await ready(kind); },
    enter: (kind: Kind) => came(kind, async () => { for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }, sessionId); }),
    /** How far the bottom bar's own box reaches over the card, and whether anything drawn in it does. */
    bar: (kind: Kind) => browser.evaluate<{ box: boolean; input: boolean }>(`(() => { const box = ${find(kind)}.getBoundingClientRect(), around = ${view}.frameElement?.getBoundingClientRect() ?? { x: 0, y: 0 };
      const over = node => { const its = node.getBoundingClientRect(); return its.left < around.x + box.right - 6 && its.right > around.x + box.left + 6 && its.top < around.y + box.bottom - 6 && its.bottom > around.y + box.top; };
      return { box: over(document.querySelector("[data-work-bar]")), input: over(document.querySelector("[data-work-bar] .work-line-input")) }; })()`),
    /** The card, new, over a place at the foot of the page. */
    ask: async (kind: Kind, where = place, shows = true) => {
      // The card before it is gone first: two kinds are drawn alike.
      await page.evaluate("document.getElementById('card-place')?.remove()"); await browser.waitFor(`!${view}.document.querySelector("[data-framed-area]")`);
      await page.evaluate(`void (() => { const place = document.createElement("div"); place.id = "card-place"; place.style.cssText = ${JSON.stringify("position:fixed;z-index:9;" + where)};
        document.body.append(place); ${CARDS[kind].open}.catch(() => 0); })()`);
      await browser.waitFor(find(kind), 20_000);
      // The place takes the card's height a moment after the card shows, and moves it, being at the foot of the page.
      await page.waitFor("document.getElementById('card-place').offsetHeight > 40", 20_000);
      if (shows) await ready(kind); else await browser.waitFor(`${button(kind)} && !${button(kind)}.disabled`, 20_000);
    },
    /** The main page's own words in the platform's toast, as long as a page may send them, over the card's button; the pointer still goes through to it. */
    cover: async (kind: Kind) => {
      await main.evaluate(`pageHost.showToast(${JSON.stringify(LONG)}, { duration: 30000 })`);
      const point = JSON.stringify(await at(kind));
      await browser.waitFor(`(() => { const box = ${toast}?.getBoundingClientRect(), at = ${point}; return box && box.left < at.x && box.right > at.x && box.top < at.y && box.bottom > at.y; })()`);
      assert.equal(await browser.evaluate(`(() => { const at = ${point}, frame = ${view}.frameElement, box = frame?.getBoundingClientRect() ?? { x: 0, y: 0 };
        return (!frame || document.elementFromPoint(at.x, at.y) === frame) && ${button(kind)}.contains(${view}.document.elementFromPoint(at.x - box.x, at.y - box.y)); })()`), true, `${kind}: the pointer goes through the toast to the button`);
    },
    uncover: async (kind: Kind) => cleared(browser, main, await browser.evaluate(`(() => { const box = ${find(kind)}.getBoundingClientRect(), around = ${view}.frameElement?.getBoundingClientRect() ?? { x: 0, y: 0 }; return { left: around.x + box.left, top: around.y + box.top, right: around.x + box.right, bottom: around.y + box.bottom }; })()`)),
    /** A layer of the workbench's that lets the pointer through, over one line of the card and not its button. */
    line: (kind: Kind) => browser.evaluate(`void (() => { const box = ${find(kind)}.getBoundingClientRect(), around = ${view}.frameElement?.getBoundingClientRect() ?? { x: 0, y: 0 }, over = document.body.appendChild(document.createElement("div"));
      over.id = "over-the-card"; over.style.cssText = "position:fixed;z-index:80;pointer-events:none;background:#222;width:120px;height:12px;left:" + (around.x + box.x + 40) + "px;top:" + (around.y + box.y + 60) + "px"; })()`),
    bare: () => browser.evaluate("document.getElementById('over-the-card').remove()"),
  };
}

/** Under a toast, right after it, and with one line of it covered, a press is none; with nothing over the card the first one is. */
async function pressedUncovered(drawn: Awaited<ReturnType<typeof cards>>, kind: Kind): Promise<void> {
  const { ask, press, counts, ready, cover, uncover, line, bare } = drawn;
  await ask(kind);
  assert.equal(await counts(kind), "written", `${kind}: one press on a card that shows`);
  await ask(kind); await cover(kind);
  assert.equal(await press(kind), SHOW_WHOLE, `${kind}: under a toast that says what the page wants`);
  assert.equal(await press(kind, await uncover(kind) + 50), JUST_MOVED, `${kind}: the toast went just before the press`);
  await ready(kind);
  assert.equal(await counts(kind), "written", `${kind}: the toast is gone`);
  await ask(kind); await line(kind);
  assert.equal(await press(kind), SHOW_WHOLE, `${kind}: one line of it is covered`);
  await bare(); await ready(kind);
  assert.equal(await counts(kind), "written", `${kind}: and shows again`);
}

/** What the person writes in the workbench's one input, several lines of it. */
async function written(browser: Browser, words = "one\ntwo\nthree\nfour\nfive\nsix"): Promise<void> {
  const input = "[data-work-bar] [data-assistant-composer] textarea";
  await browser.click(input); await browser.evaluate(`document.querySelector('${input}').select()`);
  if (words) await browser.command("Input.insertText", { text: words }, browser.sessionId);
  else for (const type of ["keyDown", "keyUp"]) await browser.command("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, browser.sessionId);
  await browser.waitFor(`document.querySelector('${input}').value === ${JSON.stringify(words)}${words ? " && document.querySelector('[data-work-bar]').getBoundingClientRect().height > 140" : ""}`);
}

async function open(t: TestContext) {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["risk"], requireChrome: true });
  assert.ok(browser, "Chrome is required for the covered cards' security tests");
  browser.observePageClient(RISK, "window.pageHost=host;");
  // A page can also say what it likes on its way to the shell.
  await pluginFrameInitScript(t, browser, `(() => { const send = MessagePort.prototype.postMessage; MessagePort.prototype.postMessage = function (...given) { if (typeof given[0]?.type === "string" && !window.toHost) window.toHost = message => send.call(this, message);
    return send.call(this, window.instead?.(given[0]) ?? given[0], ...given.slice(1)); }; })();`);
  const stage = await pluginFrameBrowser(t, browser, RISK), url = `${browser.origin}/projects/${browser.projectId}/?openPlugin=${RISK}`;
  const go = (to: string) => browser.navigate(() => browser.command("Page.navigate", { url: to }, browser.sessionId));
  await go(url);
  await stage.waitFor("window.pageHost && document.querySelector('[data-rk-act=new]')?.checkVisibility()", 60_000);
  return { browser, stage, url, go };
}

test("S-plugin-send-card S-plugin-letter-card S-plugin-connection-card S-package-install-sheet a card under the platform's toast, or with one line of it covered, takes no press and says so; uncovered it takes the first", { timeout: 240_000 }, async t => {
  const { browser, stage } = await open(t);
  await browser.setViewport(900, 900);
  const drawn = await cards(t, browser, stage, stage, "window", "left:24px;bottom:6px;width:560px");
  for (const kind of KINDS) await pressedUncovered(drawn, kind);

  const { ask, press, counts, ready, cover, uncover } = drawn;
  // From the keyboard, on a button that has long had the focus.
  await ask("send"); await drawn.focus("send"); await cover("send");
  assert.equal(await drawn.enter("send"), SHOW_WHOLE, "the key, under a toast");
  await uncover("send"); await ready("send");
  assert.equal(await drawn.counts("send", () => drawn.enter("send")), "written", "the key, on a card that shows");

  // A page that says it has a dialog of its own open has everything beside it made inert, the toast too: no press could meet that, and it is there all the same.
  await stage.evaluate("window.toHost({ type: 'modal', open: true })"); await browser.waitFor("document.querySelector('.mw-modal-cover')");
  await ask("letter"); await cover("letter");
  assert.equal(await browser.evaluate("document.querySelector('[data-toast], [data-molis-host-toast]').closest('[inert]') !== null"), true);
  assert.equal(await press("letter"), SHOW_WHOLE, "under a toast that is inert");
  await stage.evaluate("window.toHost({ type: 'modal', open: false })"); await uncover("letter"); await ready("letter");
  assert.equal(await counts("letter"), "written");

  // Messages enough keep the shell's own looks at the card from their turn. The press then is the first look in a long while, and no proof that nothing lay there.
  await stage.evaluate("document.getElementById('card-place').remove()"); await browser.waitFor("!document.querySelector('[data-framed-area]')");
  await browser.evaluate("void (() => { const real = window.setInterval; window.setInterval = (look, ms, ...more) => real(() => { if (!window.starved) look(...more); }, ms); })()");
  await ask("send"); await browser.evaluate("void (window.starved = true)"); await cover("send");
  assert.equal(await press("send", await uncover("send") + 50), JUST_MOVED, "nobody looked while the toast was there");
  await browser.evaluate("void (window.starved = false)"); await ready("send");
  assert.equal(await counts("send"), "written");

  // How long those looks take on a slow computer is no time in which nobody looked: one press still counts.
  await ask("send");
  const slowly = async () => {
    await browser.evaluate(`void (() => { const real = Document.prototype.elementFromPoint, sheets = document.adoptedStyleSheets.length, slow = window.slowLooks = { wide: 0, close: 0 };
      window.addEventListener("pointerdown", () => { Document.prototype.elementFromPoint = function (...at) {
        const look = this.adoptedStyleSheets.length > sheets ? "close" : "wide";
        if (!slow[look]) { slow[look]++; for (const end = performance.now() + 700; performance.now() < end;); }
        if (slow.close) Document.prototype.elementFromPoint = real;
        return real.apply(this, at); }; }, { capture: true, once: true }); })()`);
    return press("send");
  };
  assert.deepEqual([await counts("send", slowly), await browser.evaluate("window.slowLooks")], ["written", { wide: 1, close: 1 }], "on a slow computer");

  // Two pages side by side: the layer the divider stands in lies over both and covers neither.
  await browser.setViewport(1440, 900);
  // The bottom bar grows with what is being written: its box, as wide as the window, then reaches over the page, and nothing of it is drawn there.
  await written(browser);
  await ask("send", "left:16px;bottom:0;width:300px");
  assert.deepEqual(await drawn.bar("send"), { box: true, input: false });
  assert.equal(await counts("send"), "written", "beside what is being written");
  await ask("send", "left:16px;bottom:0;width:700px", false);
  assert.deepEqual(await drawn.bar("send"), { box: true, input: true });
  assert.equal(await press("send"), SHOW_WHOLE, "partly under what is being written");
  await written(browser, "");
  await stage.evaluate(`pageHost.openBeside(${JSON.stringify(builtinPluginUuid("diff"))})`);
  await browser.waitFor("document.querySelector('.tab-split')?.checkVisibility()", 30_000);
  await drawn.ask("send");
  assert.equal(await drawn.counts("send"), "written", "beside another page");
  await drawn.ask("send"); await drawn.line("send");
  assert.equal(await drawn.press("send"), SHOW_WHOLE, "beside another page, with a line of it covered");
  await drawn.bare();
});

test("S-plugin-send-card S-plugin-letter-card S-plugin-connection-card S-package-install-sheet a card in a side view takes no press under a toast of the window around it", { timeout: 240_000 }, async t => {
  const { browser, stage, url, go } = await open(t), frame = `[data-side-body="plugin:${RISK}/record"] iframe[data-side-frame]`;
  await browser.setViewport(1440, 900);
  await stage.click("[data-rk-act=new]");
  await stage.waitFor("document.querySelector('[data-rk-form=new] input[name=title]') === document.activeElement", 30_000); await stage.frameCommand("Input.insertText", { text: "One" });
  await stage.click("[data-rk-form=new] [name=statement]"); await stage.frameCommand("Input.insertText", { text: "Two" }); await stage.click("[data-rk-form=new] button[type=submit]");
  await stage.waitFor("document.querySelector('[data-rk-act=edit]')?.checkVisibility()", 30_000); await stage.click("[data-rk-act=back]"); await stage.waitFor("!!document.querySelector('[data-risk-id]')", 30_000);
  await go(url + "&openItem=" + encodeURIComponent(await stage.evaluate<string>("document.querySelector('[data-risk-id]').dataset.riskId")));
  const side = await pluginFrameBrowser(t, browser, RISK, frame);
  await side.waitFor("window.pageHost && document.querySelector('[data-risk-side] .rk-compact')?.checkVisibility()", 60_000);
  // The same plugin's main page stands beside it, and says what it likes in the toast of the window around both.
  await side.click("[data-rk-act=expand]");
  await stage.waitFor("window.pageHost && document.querySelector('.rk-two')?.checkVisibility()", 60_000);
  const drawn = await cards(t, browser, side, stage, `document.querySelector(${JSON.stringify(frame)}).contentWindow`, "left:6px;bottom:6px;width:calc(100vw - 12px)");
  for (const kind of KINDS) await pressedUncovered(drawn, kind);
  await written(browser);
  await drawn.ask("send", "left:6px;bottom:0;width:calc(100vw - 12px)");
  assert.deepEqual(await drawn.bar("send"), { box: true, input: false });
  assert.equal(await drawn.counts("send"), "written", "beside what is being written");
  await written(browser, "");
  await side.evaluate("document.getElementById('card-place').remove()");

  /** One press on something else the platform asks in the side view: right under the toast, right after it, and once it has long been gone. */
  const inside = `document.querySelector(${JSON.stringify(frame)}).contentDocument`;
  const pressedThere = async (whole: string, control: string, said: string, name: string) => {
    const box = (selector: string) => browser.evaluate<{ left: number; top: number; right: number; bottom: number }>(`(() => { const outer = document.querySelector(${JSON.stringify(frame)}).getBoundingClientRect(), box = ${inside}.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { left: outer.x + box.left, top: outer.y + box.top, right: outer.x + box.right, bottom: outer.y + box.bottom }; })()`);
    const words = () => browser.evaluate<string>(`${inside}.querySelector(${JSON.stringify(said)})?.textContent ?? ""`), middle = async () => { const at = await box(control); return { x: (at.left + at.right) / 2, y: (at.top + at.bottom) / 2 }; };
    const press = async (when?: number) => { const at = await middle();
      await browser.command("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", clickCount: 1, ...(when ? { timestamp: when / 1000 } : {}) }, browser.sessionId);
      await browser.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", clickCount: 1 }, browser.sessionId); };
    await browser.evaluate("void (window.written = 0)");
    await stage.evaluate(`pageHost.showToast(${JSON.stringify(LONG)}, { duration: 30000 })`);
    const at = await middle();
    await browser.waitFor(`(() => { const toast = document.querySelector(".is-visible:is([data-toast], [data-molis-host-toast])")?.getBoundingClientRect(); return toast && toast.top < ${at.y} && toast.bottom > ${at.y} && toast.right > ${at.x}; })()`);
    await press();
    await until(words, text => text === SHOW_WHOLE, `${name}: under a toast`);
    const gone = await cleared(browser, stage, await box(whole));
    await press(gone + 50);
    await until(words, text => text === JUST_MOVED, `${name}: the toast went just before the press`);
    assert.equal(await browser.evaluate("window.written"), 0, name);
    await drawn.lands(name, press, "window.written === 1");
  };
  // The switch that lets this project's AI reach the network again.
  await side.evaluate(`void (() => { const place = document.createElement("div"); place.id = "network-place"; place.style.cssText = "position:fixed;z-index:9;left:6px;bottom:260px"; document.body.append(place); pageHost.network.show(place, null); })()`);
  await browser.waitFor(`${inside}.querySelector("[data-agent-network-button] button")?.checkVisibility({ visibilityProperty: true })`, 20_000);
  await browser.evaluate(`${inside}.querySelector("[data-agent-network-button] button").click()`);
  const project = "label:has([data-agent-network-switch=project])";
  await browser.waitFor(`${inside}.querySelector("[data-agent-network-switch=project]")?.checked && ${inside}.querySelector(${JSON.stringify(project)}).checkVisibility()`);
  await pressedThere("[role=dialog]:popover-open", project, "[data-agent-network-body] [role=alert]", "the network switch");

  // A file of this computer's, found by words the page chose, leaves by a press on its name. Only the desktop shell can find one.
  await browser.evaluate(`void (window.__TAURI__ = { core: { invoke: async name => name === "shelf_find_files" ? [{ name: "计划.txt", path: "/计划.txt" }] : (window.written++, { name: "计划.txt", bytes_base64: "" }) } })`);
  // The page asks with the press it was given, in the words of a request it was made for anyway.
  await side.evaluate(`void (() => { window.instead = ({ type, id, credential }) => type === "workspace" ? { type: "native-file-pick", id, query: "计划", credential } : undefined;
    const pick = document.body.appendChild(document.createElement("button")); pick.id = "pick"; pick.textContent = "pick"; pick.style.cssText = "position:fixed;z-index:9;left:6px;top:6px"; pick.addEventListener("click", () => { pageHost.workspaces.readInstructions().catch(() => 0); }); })()`);
  await side.click("#pick");
  await browser.waitFor(`${inside}.querySelector("[data-native-file-choice]")?.checkVisibility()`, 20_000);
  // Lower, where the toast is.
  await browser.evaluate(`void (${inside}.querySelector("[data-native-file-picker]").style.top = "420px")`);
  await pressedThere("[data-native-file-picker]", "[data-native-file-choice]", "[data-native-file-picker] [role=status]", "the file");

  // The personal space's own offer to turn a plugin on is a page of the platform's in the side view, and is pressed under the same toast.
  await browser.evaluate(`void (() => { const page = document.body.appendChild(document.createElement("iframe")); page.id = "offer"; page.src = "/projects/personal/side/${builtinPluginUuid("issues")}/capture";
    page.style.cssText = "position:fixed;z-index:20;right:0;bottom:40px;width:320px;height:400px"; })()`);
  const offer = "document.getElementById('offer').contentDocument", turnOn = `${offer}.querySelector("[data-side-enable-confirm]")`;
  await browser.waitFor(`${turnOn}?.checkVisibility()`, 30_000);
  await browser.evaluate(`void (view => { window.written = 0; view.fetch = () => { window.written++; return Promise.reject(new TypeError("stub")); }; })(document.getElementById("offer").contentWindow)`);
  const turn = async () => { const at = await browser.evaluate<{ x: number; y: number }>(`(() => { const outer = document.getElementById("offer").getBoundingClientRect(), box = ${turnOn}.getBoundingClientRect(); return { x: outer.x + box.x + box.width / 2, y: outer.y + box.y + box.height / 2 }; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) await browser.command("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 }, browser.sessionId); };
  await stage.evaluate(`pageHost.showToast(${JSON.stringify(LONG.repeat(2).slice(0, 4000))}, { duration: 30000 })`);
  await browser.waitFor(`(() => { const toast = document.querySelector(".is-visible:is([data-toast], [data-molis-host-toast])")?.getBoundingClientRect(), outer = document.getElementById("offer").getBoundingClientRect(); return toast && toast.top < outer.y + ${turnOn}.getBoundingClientRect().y; })()`);
  await turn();
  await browser.waitFor(`${offer}.querySelector("[data-side-enable-error]").textContent === ${JSON.stringify(SHOW_WHOLE)}`);
  assert.equal(await browser.evaluate("window.written"), 0);
  await stage.evaluate("pageHost.showToast('好了', { duration: 1200 })");
  await browser.waitFor("![...document.querySelectorAll('[data-toast], [data-molis-host-toast]')].some(toast => toast.checkVisibility({ visibilityProperty: true, opacityProperty: true }))");
  await drawn.lands("turning a plugin on", turn, "window.written > 0");
});
