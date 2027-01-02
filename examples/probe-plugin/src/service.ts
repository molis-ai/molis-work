import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
import { defineErrorCodes, isRecord, parseJson, objectSchema, pollingSource, serviceAction, type PluginContribution, type PluginManifest } from "@molis-ai/molis-work-plugin-sdk";

const note = objectSchema({ title: { type: "string" } });
export const readNotes = serviceAction("probe.account.read", {
  title: "Read notes", description: "Read the first two notes in the selected account.",
  title_text: { key: "probe.account.read" }, description_text: { key: "probe.account.read.description" },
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

const errors = defineErrorCodes("probe", {
  needs_auth: "unavailable", denied: "forbidden", rate_limited: "rate_limited", provider: "upstream",
}, { needs_auth: "reconnect" });

async function accountText(control: ConnectorCallControl, url: string) {
  await control.beforeEffect();
  if (!control.account) throw errors.needs_auth("No account selected", { key: "probe.error.account" });
  const response = await control.account.request({ url });
  control.current();
  if (response.status === 401) throw errors.needs_auth("Account credentials refused", { key: "probe.error.account" }, { credential_refused: true });
  if (response.status === 403) throw errors.denied("Reading this content is forbidden", { key: "probe.error.denied" });
  if (response.status === 429) throw errors.rate_limited("Account request rate limited", { key: "common.service.rate-limited" });
  if (response.status !== 200) throw errors.provider("Account request returned HTTP " + response.status, { key: "common.error.upstream" });
  return response.body;
}

export function serviceCalls(manifest: PluginManifest): PluginContribution {
  return {
    documents: { "probe-document": { async read({ url }, control) {
      const document = parseJson<unknown>(await accountText(control, "https://probe.example.org/document"), null);
      if (!isRecord(document) || typeof document.title !== "string" || !document.title.trim() || typeof document.content !== "string") {
        throw errors.provider("Invalid note document response", { key: "common.error.upstream" });
      }
      return { title: document.title, content: document.content, source_url: url, source_id: "note", format: "text", warnings: [] };
    } } },
    recent_mail: { "probe-mail": { async read({ days }, control) {
      const text = await accountText(control, "https://probe.example.org/mail?days=" + days);
      return [{ path: "message.md", text }];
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
