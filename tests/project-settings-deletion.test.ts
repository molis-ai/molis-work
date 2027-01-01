import { pageText } from "./fixtures/page-text.js";
import { bindTeamCatalogAuthority } from "../apps/local-host/dist/team-spaces.js";
import type { TeamProjectAccess, TeamSpaceStatus } from "@molis-ai/molis-work-contracts/platform/storage";
import { ensureStorageSpace, personalStorageSpace, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { bindPersonalSpaceAuthority } from "@molis-ai/molis-work-app-local-host/testing";
import assert from "node:assert/strict";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base/testing";
import { once } from "node:events";
import { existsSync, promises as fs } from "node:fs";
import { mkdtemp, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { WebSocket } from "ws";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createMolisWorkLocalHost, vcsDerivedNamespace } from "@molis-ai/molis-work-app-local-host/testing";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { grantProjectTerminal, linkOutputFolder, projectTerminalProbe, startProjectTerminal, type ProjectTerminalProbe } from "./fixtures/project-terminal.js";

const TOKEN = "project-settings-deletion-test-0123456789";

/** `probe`, when given, runs in every project of the Home. */
async function fixture(t: TestContext, probe?: ProjectTerminalProbe, spaceKind: "local" | "personal" | "team" = "local") {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-project-delete-"));
  const homeDirectory = join(directory, "home");
  const projectAccess: TeamProjectAccess[] = [];
  if (spaceKind === "team") {
    ensureStorageSpace(homeDirectory, teamStorageSpace("https://example.test", "work", "team"));
    const status: TeamSpaceStatus = {
      teamId: "team", role: "ADMIN", active: true, seatAssigned: true, syncEnabled: true, readOnly: false,
      limitBytes: 1000, usedBytes: 0, planCode: null, creditBalance: null,
      membershipId: "m", workbenchEpoch: 0, projectEpoch: "1".repeat(64), projectTemplate: { revision: 0, plugins: [] }, projectAccess,
      abilities: { invokeAI: true, manageAI: false, createProject: true, deleteProject: false, restoreProject: true, purgeProject: false, manageProjectPlugins: false },
    };
    t.after(bindTeamCatalogAuthority(homeDirectory, { assertCurrent() {}, currentStatus: () => status, readStatus: async () => status }));
  } else if (spaceKind === "personal") {
    const space = ensureStorageSpace(homeDirectory, personalStorageSpace("https://example.test", "work", "test-user"));
    t.after(bindPersonalSpaceAuthority(homeDirectory, space.spaceId, () => {}));
  }
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory });
  const project = await catalog.createProject({ display_name: "可删除的项目", actor_id: "test-user" });
  if (spaceKind === "team") projectAccess.push({ projectId: project.project_id, role: "manager", responsible: 1, explicitRole: "manager", deleted: 0, epoch: 0, revision: 1 });
  const other = await catalog.createProject({ display_name: "保留的项目", actor_id: "test-user" });
  // Same as production: the web server's Host owns this Home.
  catalog.close();
  const localHost = createMolisWorkLocalHost({ homeDirectory, ...(probe ? { pluginFixtures: probe.fixtures } : {}) });
  const withFreshCatalog = localHost.configurePersonalPlanning(homeDirectory, withMolisWorkProjectCatalog);
  const withCatalog = localHost.ensureWebCatalog(homeDirectory, openMolisWorkProjectCatalog).withCatalog;
  const server = createMolisWorkWebServer({ homeDirectory, controlToken: TOKEN, localHost });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  let sequence = 0;
  const post = (path: string, body: Record<string, unknown>, headers: Record<string, string> = {}) => fetch(origin + path, {
    method: "POST",
    headers: { "content-type": "application/json", origin, "x-molis-work-control-token": TOKEN,
      "x-molis-work-idempotency-key": `project-delete-http-${++sequence}`, ...headers },
    body: JSON.stringify(body),
  });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await localHost.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { directory, homeDirectory, withCatalog, withFreshCatalog, project, other, localHost, origin, post };
}

test("personal space has no rename or deletion actions in its general settings", async t => {
  const { origin } = await fixture(t);
  const response = await fetch(origin + "/projects/personal/settings/general?embed=1");
  assert.equal(response.status, 200);
  const page = await response.text();
  assert.ok(page.includes("data-personal-cross-space"));
  for (const attr of ["data-project-rename", "data-project-delete-open", "data-project-delete-dialog"]) {
    assert.ok(!page.includes(attr), attr);
  }
});

test("cloud project settings lead to the project trash in both settings views without offering permanent deletion", async t => {
  const { origin, project, post } = await fixture(t, undefined, "personal");
  const refused = await post(`/api/settings/projects/${project.project_id}/delete`, {
    delete_confirmed: true, idempotency_key: "cloud-project-delete",
  });
  assert.equal((await refused.json() as { code: string }).code, "catalog.personal_deletion_unavailable");
  for (const path of ["/settings/projects", `/projects/${project.project_id}/settings/general?embed=1`]) {
    const response = await fetch(origin + path, { headers: { "accept-language": "ja" } });
    assert.equal(response.status, 200);
    const page = (await response.text()).replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "");
    assert.ok(page.includes(`data-project-rename="${project.project_id}"`), path);
    assert.ok(!page.includes("data-project-delete-dialog") && !page.includes("data-project-delete-open"), path);
    assert.ok(page.includes('href="/settings/sync"') && page.includes(pageText("ja")("workbench.project-settings-folds.open-sync")), path);
  }
  assert.ok(existsSync(project.database_path));
});

test("team settings explain the missing deletion permission in both views", async t => {
  const { origin, project } = await fixture(t, undefined, "team");
  for (const path of ["/settings/projects", `/projects/${project.project_id}/settings/general?embed=1`]) {
    const response = await fetch(origin + path, { headers: { "accept-language": "en" } });
    assert.equal(response.status, 200, path);
    const page = (await response.text()).replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "");
    assert.ok(page.includes(pageText("en")("workbench.project-settings-folds.deletion-denied")), path);
    assert.ok(!page.includes("data-project-delete-dialog") && !page.includes("data-project-delete-open"), path);
  }
});

test("PCSYNC-15 project rename HTTP applies single-user edits without local CAS refusal", async t => {
  const { withCatalog, homeDirectory, project, post, origin } = await fixture(t);
  const path = `/api/settings/projects/${project.project_id}/rename`;
  const html = await (await fetch(origin + `/projects/${project.project_id}/settings/general?embed=1`)).text();
  assert.ok(html.includes(`data-project-observed-name="${project.display_name}"`));
  await withCatalog({ homeDirectory }, catalog => catalog.renameProject(project.project_id, "另一端的新名称", "remote", project.display_name));
  const noExpected = await post(path, { display_name: "无旧值保存" });
  assert.equal(noExpected.status, 200);
  assert.equal(await withCatalog({ homeDirectory }, catalog => catalog.getProject(project.project_id).display_name), "无旧值保存");
  const staleExpected = await post(path, { display_name: "核对后保存", expected_display_name: project.display_name });
  assert.equal(staleExpected.status, 200);
  assert.equal(await withCatalog({ homeDirectory }, catalog => catalog.getProject(project.project_id).display_name), "核对后保存");
});

test("RAC-1330 project settings deletion requires authorization and confirmation, closes the open project, preserves workspace files, and replays its receipt", async t => {
  const { directory, homeDirectory, withCatalog, withFreshCatalog, project, other, localHost, origin, post } = await fixture(t);
  const prefix = `/projects/${project.project_id}`;
  const deletePath = `/api/settings/projects/${project.project_id}/delete`;
  const workspace = join(directory, "repository");
  await mkdir(workspace);
  await writeFile(join(workspace, "source.ts"), "export const keep = true;\n");
  const linkedWorkspace = (await withCatalog({ homeDirectory: homeDirectory }, catalog => catalog.addWorkspaceProject({ canonical_path: workspace, project_id: project.project_id, actor_id: "test-user" })));
  (await withCatalog({ homeDirectory: homeDirectory }, catalog => catalog.addWorkspaceProject({ canonical_path: workspace, project_id: other.project_id, actor_id: "test-user" })));
  const context = { runtime_id: "codex", stable_work_context_id: "project-delete-session", host_declares_stable: true };
  (await withCatalog({ homeDirectory: homeDirectory }, catalog => catalog.bindRuntimeContext({ context, project_id: project.project_id, actor_id: "test-user" })));
  const initial = await fetch(origin + prefix + "/settings/general");
  assert.equal(initial.status, 200);
  const workbench = await initial.text();
  assert.match(workbench, /project-preferences-page/);
  assert.doesNotMatch(workbench, /data-work-surface="project-settings"/);
  assert.match(workbench, /project-settings-navigation/);
  assert.doesNotMatch(workbench, /project-settings-hub-page/);
  const englishPage = await (await fetch(origin + prefix + "/settings/general?embed=1", { headers: { "accept-language": "en" } })).text();
  assert.match(englishPage, /data-project-rename=/);
  const en = pageText("en");
  assert.ok(englishPage.includes(`>${en("workbench.project-settings-folds.project-name")}<`));
  assert.ok(englishPage.includes(`>${en("workbench.project-settings-folds.confirm-project-deletion")}</button>`));
  assert.doesNotMatch(englishPage, /<!doctype/i);
  const hub = await fetch(origin + prefix + "/settings");
  assert.equal(hub.status, 200);
  const hubPage = await hub.text();
  assert.match(hubPage, /project-preferences-page/);
  // Planning methods are Goals plugin settings (specs/archive/goal-planning-plugin-settings); the project hub keeps general and guidance.
  assert.doesNotMatch(hubPage, /href="[^"]*\/settings\/planning"/);
  assert.match(hubPage, /href="[^"]*\/settings\/guidance"/);
  assert.doesNotMatch(hubPage, /project-settings-hub-page/);
  const embed = await fetch(origin + prefix + "/settings/guidance?embed=1");
  assert.equal(embed.status, 200);
  const embedHtml = await embed.text();
  assert.doesNotMatch(embedHtml, /<!doctype/i);
  assert.match(embedHtml, /guidance-document|data-guidance-new/);
  const generalEmbed = await (await fetch(origin + prefix + "/settings/general?embed=1")).text();
  assert.match(generalEmbed, /data-project-delete-dialog/);
  assert.match(generalEmbed, /settings-data-disclosure/);
  assert.equal(localHost.status().projects.some(item => item.project_id === project.project_id), true);

  const renamed = await post(`/api/settings/projects/${project.project_id}/rename`, { display_name: "已经改名的项目", expected_display_name: project.display_name });
  assert.equal(renamed.status, 200);
  assert.equal((await withCatalog({ homeDirectory: homeDirectory }, catalog => catalog.getProject(project.project_id))).display_name, "已经改名的项目");
  assert.match(await (await fetch(origin + prefix + "/settings/general?embed=1")).text(), /value="已经改名的项目"/);
  const body = { delete_confirmed: true, idempotency_key: "delete-project-once" };
  assert.equal((await post(deletePath, body, { "x-molis-work-control-token": "invalid" })).status, 403);
  assert.equal((await post(deletePath, body, { origin: "http://example.com" })).status, 403);
  assert.equal((await post(deletePath, { ...body, delete_confirmed: false })).status, 400);
  assert.equal((await post(deletePath, { delete_confirmed: true })).status, 400);
  assert.equal(existsSync(project.database_path), true);
  assert.equal((await withCatalog({ homeDirectory: homeDirectory }, catalog => catalog.resolveRuntimeContext(context))).status, "bound");

  const deleted = await post(deletePath, body);
  assert.equal(deleted.status, 200);
  const result = await deleted.json() as { replayed: boolean; deletion: { deletion_id: string; cleanup_state: string; deleted_binding_count: number; actor_id: string } };
  assert.equal(result.replayed, false);
  assert.equal(result.deletion.cleanup_state, "complete");
  // One more than the bindings the test made: the project's own default output membership (every project has one, SSC-20).
  assert.equal(result.deletion.deleted_binding_count, 3);
  assert.equal(result.deletion.actor_id, "web-user");
  assert.equal(existsSync(dirname(project.database_path)), false);
  assert.equal(localHost.status().projects.some(item => item.project_id === project.project_id), false);
  assert.equal((await withCatalog({ homeDirectory: homeDirectory }, catalog => catalog.resolveRuntimeContext(context))).status, "unbound");
  assert.deepEqual((await withCatalog({ homeDirectory: homeDirectory }, catalog => catalog.listWorkspaceDirectory())).find(item => item.workspace_id === linkedWorkspace.workspace_id)?.project_ids, [other.project_id]);
  assert.equal(await readFile(join(workspace, "source.ts"), "utf8"), "export const keep = true;\n");
  assert.deepEqual((await withCatalog({ homeDirectory: homeDirectory }, catalog => catalog.listProjects())).map(item => item.project_id), [other.project_id]);
  assert.equal(existsSync(other.database_path), true);
  assert.equal((await fetch(origin + prefix + "/api/board")).status, 404);
  assert.equal((await fetch(origin + prefix + "/settings/general")).status, 404);
  const replay = await post(deletePath, body);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), { ...result, replayed: true });
  const conflict = await post(`/api/settings/projects/${other.project_id}/delete`, body);
  assert.equal(conflict.status, 400);
  assert.equal(((await conflict.json()) as { code?: string }).code, "catalog.deletion_idempotency_conflict");
  assert.equal(existsSync(other.database_path), true);
  await withFreshCatalog({ homeDirectory }, reopened => {
    assert.deepEqual(reopened.listProjects().map(item => item.project_id), [other.project_id]);
    assert.deepEqual(reopened.listProjectDeletions().map(item => item.deletion_id), [result.deletion.deletion_id]);
  });
});

test("project deletion reports incomplete physical cleanup and retries the same persisted receipt", async t => {
  const { homeDirectory, withCatalog, project, post } = await fixture(t);
  const originalRm = fs.rm;
  const cleanup = t.mock.method(fs, "rm", async (...args: Parameters<typeof fs.rm>) => {
    if (String(args[0]).includes(".deleting-")) throw new Error("Temporary cleanup failure");
    return originalRm(...args);
  });
  const deletePath = `/api/settings/projects/${project.project_id}/delete`;
  const body = { delete_confirmed: true, idempotency_key: "retry-project-physical-cleanup" };
  const response = await post(deletePath, body);
  assert.equal(response.status, 200);
  const pending = await response.json() as { deletion: { cleanup_state: string; deletion_id: string } };
  assert.equal(pending.deletion.cleanup_state, "pending");
  assert.equal((await withCatalog({ homeDirectory: homeDirectory }, catalog => catalog.listProjects())).some(item => item.project_id === project.project_id), false);
  const staged = (await fs.readdir(dirname(dirname(project.database_path)))).filter(name => name.startsWith(".deleting-"));
  assert.equal(staged.length, 1);
  cleanup.mock.restore();
  const retry = await post(deletePath, body);
  assert.equal(retry.status, 200);
  const completed = await retry.json() as { replayed: boolean; deletion: { cleanup_state: string; deletion_id: string } };
  assert.equal(completed.deletion.deletion_id, pending.deletion.deletion_id);
  assert.equal(completed.deletion.cleanup_state, "complete");
  assert.equal(completed.replayed, true);
  assert.equal(existsSync(join(dirname(dirname(project.database_path)), staged[0])), false);
});

test("RAC-1330 RAC-2568 project deletion refuses a live plugin terminal and succeeds after the user closes it", { timeout: 20_000 }, async t => {
  const probe = projectTerminalProbe();
  const { directory, homeDirectory, withCatalog, project, localHost, origin, post } = await fixture(t, probe);
  // The live terminal is a plugin's, started through services.terminal in the project's output folder; the channel below only attaches to it (S-103 ⑦).
  const folder = join(directory, "terminal-workspace");
  await mkdir(folder);
  const canonical = await realpath(folder);
  await withCatalog({ homeDirectory }, catalog => linkOutputFolder(catalog, project.project_id, canonical));
  await grantProjectTerminal(localHost, project, probe);
  const panel = { panel_id: await startProjectTerminal(localHost, project, probe, { key: "live", command: "/bin/cat" }) };
  const socket = new WebSocket(origin.replace("http:", "ws:") + "/pty");
  t.after(() => socket.close());
  await once(socket, "open");
  async function message(value: Record<string, unknown>, type: string) {
    const received = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(() => { socket.off("message", listener); reject(new Error(`Missing PTY ${type}`)); }, 5_000);
      const listener = (raw: unknown) => {
        const result = JSON.parse(String(raw));
        if (result.type !== type && result.type !== "error") return;
        clearTimeout(timeout);
        socket.off("message", listener);
        result.type === "error" ? reject(new Error(JSON.stringify(result))) : resolve(result);
      };
      socket.on("message", listener);
    });
    socket.send(JSON.stringify(value));
    return received;
  }
  try {
    await message({ type: "auth", token: TOKEN }, "ready");
    assert.equal((await message({ type: "spawn", panelId: panel.panel_id, attachOnly: true }, "spawned")).attached, true, "the plugin started it");
    const deletePath = `/api/settings/projects/${project.project_id}/delete`;
    const body = { delete_confirmed: true, idempotency_key: "live-terminal-delete" };
    const blocked = await post(deletePath, body);
    assert.equal(blocked.status, 409);
    const blockedBody = await blocked.json() as { error: string; code?: string; text_key: string };
    assert.equal(blockedBody.text_key, "workbench.project-deletion-service.close-running-terminals-project-before-deleting");
    assert.equal(blockedBody.error, pageText("zh")("workbench.project-deletion-service.close-running-terminals-project-before-deleting", { terminals: "live" }));
    assert.equal(blockedBody.code, "catalog.project_terminal_live");
    assert.equal(existsSync(project.database_path), true);
    socket.send(JSON.stringify({ type: "kill", panelId: panel.panel_id }));
    const detached = await message({ type: "spawn", panelId: panel.panel_id, attachOnly: true }, "spawned");
    assert.equal(detached.attached, false);
    assert.equal((await post(deletePath, body)).status, 200);
    assert.equal(existsSync(project.database_path), false);
    assert.deepEqual((await withCatalog({ homeDirectory: homeDirectory }, catalog => catalog.terminalPanels.listIds(project.project_id))), [], "RAC-2568: the project's terminal records went with it");
  } finally { socket.terminate(); }
});

test("RAC-1330 project deletion of a project that is not in the catalog answers 404 with its code", async t => {
  const { post } = await fixture(t);
  const response = await post("/api/settings/projects/no-such-project/delete", { delete_confirmed: true, idempotency_key: "missing-project-delete" });
  assert.equal(response.status, 404);
  assert.equal((await response.json() as { code?: string }).code, "catalog.project_not_found");
});

test("BL-989 settings distinguish a concurrent project deletion from a database that cannot open", async t => {
  for (const [label, afterLookup, deleted] of [
    ["deleted after catalog lookup", true, true],
    ["deleted after the file check", false, true],
    ["project still in the catalog", false, false],
  ] as const) {
    await t.test(label, { timeout: 15_000 }, async t => {
      const { homeDirectory, withCatalog, project, localHost, origin, post } = await fixture(t);
      const readPaused = Promise.withResolvers<void>();
      const continueRead = Promise.withResolvers<void>();
      const logs: HostLogEntry[] = [];
      t.after(captureHostLog(logs));
      const pause = () => { readPaused.resolve(); return continueRead.promise; };
      if (afterLookup) {
        const access = localHost.ensureWebCatalog(homeDirectory, openMolisWorkProjectCatalog);
        t.mock.method(access, "withCatalog", async (...args: Parameters<typeof withCatalog>) => {
          const result = await withCatalog(...args);
          // The routes have a snapshot of the project, but have yet to check its file.
          if (result && typeof result === "object" && "kind" in result && result.kind === "board") await pause();
          return result;
        });
      } else {
        const withProject = localHost.withProject.bind(localHost);
        t.mock.method(localHost, "withProject", async (...args: Parameters<typeof withProject>) => {
          if (args[0].project_id === project.project_id) await pause();
          return withProject(...args);
        });
      }

      const settingsPath = `${origin}/projects/${project.project_id}/settings/general?embed=1`;
      const read = fetch(settingsPath);
      const deletePath = `/api/settings/projects/${project.project_id}/delete`;
      const input = { delete_confirmed: true, idempotency_key: "delete-between-settings-lookup-and-open" };
      let receipt: Record<string, unknown> | undefined;
      try {
        const early = await Promise.race([readPaused.promise.then(() => null), read]);
        if (early) assert.fail(`settings answered before the interleaving: ${early.status} ${await early.text()}`);
        if (deleted) {
          const result = await post(deletePath, input);
          assert.equal(result.status, 200);
          receipt = await result.json();
        } else {
          const directory = dirname(project.database_path);
          await rename(directory, `${directory}.unavailable`);
        }
        assert.equal(existsSync(project.database_path), false);
        assert.equal(await withCatalog({ homeDirectory }, catalog => catalog.listProjects().some(row => row.project_id === project.project_id)), !deleted);
      } finally {
        continueRead.resolve();
      }

      const response = await read;
      const body = await response.json();
      const diagnostic = logs.find(entry => entry.event === "request_failed")?.error?.code;
      assert.equal(response.status, deleted ? 404 : 500, JSON.stringify({ body, diagnostic }));
      assert.equal(body.code, deleted ? "catalog.project_not_found" : "actions.execution_failed");
      if (deleted) {
        assert.deepEqual(body, await (await fetch(settingsPath)).json());
        const retry = await post(deletePath, input);
        assert.equal(retry.status, 200);
        assert.deepEqual(await retry.json(), { ...receipt, replayed: true });
      } else {
        assert.equal(diagnostic, "SQLITE_CANTOPEN");
        assert.equal(typeof body.diagnostic_id, "string");
      }
    });
  }
});

test("RAC-1333 a deletion failure that is not an ActionError keeps its text out of the response", async t => {
  const { directory, homeDirectory, withCatalog, project, localHost, post } = await fixture(t);
  // The deletion port lets go of the project's runtime before the catalog deletes; here it fails with a plain Error that names a local path.
  // That is not a refusal: the exit rethrows it, the Host's unhandled answer logs it and answers with a diagnostic id, never with its text.
  const closeProject = localHost.closeProject;
  localHost.closeProject = async () => { throw new Error(`closing failed at ${directory}`); };
  try {
    const response = await post(`/api/settings/projects/${project.project_id}/delete`, { delete_confirmed: true, idempotency_key: "release-fails-delete" });
    const raw = await response.text();
    assert.equal(response.status, 500, raw);
    const body = JSON.parse(raw) as { error?: string; code?: string; diagnostic_id?: string };
    assert.equal(body.code, "actions.execution_failed", "the unexpected failure is the Host's own");
    assert.equal(typeof body.diagnostic_id, "string", raw);
    assert.doesNotMatch(raw, /closing failed/, "the internal failure's own text is not passed on");
    assert.ok(!raw.includes(directory), "the answer names no local path");
  } finally {
    localHost.closeProject = closeProject;
  }
  assert.equal(existsSync(project.database_path), true, "the catalog never got to delete");
  assert.ok((await withCatalog({ homeDirectory: homeDirectory }, catalog => catalog.listProjects())).some(item => item.project_id === project.project_id));
});

test("RAC-1615 a deletion whose project id in the path is not valid percent-encoding is refused as the caller's mistake", async t => {
  const { homeDirectory, withCatalog, project, other, post } = await fixture(t);
  const response = await post("/api/settings/projects/%zz/delete", { delete_confirmed: true, idempotency_key: "malformed-project-id" });
  const raw = await response.text();
  assert.equal(response.status, 400, raw);
  assert.equal((JSON.parse(raw) as { code?: string }).code, "host.request_path_invalid");
  assert.equal(existsSync(project.database_path), true);
  assert.equal(existsSync(other.database_path), true);
  assert.equal((await withCatalog({ homeDirectory: homeDirectory }, catalog => catalog.listProjectDeletions())).length, 0, "nothing was deleted");
});

test("RAC-1616 the deletion scope of a project id that is not valid percent-encoding is refused as the caller's mistake", async t => {
  const { origin } = await fixture(t);
  const response = await fetch(origin + "/api/settings/projects/%zz/delete-scope");
  const raw = await response.text();
  assert.equal(response.status, 400, raw);
  assert.equal((JSON.parse(raw) as { code?: string }).code, "host.request_path_invalid");
});

test("SSC-23 the settings page asks about the default output directory only when it has files, keeps them unless the person chose to delete them, and one request key keeps its choice", async t => {
  const { homeDirectory, withCatalog, project, other, post, origin } = await fixture(t);
  const scope = async (projectId: string) =>
    ((await (await fetch(origin + `/api/settings/projects/${projectId}/delete-scope`)).json()) as { default_output?: string }).default_output;
  const deletePath = (projectId: string) => `/api/settings/projects/${projectId}/delete`;
  const outputs = join(await realpath(homeDirectory), "outputs");
  const report = join(outputs, project.project_id, "report.md");
  // Nothing has written there yet, so there is no folder: nothing to ask. An empty folder is nothing to ask about either.
  assert.equal(await scope(project.project_id), "empty");
  await mkdir(dirname(report), { recursive: true });
  assert.equal(await scope(project.project_id), "empty");
  await writeFile(report, "the person's report\n");
  assert.equal(await scope(project.project_id), "has_files");

  // Neither keeping nor deleting: refused before anything changes.
  const refused = await post(deletePath(project.project_id), { delete_confirmed: true, idempotency_key: "output-files-other", output_files: "trash" });
  assert.equal(refused.status, 400);
  assert.equal((await refused.json() as { text_key: string }).text_key, "workbench.project-settings.error.choose-output");
  assert.equal(existsSync(project.database_path), true);
  assert.equal((await withCatalog({ homeDirectory }, catalog => catalog.listProjectDeletions())).length, 0, "nothing was deleted");

  // Kept: the files stay, the answer says where, and no step deletes them later.
  type Answer = { replayed: boolean; kept_output_directory?: string; deletion: { cleanup_state: string; owner_steps: Array<{ owner_id: string; state: string }> } };
  const keptBody = { delete_confirmed: true, idempotency_key: "output-files-kept", output_files: "keep" };
  const kept = await post(deletePath(project.project_id), keptBody);
  assert.equal(kept.status, 200);
  const keptAnswer = await kept.json() as Answer;
  assert.equal(keptAnswer.deletion.cleanup_state, "complete");
  assert.equal(keptAnswer.kept_output_directory, dirname(report));
  assert.equal(keptAnswer.deletion.owner_steps.some(step => step.owner_id === "project-output"), false);
  assert.equal(existsSync(project.database_path), false);
  assert.equal(await readFile(report, "utf8"), "the person's report\n");
  // The same key with the other choice is another request; giving no choice is keeping them, the same request.
  const changed = await post(deletePath(project.project_id), { ...keptBody, output_files: "delete" });
  assert.equal(changed.status, 400);
  assert.equal((await changed.json() as { code?: string }).code, "catalog.deletion_idempotency_conflict");
  assert.equal(await readFile(report, "utf8"), "the person's report\n");
  const replay = await post(deletePath(project.project_id), { delete_confirmed: true, idempotency_key: "output-files-kept" });
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), { ...keptAnswer, replayed: true });

  const copyOf = async (projectId: string) => {
    const at = join(vcsDerivedNamespace(join(outputs, projectId), "install-git"), "writer-1");
    await mkdir(at, { recursive: true }); await writeFile(join(at, "draft.md"), "a writer's copy\n");
    return at;
  };
  // The person had already chosen deletion when a second project started using this folder.
  const shared = await withCatalog({ homeDirectory }, catalog => catalog.createProject({ display_name: "Roadshow", actor_id: "test-user" }));
  const plan = join(outputs, shared.project_id, "plan.md");
  await mkdir(dirname(plan), { recursive: true });
  await writeFile(plan, "Friday");
  const sharedCopy = await copyOf(shared.project_id);
  assert.equal(await scope(shared.project_id), "has_files");
  await withCatalog({ homeDirectory }, catalog => linkOutputFolder(catalog, other.project_id, dirname(plan)));
  const choice = await scope(shared.project_id);
  const stale = { ...keptBody, output_files: "delete", idempotency_key: "output-files-shared" };
  const keptShared = await (await post(deletePath(shared.project_id), stale)).json() as Answer;
  assert.equal(keptShared.deletion.cleanup_state, "complete");
  assert.equal(existsSync(shared.database_path), false);
  assert.equal(await readFile(plan, "utf8"), "Friday");
  assert.equal(choice, "shared");
  assert.equal(keptShared.kept_output_directory, dirname(plan));
  assert.equal(keptShared.deletion.owner_steps.some(step => step.owner_id === "project-output"), false);

  // Deleted: the folder and the copies of it that writers worked in go with the project, another project's stay, and the same key without that choice is another request.
  const draft = join(outputs, other.project_id, "draft.md");
  await mkdir(dirname(draft), { recursive: true });
  await writeFile(draft, "a draft\n");
  const copy = await copyOf(other.project_id), neighbour = await copyOf(project.project_id);
  const deletedBody = { delete_confirmed: true, idempotency_key: "output-files-deleted", output_files: "delete" };
  const deleted = await post(deletePath(other.project_id), deletedBody);
  assert.equal(deleted.status, 200);
  const deletedAnswer = await deleted.json() as Answer;
  assert.equal(deletedAnswer.deletion.cleanup_state, "complete");
  assert.equal(deletedAnswer.kept_output_directory, undefined);
  assert.deepEqual(deletedAnswer.deletion.owner_steps.filter(step => step.owner_id === "project-output").map(step => step.state), ["complete"]);
  assert.equal(existsSync(dirname(draft)), false);
  assert.deepEqual([existsSync(copy), existsSync(neighbour)], [false, true], "only the copies of the deleted folder go");
  const kept2 = await post(deletePath(other.project_id), { ...deletedBody, output_files: "keep" });
  assert.equal(kept2.status, 400);
  assert.equal((await kept2.json() as { code?: string }).code, "catalog.deletion_idempotency_conflict");
  // The last link is gone. Replaying the old request must never schedule a fresh file deletion.
  assert.deepEqual(await (await post(deletePath(shared.project_id), stale)).json(), { ...keptShared, replayed: true });
  assert.equal(await readFile(plan, "utf8"), "Friday");
  assert.equal(await readFile(join(sharedCopy, "draft.md"), "utf8"), "a writer's copy\n");
});

test("project-runtime treats ENOENT during concurrent project deletion the same as SQLITE_CANTOPEN", async t => {
  const { project, localHost, origin, post } = await fixture(t);
  const readPaused = Promise.withResolvers<void>();
  const continueRead = Promise.withResolvers<void>();
  t.mock.method(localHost, "withProject", async () => {
    readPaused.resolve();
    await continueRead.promise;
    const error = Object.assign(new Error("project database disappeared"), { code: "ENOENT" });
    throw error;
  });
  const settingsPath = `${origin}/projects/${project.project_id}/settings/general?embed=1`;
  const read = fetch(settingsPath);
  try {
    await readPaused.promise;
    const deleted = await post(`/api/settings/projects/${project.project_id}/delete`, { delete_confirmed: true, idempotency_key: "enoent-race-delete" });
    assert.equal(deleted.status, 200);
  } finally {
    continueRead.resolve();
  }
  const response = await read;
  assert.equal(response.status, 404);
  assert.equal((await response.json() as { code?: string }).code, "catalog.project_not_found");
});

test("PR-08 / P2-08: project rename returns 400 on malformed percent-encoding instead of 500", async t => {
  const { post } = await fixture(t);
  const response = await post("/api/settings/projects/%zz/rename", { display_name: "新名称" });
  assert.equal(response.status, 400);
  assert.equal(((await response.json()) as { code?: string }).code, "host.request_path_invalid");
});

test("PR-08 / P0-14: ProjectDeletionService.deleteProject re-checks beforeEffect after async releaseProject", async t => {
  const { ProjectDeletionService } = await import("../apps/local-host/dist/project-deletion-service.js");
  const { homeDirectory, withCatalog, project, localHost } = await fixture(t);
  let revoked = false;
  const origClose = localHost.closeProject.bind(localHost);
  const service = new ProjectDeletionService(withCatalog, {
    isPanelAlive: () => false,
    isProjectBusy: () => false,
    releaseProject: async dbPath => {
      await origClose(dbPath);
      revoked = true;
    },
  });
  await assert.rejects(
    service.deleteProject(
      homeDirectory,
      { project_id: project.project_id, actor_id: "test-user", delete_confirmed: true, idempotency_key: "revoked-mid-release", output_files: "keep" },
      () => { if (revoked) throw new Error("REVOKED_DURING_RELEASE"); },
    ),
    /REVOKED_DURING_RELEASE/,
  );
  assert.equal(existsSync(project.database_path), true, "catalog delete must not run after revocation during releaseProject");
});
