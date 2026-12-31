import assert from "node:assert/strict";
import test from "node:test";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();

test("the account menu uses the host receipt and account forms cancel before saving", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, evaluate, waitFor, click, setViewport } = browser;
  await setViewport(390, 844, true);
  await command("Emulation.setTouchEmulationEnabled", { enabled: true }, sessionId);
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `{
    sessionStorage.setItem("molis-work-account-toast", "workbench.personal-account.signed-in");
    const send = window.fetch.bind(window);
    window.writes = [];
    window.fetch = async (url, init) => {
      const path = new URL(url, location.href).pathname;
      if (!path.startsWith("/api/account/")) return send(url, init);
      if (init?.method === "PATCH" || path === "/api/account/tenants" && init?.method === "POST") window.writes.push(path);
      const data = path === "/api/account/session" ? {state:"AUTHENTICATED", user:{displayName:"Ada"}, capabilities:[]}
        : path === "/api/account/tenant-creation-policy" ? {mode:"SELF_SERVICE"} : {items:[]};
      return Response.json({ data });
    };
    document.addEventListener("DOMContentLoaded", () => {
      window.signedInReceipt = [...document.querySelectorAll("[data-toast], [data-molis-host-toast]")].some(n => n.textContent === t.text("workbench.personal-account.signed-in"));
    });
  }` }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + "/locale?lang=ja&next=" + encodeURIComponent("/projects/" + projectId + "/") }, sessionId));
  await waitFor("document.querySelector('[data-bar-you]') && document.readyState === 'complete'");
  assert.ok(await evaluate("window.signedInReceipt || [...document.querySelectorAll('[data-toast],[data-molis-host-toast]')].some(n => n.textContent === t.text('workbench.personal-account.signed-in'))"));
  await click("[data-bar-you]");
  await click("#mw-account-menu [data-unified-account-link]");
  const choose = async (key: string) => {
    const match = `[...document.querySelectorAll('.account-form button')].find(b => b.textContent === t.text(${JSON.stringify(key)}))`;
    await waitFor(`Boolean((${match})?.checkVisibility())`);
    await evaluate(`(${match}).click()`);
  };
  const cancel = async () => {
    const row = ".account-form footer";
    await waitFor(`document.querySelector('${row} button[type=submit]')`);
    assert.ok(await evaluate(`(() => {
      const [back, commit] = document.querySelectorAll('${row} button');
      const left = back.getBoundingClientRect(), right = commit.getBoundingClientRect();
      return document.documentElement.lang.startsWith('ja') && back.textContent === t.text('common.control.cancel') &&
        back.type === 'button' && commit.type === 'submit' && left.right <= right.left && left.top < right.bottom && right.top < left.bottom;
    })()`));
    await click(row + " button:first-child");
  };
  await choose("workbench.account.profile-security");
  await cancel();
  await choose("workbench.account.personal-tenant-spaces");
  await choose("workbench.account-tenants.create");
  await cancel();
  await waitFor("document.querySelector('[name=accountScope]')");
  assert.deepEqual(await evaluate("window.writes"), []);
});

test("the workbench account modal styles reveal, phone prefix, and tenant message errors", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, evaluate, waitFor, click, setViewport } = browser;
  await setViewport(1280, 800);
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const send = window.fetch.bind(window);
    window.__accountSignedIn = false;
    window.fetch = async (url, init) => {
      const path = new URL(url, location.href).pathname;
      if (!path.startsWith("/api/account/")) return send(url, init);
      if (path === "/api/account/session") {
        const data = window.__accountSignedIn
          ? { state: "AUTHENTICATED", user: { userId: "u1", displayName: "Ada", version: 1, issuer: "https://auth.example.test" }, capabilities: [] }
          : { state: "UNAUTHENTICATED" };
        return Response.json({ data });
      }
      if (path === "/api/account/auth/capabilities") return Response.json({ data: { methods: ["ACCOUNT_PASSWORD", "PHONE_OTP"] } });
      if (path === "/api/account/profile" && init?.method === "PATCH") return Response.json({ data: { ok: true } });
      return Response.json({ data: { items: [] } });
    };
  }` }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await waitFor("document.querySelector('[data-bar-you]') && document.readyState === 'complete'");
  const inside = (part: string) => `(() => {
    const box = document.querySelector('.account-dialog .account-input:has(${part}) .mw-input').getBoundingClientRect();
    const own = document.querySelector('.account-dialog ${part}').getBoundingClientRect();
    return own.left >= box.left && own.right <= box.right && own.top >= box.top - 1 && own.bottom <= box.bottom + 1
      && Math.abs((own.top + own.bottom - box.top - box.bottom) / 2) < 1.5;
  })()`;
  const isRed = `(() => {
    const probe = document.createElement('i');
    probe.style.color = 'var(--red)';
    const message = document.querySelector('.account-dialog .account-message');
    message.after(probe);
    const same = getComputedStyle(message).color === getComputedStyle(probe).color;
    probe.remove();
    return same;
  })()`;

  await click("[data-bar-you]");
  await click("#mw-account-menu [data-unified-account-link]");
  await waitFor("document.querySelector('.mw-dialog.account-dialog .account-reveal')?.checkVisibility()");
  assert.equal(await evaluate(inside(".account-reveal")), true, "password reveal sits inside the workbench modal input");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.account-dialog .account-reveal')).borderTopColor === 'rgba(0, 0, 0, 0)'"), true, "password reveal keeps transparent border inside modal");
  await click(".account-dialog .account-modes button:not([hidden])[aria-pressed=false]");
  await waitFor("document.querySelector('.account-dialog .account-prefix')?.checkVisibility()");
  await click("dialog input[type=tel]");
  await command("Input.insertText", { text: "13800000000" }, sessionId);
  for (const theme of ["light", "dark"]) for (const width of [1440, 1024, 390]) {
    await setViewport(width, 800, width === 390);
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, sessionId);
    await waitFor(`document.documentElement.dataset.resolvedTheme === "${theme}"`);
    assert.equal(await evaluate(inside(".account-prefix")), true, "+86 prefix sits inside the workbench modal phone input");
    const phone = await evaluate<{ size: string; gap: number; value: string; hit: boolean }>(`(() => {
      const input = document.querySelector('dialog input[type=tel]'), prefix = document.querySelector('.account-dialog .account-prefix');
      const at = prefix.getBoundingClientRect(), start = input.getBoundingClientRect().left + input.clientLeft + parseFloat(getComputedStyle(input).paddingLeft);
      return { size: getComputedStyle(prefix).fontSize, gap: start - at.right, value: input.value,
        hit: document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2) === input };
    })()`);
    assert.equal(phone.size, "13px", `the fixed dialing code uses the field text scale at ${width}px`);
    assert.ok(phone.gap > 0 && phone.hit, `the dialing code leaves the first digit and click target clear: ${JSON.stringify(phone)}`);
    assert.equal(phone.value, "13800000000");
  }
  await evaluate("document.querySelector('dialog.account-dialog').close()");
  await setViewport(1280, 800);

  await evaluate("window.__accountSignedIn = true");
  await click("[data-bar-you]");
  await click("#mw-account-menu [data-unified-account-link]");
  const choose = async (key: string) => {
    const match = `[...document.querySelectorAll('.account-form button')].find(b => b.textContent === t.text(${JSON.stringify(key)}))`;
    await waitFor(`Boolean((${match})?.checkVisibility())`);
    await evaluate(`(${match}).click()`);
  };
  await choose("workbench.account.profile-security");
  await waitFor("document.querySelector('.account-form input[name=avatar]')");
  await evaluate(`(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(["not-a-png"], "bad.txt", { type: "text/plain" }));
    document.querySelector('.account-form input[name=avatar]').files = dt.files;
    document.querySelector('.account-form').requestSubmit();
  })()`);
  await waitFor("document.querySelector('.account-dialog .account-message')?.hasAttribute('data-error')");
  assert.equal(await evaluate(isRed), true, "tenant validation error renders in red in workbench modal");
  assert.equal(await evaluate("Boolean(document.querySelector('.account-dialog .account-message .account-icon'))"), true, "tenant validation error shows warning icon");

  await evaluate(`(() => {
    document.querySelector('.account-form input[name=avatar]').files = new DataTransfer().files;
    document.querySelector('.account-form').requestSubmit();
  })()`);
  await waitFor("document.querySelector('.account-dialog .account-message')?.textContent === t.text('workbench.account-management.profile-saved')");
  assert.equal(await evaluate("document.querySelector('.account-dialog .account-message').hasAttribute('data-error')"), false, "success clears data-error");
  assert.equal(await evaluate("Boolean(document.querySelector('.account-dialog .account-message .account-icon'))"), false, "success clears warning icon");
  assert.equal(await evaluate(isRed), false, "success is no longer red");
});

function accountWithTeam(teamSpace: boolean) {
  return `{
    const send = window.fetch.bind(window), Source = window.EventSource;
    window.EventSource = function(url, options) {
      if (new URL(url, location.href).pathname === "/api/personal/events") return { close() {} };
      return new Source(url, options);
    };
    window.fetch = async (input, init) => {
      const path = new URL(String(input), location.href).pathname;
      if (path === "/api/personal/status") return Response.json({ configured: true, identity: { userId: "alice", displayName: "Alice" },
        pageBinding: "synthetic-page-binding", accountGeneration: 1, ready: true, space: "account", teamSpace: ${teamSpace} });
      if (path === "/api/spaces") return Response.json({ current: ${teamSpace ? '{ kind: "team", teamId: "test" }' : '{ kind: "personal" }'}, teams: [{ name: "Example", space: { kind: "team", teamId: "test" } }] });
      return send(input, init);
    };
  }`;
}

test("the avatar opens a checked space menu on the chooser and project", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, evaluate, waitFor, click, setViewport } = browser;
  await command("Page.addScriptToEvaluateOnNewDocument", { source: accountWithTeam(false) }, sessionId);
  const toggle = "#mw-account-menu [data-personal-action=spaces]";
  const open = async () => {
    await click("[data-bar-you]");
    await waitFor("document.querySelector('#mw-account-menu:not([hidden]) [data-personal-action=spaces]')?.disabled === false");
    await click(toggle);
    await waitFor("document.querySelector('[data-space-menu] [aria-checked=true]')?.checkVisibility()");
  };
  for (const [path, width] of [["/", 1180], ["/projects/" + projectId + "/", 600], ["/", 390]] as const) {
    await setViewport(width, 800);
    await navigate(() => command("Page.navigate", { url: origin + path }, sessionId));
    await waitFor("document.querySelector('[data-menu-name]')?.textContent === 'Alice'");
    if (path === "/") assert.equal(await evaluate("document.querySelector('[data-current-space]').textContent === t.text('workbench.account-menu.personal-space')"), true);
    await open();
    const state = await evaluate(`(() => {
      const menu = document.querySelector("[data-space-menu]");
      const rect = menu.getBoundingClientRect();
      const rows = [...menu.querySelectorAll("button[role=menuitemradio]")];
      return [rows.length, rows.findIndex(row => row.getAttribute("aria-checked") === "true"),
        rows[2].textContent, rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight,
        Boolean(menu.querySelector("[data-back]")?.checkVisibility()), Boolean(document.querySelector("dialog[open]"))];
    })()`);
    assert.deepEqual(state, [3, 1, "Example", true, width === 390, false]);
    if (width === 390) await click("[data-space-menu] [data-back]");
    else await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" }, sessionId);
    await waitFor("document.querySelector('[data-space-menu]').hidden && !document.querySelector('#mw-account-menu').hidden");
    await click(toggle);
    await waitFor("document.querySelector('[data-space-menu] [aria-checked=true]')?.checkVisibility()");
    await click("[data-space-menu] [aria-checked=true]");
    await waitFor("document.querySelector('[data-space-menu]').hidden && document.querySelector('#mw-account-menu').hidden");
    assert.equal(await evaluate('document.activeElement.hasAttribute("data-bar-you")'), true);
  }
});

for (const embedded of [true, false]) {
  test("a team account uses the standard settings navigation in the " + (embedded ? "drawer" : "standalone page"), { timeout: 90_000 }, async t => {
    // With an existing project the host redirects a direct settings visit into that project's drawer.
    const browser = await openGoalBrowser(t, embedded ? "user" : "empty", undefined, embedded ? undefined : null, undefined, undefined, { chrome });
    if (!browser) return;
    const { command, sessionId, navigate, origin, projectId, evaluate, waitFor, click, setViewport } = browser;
    await setViewport(1180, 760);
    await command("Page.addScriptToEvaluateOnNewDocument", { source: accountWithTeam(true) }, sessionId);
    const path = embedded ? "/projects/" + projectId + "/" : "/settings/appearance";
    await navigate(() => command("Page.navigate", { url: origin + path }, sessionId));
    await waitFor("document.querySelector('[data-menu-name]')?.textContent === 'Alice'");
    if (embedded) {
      await click("[data-bar-you]");
      await click('#mw-account-menu [data-directory-open="settings"]');
    }
    const nav = embedded ? "[data-plugin-section=settings]" : ".settings-navigation";
    await waitFor(`document.querySelector('${nav} [data-settings-nav-filter]')?.checkVisibility()`);
    assert.equal(await evaluate(`document.querySelectorAll('${nav} .settings-scope-switch .mw-toggle').length`), embedded ? 2 : 0);
    assert.equal(await evaluate(`document.querySelectorAll('${nav} [data-team-settings], dialog[open]').length`), 0);
  });
}

test("verifying the account with Google goes on after the page loses its connection for a while", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, evaluate, waitFor, click, setViewport } = browser;
  await setViewport(1280, 800);
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const send = window.fetch.bind(window);
    window.lost = 0;
    window.fetch = async (url, init) => {
      const path = new URL(url, location.href).pathname;
      if (!path.startsWith("/api/account/")) return send(url, init);
      if (path.startsWith("/api/account/auth/transactions/tx") && (init?.method ?? "GET") === "GET") {
        if (window.lost < 3) { window.lost++; throw new TypeError("Failed to fetch"); }
        return Response.json({ data: { status: "CONSUMED" } });
      }
      const data = path === "/api/account/session" ? { state: "AUTHENTICATED", user: { userId: "u1", displayName: "Ada", version: 1 }, capabilities: [] }
        : path === "/api/account/login-methods" ? { version: 1, loginMethods: [{ type: "GOOGLE", bindingId: "b1", maskedLabel: "a***", usableForLogin: true }] }
        : path === "/api/account/reauthentications" ? { handle: "tx" }
        : path.endsWith("/submit") ? { browserStartUrl: "https://accounts.example.test/" } : { items: [] };
      return Response.json({ data });
    };
  }` }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await waitFor("document.querySelector('[data-bar-you]') && document.readyState === 'complete'");
  await evaluate("window.molisWorkOpenExternalUrl = async url => { window.opened = url; }; true");
  await click("[data-bar-you]");
  await click("#mw-account-menu [data-unified-account-link]");
  for (const key of ["profile-security", "login-security", "set-password", "start-verification", "open-authorization"]) {
    const match = `[...document.querySelectorAll('.account-form button')].find(b => b.textContent === t.text(${JSON.stringify("workbench.account." + key)}))`;
    await waitFor(`Boolean((${match})?.checkVisibility() && !(${match}).disabled)`);
    await evaluate(`(${match}).click()`);
  }
  await waitFor("document.querySelector('.account-form [name=confirm]')?.checkVisibility()", 15_000);
  assert.deepEqual(await evaluate("[window.opened, window.lost, document.querySelector('.account-dialog .account-message').textContent]"), ["https://accounts.example.test/", 3, ""]);
});
