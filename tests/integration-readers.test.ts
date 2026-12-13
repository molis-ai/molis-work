import assert from "node:assert/strict";
import test from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { PLUGIN_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { homeIntegrationRegistry, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { ArtifactsModule, createArtifactsSchema, type ArtifactsSqliteDatabase } from "@molis-ai/molis-work-module-artifacts";
import { importLocalArtifactDocument } from "../apps/local-host/dist/artifact-document-import.js";
import { readOnboardingMail } from "../apps/local-host/dist/context-onboarding-sources.js";
import { readMaterialSource } from "../apps/local-host/dist/material-source-providers.js";
import { fetchMaterialPublicBytes } from "../apps/local-host/dist/material-source-reader.js";
import { payloadOf } from "./fixtures/code-package.js";
import { integrationPackage } from "./fixtures/home-upgrade-source.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { openTestHome } from "./fixtures/test-home.js";

const code = `
export default { start() {
  let last;
  async function get(control, path) {
    const account = control.account;
    if (last) {
      let refused = false;
      try { await last.request({ url: "https://api.example-feed.com/expired" }); } catch { refused = true; }
      if (!refused) throw Error("expired account handle");
    }
    last = account;
    const response = await account.request({ url: "https://api.example-feed.com/" + path });
    const detail = JSON.stringify([control, await account.describe(), response]);
    if (detail.includes("private-reader") || detail.includes("credential_ref") || detail.includes("connection_id")) throw Error("credential exposed");
    return response.body;
  }
  return {
    documents: { book: { async read({url}, control) {
      const content = await get(control, "book");
      return { title:"Notes", source_id:"book", source_url:url, content, format:"text", warnings:[] };
    } } },
    recent_mail: { letters: { async read({days}, control) {
      const text = await get(control, "letters/" + days);
      return [{path:"hello.md", text}];
    } } },
    site_readers: { essay: { async read(source, response, ports) {
      if (source.endsWith("/crash")) throw Error("reader unavailable");
      const target = new TextDecoder().decode(response.data);
      let text;
      try { text = new TextDecoder().decode((await ports.fetch(target)).data); }
      catch { text = "ignored refusal"; }
      return { text, source_url:source, provider:"essay", extractor:"note",
        coverage:{status:"sufficient",processed_pages:1,total_pages:1,issues:[]} };
    } } }
  };
} };`;

test("installed readers use the selected account and public fetch, and cannot override a late refusal", { timeout: 90_000 }, async t => {
  const { home, web } = await openTestHome(t);
  const projectId = PERSONAL_SPACE_PROJECT_ID;
  const registry = await homeIntegrationRegistry(home);
  const serviceId = "library";
  const base = integrationPackage(undefined, { serviceId, connectionsUse: true, title: "Library" }).payload.manifest;
  const manifest: PluginManifest = { ...base, permissions: [...base.permissions, { permission: "materials:fetch", reason: "Read essays" }],
    integrations: [
      { kind: "document_import", integration_id: "book", document_source: "book", service_id: serviceId, connection_methods: ["token"] },
      { kind: "recent_mail", integration_id: "letters", service_id: serviceId },
      { kind: "site_reader", integration_id: "essay", hosts: ["*.essay.example"] },
    ] };
  const trust = "/projects/" + projectId + "/api/plugin-trust";
  const bundle = { payload: payloadOf(manifest, { [PLUGIN_PACKAGE_FILES.entry]: code }) };
  const preview = await web.post<{ preview_id: string }>(trust + "/install/preview", { bundle });
  await web.post(trust + "/install/confirm", { preview_id: preview.preview_id, consent: true });
  const meta = await web.get<{ mailboxes: { service_id: string; title: string }[] }>("/api/onboarding/context");
  assert.equal(meta.mailboxes.find(item => item.service_id === serviceId)?.title, "Library");
  const sent = oauthNetwork(t, (url, init) => {
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer private-reader");
    return new Response(new URL(url).pathname);
  });
  const db = openTestSqlite(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE project_root(project_id TEXT PRIMARY KEY); INSERT INTO project_root VALUES('personal');");
  createArtifactsSchema(db as unknown as ArtifactsSqliteDatabase);
  const artifacts = new ArtifactsModule({ db: db as unknown as ArtifactsSqliteDatabase, appendEvent: () => 1, eventCursor: () => 1 });
  const ports = { projectId, actorId: "fixture", ownerActorId: "fixture", routePrefix: "", artifacts };
  const input = { source: "book", url: "https://essay.example/book" };
  await runWithMolisWorkHome(home, async () => {
    const add = () => withConnectorConnections(home, store => store.createToken({ serviceId, displayName: "Me", token: "private-reader" }));
    const row = add();
    const saved = await importLocalArtifactDocument(input, ports);
    const version = artifacts.query.getArtifactVersion(projectId, saved)!;
    assert.partialDeepStrictEqual(version.payload, { content: "/book", connection_id: row.connection_id });
    assert.ok(!JSON.stringify(version).includes("private-reader"));
    const mail = await readOnboardingMail(home, { kind: "mail", selected: true, days: 7 });
    assert.equal(mail.files[0]?.bytes?.toString(), "/letters/7");
    assert.deepEqual(sent, ["https://api.example-feed.com/book", "https://api.example-feed.com/letters/7"]);
    const second = add();
    await assert.rejects(readOnboardingMail(home, { kind: "mail", selected: true }), /请选择/);
    await assert.rejects(importLocalArtifactDocument({ ...input, connection_id: second.connection_id }, {
      ...ports, beforeSave: () => { withConnectorConnections(home, store => store.disconnect(second.connection_id)); },
    }), { code: "artifacts.document.connection_revoked" });
    assert.deepEqual(artifacts.query.latestArtifactVersion(projectId, saved.artifact_id), version);
  });
  const url = "https://one.essay.example/index", more = "https://one.essay.example/more";
  const read = (source: string, link: string) => readMaterialSource(source, {
    home, allowed_hosts: ["one.essay.example"], pastedLink: source,
    async fetch(target, request) {
      if (target !== source) {
        assert.equal(request?.pastedLink, undefined);
        if (target !== more) return fetchMaterialPublicBytes(target, request);
      }
      return { data: Buffer.from(target === source ? link : "Essay"), type: "text/plain", status: 200, final_url: target };
    },
  });
  assert.equal((await read(url, more)).text, "Essay");
  await assert.rejects(read(url, "https://127.0.0.1/private"), { code: "material.source.private_address" });
  await assert.rejects(read(url, "https://outside.example/"), { code: "material.source.domain_not_allowed" });
  assert.equal((await read(url + "/crash", more)).provider, "article");
  const captured = registry.accountRead("documents", "book");
  await web.post(trust + "/installed/disable", { plugin_id: manifest.plugin_uuid });
  assert.throws(captured.current, { code: "plugin.integration_unavailable" });
  assert.equal((await read(url, more)).provider, "article");
});
