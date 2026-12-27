import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { ArtifactsModule, createArtifactsSchema, type ArtifactsSqliteDatabase } from "@molis-ai/molis-work-module-artifacts";
import { importLocalArtifactDocument } from "../apps/local-host/dist/artifact-document-import.js";
import { readOnboardingMail } from "../apps/local-host/dist/context-onboarding-sources.js";
import { homeSiteReaders } from "../apps/local-host/dist/material-site-readers.js";
import { readMaterialSource } from "@molis-ai/molis-work-service-materials";
import { fetchMaterialPublicBytes } from "@molis-ai/molis-work-service-materials/testing";
import { payloadOf } from "./fixtures/code-package.js";
import { integrationPackage } from "./fixtures/home-upgrade-source.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { openTestHome } from "./fixtures/test-home.js";
import { withBody } from "./fixtures/artifacts.js";

function documentPorts(t: TestContext) {
  const db = openTestSqlite(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE project_root(project_id TEXT PRIMARY KEY); INSERT INTO project_root VALUES('personal');");
  createArtifactsSchema(db as unknown as ArtifactsSqliteDatabase);
  const artifacts = new ArtifactsModule({ db: db as unknown as ArtifactsSqliteDatabase, appendEvent: () => 1, eventCursor: () => 1 });
  return { projectId: PERSONAL_SPACE_PROJECT_ID, actorId: "fixture", ownerActorId: "fixture", routePrefix: "", artifacts };
}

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
  const ports = documentPorts(t), { artifacts } = ports;
  const input = { source: "book", url: "https://essay.example/book" };
  await runWithMolisWorkHome(home, async () => {
    const add = () => withConnectorConnections(home, store => store.createToken({ serviceId, displayName: "Me", token: "private-reader" }));
    const row = add();
    const saved = await importLocalArtifactDocument(input, ports);
    // The body is the 成果库's asset in the Home (batch 111-3b), read with the row.
    const version = withBody(home, artifacts.query.getArtifactVersion(projectId, saved))!;
    assert.partialDeepStrictEqual(version.payload, { content: "/book", connection_id: row.connection_id });
    assert.ok(!JSON.stringify(version).includes("private-reader"));
    const mail = await readOnboardingMail(home, { kind: "mail", selected: true, days: 7 });
    assert.equal(mail.files[0]?.bytes?.toString(), "/letters/7");
    assert.deepEqual(sent, ["https://api.example-feed.com/book", "https://api.example-feed.com/letters/7"]);
    const second = add();
    await assert.rejects(readOnboardingMail(home, { kind: "mail", selected: true }),
      { code: "actions.input_invalid", text_key: "workbench.context-onboarding.error.mail-choice" });
    await assert.rejects(importLocalArtifactDocument({ ...input, connection_id: second.connection_id }, {
      ...ports, beforeSave: () => { withConnectorConnections(home, store => store.disconnect(second.connection_id)); },
    }), { code: "artifacts.document.connection_revoked" });
    assert.deepEqual(withBody(home, artifacts.query.latestArtifactVersion(projectId, saved.artifact_id)), version);
  });
  const url = "https://one.essay.example/index", more = "https://one.essay.example/more";
  const read = (source: string, link: string) => readMaterialSource(source, {
    siteReader: homeSiteReaders(home), allowed_hosts: ["one.essay.example"], pastedLink: source,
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

test("shipped document workers receive signed responses and a revoked grant stops the second request", { timeout: 90_000 }, async t => {
  const { home, host } = await openTestHome(t);
  const registry = await homeIntegrationRegistry(home);
  const projectId = PERSONAL_SPACE_PROJECT_ID;
  const ports = documentPorts(t), { artifacts } = ports;
  const id = "Document1234567";
  const google = { source: "google-docs", url: "https://docs.google.com/document/d/" + id + "/edit" };
  const revoke = async () => host.permissions!.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: projectId }, {
    scope: { kind: "partition", partitionId: projectId },
    subjectKey: "plugin:" + registry.integration("google-docs")!.plugin_id, capability: "service:connections:use", enabled: false,
  });
  let withdraw = false;
  const seen = oauthNetwork(t, async (url, init) => {
    const auth = new Headers(init.headers).get("authorization");
    if (url.startsWith("https://www.googleapis.com/")) {
      assert.equal(auth, "Bearer private-reader-google");
      if (withdraw) await revoke();
      if (url.includes("/export?")) return new Response("Plain text");
      return Response.json({ id, name: "Google", mimeType: "application/vnd.google-apps.document" });
    }
    assert.equal(new URL(url).origin, "https://open.feishu.cn");
    if (url.endsWith("/internal")) {
      assert.deepEqual(JSON.parse(init.body), { app_id: "app", app_secret: "private-reader-secret" });
      return Response.json({ code: 0, tenant_access_token: "private-reader-access" });
    }
    assert.equal(auth, "Bearer private-reader-access");
    return Response.json({ code: 0, data: url.endsWith("/raw_content") ? { content: "Document body" } : { document: { document_id: id, title: "Feishu" } } });
  });
  await runWithMolisWorkHome(home, async () => {
    withConnectorConnections(home, store => {
      store.createToken({ serviceId: "google-drive", displayName: "Google", token: "private-reader-google" });
      store.createToken({ serviceId: "feishu", displayName: "Feishu", token: "app:private-reader-secret" });
    });
    for (const [input, content] of [[google, "Plain text"], [{ source: "feishu", url: "https://team.feishu.cn/docx/" + id }, "Document body"]] as const) {
      const saved = await importLocalArtifactDocument(input, ports);
      const version = withBody(home, artifacts.query.getArtifactVersion(projectId, saved))!;
      assert.partialDeepStrictEqual(version.payload, { content, source_id: id, format: "text" });
      assert.ok(!JSON.stringify(version).includes("private-reader"));
    }
    const before = artifacts.query.listArtifacts(projectId);
    withdraw = true;
    seen.length = 0;
    await assert.rejects(importLocalArtifactDocument(google, ports), error =>
      ["actions.forbidden", "plugin.grant_denied"].includes((error as { code: string }).code));
    assert.equal(seen.length, 1);
    assert.deepEqual(artifacts.query.listArtifacts(projectId), before);
  });
});

test("shipped site workers follow public subtitles and note images through the same guarded fetch", { timeout: 90_000 }, async t => {
  const { home } = await openTestHome(t);
  const video = "https://www.bilibili.com/video/BVexample", note = "https://www.xiaohongshu.com/explore/abc";
  const subtitles = "https://cdn.example/subtitles";
  const read = (url: string, image: string) => readMaterialSource(url, { siteReader: homeSiteReaders(home), allowed_hosts: [new URL(url).hostname, "api.bilibili.com", "cdn.example"],
    async fetch(target, request) {
      const page = (text: string, type = "text/html") => ({ data: Buffer.from(text), type, status: 200, final_url: target });
      if (target === video) return page('<script>__INITIAL_STATE__={"videoData":{"bvid":"BVexample","cid":123}}</script>');
      if (target.startsWith("https://api.bilibili.com/")) return page(JSON.stringify({ data: { subtitle: { subtitles: [{ subtitle_url: subtitles }] } } }), "application/json");
      if (target === subtitles) return page(JSON.stringify({ body: Array.from({ length: 40 }, (_, i) => ({ from: i, to: i + 1, content: "Transcript " + i })) }), "application/json");
      if (target === note) {
        const entry = { noteId: "abc", desc: "A note", imageList: [{ urlDefault: image }] };
        return page("<script>window.__INITIAL_STATE__=" + JSON.stringify({ noteDetailMap: { abc: { note: entry } } }) + ";</script>");
      }
      if (target === "https://cdn.example/image.png") return page("image", "image/png");
      return fetchMaterialPublicBytes(target, request);
    },
    async extractMaterial() {
      return { file_name: "note.png", text: "Image text", extractor: "image", pages: [{ number: 1, text: "Image text", method: "test", confidence: null }],
        coverage: { status: "sufficient", processed_pages: 1, total_pages: 1, issues: [] } };
    },
  });
  assert.match((await read(video, "")).text, /Transcript 39/u);
  assert.match((await read(note, "https://cdn.example/image.png")).text, /Image text/u);
  await assert.rejects(read(note, "https://127.0.0.1/image.png"), { code: "material.source.private_address" });
  await assert.rejects(read(note, "https://other.example/image.png"), { code: "material.source.domain_not_allowed" });
  // PR-61: site readers localize labels in the caller's locale and never leak raw error.message without a platform text_key.
  const readEn = (url: string, image: string, extractFailure?: ActionError) => {
    const fileNames: string[] = [];
    return runWithLocale("en", () => readMaterialSource(url, {
      siteReader: homeSiteReaders(home), allowed_hosts: [new URL(url).hostname, "api.bilibili.com", "cdn.example"],
      async fetch(target, request) {
        const page = (text: string, type = "text/html") => ({ data: Buffer.from(text), type, status: 200, final_url: target });
        if (target === video) return page('<script>__INITIAL_STATE__={"videoData":{"bvid":"BVexample","cid":123}}</script>');
        if (target.startsWith("https://api.bilibili.com/")) return page(JSON.stringify({ data: { subtitle: { subtitles: [{ subtitle_url: subtitles }] } } }), "application/json");
        if (target === subtitles) return page(JSON.stringify({ body: Array.from({ length: 40 }, (_, i) => ({ from: i, to: i + 1, content: "Transcript " + i })) }), "application/json");
        if (target === note) {
          const entry = { noteId: "abc", desc: "A note", tags: ["news"], imageList: [{ urlDefault: image }] };
          return page("<script>window.__INITIAL_STATE__=" + JSON.stringify({ noteDetailMap: { abc: { note: entry } } }) + ";</script>");
        }
        if (target === "https://cdn.example/image.png") return page("image", "image/png");
        return fetchMaterialPublicBytes(target, request);
      },
      async extractMaterial(upload) {
        fileNames.push(upload.file_name);
        if (extractFailure) throw extractFailure;
        return { file_name: upload.file_name, text: "Image text", extractor: "image", pages: [{ number: 1, text: "Image text", method: "test", confidence: null }],
          coverage: { status: "sufficient", processed_pages: 1, total_pages: 1, issues: [] } };
      },
    })).then(content => ({ content, fileNames }));
  };
  const enVideo = await readEn(video, "");
  assert.match(enVideo.content.text, /\[0–1 s\] Transcript 0/u);
  const enNote = await readEn(note, "https://cdn.example/image.png");
  assert.deepEqual(enNote.fileNames, ["source-material.png"]);
  assert.match(enNote.content.text, /Topics: #news/u);
  assert.match(enNote.content.text, /\[Image 1\]\nImage text/u);
  const leaked = await readEn(note, "https://cdn.example/image.png", new ActionError("material.extract_failed", "RAW_ENGLISH_DEV_MESSAGE_LEAKED", { text_key: "" }));
  assert.ok(!leaked.content.coverage.issues.join("\n").includes("RAW_ENGLISH_DEV_MESSAGE_LEAKED"));
  assert.ok(leaked.content.coverage.issues.some(issue => issue.includes("Couldn’t read this image")));
  const keyed = await readEn(note, "https://cdn.example/image.png", new ActionError("material.extract_failed", "RAW_DEV_ONLY", { text_key: "workbench.material.error.page-large" }));
  assert.ok(!keyed.content.coverage.issues.join("\n").includes("RAW_DEV_ONLY"));
  assert.ok(keyed.content.coverage.issues.some(issue => issue.includes("too large to read")));
});
