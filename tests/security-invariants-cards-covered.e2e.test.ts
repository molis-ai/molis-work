import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { until } from "./fixtures/workbench-audit-browser.js";

// S-plugin-send-card, S-plugin-connection-card, S-package-install-sheet, S-plugin-letter-card: what the platform asks on a plugin's page is decided by a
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

/** `view`: the window the cards are drawn in, the workbench's own or a side view's. Each request that would write is counted in it, and turned down. */
async function cards(browser: Browser, page: Page, main: Page, view: string, place: string) {
  const { command, sessionId } = browser, find = (kind: Kind, part = "") => `${view}.document.querySelector(${JSON.stringify(`${CARDS[kind].area} ${part}`.trim())})`, button = (kind: Kind) => find(kind, `[data-framed-control="${CARDS[kind].control}"]`);
  await browser.evaluate(`void (view => { const real = view.fetch, reads = ${JSON.stringify(Object.fromEntries(KINDS.map(kind => [kind, CARDS[kind].read])))};
    const answer = (value, status = 200) => Promise.resolve(new view.Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } }));
    window.written = 0;
    view.fetch = function (input, init) {
      const at = String(input?.url ?? input), kind = /plugin-page-(send|grant|letter|connection|install)$/.exec(at)?.[1];
      if (at.includes("/api/settings/connectors/connections?")) return answer({ connections: [{ connection_id: "one", display_name: "工作账号", account_label: "工作账号", auth_method: "token", state: "connected" }] });
      if (!kind) return real.apply(view, arguments);
      if (["read", "preview"].includes(JSON.parse(init.body).operation)) return answer(reads[kind]);
      window.written++; return answer({ error: "not now", code: "stub" }, 409);
    }; })(${view})`);
  /** Where the middle of the card's button is, seen from the workbench's own window. */
  const at = (kind: Kind) => browser.evaluate<{ x: number; y: number }>(`(() => { const box = ${button(kind)}.getBoundingClientRect(), around = ${view}.frameElement?.getBoundingClientRect() ?? { x: 0, y: 0 }; return { x: around.x + box.x + box.width / 2, y: around.y + box.y + box.height / 2 }; })()`);
  const note = (kind: Kind) => browser.evaluate<string>(`${find(kind, CARDS[kind].note)}?.textContent ?? ""`);
  const ready = (kind: Kind) => browser.waitFor(`(() => { const area = ${find(kind)}, button = ${button(kind)}; return area && button && !button.disabled && !area.hasAttribute("data-unready"); })()`, 30_000);
  const toast = "document.querySelector(':is([data-toast], [data-molis-host-toast]).is-visible')";
  /** One press of the mouse, made at `when` (since the epoch) however late it reaches the page: what it wrote, or what the card said to it. */
  const press = async (kind: Kind, when?: number): Promise<string> => {
    await browser.evaluate("void (window.written = 0)");
    const point = await at(kind), before = await note(kind);
    await command("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1, ...(when ? { timestamp: when / 1000 } : {}) }, sessionId);
    await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 }, sessionId);
    const said = await until(async () => await browser.evaluate<number>("window.written") > 0 ? "written" : await note(kind), text => text === "written" || text !== before && [SHOW_WHOLE, JUST_MOVED].includes(text), `${kind}: the press came to nothing`);
    if (said !== "written") assert.equal(await browser.evaluate("window.written"), 0);
    return said;
  };
  return {
    press, ready, at,
    /** The card, new, over a place at the foot of the page. */
    ask: async (kind: Kind) => {
      await page.evaluate(`void (() => { document.getElementById("card-place")?.remove(); const place = document.createElement("div"); place.id = "card-place"; place.style.cssText = ${JSON.stringify("position:fixed;z-index:9;" + place)};
        document.body.append(place); ${CARDS[kind].open}.catch(() => 0); })()`);
      await browser.waitFor(find(kind), 20_000);
      await ready(kind);
    },
    /** The main page's own words in the platform's toast, as long as a page may send them, over the card's button; the pointer still goes through to it. */
    cover: async (kind: Kind) => {
      await main.evaluate(`pageHost.showToast(${JSON.stringify(LONG)}, { duration: 30000 })`);
      const point = JSON.stringify(await at(kind));
      await browser.waitFor(`(() => { const box = ${toast}?.getBoundingClientRect(), at = ${point}; return box && box.left < at.x && box.right > at.x && box.top < at.y && box.bottom > at.y; })()`);
      assert.equal(await browser.evaluate(`(() => { const at = ${point}, frame = ${view}.frameElement, box = frame?.getBoundingClientRect() ?? { x: 0, y: 0 };
        return (!frame || document.elementFromPoint(at.x, at.y) === frame) && ${button(kind)}.contains(${view}.document.elementFromPoint(at.x - box.x, at.y - box.y)); })()`), true, `${kind}: the pointer goes through the toast to the button`);
    },
    /** Until no toast lies over the card any more, a short one in place of the long: when that was, since the epoch. */
    uncover: async (kind: Kind) => {
      const card = await browser.evaluate(`(() => { const box = ${find(kind)}.getBoundingClientRect(), around = ${view}.frameElement?.getBoundingClientRect() ?? { x: 0, y: 0 }; return { left: around.x + box.left, top: around.y + box.top, right: around.x + box.right, bottom: around.y + box.bottom }; })()`);
      await main.evaluate("pageHost.showToast('好了', { duration: 1200 })");
      return browser.evaluate<number>(`new Promise(resolve => { const card = ${JSON.stringify(card)}, over = () => [...document.querySelectorAll("[data-toast], [data-molis-host-toast]")].some(toast => { const box = toast.getBoundingClientRect();
        return toast.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && box.left < card.right && box.right > card.left && box.top < card.bottom && box.bottom > card.top; });
        const look = () => over() ? requestAnimationFrame(look) : resolve(performance.timeOrigin + performance.now()); look(); })`);
    },
    /** A layer of the workbench's that lets the pointer through, over one line of the card and not its button. */
    line: (kind: Kind) => browser.evaluate(`void (() => { const box = ${find(kind)}.getBoundingClientRect(), around = ${view}.frameElement?.getBoundingClientRect() ?? { x: 0, y: 0 }, over = document.body.appendChild(document.createElement("div"));
      over.id = "over-the-card"; over.style.cssText = "position:fixed;z-index:80;pointer-events:none;background:#222;width:120px;height:12px;left:" + (around.x + box.x + 40) + "px;top:" + (around.y + box.y + 60) + "px"; })()`),
    bare: () => browser.evaluate("document.getElementById('over-the-card').remove()"),
  };
}

/** Under a toast, right after it, and with one line of it covered, a press is none; with nothing over the card the first one is. */
async function pressedUncovered(drawn: Awaited<ReturnType<typeof cards>>, kind: Kind): Promise<void> {
  const { ask, press, ready, cover, uncover, line, bare } = drawn;
  await ask(kind);
  assert.equal(await press(kind), "written", `${kind}: one press on a card that shows`);
  await ask(kind); await cover(kind);
  assert.equal(await press(kind), SHOW_WHOLE, `${kind}: under a toast that says what the page wants`);
  assert.equal(await press(kind, await uncover(kind) + 50), JUST_MOVED, `${kind}: the toast went just before the press`);
  await ready(kind);
  assert.equal(await press(kind), "written", `${kind}: the toast is gone`);
  await ask(kind); await line(kind);
  assert.equal(await press(kind), SHOW_WHOLE, `${kind}: one line of it is covered`);
  await bare(); await ready(kind);
  assert.equal(await press(kind), "written", `${kind}: and shows again`);
}

async function open(t: TestContext) {
  const browser = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { chrome, projectPlugins: ["risk"], requireChrome: true });
  assert.ok(browser, "Chrome is required for the covered cards' security tests");
  browser.observePageClient(RISK, "window.pageHost=host;");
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

  // Two pages side by side: the layer the divider stands in lies over both and covers neither.
  await browser.setViewport(1440, 900);
  await stage.evaluate(`pageHost.openBeside(${JSON.stringify(builtinPluginUuid("diff"))})`);
  await browser.waitFor("document.querySelector('.tab-split')?.checkVisibility()", 30_000);
  await drawn.ask("send");
  assert.equal(await drawn.press("send"), "written", "beside another page");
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
  const drawn = await cards(browser, side, stage, `document.querySelector(${JSON.stringify(frame)}).contentWindow`, "left:6px;bottom:6px;width:calc(100vw - 12px)");
  for (const kind of KINDS) await pressedUncovered(drawn, kind);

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
  await turn();
  await browser.waitFor("window.written > 0");
});
