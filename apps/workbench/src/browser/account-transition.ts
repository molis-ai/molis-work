import { installAccountCache } from './account-cache.js';
import { accountCacheOwner, missingAccountCacheScope } from '../account-cache-owner.js';
import { pageSessionScope } from '../account-cache-key.js';
import { flushTypedDrafts } from './page-drafts.js';
/**
 * How long a preparation waits for drafts to be saved: the one deadline for handed saves (`molis-work:draft-flush` waitUntil) and for
 * views that do not answer, set by the top document only (a nested carrier is one of its pages). Past it a reload ends as if typed
 * text were not kept (the language switch asks the person first) and an account change is refused as a draft that could not be saved
 * (the person stays signed in and may retry); results that come later are ignored.
 */
const DRAFT_SAVE_DEADLINE_MS = 10000;
/** Why the page is prepared: the account changes, or the page loads again in the same account (a language change). */
export type TransitionPurpose = 'account' | 'reload';
interface AccountTransition {
  readonly preparing: boolean;
  page(root: HTMLElement, flush: (purpose: TransitionPurpose) => Promise<boolean | void>, dispose: () => void | Promise<void>, resume: () => void): () => void;
  changed(listener: () => void): () => void;
  /** Locks the page and saves every view's drafts; true when a view still holds typed text it does not keep across a reload. */
  prepare(purpose?: TransitionPurpose): Promise<boolean>;
  hasDrafts(): Promise<boolean>;
  lock(): void;
  resume(): void;
  invalidate(clearCache?: boolean): Promise<void>;
}
declare global { var molisWorkAccountTransition: AccountTransition | undefined; interface Window { molisWorkAccountTransition?: AccountTransition } }

/**
 * Account controls and opaque-frame transport are separate bundles in the same trusted document.
 * `options.scope` is only for tests and embedded carriers that already hold the Host page-session scope; a page
 * that does not carry the Host meta is the refusal case in `account-cache.ts` (fail closed, never a silent no-op).
 */
export function accountTransition(options?: { scope?: string | null }): AccountTransition {
  if (globalThis.molisWorkAccountTransition) return globalThis.molisWorkAccountTransition;
  const pages = new Map<HTMLElement, {flush(purpose: TransitionPurpose): Promise<boolean | void>; dispose(): void | Promise<void>; resume(): void}>();
  const listeners = new Set<() => void>();
  const changed = () => { for (const listener of listeners) listener(); };
  const inert = new Map<HTMLElement, boolean>();
  // A locked node's own owner may change its inert while the page is prepared (a side view's root is inert until its plugin is
  // ready, side-view-document.ts): the node stays locked, and resume gives back what the owner set last, not what it was at lock.
  const owned = (records: MutationRecord[]) => {
    for (const node of new Set(records.map(record => record.target))) if (node instanceof HTMLElement && inert.has(node)) { inert.set(node, node.inert); node.inert = true; }
    owners.takeRecords();
  };
  const owners = new MutationObserver(owned);
  const scope = options && 'scope' in options ? options.scope ?? null
    : pageSessionScope(document.querySelector<HTMLMetaElement>('meta[name="molis-work-page-session"]')?.content);
  const accountCache = accountCacheOwner(scope, installAccountCache);
  let preparing = false, invalidated = false, disposal = Promise.resolve();
  // A reload in the same account (a language change) only locks the page: the "switching accounts" notice and its cancel are not shown.
  const lock = (purpose: TransitionPurpose = 'account') => {
    preparing = true;
    if (document.body.hasAttribute('data-account-entry')) return;
    if (purpose === 'account') for (const notice of document.querySelectorAll<HTMLElement>('[data-account-transition-notice]')) notice.hidden = false;
    owned(owners.takeRecords());
    for (const node of document.body.children) if (node instanceof HTMLElement && !node.matches('.mw-account-popover, .mw-account-toast, [data-account-transition-notice]')) {
      if (!inert.has(node)) { inert.set(node, node.inert); owners.observe(node, {attributeFilter: ['inert']}); } node.inert = true;
    }
    owners.takeRecords();
  };
  return globalThis.molisWorkAccountTransition = {
    get preparing() { return preparing; },
    hasDrafts: () => accountCache.hasDrafts(),
    page(root, flush, dispose, resume) { pages.set(root, {flush, dispose, resume}); changed(); return () => { if (pages.delete(root)) changed(); }; },
    changed(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    lock: () => lock(),
    async prepare(purpose = 'account') {
      if (invalidated) throw new Error('Account page has expired');
      // The shell's own inputs (composers, Shelf) write their drafts too, asked before the page locks: a draft saved over HTTP starts
      // while requests outside /api/personal/ still go through (personal-account.ts). The caller reads what is still unsaved after this.
      const handed = flushTypedDrafts(document);
      lock(purpose);
      const saved = Promise.all([handed, ...[...pages.values()].map(page => page.flush(purpose))])
        .then(([, ...edited]) => edited.some(value => value === true));
      if (window.parent !== window) return await saved;
      // A save that never settles, or a view that never answers, cannot hold the page forever.
      let deadline: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<boolean>((resolve, reject) => { deadline = setTimeout(() => {
        if (purpose === 'reload') resolve(true); else reject(new Error(globalThis.t.text('common.parent.draft-could-not-be-saved-return-page-try')));
      }, DRAFT_SAVE_DEADLINE_MS); });
      try { return await Promise.race([saved, late]); }
      finally { clearTimeout(deadline); }
    },
    resume() {
      if (invalidated) return; preparing = false; for (const page of pages.values()) page.resume();
      owned(owners.takeRecords()); owners.disconnect(); for (const [node, value] of inert) node.inert = value; inert.clear(); for (const notice of document.querySelectorAll<HTMLElement>('[data-account-transition-notice]')) notice.hidden = true; },
    invalidate(clearCache = true) {
      if (!scope) {
        // The page cannot prove which account data to clear; do not pretend the account left or changed.
        return Promise.reject(missingAccountCacheScope());
      }
      const cleanup = clearCache ? accountCache.clear() : Promise.resolve();
      if (!invalidated) {
        lock(); invalidated = true;
        disposal = Promise.all([...pages.values()].map(async page => page.dispose())).then(() => {});
        pages.clear();
      }
      return Promise.all([cleanup, disposal]).then(() => {});
    },
  };
}
