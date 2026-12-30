import { type ActionCallContext, findSubjectReader, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryNameGiven } from "@molis-ai/molis-work-contracts/services/memory";
import { actionReferenceOf, errorCode, untilAborted } from "@molis-ai/molis-work-plugin-sdk";
import type { AssistantMemorySourcePort } from "@molis-ai/molis-work-service-memory";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import { existingPartitionPluginHost } from "../partition-plugin-hosts.js";
import type { HostPersonEntry } from "../project-host-ports.js";
import { readerOutcome } from "./memory-upkeep.js";

const SHOWN = 5, LOOKED_AT = 20, WAIT_MS = 1_500;
type Thing = Pick<MemoryNameGiven, "by" | "kind" | "id">;
interface NamesPorts {
  readonly home: string;
  readonly localHost: Pick<HostPersonEntry, "projects" | "quietly" | "observeProjectActivity" | "actionClient" | "localPersonContext">;
  readonly assistantSources?: Pick<AssistantMemorySourcePort, "choiceOf">;
}

/**
 * What things in one project are called now, each asked of its own plugin; null: it is gone. Only in a project somebody has open: none is opened or
 * kept awake for it, and none of its plugins started (S-partition-wake-scope). One nobody can tell of, there or in time, is left out.
 */
export async function titlesNow<One extends Thing>({ home, localHost }: Pick<NamesPorts, "home" | "localHost">, project_id: string | null, things: readonly One[], within: AbortSignal): Promise<Map<One, string | null>> {
  const titles = new Map<One, string | null>(), done = new AbortController(), reference = localHost.projects().find(row => row.project_id === project_id && row.state === "ready");
  if (!reference || !existingPartitionPluginHost(home)?.isPartitionOpen(reference.project_id)) return titles;
  try {
    // Held while it is read, so that one about to go to sleep is either read or gone, never opened again for this.
    const lifetime = AbortSignal.any([localHost.observeProjectActivity(reference, done.signal), within]), until = <T>(answer: T | Promise<T>) => untilAborted(Promise.resolve(answer), lifetime);
    const caller: ActionCallContext = { ...await until(localHost.localPersonContext(reference, lifetime)), query_only: true, allowed_effects: ["read"] }, client = localHost.actionClient(reference, false);
    const views = await until(client.discover(caller));
    await Promise.all(things.map(async one => {
      const reader = findSubjectReader(views, one.kind, { plugin_id: one.by! });
      if (reader.found !== "one") return;
      try {
        const { title } = await until(client.invoke({ ...caller, signal: lifetime }, actionReferenceOf(reader.view), { subject_id: one.id })) as { title?: unknown };
        if (typeof title === "string") titles.set(one, title.trim());
      } catch (error) { if (readerOutcome(String(errorCode(error) ?? "")) === "missing") titles.set(one, null); }
    }));
  } catch { /* It went to sleep, or time ran out: what was read by then is told. */ } finally { done.abort(); }
  return titles;
}

/**
 * Of the names that went by a memory, the latest whose things still have them: an answer may never have been used, or the person has called it
 * otherwise since. A name nobody can tell of is shown as it was given.
 */
export async function namesStanding(ports: NamesPorts, given: readonly MemoryNameGiven[], signal?: AbortSignal): Promise<MemoryNameGiven[]> {
  const { localHost, assistantSources } = ports, latest = given.slice(0, LOOKED_AT), other = new Set<MemoryNameGiven>();
  const within = AbortSignal.any([AbortSignal.timeout(WAIT_MS), ...(signal ? [signal] : [])]);
  for (const one of latest) if (one.by === null) {
    try { if (assistantSources && assistantSources.choiceOf(LOCAL_PERSON_ACTOR_ID, one.id).title !== one.name) other.add(one); } catch { other.add(one); }
  }
  const plugins = latest.filter(one => one.by !== null);
  // One that does not answer is not waited for, also by what holds the Home open meanwhile.
  await localHost.quietly(() => withObservationSource("system_check", () => Promise.all([...new Set(plugins.map(one => one.project_id))].map(async project_id => {
    for (const [one, title] of await titlesNow(ports, project_id, plugins.filter(item => item.project_id === project_id), within)) if (title !== one.name) other.add(one);
  }))));
  signal?.throwIfAborted();
  return latest.filter(one => !other.has(one)).slice(0, SHOWN);
}
