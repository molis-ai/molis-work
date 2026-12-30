import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";

/** An action of a stand-in that offers only part of its provider: the undo it would name is not there to be named. */
export const withoutUndo = <Definition extends ActionDefinition<never, unknown>>(definition: Definition): Definition => {
  const { undo: _undo, ...action } = definition.action;
  return { ...definition, action };
};
