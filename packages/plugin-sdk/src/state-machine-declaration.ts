import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { type StateMachineDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { STATE_RING_FAMILIES } from "@molis-ai/molis-work-contracts/platform/ui";
import { validVersion } from "./declaration-problems.js";
import { isRecord } from "./json-value.js";
import { isPluginUuid } from "./plugin-uuid.js";

export const stateMachineErrors = defineErrorCodes("state_machines", {
  declaration_invalid: "invalid",
  state_unknown: "invalid",
  transition_invalid: "conflict",
  state_changed: "conflict",
});

const PLATFORM_MACHINE_ID = /^platform\.[a-z][a-z0-9_-]*\.[a-z][a-z0-9_-]*$/u;
const LOCAL_ID = /^[a-z][a-z0-9_-]*$/u;
const KEYS = new Set(["machine_id", "version", "states", "initial", "terminal"]);
const FAMILIES = new Set<string>(STATE_RING_FAMILIES.map(({ key }) => key));

export function stateMachineLocalId(value: unknown): value is string {
  return typeof value === "string" && LOCAL_ID.test(value);
}

export function stateMachineDeclaration(value: unknown, at: string, pluginId?: string): StateMachineDeclaration {
  const fail = (reason: string): never => { throw stateMachineErrors.declaration_invalid(`${at} ${reason}`, { key: "common.error.invalid" }); };
  if (!isRecord(value)) return fail("must be an object");
  if (Object.keys(value).some(key => !KEYS.has(key))) return fail("contains unknown fields");
  const { machine_id, version, states, initial, terminal } = value;
  if (typeof machine_id !== "string") return fail("has an invalid machine_id");
  const split = machine_id.lastIndexOf("."), owner = machine_id.slice(0, split);
  if (!stateMachineLocalId(machine_id.slice(split + 1)) || (!isPluginUuid(owner) && !(pluginId === undefined && PLATFORM_MACHINE_ID.test(machine_id))))
    return fail("has an invalid machine_id");
  if (pluginId !== undefined && owner !== pluginId) return fail("must prefix machine_id with its own plugin UUID");
  if (!validVersion(version)) return fail("requires a positive integer version");
  if (!isRecord(states)) return fail("requires a mapping of states to families");
  const entries = Object.entries(states);
  if (!entries.length) return fail("requires at least one state");
  if (entries.some(([state, family]) => !stateMachineLocalId(state) || typeof family !== "string" || !FAMILIES.has(family))) return fail("has an invalid state or family");
  const hasState = (state: unknown): state is string => typeof state === "string" && Object.hasOwn(states, state);
  if (!hasState(initial)) return fail("requires a declared initial state");
  if (!Array.isArray(terminal) || terminal.length > entries.length || !Array.from(terminal).every(hasState) || new Set(terminal).size !== terminal.length)
    return fail("requires distinct declared terminal states");
  return Object.freeze({ machine_id, version, states: Object.freeze({ ...states }) as StateMachineDeclaration["states"],
    initial, terminal: Object.freeze([...terminal]) });
}

export function inspectStateMachineDeclarations(value: unknown, pluginId: string): void {
  if (value === undefined) return;
  if (!Array.isArray(value))
    throw stateMachineErrors.declaration_invalid("state_machines must be an array", { key: "common.error.invalid" });
  const seen = new Set<string>();
  for (const [index, item] of value.entries()) {
    const { machine_id } = stateMachineDeclaration(item, `state_machines[${index}]`, pluginId);
    if (seen.has(machine_id)) throw stateMachineErrors.declaration_invalid(`Duplicate state machine ${machine_id}`, { key: "common.error.invalid" });
    seen.add(machine_id);
  }
}
