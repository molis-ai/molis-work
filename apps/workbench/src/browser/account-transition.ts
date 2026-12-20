import { installAccountCache } from './account-cache.js';
import { accountCacheOwner, missingAccountCacheScope } from '../account-cache-owner.js';
import { pageSessionScope } from '../account-cache-key.js';
import { flushTypedDrafts } from './page-drafts.js';
import { declaredUnsaved } from '@molis-ai/molis-work-design-system/unsaved-inputs';
/**
 * How long a preparation waits for drafts to be saved: the one deadline for handed saves (`molis-work:draft-flush` waitUntil) and for
 * views that do not answer, set by the top document only (a nested carrier is one of its pages). Past it the preparation ends as
 * `'late'`: the language switch, the account switch and sign-out each ask the person once before going on without that text
 * (user decision 102, 2026-12-04); results that come later are ignored. Leaving the account (`invalidate`) waits for its browser copies
 * to be deleted no longer than the same deadline.
 */
const DRAFT_SAVE_DEADLINE_MS = 10000;
/** `work`, or `'late'` once the deadline passes first; only the top document waits with a deadline. */
async function byDeadline<T>(work: Promise<T>): Promise<T | 'late'> {
  if (window.parent !== window) return await work;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>(resolve => { deadline = setTimeout(() => resolve('late'), DRAFT_SAVE_DEADLINE_MS); });
  try { return await Promise.race([work, late]); }
  finally { clearTimeout(deadline); }
}
/** Why the page is prepared: the person switches accounts or signs out, or the page loads again in the same account (a language change). */
export type TransitionPurpose = 'switch' | 'logout' | 'reload';
export interface AccountTransition {
  readonly preparing: boolean;
  readonly reloading: boolean;
  page(root: HTMLElement, flush: (purpose: TransitionPurpose) => Promise<boolean | void>, dispose: () => void | Promise<void>, resume: () => void): () => void;
  changed(listener: () => void): () => void;
  /** Flush only the view about to be reopened in another container. Never lock the whole document for a tab move. */
  saveBeforeMove(root: HTMLElement): Promise<boolean>;
  /**
   * Saves every view's drafts and locks the page; true when a view still holds typed text it does not keep across a reload, `'late'`
   * when the page's deadline passed before every save settled (that text counts as not kept).
   */
  prepare(purpose: TransitionPurpose): Promise<boolean | 'late'>;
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
  let activePurpose: TransitionPurpose | null = null, invalidated = false, disposal = Promise.resolve();
  // A reload in the same account (a language change) only locks the page: the "switching accounts" notice and its cancel are not shown.
  const lock = (purpose: TransitionPurpose = 'switch') => {
    activePurpose = purpose;
    if (document.body.hasAttribute('data-account-entry')) return;
    if (purpose !== 'reload') for (const notice of document.querySelectorAll<HTMLElement>('[data-account-transition-notice]')) notice.hidden = false;
    owned(owners.takeRecords());
    for (const node of document.body.children) if (node instanceof HTMLElement && !node.matches('.mw-account-popover, [data-account-transition-notice]')) {
      if (!inert.has(node)) { inert.set(node, node.inert); owners.observe(node, {attributeFilter: ['inert']}); } node.inert = true;
    }
    owners.takeRecords();
  };
  return globalThis.molisWorkAccountTransition = {
    get preparing() { return activePurpose !== null; },
    get reloading() { return activePurpose === 'reload'; },
    hasDrafts: () => accountCache.hasDrafts(),
    page(root, flush, dispose, resume) { pages.set(root, {flush, dispose, resume}); changed(); return () => { if (pages.delete(root)) changed(); }; },
    changed(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async saveBeforeMove(root) {
      if (invalidated || activePurpose) return false;
      const views = [...pages].filter(([node]) => root.contains(node));
      try {
        const saved = await byDeadline(Promise.all(views.map(([, page]) => page.flush('reload'))));
        return saved !== 'late' && !saved.some(Boolean) && !invalidated && !activePurpose &&
          views.every(([node, page]) => pages.get(node) === page) &&
          !!root.parentElement && !declaredUnsaved(root.parentElement);
      } finally {
        // An account transition that started while saving owns the lock and resumes these views itself.
        if (!invalidated && !activePurpose) for (const [node, page] of views) {
          if (pages.get(node) === page) page.resume();
        }
      }
    },
    lock: () => lock(),
    async prepare(purpose) {
      if (invalidated) throw new Error('Account page has expired');
      // The shell's own inputs (composers, Shelf) write their drafts too, asked before the page locks: a draft saved over HTTP starts
      // while requests outside /api/personal/ still go through (personal-account.ts). The caller reads what is still unsaved after this.
      const handed = flushTypedDrafts(document);
      lock(purpose);
      const saved = Promise.all([handed, ...[...pages.values()].map(page => page.flush(purpose))])
        .then(([, ...edited]) => edited.some(value => value === true));
      // A save that never settles, or a view that never answers, cannot hold the page forever.
      return await byDeadline(saved);
    },
    resume() {
      if (invalidated) return; activePurpose = null; for (const page of pages.values()) page.resume();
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
      // A cache write that never settles, or a view that never closes, cannot keep the page from leaving: past the same deadline it
      // goes on, and the copies not yet deleted are the tombstone's to clear on the next page (account-cache.ts).
      return byDeadline(Promise.all([cleanup, disposal])).then(() => {});
    },
  };
}
