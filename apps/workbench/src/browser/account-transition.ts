import { accountCachePrefix, pageSessionScope } from "../account-cache-key.js";
import { accountCacheOwner, missingAccountCacheScope, pageDraftScope, type AccountCacheOwner } from "../account-cache-key.js";
import { composerDraftInner, declaredUnsaved } from "@molis-ai/molis-work-design-system/unsaved-inputs";
import { flushTypedDrafts } from "./browser-utils.js";
import { FIRST_TASK_KEY, ONBOARDING_ADOPTING_PREFIX, OPENING_KEY } from "./first-task.js";

const PLUGIN_PAGE_PREFIX = "molis-plugin-page:";
export const ONBOARDING_UPLOADS_DB = "molis-onboarding-uploads";

export interface AccountStorageEntry {
  readonly kind: "draft" | "state";
  readonly match: (key: string) => boolean;
  readonly emptyValue?: string;
  /** Kept under the person and space instead of the page's scope: it is there again after the product restarts or the person signs in again. */
  readonly lasting?: true;
}

const prefixEntry = (kind: "draft" | "state", prefix: string): AccountStorageEntry => ({
  kind,
  match: key => key.startsWith(prefix),
});
const scopedNameEntry = (kind: "draft" | "state", base: string): AccountStorageEntry => ({
  kind,
  match: key => key === base || key.startsWith(base + ":"),
});
const exactStateKeys = /* @__PURE__ */ new Set([
  "molis-work:return-trips", "molis-work:return-window", "molis-work:return-window-handoff",
  "molis-work-decision-receipt", "molis-work:search-scope", "molis-work:search-landing",
  "molis-work:onboarding-intro", "molis-work:arrived", "molis-work:kit-package", FIRST_TASK_KEY, OPENING_KEY,
]);

/**
 * Single registration table for account-owned browser Storage keys (ui-01, ui-02, C-11).
 * Both partition ownership (`owned`) and pre-leave unsaved-draft detection (`hasDrafts`) derive from this
 * table so every browser-only draft key is partitioned, warned about before leave, and deleted on clear; a `lasting` one only when the
 * person agreed to give it up.
 */
export const ACCOUNT_STORAGE_ENTRIES: readonly AccountStorageEntry[] = [
  // Browser-only drafts: partitioned, cleared on account leave, and counted by hasDrafts().
  prefixEntry("draft", "molis-review-feedback:"),
  prefixEntry("draft", "molis-review-choice:"),
  prefixEntry("draft", "molis-review-folder:"),
  { ...prefixEntry("draft", "molis.characters.drafts:"), emptyValue: "{}" },
  // What is written in a project's discussion and not sent, or sent with its outcome not known, topics and conclusions begun included.
  { ...prefixEntry("draft", "molis.discussion.draft:"), lasting: true },
  prefixEntry("draft", "molis-connectors-draft:"),
  { ...prefixEntry("draft", "molis.work-line.parked:"), emptyValue: "[]" },
  scopedNameEntry("draft", "molis.assistant.new-drafts"),
  prefixEntry("draft", "molis.assistant.event-drafts:"),
  prefixEntry("draft", "molis.assistant.talk-drafts:"),
  prefixEntry("draft", "molis.assistant.unsent:"),
  scopedNameEntry("draft", "molis.jot-draft"),
  // What is typed into any shared input and not sent yet, the page's own or a framed plugin's.
  { kind: "draft", match: key => composerDraftInner(key) !== null, lasting: true },
  // Account state keys: partitioned and cleared on account leave (not unsaved user drafts).
  prefixEntry("state", "molis.assistant."),
  prefixEntry("state", "molis.discussion.place:"),
  prefixEntry("state", PLUGIN_PAGE_PREFIX),
  prefixEntry("state", "molis-connectors-"),
  prefixEntry("state", "molis.home-action:"),
  prefixEntry("state", "molis.acceptance-side:"),
  prefixEntry("state", "molis.work-line."),
  prefixEntry("state", "molis.mainline."),
  prefixEntry("state", "molis.matters."),
  prefixEntry("state", "molis.home.decision:"),
  prefixEntry("state", "molis.surface-unsettled:"),
  prefixEntry("state", "molis-work:plugin-retained:"),
  prefixEntry("state", "molis-work:brief:"),
  prefixEntry("state", ONBOARDING_ADOPTING_PREFIX),
  prefixEntry("state", "molis-review-submission:"),
  // Shell SSE leader/follower cursor keys written by shell-event-stream.ts (ui-02, C-11).
  prefixEntry("state", '["molis-work-events",'),
  { kind: "state", match: key => exactStateKeys.has(key) },
  // Workbench views use molis-work-<namespace>:<key>. Frame storage is scoped separately under PLUGIN_PAGE_PREFIX.
  { kind: "state", match: key => /^molis-work-[^:]+:/u.test(key) },
];

export const isAccountStorageOwned = (key: string): boolean => ACCOUNT_STORAGE_ENTRIES.some(entry => entry.match(key));
const draftEntry = (key: string) => ACCOUNT_STORAGE_ENTRIES.find(entry => entry.kind === "draft" && entry.match(key));
export const isAccountDraftKey = (key: string): boolean => !!draftEntry(key);
const isLasting = (key: string): boolean => draftEntry(key)?.lasting === true;

/**
 * Scopes whose page left (`clear`) before every copy was deleted: written synchronously before any asynchronous delete, so a page that
 * leaves at the deadline, unloads or crashes mid-delete leaves a record the next page acts on. Only `clear` adds a scope, and only for the
 * page's own scope as it leaves, so a live window of another scope is never listed. Not an account key: not prefixed, not listed by `key()`.
 */
const RETIRED = "molis-account-retired-scopes";

async function deleteAccountCaches(owner: string): Promise<void> {
  const start = accountCachePrefix(owner);
  if (globalThis.caches) for (const name of await caches.keys()) if (name.startsWith(start)) await caches.delete(name);
}

async function deleteAccountIndexedDbs(owner: string, currentScope: string, openDbs: Set<IDBDatabase>): Promise<boolean> {
  const idb = globalThis.indexedDB;
  if (!idb) return true;
  if (owner === currentScope) {
    for (const db of openDbs) { try { db.close(); } catch { /* ignore */ } }
    openDbs.clear();
  }
  const start = accountCachePrefix(owner);
  const names = new Set<string>([start + ONBOARDING_UPLOADS_DB]);
  let enumerated = true;
  if (typeof idb.databases === "function") {
    try {
      for (const info of await idb.databases()) {
        if (info.name && info.name.startsWith(start)) names.add(info.name);
      }
    } catch {
      // Keep the tombstone when database enumeration fails so the next page retries cleanup.
      enumerated = false;
    }
  }
  const results = await Promise.all([...names].map(name => new Promise<boolean>(resolve => {
    try {
      const req = idb.deleteDatabase(name);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
      req.onblocked = () => resolve(false);
    } catch { resolve(false); }
  })));
  return enumerated && results.every(Boolean);
}

function patchIndexedDbIsolation(prefix: string, openDbs: Set<IDBDatabase>, isRevoked: () => boolean): void {
  if (!globalThis.indexedDB || typeof globalThis.indexedDB.open !== "function") return;
  const idb = globalThis.indexedDB;
  const openDb = idb.open.bind(idb);
  const isAccountDb = (name: string) => name === ONBOARDING_UPLOADS_DB || name.startsWith(prefix);
  const physicalDb = (name: string) => name === ONBOARDING_UPLOADS_DB ? prefix + name : name;
  try {
    idb.open = ((name: string, version?: number) => {
      const dbName = String(name);
      if (!isAccountDb(dbName)) return version === undefined ? openDb(dbName) : openDb(dbName, version);
      if (isRevoked()) throw new Error("Account page has expired");
      const target = physicalDb(dbName);
      const request = version === undefined ? openDb(target) : openDb(target, version);
      request.addEventListener?.("success", () => {
        const db = request.result;
        if (!db) return;
        if (isRevoked()) { try { db.close(); } catch { /* ignore */ } return; }
        openDbs.add(db);
        db.addEventListener?.("close", () => openDbs.delete(db));
        db.addEventListener?.("versionchange", () => { openDbs.delete(db); try { db.close(); } catch { /* ignore */ } });
      });
      return request;
    }) as typeof idb.open;
  } catch { /* Read-only indexedDB instance still uses explicit partitioned DB names and deleteAccountIndexedDbs(). */ }
}

/** Install before account content runs. Revocation also fences pagehide handlers and late cache writes. */
export function installAccountCache(scope: string, draftScope = scope): AccountCacheOwner {
  let revoked = false, clearing: Promise<void> | undefined;
  const prefix = accountCachePrefix(scope), draftPrefix = accountCachePrefix(draftScope);
  /** The page's own name of a stored key, or null for a key of another scope. */
  const logical = (key: string): string | null => key.startsWith(prefix) ? key.slice(prefix.length) : key.startsWith(draftPrefix) ? key.slice(draftPrefix.length) : null;
  // Keep the native event (and isTrusted), exposing only this account's logical cache keys.
  addEventListener("storage", event => {
    const key = event.key;
    if (key === RETIRED) { event.stopImmediatePropagation(); return; }
    if (!key?.startsWith("molis-account-cache:")) return;
    const own = revoked ? null : logical(key);
    if (own === null) event.stopImmediatePropagation();
    else Object.defineProperty(event, "key", { value: own });
  }, true);
  const set = Storage.prototype.setItem, get = Storage.prototype.getItem, remove = Storage.prototype.removeItem, keyAt = Storage.prototype.key;
  const retired = (): string[] => {
    try { const list: unknown = JSON.parse(get.call(localStorage, RETIRED) ?? "[]"); return Array.isArray(list) ? list.filter(item => typeof item === "string") : []; }
    catch { return []; }
  };
  // The tombstone only lets the next page finish a delete; when it cannot be written (storage full or blocked) that later sweep is lost,
  // never this page's revocation.
  const tryRetire = (owner: string, listed: boolean) => {
    try {
      const rest = retired().filter(item => item !== owner);
      if (listed) rest.push(owner);
      if (rest.length) set.call(localStorage, RETIRED, JSON.stringify(rest)); else remove.call(localStorage, RETIRED);
    } catch { /* The next page has no record to sweep; this page still revokes and deletes. */ }
  };
  const clearStorage = (owner: string, lasting = false) => {
    const start = accountCachePrefix(owner);
    for (const area of [localStorage, sessionStorage]) for (const key of Object.keys(area)) if (key.startsWith(start) && isLasting(key.slice(start.length)) === lasting) remove.call(area, key);
  };
  const openDbs = new Set<IDBDatabase>();
  // A scope the tombstone lists left before its copies were all deleted: its Storage goes before this page's content runs, its Caches
  // and IndexedDB databases once deleted, then the entry. This page's own scope is listed when its token came back soon after it left (a personal space reuses
  // a retiring token): this page's draft cache opens only after that delete, so nothing it writes is taken. A delete that never
  // settles keeps the page's draft channel closed (open and writes do not settle, fields are not marked kept); the page still works.
  let reused = false, swept: Promise<void> = Promise.resolve();
  for (const owner of retired()) {
    clearStorage(owner);
    // This page leaving meanwhile listed its scope again; that clear takes the entry off once its own delete is done.
    const deleted = Promise.all([deleteAccountCaches(owner), deleteAccountIndexedDbs(owner, scope, openDbs)]).then(([, idbCleared]) => {
      if (idbCleared && (owner !== scope || !revoked)) tryRetire(owner, false);
    }, () => {});
    // Only this page's own scope gates its draft cache; other scopes' deletes finish on their own.
    if (owner === scope) { reused = true; swept = deleted.then(() => { reused = false; }); }
  }
  const physical = (key: string) => !isAccountStorageOwned(key) ? key : (isLasting(key) ? draftPrefix : prefix) + key;
  Storage.prototype.setItem = function(key, value) { key = String(key); if (!revoked || !isAccountStorageOwned(key)) set.call(this, physical(key), value); };
  Storage.prototype.getItem = function(key) { key = String(key); return revoked && isAccountStorageOwned(key) ? null : get.call(this, physical(key)); };
  Storage.prototype.removeItem = function(key) { remove.call(this, physical(String(key))); };
  Storage.prototype.key = function(index) {
    const visible: string[] = [];
    for (let i = 0; i < this.length; i++) {
      const key = keyAt.call(this, i);
      const own = key ? logical(key) : null;
      if (own !== null) visible.push(own);
      else if (key && key !== RETIRED && !key.startsWith("molis-account-cache:") && !isAccountStorageOwned(key)) visible.push(key);
    }
    return visible[index] ?? null;
  };
  const pending = new Set<Promise<unknown>>(), accountCaches = new WeakSet<Cache>();
  const track = <T>(operation: Promise<T>): Promise<T> => {
    pending.add(operation);
    void operation.then(() => pending.delete(operation), () => pending.delete(operation));
    return operation;
  };
  const expired = () => Promise.reject(new Error("Account page has expired"));
  if (globalThis.caches) {
    const open = caches.open.bind(caches), put = Cache.prototype.put;
    caches.open = name => {
      if (!name.startsWith(PLUGIN_PAGE_PREFIX)) return open(name);
      if (revoked) return expired();
      return track(swept.then(() => revoked ? expired() : open(prefix + name)).then(cache => { accountCaches.add(cache); return cache; }));
    };
    Cache.prototype.put = function(request, response) {
      if (!accountCaches.has(this)) return put.call(this, request, response);
      if (revoked) return expired();
      return track(put.call(this, request, response));
    };
  }
  patchIndexedDbIsolation(prefix, openDbs, () => revoked);
  const clear = (agreed = true) => {
    // Revoke first: nothing after this line may keep the write fence down or the Storage in place.
    const first = !revoked;
    revoked = true;
    if (agreed) clearStorage(draftScope, true);
    if (first) tryRetire(scope, true);
    return clearing ??= (async () => {
      clearStorage(scope);
      // An already dispatched put can finish after revocation; drain it before deleting the cache. The page's leave does not wait past
      // the top deadline (account-transition.ts); what is left then is the tombstone's to delete on the next page.
      await Promise.allSettled([...pending]);
      const [, idbCleared] = await Promise.all([deleteAccountCaches(scope), deleteAccountIndexedDbs(scope, scope, openDbs)]);
      if (idbCleared) tryRetire(scope, false);
    })();
  };
  const hasDrafts = (): Promise<boolean> => {
    if (revoked) return Promise.resolve(false);
    const writes = [...pending];
    // A reader may open an existing cache; cleanup must also wait for that open before deleting it.
    return track((async () => {
      await Promise.allSettled(writes);
      if (revoked) return false;
      for (const area of [localStorage, sessionStorage]) for (const physicalKey of Object.keys(area)) {
        const own = logical(physicalKey), entry = own === null ? undefined : draftEntry(own);
        if (!entry) continue;
        const value = get.call(area, physicalKey)?.trim();
        if (value && value !== entry.emptyValue) return true;
      }
      // Before the tombstone's delete settles, a cache under this scope is the earlier page's, not a draft of this one.
      if (globalThis.caches && !reused) for (const name of await caches.keys()) {
        if (!name.startsWith(prefix + PLUGIN_PAGE_PREFIX) || !name.endsWith(":drafts")) continue;
        const cache = await caches.open(name);
        if ((await cache.keys()).length) return true;
      }
      return false;
    })());
  };
  return { clear, hasDrafts };
}

/**
 * How long a preparation waits for drafts to be saved: the one deadline for handed saves (`molis-work:draft-flush` waitUntil) and for
 * views that do not answer, set by the top document only (a nested carrier is one of its pages). Past it the preparation ends as
 * `'late'`: the language switch, the account switch and sign-out each ask the person once before going on without that text
 * (user decision 102, 2026-12-04); results that come later are ignored. Leaving the account (`invalidate`) waits for its browser copies
 * to be deleted no longer than the same deadline.
 */
const DRAFT_SAVE_DEADLINE_MS = 10000;
/** `work`, or `'late'` once the deadline passes first; only the top document waits with a deadline. */
async function byDeadline<T>(work: Promise<T>): Promise<T | "late"> {
  if (window.parent !== window) return await work;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">(resolve => { deadline = setTimeout(() => resolve("late"), DRAFT_SAVE_DEADLINE_MS); });
  try { return await Promise.race([work, late]); }
  finally { clearTimeout(deadline); }
}
/** Why the page is prepared: the person switches accounts or signs out, or the page loads again in the same account (a language change). */
export type TransitionPurpose = "switch" | "logout" | "reload";
export interface AccountTransition {
  readonly preparing: boolean;
  readonly reloading: boolean;
  page(root: HTMLElement, flush: (purpose: TransitionPurpose) => Promise<boolean | void>, dispose: () => void | Promise<void>, resume: () => void): () => void;
  changed(listener: () => void): () => void;
  /** Hold the affected views together until they have all saved or one fails. Never lock the whole document. */
  saveBeforeMove(root: HTMLElement, ...others: HTMLElement[]): Promise<boolean>;
  /**
   * Saves every view's drafts and locks the page; true when a view still holds typed text it does not keep across a reload, `'late'`
   * when the page's deadline passed before every save settled (that text counts as not kept).
   */
  prepare(purpose: TransitionPurpose): Promise<boolean | "late">;
  hasDrafts(): Promise<boolean>;
  lock(): void;
  /** The person switches accounts or signs out and was asked about what is not sent yet: leaving takes it too. `resume` takes this back. */
  agree(): void;
  resume(): void;
  invalidate(clearCache?: boolean): Promise<void>;
}
declare global { var molisWorkAccountTransition: AccountTransition | undefined; interface Window { molisWorkAccountTransition?: AccountTransition } }

/**
 * Account controls and opaque-frame transport are separate bundles in the same trusted document.
 * `options.scope` is only for tests and embedded carriers that already hold the Host page-session scope; a page
 * that does not carry the Host meta is the refusal case in `account-transition.ts` (fail closed, never a silent no-op).
 */
export function accountTransition(options?: { scope?: string | null }): AccountTransition {
  if (globalThis.molisWorkAccountTransition) return globalThis.molisWorkAccountTransition;
  const pages = new Map<HTMLElement, { flush(purpose: TransitionPurpose): Promise<boolean | void>; dispose(): void | Promise<void>; resume(): void }>();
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
  const pageSession = document.querySelector<HTMLMetaElement>('meta[name="molis-work-page-session"]')?.content;
  const scope = options && "scope" in options ? options.scope ?? null : pageSessionScope(pageSession);
  const accountCache = accountCacheOwner(scope, owner => installAccountCache(owner, options && "scope" in options ? owner : pageDraftScope(pageSession) ?? owner));
  // `agreed`: the person was asked about what is not sent yet and chose to leave it.
  let activePurpose: TransitionPurpose | null = null, agreed = false, invalidated = false, disposal = Promise.resolve();
  // A reload in the same account (a language change) only locks the page: the "switching accounts" notice and its cancel are not shown.
  const lock = (purpose: TransitionPurpose = "switch") => {
    activePurpose = purpose;
    if (document.body.hasAttribute("data-account-entry")) return;
    if (purpose !== "reload") for (const notice of document.querySelectorAll<HTMLElement>("[data-account-transition-notice]")) notice.hidden = false;
    owned(owners.takeRecords());
    for (const node of document.body.children) if (node instanceof HTMLElement && !node.matches(".mw-account-popover, [data-account-transition-notice]")) {
      if (!inert.has(node)) { inert.set(node, node.inert); owners.observe(node, { attributeFilter: ["inert"] }); } node.inert = true;
    }
    owners.takeRecords();
  };
  return globalThis.molisWorkAccountTransition = {
    get preparing() { return activePurpose !== null; },
    get reloading() { return activePurpose === "reload"; },
    hasDrafts: () => accountCache.hasDrafts(),
    page(root, flush, dispose, resume) { pages.set(root, { flush, dispose, resume }); changed(); return () => { if (pages.delete(root)) changed(); }; },
    changed(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async saveBeforeMove(root, ...others) {
      if (invalidated || activePurpose) return false;
      const roots = [root, ...others];
      const affected = () => [...pages].filter(([node]) => roots.some(view => view.contains(node)));
      const views = affected();
      try {
        const saved = await byDeadline(Promise.all(views.map(([, page]) => page.flush("reload"))));
        return saved !== "late" && !saved.some(Boolean) && !invalidated && !activePurpose &&
          affected().length === views.length && views.every(([node, page]) => pages.get(node) === page && roots.some(view => view.contains(node))) &&
          roots.every(view => !!view.parentElement && !declaredUnsaved(view));
      } finally {
        // An account transition that started while saving owns the lock and resumes these views itself.
        if (!invalidated && !activePurpose) for (const [node, page] of views) {
          if (pages.get(node) === page) page.resume();
        }
      }
    },
    lock: () => lock(),
    agree() { agreed = true; },
    async prepare(purpose) {
      if (invalidated) throw new Error("Account page has expired");
      // The shell's own inputs (composers, Shelf) write their drafts too, asked before the page locks: a draft saved over HTTP starts
      // while requests outside /api/personal/ still go through (personal-account.ts). The caller reads what is still unsaved after this.
      const handed = flushTypedDrafts(document);
      agreed = false;
      lock(purpose);
      const saved = Promise.all([handed, ...[...pages.values()].map(page => page.flush(purpose))])
        .then(([, ...edited]) => edited.some(value => value === true));
      // A save that never settles, or a view that never answers, cannot hold the page forever.
      return await byDeadline(saved);
    },
    resume() {
      if (invalidated) return; activePurpose = null; agreed = false; for (const page of pages.values()) page.resume();
      owned(owners.takeRecords()); owners.disconnect(); for (const [node, value] of inert) node.inert = value; inert.clear(); for (const notice of document.querySelectorAll<HTMLElement>("[data-account-transition-notice]")) notice.hidden = true;
    },
    invalidate(clearCache = true) {
      if (!scope) {
        // The page cannot prove which account data to clear; do not pretend the account left or changed.
        return Promise.reject(missingAccountCacheScope());
      }
      const cleanup = clearCache ? accountCache.clear(agreed) : Promise.resolve();
      if (!invalidated) {
        lock(); invalidated = true;
        disposal = Promise.all([...pages.values()].map(async page => page.dispose())).then(() => {});
        pages.clear();
      }
      // A cache write that never settles, or a view that never closes, cannot keep the page from leaving: past the same deadline it
      // goes on, and the copies not yet deleted are the tombstone's to clear on the next page.
      return byDeadline(Promise.all([cleanup, disposal])).then(() => {});
    },
  };
}
