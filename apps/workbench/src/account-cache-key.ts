import type { UserView } from "@molis-ai/molis-work-contracts/services/account";

/**
 * The page-status identity: a projection of the one contract user (`UserView`), never a second user record.
 * The Home account API returns the same contract user through `AccountView`; this type only narrows the fields the
 * page status needs, so a field can never be assembled differently on the two read paths.
 */
export type AccountIdentity = Readonly<Pick<UserView, "userId" | "displayName" | "email"> & { applicationId?: string }>;

/** Shared by first-paint preference reads and the live account cache owner. */
export function accountCachePrefix(scope: string): string {
  return 'molis-account-cache:' + encodeURIComponent(scope) + ':';
}

/**
 * The Host-provided page-session scope: the one place browser code reads it from the `molis-work-page-session`
 * meta (the proof's second component). Cache partitioning and stale-account detection both use this value, so
 * its extraction must not be copied into each consumer. A page without it has no proven account partition; that
 * is a refusal, not an empty scope (`account-transition.ts` fails closed).
 */
export function pageSessionScope(metaContent: string | null | undefined): string | null {
  const scope = metaContent?.split('.')[1];
  return scope ? scope : null;
}

/**
 * Whose drafts the page keeps: the person and the space they are in, the same after every start and sign-in, unlike the scope. The local
 * space's scope never changes, so it names its drafts itself.
 */
export function pageDraftScope(metaContent: string | null | undefined): string | null {
  return metaContent?.split('.')[3] || pageSessionScope(metaContent);
}

/** User-saved copies persist across sign-outs, separate from unsubmitted drafts. */
export const SAVED_PAGE_CACHE = "molis-plugin-page:saved:";

/** The account cache owner for one page: partitioned when the Host gave a scope, otherwise refusing (fail closed). */
export interface AccountCacheOwner {
  /** Deletes the page's copies. What the person typed and has not sent goes too when they agreed to that (`agreed`), else it stays for them. */
  clear(agreed?: boolean): Promise<void>;
  hasDrafts(): Promise<boolean>;
}

/** A page without the Host-provided page-session scope cannot prove which account partition it owns. */
export const ACCOUNT_CACHE_SCOPE_MISSING = 'ACCOUNT_CACHE_SCOPE_MISSING';
export function missingAccountCacheScope(): Error { return new Error(ACCOUNT_CACHE_SCOPE_MISSING); }

/**
 * `install` is the browser's real Storage/CacheStorage partition owner. Without the Host scope account preparation
 * and revocation must be refused rather than silently leaving all browser data under the shared keys.
 */
export function accountCacheOwner(scope: string | null, install: (scope: string) => AccountCacheOwner): AccountCacheOwner {
  if (!scope) {
    const refuse = () => Promise.reject(missingAccountCacheScope());
    return { clear: refuse, hasDrafts: refuse };
  }
  return install(scope);
}
