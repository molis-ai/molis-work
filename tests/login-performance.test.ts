import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { accountRefreshFixture, accountProbeCore } from "./fixtures/account-refresh.js";

for (const kind of ["password", "code"])
  test("LOGIN-01 " + kind + " exchanges one grant and identifies exactly once", async (t) => {
    const f = await accountRefreshFixture(t, (home) => accountProbeCore(home));
    const dispatch = fetch,
      paths: string[] = [];
    let challenge: RequestInit | undefined;
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.origin === f.authOrigin) {
        paths.push(url.pathname);
        // Reuse the trial peer's PKCE grant issuer after checking the synthetic one-time code.
        if (url.pathname === "/api/v1/auth/verification-codes") {
          challenge = init;
          return Response.json({
            requestId: randomUUID(),
            data: {
              verificationId: "verification_test",
              expiresAt: new Date(Date.now() + 60000).toISOString(),
              retryAfterSeconds: 60,
            },
          });
        }
        if (url.pathname === "/api/v1/auth/login/code") {
          assert.ok(challenge);
          assert.deepEqual(JSON.parse(String(init?.body)), { verificationId: "verification_test", code: "123456" });
          const body = JSON.parse(String(challenge.body));
          challenge = undefined;
          return dispatch(f.authOrigin + "/api/v1/auth/login/password", {
            ...init,
            body: JSON.stringify({ ...body, identifier: body.address, password: "test-grant" }),
          });
        }
      }
      return dispatch(input, init);
    });
    try {
      assert.equal((await f.request("/api/personal/login?entry=1", "POST")).status, 200);
      const headers = { "x-molis-account-login": f.loginState };
      const address = "alice@example.test";
      let credentials: unknown = { identifier: address, password: "synthetic-password" };
      if (kind === "code") {
        const sent = await f.request("/api/account/auth/verification-codes", "POST", headers, {
          purpose: "LOGIN",
          channel: "EMAIL",
          address,
        });
        assert.equal(sent.status, 200, await sent.clone().text());
        credentials = { verificationId: (await sent.json()).data.verificationId, code: "123456" };
        paths.length = 0;
      }
      const opening = f.request("/api/account/auth/login/opening", "GET", headers);
      const answer = await f.request("/api/account/auth/login/" + kind, "POST", headers, credentials);
      assert.equal(answer.status, 200, await answer.clone().text());
      assert.equal((await answer.json()).data.account.state, "AUTHENTICATED");
      assert.deepEqual(await (await opening).json(), { data: { opening: true } });
      t.diagnostic(paths.join(" "));
      assert.deepEqual(paths, ["/api/v1/auth/login/" + kind, "/api/v1/auth/token", "/api/v1/users/me"]);
    } finally {
      await f.close();
    }
  });

test("LOGIN-02 an empty list of methods is asked for again, not kept", async (t) => {
  const f = await accountRefreshFixture(t, (home) => accountProbeCore(home));
  const dispatch = fetch;
  let count = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await dispatch(input, init);
    if (new URL(String(input)).pathname !== "/api/v1/auth/capabilities" || ++count > 1) return response;
    const body = (await response.json()) as { data: { methods: string[] } };
    return Response.json({ ...body, data: { ...body.data, methods: [] } });
  });
  try {
    const read = async () => (await fetch(f.origin + "/api/personal/login?entry=1")).json();
    assert.deepEqual(await read(), { methods: [] });
    assert.deepEqual(await read(), { methods: ["ACCOUNT_PASSWORD"] });
    assert.equal(count, 2);
  } finally {
    await f.close();
  }
});

test("LOGIN-02 concurrent reads coalesce, failures retry and successful methods expire after five minutes", async (t) => {
  const f = await accountRefreshFixture(t, (home) => accountProbeCore(home));
  const dispatch = fetch;
  let count = 0,
    now = Date.now();
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/api/v1/auth/capabilities") {
      if (++count === 1) return new Response(null, { status: 503 });
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return dispatch(input, init);
  });
  const read = () => fetch(f.origin + "/api/personal/login?entry=1");
  try {
    assert.ok(!(await read()).ok);
    const replies = await Promise.all([read(), read(), read()]);
    for (const reply of replies) assert.deepEqual(await reply.json(), { methods: ["ACCOUNT_PASSWORD"] });
    assert.equal(count, 2);
    now += 299999;
    assert.equal((await read()).status, 200);
    assert.equal(count, 2);
    now += 1;
    assert.equal((await read()).status, 200);
    assert.equal(count, 3);
  } finally {
    await f.close();
  }
});
