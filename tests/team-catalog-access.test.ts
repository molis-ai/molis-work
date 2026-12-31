import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionPluginActions, PROJECT_WORKSPACE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PermissionCaller, PermissionCheckRequest } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { TeamProjectAccess, TeamSpaceStatus } from "@molis-ai/molis-work-contracts/platform/storage";
import { blueprintActions } from "@molis-ai/molis-work-contracts/services/blueprints";
import { actionErrorResponse, completeContentPackagePayload, contentPackageDraft, skillFromFolder } from "@molis-ai/molis-work-plugin-sdk";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { ensureStorageSpace, personalStorageSpace, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, PLUGIN_INSTALL_PERMISSIONS, pluginControlActions, pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { adoptContextJourney } from "../apps/local-host/dist/context-onboarding-service.js";
import { withContextJourneys } from "../apps/local-host/dist/context-onboarding-store.js";
import { installedPagesPort } from "../apps/local-host/dist/notifications/http.js";
import { pluginPermissionSettingsDoor } from "../apps/local-host/dist/board-permission.js";
import { bindTeamAi } from "../apps/local-host/dist/team-ai.js";
import { projectAccessFor, visibleProjects } from "../apps/local-host/dist/team-project-scope.js";
import { accountReplicaHome, accountSpace, bindTeamCatalogAuthority, prepareAccountReplicaHome, readCatalogAccess } from "../apps/local-host/dist/team-spaces.js";
import { installHostUiText } from "../apps/local-host/dist/ui-text-provider.js";
import { createLocalProjectSettingsHttp } from "../apps/local-host/dist/web-project-settings.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";

function teamFixture(t: { after(callback: () => void): void }) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "molis-team-access-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const team = teamStorageSpace("https://auth.example.test", "work", "team");
  ensureStorageSpace(home, team);
  const status: TeamSpaceStatus = {
    teamId: "team", role: "ADMIN", active: true, seatAssigned: true, syncEnabled: true, readOnly: false,
    limitBytes: 1000, usedBytes: 0, planCode: null, creditBalance: null,
    membershipId: "m", workbenchEpoch: 0, projectEpoch: "1".repeat(64), projectTemplate: { revision: 0, plugins: [] }, projectAccess: [], abilities: { invokeAI: true, manageAI: false, createProject: true, deleteProject: true, restoreProject: true, purgeProject: true, manageProjectPlugins: false },
  };
  return { home, status };
}

function policyDenied(error: unknown) {
  const reply = actionErrorResponse(error);
  assert.equal(reply.status, 403);
  assert.equal(reply.body.code, "TEAM_POLICY_DENIED");
  return true;
}

test("T2-03 effective team grants decide each operation and an unavailable status grants no writes", async t => {
  const { home, status } = teamFixture(t);
  const unbind = bindTeamCatalogAuthority(home, { assertCurrent() {}, readStatus: async () => status });
  t.after(unbind);
  const access = await readCatalogAccess(home);
  access.requireWritable();
  access.require("deleteProject");
  access.require("restoreProject");
  access.require("purgeProject");
  assert.throws(() => access.require("manageProjectPlugins", { projectId: "managed" }), policyDenied);
  assert.throws(() => access.require("manageProjectPlugins", { newProject: true }), policyDenied);
  assert.throws(() => access.require("restoreProject", { plugins: true }), policyDenied);
  const unbindFailed = bindTeamCatalogAuthority(home, { assertCurrent() {}, readStatus: async () => { throw new Error("Unavailable"); } });
  t.after(unbindFailed);
  const unavailable = await readCatalogAccess(home);
  assert.equal(unavailable.allows("deleteProject"), false);
  assert.throws(() => unavailable.require("deleteProject"), policyDenied);
  assert.throws(() => unavailable.requireWritable(), policyDenied);
  assert.throws(() => access.require("deleteProject"), policyDenied, "a previous lease cannot commit after replacement");
  assert.throws(() => access.requireWritable(), policyDenied, "a previous writable lease cannot commit after replacement");
});

test("T2-04 personal catalog behavior is independent of team policy", async t => {
  const home = mkdtempSync(join(tmpdir(), "molis-personal-access-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  ensureStorageSpace(home, personalStorageSpace("https://auth.example.test", "work", "member"));
  const access = await readCatalogAccess(home);
  access.requireWritable();
  access.require("deleteProject");
  access.require("restoreProject", { plugins: true });
  access.require("manageProjectPlugins", { projectId: "project-1" });
  access.require("manageProjectPlugins", { newProject: true });
});

test("local and runtime creation require a fresh create grant at catalog commit with no denied artifacts",async t=>{
  const {home,status}=teamFixture(t);
  let mode: "deny"|"withdraw"|"switch"|"allow" = "deny", reads=0;
  const unbind=bindTeamCatalogAuthority(home,{
    assertCurrent(){ if(mode==="switch" && reads>1) throw new Error("account changed"); },
    async readStatus(){
      reads++;
      return {...status,abilities:{...status.abilities,createProject:mode!=="deny" && (mode!=="withdraw" || reads===1)}};
    },
  });
  const catalog=await openMolisWorkProjectCatalog({homeDirectory:home});
  try {
    const files=()=>readdirSync(join(home,"projects"),{withFileTypes:true}).filter(f=>f.isDirectory()).map(f=>f.name).sort();
    const baseline=files();
    const input={display_name:"Team test",actor_id:"member"};
    const context={runtime_id:"codex",stable_work_context_id:"team-attempt",host_declares_stable:true};
    for(const attempt of ["deny","withdraw","switch"] as const) {
      mode=attempt;
      for(const run of [()=>catalog.createProject(input),()=>catalog.createProjectAndBindRuntimeContext({...input,context,idempotency_key:"team-create"})]) {
        reads=0;
        await assert.rejects(async()=>run(),policyDenied);
        assert.deepEqual(catalog.listProjects(),[]);
        assert.deepEqual(catalog.listRuntimeContextBindings(),[]);
        assert.deepEqual(files(),baseline);
      }
    }
    mode="allow";
    const created=await catalog.createProject(input);
    assert.equal(catalog.listProjects()[0]?.project_id,created.project_id);
  } finally {catalog.close();unbind();}
});

test("manager access is per project, independent from the team administrator role", async t => {
  const { home, status } = teamFixture(t);
  const projectAccess: TeamSpaceStatus["projectAccess"][number][] = [
    { projectId: "managed", role: "manager", responsible: 1, explicitRole: "manager", deleted: 0, epoch: 0, revision: 1 },
    { projectId: "viewed", role: "viewer", responsible: 0, explicitRole: null, deleted: 0, epoch: 0, revision: 1 },
  ];
  t.after(bindTeamCatalogAuthority(home, { assertCurrent() {}, readStatus: async () => ({ ...status, projectAccess }) }));
  const access = await readCatalogAccess(home);
  access.requireWritable("managed");
  assert.equal(access.allows("deleteProject", { projectId: "managed" }), true);
  for (const projectId of ["viewed", "hidden"]) {
    assert.throws(() => access.requireWritable(projectId), policyDenied);
    assert.throws(() => access.require("deleteProject", { projectId }), policyDenied);
  }
});

test("P1-4: read-only and revoked team spaces refuse write actions on personal and home scope", t => {
  const { home, status } = teamFixture(t);
  let current: TeamSpaceStatus | null = { ...status, readOnly: false };
  let revoked = false;
  const unbind = bindTeamCatalogAuthority(home, {
    assertCurrent() { if (revoked) throw new Error("revoked"); },
    currentStatus: () => current,
    readStatus: async () => { if (!current || revoked) throw new Error("revoked"); return current; },
  });
  t.after(unbind);
  const allows = projectAccessFor(home)!;
  const caller: PermissionCaller = { principal: { kind: "human", entry: "workbench" }, project_id: PERSONAL_SPACE_PROJECT_ID };
  const req = (scope: PermissionCheckRequest["scope"], effect: PermissionCheckRequest["effect"]): PermissionCheckRequest => ({
    scope, subject: { kind: "plugin", pluginUuid: "p" }, caller, capability: "test:cap", effect,
  });

  // Active non-readOnly team allows reads and writes on both personal and home scope.
  for (const scope of [{ kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }, { kind: "home" }] as const) {
    assert.equal(allows(req(scope, "read")), true);
    assert.equal(allows(req(scope, "local_write")), true);
  }

  // Read-only team allows reads on personal and home scope, but refuses all non-read effects.
  current = { ...status, readOnly: true };
  for (const scope of [{ kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }, { kind: "home" }] as const) {
    assert.equal(allows(req(scope, "read")), true);
    assert.equal(allows(req(scope, "local_write")), false);
    assert.equal(allows(req(scope, "external_send")), false);
    assert.equal(allows(req(scope, "exec")), false);
  }

  // Revoked team refuses both reads and writes on personal and home scope.
  revoked = true;
  current = { ...status, readOnly: false };
  for (const scope of [{ kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }, { kind: "home" }] as const) {
    assert.equal(allows(req(scope, "read")), false);
    assert.equal(allows(req(scope, "local_write")), false);
  }

  // Wrong teamId or absent status also fails closed on personal and home scope.
  revoked = false;
  current = { ...status, teamId: "other-team", readOnly: false };
  assert.equal(allows(req({ kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }, "read")), false);
  assert.equal(allows(req({ kind: "home" }, "local_write")), false);
  current = null;
  assert.equal(allows(req({ kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }, "read")), false);
  assert.equal(allows(req({ kind: "home" }, "local_write")), false);
});

test("P1-5: ADMIN/OWNER who is only editor/viewer on Project P cannot install, disable, or toggle plugins in P or leave unmanaged partitions", async t => {
  const { home, status } = teamFixture(t);
  const projectAccess: TeamProjectAccess[] = [];
  const currentStatus = (): TeamSpaceStatus => ({
    ...status,
    role: "ADMIN",
    projectAccess,
    abilities: { ...status.abilities, manageProjectPlugins: true },
  });
  t.after(bindTeamCatalogAuthority(home, {
    assertCurrent() {},
    currentStatus,
    readStatus: async () => currentStatus(),
  }));

  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  t.after(() => host.close());
  const catalogAccess = host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
  host.configurePersonalPlanning(home, catalogAccess.withCatalog);
  await catalogAccess.warm();

  const created = await catalogAccess.withCatalog({ homeDirectory: home }, async catalog => {
    const m1 = await catalog.createProject({ display_name: "Managed 1", actor_id: LOCAL_PERSON_ACTOR_ID });
    const m2 = await catalog.createProject({ display_name: "Managed 2", actor_id: LOCAL_PERSON_ACTOR_ID });
    const editor = await catalog.createProject({ display_name: "Editor Only", actor_id: LOCAL_PERSON_ACTOR_ID });
    const viewer = await catalog.createProject({ display_name: "Viewer Only", actor_id: LOCAL_PERSON_ACTOR_ID });
    return { m1, m2, editor, viewer };
  });
  projectAccess.push(
    { projectId: created.m1.project_id, role: "manager", explicitRole: "manager", responsible: 1, deleted: 0, epoch: 0, revision: 1 },
    { projectId: created.m2.project_id, role: "manager", explicitRole: "manager", responsible: 0, deleted: 0, epoch: 0, revision: 1 },
    { projectId: created.editor.project_id, role: "editor", explicitRole: "editor", responsible: 0, deleted: 0, epoch: 0, revision: 1 },
    { projectId: created.viewer.project_id, role: "viewer", explicitRole: "viewer", responsible: 0, deleted: 0, epoch: 0, revision: 1 },
  );

  // Per-project CatalogAccess check: manager allowed, editor/viewer/hidden refused.
  const access = await readCatalogAccess(home);
  assert.equal(access.allows("manageProjectPlugins", { projectId: created.m1.project_id }), true);
  assert.equal(access.allows("manageProjectPlugins", { projectId: created.editor.project_id }), false);
  assert.equal(access.allows("manageProjectPlugins", { projectId: created.viewer.project_id }), false);
  assert.throws(() => access.require("manageProjectPlugins", { projectId: created.editor.project_id }), policyDenied);
  assert.throws(() => access.require("manageProjectPlugins", { projectId: created.viewer.project_id }), policyDenied);

  // GET /api/settings/project-plugins reflects per-project manageability.
  installHostUiText();
  const settingsHttp = createLocalProjectSettingsHttp(catalogAccess.withCatalog);
  const server = createServer((req, res) => {
    void runWithLocale("en", () => settingsHttp.handle(req, res, new URL(req.url!, "http://127.0.0.1"), home, 4, {
      isPanelAlive: () => false, isProjectBusy: () => false, releaseProject: async () => {},
    }, async () => { throw new Error("unused"); })).catch(error => {
      res.statusCode = 500;
      res.end(error instanceof Error ? error.stack ?? error.message : String(error));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const pluginsResponse = await fetch(`http://127.0.0.1:${addr.port}/api/settings/project-plugins`);
  assert.equal(pluginsResponse.status, 200);
  const listed = ((await pluginsResponse.json()) as { projects: Array<{ project_id: string; canManagePlugins: boolean }> }).projects;
  const canManageById = new Map(listed.map(row => [row.project_id, row.canManagePlugins]));
  assert.equal(canManageById.get(PERSONAL_SPACE_PROJECT_ID), true);
  assert.equal(canManageById.get(created.m1.project_id), true);
  assert.equal(canManageById.get(created.m2.project_id), true);
  assert.equal(canManageById.get(created.editor.project_id), false);
  assert.equal(canManageById.get(created.viewer.project_id), false);

  const skillId = "2b5e6c27-adfc-43cc-94c1-2c66accc9b4d";
  const skillMd = ["---", "name: review", "description: Use when checking team boundaries.", "applies_to: both", "---", "", "Steps.\n"].join("\n");
  const makeBundle = (scope: "home" | "project", body: string) => ({
    payload: completeContentPackagePayload(contentPackageDraft({
      plugin_uuid: skillId, name: scope === "home" ? "Review Pack" : "Project Review Pack", scope,
      skills: [skillFromFolder(new Map([["SKILL.md", Buffer.from(skillMd + body)]]))],
    }), { publisher_id: "Example" }),
  });

  const personFor = (projectId: string) => ({
    actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const,
    principal: { kind: "human" as const, entry: "workbench" as const },
    project_id: projectId, permissions: PLUGIN_INSTALL_PERMISSIONS,
    user_action: { source: "management" as const, conversation_ref: "p1-5", message_ref: "confirm" },
  });
  const refOf = (record: { project_id: string; database_path: string }) =>
    molisWorkHostProjectReference({ projectId: record.project_id, databasePath: record.database_path });
  const m1Ref = refOf(created.m1), editorRef = refOf(created.editor);

  // 1. Editor cannot toggle plugins on Project E via partitions.plugins.set@1.
  const pages = builtinPluginUuid("pages");
  const editorPerson = await host.localPersonContext(editorRef);
  await assert.rejects(
    host.actionClient(editorRef).invoke(editorPerson, { ...partitionPluginActions.set, provider_id: PROJECT_WORKSPACE_PROVIDER_ID }, {
      changes: [{ plugin_id: pages, enabled: true }],
    }),
    policyDenied,
  );

  // 2. Editor cannot install a package into Project E.
  await host.withProject(editorRef, async () => {
    const client = host.actionClient(editorRef), person = personFor(created.editor.project_id);
    const preview = await client.invoke(person, { capability_id: pluginInstallActions.preview.capability_id }, { bundle: makeBundle("project", "Initial.\n") }) as { preview_id: string };
    await assert.rejects(
      client.invoke(person, { capability_id: pluginInstallActions.confirm.capability_id }, { preview_id: preview.preview_id, consent: true }),
      policyDenied,
    );
  });

  // 3. Install a personal Skill pack from Managed 1 (runs in every partition without a member row in Editor).
  await host.withProject(m1Ref, async () => {
    const client = host.actionClient(m1Ref), person = personFor(created.m1.project_id);
    const preview = await client.invoke(person, { capability_id: pluginInstallActions.preview.capability_id }, { bundle: makeBundle("home", "Personal.\n") }) as { preview_id: string };
    await client.invoke(person, { capability_id: pluginInstallActions.confirm.capability_id }, { preview_id: preview.preview_id, consent: true });
  });

  // 4. Editor cannot disable a non-member personal Skill pack in Project E (requires manageProjectPlugins on E).
  await host.withProject(editorRef, async () => {
    const client = host.actionClient(editorRef), person = personFor(created.editor.project_id);
    await assert.rejects(
      client.invoke(person, pluginControlActions.disable, { plugin_id: skillId }),
      policyDenied,
    );
  });

  // 5. Add the personal Skill pack to M2, Editor, Viewer, and personal; replacing it with a project-scoped
  //    pack in Managed 1 must leave M2 & personal, but NEVER modify Editor or Viewer.
  await catalogAccess.withCatalog({ homeDirectory: home }, catalog => {
    for (const id of [PERSONAL_SPACE_PROJECT_ID, created.m2.project_id, created.editor.project_id, created.viewer.project_id]) {
      if (!catalog.projectPluginMembership(id).plugins.includes(skillId)) {
        catalog.addProjectPlugin({ project_id: id, plugin_id: skillId, actor_id: LOCAL_PERSON_ACTOR_ID });
      }
    }
  });

  // P1-6: editor on Project E cannot disable, enable, or uninstall an ALREADY-MEMBER package via controlPackageInProject.
  await host.withProject(editorRef, async () => {
    const client = host.actionClient(editorRef), person = personFor(created.editor.project_id);
    const { plugins } = await client.invoke(person, pluginInstallActions.installed, {}) as {
      plugins: Array<{ plugin_id: string; install_id: string; installation_generation: string; manifest_digest: string }>;
    };
    const row = plugins.find(item => item.plugin_id === skillId);
    assert.ok(row, "skill pack should be listed as installed in Project E");
    await assert.rejects(
      client.invoke(person, pluginControlActions.disable, { plugin_id: skillId }),
      policyDenied,
    );
    await assert.rejects(
      client.invoke(person, pluginControlActions.enable, {
        plugin_id: skillId,
        expected_installation: { scope: "project", install_id: row.install_id, installation_generation: row.installation_generation, manifest_digest: row.manifest_digest },
      }),
      policyDenied,
    );
    await assert.rejects(
      pluginPermissionSettingsDoor.enter(person, null, entry =>
        client.invoke(entry, pluginControlActions.uninstall, {
          plugin_id: skillId,
          keep_data: false,
          target: { install_id: row.install_id, installation_generation: row.installation_generation, manifest_digest: row.manifest_digest },
        })),
      policyDenied,
    );
  });
  await host.withProject(m1Ref, async () => {
    const client = host.actionClient(m1Ref), person = personFor(created.m1.project_id);
    const preview = await client.invoke(person, { capability_id: pluginInstallActions.preview.capability_id }, { bundle: makeBundle("project", "Replaced.\n") }) as { preview_id: string };
    await client.invoke(person, { capability_id: pluginInstallActions.confirm.capability_id }, { preview_id: preview.preview_id, consent: true });
  });
  const afterReplace = await catalogAccess.withCatalog({ homeDirectory: home }, catalog => ({
    m1: catalog.projectPluginMembership(created.m1.project_id).plugins.includes(skillId),
    m2: catalog.projectPluginMembership(created.m2.project_id).plugins.includes(skillId),
    personal: catalog.projectPluginMembership(PERSONAL_SPACE_PROJECT_ID).plugins.includes(skillId),
    editor: catalog.projectPluginMembership(created.editor.project_id).plugins.includes(skillId),
    viewer: catalog.projectPluginMembership(created.viewer.project_id).plugins.includes(skillId),
  }));
  assert.deepEqual(afterReplace, { m1: true, m2: false, personal: false, editor: true, viewer: true });
});

test("P1-7: direct human workbench project creation via catalog, onboarding, and blueprint immediately grants visibility and write access", async t => {
  const installation = realpathSync(mkdtempSync(join(tmpdir(), "molis-team-p1-7-")));
  t.after(() => rmSync(installation, { recursive: true, force: true }));
  const lease = {
    userId: "alice", authOrigin: "https://auth.example.test", applicationId: "work",
    signal: new AbortController().signal, assertCurrent() {}, accessToken: async () => "token",
  };
  const [, home] = [undefined, "team"].map(teamId => {
    const space = accountSpace(lease as never, teamId), directory = accountReplicaHome(installation, lease as never, space);
    prepareAccountReplicaHome(installation, directory);
    ensureStorageSpace(directory, space);
    return directory;
  }) as [string, string];
  const projectAccess: TeamProjectAccess[] = [];
  const status: TeamSpaceStatus = {
    teamId: "team", role: "ADMIN", active: true, seatAssigned: true, syncEnabled: true, readOnly: false,
    limitBytes: 1000, usedBytes: 0, planCode: null, creditBalance: null,
    membershipId: "m", workbenchEpoch: 0, projectEpoch: "1".repeat(64), projectTemplate: { revision: 0, plugins: [] }, projectAccess,
    abilities: { invokeAI: true, manageAI: false, createProject: true, deleteProject: true, restoreProject: true, purgeProject: true, manageProjectPlugins: false },
  };
  const currentStatus = (): TeamSpaceStatus => ({ ...status, projectAccess });
  const createdIds: string[] = [];
  t.after(bindTeamCatalogAuthority(home, {
    assertCurrent() {},
    currentStatus,
    readStatus: async () => currentStatus(),
    created(projectId) {
      createdIds.push(projectId);
      if (!projectAccess.some(p => p.projectId === projectId)) {
        projectAccess.push({ projectId, role: "manager", explicitRole: "manager", responsible: 1, deleted: 0, epoch: 0, revision: 0 });
      }
    },
  }));
  t.after(bindTeamAi(home, installation, { lease: lease as never, teamId: "team", assertCurrent() {} }));

  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  t.after(() => host.close());
  const catalogAccess = host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
  host.configurePersonalPlanning(home, catalogAccess.withCatalog);
  await catalogAccess.warm();

  // 1. Delegated or judgment callers must NEVER trigger catalogAuthorities.created(project_id) (S-auth isDirectHuman).
  const delegated = await catalogAccess.withCatalog({ homeDirectory: home }, catalog =>
    catalog.createProject({ display_name: "Delegated", actor_id: LOCAL_PERSON_ACTOR_ID }, undefined, {
      principal: { kind: "human", entry: "workbench" }, project_id: null,
      delegated_by: "plugin-delegate",
    }),
  );
  const judged = await catalogAccess.withCatalog({ homeDirectory: home }, catalog =>
    catalog.createProject({ display_name: "Judged", actor_id: LOCAL_PERSON_ACTOR_ID }, undefined, {
      principal: { kind: "human", entry: "workbench" }, project_id: null,
      judgment_use: { use_id: "judgment-1" },
    }),
  );
  assert.deepEqual([...createdIds], []);
  assert.deepEqual(
    visibleProjects(home, await catalogAccess.withCatalog({ homeDirectory: home }, c => c.listProjects())).map(p => p.project_id),
    [],
  );
  assert.ok(delegated.project_id && judged.project_id);

  // 2. Onboarding project creation with direct human workbench author immediately grants creator access.
  const journeyId = randomUUID();
  withContextJourneys(home, store => store.create(journeyId));
  const onboardingAuthor: PermissionCaller = { principal: { kind: "human", entry: "workbench" }, project_id: null };
  const adopted = await adoptContextJourney(home, journeyId, { title: "Onboarding Team Project", blank: true }, {
    withCatalog: catalogAccess.withCatalog,
    actions: async (_home, projectId) => {
      const record = await catalogAccess.withCatalog({ homeDirectory: home }, c => c.getProject(projectId));
      const ref = molisWorkHostProjectReference({ projectId: record.project_id, databasePath: record.database_path });
      const who = await host.localPersonContext(ref);
      return bindActionClient(host.actionClient(ref), () => who);
    },
  }, { beforeEffect: async () => {}, assertCurrent() {}, author: onboardingAuthor });
  assert.equal(adopted.phase, "complete");
  const onboardedId = adopted.project_id!;
  assert.ok(createdIds.includes(onboardedId));
  const allows = projectAccessFor(home)!;
  assert.equal(allows({
    scope: { kind: "partition", partitionId: onboardedId }, subject: { kind: "plugin", pluginUuid: "p" },
    caller: onboardingAuthor, capability: "test:write", effect: "local_write",
  }), true);
  assert.ok((await readCatalogAccess(home)).allows("deleteProject", { projectId: onboardedId }));

  // 3. Blueprint adoption creating a new team project passes real PermissionCaller so creator gets immediate access.
  const homeCaller = await host.localPersonContext();
  const homeClient = bindActionClient(host.homeActionClient(), () => homeCaller);
  const title = { literal: "Team Scene" };
  const { draft } = await homeClient.invoke(blueprintActions.draftSave, {
    expected_revision: null,
    blueprint: {
      title, purpose: { audience: title, work: title, inputs: title, outputs: title, first_result: title },
      parts: [
        { part_id: "engine", layer: "project", required: true, proposal: { kind: "setting", key: "projects.runtime", value: "prologue" } },
        { part_id: "note", layer: "project", required: false, proposal: { kind: "content", type: "notes.outline.v1", body: {} } },
      ],
      steps: [{ step_id: "prepare", title, part_ids: ["engine", "note"] }],
      example_task: { title, input: title, step_ids: ["prepare"], result: { part_id: "note", location: title } },
    },
  });
  const preview = await homeClient.invoke(blueprintActions.preview, {
    source: draft.source, target: { kind: "new_project", display_name: "Blueprint Team Project" }, part_ids: ["engine"],
  });
  const applied = await homeClient.invoke(blueprintActions.apply, {
    preview_id: preview.preview_id, part_ids: ["engine"], request_id: "bp-team-create",
  });
  if (applied.target.kind !== "project") assert.fail("expected blueprint adoption target to be a project");
  const blueprintProjectId = applied.target.project_id;
  assert.ok(createdIds.includes(blueprintProjectId));
  assert.equal(allows({
    scope: { kind: "partition", partitionId: blueprintProjectId }, subject: { kind: "plugin", pluginUuid: "p" },
    caller: homeCaller, capability: "test:write", effect: "local_write",
  }), true);
  const visibleIds = visibleProjects(home, await catalogAccess.withCatalog({ homeDirectory: home }, c => c.listProjects())).map(p => p.project_id);
  assert.deepEqual(visibleIds.sort(), [blueprintProjectId, onboardedId].sort());
});

test("P1-8: zero-project active team member can toggle plugins on team personal workbench, and is refused when read-only or revoked", async t => {
  const { home, status } = teamFixture(t);
  let readOnly = false;
  let revoked = false;
  const currentStatus = (): TeamSpaceStatus => ({
    ...status,
    role: "MEMBER",
    active: !readOnly,
    readOnly,
    projectAccess: [],
    abilities: {
      invokeAI: false, manageAI: false, createProject: false, deleteProject: false,
      restoreProject: false, purgeProject: false, manageProjectPlugins: false,
    },
  });
  t.after(bindTeamCatalogAuthority(home, {
    assertCurrent() { if (revoked) throw new Error("revoked"); },
    currentStatus,
    readStatus: async () => { if (revoked) throw new Error("revoked"); return currentStatus(); },
  }));

  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  t.after(() => host.close());
  const catalogAccess = host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
  host.configurePersonalPlanning(home, catalogAccess.withCatalog);
  await catalogAccess.warm();

  const personal = await catalogAccess.withCatalog({ homeDirectory: home }, c => c.ensurePersonalSpace(LOCAL_PERSON_ACTOR_ID));
  const personalRef = molisWorkHostProjectReference({ projectId: PERSONAL_SPACE_PROJECT_ID, databasePath: personal.database_path });
  const pages = builtinPluginUuid("pages");
  const setAction = { ...partitionPluginActions.set, provider_id: PROJECT_WORKSPACE_PROVIDER_ID };

  // Active zero-project team member can enable and disable a plugin on "personal".
  assert.equal((await readCatalogAccess(home)).allows("manageProjectPlugins", { projectId: PERSONAL_SPACE_PROJECT_ID }), true);
  assert.equal((await readCatalogAccess(home)).allows("manageProjectPlugins", { projectId: "other-project" }), false);
  const caller = await host.localPersonContext(personalRef);
  const enabled = await host.actionClient(personalRef).invoke(caller, setAction, {
    changes: [{ plugin_id: pages, enabled: true }],
  }) as { plugins: string[] };
  assert.ok(enabled.plugins.includes(pages));

  // Read-only team space refuses toggling plugins on "personal".
  readOnly = true;
  assert.equal((await readCatalogAccess(home)).allows("manageProjectPlugins", { projectId: PERSONAL_SPACE_PROJECT_ID }), false);
  await assert.rejects(
    host.actionClient(personalRef).invoke(caller, setAction, { changes: [{ plugin_id: pages, enabled: false }] }),
    (error: unknown) => actionErrorResponse(error).status === 403,
  );

  // Revoked team space also refuses toggling plugins on "personal".
  readOnly = false;
  revoked = true;
  assert.equal((await readCatalogAccess(home)).allows("manageProjectPlugins", { projectId: PERSONAL_SPACE_PROJECT_ID }), false);
  await assert.rejects(
    host.actionClient(personalRef).invoke(caller, setAction, { changes: [{ plugin_id: pages, enabled: false }] }),
    (error: unknown) => actionErrorResponse(error).status === 403,
  );
});

test("P2-2③: local partition/project list ports exclude pending-cleanup revoked team projects", async t => {
  const { home, status } = teamFixture(t);
  const projectAccess: TeamProjectAccess[] = [];
  const currentStatus = (): TeamSpaceStatus => ({ ...status, projectAccess });
  t.after(bindTeamCatalogAuthority(home, {
    assertCurrent() {},
    currentStatus,
    readStatus: async () => currentStatus(),
  }));

  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  t.after(() => host.close());
  const catalogAccess = host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
  host.configurePersonalPlanning(home, catalogAccess.withCatalog);
  await catalogAccess.warm();

  const pages = builtinPluginUuid("pages");
  const { kept, revokedProject } = await catalogAccess.withCatalog({ homeDirectory: home }, async catalog => {
    const kept = await catalog.createProject({ display_name: "Visible", actor_id: LOCAL_PERSON_ACTOR_ID });
    const revokedProject = await catalog.createProject({ display_name: "Revoked Pending Cleanup", actor_id: LOCAL_PERSON_ACTOR_ID });
    catalog.addProjectPlugin({ project_id: revokedProject.project_id, plugin_id: pages, actor_id: LOCAL_PERSON_ACTOR_ID });
    return { kept, revokedProject };
  });
  // Only `kept` has an active grant; `revokedProject` stays on disk pending deferred cleanup.
  projectAccess.push({ projectId: kept.project_id, role: "manager", explicitRole: "manager", responsible: 1, deleted: 0, epoch: 0, revision: 1 });

  const partitions = await host.partitions();
  assert.deepEqual(partitions.map(p => p.project_id).sort(), [kept.project_id, PERSONAL_SPACE_PROJECT_ID].sort());

  const closed = await host.closedProjects();
  assert.equal(closed.some(ref => ref.project_id === revokedProject.project_id), false);
  assert.equal(closed.some(ref => ref.project_id === kept.project_id), true);

  const notificationPages = await installedPagesPort(catalogAccess.withCatalog, home)();
  assert.equal(notificationPages.includes(pages), false);

  await catalogAccess.warm();
  assert.equal(catalogAccess.projectCount, 1);
});

test("P1-A: controlPackageInProject rejects mid-flight viewer demotion and readOnly changes across async and sync boundaries without mutating state", async t => {
  const { home, status } = teamFixture(t);
  const projectAccess: TeamProjectAccess[] = [];
  let syncRole: TeamProjectAccess["role"] = "manager";
  let syncReadOnly = false;
  let asyncRead = 0;
  let demoteReadOn = 0;
  let readOnlyOn = 0;
  const makeStatus = (role: TeamProjectAccess["role"], readOnly: boolean): TeamSpaceStatus => ({
    ...status,
    role: "ADMIN",
    readOnly,
    projectAccess: projectAccess.map(entry => ({ ...entry, role })),
    abilities: { ...status.abilities, manageProjectPlugins: true },
  });
  t.after(bindTeamCatalogAuthority(home, {
    assertCurrent() {},
    currentStatus: () => makeStatus(syncRole, syncReadOnly),
    readStatus: async () => {
      asyncRead++;
      const role = demoteReadOn > 0 && asyncRead >= demoteReadOn ? "viewer" : "manager";
      const readOnly = readOnlyOn > 0 && asyncRead >= readOnlyOn;
      return makeStatus(role, readOnly);
    },
  }));

  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  t.after(() => host.close());
  const catalogAccess = host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
  host.configurePersonalPlanning(home, catalogAccess.withCatalog);
  await catalogAccess.warm();

  const managed = await catalogAccess.withCatalog({ homeDirectory: home }, catalog =>
    catalog.createProject({ display_name: "Managed TOCTOU", actor_id: LOCAL_PERSON_ACTOR_ID }),
  );
  projectAccess.push({
    projectId: managed.project_id, role: "manager", explicitRole: "manager", responsible: 1, deleted: 0, epoch: 0, revision: 1,
  });

  const skillId = "79f1d0b5-7fd2-46c2-90c8-5bf94309d36c";
  const skillMd = ["---", "name: guard", "description: Checks live team policy.", "applies_to: both", "---", "", "Body.\n"].join("\n");
  const bundle = {
    payload: completeContentPackagePayload(contentPackageDraft({
      plugin_uuid: skillId, name: "TOCTOU Skill Pack", scope: "project",
      skills: [skillFromFolder(new Map([["SKILL.md", Buffer.from(skillMd)]]))],
    }), { publisher_id: "Example" }),
  };
  const ref = molisWorkHostProjectReference({ projectId: managed.project_id, databasePath: managed.database_path });
  const person = {
    actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const,
    principal: { kind: "human" as const, entry: "workbench" as const },
    project_id: managed.project_id, permissions: PLUGIN_INSTALL_PERMISSIONS,
    user_action: { source: "management" as const, conversation_ref: "p1-a", message_ref: "confirm" },
  };
  const disabledIds = () => catalogAccess.withCatalog({ homeDirectory: home }, c => c.disabledPartitionPlugins(managed.project_id));
  const rowOf = async (client: ReturnType<MolisWorkLocalHost["actionClient"]>) => {
    const { plugins } = await client.invoke(person, pluginInstallActions.installed, {}) as {
      plugins: Array<{ plugin_id: string; state: string; install_id: string; installation_generation: string; manifest_digest: string }>;
    };
    return plugins.find(item => item.plugin_id === skillId);
  };

  await host.withProject(ref, async () => {
    const client = host.actionClient(ref);
    const preview = await client.invoke(person, { capability_id: pluginInstallActions.preview.capability_id }, { bundle }) as { preview_id: string };
    await client.invoke(person, { capability_id: pluginInstallActions.confirm.capability_id }, { preview_id: preview.preview_id, consent: true });
    assert.equal((await rowOf(client))?.state, "running");
    assert.deepEqual(await disabledIds(), []);

    // 1. Mid-flight async readStatus() demotion to viewer during disable (same account lease & stale syncStatus).
    asyncRead = 0; demoteReadOn = 2; readOnlyOn = 0;
    await assert.rejects(client.invoke(person, pluginControlActions.disable, { plugin_id: skillId }), policyDenied);
    assert.ok(asyncRead >= 2, "disable must re-read team status across async boundaries");
    assert.equal((await rowOf(client))?.state, "running", "refused disable must leave plugin running");
    assert.deepEqual(await disabledIds(), [], "refused disable must not persist catalog disabled switch");

    // Disable cleanly as manager so we can test enable and uninstall TOCTOU windows.
    asyncRead = 0; demoteReadOn = 0; readOnlyOn = 0;
    await client.invoke(person, pluginControlActions.disable, { plugin_id: skillId });
    const disabledRow = await rowOf(client);
    assert.equal(disabledRow?.state, "disabled");
    assert.deepEqual(await disabledIds(), [skillId]);
    const expected = {
      scope: "project" as const,
      install_id: disabledRow!.install_id,
      installation_generation: disabledRow!.installation_generation,
      manifest_digest: disabledRow!.manifest_digest,
    };

    // 2. Mid-flight async readStatus() flip to readOnly inside enable lifecycle (after initial entry & runtime open).
    asyncRead = 0; demoteReadOn = 0; readOnlyOn = 4;
    await assert.rejects(
      client.invoke(person, pluginControlActions.enable, { plugin_id: skillId, expected_installation: expected }),
      policyDenied,
    );
    assert.ok(asyncRead >= 4, "enable must re-read team status inside lifecycle before commit");
    assert.equal((await rowOf(client))?.state, "disabled", "refused enable must roll back to disabled");
    assert.deepEqual(await disabledIds(), [skillId], "refused enable must keep catalog disabled switch");

    // 3. Mid-flight async readStatus() demotion to viewer during uninstall (same account lease & stale syncStatus).
    asyncRead = 0; demoteReadOn = 2; readOnlyOn = 0;
    await assert.rejects(
      pluginPermissionSettingsDoor.enter(person, null, entry =>
        client.invoke(entry, pluginControlActions.uninstall, {
          plugin_id: skillId,
          keep_data: false,
          target: {
            install_id: disabledRow!.install_id,
            installation_generation: disabledRow!.installation_generation,
            manifest_digest: disabledRow!.manifest_digest,
          },
        })),
      policyDenied,
    );
    assert.ok(asyncRead >= 2, "uninstall must re-read team status across async boundaries");
    assert.equal((await rowOf(client))?.state, "disabled", "refused uninstall must leave installation intact");
    assert.deepEqual(await disabledIds(), [skillId]);

    // 4. Synchronous currentStatus() demotion & readOnly checks (same account lease, readStatus() still allows).
    asyncRead = 0; demoteReadOn = 0; readOnlyOn = 0;
    const snapshot = await readCatalogAccess(home);
    snapshot.require("manageProjectPlugins", { projectId: managed.project_id });
    syncRole = "viewer";
    assert.throws(() => snapshot.require("manageProjectPlugins", { projectId: managed.project_id }), policyDenied);
    syncRole = "manager"; syncReadOnly = true;
    assert.throws(() => snapshot.require("manageProjectPlugins", { projectId: managed.project_id }), policyDenied);
    syncReadOnly = false;

    // 5. Synchronous currentStatus() flip to viewer mid-flight during enable (while readStatus() still returns manager).
    let checks = 0;
    await assert.rejects(
      client.invoke({
        ...person,
        validate_authority: async () => {
          checks++;
          if (checks >= 2) syncRole = "viewer";
        },
      }, pluginControlActions.enable, { plugin_id: skillId, expected_installation: expected }),
      policyDenied,
    );
    syncRole = "manager";
    assert.equal((await rowOf(client))?.state, "disabled", "sync demotion during enable must leave plugin disabled");
    assert.deepEqual(await disabledIds(), [skillId]);

    // 6. Synchronous currentStatus() flip to readOnly mid-flight during uninstall (while readStatus() still returns writable).
    let syncChecks = 0;
    await assert.rejects(
      pluginPermissionSettingsDoor.enter(person, null, entry =>
        client.invoke({
          ...entry,
          assert_authority_current: () => {
            syncChecks++;
            if (syncChecks >= 3) syncReadOnly = true;
          },
        }, pluginControlActions.uninstall, {
          plugin_id: skillId,
          keep_data: false,
          target: {
            install_id: disabledRow!.install_id,
            installation_generation: disabledRow!.installation_generation,
            manifest_digest: disabledRow!.manifest_digest,
          },
        })),
      policyDenied,
    );
    syncReadOnly = false;
    assert.equal((await rowOf(client))?.state, "disabled", "sync readOnly during uninstall must leave installation intact");
    assert.deepEqual(await disabledIds(), [skillId]);
  });
});
