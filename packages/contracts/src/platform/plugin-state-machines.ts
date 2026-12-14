import { inputSchemaFor } from "./action-input.js";
import type { ActionDefinition } from "./actions.js";
import type { StateRingFamily } from "./ui-state-rings.js";

export interface StateMachineDeclaration<State extends string = string> {
  readonly machine_id: string;
  readonly version: number;
  readonly states: Readonly<Record<State, StateRingFamily>>;
  readonly initial: State;
  readonly terminal: readonly State[];
}

/** Platform owner of the read-only state machine registry (specs/state-machine-platform §4.4). */
export const STATE_MACHINES_PROVIDER_ID = "system.state-machines";

/**
 * One owner's declared machines, as the registry projects them from a definition or an installation's stored Manifest. Metadata
 * only: no business value, no secret, no content. `unknown` says why the machines could not be read; nothing is guessed.
 */
export interface StateMachineRegistryEntry {
  readonly owner: "platform" | "plugin";
  /** The declaring plugin; the owning package for a platform machine. */
  readonly owner_id: string;
  readonly scope: "platform" | "home" | "project";
  readonly source: "platform" | "builtin" | "installed";
  /** The installation the entry was read for; null for a platform machine and for a built-in plugin not installed in the caller's scope. */
  readonly install_id: string | null;
  /** That installation's lifecycle state; null where `install_id` is. */
  readonly installation_state: string | null;
  readonly machines: readonly StateMachineDeclaration[];
  readonly unknown?: "manifest_unavailable" | "declaration_invalid";
}

export interface StateMachineListResult {
  readonly entries: readonly StateMachineRegistryEntry[];
  /** Why no plugin has an entry: this host runs without a Home, or nothing is built in or installed in the caller's scope. */
  readonly empty_reason?: "no_home" | "no_plugins_in_scope";
}

export interface StateMachineGetResult {
  /** The owner's entry holding only the requested machine; null when no readable declaration has that id in the caller's scope. */
  readonly entry: StateMachineRegistryEntry | null;
}

const MACHINE_SCHEMA = {
  type: "object", required: ["machine_id", "version", "states", "initial", "terminal"],
  properties: {
    machine_id: { type: "string", minLength: 1 },
    version: { type: "integer", minimum: 1 },
    states: { type: "object", additionalProperties: { type: "string", maxLength: 32 } },
    initial: { type: "string" },
    terminal: { type: "array", items: { type: "string" } },
  },
} as const;

const ENTRY_SCHEMA = {
  type: "object", required: ["owner", "owner_id", "scope", "source", "install_id", "installation_state", "machines"],
  properties: {
    owner: { type: "string", enum: ["platform", "plugin"] },
    owner_id: { type: "string", minLength: 1, maxLength: 200 },
    scope: { type: "string", enum: ["platform", "home", "project"] },
    source: { type: "string", enum: ["platform", "builtin", "installed"] },
    install_id: { type: ["string", "null"], maxLength: 200 },
    installation_state: { type: ["string", "null"], maxLength: 32 },
    machines: { type: "array", items: MACHINE_SCHEMA },
    unknown: { type: "string", enum: ["manifest_unavailable", "declaration_invalid"] },
  },
} as const;

export const stateMachineActions = {
  list: {
    capability_id: "state_machines.list", operation: "query",
    action: {
      kind: "query", effect: "read", scope: "home", audiences: ["user", "agent", "mcp"], permissions: [], subject_kinds: [],
      title: "List state machines",
      description: "List state machines declared by the platform and plugins in scope, including states, families and initial and terminal states. Metadata remains visible for stopped and disabled plugins. No instance data.",
      input_schema: inputSchemaFor<{ plugin_id?: string }>()({
        type: "object",
        properties: { plugin_id: { type: "string", minLength: 1, maxLength: 200 } },
      }),
      output_schema: {
        type: "object", required: ["entries"],
        properties: { entries: { type: "array", items: ENTRY_SCHEMA }, empty_reason: { type: "string", enum: ["no_home", "no_plugins_in_scope"] } },
      },
    },
  } as ActionDefinition<{ plugin_id?: string }, StateMachineListResult>,
  get: {
    capability_id: "state_machines.get", operation: "query",
    action: {
      kind: "query", effect: "read", scope: "home", audiences: ["user", "agent", "mcp"], permissions: [], subject_kinds: [],
      title: "View a state machine",
      description: "Read declaration metadata by machine_id, including states, families, initial and final states and the owning plugin or platform service. No instance data.",
      input_schema: inputSchemaFor<{ machine_id: string; install_id?: string }>()({
        type: "object", required: ["machine_id"],
        properties: {
          machine_id: { type: "string", minLength: 1 },
          install_id: { type: "string", minLength: 1, maxLength: 200 },
        },
      }),
      output_schema: {
        type: "object", required: ["entry"],
        properties: { entry: { anyOf: [ENTRY_SCHEMA, { type: "null" }] } },
      },
    },
  } as ActionDefinition<{ machine_id: string; install_id?: string }, StateMachineGetResult>,
} as const;
