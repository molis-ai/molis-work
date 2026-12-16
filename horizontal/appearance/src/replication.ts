import { isDeepStrictEqual } from 'node:util';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import type { UiAppearanceSelection } from '@molis-ai/molis-work-contracts/platform/ui';
import type { SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { createSyncDocument, parseSyncDocumentValue, readFields } from '@molis-ai/molis-work-plugin-sdk';
import { readStorageSpace } from '@molis-ai/molis-work-storage';
import { assertPortableConfig } from '@molis-ai/molis-work-sync-journal';
import { builtinAppearance } from './builtins.js';
import { isSelection, readAppearanceRowForWrite, writeAppearanceRow } from './state.js';

const appearanceKey = 'appearance';
const invalid = () => new ActionError('actions.input_invalid', "Invalid synced appearance selection", { text_key: "common.error.invalid" });
const refuse = (): never => { throw invalid(); };

/** What the personal space syncs: the chosen selection, null while none was chosen. */
interface AppearanceValues { selection: UiAppearanceSelection | null }

function parseValues(value: unknown): AppearanceValues {
  const row = readFields(value, ['selection'], refuse);
  if (row.selection !== null && !isSelection(row.selection)) throw invalid();
  return { selection: row.selection };
}

/**
 * The personal space's sync document over the `appearance_selection` row: `sync_json` holds the whole document (journal and value) and is
 * replaced together with `selection_json` in one transaction, so the value the Home uses and the value it syncs are never apart.
 */
export function appearanceDocument(home: string, spaceId: string, actor: string, authorize: () => void, changed: () => void) {
  const check = () => {
    authorize();
    const space = readStorageSpace(home);
    if (space?.kind !== 'personal' || space.spaceId !== spaceId || space.ownerUserId !== actor) throw new ActionError('actions.forbidden', "Appearance selection belongs to another personal space", { text_key: "common.error.forbidden" });
  };
  const received = (value: unknown) => {
    assertPortableConfig(value, 4096);
    const row = readFields(value, ['space_id', 'selection'], refuse);
    if (row.space_id !== spaceId || !isSelection(row.selection)) throw invalid();
    return row.selection;
  };
  // A journal that cannot be read reads as none, so the next write starts a fresh one over it instead of failing on it for good;
  // compareAndSet compares against the same reading.
  const readableSync = (text: string | null) => {
    if (text === null) return null;
    try {
      parseSyncDocumentValue(JSON.parse(text), spaceId, parseValues);
      return text;
    } catch { return null; }
  };
  const document = createSyncDocument<AppearanceValues>({
    spaceId, authorize: check, initial: () => ({ selection: null }), validate: parseValues,
    storage: {
      read: () => readableSync(readAppearanceRowForWrite(home).sync),
      compareAndSet(expected, value) {
        const { data } = parseSyncDocumentValue(JSON.parse(value), spaceId, parseValues);
        let before: UiAppearanceSelection | null = null;
        const written = writeAppearanceRow(home, check, current => {
          before = current.selection;
          return readableSync(current.sync) === expected ? { selection: data.selection, sync: value } : null;
        });
        if (written && !isDeepStrictEqual(before, data.selection)) changed();
        return written;
      },
    },
    authorizeKey(_data, key, value) {
      check();
      if (key !== appearanceKey) throw invalid();
      if (value !== undefined && value !== null) received(value);
    },
    readReceived: (_key, value) => {
      assertPortableConfig(value, 4096);
      const row = readFields(value, ['space_id', 'selection'], refuse);
      return { space_id: row.space_id, selection: row.selection };
    },
    observe: data => data.selection ? new Map([[appearanceKey, JSON.stringify(data.selection)]]) : new Map(),
    read: data => data.selection ? { space_id: spaceId, selection: data.selection } : null,
    belongsToProject: () => false,
    apply(data, _key, value) {
      const chosen = value === null ? builtinAppearance().baselineSelection : received(value);
      if (builtinAppearance().resolve(chosen).problems.length) throw new ActionError('actions.unavailable', "Synced appearance unavailable on this device", { text_key: "workbench.appearance.error.device-unavailable", details: { sync_waiting: true } });
      data.selection = chosen;
    },
  });
  // A choice made before the personal space synced it joins the document once, as this device's change.
  const seed = () => {
    const row = readAppearanceRowForWrite(home);
    if (readableSync(row.sync) !== null || row.selection === null) return;
    const chosen = row.selection;
    document.update(data => { data.selection = chosen; });
  };
  return {
    update(selection: UiAppearanceSelection) {
      seed();
      document.update(data => { data.selection = selection; });
      // The journal already holding this choice writes nothing, so a stored value that could not be read is repaired here.
      writeAppearanceRow(home, check, current => isDeepStrictEqual(current.selection, selection) ? null : { selection, sync: current.sync });
    },
    replica: {
      ...document.replica, maintain: seed,
      next: options => {
        seed();
        return document.replica.next(options);
      },
      receive: (event, options) => {
        seed();
        document.replica.receive(event, options);
      },
    } satisfies SyncReplicaAdapter,
  };
}
