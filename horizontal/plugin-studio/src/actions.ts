import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { realpathSync } from "node:fs";
import { ActionError, requireSynchronous, type ActionAudience, type ActionDefinition, type ActionExecutionContext, type ActionMetadata, type ActionProviderRegistration, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import { OWNED_TEXT_REF_SCHEMA } from "@molis-ai/molis-work-contracts/platform/ui";
import { MATERIAL_REF_SCHEMA, type MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { ConversationAttachment } from "@molis-ai/molis-work-contracts/services/conversation-attachments";
import { type AgentCollaborationSessionView, openWaits } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentRunControl, AgentRunView, AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { InteractionQuestionView } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentAnswerControl, AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { defineGoalCheckAction, defineRoundMaterialsAction } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { createActionDefinition, defineAction, withResultItems, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { activeUiLocale, say, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { studioErrors, type StudioBuildMessage, type StudioBuildResult } from "./build.js";
import type { StudioAgentPort, StudioDraftWork } from "./agent.js";
import { madeInStudio, StudioDrafts, type StudioDraft, type StudioElsewhere, type StudioKeptBuild } from "./drafts.js";
import { StudioPlans, type StudioPlanChoice, type StudioPlanContent, type StudioPlanState } from "./plan.js";
import { earlierSheets, everKnown, heirOf, ImportProblem, importIdOf, inPlaceOf, lostOf, outgoing, placeOneMore, placeSheet, type Reached, reached, type StudioImport, type StudioImported, type StudioImportLoss, StudioImports, type StudioPlace, type StudioTable, takeOut, waysOut, whereIs } from "./tables.js";
import { STUDIO_REHEARSAL_DIFFERENCES, STUDIO_REHEARSAL_NOTES, STUDIO_REHEARSAL_STOPS, STUDIO_REHEARSAL_UNTOLD, type StudioRehearsal, type StudioRehearsalView, worthAnotherTry, worthSaying } from "./rehearsal.js";
import { StudioRemovals } from "./removals.js";
import { missesPart, partKey, partsGone, STUDIO_PART_KINDS, type StudioPart, type StudioRemoved, type StudioTimes, type StudioUsedAt, type StudioUsedBy, toAnswer, usesPart } from "./removed.js";
import type { StudioRenewal, StudioTrialPort } from "./trial.js";
import { studioUses, type StudioCapability, type StudioCatalogPort, type StudioUses } from "./uses.js";
import { PLUGIN_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginEarlierKept } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { StudioAttachmentPort, StudioGivenFile, StudioTableSheet } from "./attachments.js";
import { sdkDeclarations, type StudioDeclaration, type StudioDeclarationName } from "./declarations.js";
import { listDraftFiles, readDraftFile, type StudioDraftFile } from "./files.js";
import { movedProblems, type MovedProblem } from "./moved.js";
import { exercise, gesture, verificationRoute, type Verified, verify, wrongWith, type LayoutSample, type Observation } from "./verification.js";
import { studioQaVerdict, studioTeamCheck } from "./progress.js";
import { sameRequirement, StudioQa, STUDIO_PERSON_RESULTS, STUDIO_QA_RESULTS, type StudioQaState, type StudioRequirement } from "./qa.js";
import { effectiveStudioSettings, readStudioSettings, resetStudioSettings, saveStudioSettings, studioStandardsText, type EffectiveStudioSettings, type PluginStudioAdvancedSettings } from "./settings.js";
import { PLUGIN_STUDIO_QA_ROLE_ID, STUDIO_MEMBERS } from "./team.js";
import { STUDIO_KEEPS, unlikeWays, wrongWays } from "./ways.js";

// The Studio's capabilities, registered once in the action catalog (113 K2-a, the action chain): the Studio page, the Assistant, MCP and
// the CLI all call these, and nothing else reaches the drafts. Each is Home-wide: drafts are the person's, not a project's.

export const PLUGIN_STUDIO_PROVIDER_ID = "system.plugin-studio";
export const PLUGIN_STUDIO_READ_PERMISSION = "plugin_studio:read";
export const PLUGIN_STUDIO_WRITE_PERMISSION = "plugin_studio:write";
export const PLUGIN_STUDIO_RUN_PERMISSION = "plugin_studio:run";
export const PLUGIN_STUDIO_PERMISSIONS = [
  PLUGIN_STUDIO_READ_PERMISSION,
  PLUGIN_STUDIO_WRITE_PERMISSION,
  PLUGIN_STUDIO_RUN_PERMISSION,
] as const;

// Pillar three (spec §5.5): the Isolated Test Sandbox contract (Host implements in apps/local-host/src/plugin-studio/sandbox.ts).
export interface StudioSandboxProblem {
  readonly code: string;
  readonly text: string;
  /** The entry `text` was read from: one of the plugin's own says what it refused, any other only that it did. */
  readonly text_key?: string;
  readonly stack?: string;
  /** What exactly, for the team: names out of the plugin's own code. */
  readonly detail?: string;
  /** Who turned a call down: the plugin whose action it is, under a code of its own, or what that action declares it takes (`declaration`; `fields`: what did not fit which rule). `beside`: under a code that a plugin beside the draft refused with too, which the draft may only have handed on. Absent for whatever else went wrong. */
  readonly refused_by?: "plugin" | "declaration" | "beside";
  readonly fields?: readonly { readonly path: string; readonly rule: string }[];
}

/** What would have gone out or told the person something, now or at a time it set. The sandbox does none of it: it writes down what it was. */
export type StudioSandboxKept = { readonly plugin_uuid: string } & (
  | { readonly kind: "send"; readonly capability_id: string; readonly input: unknown }
  | { readonly kind: "notice"; readonly title: string; readonly body?: string }
  | { readonly kind: "due"; readonly entry_key: string; readonly due_at: string });

/** A plugin the draft works with, running beside it in the sandbox on an empty library of its own. */
/** A plugin that stands beside the draft in its sandbox, or the part of the platform (`system.*`) that does there what the draft calls of it. */
export interface StudioSandboxPeer {
  readonly plugin_uuid: string;
  readonly name: string;
  readonly ok: boolean;
  readonly actions: readonly string[];
  readonly problem?: StudioSandboxProblem;
}

export interface StudioSandboxReport {
  readonly ok: boolean;
  /** The build it runs (`StudioBuildResult.version`); what QA records is about that one. */
  readonly version?: string;
  readonly problems: readonly StudioSandboxProblem[];
  readonly actions: readonly { readonly capability_id: string }[];
  readonly views: readonly string[];
  readonly beside?: readonly StudioSandboxPeer[];
  /** What the draft would call and nothing here offers: what rests on it cannot be tried in the sandbox. */
  readonly absent?: readonly string[];
  readonly placed?: readonly StudioSandboxPlaced[];
  /** The person has another version of it installed: whether this one can take its place, tried on what that one kept. */
  readonly replaces?: StudioRehearsal;
}

export interface StudioSandboxCall {
  readonly ok: boolean;
  readonly output?: unknown;
  readonly error?: StudioSandboxProblem;
  readonly invalidated: readonly unknown[];
  /** Everything this sandbox kept so far instead of sending it. */
  readonly kept?: readonly StudioSandboxKept[];
}

export interface StudioSandboxPreview {
  readonly ok: boolean;
  readonly problems: readonly StudioSandboxProblem[];
  readonly build_uuid: string;
  readonly plugin_uuid: string;
  readonly version?: string;
  readonly instance_id?: string;
  readonly has_client: boolean;
  readonly preview_url?: string;
  readonly client_url?: string;
  readonly actions: readonly { readonly capability_id: string; readonly title: string }[];
  readonly views: readonly string[];
}

/** One of the person's spaces that a draft can be tried on a copy of, and whether each of the plugins the draft declares it works with is used there. */
export interface StudioSpace { readonly space: string; readonly name: string; readonly uses: readonly { readonly name: string; readonly used: boolean }[]; /** The draft's own plugin is on there. */ readonly has?: true; /** The draft stands on a copy of it now. */ readonly stands?: true }

/** The draft on a copy of one of the person's spaces. It is for their own page alone: its address is in it, and what runs on the copy. */
export interface StudioSpacePreview extends StudioSandboxPreview {
  readonly space_name?: string;
  /** Beside the draft: with what it keeps there (`brought`), with nothing since that space does not use it (`empty`), or not running (`stopped`). */
  readonly beside: readonly { readonly name: string; readonly state: "brought" | "empty" | "stopped"; readonly problem?: StudioSandboxProblem }[];
  /** The plugin kept nothing there yet and began with the tables the person handed over. */
  readonly placed?: readonly StudioSandboxPlaced[];
  /** There is not enough room on the disk, by so many bytes. Nothing was begun. */
  readonly short?: number;
  /** This build could not take its place on the copy, which stands as it was. */
  readonly stands?: true;
}

/** A sheet of the person's that was put into the sandbox when it started, or why it could not be. `left_out`: the build has no actions for it any more, and nothing was done. */
export interface StudioSandboxPlaced { readonly sheet: string; readonly given: number; readonly kept?: number; readonly problem?: string; readonly left_out?: string }

/** One sandbox of a draft: the draft's own, the one of a member's conversation, or the one the person looks at, so that what one of them tests never clears another's. */
export interface StudioSandboxRef { readonly build_uuid: string; readonly conversation?: string }
export interface SandboxDraftRef extends StudioSandboxRef { readonly plugin_uuid: string; readonly build: string; readonly locale: string | null;
  /** The actions of others the draft's plan names; the sandbox brings the plugins that offer them, and those its Manifest requires. */
  readonly needs?: readonly string[];
  /** Plugins it is tried without, as it runs where the person has not got them. */
  readonly without?: readonly string[];
  /** The person's tables that go into it. */
  readonly tables?: StudioSandboxTables }
/**
 * `call` runs an action of the plugin in the sandbox. `place` puts every row in at a start; `had` asks the installed version how far it is with each
 * table; `oneMore` sees that the next one still knows all of that and tries one row more, and answers what is wrong with which action. None throws for
 * what the plugin does wrong: they say it.
 */
export interface StudioSandboxTables {
  place(call: (capability_id: string, input: unknown) => Promise<StudioSandboxCall>, signal?: AbortSignal, repeat?: boolean): Promise<readonly StudioSandboxPlaced[]>;
  had(call: (capability_id: string, input: unknown) => Promise<StudioSandboxCall>): Promise<readonly Reached[]>;
  oneMore(call: (capability_id: string, input: unknown) => Promise<StudioSandboxCall>, had: readonly Reached[]): Promise<readonly (StudioImportLoss | { readonly code: "import-refused"; readonly capability_id: string })[]>;
  /** What stands of the tables now, as a try goes by it: another one may come out otherwise. */
  readonly stand: string;
}

export interface StudioSandboxPort {
  start(draft: SandboxDraftRef, signal?: AbortSignal): Promise<StudioSandboxReport>;
  invoke(draft: SandboxDraftRef, call: { readonly capability_id: string; readonly provider_id?: string; readonly input: unknown }, signal?: AbortSignal): Promise<StudioSandboxCall>;
  preview(draft: SandboxDraftRef, signal?: AbortSignal): Promise<StudioSandboxPreview>;
  /** Puts the draft's latest build in the installed one's place on copies of what that one keeps, space by space, and says what is not there or other than it was. Nothing of what is in them is told. */
  rehearse(draft: SandboxDraftRef, signal?: AbortSignal): Promise<StudioRehearsal>;
  /** The last such try with what the entries say, each thing found in the reader's words: for the person's own page (S-studio-sandbox-contained). Null when there is none. */
  readRehearsal(buildUuid: string, locale: string | null): StudioRehearsalView | null;
  /** The spaces a version would be tried for now: another answer, and the last try tells of others than it should. */
  triedFor(pluginUuid: string): string;
  reset(sandbox: StudioSandboxRef): Promise<void>;
  /** The build that sandbox runs now; null while it runs none. */
  running(sandbox: StudioSandboxRef): string | null;
  instance(sandbox: StudioSandboxRef): string | null;
  /** Observe the draft's own page during a control check. A tester invocation cannot supply this receipt. */
  observePage(sandbox: StudioSandboxRef, capability: string, check: () => Promise<boolean>): Promise<{ visible: boolean; completed: boolean }>;
  /** Start the same plugin again on the same sandbox databases, without seeding any tables. Answers why the plugin does not start on them; throws where the sandbox went otherwise. */
  reopen(draft: SandboxDraftRef, signal?: AbortSignal): Promise<StudioSandboxProblem | null>;
  /** What it kept so far instead of sending it. */
  kept(sandbox: StudioSandboxRef, locale: string | null): readonly StudioSandboxKept[];
  /** The spaces the person may try the draft on a copy of, the one they were in last first. */
  spaces(draft: SandboxDraftRef): Promise<readonly StudioSpace[]>;
  /** The draft's build on a copy of one of them: the copy that stands, unless it is another one's or is to be made `again`. One stands at a time. */
  trySpace(draft: SandboxDraftRef, space: string, again: boolean, signal?: AbortSignal): Promise<StudioSpacePreview>;
  /** The draft's copy of that space goes, and not the one that took its place. */
  leaveSpace(buildUuid: string, space: string): Promise<void>;
  /** Every sandbox of a draft that is deleted. */
  clear(buildUuid: string): Promise<void>;
}

/** One step of QA's on a page: a control by its token from the last look. Typing replaces what the field holds. */
export interface StudioQaStep {
  readonly action: "click" | "type" | "press" | "scroll" | "drag";
  readonly node?: string;
  /** What is typed; with drag, the passage on the screen the mouse goes over or takes hold of. */
  readonly text?: string;
  readonly keys?: readonly string[];
  /** Which way it scrolls; down unless said. */
  readonly to?: "down" | "up";
  /** How far a drag goes. Without it, it goes over the passage. */
  readonly by?: { readonly right?: number; readonly down?: number };
}

/** What QA is told of one finding beside the verdicts: what a step ran into, or why it was not recorded. */
export interface StudioQaProblem { readonly requirement_id: string; readonly recorded: boolean; readonly problem: string }

/** The page as QA sees it, and what the sandbox kept so far instead of sending it. */
export interface StudioQaPage { readonly page: string; readonly kept?: readonly StudioSandboxKept[]; readonly problem?: string }
type QaPageCall = { readonly locale: string | null; readonly signal?: AbortSignal };
/** `language`: the interface language it is shown in from now on; the person's until one is named. */
type QaLookCall = QaPageCall & { readonly language?: string };

/** What use of a control changes on the page: words that come, on it or in what it says outside it, or words that go from it. */
export interface StudioQaChange { readonly words: string; readonly goes?: boolean }

/** The browser QA looks at a draft's page with (Host: apps/local-host/src/plugin-studio/qa-browser.ts). `address`: the running sandbox's preview. */
export interface StudioQaBrowserPort {
  look(sandbox: StudioSandboxRef, address: string, call: QaLookCall): Promise<string>;
  act(sandbox: StudioSandboxRef, address: string, step: StudioQaStep, call: QaPageCall): Promise<string>;
  /** Uses a control and waits for the change. `already`: it was so before, and nothing was touched. */
  check(sandbox: StudioSandboxRef, address: string, step: StudioQaStep, change: StudioQaChange, call: QaPageCall): Promise<"met" | "unmet" | "already">;
  /** Null where the page says no such words. */
  measure(sandbox: StudioSandboxRef, address: string, shows: string, call: QaPageCall): Promise<LayoutSample[] | null>;
  /** Gets the fixed browser this computer has none of. */
  download(signal?: AbortSignal): Promise<{ readonly name: string; readonly version: string }>;
  /** Where the person can watch QA's page of this draft; null while it has none open. */
  viewOf(buildUuid: string): string | null;
  /** Closes one conversation's page, or without one every page of the draft. */
  clear(sandbox: StudioSandboxRef): Promise<void>;
}

const rehearsalFinding = { type: "object", properties: {
  code: { enum: [...STUDIO_REHEARSAL_STOPS, ...STUDIO_REHEARSAL_DIFFERENCES, ...STUDIO_REHEARSAL_UNTOLD, ...STUDIO_REHEARSAL_NOTES] }, capability_id: { type: "string" }, table: { type: "string" }, to: { type: "string" }, fields: { type: "array", items: { type: "string" } },
  count: { type: "integer" }, at: { type: "array", items: { type: "integer" } }, kind: { type: "string" },
}, required: ["code"] } as const;
const idString = { type: "string", minLength: 1 } as const;
const draft = {
  type: "object",
  properties: {
    build_uuid: { type: "string" }, plugin_uuid: { type: "string" }, title: { type: "string" },
    created_at: { type: "string" }, updated_at: { type: "string" },
  },
  required: ["build_uuid", "plugin_uuid", "title", "created_at", "updated_at"],
} as const;
const listedDraft = {
  type: "object",
  properties: { ...draft.properties, kept: { type: "boolean" } },
  required: draft.required,
} as const;
const message = {
  type: "object", properties: { code: { type: "string" }, file: { type: "string" }, line: { type: "number" }, text: { type: "string" }, detail: { type: "string" } }, required: ["code", "text"],
} as const;
const warning = {
  anyOf: [message, {
    type: "object", properties: { ...message.properties, path: { type: "string" }, message: OWNED_TEXT_REF_SCHEMA }, required: ["code", "file", "path", "message"],
  }],
} as const;
const problem = { type: "object", properties: { code: { type: "string" }, text: { type: "string" }, text_key: { type: "string" }, stack: { type: "string" }, detail: { type: "string" },
  refused_by: { enum: ["plugin", "declaration", "beside"] }, fields: { type: "array", items: { type: "object", properties: { path: { type: "string" }, rule: { type: "string" } }, required: ["path", "rule"] } } }, required: ["code", "text"] } as const;
const kept = { type: "array", items: { type: "object", properties: { kind: { enum: ["send", "notice", "due"] }, plugin_uuid: { type: "string" }, capability_id: { type: "string" }, input: {}, title: { type: "string" }, body: { type: "string" }, entry_key: { type: "string" }, due_at: { type: "string" } }, required: ["kind", "plugin_uuid"] } } as const;
const imported = { type: "object", properties: { sheet: { type: "string" }, given: { type: "integer" }, kept: { type: "integer" } }, required: ["sheet", "given", "kept"] } as const;
const preview = {
  ok: { type: "boolean" }, problems: { type: "array", items: problem }, build_uuid: { type: "string" }, plugin_uuid: { type: "string" }, version: { type: "string" },
  instance_id: { type: "string" }, has_client: { type: "boolean" }, preview_url: { type: "string" }, client_url: { type: "string" },
  actions: { type: "array", items: { type: "object" } }, views: { type: "array", items: { type: "string" } },
} as const;
const placedSheets = { type: "array", items: { type: "object", properties: { sheet: { type: "string" }, given: { type: "integer" }, kept: { type: "integer" }, problem: { type: "string" }, left_out: { type: "string" } }, required: ["sheet", "given"] } } as const;
const qaPageOutput = { type: "object", properties: { page: { type: "string" }, kept, problem: { type: "string" } }, required: ["page"] } as const;
const settingsView = {
  type: "object",
  properties: { settings: { type: "object" }, updated_at: { type: ["string", "null"] }, effective: { type: "object" }, prompt: { type: "string" } },
  required: ["settings", "updated_at", "effective", "prompt"],
} as const;
const buildUuid = { type: "object", properties: { build_uuid: idString }, required: ["build_uuid"] } as const;
const okOutput = { type: "object", properties: { ok: { const: true } }, required: ["ok"] } as const;
const part = { kind: { enum: [...STUDIO_PART_KINDS] }, id: idString, of: idString } as const;
const partList = { type: "array", minItems: 1, items: { type: "object", properties: part, required: ["kind", "id"] } } as const;
const removedList = { type: "array", items: { type: "object", properties: { ...part, name: { type: "string" }, state: { enum: ["open", "asked", "agreed", "kept"] }, gone: { const: true } }, required: ["kind", "id", "name", "state"] } } as const;
const qaState = { type: "object", required: ["version", "look", "drawn", "requirements"], properties: { version: { type: ["string", "null"] }, previous: { type: "boolean" }, look: { type: ["string", "null"] }, drawn: { type: "array", items: { type: "string" } }, parts: { type: "array", items: { type: "object" } },
  moved: { type: "array", items: { type: "object", required: ["code", "text"], properties: { code: { type: "string" }, text: { type: "string" } } } }, removed: removedList, requirements: { type: "array", items: {
  type: "object", required: ["requirement_id", "statement", "expected", "via", "result"], properties: { requirement_id: idString, statement: { type: "string" }, expected: { type: "string" }, via: verificationRoute, where: { type: "string" }, keeps: { enum: [...STUDIO_KEEPS] }, uses: { type: "array", items: idString }, start: { type: "string" }, capability_id: idString, verification: { type: "object" },
    result: { enum: [...STUDIO_QA_RESULTS, null] }, evidence: { type: "string" }, stuck: { type: "integer" },
    person: { type: "object", required: ["result", "version"], properties: { result: { enum: [...STUDIO_PERSON_RESULTS] }, note: { type: "string" }, version: { type: "string" } } } } } } } } as const;

/** What the person is asked about, as their page shows it. */
export interface StudioRemovalsAsked {
  readonly parts: readonly (StudioRemoved & { readonly used_at: readonly StudioUsedAt[]; /** Null where that is not on record. */ readonly times: StudioTimes | null })[];
  readonly not_open: readonly string[];
  readonly unknown: readonly string[];
}
export interface StudioEarlier { readonly earlier: PluginEarlierKept | null; /** What still uses something that is gone. */ readonly follow: readonly StudioUsedAt[] }

const words = { type: "string", minLength: 1, pattern: "\\S" } as const;
/** What the assistant proposes; the Studio numbers the ways, pages and rules. */
const planContent = {
  title: { ...words, description: "What the plugin is called, short and in the person's words. It names the draft from then on. A new draft has only a placeholder for a name: give it one the first time you save." },
  steps: { type: "array", maxItems: 20, items: { type: "object", required: ["now", "then", "who"], properties: { now: words, then: words, who: { enum: ["person", "plugin"] } } } },
  options: { type: "array", maxItems: 4, items: { type: "object", required: ["title", "why"], properties: { title: words, why: words, sketch: { type: "string", minLength: 1, maxLength: 20000, description: "What this way looks like, as a static HTML fragment for a picture 176 pixels high that fills its width, from 200 to 420 pixels, with the person's own figures in it. Style it inline with var(--ink), var(--muted), var(--line), var(--paper) and var(--blue). No script runs and nothing is loaded from elsewhere." } } } },
  pages: { type: "array", maxItems: 20, items: { type: "object", required: ["title", "why"], properties: { title: words, why: words } } },
  rules: { type: "array", maxItems: 20, items: { type: "object", required: ["text", "choices"], properties: { text: words, choices: { type: "array", minItems: 1, maxItems: 6, uniqueItems: true, items: words } } } },
  uses: { type: "array", maxItems: 40, items: { type: "object", required: ["reason"], oneOf: [{ required: ["permission"] }, { required: ["capability_id"] }],
    properties: { permission: words, capability_id: words, reason: words, without: words } } },
} as const;
const planState = { type: "object", required: ["plan", "chosen", "choose_again"], properties: { plan: { type: ["object", "null"] }, chosen: { type: "object" }, choose_again: { type: "boolean" } } } as const;
const keptBuild = { type: "object", required: ["kept_id", "version", "created_at", "words", "own", "views", "actions"], properties: { kept_id: { type: "integer" }, version: { type: "string" }, created_at: { type: "string" },
  words: { type: ["string", "null"] }, own: { type: "boolean" }, views: { type: "array", items: { type: "string" } }, actions: { type: "array", items: { type: "string" } } } } as const;

const EVERY_CALLER: readonly ActionAudience[] = ["user", "agent", "workflow", "mcp"];
/** Deleting and Advanced Settings writes stay person-only until unified destructive confirmation lands (C-05). */
const PERSON_ONLY: readonly ActionAudience[] = ["user"];
const STARTERS: readonly ActionAudience[] = ["user", "workflow", "mcp"];
/** What only a round of the draft's own team does; which of them, the handler asks the Host. */
const TEAM: readonly ActionAudience[] = ["agent"];

/** A platform Agent's own check or materials, asked by the Agent Host in the person's space, where the Studio works. */
const inPersonalSpace = <Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> =>
  ({ ...definition, action: { ...definition.action!, scope: "home", space: "personal" } });

const define = <Output>(
  audiences = EVERY_CALLER,
  permissions: readonly string[] = [],
  options: Pick<ActionMetadata, "scheduling" | "execution" | "person_only"> = {},
) => <const Input extends Record<string, unknown>>(id: string, shape: ActionShape, title: string,
  description: string, input: Input, output: Record<string, unknown>): ActionDefinition<InferActionInput<Input>, Output> =>
  createActionDefinition<InferActionInput<Input>, Output>(id, shape, {
    title, description, scope: "home", space: "personal", audiences, permissions: [...permissions], subject_kinds: [],
    input_schema: input, output_schema: output, ...options,
  });

const STUDIO_READ = [PLUGIN_STUDIO_READ_PERMISSION] as const;
const STUDIO_WRITE = [PLUGIN_STUDIO_WRITE_PERMISSION] as const;
const STUDIO_RUN = [PLUGIN_STUDIO_RUN_PERMISSION] as const;
/** What is asked and told of the person's spaces is not in the work records: they outlast a copy, and the space. */
const ON_THEIR_COPY = { person_only: true } as const;

export const pluginStudioActions = {
  create: define<{ draft: StudioDraft }>(EVERY_CALLER, STUDIO_WRITE)("plugin_builder.drafts.create", "local_write", "Create a plugin draft",
    "Create a plugin draft in the person's own space outside any project. Assign its unique plugin ID at creation.",
    { type: "object", properties: { title: { type: "string", minLength: 1, pattern: "\\S" } }, required: ["title"] },
    { type: "object", properties: { draft }, required: ["draft"] }),
  list: withResultItems(define<{ drafts: (StudioDraft & { readonly kept?: true })[] }>(EVERY_CALLER, STUDIO_READ)("plugin_builder.drafts.list", "query", "List plugin drafts",
    "List the person's plugin drafts with the most recently changed first. kept is true when the draft's plugin is installed as a permanent plugin.",
    { type: "object", properties: {} }, { type: "object", properties: { drafts: { type: "array", items: listedDraft } }, required: ["drafts"] }), { list: "drafts", id: "build_uuid", title: "title" }),
  get: define<{ draft: StudioDraft; installed: { trial: boolean; content: string; current: boolean; stopped?: true; version: string | null; renewal: StudioRenewal | null; found: string | null; tables_waiting: number; tables_replacing: readonly string[]; tables_untaken: readonly string[] } | null }>(EVERY_CALLER, STUDIO_READ)("plugin_builder.drafts.get", "query", "Read a plugin draft",
    "Read the specified plugin draft by its draft ID, and whether its plugin is installed in the personal space, on trial or for good. content names what is installed. current: that is the latest build that worked. stopped: what is installed is switched on and does not start. version: the matching build, otherwise null. renewal: how the last try to put a better version in the place of the one on trial went. found: what is wrong with the latest build in the place of one that is kept for good, where that was tried on a copy, or that it did not start there and nobody knows why (start-untold in `replaces` of plugin_builder.sandbox.test); otherwise null. tables_waiting: how many tables the person handed over are not in it yet. tables_replacing: the files they handed over again while the one before is still in it; only they swap those. tables_untaken: the files with a table that never went in, as the latest build, which is the installed one, has no action by the name it was to be taken with.", buildUuid,
    { type: "object", properties: { draft, installed: { type: ["object", "null"], properties: { trial: { type: "boolean" }, content: { type: "string" }, current: { type: "boolean" }, stopped: { const: true }, version: { type: ["string", "null"] }, renewal: { type: ["object", "null"], properties: { state: { enum: ["renewing", "asks_more", "kept"] }, reason: { type: "string" }, lost: { type: "boolean" } }, required: ["state"] }, found: { type: ["string", "null"] }, tables_waiting: { type: "integer" }, tables_replacing: { type: "array", items: { type: "string" } }, tables_untaken: { type: "array", items: { type: "string" } } }, required: ["trial", "content", "current", "version", "renewal", "found", "tables_waiting", "tables_replacing", "tables_untaken"] } }, required: ["draft", "installed"] }),
  delete: define<{ removed: boolean }>(PERSON_ONLY, STUDIO_WRITE)("plugin_builder.drafts.delete", "destructive", "Delete a plugin draft",
    "Permanently delete one of the person's plugin drafts. Return removed: false if it no longer exists.",
    buildUuid, { type: "object", properties: { removed: { type: "boolean" } }, required: ["removed"] }),
  build: define<StudioBuildResult<StudioBuildMessage>>(EVERY_CALLER, STUDIO_WRITE, { scheduling: "concurrent" })("plugin_builder.build", "local_write", "Build a plugin draft",
    "Bundle the draft with esbuild into its adjacent build directory, check its interface text and return the build's version, outputs, errors and notices. Never execute scripts declared by the draft.",
    buildUuid, { type: "object", properties: {
      ok: { type: "boolean" }, version: { type: "string" }, outputs: { type: "array", items: { type: "string" } },
      errors: { type: "array", items: message }, warnings: { type: "array", items: warning },
    }, required: ["ok", "version", "outputs", "errors", "warnings"] }),
  package: define<{ bundle: unknown; build_ok: boolean; qa: StudioQaState }>(EVERY_CALLER, STUDIO_READ)("plugin_builder.package", "query", "Package a plugin draft",
    "Package the latest build that worked as a standard installer under the draft's own plugin ID. Hand it to the installation sheet for the person's decision. If none worked yet, still package one with errors and clearly mark it. Packaging does not install or activate it.",
    buildUuid, { type: "object", properties: { bundle: { type: "object" }, build_ok: { type: "boolean" }, qa: qaState }, required: ["bundle", "build_ok", "qa"] }),
  settingsGet: define<StudioSettingsView>(EVERY_CALLER, STUDIO_READ)("plugin_builder.settings.get", "query", "View advanced studio settings",
    "Read the person's advanced studio settings, the development standards effective for a role and instruction sections supplied to the creation assistant.",
    { type: "object", properties: { role_id: { type: "string" } } }, settingsView),
  settingsSave: define<StudioSettingsView>(PERSON_ONLY, STUDIO_WRITE)("plugin_builder.settings.save", "local_write", "Save advanced studio settings",
    "Replace the person's advanced studio settings, including toggles, levels, revised standards and additional rules. They guide the assistant from the next turn and never block a build or installation.",
    { type: "object", properties: { settings: { type: "object" } }, required: ["settings"] }, settingsView),
  settingsReset: define<StudioSettingsView>(PERSON_ONLY, STUDIO_WRITE)("plugin_builder.settings.reset", "local_write", "Restore the default development standards",
    "Reset the person's advanced studio settings to the built-in development standards.", { type: "object", properties: {} }, settingsView),
  sessionSend: define<{ session_id: string; run_id: string }>(STARTERS, STUDIO_RUN, { scheduling: "concurrent", execution: { cost: "metered" } })("plugin_builder.session.send", "local_write", "Send to the creation assistant",
    "Start a turn with the person's message for this draft. The first turn creates the conversation. The creation assistant writes code only in this draft's folder and checks it in an isolated sandbox.",
    { type: "object", properties: { build_uuid: idString, text: { type: "string", minLength: 1, pattern: "\\S" }, attachments: { type: "array", maxItems: 20, items: MATERIAL_REF_SCHEMA }, request_id: { ...idString, description: "Optional name of this message. It comes back as the id of the turn's original input, so a caller that lost the answer can see whether the message arrived." } }, required: ["build_uuid", "text"] },
    { type: "object", properties: { session_id: { type: "string" }, run_id: { type: "string" } }, required: ["session_id", "run_id"] }),
  attach: define<{ attachment: ConversationAttachment; sheets?: { name: string; rows: number }[] }>(PERSON_ONLY, STUDIO_WRITE, { scheduling: "concurrent" })("plugin_builder.files.attach", "local_write", "Attach a file to a draft",
    "Attach a file, image, or sketch to this draft for use in the conversation. For spreadsheets, also return each sheet’s name and row count. Attachments stay scoped to this draft.",
    { type: "object", properties: { build_uuid: idString, file_name: idString, data_base64: idString }, required: ["build_uuid", "file_name", "data_base64"] },
    { type: "object", required: ["attachment"], properties: { attachment: { type: "object" }, sheets: { type: "array", items: { type: "object", required: ["name", "rows"], properties: { name: { type: "string" }, rows: { type: "integer" } } } } } }),
  sessionContinue: define<{ session_id: string; run_id: string | null }>(STARTERS, STUDIO_RUN, { scheduling: "concurrent", execution: { cost: "metered" } })("plugin_builder.session.continue", "local_write", "Resume a plugin draft",
    "Take up this draft's work again after Molis Work was closed or interrupted: cleanly interrupted turns are closed, what its team had waiting goes on, and a turn that was cut off starts from where it stopped. Until this or a message, nothing of a draft runs by itself.",
    buildUuid, { type: "object", properties: { session_id: { type: "string" }, run_id: { type: ["string", "null"] } }, required: ["session_id", "run_id"] }),
  sessionMaterials: inPersonalSpace(defineRoundMaterialsAction("plugin_builder.session.materials", [])),
  sessionGet: define<{ session: AgentSessionView | null; waits: AgentCollaborationSessionView | null; resting: boolean; stopped: boolean }>(EVERY_CALLER, STUDIO_READ)("plugin_builder.session.get", "query", "View the creation conversation",
    "Read the draft's conversation with the creation assistant: its turns, the latest one whole with its progress and questions, and in `waits` what it waits for between turns and what its team asks. Return null for both if no conversation has started. `resting`: Molis Work was closed while something of it waited, and it goes on only once the person does. `stopped`: the person stopped it between two of its turns, and nothing was said since.",
    buildUuid, { type: "object", properties: { session: { type: ["object", "null"] }, waits: { type: ["object", "null"] }, resting: { type: "boolean" }, stopped: { type: "boolean" } }, required: ["session", "waits", "resting", "stopped"] }),
  sessionRound: define<{ round: AgentRunView }>(EVERY_CALLER, STUDIO_READ)("plugin_builder.session.round", "query", "View one turn of the creation conversation",
    "Read one turn of the draft's conversation whole, by its run_id from the conversation: what was said, done and asked in it.",
    { type: "object", properties: { build_uuid: idString, run_id: idString }, required: ["build_uuid", "run_id"] }, { type: "object", properties: { round: { type: "object" } }, required: ["round"] }),
  sessionControl: define<{ ok: true }>(STARTERS, STUDIO_RUN)("plugin_builder.session.control", "local_write", "Control the creation assistant's turn",
    "Pause, resume, stop or cancel the current or interrupted turn, or switch to another configured model for subsequent work. The person's own stop takes the members at work along. stop-waiting stops the members the conversation waits for between turns, so it does not go on by itself. Only the person may answer a pending question; subagent_id names the member that asks it. take-up goes on with an answer that was kept while Molis Work was closed.",
    { type: "object", properties: { build_uuid: idString, run_id: idString, control: { type: "object", properties: {
      kind: { enum: ["pause", "resume", "stop", "cancel", "stop-waiting", "switch-model", "answer", "take-up"] }, provider_id: idString, model_id: idString,
      pending_id: idString, subagent_id: idString, pending_revision: { type: "integer" }, text: { type: "string" }, answers: { type: "array" },
    }, required: ["kind"] } }, required: ["build_uuid", "run_id", "control"] }, okOutput),
  requirementsSave: define<StudioQaState & { not_saved?: string[] }>(TEAM, STUDIO_WRITE)("plugin_builder.requirements.save", "local_write", "Save the requirement list",
    "Replace the draft's list of what the plugin must do, each with the way you settled to meet it: where it is done, what it uses, where that is kept and what has to be there first. If something in it cannot come true as it is written, nothing is saved and not_saved says what to put right. Only the creation assistant can save it: the first list in any of its turns, and what the person is to get (statement, expected, via) only in a turn that began with a message. The way and the parts are the team's own: any turn can put them right, with all the rest as it stands and in the same order. An entry met in another way has to be checked again. Saving the list sets what this conversation works towards.",
    { type: "object", properties: { build_uuid: idString, title: planContent.title, requirements: { type: "array", minItems: 1, items: { type: "object", properties: {
      statement: { type: "string", minLength: 1, pattern: "\\S" }, expected: { type: "string", minLength: 1, pattern: "\\S" }, via: verificationRoute,
      where: { ...words, description: "Where it is done: the page and the control on it, or who asks for it, such as the Assistant." },
      keeps: { enum: [...STUDIO_KEEPS], description: "Where what it is about is kept: plugin for the plugin's own data, elsewhere for what one of uses keeps, nothing where nothing has to be there later." },
      uses: { type: "array", maxItems: 20, uniqueItems: true, items: idString, description: "The actions of the platform and of other plugins it takes, by the capability_id that plugin_builder.capabilities.find gives, each of which its Manifest names in requires. What only a check reads does not belong here: whoever tests the draft can read what those plugins and that part of the platform keep. Left out when it takes none." },
      start: { ...words, description: "What has to be there before it can be tried: the entries, and in which plugin. Left out when it starts from nothing." },
      capability_id: { ...idString, description: "The draft's own action it is about, by the name you settle for it. For saved and page_saved the command that writes, for refused the action that turns the input down, for table the final query." } }, required: ["statement", "expected", "via", "where", "keeps"] } },
      parts: { type: "array", minItems: 1, maxItems: 8, items: { type: "object", properties: { who: { ...words, description: "lead for you, or a member's role id." }, files: { type: "array", minItems: 1, maxItems: 60, items: words } }, required: ["who", "files"] },
        description: "Who writes which files, the language files in locales/ included, when you hand parts out. Left out, it stays as it is, and without any you write everything yourself." },
      look: { type: ["string", "null"], minLength: 1, pattern: "\\S", description: "Only when the person asked for a look of the plugin's own, in words, with a picture or by drawing: what they asked for, in their words. Left out, it stays as it is; null goes back to the workbench's component board. Without one every control, list and table on its pages is a part of the board." } }, required: ["build_uuid", "requirements"] },
    { ...qaState, properties: { ...qaState.properties, not_saved: { type: "array", items: { type: "string" } } } }),
  requirementsGet: define<StudioQaState>(EVERY_CALLER, STUDIO_READ)("plugin_builder.requirements.get", "query", "Read the requirement list",
    "Read what the draft must do and what QA recorded for each requirement on the latest build. For the person, previous means the last working build is shown after a failed edit. A null result means nobody has checked it on that build. `stuck`: in so many checks since the person last wrote it did not pass, so it is theirs to settle: nobody of the team changes or checks anything more for it. `drawn` names what the pages of that build draw themselves though the person asked for no look of its own and the component board has a part for it. `moved`, once the plugin is installed, names what that build gets wrong with the tables the installed version keeps the person's data in. The work is not done while there is any of either.", buildUuid, qaState),
  planSave: define<StudioPlanState & { not_offered?: string[] }>(TEAM, STUDIO_WRITE)("plugin_builder.plan.save", "local_write", "Save the plan",
    "Replace the draft's plan: what the person does by hand now and whose each step is afterwards, up to four ways to have it done, its pages, its rules and what it would use of the platform and of other plugins, each with a reason in the person's words. In a rule, put the part that can be another way in braces and list what it can be, your own pick first. An entry kept word for word keeps its id and what the person picked; a reworded one is another entry. Never write what the person chose. If uses names something nobody offers, nothing is saved and not_offered lists it: look it up with plugin_builder.capabilities.find or leave it out. Only the creation assistant can save it, in a turn that began with a message.",
    { type: "object", properties: { build_uuid: idString, ...planContent }, required: ["build_uuid", "steps", "options", "pages", "rules", "uses"] }, { ...planState, properties: { ...planState.properties, not_offered: { type: "array", items: { type: "string" } } } }),
  planGet: define<StudioPlanState>(EVERY_CALLER, STUDIO_READ)("plugin_builder.plan.get", "query", "Read the plan",
    "Read what the creation assistant proposed for the draft and what the person picked of it. choose_again: the way they had picked now says something else, so nothing is picked until they pick again.", buildUuid, planState),
  planChoose: define<StudioPlanState>(PERSON_ONLY, STUDIO_WRITE)("plugin_builder.plan.choose", "local_write", "Apply choices from the plan",
    "Record what the person picked: a way, the pages to leave for later and another word for a rule. Replaces what they had picked. Only what the plan offers now can be picked.",
    { type: "object", properties: { build_uuid: idString, option: idString, later: { type: "array", uniqueItems: true, items: idString }, rules: { type: "object", additionalProperties: { type: "string" } } }, required: ["build_uuid"] }, planState),
  capabilitiesFind: define<{ providers?: { provider_id: string; provider: string; actions: number }[]; actions?: Partial<StudioCapability>[] }>(TEAM, STUDIO_READ)("plugin_builder.capabilities.find", "query", "Look up what a plugin can use",
    "Look up the actions the platform and the plugins of this computer offer, which the finished plugin could call. elsewhere: its plugin is here and the person's space has not taken it up, which it would with yours. untried: it cannot be tried in the sandbox, so only the person can try what takes it. With nothing else, list who offers actions. With provider_id, list that one's actions. With capability_ids, return those actions with their input schemas. Reading here never runs one. The plugin names those it calls in requires, and the draft calls them in its sandbox as well, but for the untried ones.",
    { type: "object", properties: { build_uuid: idString, provider_id: idString, capability_ids: { type: "array", minItems: 1, maxItems: 20, items: idString } }, required: ["build_uuid"] },
    { type: "object", properties: { providers: { type: "array", items: { type: "object" } }, actions: { type: "array", items: { type: "object" } } } }),
  usesRead: define<StudioUses>(EVERY_CALLER, STUDIO_READ)("plugin_builder.uses.read", "query", "See what a draft uses",
    "List what the plugin uses of the platform and of other plugins, with why, whether the person is asked for it on installing and whether it is offered now. It comes from the plan until there is a build, then from the package, and from the installed copy once there is one. With a build, made says what it is: its pages and what it does, by the names the person sees, and offers where it can be used.", buildUuid,
    { type: "object", required: ["from", "uses"], properties: { from: { enum: ["plan", "package", "installed"] }, uses: { type: "array", items: { type: "object", required: ["kind", "id", "asked", "state", "available"], properties: {
      kind: { enum: ["permission", "action"] }, id: { type: "string" }, title: { type: "string" }, provider: { type: "string" }, reason: { type: "string" }, without: { type: "string" },
      asked: { type: "boolean" }, state: { enum: ["planned", "written", "added", "on", "off"] }, available: { type: "boolean" }, settings: { type: "string" }, joins: { const: true }, needed: { const: true } } } },
      made: { type: "object", required: ["pages", "does"], properties: { pages: { type: "array", items: { type: "string" } }, does: { type: "array", items: { type: "string" } } } },
      offers: { type: "array", items: { type: "object", required: ["at", "names"], properties: { at: { enum: ["assistant", "file", "words", "workflow", "reminder", "search", "plugin"] }, names: { type: "array", items: { type: "string" } } } } } } }),
  buildsList: define<{ builds: StudioKeptBuild[] }>(EVERY_CALLER, STUDIO_READ)("plugin_builder.builds.list", "query", "List a draft's builds",
    "List the draft's builds that worked, the latest first: when each was made, what the person had said, whether it was made for them alone (own) and which views and actions it has.", buildUuid,
    { type: "object", properties: { builds: { type: "array", items: keptBuild } }, required: ["builds"] }),
  buildsRestore: define<StudioBuildResult<StudioBuildMessage>>(PERSON_ONLY, STUDIO_WRITE, { scheduling: "concurrent" })("plugin_builder.builds.restore", "local_write", "Restore an earlier build",
    "Stop whatever the draft's team is doing, put the source of an earlier build back as the draft's own and build it. What the person has entered in an installed copy stays as it is.",
    { type: "object", properties: { build_uuid: idString, version: idString }, required: ["build_uuid", "version"] }, { type: "object", properties: {
      ok: { type: "boolean" }, version: { type: "string" }, outputs: { type: "array", items: { type: "string" } }, errors: { type: "array", items: message }, warnings: { type: "array", items: warning },
    }, required: ["ok", "version", "outputs", "errors", "warnings"] }),
  filesRead: define<{ files: StudioDraftFile[]; text?: string }>(EVERY_CALLER, STUDIO_READ)("plugin_builder.files.read", "query", "Read a draft's source",
    "List the files of the draft's source, or with path also return the text of one of them.",
    { type: "object", properties: { build_uuid: idString, path: idString }, required: ["build_uuid"] },
    { type: "object", properties: { files: { type: "array", items: { type: "object", required: ["path", "bytes"], properties: { path: { type: "string" }, bytes: { type: "integer" } } } }, text: { type: "string" } }, required: ["files"] }),
  typesFind: define<{ declarations: StudioDeclaration[]; unknown: string[]; mentioned?: string[]; found?: StudioDeclarationName[] }>(TEAM, STUDIO_READ)("plugin_builder.types.find", "query", "Look up the SDK's types",
    "Read what the two packages a draft may import really export. With names, return each one's exact TypeScript declaration with its comments and the path to import it from, followed by those of the types it mentions; the ones there was no room for are named in mentioned. With words, list the exported names that have one of them in the name or in what it is said to be for.",
    { type: "object", properties: { build_uuid: idString, names: { type: "array", maxItems: 12, items: idString }, words: { type: "array", maxItems: 6, items: idString } }, required: ["build_uuid"] },
    { type: "object", properties: { declarations: { type: "array", items: { type: "object", required: ["name", "from", "text"], properties: { name: { type: "string" }, from: { type: "string" }, text: { type: "string" } } } }, unknown: { type: "array", items: { type: "string" } }, mentioned: { type: "array", items: { type: "string" } }, found: { type: "array", items: { type: "object", required: ["name", "from"], properties: { name: { type: "string" }, from: { type: "string" }, about: { type: "string" } } } } }, required: ["declarations", "unknown"] }),
  filesGiven: define<{ files: StudioGivenFile[]; text?: string; sheets?: { name: string; rows: number }[] }>(TEAM, STUDIO_READ)("plugin_builder.files.given", "query", "Read files attached to a draft",
    "List the files the person gave this draft, in whichever turn, or with file also return the text of one of them and, for a table, its sheets and how many rows each has. A picture is listed and shown only in the turn it came with.",
    { type: "object", properties: { build_uuid: idString, file: { ...idString, description: "A file's name, as listed." } }, required: ["build_uuid"] },
    { type: "object", properties: { files: { type: "array", items: { type: "object", required: ["name", "kind"], properties: { name: { type: "string" }, kind: { enum: ["image", "document"] } } } }, text: { type: "string" }, sheets: { type: "array", items: { type: "object", required: ["name", "rows"], properties: { name: { type: "string" }, rows: { type: "integer" } } } } }, required: ["files"] }),
  qaPerson: define<StudioQaState>(PERSON_ONLY, STUDIO_WRITE)("plugin_builder.qa.person", "local_write", "Record what the person saw",
    "Record what the person saw on the trial they opened, with its installed content and matching build version. This never counts as QA verification.",
    { type: "object", properties: { build_uuid: idString, version: idString, content: idString, requirement_id: idString, result: { enum: [...STUDIO_PERSON_RESULTS] }, note: words }, required: ["build_uuid", "version", "content", "requirement_id", "result"] }, qaState),
  qaRecord: define<StudioQaState & { problems?: StudioQaProblem[] }>(TEAM, [...STUDIO_WRITE, ...STUDIO_RUN], { scheduling: "concurrent" })("plugin_builder.qa.record", "local_write", "Record what QA found",
    "Verify on the latest build in your started sandbox. For a pass supply run, the steps to execute now. The host runs them and decides from actual results. End API tests with an invoke and checks on its output. Only a requirement checked by refused takes a call that is turned down for a pass: give refused, the error code, in place of checks. Anywhere else such a call has failed. For a page, use click, type, press, drag or scroll with shows, the words that come, or hides, the words that go. Where the page answers as a field is filled, a total that follows or a list that narrows, typing is that step, and what you type yourself is no answer. For page_saved, name the write capability_id on that step. For persistence, reopen then read: what the read expects must not hold before the write already, and for refused it must. Never substitute startup or notes. Use failed or unverifiable with evidence for observed problems or unavailable conditions. `problems` tells, requirement by requirement, what a step ran into (`recorded` true: the verdict stands), or why the finding was not recorded (`recorded` false): put that right and send it again. The other findings of the call are not held up by it. A requirement with `stuck` is the person's to settle: check it no more.",
    { type: "object", properties: { build_uuid: idString, version: idString, findings: { type: "array", minItems: 1, items: { type: "object", properties: {
      requirement_id: idString, result: { enum: [...STUDIO_QA_RESULTS] }, evidence: { type: "string", minLength: 1, pattern: "\\S" }, run: exercise }, required: ["requirement_id", "result", "evidence"] } } },
    required: ["build_uuid", "version", "findings"] }, { ...qaState, properties: { ...qaState.properties, problems: { type: "array", items: { type: "object", properties: { requirement_id: { type: "string" }, recorded: { type: "boolean" }, problem: { type: "string" } }, required: ["requirement_id", "recorded", "problem"] } } } }),
  qaLook: define<StudioQaPage>(TEAM, STUDIO_RUN, { scheduling: "concurrent" })("plugin_builder.qa.browser.look", "query", "Look at the sandbox page",
    "Open the draft's latest build in QA's own browser, in the caller's sandbox, and return the text and controls on its screen with a token for each control; what is above or below comes with a scroll. It returns no picture, so how something looks cannot be judged from it. `kept` lists what the draft would have sent or told the person; nothing goes out. `problem`: there is no page, and why. Look once more before you count on that; a page that does not open is a failure of the draft, not something that cannot be checked. `language` (`en`, `zh` or `ja`) shows the page to a person who reads that language, and it stays so until a look names another; unsaid at first, it is the person's own.",
    { type: "object", properties: { build_uuid: idString, language: idString }, required: ["build_uuid"] }, qaPageOutput),
  qaAct: define<StudioQaPage>(TEAM, STUDIO_RUN, { scheduling: "concurrent" })("plugin_builder.qa.browser.act", "local_write", "Use the sandbox page",
    "Click a control, type into a field (replacing what it holds), press keys, scroll most of a screen (`to`) or drag with the mouse on the draft's sandbox page, then return the page as it is afterwards. Take node from the last look: every look and step gives new tokens. drag with `node` and `by` moves a control. With `text` it goes over that passage, as a person selects a sentence, or with `by` as well takes hold of it there and moves it. Only sandbox data changes.",
    { type: "object", properties: { build_uuid: idString, action: { enum: ["click", "type", "press", "scroll", "drag"] }, ...gesture, text: { type: "string", description: "What type writes (a day as 2026-11-10, a time as 14:30), or the passage drag goes over or takes hold of." } }, required: ["build_uuid", "action"] },
    qaPageOutput),
  qaWatch: define<{ view_url: string | null }>(PERSON_ONLY, STUDIO_READ)("plugin_builder.qa.watch", "query", "Watch QA at work",
    "Give the address the person can watch QA's page of this draft at while QA uses it, or null while QA has none open. The picture is for the person alone: no model is given it and it is not kept.",
    buildUuid, { type: "object", properties: { view_url: { type: ["string", "null"] } }, required: ["view_url"] }),
  qaBrowserDownload: define<{ name: string; version: string }>(PERSON_ONLY, STUDIO_RUN, { scheduling: "concurrent" })("plugin_builder.qa.browser.download", "local_write", "Download a browser for checking pages",
    "When this computer has no Chrome or Edge, download one fixed version from its publisher, verify its checksum and keep it for checking draft pages.",
    { type: "object", properties: {} }, { type: "object", properties: { name: { type: "string" }, version: { type: "string" } }, required: ["name", "version"] }),
  open: define<{ draft: StudioDraft }>(PERSON_ONLY, STUDIO_WRITE)("plugin_builder.drafts.open", "local_write", "Change a plugin the person made",
    "Get the draft of a plugin the person made here and has installed. Where that draft was deleted, begin one for the same plugin, with the package it runs from laid beside the new source to be read.",
    { type: "object", properties: { plugin_uuid: idString }, required: ["plugin_uuid"] }, { type: "object", properties: { draft }, required: ["draft"] }),
  removalsAsk: define<{ removed: readonly StudioRemoved[] }>(TEAM, STUDIO_WRITE)("plugin_builder.removals.ask", "local_write", "Ask the person whether something may go",
    "Ask the person whether something the installed version has may go in this draft: an action, a page, a kind of object, a block of the home page, a toolbar button, or a field an action takes (input) or answers (output). Name each by its kind and its own declared id, a field as `name`, or within another as `list.name`, and with the action in `of`. What they wanted to keep is asked about again only once they have said that they changed their mind. Ask as soon as you know it will go, once for all of it, also when they said themselves that they do not want it any more: the page shows them who uses it and how often. Then go on with what does not depend on the answer, or end your turn. Only they answer, and until they have, the work is not done. What they want to keep (`kept`) stays in the plugin.",
    { type: "object", properties: { build_uuid: idString, parts: partList }, required: ["build_uuid", "parts"] }, { type: "object", properties: { removed: removedList }, required: ["removed"] }),
  removalsGet: define<StudioRemovalsAsked>(PERSON_ONLY, STUDIO_READ, ON_THEIR_COPY)("plugin_builder.removals.get", "query", "See who uses what may go",
    "Read what the person was asked about removing from their plugin, with who uses it in their spaces and how often it was used. Only their own page may ask for it.", buildUuid,
    { type: "object", required: ["parts", "not_open", "unknown"], properties: { parts: { type: "array", items: { type: "object", required: ["kind", "id", "name", "state", "used_at", "times"], properties: { ...removedList.items.properties, used_at: { type: "array", items: { type: "object" } }, times: { type: ["object", "null"] } } } },
      not_open: { type: "array", items: { type: "string" } }, unknown: { type: "array", items: { type: "string" } } } }),
  removalsDecide: define<{ ok: true }>(PERSON_ONLY, STUDIO_WRITE)("plugin_builder.removals.decide", "local_write", "Let something go, or keep it",
    "Record the person's answer to what they were asked about removing from their plugin.",
    { type: "object", properties: { build_uuid: idString, parts: partList, agree: { type: "boolean" } }, required: ["build_uuid", "parts", "agree"] }, okOutput),
  updateTold: define<{ told: StudioRehearsalView | null; said: readonly string[] }>(PERSON_ONLY, STUDIO_RUN, { ...ON_THEIR_COPY, scheduling: "concurrent" })("plugin_builder.update.told", "local_write", "See how an update does with the person's data",
    "What became of what the person keeps as the draft's latest working build took the installed version's place on copies of it, space by space, with what the entries say. Tried now where it was not yet. Null where there is nothing to replace. said: what the person asked for since the installed version, the latest first. Only the person's own page may ask for it.",
    buildUuid, { type: "object", properties: { told: { type: ["object", "null"] }, said: { type: "array", items: { type: "string" } } }, required: ["told", "said"] }),
  earlierGet: define<StudioEarlier>(PERSON_ONLY, STUDIO_READ, ON_THEIR_COPY)("plugin_builder.earlier.get", "query", "See what the last update left",
    "What is kept of the version before the installed one, whether the person's data came along in each space, and which of their places still use something the installed version does not have. Only their own page may ask for it.",
    buildUuid, { type: "object", properties: { earlier: { type: ["object", "null"] }, follow: { type: "array", items: { type: "object" } } }, required: ["earlier", "follow"] }),
  qaCheck: inPersonalSpace(defineGoalCheckAction("plugin_builder.qa.check", [])),
  sandboxTest: define<StudioSandboxReport>(EVERY_CALLER, STUDIO_RUN, { scheduling: "concurrent" })("plugin_builder.sandbox.test", "local_write", "Test a build in the sandbox",
    "Clear the caller's isolated sandbox of this draft, install its latest build there and start it. Return startup status, registered actions and views and full errors, each with a `stack` that names the draft's own files and lines. `beside` lists what this draft works with and runs next to it, each with its actions: the plugins, and under a `system.` name what the platform does here of its own, which is work items and documents. `absent` lists actions the draft would call that nothing here offers. `without` names plugins to leave out, by plugin_uuid: how the draft does for a person who has not got them. Every database starts empty but for the tables the person gave this draft (`placed`; `left_out`: this build has no actions for that one, so it was not put in), and none of the person's other data is reached. `replaces`, when the person already has another version of this plugin: what becomes of what they keep if this build takes its place, tried on copies of it, one for each space. You are told codes, places and declared names, never what is in it. `ok` false: it cannot go in, and the work is not done; mend the findings start-failed, rows-left (rows of `table` that did not come to `to`; `at` counts by id, `fields` are empty in all of them), row-came-back (a deleted row of a declared step is copied again at a start) and restart-changed. entry-came-back is the same of rows you copy without a step in `moved`: declare it. import-forgotten: `capability_id`, the progress action of a table the person put in, answers for fewer rows than the installed version does, so they would go in a second time: read the record of the rows that were taken where it is, or bring it along. import-untold: `capability_id` takes such a table and nothing answers how far it came: keep the name of its progress action, or put the table in again with the new one. `alike` false: something is other than it was (`at` counts in the installed version's answer), or could not be found out (read-not-compared, installed-does-not-start and the like). A read that asks a model, or wants another plugin, a service or this computer, is always read-not-compared, as no copy has these: there is nothing to mend in that, and the person looks for themselves. start-untold: this build did not start on a copy with what they keep in it. That may be for want of something no copy has, or because it cannot read what is there, and nobody knows which. Find out before you say it is done. This action starts on an empty database, so entries like theirs have to go in first (plugin_builder.sandbox.invoke) and the plugin has to start once more on them: {\"kind\":\"reopen\"} in a run of plugin_builder.qa.record does that. If it does not start, mend it. Mend what the person did not ask for, and tell them of the rest; no-way-back means they could not go back to the version they have. `held_back` marks a space where the plugin does not run while the person is only trying it, and the problem found in one: it is in neither `ok` nor `alike` and keeps nothing from going in now, but this build meets what is kept there as soon as they keep the plugin. Mend it all the same; start-failed there means it would not start.",
    { type: "object", properties: { build_uuid: idString, without: { type: "array", maxItems: 20, uniqueItems: true, items: idString } }, required: ["build_uuid"] }, { type: "object", properties: {
      ok: { type: "boolean" }, version: { type: "string" }, problems: { type: "array", items: problem }, actions: { type: "array", items: { type: "object" } }, views: { type: "array", items: { type: "string" } },
      beside: { type: "array", items: { type: "object", properties: { plugin_uuid: { type: "string" }, name: { type: "string" }, ok: { type: "boolean" }, actions: { type: "array", items: { type: "string" } }, problem }, required: ["plugin_uuid", "name", "ok", "actions"] } },
      absent: { type: "array", items: { type: "string" } },
      replaces: { type: "object", properties: { ok: { type: "boolean" }, alike: { type: "boolean" }, problems: { type: "array", items: { ...problem, properties: { ...problem.properties, held_back: { const: true } } } }, spaces: { type: "array", items: { type: "object", properties: { place: { type: "integer" }, held_back: { const: true }, started_ms: { type: "integer" }, findings: { type: "array", items: rehearsalFinding } }, required: ["place", "findings"] } } }, required: ["ok", "alike", "problems", "spaces"] },
      placed: placedSheets,
    }, required: ["ok", "problems", "actions", "views"] }),
  tablesPlace: define<StudioSandboxPlaced & { also?: readonly StudioImported[]; left_out?: readonly { readonly sheet: string; readonly reason: string }[]; bring_back?: readonly string[] }>(TEAM, STUDIO_RUN, { scheduling: "concurrent" })("plugin_builder.tables.place", "local_write", "Import a table into the trial environment",
    "Put a sheet of a file the person gave into the draft's latest build, in the caller's sandbox, and remember it: from then on every sandbox of this draft starts with it, and the installed plugin gets it too. The platform reads the sheet and hands its rows, title row included, to the plugin's own actions; never copy figures yourself. `take` is an action that accepts { import_id, rows: [{ row, cells }] }, a cell being null or { kind: text|number|date|boolean|error, text }, dates as YYYY-MM-DD, YYYY-MM-DD HH:MM (with :SS when non-zero), or HH:MM(:SS) for time-only cells; it keeps each row under import_id and row, so that a row handed over twice is kept once (write each batch in one multi-row SQL INSERT inside db.transaction rather than one tx.run per row so large sheets stay fast). `progress` is a query that accepts { import_id } and answers { next_row, kept }: the first row not taken yet, and how many entries it keeps of this import. `remove` is an action that accepts { import_id } and takes this import out again: its entries, what was made of them, and what is remembered of its rows. What is remembered of them is the person's data like the entries: every later build goes by the same record, or the rows go in a second time. Keep the name of `take` from build to build: by another name the table counts as another one, and the person is asked before it takes the place of what is in. A file handed over again under the same name takes the place of the one before: put one of its sheets in the same way, and those of its other sheets that were in before and changed go in with it (`also`); one that could not is in `left_out` with the reason, and stays as it was until you put it in by itself. `bring_back` names actions the latest build dropped while the installed plugin still holds rows that went in under them: the person cannot swap the table before that is taken out, so put the two back beside the new ones, unless a `progress` of the build answers for those rows. instead_of names another sheet of this file that was put in by mistake: this one takes its place. Returns how many rows were given and how many entries were kept; compare them with the sheet. `problem`: it did not go in and nothing of it is remembered, with the reason: mend that and put it in again.",
    { type: "object", properties: { build_uuid: idString, file: { ...idString, description: "The file's name, as plugin_builder.files.given lists it." }, sheet: idString, take: idString, progress: idString, remove: idString, instead_of: idString }, required: ["build_uuid", "file", "take", "progress", "remove"] }, { ...imported, required: ["sheet", "given"], properties: { ...imported.properties, problem: { type: "string" }, also: { type: "array", items: imported }, left_out: { type: "array", items: { type: "object", properties: { sheet: { type: "string" }, reason: { type: "string" } }, required: ["sheet", "reason"] } }, bring_back: { type: "array", items: { type: "string" } } } }),
  tablesMove: define<{ sheets: StudioImported[]; left_in?: string[] }>(PERSON_ONLY, STUDIO_RUN, { scheduling: "concurrent" })("plugin_builder.tables.move", "local_write", "Import draft tables into the installed plugin",
    "Import the spreadsheets attached to this draft into its installed plugin, matching the sandbox mapping. Re-running resumes from where it stopped without duplicating records. A file that replaces one already imported is skipped unless `replace` names it, in which case records from the earlier file (including later edits) are removed first. `left_in`: sheets no longer in the newer file whose rows the installed version cannot remove, so they remain untouched.",
    { type: "object", properties: { build_uuid: idString, replace: { type: "array", items: { type: "string" } } }, required: ["build_uuid"] }, { type: "object", properties: { sheets: { type: "array", items: imported }, left_in: { type: "array", items: { type: "string" } } }, required: ["sheets"] }),
  sandboxInvoke: define<StudioSandboxCall>(EVERY_CALLER, STUDIO_RUN, { scheduling: "concurrent" })("plugin_builder.sandbox.invoke", "local_write", "Run a sandbox action",
    "Run one of the draft's own actions in its isolated sandbox, starting it first if needed. With plugin_uuid, run an action of a plugin listed in `beside` instead, for example to give the draft something to read. Return the result, or the error with a `stack` that names the draft's own files and lines, and refresh targets emitted by this call. Only sandbox databases are used. Nothing is sent, nobody is told and no set time comes: `kept` lists what would have been.",
    { type: "object", properties: { build_uuid: idString, capability_id: idString, plugin_uuid: idString, input: {} }, required: ["build_uuid", "capability_id"] },
    { type: "object", properties: { ok: { type: "boolean" }, output: {}, error: problem, invalidated: { type: "array" }, kept }, required: ["ok", "invalidated"] }),
  sandboxPreview: define<StudioSandboxPreview>(EVERY_CALLER, STUDIO_RUN, { scheduling: "concurrent" })("plugin_builder.sandbox.preview", "local_write", "Preview a sandbox interface",
    "Run the latest build in the draft's isolated sandbox and return the sandbox-only srcdoc preview URL and signed script URL. Route preview actions exclusively to the sandbox. Keep real data untouched.",
    buildUuid, { type: "object", properties: preview, required: ["ok", "problems", "build_uuid", "plugin_uuid", "has_client", "actions", "views"] }),
  spacesList: define<{ spaces: readonly StudioSpace[] }>(PERSON_ONLY, STUDIO_READ, ON_THEIR_COPY)("plugin_builder.spaces.list", "query", "See where a draft can be tried",
    "List the person's spaces that a draft can be tried on a copy of, the one they were in last first, each with whether the plugins the draft declares it works with are used there. has: the draft's own plugin is on there. stands: a copy of it is what the draft is tried on now.",
    buildUuid, { type: "object", properties: { spaces: { type: "array", items: { type: "object", required: ["space", "name", "uses"], properties: { space: { type: "string" }, name: { type: "string" },
      uses: { type: "array", items: { type: "object", required: ["name", "used"], properties: { name: { type: "string" }, used: { type: "boolean" } } } }, has: { const: true }, stands: { const: true } } } } }, required: ["spaces"] }),
  spacesTry: define<StudioSpacePreview>(PERSON_ONLY, STUDIO_RUN, { ...ON_THEIR_COPY, scheduling: "concurrent" })("plugin_builder.spaces.try", "local_write", "Try a draft on a copy of a space",
    "Run the draft's latest working build on a copy of what its plugin, and those it declares it works with, keep in one of the person's spaces. The space itself is not changed and nothing done on the copy is carried back. Called again for the same space, a newer build takes its place on the same copy, with what was tried on it. again makes the copy anew. One copy stands at a time. Only the person's own page may ask for it.",
    { type: "object", properties: { build_uuid: idString, space: idString, again: { type: "boolean" } }, required: ["build_uuid", "space"] },
    { type: "object", properties: { ...preview, space_name: { type: "string" }, beside: { type: "array", items: { type: "object", required: ["name", "state"], properties: { name: { type: "string" }, state: { enum: ["brought", "empty", "stopped"] }, problem } } },
      placed: placedSheets, short: { type: "integer" }, stands: { const: true } }, required: ["ok", "problems", "build_uuid", "plugin_uuid", "has_client", "actions", "views", "beside"] }),
  spacesLeave: define<{ ok: true }>(PERSON_ONLY, STUDIO_RUN, ON_THEIR_COPY)("plugin_builder.spaces.leave", "local_write", "Stop trying a draft on a copy",
    "Remove the copy of this space that the draft is tried on, with all that was done on it. A copy of another space stays.",
    { type: "object", properties: { build_uuid: idString, space: idString }, required: ["build_uuid", "space"] }, okOutput),
  spacesJoin: define<{ ok: true }>(PERSON_ONLY, STUDIO_WRITE, ON_THEIR_COPY)("plugin_builder.spaces.join", "local_write", "Add a draft's plugin to a space",
    "Turn on this draft's plugin, which the person has installed for good, in one of their projects, where it works with what is really there. Nothing done on a copy is carried over. Only the person's own page may ask for it.",
    { type: "object", properties: { build_uuid: idString, space: idString }, required: ["build_uuid", "space"] }, okOutput),
  sandboxReset: define<{ ok: true }>(EVERY_CALLER, STUDIO_RUN)("plugin_builder.sandbox.reset", "local_write", "Reset the sandbox",
    "Stop this draft's sandbox and clear its database and files. The next start begins empty.", buildUuid, okOutput),
} as const;

export interface StudioSettingsView {
  readonly settings: PluginStudioAdvancedSettings;
  readonly updated_at: string | null;
  readonly effective: EffectiveStudioSettings;
  readonly prompt: string;
}

export interface PluginStudioPorts {
  agent?(): StudioAgentPort | undefined;
  sandbox?(): StudioSandboxPort | undefined;
  /** As the person who calls: `call` an action of the draft's installed copy in the personal space, or have it turned on in another space (`join`). */
  installed?(): { call(caller: ActionExecutionContext, pluginUuid: string, capabilityId: string, input: unknown): Promise<unknown>; join(caller: ActionExecutionContext, pluginUuid: string, space: string): Promise<void>;
    /** Who uses it in all of their spaces, and how often these actions were used; null where nothing was kept of that. */
    usedBy(caller: ActionExecutionContext, pluginUuid: string): Promise<StudioUsedBy>; times(caller: ActionExecutionContext, pluginUuid: string): Promise<Readonly<Record<string, StudioTimes>> | null>;
    /** What is kept of the version before it. */
    earlier(caller: ActionExecutionContext, pluginUuid: string): Promise<PluginEarlierKept | null> } | undefined;
  browser?(): StudioQaBrowserPort | undefined;
  catalog?(): StudioCatalogPort | undefined;
  attachments?(): StudioAttachmentPort | undefined;
  trials?(): StudioTrialPort | undefined;
  /** The platform's card for a question of the team's, which the page draws and the person answers. */
  questions?(): { question(question: AgentPendingQuestion): Promise<InteractionQuestionView> } | undefined;
  /** Records an unexpected background Studio failure (such as automatic trial renewal) in the Host log. */
  warn?(event: string, error: unknown, fields?: Record<string, unknown>): void;
}

/** The person's own sandbox of a draft, beside its team's: a test the assistant runs does not take away what they are looking at. */
const PERSON_SANDBOX = "person";

/** What each round of a draft opens with, as things are now. */
const roundMaterials = (item: StudioDraft, state: StudioQaState, plan: StudioPlanState, rewritten: boolean) => [
  { id: "draft", title: "This draft", text: `build_uuid: ${item.build_uuid}\nplugin_uuid: ${item.plugin_uuid}\ntitle: ${item.title}\nlatest working build: ${state.version ?? "none"}` },
  ...(state.requirements.length ? [{ id: "requirements", title: "The requirement list, with what QA recorded on the latest build", text: JSON.stringify(state.requirements) }] : []),
  ...(state.parts ? [{ id: "parts", title: "Who writes which files", text: JSON.stringify(state.parts) }] : []),
  ...(state.look !== null ? [{ id: "look", title: "The look the person asked for", text: state.look }] : state.drawn.length ? [{ id: "drawn", title: "What the pages draw themselves though nobody asked, with the part to take instead", text: state.drawn.join("\n") }] : []),
  ...(state.moved ? [{ id: "moved", title: "What the latest build gets wrong with the tables the installed version keeps the person's data in", text: state.moved.map(({ text }) => text).join("\n") }] : []),
  ...(state.removed ? [{ id: "removed", title: "What the installed version has and this draft takes away, with what the person said of it (`open`: ask with plugin_builder.removals.ask or bring it back; `kept`: they want it back)", text: JSON.stringify(state.removed) }] : []),
  ...(rewritten ? [{ id: "reference", title: "The source of the installed version is gone", text: "`reference/` has the package the installed plugin runs from: read-only, bundled, and no part of this draft. Write the plugin anew so that it does all of that, with the same actions, pages, tables and ids, before you change anything. Tell the person that details may differ." }] : []),
  ...(plan.plan ? [{ id: "plan", title: "Your plan, with what the person picked of it", text: JSON.stringify(plan) }] : []),
];

function createDraftSerializer() {
  const sending = new Map<string, Promise<void>>();
  return async <T>(id: string, start: () => Promise<T>): Promise<T> => {
    const previous = sending.get(id);
    let release!: () => void;
    const turn = new Promise<void>(resolve => { release = resolve; });
    sending.set(id, turn);
    try {
      await previous;
      return await start();
    } finally {
      release();
      if (sending.get(id) === turn) sending.delete(id);
    }
  };
}

function callGuard(caller: ActionExecutionContext) {
  return {
    signal: caller.signal,
    beforeEffect: () => caller.beforeEffect(),
    assertCurrent: () => {
      caller.signal?.throwIfAborted();
      requireSynchronous(caller.assert_authority_current?.());
    },
  };
}

function localizeBuildResult(result: StudioBuildResult, locale: string | null): StudioBuildResult<StudioBuildMessage> {
  const errors = result.errors.map(item => ({
    code: item.code,
    ...(item.file !== undefined && { file: item.file }),
    ...(item.line !== undefined && { line: item.line }),
    text: activeUiLocale() === null ? item.code : say.text({
      owner: "workbench", key: item.text_key, ...(item.text_args && { args: textArgs(item.text_args) }),
    }, { locale }),
    ...(item.detail !== undefined && { detail: item.detail }),
  }));
  return { ...result, errors, warnings: result.warnings.map(item => {
    if (!("message" in item) || !item.message) return item;
    try { return { ...item, text: say.text(item.message, { locale }) }; }
    catch { return item; }
  }) };
}

/** What the person answers, to the assistant or to a member of its team. */
function personAnswer(caller: ActionExecutionContext, given: SessionControlInput): AgentAnswerControl {
  if (!isDirectPerson(caller)) throw studioErrors.answer_person_only("Builder question requires a direct user answer", { key: "workbench.plugin-studio.error.person-only" });
  if (!given.pending_id) throw studioErrors.control_invalid("Missing question reference", { key: "workbench.plugin-studio.error.question-required" });
  return {
    kind: "answer", pending_id: given.pending_id,
    ...(given.pending_revision === undefined ? {} : { pending_revision: given.pending_revision }),
    ...(given.text === undefined ? {} : { text: given.text }),
    ...(given.answers === undefined ? {} : { answers: given.answers as AgentAnswerControl["answers"] }),
  };
}

type SessionControlInput = (typeof pluginStudioActions.sessionControl) extends ActionDefinition<infer Input extends { control: unknown }, { ok: true }> ? Input["control"] : never;

function runControl(given: Omit<SessionControlInput, "kind"> & { kind: Exclude<AgentRunControl["kind"], "answer"> }): AgentRunControl {
  if (given.kind === "switch-model") {
    if (!given.provider_id || !given.model_id) {
      throw studioErrors.control_invalid("Model switch requires a provider and model", { key: "workbench.plugin-studio.error.select-model" });
    }
    return { kind: "switch-model", provider_id: given.provider_id, model_id: given.model_id };
  }
  return { kind: given.kind };
}

/** The Studio's provider for one Home. */
export function pluginStudioActionProvider(home: string, personalPartitionRoot: () => string, ports: PluginStudioPorts = {}): ActionProviderRegistration {
  const drafts = new StudioDrafts(home, personalPartitionRoot);
  const qa = new StudioQa(home), plans = new StudioPlans(home), imports = new StudioImports(home), removals = new StudioRemovals(home);
  const inLine = createDraftSerializer();
  // Verification can wait on a page or a plugin. Do not hold up a request to stop or delete the draft.
  const checking = createDraftSerializer();
  const requirePort = <T>(getter: (() => T | undefined) | undefined, unavailable: () => Error): T => {
    const port = getter?.();
    if (!port) throw unavailable();
    return port;
  };
  const sandbox = () => requirePort(ports.sandbox, () => studioErrors.sandbox_unavailable("Studio sandbox service unavailable", { key: "common.error.unavailable" }));
  const browser = () => requirePort(ports.browser, () => studioErrors.sandbox_unavailable("Studio QA browser unavailable", { key: "common.error.unavailable" }));
  const agent = () => requirePort(ports.agent, () => studioErrors.agent_unavailable("Studio agent service unavailable", { key: "common.error.unavailable" }));
  const attachments = () => requirePort(ports.attachments, () => studioErrors.attachments_unavailable("Studio attachments unavailable", { key: "common.error.unavailable" }));
  const catalog = () => requirePort(ports.catalog, () => studioErrors.catalog_unavailable("Studio catalog unavailable", { key: "common.error.unavailable" }));
  /** The round of this draft the call is made in, if it is made in one. */
  const speakerIn = (buildId: string) => {
    const speaker = ports.agent?.()?.speaker();
    return speaker?.build_uuid === buildId ? speaker : undefined;
  };
  /** An Agent that is no member of this draft's team has the same audience and is told nothing of it. */
  const assertTeamOf = (buildId: string) => { if (!speakerIn(buildId)) throw studioErrors.requirements_locked("Only the draft's own team does this", { key: "common.error.forbidden" }); };
  /** A file of the person's by its name; handed over again under the same name, the last one is the one they mean. */
  const givenFile = (buildId: string, name: string) => {
    const found = attachments().given(buildId).filter(({ title }) => title === name).at(-1);
    if (!found) throw studioErrors.file_missing("The person gave this draft no such file", { key: "workbench.plugin-studio.error.file-missing" }, { path: name });
    return found;
  };
  const sheetsIn = async (buildId: string, { kind, ref }: ConversationAttachment, signal?: AbortSignal) => kind === "document" ? await attachments().tables(buildId, ref, signal) : null;
  const sizes = (sheets: readonly StudioTableSheet[]) => sheets.map(({ name, rows }) => ({ name, rows: rows.length }));
  /** One of the person's sheets as the platform reads it, now. */
  const sheetOf = async (buildId: string, { ref, sheet }: Pick<StudioImport, "ref" | "sheet">, signal?: AbortSignal) => {
    const found = (await attachments().tables(buildId, ref, signal))?.find(({ name }) => name === sheet);
    if (!found) throw studioErrors.import_failed(`The file has no sheet ${sheet}`, { key: "workbench.plugin-studio.error.import-failed" }, { reason: "sheet" });
    return found;
  };
  /** A sandbox call as an import makes it: what the plugin refuses ends the import, in its own words. */
  const orThrow = (call: (capability_id: string, input: unknown) => Promise<StudioSandboxCall>) => async (capability_id: string, input: unknown) => {
    const { ok, output, error } = await call(capability_id, input);
    if (!ok) throw new Error(`${capability_id}: ${error?.text ?? "failed"} (${error?.code ?? "action-failed"})`);
    return output;
  };
  const offeredBy = (manifest: PluginManifest | null | undefined): ReadonlySet<string> => new Set(manifest?.actions?.map(({ capability_id }) => capability_id));
  /** Whether a plugin with these actions takes this table. */
  const takenBy = (offered: ReadonlySet<string>, { take, progress }: StudioTable) => offered.has(take) && offered.has(progress);
  const reasonOf = (error: unknown) => error instanceof Error ? error.message : String(error);
  const tablesOf = (buildId: string, purpose: "work" | "use" = "work"): { tables?: StudioSandboxTables } => {
    const all = imports.all(buildId), known = everKnown(all), items = all.filter(({ past }) => !past), offers = () => offeredBy(drafts.description(buildId, purpose)?.manifest);
    return !items.length ? {} : { tables: {
      place: (call, signal, repeat) => Promise.all(items.map(async (item): Promise<StudioSandboxPlaced> => {
        const gone = [item.take, item.progress].filter(id => !offers().has(id));
        let given = 0;
        try {
          const sheet = await sheetOf(buildId, item, signal);
          given = sheet.rows.length;
          // Let go on purpose or by mistake, that is for who reads it to say; the other tables are none the worse for it.
          if (gone.length) return { sheet: item.sheet, given, left_out: `This build has no ${gone.join(" and no ")}, so it takes this table no more` };
          return await placeSheet(sheet, item, orThrow(call), { repeat, signal });
        } catch (error) { signal?.throwIfAborted(); return { sheet: item.sheet, given, problem: reasonOf(error) }; }
      })),
      had: async call => {
        const offered = offeredBy(ports.catalog?.()?.installed(drafts.get(buildId).plugin_uuid)?.manifest), had: Reached[] = [];
        for (const one of all) had.push(one.begun ? await reached(one, known, offered, orThrow(call)).catch(() => "unclear") : "out");
        return had;
      },
      oneMore: async (call, had) => {
        const offered = offers(), wrong = new Map<string, Awaited<ReturnType<StudioSandboxTables["oneMore"]>>[number]>();
        for (const [index, one] of all.entries()) {
          let found: Parameters<typeof wrong.set>[1] | undefined;
          try {
            found = await lostOf(one, had[index] ?? "out", known, offered, orThrow(call));
            // A table the latest build no longer takes was let go on purpose.
            if (!found && !one.past && takenBy(offered, one)) await placeOneMore(await sheetOf(buildId, one), one, orThrow(call));
          }
          // Not why: what the plugin answered is its own to choose, and it may choose it by what is in there.
          catch { found = { code: "import-refused", capability_id: one.take }; }
          if (found) wrong.set(`${found.code} ${found.capability_id}`, found);
        }
        return [...wrong.values()];
      },
      stand: JSON.stringify(all.map(({ import_id, by, past, begun, moved }) => [import_id, by, past, begun, moved])),
    } };
  };
  /** The sandbox the caller works in: a member's own, or the draft's for everyone else. */
  const sandboxed = (caller: ActionExecutionContext, buildId: string): SandboxDraftRef => {
    const item = drafts.get(buildId), speaker = speakerIn(item.build_uuid), conversation = speaker?.member?.session_id ?? (!speaker && isDirectPerson(caller) ? PERSON_SANDBOX : undefined);
    const needs = [...new Set([...(plans.state(item.build_uuid).plan?.uses ?? []).flatMap(use => "capability_id" in use ? [use.capability_id] : []), ...qa.requirements(item.build_uuid).flatMap(({ uses = [] }) => uses)])];
    const build = conversation === PERSON_SANDBOX ? drafts.output(item.build_uuid, "use").build : drafts.folders(item.build_uuid).build;
    return { build_uuid: item.build_uuid, plugin_uuid: item.plugin_uuid, build, locale: caller.locale ?? null, needs, ...tablesOf(item.build_uuid, conversation === PERSON_SANDBOX ? "use" : "work"), ...(conversation ? { conversation } : {}) };
  };
  /** A question with the platform's card for it. */
  const withCard = async (question: AgentPendingQuestion): Promise<AgentPendingQuestion> => {
    const view = await ports.questions?.()?.question(question);
    return view ? Object.assign({ view }, question) : question;
  };
  const withCards = async (round: AgentRunView): Promise<AgentRunView> => round.awaiting_input.length ? { ...round, awaiting_input: await Promise.all(round.awaiting_input.map(withCard)) } : round;
  /** How each draft's build treats the tables of the installed version, which stands until either of the two is another one. */
  const compared = new Map<string, { readonly versions: string; readonly moved: readonly MovedProblem[] }>();
  const movedIn = (buildId: string, purpose: "work" | "use" = "work"): readonly MovedProblem[] => {
    const { build_uuid, plugin_uuid } = drafts.get(buildId), { version } = drafts.output(build_uuid, purpose), there = ports.catalog?.()?.installed(plugin_uuid);
    const versions = `${version} ${there?.content}`, last = compared.get(build_uuid);
    if (last?.versions === versions) return last.moved;
    const next = drafts.description(build_uuid, purpose)?.manifest;
    let moved: readonly MovedProblem[] = [];
    // A schema that does not run says so where the plugin starts.
    try { if (next) moved = movedProblems(there?.manifest, next); } catch { /* nothing to compare */ }
    compared.set(build_uuid, { versions, moved });
    return moved;
  };
  /** What the build has no more of the installed version, and what the person was asked about besides. Without a build that worked, only the latter. */
  const removedFrom = (buildId: string, purpose: "work" | "use" = "work", locale: string | null = null): StudioRemoved[] => {
    const { build_uuid, plugin_uuid } = drafts.get(buildId), port = ports.catalog?.(), there = port?.installed(plugin_uuid);
    if (!port || !there) return [];
    const next = drafts.description(build_uuid, purpose)?.manifest, said = removals.said(build_uuid, there.content);
    if (!next && !said.size) return [];
    const parts = port.parts(plugin_uuid, { locale }), gone = new Set(next ? partsGone(parts, next).map(partKey) : []);
    return parts.flatMap(part => { const key = partKey(part), state = said.get(key), is = gone.has(key); return is || state ? [{ ...part, state: state ?? "open", ...(is ? { gone: true as const } : {}) }] : []; });
  };
  const stateOf = (buildId: string, purpose: "work" | "use" = "work", locale: string | null = null): StudioQaState => {
    const { version, drawn, previous } = drafts.output(buildId, purpose), moved = movedIn(buildId, purpose), removed = removedFrom(buildId, purpose, locale);
    const state = { ...qa.state(buildId, version, drawn), ...(moved.length ? { moved: moved.map(({ code, reason }) => ({ code, text: reason })) } : {}), ...(removed.length ? { removed } : {}) };
    return previous ? { ...state, previous: true } : state;
  };
  /** The record as the person reads it: each action QA called by its own name in their language, another plugin's too. */
  const named = async (buildId: string, state: StudioQaState, call: { readonly locale: string | null; readonly signal?: AbortSignal }): Promise<StudioQaState> => {
    const called = state.requirements.flatMap(({ verification }) => verification?.steps ?? []).filter(({ capability_id }) => capability_id !== undefined);
    const description = called.length ? drafts.description(buildId) : null, port = ports.catalog?.();
    if (!description || !port) return state;
    const { titles } = port.made(description.manifest, description.read, call), theirs = called.flatMap(({ capability_id, plugin_uuid }) => plugin_uuid === undefined ? [] : [capability_id!]);
    let others: readonly StudioCapability[] = [];
    // A name that cannot be looked up is not worth the whole record: that action goes without.
    if (theirs.length) try { others = [...await port.actions(call), ...port.elsewhere(theirs, call)]; } catch { call.signal?.throwIfAborted(); }
    const titleOf = ({ capability_id, plugin_uuid }: Observation) => plugin_uuid === undefined ? titles[capability_id ?? ""] : others.find(one => one.provider_id === plugin_uuid && one.capability_id === capability_id)?.title;
    return { ...state, requirements: state.requirements.map(one => one.verification ? { ...one, verification: { ...one.verification, steps: one.verification.steps.map(step => {
      const action = titleOf(step);
      return action === undefined ? step : { ...step, action };
    }) } } : one) };
  };
  /** A build as it is answered: with what the installed version makes of it, which the build itself does not know. */
  const answered = (buildId: string, built: StudioBuildResult, locale: string | null) => withRemoved(buildId, built.ok, localizeBuildResult({ ...built, warnings: [...built.warnings, ...(built.ok ? movedIn(buildId) : []).map(problem =>
    ({ code: problem.code, file: PLUGIN_PACKAGE_FILES.manifest, text: problem.reason, message: { owner: "workbench", key: problem.text_key, args: textArgs(problem.text_args) } }))] }, locale));
  /** Whoever builds hears at once what came out otherwise than the list says, and what is gone without the person's word. */
  const withRemoved = (buildId: string, ok: boolean, result: StudioBuildResult<StudioBuildMessage>): StudioBuildResult<StudioBuildMessage> => {
    const gone = ok ? removedFrom(buildId).filter(({ gone, state }) => gone && state !== "agreed") : [], manifest = ok ? drafts.description(buildId, "work")?.manifest : undefined;
    const at = { file: PLUGIN_PACKAGE_FILES.manifest }, more: StudioBuildMessage[] = (manifest ? unlikeWays(qa.requirements(buildId), manifest) : []).map(text =>
      ({ code: "not_as_listed", ...at, text: `${text}. What nobody has written yet can wait. Otherwise mend whichever of the two is wrong, now: the plugin, or the way in the requirement list, which the creation assistant puts right` }));
    if (gone.length) more.push({ code: "part_removed", ...at, text: `The installed version has what this build has not: ${gone.map(({ kind, id, of, state }) => `${kind} ${of ? `${of} ` : ""}${id} (${state})`).join(", ")}. Bring back what nobody asked to remove. About the rest the creation assistant asks the person, with plugin_builder.removals.ask` });
    return more.length ? { ...result, warnings: [...result.warnings, ...more] } : result;
  };
  const changed = (build_uuid: string) => studioErrors.package_changed("The version being reviewed has changed", { key: "workbench.plugin-studio.error.package-changed" }, { build_uuid });
  /** The creation assistant's own round, begun with a message; `undefined` for every other. */
  const turnOfLead = (buildId: string) => {
    const speaker = speakerIn(buildId) as (ReturnType<typeof speakerIn> & { readonly mayEditRequirements?: boolean }) | undefined;
    return !speaker || speaker.member || speaker.words === null || speaker.mayEditRequirements === false ? undefined : { session_id: speaker.session_id, words: speaker.words };
  };
  /** A list that stands is changed in the person's own turn alone. While there is none nothing can be lowered, and without one nothing is ever done: any turn of the creation assistant's writes the first. */
  const turnOfFirstList = (buildId: string) => {
    const speaker = speakerIn(buildId), words = agent().lastSaid(buildId);
    return !speaker || speaker.member || words === null || qa.requirements(buildId).length ? undefined : { session_id: speaker.session_id, words };
  };
  /** How a requirement is met is the team's own to put right, in any turn of the creation assistant's: what the person is to get, and how that is checked, stands as it is. One that is about an action of the draft's stays about one: without it, a check would be held to less. */
  const onlyOtherWays = (buildId: string, { requirements, title, look }: { requirements: readonly Omit<StudioRequirement, "requirement_id">[]; title?: string; look?: string | null }) => {
    const speaker = speakerIn(buildId), stands = qa.state(buildId, null);
    return speaker !== undefined && !speaker.member && requirements.length === stands.requirements.length
      && (title === undefined || title === drafts.get(buildId).title) && (look === undefined || look === stands.look)
      && requirements.every((one, at) => { const was = stands.requirements[at]!; return sameRequirement(one, was) && (one.capability_id !== undefined || was.capability_id === undefined); });
  };
  /** What a plugin could call: what is offered in the personal space, and what the plugins this computer has besides would offer there. */
  const callable = async (call: { readonly locale: string | null; readonly signal?: AbortSignal }): Promise<readonly StudioCapability[]> => {
    const port = catalog(), here = await port.actions(call), known = new Set(here.map(({ capability_id }) => capability_id));
    return [...here, ...port.elsewhere(null, call).filter(({ capability_id }) => !known.has(capability_id))];
  };
  /** The team never moves its own goal, nor the plan it works to. */
  const leadInTurn = (buildId: string, what: string) => {
    const turn = turnOfLead(buildId);
    if (!turn) throw studioErrors.requirements_locked(`${what} changes only in a turn that began with a message, by the creation assistant`, { key: "workbench.plugin-studio.error.requirements-locked" });
    return turn;
  };
  const workOn = (item: StudioDraft): StudioDraftWork => ({
    build_uuid: item.build_uuid, title: item.title, directory: realpathSync(drafts.folders(item.build_uuid).draft),
    settings: role_id => effectiveStudioSettings(readStudioSettings(home).settings, role_id),
  });
  /** QA's own page of this draft on its latest build: the sandbox starts it when it does not run yet. */
  const qaPage = async (caller: ActionExecutionContext, buildId: string) => {
    if (speakerIn(buildId)?.member?.role_id !== PLUGIN_STUDIO_QA_ROLE_ID) throw studioErrors.qa_only("Only QA uses this browser", { key: "workbench.plugin-studio.error.qa-only" });
    const own = sandboxed(caller, buildId), preview = await sandbox().preview(own, caller.signal);
    if (!preview.ok || !preview.preview_url || !preview.has_client) {
      throw studioErrors.qa_browser_page(preview.problems.map(({ text, detail }) => detail ? `${text} ${detail}` : text).join("\n") || "The draft has no page: src/client.ts is missing", { key: "workbench.plugin-studio.error.qa-browser-page" }, { problems: preview.problems });
    }
    return { own, address: preview.preview_url, call: { locale: caller.locale ?? null, ...(caller.signal ? { signal: caller.signal } : {}) } };
  };
  const qaView = (own: SandboxDraftRef, page: string): StudioQaPage => {
    const kept = sandbox().kept(own, own.locale);
    return { page, ...(kept.length ? { kept } : {}) };
  };
  /** Why there is no page is an answer: a refusal reaches the model as its code alone, and QA would take the page's own failure for a browser that is not there. */
  const pageOr = async (caller: ActionExecutionContext, page: () => Promise<StudioQaPage>): Promise<StudioQaPage> => {
    try { return await page(); }
    catch (error) {
      if (caller.signal?.aborted || !(error instanceof ActionError) || error.code !== "plugin_builder.qa_browser_page") throw error;
      return { page: "", problem: error.message };
    }
  };
  const callOf = (caller: ActionExecutionContext) => ({ locale: caller.locale ?? null, ...(caller.call_id ? { call_id: caller.call_id } : {}),
    beforeEffect: async () => { await caller.beforeEffect(); }, ...(caller.signal ? { signal: caller.signal } : {}) });
  const view = (saved: { settings: PluginStudioAdvancedSettings; updated_at: string | null }, roleId?: string): StudioSettingsView => {
    const effective = effectiveStudioSettings(saved.settings, roleId);
    return { ...saved, effective, prompt: studioStandardsText(effective) };
  };
  /** What came of the last better version of each draft; whether one is waiting to go in is read from the installation itself. */
  const renewals = new Map<string, { readonly version: string | null; readonly outcome: StudioRenewal }>();
  /** A version tried on copies of what the installed one keeps. */
  const rehearsed = (build_uuid: string, locale: string | null, signal?: AbortSignal) =>
    sandbox().rehearse({ build_uuid, plugin_uuid: drafts.get(build_uuid).plugin_uuid, build: drafts.folders(build_uuid).build, locale, needs: [], ...tablesOf(build_uuid) }, signal);
  /** The last such try of each draft, which stands until either of the two versions is another one, or what stands of its tables. */
  const replacing = new Map<string, { readonly versions: string; readonly tried: StudioRehearsal }>();
  // Put in again under other names, a table may be known that was not before. And a plugin that was kept since runs where it was held back.
  const standing = (build_uuid: string, there: { readonly content: string; readonly trial: boolean }): string => `${drafts.version(build_uuid)} ${there.content} ${there.trial} ${tablesOf(build_uuid).tables?.stand ?? ""} ${ports.sandbox?.()?.triedFor(drafts.get(build_uuid).plugin_uuid) ?? ""}`;
  /** Whoever makes a version hears at once that it cannot take the installed one's place, not the person once it is done. */
  const replaces = async (build_uuid: string, locale: string | null, signal?: AbortSignal): Promise<StudioRehearsal | undefined> => {
    const { plugin_uuid } = drafts.get(build_uuid), catalog = ports.catalog?.(), there = catalog?.installed(plugin_uuid) ?? catalog?.left(plugin_uuid), port = ports.trials?.();
    if (!there || !port || port.current({ build_uuid, plugin_uuid, bundle: (await drafts.package(build_uuid)).bundle })) return undefined;
    const versions = standing(build_uuid, there), last = replacing.get(build_uuid);
    if (last?.versions === versions) return last.tried;
    const tried = await rehearsed(build_uuid, locale, signal);
    if (!worthAnotherTry(tried)) replacing.set(build_uuid, { versions, tried });
    return tried;
  };
  /** The work is done. If QA has seen it, it goes in the place of the one the person tries, tried on a copy of that one first (S-plugin-trial). */
  const renewTrial = async (buildId: string, locale: string | null, back?: true): Promise<void> => {
    const { build_uuid, plugin_uuid } = drafts.get(buildId), port = ports.trials?.(), version = drafts.version(build_uuid);
    const state = stateOf(build_uuid);
    if (!port || !ports.catalog?.()?.installed(plugin_uuid)?.trial || studioQaVerdict(state) === "continue" || toAnswer(state.removed).length) return;
    // Made for a workflow or an outside tool, it waits for their press, whatever they say afterwards. Going back to a build is that press.
    if (!back && !drafts.builds(build_uuid).find(one => one.version === version)?.own) return;
    // A later version may have come to its own end meanwhile: what is said of that one stays.
    const settle = (outcome: StudioRenewal | null) => { if (outcome) renewals.set(build_uuid, { version, outcome }); else if (renewals.get(build_uuid)?.version === version) renewals.delete(build_uuid); };
    // Another build since then, or QA failing this build meanwhile, stops the renewal.
    const assertCurrent = () => {
      if (drafts.version(drafts.get(build_uuid).build_uuid) !== version) throw studioErrors.package_changed("The draft was built again", { key: "workbench.plugin-studio.error.package-changed" }, { build_uuid });
      const now = stateOf(build_uuid);
      if (studioQaVerdict(now) === "continue" || toAnswer(now.removed).length) throw studioErrors.package_changed("QA no longer passes this build", { key: "workbench.plugin-studio.error.package-changed" }, { build_uuid });
    };
    // Said before anything is waited for: the page reads the draft as the round ends, and looks again only while something is under way.
    settle({ state: "renewing" });
    try {
      const { bundle } = await drafts.package(build_uuid), next = { build_uuid, plugin_uuid, bundle };
      if (port.current(next)) { settle(null); return; }
      const tried = await rehearsed(build_uuid, locale);
      assertCurrent();
      settle(tried.alike ? await port.renew(next, { locale, assertCurrent }) : { state: "kept", reason: tried.problems[0]?.text ?? "" });
    } catch (error) {
      settle(null);
      const code = error instanceof ActionError ? error.code : undefined;
      if (code !== "plugin_builder.package_changed" && code !== "plugin_builder.draft_missing") {
        ports.warn?.("trial_renew_failed", error, { build_uuid });
      }
    }
  };
  /**
   * What is in the person's spaces, and where a copy of one is shown, is for them at their own page (S-studio-sandbox-contained): not for whoever
   * acts for them, another plugin's page or a program that calls in their name. Asked before the draft is, so that nobody else learns anything.
   */
  const atTheirPage = (caller: ActionExecutionContext): void => {
    if (!isDirectPerson(caller) || caller.principal.kind !== "human" || caller.principal.entry === "cli") throw studioErrors.copy_person_only("Only the person tries a draft on a copy of their data, at their own page", { key: "common.error.forbidden" });
  };
  const inUse = (caller: ActionExecutionContext, buildId: string): SandboxDraftRef => {
    const { build_uuid, plugin_uuid } = drafts.get(buildId);
    return { build_uuid, plugin_uuid, build: drafts.output(build_uuid, "use").build, locale: caller.locale ?? null, ...tablesOf(build_uuid) };
  };
  const renews = (buildId: string, caller: ActionExecutionContext, back?: true): void => {
    void renewTrial(buildId, caller.locale ?? null, back).catch((error: unknown) => {
      if (!(error instanceof ActionError && error.code === "plugin_builder.draft_missing")) {
        ports.warn?.("trial_renew_failed", error, { build_uuid: buildId });
      }
    });
  };
  /**
   * What somebody else asked for is done once a build made since they asked has all that was written and nothing left for QA, and what is asked next is
   * new work. A turn that ends before that, with a question back or a check that failed, ends nothing: what the person then says is said of that work.
   */
  const elsewhereDone = async (buildId: string, { message, built }: StudioElsewhere): Promise<void> => {
    if (studioQaVerdict(stateOf(buildId)) === "continue" || !await drafts.builtAll(buildId, built)) return;
    // Asked for again meanwhile, that is other work, with an end of its own.
    if (drafts.elsewhere(buildId)?.message === message) drafts.askElsewhere(buildId, null);
  };
  /** Only work the person alone asked for brings its version by itself (S-plugin-trial). */
  const whenDone = (buildId: string, caller: ActionExecutionContext): (() => void) => {
    const theirs = drafts.elsewhere(buildId);
    return () => {
      if (theirs) void elsewhereDone(buildId, theirs).catch(() => { /* The draft is gone, or written in again. */ });
      else if (isDirectPerson(caller)) renews(buildId, caller);
    };
  };
  /** Begins work or goes on with it. For anybody but the person it is marked as theirs first (`StudioDrafts.elsewhere`); what could not begin leaves it as it was. */
  const asked = async <T>(buildId: string, caller: ActionExecutionContext, begin: (finished: () => void) => Promise<T>): Promise<T> => {
    if (isDirectPerson(caller)) return begin(whenDone(buildId, caller));
    const before = drafts.elsewhere(buildId);
    drafts.askElsewhere(buildId, { message: randomUUID(), built: drafts.builds(buildId)[0]?.kept_id ?? 0 });
    try { return await begin(whenDone(buildId, caller)); }
    catch (error) { drafts.askElsewhere(buildId, before); throw error; }
  };
  const bound = [
    defineAction(pluginStudioActions.create, async (caller, input) => {
      const guard = callGuard(caller);
      guard.assertCurrent();
      return { draft: await drafts.create(input.title, guard) };
    }),
    defineAction(pluginStudioActions.list, () => {
      const catalog = ports.catalog?.();
      return { drafts: drafts.list().map(one => { const installed = catalog?.installed(one.plugin_uuid); return installed && !installed.trial ? { ...one, kept: true as const } : one; }) };
    }),
    defineAction(pluginStudioActions.get, async (_caller, input) => {
      const found = drafts.get(input.build_uuid), { build_uuid, plugin_uuid } = found, catalog = ports.catalog?.();
      if (!catalog?.installed(plugin_uuid)) return { draft: found, installed: null };
      const built = await drafts.package(build_uuid).catch(() => null), installed = catalog.installed(plugin_uuid);
      if (!installed) return { draft: found, installed: null };
      const renewed = renewals.get(build_uuid), renewal = renewed && renewed.version === built?.version ? renewed.outcome : null, takes = offeredBy(installed.manifest), given = imports.all(build_uuid), used = given.filter(({ past }) => !past), left = used.filter(({ moved }) => !moved), outside = left.filter(one => takenBy(takes, one)), again = new Set(used.flatMap(one => takenBy(takes, one) && outgoing(given, one.file, table => takenBy(takes, table)).length ? [one.file] : []));
      const matches = built && ports.trials?.()?.current({ build_uuid, plugin_uuid, bundle: built.bundle }), current = matches !== false;
      // One on trial is tried once more as the work ends, and `renewal` says what came of that. What only could not be told is nothing to mend, but for whether it starts.
      const last = current || installed.trial || renewal ? undefined : replacing.get(build_uuid), wrong = last?.versions === standing(build_uuid, installed)
        && last.tried.spaces.some(({ held_back, findings }) => !held_back && worthSaying(findings));
      return { draft: found, installed: { trial: installed.trial, content: installed.content, current, ...(installed.stopped ? { stopped: true as const } : {}), version: matches ? built.version : null,
        renewal, found: wrong ? last.tried.problems.find(({ held_back }) => !held_back)?.text ?? null : null, tables_waiting: outside.filter(({ file }) => !again.has(file)).length, tables_replacing: [...again],
        // An earlier version takes it once the latest is in its place.
        tables_untaken: current ? [...new Set(left.flatMap(one => takenBy(takes, one) ? [] : [one.file]))] : [] } };
    }),
    // In line with what is sent to the draft: a round being started has started, and is ended here; one asked for later finds no draft.
    defineAction(pluginStudioActions.delete, (caller, input) => inLine(input.build_uuid, async () => {
      const guard = callGuard(caller);
      guard.assertCurrent();
      await guard.beforeEffect();
      if (isUuid(input.build_uuid)) {
        // Its team may be at work: what they may do goes first, so nothing of theirs is written once the files are gone (C-09).
        await ports.agent?.()?.end(input.build_uuid, drafts.session(input.build_uuid)).catch(() => undefined);
        await ports.browser?.()?.clear({ build_uuid: input.build_uuid }).catch(() => undefined);
        await ports.sandbox?.()?.clear(input.build_uuid).catch(() => undefined);
      }
      guard.assertCurrent();
      await guard.beforeEffect();
      const removed = await drafts.remove(input.build_uuid, guard);
      await ports.attachments?.()?.forget(input.build_uuid);
      // The person's own preview may have started meanwhile. No other can from here on: the draft is gone.
      await ports.sandbox?.()?.clear(input.build_uuid).catch(() => undefined);
      return removed;
    })),
    defineAction(pluginStudioActions.build, async (caller, input) => {
      caller.signal?.throwIfAborted();
      // Building is work, whether or not the list was saved first: from here on the round is held to both.
      const lead = qa.requirements(input.build_uuid).length ? undefined : turnOfLead(input.build_uuid);
      if (lead) { await caller.beforeEffect(); await agent().setGoal(lead.session_id, lead.words); }
      const result = await drafts.build(input.build_uuid, { signal: caller.signal, beforeEffect: caller.beforeEffect, words: ports.agent?.()?.lastSaid(input.build_uuid) ?? null,
        own: (speakerIn(input.build_uuid) !== undefined || isDirectPerson(caller)) && drafts.elsewhere(input.build_uuid) === null });
      return answered(input.build_uuid, result, caller.locale ?? null);
    }),
    defineAction(pluginStudioActions.planSave, async (caller, { build_uuid: id, title, ...content }) => {
      const { build_uuid } = drafts.get(id);
      leadInTurn(build_uuid, "The plan");
      // What it would use is looked up as it is saved: a name nothing here has would be a promise nobody can keep.
      const offered = ports.catalog?.(), uses = (content as StudioPlanContent).uses;
      if (offered && uses.length) {
        const known = new Set((await callable({ locale: caller.locale ?? null, ...(caller.signal ? { signal: caller.signal } : {}) })).map(one => one.capability_id));
        const unknown = uses.flatMap(use => "permission" in use ? offered.permission(use.permission) ? [] : [use.permission] : known.has(use.capability_id) ? [] : [use.capability_id]);
        // Said in the answer, by name: a refusal reaches the model as its code alone, and it would not know what to leave out.
        if (unknown.length) return { ...plans.state(build_uuid), not_offered: unknown };
      }
      await caller.beforeEffect();
      const saved = plans.save(build_uuid, content as StudioPlanContent, callGuard(caller).assertCurrent);
      if (title !== undefined) drafts.rename(build_uuid, title);
      return saved;
    }),
    defineAction(pluginStudioActions.planGet, (_caller, input) => plans.state(drafts.get(input.build_uuid).build_uuid)),
    defineAction(pluginStudioActions.planChoose, async (caller, { build_uuid: id, ...chosen }) => {
      const { build_uuid } = drafts.get(id);
      await caller.beforeEffect();
      const state = plans.choose(build_uuid, chosen as StudioPlanChoice, callGuard(caller).assertCurrent);
      if (!state) throw studioErrors.plan_changed("The plan does not offer that, or no longer", { key: "workbench.plugin-studio.error.plan-changed" }, { build_uuid });
      return state;
    }),
    defineAction(pluginStudioActions.capabilitiesFind, async (caller, input) => {
      assertTeamOf(drafts.get(input.build_uuid).build_uuid);
      const actions = await callable({ locale: caller.locale ?? null, ...(caller.signal ? { signal: caller.signal } : {}) });
      if (input.capability_ids) return { actions: actions.filter(one => input.capability_ids!.includes(one.capability_id)) };
      if (input.provider_id) return { actions: actions.filter(one => one.provider_id === input.provider_id).map(({ input_schema: _schema, provider: _provider, provider_id: _id, ...one }) => one) };
      const providers = new Map<string, { provider_id: string; provider: string; actions: number }>();
      for (const { provider_id, provider } of actions) providers.set(provider_id, { provider_id, provider, actions: (providers.get(provider_id)?.actions ?? 0) + 1 });
      return { providers: [...providers.values()] };
    }),
    defineAction(pluginStudioActions.usesRead, async (caller, input) => {
      const item = drafts.get(input.build_uuid), port = catalog(), installed = port.installed(item.plugin_uuid), call = { locale: caller.locale ?? null, ...(caller.signal ? { signal: caller.signal } : {}) };
      const description = drafts.description(item.build_uuid), built = description?.manifest ?? null, made = description && port.made(description.manifest, description.read, call);
      const { plan } = plans.state(item.build_uuid), here = await port.actions(call), named = [...(plan?.uses ?? []).flatMap(use => "permission" in use ? [] : [use.capability_id]), ...((installed?.manifest ?? built)?.requires ?? []).map(({ capability_id }) => capability_id)];
      const actions = [...here, ...port.elsewhere(named.filter(id => !here.some(({ capability_id }) => capability_id === id)), call)];
      const uses = studioUses(plan, built, installed, { permission: name => port.permission(name), actions, ...(made ? { reasons: made.reasons } : {}) });
      const offers = installed ? await port.offers(item.plugin_uuid, call) : made?.offers;
      return { ...uses, ...(made ? { made: { pages: made.pages, does: made.does } } : {}), ...(offers ? { offers } : {}) };
    }),
    defineAction(pluginStudioActions.buildsList, (_caller, input) => ({ builds: drafts.builds(input.build_uuid) })),
    // In line with what is sent to the draft, and with its team stopped: nobody writes into the folder while it is swapped.
    defineAction(pluginStudioActions.buildsRestore, (caller, input) => inLine(input.build_uuid, async () => {
      const { build_uuid } = drafts.get(input.build_uuid), guard = callGuard(caller);
      drafts.keptBuild(build_uuid, input.version);
      await guard.beforeEffect();
      const work = async () => {
        await drafts.restoreSource(build_uuid, input.version, guard);
        return drafts.build(build_uuid, { signal: caller.signal, beforeEffect: caller.beforeEffect, words: null, own: true });
      };
      const team = ports.agent?.();
      const built = await (team ? team.whileStill(build_uuid, drafts.session(build_uuid), work) : work());
      // The person's own word: the version they went back to goes into what they try the way a better one does.
      if (built.ok) renews(build_uuid, caller, true);
      return answered(build_uuid, built, caller.locale ?? null);
    })),
    defineAction(pluginStudioActions.filesRead, async (_caller, input) => {
      const { draft: root } = drafts.folders(drafts.get(input.build_uuid).build_uuid);
      const files = await listDraftFiles(root);
      if (input.path === undefined) return { files };
      const text = await readDraftFile(root, input.path);
      if (text === null) throw studioErrors.file_missing("No such file in the draft", { key: "workbench.plugin-studio.error.file-missing" }, { path: input.path });
      return { files, text };
    }),
    defineAction(pluginStudioActions.qaPerson, async (caller, input) => {
      const { build_uuid, plugin_uuid } = drafts.get(input.build_uuid);
      const { bundle, version } = await drafts.package(build_uuid);
      await caller.beforeEffect();
      // No wait between observing the installation, checking the displayed build and saving the answer.
      const installed = ports.catalog?.()?.installed(plugin_uuid), state = stateOf(build_uuid, "use");
      if (input.version !== version || state.version !== version || !installed?.trial || installed.content !== input.content
        || !ports.trials?.()?.current({ build_uuid, plugin_uuid, bundle })) throw changed(build_uuid);
      const item = state.requirements.find(one => one.requirement_id === input.requirement_id);
      if (!item) throw studioErrors.requirement_unknown(`${input.requirement_id} is not on this draft's requirement list`, { key: "workbench.plugin-studio.error.requirement-unknown" }, { requirement_id: input.requirement_id });
      if (item.result !== "unverifiable") throw changed(build_uuid);
      qa.said(build_uuid, version, { requirement_id: input.requirement_id, result: input.result, ...(input.note === undefined ? {} : { note: input.note }) }, callGuard(caller).assertCurrent);
      return stateOf(build_uuid, "use");
    }),
    defineAction(pluginStudioActions.sessionSend, (caller, input) => inLine(input.build_uuid, async () => {
      caller.signal?.throwIfAborted();
      const item = drafts.get(input.build_uuid), port = agent();
      // Read under the draft before anything is sent: one it does not have, or that cannot be read, sends nothing.
      const files = await Promise.all((input.attachments ?? []).map(ref => attachments().read(item.build_uuid, ref as MaterialRef, caller.signal)));
      await caller.beforeEffect();
      const started = await asked(item.build_uuid, caller, finished => port.send({ draft: workOn(item), session_id: drafts.session(item.build_uuid), task: input.text, ...(input.request_id === undefined ? {} : { request_id: input.request_id }), files, person: isDirectPerson(caller), ...callOf(caller), finished }));
      try { await caller.beforeEffect(); }
      catch (error) {
        await port.control(started, { kind: "cancel" }).catch(() => undefined);
        throw error;
      }
      qa.anew(item.build_uuid);
      drafts.rememberSession(item.build_uuid, started.session_id);
      return started;
    })),
    defineAction(pluginStudioActions.attach, async (caller, input) => {
      const { build_uuid } = drafts.get(input.build_uuid), port = attachments();
      await caller.beforeEffect();
      const attachment = await port.attach(build_uuid, { file_name: input.file_name, data_base64: input.data_base64 }, caller.signal);
      const sheets = await sheetsIn(build_uuid, attachment, caller.signal);
      // Deleted while it was being kept: nothing of a draft that is gone stays.
      try { drafts.get(build_uuid); } catch (error) { await port.forget(build_uuid); throw error; }
      return { attachment, ...(sheets ? { sheets: sizes(sheets) } : {}) };
    }),
    defineAction(pluginStudioActions.typesFind, (_caller, { names, words }) => sdkDeclarations({ ...(names ? { names } : {}), ...(words ? { words } : {}) })),
    defineAction(pluginStudioActions.filesGiven, async (caller, input) => {
      const { build_uuid } = drafts.get(input.build_uuid);
      assertTeamOf(build_uuid);
      const files = attachments().given(build_uuid).map(({ title, kind }) => ({ name: title, kind }));
      if (input.file === undefined) return { files };
      const found = givenFile(build_uuid, input.file), { text } = await attachments().read(build_uuid, found.ref, caller.signal), sheets = await sheetsIn(build_uuid, found, caller.signal);
      return { files, ...(text === undefined ? {} : { text }), ...(sheets ? { sheets: sizes(sheets) } : {}) };
    }),
    defineAction(pluginStudioActions.sessionContinue, (caller, input) => inLine(input.build_uuid, async () => {
      caller.signal?.throwIfAborted();
      const item = drafts.get(input.build_uuid), sessionId = drafts.session(item.build_uuid);
      if (!sessionId) throw studioErrors.draft_missing("Draft has no builder session", { key: "workbench.plugin-studio.error.no-conversation" }, { build_uuid: item.build_uuid });
      const port = agent();
      await caller.beforeEffect();
      const started = await asked(item.build_uuid, caller, finished => port.resume(workOn(item), sessionId, { ...callOf(caller), finished }));
      if (started.run_id) {
        try { await caller.beforeEffect(); }
        catch (error) {
          await port.control({ session_id: started.session_id, run_id: started.run_id }, { kind: "cancel" }).catch(() => undefined);
          throw error;
        }
      }
      return started;
    })),
    defineAction(pluginStudioActions.sessionMaterials, () => {
      const speaker = agent().speaker();
      if (!speaker) throw studioErrors.draft_missing("The session belongs to no draft", { key: "workbench.plugin-studio.error.draft-missing" });
      return { materials: roundMaterials(drafts.get(speaker.build_uuid), stateOf(speaker.build_uuid), plans.state(speaker.build_uuid), drafts.rewritten(speaker.build_uuid)) };
    }),
    defineAction(pluginStudioActions.requirementsSave, async (caller, input) => {
      const { build_uuid } = drafts.get(input.build_uuid), theirs = turnOfFirstList(build_uuid) ?? turnOfLead(build_uuid);
      const speaker = theirs ?? (onlyOtherWays(build_uuid, input) ? undefined : leadInTurn(build_uuid, "The requirement list"));
      const uses = input.requirements.some(one => one.uses?.length) && ports.catalog?.() ? await callable({ locale: caller.locale ?? null, ...(caller.signal ? { signal: caller.signal } : {}) }) : undefined;
      const wrong = wrongWays(input.requirements, input.parts, STUDIO_MEMBERS.map(({ role_id }) => role_id), uses && new Map(uses.map(one => [one.capability_id, one])));
      // Said in the answer: a refusal reaches the model as its code and the fields it is about, and these are more than that.
      if (wrong.length) return { ...stateOf(build_uuid), not_saved: wrong };
      await caller.beforeEffect();
      qa.save(build_uuid, input.requirements, callGuard(caller).assertCurrent, { ...(input.look === undefined ? {} : { look: input.look }), ...(input.parts ? { parts: input.parts } : {}) });
      if (input.title !== undefined) drafts.rename(build_uuid, input.title);
      if (speaker) await agent().setGoal(speaker.session_id, speaker.words);
      return stateOf(build_uuid);
    }),
    defineAction(pluginStudioActions.requirementsGet, async (caller, input) => {
      const { build_uuid } = drafts.get(input.build_uuid);
      return isDirectPerson(caller) ? named(build_uuid, stateOf(build_uuid, "use", caller.locale ?? null), { locale: caller.locale ?? null, ...(caller.signal ? { signal: caller.signal } : {}) }) : stateOf(build_uuid);
    }),
    defineAction(pluginStudioActions.qaRecord, (caller, input) => checking(input.build_uuid, async () => {
      const { build_uuid } = drafts.get(input.build_uuid), member = speakerIn(build_uuid)?.member;
      if (member?.role_id !== PLUGIN_STUDIO_QA_ROLE_ID) throw studioErrors.qa_only("Only QA records what QA found", { key: "workbench.plugin-studio.error.qa-only" });
      const { version, findings } = input, service = sandbox(), own = sandboxed(caller, build_uuid);
      const requirements = qa.requirements(build_uuid), tables = imports.of(build_uuid), seen = new Set<string>(), problems: StudioQaProblem[] = [];
      const instance = service.running(own) === version ? service.instance(own) : null;
      // Who asks and what is asked about, which is no single finding's to put right: with either another, nothing more is run or recorded.
      const current = (started = instance !== null) => {
        callGuard(caller).assertCurrent();
        const now = speakerIn(build_uuid)?.member;
        if (drafts.version(build_uuid) !== version) throw studioErrors.qa_unfounded("The draft has another build", { key: "workbench.plugin-studio.error.qa-not-latest" }, { version });
        if (now?.role_id !== PLUGIN_STUDIO_QA_ROLE_ID || now.session_id !== member.session_id
          || started && (service.instance(own) !== instance || service.running(own) !== version)
          || !isDeepStrictEqual(qa.requirements(build_uuid), requirements)
          || !isDeepStrictEqual(imports.of(build_uuid), tables)) throw studioErrors.qa_unfounded("The requirement, table or sandbox changed during verification", { key: "workbench.plugin-studio.error.qa-changed" }, { version });
      };
      current();
      const manifest = drafts.description(build_uuid, "work")?.manifest, declared = manifest ?? {};
      /** Why a finding can be neither run nor recorded as it is written. A receipt the caller supplies is never copied into the record. */
      const wrong = ({ requirement_id, result, run }: typeof findings[number]): string | undefined => {
        const need = requirements.find(item => item.requirement_id === requirement_id);
        if (!need) return "It is not on the requirement list";
        if (seen.has(requirement_id)) return "Give one finding for each requirement";
        if (result !== "passed" && run) return "A run is for the host to judge: send it with result passed, or leave it out and say in evidence what you saw";
        if (!run && qa.measuredFailure(build_uuid, requirement_id, version)) return "The host measured this one on this build: run it again in place of writing over what it found";
        if (result !== "passed") return undefined;
        if (!run) return "A pass needs a run, the steps the host is to carry out now";
        return wrongWith(need, run, declared, own.tables !== undefined) ?? (instance === null ? "Your sandbox does not run this build: start it with plugin_builder.sandbox.test, set up what the run needs and send it again" : undefined);
      };
      await caller.beforeEffect();
      let over = false;
      for (const finding of findings) {
        const { requirement_id, run, evidence } = finding, unrecorded = (problem: string) => { problems.push({ requirement_id, recorded: false, problem }); };
        current(!over && instance !== null);
        const reason = wrong(finding) ?? (run && over ? "The plugin did not start again in an earlier run of this call, and its sandbox is over: start it anew" : undefined);
        seen.add(requirement_id);
        if (reason !== undefined) { unrecorded(reason); continue; }
        if (!run || instance === null) { qa.record(build_uuid, version, member.session_id, [finding], callGuard(caller).assertCurrent); continue; }
        const under = qa.begin(build_uuid, version, member.session_id, requirement_id, instance);
        let outcome: Verified;
        try {
          outcome = await verify(requirements.find(one => one.requirement_id === requirement_id)!, run, { own, sandbox: service, browser, current, signal: caller.signal, progress: steps => under.keep({ instance, steps }) });
        } catch (error) {
          // Cut off, it is left as under way: what it came to is not known, and no earlier pass stands for it.
          current();
          unrecorded(`It could not be carried out to its end: ${reasonOf(error)}`);
          continue;
        }
        const { steps, problem, unfit } = outcome;
        over = steps.some(({ kind, ok }) => kind === "reopen" && !ok);
        current(!over);
        if (unfit) { under.withdraw(); unrecorded(problem!); continue; }
        const passed = steps.every(({ ok }) => ok);
        under.keep({ instance, steps }, { result: passed ? "passed" : "failed", evidence: passed ? evidence : "" });
        if (problem !== undefined) problems.push({ requirement_id, recorded: true, problem });
      }
      const state = stateOf(build_uuid);
      for (const { requirement_id, stuck } of state.requirements) {
        const at = problems.findIndex(one => one.requirement_id === requirement_id), told = problems[at];
        if (!stuck || !seen.has(requirement_id) || told?.recorded === false) continue;
        const problem = `${told ? `${told.problem}\n` : ""}It failed in ${stuck} checks since the person last wrote or answered. It is theirs to settle now: tell the lead what was tried and what stands in its way, and check it no more`;
        problems.splice(told ? at : problems.length, 1, { requirement_id, recorded: true, problem });
      }
      return { ...state, ...(problems.length ? { problems } : {}) };
    })),
    defineAction(pluginStudioActions.qaLook, (caller, input) => checking(input.build_uuid, () => pageOr(caller, async () => {
      const { own, address, call } = await qaPage(caller, drafts.get(input.build_uuid).build_uuid);
      return qaView(own, await browser().look(own, address, { ...call, ...(input.language === undefined ? {} : { language: input.language }) }));
    }))),
    defineAction(pluginStudioActions.qaWatch, (_caller, input) => ({ view_url: ports.browser?.()?.viewOf(drafts.get(input.build_uuid).build_uuid) ?? null })),
    defineAction(pluginStudioActions.qaAct, (caller, input) => checking(input.build_uuid, () => pageOr(caller, async () => {
      const { build_uuid, ...step } = input, { own, address, call } = await qaPage(caller, drafts.get(build_uuid).build_uuid);
      await caller.beforeEffect();
      return qaView(own, await browser().act(own, address, step, call));
    }))),
    defineAction(pluginStudioActions.qaBrowserDownload, async caller => {
      await caller.beforeEffect();
      return browser().download(caller.signal);
    }),
    defineAction(pluginStudioActions.open, async (caller, { plugin_uuid }) => inLine(plugin_uuid, async () => {
      atTheirPage(caller);
      const there = drafts.of(plugin_uuid);
      if (there) return { draft: there };
      const installed = madeInStudio(home, plugin_uuid) ? catalog().package(plugin_uuid) : undefined;
      if (!installed) throw studioErrors.draft_missing("The person did not make this plugin here", { key: "workbench.plugin-studio.error.draft-missing" }, { plugin_uuid });
      return { draft: await drafts.create(installed.name, callGuard(caller), { plugin_uuid, bundle: installed.bundle }) };
    })),
    defineAction(pluginStudioActions.removalsAsk, async (caller, input) => {
      const { build_uuid, plugin_uuid } = drafts.get(input.build_uuid), speaker = speakerIn(build_uuid);
      if (!speaker || speaker.member) throw studioErrors.requirements_locked("Only the creation assistant asks the person", { key: "workbench.plugin-studio.error.requirements-locked" });
      const there = catalog().installed(plugin_uuid), parts = input.parts as readonly StudioPart[], has = new Set(catalog().parts(plugin_uuid, { locale: null }).map(partKey)), unknown = parts.filter(one => !has.has(partKey(one)));
      if (!there || unknown.length) throw studioErrors.control_invalid(`The installed version has no ${unknown.map(({ kind, id, of }) => `${kind} ${of ? `${of} ` : ""}${id}`).join(", ") || "such part: it is not installed"}`, { key: "common.error.invalid" });
      await caller.beforeEffect();
      // What they wanted back is asked about again only in a turn their own words began.
      removals.ask(build_uuid, there.content, parts, speaker.words !== null && speaker.theirs, callGuard(caller).assertCurrent);
      return { removed: removedFrom(build_uuid) };
    }),
    defineAction(pluginStudioActions.removalsGet, async (caller, input) => {
      atTheirPage(caller);
      const { build_uuid, plugin_uuid } = drafts.get(input.build_uuid), parts = removedFrom(build_uuid, "use", caller.locale ?? null), port = requirePort(ports.installed, () => studioErrors.not_installed("Installed plugins cannot be reached", { key: "common.error.unavailable" }));
      if (!parts.length) return { parts: [], not_open: [], unknown: [] };
      const [used, times] = await Promise.all([port.usedBy(caller, plugin_uuid), port.times(caller, plugin_uuid)]);
      return { not_open: used.not_open, unknown: used.unknown, parts: parts.map(one => ({ ...one, used_at: used.places.filter(place => usesPart(place, one)), times: one.kind === "action" && times ? times[one.id] ?? { person: 0, assistant: 0, others: 0 } : null })) };
    }),
    defineAction(pluginStudioActions.removalsDecide, async (caller, input) => {
      atTheirPage(caller);
      const { build_uuid, plugin_uuid } = drafts.get(input.build_uuid), there = catalog().installed(plugin_uuid);
      if (!there) throw studioErrors.not_installed("The draft is not installed yet", { key: "workbench.plugin-studio.error.not-installed" }, { build_uuid });
      await caller.beforeEffect();
      removals.decide(build_uuid, there.content, input.parts as readonly StudioPart[], input.agree ? "agreed" : "kept", callGuard(caller).assertCurrent);
      // It was all that the better version of what they try waited for.
      if (input.agree && !drafts.elsewhere(build_uuid) && !ports.agent?.()?.carries(build_uuid)) renews(build_uuid, caller);
      return { ok: true as const };
    }),
    defineAction(pluginStudioActions.updateTold, async (caller, input) => {
      atTheirPage(caller);
      const { build_uuid, plugin_uuid } = drafts.get(input.build_uuid), locale = caller.locale ?? null, there = ports.catalog?.()?.installed(plugin_uuid);
      await caller.beforeEffect();
      return { told: await replaces(build_uuid, locale, caller.signal) ? sandbox().readRehearsal(build_uuid, locale) : null, said: there ? drafts.saidSince(build_uuid, there.content) : [] };
    }),
    defineAction(pluginStudioActions.earlierGet, async (caller, input) => {
      atTheirPage(caller);
      const { plugin_uuid } = drafts.get(input.build_uuid), there = catalog().installed(plugin_uuid), port = requirePort(ports.installed, () => studioErrors.not_installed("Installed plugins cannot be reached", { key: "common.error.unavailable" }));
      // One on trial is kept or taken away instead, but for where it does not start: then going back is what there is to do.
      if (!there || there.trial && !there.stopped) return { earlier: null, follow: [] };
      const [earlier, { places }] = await Promise.all([port.earlier(caller, plugin_uuid), port.usedBy(caller, plugin_uuid)]);
      return { earlier, follow: places.filter(place => missesPart(place, there.manifest)) };
    }),
    defineAction(pluginStudioActions.qaCheck, () => {
      const speaker = agent().speaker();
      return { status: speaker ? studioTeamCheck(stateOf(speaker.build_uuid)) : "continue" as const };
    }),
    defineAction(pluginStudioActions.sessionGet, async (_caller, input) => {
      const sessionId = drafts.session(drafts.get(input.build_uuid).build_uuid);
      if (!sessionId) return { session: null, waits: null, resting: false, stopped: false };
      const [session, waits] = await Promise.all([agent().read(sessionId), agent().waits(input.build_uuid, sessionId)]);
      // The session only says that its latest turn asks something; what it asks is read where the turn is kept.
      const { latest_run: named } = session, latest = named?.awaiting_input.some(one => one.unavailable_code === "loading") ? await agent().round(named.ref) : named;
      return { session: latest ? { ...session, latest_run: await withCards(latest) } : session,
        waits: waits?.asks ? { ...waits, asks: await Promise.all(waits.asks.map(async one => ({ ...one, question: await withCard(one.question) }))) } : waits,
        resting: !agent().carries(input.build_uuid) && openWaits(waits ?? undefined).length > 0, stopped: await agent().stoppedBetween(sessionId) };
    }),
    defineAction(pluginStudioActions.sessionRound, async (_caller, input) => {
      const { build_uuid } = drafts.get(input.build_uuid), session_id = drafts.session(build_uuid);
      if (!session_id) throw studioErrors.draft_missing("Draft has no builder session", { key: "workbench.plugin-studio.error.no-conversation" }, { build_uuid });
      return { round: await withCards(await agent().round({ session_id, run_id: input.run_id })) };
    }),
    defineAction(pluginStudioActions.sessionControl, async (caller, input) => {
      caller.signal?.throwIfAborted();
      const item = drafts.get(input.build_uuid), sessionId = drafts.session(item.build_uuid), { control } = input;
      if (!sessionId) throw studioErrors.draft_missing("Draft has no builder session", { key: "workbench.plugin-studio.error.no-conversation" }, { build_uuid: input.build_uuid });
      const port = agent(), run = { session_id: sessionId, run_id: input.run_id }, { kind } = control;
      const act = () => {
        if (kind === "stop-waiting") return () => port.stopWork(item.build_uuid, sessionId, callOf(caller));
        // The person stops the work, not one turn of it: nobody of the team is left at it.
        if (kind === "stop" && isDirectPerson(caller)) return () => port.stopWork(item.build_uuid, sessionId, callOf(caller), input.run_id);
        if (kind !== "answer" && kind !== "take-up") { const given = runControl({ ...control, kind }); return () => port.control(run, given, callOf(caller)); }
        const given = personAnswer(caller, control), { subagent_id } = control;
        if (kind === "take-up") return () => asked(item.build_uuid, caller, finished => port.takeUp(workOn(item), run, given.pending_id, { ...callOf(caller), finished }));
        if (subagent_id === undefined) return () => port.control(run, given, callOf(caller));
        return async () => {
          if (!await port.answerMember(workOn(item), sessionId, subagent_id, given, callOf(caller))) throw studioErrors.control_invalid("The member's question is closed", { key: "common.agent.question.closed" });
        };
      };
      const perform = act();
      await caller.beforeEffect();
      await perform();
      if (kind === "answer" || kind === "take-up") qa.anew(item.build_uuid);
      return { ok: true as const };
    }),
    defineAction(pluginStudioActions.sandboxTest, async (caller, input) => {
      caller.signal?.throwIfAborted();
      const report = await sandbox().start({ ...sandboxed(caller, input.build_uuid), ...(input.without?.length ? { without: input.without } : {}) }, caller.signal), instead = report.ok ? await replaces(drafts.get(input.build_uuid).build_uuid, caller.locale ?? null, caller.signal) : undefined;
      return instead ? { ...report, replaces: instead } : report;
    }),
    defineAction(pluginStudioActions.tablesPlace, async (caller, input) => {
      const { build_uuid } = drafts.get(input.build_uuid);
      assertTeamOf(build_uuid);
      const { ref, ...given } = givenFile(build_uuid, input.file), sheets = await sheetsIn(build_uuid, { ref, ...given }, caller.signal);
      const sheet = input.sheet === undefined ? sheets?.length === 1 ? sheets[0] : undefined : sheets?.find(({ name }) => name === input.sheet);
      // Why it did not go in is an answer: a refusal reaches the model as its code alone, and it would not know what to mend.
      const not = (problem: string): StudioSandboxPlaced => ({ sheet: sheet?.name ?? input.sheet ?? "", given: sheet?.rows.length ?? 0, problem });
      if (!sheet) return not(sheets?.length ? `Name one of its sheets: ${sheets.map(({ name }) => name).join(", ")}` : "The file is not a table");
      await caller.beforeEffect();
      const own = sandboxed(caller, build_uuid), runs = sandbox().running(own);
      // One that still runs an earlier build has none of the actions this one brings.
      if (runs !== null && runs !== drafts.version(build_uuid)) {
        const { ok, problems } = await sandbox().start(own, caller.signal);
        if (!ok) return not(problems.map(({ text, stack }) => stack ?? text).join("\n"));
      }
      const all = imports.all(build_uuid), offered = offeredBy(drafts.description(build_uuid, "work")?.manifest), { take, progress, remove } = input;
      const tableOf = (one: StudioTableSheet, actions: Pick<StudioTable, "take" | "progress" | "remove">): StudioTable => ({ import_id: importIdOf(input.file, one, actions.take), file: input.file, ref, sheet: one.name, ...actions });
      const main = { sheet, table: tableOf(sheet, { take, progress, remove }), place: { sheets: sheets!.map(({ name }) => name), instead: input.instead_of } as StudioPlace | undefined };
      // The other sheets of an earlier file by this name come along where they changed, or they would be as they were in what is a whole workbook to the person.
      const left_out: { sheet: string; reason: string }[] = [];
      const along = earlierSheets(all, main.table).flatMap(({ sheet: named, import_id, take, progress, remove }) => {
        const same = named === sheet.name || named === input.instead_of ? undefined : sheets!.find(({ name }) => name === named), gone = [take, progress, remove].filter(id => !offered.has(id));
        // What takes it by another name now, or whether anything is to, is for nobody to guess at: it might be another kind of table.
        if (same && gone.length) left_out.push({ sheet: named, reason: `The latest build has no ${gone.join(", ")}: put it in by itself with the actions the build has for it, or leave it out if the plugin is no longer to keep it` });
        return same && !gone.length ? [{ sheet: same, table: tableOf(same, { take, progress, remove }), place: undefined, stands: import_id === importIdOf(input.file, same, take) }] : [];
      });
      for (const name of new Set(all.flatMap(one => one.past && one.heir === undefined && one.file === input.file && one.sheet !== sheet.name && one.sheet !== input.instead_of ? [one.sheet] : []))) {
        if (sheets!.some(one => one.name === name)) left_out.push({ sheet: name, reason: "It was gone from the file and is in it again, and is not put to use: put it in as well, or what it had in the plugin goes" });
      }
      const into = (where: SandboxDraftRef) => orThrow((capability_id, given) => sandbox().invoke(where, { capability_id, input: given }, caller.signal));
      const used: { sheet: StudioTableSheet; table: StudioTable; place: StudioPlace | undefined }[] = [main];
      const put = async (one: typeof used[number], where: SandboxDraftRef, tried: boolean) => {
        const { sheet: rows, table } = one, call = into(where);
        // A sandbox may have started with the earlier file by this name: that goes as this one comes. What went by actions this build does not have is in none of its sandboxes.
        const then = [...used.filter(other => other !== one), one].reduce((now, { table, place }) => inPlaceOf(now, table, place), all), earlier = then.filter(one => one.past && one.file === table.file && one.by.some(({ progress }) => offered.has(progress)));
        for (const { by } of (await waysOut(earlier, () => true, everKnown(then), offered, call)).out) if (by) await takeOut(by, call);
        return placeSheet(rows, table, call, { tried, ...(caller.signal ? { signal: caller.signal } : {}) });
      };
      let placed: StudioImported;
      try { placed = await put(main, own, true); }
      catch (error) { caller.signal?.throwIfAborted(); return not(reasonOf(error)); }
      const also: StudioImported[] = [];
      for (const one of along) {
        if (!one.stands) {
          try { also.push(await put(one, own, true)); }
          catch (error) { caller.signal?.throwIfAborted(); left_out.push({ sheet: one.table.sheet, reason: reasonOf(error) }); continue; }
        }
        used.push(one);
      }
      await caller.beforeEffect();
      imports.keep(build_uuid, used, callGuard(caller).assertCurrent);
      // The person may have this very build open, in a sandbox of their own: their rows come in while they look, not at its next start.
      const theirs = { ...own, conversation: PERSON_SANDBOX };
      if (own.conversation !== PERSON_SANDBOX && sandbox().running(theirs) === sandbox().running(own)) for (const one of used) await put(one, theirs, false).catch((error: unknown) => {
        caller.signal?.throwIfAborted();
        throw studioErrors.import_failed(reasonOf(error), { key: "workbench.plugin-studio.error.import-failed" }, { reason: error instanceof ImportProblem ? error.reason : "refused" });
      });
      const now = imports.all(build_uuid), bring_back = [...new Set(outgoing(now, input.file, table => takenBy(offered, table)).flatMap(one => !heirOf(now, one) || one.by.some(({ progress, remove }) => offered.has(progress) && offered.has(remove)) ? [] : [one.by.at(-1)!.progress, one.by.at(-1)!.remove]))];
      return { ...placed, ...(also.length ? { also } : {}), ...(left_out.length ? { left_out } : {}), ...(bring_back.length ? { bring_back } : {}) };
    }),
    defineAction(pluginStudioActions.tablesMove, async (caller, input) => {
      const { build_uuid, plugin_uuid } = drafts.get(input.build_uuid), port = requirePort(ports.installed, () => studioErrors.not_installed("Installed plugins cannot be reached", { key: "common.error.unavailable" }));
      const there = catalog().installed(plugin_uuid);
      if (!there) throw studioErrors.not_installed("The draft is not installed yet", { key: "workbench.plugin-studio.error.not-installed" }, { build_uuid });
      const offered = offeredBy(there.manifest), replace = new Set(input.replace);
      const sheets: StudioImported[] = [], stays = new Map<string, StudioImport>();
      const call = async (capability_id: string, given: unknown) => { await caller.beforeEffect(); return port.call(caller, plugin_uuid, capability_id, given); };
      const seen = new Set<string>();
      let problem: ImportProblem | undefined;
      // Read again for each: the team may put a corrected one to use while a long one goes in, and what is no longer put to use stays out.
      for (;;) {
        const all = imports.all(build_uuid), item = all.find(({ import_id, past }) => !past && !seen.has(import_id));
        if (!item) break;
        seen.add(item.import_id);
        // What is installed takes no such table, for it is an earlier version or the plugin is no longer to keep it: the others go in all the same.
        if (!takenBy(offered, item)) continue;
        const sheet = await sheetOf(build_uuid, item, caller.signal), known = everKnown(all), earlier = outgoing(all, item.file, table => takenBy(offered, table));
        try {
          // What they made of the earlier file since would go with it: that is theirs to say, for this very file and all of its sheets.
          let waits = false;
          if (!replace.has(item.file)) for (const one of earlier) waits ||= await whereIs(one, known, offered, call) !== "out";
          if (waits) continue;
          const { out, left } = await waysOut(earlier, one => !!heirOf(all, one), known, offered, call);
          if (!imports.begin(build_uuid, item, callGuard(caller).assertCurrent)) continue;
          for (const { import_id, by } of out) {
            if (by) await takeOut(by, call);
            imports.out(build_uuid, import_id, callGuard(caller).assertCurrent);
          }
          for (const one of left) stays.set(one.import_id, one);
          sheets.push(await placeSheet(sheet, item, call, caller.signal ? { signal: caller.signal } : {}));
          imports.moved(build_uuid, item, callGuard(caller).assertCurrent);
        } catch (error) {
          if (!(error instanceof ImportProblem)) throw error;
          // The others are none the worse for it, and go in.
          problem ??= error;
        }
      }
      if (problem) throw studioErrors.import_failed(problem.message, { key: problem.reason === "removes" ? "workbench.plugin-studio.error.import-removes" : "workbench.plugin-studio.error.import-failed" }, { reason: problem.reason });
      // They count as told once they are: cut off before this, the next call says it.
      if (stays.size) imports.left(build_uuid, stays, callGuard(caller).assertCurrent);
      return { sheets, ...(stays.size ? { left_in: [...stays.values()].map(({ sheet }) => sheet) } : {}) };
    }),
    defineAction(pluginStudioActions.sandboxInvoke, async (caller, input) => {
      caller.signal?.throwIfAborted();
      return sandbox().invoke(sandboxed(caller, input.build_uuid), { capability_id: input.capability_id, ...(input.plugin_uuid === undefined ? {} : { provider_id: input.plugin_uuid }), input: input.input ?? {} }, caller.signal);
    }),
    defineAction(pluginStudioActions.sandboxPreview, async (caller, input) => {
      caller.signal?.throwIfAborted();
      return sandbox().preview(sandboxed(caller, input.build_uuid), caller.signal);
    }),
    defineAction(pluginStudioActions.spacesList, async (caller, input) => {
      atTheirPage(caller);
      return { spaces: await sandbox().spaces(inUse(caller, input.build_uuid)) };
    }),
    defineAction(pluginStudioActions.spacesTry, async (caller, input) => {
      atTheirPage(caller);
      const own = inUse(caller, input.build_uuid);
      await caller.beforeEffect();
      return sandbox().trySpace(own, input.space, input.again === true, caller.signal);
    }),
    defineAction(pluginStudioActions.spacesLeave, async (caller, input) => {
      atTheirPage(caller);
      const { build_uuid } = drafts.get(input.build_uuid);
      await caller.beforeEffect();
      await sandbox().leaveSpace(build_uuid, input.space);
      return { ok: true as const };
    }),
    defineAction(pluginStudioActions.spacesJoin, async (caller, input) => {
      atTheirPage(caller);
      const { build_uuid, plugin_uuid } = drafts.get(input.build_uuid), port = requirePort(ports.installed, () => studioErrors.not_installed("Installed plugins cannot be reached", { key: "common.error.unavailable" }));
      if (!catalog().installed(plugin_uuid)) throw studioErrors.not_installed("The draft is not installed yet", { key: "workbench.plugin-studio.error.not-installed" }, { build_uuid });
      await caller.beforeEffect();
      await port.join(caller, plugin_uuid, input.space);
      return { ok: true as const };
    }),
    defineAction(pluginStudioActions.sandboxReset, async (caller, input) => {
      caller.signal?.throwIfAborted();
      await sandbox().reset(sandboxed(caller, input.build_uuid));
      return { ok: true as const };
    }),
    defineAction(pluginStudioActions.package, async (_caller, { build_uuid }) => {
      const { bundle, build_ok, version } = await drafts.package(build_uuid), qa = stateOf(build_uuid, "use");
      if (qa.version !== version) throw changed(build_uuid);
      return { bundle, build_ok, qa };
    }),
    defineAction(pluginStudioActions.settingsGet, (_caller, input) => view(readStudioSettings(home), input.role_id)),
    defineAction(pluginStudioActions.settingsSave, (caller, input) => {
      caller.signal?.throwIfAborted();
      return view(saveStudioSettings(home, input.settings as PluginStudioAdvancedSettings));
    }),
    defineAction(pluginStudioActions.settingsReset, caller => {
      caller.signal?.throwIfAborted();
      resetStudioSettings(home);
      return view(readStudioSettings(home));
    }),
  ];
  return {
    provider: { provider_id: PLUGIN_STUDIO_PROVIDER_ID, title: "Plugin Studio", title_text: { owner: "workbench", key: "workbench.provider.plugin-studio" }, kind: "system" },
    definitions: bound.map(item => item.definition as ActionDefinition),
    handlers: bound.map(item => item.handler),
  };
}
