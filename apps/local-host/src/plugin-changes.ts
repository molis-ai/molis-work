import type { ActionReference, ActionView, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionResultSubject, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionStep, AgentRunView, AgentStepUndo } from "@molis-ai/molis-work-contracts/services/agent-host";
import { hostLog, readWorkbenchRef } from "@molis-ai/molis-work-host-base";
import { GATEWAY_TOOLS } from "@molis-ai/molis-work-service-agent-host";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { withHomeDatabase } from "@molis-ai/molis-work-storage";
import { titleIn } from "./assistant/assistant-present.js";
import {
  actionKey, type ChangeUndo, CHANGE_UNDOS_HOME_TABLES, directEligible, readUndos, spentUndos, TakingBack, UNDONE_TITLE, undoneSince, undoneText, undoOf, undosTold, undoView, writeUndo,
} from "./change-undos.js";

/**
 * What a plugin's AI changes without asking, as the Assistant does (change-undos.ts): which changes those are for one round, their record under the
 * conversation, what a step shows of them, and taking one back. The plugin declares nothing for it and keeps none of it.
 */
/** One line of a row, whatever the thing is called. */
const TITLE_CHARS = 200;
const inUndos = <T>(home: string, work: Parameters<typeof withHomeDatabase<T>>[2]): T => withHomeDatabase<T>(home, CHANGE_UNDOS_HOME_TABLES, work);
const conversation = (conversation_id: string) => ({ actor_id: LOCAL_PERSON_ACTOR_ID, conversation_id });
const refOf = (view: ActionView): ExactActionReference => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id });

/** For one round: what it was last offered, so that a change runs without asking only while its undo is offered too. */
export class RoundChanges {
  readonly #offered = new Map<string, ActionView>();
  constructor(private readonly home: string, private readonly project_id: string, private readonly session_id: string,
    /** What the person wants to be asked each time, whichever AI does it. */
    private readonly confirmAlways: () => ReadonlySet<string>) {}

  /** The whole directory as it is now. */
  all(views: readonly ActionView[]): readonly ActionView[] {
    this.#offered.clear();
    for (const view of views) this.#offered.set(actionKey(refOf(view)), view);
    return views;
  }
  /** One action as it is now, or that it is offered no longer. */
  one(action: ExactActionReference, view: ActionView | undefined): void {
    if (view) this.#offered.set(actionKey(action), view); else this.#offered.delete(actionKey(action));
  }
  known({ capability_id, provider_id }: ActionReference): ActionView | undefined {
    return provider_id === undefined ? undefined : this.#offered.get(actionKey({ capability_id, provider_id }));
  }
  /** The undo a change declares, as the same provider's action. */
  static undoOf(view: ActionView): ExactActionReference | undefined {
    return view.action.undo && { capability_id: view.action.undo.capability_id, provider_id: view.provider.provider_id };
  }
  direct(view: ActionView): boolean { return directEligible(view, [...this.#offered.values()], this.confirmAlways()); }

  /** A change was made, asked for or not: what it can be taken back by is kept, and an undo that it was itself is spent. It is made whatever becomes of this. */
  made(view: ActionView, input: unknown, output: unknown, step: AgentActionStep | undefined): void {
    if (view.operation !== "command") return;
    try {
      const now = new Date(), at = { ...conversation(this.session_id), project_id: this.project_id }, of = actionResultSubject(view.action, input, output)?.subject.id, title = of === undefined ? null : titleIn(output, of, view.action.result_subject ? view.action.result_subject.id : undefined);
      const undo = undoOf(view, output, now, { ...(step ? { step } : {}), ...(title ? { what: cutHead(title, TITLE_CHARS) } : {}) });
      inUndos<void>(this.home, ({ writer }) => {
        for (const spent of spentUndos(readUndos(writer, at), view, input, now)) writeUndo(writer, at, spent);
        // Without a step there is no place to offer it at.
        if (undo && step) writeUndo(writer, at, undo);
      });
    } catch (error) { hostLog.warn("agent-host", "undo_not_kept", error, { project_id: this.project_id }); }
  }
}

/** The conversations whose changes a round shows: its own, and those of the sub-tasks its steps started. */
const shownIn = (run: AgentRunView): Map<string, ChangeUndo[]> => new Map([run.ref.session_id, ...run.activity.flatMap(step => step.child_run?.session_id ?? [])].map(id => [id, []]));
const mayHold = (run: AgentRunView) => run.activity.some(step => step.child_run || step.name === GATEWAY_TOOLS.direct || step.name === GATEWAY_TOOLS.change);

function undosOf(home: string, run: AgentRunView): Map<string, ChangeUndo[]> {
  const shown = shownIn(run);
  inUndos<void>(home, ({ writer }) => { for (const id of shown.keys()) shown.set(id, readUndos(writer, conversation(id))); });
  return shown;
}
const stepUndo = (undo: ChangeUndo): AgentStepUndo => {
  const { undo_id, title, state, detail } = undoView(undo, readWorkbenchRef);
  return { undo_id, title, ...(undo.what ? { what: undo.what } : {}), state, ...(detail ? { detail } : {}) };
};

/** A round as it is read: each step with what it changed that can be taken back (`AgentToolActivity.undos`). */
export function withUndos(home: string, run: AgentRunView): AgentRunView {
  if (!mayHold(run)) return run;
  const kept = undosOf(home, run), own = kept.get(run.ref.session_id)!, told = new Set<string>();
  if (![...kept.values()].some(undos => undos.length)) return run;
  return { ...run, activity: run.activity.map(step => {
    // One sub-task goes on through several steps: what it changed is said at the first.
    const child = step.child_run && step.child_run.session_id !== run.ref.session_id && !told.has(step.child_run.session_id) ? step.child_run.session_id : undefined;
    if (child) told.add(child);
    const undos = [...own.filter(({ step: at }) => at?.run_id === run.ref.run_id && at.call_id === step.call_id), ...child ? kept.get(child)! : []];
    return undos.length ? { ...step, undos: undos.map(stepUndo) } : step;
  }) };
}

const taking = new TakingBack(() => new Date());

/** The person takes one back that this round shows. `person`: that one action, as they call it themself. */
export async function takeBack(home: string, project_id: string, run: AgentRunView, undoId: string, person: (action: ExactActionReference) => Promise<(input: unknown) => Promise<unknown>>, assertCurrent: () => void): Promise<AgentStepUndo> {
  const holder = [...undosOf(home, run)].find(([, undos]) => undos.some(undo => undo.undo_id === undoId))?.[0] ?? run.ref.session_id;
  const at = { ...conversation(holder), project_id }, read = () => inUndos<ChangeUndo | undefined>(home, ({ writer }) => readUndos(writer, at).find(undo => undo.undo_id === undoId));
  await taking.take(undoId, { read, save: undo => { inUndos<void>(home, ({ writer }) => { writeUndo(writer, at, undo); }); } }, async () => {
    const invoke = await person(read()!.reference);
    assertCurrent();
    return async ({ input }) => { await invoke(input); return undefined; };
  }, assertCurrent);
  return stepUndo(read()!);
}

/** What the person took back since the conversation's last round, for the next one to be told of once. */
export function undoneFor(home: string, session_id: string): { title: string; text: string; told(): void } | undefined {
  const undone = inUndos<ChangeUndo[]>(home, ({ writer }) => undoneSince(readUndos(writer, conversation(session_id))));
  return undone.length ? { title: UNDONE_TITLE, text: undoneText(undone), told: () => { inUndos<void>(home, ({ writer }) => { undosTold(writer, LOCAL_PERSON_ACTOR_ID, undone.map(({ undo_id }) => undo_id)); }); } } : undefined;
}
