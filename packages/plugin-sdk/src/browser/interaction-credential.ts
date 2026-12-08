/** Re-export from the self-contained browser entrypoint so `dist/browser.js` stays import-free. */
export {
  INTERACTION_CLAIM_PREFIX,
  INTERACTION_CREDENTIAL_TTL_MS,
  createInteractionCredentialIssuer,
  createInteractionCredentialWallet,
  type InteractionCredential,
  type InteractionCredentialIssuer,
  type InteractionCredentialIssuerOptions,
  type InteractionCredentialWallet,
} from "../browser.js";
