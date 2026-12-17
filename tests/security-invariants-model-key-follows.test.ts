// S-model-key-follows: a saved model key follows its provider to a new address only when the person changes that address on the
// settings page and nothing else relies on the key (user decision 108, 2026-12-04). What stays refused: a connection something else
// uses, any entry that is not the person's own page, the pin every other consumer keeps (`assertTarget`), and switching accounts.
import { resolveActionErrorText } from "../apps/local-host/dist/ui-error-words.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
  assert.deepEqual(switched.refused, [{ usage_id: "p", code: "model_provider.origin_mismatch" }]);
  assert.equal(other.pin(), oldSite.origin, "the other account's key stays where it was saved for");
});
