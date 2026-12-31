import type { AgentReasoningEffort } from "@molis-ai/molis-work-contracts/services/agent-host";
import { withStudioDatabase } from "./drafts.js";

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
    text: "Use the workbench component board by default. When the person asks for a distinct look, preserve their specific visual choices and use the board elsewhere." },
  { id: "shown-moves", group: "interface", enabled: true,
    text: "The workbench shows things flying to where they went. Moves through the platform (placing, opening beside, the Shelf, the Assistant) need no code: mark each card with `data-mw-transfer-source`. For a move the plugin makes itself to another plugin or place, call `host.transfer.send` once the write succeeded. Do not draw flights inside the frame." },
  // ③ Language and wording.
  { id: "locales", group: "language", enabled: true, text: levels("current-only", {
    "current-only": "Write the interface in the person's current language only: one `locales/<lang>.json`, declared in `ui.locales`. Keep every visible string in it, never inline.",
    all: "Write `locales/zh.json`, `locales/en.json` and `locales/ja.json` with the same keys, declared in `ui.locales`. Keep every visible string in them, never inline.",
  }) },
  { id: "gentle-wording", group: "language", enabled: true,
    text: "Write interface text that is warm, brief and precise: plain words, no engineering jargon, no exclamation, and only as much detail as the person needs." },
  { id: "error-words", group: "language", enabled: true,
    text: "An error a person can meet names its words by key (`text_key`, with `text_args`), from the plugin's own language files or `common.error.*`. Its `message` stays in English, for developers." },
  { id: "formatted-lists", group: "language", enabled: true,
    text: "Put several names into one sentence with `listArg` (in a page, `format.list`), and dates and numbers with the SDK's formatters. Never join them by hand or build a sentence from pieces." },
  { id: "original-words", group: "language", enabled: true,
    text: "What the person or a source wrote enters a sentence only as an argument, exactly as written: never translated, cut or used as a key." },
  // ④ How deeply the sandbox tests. The actions are the ones `team.ts` gives the creation assistant.
  { id: "sandbox-smoke", group: "sandbox", enabled: true,
    text: "After changing code, build and start the plugin with `plugin_builder.build` and `plugin_builder.sandbox.test`. A successful start establishes only that it loads." },
  { id: "core-path-tests", group: "sandbox", enabled: true,
    text: "When implementing actions, write core tests and exercise them with `plugin_builder.sandbox.invoke`. Report what actually ran. QA independently verifies saved requirements. `plugin_builder.sandbox.reset` clears sandbox data." },
  { id: "preview-self-check", group: "sandbox", enabled: true,
    text: "Start `plugin_builder.sandbox.preview` against sandbox data when implementing a page. QA uses its dedicated browser to check interactions. Report what remains for a person to try on an installed copy." },
  // ⑥ Platform collaboration through the Manifest (`platformIntegration`, spec §5.7).
  { id: "manifest-capabilities", group: "platform", enabled: true,
    text: "Join the workbench's shared places (home cards, search, notifications, badges, quick create, settings…) only through the Manifest's opt-in blocks, and only those this plugin needs. Leaving a block out means the plugin takes no part in it." },
  { id: "assistant-can-use", group: "platform", enabled: true,
    text: "Whatever the person can do with the plugin, their Assistant can do for them. Put it behind an action, also what a page could work out by itself, and leave `audiences` out, which opens the action to both. Write `audiences: [\"user\"]` only for what an AI must not do, and name everyone when a workflow is to use it too: `[\"user\", \"agent\", \"workflow\"]`." },
  { id: "ai-by-declaration", group: "platform", enabled: true,
    text: "Declare what the plugin brings to the person's AIs and write no loop, retry, wait or resume of your own: roles in `agent.roles`, Skills in `methods`, the plugin's own conversation in `agent.conversation`, and `takes_work: {}` there when others may hand it work. Use `services.model` for one answer or judgment, and `services.agents.start` for work an AI is to get done: keep its id to read it and stop it." },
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

/** The Agent's preferences (⑤): absent fields inherit the workbench's model and effort, and as many turns as the work takes. */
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
 * The Studio's Advanced Settings: one layer for the whole Studio, and optionally one for the creation assistant and each
 * member (`team.ts`), by role id. A role's layer changes only what it names. The model a member works with is chosen here and nowhere else.
 */
export interface PluginStudioAdvancedSettings extends StudioSettingsLayer {
  readonly roles?: Readonly<Record<string, StudioSettingsLayer>>;
}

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
  readonly agent: { readonly model: { provider_id: string; model_id: string } | null; readonly reasoning_effort: AgentReasoningEffort | null; readonly max_turns: number | null };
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
      max_turns: typeof turns === "number" && Number.isSafeInteger(turns) && turns > 0 ? turns : null,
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
export function readStudioSettings(home: string): { settings: PluginStudioAdvancedSettings; updated_at: string | null } {
  const found = withStudioDatabase(home, db => db.reader.prepare("SELECT value, updated_at FROM plugin_studio_settings WHERE id = 1").get()) as
    { value: string; updated_at: string } | undefined;
  if (!found) return { settings: {}, updated_at: null };
  try {
    const value: unknown = JSON.parse(found.value);
    return { settings: value && typeof value === "object" && !Array.isArray(value) ? value : {}, updated_at: found.updated_at };
  } catch { return { settings: {}, updated_at: found.updated_at }; }
}

export function saveStudioSettings(home: string, settings: PluginStudioAdvancedSettings, now: () => Date = () => new Date()): { settings: PluginStudioAdvancedSettings; updated_at: string } {
  const updated_at = now().toISOString();
  withStudioDatabase(home, db => db.writer.prepare(
    "INSERT INTO plugin_studio_settings (id, value, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  ).run(JSON.stringify(settings), updated_at));
  return { settings, updated_at };
}

/** Back to the built-in standards. */
export function resetStudioSettings(home: string): void {
  withStudioDatabase(home, db => db.writer.prepare("DELETE FROM plugin_studio_settings WHERE id = 1").run());
}
