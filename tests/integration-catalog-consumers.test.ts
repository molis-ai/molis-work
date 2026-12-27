import { tokenCard } from "./fixtures/integration-plugins.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import type { WorkEvent } from "@molis-ai/molis-work-contracts/platform/actions";
import { feedQueryActions, feedSourceActions } from "@molis-ai/molis-work-plugin-feed";
import type { ArtifactDocumentSourceOffer } from "@molis-ai/molis-work-module-artifacts";
import { payloadOf } from "./fixtures/code-package.js";
import { createLocalFeedApplication } from "./fixtures/feed-library.js";
import { person, ref } from "./fixtures/home-sandbox.js";
import { integrationCode, integrationPackage } from "./fixtures/home-upgrade-source.js";
import { openTestHome } from "./fixtures/test-home.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

test("installing a new service updates Feed, Inbox, document import and the connections page", async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Catalog consumers", ["feed", "inbox"].map(builtinPluginUuid));
  const client = typedActionClient(home.host.actionClient(project.reference));
  const service = "team-notebook", document = "notebook-page";
  const base = integrationPackage(undefined, { serviceId: service, connectionsUse: true }).payload.manifest;
  // A single installation supplies more services than fit on the old Feed options list.
  const otherServiceIds = Array.from({ length: 70 }, (_, index) => `notebook-${index}`);
  const manifest = { ...base, connection_services: [
    ...otherServiceIds.map(service_id => ({ ...base.connection_services![0]!, service_id })),
    { ...base.connection_services![0]!, category: "organization" as const, ui_kind: "models" },
  ], integrations: [...otherServiceIds.map(service_id => ({ kind: "source" as const, service_id, integration_id: service_id })), ...base.integrations!, { integration_id: document, kind: "document_import" as const, document_source: document, service_id: service, connection_methods: ["token" as const] }] };
  const bundle = { payload: payloadOf(manifest, { "index.mjs": integrationCode(manifest) }) };
  const owner = person(project.project_id);
  const who = { ...owner, permissions: [...owner.permissions, "sources:pull_connector", "feed:read", "feed:write", "inbox:read", "evidence:read"] };
  const services = async () => (await client.invoke(who, feedQueryActions.connections, {})).others ?? [];
  assert.ok(!(await services()).some(row => row.service_id === service));
  const preview = await client.invoke(owner, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
  await client.invoke(owner, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });

  await home.web.post("/api/settings/connectors/connections", { ...await tokenCard(home.home, service), display_name: "記録用", token: "fixture-catalog-source" });
  const installed = await services();
  const installedIds = new Set(installed.map(row => row.service_id));
  for (const id of otherServiceIds) assert.ok(installedIds.has(id), id);
  const offer = installed.find(row => row.service_id === service);
  assert.equal(offer?.plugin_id, manifest.plugin_uuid);
  assert.equal(offer?.bound, true, "the account for the service after the first page is offered");
  assert.deepEqual(offer?.label_ref, { literal: base.connection_services![0]!.title });

  const { source } = await client.invoke(who, feedSourceActions.add_account, { service, name: "My personal Gmail notes" });
  const now = new Date();
  const { item, attention } = await home.host.withProject(project.reference, async runtime => {
    const feed = createLocalFeedApplication(runtime.store.db);
    const ingest = (id: string) => feed.ingestItem({ source, externalId: id, title: id, summary: id, occurredAt: now.toISOString(), attention: false }).item;
    const item = ingest("Feed note");
    const attention = feed.ensureInboxEntryForFeedItem(project.project_id, ingest("Inbox note").item_id, "manual").entry;
    await feed.flushPendingJudgments();
    return { item, attention };
  });
  const window = { from: new Date(now.getTime() - 1).toISOString(), now: now.toISOString(), to: new Date(now.getTime() + 1).toISOString() };
  const events = async (capability_id: string) => (await client.invoke(who, { capability_id }, window) as { events: WorkEvent[] }).events;
  assert.equal((await events("feed.events")).find(event => event.subject.id === item.item_id)?.category, "organization");
  assert.equal((await events("inbox.events")).find(event => event.subject.id === attentionEntryKey(attention))?.category, "organization");

  const path = `/projects/${project.project_id}/api/artifacts/import`;
  const { offered } = await home.web.get<{ offered: ArtifactDocumentSourceOffer[] }>(path + "/sources");
  assert.deepEqual(offered.find(row => row.source === document), { source: document, service_id: service, plugin_id: manifest.plugin_uuid, label_ref: offer!.label_ref });
  // A reader returning no document cannot cause the Host to save one.
  await assert.rejects(home.web.post(path, { source: document, url: "https://example.com/page" }), { code: "artifacts.document.driver_unavailable" });
  await assert.rejects(home.web.post(path, { source: "undeclared", url: "https://example.com/page" }), { code: "artifacts.document.source_invalid" });

  const page = await fetch(home.origin + "/settings/connections", { headers: { "accept-language": "ja" } });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(/<html[^>]* lang="ja"/u.test(html), "the page uses the requested Japanese locale");
  assert.ok(html.includes(`data-connector-item="${service}"`), "the new service has its own part on the page");
  assert.ok(html.includes(`data-box-pick="${service}"`), "and is found by name in the box");
});
