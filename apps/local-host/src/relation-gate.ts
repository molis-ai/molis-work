import { type ActionCallContext, type ActionClient, type ActionExecutionContext, actionInputSubject, type ActionSubject, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { mainlineErrors } from "@molis-ai/molis-work-contracts/services/mainline";
import { homeBinding, hostLog } from "@molis-ai/molis-work-host-base";
import { subjectInUse } from "@molis-ai/molis-work-service-agent-host";
import { type InTheWay, inTheWay, type MainlineItemPorts, type RelationPorts } from "@molis-ai/molis-work-service-mainline";

/**
 * Before the Assistant changes something another conversation of the person's is still changing, for another matter, it stops and the person says
 * which goes first (122-3 ⑥). Asked at the one place its changes go through, so it does not hang on the model thinking of it.
 */
type Gate = (caller: ActionCallContext, subject: ActionSubject) => Promise<InTheWay | undefined>;
const gates = homeBinding<Gate>("relation-gate");
export const bindRelationGate = (home: string, clientFor: (caller: ActionCallContext) => ActionClient, items: MainlineItemPorts, relations: RelationPorts): (() => void) =>
  gates.bind(home, (caller, subject) => inTheWay({ ...caller, beforeEffect: async () => { caller.signal?.throwIfAborted(); } } as ActionExecutionContext, clientFor(caller), items, relations, subject));

/** Throws before anything is done when something is in the way. `asks`: told of the relation the person is asked about, to show it where they are. */
export async function assertNotInTheWay(home: string, caller: ActionCallContext, view: ActionView, input: unknown, asks: (relation_id: string) => void): Promise<void> {
  // Only what comes back as another version of the thing is a change of it, as where the relations are found.
  if (view.operation !== "command" || !view.action.result_subject || view.action.result_subject.revision === undefined) return;
  const subject = actionInputSubject(view.action, input);
  // What cannot be looked up says nothing of the change: without it the Assistant could change nothing at all.
  const found = subject && await gates.get(home)?.(caller, subject).catch(error => { caller.signal?.throwIfAborted(); hostLog.warn("assistant", "relations_not_asked", error); return undefined; });
  if (!found) return;
  const refused = mainlineErrors.subject_in_use("Another conversation is changing it", { key: "workbench.mainline.error.subject-in-use" });
  if ("unplaced" in found) throw subjectInUse(refused, undefined);
  asks(found.relation_id);
  throw subjectInUse(refused, { ...(found.thing === undefined ? {} : { thing: found.thing }), ...(found.other === undefined ? {} : { other: found.other }), relation: found.relation_id, behind: found.first });
}
