// Run against the app that ships the probe or the unmodified app that installs its package.
// Restart in a fresh process so the Host loads the rebuilt registration and the kept package from disk.
import { mock } from "node:test";
import { oauthNetwork } from "./oauth-network.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync, renameSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { declaredUndo, objectLinkAt } from "@molis-ai/molis-work-contracts/platform/actions";
import { ensureStorageSpace, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { createDesktopWebCore, openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import {
  bindPersonalSpaceAuthority, discoverRuntimeSyncCollections, existingPartitionPluginHost, homeAgentDefinitions, homeIntegrationRegistry,
  installDatabaseOf, molisWorkHostProjectReference, PluginHostExecutor, pluginInstallRecords, pluginPackageExport,
  PREINSTALLED_PLUGINS_DIRECTORY, projectArtifactDeclaration, readArtifactDisplayFor, runningPluginDirectory, runningPluginPlatform,
} from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { runWithLocale } from "@molis-ai/molis-work-host-base";

const [mode, scratch, saved] = process.argv.slice(2);
const home = join(scratch, mode);
const browser = saved === "--page";
const restart = !browser && saved && JSON.parse(saved);
const id = "5e20f0a3-18e4-472d-bdea-d804c0e6c437";
const space = ensureStorageSpace(home, personalStorageSpace("https://auth.example.test", "work", "probe"));
const release = bindPersonalSpaceAuthority(home, space.spaceId, () => {});
const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
const withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
const server = createDesktopWebCore({ ptyClientFilePath: () => "" })({ homeDirectory: home, localHost: host });
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const token = readFileSync(join(home, "config/web-control-token"), "utf8").trim();
async function request(path, method = "GET", body) {
  const response = await fetch(origin + path, { method, headers: { origin, "content-type": "application/json",
    "x-molis-work-control-token": token, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: response.headers.get("content-type")?.includes("application/json") ? JSON.parse(text) : text };
}

// Follow the document and assets advertised by the workbench, including the installation pinned to a framed page.
async function page(prefix, surface, record) {
  const stage = prefix + "/?openSurface=" + surface;
  const shell = await fetch(origin + stage);
  const html = await shell.text();
  assert.equal(shell.status, 200);
  const section = html => html.split('data-work-surface="' + surface + '"')[1]?.split("</section>")[0];
  const label = section(html)?.match(/data-work-surface-label="([^"]+)"/)?.[1];
  assert.ok(html.includes(`data-side-tool="plugin:${id}/aside"`));
  const side = prefix + "/side/" + id + "/aside";
  const aside = await request(side);
  assert.ok(aside.body.includes(`data-work-surface="${id}"`));
  const source = section(html)?.match(/data-plugin-page-source="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&");
  const frame = source && await fetch(origin + source);
  const body = section(frame ? await frame.text() : html);
  const initial = JSON.parse(body.match(/data-plugin-initial>(.*?)<\/script>/s)[1]);
  const bundle = body.match(/data-plugin-client="([^"]+)"/)[1];
  const style = "/assets/molis-work-plugin-base.css";
  // The frame links the platform's feature sheets by name; the plugin's own sheet is its package's, which its page names (`page.style`).
  for (const sheet of initial.styles) {
    assert.ok(sheet.startsWith("feature-"), sheet);
    assert.equal((await request("/assets/molis-work-plugins/" + sheet + ".css")).status, 200);
  }
  const script = "/assets/molis-work-plugins/" + bundle + ".js";
  const session = html.match(/name="molis-work-page-session" content="([^"]+)"/)?.[1];
  const cookie = shell.headers.getSetCookie().find(row => row.startsWith("molis-work-web-"))?.split(";")[0];
  const projection = source && await fetch(origin + source, { headers: { accept: "application/json", cookie, "x-molis-work-page-session": session } });
  const projected = projection ? (await projection.json()).page : null;
  const client = projected ? projected.client : script;
  const module = await fetch(origin + client, { headers: { origin: "null", "sec-fetch-dest": "script" } });
  assert.equal(module.headers.get("access-control-allow-origin"), "null");
  assert.match(module.headers.get("content-type"), /javascript/);
  await module.arrayBuffer();
  // The frame links its own sheet as CORS, so it arrives from the opaque frame with `Origin: null` as a style load.
  const sheet = projected?.style && await fetch(origin + projected.style, { headers: { origin: "null", "sec-fetch-dest": "style" } });
  if (sheet) {
    assert.equal(sheet.headers.get("access-control-allow-origin"), "null");
    assert.match(sheet.headers.get("content-type"), /^text\/css/);
    assert.equal(sheet.headers.get("x-content-type-options"), "nosniff");
    await sheet.arrayBuffer();
  }
  const address = path => {
    const url = new URL(path, origin);
    if (url.searchParams.has("installation")) {
      const pin = JSON.parse(url.searchParams.get("installation"));
      assert.equal(pin.install_id, record.install_id);
      assert.equal(pin.installation_generation, record.installation_generation);
      assert.equal(pin.manifest_digest, record.manifest_digest);
      url.searchParams.set("installation", pin.scope);
    }
    if (url.searchParams.has("v")) url.searchParams.set("v", "digest");
    if (url.searchParams.has("k")) url.searchParams.set("k", "key");
    return url.pathname.replace(prefix, "/projects/:project") + url.search;
  };
  return {
    stage: address(stage), side: [address(side), aside.status], label,
    frame: source ? [address(source), frame.status, projection.status] : null,
    style: [style, (await request(style)).status],
    client: [address(client), module.status],
    sheet: sheet ? [address(projected.style), sheet.status] : null,
    query: initial.query,
  };
}

async function serviceCalls(registry, partition) {
  const control = { signal: new AbortController().signal, current() {}, async beforeEffect() {} };
  const source = await registry.bind("probe-source", "source", { source_id: "notebook", connection_id: "private",
    credential_ref: "secret:private", config: {} }, undefined, partition);
  const poll = await source.connector_driver.poll({ cursor: null, intent: {} }, control);
  const provider = registry.webSearchProviders(partition).find(item => item.id === "probe");
  const search = await (await provider.resolve()).search({ query: "notes", count: 1 }, control);
  const account = { async request({ url }) {
    const { pathname, search } = new URL(url);
    const body = pathname === "/document" ? JSON.stringify({ title: "A  note", content: pathname }) : pathname + search;
    return { status: 200, body, authenticated: true, headers: {} };
  } };
  const url = "https://probe.example.org/note";
  const document = await registry.accountRead("documents", "probe-document", partition).reader.read({ url }, { ...control, account });
  assert.equal(document.title, "A  note");
  const messages = await registry.accountRead("recent_mail", "probe-mail", partition).reader.read({ days: 7 }, { ...control, account });
  const response = (final_url, text) => ({ final_url, data: new TextEncoder().encode(text), status: 200, type: "text/plain" });
  const page = await registry.siteReader("probe.example.org", partition).reader.read(url, response(url, "Note"), {
    signal: control.signal, async fetch(target) { return response(target, new URL(target).pathname); },
  });
  return { owner: registry.connectionService("probe")?.owner, cursor: poll.cursor_after, title: search.results[0].title,
    document: document.content, mail: messages[0].text, page: page.text };
}

async function walk() {
  if (mode === "personal") out.global = await serviceCalls(await homeIntegrationRegistry(home));
  const created = restart ? null : await request("/api/settings/projects", "POST", { display_name: "Probe project", user_confirmed: true });
  if (created) assert.equal(created.status, 201, JSON.stringify(created.body));
  const { project_id: projectId, database_path: databasePath } = created ? created.body.project : restart;
  const ref = molisWorkHostProjectReference({ databasePath, projectId });
  const prefix = `/projects/${projectId}`, notes = `${prefix}/api/plugins/${id}/notes`, trust = prefix + "/api/plugin-trust";
  const toggle = (permission, enabled) => host.permissions.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: projectId },
    { scope: { kind: "partition", partitionId: projectId }, subjectKey: `plugin:${id}`, capability: `service:${permission}`, enabled });
  const owner = () => host.localPersonContext(ref);
  const client = host.actionClient(ref);
  const call = async (capability_id, input) => client.invoke(await owner(), { capability_id, provider_id: id }, input);
  const list = () => call("probe.notes.list", {});
  const titles = body => body.notes.map(note => note.title);
  const actions = async () => (await client.discover(await owner())).filter(view => view.provider.plugin_id === id)
    .sort((a, b) => a.capability_id.localeCompare(b.capability_id));
  const methods = () => homeAgentDefinitions(home).methods().filter(method => method.owner_id === id).map(method => method.skill_id);
  const prompts = () => homeAgentDefinitions(home).prompts.views().filter(view => view.owner_id === id).map(view => [view.prompt_id, view.source.state]);
  const platform = () => host.withProject(ref, runtime => runningPluginPlatform(runtime.store, projectId, id));
  const records = () => host.withProject(ref, runtime => pluginInstallRecords(installDatabaseOf(runtime.store.db)).list().filter(row => row.plugin_id === id));
  const overview = async () => (await request(trust + "/overview")).body.plugins.filter(row => row.plugin_id === id);
  const installation = async () => {
    const rows = await records(), running = await platform();
    const record = running?.runtime.list().find(row => row.plugin_id === id) ?? rows[0];
    return { state: record?.state, stored: rows.map(row => row.state), listed: (await overview()).map(row => row.state),
      execution: record?.execution, error: record?.last_error_code, digest: !!record?.manifest_digest };
  };
  const membershipOf = async (project, method) => {
    const expected_revision = await projectPluginRevision({ get: async path => (await request(path)).body }, project);
    return request(`/api/settings/projects/${project}/plugins`, method, { plugin_id: id, expected_revision });
  };
  const membership = method => membershipOf(projectId, method);
  if (mode === "personal") {
    const registry = await homeIntegrationRegistry(home);
    const personal = await withCatalog({ homeDirectory: home }, catalog => catalog.ensurePersonalSpace());
    const spaceRef = molisWorkHostProjectReference({ databasePath: personal.database_path, projectId: personal.project_id });
    const invoke = async reference => {
      const person = await host.localPersonContext(reference), client = host.actionClient(reference);
      const view = (await client.discover(person)).find(item => item.capability_id === "probe.service.read" && item.provider.plugin_id === id);
      return view ? client.invoke(person, { capability_id: view.capability_id, provider_id: id }, {}) : null;
    };
    out.project = await invoke(ref);
    out.personal = await invoke(spaceRef);
    out.source = await serviceCalls(registry, projectId);
    // The partition switch records the implicit member and its off bit together (rememberSwitch).
    await withCatalog({ homeDirectory: home }, catalog => {
      const current = catalog.projectPluginMembershipWithRevision(projectId);
      assert.ok(!current.plugins.includes(id));
      catalog.setPartitionPlugins(projectId, "owner", { changes: [{ plugin_id: id, enabled: true }], expected_revision: current.revision });
      assert.ok(catalog.setPartitionPluginDisabled(projectId, id, "owner", true));
    });
    assert.deepEqual(await existingPartitionPluginHost(home).refresh(projectId), []);
    out.off = await invoke(ref);
    assert.equal(registry.sourceAccount("probe-source", projectId), undefined);
    out.still = await invoke(spaceRef);
    out.sync = await serviceCalls(registry);
    return out;
  }
  const installInto = async (file, project) => {
    const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", "apps/desktop/launchers/cli/main.ts", "plugin", "install", join(scratch, file), project],
      { env: { ...process.env, MOLIS_WORK_HOME: home, MOLIS_WORK_WEB_URL: origin }, timeout: 60_000 });
    assert.deepEqual(JSON.parse(stdout.trim().split("\n").at(-1)).installed, { plugin_id: id });
  };
  const enableHere = async () => {
    const result = await membership("POST");
    assert.equal(result.status, 200, JSON.stringify(result.body));
  };
  const install = file => mode === "shipped" ? enableHere() : installInto(file, projectId);
  const visible = async () => {
    const route = await request(notes);
    return { route: route.status, code: route.body.code ?? null, actions: (await actions()).map(view => view.capability_id), methods: methods() };
  };
  if (!restart) {
    // 129-6 ②⑤a: a plugin installed in the Home that a project does not run is off there, whichever way it came. Each probe first runs in
    // another project, opened there: the installed one is installed into it, the shipped one (preinstalled in the Home) is turned on there.
    // Then this project turns it on the same way.
    const other = await request("/api/settings/projects", "POST", { display_name: "Another project", user_confirmed: true });
    assert.equal(other.status, 201, JSON.stringify(other.body));
    const elsewhere = other.body.project.project_id;
    if (mode === "installed") await installInto("initial.json", elsewhere);
    else assert.equal((await membershipOf(elsewhere, "POST")).status, 200);
    assert.equal((await request(`/projects/${elsewhere}/`)).status, 200);
    out.before = await visible();
    await enableHere();
    if (browser) {
      const { exercisePage } = await import("./probe-page.mjs");
      const create = async title => assert.equal((await request(notes, "POST", { title })).status, 200);
      return exercisePage(home, origin + prefix, id, create, () => membership("DELETE"), server);
    }
    out.enabled = (await request(notes)).status;
    out.installation = await installation();
    const views = await actions();
    out.discovered = views.map(({ capability_id, action }) => [capability_id, action.audiences]);
    const { project_id, ...provider } = views[0].provider;
    for (const view of views) assert.deepEqual(view.provider, views[0].provider);
    assert.equal(project_id, projectId);
    out.provider = provider;
    out.service = await serviceCalls(await homeIntegrationRegistry(home), projectId);
    const account = withConnectorConnections(home, store => store.createToken({ serviceId: "probe", displayName: "Notes", token: "private-notes-key" }));
    let restore, withdraw;
    const sent = oauthNetwork({ mock, after(fn) { restore = fn; } }, async (url, init) => {
      assert.equal(init.headers.authorization, "Bearer private-notes-key");
      await withdraw?.();
      return Response.json({ title: new URL(url).pathname });
    });
    try {
      out.accountRead = await call("probe.account.read", {});
      withdraw = async () => {
        await toggle("connections:use", false);
        await toggle("connections:use", true);
      };
      await assert.rejects(call("probe.account.read", {}), { code: "actions.plugin_permission" });
      withdraw = () => withConnectorConnections(home, store => store.setEnabled(account.connection_id, false));
      await assert.rejects(call("probe.account.read", { account: account.connection_id }), { code: "service.account_unavailable" });
      assert.deepEqual(sent.map(url => new URL(url).pathname), ["/first", "/second", "/first", "/first"]);
    } finally {
      restore();
      withConnectorConnections(home, store => store.remove(account.connection_id));
    }
    const running = await platform();
    const directoryFor = locale => runWithLocale(locale, () => runningPluginDirectory(running.supervisor, home).find(entry => entry.plugin_id === id));
    const directory = directoryFor("zh");
    out.locales = { zh: directory.name, en: directoryFor("en").name, ja: directoryFor("ja").name };
    const [original] = await records();
    out.package_digest = !!original.package_digest;
    assert.equal("chosen" in directory, false);
    out.views = directory.ui.views.map(view => view.slot);
    Object.assign(out, await page(prefix, directory.plugin_id, original));

    const settingsPath = "/settings/" + id, query = "?project=" + projectId;
    const listed = async suffix => (await request("/settings/appearance" + suffix)).body.includes(settingsPath);
    out.settings_listed = { personal: await listed(""), project: await listed(query), page: (await request(settingsPath + query)).status };
    const readSetting = async () => {
      const { source, value } = (await call("probe.settings.read", { keys: ["notebook"] })).values[0];
      return { source, value };
    };
    const { install_id, manifest_digest, installation_generation } = original;
    const writeSetting = async (layer, change) => {
      const reply = await request("/api/settings/plugin-entries/write", "POST", { plugin_id: id, project_id: projectId, scope: "project",
        plugin_install_id: install_id, manifest_digest, installation_generation, key: "notebook", layer, change, request_id: randomUUID() });
      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      return readSetting();
    };
    out.settings = [await readSetting(), await writeSetting("personal", { set: "Mine" }), await writeSetting("project", { set: "Team" }),
      await writeSetting("project", { inherit: true })];
    out.methods = methods();
    out.prompts = prompts();

    const first = await request(notes, "POST", { title: "first probe note" });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    out.create_route = { status: first.status, title: first.body.note.title };
    out.list_route = titles((await request(notes)).body);
    const undo = declaredUndo(views.find(view => view.capability_id === "probe.notes.create"), first.body);
    assert.ok(undo?.input.creation_token);
    const listedNotes = (await list()).notes;
    assert.deepEqual(listedNotes, [first.body.note]);
    assert.ok(!("creation_token" in listedNotes[0]));
    const actor = await owner();
    const takeBack = input => client.invoke(actor, undo.reference, input);
    const wrongReceipt = { ...undo.input, creation_token: randomUUID() };
    await assert.rejects(takeBack(wrongReceipt), { code: "actions.forbidden" });
    assert.deepEqual((await list()).notes, listedNotes);
    out.undo = { result: await takeBack(undo.input), left: titles(await list()) };
    await assert.rejects(takeBack(undo.input), { code: "actions.forbidden" });
    const kept = await request(notes, "POST", { title: "kept probe note" });
    out.kept = kept.status;
    out.action = titles(await list());
    const note = kept.body.note;

    for (let i = 0; i < 40; i++) {
      if (i) await delay(250);
      const search = await request(prefix + "/api/search/query", "POST", { query: note.title });
      const hit = search.body.hits?.find(row => row.subject.kind === "probe_note" && row.subject.id === note.id);
      out.search = { title: hit?.title, surface: hit?.open?.surface };
      out.event = (await list()).delivered === note.id;
      if (hit && out.event) {
        assert.equal(hit.open.id, note.id);
        const deepLink = objectLinkAt(prefix, hit.open);
        const opened = await request(deepLink);
        assert.equal(opened.status, 200);
        assert.ok(opened.body.includes(`data-work-surface="${hit.open.surface}"`));
        out.deep_link = deepLink.replace(prefix, "/projects/:project").replace(encodeURIComponent(note.id), ":note");
        break;
      }
    }
    const sources = (await request(prefix + "/api/side/files/sources")).body.sources;
    const source = sources.find(item => item.kinds.some(kind => kind.kind === "probe_note"));
    out.files = source && { plugin_id: source.plugin_id, titles: (await request(prefix + "/api/side/files/entries?source=" + encodeURIComponent(source.id))).body.page.entries.map(entry => entry.title) };

    running.wiring.bind({ project_id: projectId, actor_id: (await owner()).actor_id, origin: "user",
      target_plugin_id: id, target_port: "received", source_plugin_id: id, source_port: "shared" });
    const { version_uuid, notified } = await call("probe.notes.share", { id: note.id });
    out.notification = notified;
    await running.wiring.drain();
    const shared = await list();
    out.due = shared.due.includes(note.id);
    out.received = shared.received === version_uuid;
    out.wiring = running.wiring.view().plugins.find(plugin => plugin.plugin_id === id).ports;
    const artifact = await host.withProject(ref, runtime => runtime.artifacts.query.getArtifactVersion(projectId, { version_uuid }));
    const type = await host.withProject(ref, runtime => projectArtifactDeclaration(runtime.store.db, artifact));
    out.type = type.title;
    out.preview = (await call(type.preview.capability_id, { artifact })).data;

    await host.closeProject(ref);
    const closed = () => !host.projects().some(row => row.project_id === projectId);
    assert.ok(closed());
    const collections = await discoverRuntimeSyncCollections(home, space.spaceId, host, withCatalog, () => {});
    out.sync = collections.filter(row => row.selection.plugin_uuid === id).map(row => [row.selection.collection_id, row.available()]).sort();
    assert.ok(closed());

    // Replace the package on the live Host. The shipped registration changes with the next app build.
    if (mode === "installed") await install("updated.json");
    assert.deepEqual(titles((await request(notes)).body), out.action);
    assert.deepEqual(await installation(), out.installation);
    return { project_id: projectId, database_path: databasePath, install_id, manifest_digest, version_uuid, note_id: note.id, out };
  }
  const artifactType = () => host.withProject(ref, runtime => {
    const artifact = runtime.artifacts.query.getArtifactVersion(projectId, { version_uuid: restart.version_uuid });
    return projectArtifactDeclaration(runtime.store.db, artifact)?.title ?? null;
  });
  // What a page names the note's type and maker by while the plugin is switched off here (129-6 ③): its installation's package's words.
  const artifactWords = locale => host.withProject(ref, runtime => runWithLocale(locale, async () => {
    const artifact = runtime.artifacts.query.getArtifactVersion(projectId, { version_uuid: restart.version_uuid });
    const words = (await readArtifactDisplayFor({ store: runtime.store, localHost: host, hostReference: ref, homeDirectory: home })([artifact]))(artifact);
    return words ? { title: words.title ?? null, plugin: words.pluginTitle ?? null } : null;
  }));
  const after = await request(notes);
  const restarted = await list();
  assert.deepEqual(restarted.notes, after.body.notes);
  out.restart = { notes: titles(restarted), same_note: restarted.notes[0].id === restart.note_id, methods: methods(), actions: (await actions()).map(view => view.capability_id) };
  const [upgraded] = await records();
  out.upgrade = { same: restart.install_id === upgraded.install_id, changed: restart.manifest_digest !== upgraded.manifest_digest,
    installation: await installation() };

  out.disable = (await membership("DELETE")).status;
  const registry = await homeIntegrationRegistry(home);
  assert.equal(registry.integration("probe-source"), undefined);
  assert.equal(registry.webSearchProviders(projectId).some(item => item.id === "probe"), false);
  out.disabled = { ...await visible(), state: (await installation()).state, type: await artifactType() };
  out.display_off = { zh: await artifactWords("zh"), en: await artifactWords("en"), ja: await artifactWords("ja") };
  out.reenable = (await membership("POST")).status;
  out.serviceAgain = await serviceCalls(registry, projectId);
  out.reenabled = { notes: titles((await request(notes)).body), state: (await installation()).state };

  const running = await platform(), { install_id } = upgraded;
  await running.runtime.stop(install_id);
  await toggle("probe:write", false);
  await running.runtime.start(install_id);
  const readable = await request(notes);
  const denied = await request(notes, "POST", { title: "cannot write" });
  assert.deepEqual((await list()).notes, restarted.notes);
  out.readOnly = { route: readable.status, notes: titles(readable.body), write: denied.status, code: denied.body.code };
  await toggle("probe:write", true);
  const createdAgain = await request(notes, "POST", { title: "allowed again" });
  assert.equal(createdAgain.status, 200, JSON.stringify(createdAgain.body));
  out.writable = { route: createdAgain.status, notes: titles(await list()) };
  const undo = declaredUndo((await actions()).find(view => view.capability_id === "probe.notes.create"), createdAgain.body);
  await assert.rejects(client.invoke(await owner(), undo.reference, { ...undo.input, id: restart.note_id }), { code: "actions.forbidden" });
  const again = createdAgain.body.note.id;
  const notifiedAbout = async noteId => (await request(prefix + "/api/attention")).body.notifications.items
    .some(item => item.open?.surface === id && item.open.id === noteId);
  await call("probe.notes.share", { id: again });
  assert.ok(await notifiedAbout(again));
  assert.ok((await list()).due.includes(again));
  await client.invoke(await owner(), undo.reference, undo.input);
  assert.ok(!(await list()).due.includes(again));
  assert.ok(!(await notifiedAbout(again)));
  assert.deepEqual((await list()).notes, restarted.notes);

  // The startup job itself needs private storage. Deny that job separately from the write action.
  await running.runtime.stop(install_id);
  await toggle("storage:private", false);
  let refused = null;
  try { await running.runtime.start(install_id); } catch (error) { refused = error.code; }
  out.revoked = { start: refused, route: (await request(notes)).status, actions: (await actions()).map(view => view.capability_id) };
  await toggle("storage:private", true);
  await running.runtime.recover(install_id);
  out.restored = (await request(notes)).status;

  const exported = async () => {
    try {
      const pkg = await client.invoke(await owner(), { capability_id: pluginPackageExport.capability_id }, { install_id });
      return { plugin_id: pkg.plugin_id, media_type: pkg.media_type };
    } catch (error) {
      return { code: error.code, reason: error.details?.reason };
    }
  };
  out.export_enabled = await exported();
  // Taken off at the person's settings door, keeping its data, the same for every plugin (129-6 ⑤a): the row names what it takes off.
  const [offered] = await overview();
  out.uninstall_offered = !!offered?.uninstall_target;
  const taken = await request(trust + "/installed/uninstall", "POST", { plugin_id: id, keep_data: true, target: offered?.uninstall_target });
  assert.equal(taken.status, 200, JSON.stringify(taken.body));
  out.uninstalled = { ...await visible(), state: (await records())[0]?.state };
  const choices = async () => (await request(trust + "/overview")).body.restorable ?? [];
  if (mode === "shipped") {
    const item = (await choices()).find(row => row.plugin_id === id);
    assert.ok(item && item.data_kept && !item.damaged);
    assert.deepEqual(item.target, offered.uninstall_target);
    const restore = (target, package_digest) => request(trust + "/installed/restore", "POST", { plugin_id: id, target, package_digest });
    for (const refused of [await restore(item.target, "0".repeat(64)), await restore({ ...item.target, installation_generation: "other" }, item.package_digest)]) {
      assert.equal(refused.body.code, "actions.provider_changed");
    }
    assert.equal((await records())[0]?.state, "uninstalled");
    // Only the probe's private build may be moved. Keep the release list intact so this cannot look like a withdrawn plugin.
    const directory = join(realpathSync(scratch), "repo/apps/local-host/dist/preinstalled-plugins", id, item.package_digest);
    assert.equal(realpathSync(join(PREINSTALLED_PLUGINS_DIRECTORY, id, item.package_digest)), directory);
    const aside = join(scratch, "missing-probe");
    renameSync(directory, aside);
    try {
      const damaged = (await choices()).find(row => row.plugin_id === id);
      assert.equal(damaged?.damaged, true);
      assert.deepEqual(damaged.target, item.target);
      const refused = await restore(item.target, item.package_digest);
      assert.equal(refused.body.code, "plugin.package_invalid");
      assert.equal((await records())[0]?.state, "uninstalled");
    } finally {
      renameSync(aside, directory);
    }
    // Failure after the new installation was written must restore the exact old target so the same request can be retried.
    const start = PluginHostExecutor.prototype.start;
    let attempted = false;
    const startup = mock.method(PluginHostExecutor.prototype, "start", async function (...args) {
      if (args[0].manifest.plugin_uuid !== id) return start.apply(this, args);
      attempted = true;
      throw new Error("Probe startup interrupted");
    });
    try {
      const failed = await restore(item.target, item.package_digest);
      assert.ok(attempted);
      assert.equal(failed.body.code, "actions.execution_failed");
    } finally {
      startup.mock.restore();
    }
    assert.equal((await records())[0]?.state, "uninstalled");
    assert.deepEqual((await choices()).find(row => row.plugin_id === id), item);
    const restored = await restore(item.target, item.package_digest);
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.notEqual((await overview())[0].uninstall_target.installation_generation, item.target.installation_generation);
    assert.equal((await restore(item.target, item.package_digest)).body.code, "actions.provider_changed");
  } else {
    assert.ok(!(await choices()).some(row => row.plugin_id === id));
    await install("updated.json");
  }
  assert.ok(!(await choices()).some(row => row.plugin_id === id));
  const back = await request(notes);
  out.reinstalled = { status: back.status, code: back.body.code, notes: back.body.notes && titles(back.body), state: (await installation()).state };
  out.export = await exported();
}
const out = restart ? restart.out : {};
try {
  process.stdout.write(JSON.stringify(await walk() ?? out) + "\n");
} catch (error) {
  console.error(JSON.stringify(out), error);
  process.exitCode = 1;
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await host.close();
  release();
}
