import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createDesktopWebHost } from "@molis-ai/molis-work-app-desktop";
import { trialAccountConfig } from "../examples/personal-trial-tools/mock-auth.mjs";
import { accountPeer } from "./fixtures/account-peer.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

async function openEntry(t: TestContext, auth: Server, configure: (origin: string, authOrigin: string) => string) {
  const browser = await chrome.harness();
  if (!browser) { t.skip("Requires a test browser"); return; }
  const context = await browser.context();
  const home = await mkdtemp(join(tmpdir(), "account-entry-"));
  const previous = process.env.MOLIS_WORK_ACCOUNT_CONFIG;
  const host = createDesktopWebHost({ ptyClientFilePath: () => join(process.cwd(), "dist/web/pty-client.js") })({
    homeDirectory: home, controlToken: "synthetic-login-entry-test-control",
  });
  t.after(async () => {
    await context.close();
    for (const server of [host, auth]) {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    if (previous === undefined) delete process.env.MOLIS_WORK_ACCOUNT_CONFIG;
    else process.env.MOLIS_WORK_ACCOUNT_CONFIG = previous;
    await rm(home, { recursive: true, force: true });
  });
  const origin = await listen(host);
  process.env.MOLIS_WORK_ACCOUNT_CONFIG = configure(origin, await listen(auth));
  const page = await context.page();
  await page.viewport(390, 620);
  await page.command("Page.enable");
  return { browser, context, page, origin };
}

/** Auth as the sign-in page first meets it: the public list of methods and nothing else. */
const methodList = (methods: () => string[]) => createServer((request, response) => {
  if (!request.url?.startsWith("/api/v1/auth/capabilities?")) return response.writeHead(404).end();
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ data: { methods: methods() }, requestId: crypto.randomUUID() }));
});
const configuration = (origin: string, authOrigin: string) => JSON.stringify(trialAccountConfig(authOrigin, origin, "work", "web-test"));
/** With nobody signed in, the home address takes the person to sign in. */
const arrive = ({ browser, page, origin }: NonNullable<Awaited<ReturnType<typeof openEntry>>>) => Promise.all([
  browser.event("Page.frameNavigated", ({ frame }) => new URL((frame as { url: string }).url).searchParams.get("accountEntry") === "1"),
  page.command("Page.navigate", { url: origin + "/" }),
]);
/** The line under the form has the colour an error has everywhere else. */
const red = `(() => {
  const probe = document.createElement('i');
  probe.style.color = 'var(--red)';
  const message = document.querySelector('.account-message');
  message.after(probe);
  const same = getComputedStyle(message).color === getComputedStyle(probe).color;
  probe.remove();
  return same;
})()`;
/** The other ways to sign in, as the person sees them: the one in use is not among them. */
const alternatives = "[...document.querySelectorAll('.login-methods button')].filter(button => button.checkVisibility())";
/** What belongs in a field sits inside its box, level with it. */
const inside = (part: string) => `(() => {
  const box = document.querySelector('.account-input:has(${part}) .mw-input').getBoundingClientRect(), own = document.querySelector('${part}').getBoundingClientRect();
  return own.left >= box.left && own.right <= box.right && Math.abs((own.top + own.bottom - box.top - box.bottom) / 2) < 1;
})()`;

test("standalone sign-in retries an unavailable method list and uses only the offered methods", { timeout: 60_000 }, async t => {
  let methods: string[] = [];
  const entry = await openEntry(t, methodList(() => methods), configuration);
  if (!entry) return;
  const { page } = entry;
  await arrive(entry);
  await page.wait("document.querySelector('.account-message')?.textContent && document.querySelector('.account-form button')?.checkVisibility()");
  assert.equal(await page.evaluate(red), true, "what went wrong is told in red");
  assert.equal(await page.evaluate("document.querySelector('.login-methods').checkVisibility()"), false, "no heading over methods that could not be read");
  assert.equal(await page.evaluate("document.querySelectorAll('.account-form button').length"), 1);
  assert.equal(await page.evaluate("document.activeElement?.matches('.account-form button')"), true);
  assert.equal(await page.evaluate("document.querySelector('.account-form input')"), null);

  methods = ["PHONE_OTP"];
  await page.click(".account-form button");
  await page.wait("document.activeElement?.matches('.account-form input[type=tel]')");
  await page.wait("document.querySelector('.account-form button[type=submit]')?.disabled === false");
  assert.equal(await page.evaluate("document.querySelector('dialog[open], input[type=password]')"), null);
  assert.equal(await page.evaluate(alternatives + ".length"), 0);
  assert.equal(await page.evaluate("document.querySelector('.login-methods').checkVisibility()"), false, "with one way to sign in there are no others to head");
  assert.equal(await page.evaluate("document.querySelector('.account-message').textContent"), "");
  assert.equal(await page.evaluate("document.querySelector('.account-message').hasAttribute('data-error')"), false);
  await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
  await page.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape" });
  await page.fill(".account-form input[type=tel]", "13800000000");
  assert.equal(await page.evaluate("document.querySelector('.account-form').checkValidity()"), false);
  await page.click(".account-form input[type=checkbox]");
  assert.equal(await page.evaluate("document.querySelector('.account-form').checkValidity()"), true);
  for (const [width, height] of [[320, 440], [1024, 640], [1440, 900]] as const) {
    await page.viewport(width, height);
    assert.equal(await page.evaluate(`(() => {
      const mark = document.querySelector('.opening-copy [data-wordmark]').getBoundingClientRect();
      const form = document.querySelector('.login-sheet').getBoundingClientRect();
      return innerWidth > 760 ? mark.right < form.left : mark.bottom < form.top;
    })()`), true, `Brand and login stay separate at ${width}×${height}`);
    assert.equal(await page.evaluate("document.querySelector('.account-form input[type=tel]').value"), "13800000000");
    assert.equal(await page.evaluate(`(() => {
      const submit = document.querySelector('.account-form button[type=submit]');
      submit.scrollIntoView({block:'center'});
      const box = submit.getBoundingClientRect();
      return box.x >= 0 && box.right <= innerWidth && box.y >= 0 && box.bottom <= innerHeight &&
        submit.contains(document.elementFromPoint(box.x + box.width/2, box.y + box.height/2));
    })()`), true, `Submit reachable at ${width}×${height}`);
  }
});

test("the sign-in language menu opens below its button and keeps the chosen language after reload", { timeout: 60_000 }, async t => {
  const entry = await openEntry(t, methodList(() => ["ACCOUNT_PASSWORD"]), configuration);
  if (!entry) return;
  const { page, browser } = entry;
  await arrive(entry);
  const ready = "document.querySelector('.account-form input[type=password]')?.checkVisibility() && document.querySelector('.account-form button[type=submit]:enabled')";
  await page.wait(ready);
  const trigger = ".arrival-tools [role=combobox]";
  const menu = ".arrival-tools .mw-menu[role=listbox]";
  const open = async () => {
    await page.click(trigger);
    await page.wait(`document.querySelector('${menu}')?.checkVisibility()`);
  };
  const aligned = () => page.wait(`(() => {
    const button = document.querySelector('${trigger}').getBoundingClientRect();
    const list = document.querySelector('${menu}').getBoundingClientRect();
    const gap = list.top - button.bottom;
    return gap > 0 && gap <= 8 && Math.abs(list.right - button.right) <= 1 &&
      list.left >= 0 && list.right <= innerWidth && list.bottom <= innerHeight;
  })()`, { describe: "'language menu at ' + innerWidth + 'px'" });
  await open();
  await aligned();
  for (const width of [1180, 320]) {
    await page.viewport(width, 620);
    await aligned();
  }
  await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
  await page.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape" });
  await page.wait(`!document.querySelector('${menu}').checkVisibility() && document.activeElement.matches('${trigger}')`);
  await open();
  const next = await page.evaluate("document.documentElement.lang") === "ja" ? "en" : "ja";
  await Promise.all([browser.event("Page.loadEventFired"), page.click(`${menu} [data-value="${next}"]`)]);
  await page.wait(ready);
  assert.equal(await page.evaluate("document.documentElement.lang"), next);
  assert.equal(await page.evaluate(alternatives + ".length"), 0);
  await open();
  assert.equal(await page.evaluate(`document.querySelector('${menu} [aria-selected=true]')?.dataset.value`), next);
});

test("the four other sign-in methods share one accessible icon row on desktop and narrow screens", { timeout: 60_000 }, async t => {
  const entry = await openEntry(t, methodList(() => ["ACCOUNT_PASSWORD", "EMAIL_CODE", "PHONE_OTP", "GOOGLE", "GITHUB"]), configuration);
  if (!entry) return;
  const { page } = entry;
  await arrive(entry);
  await page.wait("document.querySelector('.account-form input[type=password]')?.checkVisibility() && document.querySelector('.account-form button[type=submit]')?.disabled === false");
  // Drawn 28px with a mouse; a finger gets a 44px target (docs/design/DESIGN.md, Compact actions and Touch windows).
  const row = async (touch = false) => page.evaluate(`(() => {
    const buttons = ${alternatives};
    const rects = buttons.map(b => b.getBoundingClientRect());
    return buttons.length === 4 && new Set(buttons.map(b => b.title)).size === 4 &&
      buttons.every((b, i) => {
        const r = rects[i], svg = b.querySelector('svg');
        return b.title && b.textContent.trim() && !b.disabled && svg?.getBBox().width > 0 &&
          (${touch} ? r.width >= 44 : r.width === 28) && r.height === r.width && Math.abs(r.top - rects[0].top) <= 1 &&
          r.left >= (i ? rects[i - 1].right : 0) && r.right <= innerWidth;
      });
  })()`);
  for (const [width, touch] of [[1180, false], [390, false], [390, true], [320, true], [320, false]] as const) {
    await page.viewport(width, 760);
    await page.command("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: 1 });
    await page.wait(`matchMedia('(pointer: coarse)').matches === ${touch}`);
    assert.equal(await row(touch), true, `four labeled icons at ${width}px, touch=${touch}`);
  }
  await page.click(".account-modes button[aria-pressed=false]");
  await page.wait("document.querySelector('.account-form input[type=email]')?.checkVisibility()");
  assert.equal(await row(), true, "password replaces email in the same row");
  await page.click(".account-modes button:last-child");
  await page.wait("document.querySelector('.account-form input[type=tel]')?.checkVisibility()");
  assert.equal(await row(), true, "email returns when phone is in use");
});

test("the desktop entry offers email and both providers alongside password when Auth enables them", { timeout: 60_000 }, async t => {
  const entry = await openEntry(t, methodList(() => ["ACCOUNT_PASSWORD", "EMAIL_CODE", "GOOGLE", "GITHUB"]), configuration);
  if (!entry) return;
  const { page } = entry;
  await arrive(entry);
  await page.wait("document.querySelector('.account-form input[type=password]')?.checkVisibility() && document.querySelector('.account-form button[type=submit]')?.disabled === false");
  const providers = alternatives + ".filter(b => b.dataset.method && !b.disabled).map(b => b.dataset.method).sort()";
  assert.deepEqual(await page.evaluate(providers), ["GITHUB", "GOOGLE"]);
  const switchMethod = ".account-modes button:not([hidden])[aria-pressed=false]";
  await page.click(switchMethod);
  await page.wait("document.querySelector('.account-form input[type=email]')?.checkVisibility()");
  assert.deepEqual(await page.evaluate(providers), ["GITHUB", "GOOGLE"]);
  await page.click(switchMethod);
  await page.wait("document.querySelector('.account-form input[type=password]')?.checkVisibility()");
});

test("standalone sign-in offers the other methods beside the one in use", { timeout: 60_000 }, async t => {
  const entry = await openEntry(t, methodList(() => ["ACCOUNT_PASSWORD", "PHONE_OTP"]), configuration);
  if (!entry) return;
  const { page } = entry;
  await arrive(entry);
  await page.wait("document.querySelector('.account-form input[type=password]')?.checkVisibility() && document.querySelector('.account-form button[type=submit]')?.disabled === false");
  const switchMethod = ".account-modes button:not([hidden])[aria-pressed=false]";
  assert.equal(await page.evaluate(alternatives + ".length"), 1, "only the alternative is offered");
  assert.equal(await page.evaluate(inside(".account-reveal")), true, "the eye is in the password field");
  await page.click(switchMethod);
  await page.wait("document.activeElement?.matches('.account-form input[type=tel]')");
  assert.equal(await page.evaluate(inside(".account-prefix")), true, "+86 is in the phone field");
  assert.equal(await page.evaluate(alternatives + ".length"), 1);
  // Auth's answer to asking for a code; the form alone is under test here.
  await page.evaluate(`{
    const call = window.molisWorkRequest;
    window.molisWorkRequest = Object.assign(async (path, ...rest) => path.startsWith("/api/personal/login?") ? { loginUrl: "/?accountLogin=stub" }
      : path === "/api/account/auth/verification-codes" ? { data: { verificationId: "stub", retryAfterSeconds: 60 } } : call(path, ...rest), call);
  }`);
  await page.fill(".account-form input[type=tel]", "13800000000");
  await page.click(".account-form input[type=checkbox]");
  await page.click(".account-form button[type=submit]");
  await page.wait("document.querySelector('.account-form input[name=code]')?.checkVisibility()");
  // A mistyped number is one step back.
  await page.click(".account-back");
  await page.wait("document.querySelector('.account-form input[type=tel]')?.checkVisibility()");
  await page.click(switchMethod);
  await page.wait("document.querySelector('.account-form input[type=password]')?.checkVisibility()");
});

test("a confirmed standalone sign-in lands in the person's own space, and its first card opens the first run", { timeout: 90_000 }, async t => {
  const auth = accountPeer();
  const entry = await openEntry(t, auth.server, auth.configure);
  if (!entry) return;
  const { browser, page, origin } = entry;
  await arrive(entry);
  await page.wait("document.querySelector('.account-form input[type=password]')?.checkVisibility() && document.querySelector('.account-form button[type=submit]')?.disabled === false");
  assert.equal(await page.evaluate("new URL(location.href).searchParams.has('accountLogin')"), false, "showing the form begins no sign-in");
  await page.fill(".account-form input[name=address]", "alice@example.test");
  await page.fill(".account-form input[name=password]", "synthetic-disposable-password");
  await Promise.all([
    browser.event("Page.frameNavigated", ({ frame }) => {
      const url = new URL((frame as { url: string }).url);
      return url.origin === origin && !url.searchParams.has("accountEntry");
    }, 30_000),
    page.click(".account-form button[type=submit]"),
  ]);
  await page.wait("document.querySelector('[data-first-run-start]')?.checkVisibility() && document.readyState === 'complete'");
  assert.equal(await page.evaluate("location.pathname"), "/projects/personal/");
  await Promise.all([browser.event("Page.loadEventFired"), page.click("[data-first-run-start]")]);
  await page.wait("document.querySelector('.opening [data-wordmark]') && document.querySelector('[data-action=intro-next]')");
});

test("a sign-in that did not go through leaves the form usable after a reload, and a tab left on the form follows the sign-in", { timeout: 90_000 }, async t => {
  const auth = accountPeer();
  const entry = await openEntry(t, auth.server, auth.configure);
  if (!entry) return;
  const { context, page } = entry;
  const ready = "document.querySelector('.account-form input[type=password]')?.checkVisibility() && document.querySelector('.account-form button[type=submit]')?.disabled === false";
  const submit = async () => {
    await page.fill(".account-form input[name=address]", "alice@example.test");
    await page.fill(".account-form input[name=password]", "synthetic-disposable-password");
    await page.click(".account-form button[type=submit]");
  };
  await arrive(entry);
  await page.wait(ready);
  const second = await context.page();
  await second.command("Page.enable");
  await arrive({ ...entry, page: second });
  await second.wait(ready);

  await page.command("Page.bringToFront");
  await page.command("Network.enable");
  await page.command("Network.setBlockedURLs", { urls: ["*/api/account/auth/login/password*"] });
  await submit();
  await page.wait("document.querySelector('.account-message')?.textContent");
  assert.equal(await page.evaluate(red), true);
  await page.command("Network.setBlockedURLs", { urls: [] });
  await Promise.all([entry.browser.event("Page.loadEventFired"), page.command("Page.reload")]);
  await page.wait(ready);
  assert.equal(await second.evaluate("document.body.hasAttribute('data-account-entry')"), true, "an attempt that failed moves nobody");
  const followed = entry.browser.event("Page.frameNavigated", ({ frame }, session) =>
    session === second.sessionId && !new URL((frame as { url: string }).url).searchParams.has("accountEntry"), 30_000);
  await submit();
  await followed;
  for (const tab of [page, second]) await tab.wait("document.readyState === 'complete' && !document.body.hasAttribute('data-account-entry') && Boolean(document.querySelector('#mw-account-menu'))");
});
