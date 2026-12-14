export { MemoryService, applies, characterOwner, SIGNAL_THRESHOLD,
  type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller, type MemoryServicePorts, type MemoryProposal, type MemoryLearned } from "./service.js";
export { memoryDuplicateState } from "./duplicates.js";
export { memoryErrors, type MemoryErrorCode } from "./errors.js";
export type { MemoryForgettingPhase } from "./forgetting.js";
export { MEMORY_GATE_POLICY, MEMORY_GATE_VERSION, MEMORY_GATE_RULE, MEMORY_UPKEEP_POLICY, MEMORY_UPKEEP_VERSION, MEMORY_UPKEEP_RULE } from "./policy.js";
export { purgeProjectMemories } from "./purge-project.js";
export { defaultPrefs, completePrefs, isCompletePrefs, consumerAccess, formationAllowed, CONSUMER_LABELS, PLUGIN_DEFAULT_KINDS, PLUGIN_PROJECT_DEFAULT_KINDS, pluginDefaultKinds } from "./prefs.js";
export { sameText, sameWords, looksLikeInstruction } from "./text.js";
export { DO_NOT_REMEMBER, quotedFrom, theirMessage, theirWords } from "./spoken.js";

export type { MemoryPageLimits } from "./management-pages.js";

export { callerClassAllowed, memoryClassReadAllowed, memoryClassReadPossible, memoryClassFormationAllowed } from "./class-restrictions.js";
export { savePreferenceLayer } from "./preference-layers.js";
export { MEMORY_SETTING_KEYS, memorySettingActions, memorySettingHandlers, memorySettingOwner } from "./preference-settings.js";
export { decodePreferenceSetting } from "./preference-setting-value.js";
export { parseMemoryForgetting, serializeMemoryForgetting, mergeMemoryForgetting, inspectMemoryForgetting,
  initializeMemoryForgetting, openMemoryForgetting, MEMORY_FORGETTING_HOME_STORE } from "./storage/memory-forgetting.js";
export { openMemoryLedger, hasMemoryLedger, MEMORY_LEDGER_STORE, MEMORY_LEDGER_BASELINE, MEMORY_LEDGER_HOME_TABLES } from "./storage/memory-ledger.js";
