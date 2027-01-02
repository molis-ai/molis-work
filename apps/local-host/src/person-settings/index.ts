import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectLocalPerson, type LocalPersonCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { type PersonSettingDeclaration, type PluginPersonSettingsDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PersonSettingRecord } from "@molis-ai/molis-work-contracts/services/person-settings";
import { readFields } from "@molis-ai/molis-work-plugin-sdk";
import { openHomeBlockDatabase, homeTransaction, type HomeTables, type SqliteBaseline, type HomeDatabaseResult } from "@molis-ai/molis-work-storage";
import { assertPortableConfig, personalConfigJournal, personalConfigReplica } from "@molis-ai/molis-work-sync-journal";

export type { PersonSettingRecord };

/**
 * Settings that follow the person, not a partition (specs/unified-partition-plugins §4.2 第 4 条, batch 106): kept in the Home per
 * (installation, key), given only to the person on this machine and to the plugin's own background, never to an Agent, an MCP client, a
 * workflow, another plugin or (later) another member (S-person-settings-private). A key the plugin declared `portable` (only a
 * `preference` may be) follows the person to their other devices through the personal configuration sync of #2231
 * (`personalConfigReplica`, whose `assertPortableConfig` refuses a path or a secret in the value as well); every other key stays here.
 */
export const PERSON_SETTINGS_STORE = "home";
/** The sync journal's namespace: the portable keys only. */
export const PERSON_SETTINGS_JOURNAL = "person_settings";
// Synced by plugin, not installation: another device has its own installation of the same plugin (install ids are per Home).
const journal = personalConfigJournal(PERSON_SETTINGS_JOURNAL, "person_settings", row => `${row}.plugin_id || '/' || ${row}.key`, row => `${row}.portable = 1`);

const PERSON_SETTINGS_SCHEMA = `
CREATE TABLE IF NOT EXISTS person_settings (
  install_id TEXT NOT NULL,
  plugin_id TEXT NOT NULL,
  key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('preference', 'secret_ref', 'connection_ref', 'local_path')),
  portable INTEGER NOT NULL CHECK (portable IN (0, 1) AND (portable = 0 OR kind = 'preference')),
  value_json TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (install_id, key)
);
` + journal.schema;

export const PERSON_SETTINGS_BASELINE: SqliteBaseline = { version: 1, schema: PERSON_SETTINGS_SCHEMA };
export const PERSON_SETTINGS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: PERSON_SETTINGS_SCHEMA,
};

type Database = ReturnType<typeof openHomeBlockDatabase>;
type SyncDatabase = Parameters<typeof personalConfigReplica>[0];

function upsertSetting(db: Pick<SyncDatabase, "prepare">, row: {
  install_id: string; plugin_id: string; key: string; kind: PersonSettingDeclaration["kind"]; portable: boolean; value_json: string; updated_at: string;
}): void {
  const current = db.prepare("SELECT revision FROM person_settings WHERE install_id = ? AND key = ?").get(row.install_id, row.key) as { revision: number } | undefined;
  db.prepare(`INSERT INTO person_settings (install_id, plugin_id, key, kind, portable, value_json, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (install_id, key) DO UPDATE SET kind = excluded.kind, portable = excluded.portable, value_json = excluded.value_json, revision = excluded.revision, updated_at = excluded.updated_at`)
    .run(row.install_id, row.plugin_id, row.key, row.kind, row.portable ? 1 : 0, row.value_json, (current?.revision ?? 0) + 1, row.updated_at);
}

export function openPersonSettings(home: string, options: { now?: () => Date } = {}): PersonSettingsStore {
  return new PersonSettingsStore(openHomeBlockDatabase(home, PERSON_SETTINGS_HOME_TABLES), options.now ?? (() => new Date()));
}

/** Whether the person has something of an installation's turned off: what the Host itself goes by, and gives to nobody (S-person-settings-private). Kept nowhere, it is on. */
export function personTurnedOff(home: string, installId: string, key: string): boolean {
  const db = openHomeBlockDatabase(home, PERSON_SETTINGS_HOME_TABLES);
  try { return db.prepare("SELECT 1 FROM person_settings WHERE install_id = ? AND key = ? AND kind = 'preference' AND value_json = 'false'").get(installId, key) !== undefined; } finally { db.close(); }
}

/** One installation's settings, as they are, into another Home, where a copy of its plugin runs. What only names an account or a secret stays behind: neither is there. */
export function copyPersonSettings(from: string, to: string, installId: string): void {
  const source = openHomeBlockDatabase(from, PERSON_SETTINGS_HOME_TABLES);
  try {
    const rows = source.prepare("SELECT * FROM person_settings WHERE install_id = ? AND kind IN ('preference', 'local_path')").all(installId) as unknown as Parameters<typeof upsertSetting>[1][];
    if (!rows.length) return;
    const target = openHomeBlockDatabase(to, PERSON_SETTINGS_HOME_TABLES);
    try { for (const row of rows) upsertSetting(target as unknown as SyncDatabase, row); } finally { target.close(); }
  } finally { source.close(); }
}

/** What the person set for one installation, for a file of theirs (S-plugin-data). What names an account or a secret is counted and not given. */
export function personSettingsToTake(home: string, installId: string): { readonly settings: Readonly<Record<string, unknown>>; readonly kept_back: number } {
  const source = openHomeBlockDatabase(home, PERSON_SETTINGS_HOME_TABLES);
  try {
    const rows = source.prepare("SELECT key, kind, value_json FROM person_settings WHERE install_id = ? ORDER BY key").all(installId) as { key: string; kind: PersonSettingDeclaration["kind"]; value_json: string }[];
    const own = rows.filter(({ kind }) => kind === "preference" || kind === "local_path");
    return { settings: Object.fromEntries(own.map(({ key, value_json }) => [key, JSON.parse(value_json) as unknown])), kept_back: rows.length - own.length };
  } finally { source.close(); }
}

/** The caller fields checked before reading or writing an installation's person settings. */
export type PersonSettingsCaller = LocalPersonCaller & {
  readonly query_only?: boolean;
  readonly signal?: AbortSignal;
  readonly assert_authority_current?: () => void;
};

/**
 * Whether this call may reach an installation's person settings: the person on this machine (a page or a management command, not a
 * runtime acting for them, not a plugin call and not a delegated call), or the installation's own background job (not a consumed-action
 * call with `host_plugin`, and never a call made for anyone but the plugin itself). Agents, MCP clients, workflows, other plugins and other members are refused, whatever
 * they were granted (S-person-settings-private).
 */
export function assertPersonSettingsCaller(caller: PersonSettingsCaller, installId: string, mode: "read" | "write" = "read"): void {
  const person = isDirectLocalPerson(caller);
  const ownBackground = caller.actor_id === LOCAL_PERSON_ACTOR_ID && caller.audience === "plugin" && caller.principal.kind === "plugin"
    && caller.plugin_install_id === installId && caller.delegated_by === undefined && !caller.host_plugin && !caller.calling_plugin_uuid;
  if (!person && !ownBackground) throw new ActionError("actions.forbidden", "Personal settings require the owner or the plugin's own background task", { text_key: "common.error.forbidden" });
  if (caller.signal?.aborted) throw new ActionError("actions.cancelled", "Personal settings call was cancelled", { text_key: "common.error.cancelled" });
  caller.assert_authority_current?.();
  if (mode === "write" && caller.query_only === true) {
    throw new ActionError("actions.forbidden", "Read-only call cannot write personal settings", { text_key: "common.error.forbidden" });
  }
}

/** Whose settings: the installation and its plugin, both the Host's stamp from the trusted context. */
export interface PersonSettingsOwner {
  readonly install_id: string;
  readonly plugin_id: string;
}

export class PersonSettingsStore {
  constructor(readonly db: Database, private readonly now: () => Date) {}

  /** The declared key's value for this installation, or null when it has none. */
  get(caller: PersonSettingsCaller, installId: string, declarations: PluginPersonSettingsDeclaration | undefined, key: string): PersonSettingRecord | null {
    assertPersonSettingsCaller(caller, installId);
    declared(declarations, key);
    const row = this.db.prepare("SELECT key, kind, portable, value_json, revision, updated_at FROM person_settings WHERE install_id = ? AND key = ?").get(installId, key);
    return row ? record(row) : null;
  }

  list(caller: PersonSettingsCaller, installId: string): PersonSettingRecord[] {
    assertPersonSettingsCaller(caller, installId);
    return this.db.prepare("SELECT key, kind, portable, value_json, revision, updated_at FROM person_settings WHERE install_id = ? ORDER BY key").all(installId).map(record);
  }

  /**
   * Writes a declared key in one immediate transaction.
   * A portable value is checked the way sync checks it before it is kept.
   */
  set(caller: PersonSettingsCaller, owner: PersonSettingsOwner, declarations: PluginPersonSettingsDeclaration | undefined, key: string, value: unknown): PersonSettingRecord {
    return this.setMany(caller, owner, declarations, [{ key, value }])[0]!;
  }

  setMany(caller: PersonSettingsCaller, owner: PersonSettingsOwner, declarations: PluginPersonSettingsDeclaration | undefined,
    changes: readonly { key: string; value: unknown }[]): PersonSettingRecord[] {
    assertPersonSettingsCaller(caller, owner.install_id, "write");
    if (new Set(changes.map(item => item.key)).size !== changes.length) throw new ActionError("actions.input_invalid", "Duplicate personal setting key", { text_key: "common.error.invalid" });
    return this.write(() => changes.map(({ key, value }) => this.setOne(caller, owner, declarations, key, value)));
  }

  private setOne(caller: PersonSettingsCaller, owner: PersonSettingsOwner, declarations: PluginPersonSettingsDeclaration | undefined, key: string, value: unknown): PersonSettingRecord {
    const installId = owner.install_id;
    assertPersonSettingsCaller(caller, installId, "write");
    const declaration = declared(declarations, key);
    if (declaration.portable && declaration.kind !== "preference") {
      throw new ActionError("actions.input_invalid", "Only preferences may be portable", { text_key: "common.error.invalid" });
    }
    const json = JSON.stringify(value);
    if (json === undefined) throw new ActionError("actions.input_invalid", "Personal setting is not JSON serializable", { text_key: "common.error.invalid" });
    if (declaration.portable) assertPortableConfig(value);
    upsertSetting(this.db, {
      install_id: installId, plugin_id: owner.plugin_id, key, kind: declaration.kind,
      portable: Boolean(declaration.portable), value_json: json, updated_at: this.now().toISOString(),
    });
    return this.get(caller, installId, declarations, key)!;
  }

  remove(caller: PersonSettingsCaller, installId: string, declarations: PluginPersonSettingsDeclaration | undefined, key: string): boolean {
    assertPersonSettingsCaller(caller, installId, "write");
    declared(declarations, key);
    return Number(this.db.prepare("DELETE FROM person_settings WHERE install_id = ? AND key = ?").run(installId, key).changes) > 0;
  }

  /** Every key of an installation, when it is uninstalled. A portable key's removal is synced like any other change. */
  clearInstall(installId: string): number {
    return Number(this.db.prepare("DELETE FROM person_settings WHERE install_id = ?").run(installId).changes);
  }

  close(): void { this.db.close(); }

  private write<T>(run: () => T): T {
    return homeTransaction(this.db, run as () => HomeDatabaseResult<T>, "Personal settings");
  }
}

/** The installation here of a plugin, with what it declares, as the Host's install table has it; null when it is not installed here. */
export type PersonSettingsInstallation = (pluginId: string) => { readonly install_id: string; readonly declarations: PluginPersonSettingsDeclaration | undefined } | null;

const readSyncedValue = (data: unknown) => readFields(data, ["value"], () => {
  throw new ActionError("actions.input_invalid", "Invalid synced personal settings", { text_key: "workbench.sync-error.config-content-invalid" });
});

/**
 * The portable keys as a personal configuration replica (#2231), keyed `<plugin>/<key>`: only rows marked portable go out or come in, and an
 * incoming key must be one the plugin's installation here declares portable, so sync never writes a secret, a connection or a path, and never
 * a setting of a plugin this device does not have. It is kept under that installation. A write schedules a post-transaction read;
 * the subscriber compares committed state before notifying its plugin.
 */
export function personSettingsConfigReplica(db: SyncDatabase, spaceId: string, authorize: () => void,
  installation: PersonSettingsInstallation, now: () => Date = () => new Date(), scheduleRefresh?: (installId: string) => void) {
  const split = (id: string): [string, string] => {
    const at = id.lastIndexOf("/");
    if (at < 1 || at === id.length - 1) throw new ActionError("actions.input_invalid", "Invalid personal settings sync key", { text_key: "common.error.invalid" });
    return [id.slice(0, at), id.slice(at + 1)];
  };
  const portable = (id: string): { install_id: string; plugin_id: string; key: string } | null => {
    const [pluginId, key] = split(id);
    const installed = installation(pluginId);
    const declaration = installed?.declarations?.keys.find(entry => entry.key === key);
    return installed && declaration?.portable === true && declaration.kind === "preference" ? { install_id: installed.install_id, plugin_id: pluginId, key } : null;
  };
  const refused = () => new ActionError("actions.forbidden", "Personal setting is not portable", { text_key: "common.error.forbidden" });
  return personalConfigReplica(db, PERSON_SETTINGS_JOURNAL, { spaceId, authorize }, {
    key(id) { if (!portable(id)) throw refused(); },
    read(id) {
      const target = portable(id);
      if (!target) return null;
      const row = db.prepare("SELECT value_json FROM person_settings WHERE install_id = ? AND plugin_id = ? AND key = ? AND portable = 1")
        .get(target.install_id, target.plugin_id, target.key) as { value_json: string } | undefined;
      return row ? { value: JSON.parse(row.value_json) } : null;
    },
    apply(id, data) {
      const target = portable(id);
      if (!target) throw refused();
      if (data === null) {
        db.prepare("DELETE FROM person_settings WHERE install_id = ? AND plugin_id = ? AND key = ? AND portable = 1")
          .run(target.install_id, target.plugin_id, target.key);
        scheduleRefresh?.(target.install_id);
        return;
      }
      const { value } = readSyncedValue(data);
      upsertSetting(db, {
        ...target, kind: "preference", portable: true, value_json: JSON.stringify(value), updated_at: now().toISOString(),
      });
      scheduleRefresh?.(target.install_id);
    },
    readReceived(_id, data) { return { value: readSyncedValue(data).value }; },
    canUpload(id) { return portable(id) !== null; },
  });
}

function declared(declarations: PluginPersonSettingsDeclaration | undefined, key: string): PersonSettingDeclaration {
  const found = declarations?.keys.find(entry => entry.key === key);
  if (!found) throw new ActionError("actions.input_invalid", "Undeclared personal setting", { text_key: "common.error.invalid" });
  return found;
}
function record(row: Record<string, unknown>): PersonSettingRecord {
  return { key: String(row.key), kind: row.kind as PersonSettingRecord["kind"], portable: Number(row.portable) === 1,
    value: JSON.parse(String(row.value_json)), revision: Number(row.revision), updated_at: String(row.updated_at) };
}
