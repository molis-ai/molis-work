import { ActionError, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentStartAuthority, PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import type { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import type { ChangeWaitRecords } from "./assistant-change-waits.js";
import { limited } from "./assistant-given.js";
import type { AssistantActionPolicies } from "./assistant-requests.js";
import { workPartition } from "./assistant-service-shared.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { reportOnlyAuthority } from "./assistant-task-reports.js";
import { actionKey } from "./change-undos.js";

/**
 * What a turn that waits was given of the looks at something outside, kept with the conversation so that these go on after the Host was started again (S-27): the
 * exact query it waits on, and the folder. What the person takes back is out of it for good, and with it out of what every wait of theirs was given: a wait that
 * rested on that is over, and giving it again brings none back.
 */
type GivenPort = NonNullable<NonNullable<NonNullable<PrologueNodeAdapterOptions["checks"]>["given"]>>;
type Look = Parameters<GivenPort["keep"]>[1];
const nameOf = (look: Look): string => "folder" in look ? JSON.stringify(["folder", look.folder]) : actionKey(look.action);

export type WaitCheckRecords = ReturnType<typeof createWaitCheckRecords>;
export function createWaitCheckRecords(db: ReturnType<typeof openHomeSqliteDatabase>) {
  return {
    keep: (run_id: string, work: StoredWork, look: string): void => { db.prepare("INSERT OR IGNORE INTO assistant_wait_checks VALUES (?,?,?,?)").run(run_id, work.work_id, workPartition(work), look); },
    has: (run_id: string, look: string): boolean => db.prepare("SELECT 1 FROM assistant_wait_checks WHERE run_id=? AND look=?").get(run_id, look) !== undefined,
    all: (): readonly { readonly project_id: string; readonly look: string }[] => db.prepare("SELECT DISTINCT project_id, look FROM assistant_wait_checks").all() as never,
    take: (project_id: string, look: string): void => { db.prepare("DELETE FROM assistant_wait_checks WHERE project_id=? AND look=?").run(project_id, look); },
    /** Only these rounds of the work still wait for something. */
    keepOnly: (work_id: string, run_ids: readonly string[]): void => { db.prepare("DELETE FROM assistant_wait_checks WHERE work_id=? AND run_id NOT IN (SELECT value FROM json_each(?))").run(work_id, JSON.stringify(run_ids)); },
  };
}

export interface WaitRights extends GivenPort {
  /** From here on it is noticed when the person takes this one back. */
  hold(projectId: string, name: string): void;
  /** What was given to waits of before the Host was started again. */
  began(): void;
  /** The person took something back. Answers the works whose waits for a change had it. */
  takenBack(): readonly string[];
}
export function createWaitRights(ports: {
  readonly actorId: string;
  readonly store: Pick<AssistantStore, "round"> & { readonly waitChecks: WaitCheckRecords; readonly changeWaits: ChangeWaitRecords; readonly policies: Pick<AssistantActionPolicies, "hold"> };
  /** The conversation of that session, while it may wait; throws where it may not. None: no conversation of the Assistant's. */
  workOf(sessionId: string): StoredWork | undefined;
  authority(work: StoredWork, runId: string): Promise<AgentStartAuthority>;
  /** Whether the person holds back what runs by itself where the work is. */
  paused(work: StoredWork): boolean;
  readonly runtime: string;
}): WaitRights {
  const { store: { waitChecks: records, changeWaits, policies } } = ports, held = new Map<string, { readonly project_id: string; readonly name: string; check(): void }>();
  /** From here on it is noticed when the person takes this one back. */
  const hold = (project_id: string, name: string): void => {
    const key = JSON.stringify([project_id, name]);
    // What is no action of the space (a folder, remembering, the side panel) has its own word each time.
    if (!held.has(key) && Array.isArray(partsOf(name))) held.set(key, { project_id, name, check: policies.hold(ports.actorId, name, false, { projectId: project_id }) });
  };
  const holdAll = (): void => {
    for (const { project_id, look } of records.all()) hold(project_id, look);
    for (const wait of changeWaits.all()) if (!wait.answer) for (const name of wait.given) hold(wait.project_id, name);
  };
  return {
    keep({ session_id, run_id }, look) {
      const work = ports.workOf(session_id);
      if (!work) return;
      records.keep(run_id, work, nameOf(look));
      hold(workPartition(work), nameOf(look));
    },
    async of({ session_id, run_id }) {
      const work = ports.workOf(session_id);
      if (!work) return undefined;
      if (ports.paused(work)) return { paused: true, may: () => false, actor_id: ports.actorId, assertCurrent: () => undefined };
      const authority = limited(await ports.authority(work, run_id), work.limited_to), as_given = ports.store.round(work.work_id, run_id)?.report_only ? reportOnlyAuthority(authority) : authority;
      const client: AgentActionClient | undefined = await as_given.actions?.(ports.runtime);
      return { may: look => records.has(run_id, nameOf(look)), ...(client ? { actions: { client } } : {}), ...(as_given.readCharacter ? { readCharacter: ref => as_given.readCharacter!(ref, ports.actorId) } : {}), actor_id: ports.actorId,
        assertCurrent: () => { if (ports.workOf(session_id)?.work_id !== work.work_id) throw new ActionError("actions.forbidden", "This conversation waits no more", { text_key: "common.error.forbidden" }); } };
    },
    began: holdAll,
    hold,
    takenBack() {
      const gone = [...held].filter(([, { check }]) => { try { check(); return false; } catch { return true; } }), works = new Set<string>();
      for (const [key, { project_id, name }] of gone) {
        held.delete(key);
        records.take(project_id, name);
        for (const wait of changeWaits.all()) if (!wait.answer && wait.project_id === project_id && wait.given.includes(name)) {
          changeWaits.change(wait.change_id, row => ({ ...row, given: row.given.filter(one => one !== name) }));
          works.add(wait.work_id);
        }
      }
      return [...works];
    },
  };
}
const partsOf = (name: string): ExactActionReference[] | undefined => { try { const parts = JSON.parse(name) as unknown; return Array.isArray(parts) && parts[0] !== "folder" ? parts as never : undefined; } catch { return undefined; } };
