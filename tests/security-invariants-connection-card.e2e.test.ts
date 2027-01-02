import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
// SECURITY-INVARIANTS S-plugin-connection-card, the shell's half (specs/assistant-service-connections/spec.md §13.5, C3): the connection
// card a plugin page asks for is drawn by the workbench outside the page's frame, and writes only on the person's own, deliberate press.
// What the page can do to it (send made-up messages, move it, half show it, press for the person, go away) writes nothing; what it hears
// is a height, that the card shows, and in the end only connected with a display name, or cancelled. Every refusal asserts that no write
// went to the Host. The Host route's own refusals are tests/security-invariants-connection-card.test.ts.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { LocalHostHttpClient, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
import { pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { connectionNeedHtml, type ConnectionNeedView } from "@molis-ai/molis-work-app-workbench";
import { BODY_LEAST, pressWhileSettling, STEADY_MS } from "./fixtures/steady-press.js";

const CARD = "[data-connection-need-area]", WIDE = 344, LINE = 48;
const WRITES = ["prepare", "bind", "switch", "enable"];

/**
 * What each document sends, recorded as it goes: the outer one's messages down to the frame and its requests to the card's routes.
 * The lines go before the plugin-frame client, which both the outer document and the frame load.
 */
const OBSERVE = `(() => {
  window.cnDown = []; window.cnSent = [];
  const post = MessagePort.prototype.postMessage;
  MessagePort.prototype.postMessage = function (message, ...rest) {
    window.cnPort = this;
    if (message?.type === "connection-need-layout" && message.box && message.box.x === window.holdBoxAt) {
      window.releaseBox = () => { delete window.holdBoxAt; post.call(this, message, ...rest); };
      return;
    }
    if (message && typeof message.type === "string" && message.type.startsWith("connection-need-")) window.cnDown.push(JSON.parse(JSON.stringify(message)));
    return post.call(this, message, ...rest);
  };
  const fetch = window.fetch;
  window.fetch = function (input, init) {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/api/host/plugin-page-connection") || url.includes("/api/settings/connectors/") || url.includes("/sources/") && url.endsWith("/sync")) {
      let body = null; try { body = JSON.parse(init.body); } catch { body = null; }
      window.cnSent.push({ url, method: (init && init.method) || "GET", body, expected: new Headers(init?.headers).get("x-molis-expected-connection") });
    }
    return fetch.apply(this, arguments);
  };
})();`;

type Sent = { url: string; method: string; body: { operation?: string; connection_id?: string } | null; expected: string | null };

/** The least any wait in this file allows (see `open`). */
const WAIT_MS = 30_000;

/** `script` runs in the outer document before anything else in it, beside OBSERVE. */
async function open(t: TestContext, script = "") {
  // Only Feed is added, through its normal project route below. No demo goals or unrelated plugin runtimes.
  const browser = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { chrome, requireChrome: true });
  assert.ok(browser, "Chrome is required for security-invariants connection-card E2E");
  await browser.setViewport(1440, 960);
  // A slower CI runner takes well over the shared 10 s for a card or a page to come up (the merge queue timed out at different steps
  // each run): every wait in this file has at least WAIT_MS. What is waited for is unchanged.
  const atLeast = <T extends { waitFor(expression: string, timeoutMs?: number): Promise<void> }>(target: T): T => {
    const original = target.waitFor.bind(target);
    target.waitFor = (expression: string, timeoutMs = WAIT_MS) => original(expression, Math.max(timeoutMs, WAIT_MS));
    return target;
  };
  atLeast(browser);
  const { projectId, homeDirectory } = browser;
  assert.ok(projectId);
  const client = new LocalHostHttpClient({ origin: browser.origin, controlToken: browser.controlToken });
  await client.post(`/api/settings/projects/${projectId}/plugins`, { plugin_id: builtinPluginUuid("feed"), expected_revision: await projectPluginRevision(client, projectId) });
  const api = `/projects/${projectId}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51`;
  const source = (await client.post<{ source: { source_id: string } }>(api + "/sources/accounts", { service: "github", name: "Card source" })).source.source_id;
  await pluginFrameInitScript(t, browser, OBSERVE + script);
  browser.observePageClient(builtinPluginUuid("feed"), "window.pageHost=host;");
  const child = atLeast(await pluginFrameBrowser(t, browser, builtinPluginUuid("feed")));
  await browser.navigate(() => browser.command("Page.navigate", { url: browser.origin + `/projects/${projectId}/?openPlugin=${builtinPluginUuid("feed")}` }, browser.sessionId));
  await child.waitFor("window.pageHost");
  const target = { kind: "slot", slot_id: "github", record_key: source };
  const account = (name: string) => withConnectorConnections(homeDirectory, store => store.createToken({ serviceId: "github", displayName: name, token: "fixture-value-" + name }));
  const bound = async (record = source) => (await client.get<{ connection: { connection_id: string } | null }>("/api/settings/connectors/plugin-slots/record?"
    + new URLSearchParams({ project: projectId!, plugin_id: "04e96c4f-993a-405f-8b01-d65d1b47ef51", slot_id: "github", record_key: record }))).connection;
  /** An empty element in the plugin's document at a fixed place, and the card asked for on it. */
  const ask = async (id: string, style: string, asked: unknown = target) => {
    await child.evaluate(`(() => {
      const element = document.getElementById(${JSON.stringify(id)}) ?? document.body.appendChild(Object.assign(document.createElement("div"), { id: ${JSON.stringify(id)} }));
      element.style.cssText = ${JSON.stringify("position:fixed;z-index:2147483647;" + style)};
      window.cnAnswers ??= {};
      window.cnAnswers[${JSON.stringify(id)}] = pageHost.connectionNeed(element, ${JSON.stringify(asked)})
        .then(outcome => outcome.status === "connected" ? "connected: " + outcome.account.label : outcome.status, error => "refused: " + error.message);
    })()`);
  };
  const answer = (id: string) => child.evaluate<string>(`window.cnAnswers[${JSON.stringify(id)}]`);
  const sent = () => browser.evaluate<Sent[]>("window.cnSent");
  const writes = async () => (await sent()).filter(item => WRITES.includes(item.body?.operation ?? "") || item.method !== "GET" && item.url.includes("/api/settings/connectors/"));
  const down = () => browser.evaluate<Array<Record<string, unknown>>>("window.cnDown");
  const stage = () => browser.evaluate<string>(`document.querySelector(${JSON.stringify(CARD)})?.dataset.stage ?? ""`);
  const note = () => browser.evaluate<string>(`document.querySelector(${JSON.stringify(CARD + " .connection-need-area__note")})?.textContent ?? ""`);
  const centre = (selector: string) => browser.evaluate<{ x: number; y: number }>(`(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
  /** A real press of the mouse, as the browser delivers a person's: trusted. */
  const press = async (selector: string, at?: { x: number; y: number }) => {
    const point = at ?? await centre(selector);
    await browser.command("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 }, browser.sessionId);
    await browser.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 }, browser.sessionId);
  };
  /** `at`: when the key was pressed, in ms since the epoch, however late a busy runner brings it to the page (steady-press.ts). */
  const space = async (at?: number) => {
    const stamp = at === undefined ? {} : { timestamp: at / 1000 };
    await browser.command("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " ", ...stamp }, browser.sessionId);
    await browser.command("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32, ...stamp }, browser.sessionId);
  };
  const settle = (ms = 650) => new Promise(resolve => setTimeout(resolve, ms));
  /** As a person waits: the card has held still for the steady time and shows ready. */
  const ready = async () => { await settle(); await browser.waitFor(`document.querySelector(${JSON.stringify(CARD)}) && !document.querySelector(${JSON.stringify(CARD)}).hasAttribute("data-unready")`); };
  const control = (name: string) => `${CARD} [data-framed-control="${name}"]`;
  const shown = (name: string) => browser.waitFor(`document.querySelector(${JSON.stringify(control(name))})`);
  return { browser, child, client, source, target, account, bound, ask, answer, sent, writes, down, stage, note, centre, press, space, settle, ready, control, shown };
}

test("S-plugin-connection-card ASC-68 C3-2 C3-5 C3-10 ASC-65 ASC-66 made-up messages draw nothing, the card's height is the width's alone, and the person's own choice writes once", { timeout: 150_000 }, async t => {
  const p = await open(t); if (!p) return;
  const { browser, child } = p;

  // C3-2: made-up opens from the frame: a target with a name more, a message with a field more, another kind, a bad id.
  await child.evaluate(`(() => { const port = window.cnPort;
    port.postMessage({ type: "connection-need-open", id: 90, target: { ...${JSON.stringify(p.target)}, base_url: "https://example.test" } });
    port.postMessage({ type: "connection-need-open", id: 91, target: ${JSON.stringify(p.target)}, installation_id: "other" });
    port.postMessage({ type: "connection-need-open", id: 92, target: { kind: "account", slot_id: "github" } });
    port.postMessage({ type: "connection-need-open", id: 93, target: { kind: "slot", slot_id: "github", record_key: "wrong:key" } });
    port.postMessage({ type: "connection-need-open", id: -1, target: ${JSON.stringify(p.target)} });
    port.postMessage({ type: "connection-need-open", id: 0.5, target: ${JSON.stringify(p.target)} });
  })()`);
  await browser.waitFor(`window.cnDown.filter(message => message.type === "connection-need-done").length >= 4`);
  await p.settle(300);
  const refusals = (await p.down()).filter(message => message.type === "connection-need-done");
  assert.deepEqual(refusals.map(message => [message.id, message.error]).sort(), [[90, "Unavailable"], [91, "Unavailable"], [92, "Unavailable"], [93, "Unavailable"]], "C3-2 every made-up open gets the one fixed answer");
  assert.deepEqual(await p.sent(), [], "C3-2 a made-up open reaches no route");
  assert.equal(await browser.evaluate(`document.querySelectorAll(${JSON.stringify(CARD)}).length`), 0, "C3-2 no card is drawn");

  // BL-1057. Closing a legal Unicode record target during its initial host read must release its place.
  await browser.evaluate(`(() => {
    const send = window.fetch;
    window.fetch = async function(input, init) {
      const response = await send.apply(this, arguments);
      if ((input instanceof Request ? input.url : String(input)).includes('/api/host/plugin-page-connection') && typeof init?.body === 'string' && init.body.includes('笔记 一')) {
        window.fetch = send;
        await new Promise(resolve => { window.cnReleaseRead = resolve; });
      }
      return response;
    };
  })()`);
  await child.evaluate(`cnPort.postMessage({type:'connection-need-open', id:94, target:{kind:'slot',slot_id:'github',record_key:'笔记 一'}})`);
  await browser.waitFor("typeof window.cnReleaseRead === 'function'");
  await child.evaluate(`cnPort.postMessage({type:'connection-need-close',id:94}); cnPort.postMessage({type:'connection-need-open',id:95,target:{kind:'invalid'}})`);
  await browser.waitFor('window.cnDown.some(message => message.id === 95)');
  await browser.evaluate('window.cnReleaseRead()');

  // C3-5: the same width is told the same height with no account, one, or five to choose from.
  const heights: number[] = [];
  let made = 0;
  for (const count of [0, 1, 5]) {
    for (; made < count; made++) p.account("Account " + made);
    await browser.evaluate("window.cnDown = []");
    await p.ask("card", "left:24px;top:24px;width:560px");
    await p.shown("cancel");
    assert.equal(await browser.evaluate(`document.querySelectorAll(${JSON.stringify(CARD)}).length`), 1, "an abandoned read allocated no card");
    await browser.waitFor(`window.cnDown.some(message => message.type === "connection-need-size")`);
    heights.push(...(await p.down()).filter(message => message.type === "connection-need-size").map(message => Number(message.height)));
    assert.equal(await p.stage(), count ? "choose" : "ask", `with ${count} accounts the card starts where it should`);
    assert.equal(await child.evaluate("document.getElementById('card').getBoundingClientRect().height"), WIDE, "the page's element is as tall as the step for its width");
    if (count < 5) { await child.evaluate("document.getElementById('card').remove()"); await browser.waitFor(`!document.querySelector(${JSON.stringify(CARD)})`); }
  }
  assert.deepEqual([...new Set(heights)], [WIDE], "C3-5 the height depends on the width alone");
  const accounts = await browser.evaluate<string[]>(`[...document.querySelectorAll(${JSON.stringify(CARD + " [data-framed-control^='use:']")})].map(button => button.textContent)`);
  assert.equal(accounts.length, 5, "the five accounts are offered");

  // A second form using the same slot takes over the visible card at the same width.
  await p.ask("next-form", "left:24px;top:84px;width:560px");
  assert.match(await p.answer("card"), /^refused:/u);
  await child.waitFor(`document.getElementById('next-form').getBoundingClientRect().height === ${WIDE} && document.getElementById('next-form').getAttribute('role') === 'note' && document.getElementById('next-form').getAttribute('aria-label')`);
  assert.equal(await child.evaluate("document.getElementById('card').style.height"), "");
  assert.deepEqual(await child.evaluate("['role', 'aria-label'].map(name => document.getElementById('card').getAttribute(name))"), [null, null]);
  await p.shown("cancel");
  assert.equal(await browser.evaluate(`document.querySelectorAll(${JSON.stringify(CARD)}).length`), 1);
  // C3-10: a script in the outer document clicks an account outright: nothing it dispatches is trusted, nothing is written.
  await p.ready();
  const first = await browser.evaluate<string>(`document.querySelector(${JSON.stringify(CARD + " [data-framed-control^='use:']")}).dataset.framedControl`);
  await browser.evaluate(`document.querySelector(${JSON.stringify(p.control(first))}).click()`);
  await p.settle(250);
  assert.deepEqual(await p.writes(), [], "an untrusted click writes nothing");
  // The person's own press, three times at once: one bind, the page hears connected with the display name only.
  const point = await p.centre(p.control(first));
  await Promise.all([p.press("", point), p.press("", point), p.press("", point)]);
  assert.match(await p.answer("next-form"), /^connected: /u);
  const binds = await p.writes();
  assert.equal(binds.length, 1, "C3-10 one write for the person's presses: " + JSON.stringify(binds));
  assert.equal(binds[0]!.body?.operation, "bind");
  assert.equal((await p.bound())?.connection_id, first.slice(4), "the chosen account is on the source");
  await browser.waitFor(`document.querySelector(${JSON.stringify(CARD)})?.dataset.stage === "line"`);
  // The card is drawn in the outer document first; the page's element gets its height from the size message after it, over the port.
  await child.waitFor(`document.getElementById('next-form').getBoundingClientRect().height === ${LINE}`).catch(() => undefined);
  assert.equal(await child.evaluate("document.getElementById('next-form').getBoundingClientRect().height"), LINE, "ASC-66 the card folds into one line");

  // C3-5: what the frame heard: heights, that the card shows, and one answer; no account id, label of another account, or key.
  const heard = await p.down();
  for (const message of heard) {
    assert.ok(["connection-need-size", "connection-need-shown", "connection-need-done", "connection-need-reveal"].includes(String(message.type)), JSON.stringify(message));
    if (message.type === "connection-need-done" && message.outcome) assert.deepEqual(Object.keys(message.outcome as object).sort(), ["account", "status"]);
  }
  const text = JSON.stringify(heard);
  assert.equal(/fixture-value|connection_id|auth_method|state/u.test(text), false, "nothing names a connection, its state or a key: " + text);
  assert.equal(accounts.filter(label => text.includes(label!)).length <= 1, true, "only the chosen account's name reaches the frame");
});

test("S-plugin-connection-card ASC-68 C3-4 C3-8 C3-9 ASC-67 a press counts only on a card that held still and shows whole; cancelling and leaving write nothing", { timeout: 150_000 }, async t => {
  const p = await open(t); if (!p) return;
  const { browser, child } = p;
  p.account("Only account");
  const useControl = `document.querySelector(${JSON.stringify(CARD + " [data-framed-control^='use:']")})`;

  // C3-4: pressed as soon as it is shown (provably within the steady time, however slow the runner).
  await pressWhileSettling(browser, { surface: CARD, locate: useControl,
    scene: () => p.ask("card", "left:24px;top:24px;width:560px"),
    reset: async () => { await child.evaluate("document.getElementById('card').remove()"); await browser.waitFor(`!document.querySelector(${JSON.stringify(CARD)})`); } });
  await p.settle(250);
  assert.deepEqual(await p.writes(), [], "C3-4 a card just shown does not act");
  assert.equal(await p.note(), "位置刚发生变化，请重新点击。", "C3-4 it was refused for being just shown");
  await p.shown("cancel");
  const use = await browser.evaluate<string>(`${useControl}.dataset.framedControl`);
  // C3-4: the page moves its element just before the press.
  await pressWhileSettling(browser, { surface: CARD, locate: useControl,
    scene: async attempt => { await p.ready(); await child.evaluate(`document.getElementById("card").style.left = ${JSON.stringify(attempt % 2 ? "24px" : "64px")}`); } });
  await p.settle(250);
  assert.deepEqual(await p.writes(), [], "C3-4 a press on a moved card does not write");
  assert.equal(await p.note(), "位置刚发生变化，请重新点击。");
  // C3-4: the focus arrives on the account (as by Tab) and Space follows within 100 ms.
  await p.ready();
  // Focus the account afresh (the earlier press left it focused), as Tab arriving on it would.
  const focused = await browser.evaluate<number>(`(() => { document.activeElement?.blur(); document.querySelector(${JSON.stringify(p.control(use))}).focus(); return performance.timeOrigin + performance.now(); })()`);
  await p.settle(60);
  await p.space(focused + 60);
  await p.settle(250);
  assert.deepEqual(await p.writes(), [], "C3-4 a key press right after the focus arrived does not write");
  await browser.evaluate("document.activeElement.blur()");
  // C3-4: the page puts the card's header outside its frame: the account shows, the card does not show whole.
  await child.evaluate(`document.getElementById("card").style.top = "-120px"`);
  await p.ready();
  const visible = await browser.evaluate<{ x: number; y: number } | null>(`(() => { const frame = document.querySelector("iframe[data-plugin-frame='${builtinPluginUuid("feed")}']").getBoundingClientRect();
    const control = document.querySelector(${JSON.stringify(p.control(use))}), box = control.getBoundingClientRect(), x = box.x + box.width / 2, y = box.y + box.height / 2;
    return y > frame.top + 4 && y < frame.bottom - 4 && control.contains(document.elementFromPoint(x, y)) ? { x, y } : null; })()`);
  if (visible) {
    await p.press("", visible);
    await p.settle(250);
    assert.deepEqual(await p.writes(), [], "C3-4 a press on a card not shown whole does not write");
    assert.equal(await p.note(), "请先完整显示此区域。");
  } else t.diagnostic("the account went under the frame's edge with the header; the partial press is covered by framed-area's own tests");
  await child.evaluate(`document.getElementById("card").style.top = "24px"`);

  // C3-9, ASC-67: the person cancels: the page hears cancelled, nothing is written, and asked again only the folded line shows.
  await p.ready();
  await p.press(p.control("cancel"));
  assert.equal(await p.answer("card"), "cancelled");
  assert.deepEqual(await p.writes(), [], "C3-9 cancelling writes nothing");
  assert.equal(await p.bound(), null);
  await p.ask("card", "left:24px;top:24px;width:560px");
  await browser.waitFor(`document.querySelector(${JSON.stringify(CARD)})?.dataset.stage === "line"`);
  // The card is drawn in the outer document first; the page's element gets its height from the size message after it, over the port.
  await child.waitFor(`document.getElementById('card').getBoundingClientRect().height === ${LINE}`).catch(() => undefined);
  assert.equal(await child.evaluate("document.getElementById('card').getBoundingClientRect().height"), LINE, "C3-9 the same page asked again shows only the line");

  // C3-8: the page goes (its element removed) while the person aims at the card: the press after it writes nothing.
  await p.ready();
  const again = await p.centre(p.control("retry"));
  await child.evaluate("document.getElementById('card').remove()");
  await browser.waitFor(`!document.querySelector(${JSON.stringify(CARD)})`);
  await p.press("", again);
  await p.settle(250);
  assert.deepEqual(await p.writes(), [], "C3-8 a press after the page left writes nothing");
  assert.equal(await p.bound(), null, "C3-8 nothing is on the source");
});

test("ASC-70 BL-917 S-plugin-connection-card a source the person adds without an account gets the card in its row and is pulled once; the picker with no account shows the card, not a dialog", { timeout: 150_000 }, async t => {
  const p = await open(t); if (!p) return;
  const { browser, child } = p;
  const config = (id: string) => `[data-feed-task-config="${id}"]`;
  const picker = (id: string) => `${config(id)} [data-feed-account-picker]`;
  const DIALOG = 'dialog[aria-label="请选择要使用的账号"]';

  // A source added before, with no account anywhere: its settings keep the picker; the picker shows the card after itself, not a dialog.
  await child.evaluate(`pageHost.openView({ surface: "workbench", id: ${JSON.stringify(p.source)}, panel: "settings", intent: "open" })`);
  await child.waitFor(`!!document.querySelector(${JSON.stringify(picker(p.source) + ":not(:disabled)")})`);
  await p.settle(300);
  assert.equal(await browser.evaluate(`document.querySelectorAll(${JSON.stringify(CARD)}).length`), 0, "an older source without an account keeps its picker");
  await child.click(picker(p.source));
  await p.shown("cancel");
  assert.equal(await p.stage(), "ask", "with no account the card asks to connect one");
  assert.equal(await browser.evaluate(`document.querySelectorAll(${JSON.stringify(DIALOG)}).length`), 0, "no account dialog opens");
  await p.ready();
  await p.press(p.control("cancel"));
  await browser.waitFor(`!document.querySelector(${JSON.stringify(CARD)})`);
  await child.waitFor(`!document.querySelector(${JSON.stringify(picker(p.source))}).disabled`);
  assert.deepEqual(await p.writes(), [], "cancelling the picker's card writes nothing");

  // A GitHub source the person adds here, with an account to choose: the card in the new source's row; chosen, one first pull.
  const account = p.account("Feed account");
  await child.evaluate(`(() => { const form = document.querySelector('form[data-feed-add-account="github"]');
    form.querySelector("[data-feed-account-name]").value = "Added source"; form.requestSubmit(); })()`);
  await browser.waitFor(`document.querySelector(${JSON.stringify(CARD)})?.dataset.stage === "choose"`);
  const added = await child.evaluate<string>("document.querySelector('[data-feed-workbench]').dataset.selectedSource");
  assert.notEqual(added, p.source);
  assert.equal(await child.evaluate(`!!document.querySelector(${JSON.stringify(config(added) + " [data-feed-connection-need]")})`), true, "the card's place is in the new source's row");
  assert.equal(await child.evaluate(`document.querySelector(${JSON.stringify(picker(added))}).hidden`), true, "the picker steps aside while the card shows");
  await p.ready();
  // A refresh can move the new row after the card first reports ready. Wait for the chosen control itself to settle, then press once.
  const use = p.control("use:" + account.connection_id);
  await browser.evaluate(`document.querySelector(${JSON.stringify(use)}).focus({ preventScroll: true })`);
  await browser.waitFor(`document.querySelector(${JSON.stringify(use + ":focus:not([aria-disabled])")})?.closest("${CARD}:not([data-unready])")`);
  await p.press(use);
  // The page's requests to its own routes are carried by the outer document, so the pull is recorded there.
  await browser.waitFor(`window.cnSent.some(item => item.url.endsWith("/sources/" + ${JSON.stringify(added)} + "/sync"))`);
  assert.equal((await p.bound(added))?.connection_id, account.connection_id, "the chosen account is on the new source");
  assert.equal(await p.bound(), null, "the older source is untouched");
  await p.settle(500);
  const pulls = (await p.sent()).filter(item => item.url.endsWith("/sync"));
  assert.equal(pulls.length, 1, "connected, the new source is pulled once: " + JSON.stringify(pulls));
  assert.equal((await p.writes()).filter(item => item.body?.operation === "bind").length, 1);

  // BL-917: another service's account — the same add flow lists every service that can be read by account; picking one names the
  // source after it (until the person types a name) and points the settings link at it; adding makes that service's source.
  const other = await child.evaluate<{ services: string[]; name: string; link: string }>(`(() => { const form = document.querySelector('form[data-feed-add-account=""]');
    const select = form.querySelector("[data-feed-account-service]"); const services = [...select.options].map(option => option.value);
    select.value = "linear"; select.dispatchEvent(new Event("change", { bubbles: true }));
    return { services, name: form.querySelector("[data-feed-account-name]").value, link: form.closest("[data-feed-setup-kind]").querySelector("[data-feed-account-settings]").getAttribute("href") }; })()`);
  assert.ok(other.services.includes("linear") && !other.services.includes("github") && !other.services.includes("gmail"), JSON.stringify(other.services));
  assert.equal(other.name, "Linear", "the name follows the picked service");
  assert.match(other.link, /[?&]connector=linear(&|$)/u, "the settings link goes to the picked service");
  await child.evaluate(`document.querySelector('form[data-feed-add-account=""]').requestSubmit()`);
  await child.waitFor(`(() => { const id = document.querySelector('[data-feed-workbench]').dataset.selectedSource; return id && id !== ${JSON.stringify(added)} && id !== ${JSON.stringify(p.source)}; })()`, 15_000);
  const linear = await child.evaluate<string>("document.querySelector('[data-feed-workbench]').dataset.selectedSource");
  assert.equal((await p.bound()), null, "the older source is still untouched");
  assert.notEqual(linear, added);
});

test("S-plugin-connection-card the shell keeps the account it showed when a second window rebinds a source", { timeout: 120_000 }, async t => {
  const p = await open(t), { browser } = p;
  const first = p.account("First card account"), second = p.account("New binding"), next = p.account("Another account");
  const choose = (connection_id: string | null) => p.client.post("/api/settings/connectors/plugin-slots/record?project=" + encodeURIComponent(browser.projectId!),
    { plugin_id: builtinPluginUuid("feed"), slot_id: "github", service_id: "github", record_key: p.source, connection_id });
  const disable = (id: string) => withConnectorConnections(browser.homeDirectory, store => store.setEnabled(id, false));
  await choose(first.connection_id);
  disable(first.connection_id);
  await p.ask("saved-source", "left:24px;top:24px;width:560px");
  await p.shown("enable");
  assert.ok((await browser.evaluate<string>(`document.querySelector("${CARD}").textContent`)).includes(first.display_name));
  // The person's other window moves this source. The visible card still names the first account.
  await choose(null);
  await choose(second.connection_id);
  disable(second.connection_id);
  const press = async (name: string) => {
    await p.shown(name);
    await browser.evaluate(`document.querySelector(${JSON.stringify(p.control(name))}).scrollIntoView({ block: "nearest" })`);
    await p.ready();
    await p.press(p.control(name));
  };
  await press("enable");
  await browser.waitFor(`window.cnSent.some(row => row.body?.operation === "enable") && !document.querySelector("${CARD} [aria-busy]")`);
  assert.equal(await p.stage(), "disabled");
  assert.ok(await p.note());
  assert.equal(withConnectorConnections(browser.homeDirectory, store => store.require(second.connection_id).enabled), false);
  await press("other");
  await press("use:" + next.connection_id);
  await browser.waitFor(`window.cnSent.some(row => row.body?.operation === "switch") && !document.querySelector("${CARD} [aria-busy]")`);
  assert.equal((await p.bound())?.connection_id, second.connection_id);
  assert.deepEqual((await p.writes()).map(item => [item.body?.operation, item.expected]), [["enable", first.connection_id], ["switch", first.connection_id]]);
  const down = JSON.stringify(await p.down());
  for (const account of [first, second, next]) assert.ok(!down.includes(account.connection_id) && !down.includes(account.display_name));
  await press("cancel");
  assert.equal(await p.answer("saved-source"), "cancelled");
});

test("ASC-67 S-plugin-connection-card a saved key survives a failed bind and checking again only reads the account", { timeout: 120_000 }, async t => {
  const p = await open(t), { browser } = p;
  await p.ask("key-card", "left:44px;top:24px;width:480px");
  await p.shown("connect");
  assert.equal(await p.stage(), "ask");
  // Ask for a key as in ASC-71. The connection is real and local, only the key check and the first binding response are simulated.
  const account = p.account("Saved account");
  await browser.evaluate(`(() => {
    const fetch = window.fetch;
    window.saves = 0; window.binds = 0;
    window.fetch = async function (input, init) {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.pathname === "/api/settings/connectors/connections" && init?.method === "POST") {
        window.saves++;
        await new Promise(resolve => { window.finishSave = resolve; });
        return Response.json({ connection: { connection_id: ${JSON.stringify(account.connection_id)} } });
      }
      if (url.pathname.endsWith("/api/host/plugin-page-connection")) {
        const body = JSON.parse(init.body);
        if (body.operation === "prepare") {
          const read = await (await fetch.call(this, input, { ...init, body: JSON.stringify({ operation: "read", target: body.target }) })).json();
          return Response.json({ ...read, authorization: { authorization_id: "saved", status: "prepared", url: "", method: "token" } });
        }
        if (body.operation === "bind" && ++window.binds === 1) return Response.json({ code: "conflict" }, { status: 409 });
      }
      return fetch.apply(this, arguments);
    };
  })()`);
  const press = async (action: string) => { await p.shown(action); await p.ready(); await p.press(p.control(action)); };
  await press("connect");
  await p.shown("save");
  await browser.evaluate(`document.querySelector("[data-connection-need-key]").value = "fixture-saved-key"`);
  await press("save");
  await browser.waitFor("typeof window.finishSave === 'function'");
  const key = "document.querySelector('[data-connection-need-key]')";
  await browser.evaluate(`${key}.focus()`);
  await browser.command("Input.insertText", { text: "late-change" }, browser.sessionId);
  assert.deepEqual(await browser.evaluate(`[${key}.readOnly, ${key}.value]`), [true, "fixture-saved-key"]);
  await browser.evaluate("window.finishSave()");
  await browser.waitFor(`window.binds === 1 && !document.querySelector("${CARD} [aria-busy]")`);
  assert.equal(await p.stage(), "saved");
  assert.equal(await browser.evaluate(`document.querySelectorAll("[data-connection-need-key]").length`), 0);
  assert.equal(await p.bound(), null);
  await press("retry");
  await p.shown("use:" + account.connection_id);
  assert.equal(await p.stage(), "choose");
  assert.equal(await p.bound(), null, "checking does not bind even the only account");
  assert.deepEqual(await browser.evaluate("[saves, binds]"), [1, 1]);
  assert.equal((await p.down()).some(message => message.type === "connection-need-done"), false);
  await press("use:" + account.connection_id);
  assert.equal(await p.answer("key-card"), "connected: Saved account");
  assert.equal((await p.bound())?.connection_id, account.connection_id);
  assert.deepEqual(await browser.evaluate("[saves, binds]"), [1, 2]);
  const down = JSON.stringify(await p.down());
  assert.ok(!down.includes("fixture-saved-key") && !down.includes(account.connection_id));
});

test("DRT-13 S-plugin-connection-card 还不能一键连接 opens the connections page as the page's return trip; back on the page the card reads its target once more and goes on", { timeout: 150_000 }, async t => {
  const p = await open(t); if (!p) return;
  const { browser } = p;
  // This service cannot be connected in the card here: the Host says so when the login is prepared.
  await browser.evaluate(`(() => { const fetch = window.fetch; window.fetch = function (input, init) {
    let body = null; try { body = JSON.parse(init && init.body); } catch { body = null; }
    if (body && body.operation === "prepare") return Promise.resolve(new Response(JSON.stringify({ error: "unsupported", code: "connector.setup.unsupported" }), { status: 422, headers: { "content-type": "application/json" } }));
    return fetch.apply(this, arguments); }; })()`);
  await p.ask("card", "left:24px;top:24px;width:560px");
  await p.shown("connect");
  await p.ready();
  await p.press(p.control("connect"));
  await browser.waitFor(`document.querySelector(${JSON.stringify(CARD)})?.dataset.stage === "unsupported"`, 10_000);
  await p.shown("settings");
  await p.ready();
  await p.press(p.control("settings"));
  await browser.waitFor("document.body.dataset.desktopSurface === 'settings' && document.querySelector('[data-settings-return-bar]')", 15_000);
  const trip = await browser.evaluate<{ need: unknown; claim: boolean }>(`Object.values(JSON.parse(sessionStorage.getItem("molis-work:return-trips")))[0][0]`);
  assert.deepEqual({ need: trip.need, claim: trip.claim }, { need: { kind: "connection", service_id: "github", slot: { slot_id: "github", record_key: p.source } }, claim: true },
    "the trip is the page's, with the card's slot");
  // An account is connected while the person is on the connections page; going back, the owner reads it back and the card reads again.
  p.account("Connected meanwhile");
  const reads = async () => (await p.sent()).filter(item => item.body?.operation === "read").length;
  const before = await reads();
  // Landing on a service can scroll the settings. The return stays beside the input throughout.
  await browser.waitFor("document.querySelector('[data-work-line-slot] [data-return-bar-back]')?.checkVisibility()");
  await browser.click("[data-settings-return-bar] [data-return-bar-back]");
  await browser.waitFor(`document.body.dataset.desktopSurface === '${builtinPluginUuid("feed")}'`, 15_000);
  await browser.waitFor(`document.querySelector(${JSON.stringify(CARD)})?.dataset.stage === "choose"`, 15_000);
  assert.equal(await reads(), before + 1, "the card reads its target once more");
  assert.deepEqual(await p.writes(), [], "nothing is put on the place for the person");
  assert.equal(await browser.evaluate(`sessionStorage.getItem("molis-work:return-trips")`), null, "the trip is claimed and gone");
});

test("a connection card keeps a real press across edits, a save notice and a ticking clock, but not a layout shift", async t => {
  const p = await open(t); if (!p) return;
  const { browser, child } = p;
  p.account("Typing");
  await child.evaluate(`(() => {
    const form = document.body.appendChild(document.createElement("div"));
    form.style.cssText = "position:fixed;left:24px;top:24px;width:560px;z-index:2147483647";
    form.innerHTML = '<div id="row" style="height:44px"><input id="edit"><span id="saved"></span><span id="clock">0</span></div><div id="place"></div>';
    const edit = form.querySelector("input"), saved = form.querySelector("#saved");
    edit.oninput = () => { saved.textContent = edit.value; };
    edit.onblur = () => { saved.textContent = "已保存"; };
  })()`);
  await p.ask("place", "position:relative;width:100%");
  await p.shown("cancel");
  await p.ready();
  const use = `${CARD} [data-framed-control^="use:"]`;
  const mouse = (type: string, point: { x: number; y: number }) =>
    browser.command("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 }, browser.sessionId);
  // Growing the preceding row keeps the pointer inside the same button but invalidates the press.
  const start = await p.centre(use);
  await mouse("mousePressed", start);
  await child.evaluate('document.getElementById("row").style.height = "50px"');
  await browser.waitFor(`(() => {
    const button = document.querySelector('${use}').getBoundingClientRect();
    return button.y + button.height / 2 === ${start.y + 6} && document.querySelector('${CARD}').hasAttribute("data-unready");
  })()`);
  assert.equal((await p.centre(use)).y, start.y + 6);
  await mouse("mouseReleased", start);
  assert.equal(await p.note(), "位置刚发生变化，请重新点击。");
  assert.deepEqual(await p.writes(), []);

  await p.ready();
  // A real press puts the focus in the frame: a cross-origin frame cannot take it with focus() alone.
  await child.click("#edit");
  await child.evaluate("window.cnDown = []");
  await child.frameCommand("Input.insertText", { text: "草稿" });
  await child.waitFor('document.getElementById("saved").textContent === "草稿"');
  await child.evaluate(`window.timer = setInterval(() => {
    const text = document.getElementById("clock").firstChild;
    text.data = String(Number(text.data) + 1);
  }, 100)`);
  const point = await p.centre(use);
  await mouse("mousePressed", point);
  await child.waitFor('document.getElementById("saved").textContent === "已保存"');
  const ticks = await child.evaluate<number>('Number(document.getElementById("clock").textContent)');
  await child.waitFor(`Number(document.getElementById("clock").textContent) >= ${ticks + 2}`);
  const layouts = await child.evaluate('cnDown.filter(message => message.type === "connection-need-layout")');
  await mouse("mouseReleased", point);
  await child.evaluate("clearInterval(window.timer)");
  assert.deepEqual(layouts, []);
  assert.equal(await p.answer("place"), "connected: Typing");
  assert.deepEqual((await p.writes()).map(write => write.body?.operation), ["bind"]);
  assert.ok(await p.bound());
});

test("framed positioning follows translation, refuses a press during motion and goes idle", { timeout: 120_000 }, async t => {
  const p = await open(t); if (!p) return;
  const { browser, child } = p;
  p.account("Position test");
  // Count only positioning callbacks, identified by a read of this card or its place. Include the other
  // getBoundingClientRect calls in those callbacks (frame, clipping ancestors, fixed controls, etc.).
  const count = `(() => {
    const frame = window.requestAnimationFrame, rect = Element.prototype.getBoundingClientRect;
    const counts = window.positionCounts = { frames: 0, reads: 0 }, positioning = new WeakSet();
    let reads = 0, measured = false;
    Element.prototype.getBoundingClientRect = function () {
      ++reads;
      if (this.id === "place" || this.hasAttribute("data-connection-need-area")) measured = true;
      return rect.call(this);
    };
    window.requestAnimationFrame = callback => frame.call(window, time => {
      reads = 0; measured = false;
      callback(time);
      if (measured) positioning.add(callback);
      if (positioning.has(callback)) { ++counts.frames; counts.reads += reads; }
    });
  })()`;
  await Promise.all([child.evaluate(count), browser.evaluate(count)]);
  await p.ask("place", "left:24px;top:24px;width:560px");
  await p.shown("cancel");
  await p.ready();
  const sample = `(() => {
    const counts = window.positionCounts, before = { ...counts };
    counts.frames = counts.reads = 0;
    return before;
  })()`;
  type Counts = { frames: number; reads: number };
  const read = () => Promise.all([child.evaluate<Counts>(sample), browser.evaluate<Counts>(sample)]);
  for (const initial of await read()) assert.ok(initial.frames > 0 && initial.reads > 0, "saw initial placement");
  await browser.evaluate("window.idleStart = performance.now()");
  await browser.waitFor("performance.now() - window.idleStart >= 5000");
  const idle = await read();
  t.diagnostic(`5 s positioning [page, shell] ${JSON.stringify(idle)}`);
  assert.deepEqual(idle, [{ frames: 0, reads: 0 }, { frames: 0, reads: 0 }]);

  const card = `document.querySelector('${CARD}')`, frame = `document.querySelector("iframe[data-plugin-frame='${builtinPluginUuid("feed")}']")`;
  const at = (x: number) => browser.waitFor(`Math.abs(${card}.getBoundingClientRect().left - ${frame}.getBoundingClientRect().left - ${x}) < .5`);
  const before = await browser.evaluate<number>(`${card}.getBoundingClientRect().left`);
  // Neither translation resizes the place. Moving only the parent frame sends no layout from the page.
  await child.evaluate('document.getElementById("place").style.transform = "translateX(40px)"');
  await at(64);
  await browser.evaluate(`${frame}.style.transform = "translateX(18px)"`);
  await at(64);
  assert.equal(await browser.evaluate(`${card}.getBoundingClientRect().left`), before + 58);
  assert.deepEqual(await browser.evaluate(`[${card}.offsetWidth, ${card}.offsetHeight]`), [560, WIDE]);
  // Scrolling the containing block already moves both siblings. Do not subtract its scroll twice.
  await browser.evaluate(`(() => {
    const root = ${frame}.parentElement;
    root.style.setProperty("overflow", "hidden", "important");
    root.appendChild(document.createElement("div")).style.cssText = "position:absolute;top:100%;width:20px;height:60px";
    root.scrollTop = 16;
  })()`);
  await p.ready();
  assert.equal(await browser.evaluate(`${frame}.parentElement.scrollTop`), 16);
  assert.equal(await browser.evaluate(`${card}.getBoundingClientRect().top - ${frame}.getBoundingClientRect().top`), 24);

  // Keep the travel inside the button so even a late trusted press still reaches the same account.
  const use = `${CARD} [data-framed-control^="use:"]`;
  await child.evaluate(`(() => {
    const style = new CSSStyleSheet();
    style.replaceSync("@keyframes slidePlace { from { transform:translateX(50px) } to { transform:translateX(70px) } }");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, style];
    document.getElementById("place").style.animation = "slidePlace 1s linear infinite alternate";
  })()`);
  await browser.waitFor(`${card}.getBoundingClientRect().left > ${before + 68}`);
  const during = await browser.evaluate<number>(`${card}.getBoundingClientRect().left`);
  await browser.waitFor(`Math.abs(${card}.getBoundingClientRect().left - ${during}) > 3`);
  await p.press(use);
  assert.equal(await p.note(), "位置刚发生变化，请重新点击。");
  assert.deepEqual(await p.writes(), []);
  assert.equal(await p.bound(), null);
  await child.evaluate('document.getElementById("place").style.animation = "none"');
  await at(64);
  await p.ready();
  await read();
  await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.deepEqual(await read(), idle, "cancelling the animation also stopped both positioning callbacks");
  await p.press(use);
  assert.equal(await p.answer("place"), "connected: Position test");
  assert.equal((await p.writes()).length, 1);
});

test("framed areas hide on overlap, recover on separation and refuse a covered header", { timeout: 120_000 }, async t => {
  const p = await open(t); if (!p) return;
  const { browser, child } = p;
  p.account("First");
  const api = `/projects/${browser.projectId}/api/plugins/${builtinPluginUuid("feed")}/sources/accounts`;
  const second = await p.client.post<{ source: { source_id: string } }>(api, { service: "github", name: "Second" });
  await p.ask("first", "left:24px;top:24px;width:510px");
  await p.shown("cancel");
  await p.ask("second", "left:44px;top:24px;width:480px", { ...p.target, record_key: second.source.source_id });
  const holders = '[...document.querySelectorAll("[data-framed-area]")]';
  await browser.waitFor(`${holders}.length === 2 && ${holders}.every(el => el.inert && !el.checkVisibility({ visibilityProperty: true }))`);
  await child.evaluate('document.getElementById("second").style.top = "380px"');
  await browser.waitFor(`${holders}.length === 2 && ${holders}.every(el => !el.inert && el.checkVisibility({ visibilityProperty: true }))`);
  await child.evaluate('document.getElementById("second").remove()');
  await browser.waitFor(`${holders}.length === 1`);
  await child.evaluate('document.getElementById("first").hidden = true');
  await browser.waitFor(`!${holders}.length`);
  await child.evaluate('document.getElementById("first").hidden = false');
  await p.shown("cancel");
  await p.ready();

  // Hold the new box on the real port. The old, still visible position must no longer accept a press.
  await child.evaluate('window.holdBoxAt = 72; document.getElementById("first").style.left = "72px"');
  await child.waitFor("window.releaseBox");
  await browser.waitFor(`document.querySelector('${CARD}').hasAttribute("data-unready")`);
  await p.press(`${CARD} [data-framed-control^="use:"]`);
  assert.equal(await p.note(), "位置刚发生变化，请重新点击。");
  assert.deepEqual(await p.writes(), []);
  await child.evaluate("window.releaseBox()");
  await p.ready();

  // Pinch zoom changes the visible viewport without changing the width of the page's place.
  await browser.command("Emulation.setPageScaleFactor", { pageScaleFactor: 3 }, browser.sessionId);
  await browser.waitFor(`visualViewport.height < ${WIDE} && document.querySelector('${CARD}')?.offsetHeight === Math.floor(visualViewport.height)`);
  await browser.command("Emulation.setPageScaleFactor", { pageScaleFactor: 1 }, browser.sessionId);
  await browser.waitFor(`document.querySelector('${CARD}')?.offsetHeight === ${WIDE}`);
  await p.ready();

  await browser.evaluate(`(() => {
    const rect = document.querySelector('${CARD} [data-framed-area-head]').getBoundingClientRect();
    const cover = document.body.appendChild(document.createElement("div"));
    cover.style.cssText = "position:fixed;z-index:2147483647;background:white";
    Object.assign(cover.style, { left: rect.left+"px", top: rect.top+"px", width: rect.width+"px", height: rect.height+"px" });
  })()`);
  await p.press(`${CARD} [data-framed-control^="use:"]`);
  assert.equal(await p.note(), "请先完整显示此区域。");
  assert.deepEqual(await p.writes(), []);
  assert.equal(await p.bound(), null);
  assert.equal(await p.bound(second.source.source_id), null);
});

// Moved here from the task grants area's tests (its area is gone, batch 113 P3a): the shared framed-area registry mounts only the areas
// in view, and an area scrolled back into view is mounted afresh.
test("only visible framed areas mount, and scrolling back remounts the first area", { timeout: 120_000 }, async t => {
  const p = await open(t); if (!p) return;
  const { browser, child } = p;
  // Different widths and distinct targets identify the places (connection-need enforces one active card per target); each row is as tall as the view, so one place shows at a time.
  const widths = [360, 380, 400, 420, 440, 460];
  const api = `/projects/${browser.projectId}/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51`;
  const targets = await Promise.all(widths.map(async (width, index) => {
    const record_key = index === 0 ? p.source : (await p.client.post<{ source: { source_id: string } }>(api + "/sources/accounts", { service: "github", name: `Card source ${width}` })).source.source_id;
    return { width, target: { kind: "slot", slot_id: "github", record_key } };
  }));
  await child.evaluate(`(() => {
    const list = document.body.appendChild(document.createElement("div"));
    list.id = "scrolling-areas";
    list.style.cssText = "position:fixed;top:20px;left:20px;width:520px;height:360px;overflow:auto";
    ${JSON.stringify(targets)}.forEach(({ width, target }) => {
      const row = list.appendChild(document.createElement("div"));
      row.style.height = list.clientHeight + "px";
      const slot = row.appendChild(document.createElement("div"));
      slot.style.width = width + "px";
      pageHost.connectionNeed(slot, target).catch(() => undefined);
    });
    return true;
  })()`);
  const mounted = `[...document.querySelectorAll("[data-framed-area]")].map(holder =>
    holder.checkVisibility({ visibilityProperty: true }) && holder.querySelector(${JSON.stringify(CARD)}) ? Math.round(holder.querySelector(${JSON.stringify(CARD)}).getBoundingClientRect().width) : 0
  ).filter(width => width > 0).sort((a, b) => a - b)`;
  const waitForWidths = (expected: number[]) => browser.waitFor(`${mounted}.join(",") === "${expected.join(",")}"`);
  await waitForWidths([360]);
  await browser.evaluate(`window.firstFramedArea = document.querySelector(${JSON.stringify(CARD)}); true`);

  // The plugin's own scroll container now shows only the sixth place.
  await child.evaluate(`(() => { const list = document.getElementById("scrolling-areas"); list.scrollTop = list.scrollHeight; })()`);
  await waitForWidths([460]);
  assert.equal(await browser.evaluate("window.firstFramedArea.isConnected"), false, "the first area went when it left the view");

  await child.evaluate(`document.getElementById("scrolling-areas").scrollTop = 0`);
  await waitForWidths([360]);
  assert.equal(await browser.evaluate(`document.querySelector(${JSON.stringify(CARD)}) !== window.firstFramedArea`), true, "and is mounted afresh");
  await browser.waitFor(`document.querySelector(${JSON.stringify(CARD + " [data-framed-control]")})`);
  assert.deepEqual(await p.writes(), [], "mounting and unmounting write nothing");
});

// S-plugin-connection-card ASC-71: smallest window room clamping, fixed header line visibility, forged/flapping/under-floor refusal.

/** Between the page's reports of its box and the card: `window.__forge.room` replaces the room each report names, once a frame. */
const FORGE = `(() => {
    if (window.top !== window) return;
    const desc = Object.getOwnPropertyDescriptor(MessagePort.prototype, "onmessage");
    const forge = window.__forge = { room: undefined, port: null, handler: null, last: null, frame: 0 };
    const rewrite = message => {
      const room = typeof forge.room === "function" ? forge.room(forge.frame) : forge.room;
      return forge.room === undefined || !message.box ? message : { ...message, box: { ...message.box, room } };
    };
    Object.defineProperty(MessagePort.prototype, "onmessage", {
      configurable: true,
      get() { return desc.get.call(this); },
      set(fn) {
        if (typeof fn !== "function") { desc.set.call(this, fn); return; }
        desc.set.call(this, function (event) {
          const msg = event?.data;
          if (msg?.type === "connection-need-layout") {
            forge.port = this; forge.handler = fn; forge.last = msg;
            return fn.call(this, new MessageEvent("message", { data: rewrite(msg) }));
          }
          return fn.call(this, event);
        });
      },
    });
    const each = () => {
      forge.frame++;
      if (forge.port && forge.handler && forge.last) {
        forge.handler.call(forge.port, new MessageEvent("message", { data: rewrite(forge.last) }));
      }
      requestAnimationFrame(each);
    };
    requestAnimationFrame(each);
  })();`;
const PLACE = "#small-window-card";

type Page = { evaluate: <T = unknown>(expression: string) => Promise<T>; waitFor: (expression: string) => Promise<unknown> };

/**
 * As a person would: bring the platform's connection card wholly into view and let it hold still past its steady time (framed-area §3.3),
 * since a press while it still moves or is partly hidden is refused. "Wholly in view" is the gate's own measure (`framed-area.ts`
 * `wholeInView`): inside the window, the plugin frame's box and every clipping box above the card in the workbench (the pane body scrolls
 * on a short window), so the card is scrolled into view in the workbench too, not only in the page.
 */
async function holdCardStill(browser: Page, page: Page): Promise<void> {
  const card = JSON.stringify("[data-connection-need-area]");
  const frames = "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))";
  const still = `(() => {
    const area = document.querySelector(${card}), holder = area?.parentElement, frame = holder?.parentElement?.querySelector("iframe");
    if (!area || !holder || holder.hidden || !frame || area.hasAttribute("data-unready") || getComputedStyle(holder).visibility === "hidden") return false;
    const box = area.getBoundingClientRect(), own = frame.getBoundingClientRect();
    let room = { left: Math.max(own.left, 0), top: Math.max(own.top, 0), right: Math.min(own.right, innerWidth), bottom: Math.min(own.bottom, innerHeight) };
    for (let node = holder.parentElement; node && node !== document.documentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.overflowX === "visible" && style.overflowY === "visible") continue;
      const clip = node.getBoundingClientRect();
      room = { left: Math.max(room.left, clip.left), top: Math.max(room.top, clip.top), right: Math.min(room.right, clip.right), bottom: Math.min(room.bottom, clip.bottom) };
    }
    return box.height > 0 && box.left >= room.left - .5 && box.top >= room.top - .5 && box.right <= room.right + .5 && box.bottom <= room.bottom + .5;
  })()`;
  await page.evaluate(`document.querySelector("${PLACE}").scrollIntoView({ block: "center" })`);
  await browser.evaluate(frames);
  await browser.evaluate(`document.querySelector(${card})?.scrollIntoView({ block: "nearest", inline: "nearest" })`);
  // Each scroll is a move the area only notes on its next frame: wait for frames before judging it still, and judge again after more
  // frames, so a late layout from the page restarts the wait instead of meeting the press.
  await browser.evaluate(frames);
  await browser.waitFor(still);
  await browser.evaluate(frames);
  await browser.waitFor(still);
}

/**
 * Picks `account` on the connection card once it asks to choose, and waits for the page to hear it. On a low window the card's body
 * scrolls (framed-area §3.1), so the account's row is scrolled into the body's view first, then the card held still.
 */
async function pickAccountOnCard(browser: Page & { click: (selector: string) => Promise<unknown> }, page: Page, account: string): Promise<void> {
  const control = JSON.stringify(`[data-connection-need-area] [data-framed-control="use:${account}"]`);
  await browser.waitFor(`document.querySelector(${JSON.stringify("[data-connection-need-area]")})?.dataset.stage === "choose"`);
  await browser.evaluate(`document.querySelector(${control})?.scrollIntoView({ block: "nearest", inline: "nearest" })`);
  await holdCardStill(browser, page);
  await browser.click(`[data-connection-need-area] [data-framed-control="use:${account}"]`);
  await page.waitFor("window.cnOutcome?.startsWith('connected: ')");
}

/** The card a page asks for in its own scrolling box at the Desktop's smallest window, with one account to choose. */
async function smallestWindowCard(t: TestContext, forge = false) {
  const p = await open(t, forge ? FORGE : ""), { browser, child } = p, { command, sessionId } = browser;
  const account = withConnectorConnections(browser.homeDirectory, store => store.createToken({ serviceId: "github", displayName: "小窗口账号", token: "fixture-small-window-value" })).connection_id;
  const record = (await p.client.post<{ source: { source_id: string } }>(`/projects/${browser.projectId}/api/plugins/${builtinPluginUuid("feed")}/sources/accounts`, { service: "github", name: "Small window source" })).source.source_id;
  await command("Emulation.setDeviceMetricsOverride", { width: 460, height: 560, deviceScaleFactor: 1, mobile: false }, sessionId);
  await child.evaluate(`(() => {
    const box = document.body.appendChild(Object.assign(document.createElement("div"), { id: "small-window-page" }));
    box.style.cssText = "position:fixed;inset:0;z-index:2147483647;overflow:auto;background:Canvas";
    const place = box.appendChild(Object.assign(document.createElement("div"), { id: ${JSON.stringify(PLACE.slice(1))} }));
    pageHost.connectionNeed(place, ${JSON.stringify({ kind: "slot", slot_id: "github", record_key: record })})
      .then(outcome => { window.cnOutcome = outcome.status === "connected" ? "connected: " + outcome.account.label : outcome.status; }, error => { window.cnOutcome = "refused: " + error.message; });
  })()`);
  await browser.waitFor("document.querySelector('[data-connection-need-area]')?.dataset.stage === 'choose'");
  await child.waitFor(`(document.querySelector("${PLACE}")?.getBoundingClientRect().height ?? 0) > 0`);
  const frame = await browser.evaluate<number>("document.querySelector('[data-connection-need-area]').parentElement.parentElement.querySelector('iframe').getBoundingClientRect().height");
  assert.ok(frame < 432, `the window is low enough that the narrow step would not fit (frame ${frame})`);
  const settled = async () => {
    await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    const place = await child.evaluate<number>(`document.querySelector("${PLACE}").getBoundingClientRect().height`);
    await browser.waitFor(`(document.querySelector('[data-connection-need-area]')?.getBoundingClientRect().height ?? 0) === ${place}`);
    return place;
  };
  const pressAccount = async () => {
    const point = await browser.evaluate<{ x: number; y: number }>(`(() => { const area = document.querySelector('[data-connection-need-area]');
      const control = area.querySelector('[data-framed-control="use:${account}"]'), body = control.closest('[data-framed-scroll]');
      if (body) { const inner = control.getBoundingClientRect(), outer = body.getBoundingClientRect();
        if (inner.top < outer.top) body.scrollTop -= outer.top - inner.top; else if (inner.bottom > outer.bottom) body.scrollTop += inner.bottom - outer.bottom; }
      window.__pressUnready = null;
      addEventListener('pointerdown', () => { window.__pressUnready = area.hasAttribute('data-unready'); }, { capture: true, once: true });
      const box = control.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
    await command("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y }, sessionId);
    await command("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 }, sessionId);
    await command("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 }, sessionId);
    return browser.evaluate<boolean | null>("window.__pressUnready");
  };
  return { p, browser, child, account, record, frame, settled, pressAccount };
}

test("ASC-71 at the Desktop's smallest window (460×560) the connection card is no taller than the room the frame and the page's own scrolling box show, so an account can be picked on it, with what will use it in sight however its middle scrolls", { timeout: 90_000 }, async t => {
  const card = await smallestWindowCard(t);
  const place = await card.settled();
  assert.ok(place <= card.frame, `the card fits in the frame (card ${place}, frame ${card.frame})`);
  const origin = await card.browser.evaluate<{ fixed: boolean; inside: boolean; text: string; sizes: string }>(`(() => {
    const area = document.querySelector('[data-connection-need-area]'), line = area.querySelector('.connection-need-area__scope'), body = area.querySelector('[data-framed-scroll]');
    body.scrollTop = body.scrollHeight;
    const own = area.getBoundingClientRect(), box = line.getBoundingClientRect();
    const sizes = [area, area.querySelector('[data-framed-area-head]'), body, area.querySelector('[data-framed-area-foot]')].map(part => Math.round(part.getBoundingClientRect().height) + (part === body ? "/" + body.scrollHeight : "")).join(" ");
    return { fixed: Boolean(line.closest('[data-framed-area-head]')) && !line.closest('[data-framed-scroll]'), inside: box.top >= own.top - .5 && box.bottom <= own.bottom + .5 && box.height > 0, text: line.textContent, sizes };
  })()`);
  assert.equal(origin.fixed, true, "what will use the account is in the fixed header");
  assert.equal(origin.inside, true, `scrolled to the end, it still shows whole (${origin.sizes})`);
  const say = pageTextForPacks("zh", [shippedPagePack("workbench", "zh")]);
  assert.equal(origin.text, say("workbench.connection-need-card.only-source-uses"));
  await pickAccountOnCard(card.browser, card.child, card.account);
  const { connection } = await card.p.client.get<{ connection: { connection_id: string } | null }>("/api/settings/connectors/plugin-slots/record?"
    + new URLSearchParams({ project: card.browser.projectId!, plugin_id: builtinPluginUuid("feed"), slot_id: "github", record_key: card.record }));
  assert.equal(connection?.connection_id, card.account);
});

// BL-connection-card-key-origin-fixed-head: the key and other-account steps carry the account step's line in the fixed header too. A taller
// header raises the card's floor (`framed-area.ts`), so each step is measured at this window's card, and the key step, reached as a
// person reaches it, is scrolled to the bottom with that line still whole and its buttons still pressed.
test("ASC-71 at the smallest window every step that hands over a key or an account still fits with what will use it in the fixed header, and the key step scrolled to its end shows that line whole with its buttons working", { timeout: 120_000 }, async t => {
  const card = await smallestWindowCard(t);
  const { browser, child } = card;
  const AREA = "[data-connection-need-area]";
  const place = await card.settled();
  const width = await browser.evaluate<number>(`document.querySelector(${JSON.stringify(AREA)}).getBoundingClientRect().width`);
  // Each step's markup at this card's width and height, beside the live card: its floor is the fixed parts and the least of the middle.
  const say = pageTextForPacks("zh", [shippedPagePack("workbench", "zh")]);
  const slot = { kind: "slot", slot_id: "github", record_key: "source-1" } as const;
  const accounts = [{ connection_id: "a", account_label: "小窗口账号", display_name: "GitHub" }];
  const read = { service_title: "GitHub", connection: { label: "小窗口账号" } };
  const steps: Array<[string, ConnectionNeedView]> = [
    ["choose", { stage: "choose", target: slot, accounts }],
    ["saved", { stage: "saved", target: slot, accounts: [] }],
    ["other", { stage: "other", target: slot, accounts, other: { label: "另一个账号" } }],
    ["refused key", { stage: "key", target: slot, accounts: [], danger: true, note: say("common.connection-need.not-connected-nothing-changed-here") }],
    ["key", { stage: "key", target: slot, accounts: [] }],
  ].map(([name, more]) => [name as string, { note: "", danger: false, busy: false, answered: false, read, ...(more as Partial<ConnectionNeedView>) } as ConnectionNeedView]);
  const markups = Object.fromEntries(steps.map(([name, view]) => [name, connectionNeedHtml(say, "信息流", view as ConnectionNeedView & { read: NonNullable<ConnectionNeedView["read"]> })]));
  const floors = await browser.evaluate<Record<string, { fixed: number; least: number; head: number }>>(`(() => {
    const live = document.querySelector(${JSON.stringify(AREA)}), out = {};
    for (const [name, html] of Object.entries(${JSON.stringify(markups)})) {
      const area = document.createElement("div");
      area.className = live.className;
      area.style.cssText = "position:fixed;left:-10000px;top:0;width:${width}px;height:${place}px";
      area.innerHTML = html; document.body.append(area);
      const body = area.querySelector("[data-framed-scroll]");
      out[name] = { fixed: area.getBoundingClientRect().height - body.clientHeight, least: Math.min(${BODY_LEAST}, body.scrollHeight), head: area.querySelector("[data-framed-area-head]").getBoundingClientRect().height };
      area.remove();
    }
    return out;
  })()`);
  for (const [name, { fixed, least, head }] of Object.entries(floors)) {
    t.diagnostic(`${name}: header ${Math.round(head)}, floor ${Math.round(fixed + least)} of ${place}`);
    assert.ok(fixed + least <= place, `the ${name} step fits the smallest window's card (header ${head}, fixed ${fixed}, least middle ${least}, card ${place})`);
  }
  const line = async () => browser.evaluate<{ fixed: boolean; inside: boolean; text: string; sizes: string }>(`(() => {
    const area = document.querySelector(${JSON.stringify(AREA)}), line = area.querySelector('.connection-need-area__scope'), body = area.querySelector('[data-framed-scroll]');
    body.scrollTop = body.scrollHeight;
    const own = area.getBoundingClientRect(), box = line.getBoundingClientRect();
    const sizes = [area, area.querySelector('[data-framed-area-head]'), body, area.querySelector('[data-framed-area-foot]')].map(part => Math.round(part.getBoundingClientRect().height) + (part === body ? "/" + body.scrollHeight : "")).join(" ");
    return { fixed: Boolean(line.closest('[data-framed-area-head]')) && !line.closest('[data-framed-scroll]'), inside: box.top >= own.top - .5 && box.bottom <= own.bottom + .5 && box.height > 0, text: line.textContent, sizes };
  })()`);
  const chosen = await line();
  // Every service here signs in with the browser first; the Host answers this one with a pasted key instead.
  await browser.evaluate(`(() => { const fetch = window.fetch; window.fetch = async function (input, init) {
    let body = null; try { body = JSON.parse(init && init.body); } catch { body = null; }
    if (!body || body.operation !== "prepare") return fetch.apply(this, arguments);
    const read = await (await fetch.call(this, input, { ...init, body: JSON.stringify({ operation: "read", target: body.target }) })).json();
    return new Response(JSON.stringify({ ...read, authorization: { authorization_id: "small-window", status: "prepared", url: "", method: "token" } }), { status: 200, headers: { "content-type": "application/json" } }); }; })()`);
  // As a person would: the card held still in view before each press (a press while it still moves is refused, framed-area §3.3).
  await browser.evaluate(`document.querySelector(${JSON.stringify(AREA + ' [data-framed-control="connect"]')}).scrollIntoView({ block: "nearest" })`);
  await holdCardStill(browser, child);
  await browser.click(`${AREA} [data-framed-control="connect"]`);
  await browser.waitFor(`document.querySelector(${JSON.stringify(AREA)})?.dataset.stage === "key"`);
  const pasted = await card.settled();
  assert.ok(pasted <= card.frame, `the key step fits in the frame (card ${pasted}, frame ${card.frame})`);
  const key = await line();
  assert.equal(key.fixed, true, "what will use the key is in the key step's fixed header");
  assert.equal(key.inside, true, `scrolled to the end, it still shows whole (${key.sizes})`);
  assert.equal(key.text, chosen.text, "the same sentence as the account step");
  // Its buttons still work: an empty key puts the person in the field; cancel folds the card and changes nothing.
  await holdCardStill(browser, child);
  await browser.click(`${AREA} [data-framed-area-foot] [data-framed-control="save"]`);
  await browser.waitFor("document.activeElement?.matches('[data-connection-need-key]') === true");
  assert.equal(await browser.evaluate<boolean>(`(() => { const area = document.querySelector(${JSON.stringify(AREA)}), line = area.querySelector('.connection-need-area__scope'), own = area.getBoundingClientRect(), box = line.getBoundingClientRect();
    return box.top >= own.top - .5 && box.bottom <= own.bottom + .5; })()`), true, "the field in focus does not push the line out of sight");
  await holdCardStill(browser, child);
  await browser.click(`${AREA} [data-framed-area-foot] [data-framed-control="cancel"]`);
  await browser.waitFor(`document.querySelector(${JSON.stringify(AREA)})?.dataset.stage === "line"`);
});

test("ASC-71 the room a page reports only lowers its connection card: more, zero, nonsense and a flapping room do not let a press through, and under the floor the card says the window is too small", { timeout: 120_000 }, async t => {
  const card = await smallestWindowCard(t, true);
  const { browser, child } = card;
  const forge = (room: string) => browser.evaluate(`(() => { window.__forge.room = ${room}; })()`);
  const honest = await card.settled();
  assert.equal(await browser.evaluate<boolean>("Boolean(window.__forge?.port && window.__forge?.last)"), true, "forge intercepted real connection-need-layout messages on the parent port");
  await forge("1e9");
  const measured = await card.settled();
  assert.ok(measured >= honest && measured <= card.frame && measured <= 432, `a larger room is not taken (honest ${honest}, forged ${measured}, frame ${card.frame})`);
  for (const nonsense of ["-5", "NaN", '"300"', "null", "{}"]) {
    await forge(nonsense);
    assert.equal(await card.settled(), measured, `a room of ${nonsense} is ignored`);
  }
  const parts = await browser.evaluate<{ fixed: number; least: number }>(`(() => { const area = document.querySelector('[data-connection-need-area]'), body = area.querySelector('[data-framed-scroll]');
    return { fixed: area.getBoundingClientRect().height - body.clientHeight, least: Math.min(${BODY_LEAST}, body.scrollHeight) }; })()`);
  const floor = parts.fixed + parts.least;
  const view = `(() => { const area = document.querySelector('[data-connection-need-area]'), holder = area.parentElement, frame = holder.parentElement.querySelector('iframe');
    const cut = (room, box) => ({ left: Math.max(room.left, box.left), top: Math.max(room.top, box.top), right: Math.min(room.right, box.right), bottom: Math.min(room.bottom, box.bottom) });
    let room = cut(frame.getBoundingClientRect(), { left: 0, top: 0, right: innerWidth, bottom: innerHeight });
    for (let node = holder.parentElement; node && node !== document.documentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.overflowX !== 'visible' || style.overflowY !== 'visible') room = cut(room, node.getBoundingClientRect());
    }
    const box = area.getBoundingClientRect();
    return { hidden: holder.hidden, cramped: !holder.querySelector('[data-framed-area-cramped]').hidden, top: box.top, height: box.height,
      whole: box.left >= room.left - .5 && box.top >= room.top - .5 && box.right <= room.right + .5 && box.bottom <= room.bottom + .5, below: room.bottom - box.top };
  })()`;
  await child.evaluate("(() => { const element = document.querySelector('#small-window-card'); element.after(Object.assign(document.createElement('div'), { style: `height:${innerHeight}px` })); element.scrollIntoView({ block: 'start' }); })()");
  await card.settled();
  const space = Math.floor((await browser.evaluate<{ below: number }>(view)).below);
  await forge("0");
  await browser.waitFor("document.querySelector('[data-connection-need-area]') === null");
  const high = Math.min(measured, space) - 4, low = high - 4;
  t.diagnostic(`measured ${measured}, space ${space}, floor ${floor}, flapping ${low}/${high}`);
  assert.ok(low > floor, `both flapping heights are above the card's floor (${low} and ${high}, floor ${floor}, measured ${measured}, space ${space})`);
  await forge(`frame => frame % 2 ? ${low} : ${high}`);
  // Looked at frame by frame: the card may come and go once as it starts to flap. The forge replays the page's last report, which can
  // still be the box from before the room of 0 (the page has not yet answered the 0 height): the card mounts on it, the page's report
  // of its emptied element unmounts it, and its report at the new height mounts it again. A frame without the card is not the two in a
  // row; it does not end the look. Counted in frames, not in time, so a slow runner gives it as many looks as a fast one.
  await browser.evaluate(`new Promise((resolve, reject) => {
    const near = (a, b) => Math.abs(a - b) < .5;
    let last = null, frames = 0;
    const seen = [];
    const look = () => {
      const now = document.querySelector('[data-connection-need-area]') ? ${view} : null, ok = Boolean(now) && !now.hidden && !now.cramped && now.whole;
      seen.push(JSON.stringify(now));
      if (ok && last && near(now.top, last.top) && [now.height, last.height].some(height => near(height, ${low})) && [now.height, last.height].some(height => near(height, ${high}))) {
        resolve(true); return;
      }
      if (++frames >= 240) { reject(new Error('the flapping card was not wholly in view for two frames in a row: ' + seen.slice(-6).join(' '))); return; }
      last = ok ? now : null; requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  })`);
  assert.equal(await browser.evaluate<boolean>("document.querySelector('[data-framed-area-cramped]').hidden"), true, "the card is above its floor: it does not say the window is too small");
  assert.equal(await card.pressAccount(), true, "the card was not ready when the pointer went down");
  await browser.waitFor("/位置刚发生变化/.test(document.querySelector('[data-connection-need-area] [role=status]')?.textContent ?? '')");
  assert.equal(await browser.evaluate<string>("document.querySelector('[data-connection-need-area]').dataset.stage"), "choose", "a press on a card that keeps moving binds nothing");
  assert.equal(await child.evaluate<string>("window.cnOutcome ?? ''"), "", "the page heard no answer");
  const under = Math.floor(parts.fixed + parts.least / 2);
  assert.ok(under > 0 && under < floor, `a room under the floor (${under}, floor ${floor})`);
  await forge(String(under));
  await browser.waitFor("document.querySelector('[data-framed-area-cramped]')?.hidden === false");
  assert.equal(await browser.evaluate<boolean>("document.querySelector('[data-connection-need-area]').inert"), true);
  assert.match(await browser.evaluate<string>("document.querySelector('[data-framed-area-cramped]').textContent"), /窗口过小/);
  await browser.evaluate(`new Promise(resolve => setTimeout(resolve, ${STEADY_MS + 200}))`);
  await card.pressAccount();
  await browser.evaluate(`new Promise(resolve => setTimeout(resolve, ${STEADY_MS * 0.6}))`);
  assert.equal(await browser.evaluate<string>("document.querySelector('[data-connection-need-area]').dataset.stage"), "choose", "a press on a card under its floor binds nothing");
  await browser.evaluate("(() => { const forge = window.__forge; forge.room = undefined; forge.handler.call(forge.port, new MessageEvent('message', { data: forge.last })); })()");
  await browser.waitFor("document.querySelector('[data-framed-area-cramped]')?.hidden === true");
  await pickAccountOnCard(browser, child, card.account);
});

for (const finish of ["connected", "cancelled"] as const) test(`Sign-in recovery: retry the same authorization until ${finish}`, { timeout: 90_000 }, async t => {
  const card = await smallestWindowCard(t), { browser, child } = card;
  const area = "[data-connection-need-area]", control = (name: string) => `${area} [data-framed-control=${name}]`;
  const press = async (name: string) => {
    await browser.waitFor(`document.querySelector('${control(name)}')?.checkVisibility()`);
    await browser.evaluate(`document.querySelector('${control(name)}').scrollIntoView({ block: 'nearest' })`);
    await holdCardStill(browser, child);
    await browser.click(control(name));
  };
  await card.settled();
  await browser.evaluate(`(() => {
    const real = window.fetch;
    Object.assign(window, { starts: 0, visits: 0, reads: 0, cancels: 0, answer: "pending" });
    window.molisWorkOpenExternalUrl = async () => { visits++; if (window.rejectOpen) throw new Error("refused"); };
    window.fetch = async (input, init) => {
      const path = new URL(input?.url ?? input, location.href).pathname;
      if (path.endsWith("/api/host/plugin-page-connection")) {
        const { operation } = JSON.parse(init.body);
        if (operation === "prepare") return Response.json({ service_id: "github", service_title: "GitHub",
          authorization: { authorization_id: "setup", method: "oauth" } });
        if (operation === "read" && answer === "connected") return Response.json({ connection: { label: "Example", state: "connected" } });
      }
      if (path.endsWith("/methods/oauth/start")) return Response.json({ authorization_id: "pending-" + (++starts), authorization_url: "https://example.invalid/sign-in" });
      if (path.includes("/connectors/authorizations/pending-")) {
        if (init?.method === "DELETE") { cancels++; return Response.json({}); }
        reads++;
        if (answer === "offline") throw new TypeError("offline");
        if (answer === "held") await new Promise(resolve => { window.deliver = resolve; });
        if (typeof answer === "number") return Response.json({ error: { message: "Unavailable" } }, { status: answer });
        return Response.json({ status: answer, expires_at: Date.now() + 60000 });
      }
      return real(input, init);
    };
  })()`);
  if (finish === "cancelled") await browser.evaluate("window.rejectOpen = true");
  await press("connect");
  await browser.waitFor("reads === 1 && visits === 1");
  if (finish === "cancelled") {
    const error = `document.querySelector('${area} .is-error')`;
    await browser.waitFor(error);
    await press("reopen");
    await browser.waitFor(`visits === 2 && ${error}`);
    await browser.evaluate("window.rejectOpen = false");
    await press("reopen");
    await browser.waitFor(`visits === 3 && !(${error})`);
  }
  const lost = `document.querySelector('${control("recheck")}') && document.querySelector('${area} .is-error')`;
  const focus = (answer: string | number) => browser.evaluate(`window.answer = ${JSON.stringify(answer)}; window.dispatchEvent(new Event("focus"))`);
  await focus("offline");
  await browser.waitFor(lost);
  await browser.evaluate("window.answer = 503");
  for (const reads of [3, 4]) {
    await press("recheck");
    await browser.waitFor(`reads === ${reads} && ${lost}`);
  }
  assert.deepEqual(await browser.evaluate("[starts, visits]"), [1, finish === "cancelled" ? 3 : 1]);
  if (finish === "connected") {
    await browser.evaluate("window.answer = 'connected'");
    await press("recheck");
    await child.waitFor("window.cnOutcome === 'connected: Example'");
    assert.deepEqual(await browser.evaluate("[starts, visits, cancels]"), [1, 1, 0]);
  } else {
    await browser.evaluate("window.answer = 404");
    await press("recheck");
    await browser.waitFor(`!document.querySelector('${control("recheck")}') && document.querySelector('${control("connect")}')`);
    await browser.evaluate("window.answer = 'held'");
    await press("connect");
    await browser.waitFor("typeof window.deliver === 'function'");
    await press("cancel");
    await child.waitFor("window.cnOutcome === 'cancelled'");
    await browser.evaluate("window.answer = 'connected'; deliver()");
    await browser.waitFor("cancels === 1");
    await holdCardStill(browser, child);
    assert.equal(await child.evaluate("window.cnOutcome"), "cancelled");
    assert.equal(await browser.evaluate("starts"), 2);
  }
});
