import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";
import { ISOLATED_HOST_IDS } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { MemoryPluginRuntimeRepository, PluginRuntime, SqlitePluginPrivateStorage } from "@molis-ai/molis-work-plugin-runtime";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { gitActions, gitManifest, GIT_ACTIONS } from "@molis-ai/molis-work-plugin-git";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { materialsFileSource } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { ActionCallContext, ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { HOST_WORKSPACE_CHANGED_EVENT, type PluginDefinition, type PluginManifest, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { DEMO_PROJECT_ID, HOST_PROVIDER_ID, LocalProjectDatabase, MolisWorkLocalHost, PluginHostExecutor, molisWorkHostProjectReference, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { directoriesWebOf, setProjectOutputFolder } from "./fixtures/project-directories-http.js";
import { callAs, callerPlugin, issuedCaller, registerProbe, startProjectPlugins } from "./fixtures/plugin-callers.js";
import { PENDING, within } from "./fixtures/stopped-calls.js";
import { initializeBoard } from "./fixtures/goals-board.js";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";

import { simulatedPrincipal } from "./fixtures/principals.js";
/** The parts of the routes' JSON answers this test reads; a key a route does not send fails the assertion that reads it. */
interface Reply {
  project: { project_id: string }; workspaces: Array<{ workspace_id: string }>; sources: Array<{ id: string; plugin_id: string; kinds: Array<{ kind: string }> }>;
  page: { entries: Array<{ title: string; subject: { id: string } }> }; content: { encoding: string; media_type: string; data: string };
  result: { text: string; outcome: string }; view: { phase: string }; session: { session_id: string }; files: string[]; symbols: Array<{ name: string }>;
}

const readFile = workspaceReadActions.file, readGit = gitActions.inspect;
const WORKSPACE_FILE_KIND = materialsFileSource.entries.action.file_source!.kinds[0]!.kind;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

test("a Runtime plugin reaches an action only when its Manifest consumes it: as the plugin audience, with its own grants, that exact action", async () => {
  const home = mkdtempSync(join(tmpdir(), "workspace-read-executor-")), file = join(home, "board.sqlite");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  const service = new ActionService();
  const seen: ActionCallContext[] = [];
  const reads = { host: 0, other: 0 };
  service.registerProvider({ provider: { provider_id: HOST_PROVIDER_ID, title: "Molis Work", kind: "system" }, definitions: [readFile],
    handlers: [{ ...readFile, handle: context => { reads.host++; seen.push(context); return { outcome: "directory", entries: [], truncated: false }; } }] });
  // Another plugin's action, offered to plugins too (an agent action reaches the plugin audience): listing it under consumes reaches it.
  const other: ActionDefinition = { capability_id: "other.read", version: 1, operation: "query", action: { title: "Other", description: "Another plugin's read", kind: "query", effect: "read", scope: "project",
    audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" } } };
  service.registerProvider({ provider: { provider_id: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb", title: "Other", kind: "plugin", project_id: DEMO_PROJECT_ID }, definitions: [other],
    handlers: [{ ...other, handle: () => { reads.other++; return {}; } }] });
  const actions = { registry: service, client: service, project_id: DEMO_PROJECT_ID };
  const artifacts = new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event) }), processItems = new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event) });
  const privateStorage = new SqlitePluginPrivateStorage(store.db);
  const runtime = new PluginRuntime(undefined, new PluginHostExecutor({ actions, project_id: DEMO_PROJECT_ID, actor_id: "owner", artifacts, processItems,
    ui: new UiHost(), privateStorageFor: (context, manifest) => privateStorage.forPlugin(context, manifest) }), { hostIds: ISOLATED_HOST_IDS, actions });
  const contexts = new Map<string, PluginStartContext>();
  const pluginFor = (name: string, consumes: string[], ownAction = true): PluginDefinition => {
    const own: ActionDefinition = { capability_id: `${name}.list`, version: 1, operation: "query", action: { title: name, description: "Lists through the workspace read", kind: "query", effect: "read", scope: "project",
      audiences: ["user"], permissions: ["workspace:read"], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" },
      required_actions: [{ capability_id: readFile.capability_id, version: readFile.version }] } };
    return { manifest: { plugin_uuid: testPluginUuid(`com.example.${name}`), version: "1.0.0", name, kind: "app",
        publisher: { publisher_id: "example", signature: `example-${name}` }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
        permissions: [{ permission: "workspace:read", reason: "Reads the linked folder" }], capabilities: { provides: [], consumes },
        artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: ownAction ? [own] : [], routes: [] },
      async start(context) { contexts.set(name, context); return { kind: "app", actions: ownAction ? [{ ...own, handle: () => ({}) }] : [], routes: [] }; } };
  };
  try {
    const start = async (name: string, consumes: string[], grants: string[], ownAction = true) => {
      const installed = runtime.install({ trust: { level: "unsigned" }, definition: pluginFor(name, consumes, ownAction), deployment: "local", grants }).install;
      await runtime.start(installed.install_id);
      return installed;
    };
    const reader = await start("reader", [readFile.capability_id, other.capability_id], ["workspace:read"]);
    const silent = await start("silent", [], ["workspace:read"]);
    const ungranted = await start("ungranted", [readFile.capability_id], []);
    const query = { workspace_id: "w", path: [], kind: "bytes" as const };

    // The one that lists the action reaches it, including the whole-file mode, as the plugin audience with exactly that grant.
    const client = contexts.get("reader")!.services!.actions!;
    assert.deepEqual(await client.invoke(readFile, query), { outcome: "directory", entries: [], truncated: false });
    assert.equal(reads.host, 1);
    const call = seen[0]!;
    assert.equal(call.audience, "plugin");
    assert.equal(call.host_plugin?.plugin_id, "f61be499-3519-4039-87ad-6dd8d939272b");
    assert.equal(call.plugin_install_id, reader.install_id);
    assert.deepEqual(call.permissions, ["workspace:read"]);
    assert.deepEqual(call.allowed_capability_ids, [readFile.capability_id, other.capability_id], "the dependency check is limited to exactly the Manifest consumption list");
    // The input schema is the action's own: a mode it does not have is refused before the handler runs.
    await assert.rejects(client.invoke(readFile, { ...query, kind: "everything" as never }));
    // W1-b: a field it does not declare is dropped before the handler, so the call is the plain one and reaches the read once more.
    assert.deepEqual(await client.invoke(readFile, { ...query, extra: true } as never), { outcome: "directory", entries: [], truncated: false });
    assert.equal(seen.at(-1)!.plugin_install_id, reader.install_id);
    assert.equal(reads.host, 2);
    // What the plugin sees of the directory is its own actions, and the dependency of its action is satisfied.
    const own = await client.discover();
    assert.deepEqual(own.map(view => view.capability_id), ["reader.list"]);
    assert.equal(own[0]!.availability.available, true);
    // Another plugin's action listed under consumes is reachable too (user decision 2026-10-14): as the plugin audience, with the
    // plugin's own grants, pinned to the one provider the project's directory has for it.
    assert.deepEqual(await client.invoke(other, {}), {});
    assert.equal(reads.other, 1);
    // A plugin that does not list it cannot reach it.
    await assert.rejects(contexts.get("silent")!.services!.actions!.invoke(other, {}), { code: "actions.forbidden" });
    assert.equal(reads.other, 1);

    // Not listed: refused before the Host is asked.
    await assert.rejects(contexts.get("silent")!.services!.actions!.invoke(readFile, query), { code: "actions.forbidden" });
    assert.equal(reads.host, 2);
    // Listed but not granted: the action is not usable, and the kernel refuses the call.
    const withoutGrant = contexts.get("ungranted")!.services!.actions!;
    await assert.rejects(withoutGrant.invoke(readFile, query), { code: "plugin.grant_denied" });
    assert.deepEqual(await withoutGrant.discover(), [], "its own action needs the read permission it was never granted");
    assert.equal(reads.host, 2);

    // A stopped instance holds nothing: outside every call (BL-411) the refusal throws nothing, and the call never answers.
    await runtime.stop(reader.install_id);
    assert.equal(await within(client.invoke(readFile, query)), PENDING);
    assert.equal(reads.host, 2);

    // The client does not depend on having an action of one's own: a plugin that only consumes the Host action reaches it,
    // sees no action in its directory, and reaches nothing else. A plugin that lists nothing under consumes and has no action
    // has no client at all.
    await start("viewer", [readFile.capability_id], ["workspace:read"], false);
    const viewer = contexts.get("viewer")!.services!.actions!;
    assert.deepEqual(await viewer.invoke(readFile, query), { outcome: "directory", entries: [], truncated: false });
    assert.equal(reads.host, 3);
    assert.equal(seen.at(-1)!.host_plugin?.plugin_id, "30175d99-65d9-43ac-8973-697da7b338fb");
    assert.deepEqual(await viewer.discover(), []);
    await assert.rejects(viewer.invoke(other, {}), { code: "actions.forbidden" }, "another plugin's action is not consumed here");
    await assert.rejects(viewer.invoke(readGit, { workspace_id: "w", kind: "status" }), { code: "actions.forbidden" }, "the other read is not listed either");
    assert.equal(reads.host, 3);
    await start("quiet", [], ["workspace:read"], false);
    assert.equal(contexts.get("quiet")!.services!.actions, undefined);
    void silent;
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test("one read action serves everyone: the whole file is for plugins, and a caller holds the read permission its dependents declare", { timeout: 60_000 }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "workspace-read-one-id-")));
  const home = join(root, "home"), folder = join(root, "repository");
  await mkdir(home, { recursive: true }); await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "chart.png"), PNG);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: folder });
  // The read's dependents read the project's directories, so the Host keeps a real catalog, with the folder as the project's output.
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const project = await catalog.createProject({ display_name: "repository", actor_id: "web-user" });
  const projectId = project.project_id;
  catalog.changeDirectories({ project_id: projectId, actor_id: "web-user", change: { kind: "set_output", target: { workspace_path: folder } },
    expected_revision: catalog.projectDirectories(projectId).revision });
  for (const plugin_id of ["goals", "git"]) catalog.addProjectPlugin({ project_id: projectId, plugin_id, actor_id: "web-user" });
  catalog.close();
  const workspace = (await withMolisWorkProjectCatalog({ homeDirectory: home }, item => item.listWorkspaceDirectory(projectId))).find(item => item.canonical_path === folder)!;
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId });
  const person = (permissions: readonly string[], audience: ActionCallContext["audience"] = "user"): ActionCallContext => ({ actor_id: "web-user", project_id: projectId, audience, principal: simulatedPrincipal(audience, "web-user"), permissions });
  const everything = ["artifact:read", "artifact:write", "storage:private", "workspace:read"];
  const reader = callerPlugin("workspacereader", "project", { "workspace:read": true });
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, workspacesFor: async id => run({ homeDirectory: home }, item => item.listWorkspaceDirectory(id)), pluginFixtures: { project: [reader.definition] } });
  // The Host holds the Home, so its folders are read through the catalog runner it hands back, as the web server does.
  const run = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  const bare = new MolisWorkLocalHost({ homeDirectory: join(root, "bare"), completeText: null, membersWithoutCatalog: "every shipped plugin" });
  const bareReference = molisWorkHostProjectReference({ databasePath: join(root, "bare-project.sqlite"), projectId: "project-bare" });
  try {
    await initializeBoard(host, reference, { actor_id: "web-user", idempotency_key: "init" });
    const client = host.actionClient(reference);
    const text = { workspace_id: workspace.workspace_id, path: ["chart.png"] };

    // The whole file is for the preview of a plugin the Host runs: the person, the Agent, workflows and MCP clients are refused, even holding the permission.
    for (const audience of ["user", "agent", "workflow", "mcp"] as const) {
      await assert.rejects(client.invoke(person(["workspace:read"], audience), readFile, { ...text, kind: "bytes" }), { code: "actions.forbidden" }, audience);
      assert.equal((await client.invoke(person(["workspace:read"], audience), readFile, { ...text, kind: "text" }) as { outcome: string }).outcome, "binary", audience);
    }
    // A call as the plugin audience without the caller the Host issued (a generated plugin used to be one) is refused at the gateway, whatever it reads.
    for (const kind of ["bytes", "text"] as const) {
      await assert.rejects(client.invoke(person(["workspace:read"], "plugin"), readFile, { ...text, kind }), { code: "host.plugin_caller_invalid" }, `plugin, ${kind}`);
    }
    // A plugin the Host runs, holding the read permission, calls with its issued caller: it reads the text, and the whole file is its to preview.
    await host.withProject(reference, () => undefined);
    const probe = registerProbe(host.actionRegistry(reference), "project");
    await startProjectPlugins(host, reference);
    const asPlugin = callAs(await issuedCaller(probe, reader, projectId), ["workspace:read"]);
    assert.equal((await client.invoke(asPlugin, readFile, { ...text, kind: "text" }) as { outcome: string }).outcome, "binary", "plugin, issued, text");
    assert.equal((await client.invoke(asPlugin, readFile, { ...text, kind: "bytes" }) as { outcome: string }).outcome, "bytes", "plugin, issued, bytes");

    // No second id is registered for the same read. The repository read is the Git plugin's own `git.inspect` since batch 109-2: the Host
    // keeps no `projects.workspace.git.*` read of its own beside it.
    const registered = host.status().capabilities.map(row => row.capability_id);
    assert.deepEqual(registered.filter(id => /^projects\.workspace\.(file|files|git)\./u.test(id) && /read|inspect/u.test(id)).sort(), [readFile.capability_id]);

    // What reads the folder declares the permission for it; the ones that do not, do not. Since batch 109-2 the repository is read by the
    // plugin itself, through the platform's executor (`services.vcs`), so its reading actions name no other action as their dependency.
    const reading = [gitActions.state, gitActions.selectDiff, gitActions.summary, gitActions.prSupport, gitActions.conflict];
    // Its own read (`git.inspect`), the index reconciliation and the writer actions (moved in from the Host) read the folder too.
    const alsoReading = [gitActions.inspect, gitActions.reconcileIndex, gitActions.writersList, gitActions.writersPrepare, gitActions.integrationRead,
      gitActions.integrationPrepare, gitActions.integrationResults];
    const others = GIT_ACTIONS.filter(definition => ![...reading, ...alsoReading].includes(definition as never));
    for (const definition of [...reading, ...alsoReading]) {
      assert.equal(definition.action.required_actions, undefined, definition.capability_id);
      assert.ok(definition.action.permissions.includes("workspace:read"), definition.capability_id);
    }
    for (const definition of others) {
      assert.equal(definition.action.required_actions, undefined, definition.capability_id);
      assert.ok(!definition.action.permissions.includes("workspace:read"), definition.capability_id);
    }
    // The side panel's folder source is the platform's: it reads through the same action and asks the same permission.
    const sideSource = Object.values(materialsFileSource);
    for (const definition of sideSource) {
      assert.ok(definition.action.required_actions?.some(item => item.capability_id === readFile.capability_id && item.version === readFile.version), definition.capability_id);
      assert.ok(definition.action.permissions.includes("workspace:read"), definition.capability_id);
    }
    // The plugin that calls the file read lists it; the repository read is the Git plugin's own action, not one it consumes. Both hold the permission.
    assert.ok(codingManifest.capabilities.consumes.includes(readFile.capability_id), `${codingManifest.plugin_uuid} consumes ${readFile.capability_id}`);
    assert.ok(!gitManifest.capabilities.consumes.includes(readGit.capability_id), `${gitManifest.plugin_uuid} provides ${readGit.capability_id} itself`);
    assert.ok(gitManifest.actions?.some(action => action.capability_id === readGit.capability_id), `${gitManifest.plugin_uuid} declares ${readGit.capability_id}`);
    for (const manifest of [gitManifest, codingManifest]) {
      assert.ok(manifest.permissions.some(item => item.permission === "workspace:read"), `${manifest.plugin_uuid} holds workspace:read`);
    }

    // A caller without the permission neither sees nor runs them; with it they are available.
    const directory = await client.discover(person(everything));
    for (const definition of [...reading, ...sideSource]) assert.equal(directory.find(row => row.capability_id === definition.capability_id)?.availability.available, true, definition.capability_id);
    const without = await client.discover(person(everything.filter(permission => permission !== "workspace:read")));
    for (const definition of [...reading, ...sideSource]) assert.equal(without.some(row => row.capability_id === definition.capability_id), false, definition.capability_id);
    await assert.rejects(client.invoke(person(everything.filter(permission => permission !== "workspace:read")), gitActions.summary, {}), { code: "actions.forbidden" });

    // The plugin's own client is never the way around it: the dependents answer the person who holds the permission, with their own text.
    const status = await client.invoke(person(everything), gitActions.summary, {}) as { summary: { branch: string } | null };
    assert.equal(status.summary?.branch, "main");

    // Without the project catalog the read is registered but has no directories to read from: the dependents pass on its answer.
    await initializeBoard(bare, bareReference, { actor_id: "web-user", idempotency_key: "init" });
    const bareDirectory = await bare.actionClient(bareReference).discover({ ...person(everything), project_id: "project-bare" });
    for (const definition of reading) {
      const row = bareDirectory.find(item => item.capability_id === definition.capability_id);
      assert.deepEqual(row?.availability.available, false, definition.capability_id);
      assert.equal((row?.availability as { code?: string } | undefined)?.code, "actions.service_unavailable", definition.capability_id);
    }
  } finally {
    await host.close(); await bare.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("Git and Coding read the linked folder through the one action in a real Host, the whole file included", { timeout: 120_000 }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "workspace-read-http-")));
  const token = "workspace-read-control-token-0123456789abcdef";
  const server = createMolisWorkWebServer({ homeDirectory: root, controlToken: token });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const request = async (url: string, method = "GET", body?: unknown) => {
    const response = await fetch(origin + url, { method, headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-control-token": token },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as Reply };
  };
  try {
    const created = await request("/api/settings/projects", "POST", { display_name: "读取同一个动作", user_confirmed: true });
    assert.equal(created.status, 201);
    const id = created.body.project.project_id as string;
    for (const pluginId of ["coding", "git"]) assert.equal((await request(`/api/settings/projects/${id}/plugins`, "POST", { plugin_id: pluginId, expected_revision: await projectPluginRevisionAt(origin, id) })).status, 200);
    const directory = path.join(root, "repository"); await mkdir(join(directory, "src"), { recursive: true });
    await writeFile(join(directory, "note.txt"), "中文🙂\nfirst\n");
    await writeFile(join(directory, "chart.png"), PNG);
    await writeFile(join(directory, "src", "streaks.ts"), "export function currentStreak(days: number) { return days; }\n");
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: directory });
    // The folder is the project's output, set in its settings as the person does: the side panel and Git show the output (SSC-17).
    const workspace = (await setProjectOutputFolder(directoriesWebOf(request), id, directory)).workspace_id;
    const plugin = (name: string, suffix: string) => `/projects/${id}/api/plugins/${builtinPluginUuid(name)}${suffix}`;

    // The side panel lists the project's folders and previews a picture whole: the platform's materials service, not a plugin, reads it.
    const sources = (await request(`/projects/${id}/api/side/files/sources`)).body.sources as Array<{ id: string; plugin_id: string; kinds: Array<{ kind: string }> }>;
    const source = sources.find(item => item.kinds.some(kind => kind.kind === WORKSPACE_FILE_KIND));
    assert.ok(source, JSON.stringify(sources));
    const entryReply = await request(`/projects/${id}/api/side/files/entries?source=${encodeURIComponent(source.id)}`);
    assert.equal(entryReply.status, 200, JSON.stringify(entryReply.body));
    const entries = entryReply.body.page.entries as Array<{ title: string; subject: { id: string } }>;
    assert.deepEqual(entries.map(entry => entry.title).sort(), ["chart.png", "note.txt", "streaks.ts"]);
    const picture = entries.find(entry => entry.title === "chart.png")!;
    const preview = await request(`/projects/${id}/api/side/files/content?source=${encodeURIComponent(source.id)}&kind=${WORKSPACE_FILE_KIND}&id=${encodeURIComponent(picture.subject.id)}`);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.content.encoding, "base64"); assert.equal(preview.body.content.media_type, "image/png");
    assert.deepEqual(Buffer.from(preview.body.content.data, "base64"), PNG);
    const text = entries.find(entry => entry.title === "note.txt")!;
    const textPreview = await request(`/projects/${id}/api/side/files/content?source=${encodeURIComponent(source.id)}&kind=${WORKSPACE_FILE_KIND}&id=${encodeURIComponent(text.subject.id)}`);
    assert.equal(textPreview.body.content.data, "中文🙂\nfirst\n");

    // Git, through its own route.
    const gitState = await request(plugin("git", "/state"));
    assert.equal(gitState.status, 200, JSON.stringify(gitState.body)); assert.equal(gitState.body.view.phase, "ready");

    // Coding: the files and definitions a person can name with @ come from the same action.
    const session = await request(plugin("coding", "/sessions"), "POST", { title: "读文件" });
    assert.equal(session.status, 200, JSON.stringify(session.body));
    const sessionId = session.body.session.session_id as string;
    const index = await request(plugin("coding", `/sessions/${sessionId}/files?workspace_id=${workspace}`));
    assert.equal(index.status, 200, JSON.stringify(index.body));
    assert.deepEqual(index.body.files, ["chart.png", "note.txt", "src/", "src/streaks.ts"]);
    const symbols = await request(plugin("coding", `/sessions/${sessionId}/symbols?workspace_id=${workspace}&path=src/streaks.ts`));
    assert.equal(symbols.status, 200, JSON.stringify(symbols.body));
    assert.deepEqual(symbols.body.symbols.map((symbol: { name: string }) => symbol.name), ["currentStreak"]);
    const other = await request(plugin("coding", `/sessions/${sessionId}/files?workspace_id=another-folder`));
    assert.equal(other.status, 400, "a folder the project did not link is never read");
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test("a Home that installed Git and Coding before the read permission existed follows the new Manifest and holds it, without asking", () => {
  for (const manifest of [gitManifest, codingManifest] as readonly PluginManifest[]) {
    // The Manifest as the Home last saw it: no read permission, no read dependency on any action, no read id consumed, and no
    // subscription to the Host's workspace broadcast, which needs that permission (BL-379).
    const before: PluginManifest = { ...manifest, permissions: manifest.permissions.filter(item => item.permission !== "workspace:read"),
      ...(manifest.events ? { events: { ...manifest.events, subscribes: manifest.events.subscribes.filter(item => item.event_type_id !== HOST_WORKSPACE_CHANGED_EVENT) } } : {}),
      actions: (manifest.actions ?? []).map(({ action, ...rest }) => {
        const { required_actions: _required, ...kept } = action;
        return { ...rest, action: { ...kept, permissions: action.permissions.filter(permission => permission !== "workspace:read") } };
      }),
      capabilities: { ...manifest.capabilities, consumes: manifest.capabilities.consumes.filter(id => id !== readFile.capability_id && id !== readGit.capability_id) } };
    // The Home outlives the process: the same records, read by the next start of the Host.
    const records = new MemoryPluginRuntimeRepository();
    // Coding declares presentations (batch 15); a real Host checks them against its action directory, which is not what this test is about.
    const assertPresentation = () => undefined;
    const installed = new PluginRuntime(records, undefined, { hostIds: ISOLATED_HOST_IDS, assertPresentation }).install({ trust: { level: "host" }, definition: { manifest: before, start: async () => ({ kind: "app" }) } as PluginDefinition, deployment: "local" }).install;
    assert.ok(!installed.grants.includes("workspace:read"), manifest.plugin_uuid);
    const followed = new PluginRuntime(records, undefined, { hostIds: ISOLATED_HOST_IDS, assertPresentation }).install({ definition: { manifest, start: async () => ({ kind: "app" }) } as PluginDefinition, deployment: "local", trust: { level: "host" } }).install;
    assert.equal(followed.install_id, installed.install_id, "the same installation, so its private data stays attached");
    assert.ok(followed.grants.includes("workspace:read"), manifest.plugin_uuid);
    for (const permission of installed.grants) assert.ok(followed.grants.includes(permission), `${manifest.plugin_uuid} keeps ${permission}`);
  }
});
