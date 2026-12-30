import { type ActionCallContext, type ActionSubject, workExecutorRoleOf } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { takenWorkKind } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { ASSISTANT_WORK_KIND, type AssistantStore } from "@molis-ai/molis-work-service-assistant";
import type { RelationPlaces, RelationPorts } from "@molis-ai/molis-work-service-mainline";
import type { HostObservation } from "./observation-host.js";

const RUNTIME = "prologue";

/**
 * Which object a plugin's conversation is, by the plugin. One that carries work on says so by its own declaration. Where the platform answers for one
 * that only takes work, the conversation goes by its session.
 */
export function conversationKinds(manifests: readonly PluginManifest[]): ReadonlyMap<string, { readonly kind: string; readonly by_session: boolean }> {
  const kindOf = new Map<string, { readonly kind: string; readonly by_session: boolean }>();
  for (const { plugin_uuid, actions = [], agent } of manifests) {
    const kind = actions.find(({ action }) => workExecutorRoleOf(action) === "session.open")?.action.subject_kinds[0];
    if (kind !== undefined) kindOf.set(plugin_uuid, { kind, by_session: false });
    else if (agent?.conversation?.takes_work) kindOf.set(plugin_uuid, { kind: takenWorkKind(plugin_uuid), by_session: true });
  }
  return kindOf;
}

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
    touches: async (caller, since, about) => await host.observation?.layer.objectTouches(caller, since, about) ?? { touches: [], missing: [{ code: "lost" }] },
    views: async (caller, since) => await host.observation?.layer.objectViews(caller, since) ?? [],
    async conversations(caller, sessions) {
      const kindOf = conversationKinds(await host.manifests(caller));
      const { agents, adapter } = await runtime() ?? {};
      const placeOf = async (session_id: string): Promise<Omit<RelationPlaces, "session">> => {
        const works = host.works?.(), own = works?.ofSession(caller.actor_id, session_id), work = own ?? works?.carriedIn(caller.actor_id, session_id);
        const subject = work && { kind: ASSISTANT_WORK_KIND, id: work.work_id }, places: { subject?: ActionSubject; item_id?: string }[] = subject ? [work.work_item_id ? { item_id: work.work_item_id } : { subject }] : [];
        if (own && subject) return { conversation: subject, places };
        await adapter?.collaboration?.boards?.handouts.load(session_id).catch(() => undefined);
        const at = agents?.conversation(session_id), its = at && kindOf.get(at.owner.plugin_id), id = its?.by_session ? session_id : at?.item_id;
        const there = its && id !== undefined ? { kind: its.kind, id } : undefined, conversation = subject ?? there;
        return { ...(conversation ? { conversation } : {}), places: [...places, ...(there ? [{ subject: there }] : [])] };
      };
      const read = new Map<string, Promise<RelationPlaces>>();
      const one = (session: string) => { const before = read.get(session), found = before ?? placeOf(session).then(at => ({ session, ...at })); if (!before) read.set(session, found); return found; };
      const found = await Promise.all(sessions.map(async session => [session, await Promise.all([session, ...await agents?.allAbove(session).catch(() => []) ?? []].map(one))] as const));
      return { found: new Map(found), kinds: new Set([ASSISTANT_WORK_KIND, ...[...kindOf.values()].map(({ kind }) => kind)]) };
    },
    async underWay(caller, sessions) {
      if (!sessions.length) return new Set();
      const { adapter } = await runtime() ?? {}, inHand = new Set(await adapter?.projectBoard?.inHand(caller.project_id!) ?? []);
      return new Set((await Promise.all(sessions.map(async session_id => {
        if (inHand.has(session_id)) return [session_id];
        // A session that cannot be read any more has nothing under way.
        const phase = (await adapter?.readSessionStatus?.({ runtime_id: RUNTIME, session_id }).catch(() => undefined))?.status.latest_phase;
        return phase && !isTerminalAgentPhase(phase) ? [session_id] : [];
      }))).flat());
    },
    async waits(caller) {
      const board = (await runtime())?.adapter.projectBoard;
      return (await board?.read(caller.project_id!))?.items.flatMap(({ session_id, waits_for = [] }) => waits_for.map(after => ({ session: session_id, after }))) ?? [];
    },
  };
}
