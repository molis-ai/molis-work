import type { ActionCallContext, ActionReference, ActionView, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionResultSubject, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostCapabilityInvocation, LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AgentActionStep, AgentRunView, AgentStepUndo } from "@molis-ai/molis-work-contracts/services/agent-host";
import { activeLocale, hostLog, readWorkbenchRef } from "@molis-ai/molis-work-host-base";
import { GATEWAY_TOOLS } from "@molis-ai/molis-work-service-agent-host";
import { withHomeDatabase } from "@molis-ai/molis-work-storage";
import { titleIn } from "./assistant/assistant-present.js";
import { capabilityStepReader } from "./action-words.js";
import { type CapabilityStepReader } from "@molis-ai/molis-work-contracts/services/agent-host";
import { actionKey, type ChangeUndo, CHANGE_UNDOS_HOME_TABLES, directEligible, readUndos, spentUndos, TakingBack, UNDONE_TITLE, undoneSince, undoneText, undoesHere, undoOf, undosTold, undosToTell, undoView, writeUndo } from "./assistant/change-undos.js";
import type { MolisWorkLocalHost } from "./project-host.js";

/**
 * What a plugin's AI changes without asking, as the Assistant does (change-undos.ts): which changes those are for one round, their record under the
 * conversation, what a step shows of them, and taking one back. The plugin declares nothing for it and keeps none of it.
 */
const inUndos = <T>(home: string, work: Parameters<typeof withHomeDatabase<T>>[2]): T => withHomeDatabase<T>(home, CHANGE_UNDOS_HOME_TABLES, work);
/** Counts what was written, so that whoever follows a round reads the records again only then: a round is drawn many times a second. */
let written = 0;
const writeUndos = (home: string, work: Parameters<typeof withHomeDatabase<void>>[2]): void => { try { inUndos<void>(home, work); } finally { written++; } };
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
      const by = RoundChanges.undoOf(view), back = by && this.known(by);
      // It is taken back on a press alone, whatever asked for the change: only by an undo that needs no more than that.
      const undo = back && undoesHere(back) ? undoOf(view, output, now, { ...(step ? { step } : {}), ...(title ? { what: title } : {}) }) : null;
      writeUndos(this.home, ({ writer }) => {
        for (const spent of spentUndos(readUndos(writer, at), view, input, now)) writeUndo(writer, at, spent);
        // Without a step there is no place to offer it at.
        if (undo && step) writeUndo(writer, at, undo);
      });
    } catch (error) { hostLog.warn("agent-host", "undo_not_kept", error, { project_id: this.project_id }); }
  }
}

/** The conversations whose changes a round shows: its own, and those of the sub-tasks its steps started. */
const shownIn = (run: AgentRunView): string[] => [...new Set([run.ref.session_id, ...run.activity.flatMap(step => step.child_run?.session_id ?? [])])];
const mayHold = (run: AgentRunView) => run.activity.some(step => step.child_run || step.name === GATEWAY_TOOLS.direct || step.name === GATEWAY_TOOLS.change);
const undosIn = (home: string, conversations: readonly string[]) => inUndos<Map<string, ChangeUndo[]>>(home, ({ writer }) => new Map(conversations.map(id => [id, readUndos(writer, conversation(id))])));

const stepUndo = (undo: ChangeUndo, read: CapabilityStepReader): AgentStepUndo => {
  const { undo_id, title, state, detail } = undoView(undo, readWorkbenchRef, read.titles);
  return { undo_id, title, ...(undo.what ? { what: undo.what } : {}), state, ...(detail ? { detail } : {}) };
};
/** What each step of the round changed, in the order of its steps. One sub-task goes on through several of them: what it changed is said at the first. */
function byStep({ ref, activity }: AgentRunView, kept: ReadonlyMap<string, readonly ChangeUndo[]>): ChangeUndo[][] {
  const own = kept.get(ref.session_id) ?? [], said = new Set([ref.session_id]);
  return activity.map(step => {
    const child = step.child_run && !said.has(step.child_run.session_id) ? step.child_run.session_id : undefined;
    if (child) said.add(child);
    return [...own.filter(({ step: at }) => at?.run_id === ref.run_id && at.call_id === step.call_id), ...child ? kept.get(child) ?? [] : []];
  });
}

/**
 * Reads rounds with what the person can take back at each step (`AgentToolActivity.undos`). A step whose records are as they were is the same object as before:
 * a followed round sends only the steps that changed.
 */
export function undoReader(home: string, read = capabilityStepReader({ homeDirectory: home })): (run: AgentRunView) => AgentRunView {
  type Step = AgentRunView["activity"][number];
  const drawn = new WeakMap<Step, { readonly key: string; readonly step: Step }>();
  // A live page reads the same immutable record on each update. Resolve its owner's dictionary only once per locale.
  const named = new WeakMap<ChangeUndo, { readonly locale: string | null; readonly item: AgentStepUndo }>();
  const shownUndo = (undo: ChangeUndo) => {
    const locale = activeLocale(), cached = named.get(undo);
    if (cached && cached.locale === locale) return cached.item;
    const item = stepUndo(undo, read);
    named.set(undo, { locale, item });
    return item;
  };
  let last: { readonly at: number; readonly of: string; readonly kept: Map<string, ChangeUndo[]> } | undefined;
  return run => {
    if (!mayHold(run)) return run;
    const conversations = shownIn(run), of = conversations.join(" ");
    if (last?.at !== written || last.of !== of) last = { at: written, of, kept: undosIn(home, conversations) };
    if (![...last.kept.values()].some(undos => undos.length)) return run;
    const changes = byStep(run, last.kept);
    return { ...run, activity: run.activity.map((step, at) => {
      if (!changes[at]!.length) return step;
      const undos = changes[at]!.map(shownUndo), key = JSON.stringify(undos), known = drawn.get(step);
      if (known?.key === key) return known.step;
      const shown = { ...step, undos };
      drawn.set(step, { key, step: shown });
      return shown;
    }) };
  };
}

const taking = new TakingBack(() => new Date());

/** One action as the person who pressed calls it themself, for as long as that press may act. */
export const asPresser = (localHost: Pick<MolisWorkLocalHost, "actionClient" | "localPersonContext">, reference: LocalHostProjectReference, press: HostCapabilityInvocation) => async (action: ExactActionReference): Promise<(input: unknown) => Promise<unknown>> => {
  const person = await localHost.localPersonContext(reference, press.signal);
  const caller: ActionCallContext = { ...person, allowed_actions: [action],
    validate_authority: async (...ref) => { await person.validate_authority?.(...ref); await press.beforeEffect(); },
    assert_authority_current: (...ref) => { person.assert_authority_current?.(...ref); press.assertAuthorityCurrent(); } };
  return input => localHost.actionClient(reference).invoke(caller, action, input);
};

/** The person takes one back that this round shows, and no other. `person`: that one action, as they call it themself. */
export async function takeBack(home: string, project_id: string, run: AgentRunView, undoId: string, person: (action: ExactActionReference) => Promise<(input: unknown) => Promise<unknown>>, assertCurrent: () => void): Promise<AgentStepUndo> {
  const kept = undosIn(home, shownIn(run)), shown = byStep(run, kept).flat().some(undo => undo.undo_id === undoId);
  const holder = [...kept].find(([, undos]) => shown && undos.some(undo => undo.undo_id === undoId))?.[0], at = holder === undefined ? undefined : { ...conversation(holder), project_id };
  const read = () => at && inUndos<ChangeUndo | undefined>(home, ({ writer }) => readUndos(writer, at).find(undo => undo.undo_id === undoId));
  // What a sub-task changed is taken back in the conversation above it, whose next round has to know.
  const save = (undo: ChangeUndo) => writeUndos(home, ({ writer }) => { writeUndo(writer, at!, holder === run.ref.session_id ? undo : { ...undo, shown_in: run.ref.session_id }); });
  const names = capabilityStepReader({ homeDirectory: home });
  await taking.take(undoId, { read, save, titles: names.titles }, async () => {
    const invoke = await person(read()!.reference);
    assertCurrent();
    return async ({ input }) => { await invoke(input); return undefined; };
  }, assertCurrent);
  return stepUndo(read()!, names);
}

/** What the person took back since the conversation's last round, for the next one to be told of once. */
export function undoneFor(home: string, session_ids: readonly string[]): { title: string; text: string; told(): void } | undefined {
  const undone = inUndos<Array<{ id: string; undos: ChangeUndo[] }>>(home, ({ writer }) => session_ids.map(id => ({ id, undos: undoneSince(undosToTell(writer, conversation(id)), id) }))).filter(({ undos }) => undos.length);
  return undone.length ? { title: UNDONE_TITLE, text: undoneText(undone.flatMap(({ undos }) => undos)),
    told: () => { writeUndos(home, ({ writer }) => { for (const { id, undos } of undone) undosTold(writer, conversation(id), undos.map(({ undo_id }) => undo_id)); }); } } : undefined;
}
