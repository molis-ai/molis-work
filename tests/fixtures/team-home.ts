import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { TeamProjectAccess, TeamSpaceStatus } from "@molis-ai/molis-work-contracts/platform/storage";
import { ensureStorageSpace, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { bindTeamAi } from "../../apps/local-host/dist/team-ai.js";
import { spacesChanged } from "../../apps/local-host/dist/team-project-scope.js";
import { accountReplicaHome, accountSpace, bindTeamCatalogAuthority, prepareAccountReplicaHome } from "../../apps/local-host/dist/team-spaces.js";

/** The Home of a team space on this computer, whose member is given each project they make. `access`: what they may open now; `current`: whether it is still their account. */
export function teamHome(t: TestContext) {
  const installation = realpathSync(mkdtempSync(join(tmpdir(), "team-home-"))), lease = { userId: "alice", authOrigin: "https://auth.example.test", applicationId: "work", signal: new AbortController().signal, assertCurrent() {} } as never;
  t.after(() => rmSync(installation, { recursive: true, force: true }));
  const [, home] = [accountSpace(lease), teamStorageSpace("https://auth.example.test", "work", "team")].map(space => { const directory = accountReplicaHome(installation, lease, space); prepareAccountReplicaHome(installation, directory); ensureStorageSpace(directory, space); return directory; }) as [string, string];
  const grant = (projectId: string): TeamProjectAccess => ({ projectId, role: "manager", explicitRole: "manager", responsible: 1, deleted: 0, epoch: 1, revision: 1 });
  const status = (): TeamSpaceStatus => ({ teamId: "team", role: "ADMIN", active: true, seatAssigned: true, syncEnabled: true, readOnly: false, limitBytes: 1000, usedBytes: 0, planCode: null, creditBalance: null, membershipId: "m", workbenchEpoch: 0, projectEpoch: "1".repeat(64),
    projectTemplate: { revision: 0, plugins: [] }, projectAccess: member.access, abilities: { invokeAI: true, manageAI: false, createProject: true, deleteProject: true, restoreProject: true, purgeProject: true, manageProjectPlugins: true } });
  const member = { home, access: [] as TeamProjectAccess[], current: true,
    takenOut(projectId: string) { member.access = member.access.filter(one => one.projectId !== projectId); spacesChanged(home); } };
  t.after(bindTeamCatalogAuthority(home, { assertCurrent() { if (!member.current) throw new Error("Another account"); }, currentStatus: status, readStatus: async () => status(), created: id => { member.access = [...member.access, grant(id)]; } }));
  t.after(bindTeamAi(home, installation, { lease, teamId: "team", assertCurrent() {} }));
  return member;
}
