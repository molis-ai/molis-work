import { PLUGIN_PACKAGE_FILES, type PluginManifest, type PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ConnectorRequestTenant } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";

import { packageAuthor, payloadOf } from "./code-package.js";

const PLUGIN_ID = "bcb63822-a68c-486f-8808-80a875a7d22f";
const ORIGINS = ["https://api.example-feed.com"];

/**
 * The integration's code (`index.mjs`): it starts once and binds each source to a driver that answers health and one pull, and an adapter that
 * makes the pulled event a signal draft. `tag` marks what it answers (the health message, the pulled item and the cursor).
 */
export const integrationCode = (manifest: PluginManifest, tag = "ok") => `globalThis.__feedprobeLoaded = true;
const PLUGIN = ${JSON.stringify(manifest.plugin_uuid)}, TAG = ${JSON.stringify(tag)};
export default {
  start() {
    function source(binding) {
      return {
        connector_driver: {
          driver_id: PLUGIN + ":connector",
          async health() { return { ok: true, status: "connected", message: TAG }; },
          async poll() {
            const at = new Date().toISOString(), id = TAG === "ok" ? "e-" + binding.source_id : TAG;
            return { ok: true, mode: "live", cursor_after: TAG === "ok" ? "c1" : TAG,
              events: [{ raw_event_id: "raw-" + id, provider_dedupe_id: id, occurred_at: at, observed_at: at, payload: { title: TAG === "ok" ? "T" : TAG, summary: TAG === "ok" ? "pulled" : TAG } }] };
          },
        },
        signal_adapter: {
          adapter: { plugin_id: PLUGIN },
          toSignalDraft(event, source) {
            return { kind: "update", occurred_at: event.occurred_at, observed_at: event.observed_at, payload: event.payload, content_refs: [],
              provenance: { provider_plugin_id: PLUGIN, project_id: source.project_id, source_id: source.source_id } };
          },
        },
      };
    }
    const ids = ${JSON.stringify(manifest.integrations?.filter(i => i.kind === "source").map(i => i.integration_id) ?? [])};
    const imports = ${JSON.stringify(manifest.integrations?.filter(i => i.kind === "document_import").map(i => i.integration_id) ?? [])};
    return { sources: Object.fromEntries(ids.map(id => [id, source])),
      documents: Object.fromEntries(imports.map(id => [id, { async read() { return {}; } }])) };
  },
};
`;

/** A signed integration code package declaring one connection service and its source integration; `code` replaces its `index.mjs`. */
export function integrationPackage(publisher = packageAuthor(), options: { pluginId?: string; serviceId?: string; integrationId?: string; version?: string; origins?: string[]; tenant?: ConnectorRequestTenant; title?: string; code?: string; connectionsUse?: boolean } = {}): PluginPackageBundle {
  const pluginId = options.pluginId ?? PLUGIN_ID, serviceId = options.serviceId ?? "example-feed";
  const manifest: PluginManifest = {
    plugin_uuid: pluginId, name: "Feed probe",
    publisher: { publisher_id: publisher.label },
    entrypoints: [{ deployment: "local", entrypoint: "./" + PLUGIN_PACKAGE_FILES.entry }],
    permissions: [{ permission: "storage:private", reason: "保存这个插件自己的数据" },
      ...options.connectionsUse ? [{ permission: "connections:use", reason: "通过本人选的账号读取来源" }] : []],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    // A signed code package runs in each partition it is installed in (batch 109-3): it declares no runtime scope.
    connection_services: [{ service_id: serviceId, title: options.title ?? "Example feed", group_id: "work", summary: "Example feed fixture", auth_kind: "token",
      auth: { methods: [{ kind: "token", label: "Example token" }] }, capabilities: [{ label: "Feed 拉取", fulfillment: "live" }],
      ...(options.tenant ? { tenant: options.tenant } : options.origins?.length === 0 ? {} : { origins: options.origins ?? ORIGINS }) }],
    integrations: [{ integration_id: options.integrationId ?? serviceId, kind: "source", service_id: serviceId }],
  };
  const payload = payloadOf(manifest, { [PLUGIN_PACKAGE_FILES.entry]: options.code ?? integrationCode(manifest) });
  return { payload };
}
