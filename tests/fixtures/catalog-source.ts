import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { IntegrationProviderItem, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConnectionDescription } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import type { IntegrationBinding } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { ConnectorCallControl, ConnectorDriver, SourceAccountClient } from "@molis-ai/molis-work-contracts/services/connector-host";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { checkCandidateKey, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { connectionTenantOrigin, sourceAccountClientFor } from "@molis-ai/molis-work-service-connectors/testing";
import { connectorControl } from "./connector-control.js";
import { servicePlugin } from "./integration-plugins.js";
import { oauthNetwork, type OAuthNetworkAnswer } from "./oauth-network.js";
import { openTestHome } from "./test-home.js";

const binding = (integration: string, connection_id: string | null, config: Readonly<Record<string, string>> = {}): IntegrationBinding & { source_id: string } =>
  ({ source_id: integration, connection_id, credential_ref: null, config, has_account: connection_id !== null }) as never;

/** One driver, asked as the Feed asks it. The items are the events' payloads, so a test reads what the person would. */
function reader(driver: ConnectorDriver, control: () => ConnectorCallControl) {
  return {
    health: () => driver.health(control()),
    async sync(input: { cursor?: unknown; mode?: "normal" | "rebuild_cursor" } = {}) {
      const result = await driver.poll({ cursor: structuredClone(input.cursor ?? {}), ...(input.mode ? { intent: { sync_mode: input.mode } } : {}) }, control());
      if (!result.ok) return { ok: false as const, failure: result.failure, message: result.message, action: result.action, httpStatus: result.http_status, retryAfterAt: result.retry_after_at };
      return { ok: true as const, items: result.events.map(event => event.payload as unknown as IntegrationProviderItem), cursor: result.cursor_after, more: result.more === true };
    },
    /** What one pull tells whoever waits, event by event. */
    async told(cursor: unknown = null, since?: string) {
      const result = await driver.poll({ cursor: structuredClone(cursor), ...(since ? { intent: { sync_mode: "first_read", since } } : {}) }, control());
      assert.ok(result.ok, JSON.stringify(result));
      return { messages: result.events.map(({ message }) => message), cursor: result.cursor_after };
    },
    /** One pull as the Listener makes it: batch after batch while the source says there is more, each from the position the last one stored. */
    async pull(cursor: unknown = {}) {
      const items: IntegrationProviderItem[] = [];
      for (let batches = 1; ; batches++) {
        const result = await this.sync({ cursor });
        assert.ok(result.ok, JSON.stringify(result));
        assert.notDeepEqual(result.more && result.cursor, cursor, "a batch that says more moves on");
        items.push(...result.items);
        cursor = result.cursor;
        if (!result.more) return { items, cursor, batches };
      }
    },
  };
}

/** The position a source stored, read again after its poll window. */
export const later = (cursor: unknown) => ({ ...cursor as Record<string, unknown>, next_poll_at: "2026-01-01T00:00:00.000Z" });

/**
 * The catalog's services as the product runs them: the shipped plugin in its worker, an account saved in a Home, and every request sent by
 * the Host. Only the service at the far end is scripted, with `answer`; its request headers come with lower-case names.
 */
export async function catalogHome(t: TestContext) {
  const { home } = await openTestHome(t);
  const registry = await homeIntegrationRegistry(home);
  let current: OAuthNetworkAnswer = url => assert.fail(`no request expected: ${url}`);
  const sent = oauthNetwork(t, (url, init) => current(url, { ...init, headers: Object.fromEntries(Object.entries(init.headers).map(([name, value]) => [name.toLowerCase(), value])) }));
  return {
    home, registry, sent,
    answer(next: OAuthNetworkAnswer) { current = next; },
    async source(service: string, token = "fixture-token") {
      const { connection_id } = withConnectorConnections(home, store => {
        const row = store.createToken({ serviceId: service, displayName: "Fixture", token }), site = connectionTenantOrigin(service, { token }, home);
        if (site) store.assertTarget(row.connection_id, service, site);
        return row;
      });
      return this.connected(service, connection_id);
    },
    /** `integration`: another source of that service than the one that goes by its name, with what it is asked about. */
    async connected(service: string, connectionId: string, integration = service, config?: Readonly<Record<string, string>>) {
      const { connector_driver } = await registry.bind(integration, "source", binding(integration, connectionId, config));
      return reader(connector_driver, () => {
        const control = connectorControl();
        return { ...control, account: sourceAccountClientFor(home, registry, integration, connectionId, control) };
      });
    },
    /** The account a key belongs to, as the settings page checks it before saving. */
    account: (service: string, token = "fixture-token") => checkCandidateKey(home, { serviceId: service, token }),
  };
}

/** One service and one account, for a test that needs no more. */
export async function catalogSource(t: TestContext, service: string, answer: OAuthNetworkAnswer, token?: string) {
  const home = await catalogHome(t);
  home.answer(answer);
  return { ...await home.source(service, token), sent: home.sent };
}

/**
 * The same plugin over an account the test makes up, for what the Host would never hand a worker: a malformed site, a sign-in context that no
 * longer fits. Anything about what is sent or received belongs to `catalogHome`.
 */
export async function catalogWorker(service: string, description: Partial<PluginConnectionDescription>, answer: (url: string, init?: RequestInit) => Promise<Response>) {
  const definition = servicePlugin(service);
  const contribution = await definition.start({ requireGrant() {} } as unknown as PluginStartContext);
  const account: SourceAccountClient = {
    describe: async () => ({ bound: true, ...description }),
    async request({ url, method, headers, body }) {
      const response = await answer(url, { method, headers: { ...headers }, ...(typeof body === "string" ? { body } : {}) });
      return { status: response.status, headers: Object.fromEntries(response.headers), body: await response.text(), authenticated: true };
    },
  };
  const control = () => ({ ...connectorControl(), account });
  const source = contribution!.sources?.[service];
  return {
    ...(source ? reader((await source(binding(service, "made-up"))).connector_driver, control) : {}) as ReturnType<typeof reader>,
    identity: () => contribution!.accounts![service]!.identity(control()),
  };
}
