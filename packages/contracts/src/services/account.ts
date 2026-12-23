import type { AccountView, ClientEnvironmentConfig } from "../platform/shared-helpers.js";
export type { AccountView, AuditEvent, Invitation, LoginCapabilities, LoginMethodsView, Membership, OwnershipTransfer, PlatformTenantView, ProductReauthenticationRequest, ProductTransactionRequest, ProfileUpdateRequest, Scope as AccountScope, SessionView, TenantCreationPolicyView, TenantView, UserView } from "../platform/shared-helpers.js";

/** Trusted Host configuration, never supplied by an HTTP request or action input. */
export type AccountEnvironmentConfig = ClientEnvironmentConfig & { readonly applicationId: string };

/** Resolves only inside this Host's Home/issuer credential store. No raw token leaves that boundary. */
export interface AccountCredentialReference {
  readonly secretRef: string;
  readonly issuer: string;
  readonly environmentId: string;
  readonly applicationId: string;
  readonly clientId: string;
  readonly userId: string;
  readonly sessionId: string;
}

export interface AccountCallControl {
  /** Synchronous owner check of original Home/session epoch and invocation authority. */
  readonly assertCurrent: () => void;
  readonly signal?: AbortSignal;
  /**
   * `assertCurrent` without the question whether the caller is still waiting (its page closed or reloaded). A shared refresh of the
   * sign-in goes on while someone who asked for it still has this. Left out, leaving counts as losing it.
   */
  readonly authority?: () => void;
  /** Action authority checkpoint immediately before external effects. */
  readonly beforeEffect?: () => Promise<void>;
  /** Private authentication protocol only; not accepted by ordinary account actions. */
  readonly initiatorProofRef?: string;
}

/** Fixed-operation input for trusted Host code; this is not a browser/Agent proxy contract. */
export interface AccountOperationInput {
  readonly params?: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string | number>>;
  readonly body?: unknown;
  readonly idempotencyKey?: string;
}

export interface AccountEnvelope { readonly requestId: string; readonly data: unknown }

export interface AccountService {
  readSession(control: AccountCallControl): Promise<AccountView>;
  /** Central fixed operations; credential orchestration stays in the Host, never the action directory. */
  invoke(operationId: string, input: AccountOperationInput, control: AccountCallControl): Promise<AccountEnvelope>;
}
