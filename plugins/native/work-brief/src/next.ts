import { ACTION_ERROR_TEXT_KEYS, ActionError, actionErrorFromAvailability, actionViewFor, bindActionHandler, isSharedRefusalTextKey,
  type ActionErrorText, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionCardRunInFlight, actionErrorBody, actionErrorKind, runActionCard, trackActionCardRun, type ActionCard, type CardStore } from "@molis-ai/molis-work-plugin-sdk";
import { PLATFORM_TEXT_OWNER, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { workBriefActions } from "./actions.js";
import { isDirectBriefHuman, type BriefPorts } from "./briefs.js";
import { workBriefErrors } from "./error.js";
import { WORK_BRIEF_PLUGIN_ID } from "./identity.js";
import { briefSubjectKey, type NextCard, type NextMark, type NextMarkState } from "./model.js";
import { readBriefSubjects } from "./reading.js";

/** A card kept in memory for one run: the claim and the result are written to the library around it, each in its own transaction. */
function memoryCards(): CardStore {
  return { update(card, expected, patch) {
    if (card.revision !== expected) throw workBriefErrors.conflict("Next step revision changed", { key: "work-brief.error.step-changed" });
    return { ...card, ...patch, revision: card.revision + 1 };
  } };
}
const stateOf = (card: ActionCard): NextMarkState => card.status === "done" ? "done" : card.status === "failed" ? "failed" : card.status === "stale" ? "stale" : "unknown";

/** Keep the called action's refusal, but show only words this page can read. An unconfirmed call must be checked before another run. */
function failedCard(card: ActionCard, error: unknown): NextCard {
  const body = actionErrorBody(error), shared = ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)];
  const failure = { code: body.code, text_key: body.text_key ?? shared, ...(body.text_args ? { text_args: body.text_args } : {}) };
  if (card.status === "unknown") return { ...card, failure, outcome: { owner: WORK_BRIEF_PLUGIN_ID, key: "work-brief.next.unknown-note" } };
  const outcome = isSharedRefusalTextKey(failure.text_key)
    ? { owner: PLATFORM_TEXT_OWNER, key: failure.text_key, ...(failure.text_args ? { args: textArgs(failure.text_args) } : {}) }
    : { owner: PLATFORM_TEXT_OWNER, key: shared };
  return { ...card, failure, outcome };
}

/** The card's saved explanation can include a date or a target. A refusal takes only plain arguments and names the step as written. */
function staleStepText(card: NextCard, invoked: boolean): ActionErrorText {
  const reason = card.outcome && "key" in card.outcome ? card.outcome.key : undefined;
  if (reason === "common.action-card.time-passed" || reason === "common.action-card.date-passed")
    return { key: "work-brief.error.step-expired", args: { step: card.title } };
  if (reason === "common.action-card.target-deleted") return { key: "work-brief.error.step-target-gone", args: { step: card.title } };
  if (reason === "common.action-card.unavailable" || (card.failure && !invoked)) return { key: "work-brief.next.unavailable-note" };
  return { key: "work-brief.next.stale-note" };
}

// A next step's run is in flight under its brief and option, through the SDK's one record of the runs in this process: a `running`
// mark with no run here is one whose call ended without a result (cancelled, revoked, the process stopped). Nothing more was written
// for it, and it reads as `unknown`, as an action card does (`actionCardStatus`).
const flight = (briefId: string, optionId: string) => JSON.stringify(["work-brief.next", briefId, optionId]);
/** The marks as they stand now: a `running` one that nothing is running any more is `unknown` (the stored row is not rewritten by a read). */
export function settledMarks(briefId: string, marks: readonly NextMark[]): NextMark[] {
  return marks.map(mark => mark.state === "running" && !actionCardRunInFlight(flight(briefId, mark.option_id)) ? { ...mark, state: "unknown" } : mark);
}

/**
 * The next steps of a brief: the person's click runs the prepared action once, as the person, through the directory (SDK action card);
 * 「暂不」 and 「交给助理」 are only marks on this brief. Work Brief records how the option was dealt with here, never the outcome's facts.
 */
export function createNextHandlers(ports: BriefPorts): ActionHandlerBinding[] {
  const { read, write } = ports;
  const option = (briefId: string, optionId: string) => read(store => {
    const brief = store.get(briefId), found = store.version(brief)?.next.find(entry => entry.option_id === optionId);
    if (!found) throw workBriefErrors.option_stale("Step missing from the current brief version", { key: "work-brief.error.step-removed" }, { brief_id: briefId, option_id: optionId });
    return { found, mark: settledMarks(briefId, store.marks(briefId)).find(mark => mark.option_id === optionId) };
  });
  const refuseDealt = (optionId: string, state: NextMarkState) => state === "unknown"
    ? workBriefErrors.option_stale("Previous step outcome is unconfirmed", { key: "work-brief.next.unknown-note" }, { option_id: optionId, state })
    : workBriefErrors.option_stale("Step already claimed", { key: state === "running" ? "work-brief.next.state.running" : "work-brief.error.step-handled" }, { option_id: optionId, state });
  return [
    bindActionHandler(workBriefActions.runNext, async ({ brief_id, option_id }, caller) => {
      if (!isDirectBriefHuman(caller)) throw new ActionError("actions.forbidden", "Running a brief step requires a direct human caller", { text_key: "work-brief.error.step-person-only" });
      const { found, mark } = option(brief_id, option_id);
      if (found.act.kind === "unavailable") throw workBriefErrors.option_stale("Step was unavailable when the brief was saved", { key: "work-brief.next.unavailable-note" }, { option_id });
      if (found.act.kind !== "card") throw workBriefErrors.invalid("An assistant handoff has no runnable action", { key: "work-brief.error.step-handoff" }, { option_id });
      if (mark && mark.state !== "later" && mark.state !== "failed") throw refuseDealt(option_id, mark.state);
      const { failure: _previous, ...start }: NextCard = mark?.card ?? found.act.card;
      const directory = ports.directory(), key = flight(brief_id, option_id);
      if (actionCardRunInFlight(key)) throw refuseDealt(option_id, "running");
      return trackActionCardRun(key, async () => {
      // The claim: one run per option. A second click while this one runs meets `running` and stops.
      await write(caller, store => {
        const now = store.marks(brief_id).find(entry => entry.option_id === option_id);
        if (now && now.state !== "later" && now.state !== "failed") throw refuseDealt(option_id, now.state === "running" ? "unknown" : now.state);
        store.mark(brief_id, { option_id, state: "running", card: start, actor_id: caller.actor_id, at: ports.now() });
      });
      let card: NextCard;
      let invoked = false;
      let failure: unknown;
      try {
        const views = await directory.discover();
        card = await runActionCard(start, { revision: start.revision, values: {} }, { store: memoryCards(), now: () => new Date(ports.now()),
          authority: async () => ({ discover: async () => views, invoke: async (reference, input) => {
            invoked = true;
            try { return await directory.invoke(reference, input); }
            catch (error) { failure = error; throw error; }
          },
            check: (view, input) => directory.check({ capability_id: view.capability_id, provider_id: view.provider.provider_id }, input) }),
          readSubject: async subject => { const now = (await readBriefSubjects(directory, views, [subject])).get(briefSubjectKey(subject)); return now?.state === "ok" ? now.context : now?.state === "gone" ? "missing" : null; },
          refuse: reason => reason === "conflict" ? workBriefErrors.conflict("Prepared step changed", { key: "work-brief.error.step-changed" })
            : workBriefErrors.option_stale("Prepared step cannot run", { key: reason === "invalid" ? "work-brief.error.step-invalid" : "work-brief.next.unavailable-note" }, { option_id, reason }) });
        // The card runner settles the status. Replace diagnostics from the call or the directory before returning or saving the card.
        if (invoked && card.status !== "done") card = failedCard(card, failure);
        else if (card.status === "stale" && card.outcome && "literal" in card.outcome) {
          const availability = actionViewFor(views, card.reference)?.availability;
          if (availability && !availability.available) card = failedCard(card, actionErrorFromAvailability(availability));
        }
      } catch (error) {
        // Refused before anything ran: the option is free again (only while still active). Once the target action was invoked — or if
        // this call was cancelled or revoked — write nothing more (C-09): the claim stays and reads as `unknown` once this run ends.
        const aborted = Boolean(caller.signal?.aborted || caller.execution_signal?.aborted);
        if (!invoked && !aborted) await write(caller, store => store.mark(brief_id, { option_id, state: null })).catch(() => undefined);
        throw error;
      }
      const result: NextMark = { option_id, state: stateOf(card), card, actor_id: caller.actor_id, at: ports.now() };
      // `unknown` is a read-time state, not a stored one: a run whose outcome was not confirmed keeps its `running` claim and
      // reads as `unknown` once this run ends; the person clears it after checking at the owner's. Writing it would violate
      // the library's state check and would invent a result the action never confirmed.
      if (result.state !== "unknown") await write(caller, store => store.mark(brief_id, result));
      if (card.status === "stale") throw workBriefErrors.option_stale("Prepared brief step is stale", staleStepText(card, invoked), { option_id });
      return { brief_id, mark: result };
      });
    }),
    bindActionHandler(workBriefActions.setNext, ({ brief_id, option_id, state }, caller) => {
      if (!isDirectBriefHuman(caller)) throw new ActionError("actions.forbidden", "Marking a brief step requires a direct human caller", { text_key: "work-brief.error.step-person-only" });
      return write(caller, store => {
        const brief = store.get(brief_id);
        const mark = settledMarks(brief_id, store.marks(brief_id)).find(entry => entry.option_id === option_id);
        const clearingUnknown = state === null && mark?.state === "unknown";
        if (!clearingUnknown && !store.version(brief)?.next.some(entry => entry.option_id === option_id)) throw workBriefErrors.option_stale("Step missing from the current brief version", { key: "work-brief.error.step-removed" }, { brief_id, option_id });
        // An unconfirmed run can only be cleared, by the person, after they checked at the owner's: the option is then free again.
        if (mark && mark.state !== "later" && mark.state !== "handed" && !clearingUnknown)
          throw workBriefErrors.conflict("Cannot change the mark after a step has started", { key: "work-brief.error.step-locked" }, { option_id, state: mark.state });
        store.mark(brief_id, state === null ? { option_id, state } : { option_id, state, actor_id: caller.actor_id, at: ports.now() });
        return { brief_id, marks: settledMarks(brief_id, store.marks(brief_id)) };
      });
    }),
  ];
}
