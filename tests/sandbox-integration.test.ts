import { declarationIssues, declarationRefusal } from "./fixtures/declaration-manifest.js";
import { startFixture } from "./fixtures/integration-plugins.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConnectionServiceDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { definePlugin, parsePluginManifest, pollingSource } from "@molis-ai/molis-work-plugin-sdk";
import { IntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";

// S-95, RAC-899: where an integration's service origins come from. A service the platform's request table has takes the table's origins
// (the Host's request port, `connector-plugin-requests.ts`); any other service declares its own, each an exact public `https://` origin the
// SDK checks; a plugin the Host builds declares none. An installed integration is a code package like any other (batch 113 X-2a): its
// pulls are covered by `tests/security-invariants-sandbox-signed-resources.test.ts` and `tests/integration-registry.test.ts`.

const PLUGIN_ID = "bcb63822-a68c-486f-8808-80a875a7d22f";

const service = (id: string, extra: Partial<PluginConnectionServiceDeclaration> = {}): PluginConnectionServiceDeclaration => ({
  service_id: id, title: `${id} service`, group_id: "work", summary: `${id} fixture`, auth_kind: "token",
  auth: { methods: [{ kind: "token", label: `${id} token` }] }, capabilities: [{ label: "Feed 拉取", fulfillment: "live" }], ...extra,
});
const SERVICE = service("example-feed", { origins: ["https://api.example-feed.com"] });

function manifest(extra: Partial<PluginManifest> = {}): PluginManifest {
  return {
    plugin_uuid: PLUGIN_ID, name: "Feed probe",
    publisher: { publisher_id: "io.example" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [{ permission: "storage:private", reason: "保存这个插件自己的数据" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    connection_services: [SERVICE], integrations: [{ integration_id: "example-feed", kind: "source", service_id: "example-feed" }],
    ...extra,
  };
}
const refusedWith = (pattern: RegExp) => (error: unknown) => error instanceof ActionError && error.code === "plugin.declaration_invalid" && pattern.test(declarationIssues(error));

test("RAC-899: a service's own origins are only exact public https origins, each written once", () => {
  for (const origin of ["http://api.example-feed.com", "https://api.example-feed.com/", "https://api.example-feed.com/v1", "https://user@api.example-feed.com",
    "https://93.184.216.34", "https://[2606:2800::1]", "https://localhost", "https://feed.localhost", "https://printer.local", "https://intranet", "https://*.example-feed.com"]) {
    assert.throws(() => parsePluginManifest(manifest({ connection_services: [service("example-feed", { origins: [origin] })] })), (error: unknown) => error instanceof ActionError && /: origin /u.test(declarationIssues(error)), origin);
  }
  assert.throws(() => parsePluginManifest(manifest({ connection_services: [service("example-feed", { origins: ["https://api.example-feed.com", "https://api.example-feed.com"] })] })), declarationRefusal(/origins has duplicates/u));
  assert.doesNotThrow(() => parsePluginManifest(manifest({ connection_services: [service("example-feed", { origins: ["https://api.example-feed.com", "https://api.example-feed.com:8443"] })] })));
});

test("RAC-899: shipped and installed integrations both declare origins in their Manifest and obey the same C-04 origin checks", async () => {
  const registry = new IntegrationRegistry();
  const declared = manifest({ entrypoints: [{ deployment: "local", entrypoint: "./dist/index.js" }] });
  const source = pollingSource({ manifest: declared,
    createProvider: () => ({ type: "probe", health: async () => ({ ok: true, status: "connected", message: "" }), sync: async () => ({ ok: true, mode: "live", items: [], cursor: null }) }) });
  const plugin = definePlugin({ manifest: declared, async start() { return { sources: { "example-feed": source } }; } });
  await startFixture(registry, plugin);
  assert.deepEqual(registry.requestService("example-feed")?.origins, ["https://api.example-feed.com"]);
  assert.equal(registry.connectionServices().some(item => item.declaration.service_id === "example-feed"), true);
  registry.detach(PLUGIN_ID);
  // Invalid origin is still refused by the registry via parsePluginManifest (C-04).
  const badManifest = manifest({ connection_services: [service("example-feed", { origins: ["http://api.example-feed.com"] })] });
  await assert.rejects(startFixture(registry, { ...plugin, manifest: badManifest }), refusedWith(/: origin /u));
});

test("C-04: tenant.gateway.path refuses query, fragment, traversal, double slashes, trailing slash, and whitespace/control characters", () => {
  const withGateway = (path: string) => manifest({
    connection_services: [service("example-feed", {
      tenant: { domain: "atlassian.net", site_keys: ["site_url"], gateway: { origin: "https://api.atlassian.com", path: path as never } },
    })],
  });
  for (const bad of [
    "/ex/{service}/{cloud_id}?x=1",
    "/ex/{service}/{cloud_id}#frag",
    "/ex/../{service}/{cloud_id}",
    "/ex/./{service}/{cloud_id}",
    "//ex/{service}/{cloud_id}",
    "/ex/{service}/{cloud_id}/",
    "/ex/{service}/{cloud_id} ",
    "/ex/{service}\n/{cloud_id}",
    "/ex\\{service}/{cloud_id}",
    "/ex/{service}/{other}/{cloud_id}",
  ]) {
    assert.throws(() => parsePluginManifest(withGateway(bad)), refusedWith(/tenant\.gateway\.path/u), bad);
  }
  assert.doesNotThrow(() => parsePluginManifest(withGateway("/ex/{service}/{cloud_id}")));
});
