/** Shared execution and declaration checks. Root and subpath export the same implementations. */
export { createExecutionLifetime, untilAborted } from "./execution-lifetime.js";
export { isAbortError } from "./errors.js";
export { inspectActionDeclarations } from "./action-declarations.js";
export { inspectActionCrossReferences } from "./action-cross-references.js";
