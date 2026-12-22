// S-model-key-follows: a saved model key follows its provider to a new address only when the person changes that address on the
// settings page and nothing else relies on the key (user decision 108, 2026-12-04). What stays refused: a connection something else
// uses, any entry that is not the person's own page, the pin every other consumer keeps (`assertTarget`), and switching accounts.
import { resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import test, { type TestContext } from "node:test";
import { connectorUsagesSwitchAction, modelProviderSwitch, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { pluginBindingScope, type ConnectorConnectionStore } from "@molis-ai/molis-work-app-local-host";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLocalHostHttpError } from "@molis-ai/molis-work-test-kit/local-host-http";
import { openTestHome } from "./fixtures/test-home.js";
import { startModelStandIn, type ModelStandIn } from "./fixtures/model-stand-in.js";

const goodKey = "fixture-follow-key-0123456789";
const models = [{ model_id: "m", enabled: true }];
const form = (baseUrl: string, extra: Record<string, unknown> = {}) => ({
  display_name: "供应商", base_url: baseUrl, api_format: "openai-chat-completions", enabled: true, prompt_cache: "off", models, check_connection: true, ...extra,
});
// The HTTP test client exposes the resolved words, status and code. Match both exact origins, including the pin it refused to move.
const refused = (text_key: string, pinned: string, origin: string) => (error: unknown) =>
  isLocalHostHttpError(error) && error.status === 400 && error.code === "model_provider.connection_pinned"
  && error.message === resolveActionErrorText({ text_key, text_args: { pinned, origin } }, "zh");
const code = (expected: string) => (error: unknown) => (error as { code?: unknown }).code === expected;

async function followHome(t: TestContext) {
  const home = await openTestHome(t);
  const sites: ModelStandIn[] = [];
  t.after(() => Promise.all(sites.map(site => site.close())));
  const site = async () => { const started = await startModelStandIn(goodKey); sites.push(started); return started; };
  const save = (provider: string, body: Record<string, unknown>) => home.web.post<{ checked: boolean }>(`/api/settings/models/${provider}`, body);
  const list = (provider: string, body: Record<string, unknown>) => home.web.post(`/api/settings/models/${provider}/models`, body);
  const store = <T>(run: (store: ConnectorConnectionStore) => T) => withConnectorConnections(home.home, run);
  const connectionOf = (provider: string) => store(s => {
    const ref = s.list("model-api").find(row => row.display_name === provider)!;
    return { connection_id: ref.connection_id, pin: () => withConnectorConnections(home.home, inner => inner.targetOrigin(ref.connection_id)) };
  });
  return { home, site, save, list, store, connectionOf };
}

/** A provider saved with a typed key at `at`: its connection is named after it and pinned to `at`. */
async function savedProvider(h: Awaited<ReturnType<typeof followHome>>, provider: string, at: ModelStandIn) {
  await h.save(provider, form(at.baseUrl, { display_name: provider, api_key: goodKey }));
  const connection = h.connectionOf(provider);
  assert.equal(connection.pin(), at.origin);
  return connection;
}

test("S-model-key-follows the person's own change moves the key and its pin; nothing else moves with it", { timeout: 60_000 }, async t => {
  const h = await followHome(t);
  const [oldSite, newSite] = [await h.site(), await h.site()];
  const p = await savedProvider(h, "p", oldSite);
  const moved = await h.save("p", form(newSite.baseUrl, { display_name: "p", connection_id: p.connection_id }));
  assert.equal(moved.checked, true);
  assert.deepEqual(newSite.requests.map(request => request.offeredKey), [goodKey], "the check before the save went to the new address");
  assert.equal(p.pin(), newSite.origin, "the key is now sent only to the new address");
  // The primitive every other consumer keeps (MCP, image generation, connection cards) still refuses another origin.
  assert.throws(() => h.store(s => s.assertTarget(p.connection_id, "model-api", oldSite.baseUrl)), code("connector.connection.service_mismatch"));
  assert.equal(p.pin(), newSite.origin);
});

test("S-model-key-follows a key another provider also uses is refused before it is read: list, check and save", { timeout: 60_000 }, async t => {
  const h = await followHome(t);
  const [here, there] = [await h.site(), await h.site()];
  const p = await savedProvider(h, "p", here);
  await h.save("q", form(here.baseUrl, { display_name: "q", connection_id: p.connection_id }));
  const asked = here.requests.length;
  await assert.rejects(h.list("p", { base_url: there.baseUrl, api_format: "openai-chat-completions", connection_id: p.connection_id }), refused("workbench.model-provider-setup.connection-used-elsewhere-pinned-reach-origin-create-new", here.origin, there.origin));
  await assert.rejects(h.save("p", form(there.baseUrl, { display_name: "p", connection_id: p.connection_id })), refused("workbench.model-provider-setup.connection-used-elsewhere-pinned-reach-origin-create-new", here.origin, there.origin));
  await assert.rejects(h.save("p", form(there.baseUrl, { display_name: "p" })), refused("workbench.model-provider-setup.connection-used-elsewhere-pinned-reach-origin-create-new", here.origin, there.origin), "the provider's own key, not chosen on the form");
  assert.equal(there.requests.length, 0, "nothing reached the new address");
  assert.equal(here.requests.length, asked);
  assert.equal(p.pin(), here.origin, "the pin did not move");
});

test("S-model-key-follows a connection a binding holds keeps its pin, through the page and through the store", { timeout: 60_000 }, async t => {
  const h = await followHome(t);
  const [here, there] = [await h.site(), await h.site()];
  const p = await savedProvider(h, "p", here);
  h.store(s => s.bind({ scopeId: pluginBindingScope({ install_id: "install-follow" }), pluginId: "4b0f8c51-6a3e-4a5e-9a52-2f9f0d1b7c11", slotId: "model", serviceId: "model-api", connectionId: p.connection_id }));
  await assert.rejects(h.list("p", { base_url: there.baseUrl, api_format: "openai-chat-completions", connection_id: p.connection_id }), refused("workbench.model-provider-setup.connection-used-elsewhere-pinned-reach-origin-create-new", here.origin, there.origin));
  await assert.rejects(h.save("p", form(there.baseUrl, { display_name: "p", connection_id: p.connection_id })), refused("workbench.model-provider-setup.connection-used-elsewhere-pinned-reach-origin-create-new", here.origin, there.origin));
  assert.throws(() => h.store(s => s.retarget(p.connection_id, "model-api", there.baseUrl)), code("connector.connection.service_mismatch"));
  assert.equal(there.requests.length, 0);
  assert.equal(p.pin(), here.origin);
});

test("S-model-key-follows a saved connection pinned elsewhere is not this provider's key: picking it for a new address is refused at list, check and save", { timeout: 60_000 }, async t => {
  const h = await followHome(t);
  const [here, elsewhere, there] = [await h.site(), await h.site(), await h.site()];
  const p = await savedProvider(h, "p", here);
  // A key nothing uses any more, pinned to another site: what a released provider leaves behind, still listed on the page.
  const orphan = h.store(s => {
    const created = s.createToken({ serviceId: "model-api", displayName: "orphan", token: goodKey });
    s.assertTarget(created.connection_id, "model-api", elsewhere.baseUrl);
    return created.connection_id;
  });
  const orphanPin = () => h.store(s => s.targetOrigin(orphan));
  const pinnedElsewhere = refused("workbench.model-provider-setup.connection-bound-pinned-reach-origin-create-new-connection", elsewhere.origin, there.origin);
  for (const provider of ["p", "n"]) {
    await assert.rejects(h.list(provider, { base_url: there.baseUrl, api_format: "openai-chat-completions", connection_id: orphan }), pinnedElsewhere, `${provider}: list`);
    await assert.rejects(h.save(provider, form(there.baseUrl, { display_name: provider, connection_id: orphan, check_connection: true })), pinnedElsewhere, `${provider}: check`);
    await assert.rejects(h.save(provider, form(there.baseUrl, { display_name: provider, connection_id: orphan, check_connection: false })), pinnedElsewhere, `${provider}: save`);
  }
  assert.equal(there.requests.length, 0, "nothing reached the new address");
  assert.equal(elsewhere.requests.length, 0);
  assert.equal(orphanPin(), elsewhere.origin, "the pin did not move");
  assert.equal(p.pin(), here.origin);
});

test("S-model-key-follows only the person's page moves a key: a save without the page's control token is refused and moves nothing", { timeout: 60_000 }, async t => {
  const h = await followHome(t);
  const [here, there] = [await h.site(), await h.site()];
  const p = await savedProvider(h, "p", here);
  for (const route of ["/api/settings/models/p", "/api/settings/models/p/models"]) {
    const response = await fetch(h.home.origin + route, {
      method: "POST", headers: { origin: h.home.origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID() },
      body: JSON.stringify(form(there.baseUrl, { display_name: "p", connection_id: p.connection_id })),
    });
    assert.equal(response.status, 403, route);
  }
  assert.equal(there.requests.length, 0);
  assert.equal(p.pin(), here.origin);
});

test("S-model-key-follows switching to another account's key is still refused at an address that key was not saved for", { timeout: 60_000 }, async t => {
  const h = await followHome(t);
  const [oldSite, newSite] = [await h.site(), await h.site()];
  const p = await savedProvider(h, "p", oldSite);
  const other = await savedProvider(h, "other", oldSite);
  await h.save("p", form(newSite.baseUrl, { display_name: "p", connection_id: p.connection_id }));
  assert.equal(p.pin(), newSite.origin);
  const user: ActionCallContext = { actor_id: "follow-person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: ["connectors:management:read", "connectors:management:write"] };
  const report = await h.home.host.homeActionClient().invoke(user, connectorUsagesSwitchAction, { from_connection_id: p.connection_id, to_connection_id: other.connection_id }) as
    { results: Array<{ capability_id: string; switched: string[]; refused: Array<{ usage_id: string; code: string }> }> };
  const switched = report.results.find(result => result.capability_id === modelProviderSwitch.capability_id)!;
  assert.deepEqual(switched.switched, []);
  assert.equal(switched.refused.length, 1);
  assert.deepEqual(switched.refused, [{ usage_id: "p", code: "model_provider.origin_mismatch" }]);
  assert.equal(other.pin(), oldSite.origin, "the other account's key stays where it was saved for");
});

test("3C #3 store.retarget and commitModelProvider enforce expected_updated_at CAS against stale and concurrent connection edits", { timeout: 60_000 }, async t => {
  const h = await followHome(t);
  const [oldSite, newSite] = [await h.site(), await h.site()];
  const p = await savedProvider(h, "p", oldSite);
  const before = h.store(s => s.require(p.connection_id, "model-api"));

  // Direct store.retarget with a stale revision throws and leaves pin/updated_at untouched.
  assert.throws(
    () => h.store(s => s.retarget(p.connection_id, "model-api", newSite.baseUrl, "1970-01-01T00:00:00.000Z")),
    code("connector.connection.invalid"),
  );
  assert.equal(p.pin(), oldSite.origin);
  assert.equal(h.store(s => s.require(p.connection_id, "model-api").updated_at), before.updated_at);

  // HTTP save with a stale expected_connection_updated_at is refused with 400 and leaves pin untouched.
  await assert.rejects(
    h.save("p", form(newSite.baseUrl, {
      display_name: "p",
      connection_id: p.connection_id,
      check_connection: false,
      expected_connection_updated_at: "1970-01-01T00:00:00.000Z",
    })),
    (error: unknown) => isLocalHostHttpError(error) && error.status === 400 && error.code === "connector.connection.invalid",
  );
  assert.equal(p.pin(), oldSite.origin);

  // HTTP save with a stale provider expected_updated_at is refused with 400 and leaves pin untouched.
  await assert.rejects(
    h.save("p", form(newSite.baseUrl, {
      display_name: "p",
      connection_id: p.connection_id,
      check_connection: false,
      expected_updated_at: "1970-01-01T00:00:00.000Z",
    })),
    (error: unknown) => isLocalHostHttpError(error) && error.status === 400 && error.code === "model_provider.setup_invalid",
  );
  assert.equal(p.pin(), oldSite.origin);

  // Concurrent connection rename during verifyModelConnection aborts retarget via captured expected_connection_updated_at.
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const slowSite = await startModelStandIn(goodKey, "MOLIS_OK", {
    beforeReply: async () => {
      entered.resolve();
      await release.promise;
    },
  });
  t.after(() => slowSite.close());
  const pendingSave = h.save("p", form(slowSite.baseUrl, { display_name: "p", connection_id: p.connection_id, check_connection: true }));
  await entered.promise;
  h.store(s => s.rename(p.connection_id, "并发改名"));
  release.resolve();
  await assert.rejects(
    pendingSave,
    (error: unknown) => isLocalHostHttpError(error) && error.status === 400 && error.code === "connector.connection.invalid",
  );
  assert.equal(p.pin(), oldSite.origin, "concurrent connection change prevents retargeting the pin");

  // Passing the current revision succeeds and updates both the pin and updated_at.
  const current = h.store(s => s.require(p.connection_id, "model-api"));
  assert.equal(h.store(s => s.retarget(p.connection_id, "model-api", newSite.baseUrl, current.updated_at)), newSite.origin);
  assert.equal(p.pin(), newSite.origin);
  assert.notEqual(h.store(s => s.require(p.connection_id, "model-api").updated_at), current.updated_at);
});

test("3C #3 GET /api/settings/models and SSR expose connection_updated_at; rotating the key in another tab rejects retargeting on both Save and Save & Check", { timeout: 60_000 }, async t => {
  const h = await followHome(t);
  const rotatedKey = "fixture-rotated-key-9876543210";
  const oldSite = await h.site();
  const newSite = await startModelStandIn(rotatedKey);
  t.after(() => newSite.close());
  const p = await savedProvider(h, "p", oldSite);
  await h.save("local", form(oldSite.baseUrl, { display_name: "local", auth_mode: "none", check_connection: false }));

  const listed = await h.home.web.get<{ providers: Array<{ provider_id: string; updated_at: string; connection_updated_at?: string }> }>("/api/settings/models");
  const entry = listed.providers.find(row => row.provider_id === "p")!;
  const initialRevision = h.store(s => s.require(p.connection_id, "model-api").updated_at);
  assert.equal(entry.connection_updated_at, initialRevision, "GET /api/settings/models exposes the bound connection's updated_at");
  assert.equal(listed.providers.find(row => row.provider_id === "local")?.connection_updated_at, undefined, "keyless providers have no connection_updated_at");

  const ssrHtml = await (await fetch(`${h.home.origin}/settings/models?provider=p`)).text();
  assert.ok(ssrHtml.includes(`data-model-connection-updated="${initialRevision}"`), "SSR detail carries the bound connection's updated_at");
  assert.ok(ssrHtml.includes(`data-connection-updated="${initialRevision}"`), "SSR connection selector option carries updated_at");

  // Rotate the connection's key through the Connectors HTTP route (simulating another tab in /settings/connectors).
  const rotated = await fetch(`${h.home.origin}/api/settings/connectors/connections/${encodeURIComponent(p.connection_id)}`, {
    method: "PATCH",
    headers: {
      origin: h.home.origin,
      "content-type": "application/json",
      "x-molis-work-control-token": h.home.controlToken,
      "x-molis-work-idempotency-key": randomUUID(),
    },
    body: JSON.stringify({ token: rotatedKey }),
  });
  assert.equal(rotated.status, 200, await rotated.text());
  const rotatedRevision = h.store(s => s.require(p.connection_id, "model-api").updated_at);
  assert.notEqual(rotatedRevision, initialRevision);

  const keyChanged = (error: unknown) =>
    isLocalHostHttpError(error) && error.status === 400 && error.code === "connector.connection.invalid"
    && error.message === resolveActionErrorText({ text_key: "workbench.connectors.error.key-changed" }, "zh");

  // Both Save and Save & Check with the stale connection revision fail with workbench.connectors.error.key-changed and never send the rotated key to newSite.
  for (const check_connection of [false, true]) {
    await assert.rejects(
      h.save("p", form(newSite.baseUrl, {
        display_name: "p",
        connection_id: p.connection_id,
        expected_updated_at: entry.updated_at,
        expected_connection_updated_at: entry.connection_updated_at,
        check_connection,
      })),
      keyChanged,
      `check_connection=${check_connection}`,
    );
  }
  assert.equal(newSite.requests.length, 0, "rotated key must never be sent to the new base_url before CAS check");
  assert.equal(p.pin(), oldSite.origin, "pin remains at old origin after stale-connection refusal");

  // After reloading the fresh connection_updated_at, retargeting succeeds and returns the post-retarget connection_updated_at.
  const reloaded = await h.home.web.get<{ providers: Array<{ provider_id: string; updated_at: string; connection_updated_at?: string }> }>("/api/settings/models");
  const fresh = reloaded.providers.find(row => row.provider_id === "p")!;
  assert.equal(fresh.connection_updated_at, rotatedRevision);
  const moved = await h.home.web.post<{ checked: boolean; provider: { connection_updated_at?: string } }>("/api/settings/models/p", form(newSite.baseUrl, {
    display_name: "p",
    connection_id: p.connection_id,
    expected_updated_at: fresh.updated_at,
    expected_connection_updated_at: fresh.connection_updated_at,
    check_connection: true,
  }));
  assert.equal(moved.checked, true);
  assert.equal(p.pin(), newSite.origin);
  const postMoveRevision = h.store(s => s.require(p.connection_id, "model-api").updated_at);
  assert.equal(moved.provider.connection_updated_at, postMoveRevision);
});

test("3C #3 POST /api/settings/models/:id/models enforces expected_connection_updated_at CAS against rotated keys", { timeout: 60_000 }, async t => {
  const h = await followHome(t);
  const rotatedKey = "fixture-list-rotated-key-9876543210";
  const oldSite = await h.site();
  const listRequests: Array<{ url: string; offeredKey: string }> = [];
  const listServer = createServer((req, res) => {
    listRequests.push({
      url: req.url ?? "",
      offeredKey: String(req.headers.authorization ?? "").replace(/^Bearer /, ""),
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "listed-model-a" }] }));
  });
  await new Promise<void>(resolve => listServer.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { listServer.close(() => resolve()); listServer.closeAllConnections(); }));
  const listAddress = listServer.address();
  assert.ok(listAddress && typeof listAddress === "object");
  const newListBaseUrl = `http://127.0.0.1:${listAddress.port}/v1`;

  const p = await savedProvider(h, "p", oldSite);
  const listed = await h.home.web.get<{ providers: Array<{ provider_id: string; connection_updated_at?: string }> }>("/api/settings/models");
  const initialRevision = listed.providers.find(row => row.provider_id === "p")?.connection_updated_at;
  assert.ok(initialRevision, "initial connection_updated_at is exposed");

  // Rotate the connection's key in another tab (/settings/connectors).
  const rotated = await fetch(`${h.home.origin}/api/settings/connectors/connections/${encodeURIComponent(p.connection_id)}`, {
    method: "PATCH",
    headers: {
      origin: h.home.origin,
      "content-type": "application/json",
      "x-molis-work-control-token": h.home.controlToken,
      "x-molis-work-idempotency-key": randomUUID(),
    },
    body: JSON.stringify({ token: rotatedKey }),
  });
  assert.equal(rotated.status, 200, await rotated.text());
  const rotatedRevision = h.store(s => s.require(p.connection_id, "model-api").updated_at);
  assert.notEqual(rotatedRevision, initialRevision);

  const keyChanged = (error: unknown) =>
    isLocalHostHttpError(error) && error.status === 400 && error.code === "connector.connection.invalid"
    && error.message === resolveActionErrorText({ text_key: "workbench.connectors.error.key-changed" }, "zh");

  // Fetch models with stale expected_connection_updated_at is refused for both explicit connection_id and bound provider credential.
  for (const extra of [{ connection_id: p.connection_id }, {}]) {
    await assert.rejects(
      h.list("p", {
        base_url: newListBaseUrl,
        api_format: "openai-chat-completions",
        expected_connection_updated_at: initialRevision,
        ...extra,
      }),
      keyChanged,
      `stale expected_connection_updated_at must be refused (${JSON.stringify(extra)})`,
    );
  }
  assert.equal(listRequests.length, 0, "rotated key must never be sent to the new base_url on stale Fetch models");
  assert.equal(p.pin(), oldSite.origin, "pin stays unchanged after refused Fetch models");

  // Malformed non-string expected_connection_updated_at is rejected as invalid list request.
  await assert.rejects(
    h.list("p", {
      base_url: newListBaseUrl,
      api_format: "openai-chat-completions",
      connection_id: p.connection_id,
      expected_connection_updated_at: 123,
    }),
    (error: unknown) => isLocalHostHttpError(error) && error.status === 400 && error.code === "model_provider.list_invalid",
  );
  assert.equal(listRequests.length, 0);

  // Reloading the fresh connection_updated_at lets Fetch models proceed with the current rotated key.
  const fetched = await h.list("p", {
    base_url: newListBaseUrl,
    api_format: "openai-chat-completions",
    connection_id: p.connection_id,
    expected_connection_updated_at: rotatedRevision,
  }) as { models: Array<{ model_id: string }> };
  assert.deepEqual(fetched.models.map(m => m.model_id), ["listed-model-a"]);
  assert.deepEqual(listRequests, [{ url: "/v1/models", offeredKey: rotatedKey }]);
});
