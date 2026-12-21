export {
  MemoryService, applies, characterOwner, SIGNAL_THRESHOLD,
  type MemoryBackendEntry, type MemoryBackendPort, type MemoryCaller, type MemoryServicePorts, type MemoryProposal, type MemoryLearned,
} from "./service.js";
export { memoryDuplicateState } from "./mutations.js";
export { memoryErrors, type MemoryErrorCode } from "./support.js";
export { purgeProjectMemories, type MemoryForgettingPhase } from "./forgetting.js";
export { MEMORY_GATE_POLICY, MEMORY_GATE_VERSION, MEMORY_GATE_RULE, MEMORY_UPKEEP_POLICY, MEMORY_UPKEEP_VERSION, MEMORY_UPKEEP_RULE,
  callerClassAllowed, memoryClassReadAllowed, memoryClassReadPossible, memoryClassFormationAllowed } from "./policy.js";
export {
  defaultPrefs, completePrefs, isCompletePrefs, consumerAccess, formationAllowed, CONSUMER_LABELS,
  PLUGIN_DEFAULT_KINDS, PLUGIN_PROJECT_DEFAULT_KINDS, pluginDefaultKinds,
  savePreferenceLayer, MEMORY_SETTING_KEYS, memorySettingActions, memorySettingHandlers, memorySettingOwner, decodePreferenceSetting,
} from "./preferences.js";
export { sameText, sameWords, looksLikeInstruction } from "./text.js";
export { DO_NOT_REMEMBER, quotedFrom, theirMessage, theirWords } from "./spoken.js";
export {
  prepareMemoryExtraction, projectMemoryExtractionDrafts,
  type MemoryExtractionModelDraft, type PreparedMemoryExtraction,
} from "./formation.js";
export {
  memoryObjectKey, memoryUpkeepSlots, parseMemoryTidyPairs, queueMemoryUpkeep, readerOutcome, runMemoryUpkeepTask,
  type MemoryUpkeepSlot, type QueueMemoryUpkeepInput,
} from "./upkeep.js";
export type { MemoryPageLimits } from "./scope-commands.js";
export {
  parseMemoryForgetting, serializeMemoryForgetting, mergeMemoryForgetting, inspectMemoryForgetting,
  initializeMemoryForgetting, openMemoryForgetting, MEMORY_FORGETTING_HOME_STORE,
} from "./storage/memory-forgetting.js";
export {
  openMemoryLedger, hasMemoryLedger, MEMORY_LEDGER_STORE, MEMORY_LEDGER_BASELINE, MEMORY_LEDGER_HOME_TABLES,
} from "./storage/memory-ledger.js";
