import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { type StateMachineDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { StateRingFamily } from "@molis-ai/molis-work-contracts/platform/ui";
import { isRecord } from "./json-value.js";
import { isId } from "./action-declarations.js";
import { stateMachineDeclaration, stateMachineErrors, stateMachineLocalId } from "./state-machine-declaration.js";

export { inspectStateMachineDeclarations, stateMachineErrors } from "./state-machine-declaration.js";
export type { StateMachineDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

export interface StateMachineTransition<TState extends string> {
  readonly from: readonly TState[];
  readonly to: TState;
  readonly trigger?: Pick<ActionReference, "capability_id">;
}

export interface StateMachineDefinition<TState extends string, TEvent extends string> extends StateMachineDeclaration<TState> {
  readonly transitions: Readonly<Record<TEvent, StateMachineTransition<TState>>>;
  /** Nonterminal states that can take any declared transition. */
  readonly allow_any?: readonly TState[];
}

export interface StateMachinePort<TState extends string> {
  beforeEffect(): void | Promise<void>;
  compareAndSet(expected: TState, next: TState): boolean | Promise<boolean>;
}

export interface StateMachine<TState extends string, TEvent extends string> {
  can(from: TState, event: TEvent): boolean;
  assert(from: TState, event: TEvent): void;
  next(from: TState, event: TEvent): TState;
  family(state: TState): StateRingFamily;
  /** Checked code declaration. Only describe() is serialized into the Manifest. */
  readonly definition: StateMachineDefinition<TState, TEvent>;
  describe(): StateMachineDeclaration<TState>;
  apply(port: StateMachinePort<TState>, input: { readonly expectedFrom: TState; readonly event: TEvent }): Promise<TState>;
}

const isTrigger = (value: unknown) => isRecord(value) && isId(value.capability_id);

function checkedTransitions<TState extends string, TEvent extends string>(
  definition: StateMachineDefinition<TState, TEvent>, declaration: StateMachineDeclaration<TState>,
) {
  const { transitions, allow_any: unrestricted = [] } = definition;
  const fail = (reason: string): never => { throw stateMachineErrors.declaration_invalid(`State machine ${declaration.machine_id} ${reason}`, { key: "common.error.invalid" }); };
  const states = new Set<string>(Object.keys(declaration.states)), terminal = new Set<string>(declaration.terminal);
  const any = new Set<string>();
  if (!Array.isArray(unrestricted) || unrestricted.length > states.size) return fail("requires an array of nonterminal allow_any states");
  for (const state of unrestricted) {
    if (!states.has(state) || terminal.has(state) || any.has(state)) return fail("has an undeclared, terminal or duplicate allow_any state");
    any.add(state);
  }
  if (!isRecord(transitions)) return fail("requires a transitions object");
  const rows = Object.entries<StateMachineTransition<TState>>(transitions);
  const rules = new Map<string, StateMachineTransition<TState>>();
  const outbound = new Set(any);
  for (const [event, edge] of rows) {
    if (!stateMachineLocalId(event) || !isRecord(edge) || !states.has(edge.to) || !Array.isArray(edge.from)
      || edge.from.length < 1 || edge.from.length > states.size || new Set(edge.from).size !== edge.from.length
      || (edge.trigger !== undefined && !isTrigger(edge.trigger)))
      return fail("has an invalid transition");
    for (const state of edge.from) {
      if (!states.has(state) || terminal.has(state)) return fail("requires transitions from declared nonterminal states");
      outbound.add(state);
    }
    rules.set(event, Object.freeze({ from: Object.freeze([...edge.from]), to: edge.to,
      ...(edge.trigger ? { trigger: Object.freeze({ ...edge.trigger }) } : {}) }));
  }
  for (const state of states) if (!terminal.has(state) && !outbound.has(state)) return fail(`has no outbound transition for nonterminal state ${state}`);
  return { any, rules };
}

export function defineStateMachine<TState extends string, TEvent extends string>(
  definition: StateMachineDefinition<TState, TEvent>,
): StateMachine<TState, TEvent> {
  const { machine_id, version, states, initial, terminal } = definition;
  const declaration = stateMachineDeclaration({ machine_id, version, states, initial, terminal }, "State machine") as StateMachineDeclaration<TState>;
  const { any, rules } = checkedTransitions(definition, declaration);
  const checked: StateMachineDefinition<TState, TEvent> = Object.freeze({
    ...declaration, transitions: Object.freeze(Object.fromEntries(rules)) as StateMachineDefinition<TState, TEvent>["transitions"],
    ...(definition.allow_any ? { allow_any: Object.freeze([...definition.allow_any]) } : {}),
  });
  const can = (from: TState, event: TEvent) => {
    const rule = rules.get(event);
    return rule !== undefined && (any.has(from) || rule.from.includes(from));
  };
  const family = (state: TState): StateRingFamily => {
    if (!Object.hasOwn(declaration.states, state)) throw stateMachineErrors.state_unknown(`Unknown state in ${machine_id}`, { key: "common.error.invalid" });
    return declaration.states[state];
  };
  const next = (from: TState, event: TEvent) => {
    family(from);
    if (!can(from, event)) throw stateMachineErrors.transition_invalid(`Transition not allowed in ${machine_id}`, { key: "workbench.state-machine.error.transition" });
    return rules.get(event)!.to;
  };
  return Object.freeze({
    can, next, family, assert: (from: TState, event: TEvent) => { next(from, event); },
    definition: checked, describe: () => declaration,
    async apply(port: StateMachinePort<TState>, { expectedFrom, event }: { expectedFrom: TState; event: TEvent }) {
      const target = next(expectedFrom, event);
      await port.beforeEffect();
      if (!await port.compareAndSet(expectedFrom, target)) throw stateMachineErrors.state_changed(`State changed in ${machine_id}`, { key: "common.error.conflict" });
      return target;
    },
  });
}
