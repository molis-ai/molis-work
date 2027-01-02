import type { JsonSchema } from "./json.js";
import type { SkillRef } from "../services/agent-definitions.js";

/**
 * How far a role may act, whatever it is given to act on. Omitting it means read-only. A role can never widen itself at start
 * time; the Host freezes what the Manifest registered.
 *
 * - `read-only`: reads only — files of an authorized folder, query actions, read-only MCP tools, looking at the side panel.
 * - `text-edit`: may also edit text files in an authorized read-write folder; no command, no other change.
 * - `operate`: may also make other changes — commands in its folder, action commands, MCP tools that change something,
 *   operating the side panel. Each change still goes through the person's permissions and reviews.
 *
 * What a round may act on is not part of the role: a folder, actions, MCP tools and the side panel are each given to the round
 * on their own (and each checked by UnifiedPermissionService); the role's `host_tools` say which tools it can use on them.
 */
export type AgentRoleExecution = "read-only" | "text-edit" | "operate";

/**
 * Tools that work on the conversation itself and need no folder: asking the person, looking up deferred
 * tool schemas, the context room left, keeping the steps of the conversation's board (`board-read`, `board-plan`, `board-revise`,
 * `board-open` to take one up and `board-report` to say how it goes: the next can be taken up only once the last is reported), and
 * registering a wait on the round's step (`board-wait`).
 */
export const CONVERSATION_HOST_TOOLS = ["ask-user", "find-tools", "context-remaining", "board-read", "board-open", "board-plan", "board-revise", "board-report", "board-wait"] as const;
/** Only a top-level run can park its step. Children may plan and revise below their own step. */
export const CONVERSATION_CHILD_HOST_TOOLS = CONVERSATION_HOST_TOOLS.filter(tool => tool !== "board-wait");
/** Handing work out, as sub-tasks under the round or as parts to a role: a role that holds these hands out. Nothing else is declared for it. */
export const SUBAGENT_HOST_TOOLS = ["dispatch-subagent", "await-subagents", "steer-subagent"] as const;
/** The platform's own sub-task role, there for every role that hands out: the parent's own tools for one part of its work, never more. */
export const HELPER_ROLE_ID = "helper";

/**
 * Tools a method may name: the capability gateway and the conversation tools. A method a Plugin offers to other Agents (the
 * Assistant, a Character) is text that says how to use these; it grants nothing. `change-reversible` is not among them: it runs a
 * reversible change without the person's confirmation, granted by the role's execution and the person's own "ask each time"
 * setting, and a Skill's text cannot decide for the person to skip that.
 */
export const SKILL_TOOLS = ["find-capabilities", "read-capability", "change-capability", "suggest-action", ...CONVERSATION_HOST_TOOLS] as const;

export const SUBMIT_RESULT_TOOL = "submit-result";
/** The platform's own role for a second look (`AgentConversationDeclaration.second_look`): no plugin declares it, and nobody picks it. */
export const SECOND_LOOK_ROLE_ID = "second-look";

const anyRole = <const Names extends readonly string[]>(names: Names) => Object.fromEntries(names.map(name => [name, "read-only"])) as { [Name in Names[number]]: "read-only" };

/**
 * Every name `host_tools` may hold, each with the least `execution` a role needs to hold it. The Agent Host has a tool for each
 * (`horizontal/agent-host/src/tool-catalog.ts` says what each does), and a name that is not here is refused when the plugin is packed
 * and when it is installed.
 */
export const AGENT_HOST_TOOLS = {
  // In the round's folder.
  ...anyRole(["read-file", "list", "search", "find-symbol"]),
  write: "text-edit", "edit-file": "text-edit",
  "run-command": "operate", "start-command": "operate", "command-stop": "operate", ...anyRole(["command-output", "await-commands"]),
  // The resources of external MCP servers the round was given.
  ...anyRole(["list-mcp-resources", "read-mcp-resource"]),
  ...anyRole(CONVERSATION_HOST_TOOLS), ...anyRole(SUBAGENT_HOST_TOOLS), ...anyRole(["session-send", "step-progress", SUBMIT_RESULT_TOOL]),
  // Of what finds and uses the space, offering the person a change to click is a role's to ask for. The rest the platform gives a round by itself.
  "suggest-action": "operate",
} as const satisfies Record<string, AgentRoleExecution>;
export type AgentHostTool = keyof typeof AGENT_HOST_TOOLS;
export const isAgentHostTool = (name: unknown): name is AgentHostTool => typeof name === "string" && Object.hasOwn(AGENT_HOST_TOOLS, name);

const REACH: Readonly<Record<AgentRoleExecution, number>> = { "read-only": 0, "text-edit": 1, operate: 2 };
/** Whether `execution` acts no further than `ceiling` (read-only < text-edit < operate). */
export const executionWithin = (execution: AgentRoleExecution, ceiling: AgentRoleExecution): boolean => REACH[execution] <= REACH[ceiling];
/** Whether a role that acts this far may use the tool. */
export const hostToolWithin = (tool: AgentHostTool, execution: AgentRoleExecution): boolean => executionWithin(AGENT_HOST_TOOLS[tool], execution);

/** Whether the person may have a round of this role carried by a Character of their choice: not one the plugin keeps for itself (`own_role_only`). */
export const takesCharacters = (role_id: string, conversation: Pick<AgentConversationDeclaration, "own_role_only"> | undefined): boolean => conversation?.own_role_only?.includes(role_id) !== true;
/**
 * Whether what this Character is to have is within the role. A plugin wrote its role for its own conversations, so anywhere else that brings what of its
 * tools the round has too; a role of the person's own says what they want here, and does not fit where it asks for more.
 */
export const fitsRole = (character: { readonly kind: "personal" | "project" | "plugin"; readonly host_tools: readonly string[] | null }, tools: readonly string[]): boolean =>
  character.kind === "plugin" || character.host_tools === null || character.host_tools.every(tool => tools.includes(tool));

export interface AgentRoleDeclaration {
  role_id: string;
  name: string;
  execution?: AgentRoleExecution;
  /**
   * Prompt ids this role is composed from, in order.
   *
   * Each is an `agent` prompt of the Manifest's `prompts`. Omitted means every one of them, which is only right when all of them
   * are shared. Naming them is how a role keeps its own: a read-only role must
   * not be handed the prompt that tells a writer it may edit files.
   */
  prompts?: string[];
  /**
   * Skills from the shared catalog this role works with. Every round of the role lists them and reads one when its task needs it, whatever
   * the Skill's default state; one the person turned off stays off.
   */
  skills?: SkillRef[];
  /**
   * Host tool names this role may call, of `AGENT_HOST_TOOLS`. Implementation and effect class stay with the Host. A tool that works in a folder is offered
   * only to a round that was given one; a role naming none of them is not given a folder. Omitted: the conversation tools
   * (`CONVERSATION_HOST_TOOLS`). `[]`: none of them. What a round finds in the space (`action_gateway`) is not among these.
   */
  host_tools?: string[];
  /** Object schema for this role's submit-result tool. Its arguments belong to the calling round. */
  result_schema?: Extract<JsonSchema, { type: "object" }>;
  /**
   * What a round of this role is asked for is a review (115-8). The Host has it hand in what it found in the one form every review has
   * (`AgentSecondLook`), holds that to the files and to its own commands, and keeps it with the round: the person sees it as they see what another AI found in
   * work that was done, there and wherever the round was asked for. The role then declares neither `submit-result` nor a `result_schema`.
   */
  reviews?: true;
}

/** Optional display words shared by the Host and the Manifest translation check. */
export const SKILL_DISPLAY_FIELDS = ["name", "description", "when_to_use", "when_not_to_use", "argument_hint"] as const;
export const skillDisplayKey = (prefix: string, id: string, field: typeof SKILL_DISPLAY_FIELDS[number]) =>
  `${prefix}.skill.${id}.${field.replaceAll("_", "-")}`;
export const roleDisplayKeys = (prefix: string, id: string) => {
  const role = id.replaceAll(".", "-");
  return { name: `${prefix}.agent-role.${role}.name`, purpose: `${prefix}.agent-role.${role}.purpose` };
};

export interface AgentSubagentRoleDeclaration {
  /** Explicit child tools; omission grants none. */
  host_tools?: string[];
  role_id: string;
  name: string;
  execution?: AgentRoleExecution;
  /** Narrows which declared parent roles may dispatch this child. */
  parent_role_ids?: string[];
}

/** Child roles of a plugin's own, beside the platform's helper (`HELPER_ROLE_ID`), for a part that needs another prompt. */
export interface AgentSubagentsDeclaration {
  parent_role_ids: string[];
  roles: AgentSubagentRoleDeclaration[];
}

/** Prompt bodies live in the Plugin package, never in the Manifest. */
/**
 * Which layer a prompt belongs to.
 *
 * A Run's instructions come from four different owners, and they answer to
 * different people: the product decides `base`, the Plugin's role decides
 * `role`, the project decides `project`, and the user decides `task`. Flattening
 * them into one string made the order the only thing distinguishing them — so
 * nothing could be replaced, shown or tested on its own.
 *
 * `task` is never a **declared** prompt. The task is what the user typed this
 * time; a package shipping one would be putting words in their mouth, and
 * `promptDeclarationProblems` refuses it.
 */
export type AgentPromptLayer = "base" | "role" | "project" | "task";

/** Composition order. Later layers speak about the situation earlier ones set up. */
export const AGENT_PROMPT_LAYERS: readonly AgentPromptLayer[] = [
  "base", "role", "project", "task",
];

/** The share of the window at which the earlier part of a conversation is summed up, where nobody says otherwise (decision 118). */
export const CONVERSATION_FULL_AT = 0.9;

/** A command that shows the goal is reached: the program, and the arguments it is run with (more may follow them). */
export interface AgentDoneCheck { command: string; args?: string[] }

/** What the plugin itself holds a goal to besides its tasks. All of what is written must hold; none of it is asked where no goal is set. */
export interface AgentGoalConditions {
  /** Files really written since the goal was set: each of `paths`, relative to the round's folder, or, without them, at least one. */
  changed_files?: { paths?: string[] };
  /** Commands the round that reaches the goal ran itself, each ending with exit code 0. */
  checks_passed?: AgentDoneCheck[];
}

/**
 * How the plugin's conversations with its AI work (`agent.conversation`). The block and every field in it are optional: a plugin that
 * writes nothing gets the whole chain, and a field changes only what it names. Who decides, highest first: what the person chose for this
 * round, the person's settings, what the plugin sends with the round, this declaration, the platform's default. `withDefaults`
 * (`horizontal/agent-host/src/rounds/declaration.ts`) holds those defaults, one line each. A field that is not listed here, or that does not
 * hold what it says, is refused by name when the package is made and when it is installed.
 */
export interface AgentConversationDeclaration {
  /** The role a new conversation starts as; a later round that names none goes on as the last one's. Absent: the first of `roles`. */
  role_id?: string;
  /** Roles the person may not replace with one of their own choosing. Absent: every role may be replaced. */
  own_role_only?: string[];
  /** What happens as the context window fills. The round always goes on. */
  full?: {
    /** One of the plugin's `agent` prompts: what the summary must also keep. It is added to the platform's own words. */
    prompt_id?: string;
    /** The share of the window (0 to 1) at which the earlier part is summed up. The person's own rate for the model comes first. Absent: 0.9. */
    window_ratio?: number;
    /** The share of the window (0 to `window_ratio`) the newest steps keep word for word. Absent: the runtime's own. */
    keep_ratio?: number;
  };
  /** When the work counts as done. */
  done?: AgentGoalConditions & {
    /**
     * One of the plugin's own actions, written with `defineGoalCheckAction`: asked last, once nothing of the goal is left to do. Absent: a
     * goal is reached when its tasks are, and a round that cannot use the board leaves it waiting.
     */
    done_action?: string;
    /**
     * What `done_action` still wants while it says to go on, in English, for the AI. It ends the sentence "The goal still needs: ", so it names
     * what would settle it and who can bring that. Absent: a round that stops too early hears only that the goal was not reached.
     */
    wants?: string;
    /** After this many replies in a row that moved nothing on, the round stops and says so (1 to 10). Absent: 3. */
    stuck_after?: number;
  };
  /** One of the plugin's own actions, written with `defineRoundMaterialsAction`: what each round is given to read as it starts. */
  materials_action?: string;
  /** The reasoning effort of a round nobody chose one for. Dropped, not refused, on a model that takes none. */
  effort?: import("../services/agent-host-start.js").AgentReasoningEffort;
  /** The most tokens one reply may take, on a model the person set no limit for. Dropped where it would leave a thinking model no room to answer. */
  max_output_tokens?: number;
  /** Rounds in a row a conversation goes on in by itself before it waits for the person (0 to 50). Absent: 50. */
  rounds_alone?: number;
  /** The most tokens one round may use; it stops there. Absent: no limit. */
  max_total_tokens?: number;
  /**
   * Another AI looks over what a round of these conversations changed before it reaches the person, changing nothing itself. What it finds goes back
   * to the round once, and what the round puts right is looked at once more. Absent: nobody looks.
   */
  second_look?: AgentSecondLookDeclaration;
  /** Its conversations take work: the person, and any AI under their yes, can hand it some. The platform answers for it. Absent: nobody hands it any. */
  takes_work?: AgentTakesWork;
}

/** How the second look is made. `{}` is enough: the platform has its own way of looking, and the plugin writes nothing else for it. */
export interface AgentSecondLookDeclaration {
  /** One of `roles`, whose prompts the look works with and whose tools it is held to. Of those it has none that edits a file, asks the person or hands work out. */
  role_id?: string;
  /**
   * A `preference` of the plugin's own `person_settings`, in which the person has this turned off: nobody looks while it holds `false`. The plugin's page
   * draws the switch and keeps it there. Absent: it cannot be turned off.
   */
  setting?: string;
}

/**
 * The plugin takes work (the work-executor protocol, `WORK_EXECUTOR_PROTOCOL`). It writes nothing else for that: the platform answers the
 * protocol's six actions in its name, over conversations of the plugin's own, under its `agent:run` permission. Each role that takes work is one
 * way of working, called what the plugin's dictionary calls the role. A plugin that keeps conversations of its own beside the runtime's writes
 * the six itself (`defineWorkExecutorActions`), and leaves this out.
 */
export interface AgentTakesWork {
  /** The roles that take work, of `roles`. Absent: every one of them. */
  role_ids?: string[];
}
/**
 * What one of its conversations is, as a subject kind, wherever somebody keeps a link to one: another for each plugin, and nothing the plugin says, so
 * a link to one is never taken for one of another's and always opens on that plugin's own page.
 */
export const takenWorkKind = (plugin_id: string): string => `agent_work_${plugin_id.toLowerCase().replaceAll("-", "_")}`;

/**
 * Scene names (BL-b44-coding-scene-enum). The platform names only its own: `assistant` (the Assistant), `common` (what every
 * scene also reads) and `agent` (a plugin Agent with no scene of its own); `both` is the Skills word for the Assistant together with
 * every plugin scene. A plugin names its own scene on its Manifest (`memory_scene`) with a short lowercase name — a coding plugin might
 * declare `code` — and memory classification and Skills both use it. Plugins that declare the same name share that scene.
 */
export const PLATFORM_SCENE_NAMES = ["assistant", "common", "agent", "both"] as const;
export const SCENE_NAME_PATTERN = "^[a-z][a-z0-9-]{0,39}$";
const SCENE_NAME = new RegExp(SCENE_NAME_PATTERN, "u");
/** A name a plugin may declare as its own scene: well formed and none of the platform's. */
export const isPluginSceneName = (value: unknown): value is string =>
  typeof value === "string" && SCENE_NAME.test(value) && !(PLATFORM_SCENE_NAMES as readonly string[]).includes(value);

/** Who may pick a method a Plugin offers to others (Manifest `methods`): `assistant`, `both`, or one plugin scene (a plugin's declared `memory_scene`). */
export type SkillAppliesTo = string;
export const isSkillAppliesTo = (value: unknown): value is SkillAppliesTo => value === "assistant" || value === "both" || isPluginSceneName(value);
/** One plugin scene name as a schema: well formed and none of the platform's reserved names. */
export const PLUGIN_SCENE_SCHEMA = { type: "string", pattern: SCENE_NAME_PATTERN, not: { enum: [...PLATFORM_SCENE_NAMES] } } as const;
/** `applies_to` as a schema: the two platform words or a plugin scene. */
export const SKILL_APPLIES_TO_SCHEMA = { anyOf: [{ enum: ["assistant", "both"] }, PLUGIN_SCENE_SCHEMA] } as const;
/** One entry a Skill is offered in or replayed in: the Assistant or one plugin scene (never `both`). */
export const SKILL_ENTRY_SCHEMA = { anyOf: [{ const: "assistant" }, PLUGIN_SCENE_SCHEMA] } as const;
/** The entries `applies_to` names, given the plugin scenes there are: `both` is the Assistant and each of them. */
export const skillEntriesOf = (appliesTo: SkillAppliesTo, pluginScenes: readonly string[]): string[] =>
  appliesTo === "both" ? ["assistant", ...pluginScenes] : [appliesTo];

/** What a file a Skill ships besides its body is for, and the folder under `skills/<skill_id>/` it lives in. */
export const SKILL_RESOURCE_FOLDERS = { reference: "references", script: "scripts", asset: "assets" } as const;
export type SkillResourceRole = keyof typeof SKILL_RESOURCE_FOLDERS;

/**
 * One file a Skill ships besides its body, read on demand (`references/`), run only in the permission island and sandbox
 * (`scripts/`, SKP-09), or used as is (`assets/`). The digest is checked when the package is assembled and on every read.
 */
export interface SkillResourceDeclaration {
  /** `skills/<skill_id>/<folder of role>/…`, relative to the package root. */
  path: string;
  role: SkillResourceRole;
  /** e.g. `text/markdown`, `text/x-python`, `image/png`. */
  media_type: string;
  bytes: number;
  /** Lower-case hex SHA-256 of the file's bytes. */
  sha256: string;
}

/** Archive and path bounds (L5-02, L5-09). The model's inline budget is applied at delivery. */
export const SKILL_LIMITS = {
  /** [L5-09] POSIX-safe skill folder token length (`skills/<skill_id>/`). */
  skillIdChars: 64,
  /** [L5-02] Per-package archive file count DoS guard. */
  filesPerPackage: 4000,
  /** [L5-02] Per-file byte DoS/OOM guard (8 MiB). */
  fileBytes: 8 * 1024 * 1024,
  /** [L5-02] Total package byte DoS/OOM guard (64 MiB). */
  packageBytes: 64 * 1024 * 1024,
} as const;

/**
 * A Skill: a versionless, on-demand way of doing something, which grants nothing. A Plugin declares its Skills in Manifest `methods`
 * (`PluginMethodDeclaration`, where `description` and `applies_to` are required), for its own Agent as for every other's: they are in the
 * shared catalog, where the person sees them, turns them off and tries them.
 */
export interface AgentSkillDeclaration {
  skill_id: string;
  name: string;
  summary: string;
  /** A declaration, not a grant: each must be in `SKILL_TOOLS`; a round still needs the action's authorization. */
  tools: string[];
  /** When to pick it, 1 to 1024 characters. */
  description?: string;
  when_to_use?: string;
  when_not_to_use?: string;
  applies_to?: SkillAppliesTo;
  /** Omitted: the person may name it. */
  user_invocable?: boolean;
  /**
   * The Assistant may take it up by itself when it looks work over with nobody asking (decision 141): one kind of thing it then says. `habit`: a kind that says how
   * the person works, which stands only on at least three times they did it themselves. Omitted: only in work somebody asked for.
   */
  proactive?: boolean | "habit";
  /** What to write after the name when naming it, at most 80 characters. */
  argument_hint?: string;
  /** This Skill requires a local Agent; the declared reason survives import and restart (1–512 characters). */
  native_only_reason?: string;
  /** The body's path in the package, always `skills/<skill_id>/SKILL.md`; required in a package. */
  body?: string;
  resources?: SkillResourceDeclaration[];
  /** The connector categories the body writes placeholders for (`~~project tracker`), as lower-case tokens such as `project-tracker`. */
  connector_categories?: string[];
}

/**
 * A Skill a Plugin offers (Manifest `methods`): every plugin, built in, sandboxed or with only declarations, writes
 * the same declaration, with when to pick it and which built-in Agent may. Nothing derives an id or fills in a default for it.
 */
export interface PluginMethodDeclaration extends AgentSkillDeclaration {
  description: string;
  applies_to: SkillAppliesTo;
}

export interface AgentSkillDefinition extends Omit<AgentSkillDeclaration, "body"> {
  /** The body's text, not the package path a declaration's `body` names. */
  body: string;
}

/** A method as a Plugin's code ships it (`PluginDefinition.methods`): its Manifest declaration, with the body's text. */
export interface PluginMethodDefinition extends Omit<PluginMethodDeclaration, "body"> {
  body: string;
}

/** One prompt's text as a round is composed from: the body in force, which the Host's prompt register resolved. */
export interface AgentPromptText {
  /** The owner of a shared prompt supplied by the Host. Omitted for the Agent's own declaration. */
  owner_id?: string;
  prompt_id: string;
  body: string;
  /** Hash of the shipped body (`PromptUse.hash`), whichever body runs. */
  hash: string;
  /** Omitted means `role`. The Host orders a composed role by this. */
  layer?: AgentPromptLayer;
  /** Set by the Host when `body` is the person's version (its revision), not the shipped default. */
  user_revision?: number;
}

export function promptLayerOf(prompt: { layer?: AgentPromptLayer }): AgentPromptLayer {
  return prompt.layer ?? "role";
}

/**
 * Order prompts by layer, keeping the caller's order inside each layer.
 *
 * Stable on purpose: a role names its prompts in an order it meant, and
 * layering must not shuffle that — it only decides which group comes first.
 */
export function orderPromptsByLayer<T extends { layer?: AgentPromptLayer }>(
  prompts: readonly T[],
): T[] {
  return AGENT_PROMPT_LAYERS.flatMap(
    (layer) => prompts.filter((prompt) => promptLayerOf(prompt) === layer),
  );
}

export interface AgentManifest {
  /** Include the Host's editable work policies once in each role and delegated role. Grants no capability. */
  work_policies?: true;
  roles: AgentRoleDeclaration[];
  /** Absent: a complete conversation on the platform's defaults. */
  conversation?: AgentConversationDeclaration;
  /**
   * This plugin's own Agent may use the external MCP servers the project has. It brings no tool to anybody: tools for every AI come from a
   * service with an `mcp` method in the Manifest's `connection_services`.
   */
  mcp?: true;
  subagents?: AgentSubagentsDeclaration;
}
