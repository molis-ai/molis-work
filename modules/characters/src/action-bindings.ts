import { actionErrorFromAvailability, bindActionHandler, requireSynchronous, type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type EffectClass, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { CharactersActionHandlers } from "./action-handlers.js";
import { charactersActions } from "./actions.js";

/**
 * The checks a write makes in the caller's own turn: `current` (still running, still authorized, synchronously) right before the
 * write itself, and `beforeWrite`, which first waits for the dispatcher's own checks (`beforeEffect`) and then makes it.
 */
export interface CharacterCallGuard { beforeWrite(): Promise<void>; current(): void }

export function characterCallGuard(caller: ActionExecutionContext): CharacterCallGuard {
  const current = () => {
    caller.signal?.throwIfAborted();
    requireSynchronous(caller.assert_authority_current?.(), "Final authorization check must be synchronous");
  };
  return { current, beforeWrite: async () => { caller.signal?.throwIfAborted(); await caller.beforeEffect(); current(); } };
}

/** Originals and project roles are the person's own: another caller is refused, never served as that person. */
const ownerAvailability = (actorId: string) => (caller: ActionCallContext): ActionAvailability => caller.actor_id === actorId ? { available: true }
  : { available: false, code: "actions.owner_mismatch", reason: "Character actions require the local owner", text_key: "common.error.forbidden" };

/**
 * Every Characters action bound for its owner, for the Host's provider: a command makes its write checks before the handler runs
 * and hands them on (a handler that waits again checks again), and a launch keeps them up to the start of the native Agent.
 * `handlersFor` builds the handlers for one call, so what they write through (the 成果库) checks that call's caller too.
 */
export function bindCharactersActions(actorId: string, handlersFor: (caller: ActionExecutionContext, guard: CharacterCallGuard, effect: EffectClass) => CharactersActionHandlers): ActionHandlerBinding[] {
  const availability = ownerAvailability(actorId);
  const own = <I, O>(definition: ActionDefinition<I, O>, handle: (handlers: CharactersActionHandlers, input: I, guard: CharacterCallGuard, caller: ActionExecutionContext) => O | Promise<O>): ActionHandlerBinding =>
    bindActionHandler(definition, async (input, caller) => {
      const owner = availability(caller);
      if (!owner.available) throw actionErrorFromAvailability(owner);
      const guard = characterCallGuard(caller);
      guard.current();
      const handlers = handlersFor(caller, guard, definition.action.effect);
      try {
        if (definition.operation !== "query") await guard.beforeWrite();
        return await handle(handlers, input, guard, caller);
      } finally { handlers.dispose(); }
    }, { availability });
  const a = charactersActions;
  return [
    own(a.searchEntries, (h, input, _guard, caller) => h.searchEntries(input, caller)),
    own(a.subject, (h, input, _guard, caller) => h.subject(input, caller)),
    own(a.rolesList, h => h.rolesList()),
    own(a.resolve, (h, input) => h.resolve(input)),
    own(a.content, (h, input) => h.content(input)),
    own(a.rolesRead, (h, input) => h.rolesRead(input)),
    own(a.memberAdd, (h, input) => h.memberAdd(input)),
    own(a.memberSave, (h, input) => h.memberSave(input)),
    own(a.memberSection, (h, input) => h.memberSection(input)),
    own(a.memberState, (h, input) => h.memberState(input)),
    own(a.defaults, (h, input) => h.defaults(input)),
    own(a.pluginTemplates, h => h.pluginTemplates()),
    own(a.adoptPluginTemplate, (h, input) => h.adoptPluginTemplate(input)),
    own(a.fromTemplate, (h, input) => h.fromTemplate(input)),
    own(a.actions, h => h.actions()),
    own(a.create, (h, input) => h.create(input)),
    own(a.update, (h, input) => h.update(input)),
    own(a.state, (h, input) => h.state(input)),
    own(a.runs, (h, input) => h.runs(input)),
    own(a.discover, (h, input) => h.discover(input)),
    own(a.importFile, (h, input) => h.importFile(input)),
    own(a.import, (h, input) => h.import(input)),
    own(a.sourceFile, (h, input) => h.sourceFile(input)),
    own(a.execution, (h, input) => h.execution(input)),
    own(a.usages, (h, input) => h.usages(input)),
    own(a.kitReport, (h, _input, _guard, caller) => h.kitReport(caller.locale)),
    own(a.launch, (h, input, guard) => h.launch(input, { beforeStart: guard.beforeWrite, assert_current: guard.current })),
  ];
}
