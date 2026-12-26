import { LOCAL_PERSON_ACTOR_ID, workExecutorRoleOf } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { partsOfTurnedOff, PluginDispatches, sessionSubagentExecution, type AgentHost, type AgentStartAuthority, type DispatchTakers } from "@molis-ai/molis-work-service-agent-host";
import { resolveHomeDirectory } from "@molis-ai/molis-work-storage";
import type { AgentWorks } from "./agent-works.js";
import { isPlatformAgent } from "./agent-definitions/builtin-agents.js";
import type { SharedAssistantStore } from "./assistant/assistant-store.js";
import { onwardHanded } from "./assistant/executor-handed.js";
import { ownAsksOver, tellPart } from "./notifications/parts.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { onPluginChanged } from "./partition-plugin-scope.js";
import { onHomePermissionRevoked } from "./permission-host.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { repeatingFailure } from "@molis-ai/molis-work-host-base";

const recovery = repeatingFailure("agent-host", "plugin_subagent_recovery_failed");

const dispatching = repeatingFailure("agent-host", "plugin_dispatch_failed");

/** The plugin's own pages in the project read its conversations again: something of them changed that no page of its did. */
export const conversationsChanged = (homeDirectory: string, { plugin_id, project_id }: { readonly plugin_id: string; readonly project_id: string }): void =>
  pluginPagesFor(homeDirectory).events.invalidate({ plugin_uuid: plugin_id, provider_id: plugin_id, partition_id: project_id, current: () => true }, { topics: ["self"] });

/** What the Agent of a running installation hands to roles in this project, on the Home's one budget of what runs at once (dispatch/plugin-scene.ts). `takers`: the other plugins there that take work. `works`: what plugins have done by id, which a part may be for. */
export function bindPluginDispatches(caller: HostPluginCaller, project_id: string, homeDirectory: string, host: AgentHost, store: SharedAssistantStore, assertMayStart: () => void, authorize: () => Promise<AgentStartAuthority>, takers: DispatchTakers | undefined, works: Pick<AgentWorks, "atWork" | "onward">): void {
  const owner = { project_id, plugin_id: caller.plugin_id, install_id: caller.install_id, actor_id: caller.actor_id }, home = store();
  if (host.dispatches(owner) || caller.signal?.aborted) return;
  host.bindDispatches(owner, new PluginDispatches(host, { owner, slots: home.dispatchSlots(LOCAL_PERSON_ACTOR_ID), failures: dispatching, assertActive: () => caller.assertActive(), assertMayStart, authorize, ...(takers ? { takers } : {}),
    // What a part asks stands in the conversation that handed it out, on this plugin's page.
    tell: (of, part, news, since) => { tellPart(homeDirectory, owner, of, part, news, since); if (of.id !== part.id) conversationsChanged(homeDirectory, owner); },
    // One that answers for the work it takes itself (`defineWorkExecutorActions`) keeps its conversations itself, and tells of them.
    ...(caller.declaration.manifest.actions?.some(({ action }) => workExecutorRoleOf(action)) ? {} : { answered: { changed: () => conversationsChanged(homeDirectory, owner) } }),
    atWork: () => works.atWork(owner),
    onward: (round, start) => works.onward(round, () => onwardHanded(homeDirectory, host.adapter("prologue"), project_id, caller.plugin_id, round, start)),
    limits: () => { const { materialsPerSend, followUps } = home.preferences.budgets(LOCAL_PERSON_ACTOR_ID); return { materials: materialsPerSend, followUps }; } }, caller.signal), caller.signal);
}

/**
 * What another plugin took ends where the AI of the one that handed it out may work no more (`mayWork`), whatever took that away, or the one that has it is off,
 * and whether or not it ran then (C-09): looked at as the Host starts, each time a plugin of this Home changed, and as the person takes a permission of one
 * back. The platform's own Agents are never off.
 */
export function endPartsOfTurnedOff(home: string, host: AgentHost, takers: DispatchTakers, mayWork: (plugin: { readonly plugin_id: string; readonly project_id: string }) => boolean | undefined, ended: AbortSignal): void {
  const adapter = host.adapter("prologue");
  if (!adapter.collaboration?.boards) return;
  const end = partsOfTurnedOff(adapter, { takers, isOff: (plugin, as) => !isPlatformAgent(plugin.plugin_id) && !ended.aborted
    && (as === "giver" ? mayWork(plugin) : existingPartitionPluginHost(home)?.isOn(plugin.plugin_id, plugin.project_id)) === false,
    over: (giver, of, part) => tellPart(home, giver, of, part, null), failed: (part, error) => dispatching.failed(part, error) });
  const look = async (): Promise<void> => {
    try {
      const plugins = existingPartitionPluginHost(home);
      if (!plugins || ended.aborted) return;
      ownAsksOver(home, (plugin_id, project_id) => !isPlatformAgent(plugin_id) && !plugins.isOn(plugin_id, project_id));
      await end();
      dispatching.worked("turned-off");
    } catch (error) { if (!ended.aborted) dispatching.failed("turned-off", error); }
  };
  const changed = resolveHomeDirectory(home), soon = () => setImmediate(() => { void look(); });
  const offs = [onPluginChanged(which => { if (which === undefined || which === changed) soon(); }), onHomePermissionRevoked(home, ({ subjectKey }) => { if (subjectKey.startsWith("plugin:")) soon(); })];
  ended.addEventListener("abort", () => { for (const off of offs) off(); }, { once: true });
  void look();
}

/** A successfully started installation may reclaim only its own unopened SDK children.
 * Neither a page read nor an activation starts the model runtime. Reopen authority at admission. */
export function recoverPluginSubagents(caller: Pick<HostPluginCaller, "project_id" | "plugin_id" | "install_id" | "actor_id" | "signal" | "assertActive">, host: AgentHost, started: Promise<void>,
  store: () => Pick<ReturnType<SharedAssistantStore>, "dispatchSlots">, authorize: (session_id: string) => Promise<AgentStartAuthority>) {
  const { project_id, plugin_id, install_id, actor_id, signal } = caller;
  if (!project_id) return;
  void started.then(async () => {
    if (signal?.aborted) return;
    caller.assertActive();
    const adapter = host.adapter("prologue"), port = adapter.subagents;
    if (!port?.queuedParents || !port.queueCandidates || !port.resumeQueued || !port.assertCurrent) return;
    const parents = await port.queuedParents({ project_id, plugin_id, install_id, actor_id });
    if (!parents.size || signal?.aborted) return;
    const capacity = store().dispatchSlots(LOCAL_PERSON_ACTOR_ID);
    const candidates = [...port.queueCandidates(parents)].sort((a, b) => a.accepted_at - b.accepted_at);
    for (const item of candidates) {
      const { parent_run, child_run, reservation, subagent_id } = item;
      const key = "subagent:" + child_run.session_id;
      if (capacity.closed || capacity.reserved(key) || capacity.waiting(key)) continue;
      const check = () => {
        caller.assertActive();
        if (!capacity.reserved(key) || capacity.closed) throw new Error("Child reservation withdrawn");
      };
      const resume = async () => {
        check();
        const session = await adapter.readSession({ runtime_id: "prologue", session_id: parent_run.session_id });
        const owner = session.owner;
        if (owner.actor_id !== actor_id || owner.project_id !== project_id || owner.install_id !== install_id || owner.plugin_id !== plugin_id
          || session.checkpoint_busy || session.recovery || !session.runs.some(run => run.run_id === parent_run.run_id))
          throw new Error("Original session cannot resume");
        const parent = await adapter.read(parent_run), authority = await authorize(parent_run.session_id);
        const execution = sessionSubagentExecution(host, authority, session, parent);
        const slot = await execution.childSlot?.(child_run.session_id);
        if (!slot || slot.reservation !== reservation || await port.admission?.(parent_run, child_run) !== reservation)
          throw new Error("Original child permission changed");
        const fence = await slot.enter();
        check();
        // Verify the sealed attempt here. The SDK conditionally replaces it under its board lock.
        // The following fences must keep checking the installation, permission and slot through that replacement.
        port.assertCurrent!(parent_run, subagent_id, child_run);
        // One that works for what another plugin handed over begins only while that may still go on (S-executor-handed).
        const begun = await host.dispatches(owner)?.onward(parent_run, async () => { await port.resumeQueued!(parent_run, subagent_id, child_run, { actor_id, execution: {
          ...execution, childSlot: async () => slot,
          assertBeforeStart: () => { execution.assertBeforeStart?.(); authority.assertMayStart?.(); check(); fence(); },
        } }); return true; });
        if (!begun) throw new Error("The work this sub-task is for was stopped or taken back");
        recovery.worked(key);
      };
      // A stopped sealed attempt has no live Run to release its place. Never remove a retry of the same session.
      let unsubscribe: (() => void) | undefined;
      const detach = () => {
        unsubscribe?.();
        signal?.removeEventListener("abort", withdraw);
      };
      const withdraw = () => {
        detach();
        capacity.detach(item);
      };
      const current = () => port.queueCandidates!(parents).some(candidate =>
        candidate.subagent_id === subagent_id && candidate.child_run.run_id === child_run.run_id && candidate.reservation === reservation);
      unsubscribe = await port.subscribe?.(parent_run, () => { if (!current()) withdraw(); });
      if (signal?.aborted || capacity.closed || capacity.waiting(key) || capacity.reserved(key) || !current()) { detach(); continue; }
      signal?.addEventListener("abort", withdraw, { once: true });
      capacity.wait(key, { owner: item, accepted: item.accepted_at, grant() {
        detach();
        void resume().catch(error => {
          capacity.forget(key);
          if (!signal?.aborted && !capacity.closed) {
            port.queueUnconfirmed?.(parent_run, subagent_id, child_run);
            recovery.failed(key, error);
          }
        });
      } });
    }
    recovery.worked(install_id);
  }).catch(error => { if (!signal?.aborted) recovery.failed(install_id, error); });
}
