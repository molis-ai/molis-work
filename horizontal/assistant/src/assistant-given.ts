import type { ActionReference, ActionView, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { assistantErrors } from "./assistant-errors.js";
import type { SendIntent } from "./assistant-inputs.js";
import type { StoredRound, StoredWork } from "./assistant-store.js";
import { actionKey } from "./change-undos.js";

/**
 * What a round may do, by name: each of the space's actions (`actionKey`), remembering, and what it may look at and press in of the side panel (`Surface`). A round
 * that goes on by itself from something that appeared or changed, and whatever comes of it until the person speaks there, has nothing that the round that waited had
 * not, and nothing that was taken back since (S-continuation-start). Its folder is the conversation's, as the person has it set (S-assistant-round-folder).
 */
const MEMORY = "memory";
/** What of the side panel the person lets their AI use. */
export type Surface = "browser" | "desktop";
const surfaceName = (surface: Surface): string => `surface:${surface}`;

const refOf = ({ capability_id, provider }: ActionView): ExactActionReference => ({ capability_id, provider_id: provider.provider_id });

/** What a round begun in the work now could do, within what the work is held to. `remembers`: nothing keeps its conversation from the person's memories. */
export async function givenNow(work: StoredWork, authority: AgentStartAuthority, runtime: string, { remembers, surfaces }: { readonly remembers: boolean; readonly surfaces: readonly Surface[] }): Promise<readonly string[]> {
  const views = await (await authority.actions?.(runtime))?.discover() ?? [], all = [...views.map(view => actionKey(refOf(view))), ...(remembers ? [MEMORY] : []), ...surfaces.map(surfaceName)];
  const most = work.limited_to && new Set(work.limited_to);
  return most ? all.filter(name => most.has(name)) : all;
}

/** What the person did themselves, though the Host starts the round for it: they answered its question, gave it a folder, connected an account it asked for, or pressed something a page words for them. What its parent answers is not theirs. */
export const byPerson = (intent: SendIntent | undefined, writtenBy: StoredRound["written_by"]): boolean =>
  writtenBy === "page" || !!intent?.persons_part || !intent?.parent_answer && (intent?.event?.source === "parked-answer" || intent?.event?.source === "folder-answer");

/**
 * What the next round of the work may do at most; nothing where it is held to nothing. The person's own words, or a page's of theirs, end it. A part has it from the
 * conversation that hands it out, as that stands then.
 */
export function limitOf({ limited_to }: Pick<StoredWork, "limited_to">, intent: SendIntent | undefined, writtenBy: StoredRound["written_by"], parent: () => StoredWork | undefined): readonly string[] | undefined {
  if (!intent?.byHost || byPerson(intent, writtenBy)) return undefined;
  if (intent.event?.source === "delegation" || intent.event?.source === "correction") return parent()?.limited_to;
  const { given } = intent;
  return !given ? limited_to : limited_to ? limited_to.filter(name => given.has(name)) : [...given];
}

/** The authority of a round that is held to this. */
export function limited(authority: AgentStartAuthority, limit: readonly string[] | undefined): AgentStartAuthority {
  if (!limit) return authority;
  const given = new Set(limit), { actions, memory, ...rest } = authority, may = (action: ActionReference) => given.has(actionKey(action)), ofView = (view: ActionView) => may(refOf(view));
  const held = (action: ActionReference) => { if (!may(action)) throw assistantErrors.action_revoked("The round that waited could not do this", { key: "common.error.forbidden" }); };
  return { ...rest, ...(memory && given.has(MEMORY) ? { memory } : {}), ...(actions ? { actions: async (...args: Parameters<NonNullable<AgentStartAuthority["actions"]>>) => {
    const { memory: looksUp, ...all } = await actions(...args);
    return { ...all, ...(looksUp && given.has(MEMORY) ? { memory: looksUp } : {}), discover: async () => (await all.discover()).filter(ofView),
      ...(all.discoverOne ? { discoverOne: async (action: ActionReference) => { const view = await all.discoverOne!(action); return view && ofView(view) ? view : undefined; } } : {}),
      ...(all.check ? { check: async (action: ExactActionReference, input: unknown) => { held(action); await all.check!(action, input); } } : {}),
      ...(all.prepareReview ? { prepareReview: async (...call: Parameters<NonNullable<AgentActionClient["prepareReview"]>>) => { held(refOf(call[0])); return await all.prepareReview!(...call); } } : {}),
      invoke: async (action, ...rest) => { held(action); return await all.invoke(action, ...rest); } } satisfies AgentActionClient;
  } } : {}) };
}

/** What the work may do now, within what it is held to: for a helper of its rounds that goes on, as for these themselves. */
export const authorityOf = async (ports: { authority(work: StoredWork): Promise<AgentStartAuthority> }, work: StoredWork): Promise<AgentStartAuthority> => limited(await ports.authority(work), work.limited_to);

/** Whether a round that is held to this may have the side panel: as long as nothing of it is open to the AI now that was not then. */
export const mayUsePanel = (limit: readonly string[] | undefined, surfaces: readonly Surface[]): boolean => !limit || surfaces.every(surface => limit.includes(surfaceName(surface)));
