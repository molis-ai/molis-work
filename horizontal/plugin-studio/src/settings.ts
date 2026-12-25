import { readFileSync } from "node:fs";
import type { ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptDefinition } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { AgentReasoningEffort, AgentRunControl, AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { withHomeDatabase } from "@molis-ai/molis-work-storage";
import { PLUGIN_STUDIO_HOME_TABLES } from "./drafts.js";

/** The Studio's owner id for its Agent declarations, prompts and sessions: its own UUID (the Studio manifest's `plugin_uuid`). */
export { BUILDER_PLUGIN_ID as PLUGIN_STUDIO_AGENT_OWNER } from "./manifest.js";

// Pillar two (spec §5.5): the development standards the Studio's Coding Agent works by. Every standard can be turned off, set to another
// level or rewritten, and the person can add rules of their own. They are guidance for the model and nothing more: the Host never refuses
// a save, a build, a trial install or an install because one is not met (decision 70, the non-interference rule). The texts are written for
// the model, in English (decision 74); the person reads each standard's name and summary in their own language from the Studio's locales.

/** The settings groups, in the order the Studio's settings page shows them and the prompt lists them. */
export const STUDIO_STANDARD_GROUPS = ["code", "interface", "language", "sandbox", "platform"] as const;
export type StudioStandardGroup = (typeof STUDIO_STANDARD_GROUPS)[number];

/** One built-in standard: its guidance, and for a standard with levels, one text per level. */
export interface StudioStandard {
  readonly id: string;
  readonly group: StudioStandardGroup;
  readonly enabled: boolean;
  /** The guidance as the model reads it; a standard with levels has one per level and the default is `level`. */
  readonly text: string | { readonly level: string; readonly levels: Readonly<Record<string, string>> };
}

const levels = (level: string, texts: Record<string, string>) => ({ level, levels: texts });

export const STUDIO_STANDARDS: readonly StudioStandard[] = [
  // ① Code and SQL quality.
  { id: "indexes-and-pagination", group: "code", enabled: true,
    text: "Give every table the indexes its queries filter and sort by. List actions page with a cursor (`cursor` in, `next_cursor` out) instead of returning everything; the plugin picks its own page size." },
  { id: "abort-signal", group: "code", enabled: true,
    text: "Actions that wait on a model, the network or a long loop declare `scheduling: \"concurrent\"`, pass `caller.signal` on, and call `caller.beforeEffect()` right before they write, so a cancelled or revoked call leaves nothing behind." },
  { id: "optional-capabilities", group: "code", enabled: true,
    text: "Treat services the plugin may not have (a model, a connection, the network) as optional: check for them, and when one is missing keep working with less and say so in the interface instead of failing." },
  { id: "state-machines", group: "code", enabled: true, text: levels("when-needed", {
    off: "Do not declare `state_machines`.",
    "when-needed": "Declare `state_machines` in the Manifest only for objects several people or tools move between states, or whose transitions must not be skipped. Simple records need none.",
    strict: "Declare `state_machines` for every object that has a status field, and move it only through the declared transitions.",
  }) },
  // ② Interface and experience.
  { id: "semantic-tokens", group: "interface", enabled: true,
    text: "Style with the workbench's semantic CSS variables (`var(--…)`) where they fit, so the plugin follows the person's theme. Hard-coded colours are fine where the plugin's own look calls for them." },
  { id: "dark-mode", group: "interface", enabled: true,
    text: "Check that every view reads well in both light and dark appearance." },
  { id: "narrow-panes", group: "interface", enabled: true,
    text: "Views live in split panes that can be narrow: lay them out to reflow down to about 320px wide without horizontal scrolling." },
  { id: "accessibility", group: "interface", enabled: true,
    text: "Use real buttons, links and labels, keep keyboard focus visible, and give icons without text an accessible name." },
  { id: "own-visual-style", group: "interface", enabled: true,
    text: "The plugin may keep a visual style of its own (illustrations, canvas, its own type scale): fitting the workbench is a default, not a rule." },
  { id: "shown-moves", group: "interface", enabled: true,
    text: "The workbench shows things flying to where they went. Moves through the platform (placing, opening beside, the Shelf, the Assistant) need no code: mark each card with `data-mw-transfer-source`. For a move the plugin makes itself to another plugin or place, call `host.transfer.send` once the write succeeded. Do not draw flights inside the frame." },
  // ③ Language and wording.
  { id: "locales", group: "language", enabled: true, text: levels("current-only", {
    "current-only": "Write the interface in the person's current language only: one `locales/<lang>.json`, declared in `ui.locales`. Keep every visible string in it, never inline.",
    all: "Write `locales/zh.json`, `locales/en.json` and `locales/ja.json` with the same keys, declared in `ui.locales`. Keep every visible string in them, never inline.",
  }) },
  { id: "gentle-wording", group: "language", enabled: true,
    text: "Write interface text that is warm, brief and precise: plain words, no engineering jargon, no exclamation, and only as much detail as the person needs." },
  // ④ How deeply the sandbox tests. Tool names match `STUDIO_ROUND_TOOLS` in `actions.ts`.
  { id: "sandbox-smoke", group: "sandbox", enabled: true,
    text: "After each change, run `plugin_builder.build` and then `plugin_builder.sandbox.test`: the plugin must load and start in the sandbox's ExtensionHost. Read the full output and fix what it reports." },
  { id: "core-path-tests", group: "sandbox", enabled: true,
    text: "Write `tests/*.test.ts` for the plugin's core actions, and use `plugin_builder.sandbox.invoke` to call them against the sandbox's own database; `plugin_builder.sandbox.reset` starts from an empty one." },
  { id: "preview-self-check", group: "sandbox", enabled: true,
    text: "Open the draft with `plugin_builder.sandbox.preview` to check the client against sandbox data. The preview provides a root, sandbox actions and refresh events. Check page data, placement and visibility on an installed copy in an isolated Home. Report any checks you could not run." },
  // ⑥ Platform collaboration through the Manifest (`platformIntegration`, spec §5.7).
  { id: "manifest-capabilities", group: "platform", enabled: true,
    text: "Join the workbench's shared places (home cards, search, notifications, badges, quick create, settings…) only through the Manifest's opt-in blocks, and only those this plugin needs. Leaving a block out means the plugin takes no part in it." },
  { id: "ai-by-declaration", group: "platform", enabled: true,
    text: "Declare what the plugin brings to the person's AIs and write no loop, retry, wait or resume of your own: roles in `agent.roles`, Skills in `methods`, actions with `agent` among their `audiences`, the plugin's own conversation in `agent.conversation`, and `takes_work: {}` there when others may hand it work. Use `services.model` for one answer or judgment, and `services.agents.start` for work an AI is to get done: keep its id to read it and stop it." },
  { id: "refresh-discipline", group: "platform", enabled: true,
    text: "For a stage with `stage_data`, draw the first result from `host.view.initial` and use `host.view.readData({ signal })` on `host.onRefresh`. Declare extra refresh triggers or a refresh action only when needed. Commands list the topics they change in `invalidates`. Queries list none. Use `services.ui.invalidate(target)` for scoped changes outside a command." },
  { id: "pagination-and-streaming", group: "platform", enabled: true,
    text: "Page long lists with cursors, send large content as a stream or a `BlobHandle`, and clip long text visually with CSS instead of cutting the data." },
];

/** What the person changed about one built-in standard. */
export interface StudioStandardChoice {
  readonly enabled?: boolean;
  /** One of the standard's levels; another value is kept and the default level is used. */
  readonly level?: string;
  /** The person's own wording, used instead of the built-in text. */
  readonly text?: string;
}

/** The Agent's preferences (⑤): absent fields inherit the workbench's model and effort, and 40 turns. */
export interface StudioAgentPreferences {
  readonly model?: { readonly provider_id: string; readonly model_id: string } | null;
  readonly reasoning_effort?: AgentReasoningEffort | null;
  readonly max_turns?: number | null;
}

/** One layer of settings: the person's Studio-wide choices, or what one role changes on top of them. */
export interface StudioSettingsLayer {
  readonly standards?: Readonly<Record<string, StudioStandardChoice>>;
  /** The person's own rules (⑦); they come last in the prompt and win over the standards above, nothing else. */
  readonly custom_instructions?: readonly string[];
  readonly agent?: StudioAgentPreferences;
}

/**
 * The Studio's Advanced Settings: one layer for the whole Studio, and optionally one per role (the Studio's own builder role today; the
 * members a later Studio team adds, each a Character, by role id). A role's layer changes only what it names.
 */
export interface PluginStudioAdvancedSettings extends StudioSettingsLayer {
  readonly roles?: Readonly<Record<string, StudioSettingsLayer>>;
}

export const DEFAULT_STUDIO_MAX_TURNS = 40;

/** One standard as it applies to a round. */
export interface EffectiveStudioStandard {
  readonly id: string;
  readonly group: StudioStandardGroup;
  readonly enabled: boolean;
  readonly level?: string;
  readonly text: string;
  /** The person rewrote the text. */
  readonly custom_text: boolean;
}

export interface EffectiveStudioSettings {
  readonly standards: readonly EffectiveStudioStandard[];
  readonly custom_instructions: readonly string[];
  readonly agent: { readonly model: { provider_id: string; model_id: string } | null; readonly reasoning_effort: AgentReasoningEffort | null; readonly max_turns: number };
}

const nonEmpty = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const choiceOf = (layer: StudioSettingsLayer | undefined, id: string): StudioStandardChoice => {
  const choice = layer?.standards?.[id];
  return choice && typeof choice === "object" ? choice : {};
};

/** The settings a role works with: the built-in standards, then the Studio-wide layer, then the role's own. Nothing is refused. */
export function effectiveStudioSettings(settings: PluginStudioAdvancedSettings = {}, roleId?: string): EffectiveStudioSettings {
  const role = roleId === undefined ? undefined : settings.roles?.[roleId];
  const standards = STUDIO_STANDARDS.map(standard => {
    const global = choiceOf(settings, standard.id), own = choiceOf(role, standard.id);
    const enabled = typeof own.enabled === "boolean" ? own.enabled : typeof global.enabled === "boolean" ? global.enabled : standard.enabled;
    const custom = nonEmpty(own.text) ? own.text : nonEmpty(global.text) ? global.text : undefined;
    if (typeof standard.text === "string") return { id: standard.id, group: standard.group, enabled, text: custom ?? standard.text, custom_text: custom !== undefined };
    const levelled = standard.text;
    const known = (value: unknown): value is string => typeof value === "string" && Object.hasOwn(levelled.levels, value);
    const level = known(own.level) ? own.level : known(global.level) ? global.level : levelled.level;
    return { id: standard.id, group: standard.group, enabled, level, text: custom ?? levelled.levels[level]!, custom_text: custom !== undefined };
  });
  const custom_instructions = [...(settings.custom_instructions ?? []), ...(role?.custom_instructions ?? [])].filter(nonEmpty).map(item => item.trim());
  const pick = <Key extends keyof StudioAgentPreferences>(key: Key) => role?.agent?.[key] !== undefined ? role.agent[key] : settings.agent?.[key];
  const turns = pick("max_turns");
  const effort = pick("reasoning_effort");
  const model = pick("model");
  return {
    standards, custom_instructions,
    agent: {
      model: model && nonEmpty(model.provider_id) && nonEmpty(model.model_id) ? { provider_id: model.provider_id, model_id: model.model_id } : null,
      reasoning_effort: effort === "low" || effort === "medium" || effort === "high" ? effort : null,
      max_turns: typeof turns === "number" && Number.isSafeInteger(turns) && turns > 0 ? turns : DEFAULT_STUDIO_MAX_TURNS,
    },
  };
}

const GROUP_HEADINGS: Readonly<Record<StudioStandardGroup, string>> = {
  code: "Code and data", interface: "Interface and experience", language: "Language and wording",
  sandbox: "Testing in the sandbox", platform: "Working with the platform",
};

/**
 * The standards as one Markdown section of the builder's system prompt, given to every round. They guide; the closing note says so,
 * so the model does not stop or refuse the person's request over one of them. A standard the person rewrote and the person's own rules
 * are given as written, line breaks included (decision 91).
 */
export function renderStudioStandardsPrompt(settings: PluginStudioAdvancedSettings = {}, roleId?: string): string {
  return studioStandardsText(effectiveStudioSettings(settings, roleId));
}

export function studioStandardsText(effective: EffectiveStudioSettings): string {
  const lines = ["## Development standards", "",
    "The person set these in the Studio's Advanced Settings. Follow them unless the person asks otherwise; they are guidance, never a reason to refuse or stop."];
  for (const group of STUDIO_STANDARD_GROUPS) {
    const items = effective.standards.filter(item => item.group === group && item.enabled);
    if (items.length === 0) continue;
    lines.push("", `### ${GROUP_HEADINGS[group]}`, "", ...items.map(item => `- ${item.text.trim()}`));
  }
  if (effective.custom_instructions.length > 0) {
    lines.push("", "### The person's own rules", "", "These come from the person and take precedence over the standards above.", "",
      ...effective.custom_instructions.map(item => `- ${item}`));
  }
  return lines.join("\n") + "\n";
}

/**
 * The person's settings, one row in the Studio's own `home.db` table. Saving replaces the whole value and takes effect on the next round;
 * what was saved is read back as it was, unknown standard ids and levels included, so a setting a later Studio adds is not lost.
 */
export class StudioSettingsStore {
  constructor(private readonly home: string, private readonly now: () => Date = () => new Date()) {}

  read(): { settings: PluginStudioAdvancedSettings; updated_at: string | null } {
    const found = withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, db => db.reader.prepare("SELECT value, updated_at FROM plugin_studio_settings WHERE id = 1").get()) as
      { value: string; updated_at: string } | undefined;
    if (!found) return { settings: {}, updated_at: null };
    try {
      const value: unknown = JSON.parse(found.value);
      return { settings: value && typeof value === "object" && !Array.isArray(value) ? value : {}, updated_at: found.updated_at };
    } catch { return { settings: {}, updated_at: found.updated_at }; }
  }

  save(settings: PluginStudioAdvancedSettings): { settings: PluginStudioAdvancedSettings; updated_at: string } {
    const updated_at = this.now().toISOString();
    withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, db => db.writer.prepare(
      "INSERT INTO plugin_studio_settings (id, value, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    ).run(JSON.stringify(settings), updated_at));
    return { settings, updated_at };
  }

  /** Back to the built-in standards. */
  reset(): void {
    withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, db => db.writer.prepare("DELETE FROM plugin_studio_settings WHERE id = 1").run());
  }
}

// Pillar one (spec §5.5): the Studio is a Coding Agent on the Home's one Agent Host (horizontal/agent-host), with the same Prologue
// loop and file tools as Coding, in the draft's own folder; this file declares what it is. The development standards are `internal`
// because they are rendered per round from Advanced Settings instead of edited in Settings › Prompts.

/** The install id a Studio session is owned under; the Studio is a platform entry, not an installation. */
export const PLUGIN_STUDIO_INSTALL_ID = "plugin-studio";
/** The one role the person talks to. */
export const PLUGIN_STUDIO_ROLE_ID = "plugin-builder";
/** A read-only member the builder may hand a review to: the first seat of a later Studio team (113 K look-ahead ①). */
export const PLUGIN_STUDIO_REVIEWER_ROLE_ID = "plugin-reviewer";
export const PLUGIN_STUDIO_STANDARDS_PROMPT_ID = "plugin-studio-standards";

const PROMPT_TITLES = {
  "plugin-studio-standards": "plugin-builder.agent-prompt.plugin-studio-standards.title",
  "plugin-builder": "plugin-builder.agent-prompt.plugin-builder.title",
  "plugin-reviewer": "plugin-builder.agent-prompt.plugin-reviewer.title",
  "plugin-studio-compaction": "plugin-builder.agent-prompt.plugin-studio-compaction.title",
} as const;

const prompt = (prompt_id: keyof typeof PROMPT_TITLES, extra: Partial<PromptDefinition> = {}): PromptDefinition => ({
  prompt_id, kind: "agent", class: "editable", reply_language: "follow", title: { key: PROMPT_TITLES[prompt_id] },
  body: extra.body ?? readFileSync(new URL(`../prompts/${prompt_id}.md`, import.meta.url), "utf8").trimEnd(), ...extra });

/** The Home always registers this default. A round freezes the standards chosen in Advanced Settings separately. */
export const PLUGIN_STUDIO_STANDARDS = prompt(PLUGIN_STUDIO_STANDARDS_PROMPT_ID, { class: "internal", layer: "base", body: renderStudioStandardsPrompt() });
export const PLUGIN_STUDIO_PROMPTS: readonly PromptDefinition[] = [
  PLUGIN_STUDIO_STANDARDS,
  prompt(PLUGIN_STUDIO_ROLE_ID),
  prompt(PLUGIN_STUDIO_REVIEWER_ROLE_ID),
  prompt("plugin-studio-compaction", { reply_language: "none", purpose: { key: "plugin-builder.agent-prompt.plugin-studio-compaction.purpose" } }),
];

const FILE_TOOLS = ["ask-user", "read-file", "list", "search", "write", "edit-file"];

/**
 * The builder writes in the draft's folder (`operate`) using the same file tools and Host permission checks as Coding.
 * Its checks run through the Studio's own actions in the isolated sandbox. The role has no shell access.
 */
export const PLUGIN_STUDIO_AGENT: AgentManifest = {
  conversation: { full: { prompt_id: "plugin-studio-compaction" } },
  roles: [{
    role_id: PLUGIN_STUDIO_ROLE_ID, name: "Plugin Builder", execution: "operate",
    prompts: [PLUGIN_STUDIO_STANDARDS_PROMPT_ID, PLUGIN_STUDIO_ROLE_ID],
    host_tools: [...FILE_TOOLS, "context-remaining", "dispatch-subagent", "await-subagents", "steer-subagent"],
  }],
  subagents: { parent_role_ids: [PLUGIN_STUDIO_ROLE_ID], roles: [
    { role_id: PLUGIN_STUDIO_REVIEWER_ROLE_ID, name: "Plugin Reviewer", parent_role_ids: [PLUGIN_STUDIO_ROLE_ID], execution: "read-only",
      host_tools: ["read-file", "list", "search"] },
  ] },
};

/** What the Studio asks of the Host's Agent service for one draft. The Host implements it on its Agent Host; nothing here runs a model. */
export interface StudioAgentPort {
  send(round: StudioRound): Promise<{ session_id: string; run_id: string }>;
  read(sessionId: string): Promise<AgentSessionView>;
  control(run: { session_id: string; run_id: string }, control: AgentRunControl,
    call?: { readonly beforeEffect?: () => Promise<void>; readonly signal?: AbortSignal }): Promise<void>;
  end(sessionId: string): Promise<void>;
}

export interface StudioRound {
  readonly build_uuid: string;
  readonly title: string;
  readonly session_id: string | null;
  readonly directory: string;
  readonly task: string;
  readonly actor_id: string;
  readonly locale: string | null;
  readonly call_id?: string;
  readonly settings: EffectiveStudioSettings;
  readonly action_tools: readonly ExactActionReference[];
  readonly beforeEffect?: () => Promise<void>;
  readonly signal?: AbortSignal;
  readonly materials: readonly { material_id: string; title: string; text: string }[];
}
