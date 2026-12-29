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

test("the space selector explains the selected space before switching", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, navigate, origin, projectId, evaluate, waitFor, click, setViewport } = browser;
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const send = window.fetch.bind(window), Source = window.EventSource;
    window.EventSource = function(url, options) {
      if (new URL(url, location.href).pathname === "/api/personal/events") return { close() {} };
      return new Source(url, options);
    };
    window.fetch = async (input, init) => {
      const path = new URL(String(input), location.href).pathname;
      if (path === "/api/personal/status") return Response.json({ configured: true, identity: { userId: "alice", displayName: "Alice" },
        pageBinding: "synthetic-page-binding", accountGeneration: 1, ready: true, space: "account" });
      if (path === "/api/spaces") return Response.json({ current: { kind: "personal" }, teams: [{ name: "Example", space: { kind: "team", teamId: "test" } }] });
      return send(input, init);
    };
  }` }, sessionId);
  await navigate(() => command("Page.navigate", { url: origin + "/projects/" + projectId + "/" }, sessionId));
  await waitFor("document.querySelector('[data-menu-name]')?.textContent === 'Alice'");
  await click("[data-bar-you]");
  await waitFor("document.querySelector('#mw-account-menu:not([hidden]) [data-personal-action=spaces]')?.disabled === false");
  await click("#mw-account-menu [data-personal-action=spaces]");
  await waitFor("document.querySelector('dialog[open] select[aria-describedby]')");
  for (const width of [600, 390]) {
    await setViewport(width, 800);
    for (const [value, key] of [["personal", "workbench.spaces.personal-scope"], ["local", "workbench.spaces.local-scope"], ["team:test", "workbench.spaces.team-scope"]]) {
      const result = await evaluate(`(() => {
        const select = document.querySelector('dialog[open] select[aria-describedby]'), dialog = select.closest('dialog');
        select.value = ${JSON.stringify(value)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
        const note = document.getElementById(select.getAttribute('aria-describedby'));
        return [note.checkVisibility(), note.textContent === t.text(${JSON.stringify(key)}), dialog.scrollWidth <= dialog.clientWidth,
          dialog.querySelector('footer button:last-child').disabled];
      })()`);
      assert.deepEqual(result, [true, true, true, value === "personal"], width + " / " + value);
    }
  }
});
