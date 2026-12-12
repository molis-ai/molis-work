import type { ActionExecutionContext, ActionView, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { skillChoiceRow, skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import english from "../locales/en.json" with { type: "json" };
import { autoCatalog } from "./material-labels.js";
import { codingData } from "./model-data.js";
import { SKILLS_PROVIDER_ID, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";

const key = (ref: ExactActionReference) => JSON.stringify([ref.capability_id, ref.provider_id]);
const { readBodies, readResource } = skillCatalogActions;

interface RoundSkills {
  automatic: SkillCatalogEntry[];
  selectedFiles: boolean;
}

/**
 * The pre-round directory often omits the catalog's reads: only the Host can attach `skill_round`. Use exact action identities
 * within the Character's ceiling. The Host checks these again at start, then checks the installed method and path at every read.
 */
export function withSkillTools(chosen: readonly ExactActionReference[], offered: readonly ActionView[], character: readonly ExactActionReference[] | null | undefined,
  skills: RoundSkills): ExactActionReference[] {
  const tools = [...chosen];
  const include = ({ capability_id }: { capability_id: string }) => {
    const ref = { capability_id, provider_id: SKILLS_PROVIDER_ID };
    if (character && !character.some(allowed => key(allowed) === key(ref))) return false;
    const view = offered.find(item => item.provider.provider_id === ref.provider_id && item.capability_id === capability_id);
    if (view && !view.availability.available) return false;
    if (!tools.some(tool => key(tool) === key(ref))) tools.push(ref);
    return true;
  };
  const mayChoose = skills.automatic.length > 0 && include(readBodies);
  if (skills.selectedFiles || (mayChoose && skills.automatic.some(entry => entry.resources.length))) include(readResource);
  return tools;
}

type Control = Pick<ActionExecutionContext, "signal" | "beforeEffect">;

/** One metadata read under this installation's `skills:read`. A pick may need files even when automatic choices are off.
 * Only the Host decides whether a selection counts as named. An unselected manual Skill never contributes a tool or a row. */
export async function roundSkillsOf(actions: Pick<PluginActionClient, "invoke"> | undefined, selected: readonly SkillSelection[],
  automatic: boolean, control?: Control): Promise<RoundSkills> {
  const scope: RoundSkills = { automatic: [], selectedFiles: false };
  if (!actions || (!automatic && !selected.length)) return scope;
  const chosen = new Set(selected.map(skillSelectionKey));
  try {
    const { skills } = await actions.invoke(skillCatalogActions.list, {
      view: "model", applies_to: "coding", states: chosen.size ? ["auto", "manual"] : ["auto"],
    }, control);
    for (const entry of skills) {
      if (!entry.availability.available || entry.state === "off") continue;
      if (chosen.has(skillSelectionKey(entry.ref))) scope.selectedFiles ||= entry.resources.length > 0;
      else if (automatic && entry.state === "auto") scope.automatic.push(entry);
    }
    return scope;
  } catch (error) {
    if (control?.signal?.aborted || (error as { code?: unknown })?.code === "actions.cancelled") throw error;
    return { automatic: [], selectedFiles: false };
  }
}

/**
 * 「可自动使用的技能」for one round (SKP-10): the name, description, when-to-use and exact reference of every automatic Skill the round can
 * read, and how to read one with the round's tool. Skills the person named or chose this round are left out: their bodies already travel with
 * it and are the ones to follow. Null when the round carries no read tool or has nothing to offer, so nothing is said or added then.
 */
export function autoSkillMaterial(entries: readonly SkillCatalogEntry[], tools: readonly ExactActionReference[]): AgentTextMaterial | null {
  if (!tools.some(tool => key(tool) === key({ capability_id: readBodies.capability_id, provider_id: SKILLS_PROVIDER_ID }))) return null;
  // Agent Host carries large instruction materials as ordered parts. Never drop the tail of the catalog.
  const listed = entries.map(skillChoiceRow);
  if (!listed.length) return null;
  return {
    material_id: autoCatalog.material_id,
    // A model resource uses the registered English title even when the caller's UI uses another language.
    title: english.messages[autoCatalog.title.key],
    text: codingData("automatic_skills", listed),
    instruction_prompt_id: autoCatalog.prompt_id,
  };
}
