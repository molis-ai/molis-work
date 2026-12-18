import type { KnowledgeDispatchControl, PreparedKnowledgeCatalog } from "../knowledge-dispatch.js";
import { actionReasonForModel, isIrreversible, isSubjectReader, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PartitionId } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { KNOWLEDGE_PROVIDER_ID, knowledgeActions, knowledgeCatalogText } from "@molis-ai/molis-work-contracts/services/knowledge";
import { directEligible } from "./assistant-round-actions.js";

/** Capabilities named as not usable now are capped; the rest are counted, so the directory stays short. */
const UNAVAILABLE_SHOWN = 12;

/**
 * Every action this scope offers to agents, split by whether it can run now. What cannot run stays in the round's
 * directory with its owner's reason (handbook 13.4), so the round can tell the person what is missing and where to fix it;
 * it is never given to the round as a tool, and the action service still refuses it.
 */
export function agentActions(views: readonly ActionView[], limit: number): { offered: ActionView[]; unavailable: ActionView[] } {
  const agent = views.filter(view => view.action.audiences.includes("agent") && view.provider.provider_id);
  return { offered: agent.filter(view => view.availability.available).slice(0, limit), unavailable: agent.filter(view => !view.availability.available) };
}

/** Keep the provider identity even when two installations share a display name. Schemas stay deferred until requested. */
export function capabilityDirectory(offered: readonly ActionView[], unavailable: readonly ActionView[], confirm: ReadonlySet<string>): string {
  // A full directory can contain hundreds of actions. Keep every id, but send a given provider,
  // effect and permission outcome just once. A large repeated index can force compaction on the first lookup.
  const groups = new Map<string, { provider_id: string; effect: ActionView["action"]["effect"]; irreversible: boolean;
    direct_with_undo?: boolean; capability_ids: string[] }>();
  for (const view of offered) {
    const provider_id = view.provider.provider_id, effect = view.action.effect;
    const direct = effect !== "read" && directEligible(view, offered, confirm);
    const key = JSON.stringify([provider_id, effect, direct]);
    const group = groups.get(key);
    if (group) group.capability_ids.push(view.capability_id);
    else groups.set(key, { provider_id, effect, irreversible: isIrreversible(effect),
      ...(effect !== "read" && { direct_with_undo: direct }), capability_ids: [view.capability_id] });
  }
  const blocked = unavailable.slice(0, UNAVAILABLE_SHOWN).map(view => ({
    provider_id: view.provider.provider_id, capability_id: view.capability_id,
    reason: view.availability.available ? undefined : actionReasonForModel(view.provider, view.availability),
  }));
  return JSON.stringify({ available: [...groups.values()], unavailable: blocked, omitted: unavailable.length - blocked.length });
}

/** A reference in prose is for the model to recognise. Give it a direct lookup by the declared kind
 * without paging through every action schema. Two owners of the same kind must remain distinguishable. */
export function subjectReaderDirectory(offered: readonly ActionView[]) {
  const readers = offered.filter(view => view.action.effect === "read" && isSubjectReader(view.action))
    .map(view => ({ kinds: view.action.subject_kinds, provider_id: view.provider.provider_id, capability_id: view.capability_id }));
  if (readers.length) return JSON.stringify(readers);
}

/** What the Host reads for a round's situation besides the directory itself. */
export interface AssistantRoundFactPorts {
  /** How many pieces of project knowledge a round whose directory is `views` would see listed in a project, by source. */
  knowledgeTally?(projectId: string, views: readonly ActionView[]): { total: number; sources: Array<{ plugin_title: string; count: number }> } | null;
  /** The project's catalog for that round (specs/project-knowledge §6.4): whole when small, otherwise the pieces related to `words`. */
  knowledgeCatalog?(projectId: string, views: readonly ActionView[], words: string): Promise<PreparedKnowledgeCatalog | null>;
}

/**
 * The line 「本轮情况」 gives about the project's knowledge when the round may list it (specs/project-knowledge PMAT-33): a fact,
 * so a question that sounds general is not answered from general knowledge only because nothing said the project holds documents.
 * Empty for a round without 「列出项目资料」 (the personal space has its own knowledge, read like a project's), a count the Host cannot read now, and none counted: a project whose
 * sources are still being listed would otherwise be said to hold nothing.
 */
export function knowledgeFact(ports: AssistantRoundFactPorts, projectId: PartitionId, offered: readonly ActionView[]) {
  if (!ports.knowledgeTally || !offered.some(view => view.capability_id === knowledgeActions.list.capability_id && view.provider.provider_id === KNOWLEDGE_PROVIDER_ID)) return;
  try {
    const tally = ports.knowledgeTally(projectId, offered);
    return tally?.total ? tally : undefined;
  } catch { return; }
}

/**
 * 「项目资料目录」(specs/project-knowledge §6.4, PMAT-35): titles and briefs for the model to choose from, then pull the text with
 * tools, and each knowledge action's exact identity and input so it is called without looking it up. Empty when the round may
 * not list the partition's knowledge, or its catalog is unavailable or empty.
 */
export async function knowledgeDirectory(ports: AssistantRoundFactPorts, projectId: PartitionId, offered: readonly ActionView[], words: string): Promise<{ text: string; control?: KnowledgeDispatchControl }> {
  const tools = offered.filter(view => view.provider.provider_id === KNOWLEDGE_PROVIDER_ID && view.action.audiences.includes("agent"));
  if (!ports.knowledgeCatalog || !tools.some(view => view.capability_id === knowledgeActions.list.capability_id)) return { text: "" };
  let catalog: Awaited<ReturnType<NonNullable<AssistantRoundFactPorts["knowledgeCatalog"]>>>;
  try { catalog = await ports.knowledgeCatalog(projectId, offered, words); } catch { return { text: "" }; }
  if (!catalog?.catalog.pieces.length) { catalog?.control?.dispose(); return { text: "" }; }
  const actions = tools.map(view => {
    const schema = view.action.input_schema as { properties?: Record<string, unknown>; required?: string[] };
    return { capability_id: view.capability_id, properties: Object.keys(schema.properties ?? {}), required: schema.required ?? [] };
  });
  const header = JSON.stringify({ provider_id: KNOWLEDGE_PROVIDER_ID, actions });
  return { ...(catalog.control ? { control: catalog.control } : {}), text: [header, knowledgeCatalogText(catalog.catalog)].join("\n") };
}
