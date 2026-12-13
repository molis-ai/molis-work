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
import { completeInstallationLogin } from "./fixtures/installation-login.js";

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
  return { browser, page, origin };
}

test("standalone sign-in retries an unavailable method list and uses only the offered methods", { timeout: 60_000 }, async t => {
  let methods: string[] = [];
  const auth = createServer((request, response) => {
    if (!request.url?.startsWith("/api/v1/auth/capabilities?")) return response.writeHead(404).end();
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: { methods }, requestId: crypto.randomUUID() }));
  });
  const entry = await openEntry(t, auth, (origin, authOrigin) => JSON.stringify(trialAccountConfig(authOrigin, origin, "work", "web-test")));
  if (!entry) return;
  const { browser, page, origin } = entry;
  await Promise.all([
    browser.event("Page.frameNavigated", ({ frame }) => new URL((frame as { url: string }).url).searchParams.get("accountEntry") === "1"),
    page.command("Page.navigate", { url: origin + "/" }),
  ]);
  await page.wait("document.querySelector('.account-message')?.textContent && document.querySelector('[data-account-entry-retry]')?.checkVisibility()");
  assert.equal(await page.evaluate("document.activeElement?.hasAttribute('data-account-entry-retry')"), true);
  assert.equal(await page.evaluate("document.querySelector('.account-form input')"), null);

  methods = ["PHONE_OTP"];
  await page.click("[data-account-entry-retry]");
  await page.wait("document.activeElement?.matches('.account-form input[type=tel]')");
  assert.equal(await page.evaluate("document.querySelector('dialog[open], input[type=password]')"), null);
  const visibleMethods = "[...document.querySelectorAll('.login-methods button')].filter(button => button.checkVisibility())";
  assert.equal(await page.evaluate(visibleMethods + ".length"), 0);
  assert.equal(await page.evaluate("document.querySelector('.account-message').textContent"), "");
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

  methods = ["ACCOUNT_PASSWORD", "PHONE_OTP"];
  await page.command("Page.reload");
  await page.wait("document.querySelector('.account-form input[type=password]')?.checkVisibility()");
  const switchMethod = ".account-modes button:not([hidden])[aria-pressed=false]";
  assert.equal(await page.evaluate(visibleMethods + ".length"), 1, "only the alternative is offered");
  await page.click(switchMethod);
  await page.wait("document.activeElement?.matches('.account-form input[type=tel]')");
  assert.equal(await page.evaluate(visibleMethods + ".length"), 1);
  await page.click(switchMethod);
  await page.wait("document.querySelector('.account-form input[type=password]')?.checkVisibility()");
});

test("a confirmed standalone sign-in shows the expanded name before the first journey loads, once", { timeout: 90_000 }, async t => {
  const auth = accountPeer();
  const entry = await openEntry(t, auth.server, auth.configure);
  if (!entry) return;
  const { browser, page, origin } = entry;
  // Hold the form on retry while the same window finishes sign-in using the public installation flow.
  await page.command("Network.enable");
  await page.command("Network.setBlockedURLs", { urls: ["*/api/account/auth/capabilities*"] });
  await Promise.all([
    browser.event("Page.frameNavigated", ({ frame }) => new URL((frame as { url: string }).url).searchParams.get("accountEntry") === "1"),
    page.command("Page.navigate", { url: origin + "/" }),
  ]);
  await page.wait("document.querySelector('[data-account-entry-retry]')?.checkVisibility()");
  await page.command("Network.setBlockedURLs", { urls: [] });
  const result = await completeInstallationLogin(async (path, init) => {
    const options = { control: true, headers: init?.headers, body: JSON.parse(String(init?.body)) };
    return Response.json(await page.evaluate(`molisWorkRequest(${JSON.stringify(path)}, ${JSON.stringify(options)})`));
  }, await page.evaluate<string>("location.href"));
  assert.equal(result.status, 200);
  // Waiting for the final state misses a second typing sequence, especially in still mode.
  await page.command("Page.addScriptToEvaluateOnNewDocument", { source: `
    new MutationObserver((changes, observer) => {
      const mark = document.querySelector('#cx-app .opening [data-wordmark]');
      if (!mark) return;
      window.firstOpening = { state: mark.dataset.state, loading: mark.closest('#cx-app').ariaBusy };
      observer.disconnect();
    }).observe(document, { childList: true, subtree: true });
  ` });
  await Promise.all([
    browser.event("Page.frameNavigated", ({ frame }) => {
      const url = new URL((frame as { url: string }).url);
      return url.origin === origin && !url.searchParams.has("accountLogin");
    }, 30_000),
    page.click("[data-account-entry-retry]"),
  ]);
  await page.wait("document.querySelector('[data-action=intro-next]') && document.readyState === 'complete'");
  assert.deepEqual(await page.evaluate("window.firstOpening"), { state: "done", loading: "true" }, "show the complete name while the journey is still loading");
  await Promise.all([browser.event("Page.loadEventFired"), page.command("Page.reload")]);
  await page.wait("document.querySelector('[data-action=intro-next]')");
  assert.equal(await page.evaluate("window.firstOpening.loading"), "false", "refresh does not replay the login handoff");
});
