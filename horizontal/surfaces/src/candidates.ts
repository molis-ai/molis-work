import { actionReachesAudience, type ActionSchema, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import type { SurfaceCandidate } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { directoryAction } from "./operations.js";

/**
 * A model proposes it and the person presses it, so its provider offers it to both. A query with an `input_type` answers the platform
 * surface that speaks that type (a values read, a search source, a kit report): nobody presses it.
 */
function canBeProposed({ operation, action, availability }: ActionView): boolean {
  return availability.available && actionReachesAudience(action, "user") && actionReachesAudience(action, "agent")
    && !(operation === "query" && action.input_type !== undefined);
}

/** Read off the declaration: building every contract's validator here would hold the Host up for seconds, and most are never called. */
const needsInput = ({ required, anyOf, oneOf, allOf }: ActionSchema): boolean => Boolean(Array.isArray(required) && required.length || anyOf || oneOf || allOf);

/**
 * Everything in the caller's own directory and Skill catalog that can go on a surface, in their order. Nothing is listed here by name, so
 * what is installed, connected or enabled later is here too. `isMcpTool` is the Host's, which gives those tools their ids.
 */
export function surfaceCandidates(views: readonly ActionView[], skills: readonly SkillCatalogEntry[], isMcpTool: (view: ActionView) => boolean): SurfaceCandidate[] {
  return [
    ...views.filter(canBeProposed).map((view): SurfaceCandidate => {
      const { primary: _primary, ...identity } = directoryAction(view, false), { title, description, effect, subject_kinds, input_schema } = view.action;
      return { kind: isMcpTool(view) ? "mcp_tool" : "action", title, description, provider: view.provider.title, ...identity, effect, subject_kinds: [...subject_kinds], needs_input: needsInput(input_schema) };
    }),
    ...skills.filter(skill => skill.availability.available && skill.state !== "off" && skill.user_invocable).map((skill): SurfaceCandidate => ({
      kind: "skill", title: skill.name, description: skill.description, provider: skill.pack.title, skill: skill.ref,
      ...(skill.when_to_use ? { when_to_use: skill.when_to_use } : {}), applies_to: skill.applies_to,
    })),
  ];
}
