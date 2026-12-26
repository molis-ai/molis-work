import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { executorHandedActions } from "@molis-ai/molis-work-contracts/services/executor-handed";
import { assistantScheduledActions } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { ARTIFACT_ACTIONS } from "@molis-ai/molis-work-module-artifacts";
import { CHARACTERS_ACTIONS } from "@molis-ai/molis-work-module-characters";
import { memorySettingOwner } from "@molis-ai/molis-work-service-memory";
import { observationSettingOwner } from "@molis-ai/molis-work-service-observation";
import {
  ASSISTANT_FOLLOW_UP_ACTIONS,
  ASSISTANT_LINE_ACTIONS,
  ASSISTANT_METHOD_ACTIONS,
  ASSISTANT_TASK_TABLE_ACTION,
  assistantRelatedAction,
  assistantThreadActions,
} from "./assistant/assistant-line-actions.js";
import { ASSISTANT_CONVERSATION_ACTIONS, ASSISTANT_WORK_LINE_ACTIONS } from "./assistant/assistant-work-line.js";
import { assistantRunningActions } from "./assistant/assistant-running.js";
import { assistantSearchAction } from "./assistant/assistant-search.js";
import { assistantSettingOwner } from "./assistant/assistant-setting-records.js";
import { computerRecordActions } from "./computer/computer-record-source.js";
import { HOME_PROVIDER_DEFINITIONS, HOME_JUDGMENT_USES } from "./home-actions.js";
import { modelSettingOwner } from "@molis-ai/molis-work-service-models";
import { PROJECT_GUIDANCE_DEFINITIONS } from "./project-guidance-actions.js";
import { RUNTIME_SETTING_DEFINITIONS, projectRuntimeSettingOwner } from "./project-guidance-actions.js";
import { PROJECT_WORKSPACE_DEFINITIONS } from "./project-workspace-actions.js";
import { SURFACE_ACTION_DEFINITIONS } from "./surface-actions.js";
import { SYSTEM_MATERIALS_DEFINITIONS } from "./system-materials-actions.js";

type Identity = Pick<ActionDefinition, "capability_id">;

/**
 * Every action the platform's own providers register after the Host is constructed, each read from the constant its provider registers
 * (batch 113 W1-f): the project's platform providers, registered when a project opens, and the Home's providers that register later than
 * the Host's construction (the Assistant's rules, threads, related work and line actions, when the Assistant starts; the computer records,
 * when the Home's computer use starts). The Host reserves them before any provider registers (`CapabilityRegistry.reserve`): a plugin of
 * either level, a Home instance or a partition woken before the platform cannot take one of these identities and receive the calls that
 * name no provider. Until the platform registers one, a call to it is `actions.missing`. One list holds both levels, as `reserve` binds
 * neither a provider nor a scope. Providers the Host registers while it is constructed (the agent host's tools and grants, memory, the
 * Home's own) need no entry: a fresh Host's `status().capabilities` already lists them, before any plugin can start; whatever registers
 * later must be here, which the guard test checks. Identities named at run time (external connections' MCP tools, judgment rules' published
 * functions, `sdk.artifacts.<install>.*`) are not listed.
 *
 * Read when the Host is constructed, not when this module loads: several providers' modules import back into `project-host`, so a
 * top-level list would read a provider's constant before its module has run, depending on which module an entry loads first.
 */
export const platformActions = (): readonly Identity[] => [
  ...SURFACE_ACTION_DEFINITIONS, ...RUNTIME_SETTING_DEFINITIONS, ...PROJECT_WORKSPACE_DEFINITIONS, ...ARTIFACT_ACTIONS, ...SYSTEM_MATERIALS_DEFINITIONS,
  ...PROJECT_GUIDANCE_DEFINITIONS, ...CHARACTERS_ACTIONS, ...HOME_PROVIDER_DEFINITIONS,
  ...Object.values(ASSISTANT_FOLLOW_UP_ACTIONS), ...Object.values(ASSISTANT_METHOD_ACTIONS),
  ...Object.values(assistantThreadActions), ...Object.values(assistantScheduledActions), ...Object.values(executorHandedActions), assistantRelatedAction, assistantSearchAction, ...Object.values(assistantRunningActions),
  ...Object.values(ASSISTANT_LINE_ACTIONS), ASSISTANT_TASK_TABLE_ACTION, ...Object.values(ASSISTANT_WORK_LINE_ACTIONS), ...Object.values(ASSISTANT_CONVERSATION_ACTIONS), ...Object.values(computerRecordActions),
];

/**
 * Every judgment use the platform's own providers declare, reserved the same way (`ActionService.reserveJudgmentUses`): plugins' uses of
 * one id coexist, each its own (user decision 94), but a plugin cannot declare one of these. Read when the Host is constructed, like the
 * actions.
 */
export const platformJudgmentUses = (): readonly string[] => HOME_JUDGMENT_USES.map(use => use.use_id);

/** The same host declarations reserve setting keys at installation and identify them in the live action directory. */
export const systemSettingOwners = [projectRuntimeSettingOwner, observationSettingOwner, memorySettingOwner, assistantSettingOwner, modelSettingOwner];
