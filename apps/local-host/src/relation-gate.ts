import { type ActionCallContext, type ActionClient, type ActionExecutionContext, actionInputSubject, type ActionSubject, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { MAINLINE_PROVIDER_ID, mainlineErrors } from "@molis-ai/molis-work-contracts/services/mainline";
import { type RelationDecideRequest, relationActions } from "@molis-ai/molis-work-contracts/services/relations";
import { homeBinding, hostLog } from "@molis-ai/molis-work-host-base";
import { subjectInUse } from "@molis-ai/molis-work-service-agent-host";
import { type InTheWay, inTheWay, type MainlineItemPorts, type RelationPorts } from "@molis-ai/molis-work-service-mainline";

/**
 * Before the Assistant changes something another conversation of the person's is still changing, for another matter, it stops and the person says
 * which goes first (122-3 ⑥). Asked at the one place its changes go through, so it does not hang on the model thinking of it.
 */
type Gate = (caller: ActionCallContext, subject: ActionSubject, beforeEffect: () => Promise<void>) => Promise<InTheWay | undefined>;
const gates = homeBinding<Gate>("relation-gate");
export const bindRelationGate = (home: string, clientFor: (caller: ActionCallContext) => ActionClient, items: MainlineItemPorts, relations: RelationPorts): (() => void) =>
  gates.bind(home, (caller, subject, beforeEffect) => inTheWay({ ...caller, beforeEffect } as ActionExecutionContext, clientFor(caller), items, relations, subject));

/**
 * Throws before anything is done when something is in the way. `beforeEffect`: whether the round still goes on (C-09): a person who stopped it
 * meanwhile is asked nothing. `person`: whether anyone is there to be asked, and told of the relation they are asked about, to show it where they are.
 */
export async function assertNotInTheWay(home: string, caller: ActionCallContext, view: ActionView, input: unknown, beforeEffect: () => Promise<void>, person: { there(): boolean; told(relation_id: string): void }): Promise<void> {
  // Only what comes back as another version of the thing is a change of it, as where the relations are found.
  if (view.operation !== "command" || !view.action.result_subject || view.action.result_subject.revision === undefined) return;
  const subject = actionInputSubject(view.action, input), gate = subject && gates.get(home);
  if (!gate || !person.there()) return;
  let stopped: { readonly error: unknown } | undefined;
  const before = async () => { try { await beforeEffect(); } catch (error) { stopped = { error }; throw error; } };
  // What cannot be looked up says nothing of the change: without it the Assistant could change nothing at all.
  const found = await gate(caller, subject, before).catch(error => { if (stopped) throw stopped.error; caller.signal?.throwIfAborted(); hostLog.warn("assistant", "relations_not_asked", error); return undefined; });
  if (!found) return;
  const refused = mainlineErrors.subject_in_use("Another conversation is changing it", { key: "workbench.mainline.error.subject-in-use" });
  if ("unplaced" in found) throw subjectInUse(refused, undefined);
  if (found.unkept !== undefined) hostLog.warn("assistant", "relation_not_kept", found.unkept);
  await before();
  person.told(found.relation_id);
  throw subjectInUse(refused, { ...(found.thing === undefined ? {} : { thing: found.thing }), ...(found.other === undefined ? {} : { other: found.other }), relation: found.relation_id, behind: found.first });
}

/** What a conversation told the person of is theirs to answer: it settles it once they have spoken since, never in the same breath. */
export function assertPersonSaid(view: ActionView, input: unknown, saidSince: (relation_id: string) => boolean): void {
  if (view.provider.provider_id !== MAINLINE_PROVIDER_ID || view.capability_id !== relationActions.decide.capability_id) return;
  const { relation_id } = input as Partial<RelationDecideRequest>;
  if (typeof relation_id === "string" && !saidSince(relation_id)) throw mainlineErrors.not_answered("The person has not answered this yet", { key: "workbench.mainline.error.not-answered" });
}
