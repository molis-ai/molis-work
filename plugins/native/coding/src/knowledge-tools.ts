import { codingData } from "./model-data.js";
import english from "../locales/en.json" with { type: "json" };
import { knowledgeCatalogId } from "./material-labels.js";
import type { ActionExecutionContext, ActionView, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MATERIALS_PROVIDER_ID, materialsActions } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { planTextMaterial, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { KNOWLEDGE_CATALOG_RELATED, KNOWLEDGE_CATALOG_WHOLE_PIECES, KNOWLEDGE_PROVIDER_ID, knowledgeActions, knowledgeCatalogText, knowledgeCatalogWhole } from "@molis-ai/molis-work-contracts/services/knowledge";

const key = (ref: ExactActionReference) => JSON.stringify([ref.capability_id, ref.provider_id]);

/**
 * The tools a round carries: the person's own picks, plus project knowledge (specs/project-knowledge, open to the built-in
 * Agent by default, the person's 2026-10-19 decision). Only knowledge the directory offers this plugin's Agent now is added,
 * so a knowledge action the person revoked in 对外接入, or one outside the round's Character, is simply not there.
 * Material references for selected files and snapshots also have their own permission-checked reader.
 */
export function withKnowledgeTools(chosen: readonly ExactActionReference[], offered: readonly ActionView[], character?: readonly ExactActionReference[] | null): ExactActionReference[] {
  const tools = [...chosen], have = new Set(chosen.map(key));
  for (const view of offered) {
    const provider = view.provider.provider_id;
    const readsMaterial = provider === MATERIALS_PROVIDER_ID && view.capability_id === materialsActions.read.capability_id;
    if ((provider !== KNOWLEDGE_PROVIDER_ID && !readsMaterial) || !view.availability.available || !view.action.audiences.includes("agent")) continue;
    const ref = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
    if (have.has(key(ref)) || (character && !character.some(allowed => key(allowed) === key(ref)))) continue;
    have.add(key(ref));
    tools.push(ref);
  }
  return tools;
}

type Control = Pick<ActionExecutionContext, "signal" | "beforeEffect">;

/**
 * 「项目资料目录」for a round that carries 「列出项目资料」 (specs/project-knowledge §6.4, PMAT-36): the whole catalog when it is
 * small, otherwise the pieces related to the round's words, titles and briefs only, so the Agent picks what to pull with its
 * tools. Null when the round cannot list knowledge, there is none, or the listing fails: the round goes on without it.
 */
export async function knowledgeCatalogMaterial(actions: Pick<PluginActionClient, "invoke"> | undefined, tools: readonly ExactActionReference[], words: string, control?: Control): Promise<AgentTextMaterial | null> {
  const list = knowledgeActions.list;
  if (!actions || !tools.some(tool => tool.capability_id === list.capability_id && tool.provider_id === KNOWLEDGE_PROVIDER_ID)) return null;
  try {
    // One listing, the related pieces first: it is the whole catalog when small, otherwise its first 20 are the related ones.
    const related = words.trim();
    const first = await actions.invoke(list, { ...(related ? { related_to: related } : {}), limit: KNOWLEDGE_CATALOG_WHOLE_PIECES }, control);
    const whole = knowledgeCatalogWhole(first);
    const pieces = whole ? first.pieces : first.pieces.slice(0, KNOWLEDGE_CATALOG_RELATED);
    if (!pieces.length) return null;
    return planTextMaterial({ material_id: knowledgeCatalogId, title: english.messages["coding.material.knowledge-catalog"],
      text: codingData("knowledge_catalog", knowledgeCatalogText({ total: first.total, whole, pieces })) });
  } catch (error) {
    if (control?.signal?.aborted) throw error;
    return null;
  }
}
