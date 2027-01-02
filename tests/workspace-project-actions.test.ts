import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { directoryPage, molisWorkHostProjectReference, projectActionAvailability, workspaceRefFor } from "@molis-ai/molis-work-app-local-host/testing";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { projectDirectoryActions, type ProjectDirectories, type ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { access, mkdtemp, mkdir, realpath, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { directoriesOf } from "./fixtures/catalog-host.js";
import { initializeBoard } from "./fixtures/goals-board.js";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

async function catalogWebHost(homeDirectory: string) {
  let withCatalog = withMolisWorkProjectCatalog;
  const availability = projectActionAvailability((options, run) => withCatalog(options, run), homeDirectory);
  const host = new MolisWorkLocalHost({ homeDirectory,
    actionAvailability: availability, 
    projectRoutePrefix: projectId => `/projects/${encodeURIComponent(projectId)}`,
    workspacesFor: projectId => withCatalog({ homeDirectory }, catalog => catalog.listWorkspaceDirectory(projectId)),
    workspaceFor: projectId => withCatalog({ homeDirectory }, catalog => workspaceRefFor(catalog, projectId)),
  });
  const access = host.ensureWebCatalog(homeDirectory, openMolisWorkProjectCatalog);
  withCatalog = host.configurePersonalPlanning(homeDirectory, access.withCatalog);
  return { host, withCatalog, catalog: await withCatalog({ homeDirectory }, current => current) };
}

const TOKEN = "molis-work-workspace-actions-token-0123456789";

type Directories = { directories: Array<{ workspace_id: string; canonical_path: string; access: string; default: boolean; state: string }>; instructions: { off: boolean }; revision: string };

// SSC-03 (a change commits from the revision read), SSC-16 (repair only of a missing folder, the id kept), SSC-05 (the browsing routes are
// gone): the project's folders change only through `projects.directories.*`, and no change touches a file.
test("project directory changes commit from the revision read, repair only a missing folder and remove only the folder relation, and touch no files", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "molis-work-workspace-actions-"));
  const home = path.join(directory, ".molis-work");
  const previousPath = path.join(directory, "repository-before");
  const movedPath = path.join(directory, "repository-moved");
  const repairedPath = path.join(directory, "repository-after");
  await mkdir(previousPath, { recursive: true });
  await mkdir(repairedPath, { recursive: true });
  const { host, catalog, withCatalog } = await catalogWebHost(home);
  const project = await catalog.createProject({ display_name: "工作目录动作", actor_id: "user" });

  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: TOKEN });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const prefix = `/projects/${encodeURIComponent(project.project_id)}`;
    let key = 0;
    const mutate = (pathname: string, method: string, body: Record<string, unknown>) => fetch(`${origin}${prefix}${pathname}`, {
      method,
      headers: {
        origin,
        "x-molis-work-control-token": TOKEN,
        "x-molis-work-idempotency-key": `workspace-test-${key++}`,
      },
      body: JSON.stringify(body),
    });
    const read = async () => {
      const response = await fetch(`${origin}${prefix}/api/project-settings/directories`, { headers: { origin, "x-molis-work-control-token": TOKEN } });
      assert.equal(response.status, 200);
      return await response.json() as Directories;
    };
    const change = (name: string, input: Record<string, unknown>) => mutate("/api/project-settings/directories", "POST", { change: name, input });

    // The routes that linked, repaired, unlinked or chose a browsing folder are gone; their changes are `projects.directories.*`.
    for (const [pathname, method] of [["/api/workspaces", "POST"], ["/api/project-settings/workspaces", "POST"],
      ["/api/workspaces/any/path", "PATCH"], ["/api/workspaces/any/unlink", "POST"]] as const) {
      assert.equal((await mutate(pathname, method, { workspace_path: previousPath, user_confirmed: true })).status, 404, `${method} ${pathname}`);
    }

    const initial = await read();
    const output = initial.directories.filter(item => item.default);
    assert.equal(output.length, 1, "a new project has exactly its default working directory");
    // P1-17: single-user local directory changes succeed without expected_revision or with a stale expected_revision.
    const addedResponse = await change("add", { workspace_path: previousPath });
    assert.equal(addedResponse.status, 200, await addedResponse.clone().text());
    const added = await addedResponse.json() as Directories;
    const linked = added.directories.find(item => !item.default);
    assert.ok(linked);
    assert.deepEqual([linked.access, linked.default], ["read_write", false], "a folder the person adds is read-write by default (batch 113 D-10)");

    // P1-06: set_access and set_instructions succeed locally with a stale or omitted expected_revision.
    const accessRead = await change("set_access", { workspace_id: linked.workspace_id, access: "read", expected_revision: "stale" });
    assert.equal(accessRead.status, 200, await accessRead.clone().text());
    assert.equal((await accessRead.json() as Directories).directories.find(item => item.workspace_id === linked.workspace_id)?.access, "read");
    const accessWrite = await change("set_access", { workspace_id: linked.workspace_id, access: "read_write" });
    assert.equal(accessWrite.status, 200, await accessWrite.clone().text());
    assert.equal((await accessWrite.json() as Directories).directories.find(item => item.workspace_id === linked.workspace_id)?.access, "read_write");
    const instrOff = await change("set_instructions", { off: true, expected_revision: "stale" });
    assert.equal(instrOff.status, 200, await instrOff.clone().text());
    assert.equal((await instrOff.json() as Directories).instructions.off, true);
    const instrOn = await change("set_instructions", { off: false });
    assert.equal(instrOn.status, 200, await instrOn.clone().text());
    assert.equal((await instrOn.json() as Directories).instructions.off, false);

    // A folder still where it was is not repaired.
    const present = await change("repair", { workspace_id: linked.workspace_id, workspace_path: repairedPath, expected_revision: added.revision });
    assert.equal(present.status, 400, await present.clone().text());
    // The person moves the folder; it reads missing, and repair finds it again under the same id.
    await rename(previousPath, movedPath);
    const missing = await read();
    assert.equal(missing.directories.find(item => item.workspace_id === linked.workspace_id)?.state, "missing");
    const nowhere = await change("repair", { workspace_id: linked.workspace_id, workspace_path: path.join(directory, "nowhere"), expected_revision: missing.revision });
    assert.equal(nowhere.status, 404, await nowhere.clone().text());
    const repairResponse = await change("repair", { workspace_id: linked.workspace_id, workspace_path: repairedPath, expected_revision: "stale" });
    assert.equal(repairResponse.status, 200, await repairResponse.clone().text());
    const repaired = (await repairResponse.json() as Directories).directories.find(item => item.workspace_id === linked.workspace_id);
    assert.ok(repaired);
    assert.equal(repaired.state, "ok");
    assert.equal(repaired.canonical_path, await realpath(repairedPath));
    await access(movedPath);
    await access(repairedPath);

    // RAC-215: a folder no longer starts a Session; the route that did is gone, confirmed or not.
    for (const body of [{ runtime_id: "claude-code" }, { runtime_id: "claude-code", title: "从工作目录启动", user_confirmed: true }]) {
      assert.equal((await mutate(`/api/workspaces/${encodeURIComponent(linked.workspace_id)}/sessions`, "POST", body)).status, 404);
    }

    const before = await read();
    const removeResponse = await change("remove", { workspace_id: linked.workspace_id, expected_revision: before.revision });
    assert.equal(removeResponse.status, 200, await removeResponse.clone().text());

    await withCatalog({ homeDirectory: home }, finalCatalog => {
      const directories = finalCatalog.projectDirectories(project.project_id).directories;
      assert.deepEqual(directories.map(item => item.workspace_id), [output[0]!.workspace_id], "only the default working directory is left");
      assert.deepEqual([directories[0]!.default, directories[0]!.access], [true, "read_write"]);
    });
    await access(movedPath);
    await access(repairedPath);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

// SSC-03: one default working directory, any read-write folder of the project; batch 113 D-10 (was SSC-22's refusal): another project's
// default location may be linked here too, the same folder in several projects.
test("project directories are project settings: they refuse folders the project does not have, and link another project's default location", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "molis-work-workspace-settings-"));
  const home = path.join(directory, ".molis-work");
  const folder = path.join(directory, "repository");
  await mkdir(folder, { recursive: true });
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const project = await catalog.createProject({ display_name: "工作目录设置", actor_id: "user" });
  const other = await catalog.createProject({ display_name: "另一个项目", actor_id: "user" });
  const othersOutput = catalog.defaultDirectory(other.project_id).canonical_path;
  catalog.close();
  const server = createMolisWorkWebServer({ homeDirectory: home, controlToken: TOKEN });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const prefix = `/projects/${encodeURIComponent(project.project_id)}`;
    let key = 0;
    const call = (pathname: string, method: string, body?: Record<string, unknown>) => fetch(`${origin}${prefix}${pathname}`, {
      method, headers: { origin, "x-molis-work-control-token": TOKEN, "x-molis-work-idempotency-key": `settings-${key++}` }, ...(body ? { body: JSON.stringify(body) } : {}) });

    const read = async () => (await (await call("/api/project-settings/directories", "GET")).json()) as Directories;
    const change = (name: string, input: Record<string, unknown>) => call("/api/project-settings/directories", "POST", { change: name, input });
    const first = await read();
    const added = await change("add", { workspace_path: folder, expected_revision: first.revision });
    assert.equal(added.status, 200, await added.clone().text());
    const linked = await added.json() as Directories;
    const workspace = linked.directories.find(item => !item.default);
    assert.ok(workspace);

    // A folder that is not this project's is not made its default directory, or removed from it.
    const refused = await change("set_default", { workspace_id: "workspace-of-another-project", expected_revision: linked.revision });
    assert.equal((await refused.json() as { code?: string }).code, "catalog.context.workspace_membership_not_found", String(refused.status));
    const unknown = await change("remove", { workspace_id: "workspace-unknown", expected_revision: linked.revision });
    assert.equal((await unknown.json() as { code?: string }).code, "catalog.context.workspace_membership_not_found", String(unknown.status));
    assert.deepEqual(await read(), linked, "the refusals write nothing");
    // Another project's default location is linked here like any folder (batch 113 D-10): one folder, in both projects.
    const shared = await change("add", { workspace_path: othersOutput, expected_revision: linked.revision });
    assert.equal(shared.status, 200, await shared.clone().text());
    const withShared = await shared.json() as Directories;
    assert.ok(withShared.directories.some(item => item.canonical_path === othersOutput && !item.default), "the other project's default location is a folder of this one too");
    const chosen = await change("set_default", { workspace_id: workspace.workspace_id, expected_revision: withShared.revision });
    assert.equal(chosen.status, 200, await chosen.clone().text());
    const after = await chosen.json() as Directories;
    assert.deepEqual(after.directories.filter(item => item.default).map(item => item.workspace_id), [workspace.workspace_id]);
    assert.equal(after.directories.find(item => item.workspace_id === workspace.workspace_id)?.access, "read_write");
    // BL-372: the project's Runtime pick is the same kind of setting. No pick is the Home default; a pick that is not offered is kept and
    // reported with its name, so it can be changed or put back; only a Runtime id or null is a pick.
    const picked = async (body?: Record<string, unknown>) => (await call("/api/project-settings/runtime", body ? "POST" : "GET", body)).json() as Promise<{ runtimes: Array<{ runtime_id: string }>; selected: string | null; revision: string; problem: string | null }>;
    const initial = await picked();
    assert.deepEqual([initial.selected, initial.problem], [null, null]);
    assert.ok(initial.runtimes.length >= 1, "the Runtimes that can host a session are listed");
    // ONB-28, SPC-04: losing the HTTP response must not create a second revision.
    const choice = { runtime_id: initial.runtimes[0]!.runtime_id, expected_revision: initial.revision, request_id: "runtime-one" };
    const saved = await picked(choice);
    assert.equal(saved.selected, choice.runtime_id, JSON.stringify(saved));
    assert.notEqual(saved.revision, initial.revision);
    assert.deepEqual(await picked(choice), saved);
    // P1-06 (#2807): stale expected_revision with a new request_id succeeds (LWW), while reusing the same request_id with different input still conflicts (409).
    assert.equal((await call("/api/project-settings/runtime", "POST", { ...choice, request_id: "stale" })).status, 200);
    assert.equal((await call("/api/project-settings/runtime", "POST", { ...choice, runtime_id: null })).status, 409);
    const unversioned = { runtime_id: choice.runtime_id, request_id: "without-baseline" };
    const result = await picked(unversioned);
    assert.equal(result.selected, choice.runtime_id);
    assert.deepEqual(await picked(unversioned), result);
    for (const invalid of [{ runtime_id: "gone-engine" }, { runtime_id: "gone-engine", request_id: "offline" },
      { runtime_id: 5 }, { runtime_id: null }]) {
      assert.equal((await call("/api/project-settings/runtime", "POST", invalid)).status, 400);
      assert.deepEqual(await picked(), result);
    }
    assert.deepEqual([(await picked({ runtime_id: null, request_id: "reset" })).selected, (await picked()).problem], [null, null]);
    // The capability library lists them for the person who may run them, like any other action.
    const library = await (await fetch(`${origin}/settings/library?project=${encodeURIComponent(project.project_id)}`)).text();
    for (const title of ["查看项目关联文件夹", "关联文件夹", "解除文件夹关联", "设置文件夹读写权限", "设为默认工作文件夹", "修复文件夹路径"]) assert.ok(library.includes(title), `${title} is in the library`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test("PR-09 / P0-15: directory access change checks second-stage beforeEffect and rolls back newly added read-only membership on failure", async t => {
  const { projectWorkspaceActionProvider, bindHomeDirectoryAccess } = await import("../apps/local-host/dist/project-workspace-actions.js")
    .then(async mod => ({ ...mod, ...(await import("../apps/local-host/dist/directory-access.js")) }));
  const { projectDirectoryActions } = await import("@molis-ai/molis-work-contracts/modules/projects");
  const { LOCAL_PERSON_ACTOR_ID } = await import("@molis-ai/molis-work-contracts/platform/actions");
  const directory = await mkdtemp(path.join(os.tmpdir(), "molis-work-pr09-workspace-"));
  const home = path.join(directory, ".molis-work");
  const folderA = path.join(directory, "folder-a");
  const folderB = path.join(directory, "folder-b");
  await mkdir(folderA, { recursive: true });
  await mkdir(folderB, { recursive: true });
  const { host, catalog, withCatalog } = await catalogWebHost(home);
  const project = await catalog.createProject({ display_name: "回滚测试", actor_id: LOCAL_PERSON_ACTOR_ID });
  t.after(async () => {
    await host.close();
    await rm(directory, { recursive: true, force: true });
  });

  const storedCalls: string[] = [];
  let failWrite = false;
  const unbind = bindHomeDirectoryAccess(home, {
    directoryAccess: () => undefined,
    setDirectoryAccess: async (_caller: unknown, _pid: string, workspaceId: string, mode: string) => {
      if (failWrite) throw new Error("DISK_WRITE_FAILED");
      storedCalls.push(`${workspaceId}:${mode}`);
    },
  } as never);
  t.after(unbind);

  let announced = 0;
  const provider = projectWorkspaceActionProvider(
    project.project_id,
    () => ({ home, run: withCatalog }),
    async () => { announced += 1; },
    { client: {} as never, db: {} as never, versionKept: () => false, imported: () => false, now: () => new Date() },
  );
  const addBinding = provider.handlers.find(item => item.capability_id === projectDirectoryActions.add.capability_id)!;
  const setAccessBinding = provider.handlers.find(item => item.capability_id === projectDirectoryActions.setAccess.capability_id)!;

  // Path A: abort/revoke on second-stage beforeEffect after catalog.commit rolls back newly added read-only folder without writing home.db.
  const controller = new AbortController();
  let beforeCount = 0;
  const abortingCaller = {
    actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user" as const,
    principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [],
    signal: controller.signal,
    beforeEffect: async () => {
      beforeCount += 1;
      if (beforeCount === 3) {
        controller.abort();
        throw new Error("REVOKED_BEFORE_ACCESS_WRITE");
      }
    },
  };
  await assert.rejects(
    async () => await addBinding.handle(abortingCaller as never, { workspace_path: folderA, access: "read" } as never),
    (error: Error) => error.name === "AbortError" || /REVOKED_BEFORE_ACCESS_WRITE/.test(error.message),
  );
  assert.deepEqual(storedCalls, [], "home.db permission switch was not written");
  assert.equal(announced, 0, "aborted call did not announce");
  const afterAbort = await withCatalog({ homeDirectory: home }, c => c.projectDirectories(project.project_id).directories);
  assert.equal(afterAbort.filter(item => !item.default).length, 0, "newly added read-only directory rolled back");

  // Path B: writeDirectoryAccess failure rolls back the newly added read-only directory in catalog.db.
  failWrite = true;
  const healthyCaller = { ...abortingCaller, signal: new AbortController().signal, beforeEffect: async () => {} };
  await assert.rejects(
    async () => await addBinding.handle(healthyCaller as never, { workspace_path: folderB, access: "read" } as never),
    /DISK_WRITE_FAILED/,
  );
  const afterFail = await withCatalog({ homeDirectory: home }, c => c.projectDirectories(project.project_id).directories);
  assert.equal(afterFail.filter(item => !item.default).length, 0, "newly added read-only directory rolled back on write failure");
  assert.equal(announced, 0);

  // Path A2: set_access aborted right before writeDirectoryAccess leaves home.db unchanged.
  failWrite = false;
  const added = await addBinding.handle(healthyCaller as never, { workspace_path: folderA } as never) as Directories;
  const targetId = added.directories.find(item => !item.default)!.workspace_id;
  announced = 0;
  let setBefore = 0;
  const setAbort = new AbortController();
  await assert.rejects(
    async () => await setAccessBinding.handle({
      ...healthyCaller, signal: setAbort.signal,
      beforeEffect: async () => { setBefore += 1; if (setBefore === 3) { setAbort.abort(); throw new Error("SET_ACCESS_REVOKED"); } },
    } as never, { workspace_id: targetId, access: "read" } as never),
    (error: Error) => error.name === "AbortError" || /SET_ACCESS_REVOKED/.test(error.message),
  );
  assert.deepEqual(storedCalls, [], "set_access wrote nothing to home.db after abort");
  assert.equal(announced, 0);
});

// Merged from tests/project-directories-read-only.test.ts: Host without catalog reads directoriesFor read-only or reports unavailable.
test("a Host without a catalog answers directoriesFor read-only for its own project, refuses mutations, and answers unavailable without directoriesFor", { timeout: 60_000 }, async t => {
  const output: ProjectWorkspaceRef = { workspace_id: "w-out", canonical_path: "/tmp/read-only-output", realpath_verified: true, display_name: "output" };
  const input: ProjectWorkspaceRef = { workspace_id: "w-in", canonical_path: "/tmp/read-only-input", realpath_verified: true, display_name: "input" };
  const hostWith = async (directoriesFor?: NonNullable<ConstructorParameters<typeof MolisWorkLocalHost>[0]>["directoriesFor"]) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "directories-read-only-"));
    const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", directoriesFor });
    t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }); });
    const reference = molisWorkHostProjectReference({ databasePath: path.join(home, "project.sqlite"), projectId: "a" });
    await initializeBoard(host, reference, { actor_id: "owner", idempotency_key: "init" });
    const caller: ActionCallContext = { actor_id: "owner", project_id: "a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["projects:settings"] };
    return { client: typedActionClient(host.actionClient(reference)), caller };
  };

  const withDirs = await hostWith(directoriesOf([output, input]));
  const answer = await withDirs.client.invoke(withDirs.caller, projectDirectoryActions.get, {});
  assert.deepEqual(answer.directories.map(item => [item.workspace_id, item.access, item.default]), [["w-out", "read_write", true], ["w-in", "read", false]]);
  assert.equal(answer.project_id, "a", "the project comes from the caller's context");
  await assert.rejects(withDirs.client.invoke({ ...withDirs.caller, project_id: "b" }, projectDirectoryActions.get, {}), { code: "actions.scope_mismatch" });
  for (const [change, value] of [
    [projectDirectoryActions.add, { workspace_path: "/tmp/elsewhere", expected_revision: answer.revision }],
    [projectDirectoryActions.setDefault, { workspace_id: "w-in", expected_revision: answer.revision }],
    [projectDirectoryActions.setAccess, { workspace_id: "w-in", access: "read_write", expected_revision: answer.revision }],
    [projectDirectoryActions.remove, { workspace_id: "w-in", expected_revision: answer.revision }],
  ] as const) {
    await assert.rejects(withDirs.client.invoke(withDirs.caller, change as typeof projectDirectoryActions.add, value as never), { code: "actions.service_unavailable" }, `${change.capability_id} needs the catalog`);
  }
  assert.deepEqual((await withDirs.client.invoke(withDirs.caller, projectDirectoryActions.get, {})).directories.map(item => item.workspace_id), ["w-out", "w-in"], "nothing changed");

  const withoutDirs = await hostWith();
  await assert.rejects(withoutDirs.client.invoke(withoutDirs.caller, projectDirectoryActions.get, {}), { code: "actions.service_unavailable" });
});

// Merged from tests/project-directory-page.test.ts: page-only directory drawing metadata.
test("directoryPage reports default output state and copies tool_brought_ids only when non-empty", () => {
  const DEFAULT_OUTPUT = "workspace-output-0123456789abcdef01234567";
  assert.deepEqual(directoryPage({ workspace_id: DEFAULT_OUTPUT, made: false }), { default_output_id: DEFAULT_OUTPUT, default_output_made: false });
  assert.deepEqual(directoryPage({ workspace_id: DEFAULT_OUTPUT, made: true }), { default_output_id: DEFAULT_OUTPUT, default_output_made: true });
  const brought = ["ws-tool"];
  const page = directoryPage({ workspace_id: DEFAULT_OUTPUT, made: true, tool_brought_ids: brought });
  assert.deepEqual(page, { default_output_id: DEFAULT_OUTPUT, default_output_made: true, tool_brought_ids: ["ws-tool"] });
  assert.notEqual(page.tool_brought_ids, brought, "the route's list is copied, not handed on");
  assert.deepEqual(Object.keys(directoryPage({ workspace_id: DEFAULT_OUTPUT, made: true, tool_brought_ids: [] })).sort(), ["default_output_id", "default_output_made"]);
});

// Merged from tests/coding-capabilities.test.ts (S14->S07): cross-project isolation, read-only row metadata shape, and per-project default directory.
test("projects.directories.get enforces cross-project isolation, exposes only read-only metadata keys, and returns each project's own default folder", async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), "coding-capabilities-"));
  const projects = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const a = await projects.createProject({ display_name: "项目 A", actor_id: "web-user" });
  const b = await projects.createProject({ display_name: "项目 B", actor_id: "web-user" });
  projects.close();
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }); });
  const client = (project: typeof a) => host.actionClient(molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }));
  const person = (project: typeof a): ActionCallContext => ({ actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["projects:settings"] });
  const read = (project: typeof a) => client(project).invoke(person(project), projectDirectoryActions.get, {}) as Promise<ProjectDirectories>;

  // Before adding any folders, each project sees only its own default read_write location.
  const initialA = await read(a);
  const initialB = await read(b);
  assert.deepEqual(initialA.directories.map(row => [row.default, row.access]), [[true, "read_write"]], "exactly one folder, the project's default location, read-write");
  assert.notEqual(initialA.directories[0]!.canonical_path, initialB.directories[0]!.canonical_path, "each project's default location is its own");

  const folder = path.join(home, "goalboard");
  await mkdir(folder);
  await client(a).invoke(person(a), projectDirectoryActions.add, { workspace_path: folder, expected_revision: initialA.revision });
  const own = await read(a);
  assert.equal(own.project_id, a.project_id);
  const added = own.directories.find(row => !row.default);
  assert.equal(added?.canonical_path, await realpath(folder));
  assert.equal(added?.realpath_verified, true);
  assert.equal((await read(b)).directories.some(row => row.canonical_path === added?.canonical_path), false);
  assert.deepEqual(
    await client(a).invoke(person(a), projectDirectoryActions.get, { project_id: b.project_id } as never),
    await client(a).invoke(person(a), projectDirectoryActions.get, {}),
  );
  await assert.rejects(
    client(a).invoke(person(b), projectDirectoryActions.get, {}),
    (error: { code?: string }) => ["actions.scope_mismatch", "actions.owner_mismatch"].includes(error.code ?? ""),
  );
  for (const row of own.directories) {
    assert.deepEqual(Object.keys(row).sort(), ["access", "canonical_path", "default", "display_name", "realpath_verified", "state", "workspace_id"]);
  }
});
