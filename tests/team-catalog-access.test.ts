import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TeamSpaceStatus } from "@molis-ai/molis-work-contracts/platform/storage";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { ensureStorageSpace, personalStorageSpace, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { bindTeamCatalogAuthority, readCatalogAccess } from "../apps/local-host/dist/team-catalog-access.js";

function teamFixture(t: { after(callback: () => void): void }) {
  const home = mkdtempSync(join(tmpdir(), "molis-team-access-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const team = teamStorageSpace("https://auth.example.test", "work", "team");
  ensureStorageSpace(home, team);
  const status: TeamSpaceStatus = {
    teamId: "team", role: "ADMIN", active: true, seatAssigned: true, syncEnabled: true, readOnly: false,
    limitBytes: 1000, usedBytes: 0, planCode: null, creditBalance: null,
    abilities: { deleteProject: true, restoreProject: true, purgeProject: true, manageProjectPlugins: false },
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
