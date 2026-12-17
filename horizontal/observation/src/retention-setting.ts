import type { ActionAvailability, ActionCallContext, ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import type { DatabaseSync } from "node:sqlite";
import { OBSERVATION_PROVIDER_ID, OBSERVATION_RETENTION_MODES, type ObservationRetentionMode } from "@molis-ai/molis-work-contracts/services/observation";
import type { SettingsDeclaration } from "@molis-ai/molis-work-contracts/platform/settings";
import { bindSettingsHandlers, defineSettingsActions, type SettingSnapshot, type SettingsOwner, type SettingsOwnerScope, type SettingsRequestIdentity, type SettingsTransaction } from "@molis-ai/molis-work-plugin-sdk";
import { homeTransaction, type HomeDatabaseResult } from "@molis-ai/molis-work-storage";
import { assertPersonCaller } from "./access.js";
import { sweepExpiredRecords } from "./cleanup.js";
import { observationErrors } from "./errors.js";
import type { ManagementActionDeps } from "./management-actions.js";
import { DEFAULT_RETENTION_MODE, readStoredSettings, preferenceLayer, writeStoredSettings } from "./management-state.js";

export const RETENTION_KEY = "observation.retention";
const SPACE_KEY = "observation.space_reminder";
export const retentionActions = defineSettingsActions({
  scope: "home",
  read: { capability_id: "observation.preferences.read", 
    title: "读取工作记录偏好", description: "Read retention periods and space alerts, including their sources and revisions.", permissions: [] },
  write: { capability_id: "observation.preferences.write", effect: "destructive",
    title: "修改工作记录偏好", description: "本人按已查看的版本修改清理期限或空间提醒", permissions: [] },
});
const declaration: SettingsDeclaration = {
  entries: [{ key: RETENTION_KEY, title: { key: "workbench.scene.retention" }, summary: { key: "workbench.scene.retention-effect" },
    layers: ["personal"], schema: { type: "string", enum: [...OBSERVATION_RETENTION_MODES] }, consequence: ["reach", "schedule"] },
    { key: SPACE_KEY, title: { key: "workbench.settings-work-records.rem-row-title" }, summary: { key: "workbench.settings-work-records.rem-note-on" },
      layers: ["personal"], schema: { type: "object", required: [],
        properties: { bytes: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER } } } }],
  read: { capability_id: retentionActions.read.capability_id },
  write: { capability_id: retentionActions.write.capability_id },
};
export const observationSettingOwner = { provider_id: OBSERVATION_PROVIDER_ID, settings_entries: declaration };

function snapshot(db: DatabaseSync, key: string): SettingSnapshot {
  const reminder = key === SPACE_KEY;
  const layer = preferenceLayer(db, reminder ? "space-reminder" : "retention");
  const stored = readStoredSettings(db);
  const bytes = stored.space_reminder_bytes;
  const value: JsonValue = reminder ? (bytes === null ? {} : { bytes }) : stored.retention_mode;
  return { key, state: "ok", revision: String(layer.revision), layer_revisions: { personal: String(layer.revision) }, layers: {
    provider_default: reminder ? {} : DEFAULT_RETENTION_MODE, ...(layer.explicit && { personal: value }),
  } };
}

export function retentionSettingHandlers(deps: ManagementActionDeps) {
  const owner: SettingsOwner = {
    owner_id: OBSERVATION_PROVIDER_ID, errors: observationErrors,
    read(_scope, keys) {
      return deps.writer.withDatabaseForAction(db => keys.map(key => snapshot(db, key)), { flushPending: false });
    },
    transaction<R>(scope: SettingsOwnerScope, run: (transaction: SettingsTransaction) => R): R {
      const receiptKey = ({ key, layer, request_id }: SettingsRequestIdentity) =>
        "settings.receipt:" + JSON.stringify([scope.actor_id, key, layer, request_id]);
      let retentionChanged = false;
      const result = deps.writer.withDatabaseForAction(db => homeTransaction(db, () => run({
        readCurrent: key => snapshot(db, key),
        readReceipt(identity) {
          const row = db.prepare("SELECT value FROM writer_state WHERE key=?").get(receiptKey(identity));
          return row && JSON.parse(String(row.value));
        },
        writeChange({ key, change }) {
          if (key === SPACE_KEY) {
            // The SDK already checked the closed schema, including the integer bounds.
            const bytes = "set" in change ? (change.set as { bytes?: number }).bytes : undefined;
            writeStoredSettings(db, { ...readStoredSettings(db), space_reminder_bytes: bytes ?? null }, { "space-reminder": "set" in change });
            return;
          }
          const value = "set" in change ? change.set : DEFAULT_RETENTION_MODE;
          if (!OBSERVATION_RETENTION_MODES.includes(value as ObservationRetentionMode)) throw observationErrors.setting_invalid("Invalid retention period", { key: "workbench.observation.error.retention-invalid" });
          writeStoredSettings(db, { ...readStoredSettings(db), retention_mode: value as ObservationRetentionMode }, { retention: "set" in change });
          retentionChanged = true;
        },
        saveReceipt(identity, receipt) {
          db.prepare("INSERT INTO writer_state(key,value) VALUES (?,?)").run(receiptKey(identity), JSON.stringify(receipt));
        },
      }) as HomeDatabaseResult<R>, "horizontal/observation") as HomeDatabaseResult<R>);
      if (retentionChanged) {
        // The new period applies after the setting commits, never inside its transaction: one batch now, each batch in a transaction
        // of its own, and what that batch leaves the writer's flushes take one batch at a time (M11-05).
        const swept = deps.writer.withDatabaseForAction(db => sweepExpiredRecords(db, deps.env.now(), { batches: 1 }), { flushPending: false });
        if ((swept?.result.deleted_records ?? 0) > 0) deps.writer.clearFolds();
        if (swept?.more) deps.writer.continueRetentionSweep();
      }
      return result;
    },
  };
  const bound = bindSettingsHandlers(retentionActions, declaration, owner);
  const refusal = observationErrors.forbidden("Observation management requires the direct user", { key: "workbench.observation.error.manage-person-only" });
  const denied = { available: false, code: refusal.code, kind: refusal.kind, reason: refusal.message, text_key: refusal.text_key } as const;
  const availability = (caller: ActionCallContext): ActionAvailability => {
    try {
      assertPersonCaller(caller);
      return { available: true };
    } catch {
      return denied;
    }
  };
  const forPerson = (binding: ActionHandlerBinding): ActionHandlerBinding => ({
    ...binding,
    availability,
    handle(caller, input) {
      assertPersonCaller(caller);
      return binding.handle(caller, input);
    },
  });
  return { read: forPerson(bound.read), write: forPerson(bound.write) };
}
