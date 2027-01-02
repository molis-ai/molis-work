import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import assert from "node:assert/strict";
import { renderFrameReading } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { artifactWorkbench } from "@molis-ai/molis-work-app-workbench";
import { importArtifactDocument, libraryBodyUuid, readArtifactBrowser } from "@molis-ai/molis-work-module-artifacts";
import { libraryAssets, pinnedArtifact, titleOf, withBody } from "./fixtures/artifacts.js";
import { keepLibraryVersion, type LibraryVersionInput } from "./fixtures/library-versions.js";
import { installProducers } from "./fixtures/installed-producers.js";
import type { ArtifactJsonValue } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { defineArtifactPreviewAction } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { escapeHtml, pluginLocaleReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { openProjectVersionStores, pluginPagesFor } from "@molis-ai/molis-work-app-local-host/testing";
import { readWorkbenchText, runWithLocale } from "@molis-ai/molis-work-host-base";
import { DEMO_PROJECT_ID, seedDemoBoard} from "@molis-ai/molis-work-app-local-host/testing";
import { catalogFixtureBoard, openFixtureBoard, seedDemoGoals } from "./fixtures/demo-seed.js";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { openTestHome } from "./fixtures/test-home.js";
import { declarationManifest } from "./fixtures/declaration-manifest.js";

import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { GoalProjectApplication, boardSnapshot } from "./fixtures/goal-application.js";
import { readGoalDocument } from "./fixtures/goals-stage.js";

const artifactId = "report/季度 & <draft>";
const exactPath = (uuid: string) => `/artifacts/versions/${uuid}`;

// A 成果库 version as the tests write it: the registration and the body the 成果库 keeps for it (`keepLibraryVersion`, batch 111-3b).
function registration(overrides: Partial<LibraryVersionInput> = {}): LibraryVersionInput {
  const input = {
    project_id: DEMO_PROJECT_ID, actor_id: "report-owner", artifact_id: artifactId, version: 1,
    artifact_type_id: "io.example.report", schema_version: 1,
    producer: { plugin_id: "db155760-96b5-4c7f-aa1c-ce05ad88f8c4" },
    payload: { title: "Original report", custom: ["</pre><script>attack()</script>", 7, null] },
    metadata: { origin: "plugin-owned-shape", details: { preserved: true } }, ...overrides,
  };
  return { ...pinnedArtifact(titleOf(input.payload, "Original report")), ...input };
}

/**
 * `seed: "board"` is the project with its board alone; the full sample also puts CORE's deliverable (two versions of one record) in the 成果库, as Goals' sample does.
 * `elsewhere`: a version registered in another project of the Home, made before the server holds the Home.
 */
async function fixture(t: test.TestContext, seed: "sample" | "board" = "sample", elsewhere?: LibraryVersionInput) {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-artifact-browser-"));
  await new MolisWorkLocalHost({ homeDirectory: directory, completeText: null }).close();
  const databasePath = await catalogFixtureBoard(directory, seed === "board" ? path => seedDemoBoard(path) : seedDemoGoals);
  let otherUuid: string | undefined;
  if (elsewhere) {
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: directory });
    let other: Awaited<ReturnType<typeof catalog.createProject>>;
    try { other = await catalog.createProject({ display_name: "Other project", actor_id: elsewhere.actor_id }); } finally { catalog.close(); }
    const otherStore = openFixtureBoard(directory, other.database_path);
    try {
      installProducers(otherStore.db, { plugin_id: elsewhere.producer.plugin_id, artifact_types: [elsewhere.artifact_type_id] });
      otherUuid = (await keepLibraryVersion(directory, openProjectVersionStores(otherStore).artifacts, { ...elsewhere, project_id: other.project_id })).artifact.version_uuid;
    }
    finally { otherStore.close(); }
  }
  const store = openFixtureBoard(directory, databasePath);
  const coordinator = new GoalProjectApplication(store), library = openProjectVersionStores(store);
  // Installed in this project (S-81): the fixture's own writer, which also writes other owners' type ids to prove it gets no preview of theirs.
  installProducers(store.db, { plugin_id: "db155760-96b5-4c7f-aa1c-ce05ad88f8c4", artifact_types: ["io.example.report", "io.molis.work.goal.delivery", "io.molis.work.feed.capture", "io.molis.work.pages.document", "coding.report.v1"] },
    { plugin_id: "9c02db83-9fd2-4388-bb7c-330a04f47e14", artifact_types: ["workspace.run-changeset.v1"] });
  const server = createMolisWorkWebServer({ databasePath, projectId: DEMO_PROJECT_ID, homeDirectory: directory,
    controlToken: "artifact-browser-test-control-token-0123456789" });
  t.after(async () => {
    if (server.listening) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const get = (path: string, lang = "zh") => fetch(origin + path, { headers: { "accept-language": lang } });
  // What the workbench's 成果 surface reads; an address opened directly opens the workbench instead (S2).
  const surface = (path: string, lang = "zh") => fetch(origin + path, { headers: { "accept-language": lang, "x-molis-work-fragment": "artifact-workbench" } });
  const direct = (path: string) => fetch(origin + path, { redirect: "manual" });
  // Allow the normal host's first-request initialization before taking the read-only baseline.
  await (await get("/health")).text();
  // The 成果库 keeps each version's body in the Home the server reads (batch 111-3b).
  const keep = async (input: LibraryVersionInput) => (await keepLibraryVersion(directory, library.artifacts, input)).artifact;
  return { home: directory, store, coordinator, library, keep, get, surface, direct, origin, otherUuid };
}

test("the 成果库 shows each version's recorded title and media type, never one guessed from the payload", async (t) => {
  // specs/artifact-positioning A1: a 成果 records its title and media type; the payload stays the producer's own shape.
  const { library, keep, surface } = await fixture(t);
  const artifact = await keep(registration({ artifact_id: "recorded-title",
    payload: { title: "Payload title", name: "Ignored name" }, title: "Recorded title", media_type: "text/markdown" }));
  const list = await (await surface("/artifacts")).text();
  assert.match(list, /Recorded title/);
  assert.doesNotMatch(list, /Payload title|Ignored name/);
  const record = library.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, { version_uuid: artifact.version_uuid })!;
  assert.equal(record.title, "Recorded title");
  assert.equal(record.media_type, "text/markdown");
  assert.deepEqual(record.origin, { kind: "pinned", subject: { kind: "item", id: "Payload title" }, revision: "1" });
});

test("Artifact HTTP links exact versions, exports opaque records and preserves existing Goal state", async (t) => {
  const { home, store, library, keep, get, surface, direct, origin } = await fixture(t);
  const first = await keep(registration());
  const second = await keep(registration({ version: 2, payload: { title: "Later report" } }));
  const before = boardSnapshot(store, DEMO_PROJECT_ID);
  const versions = library.artifacts.query.listArtifacts(DEMO_PROJECT_ID);
  const root = await (await get("/")).text();
  assert.match(root, /data-work-surface-open="artifacts"/);
  assert.doesNotMatch(root, /data-plugin-id="artifacts"/);
  // Opened directly, the 成果 address and a version's address open the workbench there (specs/artifact-positioning S2).
  const directIndex = await direct("/artifacts");
  assert.equal(directIndex.status, 302);
  assert.equal(directIndex.headers.get("location"), "/?openPlugin=artifacts");
  const directDetail = await direct(exactPath(first.version_uuid));
  assert.equal(directDetail.status, 302);
  const opened = new URL(directDetail.headers.get("location")!, origin);
  assert.equal(opened.pathname, "/");
  assert.equal(opened.searchParams.get("openPlugin"), "artifacts");
  assert.equal(opened.searchParams.get("openItem"), exactPath(first.version_uuid), "the workbench opens that exact version");
  const workbench = await get(opened.pathname + opened.search);
  assert.equal(workbench.status, 200);
  assert.match(workbench.headers.get("content-security-policy")!, /default-src 'self'/);
  await workbench.text();
  const index = await surface("/artifacts");
  assert.equal(index.status, 200);
  const directory = await index.text();
  assert.ok(directory.includes(`href="${exactPath(first.version_uuid)}"`));
  assert.ok(directory.includes(`href="${exactPath(second.version_uuid)}"`));
  assert.match(directory, /data-artifact-type-fold="io.example.report"/);
  assert.match(directory, /<strong>其他成果<\/strong>/);
  assert.match(directory, /mw-stage-entry directory-list-row/);
  assert.match(directory, /artifact-version-list/);
  assert.doesNotMatch(directory, />可用<|data-mw-state="ready"/);
  assert.match(directory, /<strong>Original report<\/strong>/);
  assert.match(directory, /<strong>Later report<\/strong>/);
  const detail = await surface(exactPath(first.version_uuid));
  assert.equal(detail.status, 200);
  const html = await detail.text();
  assert.match(html, /没有兼容插件/);
  assert.match(html, /<h1 translate="no">Original report<\/h1>/);
  assert.match(html, /<strong>Later report<\/strong>/);
  assert.doesNotMatch(html, /<h1 translate="no">Later report<\/h1>|<script>attack\(\)<\/script>/);
  assert.match(html, /&lt;\/pre&gt;&lt;script&gt;attack/);
  assert.ok(html.includes(`href="/api${exactPath(first.version_uuid)}/export"`));
  for (const record of [first, second]) {
    const exported = await get(`/api${exactPath(record.version_uuid)}/export`);
    assert.equal(exported.status, 200);
    assert.equal(exported.headers.get("content-disposition"), `attachment; filename="artifact-v${record.version}.json"`);
    // The export is the record with the body the 成果库 keeps for it.
    assert.deepEqual(await exported.json(), withBody(home, record));
  }
  const fragment = await fetch(origin + exactPath(first.version_uuid), { headers: { "x-molis-work-fragment": "artifact-workbench" } });
  const fragmentHtml = await fragment.text();
  assert.equal(fragment.status, 200);
  assert.match(fragmentHtml, /data-artifact-directory/);
  assert.match(fragmentHtml, /data-artifact-detail/);
  assert.match(fragmentHtml, /<h1 translate="no">Original report<\/h1>/);
  assert.match(fragmentHtml, /<strong>Later report<\/strong>/);
  assert.doesNotMatch(fragmentHtml, /<h1 translate="no">Later report<\/h1>|<!doctype|<script>attack/);
  const english = await (await surface(exactPath(first.version_uuid), "en")).text();
  assert.match(await (await get(opened.pathname + opened.search, "en")).text(), /lang="en"/);
  assert.match(english, /No compatible plugin/);
  assert.match(english, /Export this version/);
  assert.deepEqual(library.artifacts.query.listArtifacts(DEMO_PROJECT_ID), versions);
  const after = boardSnapshot(store, DEMO_PROJECT_ID);
  assert.deepEqual(after.goals, before.goals);
});

test("Artifact HTTP keeps unknown and cross-project versions missing and rejects malformed exact references", async (t) => {
  // A version of another project of the Home, in that project's own library: a library holds one project's root (PG-021).
  const { library, keep, get, surface, direct, otherUuid } = await fixture(t, "sample", registration({ artifact_id: "other-only" }));
  const sampled = library.artifacts.query.listArtifacts(DEMO_PROJECT_ID).length;
  const line = crypto.randomUUID();
  await keep(registration({ artifact_id: line }));
  assert.ok(otherUuid);
  // A line that looks like a version UUID must not select its latest version.
  for (const path of [exactPath(line), exactPath(crypto.randomUUID()), exactPath(otherUuid)]) {
    // Opened directly, the workbench opens on that version and says it is missing there.
    const opened = await direct(path);
    assert.equal(opened.status, 302);
    assert.equal(new URL(opened.headers.get("location")!, "http://x").searchParams.get("openItem"), path);
    const page = await surface(path);
    assert.equal(page.status, 404);
    const html = await page.text();
    assert.match(html, /系统不会自动替换为最新版/);
    assert.doesNotMatch(html, /<h1 translate="no">Original report<\/h1>/);
    const exported = await get(`/api${path}/export`);
    assert.equal(exported.status, 404);
    await exported.text();
  }
  for (const invalid of ["1", "not-a-uuid", "00000000-0000-0000-0000-000000000000", "4F3DDDCB-0235-4BE8-A513-6D2933506C16", "%ZZ"]) {
    const path = exactPath(invalid);
    for (const page of [await direct(path), await surface(path)]) {
      assert.equal(page.status, 400, path);
      await page.text();
    }
  }
  assert.equal(library.artifacts.query.listArtifacts(DEMO_PROJECT_ID).length, sampled + 1);
});

test("Artifact empty, unavailable, archived and embedded views reflect Module state without inventing consumers", async (t) => {
  const { library, keep, surface } = await fixture(t, "board");
  assert.match(await (await surface("/artifacts")).text(), /还没有成果/);
  assert.doesNotMatch(await (await surface("/artifacts")).text(), /插件明确发布的结果会出现在这里|查看插件发布的结果、来源和原始内容/);
  const artifact = await keep(registration());
  const query = library.artifacts.query;
  const reference = { version_uuid: artifact.version_uuid };
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const view = readArtifactBrowser(query, DEMO_PROJECT_ID, reference);
  const primitives = { escape, text: escape, formatDate: (value: string) => value };
  const embed = artifactWorkbench.embed({ view, routePrefix: "/projects/current", primitives });
  assert.ok(embed.includes(`href="/projects/current${exactPath(artifact.version_uuid)}"`));
  assert.match(embed, /data-artifact-version="1"/);
  assert.match(embed, /没有兼容插件/);
  assert.ok(embed.includes(`<h3 translate="no"><a href="/projects/current${exactPath(artifact.version_uuid)}">Original report</a></h3>`));
  assert.doesNotMatch(embed, /attack\(\)|\/export/);
  const referenceDetail = (content_ref: string) => {
    const selected = { ...artifact, content_kind: "reference" as const, content_ref, payload: null };
    return artifactWorkbench.fragments({ view: { ...view, selected, versions: [selected] }, routePrefix: "/projects/current", primitives });
  };
  // A reference names an asset by its UUID (the owner's version, or the body the 成果库 keeps itself), never a file to show or open (batch 111-3b).
  const body = libraryBodyUuid(DEMO_PROJECT_ID, artifact.version_uuid);
  for (const contentRef of [artifact.version_uuid, body]) {
    const html = referenceDetail(contentRef);
    for (const shown of ["artifact-content-reference", "data-artifact-file-path", "data-artifact-file-handlers", body]) assert.equal(html.includes(shown), false, shown);
  }
  assert.equal(readArtifactBrowser(query, DEMO_PROJECT_ID, reference, [{ artifact_type_id: "io.example.report", schema_version: 1 }]).compatibility?.consumable, true);
  assert.equal(readArtifactBrowser(query, DEMO_PROJECT_ID, reference, [{ artifact_type_id: "io.example.report", schema_version: 2 }]).compatibility?.consumable, false);
  library.artifacts.commands.markUnavailable({ project_id: DEMO_PROJECT_ID, ...reference, actor_id: "report-owner", reason: "Source disconnected" });
  const unavailable = await (await surface(exactPath(artifact.version_uuid))).text();
  assert.match(unavailable, /这个版本的内容不可用|Source disconnected/);
  assert.match(unavailable, /<h1 translate="no">Original report<\/h1>/);
  assert.doesNotMatch(unavailable, /&lt;\/pre&gt;&lt;script&gt;attack|<script>attack\(\)<\/script>/);
  library.artifacts.commands.archiveVersion({ project_id: DEMO_PROJECT_ID, ...reference, actor_id: "report-owner" });
  const archived = await (await surface("/artifacts")).text();
  assert.match(archived, /data-dimmed[^>]*>[\s\S]*?已归档/);
  assert.doesNotMatch(archived, /mw-status--attention/);
  assert.equal(query.getArtifactVersion(DEMO_PROJECT_ID, reference)?.lifecycle_state, "archived");
});

test("Artifact availability messages explain omitted bodies in details and Goal inputs and outputs without rewriting their codes", async t => {
  const { surface, library, store, origin } = await fixture(t);
  const ledger = createContextLedger(store.db, { authorize: () => true });
  const scope = { kind: "personal" as const, id: DEMO_PROJECT_ID };
  const access = { actor_id: "fixture-goal-owner", scope };
  const omitted = [
    ["bundle_full", "workbench.artifacts.reason.bundle-full", "goal.input"],
    ["too_large", "workbench.artifacts.reason.too-large", "goal.output"],
    ["unavailable", "workbench.artifacts.reason.unreadable-at-export", "goal.output.proposal"],
  ] as const;
  const versions = omitted.map(([reason, textKey, type]) => {
    const version_uuid = crypto.randomUUID();
    const { payload: _body, ...fields } = registration({ artifact_id: version_uuid });
    library.artifacts.commands.registerVersion({ ...fields, version_uuid, content: {
      kind: "reference", content_ref: "unavailable://" + version_uuid, digest: "sha256:" + "a".repeat(64), size_bytes: 20, available: false,
    } });
    library.artifacts.commands.markUnavailable({ project_id: DEMO_PROJECT_ID, actor_id: fields.actor_id, version_uuid, reason });
    ledger.commands.put(access, { key: version_uuid, type, cause: "Fixed version brought without a body",
      source: { module: "plugins", plugin_id: builtinPluginUuid("goals"), object_type: "goal", id: "V1", version: null, scope },
      target: { module: "artifacts", id: version_uuid, version: null, scope } });
    return { version_uuid, reason, textKey };
  });
  for (const language of ["zh", "en", "ja"]) {
    const goal = await readGoalDocument(origin, "", "V1", language);
    for (const { version_uuid, reason, textKey } of versions) {
      const response = await surface(exactPath(version_uuid), language);
      assert.equal(response.status, 200);
      const detail = await response.text();
      const words = escapeHtml(readWorkbenchText(textKey, language));
      assert.ok(words && words !== textKey && detail.includes(words), language + " detail " + reason);
      assert.ok(goal.includes(words), language + " goal " + reason);
      assert.ok(!detail.includes(">" + reason + "<") && !goal.includes(">" + reason + "<"));
      assert.equal(library.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, { version_uuid })?.unavailable_reason, reason);
    }
  }
});

test("Artifact availability messages follow the language when the plugin keeping a fixed version leaves the project", async t => {
  const { home, host, createProject, origin, withCatalog } = await openTestHome(t);
  const plugin_id = builtinPluginUuid("pages");
  const { project_id, reference } = await createProject("Kept versions", [plugin_id]);
  const person = await host.localPersonContext(reference);
  const client = bindActionClient(host.actionClient(reference), () => person);
  const { document } = await client.invoke(pagesActions.create, { title: "Report", markdown: "First edition" });
  const { artifact } = await client.invoke(pagesActions.artifactPin, { subject_id: document.id });
  const url = origin + "/projects/" + project_id + exactPath(artifact.version_uuid);
  const detail = async (language: string) => {
    const response = await fetch(url, { headers: { "accept-language": language, "x-molis-work-fragment": "artifact-workbench" } });
    assert.equal(response.status, 200);
    return response.text();
  };
  assert.ok((await detail("en")).includes("First edition"));
  await withCatalog({ homeDirectory: home }, catalog => catalog.removeProjectPlugin({ project_id, plugin_id, actor_id: LOCAL_PERSON_ACTOR_ID }));
  await host.closeProject(reference);
  for (const language of ["zh", "en", "ja"]) {
    const html = await detail(language);
    assert.ok(html.includes(escapeHtml(readWorkbenchText("workbench.artifacts.error.owner-unavailable", language))), language);
    assert.ok(!html.includes("owner_unavailable") && !html.includes("First edition"));
  }
});

test("Artifact navigation and export retain the selected catalog Project", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-artifact-projects-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: directory });
  const alpha = await catalog.createProject({ display_name: "Alpha results", actor_id: "fixture-user" });
  const beta = await catalog.createProject({ display_name: "Beta results", actor_id: "fixture-user" });
  assert.throws(() => catalog.addProjectPlugin({ project_id: alpha.project_id, plugin_id: "artifacts", actor_id: "fixture-user" }),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "catalog.plugin_not_found");
  catalog.close();
  const store = new LocalProjectDatabase(alpha.database_path);
  const library = openProjectVersionStores(store);
  installProducers(store.db, { plugin_id: "db155760-96b5-4c7f-aa1c-ce05ad88f8c4", artifact_types: ["io.example.report"] });
  const original = (await keepLibraryVersion(directory, library.artifacts, registration({ project_id: alpha.project_id }))).artifact;
  const source = "catalog", url = "https://example.org/read?a=1&b=2";
  const importSnapshot = (id: string, sourceUrl: string) => importArtifactDocument({ source, url }, {
    projectId: alpha.project_id, actorId: "fixture-user", ownerActorId: LOCAL_PERSON_ACTOR_ID, routePrefix: `/projects/${alpha.project_id}`,
    artifacts: library.artifacts, assets: libraryAssets(directory), externalSources: [source],
    readHtml: () => { throw Error("plain text document"); },
    readExternal: async () => ({ source, source_id: id, source_url: sourceUrl, title: "Catalog snapshot",
      content: "<script>plain text</script>", format: "text", warnings: [] }),
  });
  const imported = await importSnapshot("record", url);
  const local = await importSnapshot("local", "file:///tmp/private.txt");
  store.close();
  const server = createMolisWorkWebServer({ homeDirectory: directory, controlToken: "artifact-project-test-control-token-0123456789" });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const prefix = `/projects/${alpha.project_id}`;
  // Opened directly, a version opens in this project's workbench; the surface's own links keep the project.
  const direct = await fetch(origin + prefix + exactPath(original.version_uuid), { redirect: "manual" });
  assert.equal(direct.status, 302);
  const opened = new URL(direct.headers.get("location")!, origin);
  assert.equal(opened.pathname, `${prefix}/`);
  assert.equal(opened.searchParams.get("openItem"), prefix + exactPath(original.version_uuid));
  assert.match(await (await fetch(origin + opened.pathname + opened.search)).text(), /Alpha results/);
  const page = await (await fetch(origin + prefix + exactPath(original.version_uuid), { headers: { "x-molis-work-fragment": "artifact-workbench" } })).text();
  assert.ok(page.includes(`href="${prefix}${exactPath(original.version_uuid)}"`), "a version in the list stays in this project");
  assert.ok(page.includes(`href="${prefix}/api${exactPath(original.version_uuid)}/export"`));
  const root = await (await fetch(origin + prefix + "/")).text();
  assert.ok(root.includes(`data-route-prefix="${prefix}"`));
  assert.match(root, /data-work-surface-open="artifacts"/);
  assert.doesNotMatch(root, /data-plugin-id="artifacts"/);
  const exported = await fetch(origin + prefix + `/api${exactPath(original.version_uuid)}/export`);
  assert.deepEqual(await exported.json(), withBody(directory, original));
  // A plugin page can read this exact frame block while granted, but cannot export it or read it in a different project.
  const pages = pluginPagesFor(directory);
  const manifest = parsePluginManifest(declarationManifest({ permissions: [{ permission: "artifacts:read", reason: "Read embedded results" }] }));
  const checked: string[] = [];
  const disconnect = pages.connect({ manifest, install_id: "reader", project_id: alpha.project_id, actor_id: "web-user",
    assertCurrent(permission) { if (permission) checked.push(permission); } });
  t.after(disconnect);
  const { page_id } = pages.open(manifest.plugin_uuid, alpha.project_id, "web-user");
  const frame = (path: string) => fetch(origin + path, { headers: { "sec-fetch-dest": "empty", "x-molis-plugin-page": page_id, "x-molis-work-fragment": "frame-block" } });
  const block = await frame(prefix + exactPath(original.version_uuid));
  assert.equal(block.status, 200);
  assert.match(block.headers.get("content-type") ?? "", /application\/json/);
  const reading = await block.json();
  assert.equal(reading.kind, "artifact");
  assert.equal(reading.version.version_uuid, original.version_uuid);
  assert.equal(reading.version.selected.title, "Original report");
  assert.match(renderFrameReading(reading), /data-frame-reading="artifact"/);
  const response = await frame(prefix + exactPath(imported.version_uuid));
  assert.equal(response.status, 200);
  const documentBlock = await response.json();
  const version = documentBlock.version.selected;
  assert.equal(version.type_title, "导入的文件");
  assert.equal(version.document.source_url, url);
  const localResponse = await frame(prefix + exactPath(local.version_uuid));
  assert.equal(localResponse.status, 200);
  const localBlock = await localResponse.json();
  assert.equal(localBlock.version.selected.document.content, "<script>plain text</script>");
  assert.ok(!Object.hasOwn(localBlock.version.selected.document, "source_url"));
  for (const key of ["producer_plugin_id", "artifact_type_id", "schema_version", "payload"]) assert.ok(!Object.hasOwn(version, key));
  const card = runWithLocale("zh", () => renderFrameReading(documentBlock));
  assert.ok(card.includes("第 1 版 · 导入的文件"));
  assert.ok(card.includes('href="https://example.org/read?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">打开来源文档</a>'));
  assert.ok(card.includes("&lt;script&gt;plain text&lt;/script&gt;"));
  assert.ok(runWithLocale("en", () => renderFrameReading(documentBlock)).includes("Version 1 · "));
  for (const address of ["javascript:void(0)", "file:///report", "/not-a-web-url"]) {
    version.document.source_url = address;
    const preview = renderFrameReading(documentBlock);
    assert.ok(!preview.includes("<a ") && !preview.includes(address));
    assert.ok(preview.includes("plain text"));
  }
  assert.ok(checked.includes("artifacts:read"));
  for (const path of [prefix + "/api" + exactPath(original.version_uuid) + "/export", `/projects/${beta.project_id}` + exactPath(original.version_uuid)]) {
    const refusal = await frame(path);
    assert.equal(refusal.status, 403);
    assert.equal((await refusal.json()).code, "actions.forbidden");
  }
  const betaPrefix = `/projects/${beta.project_id}`;
  const other = await fetch(origin + betaPrefix + exactPath(original.version_uuid), { redirect: "manual" });
  assert.equal(other.status, 302, "the platform reader opens this project's workbench without requiring the 成果 shell");
  const otherOpened = new URL(other.headers.get("location")!, origin);
  assert.equal(otherOpened.pathname, `${betaPrefix}/`);
  assert.equal(otherOpened.searchParams.get("openItem"), betaPrefix + exactPath(original.version_uuid));
  const otherVersion = await fetch(origin + betaPrefix + exactPath(original.version_uuid), { headers: { "x-molis-work-fragment": "artifact-workbench" } });
  assert.equal(otherVersion.status, 404, "the exact Alpha version is still absent from Beta");
  const otherHtml = await otherVersion.text();
  assert.match(otherHtml, /系统不会自动替换为最新版/);
  assert.doesNotMatch(otherHtml, /Original report|Alpha results/);
  const otherExport = await fetch(origin + betaPrefix + `/api${exactPath(original.version_uuid)}/export`);
  assert.equal(otherExport.status, 404);
  await otherExport.text();
});

test("Goal context embeds explicit exact Artifact relations and refreshes owner state without mutating facts", async (t) => {
  const { store, library, keep, get, surface, origin } = await fixture(t);
  const empty = await readGoalDocument(origin, "", "V1");
  assert.doesNotMatch(empty, /artifact-embed|data-placement-input-fixed|<h3>交付物<\/h3>/);
  const first = await keep(registration());
  const second = await keep(registration({ version: 2, payload: { title: "Later report" } }));
  const ledger = createContextLedger(store.db, { authorize: () => true });
  const scope = { kind: "personal" as const, id: DEMO_PROJECT_ID };
  const access = { actor_id: "fixture-goal-owner", scope };
  const missing = crypto.randomUUID(), unrelated = crypto.randomUUID();
  for (const [key, type, id] of [["input", "goal.input", first.version_uuid], ["output", "goal.output", second.version_uuid], ["missing", "goal.output", missing]] as const) {
    ledger.commands.put(access, { key, type, cause: "Explicit fixture association",
      source: { module: "plugins", plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", object_type: "goal", id: "V1", version: null, scope },
      target: { module: "artifacts", id, version: null, scope } });
  }
  ledger.commands.put(access, { key: "unrelated", type: "goal.output", cause: "Another Goal's result",
    source: { module: "plugins", plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", object_type: "goal", id: "PLATFORM", version: null, scope },
    target: { module: "artifacts", id: unrelated, version: null, scope } });
  ledger.commands.put(access, { key: "foreign", type: "goal.input", cause: "Explicit foreign namespace",
    source: { module: "plugins", plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", object_type: "goal", id: "V1", version: null, scope },
    target: { module: "artifacts", id: first.version_uuid, version: null, scope, project_id: "foreign-project" } });
  const before = boardSnapshot(store, DEMO_PROJECT_ID);
  const beforeEdges = ledger.query.list(access);
  const beforeArtifacts = library.artifacts.query.listArtifacts(DEMO_PROJECT_ID);
  const page = await readGoalDocument(origin, "", "V1");
  // Deliverables are the card under 「完成要求」; inputs, fixed here, are listed with the Goal's other inputs (五.1, one entry).
  assert.match(page, /<h3>交付物<\/h3>/);
  assert.match(page, /第 2 版 · 交付物</);
  assert.doesNotMatch(page, /第 1 版 · 输入</);
  assert.ok(page.includes(`data-placement-input-fixed><div><a href="#" data-workbench-item-plugin="artifacts" data-workbench-item-id="${exactPath(first.version_uuid)}"`), "the fixed input opens its version");
  assert.match(page, /<strong>Original report<\/strong><\/a><span class="goal-input-mode" data-placement-input-mode="fixed">固定版本 v1<\/span>/);
  const outputLink = (uuid: string) => `<a href="#" data-workbench-item-plugin="artifacts" data-workbench-item-id="${exactPath(uuid)}"`;
  assert.ok(page.includes(outputLink(second.version_uuid) + ' data-workbench-item-title="Later report">Later report</a>'));
  assert.ok(page.includes(outputLink(missing) + ">找不到这个成果版本</a>"));
  assert.equal(page.includes(unrelated), false);
  assert.match(page, /关联的版本不可用或不存在/);
  assert.match(page, /Original report/);
  assert.match(page, /Later report/);
  assert.doesNotMatch(page, /<script>attack\(\)<\/script>|foreign-project/);
  const english = await readGoalDocument(origin, "", "V1", "en");
  assert.match(english, /<h3>Deliverable<\/h3>/);
  assert.match(english, /Fixed version v1/);
  const opened = await surface(exactPath(first.version_uuid));
  assert.match(await opened.text(), /Original report/);
  assert.deepEqual(library.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, { version_uuid: first.version_uuid }), first);
  assert.deepEqual(library.artifacts.query.listArtifacts(DEMO_PROJECT_ID), beforeArtifacts);
  assert.deepEqual(ledger.query.list(access), beforeEdges);
  const after = boardSnapshot(store, DEMO_PROJECT_ID);
  assert.deepEqual(after.goals, before.goals);

  library.artifacts.commands.markUnavailable({ project_id: DEMO_PROJECT_ID, version_uuid: first.version_uuid,
    actor_id: "report-owner", reason: "Source disconnected" });
  library.artifacts.commands.archiveVersion({ project_id: DEMO_PROJECT_ID, version_uuid: second.version_uuid, actor_id: "report-owner" });
  const changed = await readGoalDocument(origin, "", "V1");
  assert.match(changed, /固定版本 v1<\/span><small>这个版本暂不可用 · Source disconnected<\/small>/);
  assert.match(changed, /此版本已归档/);
  ledger.commands.remove(access, "input", "Owner removed the input association");
  const removed = await readGoalDocument(origin, "", "V1");
  assert.doesNotMatch(removed, /data-placement-input-fixed|Source disconnected/);
  assert.match(removed, /第 2 版 · 交付物</);
  // What someone else proposed is listed as waiting, in each language; a deliverable only proposed is never counted or drawn as handed in.
  for (const [key, type, id] of [["asked", "goal.input.proposal", first.version_uuid], ["offered", "goal.output.proposal", unrelated]] as const) {
    ledger.commands.put(access, { key, type, cause: "An assistant's reason",
      source: { module: "plugins", plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", object_type: "goal", id: "V1", version: null, scope },
      target: { module: "artifacts", id, version: null, scope } });
  }
  for (const [locale, version, waits, accept, acceptOutput, outputs] of [["zh", "固定版本 v1", "待确认", "确认使用", "认可这份交付物", "已交付 2 份，1 份待确认"],
    ["en", "Fixed version v1", "Pending confirmation", "Accept this input", "Accept this deliverable", "2 delivered, 1 pending confirmation"],
    ["ja", "固定版 v1", "確認待ち", "この入力を使用", "この成果物を受け入れる", "提出済み 2 件、1 件は確認待ち"]] as const) {
    const waiting = await readGoalDocument(origin, "", "V1", locale);
    assert.match(waiting, new RegExp(`data-placement-input-mode="fixed">${version}</span><span class="goal-input-mode" data-placement-input-state="proposed">${waits}</span>`), locale);
    assert.match(waiting, new RegExp(`data-placement-input-accept[^>]*>${accept}</button>`), locale);
    const deliverables = waiting.slice(waiting.indexOf("data-goal-deliverables data-handed-in"));
    assert.match(deliverables, new RegExp(`^data-goal-deliverables data-handed-in="2"><h3>[^<]+</h3><div class="bound-list"><article class="[^"]*goal-input-waiting" data-version-uuid="${unrelated}" data-placement-input-fixed>`), locale);
    assert.match(deliverables, new RegExp(`data-placement-input-accept[^>]*>${acceptOutput}</button>`), locale);
    assert.ok(waiting.includes(`<span>${outputs}</span>`), locale);
    assert.equal(waiting.split("artifact-embed").length, removed.split("artifact-embed").length, "only what is handed in is drawn as such");
  }
  const unknown = await get("/goals/missing");
  assert.equal(unknown.status, 404);
  assert.doesNotMatch(await unknown.text(), /artifact-embed|report/);
});


test("Artifact type folds use declared names and keep undeclared type IDs out of headings", async t => {
  // specs/artifact-positioning A4: no table of type names in the 成果库; Feed declares 「捕获的消息」 for its captures.
  const { store, library, keep, surface } = await fixture(t);
  await keep(registration({
    artifact_id: "goal-delivery",
    artifact_type_id: "io.molis.work.goal.delivery",
  }));
  const releaseFeed = installProducers(store.db, { plugin_id: "04e96c4f-993a-405f-8b01-d65d1b47ef51", artifact_types: ["io.molis.work.feed.capture"] });
  let capture: ReturnType<typeof library.artifacts.commands.registerVersion>["artifact"];
  try {
    capture = await keep(registration({
      artifact_id: "feed-capture",
      version: 1,
      artifact_type_id: "io.molis.work.feed.capture",
      producer: { plugin_id: "04e96c4f-993a-405f-8b01-d65d1b47ef51" },
      payload: { title: "Captured item" },
    }));
  } finally { releaseFeed(); }
  const html = await (await surface("/artifacts")).text();
  assert.match(html, /<strong>其他成果<\/strong>/);
  assert.match(html, /<strong>捕捉到的消息<\/strong>/);
  assert.doesNotMatch(html, /<strong>io\.molis\.work\.goal\.delivery<\/strong>/);
  assert.doesNotMatch(html, /<strong>io\.molis\.work\.feed\.capture<\/strong>/);
  const original = await (await surface(exactPath(capture.version_uuid))).text();
  assert.match(original, /<dd>捕捉到的消息<\/dd>/u);
});

test("FSS-35 FSS-38 the Artifact version list uses the active producer release of this project", async t => {
  const id = "0f5af56e-5d56-4b3e-b4b2-8481f1954201", artifactType = "6585578e-2fe1-4d62-923e-0d5a179a6f5a.note", word = "producer.artifacts.type-title";
  const preview = defineArtifactPreviewAction("producer.artifacts.preview", "Preview", []);
  const start = async (name: string, schema_version: number, title: string) => {
    const type = { artifact_type_id: artifactType, schema_version, title: name,
      preview: { capability_id: preview.capability_id } };
    const manifest = parsePluginManifest(declarationManifest({ plugin_uuid: id, name, publisher: { publisher_id: "example" },
      actions: [preview], artifacts: { produces: [{ ...type, title_text: { key: word } }], consumes: [] },
      ui: { contributions: [], locales: { default: "en", available: ["en"], text_prefix: "producer" } },
    }));
    const definition: PluginDefinition = { manifest, async start() { return { actions: [{ ...preview, handle: () => ({ kind: "text", text: "Original" }) }] }; } };
    const fixture = { definition, localePacks: () => pluginLocaleReader(manifest, path => path === "locales/en.json"
      ? JSON.stringify({ format_version: 1, owner: id, locale: "en", messages: { [word]: title } }) : null) };
    const home = await serveHomeRuntime(t, { pluginFixtures: { project: [fixture] } });
    const project = await home.project(name), prefix = `/projects/${project.project_id}`;
    assert.equal((await home.request(prefix + "/")).status, 200);
    await home.host.withProject(project.reference, async ({ artifacts, store }) => {
      const releaseWriter = installProducers(store.db, { plugin_id: id, artifact_types: [artifactType] });
      try {
        await keepLibraryVersion(home.home, artifacts, registration({
          project_id: project.project_id, artifact_id: "Original from this producer", artifact_type_id: artifactType, schema_version,
          producer: { plugin_id: id }, title: "Original from this producer",
        }));
      } finally { releaseWriter(); }
    });
    return async () => {
      const response = await home.request(prefix + "/api/artifacts/versions", { headers: { "accept-language": "en" } });
      assert.equal(response.status, 200);
      const { versions } = await response.json() as { versions: Array<{ title: string; type_title: string; reference: { version_uuid: string }; version: number }> };
      for (const item of versions) assert.ok(isUuid(item.reference.version_uuid));
      return versions.map(item => [item.title, item.type_title, item.version]).sort();
    };
  };
  const first = await start("First raw label", 1, "First display label");
  const second = await start("Second raw label", 2, "Second display label");
  assert.deepEqual(await first(), [["Original from this producer", "First display label", 1]]);
  assert.deepEqual(await second(), [["Original from this producer", "Second display label", 1]]);
});

test("Artifact browser distinguishes no results, unselected versions and missing references", async t => {
  const {keep,surface}=await fixture(t,"board");
  const empty=await (await surface("/artifacts")).text();
  assert.match(empty,/还没有项目成果/);
  assert.doesNotMatch(empty,/<h1>选择成果版本<\/h1>/);
  // The way to get a first result is told where the empty list is, in the shared empty block, and only there (E-5).
  assert.match(empty,/<div class="mw-empty" data-artifact-list-empty><span class="mw-empty__mark">[\s\S]*?<\/span><strong>还没有成果<\/strong><p>在插件中保存固定版本/);
  assert.equal(empty.split("保存的成果会显示在这里").length - 1, 1, "the explanation is written once");
  await keep(registration());
  const unselected=await (await surface("/artifacts")).text();
  assert.match(unselected,/<h1>选择成果版本<\/h1>/);
  const missing=await (await surface(exactPath(crypto.randomUUID()))).text();
  assert.match(missing,/找不到这个成果版本/);
  assert.match(missing,/系统不会自动替换为最新版/);
});


test("Coding report Artifact reads its fixed body and source, rejects forged ownership and preserves history", async (t) => {
  const { store, library, keep, surface, direct } = await fixture(t);
  const fixedId = "coding-report:session-fixed:run-original";
  // A report pins its session at one round (artifact-positioning A1); Coding previews it and the link opens that session (A4).
  const input = registration({ artifact_id: fixedId, artifact_type_id: "coding.report.v1",
    origin: { kind: "pinned", subject: { kind: "coding_session", id: "session-fixed" }, revision: "run-original" },
    producer: { plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" },
    payload: { title: "已保存的原报告", run_id: "run-original", source: { session_id: "session-fixed" },
      body_markdown: "## 原任务结果\n固定正文，不能使用后来的会话。\n\n<script>attack()</script>\n\n[危险](javascript:attack())" } });
  const writeCoding = async <T>(op: () => Promise<T>) => {
    const release = installProducers(store.db, { plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", artifact_types: ["coding.report.v1"] });
    try { return await op(); } finally { release(); }
  };
  const original = await writeCoding(() => keep(input));
  const path = `/artifacts/versions/${original.version_uuid}`;
  const opened = await direct(path);
  assert.equal(opened.status, 302);
  assert.equal(new URL(opened.headers.get("location")!, "http://x").searchParams.get("openItem"), path);
  {
    const response = await surface(path);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /data-artifact-business-preview/);
    assert.match(html, /原任务结果/);
    assert.match(html, /在「Coding」打开原对象/);
    assert.ok(html.includes(`openPlugin=${builtinPluginUuid("coding")}`) && html.includes("openItem=session-fixed"));
    assert.doesNotMatch(html, /<script>attack\(\)<\/script>|href="javascript:/);
  }
  assert.deepEqual(library.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, {version_uuid:original.version_uuid}), original);
  // A record whose source names another session than the report inside is not that report: Coding does not preview it.
  const wrongSource = await writeCoding(() => keep({...input, artifact_id:"coding-report:session-forged:run-original",
    origin: { kind: "pinned", subject: { kind: "coding_session", id: "session-forged" }, revision: "run-original" }}));
  const forged = await (await surface(`/artifacts/versions/${wrongSource.version_uuid}`)).text();
  assert.doesNotMatch(forged, /data-artifact-business-preview|在「Coding」打开原对象/);
  library.artifacts.commands.archiveVersion({project_id:DEMO_PROJECT_ID,version_uuid:original.version_uuid,actor_id:"report-owner"});
  const archived = await (await surface(path)).text();
  assert.match(archived, /此版本已归档/);
  assert.match(archived, /data-artifact-business-preview/, "archiving preserves historical reading");
  library.artifacts.commands.markUnavailable({project_id:DEMO_PROJECT_ID,version_uuid:original.version_uuid,actor_id:"report-owner",reason:"正文来源失效"});
  const unavailable = await (await surface(path)).text();
  assert.doesNotMatch(unavailable, /data-artifact-business-preview|在「Coding」打开原对象/);
});


test("A Coding changeset is a process item: it never shows in the 成果库, and the 成果库 never renders one", async (t) => {
  // specs/artifact-positioning A2: change sets are exchange data for Git and Diff, kept in Coding's process items.
  const { store, library, keep, surface } = await fixture(t);
  const fixedId = "coding-changeset:session-fixed:run-original";
  const payload = { scope: "run-frozen", run_id: "run-original", applied: false, coverage: "text-reviews",
    origin: { session_id: "session-fixed", runtime_session_id: "sdk", workspace_id: "w", workspace_name: "授权工作区" },
    files: [{ path: "cart.mjs", kind: "modified", added_lines: 1, removed_lines: 1,
      review: { review_id: "review-0", before_text: "before\n", after_text: "after\n", decision: "approved", execution: "applied" } }] };
  const line = registration({ artifact_id: fixedId, artifact_type_id: "workspace.run-changeset.v1",
    producer: { plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" },
    payload, metadata: { title: "购物车的固定变更" } });
  // A process item keeps its content inline; only a 成果 is a reference to its body (batch 111-3b).
  const { payload: _body, ...identity } = line;
  const input = { ...identity, content: { kind: "inline" as const, payload } };
  const releaseCodingProcess = installProducers(store.db, { plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", process_types: ["workspace.run-changeset.v1"] });
  let recorded: ReturnType<typeof library.processItems.commands.registerVersion>["artifact"];
  try {
    recorded = library.processItems.commands.registerVersion(input).artifact;
  } finally { releaseCodingProcess(); }
  assert.equal(library.artifacts.query.getArtifactVersion(DEMO_PROJECT_ID, { version_uuid: recorded.version_uuid }), null);
  assert.deepEqual(library.processItems.query.getArtifactVersion(DEMO_PROJECT_ID, { version_uuid: recorded.version_uuid }), recorded);
  const list = await (await surface("/artifacts")).text();
  assert.doesNotMatch(list, /购物车的固定变更|coding-changeset/);
  const path = `/artifacts/versions/${recorded.version_uuid}`;
  const response = await surface(path);
  assert.equal(response.status, 404);
  const html = await response.text();
  assert.match(html, /找不到这个/);
  assert.doesNotMatch(html, /data-artifact-business-preview|在 Coding 查看固定变更并返回原任务|cart\.mjs/);
  // Coding cannot write it straight into the 成果库: its Manifest declares change sets as process items (A7).
  await assert.rejects(keep({ ...line, artifact_id: "coding-changeset:session-fixed:in-library" }), { code: "artifacts.artifact.type_undeclared" });
  // Another producer writing the same type into the 成果库 still gets no change set preview of its own.
  const other = await keep({ ...line, artifact_id: "coding-changeset:session-fixed:in-library",
    producer: { plugin_id: "9c02db83-9fd2-4388-bb7c-330a04f47e14" } });
  const direct = await (await surface(`/artifacts/versions/${other.version_uuid}`)).text();
  assert.doesNotMatch(direct, /data-artifact-business-preview|在 Coding 查看固定变更并返回原任务/);
});

test("each visible type is previewed by its owner: Pages renders its own version, named as Pages declares it", async (t) => {
  // specs/artifact-positioning A4: the type's owner declares its display name and preview; the 成果库 renders what it returns.
  // Batch 107: Pages is a project plugin; its preview answers in a catalog project that added it (a project with no catalog record
  // reaches only personal plugins).
  const home = await serveHomeRuntime(t);
  const project = await home.project("Pages results", [builtinPluginUuid("pages")]);
  const caller = await home.host.localPersonContext(project.reference);
  const actions = bindActionClient(home.host.actionClient(project.reference), () => caller);
  const surface = (path: string) => home.request(`/projects/${project.project_id}${path}`, { headers: { "accept-language": "zh", "x-molis-work-fragment": "artifact-workbench" } });
  const body: { type: "doc"; content: ArtifactJsonValue[] } = { type: "doc", content: [
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "季度目标" }] },
    { type: "paragraph", content: [{ type: "text", text: "保持每周发布。<script>attack()</script>" }] },
  ] };
  const { document } = await actions.invoke(pagesActions.create, { title: "季度计划", body });
  const { artifact } = await actions.invoke(pagesActions.artifactPin, { subject_id: document.id });
  await actions.invoke(pagesActions.delete, { id: document.id });
  const list = await (await surface("/artifacts")).text();
  assert.match(list, /<strong>文档<\/strong>/, "the group is named as Pages declares the type");
  const html = await (await surface(exactPath(artifact.version_uuid))).text();
  assert.match(html, /data-artifact-business-preview/);
  assert.match(html, /<h2>季度目标<\/h2>/);
  assert.match(html, /保持每周发布/);
  assert.doesNotMatch(html, /<script>attack\(\)<\/script>/);
  assert.doesNotMatch(html, /artifact-content-reference|data-artifact-file-path/, "the owner’s UUID is not a file path");
  // The document has been deleted from Pages: the version stays readable, says the original is gone, and offers no way back (A4b).
  assert.match(html, /原对象已经删除，这里仍保留第 1 版/);
  assert.doesNotMatch(html, /在「文档」里打开原对象/);
  assert.equal(html.includes(`openItem=${document.id}`), false);
  // A version of the type that Pages did not produce gets no Pages preview.
  const forged = await home.host.withProject(project.reference, async ({ artifacts, store }) => {
    const release = installProducers(store.db, { plugin_id: "db155760-96b5-4c7f-aa1c-ce05ad88f8c4", artifact_types: ["io.molis.work.pages.document"] });
    try {
      return (await keepLibraryVersion(home.home, artifacts, registration({ project_id: project.project_id, artifact_id: "pages-forged", artifact_type_id: "io.molis.work.pages.document",
        payload: { title: "伪造", body } }))).artifact;
    } finally { release(); }
  });
  const other = await surface(exactPath(forged.version_uuid));
  assert.equal(other.status, 200);
  assert.doesNotMatch(await other.text(), /data-artifact-business-preview/);
});
