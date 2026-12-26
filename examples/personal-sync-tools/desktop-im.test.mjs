import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { onPlatformChange } from "@molis-ai/molis-work-app-local-host/testing";
import { requiredHeadlessTestBrowser } from "../../tests/fixtures/dedicated-headless-browser.ts";
import { cloudFixture } from "../../apps/sync-worker/testing.mjs";
import { openGoalBrowser } from "../../tests/fixtures/goal-browser.ts";

/** In the page: shows the discussion on the right, as its tool does, and reads it again. */
const OPEN = `(() => {
  document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "discussion", focus: false } }));
  return molisWorkDiscussion.open();
})()`;

async function listen(t, server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return "http://127.0.0.1:" + server.address().port;
}
test("two desktop Homes share discussions, refresh on demand, recover offline sends and discard revoked history", {
  timeout: 180000,
}, async (t) => {
  requiredHeadlessTestBrowser();
  const tokens = new Map(["alice", "bob"].map((user) => ["Bearer " + randomUUID(), user]));
  const members = new Set(tokens.values()),
    calls = [];
  const tenant = { tenantId: "team", name: "Shared team", myRole: "MEMBER", status: "ACTIVE" };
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
    imAuth(req, R) {
      const user = tokens.get(req.headers.get("Authorization"));
      if (!user) return R.json({}, { status: 401 });
      if (new URL(req.url).pathname === "/api/v1/users/me")
        return R.json({
          data: { user: { issuer: auth, userId: user, displayName: user }, session: { applicationId: "work" } },
        });
      return members.has(user) ? R.json({ data: tenant }) : R.json({ error: { code: "FORBIDDEN" } }, { status: 403 });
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
  for (const [name, value] of Object.entries({ MOLIS_WORK_SYNC_LOCAL: "1", MOLIS_WORK_SYNC_ORIGIN: workerOrigin })) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const containsToken = (value) => [...tokens.keys()].some((bearer) => value.includes(bearer.slice(7)));
  const leaks = [];
  async function open(user) {
    const token = [...tokens.keys()].find((key) => tokens.get(key) === user).slice(7);
    const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, {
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
    assert.ok(b, "A dedicated browser is required");
    const topics = [];
    t.after(onPlatformChange(b.homeDirectory, (topic) => {
      if (topic === "cloud-im") topics.push(topic);
    }));
    b.on("Network.requestWillBeSent", (e) => {
      if (containsToken(JSON.stringify(e))) leaks.push(user);
    });
    await b.command("Network.enable", {}, b.sessionId);
    await b.command("Emulation.setFocusEmulationEnabled", { enabled: true }, b.sessionId);
    await b.navigate(() =>
      b.command("Page.navigate", { url: b.origin + "/projects/" + b.projectId + "/" }, b.sessionId),
    );
    await b.waitFor("globalThis.molisWorkRequest && globalThis.molisWorkDiscussion && document.querySelector('[data-side-tool=discussion]')");
    await b.evaluate(OPEN);
    await b.waitFor("document.querySelector('[data-discussion-name-form]')?.checkVisibility()");
    await b.evaluate(`(() => {
      const form = document.querySelector('[data-discussion-name-form]');
      form.querySelector('input').value = ${JSON.stringify(user)};
      form.requestSubmit();
    })()`);
    await b.waitFor("document.querySelector('[data-discussion-form]')?.checkVisibility() && document.querySelector('[data-discussion-name-gate]').hidden");

    // The unified composer is local. Cloud operations go through this browser's authenticated Host request client.
    async function cloud(path, body, expected = 200) {
      const url = "/projects/" + b.projectId + "/api/cloud-im" + path;
      const response = await b.evaluate(`molisWorkRequest(${JSON.stringify(url)}, ${JSON.stringify({ as: "response", control: true, body })})
        .then(async response => ({ status: response.status, value: await response.json() }))`);
      assert.equal(response.status, expected, user + " " + path);
      return response.value;
    }
    assert.deepEqual(await cloud("/teams"), [{ tenantId: "team", name: tenant.name }]);
    return Object.assign(b, { cloud, topics });
  }
  const a = await open("alice");
  const room = await a.cloud("/publish", { tenantId: "team" });
  const b = await open("bob");
  assert.notEqual(a.homeDirectory, b.homeDirectory);
  const { projects } = await b.cloud("/shares?tenantId=team");
  assert.deepEqual(projects.map((project) => project.projectId), [room.projectId]);
  const joined = await b.cloud("/join", { tenantId: "team", projectId: projects[0].projectId });
  assert.equal(joined.id, room.id);

  const base = "/rooms/" + room.id;
  const send = (client, body, status, id = randomUUID()) => client.cloud(base + "/messages", { client_id: id, body }, status);
  const history = async (client) => (await client.cloud(base + "/messages")).messages.map((message) => message.body);
  const refresh = (client, status) => client.cloud(base + "/refresh", {}, status);
  const polls = () => calls.filter((c) => c.user === "bob" && c.path.startsWith("/v1/im" + base + "/changes?"));
  await b.cloud(base + "/events", undefined, 404);
  assert.equal(polls().length, 0, "the per-room event stream and its polling loop are retired");
  await send(a, "hello team");
  const before = b.topics.length;
  await refresh(b);
  assert.ok(b.topics.length > before, "new messages emit the Home's cloud-im topic");
  const expected = ["hello team"];
  assert.deepEqual(await history(b), expected);
  await refresh(b);
  assert.equal(polls().at(-1)?.code, 304);

  // Complete a remote write in each inactive state. The cache must stay put until an explicit refresh.
  async function receiveLater(message) {
    const count = polls().length;
    await send(a, message);
    assert.deepEqual(await history(b), expected);
    assert.equal(polls().length, count);
    expected.push(message);
  }
  // Its tool puts the discussion's block away; the only block open, the right column goes with it.
  await b.evaluate("document.querySelector('[data-side-tool=discussion]').click()");
  await b.waitFor("document.body.dataset.sideOpen === 'false'");
  await receiveLater("sent with the sidebar closed");
  await b.evaluate(OPEN);
  await b.waitFor("document.body.dataset.sideOpen === 'true'");
  await refresh(b);
  assert.deepEqual(await history(b), expected);

  const background = await b.command("Target.createTarget", { url: "about:blank" });
  try {
    await b.command("Emulation.setFocusEmulationEnabled", { enabled: false }, b.sessionId);
    await b.command("Target.activateTarget", { targetId: background.targetId });
    await b.waitFor("document.hidden || !document.hasFocus()");
    await receiveLater("sent with the tab in background");
  } finally {
    await b.command("Target.closeTarget", { targetId: background.targetId });
    await b.command("Emulation.setFocusEmulationEnabled", { enabled: true }, b.sessionId);
  }
  await b.waitFor("!document.hidden && document.hasFocus()");
  await refresh(b);
  assert.deepEqual(await history(b), expected);

  online = false;
  const retry = randomUUID();
  const body = "sent after reconnection";
  await send(b, body, 503, retry);
  assert.deepEqual(await history(b), expected);
  online = true;
  await refresh(b);
  expected.push(body);
  assert.deepEqual(await history(b), expected, "refresh flushes the offline outbox");
  await send(b, body, 200, retry);
  await refresh(a);
  assert.deepEqual(await history(a), expected);
  const copies = (value) => f.db.prepare("SELECT COUNT(*) n FROM im_messages WHERE body=?").bind(value).first("n");
  assert.equal(await copies(body), 1);

  const draft = "keep this private draft";
  const input = "document.querySelector('[data-discussion-input]')";
  await b.evaluate(`(() => {
    const el = ${input};
    el.value = ${JSON.stringify(draft)};
    el.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  online = false;
  const unsent = "unsent when access was lost";
  await send(b, unsent, 503);
  members.delete("bob");
  online = true;
  await refresh(b, 403);
  const afterRevoke = calls.length;
  const state = await b.cloud("/state");
  assert.equal(state.revoked, true);
  assert.equal(state.linked, false);
  assert.deepEqual(state.drafts, [unsent]);
  await refresh(b, 403);
  await b.cloud(base + "/messages", undefined, 403);
  assert.equal(calls.length, afterRevoke, "revoked rooms cannot make further requests");
  assert.equal(await b.evaluate(input + ".value"), draft);
  assert.equal(await copies(draft), 0);
  assert.equal(await copies(unsent), 0);
  const cache = new DatabaseSync(join(b.homeDirectory, "home", "home.db"), { readOnly: true });
  try {
    assert.equal(cache.prepare("SELECT count(*) n FROM cloud_im_messages").get().n, 0);
    assert.equal(cache.prepare("SELECT count(*) n FROM cloud_im_outbox WHERE held=0").get().n, 0);
  } finally {
    cache.close();
  }
  for (const client of [a, b]) {
    const exposed = await client.evaluate("JSON.stringify([document.documentElement.outerHTML, {...localStorage}, {...sessionStorage}])");
    assert.equal(containsToken(exposed), false);
  }
  assert.deepEqual(leaks, []);
});
