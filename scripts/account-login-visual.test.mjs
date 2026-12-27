// LOGIN-02..07, LOGIN-09. Real installation, anonymous browser, remote capabilities and a synthetic credential failure.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createDesktopWebHost } from "@molis-ai/molis-work-app-desktop";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { trialAccountConfig } from "../examples/personal-trial-tools/mock-auth.mjs";
const home = await mkdtemp(join(tmpdir(), "work-login-"));
const output = resolve(".impeccable/qa/review/login-alignment");
await mkdir(output, { recursive: true });
process.env.MOLIS_WORK_SECRET_BACKEND = "file";
process.env.MOLIS_WORK_ENCRYPTION_KEY = "";
let capabilities = 0,
  entries = 0,
  starts = 0,
  browser,
  page;
const auth = createServer(async (req, res) => {
  const id = randomUUID();
  if (req.url.startsWith("/api/v1/auth/capabilities")) {
    capabilities++;
    await new Promise((resolve) => setTimeout(resolve, 450));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        data: { methods: ["ACCOUNT_PASSWORD", "EMAIL_CODE", "PHONE_OTP", "GOOGLE", "GITHUB"] },
        requestId: id,
      }),
    );
  } else {
    await new Promise((resolve) => setTimeout(resolve, 350));
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code: "INVALID_CREDENTIALS" }, requestId: id }));
  }
});
const listen = async (server) => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return "http://127.0.0.1:" + server.address().port;
};
const server = createDesktopWebHost({ ptyClientFilePath: () => join(process.cwd(), "dist/web/pty-client.js") })({
  homeDirectory: home,
  controlToken: randomUUID(),
});
server.prependListener("request", (req) => {
  if (req.url.split("?")[0] === "/") entries++;
  if (req.method === "POST" && req.url.startsWith("/api/personal/login?entry=1")) starts++;
});
const metrics = [];
try {
  const origin = await listen(server);
  process.env.MOLIS_WORK_ACCOUNT_CONFIG = JSON.stringify(
    trialAccountConfig(await listen(auth), origin, "work", "web-test"),
  );
  browser = await ChromeHarness.start(join(home, "chrome"));
  assert.ok(browser);
  page = await browser.page();
  await page.command("Page.enable");
  await page.command("Page.addScriptToEvaluateOnNewDocument", {
    source: `window.shifts=[];new PerformanceObserver(list=>{for(const e of list.getEntries())if(!e.hadRecentInput)shifts.push(e.value);}).observe({type:'layout-shift',buffered:true})`,
  });
  const goto = async () => {
    const before = entries;
    await Promise.all([
      browser.event("Page.domContentEventFired"),
      page.command("Page.navigate", { url: origin + "/?accountEntry=1" }),
    ]);
    await page.wait("Boolean(document.querySelector('section.account-card input[name=address]'))");
    await page.wait("Boolean(document.querySelector('.account-form button[type=submit]:enabled'))");
    assert.equal(entries, before + 1);
    assert.equal(await page.evaluate("location.search"), "?accountEntry=1");
    assert.equal(await page.evaluate("!!document.querySelector('dialog[open]')"), false);
    await page.evaluate("document.fonts.ready.then(()=>true)");
  };
  const bounds = () =>
    page.evaluate(
      `['.account-card','.account-social','.account-form button[type=submit]'].map(selector=>{const b=document.querySelector(selector).getBoundingClientRect();return [b.top,b.height,b.left,b.right]})`,
    );
  // The main login layout flows with the fields shown by each method.
  const withinViewport = async (width) => {
    const [card, , submit] = await bounds();
    for (const [, boxHeight, left, right] of [card, submit]) {
      assert.ok(boxHeight > 0 && left >= 0 && right <= width);
    }
  };
  const mode = async (n) => {
    await page.click(".account-modes button:nth-child(" + n + ")");
    await page.wait(
      "document.querySelector('.account-modes button:nth-child(" + n + ")').getAttribute('aria-pressed')==='true'",
    );
  };
  const capture = (name) => page.screenshot(join(output, name + ".png"));
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
    [680, 900],
  ])
    for (const theme of ["light", "dark"]) {
      await page.viewport(width, height);
      await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
      await page.command("Network.clearBrowserCache");
      await goto();
      if ((await page.evaluate("document.documentElement.dataset.resolvedTheme")) !== theme)
        await page.click("[data-account-theme]");
      const prefix = width + "-" + theme + "-";
      assert.equal(await page.evaluate("document.documentElement.dataset.resolvedTheme"), theme);
      assert.equal(await page.evaluate("document.querySelectorAll('.account-social button svg').length"), 2);
      const geometry = await bounds();
      assert.ok(geometry[0][2] >= 0 && geometry[0][3] <= width);
      await capture(prefix + "password");
      await page.click(".account-reveal");
      assert.equal(await page.evaluate("document.querySelector('[name=password]').type"), "text");
      await page.click(".account-reveal");
      await mode(2);
      await capture(prefix + "email");
      await withinViewport(width);
      await mode(3);
      await page.fill(".account-form input[name=address]", "+86 138 0013 8000");
      assert.equal(await page.evaluate("document.querySelector('input[name=address]').value"), "13800138000");
      await capture(prefix + "phone");
      await withinViewport(width);
      await mode(1);
      await withinViewport(width);
      await page.fill("input[name=address]", "preview@example.test");
      await page.click(".mw-disclosure summary");
      await page.click(".mw-disclosure summary");
      assert.equal(await page.evaluate("document.querySelector('input[name=address]').value"), "preview@example.test");
      const cls = await page.evaluate("shifts.reduce((sum,x)=>sum+x,0)");
      metrics.push({ width, height, theme, cls, geometry });
      console.log(JSON.stringify(metrics.at(-1)));
      assert.ok(cls <= 0.01);
      assert.equal(starts, metrics.length - 1);
      await page.evaluate(
        `{const call=window.molisWorkRequest;window.molisWorkRequest=Object.assign(async(...args)=>{const result=await call(...args);if(result?.loginAttempt)window.testAttempt=result.loginAttempt;return result;},call);}`,
      );
      await page.fill("input[name=password]", "synthetic-invalid-input");
      await page.click(".account-form button[type=submit]");
      await page.wait("Boolean(document.querySelector('.account-form button[data-loading]'))");
      await page.wait("Boolean(document.querySelector('.account-message')?.textContent)");
      await capture(prefix + "error");
      assert.equal(await page.evaluate("document.activeElement.getAttribute('aria-invalid')"), "true");
      // Release only the attempt created by this test before a new document opens.
      await page.evaluate(
        `(async()=>{await molisWorkRequest('/api/personal/login-cancel?attempt='+window.testAttempt,{body:{},control:true});})()`,
      );
    }
  // LOGIN-07 Remembering the identifier is opt-in and revoking it clears it immediately.
  await page.evaluate("localStorage.setItem('molis-work:remembered-identifier','someone@example.test')");
  await goto();
  assert.equal(await page.evaluate("document.querySelector('input[name=address]').value"), "someone@example.test");
  assert.equal(await page.evaluate("document.querySelector('input[name=remember]').checked"), true);
  await page.click("input[name=remember]");
  assert.equal(await page.evaluate("localStorage.getItem('molis-work:remembered-identifier')"), null);
  assert.equal(capabilities, 1);
  for (const [tag, label] of [
    ["en", "Email code"],
    ["ja", "メール確認コード"],
    ["zh", "邮箱验证码"],
  ]) {
    await Promise.all([
      browser.event("Page.domContentEventFired"),
      page.evaluate(
        "document.querySelector('[data-account-language]').value='" +
          tag +
          "';document.querySelector('[data-account-language]').dispatchEvent(new Event('change'))",
      ),
    ]);
    await page.wait(
      "document.querySelector('.account-modes button:nth-child(2)')?.textContent===" + JSON.stringify(label),
    );
    await capture("language-" + tag);
  }
  await writeFile(join(output, "metrics.json"), JSON.stringify({ metrics, capabilities, entries, starts }, null, 2));
  console.log("PASS LOGIN-02..07/09");
} catch (error) {
  if (page) {
    await page.screenshot(join(output, "failure.png")).catch(() => {});
    console.log(await page.evaluate("document.body.innerText.slice(0,400)").catch(() => ""));
  }
  throw error;
} finally {
  await browser?.close();
  for (const s of [server, auth]) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
  await rm(home, { recursive: true, force: true });
}
