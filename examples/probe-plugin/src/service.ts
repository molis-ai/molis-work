import type { PluginContribution, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pollingSource } from "@molis-ai/molis-work-plugin-sdk";

export const service = {
  connection_services: [{
    service_id: "probe", title: { key: "probe.name" }, group_id: "work", summary: { key: "probe.service" },
    auth_kind: "token", auth: { methods: [{ kind: "token", label: { key: "probe.token" } }] },
    capabilities: [{ label: { key: "probe.service" }, fulfillment: "live" }], origins: ["https://probe.example.org"],
  }],
  integrations: [
    { integration_id: "probe-source", service_id: "probe", kind: "source" },
    { integration_id: "probe-search", service_id: "probe", kind: "web_search" },
  ],
} satisfies Pick<PluginManifest, "connection_services" | "integrations">;

export function serviceCalls(manifest: PluginManifest): PluginContribution {
  return {
    sources: { "probe-source": pollingSource({ manifest, createProvider: binding => ({
      type: "probe",
      async health() { return { ok: true, status: "connected", message: "ready" }; },
      async sync() {
        return { ok: true, mode: "fixture", items: [], cursor: { source: binding.source_id, account: binding.has_account,
          connection: binding.connection_id, credential: binding.credential_ref } };
      },
    }) }) },
    web_search: { "probe-search": { async search({ query }) {
      return { ok: true, results: [{ title: query, url: "https://probe.example.org/", snippet: query }] };
    } } },
  };
}
