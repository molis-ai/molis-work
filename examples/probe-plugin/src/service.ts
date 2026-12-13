import type { PluginContribution, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { objectSchema, pollingSource, serviceAction } from "@molis-ai/molis-work-plugin-sdk";

const note = objectSchema({ title: { type: "string" } });
export const readNotes = serviceAction("probe.account.read", {
  title: "Read notes", description: "Read the first two notes in the selected account.",
  title_text: { key: "probe.read" }, description_text: { key: "probe.service" },
  account: { service_id: "probe", methods: ["token"] }, effect: "read",
  input: objectSchema({}), output: objectSchema({ first: note, second: note }),
}, async (_, { request }) => {
  const first = await request("/first", { response: note });
  const second = await request("/second", { response: note });
  return { first: first.data, second: second.data };
});

export const service = {
  connection_services: [{
    service_id: "probe", title: { key: "probe.name" }, group_id: "work", summary: { key: "probe.service" },
    auth_kind: "token", auth: { methods: [{ kind: "token", label: { key: "probe.token" } }] },
    capabilities: [{ label: { key: "probe.service" }, fulfillment: "live" }], origins: ["https://probe.example.org"],
  }, {
    service_id: "probe-public", title: { key: "probe.public" }, group_id: "work", summary: { key: "probe.read" },
    auth_kind: "none", auth: { methods: [] }, origins: ["https://probe.example.org"],
    capabilities: [{ label: { key: "probe.read" }, fulfillment: "live" }],
  }],
  integrations: [
    { integration_id: "probe-document", service_id: "probe", kind: "document_import", document_source: "probe-doc", connection_methods: ["token"] },
    { integration_id: "probe-mail", service_id: "probe", kind: "recent_mail" },
    { integration_id: "probe-page", kind: "site_reader", hosts: ["probe.example.org"] },
    { integration_id: "probe-notes", service_id: "probe-public", kind: "source",
      setup: { fields: [{ key: "address", label: { key: "probe.address" }, editable: true }],
        presets: [{ id: "notes", label: { key: "probe.public" }, values: { address: "https://probe.example.org/notes" } }],
        target: { transport: "https", url_field: "address" } } },
    { integration_id: "probe-source", service_id: "probe", kind: "source" },
    { integration_id: "probe-search", service_id: "probe", kind: "web_search" },
  ],
} satisfies Pick<PluginManifest, "connection_services" | "integrations">;

export function serviceCalls(manifest: PluginManifest): PluginContribution {
  return {
    documents: { "probe-document": { async read({ url }, control) {
      const response = await control.account!.request({ url: "https://probe.example.org/document" });
      return { title: "Note", content: response.body, source_url: url, source_id: "note", format: "text", warnings: [] };
    } } },
    recent_mail: { "probe-mail": { async read({ days }, control) {
      const response = await control.account!.request({ url: "https://probe.example.org/mail?days=" + days });
      return [{ path: "message.md", text: response.body }];
    } } },
    site_readers: { "probe-page": { async read(source, page, ports) {
      const more = await ports.fetch("https://probe.example.org/more");
      const decode = new TextDecoder();
      return { source_url: source, status: page.status, provider: "probe", extractor: "probe", text: decode.decode(page.data) + decode.decode(more.data),
        coverage: { status: "sufficient", processed_pages: 1, total_pages: 1, issues: [] } };
    } } },
    sources: {
      "probe-notes": pollingSource({ manifest, createProvider: () => ({
        type: "notes",
        async health() { return { ok: true, status: "connected", message: "ready" }; },
        async sync({ cursor }, control) {
          const etag = (cursor as { etag?: string } | null)?.etag;
          const response = await control.request!(etag ? { etag } : undefined);
          if (response.status === 304) return { ok: true, mode: "live", cursor, items: [] };
          if (response.status !== 200) return { ok: false, mode: "live", failure: "provider", message: "Notes unavailable" };
          return { ok: true, mode: "live", cursor: { etag: response.etag }, items: [{
            externalId: response.final_url, url: response.final_url, title: response.body, summary: response.body,
            material: { text: response.body, content_type: "text/plain", provenance: { url: response.final_url } },
          }] };
        },
      }) }),
      "probe-source": pollingSource({ manifest, createProvider: binding => ({
        type: "probe",
        async health() { return { ok: true, status: "connected", message: "ready" }; },
        async sync() {
          return { ok: true, mode: "fixture", items: [], cursor: { source: binding.source_id, account: binding.has_account,
            connection: binding.connection_id, credential: binding.credential_ref } };
        },
      }) }),
    },
    web_search: { "probe-search": { async search({ query }) {
      return { ok: true, results: [{ title: query, url: "https://probe.example.org/", snippet: query }] };
    } } },
  };
}
