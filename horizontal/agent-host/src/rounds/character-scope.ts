import type { ActionReference, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionClient, AgentFrozenCharacter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { sameActionReference } from "@molis-ai/molis-work-plugin-sdk";
import { agentErrors } from "../errors.js";

/** The catalog decides each Skill read itself, so these are never a Character's to leave out (S-skill-catalog). */
const SKILL_READS: ReadonlySet<string> = new Set([skillCatalogActions.list, skillCatalogActions.readBodies, skillCatalogActions.readResource].map(action => action.capability_id));

/**
 * A round's actions as its Character may use them: one that names its actions sees, checks, suggests and calls those and no others. One that
 * names none takes all the round has. It only narrows what the round was granted, and holds wherever the round reaches an action: its own
 * calls, its children's, and a suggestion the person clicks afterwards.
 */
export function withinCharacter(client: AgentActionClient, character: Pick<AgentFrozenCharacter, "action_tools"> | undefined): AgentActionClient {
  const named = character?.action_tools;
  if (!named) return client;
  const allows = (ref: ActionReference) => ref.provider_id === SKILLS_PROVIDER_ID && SKILL_READS.has(ref.capability_id)
    || named.some(one => sameActionReference(one, ref));
  const allowsView = (view: ActionView) => allows({ capability_id: view.capability_id, provider_id: view.provider.provider_id });
  const required = (ref: ActionReference) => {
    if (!allows(ref)) throw agentErrors.role_execution_exceeded("Selected action exceeds the character's tool scope", { key: "workbench.agent-host.error.character-scope" });
  };
  const { discoverOne, check, prepareReview, offer, direct } = client;
  return {
    ...client,
    discover: async () => (await client.discover()).filter(allowsView),
    ...(discoverOne && { discoverOne: async ref => { const view = await discoverOne(ref); return view && allowsView(view) ? view : undefined; } }),
    ...(check && { check: async (ref, input) => { required(ref); return check(ref, input); } }),
    ...(prepareReview && { prepareReview: async (view, ...rest) => { required({ capability_id: view.capability_id, provider_id: view.provider.provider_id }); return prepareReview(view, ...rest); } }),
    ...(offer && { offer: async (proposal, ...rest) => { required(proposal.reference); return offer(proposal, ...rest); } }),
    ...(direct && { direct: view => allowsView(view) && direct(view) }),
    invoke: async (ref, ...rest) => { required(ref); return client.invoke(ref, ...rest); },
  };
}
