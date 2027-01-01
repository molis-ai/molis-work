import { defineSubjectContextAction, type ActionCallContext, type ActionClient, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { standsInKnowledge } from "@molis-ai/molis-work-service-agent-host";
import { goneSources } from "@molis-ai/molis-work-service-agent-host/testing";
import { KnowledgeService } from "@molis-ai/molis-work-service-knowledge";
import { person } from "./reference-owners.js";

/** Documents whose owner takes as long over each as it is told to (`null`: for ever), and the sources check over the knowledge service that asks it. */
export function slowDocuments() {
  const takes = new Map<string, number | null>(), archived = new Set<string>(), calls: string[][] = [], stopped: string[] = [], asked: string[] = [];
  const definition = defineSubjectContextAction("docs.subject.read", "doc", "Documents", []);
  const view = { ...definition, provider: { provider_id: "docs", title: "Docs", kind: "plugin" }, availability: { available: true } } as unknown as ActionView;
  const client = { discover: async () => [view], invoke: async (_caller: ActionCallContext, _reference: unknown, { subject_id: id }: { subject_id: string }) =>
    ({ subject: { kind: "doc", id }, revision: "1", title: id, content: "x", truncated: false, next_cursor: null }) } as unknown as ActionClient;
  const knowledge = new KnowledgeService({ cards: { get: () => null } as never, search: async () => { throw new Error("Not searched"); },
    sourceState: async ({ caller }, { id }) => {
      asked.push(id);
      const ms = takes.get(id);
      if (ms !== undefined) await new Promise<void>((answered, stop) => {
        const timer = ms === null ? undefined : setTimeout(answered, ms);
        caller.signal?.addEventListener("abort", () => { clearTimeout(timer); stopped.push(id); stop(caller.signal!.reason); });
      });
      return archived.has(id) ? "archived" : "active";
    } });
  const stands = standsInKnowledge(({ subjects }) => { calls.push(subjects.map(({ id }) => id)); return knowledge.standing({ client, caller: person("a", []) }, subjects); });
  const source = (id: string): MaterialRef => ({ subject: { kind: "doc", id }, pin: { mode: "current", read_revision: "1" } });
  return { takes, archived, calls, stopped, asked, source, gone: async (ids: readonly string[], ms: number, during?: "any") =>
    (await goneSources({ sourceStands: (ref: MaterialRef) => stands(ref.subject) } as never, ids.map(source), ms, "prologue", during)).map(({ subject }) => subject.id) };
}
