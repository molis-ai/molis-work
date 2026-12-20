import { accountCachePrefix } from '../account-cache-key.js';
const PLUGIN_PAGE_PREFIX = 'molis-plugin-page:';
export const ONBOARDING_UPLOADS_DB = 'molis-onboarding-uploads';

export interface AccountStorageEntry {
  readonly kind: 'draft' | 'state';
  readonly match: (key: string) => boolean;
  readonly emptyValue?: string;
}

const prefixEntry = (kind: 'draft' | 'state', prefix: string): AccountStorageEntry => ({
  kind,
  match: key => key.startsWith(prefix),
});
const scopedNameEntry = (kind: 'draft' | 'state', base: string): AccountStorageEntry => ({
  kind,
  match: key => key === base || key.startsWith(base + ':'),
});
const exactStateKeys = new Set([
  'molis-work:return-trips', 'molis-work:return-window', 'molis-work:return-window-handoff',
  'molis-work-decision-receipt', 'molis-work:search-scope', 'molis-work:search-landing',
  'molis-work:onboarding-intro', 'molis-work:arrived', 'molis-work:kit-package',
]);

/**
 * Single registration table for account-owned browser Storage keys (ui-01, ui-02, C-11).
 * Both partition ownership (`owned`) and pre-leave unsaved-draft detection (`hasDrafts`) derive from this
 * table so every browser-only draft key is partitioned, warned about before leave, and deleted on clear.
 */
export const ACCOUNT_STORAGE_ENTRIES: readonly AccountStorageEntry[] = [
  // Browser-only drafts: partitioned, cleared on account leave, and counted by hasDrafts().
  prefixEntry('draft', 'molis-review-feedback:'),
  prefixEntry('draft', 'molis-review-choice:'),
  { ...prefixEntry('draft', 'molis.characters.drafts:'), emptyValue: '{}' },
  prefixEntry('draft', 'molis.discussion.draft:'),
  prefixEntry('draft', 'molis-connectors-draft:'),
  { ...prefixEntry('draft', 'molis.work-line.parked:'), emptyValue: '[]' },
  scopedNameEntry('draft', 'molis.assistant.new-draft'),
  prefixEntry('draft', 'molis.assistant.event-draft:'),
  prefixEntry('draft', 'molis.assistant.talk-draft:'),
  prefixEntry('draft', 'molis.assistant.unsent:'),
  scopedNameEntry('draft', 'molis.jot-draft'),
  // Account state keys: partitioned and cleared on account leave (not unsaved user drafts).
  prefixEntry('state', 'molis.assistant.'),
  prefixEntry('state', PLUGIN_PAGE_PREFIX),
  prefixEntry('state', 'molis-connectors-'),
  prefixEntry('state', 'molis.home-action:'),
  prefixEntry('state', 'molis.work-line.'),
  prefixEntry('state', 'molis.mainline.'),
  prefixEntry('state', 'molis.home.decision:'),
  prefixEntry('state', 'molis.surface-unsettled:'),
  prefixEntry('state', 'molis-work:plugin-retained:'),
  prefixEntry('state', 'molis-work:brief:'),
  prefixEntry('state', 'molis-review-submission:'),
  // Shell SSE leader/follower cursor keys written by shell-event-stream.ts (ui-02, C-11).
  prefixEntry('state', '["molis-work-events",'),
  { kind: 'state', match: key => exactStateKeys.has(key) },
  // Workbench views use molis-work-<namespace>:<key>. Frame storage is scoped separately under PLUGIN_PAGE_PREFIX.
  { kind: 'state', match: key => /^molis-work-[^:]+:/u.test(key) },
];

export const isAccountStorageOwned = (key: string): boolean => ACCOUNT_STORAGE_ENTRIES.some(entry => entry.match(key));
const draftEntry = (key: string) => ACCOUNT_STORAGE_ENTRIES.find(entry => entry.kind === 'draft' && entry.match(key));
export const isAccountDraftKey = (key: string): boolean => !!draftEntry(key);
const owned = isAccountStorageOwned;

/**
 * Scopes whose page left (`clear`) before every copy was deleted: written synchronously before any asynchronous delete, so a page that
 * leaves at the deadline, unloads or crashes mid-delete leaves a record the next page acts on. Only `clear` adds a scope, and only for the
 * page's own scope as it leaves, so a live window of another scope is never listed. Not an account key: not prefixed, not listed by `key()`.
 */
const RETIRED = 'molis-account-retired-scopes';

/** Install before account content runs. Revocation also fences pagehide handlers and late cache writes. */
export function installAccountCache(scope: string): {clear(): Promise<void>; hasDrafts(): Promise<boolean>} {
  let revoked = false, clearing: Promise<void> | undefined;
  const prefix = accountCachePrefix(scope);
  // Keep the native event (and isTrusted), exposing only this account's logical cache keys.
  addEventListener('storage', event => {
    const key = event.key;
    if (key === RETIRED) { event.stopImmediatePropagation(); return; }
    if (!key?.startsWith('molis-account-cache:')) return;
    if (revoked || !key.startsWith(prefix)) event.stopImmediatePropagation();
    else Object.defineProperty(event, 'key', {value: key.slice(prefix.length)});
  }, true);
  const set = Storage.prototype.setItem, get = Storage.prototype.getItem, remove = Storage.prototype.removeItem, keyAt = Storage.prototype.key;
  const retired = (): string[] => {
    try { const list: unknown = JSON.parse(get.call(localStorage, RETIRED) ?? '[]'); return Array.isArray(list) ? list.filter(item => typeof item === 'string') : []; }
    catch { return []; }
  };
  const retire = (owner: string, listed: boolean) => {
    const rest = retired().filter(item => item !== owner);
    if (listed) rest.push(owner);
    if (rest.length) set.call(localStorage, RETIRED, JSON.stringify(rest)); else remove.call(localStorage, RETIRED);
  };
  // The tombstone only lets the next page finish a delete; when it cannot be written (storage full or blocked) that later sweep is lost,
  // never this page's revocation.
  const tryRetire = (owner: string, listed: boolean) => {
    try { retire(owner, listed); } catch { /* The next page has no record to sweep; this page still revokes and deletes. */ }
  };
  const clearStorage = (owner: string) => {
    const start = accountCachePrefix(owner);
    for (const area of [localStorage, sessionStorage]) for (const key of Object.keys(area)) if (key.startsWith(start)) remove.call(area, key);
  };
  const openDbs = new Set<IDBDatabase>();
  const closeOpenDbs = () => {
    for (const db of openDbs) { try { db.close(); } catch { /* ignore */ } }
    openDbs.clear();
  };
  const deleteCaches = async (owner: string) => {
    const start = accountCachePrefix(owner);
    if (globalThis.caches) for (const name of await caches.keys()) if (name.startsWith(start)) await caches.delete(name);
  };
  const deleteIndexedDbs = async (owner: string): Promise<boolean> => {
    const idb = globalThis.indexedDB;
    if (!idb) return true;
    if (owner === scope) closeOpenDbs();
    const start = accountCachePrefix(owner);
    const names = new Set<string>([start + ONBOARDING_UPLOADS_DB]);
    let enumerated = true;
    if (typeof idb.databases === 'function') {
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
  };
  // A scope the tombstone lists left before its copies were all deleted: its Storage goes before this page's content runs, its Caches
  // and IndexedDB databases once deleted, then the entry. This page's own scope is listed when its token came back soon after it left (a personal space reuses
  // a retiring token): this page's draft cache opens only after that delete, so nothing it writes is taken. A delete that never
  // settles keeps the page's draft channel closed (open and writes do not settle, fields are not marked kept); the page still works.
  let reused = false, swept: Promise<void> = Promise.resolve();
  for (const owner of retired()) {
    clearStorage(owner);
    // This page leaving meanwhile listed its scope again; that clear takes the entry off once its own delete is done.
    const deleted = Promise.all([deleteCaches(owner), deleteIndexedDbs(owner)]).then(([, idbCleared]) => {
      if (idbCleared && (owner !== scope || !revoked)) tryRetire(owner, false);
    }, () => {});
    // Only this page's own scope gates its draft cache; other scopes' deletes finish on their own.
    if (owner === scope) { reused = true; swept = deleted.then(() => { reused = false; }); }
  }
  const physical = (key: string) => owned(key) ? prefix + key : key;
  Storage.prototype.setItem = function(key, value) { key=String(key);if (!revoked || !owned(key)) set.call(this, physical(key), value); };
  Storage.prototype.getItem = function(key) { key=String(key);return revoked && owned(key) ? null : get.call(this, physical(key)); };
  Storage.prototype.removeItem = function(key) { remove.call(this, physical(String(key))); };
  Storage.prototype.key = function(index) {
    const visible: string[] = [];
    for (let i=0;i<this.length;i++) {
      const key = keyAt.call(this,i);
      if (key?.startsWith(prefix)) visible.push(key.slice(prefix.length));
      else if (key && key !== RETIRED && !key.startsWith('molis-account-cache:') && !owned(key)) visible.push(key);
    }
    return visible[index] ?? null;
  };
  const pending = new Set<Promise<unknown>>(), accountCaches = new WeakSet<Cache>();
  const track = <T>(operation: Promise<T>): Promise<T> => {
    pending.add(operation);
    void operation.then(() => pending.delete(operation), () => pending.delete(operation));
    return operation;
  };
  const expired = () => Promise.reject(new Error('Account page has expired'));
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
  if (globalThis.indexedDB && typeof globalThis.indexedDB.open === 'function') {
    const idb = globalThis.indexedDB;
    const openDb = idb.open.bind(idb);
    const isAccountDb = (name: string) => name === ONBOARDING_UPLOADS_DB || name.startsWith(prefix);
    const physicalDb = (name: string) => name === ONBOARDING_UPLOADS_DB ? prefix + name : name;
    try {
      idb.open = ((name: string, version?: number) => {
        const dbName = String(name);
        if (!isAccountDb(dbName)) return version === undefined ? openDb(dbName) : openDb(dbName, version);
        if (revoked) throw new Error('Account page has expired');
        const target = physicalDb(dbName);
        const request = version === undefined ? openDb(target) : openDb(target, version);
        request.addEventListener?.('success', () => {
          const db = request.result;
          if (!db) return;
          if (revoked) { try { db.close(); } catch { /* ignore */ } return; }
          openDbs.add(db);
          db.addEventListener?.('close', () => openDbs.delete(db));
          db.addEventListener?.('versionchange', () => { openDbs.delete(db); try { db.close(); } catch { /* ignore */ } });
        });
        return request;
      }) as typeof idb.open;
    } catch { /* Read-only indexedDB instance still uses explicit partitioned DB names and deleteIndexedDbs(). */ }
  }
  const clear = () => {
    // Revoke first: nothing after this line may keep the write fence down or the Storage in place.
    const first = !revoked;
    revoked = true;
    if (first) tryRetire(scope, true);
    return clearing ??= (async () => {
      clearStorage(scope);
      // An already dispatched put can finish after revocation; drain it before deleting the cache. The page's leave does not wait past
      // the top deadline (account-transition.ts); what is left then is the tombstone's to delete on the next page.
      await Promise.allSettled([...pending]);
      const [, idbCleared] = await Promise.all([deleteCaches(scope), deleteIndexedDbs(scope)]);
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
      if (!physicalKey.startsWith(prefix)) continue;
      const entry = draftEntry(physicalKey.slice(prefix.length));
      if (!entry) continue;
      const value = get.call(area, physicalKey)?.trim();
      if (value && value !== entry.emptyValue) return true;
    }
    // Before the tombstone's delete settles, a cache under this scope is the earlier page's, not a draft of this one.
    if (globalThis.caches && !reused) for (const name of await caches.keys()) {
      if (!name.startsWith(prefix + PLUGIN_PAGE_PREFIX) || !name.endsWith(':drafts')) continue;
      const cache = await caches.open(name);
      if ((await cache.keys()).length) return true;
    }
    return false;
    })());
  };
  return {clear, hasDrafts};
}
