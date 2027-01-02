import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ARTIFACT_ACTIONS, ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { MemoryPluginRuntimeRepository, PluginRuntime, SqlitePluginPrivateStorage } from "@molis-ai/molis-work-plugin-runtime";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { gitActions, gitManifest, GIT_ACTIONS } from "@molis-ai/molis-work-plugin-git";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { workspaceFileSubjectId, workspaceFolderRevision, workspaceReadActions, WORKSPACE_FILE_SUBJECT_KIND, WORKSPACE_FOLDER_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { materialOriginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { materialsActions, materialsFileSource, type MaterialsCaptureResult, type MaterialsReadResult } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { ActionError, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, type PermissionCheckRequest } from "@molis-ai/molis-work-contracts/platform/permissions";
import { HOST_WORKSPACE_CHANGED_EVENT, type PluginDefinition, type PluginManifest, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { DEMO_PROJECT_ID, HOST_PROVIDER_ID, LocalProjectDatabase, PluginHostExecutor, molisWorkHostProjectReference, recordInstallConsent, seedDemoBoard, HOST_CODE_OWNERS, workspaceRefFor } from "@molis-ai/molis-work-app-local-host/testing";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { directoriesWebOf, setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { callAs, callerPlugin, issuedCaller, registerProbe, startProjectPlugins } from "./fixtures/plugin-callers.js";
import { PENDING, within } from "./fixtures/stopped-calls.js";
import { initializeBoard } from "./fixtures/goals-board.js";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";

import { simulatedPrincipal } from "./fixtures/principals.js";
import { agreeToTheirOwn } from "./fixtures/runtime-grants.js";
import { listedPackage, ownersOf } from "./fixtures/isolated-host.js";
/** The parts of the routes' JSON answers this test reads; a key a route does not send fails the assertion that reads it. */
interface Reply {
  project: { project_id: string }; workspaces: Array<{ workspace_id: string }>; sources: Array<{ id: string; plugin_id: string; kinds: Array<{ kind: string }> }>;
  page: { entries: Array<{ title: string; subject: { id: string } }> }; content: { encoding: string; media_type: string; data: string };
  result: { text: string; outcome: string }; view: { phase: string }; session: { session_id: string }; entries: Array<{ path: string; kind: string }>;
  ref: { subject: { kind: string; id: string }; pin: { mode: string; read_revision: string } };
}

const readFile = workspaceReadActions.file, readGit = gitActions.inspect;
const WORKSPACE_FILE_KIND = materialsFileSource.entries.action.file_source!.kinds[0]!.kind;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

test("PW-6 PW-4 a Runtime plugin reaches another provider's action as the Host's permission service decides: as the plugin audience, with its own grants, that exact action", async () => {
  const home = mkdtempSync(join(tmpdir(), "workspace-read-executor-")), file = join(home, "board.sqlite");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  // The Host's permission service, as the kernel asks it (batch 113 P 0a): a plugin's own provider is its own; another provider's action in
  // the space passes as the scope default lets a read through (PW-6), unless the person denied this plugin that action (PW-4).
  const denied = new Map<string, Set<string>>();
  const service = new ActionService(undefined, { pluginPermits: (context, definition, provider) => context.principal?.kind === "plugin"
    && (provider.plugin_id === context.principal.plugin_uuid || !denied.get(context.principal.plugin_uuid)?.has(definition.capability_id)) });
  const deny = (name: string, ...capabilities: string[]) => denied.set(testPluginUuid(`com.example.${name}`), new Set(capabilities));
  const seen: ActionCallContext[] = [];
  const reads = { host: 0, other: 0 };
  service.registerProvider({ provider: { provider_id: HOST_PROVIDER_ID, title: "Molis Work", kind: "system" }, definitions: [readFile],
    handlers: [{ ...readFile, handle: context => { reads.host++; seen.push(context); return { outcome: "directory", entries: [], truncated: false }; } }] });
  // Another plugin's action, offered to plugins too (an agent action reaches the plugin audience).
  const other: ActionDefinition = { capability_id: "other.read", operation: "query", action: { title: "Other", description: "Another plugin's read", kind: "query", effect: "read", scope: "project",
    audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" } } };
  service.registerProvider({ provider: { provider_id: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb", title: "Other", kind: "plugin", project_id: DEMO_PROJECT_ID }, definitions: [other],
    handlers: [{ ...other, handle: () => { reads.other++; return {}; } }] });
  const actions = { registry: service, client: service, project_id: DEMO_PROJECT_ID };
  const artifacts = new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: id => store.eventCursor(id) }), processItems = new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: id => store.eventCursor(id) });
  const privateStorage = new SqlitePluginPrivateStorage(store.db);
  const runtime = new PluginRuntime(undefined, new PluginHostExecutor({ actions, project_id: DEMO_PROJECT_ID, actor_id: "owner", artifacts, processItems,
    ui: new UiHost(), privateStorageFor: (context, manifest) => privateStorage.forPlugin(context, manifest) }), { owners: HOST_CODE_OWNERS, actions });
  const contexts = new Map<string, PluginStartContext>();
  const pluginFor = (name: string, ownAction = true): PluginDefinition => {
    const own: ActionDefinition = { capability_id: `${name}.list`, operation: "query", action: { title: name, description: "Lists through the workspace read", kind: "query", effect: "read", scope: "project",
      audiences: ["user"], permissions: ["workspace:read"], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" },
      required_actions: [{ capability_id: readFile.capability_id }] } };
    return { manifest: { plugin_uuid: testPluginUuid(`com.example.${name}`), name,
        publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
        permissions: [{ permission: "workspace:read", reason: "Reads the linked folder" }], capabilities: { provides: [] },
        artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: ownAction ? [own] : [], routes: [] },
      async start(context) { contexts.set(name, context); return { actions: ownAction ? [{ ...own, handle: () => ({}) }] : [], routes: [] }; } };
  };
  try {
    const start = async (name: string, grants: string[], ownAction = true) => {
      const installed = runtime.install({ definition: pluginFor(name, ownAction), deployment: "local", grants }).install;
      await runtime.start(installed.install_id);
      return installed;
    };
    const reader = await start("reader", ["workspace:read"]);
    await start("denied", ["workspace:read"]);
    deny("denied", readFile.capability_id, other.capability_id);
    const query = { workspace_id: "w", path: [], kind: "bytes" as const };

    // The Host's read, including the whole-file mode, as the plugin audience with exactly the plugin's grants and as the plugin itself.
    const client = contexts.get("reader")!.services!.actions!;
    assert.deepEqual(await client.invoke(readFile, query), { outcome: "directory", entries: [], truncated: false });
    assert.equal(reads.host, 1);
    const call = seen[0]!;
    assert.equal(call.audience, "plugin");
    assert.deepEqual(call.principal, { kind: "plugin", plugin_uuid: "f61be499-3519-4039-87ad-6dd8d939272b" });
    assert.equal(call.host_plugin?.plugin_id, "f61be499-3519-4039-87ad-6dd8d939272b");
    assert.equal(call.plugin_install_id, reader.install_id);
    assert.deepEqual(call.permissions, ["workspace:read"]);
    assert.equal(call.allowed_actions, undefined, "the call names no list: each call, nested ones included, is the permission service's to decide");
    // The input schema is the action's own: a mode it does not have is refused before the handler runs.
    await assert.rejects(client.invoke(readFile, { ...query, kind: "everything" as never }), { code: "actions.input_invalid" });
    // W1-b: a field it does not declare is dropped before the handler, so the call is the plain one and reaches the read once more.
    assert.deepEqual(await client.invoke(readFile, { ...query, extra: true } as never), { outcome: "directory", entries: [], truncated: false });
    assert.equal(seen.at(-1)!.plugin_install_id, reader.install_id);
    assert.equal(reads.host, 2);
    // What the plugin sees of the directory is its own actions, and the dependency of its action is satisfied.
    const own = await client.discover();
    assert.deepEqual(own.map(view => view.capability_id), ["reader.list"]);
    assert.equal(own[0]!.availability.available, true);
    // Another plugin's read in the same space passes too, by the scope default (PW-6), pinned to the one provider the project's directory has.
    assert.deepEqual(await client.invoke(other, {}), {});
    assert.equal(reads.other, 1);

    // PW-4: the person denied this plugin both reads, so neither runs.
    const refused = contexts.get("denied")!.services!.actions!;
    await assert.rejects(refused.invoke(other, {}), { code: "actions.plugin_permission" });
    await assert.rejects(refused.invoke(readFile, query), { code: "actions.plugin_permission" });
    assert.equal(reads.other, 1);
    assert.equal(reads.host, 2);

    // A stopped instance holds nothing: outside every call (BL-411) the refusal throws nothing, and the call never answers.
    await runtime.stop(reader.install_id);
    assert.equal(await within(client.invoke(readFile, query)), PENDING);
    assert.equal(reads.host, 2);

    // The client does not depend on having an action of one's own: a plugin with none reaches the Host's read as itself and sees no
    // action in its directory.
    await start("viewer", ["workspace:read"], false);
    const viewer = contexts.get("viewer")!.services!.actions!;
    assert.deepEqual(await viewer.invoke(readFile, query), { outcome: "directory", entries: [], truncated: false });
    assert.equal(reads.host, 3);
    assert.equal(seen.at(-1)!.host_plugin?.plugin_id, "30175d99-65d9-43ac-8973-697da7b338fb");
    assert.deepEqual(await viewer.discover(), []);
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
  catalog.changeDirectories({ project_id: projectId, actor_id: "web-user", change: { kind: "set_default", target: { workspace_path: folder } },
    expected_revision: catalog.projectDirectories(projectId).revision });
  for (const plugin_id of ["goals", "git"].map(builtinPluginUuid)) catalog.addProjectPlugin({ project_id: projectId, plugin_id, actor_id: "web-user" });
  catalog.close();
  const workspace = (await withMolisWorkProjectCatalog({ homeDirectory: home }, item => item.listWorkspaceDirectory(projectId))).find(item => item.canonical_path === folder)!;
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId });
  const person = (permissions: readonly string[], audience: ActionCallContext["audience"] = "user"): ActionCallContext => ({ actor_id: "web-user", project_id: projectId, audience, principal: simulatedPrincipal(audience, "web-user"), permissions });
  const everything = ["artifact:read", "artifact:write", "storage:private", "workspace:read", "vcs:run"];
  const reader = callerPlugin("workspacereader", { "workspace:read": true });
  let run: typeof withMolisWorkProjectCatalog = withMolisWorkProjectCatalog;
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, workspacesFor: async id => run({ homeDirectory: home }, item => item.listWorkspaceDirectory(id)), pluginFixtures: { project: [reader.definition] } });
  // The Host holds the Home, so its folders are read through the catalog runner it hands back, as the web server does.
  run = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  const bare = new MolisWorkLocalHost({ homeDirectory: join(root, "bare"), completeText: null, membersWithoutCatalog: "every shipped plugin" });
  const bareReference = molisWorkHostProjectReference({ databasePath: join(root, "bare-project.sqlite"), projectId: "project-bare" });
  try {
    // The person turned Git on in the project, as its plugin switch records it (batch 113 P3): Git runs commands, which pass only on the stored
    // allow that switch writes. The catalog was written directly above; this is that press.
    await recordInstallConsent(host.permissions!.service, gitManifest, projectId, { principal: { kind: "human", entry: "workbench" }, project_id: projectId });
    await agreeToTheirOwn(host.permissions!.service, [reader.definition], projectId);
    await host.permissions!.service.recordGrant(
      { principal: { kind: "human", entry: "workbench" }, project_id: projectId },
      { scope: { kind: "partition", partitionId: projectId }, subjectKey: "mcp_client:web-user", capability: capability.clientUse, origin: "explicit_grant" },
    );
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
    const reading = [gitActions.state, gitActions.selectDiff, gitActions.summary, gitActions.conflict, gitActions.directoryList];
    // Its own read (`git.inspect`), checking an uncertain operation and the writer actions (moved in from the Host) read the folder too.
    const alsoReading = [gitActions.inspect, gitActions.reconcileIndex, gitActions.reconcileOperation, gitActions.writersList, gitActions.writersRemove, gitActions.writersPrepare, gitActions.integrationRead,
      gitActions.integrationPrepare,
      // Which repository a folder's pull requests are in is read from its remotes; they take an account as well.
      gitActions.pullsList, gitActions.pullsHere, gitActions.pullsRead, gitActions.pullsDiscussion, gitActions.pullsFile, gitActions.pullsAsk, gitActions.pullsSends, gitActions.pullsFix, gitActions.pullsFixes,
      // Whether a note on one of those pull requests was not acted on yet asks which repository it is, too.
      gitActions.notesReview, gitActions.notesOpen, gitActions.notesCheck, gitActions.notesWake, gitActions.notesFind, gitActions.notesLook,
      // Whether a branch told as not pushed is on its remote by now.
      gitActions.pushesFollow,
      // Who a commit here will be by is read from the repository's configuration.
      gitActions.signingRead, gitActions.signingSet];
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
      assert.ok(definition.action.required_actions?.some(item => item.capability_id === readFile.capability_id), definition.capability_id);
      assert.ok(definition.action.permissions.includes("workspace:read"), definition.capability_id);
    }
    // The repository read is the Git plugin's own action; Coding calls the file read. Both hold the permission.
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

    // Without the project catalog the read is registered but has no directories to read from. An action that names it as a dependency passes on
    // its answer; what Git's page reads names none, so as not to be asked at every step, and is refused with the same answer as it is called.
    // Git turned on there by the person too, so what is left to say is only that the read has no directories.
    await recordInstallConsent(bare.permissions!.service, gitManifest, "project-bare", { principal: { kind: "human", entry: "workbench" }, project_id: "project-bare" });
    await initializeBoard(bare, bareReference, { actor_id: "web-user", idempotency_key: "init" });
    const bareDirectory = await bare.actionClient(bareReference).discover({ ...person(everything), project_id: "project-bare" });
    const inspect = bareDirectory.find(item => item.capability_id === gitActions.inspect.capability_id)?.availability;
    assert.deepEqual([inspect?.available, (inspect as { code?: string } | undefined)?.code], [false, "actions.service_unavailable"]);
    const inputs = { [gitActions.selectDiff.capability_id]: { workspace_id: "workspace-bare", path: ["note.txt"], side: "worktree" }, [gitActions.conflict.capability_id]: { path: "note.txt" }, [gitActions.directoryList.capability_id]: { limit: 5 },
      [gitActions.prepareIndex.capability_id]: { workspace_id: "workspace-bare", action: "stage", operation_id: "stage-bare" },
      [gitActions.prepareOperation.capability_id]: { workspace_id: "workspace-bare", operation_id: "merge-abort-bare", revision: "none", operation: { action: "merge-abort" } },
      [gitActions.prepareRemoteOperation.capability_id]: { workspace_id: "workspace-bare", operation_id: "pull-bare", revision: "none", operation: { action: "pull" } } };
    // What it prepares for approval names none either, for the same reason.
    for (const definition of [...reading, gitActions.prepareIndex, gitActions.prepareOperation, gitActions.prepareRemoteOperation]) {
      await assert.rejects(bare.actionClient(bareReference).invoke({ ...person(everything), project_id: "project-bare" }, definition as ActionDefinition<unknown, unknown>, inputs[definition.capability_id] ?? {}),
        { code: "actions.service_unavailable" }, definition.capability_id);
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
    for (const pluginId of ["coding", "git"].map(builtinPluginUuid)) assert.equal((await request(`/api/settings/projects/${id}/plugins`, "POST", { plugin_id: pluginId, expected_revision: await projectPluginRevisionAt(origin, id) })).status, 200);
    const directory = path.join(root, "repository"); await mkdir(join(directory, "src"), { recursive: true });
    await writeFile(join(directory, "note.txt"), "中文🙂\nfirst\n");
    await writeFile(join(directory, "chart.png"), PNG);
    await writeFile(join(directory, "src", "streaks.ts"), "export function currentStreak(days: number) { return days; }\n");
    await writeFile(join(root, "language-servers.json"), JSON.stringify({ servers: [{ extensions: [".ts"], command: join(root, "missing-language-server") }] }));
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: directory });
    // The folder is the project's output, set in its settings as the person does: the side panel and Git show the output (SSC-17).
    const workspace = (await setProjectDefaultFolder(directoriesWebOf(request), id, directory)).workspace_id;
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

    // Coding can read the file. With no installed server its definitions are unavailable.
    const session = await request(plugin("coding", "/sessions"), "POST", { title: "读文件" });
    assert.equal(session.status, 200, JSON.stringify(session.body));
    const sessionId = session.body.session.session_id as string;
    const index = await request(plugin("coding", `/sessions/${sessionId}/files?workspace_id=${workspace}`));
    assert.equal(index.status, 200, JSON.stringify(index.body));
    assert.deepEqual(index.body.entries, [{ path: "chart.png", kind: "file" }, { path: "note.txt", kind: "file" }, { path: "src", kind: "folder" }, { path: "src/streaks.ts", kind: "file" }]);
    const symbols = await request(plugin("coding", `/sessions/${sessionId}/symbols?workspace_id=${workspace}&path=src/streaks.ts`));
    assert.equal(symbols.status, 200, JSON.stringify(symbols.body));
    assert.deepEqual(symbols.body, { outcome: "no-service" });
    const other = await request(plugin("coding", `/sessions/${sessionId}/files?workspace_id=another-folder`));
    assert.equal(other.status, 400, "a folder the project did not link is never read");
    // 62-4B-1a: an entry chosen with @ is taken by its exact reference, read through the same action: a file at the sha256 of its text, a folder
    // at the sha256 of its listing, what the materials service reads it at.
    const pick = (entry: string, kind: string, folder = workspace) => request(plugin("coding", `/sessions/${sessionId}/pick?workspace_id=${encodeURIComponent(folder)}&path=${encodeURIComponent(entry)}&kind=${kind}`));
    const file = await pick("src/streaks.ts", "file");
    assert.equal(file.status, 200, JSON.stringify(file.body));
    assert.deepEqual(file.body.ref, { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(workspace, ["src", "streaks.ts"]) },
      pin: { mode: "current", read_revision: createHash("sha256").update("export function currentStreak(days: number) { return days; }\n").digest("hex") } });
    const folder = await pick("src", "folder");
    assert.equal(folder.status, 200, JSON.stringify(folder.body));
    const listing = await workspaceFolderRevision([{ name: "streaks.ts", kind: "file" }]);
    assert.deepEqual(folder.body.ref, { subject: { kind: WORKSPACE_FOLDER_SUBJECT_KIND, id: workspaceFileSubjectId(workspace, ["src"]) }, pin: { mode: "current", read_revision: listing } });
    // Not text, gone, not a folder, not a kind the picker offers, or in a folder the project did not link: refused, nothing taken.
    for (const [entry, kind, folder] of [["chart.png", "file"], ["gone.txt", "file"], ["note.txt", "folder"], ["src", "symbol"], ["note.txt", "file", "another-folder"]]) {
      const refused = await pick(entry!, kind!, folder);
      assert.ok(refused.status >= 400 && refused.status < 500 && !refused.body.ref, `${entry} as a ${kind} is not taken: ${refused.status}`);
    }
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test("a Home that installed Git and Coding before the read permission existed moves onto the new release's package and holds it, without asking", () => {
  for (const manifest of [gitManifest, codingManifest] as readonly PluginManifest[]) {
    // The Manifest as the Home last saw it: no read permission, not on a background job either, no read dependency on any action, no read id
    // consumed, and no subscription to the Host's workspace broadcast, which needs that permission (BL-379).
    const before: PluginManifest = { ...manifest, permissions: manifest.permissions.filter(item => item.permission !== "workspace:read"),
      ...(manifest.events ? { events: { ...manifest.events, subscribes: manifest.events.subscribes.filter(item => item.event_type_id !== HOST_WORKSPACE_CHANGED_EVENT) } } : {}),
      ...(manifest.background ? { background: { ...manifest.background, jobs: manifest.background.jobs.map(job => ({ ...job, permissions: job.permissions.filter(permission => permission !== "workspace:read") })) } } : {}),
      actions: (manifest.actions ?? []).map(({ action, ...rest }) => {
        const { required_actions: _required, ...kept } = action;
        return { ...rest, action: { ...kept, permissions: action.permissions.filter(permission => permission !== "workspace:read") } };
      }) };
    // The Home outlives the process: the same records, read by the next start of the Host.
    const records = new MemoryPluginRuntimeRepository();
    // Coding declares presentations (batch 15); a real Host checks them against its action directory, which is not what this test is about.
    const assertPresentation = () => undefined;
    // Two releases, each listing its own package of the plugin; each launch reconciles the Home with its release (129-6 ②).
    const older = listedPackage({ manifest: before, start: async () => ({}) } as PluginDefinition, "a".repeat(64));
    const newer = listedPackage({ manifest, start: async () => ({}) } as PluginDefinition, "b".repeat(64));
    const installed = new PluginRuntime(records, undefined, { owners: ownersOf([older]), assertPresentation }).installPreinstalled(older).install;
    assert.ok(!installed.grants.includes("workspace:read"), manifest.plugin_uuid);
    const followed = new PluginRuntime(records, undefined, { owners: ownersOf([newer]), assertPresentation }).installPreinstalled(newer).install;
    assert.equal(followed.install_id, installed.install_id, "the same installation, so its private data stays attached");
    assert.ok(followed.grants.includes("workspace:read"), manifest.plugin_uuid);
    for (const permission of installed.grants) assert.ok(followed.grants.includes(permission), `${manifest.plugin_uuid} keeps ${permission}`);
  }
});

test("S-workspace-credential-read C-03: non-direct-human workspace file reads, directory listings, window reads, origin checks, and project references refuse credential paths via UPS resourcePath while direct human reads succeed", { timeout: 60_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "workspace-read-c03-")));
  const home = join(root, "home"), folder = join(root, "repository");
  await mkdir(home, { recursive: true });
  await mkdir(join(folder, ".ssh"), { recursive: true });
  const envSecret = "API_SECRET=super-secret-env-value\n";
  const rsaSecret = "synthetic-openssh-key-fixture-body\n";
  const netrcSecret = "machine api.example.com login alice password super-secret\n";
  const gitCredsSecret = "https://alice:super-secret@github.com\n";
  const largeEnvSecret = `PROD_SECRET=${"S".repeat(256 * 1024 + 256)}\n`;
  const largePublicText = `PUBLIC_TEXT=${"P".repeat(256 * 1024 + 256)}\n`;
  await writeFile(join(folder, ".env"), envSecret);
  await writeFile(join(folder, ".env.local"), "LOCAL_TOKEN=local-secret\n");
  await writeFile(join(folder, ".env.example"), "API_SECRET=replace-me\n");
  await writeFile(join(folder, ".env.production"), largeEnvSecret);
  await writeFile(join(folder, ".ssh", "id_rsa"), rsaSecret);
  await writeFile(join(folder, "signing.key"), rsaSecret);
  await writeFile(join(folder, ".netrc"), netrcSecret);
  await writeFile(join(folder, ".git-credentials"), gitCredsSecret);
  await writeFile(join(folder, "README.md"), "ordinary readme\n");
  await writeFile(join(folder, "large.txt"), largePublicText);

  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const project = await catalog.createProject({ display_name: "c03-workspace-read", actor_id: "web-user" });
  const projectId = project.project_id;
  catalog.changeDirectories({
    project_id: projectId,
    actor_id: "web-user",
    change: { kind: "set_default", target: { workspace_path: folder } },
    expected_revision: catalog.projectDirectories(projectId).revision,
  });
  catalog.close();
  const workspace = (await withMolisWorkProjectCatalog({ homeDirectory: home }, item => item.listWorkspaceDirectory(projectId))).find(item => item.canonical_path === folder)!;
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId });
  const reader = callerPlugin("c03workspacereader", { "workspace:read": true, "artifacts:read": true });
  let run: typeof withMolisWorkProjectCatalog = withMolisWorkProjectCatalog;
  const host = new MolisWorkLocalHost({
    homeDirectory: home,
    completeText: null,
    workspacesFor: async id => run({ homeDirectory: home }, item => item.listWorkspaceDirectory(id)),
    workspaceFor: async id => run({ homeDirectory: home }, item => workspaceRefFor(item, id)),
    pluginFixtures: { project: [reader.definition] },
  });
  run = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  t.after(async () => {
    await host.close();
    await rm(root, { recursive: true, force: true });
  });

  const permissions = host.permissions!.service;
  await agreeToTheirOwn(permissions, [reader.definition], projectId);
  const seenChecks: PermissionCheckRequest[] = [];
  const originalCheck = permissions.check.bind(permissions);
  t.mock.method(permissions, "check", (request: PermissionCheckRequest) => {
    seenChecks.push(request);
    return originalCheck(request);
  });

  const directHuman: ActionCallContext = {
    actor_id: "web-user",
    project_id: projectId,
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: ["workspace:read", "artifacts:read"],
  };
  // Even with explicit UPS grants for the MCP client, C-03 credential floor must still refuse.
  await permissions.recordGrant(directHuman, {
    scope: { kind: "partition", partitionId: projectId },
    subjectKey: "mcp_client:external-client",
    capability: capability.clientUse,
    origin: "explicit_grant",
  });
  await permissions.recordGrant(directHuman, {
    scope: { kind: "partition", partitionId: projectId },
    subjectKey: "mcp_client:external-client",
    capability: capability.dirRead(workspace.workspace_id),
    origin: "explicit_grant",
  });

  await host.withProject(reference, () => undefined);
  const probe = registerProbe(host.actionRegistry(reference), "project");
  await startProjectPlugins(host, reference);
  const asPlugin = callAs(await issuedCaller(probe, reader, projectId), ["workspace:read", "artifacts:read"]);
  const asAssistant: ActionCallContext = {
    actor_id: "agent:assistant",
    project_id: projectId,
    audience: "agent",
    principal: { kind: "assistant" },
    permissions: ["workspace:read", "artifacts:read"],
  };
  const asWorkflow: ActionCallContext = {
    actor_id: "workflow:wf-1",
    project_id: projectId,
    audience: "workflow",
    principal: { kind: "workflow", workflow_id: "wf-1" },
    permissions: ["workspace:read", "artifacts:read"],
  };
  const asMcp: ActionCallContext = {
    actor_id: "mcp:external-client",
    project_id: projectId,
    audience: "mcp",
    principal: { kind: "mcp_client", client_id: "external-client" },
    permissions: ["workspace:read", "artifacts:read"],
  };
  const asDelegatedHuman: ActionCallContext = {
    ...directHuman,
    delegated_by: reader.id,
  };

  const client = host.actionClient(reference);
  const projectReferenceAction = ARTIFACT_ACTIONS.find(action => action.capability_id === "artifacts.references.open")!;
  const isC03Forbidden = (error: unknown): boolean =>
    error instanceof ActionError && error.code === "actions.forbidden" && error.details?.floor === "C-03";

  // 1. Direct human reads of credential files, credential directories, windowed large `.env`, origins, and project references succeed.
  for (const [segments, expectedText] of [
    [[".env"], envSecret],
    [[".ssh", "id_rsa"], rsaSecret],
    [["signing.key"], rsaSecret],
    [[".netrc"], netrcSecret],
    [[".git-credentials"], gitCredsSecret],
  ] as const) {
    const read = await client.invoke(directHuman, readFile, { workspace_id: workspace.workspace_id, path: [...segments], kind: "text" }) as { outcome: string; text?: string };
    assert.deepEqual([read.outcome, read.text], ["text", expectedText], `direct human reads ${segments.join("/")}`);
  }
  const humanSshDir = await client.invoke(directHuman, readFile, { workspace_id: workspace.workspace_id, path: [".ssh"], kind: "directory" }) as { outcome: string; entries: Array<{ name: string }> };
  assert.equal(humanSshDir.outcome, "directory");
  assert.deepEqual(humanSshDir.entries.map(entry => entry.name), ["id_rsa"]);

  const largeEnvRef = { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(workspace.workspace_id, [".env.production"]) }, pin: { mode: "current" as const, read_revision: "size:0" } };
  const humanWindow1 = await client.invoke(directHuman, materialsActions.read, { ref: largeEnvRef, mode: "text" }) as MaterialsReadResult;
  assert.ok(humanWindow1.text?.startsWith("PROD_SECRET="), "direct human window-reads large .env.production");
  assert.ok(humanWindow1.window?.next_cursor, "large .env.production spans multiple windows");
  const humanWindow2 = await client.invoke(directHuman, materialsActions.read, { ref: largeEnvRef, mode: "text", cursor: humanWindow1.window.next_cursor }) as MaterialsReadResult;
  assert.equal(humanWindow2.window?.next_cursor, null);

  const humanRefOpen = await client.invoke(directHuman, projectReferenceAction, { reference: "project://.env" }) as { content_base64: string };
  assert.equal(Buffer.from(humanRefOpen.content_base64, "base64").toString("utf8"), envSecret);

  const envMaterialRef = { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(workspace.workspace_id, [".env"]) }, pin: { mode: "current" as const, read_revision: "size:0" } };
  const humanOrigins = await client.invoke(directHuman, materialOriginActions.read, { items: [{ ref: envMaterialRef }] }) as { items: Array<{ origin: { state: string } | null }> };
  assert.equal(humanOrigins.items[0]?.origin?.state, "changed");

  // 2. Non-direct-human callers (assistant, workflow, MCP client, plugin, delegated human) are C-03 refused on all credential paths.
  const credentialTargets: readonly (readonly string[])[] = [
    [".env"],
    [".env.local"],
    [".env.production"],
    [".ssh", "id_rsa"],
    ["signing.key"],
    [".netrc"],
    [".git-credentials"],
    ["id_ed25519"], // absent file: still C-03 refused so callers get no existence oracle
  ];
  const nonHumans: ReadonlyArray<readonly [string, ActionCallContext]> = [
    ["assistant", asAssistant],
    ["workflow", asWorkflow],
    ["mcp", asMcp],
    ["plugin", asPlugin],
    ["delegated-human", asDelegatedHuman],
  ];
  for (const [label, caller] of nonHumans) {
    for (const segments of credentialTargets) {
      await assert.rejects(
        client.invoke(caller, readFile, { workspace_id: workspace.workspace_id, path: [...segments], kind: "text" }),
        isC03Forbidden,
        `${label} reading ${segments.join("/")} must be C-03 refused`,
      );
    }
    await assert.rejects(
      client.invoke(caller, readFile, { workspace_id: workspace.workspace_id, path: [".ssh"], kind: "directory" }),
      isC03Forbidden,
      `${label} listing .ssh directory must be C-03 refused`,
    );
    // Templates and ordinary files remain readable, and root directory listing continues to work.
    const templateRead = await client.invoke(caller, readFile, { workspace_id: workspace.workspace_id, path: [".env.example"], kind: "text" }) as { outcome: string; text?: string };
    assert.deepEqual([templateRead.outcome, templateRead.text], ["text", "API_SECRET=replace-me\n"], `${label} reads .env.example`);
    const readmeRead = await client.invoke(caller, readFile, { workspace_id: workspace.workspace_id, path: ["README.md"], kind: "text" }) as { outcome: string; text?: string };
    assert.deepEqual([readmeRead.outcome, readmeRead.text], ["text", "ordinary readme\n"], `${label} reads README.md`);
    const rootDir = await client.invoke(caller, readFile, { workspace_id: workspace.workspace_id, path: [], kind: "directory" }) as { outcome: string; entries: Array<{ name: string }> };
    assert.equal(rootDir.outcome, "directory", `${label} lists repo root`);
  }

  // Host-running plugin cannot read credential files as raw bytes either.
  await assert.rejects(
    client.invoke(asPlugin, readFile, { workspace_id: workspace.workspace_id, path: [".env"], kind: "bytes" }),
    isC03Forbidden,
    "plugin bytes read of .env must be C-03 refused",
  );
  await assert.rejects(
    client.invoke(asPlugin, readFile, { workspace_id: workspace.workspace_id, path: [".ssh", "id_rsa"], kind: "bytes" }),
    isC03Forbidden,
    "plugin bytes read of .ssh/id_rsa must be C-03 refused",
  );

  // 3. Windowed `materials.read` passes `resourcePath` to UPS on every window and refuses credential files for non-human callers.
  for (const [label, caller] of [["assistant", asAssistant], ["workflow", asWorkflow], ["mcp", asMcp], ["plugin", asPlugin]] as const) {
    await assert.rejects(
      client.invoke(caller, materialsActions.read, { ref: envMaterialRef, mode: "text" }),
      isC03Forbidden,
      `${label} materials.read on .env must be C-03 refused`,
    );
    await assert.rejects(
      client.invoke(caller, materialsActions.read, { ref: largeEnvRef, mode: "text" }),
      isC03Forbidden,
      `${label} materials.read on large .env.production must be C-03 refused`,
    );
  }
  const largePublicRef = { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(workspace.workspace_id, ["large.txt"]) }, pin: { mode: "current" as const, read_revision: "size:0" } };
  const checksBeforeWindow = seenChecks.length;
  const agentWindow1 = await client.invoke(asAssistant, materialsActions.read, { ref: largePublicRef, mode: "text" }) as MaterialsReadResult;
  assert.ok(agentWindow1.window?.next_cursor, "assistant reads window 1 of large.txt");
  const checksAfterWindow1 = seenChecks.length;
  const agentWindow2 = await client.invoke(asAssistant, materialsActions.read, { ref: largePublicRef, mode: "text", cursor: agentWindow1.window.next_cursor }) as MaterialsReadResult;
  assert.equal(agentWindow2.window?.next_cursor, null, "assistant reads window 2 of large.txt");
  assert.ok(
    seenChecks.slice(checksBeforeWindow, checksAfterWindow1).filter(req => req.resourcePath === join(folder, "large.txt")).length >= 2,
    "initial windowed read passes resolved resourcePath to UPS on both readFile and readWorkspaceWindow",
  );
  assert.ok(
    seenChecks.slice(checksAfterWindow1).some(req => req.resourcePath === join(folder, "large.txt")),
    "cursor-resumed window read passes resolved resourcePath to UPS directly",
  );

  // 4. `materials.origins` (`checkWorkspaceFile`) refuses credential paths for plugins (returning null, leaking neither existence nor hash).
  const pluginOrigins = await client.invoke(asPlugin, materialOriginActions.read, {
    items: [
      { ref: envMaterialRef },
      { ref: { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(workspace.workspace_id, [".ssh", "id_rsa"]) }, pin: { mode: "current" as const, read_revision: "size:0" } } },
    ],
  }) as { items: Array<{ origin: unknown }> };
  assert.deepEqual(pluginOrigins.items, [{ origin: null }, { origin: null }]);

  // 5. `artifacts.references.open` (`readProjectReference`) also refuses credential paths for all non-direct-human callers.
  for (const [label, caller] of [["assistant", asAssistant], ["workflow", asWorkflow], ["mcp", asMcp], ["plugin", asPlugin]] as const) {
    await assert.rejects(
      client.invoke(caller, projectReferenceAction, { reference: "project://.env" }),
      isC03Forbidden,
      `${label} artifacts.references.open on project://.env must be C-03 refused`,
    );
    await assert.rejects(
      client.invoke(caller, projectReferenceAction, { reference: "project://.ssh/id_rsa" }),
      isC03Forbidden,
      `${label} artifacts.references.open on project://.ssh/id_rsa must be C-03 refused`,
    );
  }

  // 6. Verify resolved real paths actually flowed through UPS `check({ resourcePath })`.
  const checkedPaths = new Set(seenChecks.map(req => req.resourcePath).filter((value): value is string => value !== undefined));
  for (const expectedPath of [
    join(folder, ".env"),
    join(folder, ".env.local"),
    join(folder, ".env.production"),
    join(folder, ".ssh"),
    join(folder, ".ssh", "id_rsa"),
    join(folder, "signing.key"),
    join(folder, ".netrc"),
    join(folder, ".git-credentials"),
    join(folder, "id_ed25519"),
  ]) {
    assert.ok(checkedPaths.has(expectedPath), `UPS received resolved resourcePath ${expectedPath}`);
  }

  // 7. P1-26: workspacePathAuthorizer propagates ALL UPS denials (not just C-03): explicit `dir:read` deny,
  // disabled/unauthorized MCP client, and cross-space isolation all refuse ordinary non-credential README.md.
  await permissions.recordGrant(directHuman, {
    scope: { kind: "partition", partitionId: projectId },
    subjectKey: "assistant",
    capability: capability.dirRead(workspace.workspace_id),
    origin: "explicit_grant",
    effect: "deny",
  });
  await assert.rejects(
    client.invoke(asAssistant, readFile, { workspace_id: workspace.workspace_id, path: ["README.md"], kind: "text" }),
    (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden" && error.details?.floor === "explicit_deny",
    "explicit dir:read deny blocks assistant reading ordinary README.md",
  );
  await assert.rejects(
    client.invoke(asAssistant, materialsActions.read, { ref: largePublicRef, mode: "text" }),
    (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden" && error.details?.floor === "explicit_deny",
    "explicit dir:read deny blocks assistant windowed materials.read on ordinary large.txt",
  );
  await assert.rejects(
    client.invoke(asAssistant, projectReferenceAction, { reference: "project://README.md" }),
    (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden" && error.details?.floor === "explicit_deny",
    "explicit dir:read deny blocks assistant artifacts.references.open on ordinary README.md",
  );

  // An external MCP client without `client:use` is denied by UPS (`C-09`), not silently allowed through.
  const disabledMcp: ActionCallContext = {
    actor_id: "mcp:unapproved-client",
    project_id: projectId,
    audience: "mcp",
    principal: { kind: "mcp_client", client_id: "unapproved-client" },
    permissions: ["workspace:read", "artifacts:read"],
  };
  await assert.rejects(
    client.invoke(disabledMcp, readFile, { workspace_id: workspace.workspace_id, path: ["README.md"], kind: "text" }),
    (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden" && error.details?.floor === "C-09",
    "disabled external MCP client is refused by UPS C-09 on ordinary README.md",
  );

  // 8. A snapshot the person took of a credential file is read back by them alone, also once its folder has left the project. The second
  // folder is itself on the list (`~/.ssh`), which neither the path inside it nor the snapshot's own text shows.
  const linked = join(root, ".ssh");
  await mkdir(linked);
  await writeFile(join(linked, "deploy"), rsaSecret);
  const changeFolders = (change: { kind: "add"; workspace_path: string } | { kind: "remove"; workspace_id: string }) => run({ homeDirectory: home }, item =>
    item.changeDirectories({ project_id: projectId, actor_id: "web-user", change, expected_revision: item.projectDirectories(projectId).revision }));
  await changeFolders({ kind: "add", workspace_path: linked });
  const keys = (await run({ homeDirectory: home }, item => item.listWorkspaceDirectory(projectId))).find(item => item.canonical_path === linked)!;
  const capturing = { ...directHuman, permissions: ["artifact:read", "artifact:write", "storage:private", "workspace:read"] };
  const capture = async (workspace_id: string, name: string, text: string, range = {}) => (await client.invoke(capturing, materialsActions.capture,
    { workspace_id, path: [name], fingerprint: createHash("sha256").update(text).digest("hex"), ...range }) as MaterialsCaptureResult).ref;
  const kept = [await capture(workspace.workspace_id, ".env", envSecret), await capture(keys.workspace_id, "deploy", rsaSecret), await capture(keys.workspace_id, "deploy", rsaSecret, { start: 0, end: 5 })];
  const ordinary = await capture(workspace.workspace_id, "README.md", "ordinary readme\n");
  for (const when of ["linked", "no longer linked"] as const) {
    if (when === "no longer linked") await changeFolders({ kind: "remove", workspace_id: keys.workspace_id });
    for (const [label, caller] of nonHumans) {
      // A snapshot belongs to the person it was taken by, so these calls are made in their name, as the Assistant's and a plugin's are.
      const inTheirName = { ...caller, actor_id: directHuman.actor_id };
      for (const ref of kept) for (const mode of ["text", "head"] as const) {
        await assert.rejects(client.invoke(inTheirName, materialsActions.read, { ref, mode }), isC03Forbidden, `${label} reading the ${when} snapshot ${ref.subject.id} (${mode})`);
      }
      assert.equal((await client.invoke(inTheirName, materialsActions.read, { ref: ordinary, mode: "text" }) as MaterialsReadResult).text, "ordinary readme\n", label);
    }
    for (const ref of kept) assert.ok((await client.invoke(directHuman, materialsActions.read, { ref, mode: "text" }) as MaterialsReadResult).text, `the person reads the ${when} snapshot ${ref.subject.id}`);
  }

  // Direct human reads are unaffected by the assistant's explicit deny.
  const humanStillReads = await client.invoke(directHuman, readFile, { workspace_id: workspace.workspace_id, path: ["README.md"], kind: "text" }) as { outcome: string; text?: string };
  assert.deepEqual([humanStillReads.outcome, humanStillReads.text], ["text", "ordinary readme\n"]);
});
