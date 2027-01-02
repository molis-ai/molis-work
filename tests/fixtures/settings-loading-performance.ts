import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { release } from "node:os";
import type { TestContext } from "node:test";
import { bindManagedAccount } from "@molis-ai/molis-work-service-models";
import type { ChromeHarness, ChromePage } from "@molis-ai/molis-work-test-kit/browser";
import { openTestHome } from "./test-home.js";

export type Section = "models" | "subscription";
export type Scenario = "cold" | "script-only" | "reuse" | "expired";
export type Layout = "panel600" | "touch390";
export const managed = "/api/settings/models/managed";
export const billing = "/api/settings/subscription/";
export const overview = "subscriptions", balance = "credits/balance", plans = "catalog/plans";
export const ledger = "credits/ledger", next = ledger + "?cursor=more";
export const first = [overview, balance, plans, ledger];
const unrelatedBundles = ["/assets/molis-work-capabilities.js", "/assets/molis-work-kit.js"];
const sync = "https://sync.example.test";
const epoch = () => performance.timeOrigin + performance.now();
// A refresh of the same offer must keep the original service and credit dates.
const startsAt = Date.now() - 86_400_000;

export function payload(version: number, ownerId = "alice") {
  const subject = { ownerId, ownerKind: "USER", product: "WORK" };
  const plan = {
    ...subject, planId: "pro", planVersion: 1, tierRank: 2, name: "Pro", currency: "CNY", monthlyPriceMinor: "800",
    yearlyPriceMinor: "8000", monthlyCredits: "5000000000",
    entitlements: { syncEnabled: false, storageLimitBytes: "1073741824", historyRetentionDays: "30", seatLimit: null },
  };
  const period = {
    ...plan, planName: ownerId + "-" + version, interval: "MONTH",
    startsAt, endsAt: startsAt + 30 * 86_400_000,
  };
  const row = (prefix: string) => ({
    id: prefix + version, kind: "GRANT", occurredAt: period.startsAt,
    deltaAvailable: "100000000", deltaConsumed: "0", deltaReserved: "0",
  });
  return {
    status: { available_credits: version + "25000000" },
    [overview]: { ...subject, currentPeriod: period, futurePeriod: null },
    [balance]: { ...subject, available: String(10 + version) + "00000000", granted: "5000000000",
      reserved: "0", currentCreditPeriod: { startsAt, expiresAt: period.endsAt } },
    [plans]: { items: [plan] },
    [ledger]: { items: [row("first")], nextCursor: "more" },
    [next]: { items: [row("last")], nextCursor: null },
  };
}

interface Call {
  path: string;
  start: number;
  end?: number;
  reply?: (response: Response) => void;
}

// Observe real HTTP at the Host and gate only its outbound sync transport. In
// particular the list preheat and the browser GET cannot bypass the real cache.
export async function loadingSession(t: TestContext, chrome: ChromeHarness, layout: Layout, checkedUrl?: string) {
  const home = await openTestHome(t);
  const project = await home.createProject("Settings timing");
  await home.web.post("/api/settings/models/timing", {
    display_name: "Local provider", base_url: checkedUrl ?? "https://api.example.test/v1", api_format: "openai-chat-completions",
    enabled: true, prompt_cache: "off", api_key: "synthetic-timing-key", check_connection: !!checkedUrl,
    models: [{ model_id: "one", enabled: true }, { model_id: "two", enabled: true }, { model_id: "three", enabled: true }],
  });
  const context = await chrome.context();
  t.after(() => context.close());
  const page = await context.page();
  const mobile = layout === "touch390";
  await page.viewport(mobile ? 390 : 1360, mobile ? 844 : 1000, mobile);
  if (mobile) await page.command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await page.command("Page.enable");
  const destination = "/projects/" + project.project_id + "/";
  await page.command("Page.navigate", { url: home.origin + destination });
  await page.wait("document.readyState === 'complete' && globalThis.molisWorkBindModelSettings && document.querySelector('[data-directory-panel=settings] [data-settings-section=models]')");
  const environment = await page.evaluate(`(() => {
    performance.setResourceTimingBufferSize(3000);
    const navigation = performance.getEntriesByType("navigation")[0];
    return { userAgent: navigator.userAgent, language: document.documentElement.lang, width: innerWidth, height: innerHeight,
      touch: navigator.maxTouchPoints, dpr: devicePixelRatio, workbenchLoadMs: navigation.loadEventEnd,
      workbenchObservedReadyMs: performance.now() };
  })()`);
  const open = (name: string) => page.evaluate(`document.dispatchEvent(new CustomEvent('molis-work:open-settings-path',
    { cancelable: true, detail: { href: ${JSON.stringify("/settings/" + name)} } }))`);
  assert.equal(await open("appearance"), false);
  await page.wait("document.querySelector('[data-work-surface=settings] [data-settings-panel=appearance]')?.checkVisibility()");
  await page.evaluate(`(() => {
    const request = window.molisWorkRequest;
    window.decoded = [];
    window.molisWorkRequest = Object.assign((path, init) => {
      const result = request(path, init);
      if (path.startsWith('/api/settings/')) result.then(() => decoded.push(path), () => {});
      return result;
    }, request);
  })()`);
  if (!mobile) {
    // Size the workbench's reading column, leaving the navigation and controls intact.
    await page.evaluate(`document.querySelector('[data-work-surface=settings] [data-settings-stage-body]')
      .closest('.tab-pane-body,.tab-workspace-exclusive').style.setProperty('--mw-page-width', '600px')`);
  }
  const events = new EventEmitter();
  const calls: Call[] = [];
  const paths = () => calls.map(call => call.path);
  const pending = () => calls.filter(call => call.reply && !call.end).map(call => call.path).sort();
  const wait = async (...targets: string[]) => {
    const timeout = AbortSignal.timeout(6_000);
    try {
      while (!targets.every(path => calls.some(call => call.path === path && !call.end))) {
        await once(events, "change", { signal: timeout });
      }
    } catch (error) {
      throw new Error(JSON.stringify({ targets, pending: pending(), paths: paths() }), { cause: error });
    }
  };
  const finish = (path: string, data: unknown) => {
    const matches = calls.filter(call => call.path === path && call.reply && !call.end);
    assert.equal(matches.length, 1, JSON.stringify({ path, pending: pending() }));
    const call = matches[0];
    call.end = epoch();
    call.reply!(Response.json(path === "status" ? data : { data }));
  };
  home.server.prependListener("request", (request, response) => {
    const url = new URL(request.url!, home.origin);
    if (!url.pathname.startsWith("/settings/") && !url.pathname.startsWith("/api/settings/") &&
        !url.pathname.startsWith("/assets/molis-work-settings-") && url.pathname !== "/api/voice/settings" &&
        !unrelatedBundles.includes(url.pathname)) return;
    const call: Call = { path: url.pathname + url.search, start: epoch() };
    calls.push(call);
    response.once("finish", () => { call.end = epoch(); });
    events.emit("change");
  });
  const keys = ["MOLIS_WORK_SYNC_ORIGIN", "MOLIS_WORK_SYNC_LOCAL", "MOLIS_WORK_ACCOUNT_CONFIG"];
  const saved = keys.map(key => process.env[key]);
  const native = globalThis.fetch;
  const now = Date.now;
  let offset = 0;
  const advance = async (ms: number) => {
    offset += ms;
    await page.evaluate(`{ const previous = Date.now; Date.now = () => previous() + ${ms}; void 0 }`);
  };
  let unbind = () => {};
  const account = (userId: string) => {
    unbind();
    const controller = new AbortController();
    const lease = { userId, applicationId: "work", authOrigin: "https://auth.test",
      signal: controller.signal, assertCurrent() { controller.signal.throwIfAborted(); },
      async accessToken() { return "test-only-token"; } };
    const drop = bindManagedAccount(home.home, { lease, assertCurrent: lease.assertCurrent });
    unbind = () => { controller.abort(); drop(); };
  };
  t.after(() => {
    unbind();
    for (const call of calls) if (call.reply && !call.end) call.reply(new Response(null, { status: 503 }));
    keys.forEach((key, i) => {
      if (saved[i] === undefined) delete process.env[key];
      else process.env[key] = saved[i];
    });
  });
  process.env.MOLIS_WORK_SYNC_ORIGIN = sync;
  delete process.env.MOLIS_WORK_SYNC_LOCAL;
  delete process.env.MOLIS_WORK_ACCOUNT_CONFIG;
  t.mock.method(Date, "now", () => now() + offset);
  t.mock.method(globalThis, "fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== sync) return native(input, init);
    const path = url.pathname === "/v1/ai/status" ? "status" : url.pathname.slice("/v1/billing/".length) + url.search;
    const gate = Promise.withResolvers<Response>();
    calls.push({ path, start: epoch(), reply: gate.resolve });
    events.emit("change");
    return gate.promise;
  });
  account("alice");
  const env = { platform: process.platform, os: release(), arch: process.arch, node: process.version, layout, browser: environment };
  t.diagnostic("SETTINGS_ENV " + JSON.stringify(env));
  return { home, page, open, account, advance, calls, paths, wait, pending, finish, destination };
}
export type LoadingSession = Awaited<ReturnType<typeof loadingSession>>;

export async function input(page: ChromePage, selector: string, touch: boolean) {
  const point = await page.evaluate(`(async () => {
    const button = document.querySelector(${JSON.stringify(selector)});
    button.scrollIntoView({block:'center', inline:'center', behavior:'instant'});
    await new Promise(requestAnimationFrame);
    const rect = button.getBoundingClientRect();
    if (!${touch}) button.focus();
    return {x: rect.x + rect.width / 2, y: rect.y + rect.height / 2};
  })()`);
  if (touch) {
    await page.command("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await page.command("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else {
    for (const type of ["keyDown", "keyUp"]) {
      await page.command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13,
        ...(type === "keyDown" ? { text: "\r" } : {}) });
    }
  }
}

export interface Sample {
  layout: Layout;
  section: Section;
  scenario: Scenario;
  iteration: number;
  localMs: number;
}

interface Resource { path: string; start: number; end: number; bytes: number }
interface Reading {
  localMs: number;
  epoch: number;
  panelWidth: number;
  reused: boolean;
  viewport: number;
  touch: number;
}

// All clocks in the DOM trace are relative to the same click. No CDP polling
// time in the interactive measurement, and no Date.now() jumps in the trace.
async function switchPanel(page: ChromePage, section: Section, version: number) {
  return page.evaluate<Reading>(`(async () => {
    const section = '${section}', model = section === 'models', version = ${version};
    const stage = document.querySelector('[data-work-surface=settings] [data-settings-stage-body]');
    const panel = () => stage.querySelector('[data-settings-panel=' + section + ']');
    const panels = globalThis.timingPanels ??= {};
    const previous = panels[section];
    const trigger = document.querySelector(model
      ? '[data-directory-panel=settings] [data-settings-section=models]'
      : '[data-model-settings] [data-managed-subscribe]');
    if (!trigger || panel() || previous?.isConnected) throw Error('Missing switch or panel already attached');
    const start = performance.now();
    trigger.click();
    const elapsed = () => performance.now() - start;
    const marks = {};
    const visible = node => node?.checkVisibility({opacityProperty:true, visibilityProperty:true}) && node.getClientRects().length;
    const observe = () => {
      const root = panel();
      if (!root) return;
      const find = selector => root.querySelector(selector);
      const credit = find('[data-managed-available]');
      if (visible(credit) && credit.textContent.includes(version + '.25')) marks.credits ??= elapsed();
      const title = find('.sub-hero-title h2');
      if (visible(title) && title.textContent === 'alice-' + version) marks.overview ??= elapsed();
      const balance = find('[data-balance] strong');
      if (visible(balance) && balance.textContent === String(10 + version)) marks.balance ??= elapsed();
      if (visible(find('details[data-id=first' + version + ']'))) marks.first ??= elapsed();
      if (visible(find('details[data-id=last' + version + ']')) && !find('.sub-pager-loading')) marks.filled ??= elapsed();
    };
    const observer = new MutationObserver(observe);
    observer.observe(stage, {subtree:true, childList:true, characterData:true, attributes:true});
    globalThis.timing = { marks, finish() {
      observer.disconnect();
      const resources = performance.getEntriesByType('resource').filter(r => r.startTime >= start).flatMap(r => {
        const url = new URL(r.name);
        if (!url.pathname.startsWith('/settings/') && !url.pathname.startsWith('/assets/molis-work-settings-') &&
            !url.pathname.startsWith('/api/settings/') && url.pathname !== '/api/voice/settings' &&
            !${JSON.stringify(unrelatedBundles)}.includes(url.pathname)) return [];
        return [{path:url.pathname + url.search, start:r.startTime-start, end:r.responseEnd-start, bytes:r.transferSize}];
      });
      return {marks, resources};
    }};
    let scrolled = null;
    while (elapsed() < 6000) {
      await new Promise(requestAnimationFrame);
      const root = panel();
      const find = selector => root?.querySelector(selector);
      const control = find(model ? '.model-settings-head [data-model-choose]' : '[data-type=CHAT]');
      if (!visible(control) || control.disabled || control.closest('[inert]')) continue;
      const box = control.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width/2, box.y + box.height/2);
      if (!control.contains(hit)) {
        // A populated overview can move the filters below the fold on a phone.
        // Include scrolling and the next frame in the measured interval and
        // require a real, unobstructed hit on the same control afterwards.
        if (!model && innerWidth === 390 && !scrolled) {
          scrolled = { top: box.top, left: box.left, height: innerHeight, hit: hit?.tagName };
          control.scrollIntoView({block:'center', inline:'center', behavior:'instant'});
        }
        continue;
      }
      if (!model && !visible(find('[data-overview] [role=status],.sub-hero'))) continue;
      observe();
      control.click();
      const changed = model ? visible(find('[data-model-resume]')) && document.activeElement?.matches('[data-model-template]')
        : find('[data-type=CHAT]')?.ariaPressed === 'true';
      if (!changed) continue;
      const localMs = elapsed();
      find(model ? '[data-model-resume]' : '[data-type=ALL]').click();
      if (model ? !visible(control) : find('[data-type=ALL]').ariaPressed !== 'true') throw Error('Interaction did not reverse');
      panels[section] = root;
      return { localMs, scrolled, epoch:performance.timeOrigin + start, reused:previous === root,
        panelWidth:root.getBoundingClientRect().width, viewport:innerWidth, touch:navigator.maxTouchPoints };
    }
    throw Error('No visible bound control in ' + section + ': ' + JSON.stringify({ marks, scrolled }));
  })()`);
}

export async function measurePanel(t: TestContext, session: LoadingSession, samples: Sample[],
  layout: Layout, iteration: number, scenario: Scenario, section: Section) {
  const { page, calls, pending, wait, finish } = session;
  const start = calls.length;
  const miss = scenario === "cold" || scenario === "script-only";
  const version = scenario === "expired" ? 2 : 1;
  const values = payload(version);
  const local = await switchPanel(page, section, version);
  const sample = { layout, iteration, scenario, section, localMs: local.localMs };
  const current = () => calls.slice(start);
  const complete = (key: string) => page.wait("timing.marks." + key + " !== undefined", { pollMs: 5 });
  const reads: string[] = [];
  try {
    assert.equal(local.reused, !miss);
    if (layout === "panel600") assert.equal(Math.round(local.panelWidth), 600);
    else {
      assert.equal(local.viewport, 390);
      assert.ok(local.touch > 0);
    }
    if (section === "models") {
      if (scenario !== "reuse") {
        await wait("status", managed);
        assert.deepEqual(pending(), ["status"]);
        reads.push(managed);
        if (miss) {
          const preheat = current().find(call => call.path === "status")!;
          assert.ok(preheat.start <= current().find(call => call.path === managed)!.start);
          assert.ok(await page.evaluate("!!document.querySelector('[data-managed-pending]')"));
        }
        finish("status", values.status);
      }
      await complete("credits");
    } else {
      if (scenario !== "reuse") {
        const expected = miss ? first : [overview, balance, ledger];
        await wait(...expected);
        assert.deepEqual(pending(), [...expected].sort());
        reads.push(...expected.map(path => billing + path), billing + next);
        if (iteration % 2 === 1) {
          finish(ledger, values[ledger]);
          await page.wait(`decoded.filter(path => path === '${billing + ledger}').length === ${version}`);
          assert.equal(await page.evaluate("timing.marks.first"), undefined);
          finish(overview, values[overview]);
        } else {
          finish(overview, values[overview]);
          await complete("overview");
          assert.equal(await page.evaluate("timing.marks.first"), undefined);
          finish(ledger, values[ledger]);
        }
        // No balance, catalog or cursor reply can be required for the first row.
        await complete("first");
        await wait(next);
        assert.deepEqual(pending(), (miss ? [plans, balance, next] : [balance, next]).sort());
        finish(balance, values[balance]);
        await complete("balance");
        finish(next, values[next]);
        await complete("filled");
        if (miss) {
          finish(plans, values[plans]);
          await page.wait("document.querySelector('[data-do=plans]')?.disabled === false");
        }
      }
      for (const key of ["overview", "balance", "first", "filled"]) await complete(key);
    }
    assert.deepEqual(pending(), []);
    assert.deepEqual(current().filter(call => call.path.startsWith(billing) || call.path.startsWith(managed))
      .map(call => call.path).sort(), reads.sort());
    assert.equal(current().filter(call => call.reply).length, reads.length);
    if (scenario === "reuse") assert.deepEqual(current().filter(call => call.path.startsWith("/api/")), []);
    samples.push(sample);
  } finally {
    const trace = await page.evaluate<{ marks: Record<string, number>; resources: Resource[] }>("timing.finish()");
    const host = current().map(call => ({ path: call.path, start: call.start - local.epoch,
      end: call.end === undefined ? null : call.end - local.epoch }));
    t.diagnostic("SETTINGS_SAMPLE " + JSON.stringify({ ...sample, ...local, ...trace, host }));
    const html = trace.resources.filter(r => r.path.split("?")[0] === "/settings/" + section);
    const bundle = trace.resources.filter(r => r.path === "/assets/molis-work-settings-" + section + ".js");
    for (const requests of [trace.resources, host]) {
      assert.deepEqual(requests.filter(r => unrelatedBundles.includes(r.path.split("?")[0])), [],
        section + " must be usable without capabilities or Kit");
    }
    assert.equal(html.length, miss ? 1 : 0);
    if (miss) assert.deepEqual(new URLSearchParams(html[0].path.split("?")[1]).getAll("embed"), ["1"]);
    assert.equal(bundle.length, scenario === "cold" ? 1 : 0);
    if (scenario === "cold") {
      assert.ok(bundle[0].bytes > 0 && host.some(call => call.path === bundle[0].path), "cold script must cross HTTP");
      assert.ok(bundle[0].start < html[0].end && html[0].start < bundle[0].end, "bundle and HTML did not overlap");
    }
  }
}

/** A person's machine answers within 100 ms. The shared CI runners are slower and differ from one another by a third (the same
 * panel took 80 ms on one and 115 ms on the next), so there the limit only catches a page that waits for something it should not. */
const LIMIT_MS = process.env.CI === "true" ? 200 : 100;

export function reportSamples(t: TestContext, samples: Sample[], repetitions: number) {
  const missing: string[] = [];
  for (const layout of ["panel600", "touch390"]) for (const section of ["models", "subscription"]) {
    for (const scenario of ["cold", "script-only", "reuse", "expired"]) {
      const group = samples.filter(s => s.section === section && s.scenario === scenario && s.layout === layout);
      const raw = group.map(s => s.localMs);
      const sorted = raw.toSorted((a, b) => a - b);
      const n = raw.length;
      if (n !== repetitions) missing.push([layout, section, scenario, n].join("/"));
      t.diagnostic("SETTINGS_SUMMARY " + JSON.stringify({ layout, section, scenario, n, raw,
        median: n ? (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2 : null,
        p95: sorted[Math.ceil(n * 0.95) - 1] ?? null, over: group.filter(s => s.localMs >= LIMIT_MS) }));
    }
  }
  assert.deepEqual({ missing, violations: samples.filter(s => !(s.localMs < LIMIT_MS)) }, { missing: [], violations: [] });
}
