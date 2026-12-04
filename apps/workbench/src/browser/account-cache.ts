import { accountCachePrefix } from '../account-cache-key.js';
/** Browser copies owned by the account UI; device preferences and unrelated origins' data are not account state. */
const prefixes = [
  'molis.assistant.', 'molis.characters.drafts:', 'molis-plugin-page:', 'molis-review-feedback:', 'molis-connectors-', 'molis.home-action:',
  'molis.work-line.', 'molis.mainline.', 'molis.home.decision:', 'molis.surface-unsettled:',
  'molis-work:functions-keep:', 'molis-work-home-seen:', 'molis-work-artifact-selection:',
  'molis-work:plugin-retained:', 'molis-work:plugin-toast:',
  'molis-work-plugin-records:', 'molis-work-tab-history:', 'molis-work-tab-workspace:',
  'molis-work-frame-container:', 'molis-work-goal-work-modes:', 'molis-work-ui:',
  'molis-work-goal-move-receipt:', 'molis-work-guidance-receipt:', 'molis-work-studio-build:',
  'molis-work:brief:', 'molis-work:home-shortcuts:',
];
const keys = new Set(['molis-work:return-trips', 'molis-work:return-window', 'molis-work:return-window-handoff', 'molis-work-decision-receipt', 'molis-work:search-scope', 'molis-work:onboarding-intro', 'molis-work:arrived', 'molis-work:kit-package']);
const owned = (key: string) => keys.has(key) || prefixes.some(prefix => key.startsWith(prefix));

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
  const deleteCaches = async (owner: string) => {
    const start = accountCachePrefix(owner);
    if (globalThis.caches) for (const name of await caches.keys()) if (name.startsWith(start)) await caches.delete(name);
  };
  // A scope the tombstone lists left before its copies were all deleted: its Storage goes before this page's content runs, its Caches
  // once deleted, then the entry. This page's own scope is listed when its token came back soon after it left (a personal space reuses
  // a retiring token): this page's draft cache opens only after that delete, so nothing it writes is taken. A delete that never
  // settles keeps the page's draft channel closed (open and writes do not settle, fields are not marked kept); the page still works.
  let reused = false, swept: Promise<void> = Promise.resolve();
  for (const owner of retired()) {
    clearStorage(owner);
    // This page leaving meanwhile listed its scope again; that clear takes the entry off once its own delete is done.
    const deleted = deleteCaches(owner).then(() => { if (owner !== scope || !revoked) tryRetire(owner, false); }, () => {});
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
      if (!name.startsWith('molis-plugin-page:')) return open(name);
      if (revoked) return expired();
      return track(swept.then(() => revoked ? expired() : open(prefix + name)).then(cache => { accountCaches.add(cache); return cache; }));
    };
    Cache.prototype.put = function(request, response) {
      if (!accountCaches.has(this)) return put.call(this, request, response);
      if (revoked) return expired();
      return track(put.call(this, request, response));
    };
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
      await deleteCaches(scope);
      tryRetire(scope, false);
    })();
  };
  const hasDrafts = (): Promise<boolean> => {
    if (revoked) return Promise.resolve(false);
    const writes = [...pending];
    // A reader may open an existing cache; cleanup must also wait for that open before deleting it.
    return track((async () => {
    await Promise.allSettled(writes);
    if (revoked) return false;
    const nonempty = (value: string | null) => !!value && !['', '{}', '[]', 'null'].includes(value.trim());
    for (const area of [localStorage, sessionStorage]) for (const physicalKey of Object.keys(area)) {
      if (!physicalKey.startsWith(prefix)) continue;
      const key = physicalKey.slice(prefix.length);
      if ((key.startsWith('molis-review-feedback:') || key.startsWith('molis.characters.drafts:')
        || key.startsWith('molis-connectors-draft:') || key.startsWith('molis.work-line.parked:')
        || key.startsWith('molis-work:functions-keep:'))
        && nonempty(get.call(area, physicalKey))) return true;
    }
    // Before the tombstone's delete settles, a cache under this scope is the earlier page's, not a draft of this one.
    if (globalThis.caches && !reused) for (const name of await caches.keys()) {
      if (!name.startsWith(prefix + 'molis-plugin-page:') || !name.endsWith(':drafts')) continue;
      const cache = await caches.open(name);
      if ((await cache.keys()).length) return true;
    }
    return false;
    })());
  };
  return {clear, hasDrafts};
}
