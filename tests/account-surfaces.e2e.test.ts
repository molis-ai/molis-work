import assert from "node:assert/strict";
import test from "node:test";
import { openGoalBrowser } from "./fixtures/goal-browser.js";

test("the account menu uses the host receipt and account forms cancel before saving", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, "user");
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
