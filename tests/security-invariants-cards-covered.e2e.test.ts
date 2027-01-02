import assert from "node:assert/strict";
import { createServer } from "node:http";
import test, { type TestContext } from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { renderAgentReviewSurface, type AgentReviewRow } from "@molis-ai/molis-work-app-workbench";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { PRESS_ATTEMPTS } from "@molis-ai/molis-work-test-kit/browser";
import { reviewPrimitives, row } from "./fixtures/agent-review-row.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";
import { STEADY_MS } from "./fixtures/steady-press.js";
import { until } from "./fixtures/workbench-audit-browser.js";
import { browserExport } from "./fixtures/workbench-browser-module.js";

installHostUiText();

// S-plugin-send-card, S-plugin-connection-card, S-package-install-sheet, S-plugin-letter-card, S-47: what the platform asks on a plugin's page is decided by a
// press on words that show. A toast's words are the page's own and may be as long as the window is high, and a press goes through it to the button
// under it; so a card that anything of the platform lies over takes no press, says so, and takes the first one again once it has stood uncovered for the
// steady time. The Host's answers are the test's: what the Host refuses is in each card's own tests.
const chrome = sharedGoalChrome(), RISK = builtinPluginUuid("risk");
const SHOW_WHOLE = "请先完整显示此区域。", JUST_MOVED = "位置刚发生变化，请重新点击。";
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
  // One line: what the person took and a round waits for, or a switch of theirs that keeps it from a page (S-surface-browser-round, S-closed-permissions).
  surface: { area: ".surface-card-area", control: "press", note: ".surface-card__refused", open: `pageHost.surfaceCard(place, { session_id: "one", run_id: "two" })`,
    read: { hand_back: "browser" } },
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
async function cards(browser: Browser, page: Page, main: Page, view: string, place: string) {
  const { command, sessionId } = browser, find = (kind: Kind, part = "") => `${view}.document.querySelector(${JSON.stringify(`${CARDS[kind].area} ${part}`.trim())})`, button = (kind: Kind) => find(kind, `[data-framed-control="${CARDS[kind].control}"]`);
  await browser.evaluate(`void (view => { const real = view.fetch, reads = ${JSON.stringify(Object.fromEntries(KINDS.map(kind => [kind, CARDS[kind].read])))};
    const answer = (value, status = 200) => Promise.resolve(new view.Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } }));
    window.written = 0;
    view.fetch = function (input, init) {
      const at = String(input?.url ?? input), kind = /plugin-page-(send|grant|letter|connection|install)$/.exec(at)?.[1];
      if (at.includes("/api/settings/connectors/connections?")) return answer({ connections: [{ connection_id: "one", display_name: "工作账号", account_label: "工作账号", auth_method: "token", state: "connected" }] });
      if (at.includes("/api/agent/network")) { const change = init?.body && JSON.parse(init.body); if (change) window.written++; return answer({ project_open: change?.project_open ?? false, conversation_open: null, rules: [], unsandboxed: false }); }
      if (at.includes("/api/agent/surface?")) { if (!init?.body) return answer(reads.surface); window.written++; return answer({ error: "not now", code: "stub" }, 409); }
      if (!kind) return real.apply(view, arguments);
      if (["read", "preview"].includes(JSON.parse(init.body).operation)) return answer(reads[kind]);
      window.written++; return answer({ error: "not now", code: "stub" }, 409);
    }; })(${view})`);
  /** Where the middle of the card's button is, seen from the workbench's own window. */
  const at = (kind: Kind) => browser.evaluate<{ x: number; y: number }>(`(() => { const box = ${button(kind)}.getBoundingClientRect(), around = ${view}.frameElement?.getBoundingClientRect() ?? { x: 0, y: 0 }; return { x: around.x + box.x + box.width / 2, y: around.y + box.y + box.height / 2 }; })()`);
  const note = (kind: Kind) => browser.evaluate<string>(`${find(kind, CARDS[kind].note)}?.textContent ?? ""`);
  const ready = (kind: Kind) => browser.waitFor(`(() => { const area = ${find(kind)}, button = ${button(kind)}; return area && button && !button.disabled && !area.hasAttribute("data-unready"); })()`, 30_000);
  const toast = "document.querySelector(':is([data-toast], [data-molis-host-toast]).is-visible')";
  type Point = { x: number; y: number };
  type Landing = { point: Point; frameHit: boolean; controlHit: boolean; hovered: boolean; outer: string | null; inner: string | null };
  const landing = (kind: Kind, point: Point) => browser.evaluate<Landing>(`(() => {
    const target = ${button(kind)}, frame = ${view}.frameElement, box = frame?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const { x, y } = ${JSON.stringify(point)};
    const outer = document.elementFromPoint(x, y), inner = target.ownerDocument.elementFromPoint(x - box.left, y - box.top);
    return { point: { x, y }, frameHit: !frame || outer === frame, controlHit: target.contains(inner), hovered: target.matches(":hover"),
      outer: outer?.localName ?? null, inner: inner?.localName ?? null };
  })()`);
  const reachable = (hit: Landing) => hit.frameHit && hit.controlHit;
  const hitAt = async (kind: Kind, point: Point) => reachable(await landing(kind, point));
  // A side card can stand still inside its frame while another surface is still leaving the window.
  // Wait for both hit tests before spending a move. Never wait for a toast to go: it passes the pointer through.
  const aim = async (kind: Kind, measured: Point) => {
    let first: Point | undefined = measured, moved: Point | undefined, moves = 0;
    const hit = await until(async () => {
      const point = first ?? await at(kind);
      first = undefined;
      const before = await landing(kind, point);
      if (!reachable(before) || moves === PRESS_ATTEMPTS) return before;
      // Chromium can coalesce moves to the same coordinates after a new card replaces the last one.
      if (moved?.x === point.x && moved.y === point.y) await command("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x - 1, y: point.y }, sessionId);
      await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...point }, sessionId);
      moved = point;
      moves++;
      return landing(kind, point);
    }, here => moved?.x === here.point.x && moved.y === here.point.y && reachable(here) && here.hovered,
    `${kind}: pointer did not reach the side card before pressing`);
    return hit.point;
  };
  /** One press of the mouse, made at `when` (since the epoch) however late it reaches the page. */
  const dispatch = async (point: Point, when?: number) => {
    try {
      await command("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1, ...(when ? { timestamp: when / 1000 } : {}) }, sessionId);
    } finally {
      await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 }, sessionId);
    }
  };
  const pressAt = (kind: Kind, measured: Point, when?: number) => came(kind, async () => {
    if (view === "window") return dispatch(measured, when);
    // Distinguish a missed press from a card that received the click and gave no answer.
    await browser.evaluate(`void (owner => {
      const events = [], controller = new owner.AbortController();
      window.cardPress = { events, controller };
      for (const type of ["pointerdown", "pointerup", "click"]) owner.addEventListener(type, event => {
        if (event.isTrusted) events.push([type, event.target.closest("[data-framed-control]")?.dataset.framedControl]);
      }, { capture: true, signal: controller.signal });
    })(${view})`);
    try {
      await dispatch(await aim(kind, measured), when);
      const control = CARDS[kind].control;
      assert.deepEqual(await browser.evaluate("window.cardPress.events"), [["pointerdown", control], ["pointerup", control], ["click", control]], `${kind}: one trusted click on the side card control`);
    } finally {
      await browser.evaluate("window.cardPress.controller.abort(); delete window.cardPress");
    }
  });
  const press = async (kind: Kind, when?: number) => pressAt(kind, await at(kind), when);
  const came = async (kind: Kind, press: () => Promise<void>): Promise<string> => {
    await browser.evaluate("void (window.written = 0)");
    const before = await note(kind);
    await press();
    const said = await until(async () => await browser.evaluate<number>("window.written") > 0 ? "written" : await note(kind), text => text === "written" || text !== before && [SHOW_WHOLE, JUST_MOVED].includes(text), `${kind}: the press came to nothing`);
    if (said !== "written") assert.equal(await browser.evaluate("window.written"), 0);
    return said;
  };
  /**
   * What a card says to a press can be a line longer or shorter than what stood there: it takes its new height at once, and the page moves its place after it. A mouse
   * let go in between is let go beside the button, which is no press. Until the card stands in its place again: when that was, on the window's clock.
   */
  const settled = async (kind: Kind): Promise<number> => {
    // The frame that gives it the new height is asked for with the words.
    await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(0))))");
    await until(async () => [await browser.evaluate<number[]>(`(() => { const area = ${find(kind)}.parentElement, frame = area.parentElement.querySelector(":scope > iframe[data-plugin-frame]").getBoundingClientRect(), box = area.getBoundingClientRect(); return [box.x - frame.x, box.y - frame.y, box.width, box.height]; })()`),
      await page.evaluate<number[]>("(() => { const box = document.getElementById('card-place').getBoundingClientRect(); return [box.x, box.y, box.width, box.height]; })()")],
    ([card, asked]) => card!.every((side, index) => Math.abs(side - asked![index]!) < .5), `${kind}: the card does not come to stand in its place`);
    return browser.evaluate<number>("performance.now()");
  };
  return {
    press, pressAt, ready, at, hitAt, settled,
    /** It has stood in its place for longer than the steady time: what is still held against a press is what lies over it, and not that it moved. */
    still: async (kind: Kind) => browser.waitFor(`performance.now() > ${await settled(kind) + STEADY_MS}`),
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
      if (shows) { await ready(kind); await settled(kind); await ready(kind); } else await browser.waitFor(`${button(kind)} && !${button(kind)}.disabled`, 20_000);
    },
    /** The main page's own words in the platform's toast, as long as a page may send them, over the card's button; the pointer still goes through to it. */
    cover: async (kind: Kind) => {
      await main.evaluate(`pageHost.showToast(${JSON.stringify(LONG)}, { duration: 30000 })`);
      const point = await at(kind);
      await browser.waitFor(`(() => { const box = ${toast}?.getBoundingClientRect(), at = ${JSON.stringify(point)}; return box && box.left < at.x && box.right > at.x && box.top < at.y && box.bottom > at.y; })()`);
      assert.equal(await hitAt(kind, point), true, `${kind}: the pointer goes through the toast to the button`);
    },
    uncover: async (kind: Kind) => cleared(browser, main, await browser.evaluate(`(() => { const box = ${find(kind)}.getBoundingClientRect(), around = ${view}.frameElement?.getBoundingClientRect() ?? { x: 0, y: 0 }; return { left: around.x + box.left, top: around.y + box.top, right: around.x + box.right, bottom: around.y + box.bottom }; })()`)),
    /** A layer of the workbench's that lets the pointer through, over one line of the card and not its button; a card of one line has it there. */
    line: (kind: Kind) => browser.evaluate(`void (() => { const box = ${find(kind)}.getBoundingClientRect(), around = ${view}.frameElement?.getBoundingClientRect() ?? { x: 0, y: 0 }, over = document.body.appendChild(document.createElement("div"));
      over.id = "over-the-card"; over.style.cssText = "position:fixed;z-index:80;pointer-events:none;background:#222;width:120px;height:12px;left:" + (around.x + box.x + 40) + "px;top:" + (around.y + box.y + Math.min(60, box.height - 24)) + "px"; })()`),
    bare: () => browser.evaluate("document.getElementById('over-the-card').remove()"),
  };
}

/** Under a toast, right after it, and with one line of it covered, a press is none; with nothing over the card the first one is. */
async function pressedUncovered(drawn: Awaited<ReturnType<typeof cards>>, kind: Kind): Promise<void> {
  const { ask, press, ready, cover, uncover, line, bare, still } = drawn;
  await ask(kind);
  assert.equal(await press(kind), "written", `${kind}: one press on a card that shows`);
  await ask(kind); await cover(kind);
  assert.equal(await press(kind), SHOW_WHOLE, `${kind}: under a toast that says what the page wants`);
  await still(kind);
  assert.equal(await press(kind, await uncover(kind) + 50), JUST_MOVED, `${kind}: the toast went just before the press`);
  await ready(kind);
  assert.equal(await press(kind), "written", `${kind}: the toast is gone`);
  await ask(kind); await line(kind);
  assert.equal(await press(kind), SHOW_WHOLE, `${kind}: one line of it is covered`);
  await bare(); await ready(kind);
  assert.equal(await press(kind), "written", `${kind}: and shows again`);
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
  const drawn = await cards(browser, stage, stage, "window", "left:24px;bottom:6px;width:560px");
  for (const kind of KINDS) await pressedUncovered(drawn, kind);

  const { ask, press, ready, cover, uncover } = drawn;
  // From the keyboard, on a button that has long had the focus.
  await ask("send"); await drawn.focus("send"); await cover("send");
  assert.equal(await drawn.enter("send"), SHOW_WHOLE, "the key, under a toast");
  await uncover("send"); await ready("send");
  assert.equal(await drawn.enter("send"), "written", "the key, on a card that shows");

  // A page that says it has a dialog of its own open has everything beside it made inert, the toast too: no press could meet that, and it is there all the same.
  await stage.evaluate("window.toHost({ type: 'modal', open: true })"); await browser.waitFor("document.querySelector('.mw-modal-cover')");
  await ask("letter"); await cover("letter");
  assert.equal(await browser.evaluate("document.querySelector('[data-toast], [data-molis-host-toast]').closest('[inert]') !== null"), true);
  assert.equal(await press("letter"), SHOW_WHOLE, "under a toast that is inert");
  await stage.evaluate("window.toHost({ type: 'modal', open: false })"); await uncover("letter"); await ready("letter");
  assert.equal(await press("letter"), "written");

  // Messages enough keep the shell's own looks at the card from their turn. The press then is the first look in a long while, and no proof that nothing lay there.
  await stage.evaluate("document.getElementById('card-place').remove()"); await browser.waitFor("!document.querySelector('[data-framed-area]')");
  await browser.evaluate("void (() => { const real = window.setInterval; window.setInterval = (look, ms, ...more) => real(() => { if (!window.starved) look(...more); }, ms); })()");
  await ask("send"); await browser.evaluate("void (window.starved = true)"); await cover("send");
  assert.equal(await press("send", await uncover("send") + 50), JUST_MOVED, "nobody looked while the toast was there");
  await browser.evaluate("void (window.starved = false)"); await ready("send");
  assert.equal(await press("send"), "written");

  // A card slides in as it comes up. On a busy computer everything that is said about its place has come before the frame that draws it, and nothing after: what it
  // measured on its way in is not where it stands, and the first press must not find that out.
  await stage.evaluate("document.getElementById('card-place').remove()"); await browser.waitFor("!document.querySelector('[data-framed-area]')");
  await browser.evaluate("void (() => { const real = window.realFrame = window.requestAnimationFrame; window.requestAnimationFrame = done => document.querySelector('[data-framed-area]') ? real(done) : real(() => setTimeout(() => real(done), 200)); })()");
  await ask("letter");
  await browser.evaluate("void (window.requestAnimationFrame = window.realFrame)");
  assert.equal(await press("letter"), "written", "the first press on a card that came in late");

  // A frame can be longer in coming than the steady time. Before the one that draws them nobody has the words before them, and the card has a height that is not its own and
  // no room for them: it is not ready, and once it says so the first press is one.
  await browser.evaluate("void (window.requestAnimationFrame = done => window.realFrame(() => setTimeout(() => window.realFrame(done), 700)))");
  for (const kind of ["send", "grant", "letter"] as const) {
    await ask(kind, "left:24px;bottom:6px;width:300px", false); await ready(kind);
    assert.equal(await press(kind), "written", `${kind}: the first press on a card whose frames are slow`);
  }
  await browser.evaluate("void (window.requestAnimationFrame = window.realFrame)");

  // On its way in its lower edge is cut off, and nothing lies over it: the card says that it moves, not that it does not show whole.
  await browser.evaluate("void (() => { const held = new CSSStyleSheet(); held.replaceSync('[data-framed-area] * { animation-play-state: paused !important }'); document.adoptedStyleSheets.push(held); })()");
  await ask("letter", "left:24px;top:24px;width:560px", false);
  await drawn.line("letter");
  assert.equal(await press("letter"), SHOW_WHOLE, "a card that is still coming in, with a line of it covered");
  await drawn.settled("letter"); await drawn.bare();
  assert.equal(await press("letter"), JUST_MOVED, "a press on a card that is still coming in");
  await browser.evaluate("void document.adoptedStyleSheets.pop()"); await ready("letter");
  assert.equal(await press("letter"), "written");

  // How long those looks take on a slow computer is no time in which nobody looked: one press still counts.
  await ask("send");
  await browser.evaluate(`void (() => { const real = Document.prototype.elementFromPoint, sheets = document.adoptedStyleSheets.length, slow = window.slowLooks = { wide: 0, close: 0 };
    window.addEventListener("pointerdown", () => { Document.prototype.elementFromPoint = function (...at) {
      const look = this.adoptedStyleSheets.length > sheets ? "close" : "wide";
      if (!slow[look]) { slow[look]++; for (const end = performance.now() + 700; performance.now() < end;); }
      if (slow.close) Document.prototype.elementFromPoint = real;
      return real.apply(this, at); }; }, { capture: true, once: true }); })()`);
  assert.deepEqual([await press("send"), await browser.evaluate("window.slowLooks")], ["written", { wide: 1, close: 1 }], "on a slow computer");

  // Two pages side by side: the layer the divider stands in lies over both and covers neither.
  await browser.setViewport(1440, 900);
  // The bottom bar grows with what is being written: its box, as wide as the window, then reaches over the page, and nothing of it is drawn there.
  await written(browser);
  await ask("send", "left:16px;bottom:0;width:300px");
  assert.deepEqual(await drawn.bar("send"), { box: true, input: false });
  assert.equal(await press("send"), "written", "beside what is being written");
  await ask("send", "left:16px;bottom:0;width:700px", false);
  assert.deepEqual(await drawn.bar("send"), { box: true, input: true });
  assert.equal(await press("send"), SHOW_WHOLE, "partly under what is being written");
  await written(browser, "");
  await stage.evaluate(`pageHost.openBeside(${JSON.stringify(builtinPluginUuid("diff"))})`);
  await browser.waitFor("document.querySelector('.tab-split')?.checkVisibility()", 30_000);
  await drawn.ask("send");
  assert.equal(await drawn.press("send"), "written", "beside another page");
  await drawn.ask("send"); await drawn.line("send");
  assert.equal(await drawn.press("send"), SHOW_WHOLE, "beside another page, with a line of it covered");
  await drawn.bare();
});

// The page's own dictionary has the shared words and the plugin's, none of the workbench's: a card's name comes with the card.
test("the place a page keeps for a card of the platform's is read out by that card's name, in the person's language", { timeout: 240_000 }, async t => {
  const { browser, stage, url, go } = await open(t), held = { check_id: "one", display_name: "类型检查", command: "pnpm typecheck" };
  await browser.setViewport(900, 900);
  const places = {
    send: [CARDS.send, "workbench.send-card.place"], grant: [CARDS.grant, "workbench.grant-card.place"], letter: [CARDS.letter, "workbench.letter-card.place"],
    surface: [CARDS.surface, "workbench.surface-card.place"],
    checks: [{ open: `pageHost.checksCard(place, { session_id: "one", run_id: "two" })`, read: { folders: [], folder: { workspace_id: "one" }, checks: [], sandboxed: true, round: { held } } }, "workbench.checks.place"],
    connection: [CARDS.connection, "common.connection-need.name-needs-be-connected-here-connection-card-page", { name: "GitHub" }],
    install: [CARDS.install, "common.package-install.install-confirmation-is-on-the-page"],
  } as const;
  for (const lang of ["zh", "en", "ja"]) {
    await go(`${browser.origin}/locale?lang=${lang}&next=${encodeURIComponent(url.slice(browser.origin.length))}`);
    await stage.waitFor(`window.pageHost && document.documentElement.dataset.uiLanguageTag === "${lang}" && document.querySelector('[data-rk-act=new]')?.checkVisibility()`, 60_000);
    await cards(browser, stage, stage, "window", "");
    await browser.evaluate(`void (() => { const real = window.fetch; window.fetch = function (input) { return String(input?.url ?? input).includes("/api/agent/checks?")
      ? Promise.resolve(new Response(${JSON.stringify(JSON.stringify(places.checks[0].read))}, { headers: { "content-type": "application/json" } })) : real.apply(this, arguments); }; })()`);
    const words = pageTextForPacks(lang, [shippedPagePack("workbench", lang)]);
    for (const [kind, [card, key, args]] of Object.entries(places)) {
      await stage.evaluate(`void (() => { document.getElementById("card-place")?.remove(); const place = document.createElement("div"); place.id = "card-place"; place.style.cssText = "position:fixed;z-index:9;left:24px;bottom:6px;width:560px";
        document.body.append(place); ${card.open}.catch(() => 0); })()`);
      await stage.waitFor("document.getElementById('card-place').hasAttribute('aria-label')", 20_000);
      assert.deepEqual(await stage.evaluate("['role', 'aria-label'].map(name => document.getElementById('card-place').getAttribute(name))"), ["note", words(key, args)], `${kind}, ${lang}`);
    }
  }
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
  const drawn = await cards(browser, side, stage, `document.querySelector(${JSON.stringify(frame)}).contentWindow`, "left:6px;bottom:6px;width:calc(100vw - 12px)");
  for (const kind of KINDS) await pressedUncovered(drawn, kind);
  // Move the side card after measuring it. The old point is now outside the button. The first actual
  // press must reach the new position and make exactly one request, without a second click.
  await drawn.ask("send");
  const stale = await drawn.at("send");
  await side.evaluate("document.getElementById('card-place').style.bottom = '106px'");
  await drawn.settled("send"); await drawn.ready("send");
  assert.equal(await drawn.hitAt("send", stale), false, "the old point no longer hits the send button");
  assert.equal(await drawn.pressAt("send", stale), "written");
  assert.equal(await browser.evaluate("window.written"), 1, "one request at the new position");

  // Hold the pointer in the outer window while the inner button stands still. A press made then
  // must still be too early when delivered after the covering surface leaves.
  await drawn.ask("send");
  const blocked = await drawn.at("send");
  await browser.evaluate(`void (() => {
    const layer = document.body.appendChild(document.createElement("div"));
    layer.id = "leaving-surface"; layer.style.cssText = "position:fixed;inset:0;z-index:1000;background:#222";
    window.earlyPress = false;
    layer.addEventListener("pointerdown", () => { window.earlyPress = true; });
  })()`);
  assert.equal(await drawn.hitAt("send", blocked), false, "the window still covers the settled button");
  await browser.waitFor(`document.querySelector(${JSON.stringify(frame)}).contentDocument.querySelector("[data-send-area][data-unready]")`);
  const early = await browser.evaluate<number>(`(() => {
    const layer = document.getElementById("leaving-surface");
    let frames = ${PRESS_ATTEMPTS * 2 + 2};
    const leave = () => --frames ? requestAnimationFrame(leave) : layer.remove();
    requestAnimationFrame(leave);
    return performance.timeOrigin + performance.now();
  })()`);
  assert.equal(await drawn.pressAt("send", blocked, early), JUST_MOVED, "delivery must preserve the original press time");
  assert.equal(await browser.evaluate("window.earlyPress"), false, "no press on the departing surface");
  await drawn.ready("send");
  assert.equal(await drawn.press("send"), "written");
  assert.equal(await browser.evaluate("window.written"), 1, "one request only after a fresh press");
  await written(browser);
  await drawn.ask("send", "left:6px;bottom:0;width:calc(100vw - 12px)");
  assert.deepEqual(await drawn.bar("send"), { box: true, input: false });
  assert.equal(await drawn.press("send"), "written", "beside what is being written");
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
    await browser.waitFor(`performance.timeOrigin + performance.now() > ${gone} + 700`);
    await press();
    await browser.waitFor("window.written === 1");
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
  // The page also asks for things nobody pressed for (its sign-in check, whenever that comes), and those go through. Turning the plugin on reads what the space has and
  // then writes: either one is a press that got through, and only the write, which is turned down, is one that did its work.
  await browser.evaluate(`void (view => { const real = view.fetch; window.asked = [];
    view.fetch = function (input, init) {
      const path = new URL(input?.url ?? input, view.location.href).pathname;
      if (path === "/api/settings/project-plugins") { window.asked.push("read"); return Promise.resolve(new view.Response(JSON.stringify({ projects: [] }), { headers: { "content-type": "application/json" } })); }
      if (path !== "/api/settings/projects/personal/plugins") return real.apply(view, arguments);
      window.asked.push(JSON.parse(init.body).plugin_id); return Promise.reject(new TypeError("stub"));
    }; })(document.getElementById("offer").contentWindow)`);
  const turn = async () => { const at = await browser.evaluate<{ x: number; y: number }>(`(() => { const outer = document.getElementById("offer").getBoundingClientRect(), box = ${turnOn}.getBoundingClientRect(); return { x: outer.x + box.x + box.width / 2, y: outer.y + box.y + box.height / 2 }; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) await browser.command("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 }, browser.sessionId); };
  await stage.evaluate(`pageHost.showToast(${JSON.stringify(LONG.repeat(2).slice(0, 4000))}, { duration: 30000 })`);
  await browser.waitFor(`(() => { const toast = document.querySelector(".is-visible:is([data-toast], [data-molis-host-toast])")?.getBoundingClientRect(), outer = document.getElementById("offer").getBoundingClientRect(); return toast && toast.top < outer.y + ${turnOn}.getBoundingClientRect().y; })()`);
  await turn();
  await browser.waitFor(`${offer}.querySelector("[data-side-enable-error]").textContent === ${JSON.stringify(SHOW_WHOLE)}`);
  assert.deepEqual(await browser.evaluate("window.asked"), []);
  await stage.evaluate("pageHost.showToast('好了', { duration: 1200 })");
  await browser.waitFor("![...document.querySelectorAll('[data-toast], [data-molis-host-toast]')].some(toast => toast.checkVisibility({ visibilityProperty: true, opacityProperty: true }))");
  await turn();
  await browser.waitFor(`window.asked.includes(${JSON.stringify(builtinPluginUuid("issues"))})`);
});

test("S-closed-permissions what a new version asks for besides is agreed to over the plugin's page by a press on words that stand uncovered, and by nothing else", { timeout: 240_000 }, async t => {
  const { browser } = await open(t), notice = `[data-version-notice="${RISK}"]`, agree = `${notice} [data-open-permission]`, permission = "network:api.example.test", target = { install_id: "one", installation_generation: "two", manifest_digest: "three" };
  await browser.setViewport(900, 900);
  // The shell's own part, over the real page; what the Host would answer is the test's, and what it refuses is in `security-invariants-closed-permissions.test.ts`.
  const came = await browser.evaluate<number>(`(async () => {
    const real = window.fetch, answer = value => new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
    window.agreed = []; window.drawnAgain = 0;
    window.fetch = async function (input, init) {
      const { pathname } = new URL(input?.url ?? input, location.href);
      if (pathname.endsWith("/api/plugin-trust/overview")) return answer({ plugins: [${JSON.stringify({ plugin_id: RISK, name: "风险", permissions: [], uninstall_target: target, unagreed_permissions: [permission] })}] });
      if (pathname.endsWith("/api/plugin-trust/installed/earlier")) return answer({ spaces: [], held: [], clears: false });
      if (pathname.endsWith("/api/plugin-trust/installed/permissions")) { window.agreed.push(JSON.parse(init.body)); return answer({ permissions: [], agreed: ${JSON.stringify([permission])} }); }
      return real.apply(this, arguments);
    };
    const { versionNotice } = await import("/assets/molis-work-settings-version.js");
    await versionNotice({ root: document.querySelector('[data-work-surface="${RISK}"]'), plugin_id: ${JSON.stringify(RISK)}, project_id: "here", route: path => "/projects/here" + path, again() { window.drawnAgain++; }, signal: new AbortController().signal });
    return performance.timeOrigin + performance.now();
  })()`);
  const said = () => browser.evaluate<string>(`document.querySelector('${notice} [role=alert]')?.textContent ?? ""`), steady = () => browser.waitFor(`document.querySelector('${notice}')?.hasAttribute("data-cover-settled")`, 20_000);
  const press = async (when?: number) => {
    const at = await browser.evaluate<{ x: number; y: number }>(`(() => { const box = document.querySelector('${agree}').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
    await browser.command("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", clickCount: 1, ...(when ? { timestamp: when / 1000 } : {}) }, browser.sessionId);
    await browser.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", clickCount: 1 }, browser.sessionId);
  };
  // Made right after it came up, however often and late it reaches the page.
  await until(async () => { await press(came + 50); return said(); }, text => text === JUST_MOVED, "it came up right before the press");
  await steady();
  await browser.evaluate(`void (() => { const box = document.querySelector('${notice} p').getBoundingClientRect(), over = document.body.appendChild(document.createElement("div")); over.id = "over-the-notice";
    over.style.cssText = "position:fixed;z-index:80;pointer-events:none;background:#222;width:160px;height:12px;left:" + (box.x + 4) + "px;top:" + (box.y + 2) + "px"; })()`);
  await press();
  await until(said, text => text === SHOW_WHOLE, "what it says of the plugin is covered");
  await browser.evaluate("document.getElementById('over-the-notice').remove()"); await steady();
  await browser.evaluate(`document.querySelector('${agree}').click()`);
  await until(said, text => text === JUST_MOVED, "a script's click is nobody's press");
  assert.deepEqual(await browser.evaluate("window.agreed"), []);
  await steady();
  await press();
  await browser.waitFor(`!document.querySelector('${notice}')`, 20_000);
  assert.deepEqual(await browser.evaluate("[window.agreed, window.drawnAgain]"), [[{ plugin_id: RISK, target, agree: [permission] }], 1]);
});

test("P2-10a S-47 multi-card deck steady-time guard checks the visible card and summary sheet when a deck slides", async t => {
  const browser = await chrome.harness();
  assert.ok(browser, "Chrome is required for the deck steady-time security test");
  const context = await browser.context();
  t.after(() => context.close());
  const page = await context.page();
  const site = createServer((_request, response) => response.end("<!doctype html><body></body>"));
  t.after(() => { site.closeAllConnections(); site.close(); });
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  await page.command("Page.enable");
  await page.command("Page.navigate", { url: `http://127.0.0.1:${(site.address() as { port: number }).port}/` });
  await page.wait("location.hostname === '127.0.0.1' && document.readyState === 'complete'");

  const cmd = (arg: string) => ({ kind: "command" as const, command: "echo", args: [arg], cwd: ".", timeout_ms: 30_000, escalate: false });
  const makeRow = (review_id: string, run_id: string, arg: string, at: string): AgentReviewRow => {
    const item = row();
    const document = cmd(arg);
    return {
      ...item,
      request: { ...item.request, review_id, reference: { ...item.request.reference, id: review_id }, run: { run_id, session_id: "s-1" }, kind: document.kind, document, requested_at: at },
    } as AgentReviewRow;
  };
  const baseRows = [
    makeRow("c1", "run-a", "one", "2026-12-15T01:00:00Z"),
    makeRow("c2", "run-a", "two", "2026-12-15T01:00:01Z"),
    makeRow("c3", "run-a", "three", "2026-12-15T01:00:02Z"),
  ];
  const htmlInitial = runWithLocale("zh", () => renderAgentReviewSurface({ primitives: reviewPrimitives, rows: baseRows }));
  const htmlShift1 = runWithLocale("zh", () => renderAgentReviewSurface({
    primitives: reviewPrimitives,
    rows: [makeRow("banner-1", "run-top-1", "top1", "2026-12-15T01:00:05Z"), ...baseRows],
  }));
  const htmlShift2 = runWithLocale("zh", () => renderAgentReviewSurface({
    primitives: reviewPrimitives,
    rows: [
      makeRow("banner-2", "run-top-2", "top2", "2026-12-15T01:00:06Z"),
      makeRow("banner-1", "run-top-1", "top1", "2026-12-15T01:00:05Z"),
      ...baseRows,
    ],
  }));
  const htmlShift3 = runWithLocale("zh", () => renderAgentReviewSurface({
    primitives: reviewPrimitives,
    rows: [
      makeRow("banner-3", "run-top-3", "top3", "2026-12-15T01:00:07Z"),
      makeRow("banner-2", "run-top-2", "top2", "2026-12-15T01:00:06Z"),
      makeRow("banner-1", "run-top-1", "top1", "2026-12-15T01:00:05Z"),
      ...baseRows,
    ],
  }));

  await page.evaluate(`(async () => {
    const style = document.head.appendChild(document.createElement("style"));
    style.textContent = "[hidden] { display: none !important } .agent-review-deck { margin-bottom: 24px }";
    globalThis.t = { text: (key, args) => key + JSON.stringify(args ?? {}) };
    window.replyHtml = ${JSON.stringify(htmlInitial)};
    window.submitted = 0;
    globalThis.molisWorkRequest = async (_path, options) => {
      if (options?.body) {
        window.submitted++;
        const items = options.body.items ?? [options.body];
        return { results: items.map(item => ({ review_id: item.review_id, receipt: { review_id: item.review_id, status: "approved" } })) };
      }
      return { html: window.replyHtml, reviews: [1, 2, 3, 4, 5], omitted: 0 };
    };
    molisWorkRequest.show = (node, error) => { node.textContent = error.message; };
    const lifetime = { alive: true, visible: true, listen: (node, name, fn) => node.addEventListener(name, fn), own() {}, assertCurrent() {}, signal: new AbortController().signal };
    const show = ${browserExport("agent-review/entry", "agentReviews")}({
      mountPluginClient: () => lifetime, route: path => path, headers: () => ({}),
      confirm: async () => true, pressAnswers: true, onDecision() {},
    });
    const root = document.body.appendChild(document.createElement("div"));
    window.refreshReviews = async (nextHtml) => {
      if (nextHtml !== undefined) window.replyHtml = nextHtml;
      await show(root, [], "s-1", null, {}, { lifetime, signal: lifetime.signal });
      return { now: performance.now(), origin: performance.timeOrigin };
    };
    await window.refreshReviews();
  })()`);

  const pressAt = async (selector: string, whenEpochMs?: number) => {
    const point = await page.evaluate<{ x: number; y: number }>(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      el.scrollIntoView({ block: "center", behavior: "instant" });
      const box = el.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    const ts = whenEpochMs === undefined ? {} : { timestamp: whenEpochMs / 1000 };
    await page.command("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1, ...ts });
    await page.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1, ...ts });
  };

  // Advance deck run-a to card 2 so card 1 is [hidden] and card 2 is visible.
  await page.click('[data-agent-review-deck="run-a"] [data-agent-review-item="c1"] [data-deck-choice="approve"]');
  await page.wait('document.querySelector(\'[data-agent-review-deck="run-a"] [data-agent-review-item="c1"]\').hidden === true && document.querySelector(\'[data-agent-review-deck="run-a"] [data-agent-review-item="c2"]\').hidden === false');

  // Slide deck run-a down by inserting banner-1 above it: only visible card c2 (not hidden c1) is recorded in slid.ids.
  const shift1 = await page.evaluate<{ now: number; origin: number }>(`window.refreshReviews(${JSON.stringify(htmlShift1)})`);
  const laterSel = '[data-agent-review-deck="run-a"] [data-deck-choice="later"]';
  // Footer button is outside ROW; previously deck.querySelector(ROW) picked hidden c1 and bypassed the steady guard.
  await pressAt(laterSel, shift1.origin + shift1.now + 50);
  assert.equal(
    await page.evaluate<boolean>('document.querySelector(\'[data-agent-review-deck="run-a"] [data-agent-review-item="c2"]\').hidden === false'),
    true,
    "early click on deck footer while visible card c2 slid must be ignored and stay on c2",
  );
  await page.wait(`performance.now() >= ${shift1.now + STEADY_MS + 20}`);
  await page.click(laterSel);
  await page.wait('document.querySelector(\'[data-agent-review-deck="run-a"] [data-agent-review-item="c2"]\').hidden === true && document.querySelector(\'[data-agent-review-deck="run-a"] [data-agent-review-item="c3"]\').hidden === false');

  // Slide deck while on c3 (only c3 is recorded in slid.ids), then advance via keyboard to summary where all cards are [hidden].
  const shift2 = await page.evaluate<{ now: number; origin: number }>(`window.refreshReviews(${JSON.stringify(htmlShift2)})`);
  await page.evaluate('document.querySelector(\'[data-agent-review-deck="run-a"] [data-agent-review-item="c3"]\').focus()');
  await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "1", code: "Digit1", text: "1" });
  await page.command("Input.dispatchKeyEvent", { type: "keyUp", key: "1", code: "Digit1" });
  const submitSel = '[data-agent-review-deck="run-a"] [data-deck-submit]';
  await page.wait(`document.querySelector('[data-agent-review-deck="run-a"] [data-deck-summary]').hidden === false && !document.querySelector(${JSON.stringify(submitSel)}).disabled`);
  await pressAt(submitSel, shift2.origin + shift2.now + 50);
  assert.equal(await page.evaluate<number>("window.submitted"), 0, "early click on summary submit after a card in the deck slid must be ignored");

  // Wait for steady, then slide deck again while ALREADY on the summary sheet (summary itself slides while all cards stay [hidden]).
  await page.wait(`performance.now() >= ${shift2.now + STEADY_MS + 20}`);
  const shift3 = await page.evaluate<{ now: number; origin: number }>(`window.refreshReviews(${JSON.stringify(htmlShift3)})`);
  await pressAt(submitSel, shift3.origin + shift3.now + 50);
  assert.equal(await page.evaluate<number>("window.submitted"), 0, "early click on summary submit after summary sheet slid must be ignored");
  await page.wait(`performance.now() >= ${shift3.now + STEADY_MS + 20}`);
  await page.click(submitSel);
  await page.wait("window.submitted === 1");
});
