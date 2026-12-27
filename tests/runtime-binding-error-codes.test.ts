import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import type { MolisWorkProjectCatalog } from "@molis-ai/molis-work-app-local-host";
import type { RuntimeWorkContext } from "@molis-ai/molis-work-app-local-host/testing";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// T-057: five of the private work context's declared refusal codes had no test at all. Each one is reached through the catalog's public
// API only; the code (never the Chinese sentence nor an HTTP status) is what these cases pin.
const refused = (code: string) => (error: unknown) => {
  assert.ok(error instanceof ActionError, String(error));
  assert.equal(error.code, code);
  return true;
};
// BL-969: a broken stored relation is our own data error, so the public error exit answers 500, never a 400 the caller could fix.
const brokenRelation = (error: unknown) => {
  refused("work.context.project_relation_missing")(error);
  assert.equal(actionHttpStatus(error), 500);
  return true;
};

const scope = { kind: "personal", id: "private-work-context" } as const;
const access = { actor_id: "binding-code-test", scope };

const session = (id: string): RuntimeWorkContext => ({ runtime_id: "codex", stable_work_context_id: id, host_declares_stable: true });
// SSC-22: a Runtime context carries a folder's path only; the folder's row is found by that path, and its id is not made from it.
const rowAt = (catalog: MolisWorkProjectCatalog, canonicalPath: string) =>
  catalog.listWorkspaceDirectory().find((record) => record.canonical_path === canonicalPath)!.workspace_id;

async function withCatalog<T>(run: (catalog: MolisWorkProjectCatalog, directory: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-binding-errors-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: join(directory, "home", ".molis-work") });
  try {
    return await run(catalog, directory);
  } finally {
    catalog.close();
    await rm(directory, { recursive: true, force: true });
  }
}

test("RAC-1520 BL-969 a binding whose Ledger relation is gone or points outside projects is refused, never guessed", async () => {
  await withCatalog(async (catalog) => {
    const project = await catalog.createProject({ display_name: "Alpha", actor_id: "owner" });
    catalog.bindRuntimeContext({ context: session("relation-missing"), project_id: project.project_id, actor_id: "runtime-codex" });
    const bindingId = catalog.listRuntimeContextBindings()[0]!.binding_id;
    const db = openTestSqlite(catalog.databasePath);
    try {
      const ledger = createContextLedger(db, { authorize: () => true });
      const key = `work.binding_project:${bindingId}`;
      const source = { module: "private-work-context" as const, object_type: "runtime-context", id: bindingId, version: null, scope };
      const projectTarget = { module: "projects" as const, object_type: "project", id: project.project_id, version: null, scope, project_id: project.project_id };
      // (a) control: while the edge is there, the binding resolves to its project.
      assert.equal(catalog.resolveRuntimeContext(session("relation-missing")).project?.project_id, project.project_id);
      ledger.commands.remove(access, key, "test.relation_removed", new Date().toISOString());
      // (b)(c) the edge is gone: reading the binding refuses instead of guessing a project.
      assert.throws(() => catalog.resolveRuntimeContext(session("relation-missing")), brokenRelation);
      assert.throws(() => catalog.listRuntimeContextBindings(), brokenRelation);
      assert.equal(ledger.query.get(access, key) ?? null, null, "the refusal writes no relation back");
      // (d)(e) the edge now points into another module: still not a project relation.
      ledger.commands.put(access, { key, type: "work.binding_project", source,
        target: { module: "plugins", plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", object_type: "goal", id: "goal-1", version: null, scope, project_id: project.project_id },
        cause: "test.relation_retargeted", recorded_at: new Date().toISOString() });
      assert.throws(() => catalog.resolveRuntimeContext(session("relation-missing")), brokenRelation);
      assert.throws(() => catalog.listRuntimeContextBindings(), brokenRelation);
      assert.equal(ledger.query.get(access, key)?.target.module, "plugins", "the refusal does not rewrite the relation to a guessed project");
      // (f) putting the project relation back restores the binding.
      ledger.commands.put(access, { key, type: "work.binding_project", source, target: projectTarget,
        cause: "test.relation_restored", recorded_at: new Date().toISOString() });
      assert.equal(catalog.resolveRuntimeContext(session("relation-missing")).project?.project_id, project.project_id);
      assert.equal(catalog.listRuntimeContextBindings()[0]!.binding_id, bindingId);
    } finally { db.close(); }
  });
});

test("RAC-1521 rejecting a candidate project is refused for a not-candidate and for an already bound Session; a real candidate is rejected", async () => {
  await withCatalog(async (catalog) => {
    const alpha = await catalog.createProject({ display_name: "Alpha", actor_id: "owner" });
    const beta = await catalog.createProject({ display_name: "Beta", actor_id: "owner" });
    // Another Session of this Runtime was confirmed to Alpha, so a fresh Session is offered Alpha.
    catalog.bindRuntimeContext({ context: session("reject-history"), project_id: alpha.project_id, actor_id: "runtime-codex" });
    const reject = (context: RuntimeWorkContext, projectId: string) => catalog.rejectRuntimeContextSuggestion({
      context, project_id: projectId, actor_id: "runtime-codex" });
    // (a) Beta is not one of this Session's candidates.
    assert.throws(() => reject(session("reject-open"), beta.project_id), refused("work.context.suggestion_not_available"));
    // (b) control: Alpha is the candidate the history names; rejecting it is a real decision.
    assert.equal(reject(session("reject-open"), alpha.project_id).changed, true);
    // (c) a Session already bound to Alpha cannot reject Alpha again, even though the history names it.
    catalog.bindRuntimeContext({ context: session("reject-bound"), project_id: alpha.project_id, actor_id: "runtime-codex" });
    assert.throws(() => reject(session("reject-bound"), alpha.project_id), refused("work.context.suggestion_not_available"));
    // (d) the refusal did not move the existing binding.
    assert.equal(catalog.resolveRuntimeContext(session("reject-bound")).project?.project_id, alpha.project_id);
  });
});

test("RAC-1522 BLIND-14 workspace_default requires a workspace before any effect, and with one binds future sessions while respecting session override and unbind", async () => {
  await withCatalog(async (catalog, directory) => {
    const alpha = await catalog.createProject({ display_name: "Alpha", actor_id: "owner" });
    const beta = await catalog.createProject({ display_name: "Beta", actor_id: "owner" });
    let effects = 0;
    // (a)(b) workspace_default without a workspace: refused before any write.
    assert.throws(() => catalog.bindRuntimeContext({ context: session("workspace-default-bind"), project_id: alpha.project_id,
      actor_id: "runtime-codex", binding_scope: "workspace_default" }), refused("work.context.workspace_required"));
    assert.deepEqual(catalog.listRuntimeContextBindings(), []);
    // (c)(d)(e) create-and-bind workspace_default without a workspace: refused before provision runs.
    await assert.rejects(catalog.createProjectAndBindRuntimeContext({ context: session("workspace-default-create"), display_name: "BetaNew",
      actor_id: "runtime-codex", binding_scope: "workspace_default", idempotency_key: "workspace-default" }, () => { effects += 1; }),
    refused("work.context.workspace_required"));
    assert.equal(effects, 0, "refused before creating or registering anything");
    assert.equal(catalog.listProjects().length, 2);
    assert.deepEqual(catalog.listRuntimeContextBindings(), []);
    // (f) with a real workspace directory, workspace_default persists across sessions and is overridden per session.
    const repo = join(directory, "repo-default");
    mkdirSync(repo, { recursive: true });
    const inRepo = (id: string | null): RuntimeWorkContext => ({
      runtime_id: "codex", stable_work_context_id: id, host_declares_stable: id !== null, workspace: { canonical_path: repo, realpath_verified: false },
    });
    const bound = catalog.bindRuntimeContext({ context: inRepo("s-1"), project_id: alpha.project_id, actor_id: "runtime-codex", binding_scope: "workspace_default" });
    assert.equal(bound.status, "bound");
    assert.equal(bound.project?.project_id, alpha.project_id);
    // New session in same cwd hits workspace_default automatically.
    assert.equal(catalog.resolveRuntimeContext(inRepo("s-2")).status, "bound");
    assert.equal(catalog.resolveRuntimeContext(inRepo("s-2")).project?.project_id, alpha.project_id);
    // Explicit session override wins for that session alone.
    catalog.bindRuntimeContext({ context: inRepo("s-override"), project_id: beta.project_id, actor_id: "runtime-codex", binding_scope: "session" });
    assert.equal(catalog.resolveRuntimeContext(inRepo("s-override")).project?.project_id, beta.project_id);
    assert.equal(catalog.resolveRuntimeContext(inRepo("s-3")).project?.project_id, alpha.project_id);
    // Explicit session unbind stays unbound (does not fall back to workspace_default).
    catalog.unbindRuntimeContext({ context: inRepo("s-override"), actor_id: "runtime-codex", binding_scope: "session" });
    assert.notEqual(catalog.resolveRuntimeContext(inRepo("s-override")).status, "bound");
    // Unbinding workspace_default removes workspace_default cleanly.
    const unbound = catalog.unbindRuntimeContext({ context: inRepo("s-3"), actor_id: "runtime-codex", binding_scope: "workspace_default", project_id: alpha.project_id });
    assert.equal(unbound.changed, true);
    // An explicit session override left no directory link to Beta. History can suggest it but cannot connect.
    const fresh = catalog.resolveRuntimeContext(inRepo("s-4"));
    assert.equal(fresh.connection, null);
    assert.deepEqual(fresh.suggested_projects.map(item => item.reason_code), ["confirmed_history"]);
    // Create-and-bind with workspace_default creates project and sets directory default.
    const created = await catalog.createProjectAndBindRuntimeContext({ context: inRepo("s-create"), display_name: "Gamma",
      actor_id: "runtime-codex", binding_scope: "workspace_default", idempotency_key: "ws-default-create" }, () => { effects += 1; });
    assert.equal(created.status, "bound");
    assert.ok(effects > 0);
    assert.equal(catalog.resolveRuntimeContext(inRepo("s-after-create")).project?.project_id, created.project?.project_id);
  });
});

test("RAC-1523 removing a workspace membership without a workspace is refused; with one the Session binding stays", async () => {
  await withCatalog(async (catalog, directory) => {
    const alpha = await catalog.createProject({ display_name: "Alpha", actor_id: "owner" });
    catalog.bindRuntimeContext({ context: session("no-workspace"), project_id: alpha.project_id, actor_id: "runtime-codex" });
    const unbind = (context: RuntimeWorkContext) => catalog.unbindRuntimeContext({ context, actor_id: "runtime-codex",
      binding_scope: "workspace_default", project_id: alpha.project_id });
    // (a)(b) no workspace on the context: refused, and the Session binding is untouched.
    assert.throws(() => unbind(session("no-workspace")), refused("work.context.workspace_required"));
    assert.equal(catalog.resolveRuntimeContext(session("no-workspace")).project?.project_id, alpha.project_id);
    assert.equal(catalog.listRuntimeContextBindings().length, 1);
    // (c)(d) a real workspace that is not a member of this project: nothing to remove, nothing changed.
    const workspace = join(directory, "workspace");
    await mkdir(workspace, { recursive: true });
    const result = unbind({ ...session("no-workspace"), workspace: { canonical_path: workspace, realpath_verified: false } });
    assert.equal(result.changed, false);
    assert.equal(result.unbound_project, null);
    assert.equal(catalog.listRuntimeContextBindings().length, 1);
  });
});

test("RAC-1524 a blank idempotency key is refused before any effect; a real key creates and binds", async () => {
  await withCatalog(async (catalog) => {
    let effects = 0;
    const create = (key: string) => catalog.createProjectAndBindRuntimeContext({ context: session("no-key"), display_name: "Alpha",
      actor_id: "runtime-codex", idempotency_key: key }, () => { effects += 1; });
    // (a)(b) empty and whitespace-only keys: refused, nothing created, nothing bound.
    await assert.rejects(create(""), refused("work.context.idempotency_key_required"));
    await assert.rejects(create("   "), refused("work.context.idempotency_key_required"));
    assert.equal(effects, 0);
    assert.equal(catalog.listProjects().length, 0);
    assert.deepEqual(catalog.listRuntimeContextBindings(), []);
    // (c) control: a real key creates the project and binds it.
    const bound = await create("no-key-1");
    assert.equal(bound.status, "bound");
    assert.equal(catalog.listProjects().length, 1);
  });
});

test("RAC-1650 removing a membership the workspace really has: the membership goes; the Session binding, the project and its database stay", async () => {
  await withCatalog(async (catalog, directory) => {
    const alpha = await catalog.createProject({ display_name: "Alpha", actor_id: "owner" });
    const workspacePath = join(directory, "member-workspace");
    await mkdir(workspacePath, { recursive: true });
    const workspace = { canonical_path: workspacePath, realpath_verified: false };
    const member: RuntimeWorkContext = { ...session("workspace-member"), workspace };
    const noSession: RuntimeWorkContext = { runtime_id: "codex", stable_work_context_id: null, host_declares_stable: false, workspace };
    // Binding a Session that carries a workspace also records the workspace as Alpha's member (bindRuntimeContextInTransaction).
    const bound = catalog.bindRuntimeContext({ context: member, project_id: alpha.project_id, actor_id: "runtime-codex" });
    const workspaceId = rowAt(catalog, bound.context.workspace!.canonical_path);
    const members = () => catalog.listWorkspaceMemberships().filter((membership) => membership.workspace_id === workspaceId)
      .map((membership) => membership.project_id);
    const directoryRecord = () => catalog.listWorkspaceDirectory().find((record) => record.workspace_id === workspaceId);
    const unbind = () => catalog.unbindRuntimeContext({ context: member, actor_id: "runtime-codex",
      binding_scope: "workspace_default", project_id: alpha.project_id });
    // (a) control: the workspace is Alpha's only member, so a Runtime there with no Session connects to Alpha (user decision 2026-12-10).
    assert.deepEqual(members(), [alpha.project_id]);
    assert.deepEqual(directoryRecord()?.project_ids, [alpha.project_id]);
    assert.equal(catalog.resolveRuntimeContext(noSession).connection?.project_id, alpha.project_id);
    // (b) removing the membership reports Alpha, and the workspace no longer connects or offers it.
    const removed = unbind();
    assert.equal(removed.changed, true);
    assert.deepEqual(removed.unbound_project, { project_id: alpha.project_id, display_name: "Alpha" });
    assert.deepEqual(members(), []);
    assert.equal(catalog.resolveRuntimeContext(noSession).status, "unbound");
    // (c) the Session binding is another fact: it still resolves to Alpha, and no unbind was recorded for it.
    assert.equal(removed.resolution.project?.project_id, alpha.project_id);
    assert.deepEqual(catalog.listRuntimeContextBindingEvents(member).map((event) => event.type), ["context.bound"]);
    // (d) the project and its database stay; the empty workspace record is removed with its last member.
    assert.equal(catalog.getProject(alpha.project_id).display_name, "Alpha");
    assert.equal((await stat(alpha.database_path)).isFile(), true);
    assert.equal(directoryRecord(), undefined);
    // (e) removing it again finds no membership: nothing changes, nothing is reported.
    const again = unbind();
    assert.equal(again.changed, false);
    assert.equal(again.unbound_project, null);
    assert.equal(catalog.resolveRuntimeContext(member).project?.project_id, alpha.project_id);
  });
});

test("SRB-16 context_unbind leaves the person's directory relation in place and says so; the tool's own goes without kept", async () => {
  await withCatalog(async (catalog, directory) => {
    const alpha = await catalog.createProject({ display_name: "Alpha", actor_id: "owner" });
    const ownPath = join(directory, "person-workspace"), broughtPath = join(directory, "tool-workspace");
    await mkdir(ownPath, { recursive: true });
    await mkdir(broughtPath, { recursive: true });
    const own = catalog.addWorkspaceProject({ canonical_path: ownPath, project_id: alpha.project_id, actor_id: LOCAL_PERSON_ACTOR_ID });
    const member: RuntimeWorkContext = { ...session("person-relation"), workspace: { canonical_path: ownPath, realpath_verified: false } };
    const unbind = (context: RuntimeWorkContext, actorId: string) => catalog.unbindRuntimeContext({ context, actor_id: actorId,
      binding_scope: "workspace_default", project_id: alpha.project_id });
    const record = (workspaceId: string) => catalog.listWorkspaceDirectory().find((row) => row.workspace_id === workspaceId);
    // A tool binding in the person's directory does not take the relation over.
    catalog.bindRuntimeContext({ context: member, project_id: alpha.project_id, actor_id: "runtime-codex" });
    assert.deepEqual(record(own.workspace_id)?.person_project_ids, [alpha.project_id]);
    // (a) refused for the tool, and for the person's id arriving through the tool's entry: nothing unlinked, nothing claimed.
    for (const actor of ["runtime-codex", LOCAL_PERSON_ACTOR_ID]) {
      const refusedUnbind = unbind(member, actor);
      assert.equal(refusedUnbind.changed, false);
      assert.equal(refusedUnbind.unbound_project, null);
      assert.equal(refusedUnbind.kept?.code, "work.context.person_relation_kept");
      assert.partialDeepStrictEqual(refusedUnbind.kept, { text_key: "workbench.private-work-context.error.person-kept" });
    }
    // (b) the relation, the read scope and the Session binding are as they were.
    assert.deepEqual(record(own.workspace_id)?.person_project_ids, [alpha.project_id]);
    assert.equal(catalog.resolveRuntimeContext(member).project?.project_id, alpha.project_id);
    assert.deepEqual(catalog.listRuntimeContextBindingEvents(member).map((event) => event.type), ["context.bound"]);
    // (c) the session scope never touched directories and still works; it has nothing to keep.
    const sessionUnbind = catalog.unbindRuntimeContext({ context: member, actor_id: "runtime-codex" });
    assert.equal(sessionUnbind.changed, true);
    assert.equal(Object.hasOwn(sessionUnbind, "kept"), false);
    assert.deepEqual(record(own.workspace_id)?.person_project_ids, [alpha.project_id]);
    // (d) what a tool brought in, a tool can take back, and that answer has no kept.
    const brought: RuntimeWorkContext = { ...session("tool-relation"), workspace: { canonical_path: broughtPath, realpath_verified: false } };
    catalog.bindRuntimeContext({ context: brought, project_id: alpha.project_id, actor_id: "runtime-codex" });
    const workspaceId = catalog.listWorkspaceDirectory().find((row) => row.canonical_path === realpathSync(broughtPath))!.workspace_id;
    assert.deepEqual(record(workspaceId)?.person_project_ids, []);
    const removed = unbind(brought, "runtime-codex");
    assert.equal(removed.changed, true);
    assert.equal(Object.hasOwn(removed, "kept"), false);
    assert.equal(record(workspaceId), undefined);
    // (e) a directory that has no relation at all has nothing to keep either.
    const absent = unbind(brought, "runtime-codex");
    assert.equal(absent.changed, false);
    assert.equal(Object.hasOwn(absent, "kept"), false);
    // (f) control: the person undoes it from the project's settings.
    catalog.changeDirectories({ project_id: alpha.project_id, actor_id: LOCAL_PERSON_ACTOR_ID, change: { kind: "remove", workspace_id: own.workspace_id },
      expected_revision: catalog.projectDirectories(alpha.project_id).revision });
    assert.equal(record(own.workspace_id), undefined);
  });
});

test("RAC-1813 binding from a Runtime with neither a Session id nor a project directory is refused and records nothing; the same call from a Session binds", async () => {
  await withCatalog(async (catalog) => {
    const alpha = await catalog.createProject({ display_name: "Alpha", actor_id: "owner" });
    const nowhere: RuntimeWorkContext = { runtime_id: "codex", stable_work_context_id: null, host_declares_stable: false };
    const bind = (context: RuntimeWorkContext) => catalog.bindRuntimeContext({ context, project_id: alpha.project_id,
      actor_id: "runtime-codex" });
    // (a)(b)(c) nothing to key the choice on: refused, no Session binding and no workspace membership recorded (Alpha's own output stays its only
    // one; the other is the personal space's, made at Home initialization, UPP-01).
    const memberships = catalog.listWorkspaceMemberships();
    assert.deepEqual(memberships.map((membership) => [membership.project_id, membership.default]).sort(), [[alpha.project_id, true], ["personal", true]].sort());
    assert.throws(() => bind(nowhere), refused("work.context.stable_identity_required"));
    assert.deepEqual(catalog.listRuntimeContextBindings(), []);
    assert.deepEqual(catalog.listWorkspaceMemberships(), memberships);
    // (d)(e) control: the same call from a Session binds.
    assert.equal(bind(session("neither-control")).status, "bound");
    assert.equal(catalog.listRuntimeContextBindings().length, 1);
  });
});

test("RAC-1814 create-and-bind from a Runtime with only a project directory makes the directory a member of the new project, binds no Session, and replays the same project for the same key", async () => {
  await withCatalog(async (catalog, directory) => {
    const workspacePath = join(directory, "request-workspace");
    await mkdir(workspacePath, { recursive: true });
    const directoryOnly: RuntimeWorkContext = { runtime_id: "codex", stable_work_context_id: null, host_declares_stable: false,
      workspace: { canonical_path: workspacePath, realpath_verified: false } };
    const create = () => catalog.createProjectAndBindRuntimeContext({ context: directoryOnly, display_name: "Alpha",
      actor_id: "runtime-codex", idempotency_key: "directory-only" });
    // (a)(b)(c) the project is created and reached through its directory: a workspace member, not a Session binding.
    const created = await create();
    assert.equal(created.status, "bound");
    const projectId = created.connection!.project_id;
    // The new project's own default location is its member too (SSC-17); the Runtime's directory joins as another folder. The personal space's
    // default location was there from Home initialization (UPP-01).
    assert.deepEqual(catalog.listWorkspaceMemberships().map((membership) => [membership.project_id, membership.default]).sort(),
      [["personal", true], [projectId, false], [projectId, true]].sort());
    assert.deepEqual(catalog.listWorkspaceMemberships().find((membership) => !membership.default)?.workspace_id,
      rowAt(catalog, created.context.workspace!.canonical_path));
    assert.deepEqual(catalog.listRuntimeContextBindings(), []);
    // (d)(e) the same key again returns that project and creates nothing.
    const replay = await create();
    assert.equal(replay.connection?.project_id, projectId);
    assert.equal(catalog.listProjects().length, 1);
  });
});

test("RAC-2241 unlinking one of two projects from a workspace keeps the workspace record for the other", async () => {
  await withCatalog(async (catalog, directory) => {
    const alpha = await catalog.createProject({ display_name: "Alpha", actor_id: "owner" });
    const beta = await catalog.createProject({ display_name: "Beta", actor_id: "owner" });
    const workspacePath = join(directory, "shared-workspace");
    await mkdir(workspacePath, { recursive: true });
    const workspace = { canonical_path: workspacePath, realpath_verified: false };
    const member = (id: string): RuntimeWorkContext => ({ ...session(id), workspace });
    const first = catalog.bindRuntimeContext({ context: member("shared-first"), project_id: alpha.project_id, actor_id: "runtime-codex" });
    const workspaceId = rowAt(catalog, first.context.workspace!.canonical_path);
    catalog.bindRuntimeContext({ context: member("shared-second"), project_id: beta.project_id, actor_id: "runtime-codex" });
    const directoryRecord = () => catalog.listWorkspaceDirectory().find((record) => record.workspace_id === workspaceId);
    assert.deepEqual(directoryRecord()?.project_ids.slice().sort(), [alpha.project_id, beta.project_id].sort());
    // Unlinking one project leaves the other a member: the workspace record stays, without the unlinked project.
    const removed = catalog.unbindRuntimeContext({ context: member("shared-first"), actor_id: "runtime-codex",
      binding_scope: "workspace_default", project_id: alpha.project_id });
    assert.equal(removed.changed, true);
    assert.deepEqual(directoryRecord()?.project_ids, [beta.project_id]);
    assert.deepEqual(catalog.listWorkspaceMemberships().filter((membership) => membership.workspace_id === workspaceId)
      .map((membership) => membership.project_id), [beta.project_id]);
  });
});

test("a rejected folder suggestion and a replayed setup respect the session's unbind", async () => {
  await withCatalog(async (catalog, directory) => {
    const folder = join(directory, "repo");
    await mkdir(folder);
    await mkdir(folder + " ");
    const context = { ...session("local"), workspace: { canonical_path: folder + " ", realpath_verified: false } };
    const actor_id = "runtime-codex";
    const create = () => catalog.createProjectAndBindRuntimeContext({ context, actor_id, display_name: "Beta", idempotency_key: "new" });
    const created = await create(), project_id = created.project!.project_id;
    assert.equal(created.context.workspace?.canonical_path, realpathSync.native(folder + " "));
    assert.equal(catalog.resolveRuntimeContext({ ...session("neighbor"), workspace: { canonical_path: folder, realpath_verified: false } }).connection, null);
    const { resolution } = catalog.unbindRuntimeContext({ context, actor_id });
    assert.deepEqual(resolution.suggested_projects.map(item => item.reason_code), ["linked_exact"]);
    await assert.rejects(create(), refused("work.context.idempotency_conflict"));
    const reject = () => catalog.rejectRuntimeContextSuggestion({ context, project_id, actor_id });
    assert.equal(reject().changed, true);
    assert.equal(reject().changed, false);
    assert.equal(catalog.resolveRuntimeContext(context).status, "unbound");
    assert.equal(catalog.resolveRuntimeContext({ ...context, ...session("other") }).connection?.project_id, project_id);
  });
});

test("confirmations at the same time suggest the project chosen last", async t => {
  await withCatalog(async catalog => {
    const actor_id = "user";
    const a = await catalog.createProject({ display_name: "A", actor_id });
    const b = await catalog.createProject({ display_name: "B", actor_id });
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    for (const {project_id} of [a, b]) catalog.bindRuntimeContext({ context: session("prior"), project_id, actor_id });
    const next = catalog.resolveRuntimeContext(session("next"));
    assert.deepEqual(next.suggested_projects.map(item => item.project_id), [b.project_id]);
  });
});

test("P1-22 stale workspace_default is ignored once the workspace directory is removed from that project", async () => {
  await withCatalog(async (catalog, directory) => {
    const alpha = await catalog.createProject({ display_name: "Alpha", actor_id: "owner" });
    const beta = await catalog.createProject({ display_name: "Beta", actor_id: "owner" });
    const repo = join(directory, "repo-stale-default");
    mkdirSync(repo, { recursive: true });
    const inRepo = (id: string): RuntimeWorkContext => ({
      runtime_id: "codex", stable_work_context_id: id, host_declares_stable: true, workspace: { canonical_path: repo, realpath_verified: false },
    });

    const bound = catalog.bindRuntimeContext({
      context: inRepo("s-initial"),
      project_id: alpha.project_id,
      actor_id: "runtime-codex",
      binding_scope: "workspace_default",
    });
    assert.equal(bound.status, "bound");
    assert.equal(bound.project?.project_id, alpha.project_id);
    assert.equal(catalog.resolveRuntimeContext(inRepo("s-before-remove")).project?.project_id, alpha.project_id);

    // Remove the workspace directory from Alpha directly via project directory management (leaving the row in runtime_workspace_defaults).
    const workspaceId = rowAt(catalog, realpathSync.native(repo));
    catalog.changeDirectories({
      project_id: alpha.project_id,
      actor_id: "owner",
      change: { kind: "remove", workspace_id: workspaceId },
      expected_revision: catalog.projectDirectories(alpha.project_id).revision,
    });

    // A fresh MCP session in this directory MUST NOT silently bind to Alpha!
    const afterRemove = catalog.resolveRuntimeContext(inRepo("s-after-remove"));
    assert.notEqual(afterRemove.status, "bound", "stale workspace_default must never silently bind after folder removal");
    assert.equal(afterRemove.connection, null);

    // If the folder is later linked to Beta, a fresh session binds cleanly to Beta rather than stale Alpha.
    catalog.changeDirectories({
      project_id: beta.project_id,
      actor_id: "owner",
      change: { kind: "add", workspace_path: repo },
      expected_revision: catalog.projectDirectories(beta.project_id).revision,
    });
    const reLinked = catalog.resolveRuntimeContext(inRepo("s-relinked"));
    assert.equal(reLinked.status, "bound");
    assert.equal(reLinked.project?.project_id, beta.project_id);
  });
});
