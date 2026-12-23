export {
  createAccountService,
  type AccountServicePorts,
  parseAccountEnvironment,
  accountErrors,
  centralAccountOperationForProduct,
} from "./client.js";
export { validateNamed as validateAccountContract } from "./upstream/validate.js";
export { createAccountSessionManager } from "./session-manager.js";
export type {
  AccountLoginAttempt,
  AccountLogoutResult,
  AccountLogoutScope,
  AccountSessionManager,
  AccountSessionManagerPorts,
  AccountSessionStorage,
} from "./session-state.js";
export { createAccountAuthentication, type AccountAuthenticationOptions } from "./authentication.js";
export {
  accountActions,
  accountActionProvider,
  ACCOUNT_PROVIDER_ID,
  ACCOUNT_PERMISSIONS,
  accountManagementActions,
  matchAccountManagementRoute,
} from "./actions.js";
