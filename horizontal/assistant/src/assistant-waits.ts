import type { AgentActionReviewControl } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentCollaborationWait } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { ActionSubjectContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantWaitView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ChangeWaits } from "./assistant-change-waits.js";
import { type AssistantContinuations, endsByItself, type OwnWait } from "./assistant-continuations.js";
import { assistantErrors } from "./assistant-errors.js";
import type { PersonActions } from "./assistant-executor.js";
import { readWorkSubject, workPartition } from "./assistant-service-shared.js";
import type { StoredWork } from "./assistant-store.js";

const gone = () => assistantErrors.not_found("No such wait in this conversation", { key: "workbench.assistant.error.wait-gone" });
const changesOf = ({ conditions }: AgentCollaborationWait): string[] => conditions.flatMap(({ change_id }) => change_id ?? []);
/** Why it does not go on, where that is for the person; nothing for one that is about to. */
function standsAs({ wait, continuation: next }: OwnWait, paused: boolean): AssistantWaitView["stands"] | undefined {
  if (wait.state === "waiting") return "waiting";
  if (next?.state === "eligible" && !next.reason) return paused ? "paused" : undefined;
  if (next?.reason?.code === "assistant.unread_words") return "unread";
  return next && ["eligible", "blocked", "needs-reconciliation"].includes(next.state) ? wait.state === "expired" ? "expired" : "blocked" : undefined;
}

/**
 * What a conversation waits for and that comes about without the person, as they see it where they read it, and what they have become of it: that it waits no more, that it waits on, or that one
 * of the things it looked at is the one (120-4). That it goes on now is a round of theirs (`AssistantSendInput.gives_up_wait`).
 */
export function createAssistantWaits({ continuations, changeWaits, paused, personActions }: { readonly continuations: Pick<AssistantContinuations, "waits" | "withdraw" | "waitAgain">; readonly changeWaits: ChangeWaits; paused(work: StoredWork): boolean; personActions(work: StoredWork): Promise<PersonActions | null> }) {
  const of = async (work: StoredWork) => (await continuations.waits(work)).filter(({ wait }) => endsByItself(wait));
  const one = async (work: StoredWork, wait_id: string): Promise<OwnWait | undefined> => (await of(work)).find(({ wait }) => wait.wait_id === wait_id);
  return {
    async view(work: StoredWork): Promise<AssistantWaitView[]> {
      return (await of(work)).flatMap(one => {
        const { wait, continuation } = one, stands = standsAs(one, paused(work)), changes = changesOf(wait).flatMap(id => changeWaits.shown(id) ?? []);
        // Held back by the pause it is as good as waiting only where that holds it: what nobody reports goes on all the same.
        if (!stands || stands === "paused" && !changes.length) return [];
        return [{ wait_id: wait.wait_id, node_id: wait.node_id, reason: wait.reason, since: [wait.created_at, ...changes.map(({ since }) => since)].sort()[0]!, ...(wait.deadline_at ? { until: wait.deadline_at } : {}), stands,
          ...(stands === "blocked" && continuation?.reason?.note ? { note: continuation.reason.note } : {}), changes }];
      }).sort((a, b) => a.since < b.since ? -1 : a.since > b.since ? 1 : 0);
    },
    /** It waits no more. For a while it can be had back as it was (`again`). */
    async stop(work: StoredWork, wait_id: string, authority: AgentActionReviewControl): Promise<void> {
      const found = await one(work, wait_id);
      if (!found) throw gone();
      changeWaits.layDown(wait_id, changesOf(found.wait));
      if (!(await continuations.withdraw(work, "The person stopped it", authority, ({ wait }) => wait.wait_id === wait_id)).length) throw gone();
    },
    /** It waits for the same again, with no end: its time had run out, or the person gave it up just now. */
    async again(work: StoredWork, wait_id: string, authority: AgentActionReviewControl): Promise<void> {
      const found = await one(work, wait_id);
      if (found?.wait.state === "waiting" || !changeWaits.putBack(work, wait_id, found && changesOf(found.wait))) throw gone();
      try { await continuations.waitAgain(work, wait_id, authority); } finally { changeWaits.soon(work.work_id); }
    },
    /** One of the things it looked at is what it waits for. */
    async pick(work: StoredWork, wait_id: string, picked: { readonly change_id: string; readonly kind: string; readonly id: string; readonly at: string }, authority: AgentActionReviewControl): Promise<void> {
      const found = await one(work, wait_id);
      if (found?.wait.state !== "waiting" || !changesOf(found.wait).includes(picked.change_id)) throw gone();
      await authority.beforeEffect(); authority.assertCurrent();
      changeWaits.pick(work, picked.change_id, picked);
    },
    /** One that was looked at, or that came, as its owner has it now and as the person may read it there: only what this conversation showed them. */
    async original(work: StoredWork, kind: string, id: string): Promise<Pick<ActionSubjectContext, "title" | "content" | "truncated" | "open" | "url">> {
      const subject = changeWaits.told(work, kind, id), actions = subject && await personActions(work);
      const read = actions && await readWorkSubject(workPartition(work), actions, await actions.discover(), kind, id, "person", { plugin_id: subject.plugin_uuid });
      if (!read || typeof read === "string") throw assistantErrors.not_found("It cannot be read now", { key: "workbench.assistant.error.waited-unread" });
      const { title, content, truncated, open, url } = read.context;
      return { title, content, truncated, ...(open ? { open } : {}), ...(url ? { url } : {}) };
    },
  };
}
export type AssistantWaits = ReturnType<typeof createAssistantWaits>;
