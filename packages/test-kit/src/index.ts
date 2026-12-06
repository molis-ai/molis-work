export {
  APP_IMPORT_ALLOWLIST,
  PLUGIN_MODULE_IMPORT_ALLOWLIST,
  PRIVATE_UI_EXEMPT_PLUGINS,
  evaluateImportBoundary,
  extractImportSpecifiers,
  findDependencyCycles,
  unusedLayerExceptions,
} from "./boundaries.js";
export type {
  BoundaryPackage,
  BoundaryPackageKind,
  BoundaryViolation,
  BoundaryViolationCode,
  ImportObservation,
} from "./boundaries.js";

export { actionViewFor, fakeActionClient, fakeBoundActionClient } from "./action-fakes.js";
export {
  IsolatedHostBoundaryError,
  createIsolatedPluginHarness,
} from "./isolated-plugin-host.js";
export type {
  IsolatedActionStub,
  IsolatedPluginDefinition,
  IsolatedPluginHarness,
  IsolatedPluginHarnessOptions,
  IsolatedPluginRuntime,
} from "./isolated-plugin-host.js";
export { loopbackModel } from "./loopback-model.js";
export type { LoopbackModelAnswer, LoopbackModelRequest } from "./loopback-model.js";

/** F2 created the package boundary; F3 adds the first real, business-neutral capability; the `./browser` subpath adds the Chrome driver and `./local-host-http` the Host HTTP client. */
