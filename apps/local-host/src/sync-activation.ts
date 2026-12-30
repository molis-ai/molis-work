import { PERSONAL_SPACE_PROJECT_ID } from '@molis-ai/molis-work-contracts/platform/actions';
import { personalDocumentOptions } from './personal-space.js';
import { assertPersonalSpaceAuthority } from './personal-space.js';
import type { HostSurfaceRegistration, SyncDocumentStorage } from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import type { PluginManifest, PluginStartContext, PluginSyncContext } from '@molis-ai/molis-work-contracts/platform/plugin';
import { ensureStorageSpace } from '@molis-ai/molis-work-storage';

/** Only composition supplies Home ownership. A plugin manifest, project argument or wire payload cannot choose a space. */
export function syncActivation(home: string | undefined, manifest: PluginManifest, context: PluginStartContext, active: () => void, homeDocuments?: HostSurfaceRegistration["syncDocuments"]): PluginSyncContext | undefined {
  if (!home || !manifest.sync) return undefined;
  const space = ensureStorageSpace(home);
  // Only an owner's tracked records may supply a saved work product. Never lend
  // a team plugin the personal Home document capability.
  if (space.kind === 'team' && context.project_id === PERSONAL_SPACE_PROJECT_ID && !homeDocuments
    && manifest.sync.collections.some(c => c.adapter?.projection === "owner" && c.tracking)
    && !manifest.sync.collections.some(c => c.private_document || c.owner_document))
    return copyActivation(home, manifest, context, active);
  if (space.kind !== 'personal') return undefined;
  const assertActive = () => { active(); context.requireGrant('storage:private'); };
  assertActive();
  const documents: Record<string, SyncDocumentStorage> = Object.create(null);
  // C-11 / S-64: only the Home surface owner supplies this capability. A partition manifest cannot borrow Home files.
  for (const collection of manifest.sync.collections) {
    if (!homeDocuments || !Object.hasOwn(homeDocuments, collection.id) || !collection.owner_document) continue;
    const declaration = manifest.owner_files;
    if (!declaration || !declaration.entries.some(file => file.kind === 'file' && collection.owner_document === file.name)) throw new Error('SYNC_DOCUMENT_OWNER_MISMATCH');
    const check = () => { assertActive(); assertPersonalSpaceAuthority(home, space.spaceId); };
    const read = () => { check(); context.requireGrant(declaration.read_permission); };
    const write = () => { check(); context.requireGrant(declaration.write_permission); };
    const storage = personalDocumentOptions(home, manifest.plugin_uuid, collection.owner_document, check, {declaration,read,write})!.storage;
    documents[collection.id] = Object.freeze({
      files: storage.files,
      revision() { read(); const token = storage.revision(); read(); return token; },
      read() { read(); return storage.read(); },
      compareAndSet(expected:string|null, value:string) { write(); return storage.compareAndSet(expected, value); },
      ...(storage.compareAndSetChecked ? {compareAndSetChecked(expected: string | null, value: string, validate: () => void) { write(); return storage.compareAndSetChecked!(expected, value, () => { write(); validate(); write(); }); }} : {}),
      ...(storage.withReadLock ? {withReadLock<T>(operation: (value: string | null) => T) { read(); return storage.withReadLock!(value => { read(); const result=operation(value); read(); return result; }); }} : {}),
    });
  }
  return Object.freeze({ spaceId: space.spaceId, assertActive, ...(Object.keys(documents).length ? {documents: Object.freeze(documents)} : {}) });
}

/** Space identity for an explicit local-copy operation; it carries no account or network permission. */
export function copyActivation(home: string | undefined, manifest: PluginManifest, context: PluginStartContext, active: () => void): PluginSyncContext | undefined {
  if (!home || !manifest.sync) return undefined;
  const space = ensureStorageSpace(home);
  return Object.freeze({spaceId: space.spaceId, assertActive() { active(); context.requireGrant('storage:private'); }});
}
