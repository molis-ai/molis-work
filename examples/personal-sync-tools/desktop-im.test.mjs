import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { discussionAuthority } from "../../apps/sync-worker/fixtures/team-im.mjs";
import { cloudFixture } from "../../apps/sync-worker/testing.mjs";
import { openGoalBrowser } from "../../tests/fixtures/goal-browser.ts";

async function listen(t, server, port = 0) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return "http://127.0.0.1:" + server.address().port;
}
test("two desktop Homes share discussions, pause polling, recover offline sends and discard revoked history", {
  timeout: 180000,
}, async (t) => {
  const tokens = new Map(["alice", "bob"].map((user) => ["Bearer " + randomUUID(), user]));
  const { state, teamAuth } = discussionAuthority();
  const calls = [];
  const tenant = { tenantId: "team1", name: "Shared team", myRole: "MEMBER", status: "ACTIVE" };
  const auth = await listen(
    t,
    http.createServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ data: { items: [tenant], nextCursor: null } }));
    }),
  );
  const f = await cloudFixture(t, {
    authOrigin: auth,
    mode: "local",
    teamAuth: {...teamAuth, member(req, R) {
      const user = tokens.get(req.headers.get("Authorization"));
      return teamAuth.member(new Request(req.url, {headers:{Authorization:"Bearer " + user}}), R);
    }},
    imAuth(req, R) {
      const user = tokens.get(req.headers.get("Authorization"));
      if (!user) return R.json({}, { status: 401 });
      if (new URL(req.url).pathname === "/api/v1/users/me")
        return R.json({
          data: { user: { issuer: auth, userId: user, displayName: user }, session: { applicationId: "work" } },
        });
      return R.json({error:{code:"NOT_FOUND"}}, {status:404});
    },
  });
  let online = true;
  const workerOrigin = await listen(
    t,
    http.createServer(async (req, res) => {
      const token = req.headers.authorization,
        user = tokens.get(token);
      if (user === "bob" && !online) {
        req.socket.destroy();
        return;
      }
      try {
        const chunks = [];
        for await (const part of req) chunks.push(part);
        const body = Buffer.concat(chunks);
        const upstream = await f.transport("http://sync.example.test" + req.url, {
          method: req.method,
          headers: {
            Authorization: token,
            "Content-Type": "application/json",
            ...(req.headers["if-none-match"] ? { "If-None-Match": req.headers["if-none-match"] } : {}),
          },
          ...(body.length ? { body } : {}),
        });
        calls.push({ user, path: req.url, code: upstream.status });
        res.writeHead(upstream.status, Object.fromEntries(upstream.headers));
        res.end(Buffer.from(await upstream.arrayBuffer()));
      } catch {
        res.writeHead(503).end();
      }
    }),
  );
  // The development endpoint is fixed. Route only this test process's Host
  // fetches to its ephemeral listener so an existing local Worker is untouched.
  const fetchOrigin = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, init) =>
    typeof input === "string" && input.startsWith("http://127.0.0.1:8788/")
      ? fetchOrigin(workerOrigin + new URL(input).pathname + new URL(input).search, init)
      : fetchOrigin(input, init),
  );
  process.env.MOLIS_WORK_SYNC_LOCAL = "1";
  const frame = "document.querySelector('[data-side-body=\"discussion\"] iframe')";
  const doc = frame + "?.contentDocument",
    input = doc + "?.querySelector('[data-composer=\"group\"] textarea')";
  const leaks = [];
  async function open(user) {
    const token = [...tokens.keys()].find((key) => tokens.get(key) === user).slice(7);
    let home;
    const b = await openGoalBrowser(t, true, () => {}, undefined, undefined, undefined, {
      prepareHome(dir) {
        home = dir;
      },
      cloudImLease: {
        userId: user,
        authOrigin: auth,
        applicationId: "work",
        signal: new AbortController().signal,
        assertCurrent() {},
        async accessToken() {
          return token;
        },
      },
    });
    assert.ok(b, "Chrome must be installed");
    b.on("Network.requestWillBeSent", (e) => {
      if (JSON.stringify(e).includes(token)) leaks.push(user);
    });
    await b.command("Network.enable", {}, b.sessionId);
    await b.command("Emulation.setFocusEmulationEnabled", { enabled: true }, b.sessionId);
    await b.navigate(() =>
      b.command("Page.navigate", { url: b.origin + "/projects/" + b.projectId + "/" }, b.sessionId),
    );
    await b.click('[data-side-tab="discussion"]');
    await b.waitFor(doc + '?.querySelector("[data-cloud-settings]:not([hidden])")', 25000);
    await b.evaluate(doc + '.querySelector("[data-cloud-settings]").setAttribute("open","")');
    await b.waitFor(doc + '?.querySelector("[data-cloud-team]")?.value==="team1"');
    return Object.assign(b, { home, token });
  }
  const a = await open("alice");
  await a.evaluate(doc + '.querySelector("[data-cloud-publish]").click()');
  await a.waitFor(input + " && !" + input + ".disabled", 25000);
  const b = await open("bob");
  await b.waitFor(doc + '?.querySelector("[data-cloud-project]")?.value');
  await b.evaluate(doc + '.querySelector("[data-cloud-join]").click()');
  await b.waitFor(input + " && !" + input + ".disabled", 25000);
  const send = (client, body, submit = true) =>
    client.evaluate(
      `(()=>{const el=${input};el.value=${JSON.stringify(body)};el.dispatchEvent(new Event("input",{bubbles:true}));${submit ? "el.form.requestSubmit();" : ""}})()`,
    );
  const seen = (client, body) =>
    client.waitFor(
      doc + "?.querySelector('[data-stream=\"group\"]')?.textContent.includes(" + JSON.stringify(body) + ")",
      20000,
    );
  await send(a, "hello team");
  await seen(b, "hello team");
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  await delay(3100);
  assert.ok(calls.some((c) => c.user === "bob" && c.code === 304));
  await b.evaluate(doc + '.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  await delay(300);
  const polls = () => calls.filter((c) => c.user === "bob" && c.path.includes("/changes")).length,
    old = polls();
  await delay(3200);
  assert.equal(polls(), old);
  await b.click('[data-side-tab="discussion"]');
  await seen(b, "hello team");
  const background = await b.command("Target.createTarget", { url: "about:blank" });
  try {
    await b.command("Emulation.setFocusEmulationEnabled", { enabled: false }, b.sessionId);
    await b.command("Target.activateTarget", { targetId: background.targetId });
    await b.waitFor("document.hidden || !document.hasFocus()");
    await delay(400);
    const beforeBackground = polls();
    await delay(3000);
    assert.equal(polls(), beforeBackground, "an open sidebar in a background window stops polling");
  } finally {
    await b.command("Target.closeTarget", { targetId: background.targetId });
    await b.command("Emulation.setFocusEmulationEnabled", { enabled: true }, b.sessionId);
  }
  await b.waitFor("!document.hidden && document.hasFocus()");
  online = false;
  await send(b, "sent after reconnection");
  await delay(750);
  await seen(b, "hello team");
  online = true;
  await seen(a, "sent after reconnection");
  assert.equal(
    await f.db.prepare("SELECT COUNT(*) n FROM im_messages WHERE body='sent after reconnection'").first("n"),
    1,
  );
  for (const client of [a, b]) {
    const exposed = await client.evaluate("JSON.stringify([" + doc + ".documentElement.outerHTML, {...localStorage}])");
    assert.equal(exposed.includes(client.token), false);
  }
  assert.deepEqual(leaks, []);
  await send(b, "keep this private draft", false);
  state.roles.delete("bob");
  await b.waitFor(doc + " && !" + doc + ".querySelector('[data-stream=\"group\"]')", 15000);
  assert.equal(await b.evaluate(doc + '.querySelector("textarea")?.value'), "keep this private draft");
  const afterRevoke = polls();
  await delay(3100);
  assert.equal(polls(), afterRevoke, "revocation stops polling");
  const cache = new DatabaseSync(join(b.home, "home", "home.db"), { readOnly: true });
  try {
    assert.equal(cache.prepare("SELECT count(*) n FROM cloud_im_messages").get().n, 0);
  } finally {
    cache.close();
  }
  t.diagnostic(
    "Two isolated Homes: cross-user delivery, 304, background pause, offline history, idempotent retry, revocation, private draft and token-isolation checks passed.",
  );
});
