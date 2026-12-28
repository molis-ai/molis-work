import { type ActionCallContext, type ActionSubject, workExecutorRoleOf } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { takenWorkKind } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import type { RelationPorts } from "@molis-ai/molis-work-service-mainline";
import type { AssistantStore } from "./assistant/assistant-store.js";
import { ASSISTANT_WORK_KIND } from "./assistant/assistant-work-line.js";
import type { HostObservation } from "./observation-host.js";

const RUNTIME = "prologue";

/** What finding relations between matters asks of the Host (122-3): the work records, whose conversation a session is, and which waits for which. */
export function relationPorts(host: {
  readonly observation?: Pick<HostObservation, "layer">;
  readonly works?: () => Pick<AssistantStore, "ofSession" | "carriedIn">;
  agents(): Promise<AgentHost | undefined>;
  /** What is installed in the caller's project, by its Manifest: nothing is started for it. */
  manifests(caller: ActionCallContext): Promise<readonly PluginManifest[]>;
}): RelationPorts {
  const runtime = async () => { const agents = await host.agents(); return agents?.runs(RUNTIME) ? { agents, adapter: agents.adapter(RUNTIME) } : undefined; };
  return {
    touches: async (caller, since) => await host.observation?.layer.objectTouches(caller, since) ?? { touches: [], missing: [{ code: "lost" }] },
    async conversations(caller, sessions) {
      // A plugin that carries work on says by its own declaration which of its objects is a conversation. Where the platform answers for one that only
      // takes work, the conversation goes by its session.
      const kindOf = new Map<string, { readonly kind: string; readonly by_session: boolean }>();
      for (const { plugin_uuid, actions = [], agent } of await host.manifests(caller)) {
        const kind = actions.find(({ action }) => workExecutorRoleOf(action) === "session.open")?.action.subject_kinds[0];
        if (kind !== undefined) kindOf.set(plugin_uuid, { kind, by_session: false });
        else if (agent?.conversation?.takes_work) kindOf.set(plugin_uuid, { kind: takenWorkKind(plugin_uuid), by_session: true });
      }
      const { agents, adapter } = await runtime() ?? {}, project = caller.project_id!;
      const inHand = new Set(sessions.length ? await adapter?.projectBoard?.inHand(project) ?? [] : []);
      const underWay = async (session_id: string): Promise<boolean> => {
        if (inHand.has(session_id)) return true;
        // A session that cannot be read any more has nothing under way.
        const phase = (await adapter?.readSessionStatus?.({ runtime_id: RUNTIME, session_id }).catch(() => undefined))?.status.latest_phase;
        return !!phase && !isTerminalAgentPhase(phase);
      };
      const placeOf = async (session_id: string): Promise<{ subject?: ActionSubject; item_id?: string }[]> => {
        const works = host.works?.(), own = works?.ofSession(caller.actor_id, session_id), work = own ?? works?.carriedIn(caller.actor_id, session_id);
        const places = work ? [work.work_item_id ? { item_id: work.work_item_id } : { subject: { kind: ASSISTANT_WORK_KIND, id: work.work_id } }] : [];
        if (own) return places;
        await adapter?.collaboration?.boards?.handouts.load(session_id).catch(() => undefined);
        const at = agents?.conversation(session_id), its = at && kindOf.get(at.owner.plugin_id), id = its?.by_session ? session_id : at?.item_id;
        return [...places, ...(its && id !== undefined ? [{ subject: { kind: its.kind, id } }] : [])];
      };
      const found = await Promise.all(sessions.map(async session => {
        // What a sub-task or a handed-out part does is done for the conversation all of it is for.
        const chain = [session, ...await agents?.allAbove(session).catch(() => []) ?? []].reverse();
        return [session, { root: chain[0]!, places: (await Promise.all(chain.map(placeOf))).flat(), unfinished: (await Promise.all(chain.map(underWay))).some(Boolean) }] as const;
      }));
      return { found: new Map(found), kinds: new Set([ASSISTANT_WORK_KIND, ...[...kindOf.values()].map(({ kind }) => kind)]) };
    },
    async waits(caller) {
      const board = (await runtime())?.adapter.projectBoard;
      return (await board?.read(caller.project_id!))?.items.flatMap(({ session_id, waits_for = [] }) => waits_for.map(after => ({ session: session_id, after }))) ?? [];
    },
  };
}
