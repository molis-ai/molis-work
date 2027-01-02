/** In-memory test doubles for Plugin Runtime repositories and consent ledger; production uses SQLite/PermissionConsentLedger. */
export { MemoryPluginConsentLedger } from "./consent-ledger.js";
export { MemoryPluginEventsRepository } from "./event-repository.js";
export { portArtifactId } from "./services.js";
export { MemoryPluginWiringRepository } from "./wiring-repository.js";
