import { ActionError, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import { capability, permissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { AgentStartAuthority, PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import type { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { limited } from "./assistant-given.js";
import type { AssistantActionPolicies } from "./assistant-requests.js";
import { workPartition } from "./assistant-service-shared.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { reportOnlyAuthority } from "./assistant-task-reports.js";
import { actionKey } from "./change-undos.js";

/**
 * What each wait of the Assistant's rests on, kept with the conversation (S-27): of a look at something outside the exact query or the folder, by the round that
 * registered it, so that it goes on after the Host was started again; of a wait for a change what the round that began it reads such things with, by its own id. What
 * the person refuses meanwhile is struck for good: giving it again brings nothing back. Being asked each time is no refusal, nor is a plugin that does not run.
 */
type GivenPort = NonNullable<NonNullable<NonNullable<PrologueNodeAdapterOptions["checks"]>["given"]>>;
type Look = Parameters<GivenPort["keep"]>[1];

export type WaitCheckRecords = ReturnType<typeof createWaitCheckRecords>;
export function createWaitCheckRecords(db: ReturnType<typeof openHomeSqliteDatabase>) {
  return {
    keep: (holder: string, work: StoredWork, look: string): void => { db.prepare("INSERT OR IGNORE INTO assistant_wait_checks VALUES (?,?,?,?)").run(holder, work.work_id, workPartition(work), look); },
    of: (holder: string): readonly string[] => db.prepare("SELECT look FROM assistant_wait_checks WHERE run_id=?").all(holder).map(row => String(row.look)),
    all: (): readonly { readonly project_id: string; readonly look: string }[] => db.prepare("SELECT DISTINCT project_id, look FROM assistant_wait_checks").all() as never,
    /** Answers the works that had it. */
    strike: (project_id: string, look: string): readonly string[] => db.prepare("DELETE FROM assistant_wait_checks WHERE project_id=? AND look=? RETURNING work_id").all(project_id, look).map(row => String(row.work_id)),
    drop: (holder: string): void => { db.prepare("DELETE FROM assistant_wait_checks WHERE run_id=?").run(holder); },
    /** Only these still wait for something there. */
    keepOnly: (work_id: string, holders: readonly string[]): void => { db.prepare("DELETE FROM assistant_wait_checks WHERE work_id=? AND run_id NOT IN (SELECT value FROM json_each(?))").run(work_id, JSON.stringify(holders)); },
  };
}

/** As the permission service tells of it: what was taken back, and where. */
export interface TakenBack { readonly scopeKey: string; readonly capability: string }
export interface WaitRights extends GivenPort {
  /** What was refused while no Host ran. Answers the works that had something of it. */
  began(): readonly string[];
  /** The person took something back. Answers the works that had something of it. */
  takenBack(event: TakenBack): readonly string[];
}
export function createWaitRights(ports: {
  readonly actorId: string;
  readonly store: Pick<AssistantStore, "round"> & { readonly waitChecks: WaitCheckRecords; readonly policies: Pick<AssistantActionPolicies, "refused" | "concerns"> };
  /** The conversation of that session, while it may wait; throws where it may not. None: no conversation of the Assistant's. */
  workOf(sessionId: string): StoredWork | undefined;
  authority(work: StoredWork, runId: string): Promise<AgentStartAuthority>;
  /** Whether the person holds back what runs by itself where the work is. */
  paused(work: StoredWork): boolean;
  /** Which of the project's folders is at that place now: one that was taken out and added again has another `id`. */
  folderAt(projectId: string, canonicalPath: string): { readonly id: string; readonly workspace_id: string } | undefined;
  /** Whether that was the project's own default location, let go as the person chose another default: nothing was taken back. */
  letGo(projectId: string, folder: { readonly workspace_id: string; readonly canonical_path: string }): boolean;
  /** Whether anybody there offers that action now, whoever may call it. */
  offered(work: StoredWork, action: ExactActionReference): Promise<boolean>;
  readonly runtime: string;
}): WaitRights {
  const { store: { waitChecks: records, policies } } = ports;
  interface Folder { readonly folder: string; readonly id: string; readonly workspace_id: string }
  const keyOf = (project: string, look: Look): string | undefined => {
    if (!("folder" in look)) return actionKey(look.action);
    const at = ports.folderAt(project, look.folder);
    return at && JSON.stringify({ folder: look.folder, ...at } satisfies Folder);
  };
  const folderOf = (key: string): Folder | undefined => { const said = JSON.parse(key) as Folder | readonly string[]; return "folder" in said ? said : undefined; };
  const madeWay = (project: string, { folder, workspace_id }: Folder): boolean => !ports.folderAt(project, folder) && ports.letGo(project, { workspace_id, canonical_path: folder });
  const stands = (project: string, kept: Folder): boolean => { const at = ports.folderAt(project, kept.folder); return at ? at.id === kept.id : madeWay(project, kept); };
  const strike = (gone: (project: string, key: string) => boolean): readonly string[] => [...new Set(records.all().flatMap(({ project_id, look }) => gone(project_id, look) ? records.strike(project_id, look) : []))];
  return {
    keep({ session_id, run_id }, look) {
      const work = ports.workOf(session_id);
      const key = work && keyOf(workPartition(work), look);
      if (key) records.keep(run_id, work, key);
    },
    async of({ session_id, run_id }) {
      const work = ports.workOf(session_id);
      if (!work) return undefined;
      if (ports.paused(work)) return { paused: true, may: () => false, offered: async () => true, actor_id: ports.actorId, assertCurrent: () => undefined };
      const authority = limited(await ports.authority(work, run_id), work.limited_to), as_given = ports.store.round(work.work_id, run_id)?.report_only ? reportOnlyAuthority(authority) : authority;
      const client: AgentActionClient | undefined = await as_given.actions?.(ports.runtime);
      return { may: look => records.of(run_id).some(key => {
        const kept = folderOf(key);
        return "folder" in look ? !!kept && kept.folder === look.folder && stands(workPartition(work), kept) : key === actionKey(look.action);
      }), offered: action => ports.offered(work, action), madeWay: folder => records.of(run_id).some(key => { const kept = folderOf(key); return kept?.folder === folder && madeWay(workPartition(work), kept); }),
        ...(client ? { actions: { client } } : {}), ...(as_given.readCharacter ? { readCharacter: ref => as_given.readCharacter!(ref, ports.actorId) } : {}), actor_id: ports.actorId,
        assertCurrent: () => {
          if (ports.workOf(session_id)?.work_id !== work.work_id) throw new ActionError("actions.forbidden", "This conversation waits no more", { text_key: "common.error.forbidden" });
          as_given.assertBeforeDispatch?.();
        } };
    },
    // A folder that was taken out meanwhile is another at the next look, by its id.
    began: () => strike((project, key) => !folderOf(key) && policies.refused(project, key)),
    takenBack: event => strike((project, key) => {
      const folder = folderOf(key);
      return folder ? event.scopeKey === permissionScopeKey({ kind: "partition", partitionId: project }) && event.capability === capability.dirWrite(folder.workspace_id) : policies.concerns(event, project, key) && policies.refused(project, key);
    }),
  };
}
