import { createHash } from 'node:crypto';
import type { PluginStartContext } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { PluginSyncProjection } from '@molis-ai/molis-work-contracts/platform/plugin-sync';
import { createSyncDocument } from './sync-document.js';
import { syncError } from './sync-errors.js';

/** The action handlers and the Host journal open the same installation-scoped document through the declaration. */
export function openPrivateSyncDocument<Field extends string, Value>(context: PluginStartContext,
  declaration: { readonly storage_key: string; readonly records: Field }, rules: NonNullable<PluginSyncProjection['document']>) {
  type Data = Record<Field, Record<string, Value>>;
  const scope = context.sync, storage = context.services?.storage;
  if (!scope || !storage?.compareAndSet) throw syncError('unsupported', 'sync.unavailable');
  const { records, storage_key } = declaration;
  const authorize = () => { scope.assertActive(); context.requireGrant('storage:private'); };
  return createSyncDocument<Data>({
    spaceId: scope.spaceId, authorize, authorizeKey(_data, key) { authorize(); rules.authorizeKey(key); },
    storage: { read: () => storage.get(storage_key), compareAndSet: (before, after) => storage.compareAndSet!(storage_key, before, after) },
    initial: () => ({ [records]: {} }) as Data,
    validate(data) {
      if (!data || typeof data !== 'object' || Array.isArray(data) || !Object.hasOwn(data, records) || Object.keys(data).length !== 1)
        throw syncError('invalid', 'sync.content_format_invalid');
      const entries = (data as Data)[records];
      if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw syncError('invalid', 'sync.content_format_invalid');
      for (const [key, value] of Object.entries(entries)) { rules.authorizeKey(key); rules.validateValue(value); }
      return data as Data;
    },
    // R8 product rule (S-136): SHA-256 identifies the complete edited value in the private document journal.
    observe: data => new Map(Object.entries(data[records]).map(([key, value]) => [key, createHash('sha256').update(JSON.stringify(value)).digest('hex')])),
    read: (data, key) => Object.hasOwn(data[records], key) ? data[records][key] : null,
    apply(data, key, value) {
      rules.authorizeKey(key);
      if (value === null) delete data[records][key];
      else {
        rules.validateValue(value);
        Object.defineProperty(data[records], key, { value: structuredClone(value), enumerable: true, writable: true, configurable: true });
      }
    },
    // Private dictionary records belong only to their installation. Runtime supplies its outer partition identity.
    belongsToProject: () => false,
  });
}
