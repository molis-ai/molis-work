import { lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { acquireStorageOwner, personalStorageSpace, readStorageSpace, retainStorageOwner, type StorageOwner, syncPath } from "@molis-ai/molis-work-storage";
import { openShelfService, SHELF_DOCUMENT_PATH } from "@molis-ai/molis-work-module-shelf";
import { SHELF_OWNER_FILES, SHELF_PLUGIN_ID, shelfManifest } from "@molis-ai/molis-work-module-shelf/surface";
import { createPluginOwnerFilesClient } from "@molis-ai/molis-work-plugin-runtime";
import { openPluginOwnerFiles } from "./plugin-owner-files.js";
import { personalDocumentOptions } from "./personal-document-options.js";
import { pendingImDrafts, pendingTeamDrafts, type TeamDraft } from "./team-recovery-drafts.js";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { revokeCachedTeamIm } from "./cloud-im-client.js";

interface AccountRecovery { personalOwner?: StorageOwner; personalHome: string; userId: string; assertCurrent(): void }
interface TeamRecovery extends AccountRecovery { teamHome: string }
const markerPrefix = ".revoked-";
const spaceIdPattern = /^space_[a-f0-9]{64}$/;
const stat = (file: string) => lstatSync(file, {throwIfNoEntry: false});

function accountPaths(input: AccountRecovery) {
  input.assertCurrent();
  const personalHome = realpathSync(input.personalHome), personal = readStorageSpace(personalHome);
  if (personal?.kind !== "personal" || personal.ownerUserId !== input.userId || !personal.issuer || !personal.applicationId ||
    personal.spaceId !== personalStorageSpace(personal.issuer, personal.applicationId, input.userId).spaceId ||
    basename(personalHome) !== personal.spaceId || basename(dirname(personalHome)) !== "spaces") throw new Error("SPACE_OWNERSHIP_MISMATCH");
  const teams = join(dirname(dirname(personalHome)), "teams", personal.spaceId);
  for (const path of [dirname(teams), teams]) {
    if (stat(path) && (!stat(path)!.isDirectory() || realpathSync(path) !== path)) throw new Error("SPACE_DIRECTORY_UNSAFE");
  }
  return { personalHome, personal, teams };
}

function paths(input: TeamRecovery) {
  const account = accountPaths(input);
  const id = basename(input.teamHome), team = join(account.teams, id);
  if (!spaceIdPattern.test(id) || realpathSync(dirname(input.teamHome)) !== account.teams) throw new Error("SPACE_OWNERSHIP_MISMATCH");
  return {...account, id, team, pending: join(account.teams, markerPrefix + id), purging: join(account.teams, ".purging-" + id)};
}

function teamDescriptor(ctx: ReturnType<typeof paths>) {
  if (realpathSync(ctx.team) !== ctx.team) throw new Error("SPACE_DIRECTORY_UNSAFE");
  const team = readStorageSpace(ctx.team);
  if (team?.kind !== "team" || !team.teamId || team.spaceId !== ctx.id || team.issuer !== ctx.personal.issuer ||
    team.applicationId !== ctx.personal.applicationId) throw new Error("SPACE_OWNERSHIP_MISMATCH");
  return {...team, teamId: team.teamId};
}

/** The durable fence precedes async retirement. Startup finishes fenced Homes before reopening a team. */
export function markTeamRevoked(input: TeamRecovery): void {
  const ctx = paths(input);
  if (!stat(ctx.team)) return;
  const team=teamDescriptor(ctx);
  mkdirSync(ctx.pending, {recursive: true, mode: 0o700});
  if (realpathSync(ctx.pending) !== ctx.pending) throw new Error("SPACE_DIRECTORY_UNSAFE");
  syncPath(ctx.teams);
  revokeCachedTeamIm(ctx.team,team.teamId);
  revokeCachedTeamIm(ctx.personalHome,team.teamId);
}

function personalShelf(home: string, authorize: () => void) {
  const declaration = SHELF_OWNER_FILES;
  const options = personalDocumentOptions(home, SHELF_PLUGIN_ID, SHELF_DOCUMENT_PATH, authorize, {declaration, read: authorize, write: authorize});
  if (!options) throw new Error("SPACE_OWNERSHIP_MISMATCH");
  const {client} = createPluginOwnerFilesClient(shelfManifest, declaration, openPluginOwnerFiles(options.root, declaration),
    {install_id: SHELF_PLUGIN_ID, installation_generation: options.spaceId, assertActive: authorize, requireGrant: authorize}, options.root);
  return openShelfService(options.root, client, {}, undefined, options);
}

/** Called only after the Host fenced requests, stopped sync, disconnected pages and released the team and personal Homes. */
export async function evictTeamReplica(input: TeamRecovery): Promise<void> {
  const ctx = paths(input);
  if (!stat(ctx.pending)) {
    if (!stat(ctx.team) && !stat(ctx.purging)) return;
    markTeamRevoked(input);
  }
  if (!stat(ctx.pending)?.isDirectory() || realpathSync(ctx.pending) !== ctx.pending) throw new Error("SPACE_DIRECTORY_UNSAFE");
  const lockPath=agentRuntimeDirectory(ctx.personalHome);
  const personalOwner=input.personalOwner ? retainStorageOwner(lockPath,input.personalOwner) : acquireStorageOwner(lockPath);
  try {
    if (stat(ctx.team)) {
      const team = teamDescriptor(ctx), teamOwner = acquireStorageOwner(agentRuntimeDirectory(ctx.team));
      try {
        if (stat(ctx.purging)) throw new Error("TEAM_RECOVERY_PATH_CONFLICT");
        revokeCachedTeamIm(ctx.team, team.teamId);
        revokeCachedTeamIm(ctx.personalHome, team.teamId);
        let shelf: ReturnType<typeof personalShelf> | undefined;
        const drafts: Iterable<TeamDraft & {confirm?: () => void}>[] = [
          pendingImDrafts(ctx.team,team.teamId,true), pendingImDrafts(ctx.personalHome,team.teamId,false),
          pendingTeamDrafts(ctx.team,team.spaceId),
        ];
        for (const group of drafts) for (const {text, confirm, ...source} of group) {
          input.assertCurrent();
          shelf ??= personalShelf(ctx.personalHome, input.assertCurrent);
          const saved = await shelf.recoverDraft({source: {...source, teamId: team.teamId, spaceId: team.spaceId, userId: input.userId}, text});
          input.assertCurrent();
          const file = resolve(shelf.root, saved.relative_path);
          if (!file.startsWith(shelf.root + "/") || realpathSync(file) !== file) throw new Error("SPACE_DIRECTORY_UNSAFE");
          syncPath(file);
          for (let dir = dirname(file); dir !== ctx.personalHome; dir = dirname(dir)) syncPath(dir);
          if (confirm) {
            syncPath(join(shelf.root, SHELF_DOCUMENT_PATH));
            syncPath(shelf.root);
            input.assertCurrent();
            confirm();
          }
        }
        if (shelf) { syncPath(join(shelf.root, SHELF_DOCUMENT_PATH)); syncPath(shelf.root); syncPath(ctx.personalHome); }
        input.assertCurrent();
        renameSync(ctx.team, ctx.purging);
        syncPath(ctx.teams);
      } finally { teamOwner.release(); }
    }
    // A failure part-way through removing even the descriptor resumes here from the published purge directory.
    input.assertCurrent();
    if (stat(ctx.purging)) {
      if (!stat(ctx.purging)!.isDirectory() || realpathSync(ctx.purging) !== ctx.purging) throw new Error("SPACE_DIRECTORY_UNSAFE");
      rmSync(ctx.purging, {recursive: true});
      syncPath(ctx.teams);
    }
    rmdirSync(ctx.pending);
    syncPath(ctx.teams);
  } finally { personalOwner.release(); }
}

export async function resumeTeamEvictions(input: AccountRecovery): Promise<void> {
  const {teams} = accountPaths(input);
  if (!stat(teams)) return;
  const failures: unknown[]=[];
  for (const name of readdirSync(teams)) {
    if (!name.startsWith(markerPrefix)) continue;
    input.assertCurrent();
    try { await evictTeamReplica({...input, teamHome: join(teams, name.slice(markerPrefix.length))}); }
    catch (error) { failures.push(error); }
  }
  if(failures.length===1)throw failures[0];
  if(failures.length)throw new AggregateError(failures,'TEAM_RECOVERY_PENDING');
}
