import assert from "node:assert/strict";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { servicePlugin } from "./integration-plugins.js";

export function alternateAsanaIntegration(): PluginDefinition {
  const definition = servicePlugin("asana");
  const { ui: { locales: _locales, ...ui }, connection_services, name_text: _nameText, summary_text: _summaryText, ...manifest } = definition.manifest;
  const service = connection_services?.[0];
  assert.ok(service);
  // The replacement owns its display text. The service's authentication fields and endpoints stay the same.
  return { ...definition, manifest: {
    ...manifest, plugin_uuid: "296d2525-b2bf-43fb-bdc6-a908599c22b8", ui,
    permissions: manifest.permissions.map(({ reason_text: _reasonText, ...permission }) => permission),
    actions: manifest.actions?.map(({ action: { title_text: _title, description_text: _description, ...action }, ...entry }) => ({ ...entry, action })),
    connection_services: [{
      ...service,
      summary: "Asana fixture account",
      auth_help: "Connect an Asana fixture account",
      ...(service.card ? { card: { ...service.card, ...(service.card.does ? { does: { things: "Asana tasks", writes: "Creating tasks", watches: "Task updates" } } : {}) } } : {}),
      auth: { methods: service.auth.methods.map(method => {
        if (method.kind === "token") return { ...method, label: "Asana access token", placeholder: "Paste the access token" };
        if (method.kind === "oauth") return { ...method, note: "Authorize the Asana account" };
        return method;
      }) },
      capabilities: service.capabilities.map((capability, index) => ({ ...capability, label: index === 0 ? "Read Asana updates" : "Check the current account" })),
      setup_links: service.setup_links?.map(link => ({ ...link, label: "Asana settings" })),
      guides: service.guides?.map(guide => ({ ...guide, note: "Connect the Asana fixture account",
        ...(guide.connected_note === undefined ? {} : { connected_note: "Asana fixture account connected" }),
        links: guide.links.map(link => ({ ...link, label: "Asana settings" })) })),
    }],
  } };
}
