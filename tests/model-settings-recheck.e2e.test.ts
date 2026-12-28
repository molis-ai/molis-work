import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { startModelStandIn } from "./fixtures/model-stand-in.js";
import { pageText } from "./fixtures/page-text.js";

const chrome = sharedGoalChrome();
const key = "stand-in-retry-key-0123456789";
const name = "Loopback provider";
const draft = "/settings/models?new=1&template=deepseek";

for (const scenario of ["repeated", "editing", "account", "closing", "returning", "success"] as const) {
  test(`ASC-62 a delayed model check only retries the same open form once (${scenario})`, { timeout: 60_000 }, async t => {
    const service = await startModelStandIn(key);
    t.after(() => service.close());
    const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
    if (!browser) return;
    const { command, sessionId, evaluate, waitFor, navigate, click, origin, web } = browser;
    const dialog = scenario === "closing" || scenario === "returning";
    const address = dialog ? "/plugins/" + SHELF_PLUGIN_ID : draft;
    await navigate(() => command("Page.navigate", { url: origin + address }, sessionId));
    const open = async () => {
      await waitFor("document.querySelector('[data-home-model-settings]')");
      await evaluate(`document.dispatchEvent(new CustomEvent('molis-work:open-settings-path', {
        detail: { href: ${JSON.stringify(draft)} }, cancelable: true
      }))`);
      await waitFor("document.querySelector('[data-home-model-settings]').open && !document.querySelector('[data-home-model-content]').hasAttribute('aria-busy')");
    };
    if (dialog) await open();
    await waitFor("document.querySelector('[data-model-api-key]')?.checkVisibility()");
    // Let the page schedule its own retry, but advance just that timer. A successful second attempt uses the real Host and provider.
    await evaluate(`(() => {
      const request = window.molisWorkRequest, timer = window.setTimeout;
      const root = document.querySelector('[data-model-settings]');
      const probe = window.probe = { timers: [], attempts: [], root, fill(selector, value) {
        const field = root.querySelector(selector);
        field.value = value;
        field.dispatchEvent(new Event('input', { bubbles: true }));
      } };
      probe.fill('[data-model-base-url]', ${JSON.stringify(service.baseUrl)});
      probe.fill('[data-model-name]', ${JSON.stringify(name)});
      probe.fill('[data-model-api-key]', ${JSON.stringify(key)});
      window.setTimeout = (run, wait, ...args) => {
        const id = timer(run, wait, ...args);
        if (wait === 60_000 && root.querySelector('[data-model-limited]')?.hidden === false) {
          clearTimeout(id);
          probe.timers.push(() => run(...args));
        }
        return id;
      };
      window.molisWorkRequest = Object.assign(async (path, init) => {
        if (path.startsWith('/api/settings/models/') && init?.method === 'POST') {
          probe.attempts.push(init.body.check_connection);
          if (${scenario === "returning"}) await new Promise(resolve => probe.release = resolve);
          if (probe.attempts.length === 1 || ${scenario !== "success"}) {
            throw Object.assign(new Error('service busy'), { code: 'model_provider.rate_limited' });
          }
        }
        return request(path, init);
      }, request);
    })()`);
    await click("[data-model-save-check]");
    if (scenario === "returning") {
      await waitFor("probe.release");
      await click("[data-home-model-close]");
      await waitFor("!document.querySelector('[data-home-model-settings]').open");
      await open();
      await evaluate("probe.release()");
      await waitFor("!probe.root.hasAttribute('aria-busy')");
      assert.equal(await evaluate("probe.root.isConnected"), true);
      assert.equal(await evaluate("probe.timers.length"), 0, "a late 429 cannot schedule a retry on a reopened form");
      assert.deepEqual(await evaluate("probe.attempts"), [true]);
      assert.deepEqual(service.requests, []);
      return;
    }
    await waitFor("probe.timers.length && !probe.root.hasAttribute('aria-busy')");
    assert.deepEqual(await evaluate("probe.attempts"), [true]);
    const providers = async () => (await web.get<{ providers: { display_name: string }[] }>("/api/settings/models")).providers;
    assert.deepEqual(await providers(), []);
    if (scenario === "editing") await evaluate("probe.fill('[data-model-name]', 'Second provider')");
    if (scenario === "account") await evaluate("window.molisWorkRequest.token = () => 'new-session'; void 0");
    if (scenario === "closing") {
      await click("[data-home-model-close]");
      await waitFor("!document.querySelector('[data-home-model-settings]').open");
      assert.equal(await evaluate("probe.root.isConnected"), true);
    }
    await evaluate("probe.timers[0]()");
    await waitFor("!probe.root.hasAttribute('aria-busy')", 20_000);
    if (scenario === "success") {
      assert.deepEqual((await providers()).map(item => item.display_name), [name]);
      assert.ok(service.requests.length > 0);
      assert.deepEqual(await evaluate("probe.attempts"), [true, true]);
    } else {
      assert.deepEqual(await evaluate("probe.attempts"), scenario === "repeated" ? [true, true] : [true]);
      assert.equal(await evaluate("probe.timers.length"), 1, "a second 429 must not start another timer");
      assert.deepEqual(await providers(), []);
      assert.deepEqual(service.requests, []);
      if (scenario === "repeated") {
        assert.equal(await evaluate("document.querySelector('[data-model-limited] strong').textContent"),
          pageText("zh")("workbench.settings-models.name-says-too-many-requests-out-credit", { name }));
        assert.equal(await evaluate("document.querySelector('[data-model-limited] p').textContent"),
          pageText("zh")("workbench.settings-models.recheck-manually"));
        await click("[data-model-recheck]");
        await waitFor("probe.attempts.length === 3 && !probe.root.hasAttribute('aria-busy')");
        assert.equal(await evaluate("probe.timers.length"), 2, "a manual retry can start a new wait");
      }
    }
  });
}

for (const locale of ["zh", "en", "ja"] as const) {
  test(`ASC-62 a refused saved connection and a service that requires a key use the appropriate field (${locale})`, { timeout: 75_000 }, async t => {
    const service = await startModelStandIn(key);
    t.after(() => service.close());
    const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
    if (!browser) return;
    const { homeDirectory, web, command, sessionId, navigate, evaluate, waitFor, click, origin } = browser;
    const other = withConnectorConnections(homeDirectory, store => store.createToken({
      serviceId: "model-api", displayName: "Alternative", token: randomUUID(),
    }));
    await web.post("/api/settings/models/stand-in", {
      display_name: name, base_url: service.baseUrl, api_format: "openai-chat-completions", enabled: true, prompt_cache: "off",
      models: [{ model_id: "primary", enabled: true }], api_key: key, check_connection: true,
    });
    const providers = async () => (await web.get<{ providers: unknown[] }>("/api/settings/models")).providers;
    const saved = await providers();
    const next = encodeURIComponent("/settings/models?provider=stand-in");
    await navigate(() => command("Page.navigate", { url: `${origin}/locale?lang=${locale}&next=${next}` }, sessionId));
    await waitFor("document.querySelector('[data-model-connection]')?.closest('.model-field')?.checkVisibility()");
    await evaluate(`(() => {
      const field = document.querySelector('[data-model-connection]');
      field.value = ${JSON.stringify(other.connection_id)};
      if (!field.value) throw new Error('The other saved connection did not load');
      for (const type of ['input', 'change']) field.dispatchEvent(new Event(type, { bubbles: true }));
    })()`);
    const say = pageText(locale);
    const check = async (selector: string, expected: string) => {
      await click("[data-model-save-check]");
      await waitFor("document.querySelector('[data-model-status]')?.hasAttribute('data-failed') && !document.querySelector('[data-model-settings]').hasAttribute('aria-busy')", 20_000);
      await waitFor("document.querySelector('[data-model-key-error]')?.checkVisibility()");
      await waitFor("document.querySelector('[data-model-key-error]').closest('.model-field').contains(document.activeElement)");
      assert.deepEqual(await evaluate(`(() => {
        const field = document.querySelector(${JSON.stringify(selector)});
        const note = field.closest('.model-field').querySelector('[data-model-key-error]');
        return [note?.textContent, note?.checkVisibility(), field.getAttribute('aria-invalid')];
      })()`), [expected, true, "true"]);
      assert.deepEqual(await providers(), saved);
    };
    await check("[data-model-connection]", say("workbench.settings-models.name-refused-selected-key", { name }));
    await click(".model-advanced > summary");
    await evaluate("document.querySelector('[data-model-no-key]').click()");
    await click(".model-advanced > summary");
    await check("[data-model-no-key]", say("workbench.settings-models.name-refused-without-key", { name }));
    assert.equal(service.requests.at(-1)?.offeredKey, "");
  });
}
