import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TeamSpaceStatus } from "@molis-ai/molis-work-contracts/platform/storage";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { ensureStorageSpace, personalStorageSpace, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { bindTeamCatalogAuthority, readCatalogAccess } from "../apps/local-host/dist/team-spaces.js";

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
  assert.throws(() => access.require("manageProjectPlugins"), policyDenied);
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
  access.require("manageProjectPlugins");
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
