import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, assistantStateUnknown, assistantUnderWay } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentActionReviewControl } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import type { AssistantServicePorts } from "./assistant-service-shared.js";
import { RUNTIME, sessionRef, workPartition } from "./assistant-service-shared.js";
import type { AssistantWorkReads } from "./assistant-work-reads.js";
import type { AssistantFollowUps } from "./assistant-followups.js";
import { assistantErrors } from "./assistant-errors.js";
import { assertAssistantSessionSettled, assistantEndControl, assistantWorkEnding, beginAssistantWorkEnds } from "./assistant-work-permissions.js";

/** Assistant owns the business decision; only its own SDK Session follows that decision. */
export async function changeAssistantSessionLifecycle(store: AssistantStore, ports: AssistantServicePorts, actorId: string,
  reads: AssistantWorkReads, followUps: AssistantFollowUps<StoredWork>, starting: ReadonlyMap<string, string>, work: StoredWork,
  group: readonly StoredWork[], archived: boolean, caller?: AgentActionReviewControl, transfer?: import("./assistant-handoff.js").SessionTransfer): Promise<StoredWork> {
  let expected = work;
  const workId = work.work_id;
  const host = group.some(member => member.session_id || member.executor.kind === "plugin" && member.executor.session_id)
    ? await ports.host() : await ports.hostForDraftPermissions?.();
  const adapter = expected.session_id ? host!.adapter(RUNTIME) : undefined, lifecycle = adapter?.sessionLifecycle;
  const current = () => {
    caller?.assertCurrent();
    const now = store.get(actorId, workId);
    if (starting.has(workId) || now.revision !== expected.revision || now.session_id !== expected.session_id) throw assistantErrors.conflict("Work or session changed", { key: "workbench.assistant.error.work-changed" });
  };
  const beforeEffect = async () => { await caller?.beforeEffect(); current(); };
  const control = { beforeEffect, assertCurrent: current };
  current();
  let sessionArchived = false;
  if (adapter) {
    if (!lifecycle || !adapter.withEffect) throw assistantErrors.unsupported("Session lifecycle service missing", { key: "common.error.invalid" });
    const found = await lifecycle.read(sessionRef(expected));
    if (found.owner.actor_id !== actorId || found.owner.plugin_id !== ASSISTANT_PLUGIN_ID || found.owner.install_id !== ASSISTANT_INSTALL_ID
      || found.owner.project_id !== workPartition(expected)) throw assistantErrors.scope("Original session belongs to another work", { key: "common.error.forbidden" });
    sessionArchived = found.view.state === "archived";
    if (archived && host && transfer?.withdraw) {
      if (sessionArchived) throw assistantErrors.state("The source is already archived", { key: "workbench.handoff.closed" });
      expected = await transfer.withdraw(host, adapter, control) ?? expected;
    }
  }
  const states = archived && host ? await Promise.all(group.map(member => reads.stateFor(host, member.work_id === workId ? expected : member, true))) : [];
  // A running round is stopped first; one paused or waiting on the person or a check is dealt with first.
  if (states.includes("running")) throw assistantErrors.state("Cannot archive an active turn", { key: "workbench.assistant.error.archive-running" });
  if (states.some(assistantStateUnknown)) throw assistantErrors.state("Work state unavailable", { key: "workbench.assistant.error.work-state" });
  // `running` and an unreadable state were refused above: what is still under way is paused or waiting on the person.
  // Only the source's ended writes are transferable. Never relax normal archive or a delegated work's checks.
  const carrying = transfer?.checking || sessionArchived && !!store.successor(actorId, workId)?.handoff?.checks.length;
  if (states.some((state, i) => assistantUnderWay(state) && !(carrying && group[i]?.work_id === workId && state === "needs-check"))) throw assistantErrors.state("Cannot archive a paused or waiting turn", { key: "workbench.assistant.error.archive-waiting" });
  if (!archived && store.successor(actorId, workId)) throw assistantErrors.state("This session has a successor", { key: "workbench.handoff.closed" });
  if (adapter) {
    const view = await adapter.readSession(sessionRef(expected));
    const ended = carrying && view.latest_run?.phase === "reconcile-required" && view.latest_run.ended_at !== null;
    if (view.checkpoint_busy || view.recovery && !carrying || view.latest_run && !isTerminalAgentPhase(view.latest_run.phase) && !ended) throw assistantErrors.state("Session still active or awaiting reconciliation", { key: "workbench.assistant.error.finish-round" });
  }
  current();
  if (!archived && store.permissionTransitions.isArchiving(workId) && !sessionArchived) throw assistantErrors.state("Archive still in progress", { key: "workbench.assistant.error.archiving" });
  try {
    if (transfer && archived && adapter) await transfer.commit(adapter, control, handoff_preview => {
      expected = store.update(actorId, workId, expected.revision, { handoff_preview }, false);
    });
    const finish = archived && host ? await beginAssistantWorkEnds(host, store, group, "archived", control) : undefined;
    if (archived && host) for (const member of group) {
      if (followUps.list(member.work_id).some(item => item.enabled)) await followUps.stopForArchive(member.work_id,
        { adapter: host.adapter(RUNTIME), control: assistantEndControl(store, member, control) });
      assertAssistantSessionSettled(host, member);
    }
    if (archived && lifecycle) await adapter!.withEffect!({ beforeEffect, assert_current: current }, () => lifecycle.archive(sessionRef(expected)));
    // A restore can arrive after SDK archive commits but before its acknowledgement. Close only the observed archive epoch.
    if (!archived && host) {
      const endings = (await Promise.all(group.map(async member => {
        const owner = assistantWorkEnding(host, member);
        if (!owner) return undefined;
        const state = await owner.read();
        return state?.lifecycle === "ending" ? { owner, state, member } : undefined;
      }))).filter(row => row !== undefined);
      if (endings.length && (!sessionArchived || endings.some(row => row.state.ended_reason !== "archived")
        || group.some(member => followUps.list(member.work_id).some(item => item.enabled)))) {
        throw assistantErrors.state("Previous work transition unfinished", { key: "workbench.assistant.error.transition-retry" });
      }
      for (const pending of endings) {
        assertAssistantSessionSettled(host, pending.member);
        await pending.owner.finish(pending.state.epoch, assistantEndControl(store, pending.member, control));
      }
    }
    await beforeEffect();
    expected = store.update(actorId, workId, expected.revision, { archived, handoff_preview: undefined });
    if (!archived && lifecycle) await adapter!.withEffect!({ beforeEffect, assert_current: current }, () => lifecycle.unarchive(sessionRef(expected)));
    await finish?.();
    current(); return expected;
  } catch (error) {
    // A different key on replay is a refusal, even while the original archive still needs recording.
    if (transfer && sessionArchived && error instanceof ActionError && error.code === "actions.conflict") throw error;
    const business = store.get(actorId, workId).archived;
    const execution = lifecycle ? await lifecycle.read(sessionRef(expected)).catch(() => null) : null;
    if (adapter && (execution === null || business !== (execution.view.state === "archived"))) {
      const state = { business: business ? "archived" : "active", execution: execution?.view.state ?? null };
      throw new ActionError("assistant.needs_check", "Session archive or restore incomplete", { recovery: "check_result", text_key: archived ? "workbench.assistant.error.archive-incomplete" : "workbench.assistant.error.restore-incomplete", kind: "conflict", details: { lifecycle: state }, cause: error });
    }
    throw error;
  }
}


/** Reopening reports the two current facts; it never guesses the lost request or changes either writer. */
export async function assistantSessionLifecycleProblem(ports: AssistantServicePorts, work: StoredWork): Promise<{ message: string } | undefined> {
  if (!work.session_id) return undefined;
  try {
    const adapter = (await ports.host()).adapter(RUNTIME);
    if (!adapter.sessionLifecycle) return { message: readWorkbenchText("workbench.assistant.error.session-state") };
    const result = await adapter.sessionLifecycle.read(sessionRef(work)), owner = result.owner;
    if (owner.actor_id !== work.actor_id || owner.plugin_id !== ASSISTANT_PLUGIN_ID || owner.install_id !== ASSISTANT_INSTALL_ID
      || owner.project_id !== workPartition(work)) return { message: readWorkbenchText("workbench.assistant.error.session-owner") };
    if (work.archived !== (result.view.state === "archived")) return { message: readWorkbenchText(work.archived ? "workbench.assistant.error.archive-incomplete" : "workbench.assistant.error.restore-incomplete") };
  } catch { return { message: readWorkbenchText("workbench.assistant.error.session-state") }; }
  return undefined;
}
