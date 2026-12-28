import assert from "node:assert/strict";
import test from "node:test";
import { completeApiOAuth, startApiOAuth } from "@molis-ai/molis-work-service-connectors";
import { apiOAuthContext, connectorProtocolSecrets, readConnectorAccount, resolveApiOAuthToken, sourceAccountClientFor } from "@molis-ai/molis-work-service-connectors/testing";
import { catalogHome } from "./fixtures/catalog-source.js";
import { connectorControl } from "./fixtures/connector-control.js";

/** Run sign-in locally with a scripted provider. Pull through the shipped source and the same Host port as Feed. */
async function signIn(home: string, serviceId: "vercel" | "sentry", token: Record<string, unknown>, identity: object) {
  const origin = "http://127.0.0.1:19478";
  const answer: typeof fetch = async address => {
    const url = new URL(String(address));
    if (url.href === "https://sentry.io/oauth/token/" || url.href === "https://api.vercel.com/v2/oauth/access_token") {
      return Response.json({ access_token: "fixture-access", ...token });
    }
    assert.equal(url.href, serviceId === "vercel" ? `https://api.vercel.com/v2/user${token.team_id ? `?teamId=${token.team_id}` : ""}` : "https://sentry.io/api/0/organizations/");
    return Response.json(identity);
  };
  const start = await startApiOAuth(home, { serviceId, origin, displayName: "Work", clientId: "fixture-client", clientSecret: "fixture-secret",
    ...(serviceId === "vercel" ? { settings: { integration_slug: "fixture" } } : {}) }, answer);
  const state = new URL(start.authorization_url).searchParams.get("state")!;
  await completeApiOAuth(home, { origin, state, code: "fixture-code" }, answer);
  return start.connection_id;
}

test("S-95 a Vercel source reads deployments for the team selected at sign-in", { timeout: 60_000 }, async t => {
  const fixture = await catalogHome(t), profile = { user: { id: "user", username: "Ada" } };
  const id = await signIn(fixture.home, "vercel", { team_id: "selected" }, profile);
  fixture.answer(url => Response.json(new URL(url).pathname === "/v2/user" ? profile : { deployments: [] }));
  const result = await (await fixture.connected("vercel", id)).sync();
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(fixture.sent.map(raw => {
    const url = new URL(raw);
    return [url.pathname, url.searchParams.get("teamId")];
  }), [["/v2/user", "selected"], ["/v6/deployments", "selected"]]);
  const described = await sourceAccountClientFor(fixture.home, fixture.registry, "vercel", id, connectorControl()).describe();
  assert.deepEqual(described.auth_context, { team_id: "selected" });
  assert.equal(described.auth_method, "oauth");
  const other = await signIn(fixture.home, "vercel", { team_id: "other" }, profile);
  const second = await (await fixture.connected("vercel", other)).sync();
  assert.ok(second.ok, JSON.stringify(second));
  const personal = await signIn(fixture.home, "vercel", {}, profile);
  assert.ok((await (await fixture.connected("vercel", personal)).sync()).ok);
  assert.ok((await (await fixture.connected("vercel", id)).sync()).ok);
  assert.deepEqual(fixture.sent.slice(2).map(raw => new URL(raw).searchParams.get("teamId")), ["other", "other", null, null, "selected", "selected"]);
  const account = sourceAccountClientFor(fixture.home, fixture.registry, "vercel", id, connectorControl());
  await assert.rejects(account.request({ url: "https://api.vercel.com/v2/user", method: "POST" }), { code: "plugin.connections_read_only" });
  assert.equal(fixture.sent.length, 8);
});

test("S-95 a refresh rotates credentials without adding or changing the team in the signed-in identity", { timeout: 60_000 }, async t => {
  const fixture = await catalogHome(t), profile = { user: { id: "user", username: "Ada" } };
  // Exercise the generic refresh path with a declared, optional identity route and a scripted rotating token.
  for (const team_id of ["selected", undefined]) {
    const id = await signIn(fixture.home, "vercel", { team_id, refresh_token: "fixture-refresh" }, profile);
    const identity = apiOAuthContext(fixture.home, id);
    const renew = (before: string, after: string, team?: string) => resolveApiOAuthToken(fixture.home, id, connectorControl(), true, async (url, init) => {
      assert.equal(String(url), "https://api.vercel.com/v2/oauth/access_token");
      assert.equal(new URLSearchParams(String(init?.body)).get("refresh_token"), before);
      return Response.json({ access_token: "fixture-next-access", refresh_token: after, team_id: team });
    });
    const credentials = connectorProtocolSecrets(fixture.home, id);
    const original = () => [credentials.get("access"), credentials.get("oauth"), credentials.get("expires")];
    const before = original();
    await assert.rejects(renew("fixture-refresh", "fixture-conflict", "replaced"),
      { code: "connector.connection.invalid", text_key: "workbench.connectors.error.account-mismatch" });
    assert.deepEqual(original(), before);
    await renew("fixture-refresh", "fixture-rotation", team_id);
    await renew("fixture-rotation", "fixture-rotation-2");
    assert.deepEqual(apiOAuthContext(fixture.home, id), identity);
    const described = await sourceAccountClientFor(fixture.home, fixture.registry, "vercel", id, connectorControl()).describe();
    assert.equal(described.auth_context?.team_id, team_id);
  }
});

test("S-95 later account checks match the signed-in Sentry organization, even when a smaller ID joins", { timeout: 60_000 }, async t => {
  const fixture = await catalogHome(t);
  const original = { id: "2", slug: "selected", name: "Work" };
  const id = await signIn(fixture.home, "sentry", { user: { id: "profile" }, refresh_token: "fixture-refresh" }, [original]);
  const added = { id: "1", slug: "newly-joined", name: "Work" };
  const check = (organizations: object[]) => readConnectorAccount(fixture.home, id, connectorControl(), async url => {
    assert.equal(String(url), "https://sentry.io/api/0/organizations/");
    return Response.json(organizations);
  });
  const renew = (user: string) => resolveApiOAuthToken(fixture.home, id, connectorControl(), true, async () => Response.json({ access_token: "fixture-next-access", user: { id: user } }));
  await assert.rejects(renew("changed"), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.account-mismatch" });
  await renew("profile");
  const account = await check([added, { ...original, name: "Renamed" }]);
  assert.deepEqual([account.account_id, account.login], [":2:profile", "Renamed"]);
  for (const rows of [[added], [original, original]]) {
    await assert.rejects(check(rows), { code: "connector.account.unavailable", text_key: "workbench.connectors.error.account-unreadable" });
    assert.equal((await check([original])).account_id, account.account_id, "a failed read did not change the selected identity");
  }
});

test("S-95 a Sentry source keeps its organization as memberships change and stops if it is gone", { timeout: 60_000 }, async t => {
  const fixture = await catalogHome(t);
  const selected = { id: "2", slug: "selected", name: "Work" }, added = { id: "1", slug: "newly-joined", name: "Work" };
  const id = await signIn(fixture.home, "sentry", { user: { id: "profile" } }, [selected]);
  let organizations = [added, selected];
  fixture.answer(url => Response.json(new URL(url).pathname === "/api/0/organizations/" ? organizations : []));
  const source = await fixture.connected("sentry", id);
  const result = await source.sync();
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(fixture.sent.map(raw => new URL(raw).pathname), ["/api/0/organizations/", "/api/0/organizations/selected/issues/"]);
  const described = await sourceAccountClientFor(fixture.home, fixture.registry, "sentry", id, connectorControl()).describe();
  assert.deepEqual(described.auth_context, { org_id: "2" });
  assert.equal(JSON.stringify(result.cursor).includes("profile"), false);
  organizations = [{ ...added, slug: "selected" }, { ...selected, slug: "renamed" }];
  assert.ok((await source.sync()).ok);
  assert.equal(new URL(fixture.sent.at(-1)!).pathname, "/api/0/organizations/renamed/issues/");
  for (organizations of [[added], [{ ...added, slug: "selected" }], [{ ...selected, id: "" }], [{ ...selected, slug: "" }], [selected, selected]]) {
    const before = fixture.sent.length;
    assert.equal((await source.sync()).ok, false);
    assert.deepEqual(fixture.sent.slice(before).map(raw => new URL(raw).pathname), ["/api/0/organizations/"]);
  }
  const other = await signIn(fixture.home, "sentry", { user: { id: "profile" } }, [added]);
  organizations = [selected, added];
  const second = await (await fixture.connected("sentry", other)).sync();
  assert.ok(second.ok, JSON.stringify(second));
  assert.equal(new URL(fixture.sent.at(-1)!).pathname, "/api/0/organizations/newly-joined/issues/");
  assert.notEqual((result.cursor as { account_id?: string }).account_id, (second.cursor as { account_id?: string }).account_id);
  await assert.rejects(signIn(fixture.home, "sentry", { user: { id: "profile" } }, [{ slug: "selected", name: "Work" }]), { code: "connector.connection.invalid" });
});
